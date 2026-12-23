import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { fromPaise } from '../lib/pricing';
import { executePayout } from '../lib/payouts';
import { queueNotification } from '../lib/notify';
import { AuthedRequest, requireAuth, requireRole, requireSellerAccess } from '../middleware/auth';

export const payoutsRouter = Router();
payoutsRouter.use(requireAuth);

/** Seller lists their payout history and available balance. */
payoutsRouter.get('/seller', requireSellerAccess(), async (req: AuthedRequest, res, next) => {
  try {
    const vendor = await prisma.vendor.findUnique({ where: { ownerId: req.user!.sub } });
    if (!vendor) { res.status(404).json({ error: 'No storefront found' }); return; }
    const [agg, payouts] = await Promise.all([
      prisma.sellerLedgerEntry.aggregate({
        where: { vendorId: vendor.id },
        _sum: { amount: true },
      }),
      prisma.sellerPayout.findMany({
        where: { vendorId: vendor.id },
        orderBy: { requestedAt: 'desc' },
        take: 50,
      }),
    ]);
    const balancePaise = Math.max(0, Math.round((agg._sum.amount ?? 0) * 100));
    res.json({
      availableBalancePaise: balancePaise,
      availableBalance: fromPaise(balancePaise),
      payouts,
    });
  } catch (e) { next(e); }
});

/** Seller requests a payout from their available ledger balance (atomic debit). */
payoutsRouter.post('/seller/request', requireSellerAccess(), async (req: AuthedRequest, res, next) => {
  try {
    const body = z.object({
      amountPaise: z.number().int().min(100_00).max(100_000_000), // minimum Rs 100
      note: z.string().trim().max(300).optional(),
    }).parse(req.body);
    const created = await prisma.$transaction(async tx => {
      const vendor = await tx.vendor.findUnique({ where: { ownerId: req.user!.sub } });
      if (!vendor) throw Object.assign(new Error('No storefront found'), { status: 404 });
      if (!vendor.bankAccountLast4) {
        throw Object.assign(new Error('Add bank account details before requesting a payout'), { status: 400 });
      }
      const agg = await tx.sellerLedgerEntry.aggregate({
        where: { vendorId: vendor.id },
        _sum: { amount: true },
      });
      const availablePaise = Math.round((agg._sum.amount ?? 0) * 100);
      if (body.amountPaise > availablePaise) {
        throw Object.assign(new Error('Requested amount exceeds available balance'), { status: 409 });
      }
      const payout = await tx.sellerPayout.create({
        data: {
          vendorId: vendor.id,
          amountPaise: body.amountPaise,
          status: 'REQUESTED',
          bankAccountLast4: vendor.bankAccountLast4,
          ifscCode: vendor.ifscCode,
          note: body.note ?? null,
        },
      });
      await tx.sellerLedgerEntry.create({
        data: {
          vendorId: vendor.id,
          type: 'PAYOUT',
          amount: -fromPaise(body.amountPaise),
          amountPaise: -body.amountPaise,
          note: `Payout request ${payout.id.slice(0, 8)}`,
        },
      });
      return payout;
    }, { isolationLevel: 'Serializable' });
    res.status(201).json({ payout: created });
  } catch (e) { next(e); }
});

/** Admin lists all seller payout requests. */
payoutsRouter.get('/admin', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const payouts = await prisma.sellerPayout.findMany({
      where: status && ['REQUESTED', 'PROCESSING', 'PAID', 'FAILED'].includes(status) ? { status } : {},
      orderBy: { requestedAt: 'desc' },
      take: 100,
      include: { vendor: { select: { name: true, city: true } } },
    });
    res.json({ payouts });
  } catch (e) { next(e); }
});

/** Admin executes or settles a payout (via RazorpayX when configured or manual). */
payoutsRouter.patch('/admin/:id', requireRole('ADMIN'), async (req: AuthedRequest, res, next) => {
  try {
    const body = z.object({
      action: z.enum(['EXECUTE', 'MARK_PAID', 'MARK_FAILED']),
      providerRef: z.string().max(120).optional(),
      note: z.string().max(300).optional(),
    }).parse(req.body);
    const existing = await prisma.sellerPayout.findUnique({
      where: { id: String(req.params.id) },
      include: { vendor: true },
    });
    if (!existing) { res.status(404).json({ error: 'Payout not found' }); return; }

    let nextStatus = existing.status;
    let providerRef = body.providerRef ?? existing.providerRef;
    if (body.action === 'EXECUTE') {
      if (existing.status !== 'REQUESTED') {
        res.status(409).json({ error: 'Only requested payouts can be executed' }); return;
      }
      const result = await executePayout({
        payoutId: existing.id,
        amountPaise: existing.amountPaise,
        vendorName: existing.vendor.name,
        accountLast4: existing.bankAccountLast4,
        ifscCode: existing.ifscCode,
        note: body.note ?? existing.note,
      });
      nextStatus = result.status;
      providerRef = result.providerRef;
    } else if (body.action === 'MARK_PAID') {
      nextStatus = 'PAID';
    } else {
      nextStatus = 'FAILED';
    }

    const updated = await prisma.$transaction(async tx => {
      const row = await tx.sellerPayout.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          providerRef,
          note: body.note ?? existing.note,
          processedBy: req.user!.sub,
          processedAt: ['PAID', 'FAILED'].includes(nextStatus) ? new Date() : existing.processedAt,
        },
      });
      // Reverse ledger debit on failure so seller balance is restored.
      if (body.action === 'MARK_FAILED' && existing.status !== 'FAILED') {
        await tx.sellerLedgerEntry.create({
          data: {
            vendorId: existing.vendorId,
            type: 'ADJUSTMENT',
            amount: fromPaise(existing.amountPaise),
            amountPaise: existing.amountPaise,
            note: `Refund for failed payout ${existing.id.slice(0, 8)}`,
          },
        });
      }
      await queueNotification(tx, {
        userId: existing.vendor.ownerId,
        template: 'PAYOUT_UPDATED',
        payload: { payoutId: row.id, status: nextStatus },
      });
      return row;
    });
    res.json({ payout: updated });
  } catch (e) { next(e); }
});
