<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1;

use App\Exports\ArrayExport;
use App\Http\Controllers\Controller;
use App\Support\Export\HtmlTable;
use Barryvdh\DomPDF\Facade\Pdf;
use Illuminate\Http\Request;
use Maatwebsite\Excel\Facades\Excel;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\Response;

/**
 * Export générique d'un tableau affiché à l'écran, en Excel ou en PDF.
 *
 * L'écran envoie ce qu'il montre (titre, en-têtes, lignes) : le fichier est
 * donc exactement le tableau que l'utilisateur a sous les yeux, filtres et
 * tri compris. Rien n'est relu en base, et rien de plus que ce que
 * l'utilisateur voyait déjà ne peut sortir par ici.
 */
final class TableExportController extends Controller
{
    private const MAX_LIGNES = 5000;

    public function __invoke(Request $request): BinaryFileResponse|Response
    {
        /** @var array{title: string, headings: list<string>, rows: list<list<string|int|float|null>>, format: string, landscape?: bool|null} $data */
        $data = $request->validate([
            'title' => ['required', 'string', 'max:150'],
            'headings' => ['required', 'array', 'min:1', 'max:40'],
            'headings.*' => ['nullable', 'string', 'max:120'],
            'rows' => ['present', 'array', 'max:'.self::MAX_LIGNES],
            'rows.*' => ['array', 'max:40'],
            'rows.*.*' => ['nullable', 'max:500'],
            'format' => ['required', 'in:xlsx,pdf'],
            'landscape' => ['nullable', 'boolean'],
        ]);

        $entetes = array_map(static fn ($h): string => (string) ($h ?? ''), $data['headings']);
        $largeur = count($entetes);

        // Chaque ligne est ramenée à la largeur des en-têtes : une cellule en
        // trop ou en moins décalerait toute la colonne dans le fichier.
        $rangs = array_map(static function (array $ligne) use ($largeur): array {
            $ligne = array_map(static fn ($v): string => is_bool($v) ? ($v ? 'Oui' : 'Non') : trim((string) ($v ?? '')), array_values($ligne));

            return array_slice(array_pad($ligne, $largeur, ''), 0, $largeur);
        }, $data['rows']);

        $nom = 'IGOUTECH_'.$this->nomDeFichier($data['title']).'_'.now()->format('Y-m-d');

        if ($data['format'] === 'pdf') {
            $paysage = $data['landscape'] ?? ($largeur > 5);

            return Pdf::loadHtml(HtmlTable::render($data['title'], $entetes, $rangs))
                ->setPaper('a4', $paysage ? 'landscape' : 'portrait')
                ->download($nom.'.pdf');
        }

        return Excel::download(new ArrayExport($entetes, $rangs), $nom.'.xlsx');
    }

    /** Un titre d'écran devient un nom de fichier sûr : lettres, chiffres, tirets. */
    private function nomDeFichier(string $titre): string
    {
        $ascii = \Illuminate\Support\Str::ascii($titre);
        $propre = trim((string) preg_replace('/[^A-Za-z0-9]+/', '-', $ascii), '-');

        return $propre !== '' ? mb_substr($propre, 0, 60) : 'tableau';
    }
}
