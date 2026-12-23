import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import '../../core/theme/app_colors.dart';
import '../../core/utils/formatters.dart';
import '../../core/utils/responsive.dart';
import '../../models/order.dart';
import '../../providers/order_provider.dart';
import '../../providers/auth_provider.dart';
import '../../providers/cart_provider.dart';
import '../../services/api_client.dart';
import '../../services/api_mappers.dart';
import '../../widgets/app_network_image.dart';
import '../../widgets/empty_state.dart';

class OrdersScreen extends StatefulWidget {
  const OrdersScreen({super.key});

  @override
  State<OrdersScreen> createState() => _OrdersScreenState();
}

class _OrdersScreenState extends State<OrdersScreen> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) context.read<OrderProvider>().loadOrders();
    });
  }

  @override
  Widget build(BuildContext context) {
    final orders = context.watch<OrderProvider>();
    final pad = Responsive.contentPadding(context);
    final active = orders.activeOrders;
    final past = orders.pastOrders;

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('My Orders'),
        actions: [
          IconButton(
            tooltip: 'Recent order updates',
            icon: const Icon(Icons.notifications_outlined),
            onPressed: () => _showUpdates(context),
          ),
          IconButton(
            tooltip: 'Refresh orders',
            onPressed: () => context.read<OrderProvider>().loadOrders(),
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
      ),
      body: orders.loading
          ? const Center(child: CircularProgressIndicator())
          : orders.error != null
          ? EmptyState(icon: Icons.refresh, title: orders.error!, actionLabel: 'Retry', onAction: () => orders.loadOrders())
          : orders.orders.isEmpty
          ? EmptyState(
              icon: Icons.receipt_long_outlined,
              title: 'No orders yet',
              subtitle: 'Orders you place will appear here',
              actionLabel: 'Start shopping',
              onAction: () => context.go('/home'),
            )
          : Responsive.constrained(
              child: ListView(
                padding: EdgeInsets.fromLTRB(pad, 12, pad, 100),
                children: [
                  if (active.isNotEmpty) ...[
                    const Text(
                      'Active orders',
                      style: TextStyle(
                        fontWeight: FontWeight.w700,
                        fontSize: 16,
                      ),
                    ),
                    const SizedBox(height: 10),
                    ...active.map((o) => _OrderCard(order: o, highlight: true)),
                    const SizedBox(height: 20),
                  ],
                  if (past.isNotEmpty) ...[
                    const Text(
                      'Past orders',
                      style: TextStyle(
                        fontWeight: FontWeight.w700,
                        fontSize: 16,
                      ),
                    ),
                    const SizedBox(height: 10),
                    ...past.map((o) => _OrderCard(order: o)),
                  ],
                  if (orders.hasMore) TextButton(onPressed: () => orders.loadOrders(more: true), child: const Text('Load more orders')),
                ],
              ),
            ),
    );
  }

  Future<void> _showUpdates(BuildContext context) async {
    final updates = context.read<ApiClient>().get('/api/buyer/notifications');
    final id = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      useSafeArea: true,
      builder: (sheet) => FutureBuilder<Map<String, dynamic>>(
        future: updates,
        builder: (_, snapshot) {
          if (snapshot.hasError) {
            return const Center(child: Text('Could not load updates. Try again later.'));
          }
          if (!snapshot.hasData) {
            return const Center(child: CircularProgressIndicator());
          }
          final rows = snapshot.data!['notifications'] as List;
          return ListView(
            padding: const EdgeInsets.fromLTRB(8, 0, 8, 24),
            children: [
              ListTile(title: Text('Recent order updates', style: Theme.of(sheet).textTheme.titleLarge)),
              if (rows.isEmpty) const ListTile(title: Text('No updates yet')),
              for (final row in rows)
                ListTile(
                  title: Text(row['message'] as String? ?? 'Order update'),
                  subtitle: Text([
                    if (row['orderId'] != null) Formatters.orderId(row['orderId'] as String),
                    Formatters.dateTime(DateTime.parse(row['createdAt'] as String)),
                  ].join(' · ')),
                  onTap: row['orderId'] == null ? null : () => Navigator.pop(sheet, row['orderId'] as String),
                ),
            ],
          );
        },
      ),
    );
    if (id != null && context.mounted) context.push('/order/$id');
  }
}

class _OrderCard extends StatelessWidget {
  final Order order;
  final bool highlight;

  const _OrderCard({required this.order, this.highlight = false});

  Future<void> _payNow(BuildContext context, Order order) async {
    try {
      final res = await context
          .read<ApiClient>()
          .post('/api/orders/${order.id}/pay');
      final url = res['paymentUrl'] as String?;
      if (!context.mounted) return;
      if (res['paid'] == true) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('This order is already paid.')),
        );
      } else if (url != null && url.isNotEmpty) {
        await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Payment is not available for this order yet.')),
        );
      }
    } catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Could not start payment: $e')),
        );
      }
    }
  }

  Color get _statusColor {
    switch (order.status) {
      case OrderStatus.delivered:
        return AppColors.success;
      case OrderStatus.cancelled:
        return AppColors.error;
      case OrderStatus.outForDelivery:
        return AppColors.info;
      default:
        return AppColors.secondary;
    }
  }

  @override
  Widget build(BuildContext context) {
    final firstImage = order.items.isNotEmpty
        ? order.items.first.product.imageUrl
        : '';

    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Material(
        color: Colors.white,
        borderRadius: BorderRadius.circular(16),
        child: InkWell(
          borderRadius: BorderRadius.circular(16),
          onTap: () => context.push('/order/${order.id}'),
          child: Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(16),
              border: Border.all(
                color: highlight
                    ? AppColors.primary.withValues(alpha: 0.4)
                    : AppColors.border,
              ),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    if (firstImage.isNotEmpty)
                      AppNetworkImage(
                        url: firstImage,
                        width: 52,
                        height: 52,
                        borderRadius: BorderRadius.circular(10),
                      ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            order.vendorName,
                            style: const TextStyle(
                              fontWeight: FontWeight.w700,
                              fontSize: 15,
                            ),
                          ),
                          Text(
                            Formatters.orderId(order.id),
                            style: const TextStyle(
                              fontSize: 12,
                              color: AppColors.textSecondary,
                            ),
                          ),
                        ],
                      ),
                    ),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 4,
                      ),
                      decoration: BoxDecoration(
                        color: _statusColor.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(6),
                      ),
                      child: Text(
                        order.statusLabel,
                        style: TextStyle(
                          color: _statusColor,
                          fontWeight: FontWeight.w700,
                          fontSize: 11,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                Text(
                  order.items
                      .map((i) => '${i.product.name} × ${i.quantity}')
                      .join(', '),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontSize: 12,
                    color: AppColors.textSecondary,
                  ),
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Text(
                      Formatters.currency(order.grandTotal),
                      style: const TextStyle(fontWeight: FontWeight.w800),
                    ),
                    const Spacer(),
                    if (order.status == OrderStatus.placed &&
                        order.paymentMethod != 'COD' &&
                        ['PENDING', 'FAILED'].contains(order.paymentStatus))
                      FilledButton.icon(
                        onPressed: () => _payNow(context, order),
                        style: FilledButton.styleFrom(
                          visualDensity: VisualDensity.compact,
                          padding: const EdgeInsets.symmetric(horizontal: 10),
                        ),
                        icon: const Icon(Icons.payment_rounded, size: 16),
                        label: const Text('Pay now', style: TextStyle(fontSize: 12)),
                      ),
                    const SizedBox(width: 4),
                    Text(
                      Formatters.relativeTime(order.placedAt),
                      style: const TextStyle(
                        fontSize: 12,
                        color: AppColors.textHint,
                      ),
                    ),
                    const SizedBox(width: 4),
                    const Icon(
                      Icons.chevron_right_rounded,
                      size: 18,
                      color: AppColors.textHint,
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class OrderDetailScreen extends StatefulWidget {
  final String orderId;

  const OrderDetailScreen({super.key, required this.orderId});

  @override
  State<OrderDetailScreen> createState() => _OrderDetailScreenState();
}

class _OrderDetailScreenState extends State<OrderDetailScreen> {
  String? _requested;
  bool _loading = false;

  Future<void> _refresh(String key) async {
    await context.read<OrderProvider>().refreshOrder(widget.orderId);
    if (mounted && _requested == key) setState(() => _loading = false);
  }

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthProvider>();
    final key = '${auth.user?.id}/${widget.orderId}';
    if (auth.isLoggedIn && key != _requested) {
      _requested = key;
      _loading = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _requested == key) _refresh(key);
      });
    }
    final order = context.watch<OrderProvider>().getById(widget.orderId);
    if ((auth.restoring || _loading) && order == null) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }
    final pad = Responsive.contentPadding(context);
    final back = context.canPop()
        ? null
        : BackButton(onPressed: () => context.go('/orders'));

    if (order == null) {
      return Scaffold(
        appBar: AppBar(leading: back, title: const Text('Order')),
        body: EmptyState(
          icon: Icons.receipt_long_outlined,
          title: 'Could not load this order',
          actionLabel: 'Retry',
          onAction: () => setState(() => _requested = null),
        ),
      );
    }

    final steps = [
      OrderStatus.placed,
      OrderStatus.confirmed,
      OrderStatus.preparing,
      OrderStatus.outForDelivery,
      OrderStatus.delivered,
    ];
    final currentIdx = order.status == OrderStatus.cancelled
        ? -1
        : steps.indexOf(order.status);

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        leading: back,
        title: Text(Formatters.orderId(order.id)),
        actions: [
          IconButton(
            tooltip: 'Refresh order',
            icon: const Icon(Icons.refresh),
            onPressed: _loading ? null : () => setState(() => _requested = null),
          ),
          if (order.status == OrderStatus.placed)
            TextButton(
              onPressed: () {
                showDialog(
                  context: context,
                  builder: (ctx) => AlertDialog(
                    title: const Text('Cancel order?'),
                    content: Text(
                      order.paymentMethod == 'COD'
                          ? 'Are you sure you want to cancel this order?'
                          : 'Are you sure you want to cancel this order? Any captured online payment will be queued for refund.',
                    ),
                    actions: [
                      TextButton(
                        onPressed: () => Navigator.pop(ctx),
                        child: const Text('No'),
                      ),
                      ElevatedButton(
                        onPressed: () async {
                          final orders = context.read<OrderProvider>();
                          Navigator.pop(ctx);
                          try {
                            await orders.cancelOrder(order.id);
                          } on ApiException catch (e) {
                            if (!context.mounted) return;
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(content: Text(e.message)),
                            );
                            await orders.refreshOrder(order.id);
                          }
                        },
                        child: const Text('Yes, cancel'),
                      ),
                    ],
                  ),
                );
              },
              child: const Text(
                'Cancel',
                style: TextStyle(color: AppColors.error),
              ),
            ),
        ],
      ),
      body: Responsive.constrained(
        child: ListView(
          padding: EdgeInsets.all(pad),
          children: [
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      order.vendorName,
                      style: const TextStyle(
                        fontWeight: FontWeight.w800,
                        fontSize: 18,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      Formatters.dateTime(order.placedAt),
                      style: const TextStyle(
                        color: AppColors.textSecondary,
                        fontSize: 13,
                      ),
                    ),
                    if (order.estimatedDelivery != null && order.isActive) ...[
                      const SizedBox(height: 8),
                      Row(
                        children: [
                          const Icon(
                            Icons.schedule_rounded,
                            size: 16,
                            color: AppColors.info,
                          ),
                          const SizedBox(width: 6),
                          Text(
                            'ETA ${Formatters.dateTime(order.estimatedDelivery!)}',
                            style: const TextStyle(
                              color: AppColors.info,
                              fontWeight: FontWeight.w600,
                              fontSize: 13,
                            ),
                          ),
                        ],
                      ),
                    ],
                    if (order.canTrack) ...[
                      const SizedBox(height: 12),
                      SizedBox(
                        width: double.infinity,
                        child: ElevatedButton.icon(
                          onPressed: () => context.push('/track/${order.id}'),
                          icon: const Icon(Icons.map_outlined),
                          label: const Text('View order status'),
                        ),
                      ),
                    ],
                    if (order.deliveryPartner != null) ...[
                      const SizedBox(height: 6),
                      Text(
                        'Delivery partner: ${order.deliveryPartner}',
                        style: const TextStyle(fontSize: 13),
                      ),
                    ],
                  ],
                ),
              ),
            ),
            const SizedBox(height: 16),
            if (order.status != OrderStatus.cancelled)
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'Order status',
                        style: TextStyle(
                          fontWeight: FontWeight.w700,
                          fontSize: 15,
                        ),
                      ),
                      const SizedBox(height: 16),
                      ...List.generate(steps.length, (i) {
                        final done = currentIdx >= i;
                        final active = currentIdx == i;
                        return Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Column(
                              children: [
                                Container(
                                  width: 22,
                                  height: 22,
                                  decoration: BoxDecoration(
                                    color: done
                                        ? AppColors.success
                                        : AppColors.border,
                                    shape: BoxShape.circle,
                                  ),
                                  child: done
                                      ? const Icon(
                                          Icons.check,
                                          size: 14,
                                          color: Colors.white,
                                        )
                                      : null,
                                ),
                                if (i < steps.length - 1)
                                  Container(
                                    width: 2,
                                    height: 28,
                                    color: currentIdx > i
                                        ? AppColors.success
                                        : AppColors.border,
                                  ),
                              ],
                            ),
                            const SizedBox(width: 12),
                            Padding(
                              padding: const EdgeInsets.only(top: 2),
                              child: Text(
                                _label(steps[i]),
                                style: TextStyle(
                                  fontWeight: active
                                      ? FontWeight.w700
                                      : FontWeight.w500,
                                  color: done
                                      ? AppColors.textPrimary
                                      : AppColors.textHint,
                                ),
                              ),
                            ),
                          ],
                        );
                      }),
                    ],
                  ),
                ),
              )
            else
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Row(
                    children: [
                      const Icon(Icons.cancel_rounded, color: AppColors.error),
                      const SizedBox(width: 10),
                      const Text(
                        'This order was cancelled',
                        style: TextStyle(
                          fontWeight: FontWeight.w600,
                          color: AppColors.error,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            const SizedBox(height: 16),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'Items',
                      style: TextStyle(
                        fontWeight: FontWeight.w700,
                        fontSize: 15,
                      ),
                    ),
                    const SizedBox(height: 10),
                    ...order.items.map(
                      (i) => Padding(
                        padding: const EdgeInsets.only(bottom: 10),
                        child: Row(
                          children: [
                            AppNetworkImage(
                              url: i.product.imageUrl,
                              width: 44,
                              height: 44,
                              borderRadius: BorderRadius.circular(8),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Text(
                                '${i.product.name} × ${i.quantity}',
                                style: const TextStyle(
                                  fontWeight: FontWeight.w500,
                                ),
                              ),
                            ),
                            Text(Formatters.currency(i.lineTotal)),
                          ],
                        ),
                      ),
                    ),
                    const Divider(),
                    _bill('Item total', order.itemTotal),
                    _bill('Delivery', order.deliveryFee),
                    _bill('Platform fee', order.platformFee),
                    _bill('GST included', order.tax),
                    if (order.discount > 0)
                      _bill(
                        'Discount',
                        -order.discount,
                        color: AppColors.success,
                      ),
                    _bill('Order total', order.grandTotal, bold: true),
                    const SizedBox(height: 8),
                    Text(
                      switch (order.paymentStatus) {
                        'PAID' => order.paymentMethod == 'COD'
                            ? 'Paid in cash on delivery'
                            : 'Paid online',
                        'REFUND_DUE' => 'Refund pending',
                        'REFUNDED' => 'Refund completed',
                        'CANCELLED' => 'Cancelled before payment',
                        'FAILED' => 'Payment failed',
                        _ => order.paymentMethod == 'COD'
                            ? 'Cash due on delivery'
                            : 'Online payment pending',
                      },
                      style: const TextStyle(
                        fontSize: 12,
                        color: AppColors.textSecondary,
                      ),
                    ),
                    if (order.invoiceNumber != null)
                      Text('Invoice ${order.invoiceNumber}'),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 16),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'Delivery address',
                      style: TextStyle(
                        fontWeight: FontWeight.w700,
                        fontSize: 15,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      order.address.label,
                      style: const TextStyle(fontWeight: FontWeight.w600),
                    ),
                    Text(
                      '${order.address.fullAddress}, ${order.address.area}, ${order.address.city} - ${order.address.pincode}',
                      style: const TextStyle(
                        color: AppColors.textSecondary,
                        height: 1.4,
                      ),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 16),
            Wrap(
              spacing: 10,
              runSpacing: 8,
              children: [
                if (order.status == OrderStatus.delivered)
                  FilledButton.icon(
                    icon: const Icon(Icons.replay_rounded, size: 18),
                    label: const Text('Reorder'),
                    onPressed: () async {
                      try {
                        final preview = await context.read<OrderProvider>().previewReorder(order.id);
                        final available = (preview['available'] as List? ?? []);
                        final unavailable = (preview['unavailable'] as List? ?? []).cast<String>();
                        if (!context.mounted) return;
                        if (available.isEmpty) {
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(content: Text('No items from this order are currently available.')),
                          );
                          return;
                        }
                        final cart = context.read<CartProvider>();
                        cart.clear();
                        for (final entry in available) {
                          final m = Map<String, dynamic>.from(entry as Map);
                          final product = productFromJson(Map<String, dynamic>.from(m['product'] as Map));
                          cart.addItemForVendorGroup(
                            product,
                            quantity: (m['quantity'] as num?)?.toInt() ?? 1,
                            size: m['selectedSize'] as String?,
                          );
                        }
                        if (unavailable.isNotEmpty) {
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(content: Text('Skipped unavailable: ${unavailable.join(', ')}')),
                          );
                        }
                        context.push('/cart');
                      } catch (e) {
                        if (context.mounted) {
                          ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
                        }
                      }
                    },
                  ),
                if (order.status == OrderStatus.delivered && order.items.isNotEmpty)
                  OutlinedButton.icon(
                    icon: const Icon(Icons.assignment_return_outlined, size: 18),
                    label: const Text('Request return'),
                    onPressed: () => _showReturnSheet(context, order),
                  ),
                OutlinedButton.icon(
                  icon: const Icon(Icons.support_agent_rounded, size: 18),
                  label: const Text('Get help'),
                  onPressed: () => context.push('/support?orderId=${order.id}'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _showReturnSheet(BuildContext context, Order order) async {
    final reasonCtrl = TextEditingController();
    String itemId = order.items.first.id;
    String type = 'RETURN';
    final api = context.read<ApiClient>();
    final submitted = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setLocal) => AlertDialog(
          title: const Text('Request return / replacement'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              DropdownButtonFormField<String>(
                initialValue: itemId,
                decoration: const InputDecoration(labelText: 'Item'),
                items: order.items
                    .map((i) => DropdownMenuItem(value: i.id, child: Text(i.product.name, overflow: TextOverflow.ellipsis)))
                    .toList(),
                onChanged: (v) => setLocal(() => itemId = v ?? itemId),
              ),
              const SizedBox(height: 8),
              DropdownButtonFormField<String>(
                initialValue: type,
                decoration: const InputDecoration(labelText: 'Request type'),
                items: const [
                  DropdownMenuItem(value: 'RETURN', child: Text('Return & refund')),
                  DropdownMenuItem(value: 'REPLACEMENT', child: Text('Replacement')),
                ],
                onChanged: (v) => setLocal(() => type = v ?? type),
              ),
              const SizedBox(height: 8),
              TextField(controller: reasonCtrl, decoration: const InputDecoration(labelText: 'Reason')),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
            FilledButton(
              onPressed: () async {
                try {
                  await api.post('/api/returns', body: {
                    'orderId': order.id,
                    'orderItemId': itemId,
                    'type': type,
                    'reason': reasonCtrl.text.trim(),
                  });
                  if (ctx.mounted) Navigator.pop(ctx, true);
                } catch (e) {
                  if (ctx.mounted) {
                    ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text('$e')));
                  }
                }
              },
              child: const Text('Submit'),
            ),
          ],
        ),
      ),
    );
    if (submitted == true && context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Return request submitted')));
      context.push('/returns');
    }
  }

  String _label(OrderStatus s) {
    switch (s) {
      case OrderStatus.placed:
        return 'Order placed';
      case OrderStatus.confirmed:
        return 'Confirmed by seller';
      case OrderStatus.preparing:
        return 'Preparing your order';
      case OrderStatus.outForDelivery:
        return 'Out for delivery';
      case OrderStatus.delivered:
        return 'Delivered';
      case OrderStatus.cancelled:
        return 'Cancelled';
    }
  }

  Widget _bill(String label, double amount, {bool bold = false, Color? color}) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 4),
      child: Row(
        children: [
          Expanded(
            child: Text(
              label,
              style: TextStyle(
                fontWeight: bold ? FontWeight.w700 : FontWeight.w400,
                fontSize: bold ? 14 : 13,
              ),
            ),
          ),
          Text(
            Formatters.currency(amount, decimals: amount % 1 != 0),
            style: TextStyle(
              fontWeight: bold ? FontWeight.w800 : FontWeight.w500,
              color: color,
            ),
          ),
        ],
      ),
    );
  }
}

class OrderSuccessScreen extends StatelessWidget {
  final String orderId;

  const OrderSuccessScreen({super.key, required this.orderId});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 96,
                height: 96,
                decoration: BoxDecoration(
                  color: AppColors.accentLight,
                  borderRadius: BorderRadius.circular(28),
                ),
                child: const Icon(
                  Icons.check_circle_rounded,
                  size: 56,
                  color: AppColors.success,
                ),
              ),
              const SizedBox(height: 24),
              const Text(
                'Order placed!',
                style: TextStyle(fontWeight: FontWeight.w800, fontSize: 24),
              ),
              const SizedBox(height: 8),
              Text(
                'Your order ${Formatters.orderId(orderId)} has been placed.\nCheck order details for payment and seller updates.',
                textAlign: TextAlign.center,
                style: const TextStyle(
                  color: AppColors.textSecondary,
                  height: 1.45,
                ),
              ),
              const SizedBox(height: 28),
              ElevatedButton(
                onPressed: () => context.go('/order/$orderId'),
                child: const Text('Track order'),
              ),
              const SizedBox(height: 10),
              TextButton(
                onPressed: () => context.go('/home'),
                child: const Text('Back to home'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
