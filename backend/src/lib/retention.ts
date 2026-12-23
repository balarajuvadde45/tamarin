import { prisma } from './prisma';
import { logger } from './logger';

export interface RetentionReport {
  sessionsDeleted: number;
  resetTokensDeleted: number;
  outboxDeleted: number;
  activityLogsDeleted: number;
}

/**
 * Scheduled data-retention cleanup job.
 * Purges expired/revoked sessions, used/expired password reset tokens,
 * old delivered/failed notification outbox entries, and stale activity logs.
 * Order-linked transaction records and invoices are intentionally retained
 * per statutory accounting requirements.
 */
export async function runRetentionCleanup(now = new Date()): Promise<RetentionReport> {
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);

  const [sessions, resets, outbox, activity] = await Promise.all([
    prisma.session.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: daysAgo(30) } },
          { revokedAt: { lt: daysAgo(30) } },
        ],
      },
    }),
    prisma.passwordResetToken.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: daysAgo(7) } },
          { usedAt: { lt: daysAgo(7) } },
        ],
      },
    }),
    prisma.notificationOutbox.deleteMany({
      where: {
        status: { in: ['SENT', 'FAILED'] },
        createdAt: { lt: daysAgo(90) },
      },
    }),
    prisma.activityLog.deleteMany({
      where: { createdAt: { lt: daysAgo(180) } },
    }),
  ]);

  const report: RetentionReport = {
    sessionsDeleted: sessions.count,
    resetTokensDeleted: resets.count,
    outboxDeleted: outbox.count,
    activityLogsDeleted: activity.count,
  };
  logger.info(report, 'Retention cleanup completed');
  return report;
}
