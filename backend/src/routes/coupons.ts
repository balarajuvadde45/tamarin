import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { computeCouponDiscountPaise, fromPaise, toPaise } from '../lib/pricing';
import { AuthedRequest, requireAuth, requireRole } from '../middleware/auth';

export const couponsRouter = Router();

/** List active public coupons (optionally scoped to a vendor). */
couponsRouter.get('/', async (req, res, next) => {
  try {
    const vendorId = typeof req.query.vendorId === 'string' ? req.query.vendorId : undefined;
    const now = new Date();
    const coupons = await prisma.coupon.findMany({
      where: {
        isActive: true,
        OR: [{ startsAt: null }, { startsAt: { lte: now } }],
        AND: [
          { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
          vendorId ? { OR: [{ vendorId: null }, { vendorId }] } : {},
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    res.json({
      coupons: coupons
        .filter(c => c.usageLimit == null || c.usedCount < c.usageLimit)
        .map(c => ({
          id: c.id,
          code: c.code,
          type: c.type,
          value: c.value,
          maxDiscount: c.maxDiscount,
          minOrder: c.minOrder,
          vendorId: c.vendorId,
          description: c.description,
          endsAt: c.endsAt?.toISOString() ?? null,
        })),
    });
  } catch (e) { next(e); }
});

/** Validate a coupon against a cart item total for the current buyer. */
couponsRouter.post('/validate', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const body = z.object({
      code: z.string().trim().min(2).max(40),
      vendorId: z.string().min(1).max(100),
      itemTotal: z.number().min(0).max(10_000_000),
    }).parse(req.body);
    const code = body.code.toUpperCase();
    const now = new Date();
    const coupon = await prisma.coupon.findUnique({ where: { code } });
    if (!coupon || !coupon.isActive) {
      res.status(404).json({ error: 'Coupon not found or inactive' }); return;
    }
    if (coupon.startsAt && coupon.startsAt > now) {
      res.status(400).json({ error: 'Coupon is not active yet' }); return;
    }
    if (coupon.endsAt && coupon.endsAt < now) {
      res.status(400).json({ error: 'Coupon has expired' }); return;
    }
    if (coupon.vendorId && coupon.vendorId !== body.vendorId) {
      res.status(400).json({ error: 'Coupon does not apply to this seller' }); return;
    }
    if (coupon.usageLimit != null && coupon.usedCount >= coupon.usageLimit) {
      res.status(400).json({ error: 'Coupon usage limit reached' }); return;
    }
    if (coupon.perUserLimit != null) {
      const used = await prisma.couponRedemption.count({
        where: { couponId: coupon.id, userId: req.user!.sub },
      });
      if (used >= coupon.perUserLimit) {
        res.status(400).json({ error: 'You have already used this coupon' }); return;
      }
    }
    const itemPaise = toPaise(body.itemTotal);
    const discountPaise = computeCouponDiscountPaise(coupon, itemPaise);
    if (discountPaise <= 0) {
      res.status(400).json({ error: `Minimum order of Rs ${coupon.minOrder} required` }); return;
    }
    res.json({
      valid: true,
      coupon: {
        code: coupon.code,
        type: coupon.type,
        value: coupon.value,
        maxDiscount: coupon.maxDiscount,
        minOrder: coupon.minOrder,
        description: coupon.description,
      },
      discount: fromPaise(discountPaise),
      discountPaise,
    });
  } catch (e) { next(e); }
});

const couponSchema = z.object({
  code: z.string().trim().min(2).max(40).transform(s => s.toUpperCase()),
  type: z.enum(['PERCENT', 'FLAT']),
  value: z.number().positive().max(100_000),
  maxDiscount: z.number().positive().max(100_000).nullable().optional(),
  minOrder: z.number().min(0).max(1_000_000).default(0),
  vendorId: z.string().min(1).max(100).nullable().optional(),
  startsAt: z.coerce.date().nullable().optional(),
  endsAt: z.coerce.date().nullable().optional(),
  usageLimit: z.number().int().positive().nullable().optional(),
  perUserLimit: z.number().int().positive().nullable().optional(),
  isActive: z.boolean().default(true),
  description: z.string().max(300).nullable().optional(),
});

couponsRouter.post('/', requireAuth, requireRole('ADMIN'), async (req, res, next) => {
  try {
    const data = couponSchema.parse(req.body);
    if (data.type === 'PERCENT' && data.value > 100) {
      res.status(400).json({ error: 'Percentage discount cannot exceed 100' }); return;
    }
    const created = await prisma.coupon.create({ data });
    res.status(201).json({ coupon: created });
  } catch (e) { next(e); }
});

couponsRouter.patch('/:id', requireAuth, requireRole('ADMIN'), async (req, res, next) => {
  try {
    const data = couponSchema.partial().parse(req.body);
    const updated = await prisma.coupon.update({ where: { id: String(req.params.id) }, data });
    res.json({ coupon: updated });
  } catch (e) { next(e); }
});

couponsRouter.delete('/:id', requireAuth, requireRole('ADMIN'), async (req, res, next) => {
  try {
    await prisma.coupon.update({ where: { id: String(req.params.id) }, data: { isActive: false } });
    res.json({ ok: true });
  } catch (e) { next(e); }
});
