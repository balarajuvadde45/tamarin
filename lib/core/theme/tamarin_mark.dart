import 'package:flutter/material.dart';
import 'app_colors.dart';

class TamarinMark extends StatelessWidget {
  const TamarinMark(this.size, {super.key});

  final double size;

  @override
  Widget build(BuildContext context) => ClipRRect(
    borderRadius: BorderRadius.circular(size * .26),
    child: CustomPaint(
      size: Size.square(size),
      painter: const TamarinPainter(),
    ),
  );
}

/// A scalloped market canopy forms the crossbar of the T.
class TamarinPainter extends CustomPainter {
  const TamarinPainter();

  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    canvas.scale(size.width / 100, size.height / 100);
    canvas.drawRect(
      const Rect.fromLTWH(0, 0, 100, 100),
      Paint()..color = AppColors.primary,
    );
    final canopy = Path()
      ..moveTo(20, 41)
      ..lineTo(26, 28)
      ..quadraticBezierTo(28, 24, 33, 24)
      ..lineTo(67, 24)
      ..quadraticBezierTo(72, 24, 74, 28)
      ..lineTo(80, 41)
      ..cubicTo(80, 54, 62, 55, 59, 43)
      ..lineTo(59, 60)
      ..quadraticBezierTo(59, 77, 41, 80)
      ..lineTo(41, 43)
      ..cubicTo(38, 55, 20, 54, 20, 41)
      ..close();
    canvas.drawPath(canopy, Paint()..color = const Color(0xFFFFF7E5));
    final leaf = Path()
      ..moveTo(63, 72)
      ..quadraticBezierTo(62, 56, 80, 55)
      ..quadraticBezierTo(79, 72, 63, 72)
      ..close();
    canvas.drawPath(leaf, Paint()..color = AppColors.marigold);
    canvas.restore();
  }

  @override
  bool shouldRepaint(TamarinPainter oldDelegate) => false;
}
