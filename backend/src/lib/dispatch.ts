import { env } from './env';

export interface DispatchRequest {
  orderId: string;
  pickup: { name: string; address: string; pincode: string; phone: string };
  drop: { name: string; address: string; pincode: string; phone: string };
  codAmountPaise: number;
}

export interface DispatchResult {
  provider: string;
  trackingId: string;
  partnerName: string;
  estimatedEtaMinutes: number;
}

export interface DispatchAdapter {
  readonly name: string;
  requestCourier(input: DispatchRequest): Promise<DispatchResult>;
}

/** Default adapter when sellers manage their own local delivery fleet. */
class ManualDispatchAdapter implements DispatchAdapter {
  readonly name = 'manual';
  async requestCourier(input: DispatchRequest): Promise<DispatchResult> {
    return {
      provider: 'manual',
      trackingId: `LOCAL-${input.orderId.slice(0, 8).toUpperCase()}`,
      partnerName: 'Seller local delivery',
      estimatedEtaMinutes: 45,
    };
  }
}

export function getDispatchAdapter(): DispatchAdapter {
  // Additional courier adapters (e.g., Shiprocket, Porter, Shadowfax) can be
  // registered here based on env.dispatchProvider without changing route code.
  switch (env.dispatchProvider) {
    default:
      return new ManualDispatchAdapter();
  }
}
