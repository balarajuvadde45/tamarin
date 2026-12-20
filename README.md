<img src="assets/brand/app-icon.png" width="88" alt="Tamarin">

# Tamarin

**Shop from local kitchens, makers and independent businesses.**

Find a jar of mango pickle, order sweets from a neighbourhood kitchen or browse a boutique nearby. Tamarin brings small shops and wholesale suppliers into one marketplace. Each order goes to one seller, so customers know who is preparing it and where to follow up.

<p>
  <img src="assets/brand/shop-preview.png" width="230" alt="Tamarin shop showing local departments and product categories">
  <img src="assets/brand/partner-preview.png" width="230" alt="Tamarin Partner showing seller sign-in and shop setup">
</p>

## From discovery to delivery

| Step | What customers can do |
| --- | --- |
| Find a shop | Set a delivery location, browse categories and search approved sellers. |
| Build an order | Save favourites, choose quantities and check minimums or case packs. |
| Check out | Select a saved address and pay on delivery or online when enabled. |
| Follow the order | Check status updates in My Orders and view the receipt and invoice number. |

The server checks prices, stock, quantities and delivery coverage before accepting an order. Online payments use Razorpay Payment Links and signed webhook confirmation.

## Try the marketplace locally

Keep `tamarin` and `tamarin_seller` beside each other. Follow the [Windows setup guide](SETUP.md#local-preview-on-windows) to install dependencies, build both apps and start the sample marketplace.

1. Open [Tamarin](http://127.0.0.1:8080/) as `buyer@tamarin.test`. Add Avakaya Mango Pickle to your cart and choose cash on delivery.
2. Open [Tamarin Partner](http://127.0.0.1:8081/) as `seller@tamarin.test` and confirm the order.
3. Return to **My Orders** to see the updated status.

The preview generates a password in `.local-preview/demo-password.txt`. Keep it private. Sample shops and accounts belong to the local preview. The standard database seed creates reference categories only.

## Inside the project

| Component | Location | Responsibility |
| --- | --- | --- |
| Tamarin ? `in.tamarin.app` | [Flutter app](lib/main.dart) ? [Routes](lib/router/app_router.dart) | Shopping, checkout and order history |
| Tamarin Partner ? `in.tamarin.partner` | Sibling repository `../tamarin_seller` | Seller tools and administrator reviews |
| Shared API | [Express](backend/src/) ? [Prisma](backend/prisma/) | Access control, PostgreSQL data, orders, payments and notifications |

The cream T forms a market awning. A marigold leaf sits beside it on deep teal (`#00685E`). The [Flutter drawing](lib/core/theme/tamarin_mark.dart) supplies both the in-app mark and the launcher artwork.

## Development

Run these commands from this repository after setup.

```sh
flutter analyze
flutter test
flutter build web --release --no-web-resources-cdn
```

After changing the mark, run `flutter test tool/generate_brand_assets_test.dart` to regenerate the icons.

[Architecture](docs/ARCHITECTURE.md) ? [Backend commands](backend/README.md) ? [Code review](docs/CODE_REVIEW.md)

## Before launch

This is a local preview. Confirm domain and store identifiers, configure production endpoints, and verify payments, messaging, notifications and delivery with the selected providers.

[Release checklist](docs/RELEASE_READINESS.md) ? [Integrations](INTEGRATIONS.md) ? [Deployment](DEPLOY.md) ? [AWS hosting](awshosting.md)
