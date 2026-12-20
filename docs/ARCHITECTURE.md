# Architecture

## Shape

Tamarin is a modular monolith with one shared transactional database. This is an implementation description, not a claim of audited security or unlimited capacity.

```text
Flutter Android / iOS / Web
        | HTTPS REST + authenticated WebSocket
Managed ingress or Nginx
        |
Express API replicas
  | Prisma       | shared limits and socket fan-out   | verification
PostgreSQL      Redis                               Twilio Verify

Web assets and seller-owned HTTPS photos -> static hosting / object storage / CDN
```

Tamarin is the customer app. Tamarin Partner in `../tamarin_seller` handles seller operations and administrative review. Both Flutter apps use ChangeNotifier providers, explicit model mapping, API clients and GoRouter. The shared API checks roles and ownership independently of navigation. Android and iOS use secure token storage. Web tokens are memory-only, so refreshing the web app requires signing in again.

## Modules

| Path | Ownership |
| --- | --- |
| `lib/screens/auth`, `lib/providers/auth_provider.dart` | Verification, sessions, profile, addresses, favorites |
| `lib/screens/home`, `category`, `vendor`, `product` | Discovery and listing details |
| `lib/providers/cart_provider.dart`, `order_provider.dart` | Local cart, server quotes, retry-safe checkout and orders |
| `../tamarin_seller/lib/screens/seller`, `../tamarin_seller/lib/providers/seller_provider.dart` | Business onboarding, catalog and fulfillment |
| `../tamarin_seller/lib/screens/admin` | Application review |
| `lib/screens/profile`, `legal`, `tracking` | Account deletion, hosted policies, actual order events |
| `backend/src/routes/auth.ts`, `middleware/auth.ts` | Account verification and request authorization |
| `backend/src/routes/buyer.ts`, `seller.ts`, `applications.ts` | Business ownership and approval |
| `backend/src/routes/catalog.ts`, `favorites.ts`, `addresses.ts` | Read catalog and customer-owned resources |
| `backend/src/routes/orders.ts`, `lib/pricing.ts`, `lib/order-lifecycle.ts` | Quotes, inventory, order transitions |
| `backend/src/routes/payments.ts`, `backend/src/lib/payments.ts` | Signed provider events, payment links and refunds |
| `backend/src/routes/media.ts` | Seller image uploads and storage |
| `backend/src/lib/otp.ts`, `redis.ts`, `socket.ts` | External verification and multi-instance coordination |
| `backend/prisma/schema.prisma`, `migrations/` | Persistence contract and ordered schema evolution |

The desktop platform scaffold directories remain in the repository but are not supported distribution targets in this release process. Generated files, migrations, dependency locks, and tests are not expendable release clutter.

## Business and Catalog

A customer opens a business at a declared premises. Its storefront starts unapproved. An administrator reviews the application and real business details before the public catalog exposes it. Changes to sensitive business identity details require another review. Product removal archives availability so order history is preserved.

Products support food and boutique attributes, shelf life, expiry, dispatch lead time, wholesale tiers, minimum order quantity, case-pack size, and finite stock. Sellers can upload images to the API. The server checks size and file signatures and serves stored files through `/media/`. Production operators need durable storage, content moderation and backups. Business verification is manual.

## Checkout and Fulfillment

1. The API verifies address ownership, seller approval/open state, city and delivery pincode coverage, product ownership/availability, expiry, quantity rules, variants, and stock. An empty delivery list defaults to the seller's own pincode.
2. A quote computes authoritative totals and hashes the relevant request, items, address, and prices. Product prices are GST-inclusive; tax is extracted, not charged twice. Calculations round to integer paise, although existing monetary database columns remain floating-point and should migrate to integer minor units or fixed decimals before advanced settlement accounting.
3. The customer confirms the quote. A UUID idempotency key and request hash prevent retrying the same checkout from creating a second order.
4. A serializable PostgreSQL transaction conditionally reserves stock and creates the order, items, immutable address snapshot, and initial event. Stale prices and conflicting stock reservations fail instead of silently changing the purchase.
5. Cash orders require cash confirmation on delivery. Online checkout requires a configured Razorpay account. A verified capture must match the saved link and expected amount before fulfillment. The API periodically reconciles unpaid orders and outstanding refunds. Each captured payment has its own refund record when a refund is due.
6. Sellers move orders through PLACED, CONFIRMED, PREPARING, OUT_FOR_DELIVERY and DELIVERED. Cancellation restores finite stock once. Customers can cancel only before confirmation. Delivery creates the seller's net ledger credit and an invoice number in the same transaction.
7. The buyer inbox and order history persist updates in PostgreSQL. Authenticated sockets can relay active updates. The local preview uses seller-entered status changes and has no external push service or dispatch fleet.

Delivery and platform fees are calculated in `backend/src/lib/pricing.ts`. A seller ledger credit records earnings. Actual bank payouts, dispute handling and statutory review of the invoice template still require an operator.

## Security and Data Lifecycle

SMS verification goes through Twilio Verify. Provider failures fail closed. Production startup rejects missing verification/Redis configuration, weak JWT configuration, and non-HTTPS CORS origins. Rate limiting is shared across replicas. Tokens, credentials, and verification codes must not appear in logs.

Protected API requests re-check the current account and role. Socket subscriptions check order access. Account deletion requires reauthentication, blocks unresolved orders, removes favorites and activity data, deactivates the storefront, and anonymizes the account. Order-linked addresses and transaction records are retained; the operator must define lawful reasons, duration, restricted access, and eventual purge procedures. Automated time-based retention cleanup is not implemented.

Secrets belong in the host's secret manager, not Flutter build defines. Flutter defines are public configuration. Administrator MFA, password recovery, refresh-token rotation, session management, a dedicated moderation audit ledger, and independent penetration testing remain release/security work to evaluate before broad public access.

## Scaling Boundaries

Use a managed PostgreSQL primary with backups/PITR and a private connection path. Tune the total connection budget across API replicas. Redis provides shared throttling and authenticated socket fan-out, not the database of record. WebSockets avoid the Socket.IO polling sticky-session requirement, but ingress must support upgrade headers and appropriate timeouts.

Start with measured API capacity and managed ingress. Add replicas after checkout concurrency, Redis failure/recovery, and reconnect tests. Catalog queries and seller lists need pagination/search work before large catalogs; do not assume a bounded home feed makes every query scalable. Later asynchronous email, push, media processing, or payment reconciliation should use a durable worker queue and transactional outbox where correctness requires it. Kafka is not a prerequisite and is not integrated.

## Etsy Reference

Etsy is useful for seller identity, authentic photography, clear processing times, and accountable shop policies. Tamarin's FMCG and local food model is different and must have its own permitted-products and operational rules; Etsy's resale restrictions should not be copied blindly. No Etsy catalog, photos, or proprietary design was imported. Reference: [Etsy Seller Policy](https://www.etsy.com/legal/sellers/).
