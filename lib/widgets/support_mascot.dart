import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import '../screens/legal/legal_screens.dart';

import '../../core/config/app_config.dart';
import '../../core/theme/app_colors.dart';
import '../../models/order.dart';
import '../../providers/auth_provider.dart';
import '../../providers/order_provider.dart';

/// Floating support buddy pinned to the bottom-right corner. Opens the
/// customer-support sheet: order status, refund status, FAQs and contact.
class SupportMascot extends StatelessWidget {
  final double size;

  const SupportMascot({super.key, this.size = 58});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: Tooltip(
        message: 'Help & support',
        child: InkWell(
          onTap: () {
            HapticFeedback.lightImpact();
            showSupportSheet(context);
          },
          customBorder: const CircleBorder(),
          child: Container(
            width: size,
            height: size,
            decoration: BoxDecoration(
              gradient: const LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [AppColors.primary, AppColors.primaryDark],
              ),
              shape: BoxShape.circle,
              border: Border.all(color: Colors.white, width: 2.5),
              boxShadow: [
                BoxShadow(
                  color: AppColors.primaryDark.withValues(alpha: 0.35),
                  blurRadius: 16,
                  offset: const Offset(0, 6),
                ),
              ],
            ),
            child: CustomPaint(painter: _MascotFacePainter()),
          ),
        ),
      ),
    );
  }
}

/// A tiny brand-coloured mascot face drawn with vector shapes so it scales
/// crisply everywhere without an image asset.
class _MascotFacePainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final white = Paint()..color = Colors.white;
    final cx = size.width / 2;
    final cy = size.height / 2;
    // Eyes
    final eyeR = size.width * 0.055;
    canvas.drawCircle(Offset(cx - size.width * 0.16, cy - size.height * 0.07), eyeR, white);
    canvas.drawCircle(Offset(cx + size.width * 0.16, cy - size.height * 0.07), eyeR, white);
    // Smile
    final smile = Paint()
      ..color = Colors.white
      ..style = PaintingStyle.stroke
      ..strokeWidth = size.width * 0.045
      ..strokeCap = StrokeCap.round;
    canvas.drawArc(
      Rect.fromCenter(
        center: Offset(cx, cy + size.height * 0.06),
        width: size.width * 0.42,
        height: size.height * 0.34,
      ),
      0.15 * 3.14159,
      0.7 * 3.14159,
      false,
      smile,
    );
    // Cheeks — slightly brighter white puffs
    final cheek = Paint()..color = Colors.white.withValues(alpha: 0.35);
    canvas.drawCircle(
        Offset(cx - size.width * 0.28, cy + size.height * 0.08), eyeR * 0.9, cheek);
    canvas.drawCircle(
        Offset(cx + size.width * 0.28, cy + size.height * 0.08), eyeR * 0.9, cheek);
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

Future<void> showSupportSheet(BuildContext context) {
  return showModalBottomSheet(
    context: context,
    isScrollControlled: true,
    builder: (sheetContext) => DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.72,
      maxChildSize: 0.92,
      minChildSize: 0.5,
      builder: (dragContext, scrollController) => const _SupportSheet(),
    ),
  );
}

class _SupportSheet extends StatefulWidget {
  const _SupportSheet();

  @override
  State<_SupportSheet> createState() => _SupportSheetState();
}

class _SupportSheetState extends State<_SupportSheet> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && context.read<AuthProvider>().isLoggedIn) {
        context.read<OrderProvider>().loadOrders();
      }
    });
  }

  String _statusLabel(OrderStatus status) => switch (status) {
        OrderStatus.placed => 'Placed',
        OrderStatus.confirmed => 'Confirmed by seller',
        OrderStatus.preparing => 'Being prepared',
        OrderStatus.outForDelivery => 'Out for delivery',
        OrderStatus.delivered => 'Delivered',
        OrderStatus.cancelled => 'Cancelled',
      };

  /// Human refund line — the #1 support question.
  String? _refundLine(Order order) {
    switch (order.paymentStatus) {
      case 'REFUNDED':
        return order.refundAmount != null
            ? 'Refund of ₹${order.refundAmount!.toStringAsFixed(0)} completed'
            : 'Refund completed';
      case 'REFUND_DUE':
        return order.refundAmount != null
            ? 'Refund of ₹${order.refundAmount!.toStringAsFixed(2)} pending'
            : 'Refund pending';
      case 'PENDING':
        return order.paymentMethod == 'COD'
            ? 'Pay ₹${order.grandTotal.toStringAsFixed(0)} cash on delivery'
            : 'Payment pending — complete it from Orders';
      case 'PAID':
        return order.paymentMethod == 'COD'
            ? 'Cash collected'
            : 'Paid online';
      case 'FAILED':
        return 'Payment failed — retry from Orders';
      case 'CANCELLED':
        return 'Cancelled before payment';
    }
    return null;
  }

  Color _statusColor(String status) => switch (status) {
        'PAID' || 'REFUNDED' => AppColors.success,
        'REFUND_DUE' || 'FAILED' || 'CANCELLED' => AppColors.error,
        _ => AppColors.textSecondary,
      };

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthProvider>();
    final orders = context.watch<OrderProvider>();
    final recent = orders.orders.take(4).toList();

    return Column(
      children: [
        // Header
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 10),
          child: Row(
            children: [
              Container(
                width: 46,
                height: 46,
                decoration: const BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topLeft,
                    end: Alignment.bottomRight,
                    colors: [AppColors.primary, AppColors.primaryDark],
                  ),
                  shape: BoxShape.circle,
                ),
                child: CustomPaint(painter: _MascotFacePainter()),
              ),
              const SizedBox(width: 12),
              const Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Hi, I\'m Tamu 👋',
                      style: TextStyle(fontWeight: FontWeight.w800, fontSize: 16),
                    ),
                    Text(
                      'Your support buddy — orders, refunds, anything.',
                      style: TextStyle(fontSize: 12, color: AppColors.textSecondary),
                    ),
                  ],
                ),
              ),
              IconButton(
                onPressed: () => Navigator.of(context).pop(),
                icon: const Icon(Icons.close_rounded),
                tooltip: 'Close',
              ),
            ],
          ),
        ),
        const Divider(height: 1),
        Expanded(
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              // ── Order & refund status ──
              const Text(
                'Your recent orders',
                style: TextStyle(fontWeight: FontWeight.w800, fontSize: 13),
              ),
              const SizedBox(height: 8),
              if (!auth.isLoggedIn)
                _Card(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text('Log in to see live order & refund status'),
                      const SizedBox(height: 10),
                      FilledButton(
                        onPressed: () {
                          Navigator.of(context).pop();
                          context.push('/login');
                        },
                        child: const Text('Log in'),
                      ),
                    ],
                  ),
                )
              else if (orders.loading && recent.isEmpty)
                const Padding(
                  padding: EdgeInsets.all(20),
                  child: Center(child: CircularProgressIndicator()),
                )
              else if (recent.isEmpty)
                const _Card(child: Text('No orders yet — they will show up here.'))
              else
                ...recent.map(
                  (order) => _Card(
                    margin: const EdgeInsets.only(bottom: 8),
                    child: InkWell(
                      borderRadius: BorderRadius.circular(12),
                      onTap: () {
                        Navigator.of(context).pop();
                        context.push('/order/${order.id}');
                      },
                      child: Row(
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  '${_statusLabel(order.status)} · ₹${order.grandTotal.toStringAsFixed(0)}',
                                  style: const TextStyle(
                                      fontWeight: FontWeight.w700, fontSize: 13.5),
                                ),
                                const SizedBox(height: 3),
                                Text(
                                  'Order #${order.id.substring(0, 8)}'
                                  '  ·  ${order.items.fold<int>(0, (n, i) => n + i.quantity)} item(s)',
                                  style: const TextStyle(
                                      fontSize: 11.5, color: AppColors.textSecondary),
                                ),
                                const SizedBox(height: 3),
                                if (_refundLine(order) != null)
                                  Text(
                                    _refundLine(order)!,
                                    style: TextStyle(
                                      fontSize: 11.5,
                                      fontWeight: FontWeight.w600,
                                      color: _statusColor(order.paymentStatus),
                                    ),
                                  ),
                              ],
                            ),
                          ),
                          const Icon(Icons.chevron_right_rounded,
                              color: AppColors.textHint),
                        ],
                      ),
                    ),
                  ),
                ),
              const SizedBox(height: 16),

              // ── FAQs ──
              const Text(
                'Common questions',
                style: TextStyle(fontWeight: FontWeight.w800, fontSize: 13),
              ),
              const SizedBox(height: 8),
              const _FaqTile(
                question: 'Where is my order?',
                answer:
                    'Open any order to see its live status history — placed, confirmed, '
                    'being prepared, out for delivery and delivered, straight from the seller.',
              ),
              const _FaqTile(
                question: 'When will my refund arrive?',
                answer:
                    'Check the order for refund progress. Once the refund is processed, '
                    'your bank determines when it appears in your account.',
              ),
              const _FaqTile(
                question: 'How do I cancel an order?',
                answer:
                    'You can cancel from the order screen while it is still placed. '
                    'Once the seller confirms, cancellation is no longer available in the app.',
              ),
              const _FaqTile(
                question: 'Is my payment safe?',
                answer:
                    'Online payments run through Razorpay Payment Links with bank-grade '
                    'security. We never store your card or UPI details.',
              ),
              if (AppConfig.supportUrl.isNotEmpty)
                OutlinedButton.icon(
                  onPressed: () => openPublicPage(context, AppConfig.supportUrl),
                  icon: const Icon(Icons.support_agent_rounded, size: 18),
                  label: const Text('Help center'),
                ),
              const SizedBox(height: 8),
            ],
          ),
        ),
      ],
    );
  }
}

class _Card extends StatelessWidget {
  final Widget child;
  final EdgeInsetsGeometry margin;

  const _Card({required this.child, this.margin = EdgeInsets.zero});

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: margin,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppColors.border),
      ),
      child: DefaultTextStyle(
        style: const TextStyle(fontSize: 13, color: AppColors.textPrimary),
        child: child,
      ),
    );
  }
}

class _FaqTile extends StatelessWidget {
  final String question;
  final String answer;

  const _FaqTile({required this.question, required this.answer});

  @override
  Widget build(BuildContext context) {
    return Theme(
      data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
      child: ExpansionTile(
        tilePadding: EdgeInsets.zero,
        childrenPadding: const EdgeInsets.only(bottom: 10),
        title: Text(question,
            style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
        children: [
          Align(
            alignment: Alignment.centerLeft,
            child: Text(
              answer,
              style: const TextStyle(
                  fontSize: 12.5, color: AppColors.textSecondary, height: 1.5),
            ),
          ),
        ],
      ),
    );
  }
}
