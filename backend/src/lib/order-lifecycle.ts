import { OrderStatus, Prisma } from '@prisma/client';
import { logger } from './logger';
import { env } from './env';
import { prisma } from './prisma';
import { queueNotification, type NotificationTemplate } from './notify';
import { fetchLink, fetchRefund, refundPayment } from './payments';

export const orderInclude = {
  items: true, events: { orderBy: { createdAt: 'asc' as const } }, vendor: true, address: true,
};
const transitions: Record<OrderStatus, OrderStatus[]> = {
  PLACED: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PREPARING', 'CANCELLED'],
  PREPARING: ['OUT_FOR_DELIVERY', 'CANCELLED'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
  DELIVERED: [], CANCELLED: [],
};
export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return transitions[from].includes(to);
}

const TEMPLATE_BY_STATUS: Partial<Record<OrderStatus, NotificationTemplate>> = {
  PLACED: 'ORDER_PLACED',
  CONFIRMED: 'ORDER_CONFIRMED',
  PREPARING: 'ORDER_PREPARING',
  OUT_FOR_DELIVERY: 'ORDER_OUT_FOR_DELIVERY',
  DELIVERED: 'ORDER_DELIVERED',
  CANCELLED: 'ORDER_CANCELLED',
};

/** Platform commission when the seller has no negotiated rate (percent of item total). */
export function commissionRateFor(vendorCommissionRate: number): number {
  return vendorCommissionRate > 0 ? vendorCommissionRate : env.platformCommissionRate;
}

export async function transitionOrder(
  where: Prisma.OrderWhereInput, status: OrderStatus, message: string, customer = false,
) {
  return prisma.$transaction(tx => transitionInTransaction(tx, where, status, message, customer));
}

async function transitionInTransaction(
  tx: Prisma.TransactionClient, where: Prisma.OrderWhereInput, status: OrderStatus, message: string, customer = false,
) {
    const order = await tx.order.findFirst({ where, include: { items: true, vendor: true } });
    if (!order) throw Object.assign(new Error('Order not found'), { status: 404 });
    if (!canTransition(order.status, status) || (customer && order.status !== 'PLACED')) {
      throw Object.assign(new Error('Order status has changed or this action is unavailable'), { status: 409 });
    }
    // Online orders must be PAID before the seller starts preparing them;
    // otherwise the order wedges at DELIVERED when payment never arrives.
    if (order.paymentMethod !== 'COD' && order.paymentStatus !== 'PAID' && status !== 'CANCELLED') {
      throw Object.assign(new Error('Payment is not complete for this order'), { status: 409 });
    }

    // Delivery implies cash collected for COD orders. Paid online orders are
    // already PAID via the webhook; unpaid online orders cannot be delivered.
    let paymentStatus: string | undefined;
    if (status === 'CANCELLED') {
      paymentStatus = order.paymentStatus === 'PAID' ? 'REFUND_DUE' : 'CANCELLED';
    } else if (status === 'DELIVERED') {
      if (order.paymentMethod !== 'COD' && order.paymentStatus !== 'PAID') {
        throw Object.assign(new Error('Payment is not complete for this order'), { status: 409 });
      }
      paymentStatus = 'PAID';
    }

    const result = await tx.order.updateMany({
      where: { id: order.id, status: order.status, paymentStatus: order.paymentStatus },
      data: {
        status,
        ...(paymentStatus ? { paymentStatus } : {}),
        // Record the refund debt inside the same transaction so a crash can
        // never leave a paid-cancelled order without a refund amount.
        ...(status === 'CANCELLED' && order.paymentStatus === 'PAID' ? { refundAmount: order.grandTotal } : {}),
      },
    });
    if (result.count !== 1) throw Object.assign(new Error('Order changed. Refresh and try again.'), { status: 409 });

    if (status === 'CANCELLED') {
      if (order.paymentStatus === 'PAID' && order.paymentProviderRef) {
        await tx.paymentRefund.upsert({
          where: { paymentId: order.paymentProviderRef }, update: {},
          create: { paymentId: order.paymentProviderRef, orderId: order.id, amountPaise: Math.round(order.grandTotal * 100) },
        });
      }
      for (const item of order.items) {
        await tx.product.updateMany({
          where: { id: item.productId, stockQuantity: { not: null } },
          data: { stockQuantity: { increment: item.quantity } },
        });
      }
      const redemptions = await tx.couponRedemption.findMany({ where: { orderId: order.id } });
      for (const redemption of redemptions) {
        await tx.coupon.updateMany({
          where: { id: redemption.couponId, usedCount: { gt: 0 } },
          data: { usedCount: { decrement: 1 } },
        });
      }
      if (redemptions.length) {
        await tx.couponRedemption.deleteMany({ where: { orderId: order.id } });
      }
    }

    if (status === 'DELIVERED') {
      // Seller settlement ledger: seller keeps the item total minus commission.
      const rate = commissionRateFor(order.vendor.commissionRate);
      const itemPaise = order.itemTotalPaise ?? Math.round(order.itemTotal * 100);
      const commissionPaise = Math.round((itemPaise * rate) / 100);
      const earningPaise = itemPaise - commissionPaise;
      if (earningPaise > 0) {
        await tx.sellerLedgerEntry.create({
          data: {
            vendorId: order.vendorId, orderId: order.id, type: 'ORDER_EARNING',
            amount: earningPaise / 100,
            amountPaise: earningPaise,
            note: `Order ${order.id.slice(0, 8)} (commission ${rate}%: Rs ${(commissionPaise / 100).toFixed(2)})`,
          },
        });
      }
      // Human-readable invoice number, assigned exactly once.
      if (!order.invoiceNumber) {
        const counter = await tx.counter.upsert({
          where: { id: 'invoice' }, create: { id: 'invoice', value: 1 }, update: { value: { increment: 1 } },
        });
        await tx.order.update({
          where: { id: order.id },
          data: { invoiceNumber: `NL-${new Date().getFullYear()}-${String(counter.value).padStart(6, '0')}` },
        });
      }
    }

    await tx.orderEvent.create({ data: { orderId: order.id, status, message } });
    await queueNotification(tx, {
      userId: order.customerId, orderId: order.id, template: TEMPLATE_BY_STATUS[status] ?? 'ORDER_PLACED',
    });
    return tx.order.findUniqueOrThrow({ where: { id: order.id }, include: orderInclude });

}

export async function recordCapture(orderId: string, linkId: string, paymentId: string, amountPaise: number) {
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) throw new Error('Invalid captured amount');
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order || order.paymentMethod === 'COD') throw new Error('Unknown online order');
    if (order.paymentProviderRef === paymentId && ['PAID', 'REFUND_DUE', 'REFUNDED'].includes(order.paymentStatus)) return;
    const bound = order.paymentLinkId === linkId;
    const payable = order.status === 'PLACED' && ['PENDING', 'FAILED'].includes(order.paymentStatus);
    // The signed callback can arrive while the link creation request is still in flight.
    // Let the provider retry after the link is bound or the order is cancelled.
    if (payable && !order.paymentLinkId) throw new Error('Payment link binding is pending');
    const refund = await tx.paymentRefund.findUnique({ where: { paymentId } });
    if (refund) {
      // A capture already queued for refund must never fund fulfillment on a replay.
      if (bound && payable) {
        await transitionInTransaction(tx, { id: orderId }, 'CANCELLED', 'Payment already submitted for refund');
        await tx.order.update({ where: { id: orderId }, data: {
          paymentStatus: refund.processed ? 'REFUNDED' : 'REFUND_DUE', paymentProvider: 'razorpay',
          paymentProviderRef: paymentId, refundAmount: refund.amountPaise / 100,
        } });
      }
      return;
    }
    if (bound && payable && Math.round(order.grandTotal * 100) === amountPaise) {
      await tx.order.update({ where: { id: orderId }, data: {
        paymentStatus: 'PAID', paidAt: new Date(), paymentProvider: 'razorpay', paymentProviderRef: paymentId,
      } });
      await queueNotification(tx, { userId: order.customerId, orderId, template: 'PAYMENT_RECEIVED' });
      return true;
    }
    await tx.paymentRefund.upsert({ where: { paymentId }, update: {}, create: { paymentId, orderId, amountPaise } });
    if (bound && payable) await transitionInTransaction(tx, { id: orderId }, 'CANCELLED', 'Incorrect payment amount received');
    if ((bound && payable) || (order.status === 'CANCELLED' && !order.paymentProviderRef)) {
      await tx.order.update({ where: { id: orderId }, data: {
        paymentStatus: 'REFUND_DUE', paymentProvider: 'razorpay', paymentProviderRef: paymentId, refundAmount: amountPaise / 100,
      } });
    }
  });
}

export async function completeRefund(paymentId: string, refundId: string, amount: number) {
  await prisma.$transaction(async tx => {
    const result = await tx.paymentRefund.updateMany({
      where: { paymentId, amountPaise: amount, OR: [{ providerRefundId: null }, { providerRefundId: refundId }] },
      data: { processed: true, providerRefundId: refundId },
    });
    if (result.count) await tx.order.updateMany({
      where: { paymentProviderRef: paymentId, paymentStatus: 'REFUND_DUE' }, data: { paymentStatus: 'REFUNDED' },
    });
  });
}

export async function processRefundDueOrders(): Promise<number> {
  const due = await prisma.paymentRefund.findMany({
    where: { processed: false }, orderBy: { updatedAt: 'asc' }, take: 10,
  });
  let processed = 0;
  for (const row of due) {
    try {
      const refund = row.providerRefundId
        ? await fetchRefund(row.paymentId, row.providerRefundId)
        : await refundPayment(row.paymentId, row.amountPaise);
      if (refund.status === 'processed') {
        await completeRefund(row.paymentId, refund.id, row.amountPaise);
        processed++;
      } else {
        await prisma.paymentRefund.updateMany({ where: { paymentId: row.paymentId, processed: false },
          data: { providerRefundId: refund.id, updatedAt: new Date() } });
        if (refund.status === 'failed') logger.error({ refundId: refund.id }, 'Provider refund failed; operator action required');
      }
    } catch (err) {
      await prisma.paymentRefund.updateMany({ where: { paymentId: row.paymentId, processed: false }, data: { updatedAt: new Date() } });
      logger.error({ err, paymentId: row.paymentId }, 'Refund reconciliation failed');
    }
  }
  return processed;
}

/**
 * Online orders left unpaid for 30 minutes are cancelled and their reserved
 * stock restored by the scheduled API worker.
 */
export async function expireStaleOnlineOrders(): Promise<number> {
  const stale = await prisma.order.findMany({
    where: {
      status: 'PLACED', paymentStatus: { in: ['PENDING', 'FAILED'] }, paymentMethod: { not: 'COD' },
      placedAt: { lt: new Date(Date.now() - 30 * 60 * 1000) },
    },
    include: { items: true },
    take: 50,
  });
  let count = 0;
  for (const order of stale) {
    // Reconcile with the provider first: if the customer actually paid but the
    // webhook was missed, confirm the order instead of cancelling it. If the
    // provider is unreachable, skip the order this sweep — never cancel a
    // possibly-paid order blindly.
    if (order.paymentLinkId) {
      try {
        const link = await fetchLink(order.paymentLinkId);
        const captured = link.payments?.filter(p => p.status === 'captured') ?? [];
        for (const payment of captured) {
          await recordCapture(order.id, order.paymentLinkId, payment.payment_id, payment.amount);
        }
        if (link.status === 'paid' || captured.length) continue;
      } catch {
        continue; // provider unreachable — retry this order on the next sweep
      }
    }
    try {
      await prisma.$transaction(async tx => {
        const result = await tx.order.updateMany({
          where: { id: order.id, status: 'PLACED', paymentStatus: { in: ['PENDING', 'FAILED'] } },
          data: { status: 'CANCELLED', paymentStatus: 'CANCELLED' },
        });
        if (result.count !== 1) return;
        for (const item of order.items) {
          await tx.product.updateMany({
            where: { id: item.productId, stockQuantity: { not: null } },
            data: { stockQuantity: { increment: item.quantity } },
          });
        }
        await tx.orderEvent.create({ data: { orderId: order.id, status: 'CANCELLED', message: 'Cancelled: online payment was not completed within 30 minutes' } });
        await queueNotification(tx, { userId: order.customerId, orderId: order.id, template: 'ORDER_CANCELLED' });
        count += 1;
      });
    } catch { /* retried on the next sweep */ }
  }
  return count;
}
