import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();

const img = (id: string) =>
  `https://images.unsplash.com/photo-${id}?w=800&q=70&auto=format&fit=crop`;

// Reference data only. Never creates accounts, products, orders, or promotions.
const categories = [
  ['cat_food', 'Home-style Meals', 'Fresh meals from home chefs & cloud kitchens', 'soup_kitchen', '#FFE5CF', img('1546069901-ba9599a7e63c')],
  ['cat_cloud', 'Cloud Kitchens', 'Meals from licensed cloud kitchens', 'storefront', '#FFEEC3', img('1555396273-367ea4eb4db5')],
  ['cat_tiffin', 'Daily Meals', 'Weekly lunch & dinner plans', 'calendar_month', '#CFEDE4', img('1504674900247-0877df9cc836')],
  ['cat_healthy', 'Healthy Food', 'Salads and balanced meals', 'favorite', '#DDEBCD', img('1512621776951-a57141f2eefd')],
  ['cat_bakery', 'Bakery', 'Bread, cakes and bakes', 'bakery_dining', '#FFEDDC', img('1509440159596-0249088772ff')],
  ['cat_sweets', 'Sweets & Snacks', 'Chikkis, sweets and savouries', 'cake', '#FFE5CF', img('1587049352846-4a222e784d38')],
  ['cat_pickle', 'Pickles & Spices', 'Vegetarian and non-vegetarian pickles', 'spa', '#CFEDE4', img('1596040033229-a9821ebd058d')],
  ['cat_clothes', 'Boutiques', 'Sarees, dresses and handmade fashion', 'checkroom', '#F5DDE0', img('1524758631624-e2822e304c36')],
  ['cat_fmcg', 'FMCG Wholesale', 'Distributor supplies and case packs', 'inventory_2', '#FFEEC3', img('1585032226651-759b368d7246')],
] as const;

async function main() {
  for (const [sortOrder, [id, name, description, iconKey, colorHex, imageUrl]] of categories.entries()) {
    await prisma.shopCategory.upsert({
      where: { id }, update: { name, description, iconKey, colorHex, imageUrl },
      create: { id, name, description, iconKey, colorHex, sortOrder, imageUrl },
    });
  }
  console.log('Reference categories initialized');
}
main().catch(() => { console.error('Reference initialization failed'); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
