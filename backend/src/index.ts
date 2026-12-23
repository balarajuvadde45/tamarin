import http from 'http';
import { env, dbPublicInfo } from './lib/env';
import { prisma } from './lib/prisma';
import { logger } from './lib/logger';
import { createApp } from './app';
import { redis } from './lib/redis';
import { initSocket, closeSocket } from './socket';
import { expireStaleOnlineOrders, processRefundDueOrders } from './lib/order-lifecycle';
import { drainNotificationOutbox } from './lib/notification-worker';
import { runRetentionCleanup } from './lib/retention';

async function main(): Promise<void> {
  // Fail fast if the DB is unreachable.
  try {
    await prisma.$connect();
    if (redis) await redis.connect();
    logger.info(`PostgreSQL connected: ${dbPublicInfo()}`);
  } catch (err) {
    logger.error(
      { err },
      'Failed to connect to PostgreSQL. Check DATABASE_URL / DB_* in backend/.env',
    );
    process.exit(1);
  }

  const app = createApp();
  const server = http.createServer(app);
  await initSocket(server);

  // Money-critical and notification sweeps: idempotent and safe on every replica.
  const sweeps = setInterval(() => {
    void expireStaleOnlineOrders().catch((err) => logger.error({ err }, 'Stale-order sweep failed'));
    void processRefundDueOrders().catch((err) => logger.error({ err }, 'Refund sweep failed'));
    void drainNotificationOutbox().catch((err) => logger.error({ err }, 'Notification outbox sweep failed'));
  }, 60_000);
  sweeps.unref();

  const retentionSweep = setInterval(() => {
    void runRetentionCleanup().catch((err) => logger.error({ err }, 'Retention cleanup failed'));
  }, 24 * 60 * 60_000);
  retentionSweep.unref();

  server.listen(env.port, process.env.BIND_HOST || '0.0.0.0', () => {
    logger.info({ port: env.port }, 'Tamarin API ready');
  });

  // Graceful shutdown: stop accepting connections, drain, disconnect DB.
  const shutdown = (signal: string): void => {
    logger.info(`${signal} received — shutting down gracefully`);
    clearInterval(sweeps);
    clearInterval(retentionSweep);
    void closeSocket();
    server.close(() => {
      void Promise.all([prisma.$disconnect(), redis?.isOpen ? redis.quit() : Promise.resolve()]).finally(() => {
        logger.info('HTTP server closed and DB disconnected');
        process.exit(0);
      });
    });
    // Force-exit if a connection refuses to drain.
    setTimeout(() => {
      logger.error('Forced shutdown after 10s timeout');
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((e) => {
  logger.error({ err: e }, 'Fatal startup error');
  process.exit(1);
});
