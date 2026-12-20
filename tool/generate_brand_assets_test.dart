import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;
import 'package:flutter/material.dart';
import 'package:tamarin/core/theme/tamarin_mark.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('generate launcher assets', () async {
    TestWidgetsFlutterBinding.ensureInitialized();
    Future<void> render(String path, int size) async {
      final recorder = ui.PictureRecorder();
      final canvas = Canvas(recorder);
      const TamarinPainter().paint(canvas, Size.square(size.toDouble()));
      final picture = recorder.endRecording();
      final image = await picture.toImage(size, size);
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      final file = File(path);
      await file.parent.create(recursive: true);
      await file.writeAsBytes(bytes!.buffer.asUint8List());
      image.dispose();
      picture.dispose();
    }

    await render('assets/brand/app-icon.png', 1024);
    const densities = {
      'mdpi': 48,
      'hdpi': 72,
      'xhdpi': 96,
      'xxhdpi': 144,
      'xxxhdpi': 192,
    };
    for (final entry in densities.entries) {
      await render(
        'android/app/src/main/res/mipmap-${entry.key}/ic_launcher.png',
        entry.value,
      );
    }
    final contents =
        jsonDecode(
              await File(
                'ios/Runner/Assets.xcassets/AppIcon.appiconset/Contents.json',
              ).readAsString(),
            )
            as Map;
    for (final entry in contents['images'] as List) {
      final size = double.parse((entry['size'] as String).split('x').first);
      final scale = double.parse(
        (entry['scale'] as String).replaceAll('x', ''),
      );
      await render(
        'ios/Runner/Assets.xcassets/AppIcon.appiconset/${entry['filename']}',
        (size * scale).round(),
      );
    }
    for (final size in [192, 512]) {
      await render('web/icons/Icon-$size.png', size);
      await render('web/icons/Icon-maskable-$size.png', size);
    }
    await render('web/favicon.png', 32);
    for (final size in [16, 32, 64, 128, 256, 512, 1024]) {
      await render(
        'macos/Runner/Assets.xcassets/AppIcon.appiconset/app_icon_$size.png',
        size,
      );
    }
    // Windows accepts PNG frames inside an ICO directory.
    final png = await File(
      'macos/Runner/Assets.xcassets/AppIcon.appiconset/app_icon_256.png',
    ).readAsBytes();
    final length = ByteData(4)..setUint32(0, png.length, Endian.little);
    await File('windows/runner/resources/app_icon.ico').writeAsBytes([
      0,
      0,
      1,
      0,
      1,
      0,
      0,
      0,
      0,
      0,
      1,
      0,
      32,
      0,
      ...length.buffer.asUint8List(),
      22,
      0,
      0,
      0,
      ...png,
    ]);
  });
}
