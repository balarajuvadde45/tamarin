import { Prisma } from '@prisma/client';

/**
 * Durable notification queue. Rows are written inside the same transaction as
 * the state change they belong to, so a crash cannot lose a notification.
 * IN_APP rows are marked SENT immediately so the buyer inbox can read them;
 * external channels (PUSH, EMAIL, WHATSAPP) are queued as PENDING for the
 * notification worker in lib/notification-worker.ts.
 */
export type NotificationChannel = 'IN_APP' | 'PUSH' | 'EMAIL' | 'WHATSAPP';

export type NotificationTemplate =
  | 'ORDER_PLACED'
  | 'ORDER_CONFIRMED'
  | 'ORDER_PREPARING'
  | 'ORDER_OUT_FOR_DELIVERY'
  | 'ORDER_DELIVERED'
  | 'ORDER_CANCELLED'
  | 'PAYMENT_RECEIVED'
  | 'PAYMENT_FAILED'
  | 'RETURN_REQUESTED'
  | 'RETURN_UPDATED'
  | 'PAYOUT_UPDATED'
  | 'QUOTE_UPDATED'
  | 'TICKET_REPLIED';

const CUSTOMER_MESSAGE: Record<NotificationTemplate, string> = {
  ORDER_PLACED: 'Your order is placed',
  ORDER_CONFIRMED: 'The seller confirmed your order',
  ORDER_PREPARING: 'Your order is being prepared',
  ORDER_OUT_FOR_DELIVERY: 'Your order is out for delivery',
  ORDER_DELIVERED: 'Your order was delivered',
  ORDER_CANCELLED: 'Your order was cancelled',
  PAYMENT_RECEIVED: 'Payment received for your order',
  PAYMENT_FAILED: 'Payment failed for your order',
  RETURN_REQUESTED: 'Your return request was submitted',
  RETURN_UPDATED: 'Your return request was updated',
  PAYOUT_UPDATED: 'Your payout status was updated',
  QUOTE_UPDATED: 'Your bulk quote request was updated',
  TICKET_REPLIED: 'New reply on your support ticket',
};

type Client = Prisma.TransactionClient | typeof import('./prisma').prisma;

export async function queueNotification(
  client: Client,
  input: {
    userId?: string | null;
    orderId?: string | null;
    template: NotificationTemplate;
    channel?: NotificationChannel;
    payload?: Record<string, unknown>;
  },
): Promise<void> {
  if (!input.userId) return;
  const channel = input.channel ?? 'IN_APP';
  const isInApp = channel === 'IN_APP';
  await client.notificationOutbox.create({
    data: {
      userId: input.userId,
      orderId: input.orderId ?? null,
      channel,
      status: isInApp ? 'SENT' : 'PENDING',
      sentAt: isInApp ? new Date() : null,
      template: input.template,
      payloadJson: JSON.stringify({
        message: CUSTOMER_MESSAGE[input.template],
        ...(input.payload ?? {}),
      }),
    },
  });
}
