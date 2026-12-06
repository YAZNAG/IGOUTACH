import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:provider/provider.dart';

import '../../core/api_client.dart';
import '../../core/auth_provider.dart';
import '../../core/theme.dart';
import '../../core/widgets.dart';

/// Une image d'article telle que la sert `GET /products/{id}/images`.
class ProductImageInfo {
  const ProductImageInfo({required this.id, required this.url, required this.isMain});

  final int id;
  final String url;
  final bool isMain;

  factory ProductImageInfo.fromJson(Map<String, dynamic> j) => ProductImageInfo(
        id: (j['id'] as num).toInt(),
        url: j['url'] as String? ?? '',
        isMain: j['is_main'] == true,
      );
}

/// Ouvre la galerie d'un article : ses images en grand, et, pour qui gère
/// les médias, la prise d'une photo ou le choix dans la galerie du téléphone.
///
/// Renvoie `true` si une image a été ajoutée (la liste peut se rafraîchir).
Future<bool> showProductImagesSheet(
  BuildContext context, {
  required int productId,
  required String sku,
  required String name,
}) async {
  final result = await showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (_) => _ProductImagesSheet(productId: productId, sku: sku, name: name),
  );
  return result ?? false;
}

class _ProductImagesSheet extends StatefulWidget {
  const _ProductImagesSheet({required this.productId, required this.sku, required this.name});

  final int productId;
  final String sku;
  final String name;

  @override
  State<_ProductImagesSheet> createState() => _ProductImagesSheetState();
}

class _ProductImagesSheetState extends State<_ProductImagesSheet> {
  final _api = ApiClient.instance;
  List<ProductImageInfo>? _images;
  int _courante = 0;
  bool _envoi = false;
  bool _ajoutee = false;
  String? _erreur;

  @override
  void initState() {
    super.initState();
    _charger();
  }

  Future<void> _charger() async {
    try {
      final r = await _api.dio.get<Map<String, dynamic>>('/products/${widget.productId}/images');
      final rows = (r.data?['data'] as List<dynamic>? ?? const [])
          .map((e) => ProductImageInfo.fromJson(e as Map<String, dynamic>))
          .toList();
      if (!mounted) return;
      setState(() {
        _images = rows;
        _courante = 0;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _images = const [];
        _erreur = friendlyError(e);
      });
    }
  }

  /// La photo est réduite par le téléphone avant l'envoi (1 600 px, qualité
  /// 80) ; le serveur la recompresse de toute façon. Toute taille passe.
  Future<void> _ajouter(ImageSource source) async {
    XFile? fichier;
    try {
      fichier = await ImagePicker().pickImage(source: source, maxWidth: 1600, imageQuality: 80);
    } catch (e) {
      if (!mounted) return;
      setState(() => _erreur = 'Photo indisponible : ${friendlyError(e)}');
      return;
    }
    if (fichier == null || !mounted) return;

    setState(() {
      _envoi = true;
      _erreur = null;
    });
    try {
      final corps = FormData.fromMap({
        'image': await MultipartFile.fromFile(fichier.path, filename: fichier.name),
      });
      await _api.dio.post<Map<String, dynamic>>('/products/${widget.productId}/images', data: corps);
      _ajoutee = true;
      await _charger();
      if (!mounted) return;
      setState(() {
        if (_images != null && _images!.isNotEmpty) _courante = _images!.length - 1;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() => _erreur = "L'image n'a pas pu être envoyée : ${friendlyError(e)}");
    } finally {
      if (mounted) setState(() => _envoi = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final peutAjouter = context.watch<AuthProvider>().can('product.media_manage');
    final images = _images;
    final hauteur = MediaQuery.of(context).size.height;

    return PopScope(
      canPop: true,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop) Navigator.of(context).maybePop(_ajoutee);
      },
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(widget.sku, style: AppTheme.codeStyle),
                      Text(
                        widget.name,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
                      ),
                    ],
                  ),
                ),
                IconButton(
                  icon: const Icon(Icons.close),
                  tooltip: 'Fermer',
                  onPressed: () => Navigator.of(context).pop(_ajoutee),
                ),
              ],
            ),
            const SizedBox(height: 8),
            SizedBox(
              height: hauteur * 0.45,
              child: images == null
                  ? const Center(child: CircularProgressIndicator())
                  : images.isEmpty
                      ? const EmptyView(
                          icon: Icons.image_not_supported_outlined,
                          title: 'Aucune image',
                          message: 'Cet article n\'a pas encore de photo.',
                        )
                      : ClipRRect(
                          borderRadius: BorderRadius.circular(12),
                          child: ColoredBox(
                            color: Colors.white,
                            child: InteractiveViewer(
                              minScale: 1,
                              maxScale: 4,
                              child: Image.network(
                                images[_courante.clamp(0, images.length - 1)].url,
                                fit: BoxFit.contain,
                                width: double.infinity,
                                loadingBuilder: (c, child, p) => p == null
                                    ? child
                                    : const Center(child: CircularProgressIndicator()),
                                errorBuilder: (c, e, s) => const Center(
                                  child: Icon(Icons.broken_image_outlined, size: 40, color: AppTheme.textMuted),
                                ),
                              ),
                            ),
                          ),
                        ),
            ),
            if (images != null && images.length > 1) ...[
              const SizedBox(height: 8),
              SizedBox(
                height: 56,
                child: ListView.separated(
                  scrollDirection: Axis.horizontal,
                  itemCount: images.length,
                  separatorBuilder: (_, _) => const SizedBox(width: 8),
                  itemBuilder: (context, i) => GestureDetector(
                    onTap: () => setState(() => _courante = i),
                    child: Container(
                      width: 56,
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(
                          color: i == _courante ? AppTheme.brand : AppTheme.textMuted.withValues(alpha: 0.3),
                          width: i == _courante ? 2 : 1,
                        ),
                      ),
                      clipBehavior: Clip.antiAlias,
                      child: Image.network(images[i].url, fit: BoxFit.contain),
                    ),
                  ),
                ),
              ),
            ],
            if (_erreur != null) ...[
              const SizedBox(height: 8),
              Text(_erreur!, style: const TextStyle(color: AppTheme.danger, fontSize: 13)),
            ],
            if (peutAjouter) ...[
              const SizedBox(height: 12),
              Row(
                children: [
                  Expanded(
                    child: FilledButton.icon(
                      onPressed: _envoi ? null : () => _ajouter(ImageSource.camera),
                      icon: const Icon(Icons.photo_camera_outlined),
                      label: Text(_envoi ? 'Envoi…' : 'Prendre une photo'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: OutlinedButton.icon(
                      onPressed: _envoi ? null : () => _ajouter(ImageSource.gallery),
                      icon: const Icon(Icons.photo_library_outlined),
                      label: const Text('Galerie'),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 4),
              const Text(
                'Toute photo est acceptée : elle est réduite automatiquement.',
                style: TextStyle(fontSize: 12, color: AppTheme.textMuted),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
