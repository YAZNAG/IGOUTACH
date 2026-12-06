/// Article du catalogue (GET /products, ProductResource).
class Product {
  const Product({
    required this.id,
    required this.sku,
    required this.name,
    this.currentStock,
    this.imageUrl,
  });

  final int id;
  final String sku;
  final String name;

  /// Image principale de l'article, s'il en a une.
  final String? imageUrl;

  /// Stock du lieu demandé (présent seulement si `warehouse_id` est passé).
  final int? currentStock;

  factory Product.fromJson(Map<String, dynamic> json) => Product(
        id: json['id'] as int,
        sku: json['sku'] as String? ?? '',
        name: json['name'] as String? ?? '',
        currentStock: (json['current_stock'] as num?)?.toInt(),
        imageUrl: _imagePrincipale(json),
      );
}

/// Adresse de l'image principale, d'après le bloc `images` de l'API
/// (principale en tête). Null sans image.
String? _imagePrincipale(Map<String, dynamic> json) {
  final images = json['images'];
  if (images is List && images.isNotEmpty) {
    final premiere = images.first;
    if (premiere is Map && premiere['url'] is String) return premiere['url'] as String;
  }
  return null;
}

