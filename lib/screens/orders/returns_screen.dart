import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../../core/theme/app_colors.dart';
import '../../core/utils/formatters.dart';
import '../../core/utils/responsive.dart';
import '../../services/api_client.dart';
import '../../widgets/empty_state.dart';

class ReturnsScreen extends StatefulWidget {
  const ReturnsScreen({super.key});

  @override
  State<ReturnsScreen> createState() => _ReturnsScreenState();
}

class _ReturnsScreenState extends State<ReturnsScreen> {
  List<Map<String, dynamic>> _returns = [];
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await context.read<ApiClient>().get('/api/returns');
      if (mounted) {
        setState(() {
          _returns = (res['returns'] as List? ?? [])
              .map((e) => Map<String, dynamic>.from(e as Map))
              .toList();
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final pad = Responsive.contentPadding(context);
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Returns & replacements')),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _error != null
              ? EmptyState(icon: Icons.error_outline, title: _error!, actionLabel: 'Retry', onAction: _load)
              : _returns.isEmpty
                  ? const EmptyState(
                      icon: Icons.assignment_return_outlined,
                      title: 'No return requests',
                      subtitle: 'Eligible delivered items can be returned from the order details screen.',
                    )
                  : Responsive.constrained(
                      child: ListView.builder(
                        padding: EdgeInsets.all(pad),
                        itemCount: _returns.length,
                        itemBuilder: (_, i) {
                          final r = _returns[i];
                          final item = r['orderItem'] as Map?;
                          final created = DateTime.tryParse(r['createdAt'] as String? ?? '');
                          return Card(
                            child: ListTile(
                              title: Text(item?['productName'] as String? ?? 'Returned item'),
                              subtitle: Text([
                                r['type'],
                                r['status'],
                                r['reason'],
                                if (created != null) Formatters.relativeTime(created),
                              ].whereType<String>().join(' · ')),
                              trailing: r['refundAmountPaise'] != null
                                  ? Text(Formatters.currency((r['refundAmountPaise'] as num).toDouble() / 100))
                                  : null,
                            ),
                          );
                        },
                      ),
                    ),
    );
  }
}
