import { createHash, randomUUID } from 'crypto';
import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { serializeOrder, serializeAddress, serializeProduct } from '../lib/serializers';
import { AuthedRequest, requireAuth } from '../middleware/auth';
import { getIo } from '../socket';
import { parseWholesaleTiers, priceForQuantity, safeJsonArray } from '../lib/marketplace';
import { orderInclude, transitionOrder } from '../lib/order-lifecycle';
import { computeCouponDiscountPaise, fromPaise, toPaise, totals, totalsPaise } from '../lib/pricing';
import { createPaymentLink, onlinePaymentsConfigured } from '../lib/payments';
import { logger } from '../lib/logger';
import { queueNotification } from '../lib/notify';

export const ordersRouter = Router();
ordersRouter.get('/payment-methods', (_req, res) => {
  res.json({ methods: onlinePaymentsConfigured() ? ['COD', 'UPI'] : ['COD'] });
});
ordersRouter.use(requireAuth);

const gstinRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

const placeSchema = z.object({
  vendorId: z.string().min(1).max(100),
  addressId: z.string().min(1).max(100),
  paymentMethod: z.enum(['COD', 'UPI', 'CARD', 'WALLET']).default('COD'),
  notes: z.string().max(500).optional(),
  fulfillmentMode: z.enum(['LOCAL_DELIVERY', 'SELF_PICKUP']).default('LOCAL_DELIVERY'),
  scheduledFor: z.coerce.date().optional(),
  couponCode: z.string().trim().min(2).max(40).transform(s => s.toUpperCase()).optional(),
  invoiceRequired: z.boolean().default(false),
  buyerGstin: z.string().trim().toUpperCase().regex(gstinRegex, 'Enter a valid 15-character GSTIN').optional(),
  items: z.array(z.object({
    productId: z.string().min(1).max(100),
    quantity: z.number().int().min(1).max(10000),
    selectedSize: z.string().max(50).optional(),
    specialInstructions: z.string().max(500).optional(),
  })).min(1).max(100),
}).strict();

type Input = z.infer<typeof placeSchema>;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c));
const fail = (message: string, status = 400): never => { throw Object.assign(new Error(message), { status }); };

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 100) / 100;
}

async function quote(tx: Prisma.TransactionClient, customerId: string, body: Input) {
  if (body.paymentMethod !== 'COD' && !onlinePaymentsConfigured()) {
    fail('Online payment is unavailable. Please choose cash on delivery.', 503);
  }
  const customer = await tx.user.findUnique({ where: { id: customerId } });
  if (!customer || customer.deletedAt) fail('Account unavailable', 401);
  const vendor = await tx.vendor.findUnique({ where: { id: body.vendorId } });
  if (!vendor || !vendor.isApproved || !vendor.isOpen) return fail('Seller is unavailable');
  const modes = safeJsonArray(vendor.fulfillmentModesJson);
  if (body.fulfillmentMode === 'LOCAL_DELIVERY' && !modes.includes('LOCAL_DELIVERY')) {
    fail('Seller does not offer local delivery');
  }
  if (body.fulfillmentMode === 'SELF_PICKUP' && modes.length > 0 && !modes.includes('SELF_PICKUP') && !modes.includes('LOCAL_DELIVERY')) {
    fail('Seller does not offer pickup');
  }
  if (body.scheduledFor) {
    const now = Date.now();
    if (body.scheduledFor.getTime() < now + 15 * 60_000) fail('Scheduled time must be at least 15 minutes from now');
    if (body.scheduledFor.getTime() > now + 30 * 86_400_000) fail('Scheduled time cannot exceed 30 days ahead');
  }
  const address = await tx.address.findFirst({ where: { id: body.addressId, userId: customerId } });
  if (!address) return fail('Choose a valid delivery address');
  if (body.fulfillmentMode === 'LOCAL_DELIVERY') {
    if (address.city.trim().toLowerCase() !== vendor.city.trim().toLowerCase()) fail('This seller does not deliver to the selected city');
    const serviceable = safeJsonArray(vendor.serviceablePincodesJson).map(String);
    const pinOk = serviceable.length > 0 ? serviceable.includes(address.pincode) : Boolean(vendor.pincode && address.pincode === vendor.pincode);
    if (!pinOk) fail('This seller does not deliver to the selected pincode');
  }

  let buyerGstin = body.buyerGstin ?? null;
  if (body.invoiceRequired && !buyerGstin) {
    const bizProfile = await tx.businessBuyerProfile.findUnique({ where: { userId: customerId }, select: { gstin: true } });
    buyerGstin = bizProfile?.gstin ?? null;
  }

  const ids = [...new Set(body.items.map(i => i.productId))];
  const products = await tx.product.findMany({ where: { id: { in: ids }, vendorId: vendor.id } });
  if (products.length !== ids.length) fail('One or more items are unavailable');
  const quantities = new Map<string, number>();
  for (const item of body.items) quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);

  const lines = (() => {
    const merged = new Map<string, { item: Input['items'][number]; quantity: number }>();
    for (const item of body.items) {
      const key = item.productId + '|' + (item.selectedSize ?? '') + '|' + (item.specialInstructions ?? '');
      const existing = merged.get(key);
      if (existing) existing.quantity += item.quantity;
      else merged.set(key, { item, quantity: item.quantity });
    }
    return [...merged.values()].map(({ item, quantity }) => {
      const product = products.find(p => p.id === item.productId)!;
      if (!product.isAvailable || (product.expiryDate && product.expiryDate <= new Date())) fail(product.name + ' is unavailable');
      if (quantity < product.minOrderQuantity ||
          (product.casePackQuantity && quantity % product.casePackQuantity !== 0)) fail(product.name + ': check minimum quantity and case pack');
      if (product.maxOrderQuantity && quantity > product.maxOrderQuantity) fail(product.name + ': maximum quantity exceeded');
      if (product.stockQuantity != null && quantity > product.stockQuantity) fail(product.name + ': insufficient stock');
      const sizes = safeJsonArray(product.sizesJson);
      if ((sizes.length && !sizes.includes(item.selectedSize ?? '')) || (!sizes.length && item.selectedSize)) fail(product.name + ': select a valid size');
      const unitPricePaise = toPaise(priceForQuantity(product.price, quantity, parseWholesaleTiers(product.wholesaleTiersJson)));
      const unitPrice = fromPaise(unitPricePaise);
      const gstRate = product.gstRate ?? 0;
      if (product.mrp != null && unitPrice > product.mrp) fail(product.name + ': price exceeds MRP');
      const lineTaxPaise = Math.round((unitPricePaise * quantity * gstRate) / (100 + gstRate));
      return {
        productId: product.id, productName: product.name, productImage: product.imageUrl,
        unitPrice, unitPricePaise, quantity, unitLabel: product.unitLabel,
        hsnCode: product.hsnCode, gstRate,
        lineTax: fromPaise(lineTaxPaise), lineTaxPaise,
        selectedSize: item.selectedSize, specialInstructions: item.specialInstructions, isVeg: product.isVeg,
      };
    });
  })();

  const itemPaise = lines.reduce((sum, l) => sum + l.unitPricePaise * l.quantity, 0);
  let appliedCoupon: { id: string; code: string; discountPaise: number } | null = null;
  if (body.couponCode) {
    const now = new Date();
    const coupon = await tx.coupon.findUnique({ where: { code: body.couponCode } });
    if (!coupon || !coupon.isActive) return fail('Coupon not found or inactive');
    if (coupon.startsAt && coupon.startsAt > now) return fail('Coupon is not active yet');
    if (coupon.endsAt && coupon.endsAt < now) return fail('Coupon has expired');
    if (coupon.vendorId && coupon.vendorId !== vendor.id) return fail('Coupon does not apply to this seller');
    if (coupon.usageLimit != null && coupon.usedCount >= coupon.usageLimit) return fail('Coupon usage limit reached');
    if (coupon.perUserLimit != null) {
      const used = await tx.couponRedemption.count({ where: { couponId: coupon.id, userId: customerId } });
      if (used >= coupon.perUserLimit) return fail('You have already used this coupon');
    }
    const discountPaise = computeCouponDiscountPaise(coupon, itemPaise);
    if (discountPaise <= 0) return fail(`Minimum order of Rs ${coupon.minOrder} required for ${coupon.code}`);
    appliedCoupon = { id: coupon.id, code: coupon.code, discountPaise };
  }

  const distanceKm =
    body.fulfillmentMode === 'LOCAL_DELIVERY' && address.lat != null && address.lng != null
      ? haversineKm(vendor.lat, vendor.lng, address.lat, address.lng)
      : null;

  const amounts = totals(lines, vendor.freeDelivery, {
    discountPaise: appliedCoupon?.discountPaise ?? 0,
    fulfillmentMode: body.fulfillmentMode,
    distanceKm,
  });
  if (vendor.minOrder != null && amounts.itemTotal < vendor.minOrder) fail('Minimum order is Rs ' + vendor.minOrder);
  const addressSnapshot = serializeAddress(address);
  const quoteHash = hash({
    body, lines, amounts, address: addressSnapshot,
    sellerGstin: vendor.gstin, buyerGstin, couponCode: appliedCoupon?.code ?? null,
  });
  return {
    vendor, address, addressSnapshot, products, quantities, lines, amounts,
    appliedCoupon, buyerGstin, distanceKm, quoteHash,
  };
}

async function createSingleOrder(
  tx: Prisma.TransactionClient,
  customerId: string,
  body: Input,
  idempotencyKey: string,
  quoteHash: string,
  checkoutGroupId?: string,
) {
  const result = await quote(tx, customerId, body);
  if (result.quoteHash !== quoteHash) fail('Prices or availability changed. Review your order again.', 409);

  for (const product of result.products) {
    if (product.stockQuantity == null) continue;
    const quantity = result.quantities.get(product.id)!;
    const updated = await tx.product.updateMany({
      where: { id: product.id, stockQuantity: { gte: quantity }, isAvailable: true },
      data: { stockQuantity: { decrement: quantity } },
    });
    if (updated.count !== 1) fail('Stock changed. Review your order again.', 409);
  }

  if (result.appliedCoupon) {
    const couponRow = await tx.coupon.findUnique({
      where: { id: result.appliedCoupon.id },
      select: { usageLimit: true, usedCount: true, isActive: true },
    });
    if (!couponRow || !couponRow.isActive || (couponRow.usageLimit != null && couponRow.usedCount >= couponRow.usageLimit)) {
      return fail('Coupon usage limit reached.', 409);
    }
    const couponUpdated = await tx.coupon.updateMany({
      where: {
        id: result.appliedCoupon.id,
        isActive: true,
        ...(couponRow.usageLimit != null ? { usedCount: { lt: couponRow.usageLimit } } : {}),
      },
      data: { usedCount: { increment: 1 } },
    });
    if (couponUpdated.count !== 1) return fail('Coupon is no longer available.', 409);
  }

  const created = await tx.order.create({
    data: {
      customerId,
      vendorId: result.vendor.id,
      addressId: result.address.id,
      addressSnapshotJson: JSON.stringify(result.addressSnapshot),
      idempotencyKey,
      requestHash: hash({ body, quoteHash }),
      checkoutGroupId: checkoutGroupId ?? null,
      paymentMethod: body.paymentMethod,
      paymentStatus: 'PENDING',
      ...result.amounts,
      ...totalsPaise(result.amounts),
      couponCode: result.appliedCoupon?.code ?? null,
      fulfillmentMode: body.fulfillmentMode,
      scheduledFor: body.scheduledFor ?? null,
      deliveryDistanceKm: result.distanceKm,
      invoiceRequired: body.invoiceRequired,
      buyerGstin: result.buyerGstin,
      sellerGstin: result.vendor.gstin,
      notes: body.notes,
      estimatedDelivery:
        body.scheduledFor ??
        new Date(
          Date.now() +
            result.vendor.deliveryTimeMins * 60000 +
            Math.max(0, ...result.products.map(p => p.dispatchTimeDays ?? 0)) * 86400000,
        ),
      items: { create: result.lines },
      events: {
        create: {
          status: 'PLACED',
          message: body.fulfillmentMode === 'SELF_PICKUP' ? 'Pickup order placed' : 'Order placed',
        },
      },
    },
    include: orderInclude,
  });

  if (result.appliedCoupon) {
    await tx.couponRedemption.create({
      data: {
        couponId: result.appliedCoupon.id,
        userId: customerId,
        orderId: created.id,
        discountPaise: result.appliedCoupon.discountPaise,
      },
    });
  }

  await tx.vendor.update({ where: { id: result.vendor.id }, data: { orderCount: { increment: 1 } } });
  await queueNotification(tx, { userId: customerId, orderId: created.id, template: 'ORDER_PLACED' });
  return created;
}

ordersRouter.post('/quote', async (req: AuthedRequest, res, next) => {
  try {
    const body = placeSchema.parse(req.body);
    const result = await quote(prisma, req.user!.sub, body);
    res.json({
      quote: {
        ...result.amounts,
        ...totalsPaise(result.amounts),
        couponCode: result.appliedCoupon?.code ?? null,
        buyerGstin: result.buyerGstin,
        fulfillmentMode: body.fulfillmentMode,
        scheduledFor: body.scheduledFor?.toISOString() ?? null,
        deliveryDistanceKm: result.distanceKm,
        items: result.lines,
        quoteHash: result.quoteHash,
      },
    });
  } catch (e) { next(e); }
});

/** Multi-seller batch checkout: validates and places one order per seller in a shared checkout group. */
ordersRouter.post('/batch', async (req: AuthedRequest, res, next) => {
  try {
    const schema = z.object({
      idempotencyKey: z.string().uuid(),
      orders: z.array(z.object({
        quoteHash: z.string().regex(/^[a-f0-9]{64}$/),
        order: placeSchema,
      })).min(1).max(10),
    });
    const parsed = schema.parse(req.body);
    const customerId = req.user!.sub;
    const checkoutGroupId = parsed.idempotencyKey;

    const createdOrders = await prisma.$transaction(async tx => {
      const results = [];
      for (const [idx, entry] of parsed.orders.entries()) {
        const subKey = createHash('sha256').update(`${checkoutGroupId}:${idx}:${entry.order.vendorId}`).digest('hex');
        const formattedKey = `${subKey.slice(0, 8)}-${subKey.slice(8, 12)}-4${subKey.slice(13, 16)}-8${subKey.slice(17, 20)}-${subKey.slice(20, 32)}`;
        results.push(await createSingleOrder(tx, customerId, entry.order, formattedKey, entry.quoteHash, checkoutGroupId));
      }
      return results;
    }, { isolationLevel: 'Serializable' });

    const serialized = createdOrders.map(order => {
      const payload = serializeOrder(order);
      getIo()?.to('user:' + customerId).emit('order:updated', payload);
      if (order.vendor.ownerId) getIo()?.to('user:' + order.vendor.ownerId).emit('order:new', payload);
      return payload;
    });
    res.status(201).json({ checkoutGroupId, orders: serialized });
  } catch (e) { next(e); }
});

ordersRouter.post('/', async (req: AuthedRequest, res, next) => {
  try {
    const { idempotencyKey, quoteHash, ...raw } = z.object({
      idempotencyKey: z.string().uuid(), quoteHash: z.string().regex(/^[a-f0-9]{64}$/),
    }).passthrough().parse(req.body);
    const body = placeSchema.parse(raw);
    const customerId = req.user!.sub;
    const requestHash = hash({ body, quoteHash });
    const key = { customerId_idempotencyKey: { customerId, idempotencyKey } };
    const replay = async () => {
      const previous = await prisma.order.findUnique({ where: key, include: orderInclude });
      if (previous && previous.requestHash !== requestHash) fail('Checkout key was already used for a different request', 409);
      return previous;
    };
    const previous = await replay();
    if (previous) { res.json({ order: serializeOrder(previous) }); return; }
    let order;
    try {
      order = await prisma.$transaction(
        tx => createSingleOrder(tx, customerId, body, idempotencyKey, quoteHash),
        { isolationLevel: 'Serializable' },
      );
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(e.code)) {
        const existing = await replay();
        if (existing) { res.json({ order: serializeOrder(existing) }); return; }
      }
      throw e;
    }
    if (body.paymentMethod !== 'COD') {
      try {
        const customer = await prisma.user.findUnique({ where: { id: customerId }, select: { name: true, phone: true, email: true } });
        const link = await createPaymentLink({
          orderId: order.id,
          amountPaise: order.grandTotalPaise ?? Math.round(order.grandTotal * 100),
          customerName: customer?.name ?? 'Tamarin customer',
          customerPhone: customer?.phone ?? '',
          customerEmail: customer?.email ?? '',
          description: `Tamarin order ${order.id.slice(0, 8)}`,
        });
        const claimed = await prisma.order.updateMany({
          where: { id: order.id, status: 'PLACED', paymentStatus: 'PENDING', paymentLinkId: null },
          data: { paymentLinkId: link.linkId, paymentUrl: link.shortUrl, paymentProvider: 'razorpay' },
        });
        order = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: orderInclude });
        if (claimed.count !== 1) {
          logger.warn({ orderId: order.id }, 'Duplicate payment link created concurrently; keeping the bound link');
        }
      } catch (e) {
        const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
        if (!current.paymentLinkId && current.status === 'PLACED') {
          await transitionOrder({ id: order.id, paymentLinkId: null }, 'CANCELLED', 'Cancelled: payment link could not be created');
        }
        throw e;
      }
    }
    const payload = serializeOrder(order);
    getIo()?.to('user:' + customerId).emit('order:updated', payload);
    if (order.vendor.ownerId) getIo()?.to('user:' + order.vendor.ownerId).emit('order:new', payload);
    res.status(201).json({ order: payload });
  } catch (e) { next(e); }
});

ordersRouter.get('/', async (req: AuthedRequest, res, next) => {
  try {
    const page = z.coerce.number().int().min(1).max(10000).default(1).parse(req.query.page);
    const orders = await prisma.order.findMany({
      where: { customerId: req.user!.sub }, include: orderInclude,
      orderBy: [{ placedAt: 'desc' }, { id: 'desc' }], take: 50, skip: (page - 1) * 50,
    });
    res.json({ orders: orders.map(serializeOrder), page, hasMore: orders.length === 50 });
  } catch (e) { next(e); }
});

/** Check which items from a past order are still available for one-tap reorder. */
ordersRouter.get('/:id/reorder-preview', async (req: AuthedRequest, res, next) => {
  try {
    const order = await prisma.order.findFirst({
      where: { id: String(req.params.id), customerId: req.user!.sub },
      include: { items: { include: { product: true } }, vendor: true },
    });
    if (!order) { res.status(404).json({ error: 'Order not found' }); return; }
    const available: Array<{ product: ReturnType<typeof serializeProduct>; quantity: number; selectedSize: string | null }> = [];
    const unavailable: string[] = [];
    const vendorAvailable = order.vendor.isApproved && order.vendor.isOpen;
    for (const item of order.items) {
      const p = item.product;
      const expired = p.expiryDate != null && p.expiryDate <= new Date();
      const stockOk = p.stockQuantity == null || p.stockQuantity >= item.quantity;
      if (vendorAvailable && p.isAvailable && !expired && stockOk) {
        available.push({
          product: serializeProduct(p),
          quantity: item.quantity,
          selectedSize: item.selectedSize,
        });
      } else {
        unavailable.push(item.productName);
      }
    }
    res.json({ vendorId: order.vendorId, vendorAvailable, available, unavailable });
  } catch (e) { next(e); }
});

ordersRouter.get('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const order = await prisma.order.findFirst({
      where: { id: String(req.params.id), ...(req.user!.role === 'ADMIN' ? {} : {
        OR: [{ customerId: req.user!.sub }, { vendor: { ownerId: req.user!.sub } }],
      }) }, include: orderInclude,
    });
    if (!order) { res.status(404).json({ error: 'Order not found' }); return; }
    res.json({ order: serializeOrder(order) });
  } catch (e) { next(e); }
});

ordersRouter.post('/:id/pay', async (req: AuthedRequest, res, next) => {
  try {
    const order = await prisma.order.findFirst({
      where: { id: String(req.params.id), customerId: req.user!.sub }, include: orderInclude,
    });
    if (!order) { res.status(404).json({ error: 'Order not found' }); return; }
    if (order.paymentMethod === 'COD') { res.status(400).json({ error: 'Cash on delivery orders do not use online payment' }); return; }
    if (order.paymentStatus === 'PAID') { res.json({ paid: true, order: serializeOrder(order) }); return; }
    if (order.status !== 'PLACED' || !['PENDING', 'FAILED'].includes(order.paymentStatus)) {
      res.status(409).json({ error: 'Order changed. Refresh and try again.' }); return;
    }
    if (!onlinePaymentsConfigured()) {
      res.status(503).json({ error: 'Online payments are currently unavailable.' }); return;
    }
    if (order.paymentLinkId && order.paymentUrl) {
      res.json({ paid: false, paymentUrl: order.paymentUrl, order: serializeOrder(order) }); return;
    }
    const customer = await prisma.user.findUnique({ where: { id: req.user!.sub }, select: { name: true, phone: true, email: true } });
    const link = await createPaymentLink({
      orderId: order.id,
      amountPaise: order.grandTotalPaise ?? Math.round(order.grandTotal * 100),
      customerName: customer?.name ?? 'Tamarin customer',
      customerPhone: customer?.phone ?? '',
      customerEmail: customer?.email ?? '',
      description: `Tamarin order ${order.id.slice(0, 8)}`,
    });
    await prisma.order.updateMany({
      where: { id: order.id, paymentLinkId: null, status: 'PLACED', paymentStatus: { in: ['PENDING', 'FAILED'] } },
      data: { paymentLinkId: link.linkId, paymentUrl: link.shortUrl, paymentProvider: 'razorpay' },
    });
    const updated = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: orderInclude });
    if (updated.status !== 'PLACED') { res.status(409).json({ error: 'Order changed. Refresh and try again.' }); return; }
    res.json({ paid: updated.paymentStatus === 'PAID', paymentUrl: updated.paymentUrl, order: serializeOrder(updated) });
  } catch (e) { next(e); }
});

/** Printable GST-compliant tax invoice for a delivered order (with HSN, CGST/SGST split & buyer GSTIN). */
ordersRouter.get('/:id/invoice', async (req: AuthedRequest, res, next) => {
  try {
    const order = await prisma.order.findFirst({
      where: { id: String(req.params.id), ...(req.user!.role === 'ADMIN' ? {} : {
        OR: [{ customerId: req.user!.sub }, { vendor: { ownerId: req.user!.sub } }],
      }) }, include: orderInclude,
    });
    if (!order) { res.status(404).json({ error: 'Order not found' }); return; }
    if (order.status !== 'DELIVERED') { res.status(409).json({ error: 'Invoices are issued after delivery' }); return; }
    let invoiceNumber = order.invoiceNumber;
    if (!invoiceNumber) {
      invoiceNumber = await prisma.$transaction(async tx => {
        const counter = await tx.counter.upsert({
          where: { id: 'invoice' }, create: { id: 'invoice', value: 1 }, update: { value: { increment: 1 } },
        });
        const value = `TM-${new Date().getFullYear()}-${String(counter.value).padStart(6, '0')}`;
        await tx.order.update({ where: { id: order.id }, data: { invoiceNumber: value } });
        return value;
      });
    }
    const buyer = order.addressSnapshotJson ? JSON.parse(order.addressSnapshotJson) as Record<string, string> : {};
    const rows = order.items.map(i => {
      const lineTotal = i.unitPrice * i.quantity;
      const tax = i.lineTax ?? 0;
      const taxable = Math.max(0, lineTotal - tax);
      const halfTax = tax / 2;
      return `
        <tr>
          <td style="padding:6px">${escapeHtml(i.productName)}${i.selectedSize ? ` (${escapeHtml(i.selectedSize)})` : ''}</td>
          <td style="padding:6px;text-align:center">${escapeHtml(i.hsnCode || '-')}</td>
          <td style="padding:6px;text-align:center">${i.quantity}</td>
          <td style="padding:6px;text-align:right">&#8377;${taxable.toFixed(2)}</td>
          <td style="padding:6px;text-align:right">${((i.gstRate ?? 0) / 2).toFixed(1)}% (&#8377;${halfTax.toFixed(2)})</td>
          <td style="padding:6px;text-align:right">${((i.gstRate ?? 0) / 2).toFixed(1)}% (&#8377;${halfTax.toFixed(2)})</td>
          <td style="padding:6px;text-align:right">&#8377;${lineTotal.toFixed(2)}</td>
        </tr>`;
    }).join('');
    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Tax Invoice ${escapeHtml(invoiceNumber)}</title></head>
<body style="font-family:Arial,Helvetica,sans-serif;max-width:780px;margin:24px auto;color:#1a1a1a;padding:16px">
  <div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #00685E;padding-bottom:12px">
    <div>
      <h1 style="font-size:22px;margin:0;color:#00685E">Tamarin Tax Invoice</h1>
      <p style="color:#555;margin:4px 0 0">${escapeHtml(invoiceNumber)} &middot; ${order.placedAt.toISOString().slice(0, 10)}</p>
    </div>
    <div style="text-align:right;font-size:13px">
      <strong>Status:</strong> ${escapeHtml(order.paymentStatus)}<br>
      <strong>Mode:</strong> ${escapeHtml(order.fulfillmentMode.replaceAll('_', ' '))}
    </div>
  </div>
  <div style="margin-top:14px;font-size:14px;line-height:1.5">
    <p style="margin:4px 0"><strong>Sold by:</strong> ${escapeHtml(order.vendor.name)}${order.vendor.gstin ? ` &middot; GSTIN ${escapeHtml(order.vendor.gstin)}` : ' &middot; Unregistered / GSTIN not provided'}</p>
    ${order.vendor.supportPhone || order.vendor.supportEmail ? `<p style="margin:4px 0;color:#555">Support: ${escapeHtml(order.vendor.supportPhone ?? '')} ${escapeHtml(order.vendor.supportEmail ?? '')}</p>` : ''}
    <p style="margin:4px 0"><strong>Billed to:</strong> ${escapeHtml(buyer.label ?? 'Customer')}, ${escapeHtml(buyer.fullAddress ?? '')}, ${escapeHtml(buyer.city ?? '')} ${escapeHtml(buyer.pincode ?? '')}</p>
    ${order.buyerGstin ? `<p style="margin:4px 0"><strong>Buyer GSTIN:</strong> ${escapeHtml(order.buyerGstin)}</p>` : ''}
  </div>
  <table style="width:100%;border-collapse:collapse;margin-top:16px;font-size:13px">
    <thead><tr style="background:#f3f7f6;border-bottom:2px solid #333">
      <th style="text-align:left;padding:6px">Item</th>
      <th style="text-align:center;padding:6px">HSN</th>
      <th style="text-align:center;padding:6px">Qty</th>
      <th style="text-align:right;padding:6px">Taxable</th>
      <th style="text-align:right;padding:6px">CGST</th>
      <th style="text-align:right;padding:6px">SGST</th>
      <th style="text-align:right;padding:6px">Total</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <table style="width:100%;margin-top:16px;font-size:14px">
    <tr><td style="padding:3px 0">Item total (incl. GST)</td><td style="text-align:right">&#8377;${order.itemTotal.toFixed(2)}</td></tr>
    <tr><td style="padding:3px 0">Total GST included (CGST + SGST)</td><td style="text-align:right">&#8377;${order.tax.toFixed(2)}</td></tr>
    <tr><td style="padding:3px 0">Delivery</td><td style="text-align:right">&#8377;${order.deliveryFee.toFixed(2)}</td></tr>
    <tr><td style="padding:3px 0">Platform fee</td><td style="text-align:right">&#8377;${order.platformFee.toFixed(2)}</td></tr>
    ${order.discount > 0 ? `<tr><td style="padding:3px 0;color:#0a7d33">Coupon discount${order.couponCode ? ` (${escapeHtml(order.couponCode)})` : ''}</td><td style="text-align:right;color:#0a7d33">-&#8377;${order.discount.toFixed(2)}</td></tr>` : ''}
    <tr><td style="padding:8px 0;border-top:2px solid #333"><strong>Grand Total (${order.paymentMethod === 'COD' ? 'Cash on delivery' : escapeHtml(order.paymentMethod)})</strong></td>
        <td style="text-align:right;border-top:2px solid #333"><strong>&#8377;${order.grandTotal.toFixed(2)}</strong></td></tr>
  </table>
  <p style="color:#666;font-size:12px;margin-top:24px">Prices are GST-inclusive. CGST/SGST split assumes intra-state supply. Generated from delivered order ${escapeHtml(order.id)}.</p>
</body></html>`;
    res.type('html').send(html);
  } catch (e) { next(e); }
});

ordersRouter.post('/:id/cancel', async (req: AuthedRequest, res, next) => {
  try {
    const order = await transitionOrder(
      { id: String(req.params.id), customerId: req.user!.sub }, 'CANCELLED', 'Cancelled by customer', true,
    );
    const payload = serializeOrder(order);
    getIo()?.to('order:' + order.id).emit('order:updated', payload);
    if (order.vendor.ownerId) getIo()?.to('user:' + order.vendor.ownerId).emit('order:updated', payload);
    res.json({ order: payload });
  } catch (e) { next(e); }
});

ordersRouter.get('/:id/tracking', async (req: AuthedRequest, res, next) => {
  try {
    const order = await prisma.order.findFirst({
      where: { id: String(req.params.id), ...(req.user!.role === 'ADMIN' ? {} : {
        OR: [{ customerId: req.user!.sub }, { vendor: { ownerId: req.user!.sub } }],
      }) }, include: orderInclude,
    });
    if (!order) { res.status(404).json({ error: 'Order not found' }); return; }
    res.json({ order: serializeOrder(order), orderId: order.id, status: order.status,
      rider: { lat: order.riderLat, lng: order.riderLng } });
  } catch (e) { next(e); }
});

export { randomUUID };
