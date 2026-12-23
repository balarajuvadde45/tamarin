export function toPaise(amount: number): number {
  if (!Number.isFinite(amount) || amount < 0 || amount > 10000000) {
    throw Object.assign(new Error('Invalid amount'), { status: 400 });
  }
  return Math.round(amount * 100);
}

export function fromPaise(amount: number): number {
  return amount / 100;
}

export type FulfillmentMode = 'LOCAL_DELIVERY' | 'SELF_PICKUP';

/**
 * Compute delivery fee in integer paise.
 * - SELF_PICKUP is always free.
 * - Sellers offering freeDelivery or orders >= Rs 199 get free delivery.
 * - Distance-based tiering applies when distanceKm is provided.
 */
export function computeDeliveryFeePaise(
  itemPaise: number,
  freeDelivery: boolean,
  fulfillmentMode: FulfillmentMode = 'LOCAL_DELIVERY',
  distanceKm?: number | null,
): number {
  if (fulfillmentMode === 'SELF_PICKUP') return 0;
  if (freeDelivery || itemPaise >= 19900) return 0;
  if (distanceKm != null && Number.isFinite(distanceKm) && distanceKm > 3) {
    const extraKm = Math.ceil(distanceKm - 3);
    return Math.min(9900, 2900 + extraKm * 500);
  }
  return 2900;
}

/** Compute coupon discount in integer paise without exceeding itemTotal. */
export function computeCouponDiscountPaise(
  coupon: { type: string; value: number; maxDiscount: number | null; minOrder: number },
  itemPaise: number,
): number {
  const minPaise = toPaise(coupon.minOrder);
  if (itemPaise < minPaise) return 0;
  let discount = 0;
  if (coupon.type === 'PERCENT') {
    discount = Math.round((itemPaise * coupon.value) / 100);
  } else {
    discount = toPaise(coupon.value);
  }
  if (coupon.maxDiscount != null) {
    discount = Math.min(discount, toPaise(coupon.maxDiscount));
  }
  return Math.max(0, Math.min(discount, itemPaise));
}

// Catalog prices include product GST. Fees are total amounts payable.
export function totals(
  lines: { unitPrice: number; quantity: number; gstRate: number }[],
  freeDelivery: boolean,
  options?: {
    discountPaise?: number;
    fulfillmentMode?: FulfillmentMode;
    distanceKm?: number | null;
  },
) {
  const itemPaise = lines.reduce((sum, line) => sum + toPaise(line.unitPrice) * line.quantity, 0);
  if (!Number.isSafeInteger(itemPaise) || itemPaise > 1000000000) {
    throw Object.assign(new Error('Order total exceeds the supported limit'), { status: 400 });
  }
  const taxPaise = lines.reduce(
    (sum, line) => sum + Math.round((toPaise(line.unitPrice) * line.quantity * line.gstRate) / (100 + line.gstRate)),
    0,
  );
  const deliveryPaise = computeDeliveryFeePaise(
    itemPaise,
    freeDelivery,
    options?.fulfillmentMode ?? 'LOCAL_DELIVERY',
    options?.distanceKm,
  );
  const platformPaise = 500;
  const discountPaise = Math.max(0, Math.min(options?.discountPaise ?? 0, itemPaise));
  const grandPaise = Math.max(0, itemPaise + deliveryPaise + platformPaise - discountPaise);
  return {
    itemTotal: fromPaise(itemPaise),
    tax: fromPaise(taxPaise),
    deliveryFee: fromPaise(deliveryPaise),
    platformFee: fromPaise(platformPaise),
    discount: fromPaise(discountPaise),
    grandTotal: fromPaise(grandPaise),
  };
}

/** Integer paise totals bundle for persistence alongside legacy float columns. */
export function totalsPaise(amounts: ReturnType<typeof totals>) {
  return {
    itemTotalPaise: toPaise(amounts.itemTotal),
    taxPaise: toPaise(amounts.tax),
    deliveryFeePaise: toPaise(amounts.deliveryFee),
    platformFeePaise: toPaise(amounts.platformFee),
    discountPaise: toPaise(amounts.discount),
    grandTotalPaise: toPaise(amounts.grandTotal),
  };
}
