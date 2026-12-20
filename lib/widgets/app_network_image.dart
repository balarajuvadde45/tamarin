import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import '../core/config/app_config.dart';
import '../core/theme/app_colors.dart';

// Uploaded photos retain the preview server's loopback address in the database.
String previewImageUrl(String url, String apiBaseUrl) {
  const origin = 'http://127.0.0.1:4000';
  if (apiBaseUrl == 'http://10.0.2.2:4000' && url.startsWith('$origin/media/')) {
    return url.replaceFirst(origin, apiBaseUrl);
  }
  return url;
}

/// Network image with placeholder/error states and a hard guard: empty or
/// non-http URLs (e.g. seeded categories with no hero yet) render the
/// placeholder immediately instead of throwing inside CachedNetworkImage.
class AppNetworkImage extends StatelessWidget {
  final String url;
  final double? width;
  final double? height;
  final BoxFit fit;
  final BorderRadius? borderRadius;
  final IconData placeholderIcon;

  const AppNetworkImage({
    super.key,
    required this.url,
    this.width,
    this.height,
    this.fit = BoxFit.cover,
    this.borderRadius,
    this.placeholderIcon = Icons.image_outlined,
  });

  @override
  Widget build(BuildContext context) {
    final trimmed = url.trim();
    final validUrl =
        trimmed.startsWith('http://') || trimmed.startsWith('https://');

    final Widget placeholder = Container(
      width: width,
      height: height,
      color: AppColors.primaryLight,
      child: Center(
        child: Icon(placeholderIcon, color: AppColors.primary, size: 28),
      ),
    );

    Widget image = validUrl
        ? CachedNetworkImage(
            imageUrl: !kIsWeb && defaultTargetPlatform == TargetPlatform.android
                ? previewImageUrl(trimmed, AppConfig.apiBaseUrl)
                : trimmed,
            width: width,
            height: height,
            fit: fit,
            placeholder: (context, url) => Container(
              width: width,
              height: height,
              color: AppColors.divider,
              child: Center(
                child: Icon(placeholderIcon, color: AppColors.textHint, size: 28),
              ),
            ),
            errorWidget: (context, url, error) => placeholder,
          )
        : placeholder;

    if (borderRadius != null) {
      image = ClipRRect(borderRadius: borderRadius!, child: image);
    }
    return image;
  }
}
