import 'package:flutter_test/flutter_test.dart';
import 'package:tamarin/core/theme/app_colors.dart';

void main() {
  test('Brand actions and body text have at least 4.5:1 contrast', () {
    for (final ink in [
      AppColors.primary,
      AppColors.secondary,
      AppColors.textPrimary,
      AppColors.textSecondary,
      AppColors.textHint,
    ]) {
      for (final paper in [AppColors.surface, AppColors.background]) {
        final ratio =
            (paper.computeLuminance() + .05) / (ink.computeLuminance() + .05);
        expect(ratio, greaterThanOrEqualTo(4.5), reason: '$ink on $paper');
      }
    }
  });
}
