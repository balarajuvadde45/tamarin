import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:uuid/uuid.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../models/cart_item.dart';
import '../models/order.dart';
import '../models/vendor.dart';
import '../services/api_client.dart';
import '../services/api_mappers.dart';
import '../services/socket_service.dart';

/// Orders from Tamarin API only.
class OrderProvider extends ChangeNotifier {
  OrderProvider(this._api, this._socket);

  final ApiClient _api;
  final SocketService _socket;
  final List<Order> _orders = [];
  int _page = 0;
  bool hasMore = false;
  bool _loading = false;
  String? _error;

  List<Order> get orders => List.unmodifiable(_orders);
  List<Order> get activeOrders => _orders.where((o) => o.isActive).toList();
  List<Order> get pastOrders => _orders.where((o) => !o.isActive).toList();
  bool get loading => _loading;
  String? get error => _error;

  Future<void> loadOrders({bool more = false}) async {
    if (_loading || (more && !hasMore)) return;
    final token = _api.token;
    final page = more ? _page + 1 : 1;
    if (_api.token == null) {
      _orders.clear();
      notifyListeners();
      return;
    }
    _loading = true;
    _error = null;
    notifyListeners();
    try {
      final res = await _api.get('/api/orders', query: {'page': page.toString()});
      if (token != _api.token) return;
      _page = page;
      hasMore = res['hasMore'] == true;
      final list = (res['orders'] as List? ?? [])
          .map((e) => orderFromJson(Map<String, dynamic>.from(e as Map)))
          .toList();
      if (!more) _orders.clear();
      final ids = _orders.map((o) => o.id).toSet();
      _orders.addAll(list.where((o) => ids.add(o.id)));
    } catch (e) {
      _error = e.toString();
    } finally {
      _loading = false;
      notifyListeners();
    }
  }

  Future<Map<String, dynamic>> previewReorder(String orderId) async {
    return _api.get('/api/orders/$orderId/reorder-preview');
  }

  Future<Order> placeOrder({
    required String quoteHash,
    required Vendor vendor,
    required List<CartItem> items,
    required Address address,
    required double itemTotal,
    required double deliveryFee,
    required double platformFee,
    required double tax,
    required double discount,
    required double grandTotal,
    required String paymentMethod,
    String? couponCode,
    String fulfillmentMode = 'LOCAL_DELIVERY',
    DateTime? scheduledFor,
    bool invoiceRequired = false,
    String? buyerGstin,
  }) async {
    if (_api.token == null) {
      throw Exception('Please log in to place an order.');
    }

    final body = <String, dynamic>{
      'vendorId': vendor.id,
      'addressId': address.id,
      'paymentMethod': paymentMethod,
      'fulfillmentMode': fulfillmentMode,
      if (scheduledFor != null) 'scheduledFor': scheduledFor.toIso8601String(),
      if (couponCode != null && couponCode.trim().isNotEmpty)
        'couponCode': couponCode.trim().toUpperCase(),
      'invoiceRequired': invoiceRequired,
      if (buyerGstin != null && buyerGstin.trim().isNotEmpty)
        'buyerGstin': buyerGstin.trim().toUpperCase(),
      'quoteHash': quoteHash,
      'items': items
          .map(
            (i) => {
              'productId': i.product.id,
              'quantity': i.quantity,
              if (i.selectedSize != null) 'selectedSize': i.selectedSize,
              if (i.specialInstructions != null)
                'specialInstructions': i.specialInstructions,
            },
          )
          .toList(),
    };
    final prefs = await SharedPreferences.getInstance();
    final signature = jsonEncode(body);
    final saved = prefs.getString('tamarin_checkout_pending');
    Map<String, dynamic>? pending;
    try {
      if (saved != null) pending = jsonDecode(saved) as Map<String, dynamic>;
    } catch (_) {}
    final key = pending?['signature'] == signature
        ? pending!['key'] as String
        : const Uuid().v4();
    await prefs.setString(
      'tamarin_checkout_pending',
      jsonEncode({'signature': signature, 'key': key}),
    );
    final res = await _api.post(
      '/api/orders',
      body: {...body, 'idempotencyKey': key},
    );
    final order = orderFromJson(Map<String, dynamic>.from(res['order'] as Map));
    await prefs.remove('tamarin_checkout_pending');
    if (order.status == OrderStatus.cancelled) {
      throw ApiException(
        409,
        'This order was cancelled. Your cart is saved. Review it and try again.',
      );
    }
    _orders.insert(0, order);
    _listenToOrder(order.id);
    notifyListeners();
    return order;
  }

  void _listenToOrder(String orderId) {
    _socket.subscribeOrder(orderId);
    _socket.onOrderUpdated((data) {
      if (data['id'] != orderId) return;
      final updated = orderFromJson(data);
      final i = _orders.indexWhere((o) => o.id == orderId);
      if (i >= 0) {
        _orders[i] = updated;
        notifyListeners();
      }
    });
    _socket.onTrackingLocation((data) {
      if (data['orderId'] != orderId) return;
      final i = _orders.indexWhere((o) => o.id == orderId);
      if (i < 0) return;
      _orders[i] = _orders[i].copyWith(
        riderLat: (data['lat'] as num?)?.toDouble(),
        riderLng: (data['lng'] as num?)?.toDouble(),
        deliveryPartner: data['deliveryPartner'] as String?,
      );
      notifyListeners();
    });
  }

  Order? getById(String id) {
    try {
      return _orders.firstWhere((o) => o.id == id);
    } catch (_) {
      return null;
    }
  }

  Future<void> refreshOrder(String id) async {
    final token = _api.token;
    if (token == null) return;
    try {
      final res = await _api.get('/api/orders/$id');
      if (token != _api.token) return;
      final order = orderFromJson(
        Map<String, dynamic>.from(res['order'] as Map),
      );
      final i = _orders.indexWhere((o) => o.id == id);
      if (i >= 0) {
        _orders[i] = order;
      } else {
        _orders.insert(0, order);
      }
      notifyListeners();
    } catch (_) {}
  }

  Future<void> cancelOrder(String orderId) async {
    final token = _api.token;
    if (token == null) return;
    final res = await _api.post('/api/orders/$orderId/cancel');
    if (token != _api.token) return;
    applyRemoteOrder(orderFromJson(Map<String, dynamic>.from(res['order'] as Map)));
  }

  void applyRemoteOrder(Order order) {
    final i = _orders.indexWhere((o) => o.id == order.id);
    if (i >= 0) {
      _orders[i] = order;
    } else {
      _orders.insert(0, order);
    }
    notifyListeners();
  }

  void clear() {
    _page = 0;
    hasMore = false;
    _orders.clear();
    notifyListeners();
  }
}
