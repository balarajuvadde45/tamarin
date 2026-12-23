import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../../core/theme/app_colors.dart';
import '../../core/utils/formatters.dart';
import '../../core/utils/responsive.dart';
import '../../services/api_client.dart';

class BusinessProfileScreen extends StatefulWidget {
  const BusinessProfileScreen({super.key});

  @override
  State<BusinessProfileScreen> createState() => _BusinessProfileScreenState();
}

class _BusinessProfileScreenState extends State<BusinessProfileScreen> {
  final _companyCtrl = TextEditingController();
  final _gstinCtrl = TextEditingController();
  final _panCtrl = TextEditingController();
  final _addrCtrl = TextEditingController();
  String _businessType = 'RETAILER';
  String _verifiedStatus = 'NOT_CREATED';
  bool _creditRequested = false;
  bool _loading = true;
  bool _saving = false;
  List<Map<String, dynamic>> _quotes = [];

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _companyCtrl.dispose();
    _gstinCtrl.dispose();
    _panCtrl.dispose();
    _addrCtrl.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final api = context.read<ApiClient>();
      final results = await Future.wait([
        api.get('/api/b2b/profile'),
        api.get('/api/b2b/quotes'),
      ]);
      final profile = results[0]['profile'] as Map?;
      if (profile != null) {
        _companyCtrl.text = profile['companyName'] as String? ?? '';
        _gstinCtrl.text = profile['gstin'] as String? ?? '';
        _panCtrl.text = profile['pan'] as String? ?? '';
        _addrCtrl.text = profile['billingAddress'] as String? ?? '';
        _businessType = profile['businessType'] as String? ?? 'RETAILER';
        _creditRequested = profile['creditRequested'] == true;
        _verifiedStatus = profile['verifiedStatus'] as String? ?? 'PENDING';
      }
      _quotes = (results[1]['quotes'] as List? ?? [])
          .map((e) => Map<String, dynamic>.from(e as Map))
          .toList();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _save() async {
    setState(() => _saving = true);
    try {
      await context.read<ApiClient>().put('/api/b2b/profile', body: {
        'companyName': _companyCtrl.text.trim(),
        'gstin': _gstinCtrl.text.trim().isEmpty ? null : _gstinCtrl.text.trim().toUpperCase(),
        'pan': _panCtrl.text.trim().isEmpty ? null : _panCtrl.text.trim().toUpperCase(),
        'businessType': _businessType,
        'billingAddress': _addrCtrl.text.trim().isEmpty ? null : _addrCtrl.text.trim(),
        'creditRequested': _creditRequested,
      });
      await _load();
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Business profile saved')));
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final pad = Responsive.contentPadding(context);
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Business buyer profile')),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : Responsive.constrained(
              child: ListView(
                padding: EdgeInsets.all(pad),
                children: [
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              const Expanded(child: Text('B2B & wholesale details', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16))),
                              Chip(label: Text(_verifiedStatus)),
                            ],
                          ),
                          const SizedBox(height: 12),
                          TextField(controller: _companyCtrl, decoration: const InputDecoration(labelText: 'Company / shop name')),
                          const SizedBox(height: 10),
                          DropdownButtonFormField<String>(
                            initialValue: _businessType,
                            decoration: const InputDecoration(labelText: 'Business type'),
                            items: const [
                              DropdownMenuItem(value: 'RETAILER', child: Text('Retailer')),
                              DropdownMenuItem(value: 'RESTAURANT', child: Text('Restaurant / Cafe')),
                              DropdownMenuItem(value: 'DISTRIBUTOR', child: Text('Distributor')),
                              DropdownMenuItem(value: 'CORPORATE', child: Text('Corporate')),
                              DropdownMenuItem(value: 'OTHER', child: Text('Other')),
                            ],
                            onChanged: (v) => setState(() => _businessType = v ?? 'RETAILER'),
                          ),
                          const SizedBox(height: 10),
                          TextField(controller: _gstinCtrl, decoration: const InputDecoration(labelText: 'GSTIN (optional, 15 chars)')),
                          const SizedBox(height: 10),
                          TextField(controller: _panCtrl, decoration: const InputDecoration(labelText: 'PAN (optional, 10 chars)')),
                          const SizedBox(height: 10),
                          TextField(controller: _addrCtrl, maxLines: 2, decoration: const InputDecoration(labelText: 'Billing address')),
                          SwitchListTile(
                            contentPadding: EdgeInsets.zero,
                            value: _creditRequested,
                            onChanged: (v) => setState(() => _creditRequested = v),
                            title: const Text('Request B2B credit terms'),
                          ),
                          const SizedBox(height: 10),
                          SizedBox(
                            width: double.infinity,
                            child: FilledButton(
                              onPressed: _saving ? null : _save,
                              child: Text(_saving ? 'Saving...' : 'Save business profile'),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 16),
                  const Text('Bulk quote requests', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
                  const SizedBox(height: 8),
                  if (_quotes.isEmpty)
                    const Card(child: Padding(padding: EdgeInsets.all(16), child: Text('No bulk quote requests yet.')))
                  else
                    ..._quotes.map((q) {
                      final product = q['product'] as Map?;
                      final vendor = q['vendor'] as Map?;
                      final replyPaise = q['sellerReplyPricePaise'] as num?;
                      return Card(
                        child: ListTile(
                          title: Text(product?['name'] as String? ?? 'Wholesale item'),
                          subtitle: Text([
                            vendor?['name'],
                            'Qty ${q['quantity']}',
                            q['status'],
                          ].whereType<Object>().join(' · ')),
                          trailing: replyPaise != null ? Text(Formatters.currency(replyPaise.toDouble() / 100)) : null,
                        ),
                      );
                    }),
                ],
              ),
            ),
    );
  }
}
