<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Support\Images\CompresseurImage;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Throwable;

/**
 * Rattrape les images déjà déposées : celles qui sont lourdes ou trop
 * grandes sont recompressées en WebP et le chemin en base suit.
 *
 * Sans --executer, la commande se contente de dire ce qu'elle ferait.
 */
final class CompresserImages extends Command
{
    protected $signature = 'images:compresser {--executer : écrit réellement les fichiers et la base}';

    protected $description = 'Recompresse les images existantes (articles, chèques, justificatifs) trop lourdes ou trop grandes';

    /** @var list<array{table: string, colonne: string}> */
    private const SOURCES = [
        ['table' => 'product_images', 'colonne' => 'path'],
        ['table' => 'cheques', 'colonne' => 'image_path'],
        ['table' => 'expenses', 'colonne' => 'receipt_path'],
        ['table' => 'payments', 'colonne' => 'receipt_path'],
        ['table' => 'cash_remittances', 'colonne' => 'proof_path'],
    ];

    public function handle(CompresseurImage $compresseur): int
    {
        // Une photo de 20 Mpx décodée pèse 80 Mo en mémoire : la limite de la
        // ligne de commande (128 Mo) ne suffit pas toujours.
        ini_set('memory_limit', '768M');

        $executer = (bool) $this->option('executer');
        $disque = Storage::disk('public');
        $vus = 0;
        $retouches = 0;
        $avant = 0;
        $apres = 0;
        $echecs = 0;

        foreach (self::SOURCES as $source) {
            if (! DB::getSchemaBuilder()->hasTable($source['table']) || ! DB::getSchemaBuilder()->hasColumn($source['table'], $source['colonne'])) {
                continue;
            }

            $lignes = DB::table($source['table'])->whereNotNull($source['colonne'])->where($source['colonne'], '!=', '')->get(['id', $source['colonne']]);

            foreach ($lignes as $ligne) {
                $chemin = (string) $ligne->{$source['colonne']};
                if (! $disque->exists($chemin)) {
                    continue;
                }
                $vus++;
                $octets = (string) $disque->get($chemin);
                if (! $compresseur->meriteCompression($octets)) {
                    continue;
                }

                try {
                    $resultat = $compresseur->compresser($octets);
                } catch (Throwable $e) {
                    $echecs++;
                    $this->warn("  {$source['table']}#{$ligne->id} {$chemin} : {$e->getMessage()}");
                    continue;
                }

                // Pas de gain : on laisse l'original tranquille.
                if (strlen($resultat['octets']) >= strlen($octets) * 0.9) {
                    continue;
                }

                $retouches++;
                $avant += strlen($octets);
                $apres += strlen($resultat['octets']);

                $nouveau = preg_replace('/\.[a-z0-9]+$/i', '', $chemin).'.'.$resultat['extension'];
                $this->line(sprintf('  %s#%d %s : %s → %s (%d×%d)%s', $source['table'], $ligne->id, $chemin,
                    $this->poids(strlen($octets)), $this->poids(strlen($resultat['octets'])), $resultat['largeur'], $resultat['hauteur'],
                    $executer ? '' : ' [aperçu]'));

                if (! $executer) {
                    continue;
                }

                $disque->put($nouveau, $resultat['octets']);
                DB::table($source['table'])->where('id', $ligne->id)->update([$source['colonne'] => $nouveau]);
                if ($nouveau !== $chemin) {
                    $disque->delete($chemin);
                }
            }
        }

        $this->info(sprintf('%d image(s) vue(s), %d à retoucher, %d échec(s) — %s → %s%s',
            $vus, $retouches, $echecs, $this->poids($avant), $this->poids($apres), $executer ? ' (écrit)' : ' (aperçu : relancer avec --executer)'));

        return self::SUCCESS;
    }

    private function poids(int $octets): string
    {
        return $octets >= 1048576 ? round($octets / 1048576, 1).' Mo' : round($octets / 1024).' Ko';
    }
}
