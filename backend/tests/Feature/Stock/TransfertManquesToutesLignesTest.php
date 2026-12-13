<?php

declare(strict_types=1);

use App\Domain\Catalog\Models\Product;
use App\Domain\Stock\Models\Stock;
use App\Domain\Stock\Models\Transfer;
use App\Domain\Warehouses\Models\Warehouse;
use Database\Seeders\MovementTypeSeeder;

/**
 * À l'envoi d'un transfert, tous les articles qui manquent au départ sont
 * nommés dans une seule erreur, pas un par un.
 */
beforeEach(function (): void {
    $this->seed(MovementTypeSeeder::class);
    $this->seed(Database\Seeders\TransferStatusSeeder::class);
});

it('nomme tous les articles en manque au depart et ne cree pas le transfert', function (): void {
    $depart = Warehouse::factory()->create(['name' => 'DEPOT DEPART']);
    $arrivee = Warehouse::factory()->create();
    $ok = Product::factory()->create(['name' => 'CABLE OK']);
    $court = Product::factory()->create(['name' => 'TC COURT']);
    $absent = Product::factory()->create(['name' => 'PARABOLE ABSENTE']);
    Stock::query()->create(['warehouse_id' => $depart->id, 'product_id' => $ok->id, 'quantity' => 10, 'reserved_quantity' => 0, 'average_cost' => 1]);
    Stock::query()->create(['warehouse_id' => $depart->id, 'product_id' => $court->id, 'quantity' => 2, 'reserved_quantity' => 0, 'average_cost' => 1]);

    $user = grantUser(['transfer.create', 'stock.view', 'stock.view_global'], ['warehouse_id' => $depart->id]);
    $avant = Transfer::query()->count();

    $reponse = test()->actingAs($user)->postJson('/api/v1/transfers', [
        'from_warehouse_id' => $depart->id,
        'to_warehouse_id' => $arrivee->id,
        'lines' => [
            ['product_id' => $ok->id, 'quantity' => 3],
            ['product_id' => $court->id, 'quantity' => 5],
            ['product_id' => $absent->id, 'quantity' => 1],
        ],
    ]);

    $reponse->assertUnprocessable();
    expect((string) $reponse->json('message'))->toContain('DEPOT DEPART')
        ->toContain('2 article(s)')
        ->toContain('TC COURT : 2 disponible(s), 5 demandé(s)')
        ->toContain('PARABOLE ABSENTE : 0 disponible(s), 1 demandé(s)')
        ->not->toContain('CABLE OK');
    expect($reponse->json('shortages'))->toHaveCount(2)
        ->and(Transfer::query()->count())->toBe($avant)
        ->and((int) Stock::query()->where('warehouse_id', $depart->id)->where('product_id', $ok->id)->value('quantity'))->toBe(10);
});
