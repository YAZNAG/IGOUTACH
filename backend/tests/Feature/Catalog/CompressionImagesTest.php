<?php

declare(strict_types=1);

use App\Domain\Catalog\Models\Product;
use App\Support\Images\CompresseurImage;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;

/**
 * Toute image déposée est acceptée, quelle que soit sa taille ; c'est le
 * serveur qui la ramène à une taille raisonnable.
 */
it('accepte une grande image d article et la stocke reduite en WebP', function (): void {
    Storage::fake('public');
    $produit = Product::factory()->create();
    $user = grantUser(['product.media_manage', 'product.view']);

    $reponse = test()->actingAs($user)->post("/api/v1/products/{$produit->id}/images", [
        'image' => UploadedFile::fake()->image('photo-telephone.png', 4000, 3000),
    ]);

    $reponse->assertCreated();
    $chemin = (string) $produit->images()->firstOrFail()->path;
    expect($chemin)->toEndWith('.webp');
    Storage::disk('public')->assertExists($chemin);

    $dim = getimagesizefromstring((string) Storage::disk('public')->get($chemin));
    expect($dim[0])->toBe(1600)->and($dim[1])->toBe(1200)
        ->and($dim['mime'])->toBe('image/webp');
});

it('refuse un fichier qui n est pas une image lisible', function (): void {
    Storage::fake('public');
    $produit = Product::factory()->create();
    $user = grantUser(['product.media_manage', 'product.view']);

    test()->actingAs($user)->postJson("/api/v1/products/{$produit->id}/images", [
        'image' => UploadedFile::fake()->create('document.pdf', 50, 'application/pdf'),
    ])->assertUnprocessable();

    expect($produit->images()->count())->toBe(0);
});

it('ne retouche pas une petite image et rattrape une grande', function (): void {
    $compresseur = app(CompresseurImage::class);

    ob_start();
    imagepng(imagecreatetruecolor(200, 100));
    $petite = (string) ob_get_clean();
    expect($compresseur->meriteCompression($petite))->toBeFalse();

    ob_start();
    imagepng(imagecreatetruecolor(2400, 600));
    $grande = (string) ob_get_clean();
    expect($compresseur->meriteCompression($grande))->toBeTrue();

    $r = $compresseur->compresser($grande);
    expect($r['largeur'])->toBe(1600)->and($r['hauteur'])->toBe(400)->and($r['extension'])->toBe('webp');
});
