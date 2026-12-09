<?php

declare(strict_types=1);

use App\Domain\Catalog\Models\Brand;
use App\Domain\Catalog\Models\Product;
use Illuminate\Support\Facades\Storage;

/**
 * Page Articles : filtres sur la fiche (image, statut, marque, prix d'achat)
 * et compteurs qui disent ce qu'il reste à faire.
 */
it('filtre les articles par image, statut et marque, et compte le catalogue', function (): void {
    Storage::fake('public');
    $marque = Brand::factory()->create();
    $avecImage = Product::factory()->create(['name' => 'AVEC IMAGE', 'is_active' => true, 'cost_price' => 10, 'brand_id' => $marque->id]);
    $avecImage->images()->create(['path' => 'products/x.webp', 'is_main' => true, 'position' => 0]);
    Product::factory()->create(['name' => 'SANS IMAGE ACTIF', 'is_active' => true, 'cost_price' => 0]);
    Product::factory()->create(['name' => 'SANS IMAGE INACTIF', 'is_active' => false, 'cost_price' => 5]);

    $user = grantUser(['product.view', 'product.view_cost_price']);

    $noms = fn (string $qs) => collect(test()->actingAs($user)->getJson('/api/v1/products?per_page=50'.$qs)->assertOk()->json('data'))->pluck('name')->sort()->values()->all();

    expect($noms('&has_image=1'))->toBe(['AVEC IMAGE'])
        ->and($noms('&has_image=0'))->toBe(['SANS IMAGE ACTIF', 'SANS IMAGE INACTIF'])
        ->and($noms('&is_active=0'))->toBe(['SANS IMAGE INACTIF'])
        ->and($noms("&brand_id={$marque->id}"))->toBe(['AVEC IMAGE'])
        ->and($noms('&without_cost=1'))->toBe(['SANS IMAGE ACTIF'])
        ->and($noms('&has_image=0&is_active=1'))->toBe(['SANS IMAGE ACTIF']);

    $resume = test()->actingAs($user)->getJson('/api/v1/products-summary')->assertOk()->json('data');
    expect($resume)->toMatchArray(['total' => 3, 'active' => 2, 'inactive' => 1, 'with_image' => 1, 'without_image' => 2, 'without_cost_price' => 1])
        ->and((float) $resume['image_share'])->toBe(33.3);

    // Les compteurs suivent la marque demandée.
    $parMarque = test()->actingAs($user)->getJson("/api/v1/products-summary?brand_id={$marque->id}")->json('data');
    expect($parMarque['total'])->toBe(1)->and($parMarque['with_image'])->toBe(1);

    // Sans le droit de voir les coûts, le compteur des prix manquants ne sort pas.
    $sansCouts = test()->actingAs(grantUser(['product.view']))->getJson('/api/v1/products-summary')->json('data');
    expect($sansCouts['without_cost_price'])->toBeNull();
});
