import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { queueNotification } from '../lib/notify';
import { toPaise } from '../lib/pricing';
import { AuthedRequest, requireAuth } from '../middleware/auth';

export const returnsRouter = Router();
returnsRouter.use(requireAuth);

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  REQUESTED: ['APPROVED', 'REJECTED'],
  APPROVED: ['PICKED_UP', 'REFUNDED', 'REPLACED', 'CLOSED'],
  PICKED_UP: ['REFUNDED', 'REPLACED', 'CLOSED'],
  REJECTED: ['CLOSED'],
  REFUNDED: ['CLOSED'],
  REPLACED: ['CLOSED'],
  CLOSED: [],
};

/** List return requests for buyer, seller, or admin. */
returnsRouter.get('/', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const scope = String(req.query.scope ?? (user.role === 'ADMIN' ? 'all' : 'buyer'));
    let where = {};
    if (scope === 'seller') {
      const vendor = await prisma.vendor.findUnique({ where: { ownerId: user.sub } });
      if (!vendor) { res.json({ returns: [] }); return; }
      where = { vendorId: vendor.id };
    } else if (scope === 'all' && user.role === 'ADMIN') {
      where = {};
    } else {
      where = { userId: user.sub };
    }
    const rows = await prisma.returnRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        orderItem: { select: { productName: true, productImage: true, unitPrice: true } },
        vendor: { select: { name: true } },
      },
    });
    res.json({
      returns: rows.map(r => ({
        ...r,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
    });
  } catch (e) { next(e); }
});

/** Create a return or replacement request for a delivered order item. */
returnsRouter.post('/', async (req: AuthedRequest, res, next) => {
  try {
    const body = z.object({
      orderId: z.string().min(1).max(100),
      orderItemId: z.string().min(1).max(100),
      type: z.enum(['RETURN', 'REPLACEMENT']).default('RETURN'),
      reason: z.string().trim().min(3).max(150),
      description: z.string().trim().max(1000).optional(),
      quantity: z.number().int().min(1).max(10000).optional(),
    }).parse(req.body);

    const created = await prisma.$transaction(async tx => {
      const item = await tx.orderItem.findFirst({
        where: {
          id: body.orderItemId,
          orderId: body.orderId,
          order: { customerId: req.user!.sub, status: 'DELIVERED' },
        },
        include: { order: true, product: true },
      });
      if (!item) {
        throw Object.assign(new Error('Only delivered items you ordered can be returned'), { status: 404 });
      }
      if (!item.product.isReturnable) {
        throw Object.assign(new Error('This item is marked non-returnable'), { status: 400 });
      }
      const windowDays = item.product.returnWindowDays ?? 7;
      const deliveredAt = item.order.updatedAt;
      if (Date.now() - deliveredAt.getTime() > windowDays * 86_400_000) {
        throw Object.assign(new Error(`Return window of ${windowDays} days has expired`), { status: 400 });
      }
      const quantity = body.quantity ?? item.quantity;
      if (quantity > item.quantity) {
        throw Object.assign(new Error('Return quantity exceeds ordered quantity'), { status: 400 });
      }
      const existing = await tx.returnRequest.findFirst({
        where: { orderItemId: item.id, status: { notIn: ['REJECTED', 'CLOSED'] } },
      });
      if (existing) {
        throw Object.assign(new Error('A return request already exists for this item'), { status: 409 });
      }
      const refundAmountPaise =
        body.type === 'RETURN'
          ? (item.unitPricePaise ?? toPaise(item.unitPrice)) * quantity
          : null;
      const row = await tx.returnRequest.create({
        data: {
          orderId: item.orderId,
          orderItemId: item.id,
          userId: req.user!.sub,
          vendorId: item.order.vendorId,
          type: body.type,
          reason: body.reason,
          description: body.description ?? null,
          quantity,
          refundAmountPaise,
        },
      });
      await queueNotification(tx, {
        userId: req.user!.sub,
        orderId: item.orderId,
        template: 'RETURN_REQUESTED',
        payload: { returnId: row.id },
      });
      return row;
    });
    res.status(201).json({ returnRequest: created });
  } catch (e) { next(e); }
});

/** Seller or admin advances a return/replacement request status. */
returnsRouter.patch('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const body = z.object({
      status: z.enum(['APPROVED', 'REJECTED', 'PICKED_UP', 'REFUNDED', 'REPLACED', 'CLOSED']),
      sellerNote: z.string().trim().max(500).optional(),
    }).parse(req.body);

    const updated = await prisma.$transaction(async tx => {
      const existing = await tx.returnRequest.findUnique({
        where: { id: String(req.params.id) },
        include: { vendor: true },
      });
      if (!existing) throw Object.assign(new Error('Return request not found'), { status: 404 });
      const isAuthorized =
        req.user!.role === 'ADMIN' || existing.vendor.ownerId === req.user!.sub;
      if (!isAuthorized) throw Object.assign(new Error('Forbidden'), { status: 403 });
      if (!ALLOWED_TRANSITIONS[existing.status]?.includes(body.status)) {
        throw Object.assign(new Error('Invalid return status transition'), { status: 409 });
      }
      const row = await tx.returnRequest.update({
        where: { id: existing.id },
        data: {
          status: body.status,
          sellerNote: body.sellerNote ?? existing.sellerNote,
        },
      });
      await queueNotification(tx, {
        userId: existing.userId,
        orderId: existing.orderId,
        template: 'RETURN_UPDATED',
        payload: { returnId: row.id, status: body.status },
      });
      return row;
    });
    res.json({ returnRequest: updated });
  } catch (e) { next(e); }
});
