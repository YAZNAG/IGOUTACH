<?php

declare(strict_types=1);

use App\Domain\Catalog\Models\Product;
use App\Domain\Sales\Models\Sale;
use App\Domain\Stock\Models\Stock;
use App\Domain\Warehouses\Models\Warehouse;
use Database\Seeders\MovementTypeSeeder;

/**
 * À la confirmation d'une vente, tous les articles qui manquent sont nommés
 * dans une seule erreur, pas un par un.
 */
beforeEach(function (): void {
    $this->seed(MovementTypeSeeder::class);
});

it('nomme tous les articles en manque dans une seule erreur et ne sort rien du stock', function (): void {
    $lieu = Warehouse::factory()->create(['name' => 'DEPOT TEST']);
    $ok = Product::factory()->create(['name' => 'CABLE OK']);
    $court = Product::factory()->create(['name' => 'TC COURT']);
    $absent = Product::factory()->create(['name' => 'PARABOLE ABSENTE']);
    Stock::query()->create(['warehouse_id' => $lieu->id, 'product_id' => $ok->id, 'quantity' => 10, 'reserved_quantity' => 0, 'average_cost' => 1]);
    Stock::query()->create(['warehouse_id' => $lieu->id, 'product_id' => $court->id, 'quantity' => 2, 'reserved_quantity' => 0, 'average_cost' => 1]);

    $vente = Sale::query()->create([
        'reference' => 'VTE-T-MANQUES', 'type' => Sale::TYPE_INVOICE, 'status' => Sale::STATUS_DRAFT,
        'customer_id' => null, 'warehouse_id' => $lieu->id, 'subtotal' => 100, 'discount_percent' => 0, 'total' => 100,
        'paid_amount' => 0, 'payment_status' => 'unpaid',
    ]);
    foreach ([[$ok, 3], [$court, 5], [$absent, 1]] as [$p, $q]) {
        $vente->lines()->create(['product_id' => $p->id, 'quantity' => $q, 'unit_price' => 10, 'price_type_code' => 'detail', 'line_total' => 10 * $q]);
    }

    $user = grantUser(['sale.create', 'sale.confirm', 'stock.view_global'], ['warehouse_id' => $lieu->id]);
    $reponse = test()->actingAs($user)->postJson("/api/v1/sales/{$vente->id}/confirm");

    $reponse->assertUnprocessable();
    $message = (string) $reponse->json('message');
    expect($message)->toContain('2 article(s)')
        ->toContain('TC COURT : 2 disponible(s), 5 demandé(s)')
        ->toContain('PARABOLE ABSENTE : 0 disponible(s), 1 demandé(s)')
        ->not->toContain('CABLE OK');

    $manques = $reponse->json('shortages');
    expect($manques)->toHaveCount(2)
        ->and(collect($manques)->pluck('name')->all())->toBe(['TC COURT', 'PARABOLE ABSENTE']);

    // Rien n'est sorti : la vente reste en brouillon et le stock intact.
    expect($vente->refresh()->status)->toBe(Sale::STATUS_DRAFT)
        ->and((int) Stock::query()->where('warehouse_id', $lieu->id)->where('product_id', $ok->id)->value('quantity'))->toBe(10);
});
