import 'package:flutter/material.dart';

/// Top-level marketplace hubs shown in header (web) and home (mobile).
/// Marketplace hubs for local businesses:
/// food, pickles/spices, wholesale, clothing/boutiques.
class HubCategory {
  final String id;
  final String name;
  final String shortLabel;
  final String description;
  final IconData icon;
  final Color color;
  final String imageUrl;
  final List<HubSubCategory> children;

  /// If set, navigates to a special experience (e.g. community).
  final String? routeOverride;

  const HubCategory({
    required this.id,
    required this.name,
    required this.shortLabel,
    required this.description,
    required this.icon,
    required this.color,
    required this.imageUrl,
    this.children = const [],
    this.routeOverride,
  });

  bool get hasChildren => children.isNotEmpty;
}

class HubSubCategory {
  final String id;
  final String name;
  final String description;
  final IconData icon;
  final String? catalogCategoryId;

  const HubSubCategory({
    required this.id,
    required this.name,
    required this.description,
    required this.icon,
    this.catalogCategoryId,
  });
}

/// Canonical navigation tree for Tamarin.
class CategoryTree {
  CategoryTree._();

  static const hubs = <HubCategory>[
    HubCategory(
      id: 'hub_pickles',
      name: 'Pickles',
      shortLabel: 'Pickles',
      description: 'Homemade veg & non-veg pickles, podis, spices & masalas',
      icon: Icons.spa_rounded,
      color: Color(0xFFFFE5CF),
      imageUrl:
          'https://images.unsplash.com/photo-1596040033229-a9821ebd058d?w=400',
      children: [
        HubSubCategory(
          id: 'sub_veg_pickles',
          name: 'Veg Pickles',
          description: 'Avakaya, lemon, gongura & more',
          icon: Icons.eco_rounded,
          catalogCategoryId: 'cat_pickle',
        ),
        HubSubCategory(
          id: 'sub_nonveg_pickles',
          name: 'Non-Veg Pickles',
          description: 'Chicken, prawn & fish pickles',
          icon: Icons.set_meal_rounded,
          catalogCategoryId: 'cat_pickle',
        ),
        HubSubCategory(
          id: 'sub_podi',
          name: 'Podis & Powders',
          description: 'Idli karam, gunpowder, spice mixes',
          icon: Icons.grain_rounded,
          catalogCategoryId: 'cat_pickle',
        ),
        HubSubCategory(
          id: 'sub_organic',
          name: 'Organic Spices',
          description: 'Home-ground pure masalas',
          icon: Icons.yard_rounded,
          catalogCategoryId: 'cat_pickle',
        ),
      ],
    ),
    HubCategory(
      id: 'hub_food',
      name: 'Cloud Kitchens',
      shortLabel: 'Kitchens',
      description:
          'Licensed cloud kitchens & home chefs — fresh meals, thalis and bakes',
      icon: Icons.soup_kitchen_rounded,
      color: Color(0xFFFFEEC3),
      imageUrl:
          'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=400',
      children: [
        HubSubCategory(
          id: 'sub_home_food',
          name: 'Home-style Meals',
          description: 'Fresh home-style meals & curries',
          icon: Icons.soup_kitchen_rounded,
          catalogCategoryId: 'cat_food',
        ),
        HubSubCategory(
          id: 'sub_cloud',
          name: 'Cloud Kitchens',
          description: 'Licensed kitchens cooking to order',
          icon: Icons.storefront_rounded,
          catalogCategoryId: 'cat_cloud',
        ),
        HubSubCategory(
          id: 'sub_tiffin',
          name: 'Daily Meal Plans',
          description: 'Weekly lunch & dinner subscriptions',
          icon: Icons.calendar_month_rounded,
          catalogCategoryId: 'cat_tiffin',
        ),
        HubSubCategory(
          id: 'sub_healthy',
          name: 'Healthy & Diet',
          description: 'Clean bowls, salads, low-cal meals',
          icon: Icons.favorite_rounded,
          catalogCategoryId: 'cat_healthy',
        ),
        HubSubCategory(
          id: 'sub_bakery',
          name: 'Home Bakery',
          description: 'Cakes, cookies & celebration bakes',
          icon: Icons.bakery_dining_rounded,
          catalogCategoryId: 'cat_bakery',
        ),
        HubSubCategory(
          id: 'sub_sweets',
          name: 'Sweets & Snacks',
          description: 'Mithai, mixture & festival packs',
          icon: Icons.cake_rounded,
          catalogCategoryId: 'cat_sweets',
        ),
      ],
    ),
    HubCategory(
      id: 'hub_clothes',
      name: 'Boutiques',
      shortLabel: 'Boutiques',
      description:
          'Local boutiques, ethnic wear, handloom & stitched fashion from local makers',
      icon: Icons.checkroom_rounded,
      color: Color(0xFFCFEDE4),
      imageUrl:
          'https://images.unsplash.com/photo-1489987707025-afc232f7ea0f?w=400',
      children: [
        HubSubCategory(
          id: 'sub_boutiques',
          name: 'Boutiques',
          description: 'Local boutiques & designer ethnic',
          icon: Icons.store_mall_directory_rounded,
          catalogCategoryId: 'cat_clothes',
        ),
        HubSubCategory(
          id: 'sub_kurtis',
          name: 'Kurtis & Sets',
          description: 'Daily wear & festive kurtis',
          icon: Icons.woman_rounded,
          catalogCategoryId: 'cat_clothes',
        ),
        HubSubCategory(
          id: 'sub_saree',
          name: 'Sarees & Handloom',
          description: 'Handloom, block print & organic',
          icon: Icons.texture_rounded,
          catalogCategoryId: 'cat_clothes',
        ),
        HubSubCategory(
          id: 'sub_kids',
          name: 'Kids Ethnic',
          description: 'Festive wear for little ones',
          icon: Icons.child_care_rounded,
          catalogCategoryId: 'cat_clothes',
        ),
        HubSubCategory(
          id: 'sub_accessories',
          name: 'Accessories',
          description: 'Dupattas, bags & stoles',
          icon: Icons.shopping_bag_outlined,
          catalogCategoryId: 'cat_clothes',
        ),
        HubSubCategory(
          id: 'sub_custom',
          name: 'Custom Stitching',
          description: 'Made-to-order home tailoring',
          icon: Icons.content_cut_rounded,
          catalogCategoryId: 'cat_clothes',
        ),
      ],
    ),
    HubCategory(
      id: 'hub_wholesale',
      name: 'Wholesale',
      shortLabel: 'Wholesale',
      description:
          'Distributor case packs, oils, groceries & GST-ready supplies for local businesses',
      icon: Icons.local_grocery_store_rounded,
      color: Color(0xFFF5DDE0),
      imageUrl:
          'https://images.unsplash.com/photo-1586528116311-ad8dd3c8310d?w=400',
      children: [
        HubSubCategory(
          id: 'sub_fmcg',
          name: 'FMCG',
          description: 'Daily essentials and kirana cartons',
          icon: Icons.inventory_2_rounded,
          catalogCategoryId: 'cat_fmcg',
        ),
        HubSubCategory(
          id: 'sub_grocery_bulk',
          name: 'Bulk Grocery',
          description: 'Rice, pulses, oils and pantry packs',
          icon: Icons.local_grocery_store_rounded,
          catalogCategoryId: 'cat_fmcg',
        ),
        HubSubCategory(
          id: 'sub_home_care_bulk',
          name: 'Home Care',
          description: 'Cleaning, hygiene and office supplies',
          icon: Icons.cleaning_services_rounded,
          catalogCategoryId: 'cat_fmcg',
        ),
      ],
    ),
  ];

  static HubCategory? byId(String id) {
    try {
      return hubs.firstWhere((h) => h.id == id);
    } catch (_) {
      return null;
    }
  }

  static HubSubCategory? subById(String id) {
    for (final h in hubs) {
      for (final s in h.children) {
        if (s.id == id) return s;
      }
    }
    return null;
  }
}
