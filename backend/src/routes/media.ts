import { Router } from 'express';
import { createHash } from 'crypto';
import { z } from 'zod';
import { env } from '../lib/env';
import { prisma } from '../lib/prisma';
import { getMediaStorage, localUploadDir } from '../lib/storage';
import { AuthedRequest, requireAuth, requireRole, requireSellerAccess } from '../middleware/auth';

export const mediaRouter = Router();

const MAX_IMAGE_BYTES = 1_400_000; // 1.4 MB decoded, within the 2 MB JSON body limit
const EXT_BY_MAGIC: { type: string; ext: string; test: (b: Buffer) => boolean }[] = [
  { type: 'image/jpeg', ext: 'jpg', test: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: 'image/png', ext: 'png', test: b => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { type: 'image/webp', ext: 'webp', test: b => b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP' },
  { type: 'image/gif', ext: 'gif', test: b => b.slice(0, 3).toString() === 'GIF' },
];

export function uploadDir(): string {
  return localUploadDir();
}

/**
 * Seller image upload with pluggable storage (local disk or S3-compatible),
 * magic-byte validation, per-user upload quota, and MediaAsset tracking.
 */
mediaRouter.post('/upload', requireAuth, requireSellerAccess(), async (req: AuthedRequest, res, next) => {
  try {
    const input = z.object({
      filename: z.string().min(1).max(120),
      dataBase64: z.string().min(50).max(Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 1000),
    }).parse(req.body);
    const bytes = Buffer.from(input.dataBase64, 'base64');
    if (bytes.length < 64 || bytes.length > MAX_IMAGE_BYTES) {
      throw Object.assign(new Error('Image must be between 64 bytes and 1.4 MB'), { status: 400 });
    }
    const kind = EXT_BY_MAGIC.find(k => k.test(bytes.subarray(0, 16)));
    if (!kind) throw Object.assign(new Error('Only JPEG, PNG, WebP or GIF images are accepted'), { status: 415 });

    const usage = await prisma.mediaAsset.aggregate({
      where: { ownerId: req.user!.sub, status: { not: 'REMOVED' } },
      _sum: { byteSize: true },
    });
    if ((usage._sum.byteSize ?? 0) + bytes.length > env.maxUploadBytesPerUser) {
      throw Object.assign(new Error('Upload storage quota exceeded'), { status: 413 });
    }

    const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 20);
    const safe = input.filename.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^[.-]+/, '').slice(0, 60) || 'image';
    const key = `${digest}-${safe}.${kind.ext}`;
    const storage = getMediaStorage();
    const fallbackBase = `${req.protocol}://${req.get('host') ?? 'localhost'}`;
    const stored = await storage.put(key, bytes, kind.type, fallbackBase);

    const vendor = await prisma.vendor.findUnique({ where: { ownerId: req.user!.sub }, select: { id: true } });
    const asset = await prisma.mediaAsset.upsert({
      where: { storageKey: stored.storageKey },
      update: { url: stored.url, status: 'ACTIVE' },
      create: {
        ownerId: req.user!.sub,
        vendorId: vendor?.id ?? null,
        storageKey: stored.storageKey,
        provider: stored.provider,
        url: stored.url,
        contentType: stored.contentType,
        byteSize: stored.bytes,
        sha256: stored.sha256,
      },
    });
    res.status(201).json({
      id: asset.id,
      url: stored.url,
      bytes: stored.bytes,
      contentType: stored.contentType,
      provider: stored.provider,
    });
  } catch (e) { next(e); }
});

mediaRouter.delete('/:id', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const asset = await prisma.mediaAsset.findUnique({ where: { id: String(req.params.id) } });
    if (!asset) { res.status(404).json({ error: 'Media asset not found' }); return; }
    if (asset.ownerId !== req.user!.sub && req.user!.role !== 'ADMIN') {
      res.status(403).json({ error: 'Forbidden' }); return;
    }
    await getMediaStorage().remove(asset.storageKey);
    await prisma.mediaAsset.update({ where: { id: asset.id }, data: { status: 'REMOVED' } });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

mediaRouter.patch('/:id/moderate', requireAuth, requireRole('ADMIN'), async (req, res, next) => {
  try {
    const { status } = z.object({ status: z.enum(['ACTIVE', 'FLAGGED', 'REMOVED']) }).parse(req.body);
    const asset = await prisma.mediaAsset.update({ where: { id: String(req.params.id) }, data: { status } });
    res.json({ asset });
  } catch (e) { next(e); }
});
