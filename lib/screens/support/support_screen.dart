import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../../core/theme/app_colors.dart';
import '../../core/utils/formatters.dart';
import '../../core/utils/responsive.dart';
import '../../services/api_client.dart';
import '../../widgets/empty_state.dart';

class SupportScreen extends StatefulWidget {
  final String? orderId;
  const SupportScreen({super.key, this.orderId});

  @override
  State<SupportScreen> createState() => _SupportScreenState();
}

class _SupportScreenState extends State<SupportScreen> {
  List<Map<String, dynamic>> _tickets = [];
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
      final res = await context.read<ApiClient>().get('/api/support/tickets');
      if (mounted) {
        setState(() {
          _tickets = (res['tickets'] as List? ?? [])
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

  Future<void> _createTicket() async {
    final subjectCtrl = TextEditingController();
    final msgCtrl = TextEditingController();
    String category = widget.orderId != null ? 'ORDER' : 'OTHER';
    final api = context.read<ApiClient>();
    final created = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setLocal) => AlertDialog(
          title: const Text('New support ticket'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                DropdownButtonFormField<String>(
                  initialValue: category,
                  decoration: const InputDecoration(labelText: 'Category'),
                  items: const [
                    DropdownMenuItem(value: 'ORDER', child: Text('Order issue')),
                    DropdownMenuItem(value: 'PAYMENT', child: Text('Payment')),
                    DropdownMenuItem(value: 'REFUND', child: Text('Refund')),
                    DropdownMenuItem(value: 'ACCOUNT', child: Text('Account')),
                    DropdownMenuItem(value: 'OTHER', child: Text('Other')),
                  ],
                  onChanged: (v) => setLocal(() => category = v ?? 'ORDER'),
                ),
                const SizedBox(height: 8),
                TextField(controller: subjectCtrl, decoration: const InputDecoration(labelText: 'Subject')),
                const SizedBox(height: 8),
                TextField(
                  controller: msgCtrl,
                  minLines: 3,
                  maxLines: 5,
                  decoration: const InputDecoration(labelText: 'Describe your issue'),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
            FilledButton(
              onPressed: () async {
                try {
                  await api.post('/api/support/tickets', body: {
                    'subject': subjectCtrl.text.trim(),
                    'category': category,
                    'message': msgCtrl.text.trim(),
                    if (widget.orderId != null) 'orderId': widget.orderId,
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
    if (created == true) await _load();
  }

  Future<void> _openTicket(Map<String, dynamic> ticket) async {
    final replyCtrl = TextEditingController();
    final api = context.read<ApiClient>();
    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) {
        final messages = (ticket['messages'] as List? ?? [])
            .map((e) => Map<String, dynamic>.from(e as Map))
            .toList();
        return Padding(
          padding: EdgeInsets.fromLTRB(16, 0, 16, MediaQuery.of(ctx).viewInsets.bottom + 16),
          child: SizedBox(
            height: MediaQuery.of(ctx).size.height * 0.6,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(ticket['subject'] as String? ?? 'Ticket', style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
                Text('${ticket['category']} · ${ticket['status']}', style: const TextStyle(color: AppColors.textSecondary, fontSize: 12)),
                const Divider(height: 18),
                Expanded(
                  child: ListView(
                    children: messages.map((m) => ListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text(m['body'] as String? ?? ''),
                      subtitle: Text(m['senderRole'] as String? ?? ''),
                    )).toList(),
                  ),
                ),
                Row(
                  children: [
                    Expanded(child: TextField(controller: replyCtrl, decoration: const InputDecoration(hintText: 'Write a reply'))),
                    IconButton(
                      icon: const Icon(Icons.send_rounded, color: AppColors.primary),
                      onPressed: () async {
                        if (replyCtrl.text.trim().isEmpty) return;
                        await api.post('/api/support/tickets/${ticket['id']}/messages', body: {'body': replyCtrl.text.trim()});
                        if (ctx.mounted) Navigator.pop(ctx);
                        await _load();
                      },
                    ),
                  ],
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final pad = Responsive.contentPadding(context);
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Support tickets')),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _createTicket,
        icon: const Icon(Icons.add_rounded),
        label: const Text('New ticket'),
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _error != null
              ? EmptyState(icon: Icons.error_outline, title: _error!, actionLabel: 'Retry', onAction: _load)
              : _tickets.isEmpty
                  ? EmptyState(
                      icon: Icons.support_agent_rounded,
                      title: 'No support tickets',
                      subtitle: 'Need help with an order, refund, or account? Open a ticket.',
                      actionLabel: 'New ticket',
                      onAction: _createTicket,
                    )
                  : Responsive.constrained(
                      child: ListView.builder(
                        padding: EdgeInsets.all(pad),
                        itemCount: _tickets.length,
                        itemBuilder: (_, i) {
                          final t = _tickets[i];
                          final updated = DateTime.tryParse(t['updatedAt'] as String? ?? '');
                          return Card(
                            child: ListTile(
                              title: Text(t['subject'] as String? ?? ''),
                              subtitle: Text([
                                t['category'],
                                t['status'],
                                if (updated != null) Formatters.relativeTime(updated),
                              ].join(' · ')),
                              trailing: const Icon(Icons.chevron_right_rounded),
                              onTap: () => _openTicket(t),
                            ),
                          );
                        },
                      ),
                    ),
    );
  }
}
