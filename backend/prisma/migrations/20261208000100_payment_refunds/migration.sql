CREATE TABLE "PaymentRefund" (
  "paymentId" TEXT PRIMARY KEY,
  "orderId" TEXT NOT NULL REFERENCES "Order"("id") ON DELETE CASCADE,
  "amountPaise" INTEGER NOT NULL CHECK ("amountPaise" > 0),
  "providerRefundId" TEXT,
  "processed" BOOLEAN NOT NULL DEFAULT false,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "PaymentRefund_processed_updatedAt_idx" ON "PaymentRefund"("processed", "updatedAt");
INSERT INTO "PaymentRefund" ("paymentId", "orderId", "amountPaise", "processed")
SELECT "paymentProviderRef", "id", ROUND(("refundAmount" * 100)::numeric)::integer, "paymentStatus" = 'REFUNDED'
FROM "Order"
WHERE "paymentStatus" IN ('REFUND_DUE', 'REFUNDED') AND "refundAmount" > 0 AND "paymentProviderRef" IS NOT NULL;
