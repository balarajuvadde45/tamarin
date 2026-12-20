import 'package:flutter_test/flutter_test.dart';
import 'package:tamarin/widgets/app_network_image.dart';

void main() {
  test('only preview uploads use the emulator host alias', () {
    const api = 'http://10.0.2.2:4000';
    const photo = 'http://127.0.0.1:4000/media/photo.jpg?v=1';
    expect(previewImageUrl(photo, api), '$api/media/photo.jpg?v=1');
    expect(previewImageUrl(photo, 'https://api.example.com'), photo);
    for (final url in [
      'http://127.0.0.1:4000/elsewhere/photo.jpg',
      'https://images.example.com/media/photo.jpg',
    ]) {
      expect(previewImageUrl(url, api), url);
    }
  });
}
