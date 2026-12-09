<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1;

use App\Domain\Catalog\Actions\CreateProductAction;
use App\Domain\Catalog\Actions\DeleteProductAction;
use App\Domain\Catalog\Actions\SetProductPriceAction;
use App\Domain\Catalog\Actions\UpdateProductAction;
use App\Domain\Catalog\DTOs\PricingData;
use App\Domain\Catalog\DTOs\ProductData;
use App\Domain\Catalog\Exceptions\ProductInUseException;
use App\Domain\Catalog\Models\Product;
use App\Domain\Catalog\Services\ProductInsightsService;
use App\Domain\Stock\Models\Stock;
use App\Domain\Stock\Models\StockMovement;
use App\Domain\Stock\Services\MovementDocumentResolver;
use App\Exports\ArrayExport;
use App\Http\Controllers\Controller;
use App\Http\Requests\StoreProductRequest;
use App\Http\Requests\UpdatePricingRequest;
use App\Http\Requests\UpdateProductRequest;
use App\Http\Resources\ProductResource;
use App\Http\Resources\ProductSupplierResource;
use App\Http\Resources\StockMovementResource;
use App\Imports\ArticlesImport;
use App\Support\Export\HtmlTable;
use App\Support\Query\Sortable;
use Barryvdh\DomPDF\Facade\Pdf;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;
use Maatwebsite\Excel\Facades\Excel;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\Response as HttpResponse;

final class ProductController extends Controller
{
    /**
     * Taille de page bornée aux valeurs autorisées (20, 50, 100).
     */
    private function perPage(Request $request): int
    {
        $requested = $request->integer('per_page', 20);

        return in_array($requested, [20, 50, 100], true) ? $requested : 20;
    }

    public function index(Request $request): AnonymousResourceCollection
    {
        $products = Product::query()
            // Les images partent avec la liste : l'écran montre la vignette de
            // chaque article sans une requête par ligne.
            ->with(['category:id,name', 'brand:id,name', 'unit:id,code', 'images:id,product_id,path,is_main,position'])
            ->when($request->string('search')->isNotEmpty(), fn ($query) => $this->rechercher($query, $request->string('search')->value()))
            ->when($request->integer('category_id') > 0, fn ($q) => $q->where('category_id', $request->integer('category_id')))
            ->tap(fn ($q) => $this->filtresDeFiche($q, $request))
            // Stock du lieu demandé, exposé comme current_stock (écran bon de commande).
            ->when($request->integer('warehouse_id') > 0, function ($q) use ($request) {
                $q->addSelect(['current_stock' => \DB::table('stocks')
                    ->selectRaw('COALESCE(SUM(quantity), 0)')
                    ->whereColumn('product_id', 'products.id')
                    ->where('warehouse_id', $request->integer('warehouse_id')),
                ]);
            })
            // Articles sous leur seuil d'alerte sur le lieu demandé.
            ->when($request->boolean('below_threshold') && $request->integer('warehouse_id') > 0, function ($q) use ($request) {
                $q->whereNotNull('min_stock')
                    ->where('min_stock', '>', 0)
                    ->whereRaw(
                        'COALESCE((SELECT SUM(s.quantity) FROM stocks s WHERE s.product_id = products.id AND s.warehouse_id = ?), 0) < products.min_stock',
                        [$request->integer('warehouse_id')],
                    );
            });

        Sortable::apply($products, $request, [
            'sku' => 'sku',
            'name' => 'name',
            'min_stock' => 'min_stock',
            'sale_price' => 'sale_price',
        ], 'name');

        return ProductResource::collection($products->paginate($this->perPage($request)));
    }

    /**
     * Recherche par mots : chaque mot tape doit se trouver dans le nom ou la
     * reference, dans n'importe quel ordre. « TC RECSON LED » trouve aussi
     * « TC REVOLUTION RECSON LED » ; la phrase entiere, elle, ne trouvait que
     * l'article nomme exactement ainsi. Un code-barres se cherche entier.
     *
     * @param  \Illuminate\Database\Eloquent\Builder<Product>  $query
     */
    private function rechercher($query, string $terme): void
    {
        $mots = preg_split('/\s+/u', trim($terme)) ?: [];

        $query->where(function ($q) use ($terme, $mots): void {
            $q->where(function ($tous) use ($mots): void {
                foreach ($mots as $mot) {
                    $tous->where(fn ($un) => $un->where('name', 'like', "%{$mot}%")->orWhere('sku', 'like', "%{$mot}%"));
                }
            })->orWhere('barcode', $terme);
        });
    }

    public function store(StoreProductRequest $request, CreateProductAction $action): JsonResponse
    {
        $product = $action->execute(ProductData::fromArray($request->validated()));

        return ProductResource::make($product)
            ->response()
            ->setStatusCode(201);
    }

    public function show(Product $product): ProductResource
    {
        return ProductResource::make(
            $product->load([
                'category:id,name',
                'brand:id,name',
                'unit:id,code,name',
                'images:id,product_id,path,is_main,position',
                'attributes:id,product_id,name,value,position',
            ]),
        );
    }

    public function update(UpdateProductRequest $request, Product $product, UpdateProductAction $action): ProductResource
    {
        $updated = $action->execute($product, ProductData::fromArray($request->validated()));

        return ProductResource::make($updated);
    }

    public function updatePricing(
        UpdatePricingRequest $request,
        Product $product,
        SetProductPriceAction $action,
    ): ProductResource|JsonResponse {
        $donnees = $request->validated();

        // Vendre en dessous du cout ne se decide pas par inadvertance. Le
        // cout de reference est le prix d'achat — celui du dernier bon, tenu
        // a jour par la reception — comme partout ailleurs dans l'application.
        $cout = round((float) ($donnees['cost_price'] ?? $product->cost_price ?? 0), 2);

        $vente = round((float) $donnees['sale_price'], 2);

        if ($cout > 0 && $vente > 0 && $vente < $cout) {
            return response()->json([
                'message' => sprintf(
                    'Le prix de vente (%s DH) est inférieur au coût de l’article (%s DH) : '
                    .'cette vente se ferait à perte.',
                    number_format($vente, 2, ',', ' '),
                    number_format($cout, 2, ',', ' '),
                ),
                'errors' => ['sale_price' => ['Prix de vente inférieur au coût.']],
            ], 422);
        }

        $updated = $action->execute($product, PricingData::fromArray($donnees));

        return ProductResource::make($updated);
    }

    public function destroy(Product $product, DeleteProductAction $action): JsonResponse|Response
    {
        try {
            $action->execute($product);
        } catch (ProductInUseException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }

        return response()->noContent();
    }

    public function bulkDestroy(Request $request, DeleteProductAction $action): JsonResponse
    {
        /** @var array{ids: list<int>} $validated */
        $validated = $request->validate([
            'ids' => ['required', 'array', 'min:1'],
            'ids.*' => ['integer'],
        ]);

        $deleted = 0;
        $blocked = [];

        foreach (Product::query()->whereIn('id', $validated['ids'])->get() as $product) {
            try {
                $action->execute($product);
                $deleted++;
            } catch (ProductInUseException $e) {
                $blocked[] = ['id' => $product->id, 'name' => $product->name, 'reason' => $e->getMessage()];
            }
        }

        return response()->json(['data' => ['deleted' => $deleted, 'blocked' => $blocked]]);
    }

    public function export(Request $request): BinaryFileResponse|HttpResponse
    {
        $withCost = $request->user()?->can('product.view_cost_price') ?? false;

        $headings = ['Référence', 'Nom', 'Catégorie', 'Seuil min', 'Prix de vente'];
        if ($withCost) {
            $headings[] = "Prix d'achat";
        }
        $headings[] = 'Statut';

        $rows = Product::query()
            ->with('category:id,name')
            ->when($request->string('search')->isNotEmpty(), function ($query) use ($request) {
                $term = $request->string('search')->value();
                $query->where(fn ($q) => $q->where('name', 'like', "%{$term}%")->orWhere('sku', 'like', "%{$term}%"));
            })
            ->when($request->integer('category_id') > 0, fn ($q) => $q->where('category_id', $request->integer('category_id')))
            ->orderBy('name')
            ->get()
            ->map(function (Product $p) use ($withCost): array {
                $row = [
                    $p->sku,
                    $p->name,
                    $p->category !== null ? $p->category->name : '—',
                    $p->min_stock ?? '',
                    (float) $p->sale_price,
                ];
                if ($withCost) {
                    $row[] = (float) $p->cost_price;
                }
                $row[] = $p->is_active ? 'Actif' : 'Inactif';

                return $row;
            })
            ->values()
            ->all();

        if ($request->string('format')->value() === 'pdf') {
            return Pdf::loadHtml(HtmlTable::render('Articles', $headings, $rows))->download('articles.pdf');
        }

        return Excel::download(new ArrayExport($headings, $rows), 'articles.xlsx');
    }

    public function import(Request $request): JsonResponse
    {
        $request->validate([
            'file' => ['required', 'file', 'mimes:xlsx,xls,csv,txt', 'max:10240'],
        ]);

        $import = new ArticlesImport;
        Excel::import($import, $request->file('file'));

        return response()->json([
            'data' => [
                'created' => $import->created,
                'updated' => $import->updated,
                'skipped' => $import->skipped,
            ],
        ]);
    }

    /**
     * Stock du produit dans tous les lieux (ou un lieu spécifique).
     * GET /products/{id}/stock?warehouse_id=1
     */
    public function stock(Request $request, Product $product): JsonResponse
    {
        $query = Stock::query()
            ->with('warehouse:id,code,name')
            ->where('product_id', $product->id);

        if ($request->integer('warehouse_id') > 0) {
            $query->where('warehouse_id', $request->integer('warehouse_id'));
        }

        // Le scope de lieu s'applique : un responsable ne totalise que le sien.
        $stocks = $query->get();

        // Le CMUP est le prix d'achat : meme regle que partout ailleurs.
        $voitLesCouts = $request->user()?->can('product.view_cost_price') ?? false;

        $lieux = $stocks->map(fn (Stock $s): array => [
            'id' => $s->id,
            'warehouse_id' => $s->warehouse_id,
            'warehouse_name' => $s->warehouse?->code.' · '.$s->warehouse?->name,
            'quantity' => (int) $s->quantity,
            'reserved' => (int) $s->reserved_quantity,
            'available' => (int) $s->quantity - (int) $s->reserved_quantity,
            // Valorisé au coût d'achat de l'article, comme partout ailleurs.
            'valuation' => $voitLesCouts
                ? number_format((float) $s->quantity * (float) $product->cost_price, 2, '.', '')
                : null,
        ])->values()->all();

        $total = (int) $stocks->sum('quantity');
        $reserve = (int) $stocks->sum('reserved_quantity');
        $valeur = $stocks->sum(fn (Stock $s): float => (float) $s->quantity * (float) $product->cost_price);

        return response()->json(['data' => [
            'product_id' => $product->id,
            'total_quantity' => $total,
            'total_reserved' => $reserve,
            'total_available' => $total - $reserve,
            'total_valuation' => $voitLesCouts ? number_format((float) $valeur, 2, '.', '') : null,
            'in_transit' => $this->quantiteEnTransit($product),
            'locations' => $lieux,
        ]]);
    }

    /**
     * Quantité expédiée mais pas encore réceptionnée, tous transferts confondus.
     */
    private function quantiteEnTransit(Product $product): int
    {
        return (int) DB::table('transfer_lines')
            ->join('transfers', 'transfers.id', '=', 'transfer_lines.transfer_id')
            ->join('transfer_statuses', 'transfer_statuses.id', '=', 'transfers.transfer_status_id')
            ->where('transfer_lines.product_id', $product->id)
            ->where('transfer_statuses.code', 'in_transit')
            ->sum(DB::raw('transfer_lines.quantity_sent - transfer_lines.quantity_received'));
    }

    /**
     * Mouvements de stock du produit avec filtres.
     * GET /products/{id}/movements?warehouse_id=&type=&date_from=&page=
     */
    public function movements(Request $request, Product $product, MovementDocumentResolver $resolver): JsonResponse
    {
        $paginator = StockMovement::query()
            // Le lieu et l'auteur sont affichés sur chaque ligne : sans ce
            // chargement, la liste déclencherait deux requêtes par mouvement.
            ->with(['movementType:id,code,name', 'warehouse:id,code,name', 'user:id,name'])
            ->where('product_id', $product->id)
            ->when($request->integer('warehouse_id') > 0, fn ($q) => $q->where('warehouse_id', $request->integer('warehouse_id')))
            ->when($request->string('type')->isNotEmpty(), fn ($q) => $q->whereHas('movementType', fn ($t) => $t->where('code', $request->string('type')->value())))
            ->when($request->string('date_from')->isNotEmpty(), fn ($q) => $q->where('created_at', '>=', $request->string('date_from')->value()))
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->paginate(min(100, max(1, $request->integer('per_page', 20))));

        // Le recapitulatif porte sur TOUS les mouvements de l'article, pas
        // sur la page affichee : additionner les vingt lignes visibles
        // donnerait un solde faux des que l'historique depasse une page.
        $recap = StockMovement::query()
            ->leftJoin('warehouses', 'warehouses.id', '=', 'stock_movements.warehouse_id')
            ->where('stock_movements.product_id', $product->id)
            ->groupBy('warehouses.id', 'warehouses.code', 'warehouses.name')
            ->orderBy('warehouses.code')
            ->get([
                DB::raw('warehouses.code as code'),
                DB::raw('warehouses.name as name'),
                DB::raw('COUNT(*) as mouvements'),
                DB::raw('COALESCE(SUM(CASE WHEN stock_movements.quantity > 0 THEN stock_movements.quantity ELSE 0 END), 0) as entrees'),
                DB::raw('COALESCE(SUM(CASE WHEN stock_movements.quantity < 0 THEN -stock_movements.quantity ELSE 0 END), 0) as sorties'),
                DB::raw('COALESCE(SUM(stock_movements.quantity), 0) as solde'),
                DB::raw('MAX(stock_movements.created_at) as dernier'),
            ])
            ->map(fn ($r): array => [
                'warehouse_code' => $r->code,
                'warehouse_name' => $r->name,
                'movements' => (int) $r->mouvements,
                'entries' => (int) $r->entrees,
                'exits' => (int) $r->sorties,
                'balance' => (int) $r->solde,
                'last_movement' => $r->dernier,
            ])
            ->all();

        // « #127 » ne designe rien pour qui lit une fiche article : on
        // remonte le numero du document, resolu par lots.
        $documents = $resolver->pour($paginator->items());
        foreach ($paginator->items() as $mouvement) {
            $mouvement->setAttribute('document', $documents[$resolver->cle($mouvement)] ?? null);
        }

        return response()->json([
            'data' => StockMovementResource::collection($paginator->items()),
            'meta' => [
                'current_page' => $paginator->currentPage(),
                'last_page' => $paginator->lastPage(),
                'per_page' => $paginator->perPage(),
                'total' => $paginator->total(),
                'summary' => $recap,
            ],
        ]);
    }

    /**
     * Fournisseurs référencés pour ce produit.
     * GET /products/{id}/suppliers
     */
    public function suppliers(Product $product): AnonymousResourceCollection
    {
        $suppliers = $product->suppliers()
            ->orderBy('product_supplier.supplier_reference')
            ->get();

        return ProductSupplierResource::collection($suppliers);
    }

    /**
     * Statistiques du produit (pour une période donnée).
     * GET /products/{id}/statistics?period=12m
     */
    public function statistics(Request $request, Product $product, ProductInsightsService $insights): JsonResponse
    {
        $period = $request->string('period')->value() !== '' ? $request->string('period')->value() : '12m';

        $stats = $insights->statistics($product, $period);

        // cost_of_goods et la marge derivent du prix d'achat : les laisser
        // visibles contournerait « product.view_cost_price », puisqu'il
        // suffirait de diviser le cout par la quantite vendue.
        if (! ($request->user()?->can('product.view_cost_price') ?? false)) {
            unset($stats['cost_of_goods'], $stats['gross_margin'], $stats['margin_percent']);

            // Les achats detailles portent le prix paye au fournisseur, et la
            // courbe de prix le compare au prix de vente : les laisser
            // contournerait la meme permission par un autre chemin.
            unset($stats['recent_purchases']);

            $stats['price_history'] = array_map(
                static function (array $point): array {
                    unset($point['cost']);

                    return $point;
                },
                $stats['price_history'],
            );
        }

        return response()->json(['data' => $stats]);
    }

    /**
     * Historique transverse : ce que l'article a vécu dans les autres modules.
     */
    public function history(Product $product, ProductInsightsService $insights): JsonResponse
    {
        return response()->json(['data' => $insights->history($product)]);
    }

    /**
     * Filtres sur la fiche elle-même : marque, statut, image, prix d'achat.
     * Partagés par la liste et par ses compteurs, pour que les deux disent
     * la même chose.
     */
    private function filtresDeFiche(\Illuminate\Database\Eloquent\Builder $q, Request $request): void
    {
        $q->when($request->integer('brand_id') > 0, fn ($x) => $x->where('brand_id', $request->integer('brand_id')))
            ->when($request->has('is_active') && $request->input('is_active') !== '', fn ($x) => $x->where('is_active', $request->boolean('is_active')))
            // Avec ou sans image : la photo manque à près de la moitié du catalogue,
            // on veut pouvoir ne lister que celles qui restent à faire.
            ->when($request->input('has_image') === '1' || $request->input('has_image') === 'true', fn ($x) => $x->whereHas('images'))
            ->when($request->input('has_image') === '0' || $request->input('has_image') === 'false', fn ($x) => $x->whereDoesntHave('images'))
            ->when($request->boolean('without_cost'), fn ($x) => $x->where(fn ($w) => $w->whereNull('cost_price')->orWhere('cost_price', '<=', 0)));
    }

    /**
     * Compteurs du catalogue, sous les mêmes filtres de recherche, de
     * famille et de marque que la liste : total, actifs, avec et sans image,
     * sans prix d'achat.
     * GET /products-summary
     */
    public function summary(Request $request): JsonResponse
    {
        $base = Product::query()
            ->when($request->string('search')->isNotEmpty(), fn ($query) => $this->rechercher($query, $request->string('search')->value()))
            ->when($request->integer('category_id') > 0, fn ($q) => $q->where('category_id', $request->integer('category_id')))
            ->when($request->integer('brand_id') > 0, fn ($q) => $q->where('brand_id', $request->integer('brand_id')));

        $total = (clone $base)->count();
        $actifs = (clone $base)->where('is_active', true)->count();
        $avecImage = (clone $base)->whereHas('images')->count();
        $sansCout = (clone $base)->where(fn ($w) => $w->whereNull('cost_price')->orWhere('cost_price', '<=', 0))->count();

        return response()->json(['data' => [
            'total' => $total,
            'active' => $actifs,
            'inactive' => $total - $actifs,
            'with_image' => $avecImage,
            'without_image' => $total - $avecImage,
            'image_share' => $total > 0 ? round($avecImage / $total * 100, 1) : 0.0,
            'without_cost_price' => $request->user()?->can('product.view_cost_price') ? $sansCout : null,
        ]]);
    }
}
