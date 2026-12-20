import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { verifyWebhookSignature } from '../lib/payments';
import { getIo } from '../socket';
import { serializeOrder } from '../lib/serializers';
import { completeRefund, recordCapture } from '../lib/order-lifecycle';
import { logger } from '../lib/logger';

export const paymentsRouter = Router();

/**
 * Razorpay webhook. The raw body is required for signature verification, so
 * this router is mounted with express.raw() before the JSON body parser in
 * app.ts. Reference id on every link we create is the Tamarin order id.
 *
 * Processing happens BEFORE the 200 response: if we crash mid-processing,
 * Razorpay sees the failure and retries. Only well-formed, signature-valid
 * events get a 200; processing errors return 500 so no payment is lost.
 */
paymentsRouter.post('/webhook', async (req, res) => {
  const raw = req.body as Buffer;
  const signature = req.header('x-razorpay-signature');
  if (!Buffer.isBuffer(raw) || !verifyWebhookSignature(raw, signature)) {
    res.status(401).json({ error: 'Invalid signature' });
    return;
  }

  let event: {
    event: string;
    payload?: {
      payment_link?: { entity?: { id?: string; reference_id?: string; status?: string; amount?: number } };
      payment?: { entity?: { id?: string; status?: string; amount?: number; currency?: string } };
      refund?: { entity?: { id: string; payment_id: string; amount: number; status: string } };
    };
  };
  try {
    event = JSON.parse(raw.toString('utf8'));
  } catch {
    logger.warn('Razorpay webhook: malformed JSON after valid signature');
    res.json({ ok: true });
    return;
  }

  try {
    if (event.event === 'refund.processed') {
      const refund = event.payload?.refund?.entity;
      if (!refund?.id || !refund.payment_id || !refund.amount) throw new Error('Incomplete refund event');
      await completeRefund(refund.payment_id, refund.id, refund.amount);
      res.json({ ok: true });
      return;
    }
    const link = event.payload?.payment_link?.entity;
    const payment = event.payload?.payment?.entity;
    const orderId = link?.reference_id;
    if (!orderId || !link?.id) {
      res.json({ ok: true });
      return;
    }
    const order = await prisma.order.findUnique({ where: { id: orderId } });
    if (!order) {
      logger.warn({ orderId }, 'Razorpay webhook for unknown order');
      res.json({ ok: true });
      return;
    }

    if (event.event === 'payment_link.paid' && payment?.id) {
      if (payment.status !== 'captured' || payment.currency !== 'INR' || !payment.amount) {
        throw new Error('Expected a captured INR payment');
      }
      if (await recordCapture(order.id, link.id, payment.id, payment.amount)) {
        const payload = serializeOrder(
          await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { items: true, events: true, vendor: true, address: true } }),
        );
        getIo()?.to('user:' + order.customerId).emit('order:updated', payload);
        if (order.vendorId) {
          const vendor = await prisma.vendor.findUnique({ where: { id: order.vendorId }, select: { ownerId: true } });
          if (vendor?.ownerId) getIo()?.to('user:' + vendor.ownerId).emit('order:updated', payload);
        }
      }
      res.json({ ok: true });
      return;
    }

    if (event.event === 'payment_link.payment.failed') {
      await prisma.order.updateMany({
        where: { id: order.id, paymentLinkId: link.id, status: 'PLACED', paymentStatus: 'PENDING' },
        data: { paymentStatus: 'FAILED' },
      });
      res.json({ ok: true });
      return;
    }

    res.json({ ok: true });
  } catch (err) {
    // Processing failed AFTER a valid signature: respond 500 so Razorpay
    // retries this event instead of silently dropping a payment.
    logger.error({ err, event: event.event }, 'Razorpay webhook processing failed');
    res.status(500).json({ error: 'Webhook processing failed' });
  }
});
