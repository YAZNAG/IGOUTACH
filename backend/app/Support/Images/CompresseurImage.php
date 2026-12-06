<?php

declare(strict_types=1);

namespace App\Support\Images;

use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use RuntimeException;

/**
 * Réduit une image avant de la garder : côté limité, recompression WebP.
 *
 * Une photo de téléphone pèse 3 à 12 Mo pour 4 000 pixels de large ; à
 * l'écran elle n'en montre jamais plus de 1 600. La garder telle quelle
 * remplit le disque et ralentit chaque liste qui l'affiche. Ici, tout ce
 * qu'on dépose passe par le même entonnoir : on accepte n'importe quelle
 * taille, c'est le serveur qui ramène l'image à une taille raisonnable.
 */
final class CompresseurImage
{
    /** Plus grand côté conservé, en pixels. */
    public const COTE_MAX = 1600;

    /** Qualité WebP : indiscernable de l'original à l'écran, 5 à 10 fois plus léger qu'un PNG. */
    public const QUALITE = 82;

    /** En dessous de ce poids ET de cette taille, on ne touche à rien. */
    public const POIDS_SANS_RETOUCHE = 250 * 1024;

    /**
     * Compresse des octets d'image.
     *
     * @return array{octets: string, extension: string, largeur: int, hauteur: int}
     *
     * @throws RuntimeException si les octets ne sont pas une image lisible
     */
    public function compresser(string $octets): array
    {
        // Une photo de 20 Mpx décodée occupe 80 Mo : la limite par défaut ne
        // suffit pas toujours, et l'échec serait silencieux pour l'utilisateur.
        if (strlen($octets) > 1024 * 1024) {
            @ini_set('memory_limit', '768M');
        }

        $image = @imagecreatefromstring($octets);
        if ($image === false) {
            throw new RuntimeException('Ce fichier n’est pas une image lisible (JPG, PNG, WebP, GIF, BMP ou AVIF).');
        }

        $image = $this->redresser($image, $octets);

        $largeur = imagesx($image);
        $hauteur = imagesy($image);
        $plusGrand = max($largeur, $hauteur);

        if ($plusGrand > self::COTE_MAX) {
            $ratio = self::COTE_MAX / $plusGrand;
            $nl = max(1, (int) round($largeur * $ratio));
            $nh = max(1, (int) round($hauteur * $ratio));
            $reduite = imagecreatetruecolor($nl, $nh);
            // La transparence d'un PNG survit au redimensionnement.
            imagealphablending($reduite, false);
            imagesavealpha($reduite, true);
            imagecopyresampled($reduite, $image, 0, 0, 0, 0, $nl, $nh, $largeur, $hauteur);
            imagedestroy($image);
            $image = $reduite;
            $largeur = $nl;
            $hauteur = $nh;
        } else {
            imagealphablending($image, false);
            imagesavealpha($image, true);
        }

        ob_start();
        imagewebp($image, null, self::QUALITE);
        $sortie = (string) ob_get_clean();
        imagedestroy($image);

        if ($sortie === '') {
            throw new RuntimeException('La compression de l’image a échoué.');
        }

        return ['octets' => $sortie, 'extension' => 'webp', 'largeur' => $largeur, 'hauteur' => $hauteur];
    }

    /**
     * Enregistre un fichier déposé, compressé, et renvoie son chemin sur le disque.
     */
    public function stocker(UploadedFile $fichier, string $dossier, string $disque = 'public'): string
    {
        $resultat = $this->compresser((string) file_get_contents($fichier->getRealPath()));
        $chemin = trim($dossier, '/').'/'.Str::lower(Str::random(40)).'.'.$resultat['extension'];
        Storage::disk($disque)->put($chemin, $resultat['octets']);

        return $chemin;
    }

    /**
     * Faut-il retoucher ce fichier ? Léger et petit : non. Lourd ou trop
     * grand : oui. Sert au rattrapage de l'existant.
     */
    public function meriteCompression(string $octets): bool
    {
        if (strlen($octets) > self::POIDS_SANS_RETOUCHE) {
            return true;
        }
        $dim = @getimagesizefromstring($octets);

        return $dim !== false && max((int) $dim[0], (int) $dim[1]) > self::COTE_MAX;
    }

    /**
     * Remet la photo dans le bon sens d'après l'orientation EXIF, quand
     * l'extension exif est là. Sans elle, l'image reste telle quelle.
     *
     * @param  \GdImage  $image
     * @return \GdImage
     */
    private function redresser(\GdImage $image, string $octets): \GdImage
    {
        if (! function_exists('exif_read_data')) {
            return $image;
        }
        $exif = @exif_read_data('data://image/jpeg;base64,'.base64_encode($octets));
        $orientation = is_array($exif) ? (int) ($exif['Orientation'] ?? 1) : 1;
        $angle = match ($orientation) {
            3 => 180,
            6 => -90,
            8 => 90,
            default => 0,
        };
        if ($angle === 0) {
            return $image;
        }
        $tournee = imagerotate($image, $angle, 0);
        if ($tournee === false) {
            return $image;
        }
        imagedestroy($image);

        return $tournee;
    }
}
