import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import {
  computeTotp,
  decryptSecret,
  encryptSecret,
  generateTotpSecret,
  verifyTotp,
} from '../lib/auth';
import {
  computeCouponDiscountPaise,
  computeDeliveryFeePaise,
  totals,
  totalsPaise,
} from '../lib/pricing';

describe('marketplace enhancements', () => {
  const app = createApp();

  it('requires auth for new protected endpoints', async () => {
    expect((await request(app).get('/api/auth/sessions')).status).toBe(401);
    expect((await request(app).post('/api/auth/logout-all')).status).toBe(401);
    expect((await request(app).post('/api/coupons/validate').send({})).status).toBe(401);
    expect((await request(app).get('/api/returns')).status).toBe(401);
    expect((await request(app).get('/api/support/tickets')).status).toBe(401);
    expect((await request(app).get('/api/b2b/profile')).status).toBe(401);
    expect((await request(app).get('/api/payouts/seller')).status).toBe(401);
    expect((await request(app).post('/api/orders/batch').send({})).status).toBe(401);
  });

  it('encrypts, decrypts, and verifies TOTP MFA secrets', () => {
    const secret = generateTotpSecret();
    const enc = encryptSecret(secret);
    expect(enc).not.toContain(secret);
    expect(decryptSecret(enc)).toBe(secret);
    const code = computeTotp(secret);
    expect(verifyTotp(secret, code)).toBe(true);
    expect(verifyTotp(secret, '000000')).toBe(code === '000000');
    expect(verifyTotp(secret, 'abc')).toBe(false);
  });

  it('calculates coupon discounts accurately in integer paise', () => {
    expect(
      computeCouponDiscountPaise({ type: 'PERCENT', value: 20, maxDiscount: 50, minOrder: 200 }, 50000),
    ).toBe(5000);
    expect(
      computeCouponDiscountPaise({ type: 'FLAT', value: 100, maxDiscount: null, minOrder: 300 }, 25000),
    ).toBe(0);
    expect(
      computeCouponDiscountPaise({ type: 'FLAT', value: 500, maxDiscount: null, minOrder: 0 }, 30000),
    ).toBe(30000);
  });

  it('applies free delivery on store pickup and distance-based fee for delivery', () => {
    expect(computeDeliveryFeePaise(10000, false, 'SELF_PICKUP', 10)).toBe(0);
    expect(computeDeliveryFeePaise(10000, false, 'LOCAL_DELIVERY', 2)).toBe(2900);
    expect(computeDeliveryFeePaise(10000, false, 'LOCAL_DELIVERY', 5)).toBe(3900);
    expect(computeDeliveryFeePaise(25000, false, 'LOCAL_DELIVERY', 8)).toBe(0);
  });

  it('applies discount and returns integer paise bundle from totals', () => {
    const amounts = totals(
      [{ unitPrice: 200, quantity: 2, gstRate: 18 }],
      false,
      { discountPaise: 5000, fulfillmentMode: 'SELF_PICKUP' },
    );
    expect(amounts.discount).toBe(50);
    expect(amounts.deliveryFee).toBe(0);
    expect(amounts.grandTotal).toBe(355);
    expect(totalsPaise(amounts).grandTotalPaise).toBe(35500);
  });
});
