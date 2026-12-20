import { createHmac, randomUUID } from 'crypto';
import { beforeAll, beforeEach, afterAll, afterEach, describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { prisma } from '../lib/prisma';
import { createApp } from '../app';
import { signToken, hashPassword } from '../lib/auth';
import { transitionOrder, processRefundDueOrders, expireStaleOnlineOrders } from '../lib/order-lifecycle';

describe.skipIf(!process.env.TEST_DATABASE_URL)('Marketplace commerce', () => {
  const app = createApp();
  const buyer = randomUUID(), owner = randomUUID(), vendor = randomUUID(),
        product = randomUUID(), address = randomUUID();
  const token = signToken({ sub: buyer, role: 'CUSTOMER', email: buyer + '@test.invalid' });
  const sellerToken = signToken({ sub: owner, role: 'SELLER', email: owner + '@test.invalid' });
  const H = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  let order = '';
  let quoteHash = '';
  const body = { vendorId: vendor, addressId: address, paymentMethod: 'COD', items: [{ productId: product, quantity: 2 }] };

  const quote = () => request(app).post('/api/orders/quote').auth(token, { type: 'bearer' }).send(body);
  const place = () => request(app).post('/api/orders').auth(token, { type: 'bearer' })
    .send({ ...body, quoteHash, idempotencyKey: randomUUID() });

  afterEach(() => vi.unstubAllGlobals());

  beforeAll(async () => {
    const passwordHash = await hashPassword('integration-test-password');
    await prisma.user.createMany({
      data: [buyer, owner].map(id => ({
        id, email: id + '@test.invalid', name: 'Mkt test',
        phone: id, passwordHash, role: id === owner ? 'SELLER' : 'CUSTOMER',
      })),
    });
    await prisma.vendor.create({
      data: {
        id: vendor, ownerId: owner, name: 'Mkt seller', tagline: '', description: '',
        type: 'FMCG_DISTRIBUTOR', imageUrl: '', coverUrl: '', area: 'Test', city: 'Hyderabad',
        pincode: '500081', serviceablePincodesJson: '["500081","500032"]', commissionRate: 0, isApproved: true,
      },
    });
    await prisma.product.create({
      data: { id: product, vendorId: vendor, name: 'Mkt item', description: '', imageUrl: '', price: 200, gstRate: 5, stockQuantity: 10 },
    });
    await prisma.address.create({
      data: { id: address, userId: buyer, label: 'Home', fullAddress: 'Flat 1', area: 'Test', city: 'Hyderabad', pincode: '500032' },
    });
  });

  beforeEach(async () => {
    // Ledger credits outlive orders, so isolate each scenario for this test vendor.
    await prisma.sellerLedgerEntry.deleteMany({ where: { vendorId: vendor } });
    await prisma.order.deleteMany({ where: { vendorId: vendor } });
    await prisma.product.update({ where: { id: product }, data: { price: 200, stockQuantity: 10, maxOrderQuantity: null } });
    await prisma.review.deleteMany({ where: { productId: product } });
    await prisma.address.update({ where: { id: address }, data: { pincode: '500032' } });
  });

  afterAll(async () => {
    await prisma.order.deleteMany({ where: { vendorId: vendor } });
    await prisma.vendor.deleteMany({ where: { id: vendor } });
    await prisma.user.deleteMany({ where: { id: { in: [buyer, owner] } } });
    await prisma.$disconnect();
  });

  it('excludes unavailable online payment before any stock or order mutation', async () => {
    const methods = await request(app).get('/api/orders/payment-methods');
    expect(methods.body.methods).toEqual(['COD']);
    await request(app).post('/api/orders').auth(token, { type: 'bearer' })
      .send({ ...body, paymentMethod: 'UPI', quoteHash: '0'.repeat(64), idempotencyKey: randomUUID() }).expect(503);
    expect(await prisma.order.count({ where: { vendorId: vendor } })).toBe(0);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: product } })).stockQuantity).toBe(10);
  });

  it('uses the configured delivery pincodes for discovery and checkout', async () => {
    for (const path of ['/api/catalog/home', '/api/catalog/search?q=Mkt', '/api/catalog/products']) {
      const lookup = async (pincode: string) => {
        const r = await request(app).get(path).query({ city: 'hyderabad', pincode }).expect(200);
        return JSON.stringify(r.body);
      };
      expect(await lookup('500032')).toContain(vendor);
      expect(await lookup('999999')).not.toContain(vendor);
    }
  });

  async function webhook(event: string, payload: Record<string, unknown>) {
    const raw = JSON.stringify({ event, payload });
    return request(app).post('/payments/webhook').set('Content-Type', 'application/json')
      .set('x-razorpay-signature', createHmac('sha256', 'local-webhook-test').update(raw).digest('hex')).send(raw);
  }

  it('opens a hosted payment link and accepts the captured payment once', async () => {
    const { env } = await import('../lib/env');
    const previous = [env.razorpayKeyId, env.razorpayKeySecret];
    vi.stubEnv('REQUIRE_ONLINE_PAYMENTS', 'true');
    env.razorpayKeyId = env.razorpayKeySecret = 'local-provider-test';
    try {
      const basket = { ...body, paymentMethod: 'UPI' };
      const quoted = await request(app).post('/api/orders/quote').auth(token, { type: 'bearer' }).send(basket).expect(200);
      const amount = Math.round(quoted.body.quote.grandTotal * 100);
      const provider = vi.fn().mockResolvedValue(Response.json({ id: 'plink_fixture', short_url: 'https://example.invalid/pay', amount }));
      vi.stubGlobal('fetch', provider);
      const placement = { ...basket, quoteHash: quoted.body.quote.quoteHash, idempotencyKey: randomUUID() };
      const placed = await request(app).post('/api/orders').auth(token, { type: 'bearer' }).send(placement).expect(201);
      await request(app).post('/api/orders').auth(token, { type: 'bearer' }).send(placement).expect(200);
      expect(provider).toHaveBeenCalledTimes(1);
      expect(provider.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
      const id = placed.body.order.id;
      expect(placed.body.order.paymentUrl).toBe('https://example.invalid/pay');
      const payload = { payment_link: { entity: { id: 'plink_fixture', reference_id: id } },
        payment: { entity: { id: 'pay_' + id, amount, currency: 'INR', status: 'captured' } } };
      for (let i = 0; i < 2; i++) expect((await webhook('payment_link.paid', payload)).status).toBe(200);
      expect((await prisma.order.findUniqueOrThrow({ where: { id } })).paymentStatus).toBe('PAID');
      expect(await prisma.notificationOutbox.count({ where: { orderId: id, template: 'PAYMENT_RECEIVED' } })).toBe(1);
      for (const status of ['CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']) {
        await request(app).patch('/api/seller/orders/' + id + '/status').auth(sellerToken, { type: 'bearer' })
          .send({ status }).expect(200);
      }
    } finally {
      [env.razorpayKeyId, env.razorpayKeySecret] = previous;
      vi.unstubAllEnvs();
    }
  });

  it.each(['bound', 'cancelled', 'refund queued'])('defers an early capture until the payment link is resolved (%s)', async scenario => {
    quoteHash = (await quote()).body.quote.quoteHash;
    const id = (await place()).body.order.id;
    const linkId = 'plink_' + id, paymentId = 'pay_' + id;
    const pending = await prisma.order.update({ where: { id }, data: { paymentMethod: 'UPI' } });
    const amount = Math.round(pending.grandTotal * 100);
    const payload = { payment_link: { entity: { id: linkId, reference_id: id } },
      payment: { entity: { id: paymentId, amount, currency: 'INR', status: 'captured' } } };
    expect((await webhook('payment_link.paid', payload)).status).toBe(500);
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).paymentStatus).toBe('PENDING');
    expect(await prisma.paymentRefund.count({ where: { orderId: id } })).toBe(0);
    if (scenario === 'cancelled') {
      await transitionOrder({ id }, 'CANCELLED', 'Link creation failed');
    } else {
      await prisma.order.update({ where: { id }, data: { paymentLinkId: linkId } });
      if (scenario === 'refund queued') {
        await prisma.paymentRefund.create({ data: { paymentId, orderId: id, amountPaise: amount } });
      }
    }
    for (let i = 0; i < 2; i++) expect((await webhook('payment_link.paid', payload)).status).toBe(200);
    const paid = scenario === 'bound';
    expect(await prisma.order.findUniqueOrThrow({ where: { id } })).toMatchObject({
      paymentStatus: paid ? 'PAID' : 'REFUND_DUE', status: paid ? 'PLACED' : 'CANCELLED', paymentProviderRef: paymentId,
    });
    expect(await prisma.paymentRefund.count({ where: { orderId: id } })).toBe(paid ? 0 : 1);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: product } })).stockQuantity).toBe(paid ? 8 : 10);
  });

  it('leaves expired reservations to the scheduled worker when listing orders', async () => {
    quoteHash = (await quote()).body.quote.quoteHash;
    const id = (await place()).body.order.id;
    await prisma.order.update({ where: { id }, data: { paymentMethod: 'UPI', placedAt: new Date(Date.now() - 31 * 60_000) } });
    await request(app).get('/api/orders').auth(token, { type: 'bearer' }).expect(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('PLACED');
    expect((await prisma.product.findUniqueOrThrow({ where: { id: product } })).stockQuantity).toBe(8);
    await expireStaleOnlineOrders();
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('CANCELLED');
    expect((await prisma.product.findUniqueOrThrow({ where: { id: product } })).stockQuantity).toBe(10);
  });

  it('refuses to reopen an existing payment link when online payments are disabled', async () => {
    quoteHash = (await quote()).body.quote.quoteHash;
    const id = (await place()).body.order.id;
    await prisma.order.update({ where: { id }, data: {
      paymentMethod: 'UPI', paymentLinkId: 'plink_' + id, paymentUrl: 'https://example.invalid/pay',
    } });
    const retry = await request(app).post('/api/orders/' + id + '/pay').auth(token, { type: 'bearer' }).expect(503);
    expect(retry.body.paymentUrl).toBeUndefined();
  });

  it.each(['cancelled', 'wrong amount'])('refunds a %s capture once and waits for provider confirmation', async (scenario) => {
    quoteHash = (await quote()).body.quote.quoteHash;
    const id = (await place()).body.order.id;
    const linkId = 'link_' + id, paymentId = 'pay_' + id;
    await prisma.order.update({ where: { id }, data: { paymentMethod: 'UPI', paymentLinkId: linkId } });
    if (scenario === 'cancelled') await transitionOrder({ id }, 'CANCELLED', 'Buyer cancelled');
    const payload = { payment_link: { entity: { id: linkId, reference_id: id } },
      payment: { entity: { id: paymentId, currency: 'INR', status: 'captured', amount: 12345 } } };
    for (let i = 0; i < 2; i++) expect((await webhook('payment_link.paid', payload)).status).toBe(200);
    expect(await prisma.order.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: 'CANCELLED', refundAmount: 123.45, paymentStatus: 'REFUND_DUE',
    });
    expect((await prisma.product.findUniqueOrThrow({ where: { id: product } })).stockQuantity).toBe(10);
    expect(await prisma.paymentRefund.count({ where: { orderId: id } })).toBe(1);
    const refundId = 'rfnd_' + id;
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ id: refundId, status: 'pending' }));
    vi.stubGlobal('fetch', fetchMock);
    const { env } = await import('../lib/env');
    const previous = [env.razorpayKeyId, env.razorpayKeySecret];
    try {
      env.razorpayKeyId = env.razorpayKeySecret = 'local-provider-test';
      await processRefundDueOrders();
      expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
      expect(fetchMock.mock.calls[0][1].headers['X-Refund-Idempotency']).toBe('tamarin-' + paymentId);
      expect(JSON.parse(fetchMock.mock.calls[0][1].body).amount).toBe(12345);
      expect((await prisma.order.findUniqueOrThrow({ where: { id } })).paymentStatus).toBe('REFUND_DUE');
      await webhook('refund.processed', { refund: { entity: { id: refundId, payment_id: paymentId, amount: 12345 } } });
      await processRefundDueOrders();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect((await prisma.order.findUniqueOrThrow({ where: { id } })).paymentStatus).toBe('REFUNDED');
    } finally { [env.razorpayKeyId, env.razorpayKeySecret] = previous; }
  });

  it('runs a new store through approval, publication, delivery and earnings using the public API', async () => {
    const merchant = randomUUID(), admin = randomUUID(), category = randomUUID();
    const passwordHash = await hashPassword('local-test-only');
    await prisma.user.createMany({ data: [merchant, admin].map(id => ({
      id, email: id + '@test.invalid', name: 'Test account', phone: id, passwordHash,
      role: id === admin ? 'ADMIN' : 'CUSTOMER',
    })) });
    await prisma.shopCategory.create({ data: { id: category, name: 'Pickles', description: '', iconKey: '', colorHex: '', imageUrl: '' } });
    const adminToken = signToken({ sub: admin, role: 'ADMIN', email: admin + '@test.invalid' });
    const buyerToken = signToken({ sub: merchant, role: 'CUSTOMER', email: merchant + '@test.invalid' });
    let store: string | undefined;
    try {
      const opened = await request(app).post('/api/buyer/open-business').auth(buyerToken, { type: 'bearer' })
        .send({ businessName: 'Pilot Pickles', area: 'Test area', city: 'Hyderabad', businessAddress: 'Pilot street', pincode: '500081' }).expect(201);
      store = opened.body.business.id;
      const partner = opened.body.token;
      const photo = await request(app).post('/api/media/upload').auth(partner, { type: 'bearer' })
        .send({ filename: 'pickle jar.png', dataBase64: H }).expect(201);
      await request(app).get(new URL(photo.body.url).pathname).expect(200).expect('Content-Type', /image/);
      await request(app).patch('/api/seller/store').auth(partner, { type: 'bearer' })
        .send({ imageUrl: photo.body.url, serviceablePincodes: ['500032'] }).expect(200);
      const item = await request(app).post('/api/seller/products').auth(partner, { type: 'bearer' })
        .send({ name: 'Pilot jar', description: 'Mango pickle jar', price: 100, categoryId: category, imageUrl: photo.body.url, stockQuantity: 4 }).expect(201);
      await request(app).get('/api/catalog/products/' + item.body.product.id).expect(404);
      const inbox = await request(app).get('/api/seller-applications').auth(adminToken, { type: 'bearer' }).expect(200);
      const application = inbox.body.applications.find((a: { businessName: string }) => a.businessName === 'Pilot Pickles');
      await request(app).patch('/api/seller-applications/' + application.id + '/status').auth(adminToken, { type: 'bearer' })
        .send({ status: 'APPROVED', adminNotes: 'Reviewed' }).expect(200);
      const discovery = await request(app).get('/api/catalog/search').query({ q: 'Pilot jar', pincode: '500032', city: 'Hyderabad' }).expect(200);
      expect(discovery.body.products[0].id).toBe(item.body.product.id);
      const basket = { vendorId: store, addressId: address, items: [{ productId: item.body.product.id, quantity: 2 }] };
      const quoted = await request(app).post('/api/orders/quote').auth(token, { type: 'bearer' }).send(basket).expect(200);
      const placed = await request(app).post('/api/orders').auth(token, { type: 'bearer' })
        .send({ ...basket, quoteHash: quoted.body.quote.quoteHash, idempotencyKey: randomUUID() }).expect(201);
      for (const status of ['CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']) {
        await request(app).patch('/api/seller/orders/' + placed.body.order.id + '/status').auth(partner, { type: 'bearer' })
          .send({ status, cashCollected: status === 'DELIVERED' }).expect(200);
      }
      const detail = await request(app).get('/api/orders/' + placed.body.order.id).auth(token, { type: 'bearer' }).expect(200);
      expect(detail.body.order.status).toBe('DELIVERED');
      const dashboard = await request(app).get('/api/seller/dashboard').auth(partner, { type: 'bearer' }).expect(200);
      expect(dashboard.body.stats.netEarnings).toBe(180);
    } finally {
      if (store) {
        await prisma.order.deleteMany({ where: { vendorId: store } });
        await prisma.sellerApplication.deleteMany({ where: { vendorId: store } });
        await prisma.vendor.deleteMany({ where: { id: store } });
      }
      await prisma.shopCategory.delete({ where: { id: category } });
      await prisma.user.deleteMany({ where: { id: { in: [merchant, admin] } } });
    }
  });

  it('serves the wider serviceable pincodes, not just the seller pincode', async () => {
    const q = await quote();
    expect(q.status).toBe(200);
    quoteHash = q.body.quote.quoteHash;
  });

  it('refuses a pincode outside the serviceable list', async () => {
    await prisma.address.update({ where: { id: address }, data: { pincode: '999999' } });
    const q = await quote();
    expect(q.status).toBe(400);
  });

  it('places, delivers, keeps the ledger and assigns an invoice number', async () => {
    quoteHash = (await quote()).body.quote.quoteHash;
    const placed = await place();
    expect(placed.status).toBe(201);
    order = placed.body.order.id;
    expect(placed.body.order.paymentMethod).toBe('COD');

    await transitionOrder({ id: order }, 'CONFIRMED', 'ok');
    await transitionOrder({ id: order }, 'PREPARING', 'ok');
    await transitionOrder({ id: order }, 'OUT_FOR_DELIVERY', 'ok');
    await transitionOrder({ id: order }, 'DELIVERED', 'ok');

    const after = await prisma.order.findUniqueOrThrow({ where: { id: order } });
    expect(after.status).toBe('DELIVERED');
    expect(after.paymentStatus).toBe('PAID');
    expect(after.invoiceNumber).toMatch(/^NL-\d{4}-\d{6}$/);

    const inbox = await request(app).get('/api/buyer/notifications').auth(token, { type: 'bearer' }).expect(200);
    const updates = inbox.body.notifications.filter((n: { orderId: string }) => n.orderId === order);
    expect(updates.map((n: { template: string }) => n.template).sort()).toEqual([
      'ORDER_CONFIRMED', 'ORDER_DELIVERED', 'ORDER_OUT_FOR_DELIVERY', 'ORDER_PLACED', 'ORDER_PREPARING',
    ]);
    expect(await prisma.notificationOutbox.count({ where: { orderId: order, channel: 'IN_APP', status: 'SENT' } })).toBe(5);
    const sellerInbox = await request(app).get('/api/buyer/notifications').auth(sellerToken, { type: 'bearer' }).expect(200);
    expect(sellerInbox.body.notifications).toEqual([]);

    const ledger = await prisma.sellerLedgerEntry.findFirst({ where: { vendorId: vendor, orderId: order } });
    expect(ledger).not.toBeNull();
    // 10 percent commission on the 400 item total: seller keeps 360
    expect(ledger!.amount).toBe(360);

    const earnings = await request(app).get('/api/seller/earnings').auth(sellerToken, { type: 'bearer' });
    expect(earnings.status).toBe(200);
    expect(earnings.body.totalEarnings).toBe(360);
    expect(earnings.body.entries[0].orderId).toBe(order);

    const invoice = await request(app).get(`/api/orders/${order}/invoice`).auth(token, { type: 'bearer' });
    expect(invoice.status).toBe(200);
    expect(invoice.text).toContain(after.invoiceNumber!);
    expect(invoice.text).toContain('Mkt item');
  });

  it('lets the buyer review a delivered item exactly once and updates aggregates', async () => {
    quoteHash = (await quote()).body.quote.quoteHash;
    const placed = await place();
    expect(placed.status).toBe(201);
    for (const st of ['CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']) {
      await transitionOrder({ id: placed.body.order.id }, st as never, 'ok');
    }
    const lines = await prisma.orderItem.findMany({ where: { orderId: placed.body.order.id } });
    const orderItemId = lines[0].id;
    const forbidden = await request(app).post(`/api/reviews/product/${product}`).auth(sellerToken, { type: 'bearer' })
      .send({ orderItemId, rating: 5, body: 'nice' });
    expect(forbidden.status).toBe(403);

    const first = await request(app).post(`/api/reviews/product/${product}`).auth(token, { type: 'bearer' })
      .send({ orderItemId, rating: 4, body: 'very good pickle', title: 'tasty' });
    expect(first.status).toBe(201);

    const again = await request(app).post(`/api/reviews/product/${product}`).auth(token, { type: 'bearer' })
      .send({ orderItemId, rating: 1, body: 'second try' });
    expect(again.status).toBe(409);

    const list = await request(app).get(`/api/reviews/product/${product}`);
    expect(list.status).toBe(200);
    expect(list.body.summary.count).toBe(1);
    expect(list.body.summary.average).toBe(4);
    expect(list.body.reviews[0].body).toBe('very good pickle');

    const prod = await prisma.product.findUniqueOrThrow({ where: { id: product } });
    expect(prod.reviewCount).toBe(1);
    expect(prod.rating).toBe(4);
  });

  it('accepts a valid image upload and refuses non-image bytes', async () => {
    const good = await request(app).post('/api/media/upload').auth(sellerToken, { type: 'bearer' })
      .send({ filename: 'pickle jar.png', dataBase64: H });
    expect(good.status).toBe(201);
    expect(good.body.url).toMatch(/\/media\/.+\.png$/);

    const fake = Buffer.from('this is not an image at all, just plain text bytes repeated many times over to pass the minimum size rule......').toString('base64');
    const bad = await request(app).post('/api/media/upload').auth(sellerToken, { type: 'bearer' })
      .send({ filename: 'notes.txt', dataBase64: fake });
    expect(bad.status).toBe(415);

    const anon = await request(app).post('/api/media/upload').send({ filename: 'x.png', dataBase64: H });
    expect(anon.status).toBe(401);
  });

  it('cancels and restores stock', async () => {
    quoteHash = (await quote()).body.quote.quoteHash;
    const placed = await place();
    expect(placed.status).toBe(201);
    const before = (await prisma.product.findUniqueOrThrow({ where: { id: product } })).stockQuantity;
    expect(before).toBe(8);
    const cancel = await request(app).post(`/api/orders/${placed.body.order.id}/cancel`).auth(token, { type: 'bearer' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe('CANCELLED');
    expect(cancel.body.order.paymentStatus).toBe('CANCELLED');
    const after = (await prisma.product.findUniqueOrThrow({ where: { id: product } })).stockQuantity;
    expect(after).toBe(10);
  });
});
