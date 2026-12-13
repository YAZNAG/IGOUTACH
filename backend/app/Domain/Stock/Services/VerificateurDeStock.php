<?php

declare(strict_types=1);

namespace App\Domain\Stock\Services;

use App\Domain\Stock\Exceptions\ManquesDeStockException;
use Illuminate\Support\Facades\DB;

/**
 * Compare ce qu'une opération demande à ce qu'un lieu détient, article par
 * article, et nomme tous les manques dans une seule erreur.
 *
 * Lecture directe des tables, hors Eloquent et hors portée de lieu : la
 * vérification se fait au début d'une transaction et ne doit rien
 * déclencher d'autre.
 */
final class VerificateurDeStock
{
    /**
     * @param  array<int, int>  $demandes  quantité demandée par identifiant d'article
     *
     * @throws ManquesDeStockException dès qu'un article manque
     */
    public function verifier(int $warehouseId, array $demandes): void
    {
        $demandes = array_filter($demandes, static fn (int $q): bool => $q > 0);
        if ($demandes === []) {
            return;
        }

        $disponibles = DB::table('stocks')
            ->where('warehouse_id', $warehouseId)
            ->whereIn('product_id', array_keys($demandes))
            ->pluck('quantity', 'product_id');

        $manques = [];
        foreach ($demandes as $productId => $quantite) {
            $dispo = (int) ($disponibles[$productId] ?? 0);
            if ($dispo < $quantite) {
                $manques[(int) $productId] = ['product_id' => (int) $productId, 'available' => $dispo, 'requested' => (int) $quantite];
            }
        }
        if ($manques === []) {
            return;
        }

        $articles = DB::table('products')->whereIn('id', array_keys($manques))->get(['id', 'sku', 'name'])->keyBy('id');
        $lieu = (string) (DB::table('warehouses')->where('id', $warehouseId)->value('name') ?? 'ce lieu');

        throw new ManquesDeStockException($lieu, array_values(array_map(static function (array $m) use ($articles): array {
            $a = $articles[$m['product_id']] ?? null;

            return $m + ['sku' => (string) ($a->sku ?? ''), 'name' => (string) ($a->name ?? '')];
        }, $manques)));
    }

    /**
     * Les quantités d'un même article réparties sur plusieurs lignes sont
     * additionnées avant la comparaison.
     *
     * @param  iterable<object>  $lignes  objets portant product_id et la quantité
     * @return array<int, int>
     */
    public static function additionner(iterable $lignes, string $champQuantite = 'quantity'): array
    {
        $demandes = [];
        foreach ($lignes as $ligne) {
            $id = (int) $ligne->product_id;
            $demandes[$id] = ($demandes[$id] ?? 0) + (int) $ligne->{$champQuantite};
        }

        return $demandes;
    }
}
