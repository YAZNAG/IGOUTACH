import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import { ArrowLeft, ImageOff, Lock, Minus, Pencil, Plus, ShoppingCart, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card, CardBody, CardHeader } from '@/components/ui/Card'
import { Field } from '@/components/ui/Field'
import { Input } from '@/components/ui/Input'
import { SearchInput } from '@/components/ui/SearchInput'
import { Select } from '@/components/ui/Select'
import { useWarehouseOptions } from '@/features/access/hooks'
import { useCategoryOptions } from '@/features/articles/hooks'
import { CustomerCombobox, type CustomerChoice } from '@/features/customers/components/CustomerCombobox'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { usePermission } from '@/hooks/usePermission'
import { api, ensureCsrfCookie } from '@/lib/api'
import { cn, formatNumber } from '@/lib/utils'
import type { Paginated, Product } from '@/types'

/** Un article tel que la grille le montre. */
type Article = Product & { current_stock?: number }

/** Une ligne du panier, au prix résolu par le serveur pour ce client. */
interface LignePanier {
  product_id: number
  sku: string
  name: string
  image: string | null
  quantity: number
  unit_price: number
  price_type_code: string | null
  current_stock: number
  /** Prix saisi à la main parce qu'aucun tarif n'était défini. */
  manual: boolean
}

interface PrixResolu {
  unit_price: number
  price_type_code: string
  floor_price: number | null
}

function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'response' in error) {
    const response = (error as { response?: { data?: { message?: string } } }).response
    if (response?.data?.message) return response.data.message
  }
  return fallback
}

/**
 * Vente directe : le catalogue en vignettes (image, nom, prix, stock du
 * lieu), six articles par ligne, et un panier qui devient une vente.
 *
 * Le comptoir ne cherche pas une référence dans une liste : il reconnaît
 * l'article à sa photo. La vente créée s'ouvre ensuite sur sa fiche, où se
 * décident remise, règlement et crédit comme pour toute vente.
 */
export function VenteDirectePage() {
  const navigate = useNavigate()
  const can = usePermission()
  const { data: lieux = [] } = useWarehouseOptions()
  const { data: categories = [] } = useCategoryOptions()

  const [warehouseId, setWarehouseId] = useState(0)
  const [walkIn, setWalkIn] = useState(true)
  const [customerId, setCustomerId] = useState(0)
  const [client, setClient] = useState<CustomerChoice | null>(null)
  const [recherche, setRecherche] = useState('')
  const [categorieId, setCategorieId] = useState(0)
  const [page, setPage] = useState(1)
  const [panier, setPanier] = useState<LignePanier[]>([])
  const [avertissement, setAvertissement] = useState<string | null>(null)
  const rechercheRetardee = useDebouncedValue(recherche, 250)

  // Un seul lieu possible : il est choisi d'office.
  useEffect(() => {
    if (warehouseId === 0 && lieux.length === 1) setWarehouseId(lieux[0].id)
  }, [lieux, warehouseId])

  const { data, isLoading, isFetching } = useQuery<Paginated<Article>>({
    queryKey: ['vente-directe', 'articles', rechercheRetardee, categorieId, warehouseId, page],
    queryFn: async () => {
      const { data: r } = await api.get<Paginated<Article>>('/products', {
        params: {
          search: rechercheRetardee || undefined,
          category_id: categorieId || undefined,
          warehouse_id: warehouseId || undefined,
          is_active: '1',
          per_page: 50,
          page,
          sort: 'name',
          direction: 'asc',
        },
      })
      return r
    },
    enabled: warehouseId > 0,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  })

  const articles = data?.data ?? []
  const meta = data?.meta

  /** Prix du serveur pour ce client et cette quantité ; null si aucun tarif. */
  async function prixPour(productId: number, quantity: number): Promise<PrixResolu | null> {
    try {
      const { data: r } = await api.get<{ data: PrixResolu }>('/sales/price', {
        params: { product_id: productId, quantity, customer_id: walkIn ? undefined : customerId || undefined },
      })
      return r.data
    } catch {
      return null
    }
  }

  async function ajouter(a: Article) {
    setAvertissement(null)
    const existante = panier.find((l) => l.product_id === a.id)
    if (existante) {
      await changerQuantite(a.id, existante.quantity + 1)
      return
    }
    const prix = await prixPour(a.id, 1)
    const ligne: LignePanier = {
      product_id: a.id,
      sku: a.sku,
      name: a.name,
      image: a.images?.[0]?.url ?? null,
      quantity: 1,
      unit_price: prix?.unit_price ?? Number(a.sale_price ?? 0),
      price_type_code: prix?.price_type_code ?? null,
      current_stock: a.current_stock ?? 0,
      manual: prix === null,
    }
    if (prix === null) setAvertissement(`${a.sku} : aucun tarif défini, le prix de vente de la fiche est repris ; corrigez-le dans le panier si besoin.`)
    setPanier((prev) => [ligne, ...prev])
  }

  // Un timer de recalcul par article : les paliers (détail, demi-gros, gros)
  // dépendent de la quantité, la requête part au repos.
  const timers = useRef<Record<number, ReturnType<typeof setTimeout>>>({})

  async function changerQuantite(productId: number, quantite: number) {
    const q = Math.max(1, Math.floor(quantite))
    setPanier((prev) => prev.map((l) => (l.product_id === productId ? { ...l, quantity: q } : l)))
    const ligne = panier.find((l) => l.product_id === productId)
    if (!ligne || ligne.manual) return
    clearTimeout(timers.current[productId])
    timers.current[productId] = setTimeout(() => {
      void prixPour(productId, q).then((prix) => {
        if (!prix) return
        setPanier((prev) => prev.map((l) => (l.product_id === productId && !l.manual ? { ...l, unit_price: prix.unit_price, price_type_code: prix.price_type_code } : l)))
      })
    }, 300)
  }

  // Changer de client change les tarifs : chaque ligne non manuelle est recalculée.
  useEffect(() => {
    if (panier.length === 0) return
    void (async () => {
      const maj = await Promise.all(
        panier.map(async (l) => {
          if (l.manual) return l
          const prix = await prixPour(l.product_id, l.quantity)
          return prix ? { ...l, unit_price: prix.unit_price, price_type_code: prix.price_type_code } : l
        }),
      )
      setPanier(maj)
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId, walkIn])

  /**
   * Déverrouille le prix d'une ligne pour le saisir à la main, ou le
   * reverrouille : le tarif du serveur est alors repris.
   */
  async function basculerPrix(productId: number) {
    const ligne = panier.find((l) => l.product_id === productId)
    if (!ligne) return
    if (!ligne.manual) {
      setPanier((prev) => prev.map((l) => (l.product_id === productId ? { ...l, manual: true } : l)))
      return
    }
    const prix = await prixPour(productId, ligne.quantity)
    setPanier((prev) => prev.map((l) => (l.product_id === productId
      ? { ...l, manual: false, unit_price: prix?.unit_price ?? l.unit_price, price_type_code: prix?.price_type_code ?? l.price_type_code }
      : l)))
  }

  const sousTotal = panier.reduce((s, l) => s + l.quantity * l.unit_price, 0)
  const unites = panier.reduce((s, l) => s + l.quantity, 0)
  const ruptures = panier.filter((l) => l.quantity > l.current_stock)

  const creer = useMutation({
    mutationFn: async () => {
      await ensureCsrfCookie()
      const { data: r } = await api.post<{ data: { id: number } }>('/sales', {
        type: 'invoice',
        customer_id: walkIn ? null : customerId,
        warehouse_id: warehouseId,
        discount_percent: 0,
        lines: panier.map((l) => ({
          product_id: l.product_id,
          quantity: l.quantity,
          ...(l.manual ? { unit_price: l.unit_price } : {}),
        })),
      })
      return r.data
    },
    onSuccess: (r) => {
      setPanier([])
      // La vente s'ouvre sur sa fiche : remise, règlement et crédit s'y décident.
      navigate(`/ventes?detail=${r.id}`)
    },
  })

  const peutCreer = can('sale.create') && warehouseId > 0 && panier.length > 0 && (walkIn || customerId > 0) && !creer.isPending

  const quantiteAuPanier = useMemo(() => new Map(panier.map((l) => [l.product_id, l.quantity])), [panier])

  if (!can('sale.create')) {
    return <p className="rounded border border-line bg-bad-bg px-4 py-3 text-sm text-bad">Vous n'avez pas la permission de créer une vente.</p>
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={() => navigate('/ventes')} aria-label="Retour aux ventes">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <h1 className="text-xl font-semibold text-ink">Vente directe</h1>
            <p className="text-sm text-muted">Choisissez les articles en vignettes, puis créez la vente depuis le panier.</p>
          </div>
        </div>
      </div>

      <Card>
        <CardBody className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <Field label="Lieu *" htmlFor="vd-lieu">
            <Select id="vd-lieu" value={warehouseId || ''} onChange={(e) => { setWarehouseId(Number(e.target.value)); setPage(1) }}>
              <option value="" disabled>Choisir…</option>
              {lieux.map((w) => (
                <option key={w.id} value={w.id}>{w.code} · {w.name}</option>
              ))}
            </Select>
          </Field>
          <div className="xl:col-span-2">
            <Field label="Client" htmlFor="vd-client">
              <div className="flex items-center gap-2">
                <label className="flex shrink-0 items-center gap-1.5 text-sm text-ink">
                  <input type="checkbox" className="h-4 w-4 accent-sky" checked={walkIn} onChange={(e) => { setWalkIn(e.target.checked); if (e.target.checked) { setCustomerId(0); setClient(null) } }} />
                  Passage
                </label>
                <div className="min-w-0 flex-1">
                  <CustomerCombobox
                    id="vd-client"
                    value={customerId}
                    onChange={(id, c) => { setCustomerId(id); setClient(c) }}
                    placeholder={walkIn ? 'Vente comptoir, sans fiche' : 'Choisir un client…'}
                    disabled={walkIn || warehouseId === 0}
                    warehouseId={warehouseId || undefined}
                  />
                </div>
              </div>
            </Field>
          </div>
          <Field label="Famille" htmlFor="vd-categorie">
            <Select id="vd-categorie" value={categorieId} onChange={(e) => { setCategorieId(Number(e.target.value)); setPage(1) }}>
              <option value={0}>Toutes les familles</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Recherche" htmlFor="vd-recherche">
            <SearchInput id="vd-recherche" value={recherche} onChange={(v) => { setRecherche(v); setPage(1) }} placeholder="Référence, nom, code-barres…" className="w-full" />
          </Field>
        </CardBody>
      </Card>

      {client?.is_blocked ? (
        <p className="rounded border border-line bg-bad-bg px-3 py-2 text-sm text-bad">
          Client bloqué (encours au-dessus du plafond) : la vente ne pourra pas être confirmée sans déblocage.
        </p>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[1fr_22rem]">
        {/* La grille : six vignettes par ligne sur grand écran. */}
        <div>
          {warehouseId === 0 ? (
            <Card><CardBody><p className="text-sm text-muted">Choisissez d'abord le lieu de vente : le stock et les prix affichés en dépendent.</p></CardBody></Card>
          ) : isLoading ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6">
              {Array.from({ length: 12 }, (_, i) => <div key={i} className="h-56 animate-pulse rounded-lg bg-line" />)}
            </div>
          ) : articles.length === 0 ? (
            <Card><CardBody><p className="text-sm text-muted">Aucun article ne correspond.</p></CardBody></Card>
          ) : (
            <>
              <div className={cn('grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6', isFetching ? 'opacity-70' : '')}>
                {articles.map((a) => {
                  const stock = a.current_stock ?? 0
                  const auPanier = quantiteAuPanier.get(a.id) ?? 0
                  const image = a.images?.[0]?.url ?? null
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => void ajouter(a)}
                      className={cn(
                        'group flex flex-col overflow-hidden rounded-lg border bg-card text-left transition-colors hover:border-sky focus:outline-none focus:ring-2 focus:ring-sky',
                        auPanier > 0 ? 'border-sky' : 'border-line',
                      )}
                      title={`Ajouter ${a.name} au panier`}
                    >
                      <div className="relative flex h-32 items-center justify-center bg-white">
                        {image ? (
                          <img src={image} alt={a.name} loading="lazy" className="h-full w-full object-contain p-1" />
                        ) : (
                          <ImageOff className="h-8 w-8 text-faint" />
                        )}
                        {auPanier > 0 ? (
                          <span className="absolute right-1.5 top-1.5 rounded-full bg-sky px-2 py-0.5 text-xs font-semibold text-white">{auPanier}</span>
                        ) : null}
                      </div>
                      <div className="flex flex-1 flex-col gap-1 p-2.5">
                        <p className="mono text-[11px] text-muted">{a.sku}</p>
                        <p className="line-clamp-2 text-sm font-medium leading-tight text-ink">{a.name}</p>
                        <div className="mt-auto flex items-end justify-between gap-2 pt-1">
                          <span className="tabular text-base font-semibold text-ink">{formatNumber(Number(a.sale_price ?? 0))} DH</span>
                          <Badge tone={stock <= 0 ? 'bad' : stock <= (a.min_stock ?? 0) ? 'warn' : 'ok'}>{formatNumber(stock)}</Badge>
                        </div>
                        <span className="mt-1 inline-flex items-center justify-center gap-1 rounded bg-bg px-2 py-1 text-xs font-medium text-sky group-hover:bg-sky group-hover:text-white">
                          <Plus className="h-3.5 w-3.5" />
                          Ajouter
                        </span>
                      </div>
                    </button>
                  )
                })}
              </div>
              {meta && meta.last_page > 1 ? (
                <div className="mt-3 flex items-center justify-between text-sm text-muted">
                  <span>{meta.total} article(s) · page {meta.current_page} / {meta.last_page}</span>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Précédent</Button>
                    <Button variant="outline" size="sm" disabled={page >= meta.last_page} onClick={() => setPage((p) => p + 1)}>Suivant</Button>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>

        {/* Le panier, toujours visible. */}
        <div className="xl:sticky xl:top-4 xl:self-start">
          <Card>
            <CardHeader
              title={
                <span className="flex items-center gap-2"><ShoppingCart className="h-4 w-4" /> Panier</span>
              }
              hint={panier.length === 0 ? 'Vide' : `${panier.length} article(s) · ${formatNumber(unites)} unité(s)`}
              action={panier.length > 0 ? (
                <Button variant="ghost" size="sm" onClick={() => setPanier([])} aria-label="Vider le panier"><X className="h-4 w-4" /></Button>
              ) : undefined}
            />
            <CardBody className="space-y-3">
              {avertissement ? <p className="rounded border border-line bg-warn-bg px-3 py-2 text-xs text-warn">{avertissement}</p> : null}
              {creer.isError ? (
                <p className="whitespace-pre-line rounded border border-line bg-bad-bg px-3 py-2 text-sm text-bad">{errorMessage(creer.error, 'Création impossible.')}</p>
              ) : null}

              {panier.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted">Cliquez sur un article pour l'ajouter.</p>
              ) : (
                <div className="max-h-[55vh] space-y-2 overflow-y-auto pr-1">
                  {panier.map((l) => (
                    <div key={l.product_id} className={cn('rounded border p-2', l.quantity > l.current_stock ? 'border-bad bg-bad-bg' : 'border-line')}>
                      <div className="flex items-start gap-2">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded border border-line bg-white">
                          {l.image ? <img src={l.image} alt="" className="h-full w-full object-contain" /> : <ImageOff className="h-4 w-4 text-faint" />}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-ink" title={l.name}>{l.name}</p>
                          <p className="mono text-[11px] text-muted">{l.sku}{l.price_type_code ? ` · ${l.price_type_code}` : ''}</p>
                        </div>
                        <button type="button" onClick={() => setPanier((prev) => prev.filter((x) => x.product_id !== l.product_id))} className="text-bad" aria-label={`Retirer ${l.name}`}>
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        <div className="flex items-center rounded border border-line">
                          <button type="button" className="px-2 py-1 text-muted hover:text-ink" onClick={() => void changerQuantite(l.product_id, l.quantity - 1)} aria-label="Moins"><Minus className="h-3.5 w-3.5" /></button>
                          <Input type="number" min={1} value={l.quantity} onChange={(e) => void changerQuantite(l.product_id, Number(e.target.value))} className="h-7 w-14 border-0 text-center" aria-label={`Quantité ${l.name}`} />
                          <button type="button" className="px-2 py-1 text-muted hover:text-ink" onClick={() => void changerQuantite(l.product_id, l.quantity + 1)} aria-label="Plus"><Plus className="h-3.5 w-3.5" /></button>
                        </div>
                        {l.manual ? (
                          <Input type="number" min={0} step={0.01} value={l.unit_price} onChange={(e) => setPanier((prev) => prev.map((x) => (x.product_id === l.product_id ? { ...x, unit_price: Number(e.target.value) } : x)))} className="h-7 w-24 text-right" aria-label="Prix unitaire" />
                        ) : (
                          <span className="tabular text-xs text-muted">× {formatNumber(l.unit_price)}</span>
                        )}
                        {/* Le prix se modifie à la demande : déverrouillé, il se saisit
                            à la main ; reverrouillé, le tarif du serveur revient. */}
                        <button
                          type="button"
                          onClick={() => void basculerPrix(l.product_id)}
                          className={cn('rounded p-1', l.manual ? 'text-warn hover:bg-warn-bg' : 'text-muted hover:text-ink')}
                          title={l.manual ? 'Reverrouiller (reprendre le prix automatique)' : 'Modifier le prix'}
                          aria-label={l.manual ? 'Reverrouiller le prix' : 'Modifier le prix'}
                        >
                          {l.manual ? <Lock className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />}
                        </button>
                        <span className="tabular ml-auto text-sm font-semibold text-ink">{formatNumber(l.quantity * l.unit_price)} DH</span>
                      </div>
                      {l.quantity > l.current_stock ? (
                        <p className="mt-1 text-xs text-bad">Stock du lieu : {formatNumber(l.current_stock)} — la confirmation sera refusée.</p>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-between border-t border-line pt-3">
                <span className="text-sm text-muted">Total</span>
                <span className="tabular text-lg font-semibold text-ink">{formatNumber(sousTotal)} DH</span>
              </div>
              <p className="text-xs text-faint">La remise, le règlement et le crédit se décident à la validation de la vente.</p>
              <Button className="w-full" onClick={() => creer.mutate()} disabled={!peutCreer}>
                {creer.isPending ? 'Création…' : ruptures.length > 0 ? 'Créer la vente (stock insuffisant)' : 'Créer la vente'}
              </Button>
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  )
}
