import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import '../../core/theme/app_colors.dart';
import '../../core/utils/formatters.dart';
import '../../core/utils/responsive.dart';
import '../../providers/auth_provider.dart';
import '../../services/api_client.dart';

class SessionsScreen extends StatefulWidget {
  const SessionsScreen({super.key});

  @override
  State<SessionsScreen> createState() => _SessionsScreenState();
}

class _SessionsScreenState extends State<SessionsScreen> {
  List<Map<String, dynamic>> _sessions = [];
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
      final list = await context.read<AuthProvider>().fetchSessions();
      if (mounted) setState(() => _sessions = list);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _setupMfa() async {
    final api = context.read<ApiClient>();
    try {
      final res = await api.post('/api/auth/mfa/setup');
      final secret = res['secret'] as String? ?? '';
      if (!mounted) return;
      final codeCtrl = TextEditingController();
      final verified = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Enable authenticator MFA'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text('Add this setup key to your authenticator app, then enter the 6-digit code:'),
              const SizedBox(height: 10),
              SelectableText(secret, style: const TextStyle(fontWeight: FontWeight.w700, fontFamily: 'monospace')),
              TextButton.icon(
                onPressed: () => Clipboard.setData(ClipboardData(text: secret)),
                icon: const Icon(Icons.copy, size: 16),
                label: const Text('Copy key'),
              ),
              TextField(
                controller: codeCtrl,
                keyboardType: TextInputType.number,
                maxLength: 6,
                decoration: const InputDecoration(labelText: '6-digit code'),
              ),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
            FilledButton(
              onPressed: () async {
                try {
                  await api.post('/api/auth/mfa/verify', body: {'code': codeCtrl.text.trim()});
                  if (ctx.mounted) Navigator.pop(ctx, true);
                } catch (e) {
                  if (ctx.mounted) {
                    ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text('$e')));
                  }
                }
              },
              child: const Text('Verify & enable'),
            ),
          ],
        ),
      );
      if (verified == true && mounted) {
        await context.read<AuthProvider>().refreshProfile();
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Two-factor authentication enabled')));
        }
      }
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
    }
  }

  Future<void> _disableMfa() async {
    final codeCtrl = TextEditingController();
    final api = context.read<ApiClient>();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Disable authenticator MFA'),
        content: TextField(
          controller: codeCtrl,
          keyboardType: TextInputType.number,
          maxLength: 6,
          decoration: const InputDecoration(labelText: 'Enter current 6-digit code'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(
            onPressed: () async {
              try {
                await api.post('/api/auth/mfa/disable', body: {'code': codeCtrl.text.trim()});
                if (ctx.mounted) Navigator.pop(ctx, true);
              } catch (e) {
                if (ctx.mounted) {
                  ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text('$e')));
                }
              }
            },
            child: const Text('Disable'),
          ),
        ],
      ),
    );
    if (ok == true && mounted) {
      await context.read<AuthProvider>().refreshProfile();
    }
  }

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthProvider>();
    final pad = Responsive.contentPadding(context);
    final mfaEnabled = auth.user?.mfaEnabled == true;

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Security & devices')),
      body: Responsive.constrained(
        child: ListView(
          padding: EdgeInsets.all(pad),
          children: [
            Card(
              child: ListTile(
                leading: Icon(mfaEnabled ? Icons.verified_user_rounded : Icons.security_rounded, color: mfaEnabled ? AppColors.success : AppColors.primary),
                title: const Text('Two-factor authentication (TOTP)'),
                subtitle: Text(mfaEnabled ? 'Enabled for this account' : 'Add an extra layer of sign-in security'),
                trailing: TextButton(
                  onPressed: mfaEnabled ? _disableMfa : _setupMfa,
                  child: Text(mfaEnabled ? 'Disable' : 'Enable'),
                ),
              ),
            ),
            const SizedBox(height: 16),
            Row(
              children: [
                const Expanded(child: Text('Active sessions', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16))),
                TextButton(
                  onPressed: () async {
                    await auth.logoutAll();
                    if (context.mounted) Navigator.of(context).pop();
                  },
                  child: const Text('Sign out all', style: TextStyle(color: AppColors.error)),
                ),
              ],
            ),
            const SizedBox(height: 8),
            if (_loading)
              const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator()))
            else if (_error != null)
              Card(child: Padding(padding: const EdgeInsets.all(16), child: Text(_error!)))
            else if (_sessions.isEmpty)
              const Card(child: Padding(padding: EdgeInsets.all(16), child: Text('No active sessions found.')))
            else
              ..._sessions.map((s) {
                final isCurrent = s['isCurrent'] == true;
                final lastUsed = DateTime.tryParse(s['lastUsedAt'] as String? ?? '');
                return Card(
                  child: ListTile(
                    leading: Icon(isCurrent ? Icons.devices_rounded : Icons.phone_android_rounded, color: AppColors.primary),
                    title: Text(
                      (s['userAgent'] as String?)?.isNotEmpty == true ? s['userAgent'] as String : 'Signed-in device',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    subtitle: Text([
                      if (isCurrent) 'This device',
                      if (lastUsed != null) 'Active ${Formatters.relativeTime(lastUsed)}',
                    ].join(' · ')),
                    trailing: isCurrent
                        ? null
                        : TextButton(
                            onPressed: () async {
                              await auth.revokeSession(s['id'] as String);
                              await _load();
                            },
                            child: const Text('Revoke', style: TextStyle(color: AppColors.error)),
                          ),
                  ),
                );
              }),
          ],
        ),
      ),
    );
  }
}
