import 'package:flutter/foundation.dart';

class AppConfig {
  AppConfig._();
  static bool get _localWeb => kIsWeb && ['localhost', '127.0.0.1', '[::1]'].contains(Uri.base.host);
  static const _configuredApi = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: kReleaseMode ? '' : 'http://localhost:4000',
  );
  static String get apiBaseUrl => _localWeb && _configuredApi.isEmpty ? 'http://127.0.0.1:4000' : _configuredApi;
  static const publicWebUrl = String.fromEnvironment('PUBLIC_WEB_URL');
  static const privacyUrl = String.fromEnvironment('PRIVACY_URL');
  static const termsUrl = String.fromEnvironment('TERMS_URL');
  static const supportUrl = String.fromEnvironment('SUPPORT_URL');
  static String get socketUrl => apiBaseUrl;
  static bool get isLocalPreview =>
      (_localWeb && _configuredApi.isEmpty) ||
      (!kReleaseMode && _configuredApi == 'http://10.0.2.2:4000');

  static void validate() {
    if (!kReleaseMode || (_localWeb && _configuredApi.isEmpty)) return;
    for (final value in [
      apiBaseUrl,
      publicWebUrl,
      privacyUrl,
      termsUrl,
      supportUrl,
    ]) {
      final uri = Uri.tryParse(value);
      if (uri == null ||
          uri.scheme != 'https' ||
          uri.host.isEmpty ||
          uri.host == 'localhost' ||
          uri.host == '127.0.0.1' ||
          uri.userInfo.isNotEmpty) {
        throw StateError(
          'Release requires configured HTTPS service and policy URLs.',
        );
      }
    }
  }
}
