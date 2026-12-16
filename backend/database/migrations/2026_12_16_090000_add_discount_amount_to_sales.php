<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * La remise d'une vente se saisit en montant.
 *
 * Au comptoir on arrondit en dirhams (« je vous fais 20 DH »), pas en
 * pourcentage ; et un pourcentage arrondi à deux décimales ne retombe pas
 * toujours sur le montant voulu. Le montant devient la donnée de référence,
 * le pourcentage reste calculé pour l'affichage et le plafond de remise.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('sales', function (Blueprint $table): void {
            $table->decimal('discount_amount', 12, 2)->default(0)->after('discount_percent');
        });

        // L'existant : le montant se déduit du pourcentage déjà enregistré.
        DB::statement('UPDATE sales SET discount_amount = ROUND(subtotal * discount_percent / 100, 2) WHERE discount_percent > 0');
    }

    public function down(): void
    {
        Schema::table('sales', function (Blueprint $table): void {
            $table->dropColumn('discount_amount');
        });
    }
};
