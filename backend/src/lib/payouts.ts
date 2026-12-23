import { env } from './env';

export interface PayoutResult {
  providerRef: string;
  status: 'PROCESSING' | 'PAID' | 'FAILED';
  mode: 'razorpayx' | 'manual';
}

export function razorpayxConfigured(): boolean {
  return Boolean(env.razorpayKeyId && env.razorpayKeySecret && env.razorpayxAccountNumber);
}

/**
 * Execute a payout via RazorpayX when configured, otherwise record it for
 * manual bank transfer settlement by an operator.
 */
export async function executePayout(input: {
  payoutId: string;
  amountPaise: number;
  vendorName: string;
  accountLast4?: string | null;
  ifscCode?: string | null;
  note?: string | null;
}): Promise<PayoutResult> {
  if (!razorpayxConfigured()) {
    return {
      providerRef: `MANUAL-${input.payoutId.slice(0, 8).toUpperCase()}`,
      status: 'PROCESSING',
      mode: 'manual',
    };
  }

  const auth = 'Basic ' + Buffer.from(`${env.razorpayKeyId}:${env.razorpayKeySecret}`).toString('base64');
  const res = await fetch('https://api.razorpay.com/v1/payouts', {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: {
      'Content-Type': 'application/json',
      Authorization: auth,
      'X-Payout-Idempotency': `tamarin-payout-${input.payoutId}`,
    },
    body: JSON.stringify({
      account_number: env.razorpayxAccountNumber,
      amount: input.amountPaise,
      currency: 'INR',
      mode: 'IMPS',
      purpose: 'payout',
      queue_if_low_balance: true,
      reference_id: input.payoutId,
      narration: (input.note || `Tamarin payout ${input.vendorName}`).slice(0, 30),
    }),
  });
  if (!res.ok) {
    throw Object.assign(new Error('Payout provider rejected the request'), { status: 502 });
  }
  const body = (await res.json()) as { id: string; status: string };
  return {
    providerRef: body.id,
    status: body.status === 'processed' ? 'PAID' : body.status === 'rejected' || body.status === 'cancelled' ? 'FAILED' : 'PROCESSING',
    mode: 'razorpayx',
  };
}
