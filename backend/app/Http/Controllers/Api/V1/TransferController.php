<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1;

use App\Domain\Catalog\Models\Product;
use App\Domain\Pricing\Services\ProductCostResolver;
use App\Domain\Stock\Actions\CreateTransferAction;
use App\Domain\Stock\Actions\ReceiveTransferAction;
use App\Domain\Stock\DTOs\TransferData;
use App\Domain\Stock\DTOs\TransferLineData;
use App\Domain\Stock\Exceptions\InsufficientStockException;
use App\Domain\Stock\Exceptions\ManquesDeStockException;
use App\Domain\Stock\Exceptions\InvalidTransferException;
use App\Domain\Stock\Models\Transfer;
use App\Domain\Warehouses\Models\Warehouse;
use App\Domain\Stock\Models\TransferStatus;
use App\Http\Controllers\Controller;
use App\Models\User;
use Barryvdh\DomPDF\Facade\Pdf;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use App\Rules\WarehouseAccessible;
use Illuminate\Support\Facades\DB;
use App\Support\Scopes\WarehouseScope;

/**
 * Transferts inter-lieux : liste (avec alerte transit > 3 jours),
 * création (envoi) et réception avec saisie des écarts.
 */
final class TransferController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $transfers = Transfer::query()
            // Les articles sont charges avec la liste : sans eux, la colonne
            // « Articles » declencherait une requete par ligne affichee.
            ->with([
                'fromWarehouse:id,code',
                'toWarehouse:id,code',
                'status:id,code,name',
                'lines:id,transfer_id,product_id,quantity_sent,quantity_received',
                'lines.product:id,sku,name',
                'requestedBy:id,name',
            ])
            ->withCount('lines')
            // Filtre par statut : c'est ce qui permet d'isoler les demandes en
            // attente, sur le tableau de bord comme sur la page des transferts.
            ->when($request->string('status')->isNotEmpty(), fn ($q) => $q->whereHas(
                'status',
                fn ($s) => $s->where('code', $request->string('status')->value()),
            ))
            // On cherche un transfert par sa reference, par un de ses deux
            // lieux, ou par un article qu'il contient : c'est souvent
            // l'article qu'on a en tete, pas le numero du bon.
            ->when($request->string('search')->isNotEmpty(), function ($q) use ($request) {
                $terme = '%'.$request->string('search')->value().'%';
                $q->where(function ($sub) use ($terme) {
                    $sub->where('reference', 'like', $terme)
                        ->orWhereHas('fromWarehouse', fn ($w) => $w->where('code', 'like', $terme)->orWhere('name', 'like', $terme))
                        ->orWhereHas('toWarehouse', fn ($w) => $w->where('code', 'like', $terme)->orWhere('name', 'like', $terme))
                        ->orWhereHas('lines.product', fn ($p) => $p->where('name', 'like', $terme)->orWhere('sku', 'like', $terme));
                });
            })
            ->when($request->integer('warehouse_id') > 0, function ($q) use ($request) {
                $id = $request->integer('warehouse_id');
                $q->where(fn ($sub) => $sub->where('from_warehouse_id', $id)->orWhere('to_warehouse_id', $id));
            })
            // Le sens du mouvement : « ce qui part de DCHIERA » n'est pas « ce
            // qui arrive a DCHIERA ». Les deux ensemble repondent a « ce que
            // DCHIERA a envoye a VEH / H-1 », la question qu'on pose vraiment.
            ->when($request->integer('from_warehouse_id') > 0, fn ($q) => $q->where('from_warehouse_id', $request->integer('from_warehouse_id')))
            ->when($request->integer('to_warehouse_id') > 0, fn ($q) => $q->where('to_warehouse_id', $request->integer('to_warehouse_id')))
            // La periode porte sur la creation du bon : c'est la date qu'il
            // affiche et celle dont on se souvient.
            ->when($request->string('date_from')->isNotEmpty(), fn ($q) => $q->whereDate('created_at', '>=', $request->string('date_from')->value()))
            ->when($request->string('date_to')->isNotEmpty(), fn ($q) => $q->whereDate('created_at', '<=', $request->string('date_to')->value()))
            // Cloisonnement : sans vue multi-lieux, on ne voit que les
            // transferts qui partent de son lieu ou qui lui sont destines.
            // Le modele ne porte pas de scope global : un transfert a deux
            // lieux, un filtre sur une seule colonne serait faux.
            ->when(
                ! ($request->user()?->can(WarehouseScope::DEFAULT_GLOBAL_PERMISSION) ?? false),
                function ($q) use ($request) {
                    $sien = $request->user()?->getAttribute('warehouse_id');
                    $q->where(fn ($sub) => $sub->where('from_warehouse_id', $sien)
                        ->orWhere('to_warehouse_id', $sien));
                },
            )
            ->orderByDesc('id')
            ->paginate(20);

        $transfers->through(function (Transfer $t) use ($request): array {
            $inTransitDays = $t->status?->code === TransferStatus::IN_TRANSIT && $t->sent_at !== null
                ? (int) $t->sent_at->diffInDays(now())
                : null;

            return [
                'id' => $t->id,
                'reference' => $t->reference,
                'from' => $t->fromWarehouse?->code,
                'to' => $t->toWarehouse?->code,
                'status' => $t->status?->code,
                'status_name' => $t->status?->name,
                'lines_count' => $t->lines_count,
                // Les articles du transfert, pour que la liste dise ce qui
                // bouge et pas seulement combien de lignes.
                'products' => $t->lines->map(fn ($l): array => [
                    // L'identifiant permet d'accorder une demande ligne par
                    // ligne depuis la liste, quantites ajustees comprises.
                    'product_id' => $l->product_id,
                    'sku' => $l->product?->sku,
                    'name' => $l->product?->name,
                    'quantity' => (int) $l->quantity_sent,
                    // Une reception avec ecart doit se voir des la liste :
                    // c'est le cas qui demande une action.
                    'quantity_received' => $l->quantity_received !== null
                        ? (int) $l->quantity_received
                        : null,
                ])->values()->all(),
                'created_at' => $t->created_at?->format('Y-m-d H:i'),
                'sent_at' => $t->sent_at?->format('Y-m-d H:i'),
                'received_at' => $t->received_at?->format('Y-m-d H:i'),
                'days_in_transit' => $inTransitDays,
                'is_late' => $inTransitDays !== null && $inTransitDays > 3,
                // Ce qu'il faut pour traiter une demande depuis la liste,
                // sans ouvrir la fiche : qui la fait, quand, et pourquoi.
                'requested_by' => $t->requestedBy?->name,
                'requested_at' => $t->requested_at?->format('Y-m-d H:i'),
                'note' => $t->note,
                // Calcule ici plutot que devine a l'ecran : la regle (direction,
                // ou responsable du lieu qui fournit) ne doit vivre qu'a un
                // seul endroit.
                'can_arbitrate' => $t->status?->code === TransferStatus::REQUESTED
                    && ($request->user()?->can('transfer.approve') ?? false)
                    && $this->peutArbitrer($request, $t),
                // Un brouillon se modifie et s'envoie depuis la liste.
                'can_edit' => $this->peutModifierBrouillon($request, $t)
                    && ($request->user()?->can('transfer.create') ?? false),
            ];
        });

        return response()->json([
            'data' => $transfers->items(),
            'meta' => [
                'current_page' => $transfers->currentPage(),
                'last_page' => $transfers->lastPage(),
                'per_page' => $transfers->perPage(),
                'total' => $transfers->total(),
            ],
        ]);
    }

    public function store(Request $request, CreateTransferAction $action, ProductCostResolver $cost): JsonResponse
    {
        /** @var array{from_warehouse_id: int, to_warehouse_id: int, note?: string|null, draft?: bool, lines: list<array{product_id: int, quantity: int}>} $data */
        $data = $request->validate([
            'from_warehouse_id' => ['required', 'integer', 'exists:warehouses,id'],
            'to_warehouse_id' => ['required', 'integer', 'exists:warehouses,id', 'different:from_warehouse_id'],
            'note' => ['nullable', 'string', 'max:255'],
            // Brouillon : le bon est garde, modifiable, sans toucher au stock.
            'draft' => ['sometimes', 'boolean'],
            'lines' => ['required', 'array', 'min:1'],
            'lines.*.product_id' => ['required', 'integer', 'exists:products,id'],
            'lines.*.quantity' => ['required', 'integer', 'min:1'],
        ]);

        if (($data['draft'] ?? false) === true) {
            $brouillon = $this->enregistrerBrouillon(null, $data, $request->user()?->id);

            return response()->json([
                'data' => ['id' => $brouillon->id, 'reference' => $brouillon->reference, 'status' => TransferStatus::DRAFT],
            ], 201);
        }

        // Le CMUP du produit voyage avec la marchandise.
        $lines = array_map(function (array $line) use ($cost): TransferLineData {
            /** @var Product $product */
            $product = Product::query()->findOrFail($line['product_id']);

            return new TransferLineData(
                productId: $line['product_id'],
                quantity: $line['quantity'],
                unitCost: $cost->purchaseCost($product),
            );
        }, $data['lines']);

        try {
            $transfer = $action->execute(new TransferData(
                fromWarehouseId: $data['from_warehouse_id'],
                toWarehouseId: $data['to_warehouse_id'],
                lines: $lines,
                userId: $request->user()?->id,
                note: $data['note'] ?? null,
            ));
        } catch (InvalidTransferException|InsufficientStockException|ManquesDeStockException $e) {
            return response()->json(array_filter([
                'message' => $e->getMessage(),
                // Les manques, article par article : l'écran peut les lister.
                'shortages' => $e instanceof ManquesDeStockException ? $e->manques : null,
            ], static fn ($v) => $v !== null), 422);
        }

        return response()->json(['data' => ['id' => $transfer->id, 'reference' => $transfer->reference]], 201);
    }

    /**
     * Demande de transfert vers son propre lieu.
     *
     * Aucune marchandise ne bouge : la demande attend un accord. Sans cela,
     * le stock du lieu source diminuerait sur simple demande.
     */
    /**
     * Cree ou remplace un brouillon : en-tete et lignes, sans mouvement.
     *
     * @param  array{from_warehouse_id: int, to_warehouse_id: int, note?: string|null, lines: list<array{product_id: int, quantity: int}>}  $data
     */
    private function enregistrerBrouillon(?Transfer $existant, array $data, ?int $userId): Transfer
    {
        $statut = TransferStatus::query()->where('code', TransferStatus::DRAFT)->firstOrFail();

        return DB::transaction(function () use ($existant, $data, $userId, $statut): Transfer {
            $brouillon = $existant ?? Transfer::withoutGlobalScopes()->create([
                // Reference provisoire : le numero TRN n'est attribue qu'a l'envoi.
                'reference' => 'BRT-'.now()->format('ymdHis'),
                'transfer_status_id' => $statut->id,
                'created_by' => $userId,
                'from_warehouse_id' => $data['from_warehouse_id'],
                'to_warehouse_id' => $data['to_warehouse_id'],
            ]);

            $brouillon->update([
                'from_warehouse_id' => $data['from_warehouse_id'],
                'to_warehouse_id' => $data['to_warehouse_id'],
                'note' => $data['note'] ?? null,
            ]);

            $brouillon->lines()->delete();

            foreach ($data['lines'] as $ligne) {
                $brouillon->lines()->create([
                    'product_id' => $ligne['product_id'],
                    'quantity_sent' => $ligne['quantity'],
                    'quantity_received' => null,
                    'unit_cost' => 0,
                ]);
            }

            return $brouillon->refresh();
        });
    }

    /**
     * Qui peut modifier, envoyer ou supprimer un brouillon : son auteur, ou
     * la direction.
     */
    private function peutModifierBrouillon(Request $request, Transfer $transfer): bool
    {
        $user = $request->user();

        return $user !== null
            && $transfer->status?->code === TransferStatus::DRAFT
            && ($user->can(WarehouseScope::DEFAULT_GLOBAL_PERMISSION) || (int) $transfer->created_by === (int) $user->id);
    }

    /**
     * Modifie un brouillon (en-tete et lignes). PUT /transfers/{transfer}
     */
    public function update(Request $request, Transfer $transfer): JsonResponse
    {
        if (! $this->peutModifierBrouillon($request, $transfer)) {
            return response()->json(['message' => 'Seul un brouillon se modifie, par son auteur ou la direction.'], 422);
        }

        /** @var array{from_warehouse_id: int, to_warehouse_id: int, note?: string|null, lines: list<array{product_id: int, quantity: int}>} $data */
        $data = $request->validate([
            'from_warehouse_id' => ['required', 'integer', 'exists:warehouses,id'],
            'to_warehouse_id' => ['required', 'integer', 'exists:warehouses,id', 'different:from_warehouse_id'],
            'note' => ['nullable', 'string', 'max:255'],
            'lines' => ['required', 'array', 'min:1'],
            'lines.*.product_id' => ['required', 'integer', 'exists:products,id'],
            'lines.*.quantity' => ['required', 'integer', 'min:1'],
        ]);

        $this->enregistrerBrouillon($transfer, $data, $request->user()?->id);

        return $this->show($request, $transfer->refresh());
    }

    /**
     * Envoie un brouillon : le stock quitte la source, le bon recoit son
     * numero TRN et passe en transit. POST /transfers/{transfer}/send
     */
    public function send(Request $request, Transfer $transfer, CreateTransferAction $action, ProductCostResolver $cost): JsonResponse
    {
        if (! $this->peutModifierBrouillon($request, $transfer)) {
            return response()->json(['message' => 'Seul un brouillon peut être envoyé, par son auteur ou la direction.'], 422);
        }

        $lignes = $transfer->lines()->with('product')->get()
            ->filter(fn ($l): bool => (int) $l->quantity_sent > 0)
            ->map(fn ($l): TransferLineData => new TransferLineData(
                productId: (int) $l->product_id,
                quantity: (int) $l->quantity_sent,
                unitCost: $cost->purchaseCost($l->product),
            ))
            ->values()
            ->all();

        if ($lignes === []) {
            return response()->json(['message' => 'Le brouillon ne contient aucune ligne.'], 422);
        }

        try {
            $reel = $action->execute(new TransferData(
                fromWarehouseId: (int) $transfer->from_warehouse_id,
                toWarehouseId: (int) $transfer->to_warehouse_id,
                lines: $lignes,
                userId: $request->user()?->id,
                note: $transfer->note,
            ));
        } catch (InvalidTransferException|InsufficientStockException|ManquesDeStockException $e) {
            return response()->json(array_filter([
                'message' => $e->getMessage(),
                // Les manques, article par article : l'écran peut les lister.
                'shortages' => $e instanceof ManquesDeStockException ? $e->manques : null,
            ], static fn ($v) => $v !== null), 422);
        }

        // Le brouillon cede la place au transfert reel, seul porteur des
        // mouvements de stock : meme principe que l'accord d'une demande.
        $reel->update(['created_by' => $transfer->created_by ?? $request->user()?->id]);
        $transfer->lines()->delete();
        $transfer->delete();

        return response()->json(['data' => ['id' => $reel->id, 'reference' => $reel->reference, 'status' => TransferStatus::IN_TRANSIT]]);
    }

    /**
     * Supprime un brouillon. DELETE /transfers/{transfer}
     */
    public function destroy(Request $request, Transfer $transfer): JsonResponse
    {
        if (! $this->peutModifierBrouillon($request, $transfer)) {
            return response()->json(['message' => 'Seul un brouillon se supprime, par son auteur ou la direction.'], 422);
        }

        $transfer->lines()->delete();
        $transfer->delete();

        return response()->json(['message' => 'Brouillon supprimé.']);
    }

    /**
     * Lieux auxquels on peut demander de la marchandise.
     *
     * GET /transfer-requests/sources
     *
     * La liste generale des lieux est cloisonnee : un responsable n'y voit que
     * le sien. C'est juste pour tout ce qu'il administre, mais une demande de
     * reapprovisionnement se fait par definition AUPRES D'UN AUTRE lieu — le
     * formulaire ne proposait donc aucune source, et la demande etait
     * impossible. On expose ici le strict necessaire pour choisir : code et
     * nom, sans stock ni valeur.
     */
    public function requestSources(Request $request): JsonResponse
    {
        $monLieu = (int) ($request->user()?->getAttribute('warehouse_id') ?? 0);

        $lieux = Warehouse::withoutGlobalScopes()
            ->where('is_active', true)
            ->when($monLieu > 0, fn ($q) => $q->where('id', '!=', $monLieu))
            ->orderBy('code')
            ->get(['id', 'code', 'name']);

        return response()->json([
            'data' => $lieux->map(fn (Warehouse $w): array => [
                'id' => $w->id,
                'code' => $w->code,
                'name' => $w->name,
            ])->values()->all(),
            // Le lieu du demandeur, pour que l'ecran n'ait pas a le deviner :
            // c'est lui qui recoit, et le serveur n'acceptera pas d'autre
            // destination de la part d'un responsable.
            'meta' => [
                'destination_id' => $monLieu > 0 ? $monLieu : null,
                // Nomme, pour que l'ecran dise « Pour VEH / H-1 » plutot qu'un
                // anonyme « votre lieu » : le responsable doit voir ou arrivera
                // la marchandise.
                'destination' => $monLieu > 0
                    ? Warehouse::withoutGlobalScopes()->whereKey($monLieu)->first(['id', 'code', 'name'])?->only(['id', 'code', 'name'])
                    : null,
            ],
        ]);
    }

    public function request(Request $request): JsonResponse
    {
        $data = $request->validate([
            'from_warehouse_id' => ['required', 'integer', 'exists:warehouses,id'],
            'to_warehouse_id' => ['required', 'integer', 'exists:warehouses,id', 'different:from_warehouse_id', new WarehouseAccessible],
            'note' => ['nullable', 'string', 'max:255'],
            'lines' => ['required', 'array', 'min:1'],
            'lines.*.product_id' => ['required', 'integer', 'exists:products,id'],
            'lines.*.quantity' => ['required', 'integer', 'min:1'],
        ]);

        $statut = TransferStatus::query()->where('code', TransferStatus::REQUESTED)->firstOrFail();

        $transfer = DB::transaction(function () use ($data, $request, $statut): Transfer {
            $transfer = Transfer::withoutGlobalScopes()->create([
                'reference' => 'DT-'.now()->format('ymdHis'),
                'from_warehouse_id' => $data['from_warehouse_id'],
                'to_warehouse_id' => $data['to_warehouse_id'],
                'transfer_status_id' => $statut->id,
                'created_by' => $request->user()?->id,
                'requested_by' => $request->user()?->id,
                'requested_at' => now(),
                'note' => $data['note'] ?? null,
            ]);

            foreach ($data['lines'] as $ligne) {
                $transfer->lines()->create([
                    'product_id' => $ligne['product_id'],
                    'quantity_sent' => $ligne['quantity'],
                    'quantity_received' => 0,
                    'unit_cost' => 0,
                ]);
            }

            return $transfer;
        });

        return response()->json([
            'data' => ['id' => $transfer->id, 'reference' => $transfer->reference, 'status' => TransferStatus::REQUESTED],
        ], 201);
    }

    /**
     * Qui peut accorder ou refuser une demande.
     *
     * La direction (vue multi-lieux) arbitre partout. A defaut, c'est le
     * responsable du lieu SOURCE : c'est son stock qui part, la decision lui
     * revient. Le demandeur ne peut pas s'auto-servir.
     */
    private function peutArbitrer(Request $request, Transfer $transfer): bool
    {
        $user = $request->user();

        if ($user === null) {
            return false;
        }

        if ($user->can(WarehouseScope::DEFAULT_GLOBAL_PERMISSION)) {
            return true;
        }

        return (int) $user->getAttribute('warehouse_id') === (int) $transfer->from_warehouse_id;
    }

    /**
     * Accord de la direction : la demande devient un transfert réel et le
     * stock quitte enfin le lieu source.
     */
    public function approve(Request $request, Transfer $transfer, CreateTransferAction $action, ProductCostResolver $cost): JsonResponse
    {
        // Quantites ajustables a l'acceptation : celui qui donne sait ce qu'il
        // peut reellement ceder, et n'a pas a refuser la demande entiere pour
        // en corriger une ligne.
        $data = $request->validate([
            'lines' => ['sometimes', 'array'],
            'lines.*.product_id' => ['required_with:lines', 'integer', 'exists:products,id'],
            'lines.*.quantity' => ['required_with:lines', 'integer', 'min:0'],
        ]);

        $verrou = Transfer::withoutGlobalScopes()->lockForUpdate()->find($transfer->id);

        if ($verrou === null || $verrou->status?->code !== TransferStatus::REQUESTED) {
            return response()->json(['message' => 'Seule une demande en attente peut être approuvée.'], 422);
        }

        if (! $this->peutArbitrer($request, $verrou)) {
            return response()->json([
                'message' => 'Seul le responsable du lieu qui fournit, ou la direction, peut traiter cette demande.',
            ], 403);
        }

        $ajustees = [];

        foreach ($data['lines'] ?? [] as $ligne) {
            $ajustees[(int) $ligne['product_id']] = (int) $ligne['quantity'];
        }

        $lignes = [];

        foreach ($verrou->lines()->with('product')->get() as $l) {
            $quantite = $ajustees[(int) $l->product_id] ?? (int) $l->quantity_sent;

            // Une ligne ramenee a zero est retiree : envoyer zero unite
            // creerait un mouvement vide dans l'historique.
            if ($quantite <= 0) {
                continue;
            }

            // La demande garde trace de ce qui a ete reellement accorde.
            if ($quantite !== (int) $l->quantity_sent) {
                $l->update(['quantity_sent' => $quantite]);
            }

            $lignes[] = new TransferLineData(
                productId: (int) $l->product_id,
                quantity: $quantite,
                unitCost: $cost->purchaseCost($l->product),
            );
        }

        if ($lignes === []) {
            return response()->json([
                'message' => 'Toutes les lignes sont à zéro : refusez la demande plutôt que de l’approuver à vide.',
            ], 422);
        }

        try {
            $reel = $action->execute(new TransferData(
                fromWarehouseId: (int) $verrou->from_warehouse_id,
                toWarehouseId: (int) $verrou->to_warehouse_id,
                lines: $lignes,
                userId: $request->user()?->id,
                note: $verrou->note,
            ));
        } catch (InvalidTransferException|InsufficientStockException|ManquesDeStockException $e) {
            return response()->json(array_filter([
                'message' => $e->getMessage(),
                // Les manques, article par article : l'écran peut les lister.
                'shortages' => $e instanceof ManquesDeStockException ? $e->manques : null,
            ], static fn ($v) => $v !== null), 422);
        }

        // La demande porte la trace de l'accord et cède la place au transfert
        // réellement exécuté, seul porteur des mouvements de stock.
        $reel->update([
            'requested_by' => $verrou->requested_by,
            'requested_at' => $verrou->requested_at,
            'approved_by' => $request->user()?->id,
            'approved_at' => now(),
        ]);

        $verrou->lines()->delete();
        $verrou->delete();

        return response()->json(['data' => ['id' => $reel->id, 'reference' => $reel->reference, 'status' => TransferStatus::IN_TRANSIT]]);
    }

    public function refuse(Request $request, Transfer $transfer): JsonResponse
    {
        $data = $request->validate(['reason' => ['nullable', 'string', 'max:255']]);

        if ($transfer->status?->code !== TransferStatus::REQUESTED) {
            return response()->json(['message' => 'Seule une demande en attente peut être refusée.'], 422);
        }

        if (! $this->peutArbitrer($request, $transfer)) {
            return response()->json([
                'message' => 'Seul le responsable du lieu qui fournit, ou la direction, peut traiter cette demande.',
            ], 403);
        }

        $statut = TransferStatus::query()->where('code', TransferStatus::REFUSED)->firstOrFail();

        $transfer->update([
            'transfer_status_id' => $statut->id,
            'approved_by' => $request->user()?->id,
            'approved_at' => now(),
            'refusal_reason' => $data['reason'] ?? null,
        ]);

        return response()->json(['data' => ['id' => $transfer->id, 'status' => TransferStatus::REFUSED]]);
    }

    /**
     * Un transfert ne concerne que ses deux lieux.
     *
     * La liste filtrait déjà, mais la consultation par identifiant ne
     * vérifiait rien : n'importe quel responsable pouvait lire le détail d'un
     * transfert entre deux autres dépôts en devinant un numéro. Le même garde
     * protège désormais la fiche et son impression.
     */
    private function garantirAcces(Request $request, Transfer $transfer): void
    {
        $user = $request->user();

        if ($user === null || $user->can(WarehouseScope::DEFAULT_GLOBAL_PERMISSION)) {
            return;
        }

        $sien = $user->getAttribute('warehouse_id');

        // Un compte sans lieu rattaché n'est pas cloisonné par cette règle :
        // le cloisonnement compare deux lieux, il n'a rien à comparer ici. Ce
        // cas ne concerne pas les responsables, qui ont toujours un lieu.
        if ($sien === null) {
            return;
        }

        if ((int) $transfer->from_warehouse_id !== (int) $sien
            && (int) $transfer->to_warehouse_id !== (int) $sien) {
            abort(403, 'Ce transfert ne concerne pas votre lieu.');
        }
    }

    public function show(Request $request, Transfer $transfer): JsonResponse
    {
        $this->garantirAcces($request, $transfer);

        $transfer->load(['fromWarehouse:id,code,name', 'toWarehouse:id,code,name', 'status:id,code,name', 'lines.product:id,sku,name']);

        return response()->json(['data' => [
            'id' => $transfer->id,
            'reference' => $transfer->reference,
            'from' => $transfer->fromWarehouse?->code,
            'to' => $transfer->toWarehouse?->code,
            // Les identifiants, pour reprendre un brouillon dans le formulaire.
            'from_warehouse_id' => $transfer->from_warehouse_id,
            'to_warehouse_id' => $transfer->to_warehouse_id,
            'status' => $transfer->status?->code,
            'can_edit' => $this->peutModifierBrouillon($request, $transfer)
                && ($request->user()?->can('transfer.create') ?? false),
            'created_at' => $transfer->created_at?->format('Y-m-d H:i'),
            'sent_at' => $transfer->sent_at?->format('Y-m-d H:i'),
            'received_at' => $transfer->received_at?->format('Y-m-d H:i'),
            'note' => $transfer->note,
            'lines' => $transfer->lines->map(fn ($l): array => [
                'id' => $l->id,
                'product_id' => $l->product_id,
                'sku' => $l->product?->sku,
                'name' => $l->product?->name,
                'quantity_sent' => $l->quantity_sent,
                'quantity_received' => $l->quantity_received,
            ])->values()->all(),
        ]]);
    }

    /**
     * Bon de transfert imprimable.
     *
     * Le document accompagne physiquement la marchandise : il porte les
     * quantités envoyées, et les quantités reçues dès qu'elles sont saisies,
     * pour que l'écart soit lisible sans ouvrir l'application.
     */
    public function pdf(Request $request, Transfer $transfer): Response
    {
        $this->garantirAcces($request, $transfer);

        $transfer->load([
            'fromWarehouse:id,code,name,address,city',
            'toWarehouse:id,code,name,address,city',
            'status:id,code,name',
            'lines.product:id,sku,name',
        ]);

        $noms = User::query()
            ->whereIn('id', array_filter([
                $transfer->getAttribute('created_by'),
                $transfer->getAttribute('approved_by'),
                $transfer->getAttribute('received_by'),
            ]))
            ->pluck('name', 'id')
            ->all();

        // La réception n'a de sens qu'une fois saisie : avant, la colonne
        // « Reçu » resterait vide et la ligne d'écart mentirait par omission.
        $receptionSaisie = $transfer->lines->contains(
            fn ($ligne): bool => $ligne->quantity_received !== null,
        );

        $pdf = Pdf::loadView('pdf.transfer-note', [
            'transfer' => $transfer,
            'lines' => $transfer->lines,
            'noms' => $noms,
            'receptionSaisie' => $receptionSaisie,
            'totalEnvoye' => (int) $transfer->lines->sum('quantity_sent'),
            'totalRecu' => (int) $transfer->lines->sum(fn ($l): int => (int) ($l->quantity_received ?? 0)),
        ])->setPaper('a4');

        return $pdf->download("{$transfer->reference}.pdf");
    }

    public function receive(Request $request, Transfer $transfer, ReceiveTransferAction $action): JsonResponse
    {
        // Réceptionner crédite le stock du lieu destinataire : la permission
        // seule ne suffit pas, encore faut-il que ce soit son lieu.
        $this->garantirAcces($request, $transfer);

        /** @var array{quantities?: array<int|string, int>} $data */
        $data = $request->validate([
            'quantities' => ['sometimes', 'array'],
            'quantities.*' => ['integer', 'min:0'],
        ]);

        $quantities = [];
        foreach ($data['quantities'] ?? [] as $lineId => $qty) {
            $quantities[(int) $lineId] = (int) $qty;
        }

        try {
            $action->execute($transfer, $quantities, $request->user()?->id);
        } catch (InvalidTransferException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }

        return $this->show($request, $transfer->refresh());
    }
}
