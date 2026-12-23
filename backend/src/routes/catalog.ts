import { Router, type Request } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import {
  serializeBanner,
  serializeCategory,
  serializeProduct,
  serializeVendor,
} from '../lib/serializers';

export const catalogRouter = Router();

function availableSeller(query: Request['query']): Prisma.VendorWhereInput {
  const city = z.string().trim().max(120).optional().parse(query.city);
  const pin = z.string().regex(/^\d{6}$/).optional().parse(query.pincode);
  return {
    isApproved: true,
    ...(city ? { city: { equals: city, mode: 'insensitive' } } : {}),
    ...(pin ? { OR: [
      { serviceablePincodesJson: { contains: JSON.stringify(pin) } },
      { serviceablePincodesJson: '[]', pincode: pin },
    ] } : {}),
  };
}

function parseLimit(raw: unknown, fallback = 24, max = 60): number {
  const parsed = z.coerce.number().int().min(1).max(max).optional().safeParse(raw);
  return parsed.success && parsed.data ? parsed.data : fallback;
}

function parseCursor(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.trim().length > 0 && raw.length <= 120 ? raw.trim() : undefined;
}

function parseStr(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
}

/**
 * Unified search — products + vendors in one round-trip with safe pagination.
 */
catalogRouter.get('/search', async (req, res, next) => {
  const started = Date.now();
  try {
    const q = (parseStr(req.query.q) ?? '').slice(0, 120);
    const limit = parseLimit(req.query.limit, 24, 48);
    const vegOnly = req.query.vegOnly === 'true';
    const wholesaleOnly = req.query.wholesaleOnly === 'true';
    const returnableOnly = req.query.returnableOnly === 'true';
    const sortBy = parseStr(req.query.sortBy) ?? 'popular';
    const productCursor = parseCursor(req.query.cursor);

    if (!q || q.length < 1) {
      res.json({
        query: q,
        products: [],
        vendors: [],
        hasMore: false,
        nextCursor: null,
        tookMs: Date.now() - started,
      });
      return;
    }

    const productOrderBy: Prisma.ProductOrderByWithRelationInput[] =
      sortBy === 'price_asc'
        ? [{ price: 'asc' }, { id: 'asc' }]
        : sortBy === 'price_desc'
          ? [{ price: 'desc' }, { id: 'asc' }]
          : sortBy === 'rating'
            ? [{ rating: 'desc' }, { reviewCount: 'desc' }, { id: 'asc' }]
            : sortBy === 'newest'
              ? [{ createdAt: 'desc' }, { id: 'asc' }]
              : [{ reviewCount: 'desc' }, { rating: 'desc' }, { id: 'asc' }];

    const [products, vendors] = await Promise.all([
      prisma.product.findMany({
        where: {
          isAvailable: true,
          vendor: availableSeller(req.query),
          ...(vegOnly ? { isVeg: true } : {}),
          ...(wholesaleOnly ? { minOrderQuantity: { gt: 1 } } : {}),
          ...(returnableOnly ? { isReturnable: true } : {}),
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } },
            { tagsJson: { contains: q, mode: 'insensitive' } },
            { brandName: { contains: q, mode: 'insensitive' } },
            { sku: { contains: q, mode: 'insensitive' } },
            { hsnCode: { contains: q, mode: 'insensitive' } },
            { unitLabel: { contains: q, mode: 'insensitive' } },
          ],
        },
        orderBy: productOrderBy,
        take: limit + 1,
        ...(productCursor ? { cursor: { id: productCursor }, skip: 1 } : {}),
      }),
      prisma.vendor.findMany({
        where: {
          AND: availableSeller(req.query),
          ...(vegOnly ? { isPureVeg: true } : {}),
          ...(wholesaleOnly ? { acceptsWholesale: true } : {}),
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { tagline: { contains: q, mode: 'insensitive' } },
            { area: { contains: q, mode: 'insensitive' } },
            { tagsJson: { contains: q, mode: 'insensitive' } },
            { gstin: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } },
          ],
        },
        orderBy: [{ orderCount: 'desc' }, { rating: 'desc' }, { id: 'asc' }],
        take: limit,
      }),
    ]);

    const hasMore = products.length > limit;
    const pageProducts = hasMore ? products.slice(0, limit) : products;

    res.json({
      query: q,
      products: pageProducts.map(serializeProduct),
      vendors: vendors.map(v => serializeVendor(v)),
      hasMore,
      nextCursor: hasMore ? pageProducts[pageProducts.length - 1].id : null,
      tookMs: Date.now() - started,
    });
  } catch (e) {
    next(e);
  }
});

/** Dynamic trending search suggestions derived from live catalog categories and top items. */
catalogRouter.get('/trending-searches', async (_req, res, next) => {
  try {
    const [categories, topProducts] = await Promise.all([
      prisma.shopCategory.findMany({
        where: { isActive: true },
        orderBy: { sortOrder: 'asc' },
        take: 6,
        select: { name: true },
      }),
      prisma.product.findMany({
        where: { isAvailable: true, vendor: { isApproved: true } },
        orderBy: [{ reviewCount: 'desc' }, { rating: 'desc' }],
        take: 6,
        select: { name: true },
      }),
    ]);
    const terms = [...new Set([
      ...categories.map(c => c.name),
      ...topProducts.map(p => p.name),
    ])].slice(0, 10);
    res.json({ terms });
  } catch (e) { next(e); }
});

catalogRouter.get('/categories', async (_req, res, next) => {
  try {
    const categories = await prisma.shopCategory.findMany({
      where: { isActive: true },
      orderBy: { sortOrder: 'asc' },
    });
    res.json({ categories: categories.map(serializeCategory) });
  } catch (e) {
    next(e);
  }
});

/** Server-driven nested category hierarchy using parentId. */
catalogRouter.get('/categories/tree', async (_req, res, next) => {
  try {
    const rows = await prisma.shopCategory.findMany({
      where: { isActive: true },
      orderBy: { sortOrder: 'asc' },
    });
    type Node = ReturnType<typeof serializeCategory> & { children: Node[] };
    const map = new Map<string, Node>();
    for (const row of rows) map.set(row.id, { ...serializeCategory(row), children: [] });
    const roots: Node[] = [];
    for (const node of map.values()) {
      if (node.parentId && map.has(node.parentId)) map.get(node.parentId)!.children.push(node);
      else roots.push(node);
    }
    res.json({ tree: roots });
  } catch (e) { next(e); }
});

catalogRouter.get('/banners', async (_req, res, next) => {
  try {
    const banners = await prisma.banner.findMany({
      where: { isActive: true },
      orderBy: { sortOrder: 'asc' },
    });
    res.json({ banners: banners.map(serializeBanner) });
  } catch (e) {
    next(e);
  }
});

catalogRouter.get('/vendors', async (req, res, next) => {
  try {
    const categoryId = parseStr(req.query.categoryId);
    const q = parseStr(req.query.q);
    const vegOnly = req.query.vegOnly === 'true';
    const wholesaleOnly = req.query.wholesaleOnly === 'true';
    const sortBy = parseStr(req.query.sortBy) ?? 'popular';
    const limit = parseLimit(req.query.limit, 30, 60);
    const cursor = parseCursor(req.query.cursor);

    const orderBy: Prisma.VendorOrderByWithRelationInput[] =
      sortBy === 'rating'
        ? [{ rating: 'desc' }, { id: 'asc' }]
        : sortBy === 'delivery'
          ? [{ deliveryTimeMins: 'asc' }, { id: 'asc' }]
          : sortBy === 'distance'
            ? [{ distanceKm: 'asc' }, { id: 'asc' }]
            : [{ orderCount: 'desc' }, { id: 'asc' }];

    const vendors = await prisma.vendor.findMany({
      where: {
        AND: [
          availableSeller(req.query),
          ...(categoryId ? [{ OR: [{ categoriesJson: { contains: categoryId } }, { products: { some: { categoryId, isAvailable: true } } }] }] : []),
        ],
        ...(vegOnly ? { isPureVeg: true } : {}),
        ...(wholesaleOnly ? { acceptsWholesale: true } : {}),
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' } },
                { tagline: { contains: q, mode: 'insensitive' } },
                { area: { contains: q, mode: 'insensitive' } },
                { tagsJson: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy,
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });

    const hasMore = vendors.length > limit;
    const page = hasMore ? vendors.slice(0, limit) : vendors;
    res.json({
      vendors: page.map(v => serializeVendor(v)),
      hasMore,
      nextCursor: hasMore ? page[page.length - 1].id : null,
    });
  } catch (e) {
    next(e);
  }
});

catalogRouter.get('/vendors/:id', async (req, res, next) => {
  try {
    const vendor = await prisma.vendor.findUnique({
      where: { id: String(req.params.id) },
    });
    if (!vendor || !vendor.isApproved) {
      res.status(404).json({ error: 'Vendor not found' });
      return;
    }
    res.json({ vendor: serializeVendor(vendor) });
  } catch (e) {
    next(e);
  }
});

catalogRouter.get('/vendors/:id/products', async (req, res, next) => {
  try {
    const limit = parseLimit(req.query.limit, 60, 120);
    const cursor = parseCursor(req.query.cursor);
    const products = await prisma.product.findMany({
      where: { vendorId: String(req.params.id), isAvailable: true, vendor: availableSeller(req.query) },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const hasMore = products.length > limit;
    const page = hasMore ? products.slice(0, limit) : products;
    res.json({
      products: page.map(serializeProduct),
      hasMore,
      nextCursor: hasMore ? page[page.length - 1].id : null,
    });
  } catch (e) {
    next(e);
  }
});

catalogRouter.get('/products', async (req, res, next) => {
  try {
    const categoryId = parseStr(req.query.categoryId);
    const vendorId = parseStr(req.query.vendorId);
    const q = parseStr(req.query.q);
    const vegOnly = req.query.vegOnly === 'true';
    const wholesaleOnly = req.query.wholesaleOnly === 'true';
    const returnableOnly = req.query.returnableOnly === 'true';
    const minRating = z.coerce.number().min(0).max(5).optional().safeParse(req.query.minRating);
    const sortBy = parseStr(req.query.sortBy) ?? 'popular';
    const limit = parseLimit(req.query.limit, q ? 48 : 60, 120);
    const cursor = parseCursor(req.query.cursor);

    const orderBy: Prisma.ProductOrderByWithRelationInput[] =
      sortBy === 'price_asc'
        ? [{ price: 'asc' }, { id: 'asc' }]
        : sortBy === 'price_desc'
          ? [{ price: 'desc' }, { id: 'asc' }]
          : sortBy === 'rating'
            ? [{ rating: 'desc' }, { reviewCount: 'desc' }, { id: 'asc' }]
            : sortBy === 'newest'
              ? [{ createdAt: 'desc' }, { id: 'asc' }]
              : [{ reviewCount: 'desc' }, { id: 'asc' }];

    const products = await prisma.product.findMany({
      where: {
        isAvailable: true,
        vendor: availableSeller(req.query),
        ...(categoryId ? { categoryId } : {}),
        ...(vendorId ? { vendorId } : {}),
        ...(vegOnly ? { isVeg: true } : {}),
        ...(wholesaleOnly ? { minOrderQuantity: { gt: 1 } } : {}),
        ...(returnableOnly ? { isReturnable: true } : {}),
        ...(minRating.success && minRating.data != null ? { rating: { gte: minRating.data } } : {}),
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' } },
                { description: { contains: q, mode: 'insensitive' } },
                { tagsJson: { contains: q, mode: 'insensitive' } },
                { brandName: { contains: q, mode: 'insensitive' } },
                { sku: { contains: q, mode: 'insensitive' } },
                { hsnCode: { contains: q, mode: 'insensitive' } },
                { unitLabel: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy,
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const hasMore = products.length > limit;
    const page = hasMore ? products.slice(0, limit) : products;
    res.json({
      products: page.map(serializeProduct),
      hasMore,
      nextCursor: hasMore ? page[page.length - 1].id : null,
    });
  } catch (e) {
    next(e);
  }
});

catalogRouter.get('/products/:id', async (req, res, next) => {
  try {
    const product = await prisma.product.findFirst({
      where: { id: String(req.params.id), isAvailable: true, vendor: availableSeller(req.query) },
    });
    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }
    res.json({ product: serializeProduct(product) });
  } catch (e) {
    next(e);
  }
});

catalogRouter.get('/home', async (req, res, next) => {
  try {
    const [categories, banners, vendors, products] = await Promise.all([
      prisma.shopCategory.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } }),
      prisma.banner.findMany({
        where: { isActive: true },
        orderBy: { sortOrder: 'asc' },
      }),
      prisma.vendor.findMany({ where: availableSeller(req.query), orderBy: { orderCount: 'desc' }, take: 60 }),
      prisma.product.findMany({
        where: { isAvailable: true, vendor: availableSeller(req.query) },
        orderBy: { reviewCount: 'desc' },
        take: 12,
      }),
    ]);

    const serializedVendors = vendors.map(v => serializeVendor(v));
    const popular = [...serializedVendors]
      .sort((a, b) => b.orderCount - a.orderCount)
      .slice(0, 6);
    const topRated = [...serializedVendors]
      .sort((a, b) => b.rating - a.rating)
      .slice(0, 6);

    res.json({
      categories: categories.map(serializeCategory),
      banners: banners.map(serializeBanner),
      popularVendors: popular,
      topRated,
      bestsellers: products.map(serializeProduct),
      vendors: serializedVendors,
    });
  } catch (e) {
    next(e);
  }
});
