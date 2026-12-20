import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import '../../core/theme/app_colors.dart';
import '../../core/utils/responsive.dart';
import '../../models/category.dart';
import '../../providers/catalog_provider.dart';
import '../../widgets/app_network_image.dart';
import '../../widgets/empty_state.dart';
import '../../widgets/product_card.dart';
import '../../widgets/section_header.dart';
import '../../widgets/vendor_card.dart';

class CategoryScreen extends StatefulWidget {
  final String categoryId;

  const CategoryScreen({super.key, required this.categoryId});

  @override
  State<CategoryScreen> createState() => _CategoryScreenState();
}

class _CategoryScreenState extends State<CategoryScreen> {
  // The hero already carries the title; the pinned app bar only shows it
  // once the hero has scrolled away (no duplicated titles on screen).
  bool _showBarTitle = false;

  @override
  Widget build(BuildContext context) {
    final catalog = context.watch<CatalogProvider>();
    final category = catalog.categoryById(widget.categoryId);
    final pad = Responsive.contentPadding(context);

    if (category == null) {
      // Distinguish "still loading" from "genuinely missing": deep links and
      // dropdown taps must never see a dead end while the feed is in flight.
      if (catalog.loading) {
        return Scaffold(
          appBar: AppBar(title: const Text('Category')),
          body: const Center(child: CircularProgressIndicator()),
        );
      }
      return Scaffold(
        appBar: AppBar(title: const Text('Category')),
        body: catalog.error != null
            ? EmptyState(
                icon: Icons.cloud_off_outlined,
                title: 'Cannot load this category',
                subtitle: catalog.error,
                actionLabel: 'Retry',
                onAction: () => catalog.loadHome(),
              )
            : EmptyState(
                icon: Icons.category_outlined,
                title: 'Category not found',
                subtitle: 'It may have been removed by the seller.',
                actionLabel: 'Browse categories',
                onAction: () => context.push('/categories'),
              ),
      );
    }

    final vendors = catalog.vendorsForCategory(widget.categoryId);
    final products = catalog.allProducts
        .where((p) => p.categoryId == widget.categoryId)
        .toList();

    return Scaffold(
      backgroundColor: AppColors.background,
      body: NotificationListener<ScrollNotification>(
        onNotification: (n) {
          if (n is ScrollUpdateNotification) {
            final show = n.metrics.pixels > 130;
            if (show != _showBarTitle) setState(() => _showBarTitle = show);
          }
          return false;
        },
        child: CustomScrollView(
        slivers: [
          // Hand-rolled collapsing hero (avoids FlexibleSpaceBar, which has
          // a null crash at flexible_space_bar.dart:321 in this SDK build).
          SliverAppBar(
            pinned: true,
            backgroundColor: AppColors.primaryDark,
            foregroundColor: Colors.white,
            title: AnimatedOpacity(
              duration: const Duration(milliseconds: 180),
              opacity: _showBarTitle ? 1 : 0,
              child: Text(
                category.name,
                style: const TextStyle(
                  color: Colors.white,
                  fontWeight: FontWeight.w700,
                  fontSize: 16,
                ),
              ),
            ),
          ),
          SliverToBoxAdapter(
            child: SizedBox(
              height: 180,
              width: double.infinity,
              child: Stack(
                fit: StackFit.expand,
                children: [
                  AppNetworkImage(url: category.imageUrl),
                  DecoratedBox(
                    decoration: BoxDecoration(
                      gradient: LinearGradient(
                        begin: Alignment.topCenter,
                        end: Alignment.bottomCenter,
                        colors: [
                          Colors.black.withValues(alpha: 0.15),
                          Colors.black.withValues(alpha: 0.65),
                        ],
                      ),
                    ),
                  ),
                  Positioned(
                    left: 16,
                    bottom: 14,
                    child: Text(
                      category.name,
                      style: const TextStyle(
                        color: Colors.white,
                        fontWeight: FontWeight.w800,
                        fontSize: 20,
                        shadows: [Shadow(blurRadius: 8, color: Colors.black54)],
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
          SliverToBoxAdapter(
            child: Responsive.constrained(
              child: Padding(
                padding: EdgeInsets.all(pad),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Container(
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: category.color,
                            borderRadius: BorderRadius.circular(14),
                          ),
                          child: Icon(category.icon, size: 28),
                        ),
                        const SizedBox(width: 14),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                category.name,
                                style: const TextStyle(
                                  fontWeight: FontWeight.w800,
                                  fontSize: 22,
                                ),
                              ),
                              Text(
                                '${vendors.length} sellers / ${products.length} items',
                                style: const TextStyle(
                                  color: AppColors.textSecondary,
                                  fontSize: 13,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    Text(
                      category.description,
                      style: const TextStyle(
                        color: AppColors.textSecondary,
                        fontSize: 14,
                      ),
                    ),
                    const SizedBox(height: 24),
                    if (vendors.isNotEmpty) ...[
                      const SectionHeader(title: 'Sellers in this category'),
                      ...vendors.map(
                        (v) => Padding(
                          padding: const EdgeInsets.only(bottom: 12),
                          child: VendorCard(vendor: v),
                        ),
                      ),
                    ],
                    if (products.isNotEmpty) ...[
                      const SizedBox(height: 12),
                      const SectionHeader(title: 'Popular items'),
                      LayoutBuilder(
                        builder: (context, constraints) {
                          final cols = Responsive.gridColumns(
                            context,
                            mobile: 2,
                            tablet: 3,
                            desktop: 4,
                          );
                          return GridView.builder(
                            shrinkWrap: true,
                            physics: const NeverScrollableScrollPhysics(),
                            itemCount: products.length,
                            gridDelegate:
                                SliverGridDelegateWithFixedCrossAxisCount(
                                  crossAxisCount: cols,
                                  mainAxisSpacing: 12,
                                  crossAxisSpacing: 12,
                                  childAspectRatio: Responsive.productAspect(
                                    context,
                                  ),
                                ),
                            itemBuilder: (context, i) =>
                                ProductCard(product: products[i]),
                          );
                        },
                      ),
                    ],
                    if (vendors.isEmpty && products.isEmpty)
                      const EmptyState(
                        icon: Icons.inbox_outlined,
                        title: 'Nothing here yet',
                        subtitle: 'Check back soon for new sellers',
                      ),
                    const SizedBox(height: 80),
                  ],
                ),
              ),
            ),
          ),
        ],
        ),
      ),
    );
  }
}

class CategoriesListScreen extends StatelessWidget {
  const CategoriesListScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final catalog = context.watch<CatalogProvider>();
    final pad = Responsive.contentPadding(context);
    final cols = Responsive.gridColumns(
      context,
      mobile: 2,
      tablet: 3,
      desktop: 4,
    );

    return Scaffold(
      appBar: AppBar(title: const Text('All Categories')),
      body: Responsive.constrained(
        child: GridView.builder(
          padding: EdgeInsets.all(pad),
          itemCount: catalog.categories.length,
          gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: cols,
            mainAxisSpacing: 14,
            crossAxisSpacing: 14,
            childAspectRatio: 0.95,
          ),
          itemBuilder: (context, i) {
            final ShopCategory c = catalog.categories[i];
            return Material(
              color: Colors.white,
              borderRadius: BorderRadius.circular(16),
              child: InkWell(
                borderRadius: BorderRadius.circular(16),
                onTap: () => context.push('/category/${c.id}'),
                child: Container(
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(color: AppColors.border),
                  ),
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Container(
                        width: 56,
                        height: 56,
                        decoration: BoxDecoration(
                          color: c.color,
                          borderRadius: BorderRadius.circular(16),
                        ),
                        child: Icon(c.icon, size: 28),
                      ),
                      const SizedBox(height: 12),
                      Text(
                        c.name,
                        textAlign: TextAlign.center,
                        style: const TextStyle(
                          fontWeight: FontWeight.w700,
                          fontSize: 14,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        '${c.vendorCount} sellers',
                        style: const TextStyle(
                          fontSize: 12,
                          color: AppColors.textSecondary,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            );
          },
        ),
      ),
    );
  }
}
