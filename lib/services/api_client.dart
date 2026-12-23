import 'dart:convert';
import 'dart:async';
import 'package:http/http.dart' as http;
import '../core/config/app_config.dart';

class ApiException implements Exception {
  final int statusCode;
  final String message;

  ApiException(this.statusCode, this.message);

  @override
  String toString() => message;
}

class ApiClient {
  ApiClient({http.Client? client}) : _client = client ?? http.Client();

  final http.Client _client;
  String? _token;
  Future<bool> Function()? _onRefresh;
  bool _refreshing = false;

  String? get token => _token;

  void setToken(String? token) => _token = token;

  /// Optional callback invoked once on 401 responses to rotate the access token.
  void setRefreshHandler(Future<bool> Function()? handler) {
    _onRefresh = handler;
  }

  Uri _uri(String path, [Map<String, String>? query]) {
    final base = AppConfig.apiBaseUrl.replaceAll(RegExp(r'/$'), '');
    final p = path.startsWith('/') ? path : '/$path';
    return Uri.parse('$base$p').replace(queryParameters: query);
  }

  Map<String, String> _headers({bool jsonBody = false}) {
    return {
      if (jsonBody) 'Content-Type': 'application/json',
      'Accept': 'application/json',
      if (_token != null && _token!.isNotEmpty)
        'Authorization': 'Bearer $_token',
    };
  }

  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, String>? query,
  }) async {
    return _requestWithRefresh(
      path,
      () => _client.get(_uri(path, query), headers: _headers()),
    );
  }

  Future<Map<String, dynamic>> post(
    String path, {
    Map<String, dynamic>? body,
  }) async {
    return _requestWithRefresh(
      path,
      () => _client.post(
        _uri(path),
        headers: _headers(jsonBody: true),
        body: body == null ? null : jsonEncode(body),
      ),
    );
  }

  Future<Map<String, dynamic>> put(
    String path, {
    Map<String, dynamic>? body,
  }) async {
    return _requestWithRefresh(
      path,
      () => _client.put(
        _uri(path),
        headers: _headers(jsonBody: true),
        body: body == null ? null : jsonEncode(body),
      ),
    );
  }

  Future<Map<String, dynamic>> patch(
    String path, {
    Map<String, dynamic>? body,
  }) async {
    return _requestWithRefresh(
      path,
      () => _client.patch(
        _uri(path),
        headers: _headers(jsonBody: true),
        body: body == null ? null : jsonEncode(body),
      ),
    );
  }

  Future<Map<String, dynamic>> delete(String path) async {
    return _requestWithRefresh(
      path,
      () => _client.delete(_uri(path), headers: _headers()),
    );
  }

  bool _canAttemptRefresh(String path) {
    if (_onRefresh == null || _refreshing || _token == null || _token!.isEmpty) {
      return false;
    }
    return !path.startsWith('/api/auth/login') &&
        !path.startsWith('/api/auth/register') &&
        !path.startsWith('/api/auth/refresh') &&
        !path.startsWith('/api/auth/verify-otp') &&
        !path.startsWith('/api/auth/mfa/login');
  }

  Future<Map<String, dynamic>> _requestWithRefresh(
    String path,
    Future<http.Response> Function() send,
  ) async {
    try {
      return await _request(send());
    } on ApiException catch (e) {
      if (e.statusCode == 401 && _canAttemptRefresh(path)) {
        _refreshing = true;
        try {
          final refreshed = await _onRefresh!();
          if (refreshed) {
            return await _request(send());
          }
        } finally {
          _refreshing = false;
        }
      }
      rethrow;
    }
  }

  Future<Map<String, dynamic>> _request(Future<http.Response> request) async {
    try {
      return _decode(await request.timeout(const Duration(seconds: 20)));
    } on TimeoutException {
      throw ApiException(0, 'The request timed out. Please try again.');
    } on http.ClientException {
      throw ApiException(
        0,
        'Unable to connect. Check your connection and try again.',
      );
    }
  }

  Map<String, dynamic> _decode(http.Response res) {
    Map<String, dynamic> json = {};
    if (res.body.trim().isEmpty) {
      if (res.statusCode == 304) {
        throw ApiException(
          res.statusCode,
          'Data is being refreshed. Please try again in a moment.',
        );
      }
      json = <String, dynamic>{};
    } else {
      try {
        final decoded = jsonDecode(res.body);
        if (decoded is Map<String, dynamic>) {
          json = decoded;
        } else {
          json = {'data': decoded};
        }
      } on FormatException {
        throw ApiException(
          res.statusCode,
          'Unexpected server response. Please try later.',
        );
      }
    }
    if (res.statusCode >= 400) {
      throw ApiException(res.statusCode, _errorMessage(json, res.statusCode));
    }
    return json;
  }

  String _errorMessage(Map<String, dynamic> json, int statusCode) {
    final error = json['error'];
    if (error is String && error.isNotEmpty) return error;
    if (error is Map) {
      final message = error['message'];
      if (message is String && message.isNotEmpty) return message;
      final formErrors = error['formErrors'];
      if (formErrors is List && formErrors.isNotEmpty) {
        return formErrors.whereType<String>().join(', ');
      }
    }
    final message = json['message'];
    if (message is String && message.isNotEmpty) return message;
    return 'Request failed ($statusCode)';
  }

  void close() => _client.close();

  Future<bool> healthCheck() async {
    try {
      final res = await _client
          .get(_uri('/health'))
          .timeout(const Duration(seconds: 3));
      return res.statusCode == 200;
    } catch (_) {
      return false;
    }
  }
}
