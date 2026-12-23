import { Request, Response, NextFunction } from 'express';
import { Role } from '@prisma/client';
import { verifyToken, JwtPayload } from '../lib/auth';
import { prisma } from '../lib/prisma';

export type AuthedRequest = Request & {
  user?: JwtPayload;
};

export async function requireAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  let payload: JwtPayload;
  try {
    payload = verifyToken(header.slice(7));
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }
  if (payload.purpose === 'mfa') {
    res.status(401).json({ error: 'MFA verification required' });
    return;
  }
  try {
    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || user.deletedAt) {
      res.status(401).json({ error: 'Account unavailable' });
      return;
    }
    if (payload.tv != null && payload.tv !== user.tokenVersion) {
      res.status(401).json({ error: 'Session revoked. Please sign in again.' });
      return;
    }
    if (payload.sid) {
      const session = await prisma.session.findUnique({
        where: { id: payload.sid },
        select: { revokedAt: true, expiresAt: true },
      });
      if (!session || session.revokedAt || session.expiresAt <= new Date()) {
        res.status(401).json({ error: 'Session expired. Please sign in again.' });
        return;
      }
    }
    req.user = {
      sub: user.id,
      email: user.email,
      role: user.role,
      sid: payload.sid,
      tv: user.tokenVersion,
    };
    next();
  } catch (error) {
    next(error);
  }
}

export async function optionalAuth(
  req: AuthedRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    try {
      const payload = verifyToken(header.slice(7));
      if (payload.purpose !== 'mfa') {
        const user = await prisma.user.findUnique({
          where: { id: payload.sub },
          select: { id: true, email: true, role: true, deletedAt: true, tokenVersion: true },
        });
        if (user && !user.deletedAt && (payload.tv == null || payload.tv === user.tokenVersion)) {
          req.user = {
            sub: user.id,
            email: user.email,
            role: user.role,
            sid: payload.sid,
            tv: user.tokenVersion,
          };
        }
      }
    } catch {
      // ignore invalid optional token
    }
  }
  next();
}

export function requireRole(...roles: Role[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    next();
  };
}

/**
 * Seller routes: trust JWT SELLER/ADMIN, or refresh from DB if user
 * owns a business (fixes stale JWT after open-business).
 */
export function requireSellerAccess() {
  return async (
    req: AuthedRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized — login required' });
      return;
    }
    if (req.user.role === Role.SELLER || req.user.role === Role.ADMIN) {
      next();
      return;
    }

    try {
      const user = await prisma.user.findUnique({
        where: { id: req.user.sub },
        include: { vendor: true },
      });
      if (!user || user.deletedAt) {
        res.status(401).json({ error: 'User not found' });
        return;
      }
      if (user.role === Role.SELLER || user.role === Role.ADMIN || user.vendor) {
        req.user = {
          ...req.user,
          role: user.role === Role.ADMIN ? Role.ADMIN : Role.SELLER,
        };
        next();
        return;
      }
      res.status(403).json({
        error:
          'Forbidden — open a business account from your buyer login first (Sell → Create business).',
      });
    } catch (e) {
      next(e);
    }
  };
}
