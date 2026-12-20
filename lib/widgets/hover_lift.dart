import 'package:flutter/material.dart';

/// Desktop-first hover affordance: lifts the child a few pixels with a soft
/// shadow on mouse hover. No-op on touch (MouseRegion never fires on touch).
class HoverLift extends StatefulWidget {
  final Widget child;
  final double shift;
  final bool clickable;

  const HoverLift({
    super.key,
    required this.child,
    this.shift = 5,
    this.clickable = true,
  });

  @override
  State<HoverLift> createState() => _HoverLiftState();
}

class _HoverLiftState extends State<HoverLift> {
  bool _hovered = false;

  @override
  Widget build(BuildContext context) {
    return MouseRegion(
      cursor: widget.clickable ? SystemMouseCursors.click : MouseCursor.defer,
      onEnter: (_) => setState(() => _hovered = true),
      onExit: (_) => setState(() => _hovered = false),
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 180),
        curve: Curves.easeOut,
        transform: Matrix4.translationValues(0, _hovered ? -widget.shift : 0, 0),
        child: widget.child,
      ),
    );
  }
}
