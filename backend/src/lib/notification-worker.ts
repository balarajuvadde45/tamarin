import { env } from './env';
import { logger } from './logger';
import { prisma } from './prisma';

const MAX_ATTEMPTS = 5;
const BATCH_SIZE = 20;

interface DeliveryPayload {
  message?: string;
  toEmail?: string;
  toPhone?: string;
  fcmToken?: string;
  title?: string;
}

async function sendEmail(to: string, subject: string, text: string): Promise<void> {
  if (!env.resendApiKey) {
    throw new Error('Email provider not configured');
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: `Bearer ${env.resendApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.resendFromEmail,
      to: [to],
      subject,
      text,
    }),
  });
  if (!res.ok) throw new Error(`Email send failed (${res.status})`);
}

async function sendPush(fcmToken: string, title: string, body: string): Promise<void> {
  if (!env.fcmServerKey) {
    throw new Error('Push provider not configured');
  }
  const res = await fetch('https://fcm.googleapis.com/fcm/send', {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: `key=${env.fcmServerKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      to: fcmToken,
      notification: { title, body },
    }),
  });
  if (!res.ok) throw new Error(`Push send failed (${res.status})`);
}

async function sendWhatsApp(toPhone: string, body: string): Promise<void> {
  if (!env.twilioAccountSid || !env.twilioAuthToken || !env.twilioWhatsappFrom) {
    throw new Error('WhatsApp provider not configured');
  }
  const auth = Buffer.from(`${env.twilioAccountSid}:${env.twilioAuthToken}`).toString('base64');
  const params = new URLSearchParams({
    From: `whatsapp:${env.twilioWhatsappFrom}`,
    To: `whatsapp:${toPhone.replace(/\s+/g, '')}`,
    Body: body,
  });
  const res = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env.twilioAccountSid)}/Messages.json`,
    {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    },
  );
  if (!res.ok) throw new Error(`WhatsApp send failed (${res.status})`);
}

/**
 * Multi-instance-safe notification outbox worker.
 * Atomically claims PENDING rows (updating to PROCESSING) so replicas never
 * double-send, applies exponential backoff on failure, and catches all errors
 * so a transient database or provider outage can never crash the API process.
 */
export async function drainNotificationOutbox(): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  try {
    const now = new Date();
    const candidates = await prisma.notificationOutbox.findMany({
      where: {
        status: 'PENDING',
        attempts: { lt: MAX_ATTEMPTS },
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      orderBy: { createdAt: 'asc' },
      take: BATCH_SIZE,
    });

    for (const row of candidates) {
      const claim = await prisma.notificationOutbox.updateMany({
        where: { id: row.id, status: 'PENDING' },
        data: { status: 'PROCESSING', attempts: { increment: 1 } },
      });
      if (claim.count !== 1) continue;

      const nextAttempts = row.attempts + 1;
      try {
        const payload = JSON.parse(row.payloadJson || '{}') as DeliveryPayload;
        const message = payload.message || `Order update: ${row.template}`;
        const title = payload.title || 'Tamarin';

        if (row.channel === 'IN_APP') {
          // Already visible in buyer inbox.
        } else if (row.channel === 'EMAIL') {
          if (!payload.toEmail) throw new Error('Missing recipient email');
          await sendEmail(payload.toEmail, title, message);
        } else if (row.channel === 'PUSH') {
          if (!payload.fcmToken) throw new Error('Missing push token');
          await sendPush(payload.fcmToken, title, message);
        } else if (row.channel === 'WHATSAPP') {
          if (!payload.toPhone) throw new Error('Missing WhatsApp phone');
          await sendWhatsApp(payload.toPhone, message);
        }

        await prisma.notificationOutbox.update({
          where: { id: row.id },
          data: { status: 'SENT', sentAt: new Date(), lastError: null },
        });
        sent++;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Delivery error';
        const exhausted = nextAttempts >= MAX_ATTEMPTS;
        const backoffMs = Math.min(30 * 60_000, Math.pow(2, nextAttempts) * 15_000);
        await prisma.notificationOutbox.update({
          where: { id: row.id },
          data: exhausted
            ? { status: 'FAILED', failedAt: new Date(), lastError: message.slice(0, 500) }
            : { status: 'PENDING', nextAttemptAt: new Date(Date.now() + backoffMs), lastError: message.slice(0, 500) },
        }).catch(() => {});
        failed++;
      }
    }
  } catch (err) {
    logger.error({ err }, 'Notification outbox drain failed');
  }
  return { sent, failed };
}
