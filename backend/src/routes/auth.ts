import { randomBytes } from 'crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { Role } from '@prisma/client';
import { prisma } from '../lib/prisma';
import {
  decryptSecret,
  encryptSecret,
  generateRefreshToken,
  generateTotpSecret,
  hashOpaqueToken,
  hashPassword,
  signMfaChallengeToken,
  signToken,
  totpUri,
  verifyPassword,
  verifyToken,
  verifyTotp,
} from '../lib/auth';
import { env } from '../lib/env';
import { serializeUser } from '../lib/serializers';
import { AuthedRequest, requireAuth } from '../middleware/auth';
import { normalizePhone, sendOtp, verifyOtp } from '../lib/otp';
import { rateLimitStore } from '../lib/redis';
import { getIo } from '../socket';

export const authRouter = Router();
const phoneSchema = z.string().max(20).transform(normalizePhone);
const otpSchema = z.string().regex(/^\d{6}$/);
const phoneLimiter = rateLimit({
  windowMs: 60 * 60_000, limit: 5, standardHeaders: true, legacyHeaders: false,
  store: rateLimitStore('phone'),
  keyGenerator: req => normalizePhone(String(req.body.phone ?? '')),
  message: { error: 'Too many codes requested. Please try later.' },
  skip: () => process.env.NODE_ENV === 'test',
});

async function issueSessionTokens(
  user: { id: string; role: Role; email: string; tokenVersion: number },
  req: Request,
) {
  const refreshToken = generateRefreshToken();
  const expiresAt = new Date(Date.now() + env.refreshTokenTtlDays * 86_400_000);
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash: hashOpaqueToken(refreshToken),
      userAgent: (req.headers['user-agent'] ?? '').slice(0, 250) || null,
      ipAddress: (req.ip ?? '').slice(0, 80) || null,
      expiresAt,
    },
  });
  const token = signToken({
    sub: user.id,
    role: user.role,
    email: user.email,
    sid: session.id,
    tv: user.tokenVersion,
  });
  return { token, refreshToken, sessionId: session.id, expiresIn: env.jwtExpiresIn };
}

authRouter.post('/send-otp', (req, _res, next) => {
  try { phoneSchema.parse(req.body.phone); next(); } catch (e) { next(e); }
}, phoneLimiter, async (req, res, next) => {
  try {
    const phone = phoneSchema.parse(req.body.phone);
    await sendOtp(phone);
    res.json({ ok: true, message: 'Verification code sent', phone: '+91 ' + phone });
  } catch (e) { next(e); }
});

authRouter.post('/verify-otp', async (req, res, next) => {
  try {
    const body = z.object({
      phone: phoneSchema, otp: otpSchema, name: z.string().trim().min(2).max(100).optional(),
    }).parse(req.body);
    if (!await verifyOtp(body.phone, body.otp)) {
      res.status(401).json({ error: 'Invalid or expired code' }); return;
    }
    const phone = '+91 ' + body.phone;
    const user = await prisma.user.upsert({
      where: { phone },
      create: {
        name: body.name || 'Tamarin User', email: 'user' + body.phone + '@tamarin.local',
        phone, passwordHash: await hashPassword(randomBytes(32).toString('hex')),
        role: Role.CUSTOMER, authProvider: 'phone',
      },
      update: {},
      include: { addresses: true },
    });
    if (user.deletedAt) { res.status(401).json({ error: 'Account unavailable' }); return; }
    if (user.mfaEnabled) {
      res.json({ mfaRequired: true, mfaToken: signMfaChallengeToken(user) });
      return;
    }
    const issued = await issueSessionTokens(user, req);
    res.json({ ...issued, user: serializeUser(user, user.addresses) });
  } catch (e) { next(e); }
});

authRouter.post('/register', async (req, res, next) => {
  try {
    const body = z.object({
      name: z.string().trim().min(2).max(100), email: z.string().email().max(254),
      phone: phoneSchema, otp: otpSchema, password: z.string().min(12).max(72),
    }).parse(req.body);
    if (!await verifyOtp(body.phone, body.otp)) {
      res.status(401).json({ error: 'Invalid or expired code' }); return;
    }
    const user = await prisma.user.create({
      data: {
        name: body.name, email: body.email.toLowerCase().trim(), phone: '+91 ' + body.phone,
        passwordHash: await hashPassword(body.password), role: Role.CUSTOMER, authProvider: 'email',
      }, include: { addresses: true },
    });
    const issued = await issueSessionTokens(user, req);
    res.status(201).json({ ...issued, user: serializeUser(user, user.addresses) });
  } catch (e) { next(e); }
});

authRouter.post('/login', async (req, res, next) => {
  try {
    const body = z.object({
      email: z.string().email().max(254), password: z.string().min(1).max(72),
    }).parse(req.body);
    const user = await prisma.user.findUnique({
      where: { email: body.email.toLowerCase().trim() }, include: { addresses: true },
    });
    if (!user || user.deletedAt || user.authProvider !== 'email' ||
        !await verifyPassword(body.password, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password' }); return;
    }
    if (user.mfaEnabled) {
      res.json({ mfaRequired: true, mfaToken: signMfaChallengeToken(user) });
      return;
    }
    const issued = await issueSessionTokens(user, req);
    res.json({ ...issued, user: serializeUser(user, user.addresses) });
  } catch (e) { next(e); }
});

/** Complete sign-in with TOTP code after password/OTP returned mfaRequired. */
authRouter.post('/mfa/login', async (req, res, next) => {
  try {
    const body = z.object({
      mfaToken: z.string().min(10).max(2048),
      code: z.string().regex(/^\d{6}$/),
    }).parse(req.body);
    let payload;
    try {
      payload = verifyToken(body.mfaToken);
    } catch {
      res.status(401).json({ error: 'MFA challenge expired. Sign in again.' }); return;
    }
    if (payload.purpose !== 'mfa') {
      res.status(401).json({ error: 'Invalid MFA challenge' }); return;
    }
    const user = await prisma.user.findUnique({
      where: { id: payload.sub }, include: { addresses: true },
    });
    if (!user || user.deletedAt || !user.mfaEnabled || !user.mfaSecretEnc) {
      res.status(401).json({ error: 'Account unavailable' }); return;
    }
    if (!verifyTotp(decryptSecret(user.mfaSecretEnc), body.code)) {
      res.status(401).json({ error: 'Invalid authenticator code' }); return;
    }
    const issued = await issueSessionTokens(user, req);
    res.json({ ...issued, user: serializeUser(user, user.addresses) });
  } catch (e) { next(e); }
});

/** Rotate refresh token and issue a fresh short-lived access token. */
authRouter.post('/refresh', async (req, res, next) => {
  try {
    const { refreshToken } = z.object({ refreshToken: z.string().min(20).max(512) }).parse(req.body);
    const tokenHash = hashOpaqueToken(refreshToken);
    const session = await prisma.session.findUnique({
      where: { tokenHash },
      include: { user: { include: { addresses: true } } },
    });
    if (!session || session.user.deletedAt) {
      res.status(401).json({ error: 'Invalid refresh token' }); return;
    }
    if (session.revokedAt) {
      // Reuse of a revoked token signals possible theft: revoke all sessions.
      await prisma.$transaction([
        prisma.session.updateMany({ where: { userId: session.userId, revokedAt: null }, data: { revokedAt: new Date() } }),
        prisma.user.update({ where: { id: session.userId }, data: { tokenVersion: { increment: 1 } } }),
      ]);
      getIo()?.in('user:' + session.userId).disconnectSockets(true);
      res.status(401).json({ error: 'Session revoked. Please sign in again.' }); return;
    }
    if (session.expiresAt <= new Date()) {
      await prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
      res.status(401).json({ error: 'Session expired. Please sign in again.' }); return;
    }
    const nextRefresh = generateRefreshToken();
    const nextExpires = new Date(Date.now() + env.refreshTokenTtlDays * 86_400_000);
    await prisma.session.update({
      where: { id: session.id },
      data: {
        tokenHash: hashOpaqueToken(nextRefresh),
        lastUsedAt: new Date(),
        expiresAt: nextExpires,
        userAgent: (req.headers['user-agent'] ?? session.userAgent ?? '').slice(0, 250) || null,
      },
    });
    const token = signToken({
      sub: session.user.id,
      role: session.user.role,
      email: session.user.email,
      sid: session.id,
      tv: session.user.tokenVersion,
    });
    res.json({
      token,
      refreshToken: nextRefresh,
      sessionId: session.id,
      expiresIn: env.jwtExpiresIn,
      user: serializeUser(session.user, session.user.addresses),
    });
  } catch (e) { next(e); }
});

/** Revoke the current session (or supplied refresh token). */
authRouter.post('/logout', async (req: AuthedRequest, res, next) => {
  try {
    const body = z.object({ refreshToken: z.string().max(512).optional() }).parse(req.body ?? {});
    const now = new Date();
    if (body.refreshToken) {
      await prisma.session.updateMany({
        where: { tokenHash: hashOpaqueToken(body.refreshToken), revokedAt: null },
        data: { revokedAt: now },
      });
    }
    const header = req.headers.authorization;
    if (header?.startsWith('Bearer ')) {
      try {
        const payload = verifyToken(header.slice(7));
        if (payload.sid) {
          await prisma.session.updateMany({
            where: { id: payload.sid, userId: payload.sub, revokedAt: null },
            data: { revokedAt: now },
          });
        }
      } catch { /* ignore expired access token on logout */ }
    }
    res.json({ ok: true });
  } catch (e) { next(e); }
});

/** Revoke every active device session and invalidate all issued access tokens. */
authRouter.post('/logout-all', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.user!.sub;
    await prisma.$transaction([
      prisma.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),
      prisma.user.update({ where: { id: userId }, data: { tokenVersion: { increment: 1 } } }),
    ]);
    getIo()?.in('user:' + userId).disconnectSockets(true);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

/** List active device sessions for the signed-in user. */
authRouter.get('/sessions', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const sessions = await prisma.session.findMany({
      where: { userId: req.user!.sub, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
      select: { id: true, userAgent: true, ipAddress: true, lastUsedAt: true, createdAt: true, expiresAt: true },
    });
    res.json({
      currentSessionId: req.user?.sid ?? null,
      sessions: sessions.map(s => ({
        ...s,
        isCurrent: s.id === req.user?.sid,
        lastUsedAt: s.lastUsedAt.toISOString(),
        createdAt: s.createdAt.toISOString(),
        expiresAt: s.expiresAt.toISOString(),
      })),
    });
  } catch (e) { next(e); }
});

authRouter.delete('/sessions/:id', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const updated = await prisma.session.updateMany({
      where: { id: String(req.params.id), userId: req.user!.sub, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (updated.count === 0) { res.status(404).json({ error: 'Session not found' }); return; }
    res.json({ ok: true });
  } catch (e) { next(e); }
});

/** Start password recovery via SMS OTP on the phone attached to the account. */
authRouter.post('/forgot-password', phoneLimiter, async (req, res, next) => {
  try {
    const body = z.object({
      email: z.string().email().max(254).optional(),
      phone: phoneSchema.optional(),
    }).refine(d => Boolean(d.email || d.phone), 'Provide email or phone number').parse(req.body);
    const user = await prisma.user.findFirst({
      where: {
        deletedAt: null,
        authProvider: 'email',
        ...(body.email ? { email: body.email.toLowerCase().trim() } : { phone: '+91 ' + body.phone }),
      },
    });
    // Always return a neutral message so account existence cannot be enumerated.
    if (user && !user.phone.startsWith('deleted:')) {
      await sendOtp(normalizePhone(user.phone));
    }
    res.json({ ok: true, message: 'If an eligible account exists, a verification code has been sent.' });
  } catch (e) { next(e); }
});

/** Reset password using a verified phone OTP and revoke all existing sessions. */
authRouter.post('/reset-password', async (req, res, next) => {
  try {
    const body = z.object({
      email: z.string().email().max(254),
      otp: otpSchema,
      newPassword: z.string().min(12).max(72),
    }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email.toLowerCase().trim() } });
    if (!user || user.deletedAt || user.authProvider !== 'email') {
      res.status(401).json({ error: 'Invalid or expired code' }); return;
    }
    if (!await verifyOtp(normalizePhone(user.phone), body.otp)) {
      res.status(401).json({ error: 'Invalid or expired code' }); return;
    }
    await prisma.$transaction([
      prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await hashPassword(body.newPassword), tokenVersion: { increment: 1 } },
      }),
      prisma.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    getIo()?.in('user:' + user.id).disconnectSockets(true);
    res.json({ ok: true, message: 'Password updated. Please sign in with your new password.' });
  } catch (e) { next(e); }
});

/** Begin TOTP MFA setup (stores encrypted pending secret until verified). */
authRouter.post('/mfa/setup', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.sub } });
    const secret = generateTotpSecret();
    await prisma.user.update({
      where: { id: user.id },
      data: { mfaSecretEnc: encryptSecret(secret), mfaEnabled: false },
    });
    res.json({ secret, otpauthUrl: totpUri(secret, user.email) });
  } catch (e) { next(e); }
});

/** Confirm TOTP code to enable MFA on the account. */
authRouter.post('/mfa/verify', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const { code } = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(req.body);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.sub } });
    if (!user.mfaSecretEnc || !verifyTotp(decryptSecret(user.mfaSecretEnc), code)) {
      res.status(400).json({ error: 'Invalid authenticator code' }); return;
    }
    await prisma.user.update({ where: { id: user.id }, data: { mfaEnabled: true } });
    res.json({ ok: true, mfaEnabled: true });
  } catch (e) { next(e); }
});

authRouter.post('/mfa/disable', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const { code } = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(req.body);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.sub } });
    if (!user.mfaEnabled || !user.mfaSecretEnc || !verifyTotp(decryptSecret(user.mfaSecretEnc), code)) {
      res.status(400).json({ error: 'Invalid authenticator code' }); return;
    }
    await prisma.user.update({ where: { id: user.id }, data: { mfaEnabled: false, mfaSecretEnc: null } });
    res.json({ ok: true, mfaEnabled: false });
  } catch (e) { next(e); }
});

authRouter.get('/me', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: req.user!.sub }, include: { addresses: true, vendor: true, favorites: true },
    });
    res.json({
      user: {
        ...serializeUser(user, user.addresses),
        mfaEnabled: user.mfaEnabled,
        favoriteVendorIds: user.favorites.flatMap(f => f.vendorId ? [f.vendorId] : []),
        favoriteProductIds: user.favorites.flatMap(f => f.productId ? [f.productId] : []),
      }, vendorId: user.vendor?.id ?? null,
    });
  } catch (e) { next(e); }
});

authRouter.patch('/me', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const body = z.object({ name: z.string().trim().min(2).max(100) }).strict().parse(req.body);
    const user = await prisma.user.update({
      where: { id: req.user!.sub }, data: body, include: { addresses: true },
    });
    res.json({ user: serializeUser(user, user.addresses) });
  } catch (e) { next(e); }
});

authRouter.post('/me/delete', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const body = z.object({
      confirmation: z.literal('DELETE'), password: z.string().max(72).optional(), otp: otpSchema.optional(),
    }).parse(req.body);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.sub } });
    const verified = user.authProvider === 'email' && body.password
      ? await verifyPassword(body.password, user.passwordHash)
      : body.otp ? await verifyOtp(user.phone, body.otp) : false;
    if (!verified) { res.status(401).json({ error: 'Confirm with your password or a fresh phone code' }); return; }
    const digitsPhone = user.phone.replace(/\D/g, '').slice(-10);
    await prisma.$transaction(async tx => {
      const active = await tx.order.count({ where: {
        OR: [{ customerId: user.id }, { vendor: { ownerId: user.id } }],
        status: { notIn: ['DELIVERED', 'CANCELLED'] },
      } });
      if (active) throw Object.assign(new Error('Complete or cancel active orders before deleting your account'), { status: 409 });
      await tx.session.deleteMany({ where: { userId: user.id } });
      await tx.passwordResetToken.deleteMany({ where: { userId: user.id } });
      await tx.favorite.deleteMany({ where: { userId: user.id } });
      await tx.activityLog.deleteMany({ where: { userId: user.id } });
      await tx.sellerApplication.deleteMany({
        where: {
          OR: [
            { email: user.email },
            { phone: user.phone },
            ...(digitsPhone ? [{ phone: digitsPhone }] : []),
          ],
        },
      });
      await tx.address.deleteMany({ where: { userId: user.id, orders: { none: {} } } });
      // Financial records stay linked to an anonymized account; retained addresses are not public.
      await tx.vendor.updateMany({ where: { ownerId: user.id }, data: {
        isApproved: false, isOpen: false, supportEmail: null, supportPhone: null,
        pan: null, bankAccountLast4: null, ifscCode: null, bankVerified: false,
      } });
      await tx.user.update({ where: { id: user.id }, data: {
        name: 'Deleted account', email: user.id + '@deleted.invalid', phone: 'deleted:' + user.id,
        avatarUrl: null, googleId: null, mfaEnabled: false, mfaSecretEnc: null,
        tokenVersion: { increment: 1 },
        passwordHash: await hashPassword(randomBytes(32).toString('hex')),
        role: Role.CUSTOMER, deletedAt: new Date(),
      } });
    }, { isolationLevel: 'Serializable' });
    getIo()?.in('user:' + user.id).disconnectSockets(true);
    res.json({ ok: true });
  } catch (e) { next(e); }
});
