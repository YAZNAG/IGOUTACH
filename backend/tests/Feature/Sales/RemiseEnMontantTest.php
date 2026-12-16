<?php

declare(strict_types=1);

use App\Domain\Catalog\Models\Product;
use App\Domain\Customers\Models\Customer;
use App\Domain\Sales\Models\Sale;
use App\Domain\Stock\Models\Stock;
use App\Domain\Warehouses\Models\Warehouse;
use Database\Seeders\MovementTypeSeeder;

/**
 * La remise d'une vente se saisit en dirhams : le pourcentage en découle, le
 * total dû baisse d'autant, et la remise ne part jamais au crédit.
 */
beforeEach(function (): void {
    $this->seed(MovementTypeSeeder::class);
});

function brouillonPourRemise(Warehouse $lieu, Customer $client, Product $produit, int $qte, float $pu): Sale
{
    $vente = Sale::query()->create([
        'reference' => 'VTE-R-'.uniqid(), 'type' => Sale::TYPE_INVOICE, 'status' => Sale::STATUS_DRAFT,
        'customer_id' => $client->id, 'warehouse_id' => $lieu->id, 'subtotal' => $qte * $pu, 'discount_percent' => 0,
        'total' => $qte * $pu, 'paid_amount' => 0, 'payment_status' => 'unpaid',
    ]);
    $vente->lines()->create(['product_id' => $produit->id, 'quantity' => $qte, 'unit_price' => $pu, 'price_type_code' => 'detail', 'line_total' => $qte * $pu]);

    return $vente;
}

it('applique une remise en montant sur un brouillon : pourcentage deduit, total reduit, rien au credit', function (): void {
    $lieu = Warehouse::factory()->create();
    $client = Customer::factory()->create(['warehouse_id' => $lieu->id, 'balance' => 0]);
    $produit = Product::factory()->create(['cost_price' => 100]);
    Stock::query()->create(['warehouse_id' => $lieu->id, 'product_id' => $produit->id, 'quantity' => 10, 'reserved_quantity' => 0, 'average_cost' => 100]);
    $vente = brouillonPourRemise($lieu, $client, $produit, 3, 111); // sous-total 333

    $user = grantUser(['sale.create', 'sale.confirm', 'stock.view_global'], ['warehouse_id' => $lieu->id]);

    // 10 DH de remise : 3,003 % (arrondi 3 %), total exactement 323, pas 323,01.
    test()->actingAs($user)->putJson("/api/v1/sales/{$vente->id}", [
        'customer_id' => $client->id,
        'discount_amount' => 10,
        'lines' => [['product_id' => $produit->id, 'quantity' => 3, 'unit_price' => 111]],
    ])->assertOk();

    $vente->refresh();
    expect((float) $vente->discount_amount)->toBe(10.0)
        ->and((float) $vente->discount_percent)->toBe(3.0)
        ->and((float) $vente->total)->toBe(323.0);

    $fiche = test()->actingAs($user)->getJson("/api/v1/sales/{$vente->id}")->json('data');
    expect((float) $fiche['discount_amount'])->toBe(10.0);

    // Confirmée sans règlement : le crédit du client est le total net, la remise n'y figure pas.
    test()->actingAs($user)->postJson("/api/v1/sales/{$vente->id}/confirm")->assertOk();
    expect((float) $client->refresh()->balance)->toBe(323.0);
});

it('refuse au-dela de 10 % meme saisie en montant, sauf autorisation', function (): void {
    $lieu = Warehouse::factory()->create();
    $client = Customer::factory()->create(['warehouse_id' => $lieu->id]);
    $produit = Product::factory()->create(['cost_price' => 10]);
    Stock::query()->create(['warehouse_id' => $lieu->id, 'product_id' => $produit->id, 'quantity' => 5, 'reserved_quantity' => 0, 'average_cost' => 10]);
    $vente = brouillonPourRemise($lieu, $client, $produit, 1, 100);

    $vendeur = grantUser(['sale.create', 'stock.view_global'], ['warehouse_id' => $lieu->id]);
    test()->actingAs($vendeur)->putJson("/api/v1/sales/{$vente->id}", [
        'discount_amount' => 25,
        'lines' => [['product_id' => $produit->id, 'quantity' => 1, 'unit_price' => 100]],
    ])->assertUnprocessable();

    $chef = grantUser(['sale.create', 'sale.discount_over_limit', 'stock.view_global'], ['warehouse_id' => $lieu->id]);
    test()->actingAs($chef)->putJson("/api/v1/sales/{$vente->id}", [
        'discount_amount' => 25,
        'lines' => [['product_id' => $produit->id, 'quantity' => 1, 'unit_price' => 100]],
    ])->assertOk();
    expect((float) $vente->refresh()->total)->toBe(75.0)->and((float) $vente->discount_percent)->toBe(25.0);
});

it('garde la remise en pourcentage a la creation et la convertit en montant', function (): void {
    $lieu = Warehouse::factory()->create();
    $client = Customer::factory()->create(['warehouse_id' => $lieu->id]);
    $produit = Product::factory()->create(['cost_price' => 10, 'sale_price' => 200]);
    Stock::query()->create(['warehouse_id' => $lieu->id, 'product_id' => $produit->id, 'quantity' => 5, 'reserved_quantity' => 0, 'average_cost' => 10]);
    $user = grantUser(['sale.create', 'stock.view_global'], ['warehouse_id' => $lieu->id]);

    $id = test()->actingAs($user)->postJson('/api/v1/sales', [
        'type' => 'invoice', 'customer_id' => $client->id, 'warehouse_id' => $lieu->id, 'discount_percent' => 5,
        'lines' => [['product_id' => $produit->id, 'quantity' => 2, 'unit_price' => 200]],
    ])->assertCreated()->json('data.id');

    $vente = Sale::query()->findOrFail($id);
    expect((float) $vente->discount_amount)->toBe(20.0)->and((float) $vente->total)->toBe(380.0);
});
