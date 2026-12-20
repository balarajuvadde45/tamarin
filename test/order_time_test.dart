import 'package:flutter_test/flutter_test.dart';
import 'package:tamarin/core/theme/app_colors.dart';
import 'package:tamarin/core/theme/app_theme.dart';
import 'package:tamarin/core/utils/formatters.dart';

void main() {
  testWidgets('light surfaces use readable body and heading colors', (_) async {
    final text = AppTheme.light.textTheme;
    expect(text.bodyMedium!.color, AppColors.textPrimary);
    expect(text.titleMedium!.color, AppColors.textPrimary);
  });

  test('API timestamps display in the same timezone as local updates', () {
    final placed = DateTime.utc(2026, 12, 19, 21, 5);
    expect(Formatters.dateTime(placed), Formatters.dateTime(placed.toLocal()));
  });
}
