import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../core/config/app_config.dart';
import '../../core/theme/app_colors.dart';
import '../../core/utils/responsive.dart';

Future<void> openPublicPage(BuildContext context, String url) async {
  final uri = Uri.tryParse(url);
  bool opened = false;
  try {
    if (uri != null && uri.scheme == 'https') {
      opened = await launchUrl(uri, mode: LaunchMode.externalApplication);
    }
  } catch (_) {}
  if (!opened && context.mounted) {
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(
        content: Text('Unable to open this page. Please try later.'),
      ),
    );
  }
}

class PrivacyPolicyScreen extends StatelessWidget {
  const PrivacyPolicyScreen({super.key});
  @override
  Widget build(BuildContext context) => _LegalPage(
    title: 'Privacy policy',
    url: AppConfig.privacyUrl,
    fallbackBody:
        'Tamarin stores only the account, address, and order details required to fulfill your purchases. '
        'Phone verification is processed via SMS OTP. Native devices store session tokens securely; web sessions remain in memory. '
        'You can delete your account anytime from Profile → Delete account once active orders are complete. '
        'Order-linked transaction records and tax invoices are retained strictly for statutory accounting.',
  );
}

class TermsOfServiceScreen extends StatelessWidget {
  const TermsOfServiceScreen({super.key});
  @override
  Widget build(BuildContext context) => _LegalPage(
    title: 'Terms of service',
    url: AppConfig.termsUrl,
    fallbackBody:
        'Tamarin connects customers with verified local food kitchens, makers, boutiques, and wholesale suppliers. '
        'Each order is fulfilled by the selected seller. Prices include applicable GST unless stated otherwise. '
        'Wholesale items enforce minimum order quantities and case-pack increments.',
  );
}

class RefundPolicyScreen extends StatelessWidget {
  const RefundPolicyScreen({super.key});
  @override
  Widget build(BuildContext context) => const _LegalPage(
    title: 'Cancellation & refunds',
    url: '',
    fallbackBody:
        '• Orders may be cancelled before the seller confirms them.\n'
        '• Cancelled prepaid orders are queued automatically for refund to the original payment method.\n'
        '• Delivered items marked returnable may be requested for return or replacement within the seller\'s return window from Order details.\n'
        '• Perishable and freshly prepared food items are non-returnable unless damaged, spoiled, or incorrect upon delivery.',
  );
}

class GrievancePolicyScreen extends StatelessWidget {
  const GrievancePolicyScreen({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Grievance redressal')),
    body: Responsive.constrained(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          const Text(
            'Consumer Support & Grievance Redressal',
            style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
          ),
          const SizedBox(height: 12),
          const Text(
            'If you have a concern regarding an order, food safety, packaged product labeling, payment, or seller conduct, '
            'open a support ticket below. We acknowledge complaints within 48 hours and aim to resolve them within 30 days.',
            style: TextStyle(height: 1.5, color: AppColors.textSecondary),
          ),
          const SizedBox(height: 20),
          FilledButton.icon(
            onPressed: () => context.push('/support'),
            icon: const Icon(Icons.support_agent_rounded),
            label: const Text('Open a support ticket'),
          ),
        ],
      ),
    ),
  );
}

class _LegalPage extends StatelessWidget {
  final String title;
  final String url;
  final String fallbackBody;
  const _LegalPage({
    required this.title,
    required this.url,
    required this.fallbackBody,
  });
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(title)),
    body: Responsive.constrained(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Text(title, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
          const SizedBox(height: 12),
          Text(fallbackBody, style: const TextStyle(height: 1.5, color: AppColors.textSecondary)),
          if (url.isNotEmpty) ...[
            const SizedBox(height: 20),
            OutlinedButton.icon(
              icon: const Icon(Icons.open_in_new),
              label: Text('Open full $title'),
              onPressed: () => openPublicPage(context, url),
            ),
          ],
        ],
      ),
    ),
  );
}
