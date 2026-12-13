<?php

declare(strict_types=1);

namespace App\Domain\Stock\Exceptions;

use RuntimeException;

/**
 * Plusieurs articles manquent dans un lieu pour une même opération (vente,
 * transfert) : on les nomme tous d'un coup, plutôt que de refuser ligne
 * après ligne.
 *
 * L'utilisateur corrigeait une quantité, revalidait, tombait sur la
 * suivante, et ainsi de suite ; avec la liste complète il règle tout en une
 * fois.
 */
final class ManquesDeStockException extends RuntimeException
{
    /**
     * @param  list<array{product_id: int, sku: string, name: string, available: int, requested: int}>  $manques
     */
    public function __construct(
        public readonly string $lieu,
        public readonly array $manques,
    ) {
        $lignes = array_map(
            static fn (array $m): string => sprintf('• %s : %d disponible(s), %d demandé(s)', $m['name'] !== '' ? $m['name'] : $m['sku'], $m['available'], $m['requested']),
            $manques,
        );

        parent::__construct(sprintf(
            "Stock insuffisant dans %s pour %d article(s) :\n%s",
            $lieu,
            count($manques),
            implode("\n", $lignes),
        ));
    }
}
