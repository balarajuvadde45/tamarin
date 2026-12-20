import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:tamarin/models/order.dart';
import 'package:tamarin/providers/order_provider.dart';
import 'package:tamarin/services/api_client.dart';
import 'package:tamarin/services/api_mappers.dart';
import 'package:tamarin/services/socket_service.dart';

void main() {
  test(
    'retry preserves an uncertain checkout but rejects a cancelled replay',
    () async {
      SharedPreferences.setMockInitialValues({});
      final keys = <String>[];
      final api = ApiClient(
        client: MockClient((request) async {
          keys.add(jsonDecode(request.body)['idempotencyKey'] as String);
          if (keys.length == 1) throw http.ClientException('lost response');
          final cancelled = keys.length == 2;
          return http.Response(
            jsonEncode({
              'order': {
                'id': cancelled ? 'cancelled' : 'new',
                'status': cancelled ? 'CANCELLED' : 'PLACED',
              },
            }),
            200,
          );
        }),
      )..setToken('buyer');
      addTearDown(api.close);
      final orders = OrderProvider(api, SocketService());
      addTearDown(orders.dispose);
      Future<Order> submit() => orders.placeOrder(
        quoteHash: 'quote',
        vendor: vendorFromJson({'id': 'seller'}),
        items: const [],
        address: addressFromJson({'id': 'address'}),
        itemTotal: 100,
        deliveryFee: 0,
        platformFee: 0,
        tax: 0,
        discount: 0,
        grandTotal: 100,
        paymentMethod: 'UPI',
      );
      await expectLater(submit(), throwsA(isA<ApiException>()));
      await expectLater(
        submit(),
        throwsA(isA<ApiException>().having((e) => e.statusCode, 'status', 409)),
      );
      expect(orders.orders, isEmpty);
      expect((await submit()).id, 'new');
      expect(keys[0], keys[1]);
      expect(keys[2], isNot(keys[1]));
    },
  );

  test('delivery invoice survives mapping and tracking updates', () {
    final order = orderFromJson({
      'id': 'order',
      'status': 'DELIVERED',
      'invoiceNumber': 'NL-2026-000010',
    });
    expect(order.copyWith().invoiceNumber, 'NL-2026-000010');
  });
}
