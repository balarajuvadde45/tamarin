-- Marketplace enhancements: sessions/refresh tokens, MFA, password reset,
-- category hierarchy, coupons & redemptions, B2B profiles & bulk quotes,
-- returns & support tickets, seller payouts, media assets, review reports,
-- scheduled delivery/pickup, batch checkout group, and integer paise columns.

-- User security fields
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "mfaEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "mfaSecretEnc" TEXT,
  ADD COLUMN IF NOT EXISTS "tokenVersion" INTEGER NOT NULL DEFAULT 0;

-- Rotating refresh sessions
CREATE TABLE IF NOT EXISTS "Session" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "tokenHash" TEXT NOT NULL UNIQUE,
  "userAgent" TEXT,
  "ipAddress" TEXT,
  "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "Session_userId_revokedAt_idx" ON "Session"("userId", "revokedAt");
CREATE INDEX IF NOT EXISTS "Session_expiresAt_idx" ON "Session"("expiresAt");

-- Password reset tokens
CREATE TABLE IF NOT EXISTS "PasswordResetToken" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "tokenHash" TEXT NOT NULL UNIQUE,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "PasswordResetToken_userId_expiresAt_idx" ON "PasswordResetToken"("userId", "expiresAt");

-- Category hierarchy
ALTER TABLE "ShopCategory"
  ADD COLUMN IF NOT EXISTS "parentId" TEXT REFERENCES "ShopCategory"("id"),
  ADD COLUMN IF NOT EXISTS "isActive" BOOLEAN NOT NULL DEFAULT true;
CREATE INDEX IF NOT EXISTS "ShopCategory_parentId_sortOrder_idx" ON "ShopCategory"("parentId", "sortOrder");

-- Vendor payout IFSC
ALTER TABLE "Vendor"
  ADD COLUMN IF NOT EXISTS "ifscCode" TEXT;

-- Product galleries, structured variants, and integer paise fields
ALTER TABLE "Product"
  ADD COLUMN IF NOT EXISTS "pricePaise" INTEGER,
  ADD COLUMN IF NOT EXISTS "mrpPaise" INTEGER,
  ADD COLUMN IF NOT EXISTS "variantsJson" TEXT NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS "imagesJson" TEXT NOT NULL DEFAULT '[]';

UPDATE "Product"
SET "pricePaise" = ROUND(("price" * 100)::numeric)::integer
WHERE "pricePaise" IS NULL;
UPDATE "Product"
SET "mrpPaise" = ROUND(("mrp" * 100)::numeric)::integer
WHERE "mrp" IS NOT NULL AND "mrpPaise" IS NULL;

-- Order minor-unit fields, batch checkout, scheduled delivery
ALTER TABLE "Order"
  ADD COLUMN IF NOT EXISTS "itemTotalPaise" INTEGER,
  ADD COLUMN IF NOT EXISTS "deliveryFeePaise" INTEGER,
  ADD COLUMN IF NOT EXISTS "platformFeePaise" INTEGER,
  ADD COLUMN IF NOT EXISTS "taxPaise" INTEGER,
  ADD COLUMN IF NOT EXISTS "discountPaise" INTEGER,
  ADD COLUMN IF NOT EXISTS "grandTotalPaise" INTEGER,
  ADD COLUMN IF NOT EXISTS "checkoutGroupId" TEXT,
  ADD COLUMN IF NOT EXISTS "scheduledFor" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "deliveryDistanceKm" DOUBLE PRECISION;

UPDATE "Order"
SET
  "itemTotalPaise" = ROUND(("itemTotal" * 100)::numeric)::integer,
  "deliveryFeePaise" = ROUND(("deliveryFee" * 100)::numeric)::integer,
  "platformFeePaise" = ROUND(("platformFee" * 100)::numeric)::integer,
  "taxPaise" = ROUND(("tax" * 100)::numeric)::integer,
  "discountPaise" = ROUND(("discount" * 100)::numeric)::integer,
  "grandTotalPaise" = ROUND(("grandTotal" * 100)::numeric)::integer
WHERE "grandTotalPaise" IS NULL;

CREATE INDEX IF NOT EXISTS "Order_checkoutGroupId_idx" ON "Order"("checkoutGroupId");

-- OrderItem minor-unit fields
ALTER TABLE "OrderItem"
  ADD COLUMN IF NOT EXISTS "unitPricePaise" INTEGER,
  ADD COLUMN IF NOT EXISTS "lineTaxPaise" INTEGER;

UPDATE "OrderItem"
SET
  "unitPricePaise" = ROUND(("unitPrice" * 100)::numeric)::integer,
  "lineTaxPaise" = ROUND(("lineTax" * 100)::numeric)::integer
WHERE "unitPricePaise" IS NULL;

-- Coupons & redemptions
ALTER TABLE "Coupon"
  ADD COLUMN IF NOT EXISTS "vendorId" TEXT REFERENCES "Vendor"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "startsAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "endsAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "usageLimit" INTEGER,
  ADD COLUMN IF NOT EXISTS "usedCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "perUserLimit" INTEGER,
  ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE TABLE IF NOT EXISTS "CouponRedemption" (
  "id" TEXT PRIMARY KEY,
  "couponId" TEXT NOT NULL REFERENCES "Coupon"("id") ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "orderId" TEXT NOT NULL REFERENCES "Order"("id") ON DELETE CASCADE,
  "discountPaise" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE("couponId", "orderId")
);
CREATE INDEX IF NOT EXISTS "CouponRedemption_couponId_userId_idx" ON "CouponRedemption"("couponId", "userId");
CREATE INDEX IF NOT EXISTS "CouponRedemption_orderId_idx" ON "CouponRedemption"("orderId");

-- Review reports
CREATE TABLE IF NOT EXISTS "ReviewReport" (
  "id" TEXT PRIMARY KEY,
  "reviewId" TEXT NOT NULL REFERENCES "Review"("id") ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "reason" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "resolvedBy" TEXT,
  "resolutionNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE("reviewId", "userId")
);
CREATE INDEX IF NOT EXISTS "ReviewReport_status_createdAt_idx" ON "ReviewReport"("status", "createdAt");

-- Ledger minor units & seller payouts
ALTER TABLE "SellerLedgerEntry"
  ADD COLUMN IF NOT EXISTS "amountPaise" INTEGER;
UPDATE "SellerLedgerEntry"
SET "amountPaise" = ROUND(("amount" * 100)::numeric)::integer
WHERE "amountPaise" IS NULL;

CREATE TABLE IF NOT EXISTS "SellerPayout" (
  "id" TEXT PRIMARY KEY,
  "vendorId" TEXT NOT NULL REFERENCES "Vendor"("id") ON DELETE CASCADE,
  "amountPaise" INTEGER NOT NULL CHECK ("amountPaise" > 0),
  "status" TEXT NOT NULL DEFAULT 'REQUESTED',
  "bankAccountLast4" TEXT,
  "ifscCode" TEXT,
  "providerRef" TEXT,
  "note" TEXT,
  "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processedAt" TIMESTAMP(3),
  "processedBy" TEXT
);
CREATE INDEX IF NOT EXISTS "SellerPayout_vendorId_requestedAt_idx" ON "SellerPayout"("vendorId", "requestedAt");
CREATE INDEX IF NOT EXISTS "SellerPayout_status_requestedAt_idx" ON "SellerPayout"("status", "requestedAt");

-- Returns & replacements
CREATE TABLE IF NOT EXISTS "ReturnRequest" (
  "id" TEXT PRIMARY KEY,
  "orderId" TEXT NOT NULL REFERENCES "Order"("id") ON DELETE CASCADE,
  "orderItemId" TEXT NOT NULL REFERENCES "OrderItem"("id") ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "vendorId" TEXT NOT NULL REFERENCES "Vendor"("id") ON DELETE CASCADE,
  "type" TEXT NOT NULL DEFAULT 'RETURN',
  "reason" TEXT NOT NULL,
  "description" TEXT,
  "quantity" INTEGER NOT NULL CHECK ("quantity" > 0),
  "status" TEXT NOT NULL DEFAULT 'REQUESTED',
  "sellerNote" TEXT,
  "refundAmountPaise" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "ReturnRequest_userId_createdAt_idx" ON "ReturnRequest"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "ReturnRequest_vendorId_status_createdAt_idx" ON "ReturnRequest"("vendorId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "ReturnRequest_orderId_idx" ON "ReturnRequest"("orderId");

-- Support tickets & messages
CREATE TABLE IF NOT EXISTS "SupportTicket" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "orderId" TEXT REFERENCES "Order"("id") ON DELETE SET NULL,
  "subject" TEXT NOT NULL,
  "category" TEXT NOT NULL DEFAULT 'ORDER',
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "priority" TEXT NOT NULL DEFAULT 'NORMAL',
  "assignedTo" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "SupportTicket_userId_createdAt_idx" ON "SupportTicket"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "SupportTicket_status_updatedAt_idx" ON "SupportTicket"("status", "updatedAt");

CREATE TABLE IF NOT EXISTS "SupportMessage" (
  "id" TEXT PRIMARY KEY,
  "ticketId" TEXT NOT NULL REFERENCES "SupportTicket"("id") ON DELETE CASCADE,
  "senderId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "senderRole" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "SupportMessage_ticketId_createdAt_idx" ON "SupportMessage"("ticketId", "createdAt");

-- B2B buyer profiles & bulk quote requests
CREATE TABLE IF NOT EXISTS "BusinessBuyerProfile" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL UNIQUE REFERENCES "User"("id") ON DELETE CASCADE,
  "companyName" TEXT NOT NULL,
  "gstin" TEXT,
  "pan" TEXT,
  "businessType" TEXT NOT NULL DEFAULT 'RETAILER',
  "billingAddress" TEXT,
  "creditRequested" BOOLEAN NOT NULL DEFAULT false,
  "verifiedStatus" TEXT NOT NULL DEFAULT 'PENDING',
  "verifiedAt" TIMESTAMP(3),
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS "BulkQuoteRequest" (
  "id" TEXT PRIMARY KEY,
  "buyerId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "vendorId" TEXT NOT NULL REFERENCES "Vendor"("id") ON DELETE CASCADE,
  "productId" TEXT NOT NULL REFERENCES "Product"("id") ON DELETE CASCADE,
  "quantity" INTEGER NOT NULL CHECK ("quantity" > 0),
  "targetPricePaise" INTEGER,
  "notes" TEXT,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "sellerReplyPricePaise" INTEGER,
  "sellerNote" TEXT,
  "expiresAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "BulkQuoteRequest_buyerId_createdAt_idx" ON "BulkQuoteRequest"("buyerId", "createdAt");
CREATE INDEX IF NOT EXISTS "BulkQuoteRequest_vendorId_status_createdAt_idx" ON "BulkQuoteRequest"("vendorId", "status", "createdAt");

-- Media asset tracking
CREATE TABLE IF NOT EXISTS "MediaAsset" (
  "id" TEXT PRIMARY KEY,
  "ownerId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "vendorId" TEXT,
  "storageKey" TEXT NOT NULL UNIQUE,
  "provider" TEXT NOT NULL DEFAULT 'local',
  "url" TEXT NOT NULL,
  "contentType" TEXT NOT NULL,
  "byteSize" INTEGER NOT NULL,
  "sha256" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "MediaAsset_ownerId_createdAt_idx" ON "MediaAsset"("ownerId", "createdAt");
CREATE INDEX IF NOT EXISTS "MediaAsset_status_createdAt_idx" ON "MediaAsset"("status", "createdAt");

-- Notification outbox backoff scheduling
ALTER TABLE "NotificationOutbox"
  ADD COLUMN IF NOT EXISTS "nextAttemptAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "NotificationOutbox_status_nextAttemptAt_idx" ON "NotificationOutbox"("status", "nextAttemptAt");
