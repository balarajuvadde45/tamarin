import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { queueNotification } from '../lib/notify';
import { AuthedRequest, requireAuth, requireRole } from '../middleware/auth';

export const b2bRouter = Router();
b2bRouter.use(requireAuth);

const gstinRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;

/** Retrieve current user's business buyer (B2B) profile. */
b2bRouter.get('/profile', async (req: AuthedRequest, res, next) => {
  try {
    const profile = await prisma.businessBuyerProfile.findUnique({
      where: { userId: req.user!.sub },
    });
    res.json({ profile });
  } catch (e) { next(e); }
});

/** Create or update business buyer profile (GSTIN/PAN changes reset verification). */
b2bRouter.put('/profile', async (req: AuthedRequest, res, next) => {
  try {
    const body = z.object({
      companyName: z.string().trim().min(2).max(160),
      gstin: z.string().trim().toUpperCase().regex(gstinRegex, 'Enter a valid 15-character GSTIN').nullable().optional(),
      pan: z.string().trim().toUpperCase().regex(panRegex, 'Enter a valid 10-character PAN').nullable().optional(),
      businessType: z.enum(['RETAILER', 'RESTAURANT', 'DISTRIBUTOR', 'CORPORATE', 'OTHER']).default('RETAILER'),
      billingAddress: z.string().trim().max(500).nullable().optional(),
      creditRequested: z.boolean().default(false),
    }).parse(req.body);

    const existing = await prisma.businessBuyerProfile.findUnique({ where: { userId: req.user!.sub } });
    const identityChanged =
      existing != null &&
      ((body.gstin ?? null) !== existing.gstin || (body.pan ?? null) !== existing.pan);

    const profile = await prisma.businessBuyerProfile.upsert({
      where: { userId: req.user!.sub },
      create: {
        userId: req.user!.sub,
        companyName: body.companyName,
        gstin: body.gstin ?? null,
        pan: body.pan ?? null,
        businessType: body.businessType,
        billingAddress: body.billingAddress ?? null,
        creditRequested: body.creditRequested,
      },
      update: {
        companyName: body.companyName,
        gstin: body.gstin ?? null,
        pan: body.pan ?? null,
        businessType: body.businessType,
        billingAddress: body.billingAddress ?? null,
        creditRequested: body.creditRequested,
        ...(identityChanged ? { verifiedStatus: 'PENDING', verifiedAt: null } : {}),
      },
    });
    res.json({ profile });
  } catch (e) { next(e); }
});

/** Admin verification for B2B buyer accounts. */
b2bRouter.patch('/profile/:id/verify', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const body = z.object({
      verifiedStatus: z.enum(['VERIFIED', 'REJECTED', 'PENDING']),
      notes: z.string().max(500).optional(),
    }).parse(req.body);
    const profile = await prisma.businessBuyerProfile.update({
      where: { id: String(req.params.id) },
      data: {
        verifiedStatus: body.verifiedStatus,
        verifiedAt: body.verifiedStatus === 'VERIFIED' ? new Date() : null,
        notes: body.notes ?? null,
      },
    });
    res.json({ profile });
  } catch (e) { next(e); }
});

/** List wholesale bulk quote requests for buyer or seller. */
b2bRouter.get('/quotes', async (req: AuthedRequest, res, next) => {
  try {
    const scope = String(req.query.scope ?? 'buyer');
    let where = {};
    if (scope === 'seller') {
      const vendor = await prisma.vendor.findUnique({ where: { ownerId: req.user!.sub } });
      if (!vendor) { res.json({ quotes: [] }); return; }
      where = { vendorId: vendor.id };
    } else if (scope === 'all' && req.user!.role === 'ADMIN') {
      where = {};
    } else {
      where = { buyerId: req.user!.sub };
    }
    const quotes = await prisma.bulkQuoteRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        product: { select: { name: true, imageUrl: true, price: true, unitLabel: true } },
        vendor: { select: { name: true } },
      },
    });
    res.json({ quotes });
  } catch (e) { next(e); }
});

/** Request a custom wholesale/bulk quote for a product. */
b2bRouter.post('/quotes', async (req: AuthedRequest, res, next) => {
  try {
    const body = z.object({
      productId: z.string().min(1).max(100),
      quantity: z.number().int().min(1).max(100_000),
      targetPricePaise: z.number().int().positive().max(100_000_000).optional(),
      notes: z.string().trim().max(1000).optional(),
    }).parse(req.body);
    const product = await prisma.product.findFirst({
      where: { id: body.productId, isAvailable: true, vendor: { isApproved: true } },
      include: { vendor: true },
    });
    if (!product) { res.status(404).json({ error: 'Product not found' }); return; }
    const quote = await prisma.bulkQuoteRequest.create({
      data: {
        buyerId: req.user!.sub,
        vendorId: product.vendorId,
        productId: product.id,
        quantity: body.quantity,
        targetPricePaise: body.targetPricePaise ?? null,
        notes: body.notes ?? null,
      },
    });
    res.status(201).json({ quote });
  } catch (e) { next(e); }
});

/** Seller responds with a quote price, or buyer accepts/rejects a quoted offer. */
b2bRouter.patch('/quotes/:id/respond', async (req: AuthedRequest, res, next) => {
  try {
    const body = z.object({
      status: z.enum(['QUOTED', 'ACCEPTED', 'REJECTED']),
      sellerReplyPricePaise: z.number().int().positive().max(100_000_000).optional(),
      sellerNote: z.string().trim().max(500).optional(),
      expiresAt: z.coerce.date().optional(),
    }).parse(req.body);

    const updated = await prisma.$transaction(async tx => {
      const existing = await tx.bulkQuoteRequest.findUnique({
        where: { id: String(req.params.id) },
        include: { vendor: true },
      });
      if (!existing) throw Object.assign(new Error('Quote not found'), { status: 404 });
      const isSeller = existing.vendor.ownerId === req.user!.sub || req.user!.role === 'ADMIN';
      const isBuyer = existing.buyerId === req.user!.sub;
      if (body.status === 'QUOTED' && !isSeller) throw Object.assign(new Error('Only the seller can quote a price'), { status: 403 });
      if (body.status === 'ACCEPTED' && !isBuyer) throw Object.assign(new Error('Only the buyer can accept a quote'), { status: 403 });
      if (!isSeller && !isBuyer) throw Object.assign(new Error('Forbidden'), { status: 403 });

      const row = await tx.bulkQuoteRequest.update({
        where: { id: existing.id },
        data: {
          status: body.status,
          ...(isSeller ? {
            sellerReplyPricePaise: body.sellerReplyPricePaise ?? existing.sellerReplyPricePaise,
            sellerNote: body.sellerNote ?? existing.sellerNote,
            expiresAt: body.expiresAt ?? existing.expiresAt,
          } : {}),
        },
      });
      await queueNotification(tx, {
        userId: isSeller ? existing.buyerId : existing.vendor.ownerId,
        template: 'QUOTE_UPDATED',
        payload: { quoteId: row.id, status: body.status },
      });
      return row;
    });
    res.json({ quote: updated });
  } catch (e) { next(e); }
});
