import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Download, FileDown, FileText, HandCoins, Lock, LockOpen, Pencil, Plus, Receipt, Table2, Trash2, TrendingUp, Wallet } from 'lucide-react'
import { StatTile } from '@/features/dashboard/components/StatTile'
import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card, CardBody, CardHeader } from '@/components/ui/Card'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { Field } from '@/components/ui/Field'
import { Input } from '@/components/ui/Input'
import { SearchInput } from '@/components/ui/SearchInput'
import { Select } from '@/components/ui/Select'
import { useWarehouseOptions } from '@/features/access/hooks'
import { useCategories } from '@/features/categories/hooks'
import { CustomerCombobox, type CustomerChoice } from '@/features/customers/components/CustomerCombobox'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { usePermission } from '@/hooks/usePermission'
import { api, ensureCsrfCookie } from '@/lib/api'
import { downloadFile } from '@/lib/download'
import { formatCurrency, formatDate, formatDateHeure, formatNumber } from '@/lib/utils'
import type { Paginated } from '@/types'
import { JournalDesVentes } from '../components/JournalDesVentes'
import { TableauExportable } from '@/components/ui/TableauExportable'

/**
 * Message porté par un export refusé.
 *
 * Le téléchargement demande un Blob : un 422 arrive donc lui aussi en Blob,
 * et son message reste illisible tant qu'on ne l'a pas relu en texte.
 */
async function messageExport(erreur: unknown): Promise<string> {
  const reponse = (erreur as { response?: { data?: unknown } })?.response
  const corps = reponse?.data

  if (corps instanceof Blob) {
    try {
      const json = JSON.parse(await corps.text()) as { message?: string }
      if (json.message) return json.message
    } catch {
      // Un blob qui n'est pas du JSON : on retombe sur le message générique.
    }
  }

  if (corps && typeof corps === 'object' && 'message' in corps) {
    return String((corps as { message: unknown }).message)
  }

  return "L'export n'a pas abouti. Réessayez, ou resserrez la période."
}

export interface SaleRow {
  id: number
  reference: string
  type: string
  status: string
  customer: string | null
  warehouse: string | null
  total: number
  paid_amount: number
  payment_status: string
  lines_count: number
  quote_id: number | null
  converted: boolean
  created_at: string | null
  /** Qui a saisi la vente. Null pour qui n'a pas la vue multi-lieux. */
  created_by?: string | null
}

interface SaleDetail {
  id: number
  reference: string
  type: string
  status: string
  customer: { id: number; name: string; balance: number; credit_limit: number; is_blocked: boolean } | null
  warehouse: string | null
  warehouse_id?: number | null
  subtotal: number
  discount_percent: number
  discount_amount?: number
  /** TVA du lieu : 0 partout ailleurs. */
  tax_rate?: number
  tax_amount?: number
  total_ht?: number
  total: number
  paid_amount: number
  payment_status: string
  confirmed_at: string | null
  created_at: string | null
  updated_at: string | null
  note: string | null
  lines: {
    product_id: number
    sku: string | null
    name: string | null
    quantity: number
    unit_price: number
    price_type_code: string | null
    line_total: number
  }[]
}

/** Ligne en cours de modification sur un document encore en brouillon. */
interface EditLine {
  product_id: number
  sku: string | null
  name: string | null
  quantity: number
  unit_price: number
}

interface ProductOption {
  id: number
  sku: string
  name: string
  current_stock?: number
}

interface DraftLine {
  product_id: number
  sku: string
  name: string
  quantity: number
  unit_price: number
  price_type_code: string | null
  /**
   * Plancher de prix, égal au prix d'achat. Vaut `null` quand l'utilisateur
   * n'a pas le droit de consulter les coûts : l'interface ne peut alors rien
   * afficher ni vérifier, et le serveur reste seul juge.
   */
  floor_price: number | null
  /** Stock disponible sur le lieu choisi. */
  current_stock: number
  /** Prix déverrouillé pour saisie manuelle. */
  manual: boolean
}

const KEY = ['sales'] as const

function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'response' in error) {
    const response = (error as { response?: { data?: { message?: string } } }).response
    if (response?.data?.message) return response.data.message
  }
  return fallback
}

/**
 * Ventes : devis et factures. Les prix sont résolus par le serveur
 * (type de prix du client puis paliers de quantité), le stock sort à la
 * confirmation et la créance alimente le crédit client.
 */
interface BilanLieuData {
  sales: { count: number; total: number; collected: number; credit: number }
  customers_balance: number
  expenses: { count: number; total: number }
  cash: { cash_in: number; cash_expenses: number; remitted: number; remaining: number }
}

/**
 * Bilan d'un lieu sur la periode filtree : n'apparait qu'une fois un lieu
 * choisi, car additionner les tiroirs de plusieurs lieux ne dit rien.
 */
function BilanLieu({ params, nomLieu }: { params: Record<string, string | number | undefined>; nomLieu: string }) {
  const { data, isLoading } = useQuery<BilanLieuData>({
    queryKey: ['sales-summary', params],
    queryFn: async () => {
      const { data: r } = await api.get<{ data: BilanLieuData }>('/sales/summary', { params })
      return r.data
    },
    placeholderData: keepPreviousData,
  })

  if (isLoading || !data) return <p className="text-sm text-muted">Calcul du bilan…</p>

  const periode =
    params.date_from && params.date_to
      ? `du ${formatDate(String(params.date_from))} au ${formatDate(String(params.date_to))}`
      : params.date_from
        ? `depuis le ${formatDate(String(params.date_from))}`
        : params.date_to
          ? `jusqu’au ${formatDate(String(params.date_to))}`
          : 'toutes dates'

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-ink">
        Bilan {nomLieu} · {periode}
      </p>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <StatTile
          label="Total des ventes"
          value={data.sales.total}
          currency
          icon={TrendingUp}
          tone="ok"
          hint={`${formatNumber(data.sales.count)} vente(s) confirmée(s) · encaissé ${formatCurrency(data.sales.collected)}`}
        />
        <StatTile
          label="Crédit clients"
          value={data.sales.credit}
          currency
          icon={HandCoins}
          tone={data.sales.credit > 0 ? 'warn' : 'navy'}
          hint={`Reste à payer sur ces ventes · encours total des clients ${formatCurrency(data.customers_balance)}`}
        />
        <StatTile
          label="Total des charges"
          value={data.expenses.total}
          currency
          icon={Receipt}
          tone="bad"
          hint={`${formatNumber(data.expenses.count)} charge(s), hors rejetées`}
        />
        <StatTile
          label="Reste en caisse"
          value={data.cash.remaining}
          currency
          icon={Wallet}
          tone="navy"
          hint={`Espèces ${formatCurrency(data.cash.cash_in)} − charges ${formatCurrency(data.cash.cash_expenses)} − remises ${formatCurrency(data.cash.remitted)}`}
        />
      </div>
    </div>
  )
}

/** Identifiant de la fiche à ouvrir d'emblée, lu dans l'adresse (« ?detail=12 »). */
function detailDepuisUrl(): number | null {
  const brut = new URLSearchParams(window.location.search).get('detail')
  const id = brut ? Number(brut) : 0
  return Number.isInteger(id) && id > 0 ? id : null
}

export function SalesPage() {
  // « ?detail=ID » ouvre directement la fiche : c'est le lien que posent le
  // journal des mouvements et les autres écrans.
  const [detailId, setDetailId] = useState<number | null>(detailDepuisUrl())

  if (detailId !== null) {
    return <SaleDetailView id={detailId} onBack={() => setDetailId(null)} />
  }

  return <SalesList onOpen={setDetailId} />
}

function SalesList({ onOpen }: { onOpen: (id: number) => void }) {
  const navigate = useNavigate()
  const can = usePermission()
  const qc = useQueryClient()
  const [page, setPage] = useState(1)
  const [creating, setCreating] = useState(false)
  const [pickingQuote, setPickingQuote] = useState(false)
  const [aSupprimer, setASupprimer] = useState<SaleRow | null>(null)
  const [erreurSuppression, setErreurSuppression] = useState<string | null>(null)

  // Filtres de la liste. Ils vivent ici et non dans l'URL : on revient sur
  // cette page en boucle depuis le detail d'une vente, et repartir a zero a
  // chaque retour ferait refaire la selection.
  const [lieu, setLieu] = useState(0)
  const [categorie, setCategorie] = useState(0)
  const [du, setDu] = useState('')
  const [au, setAu] = useState('')
  const [recherche, setRecherche] = useState('')
  // Statut du document : confirmé, brouillon ou annulé. Vide = tous.
  const [statut, setStatut] = useState('')

  // La liste est paginee par le serveur : filtrer les vingt lignes affichees
  // laisserait croire qu'une facture n'existe pas parce qu'elle est page 3.
  const rechercheRetardee = useDebouncedValue(recherche, 300)

  const { data: lieux = [] } = useWarehouseOptions()
  const { data: categories = [] } = useCategories()

  const filtres = {
    warehouse_id: lieu || undefined,
    category_id: categorie || undefined,
    date_from: du || undefined,
    date_to: au || undefined,
  }
  // Le statut ne touche que la liste et ses exports : le bilan du lieu ne
  // compte de toute façon que les ventes confirmées.
  const filtresListe = { ...filtres, search: rechercheRetardee || undefined, status: statut || undefined }

  const [exportEnCours, setExportEnCours] = useState<string | null>(null)
  const [erreurExport, setErreurExport] = useState<string | null>(null)

  /**
   * Les exports reprennent les filtres de l'ecran, periode comprise : un
   * fichier qui ne correspondrait pas au tableau affiche serait un piege.
   */
  async function exporter(quoi: 'tableau' | 'detail', format: 'xlsx' | 'pdf') {
    const cle = `${quoi}-${format}`
    setExportEnCours(cle)
    setErreurExport(null)
    try {
      const params = new URLSearchParams({ format, type: 'invoice' })
      if (du) params.set('date_from', du)
      if (au) params.set('date_to', au)
      if (lieu) params.set('warehouse_id', String(lieu))
      if (categorie) params.set('category_id', String(categorie))
      if (rechercheRetardee) params.set('search', rechercheRetardee)
      if (statut) params.set('status', statut)

      const chemin = quoi === 'detail' ? '/sales/lines/export' : '/sales/export'
      const nom = quoi === 'detail' ? 'IGOUTECH_ventes-detail' : 'IGOUTECH_ventes'
      await downloadFile(`${chemin}?${params.toString()}`, `${nom}.${format}`)
    } catch (e) {
      setErreurExport(await messageExport(e))
    } finally {
      setExportEnCours(null)
    }
  }
  const filtreActif = lieu > 0 || categorie > 0 || du !== '' || au !== '' || recherche !== '' || statut !== ''

  /** Change un filtre et revient en page 1 : la page 7 d'un autre filtre
   *  serait souvent vide, ce qui se lit comme « aucun resultat ». */
  function appliquer(action: () => void) {
    action()
    setPage(1)
  }

  const supprimer = useMutation({
    mutationFn: async (id: number) => {
      await ensureCsrfCookie()
      await api.delete(`/sales/${id}`)
    },
    onSuccess: () => {
      setASupprimer(null)
      setErreurSuppression(null)
      qc.invalidateQueries({ queryKey: KEY })
    },
    onError: (e) => {
      setASupprimer(null)
      setErreurSuppression(errorMessage(e, 'Suppression impossible.'))
    },
  })

  const { data, isLoading } = useQuery<Paginated<SaleRow>>({
    queryKey: [...KEY, 'invoices', page, lieu, categorie, du, au, rechercheRetardee, statut],
    queryFn: async () => {
      const { data: r } = await api.get<Paginated<SaleRow>>('/sales', {
        params: { page, type: 'invoice', ...filtresListe },
      })
      return r
    },
  })

  const sales = data?.data ?? []
  const meta = data?.meta

  // La direction voit qui a saisi chaque vente ; un vendeur n'a pas a suivre
  // le travail de ses collegues. La regle vit cote serveur, qui ne renseigne
  // l'auteur que dans ce cas : l'ecran s'y aligne.
  const voitLesAuteurs = can('stock.view_global')

  const barreFiltres = (
    <Card>
      <CardBody className="grid gap-4 sm:grid-cols-2 lg:grid-cols-7">
        <Field label="Recherche" htmlFor="vte-recherche">
          <SearchInput
            id="vte-recherche"
            value={recherche}
            onChange={(v) => appliquer(() => setRecherche(v))}
            placeholder="Référence ou client…"
            className="w-full"
          />
        </Field>

        <Field label="Lieu" htmlFor="vte-lieu">
          <Select
            id="vte-lieu"
            value={lieu}
            onChange={(e) => appliquer(() => setLieu(Number(e.target.value)))}
          >
            <option value={0}>Tous les lieux</option>
            {lieux.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} · {w.name}
              </option>
            ))}
          </Select>
        </Field>

        <Field label="Famille d'articles" htmlFor="vte-categorie">
          <Select
            id="vte-categorie"
            value={categorie}
            onChange={(e) => appliquer(() => setCategorie(Number(e.target.value)))}
          >
            <option value={0}>Toutes les familles</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>

        <Field label="Statut" htmlFor="vte-statut">
          <Select
            id="vte-statut"
            value={statut}
            onChange={(e) => appliquer(() => setStatut(e.target.value))}
          >
            <option value="">Tous les statuts</option>
            <option value="confirmed">Confirmé</option>
            <option value="draft">Brouillon</option>
            <option value="cancelled">Annulé</option>
          </Select>
        </Field>

        <Field label="Du" htmlFor="vte-du">
          <Input
            id="vte-du"
            type="date"
            value={du}
            onChange={(e) => appliquer(() => setDu(e.target.value))}
          />
        </Field>

        <Field label="Au" htmlFor="vte-au">
          <Input
            id="vte-au"
            type="date"
            value={au}
            onChange={(e) => appliquer(() => setAu(e.target.value))}
          />
        </Field>

        <div className="flex items-end">
          <Button
            variant="ghost"
            className="w-full"
            disabled={!filtreActif}
            onClick={() =>
              appliquer(() => {
                setLieu(0)
                setCategorie(0)
                setDu('')
                setAu('')
                setRecherche('')
                setStatut('')
              })
            }
          >
            Effacer les filtres
          </Button>
        </div>
      </CardBody>
    </Card>
  )

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-ink">Ventes</h1>
          <p className="text-sm text-muted">
            Factures — la validation sort le stock et génère le bon de livraison. Les devis se créent dans la page Devis.
          </p>
        </div>
        {can('sale.create') ? (
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => exporter('tableau', 'xlsx')}
              disabled={exportEnCours !== null}
            >
              <Download className="h-4 w-4" />
              {exportEnCours === 'tableau-xlsx' ? 'Export…' : 'Excel'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => exporter('tableau', 'pdf')}
              disabled={exportEnCours !== null}
            >
              <FileText className="h-4 w-4" />
              {exportEnCours === 'tableau-pdf' ? 'Export…' : 'PDF'}
            </Button>
            {/* Le detail montre les prix d'achat : il suit la permission qui
                garde les couts, pas celle des ventes. */}
            {can('product.view_cost_price') ? (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => exporter('detail', 'xlsx')}
                  disabled={exportEnCours !== null}
                  title="Une ligne par article vendu, avec prix de vente, prix d'achat et bénéfice"
                >
                  <Table2 className="h-4 w-4" />
                  {exportEnCours === 'detail-xlsx' ? 'Export…' : 'Détail Excel'}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => exporter('detail', 'pdf')}
                  disabled={exportEnCours !== null}
                  title="Le même détail en PDF — limité à 400 lignes, resserrez la période au besoin"
                >
                  <FileDown className="h-4 w-4" />
                  {exportEnCours === 'detail-pdf' ? 'Export…' : 'Détail PDF'}
                </Button>
              </>
            ) : null}
            <Button
              variant="outline"
              onClick={() => { setPickingQuote((v) => !v); setCreating(false) }}
            >
              <FileText className="h-4 w-4" />
              Depuis un devis
            </Button>
            <Button onClick={() => navigate('/ventes/directe')}>
              <Plus className="h-4 w-4" />
              Vente directe
            </Button>
          </div>
        ) : null}
      </div>

      {erreurSuppression ? (
        <p className="rounded border border-line bg-bad-bg px-3 py-2 text-sm text-bad">{erreurSuppression}</p>
      ) : null}

      {erreurExport ? (
        <p className="rounded border border-line bg-warn-bg px-3 py-2 text-sm text-warn">{erreurExport}</p>
      ) : null}

      {pickingQuote ? <QuotePicker onClose={() => setPickingQuote(false)} onConverted={onOpen} /> : null}

      {creating ? <CreateSalePanel fixedType="invoice" onClose={() => setCreating(false)} onCreated={onOpen} /> : null}

      {barreFiltres}

      {lieu > 0 ? (
        <BilanLieu
          params={{ type: 'invoice', ...filtres, search: rechercheRetardee || undefined }}
          nomLieu={lieux.find((w) => w.id === lieu)?.code ?? ''}
        />
      ) : null}

      {/* Le journal partage les filtres de la liste : lire un total qui ne
          correspond pas aux lignes affichees serait pire que pas de total. */}
      <JournalDesVentes filtres={filtres} />

      <Card>
        <CardHeader
          title="Factures"
          hint={
            meta
              ? `${meta.total}${filtreActif ? ' (filtrées)' : ''}`
              : undefined
          }
        />
        <CardBody className="p-0">
          {isLoading ? (
            <p className="p-5 text-sm text-muted">Chargement…</p>
          ) : (
            <TableauExportable>
              <thead>
                <tr className="border-b border-line text-left text-muted">
                  <th className="px-5 py-3 font-medium">Référence</th>
                  <th className="px-5 py-3 font-medium">Date</th>
                  <th className="px-5 py-3 font-medium">Client</th>
                  {voitLesAuteurs ? <th className="px-5 py-3 font-medium">Saisie par</th> : null}
                  <th className="px-5 py-3 text-right font-medium">Lignes</th>
                  <th className="px-5 py-3 text-right font-medium">Total (DH)</th>
                  <th className="px-5 py-3 font-medium">Statut</th>
                  <th className="px-5 py-3 font-medium">Règlement</th>
                  <th className="px-5 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {sales.length === 0 ? (
                  <tr><td colSpan={voitLesAuteurs ? 9 : 8} className="px-5 py-8 text-center text-muted">Aucune vente.</td></tr>
                ) : (
                  sales.map((s) => (
                    <tr key={s.id} className="border-b border-line last:border-0">
                      <td className="mono px-5 py-3 text-muted">
                        {s.reference}
                        {s.quote_id !== null ? <span className="ml-1 text-xs text-faint" title="Issue d'un devis">↩</span> : null}
                      </td>
                      <td className="px-5 py-3 text-muted">{formatDateHeure(s.created_at)}</td>
                      <td className="px-5 py-3 text-ink">{s.customer ?? <span className="text-muted">Passager</span>}</td>
                      {voitLesAuteurs ? (
                        <td className="px-5 py-3 text-muted">{s.created_by ?? '—'}</td>
                      ) : null}
                      <td className="tabular px-5 py-3 text-right text-muted">{s.lines_count}</td>
                      <td className="tabular px-5 py-3 text-right text-ink">{formatNumber(s.total)}</td>
                      <td className="px-5 py-3">
                        {s.status === 'confirmed' ? <Badge tone="ok">Confirmé</Badge> : null}
                        {s.status === 'draft' ? <Badge tone="warn">Brouillon</Badge> : null}
                        {s.status === 'cancelled' ? <Badge tone="bad">Annulé</Badge> : null}
                      </td>
                      <td className="px-5 py-3">
                        {s.status === 'confirmed' ? (
                          s.payment_status === 'paid' ? <Badge tone="ok">Payé</Badge>
                            : s.payment_status === 'partial' ? <Badge tone="warn">Partiel</Badge>
                              : <Badge tone="bad">Impayé</Badge>
                        ) : '—'}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button variant="ghost" size="sm" onClick={() => onOpen(s.id)} title="Consulter">
                            Ouvrir
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => downloadFile(`/sales/${s.id}/pdf`, `${s.reference}.pdf`)}
                            title="Facture PDF"
                          >
                            <Download className="h-4 w-4" />
                          </Button>
                          {/* Réservé aux ventes annulées : le serveur refuse
                              toute autre, et celles qui ont laissé une trace. */}
                          {s.status === 'cancelled' && can('sale.cancel') ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`Supprimer ${s.reference}`}
                              title="Supprimer définitivement"
                              onClick={() => { setErreurSuppression(null); setASupprimer(s) }}
                            >
                              <Trash2 className="h-4 w-4 text-bad" />
                            </Button>
                          ) : null}
                          {s.status === 'confirmed' ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => downloadFile(`/sales/${s.id}/delivery-pdf`, `BL-${s.reference}.pdf`)}
                              title="Bon de livraison PDF"
                            >
                              <FileText className="h-4 w-4" />
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </TableauExportable>
          )}
        </CardBody>
      </Card>

      {meta && meta.last_page > 1 ? (
        <div className="flex items-center justify-end gap-2 text-sm text-muted">
          <span>Page {meta.current_page} / {meta.last_page}</span>
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Précédent</Button>
          <Button variant="outline" size="sm" disabled={page >= meta.last_page} onClick={() => setPage((p) => p + 1)}>Suivant</Button>
        </div>
      ) : null}

      <ConfirmDialog
        open={aSupprimer !== null}
        title="Supprimer la vente annulée"
        message={
          <>
            Supprimer définitivement <strong>{aSupprimer?.reference}</strong> ? Cette vente
            disparaîtra de l'historique. L'opération est refusée si un règlement, une écriture
            de crédit ou un mouvement de stock s'y rattache.
          </>
        }
        confirmLabel="Supprimer"
        danger
        isPending={supprimer.isPending}
        onConfirm={() => aSupprimer && supprimer.mutate(aSupprimer.id)}
        onCancel={() => setASupprimer(null)}
      />
    </div>
  )
}

/**
 * Sélecteur de devis : liste des devis non convertis, un clic crée la
 * vente (facture brouillon) avec les mêmes lignes.
 */
function QuotePicker({ onClose, onConverted }: { onClose: () => void; onConverted: (invoiceId: number) => void }) {
  const qc = useQueryClient()
  const [error, setError] = useState<string | null>(null)

  const { data, isLoading } = useQuery<Paginated<SaleRow>>({
    queryKey: [...KEY, 'quotes-picker'],
    queryFn: async () => {
      const { data: r } = await api.get<Paginated<SaleRow>>('/sales', { params: { type: 'quote', per_page: 50 } })
      return r
    },
  })

  const convert = useMutation({
    mutationFn: async (quoteId: number) => {
      await ensureCsrfCookie()
      const { data: r } = await api.post<{ data: { id: number } }>(`/sales/${quoteId}/convert`)
      return r.data
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: KEY })
      onConverted(result.id)
    },
    onError: (e) => setError(errorMessage(e, 'Conversion impossible.')),
  })

  const quotes = (data?.data ?? []).filter((q) => q.status !== 'cancelled')

  return (
    <Card>
      <CardHeader title="Créer une vente à partir d'un devis" hint="Les lignes et le client du devis sont repris tels quels." />
      <CardBody className="space-y-3">
        {error ? <p className="whitespace-pre-line rounded border border-line bg-bad-bg px-3 py-2 text-sm text-bad">{error}</p> : null}
        {isLoading ? (
          <p className="text-sm text-muted">Chargement…</p>
        ) : quotes.length === 0 ? (
          <p className="text-sm text-muted">Aucun devis disponible — créez-en un dans la page Devis.</p>
        ) : (
          <div className="max-h-80 overflow-auto rounded border border-line">
            <TableauExportable>
              <thead>
                <tr className="border-b border-line text-left text-muted">
                  <th className="px-4 py-2 font-medium">Référence</th>
                  <th className="px-4 py-2 font-medium">Date</th>
                  <th className="px-4 py-2 font-medium">Client</th>
                  <th className="px-4 py-2 text-right font-medium">Lignes</th>
                  <th className="px-4 py-2 text-right font-medium">Total (DH)</th>
                  <th className="px-4 py-2 text-right font-medium" />
                </tr>
              </thead>
              <tbody>
                {quotes.map((q) => (
                  <tr key={q.id} className={`border-b border-line last:border-0 ${q.converted ? 'opacity-50' : ''}`}>
                    <td className="mono px-4 py-2 text-muted">{q.reference}</td>
                    <td className="px-4 py-2 text-muted">{formatDateHeure(q.created_at)}</td>
                    <td className="px-4 py-2 text-ink">{q.customer ?? <span className="text-muted">Passager</span>}</td>
                    <td className="tabular px-4 py-2 text-right text-muted">{q.lines_count}</td>
                    <td className="tabular px-4 py-2 text-right text-ink">{formatNumber(q.total)}</td>
                    <td className="px-4 py-2 text-right">
                      {q.converted ? (
                        <Badge tone="neutral">Déjà converti</Badge>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() => convert.mutate(q.id)}
                          disabled={convert.isPending}
                        >
                          Convertir en vente
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableauExportable>
          </div>
        )}
        <Button variant="ghost" onClick={onClose}>Fermer</Button>
      </CardBody>
    </Card>
  )
}

export function CreateSalePanel({
  onClose,
  onCreated,
  fixedType = 'invoice',
}: {
  onClose: () => void
  onCreated: (id: number) => void
  fixedType?: 'invoice' | 'quote'
}) {
  const qc = useQueryClient()
  const { data: warehouses = [] } = useWarehouseOptions()

  const type = fixedType
  // Client de passage : vente comptoir sans fiche client ni crédit.
  const [walkIn, setWalkIn] = useState(false)
  const [customerId, setCustomerId] = useState(0)
  const [warehouseId, setWarehouseId] = useState(0)
  const [discount, setDiscount] = useState(0)
  const [lines, setLines] = useState<DraftLine[]>([])
  // Le client choisi, entier : l'ecran avertit s'il est bloque.
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerChoice | null>(null)
  const [productSearch, setProductSearch] = useState('')

  // Recherche retardée : une requête au repos de frappe, pas par caractère.
  const debouncedProductSearch = useDebouncedValue(productSearch, 250)

  const { data: products = [] } = useQuery<ProductOption[]>({
    queryKey: ['sale-product-search', debouncedProductSearch, warehouseId],
    queryFn: async () => {
      const { data: r } = await api.get<{ data: ProductOption[] }>('/products', {
        // warehouse_id ajoute current_stock (stock du lieu) à chaque article.
        params: { search: debouncedProductSearch, warehouse_id: warehouseId || undefined, per_page: 20 },
      })
      return r.data
    },
    enabled: debouncedProductSearch.trim().length >= 2,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  })

  const [priceWarning, setPriceWarning] = useState<string | null>(null)

  async function addProduct(p: ProductOption) {
    setPriceWarning(null)

    // Article déjà saisi : sa quantité augmente et il remonte en tête plutôt
    // que d'apparaître deux fois sous le même libellé. C'est bien le dernier
    // article sur lequel le vendeur a agi.
    if (lines.some((l) => l.product_id === p.id)) {
      const existante = lines.find((l) => l.product_id === p.id)!
      setLines((prev) => [
        { ...existante, quantity: existante.quantity + 1 },
        ...prev.filter((l) => l.product_id !== p.id),
      ])
      return
    }

    try {
      // Prix résolu côté serveur : type de prix du client, puis paliers.
      const { data: r } = await api.get<{ data: { unit_price: number; price_type_code: string; floor_price: number | null } }>(
        '/sales/price',
        { params: { product_id: p.id, quantity: 1, customer_id: customerId || undefined } },
      )
      // En tete de liste : l'article vient d'etre choisi, c'est sur lui que
      // le vendeur va agir. En bas, il faudrait defiler pour le retrouver des
      // que la vente depasse un ecran.
      setLines((prev) => [{
        product_id: p.id,
        sku: p.sku,
        name: p.name,
        quantity: 1,
        unit_price: r.data.unit_price,
        price_type_code: r.data.price_type_code,
        floor_price: r.data.floor_price,
        current_stock: p.current_stock ?? 0,
        manual: false,
      }, ...prev])
    } catch (error) {
      // L'article est ajouté quand même, le prix se saisit manuellement.
      // En tete de liste : l'article vient d'etre choisi, c'est sur lui que
      // le vendeur va agir. En bas, il faudrait defiler pour le retrouver des
      // que la vente depasse un ecran.
      setLines((prev) => [{
        product_id: p.id,
        sku: p.sku,
        name: p.name,
        quantity: 1,
        unit_price: 0,
        price_type_code: null,
        floor_price: null,
        current_stock: p.current_stock ?? 0,
        manual: true,
      }, ...prev])
      const status =
        error && typeof error === 'object' && 'response' in error
          ? (error as { response?: { status?: number } }).response?.status
          : undefined
      // 422 = vraiment aucun tarif ; sinon (réseau, serveur) message honnête.
      setPriceWarning(
        status === 422
          ? `${p.sku} : aucun tarif défini — saisissez le prix manuellement.`
          : `${p.sku} : tarif non récupéré (serveur injoignable ?) — retirez la ligne et réessayez, ou saisissez le prix manuellement.`,
      )
    }
    setProductSearch('')
  }

  // Un timer de recalcul par article : la requête part 300 ms après la
  // dernière frappe, pas à chaque caractère.
  const priceTimers = useRef<Record<number, ReturnType<typeof setTimeout>>>({})

  /**
   * Quantité modifiée : le prix se recalcule selon les paliers du client
   * (détail / demi-gros / gros par ligne), sauf si la ligne est en saisie
   * manuelle (prix déverrouillé).
   */
  function changeQuantity(index: number, quantity: number) {
    const line = lines[index]
    if (!line) return
    const qty = Math.max(1, quantity)
    setLines((prev) => prev.map((x, j) => (j === index ? { ...x, quantity: qty } : x)))

    if (line.manual) return

    clearTimeout(priceTimers.current[line.product_id])
    priceTimers.current[line.product_id] = setTimeout(() => {
      void api
        .get<{ data: { unit_price: number; price_type_code: string; floor_price: number | null } }>('/sales/price', {
          params: { product_id: line.product_id, quantity: qty, customer_id: customerId || undefined },
        })
        .then(({ data: r }) => {
          setLines((prev) =>
            prev.map((x) =>
              x.product_id === line.product_id && !x.manual
                ? { ...x, unit_price: r.data.unit_price, price_type_code: r.data.price_type_code, floor_price: r.data.floor_price }
                : x,
            ),
          )
        })
        .catch(() => {
          // Palier non recalculé (erreur réseau) : on garde le prix courant.
        })
    }, 300)
  }

  // Une facture sort du stock : ce qui depasse ne pourra pas etre livre.
  // Un devis reste libre, il peut porter sur ce qu'on commandera ensuite.
  const lignesEnRupture = type === 'invoice'
    ? lines.filter((l) => l.quantity > l.current_stock)
    : []

  const create = useMutation({
    mutationFn: async () => {
      await ensureCsrfCookie()
      const { data: r } = await api.post<{ data: { id: number } }>('/sales', {
        type,
        customer_id: walkIn ? null : customerId,
        warehouse_id: warehouseId,
        discount_percent: discount,
        // Prix envoyé seulement en saisie manuelle : sinon le serveur applique
        // lui-même le palier (détail / demi-gros / gros) selon la quantité de
        // chaque ligne — l'affichage n'est qu'indicatif.
        lines: lines.map((l) => ({
          product_id: l.product_id,
          quantity: l.quantity,
          ...(l.manual ? { unit_price: l.unit_price } : {}),
        })),
      })
      return r.data
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: KEY })
      onClose()
      onCreated(result.id)
    },
  })

  const subtotal = lines.reduce((sum, l) => sum + l.quantity * l.unit_price, 0)
  const total = subtotal * (1 - discount / 100)
  return (
    <Card>
      <CardHeader
        title={type === 'quote' ? 'Nouveau devis' : 'Nouvelle vente directe'}
        hint={`Total : ${formatNumber(total)} DH`}
      />
      <CardBody className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Client" htmlFor="sale-customer">
            <div className="space-y-1">
              <label className="flex items-center gap-2 pb-1 text-sm text-ink">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-sky"
                  checked={walkIn}
                  onChange={(e) => {
                    setWalkIn(e.target.checked)
                    if (e.target.checked) { setCustomerId(0); setSelectedCustomer(null) }
                  }}
                />
                Client de passage (comptoir, sans crédit)
              </label>
              {/* Les fiches sont separees par lieu : on ne propose que les
                  clients du lieu de la vente, et changer de lieu vide le
                  choix. */}
              <CustomerCombobox
                id="sale-customer"
                value={customerId}
                disabled={walkIn || !warehouseId}
                warehouseId={warehouseId}
                placeholder={warehouseId ? 'Nom, code ou téléphone du client…' : 'Choisissez d’abord le lieu'}
                onChange={(id, client) => { setCustomerId(id); setSelectedCustomer(client) }}
              />
            </div>
          </Field>
          <Field label="Lieu" htmlFor="sale-warehouse">
            <Select
              id="sale-warehouse"
              value={warehouseId || ''}
              onChange={(e) => {
                setWarehouseId(Number(e.target.value))
                setCustomerId(0)
                setSelectedCustomer(null)
              }}
            >
              <option value="" disabled>Choisir…</option>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}
            </Select>
          </Field>
          <Field label="Remise globale (%)" htmlFor="sale-discount">
            <Input id="sale-discount" type="number" min={0} max={100} value={discount} onChange={(e) => setDiscount(Number(e.target.value))} />
          </Field>
        </div>

        {selectedCustomer?.is_blocked ? (
          <p className="rounded border border-line bg-bad-bg px-3 py-2 text-sm text-bad">
            Ce client est bloqué (plafond de crédit dépassé) — la confirmation d'une facture sera refusée.
          </p>
        ) : null}

        <div className="space-y-2 rounded-lg border border-line p-3">
          <Input
            placeholder={customerId === 0 && !walkIn ? 'Sélectionnez d\'abord un client…' : 'Rechercher un article…'}
            value={productSearch}
            onChange={(e) => setProductSearch(e.target.value)}
            disabled={customerId === 0 && !walkIn}
          />
          {products.length > 0 && productSearch.trim().length >= 2 ? (
            <ul className="max-h-40 overflow-auto rounded border border-line">
              {products.filter((o) => !lines.some((l) => l.product_id === o.id)).map((o) => (
                <li key={o.id}>
                  <button
                    type="button"
                    onClick={() => void addProduct(o)}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-bg"
                  >
                    <span className="mono text-muted">{o.sku}</span>
                    <span className="flex-1 truncate text-ink">{o.name}</span>
                    {/* Le stock du lieu se lit avant de choisir : inutile
                        d'ajouter une ligne pour decouvrir qu'il est vide. */}
                    <span
                      className={`tabular shrink-0 text-xs ${
                        (o.current_stock ?? 0) <= 0 ? 'font-medium text-bad' : 'text-muted'
                      }`}
                    >
                      {(o.current_stock ?? 0) <= 0 ? 'rupture' : `${formatNumber(o.current_stock ?? 0)} en stock`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {priceWarning ? (
            <p className="rounded border border-line bg-warn-bg px-3 py-2 text-sm text-warn">{priceWarning}</p>
          ) : null}

          {lines.length > 0 ? (
            <div className="grid grid-cols-[6rem_1fr_5.5rem_5.5rem_4.5rem_8rem_6rem_2rem_2rem] items-center gap-2 px-1 text-xs font-medium text-muted">
              <span>Référence</span>
              <span>Article</span>
              <span className="text-right">Stock dispo</span>
              <span className="text-right">Quantité</span>
              <span>Niveau</span>
              <span className="text-right">Prix unitaire (DH)</span>
              <span className="text-right">Total ligne</span>
              <span />
              <span />
            </div>
          ) : null}

          {lines.map((l, i) => {
            const overStock = type === 'invoice' && l.quantity > l.current_stock
            return (
              <div
                key={l.product_id}
                className="grid grid-cols-[6rem_1fr_5.5rem_5.5rem_4.5rem_8rem_6rem_2rem_2rem] items-center gap-2 rounded border border-line bg-card p-2"
              >
                <span className="mono text-sm text-muted">{l.sku}</span>
                <span className="truncate text-sm text-ink">{l.name}</span>
                <span className={`tabular text-right text-sm ${overStock ? 'font-medium text-bad' : 'text-muted'}`}>
                  {formatNumber(l.current_stock)}
                </span>
                <Input
                  type="number"
                  min={1}
                  value={l.quantity}
                  onChange={(e) => changeQuantity(i, Number(e.target.value))}
                  className={`w-full text-right ${overStock ? 'border-bad' : ''}`}
                  aria-label="Quantité"
                  title={overStock ? `Stock insuffisant (${l.current_stock} disponibles)` : undefined}
                />
                <span>{l.price_type_code ? <Badge tone="sky">{l.price_type_code}</Badge> : <Badge tone="warn">manuel</Badge>}</span>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  value={l.unit_price}
                  disabled={!l.manual}
                  onChange={(e) => setLines((p) => p.map((x, j) => (j === i ? { ...x, unit_price: Number(e.target.value) } : x)))}
                  className={`w-full text-right ${l.floor_price !== null && l.unit_price < l.floor_price ? 'border-bad' : ''} ${!l.manual ? 'opacity-70' : ''}`}
                  aria-label="Prix unitaire"
                  title={
                    l.floor_price !== null && l.unit_price < l.floor_price
                      ? `Sous le plancher (${formatNumber(l.floor_price)} DH)`
                      : l.manual
                        ? 'Prix manuel'
                        : 'Prix appliqué automatiquement — déverrouillez pour modifier'
                  }
                />
                <span className="tabular text-right text-sm font-medium text-ink">{formatNumber(l.quantity * l.unit_price)}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  className={l.manual ? 'text-warn' : 'text-muted'}
                  onClick={() => {
                    const wasManual = l.manual
                    setLines((p) => p.map((x, j) => (j === i ? { ...x, manual: !x.manual } : x)))
                    // Re-verrouillage : on reprend le prix automatique du palier.
                    if (wasManual) changeQuantity(i, l.quantity)
                  }}
                  title={l.manual ? 'Reverrouiller (reprendre le prix automatique)' : 'Modifier le prix manuellement'}
                  aria-label={l.manual ? 'Reverrouiller le prix' : 'Modifier le prix'}
                >
                  {l.manual ? <LockOpen className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-bad hover:bg-bad-bg"
                  onClick={() => setLines((p) => p.filter((_, j) => j !== i))}
                  aria-label={`Retirer ${l.name}`}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            )
          })}
          {lines.length === 0 ? <p className="text-sm text-muted">Aucun article — le prix s'applique automatiquement selon le client et la quantité (paliers détail / demi-gros / gros).</p> : null}
        </div>

        {create.isError ? (
          <p className="rounded border border-line bg-bad-bg px-3 py-2 text-sm text-bad">
            {errorMessage(create.error, 'Création impossible.')}
          </p>
        ) : null}

        {lignesEnRupture.length > 0 ? (
          <p className="rounded border border-line bg-bad-bg px-3 py-2 text-sm text-bad">
            Stock insuffisant dans ce lieu :{' '}
            {lignesEnRupture
              .map((l) => `${l.name} (demandé ${formatNumber(l.quantity)}, disponible ${formatNumber(l.current_stock)})`)
              .join(' · ')}
          </p>
        ) : null}

        <div className="flex gap-2">
          <Button
            onClick={() => create.mutate()}
            disabled={
              create.isPending ||
              (!customerId && !walkIn) ||
              !warehouseId ||
              lines.length === 0 ||
              lignesEnRupture.length > 0
            }
            title={
              lignesEnRupture.length > 0
                ? `Stock insuffisant : ${lignesEnRupture.map((l) => l.name).join(', ')}`
                : undefined
            }
          >
            {create.isPending ? 'Création…' : 'Créer le document'}
          </Button>
          <Button variant="ghost" onClick={onClose}>Annuler</Button>
        </div>
      </CardBody>
    </Card>
  )
}

export function SaleDetailView({ id, onBack }: { id: number; onBack: () => void }) {
  const can = usePermission()
  const qc = useQueryClient()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [cancelOpen, setCancelOpen] = useState(false)

  // Modification d'un brouillon : lignes tenues en local jusqu'à
  // l'enregistrement, pour pouvoir abandonner sans rien avoir touché.
  const [editing, setEditing] = useState(false)
  const [editLines, setEditLines] = useState<EditLine[]>([])
  const [editDiscount, setEditDiscount] = useState(0)
  // Le client se change tant que la vente est en brouillon : une vente
  // saisie sur la mauvaise fiche n'a pas à être refaite.
  const [editCustomerId, setEditCustomerId] = useState(0)
  const [editWalkIn, setEditWalkIn] = useState(false)
  const [editSearch, setEditSearch] = useState('')
  const debouncedEditSearch = useDebouncedValue(editSearch, 250)

  // Règlement saisi au moment de la confirmation d'une facture.
  const [payMode, setPayMode] = useState<'unpaid' | 'paid'>('paid')
  const [payAmount, setPayAmount] = useState('')
  const [payMethodId, setPayMethodId] = useState(0)
  // Remise en dirhams, décidée au moment de valider : elle réduit le total
  // dû, elle ne part jamais au crédit du client.
  const [remiseMontant, setRemiseMontant] = useState('')

  const { data: sale } = useQuery<SaleDetail>({
    queryKey: [...KEY, 'detail', id],
    queryFn: async () => {
      const { data: r } = await api.get<{ data: SaleDetail }>(`/sales/${id}`)
      return r.data
    },
  })

  const canRecordPayment = can('payment.create')
  const { data: payMethods = [] } = useQuery<{ id: number; name: string }[]>({
    queryKey: ['payment-method-options'],
    queryFn: async () => {
      const { data: r } = await api.get<{ data: { id: number; name: string }[] }>('/payment-methods')
      return r.data
    },
    enabled: confirmOpen && canRecordPayment,
    staleTime: 5 * 60_000,
  })

  /** Les montants de la confirmation, recalculés à chaque frappe sur la remise. */
  function montantsConfirmation() {
    const sousTotal = sale?.subtotal ?? 0
    const saisie = Number(remiseMontant)
    const remise = Number.isFinite(saisie) ? Math.min(Math.max(saisie, 0), sousTotal) : 0
    const pourcentage = sousTotal > 0 ? (remise / sousTotal) * 100 : 0
    const ht = Math.round((sousTotal - remise) * 100) / 100
    const taux = sale?.tax_rate ?? 0
    const total = Math.round(ht * (1 + taux / 100) * 100) / 100
    return { sousTotal, remise, pourcentage, ht, total, taux }
  }

  function openConfirm() {
    setPayMode('paid')
    const remiseActuelle = sale?.discount_amount ?? (sale ? Math.round(sale.subtotal * sale.discount_percent) / 100 : 0)
    setRemiseMontant(remiseActuelle > 0 ? String(remiseActuelle) : '')
    setPayAmount(sale ? String(sale.total) : '')
    setPayMethodId(0)
    setConfirmOpen(true)
  }

  const confirm = useMutation({
    mutationFn: async () => {
      await ensureCsrfCookie()

      // La remise décidée à la validation est enregistrée sur le brouillon
      // avant de le confirmer : le total dû baisse d'autant, rien ne part
      // au crédit pour cette part.
      const { remise, total: totalNet } = montantsConfirmation()
      if (sale?.type === 'invoice' && Math.abs(remise - (sale.discount_amount ?? 0)) > 0.004) {
        await api.put(`/sales/${id}`, {
          customer_id: sale.customer?.id ?? null,
          discount_amount: remise,
          lines: sale.lines.map((l) => ({ product_id: l.product_id, quantity: l.quantity, unit_price: l.unit_price })),
        })
      }

      await api.post(`/sales/${id}/confirm`)

      // Règlement enregistré dans la foulée : le reste part au crédit client.
      const amount = Number(payAmount)
      if (
        sale?.type === 'invoice' &&
        canRecordPayment &&
        payMode === 'paid' &&
        Number.isFinite(amount) &&
        amount > 0 &&
        sale.customer
      ) {
        await api.post('/payments', {
          customer_id: sale.customer.id,
          amount: Math.min(amount, totalNet),
          payment_method_id: payMethodId || null,
          sale_id: id,
          received_at: new Date().toISOString().slice(0, 10),
          note: `Règlement à la validation de ${sale.reference}`,
        })
      }
    },
    onSuccess: () => {
      setConfirmOpen(false)
      qc.invalidateQueries({ queryKey: KEY })
      qc.invalidateQueries({ queryKey: ['stock'] })
      qc.invalidateQueries({ queryKey: ['stock-exits'] })
      qc.invalidateQueries({ queryKey: ['customers'] })
      qc.invalidateQueries({ queryKey: ['payments'] })
      // Bon de livraison généré automatiquement à la validation d'une facture.
      if (sale?.type === 'invoice') {
        void downloadFile(`/sales/${id}/delivery-pdf`, `BL-${sale.reference}.pdf`)
      }
    },
  })

  const { data: editProducts = [] } = useQuery<ProductOption[]>({
    queryKey: ['sale-edit-product-search', debouncedEditSearch],
    queryFn: async () => {
      const { data: r } = await api.get<{ data: ProductOption[] }>('/products', {
        params: { search: debouncedEditSearch, per_page: 20 },
      })
      return r.data
    },
    enabled: editing && debouncedEditSearch.trim().length >= 2,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  })

  function ouvrirModification() {
    if (!sale) return
    setEditLines(sale.lines.map((l) => ({
      product_id: l.product_id,
      sku: l.sku,
      name: l.name,
      quantity: l.quantity,
      unit_price: l.unit_price,
    })))
    setEditDiscount(sale.discount_percent)
    setEditCustomerId(sale.customer?.id ?? 0)
    setEditWalkIn(sale.customer === null)
    setEditSearch('')
    setEditing(true)
  }

  async function ajouterLigne(p: ProductOption) {
    setEditSearch('')
    // Un article déjà présent voit sa quantité augmenter : créer une seconde
    // ligne pour le même article donnerait deux fois le même libellé. Il
    // remonte en tête, comme un article nouvellement choisi — c'est bien le
    // dernier sur lequel le vendeur a agi.
    if (editLines.some((l) => l.product_id === p.id)) {
      setEditLines((prev) => {
        const ligne = prev.find((l) => l.product_id === p.id)!
        return [
          { ...ligne, quantity: ligne.quantity + 1 },
          ...prev.filter((l) => l.product_id !== p.id),
        ]
      })
      return
    }

    // Prix résolu par le serveur, comme à la création : tarif du client puis
    // paliers de quantité.
    let unitPrice = 0
    try {
      const { data: r } = await api.get<{ data: { unit_price: number } }>('/sales/price', {
        params: { product_id: p.id, quantity: 1, customer_id: sale?.customer?.id ?? undefined },
      })
      unitPrice = r.data.unit_price
    } catch {
      // Article sans tarif : le vendeur saisira le prix à la main.
    }

    // En tete, comme a la creation : c'est l'article sur lequel on va agir.
    setEditLines((prev) => [{
      product_id: p.id,
      sku: p.sku,
      name: p.name,
      quantity: 1,
      unit_price: unitPrice,
    }, ...prev])
  }

  const editSubtotal = editLines.reduce((somme, l) => somme + l.quantity * l.unit_price, 0)
  const editTotal = editSubtotal * (1 - editDiscount / 100)

  const save = useMutation({
    mutationFn: async () => {
      await ensureCsrfCookie()
      await api.put(`/sales/${id}`, {
        customer_id: editWalkIn ? null : editCustomerId || null,
        discount_percent: editDiscount,
        lines: editLines.map((l) => ({
          product_id: l.product_id,
          quantity: l.quantity,
          unit_price: l.unit_price,
        })),
      })
    },
    onSuccess: () => {
      setEditing(false)
      qc.invalidateQueries({ queryKey: KEY })
    },
  })

  const cancel = useMutation({
    mutationFn: async () => {
      await ensureCsrfCookie()
      await api.post(`/sales/${id}/cancel`)
    },
    onSuccess: () => {
      setCancelOpen(false)
      qc.invalidateQueries({ queryKey: KEY })
      qc.invalidateQueries({ queryKey: ['stock'] })
      qc.invalidateQueries({ queryKey: ['customers'] })
    },
  })

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="h-4 w-4" /></Button>
          <div>
            <h1 className="text-xl font-semibold text-ink">
              {sale?.type === 'quote' ? 'Devis' : 'Facture'} {sale?.reference}
            </h1>
            <p className="text-sm text-muted">
              {sale?.customer?.name ?? 'Client de passage'} · {sale?.warehouse}{' '}
              {sale?.status === 'confirmed' ? <Badge tone="ok">Confirmé</Badge> : null}
              {sale?.status === 'draft' ? <Badge tone="warn">Brouillon</Badge> : null}
              {sale?.status === 'cancelled' ? <Badge tone="bad">Annulé</Badge> : null}
            </p>
            {/* Creation et confirmation sont deux moments distincts : un
                brouillon saisi le lundi peut n'etre confirme que le jeudi.
                N'afficher que l'un des deux rend l'ecart invisible. */}
            <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-faint">
              <span>Créée le {formatDateHeure(sale?.created_at)}</span>
              {sale?.confirmed_at ? (
                <span>Confirmée le {formatDateHeure(sale.confirmed_at)}</span>
              ) : null}
              {sale?.updated_at && sale.updated_at !== sale.created_at ? (
                <span>Dernière modification le {formatDateHeure(sale.updated_at)}</span>
              ) : null}
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          {sale ? (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => downloadFile(`/sales/${sale.id}/pdf`, `${sale.reference}.pdf`)}
                title={sale.type === 'quote' ? 'Devis PDF' : 'Facture PDF'}
              >
                <Download className="h-4 w-4" />
                {sale.type === 'quote' ? 'Devis PDF' : 'Facture PDF'}
              </Button>
              {sale.type === 'invoice' && sale.status === 'confirmed' ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => downloadFile(`/sales/${sale.id}/delivery-pdf`, `BL-${sale.reference}.pdf`)}
                  title="Bon de livraison PDF"
                >
                  <FileText className="h-4 w-4" />
                  Bon de livraison
                </Button>
              ) : null}
              {/* Deux documents distincts : le bon de livraison part chez le
                  client avec les prix, le bon de sortie reste au dépôt et n'en
                  porte aucun. */}
              {sale.type === 'invoice' && sale.status === 'confirmed' ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => downloadFile(`/sales/${sale.id}/exit-pdf`, `BS-${sale.reference}.pdf`)}
                  title="Bon de sortie PDF (quantités seules)"
                >
                  <FileText className="h-4 w-4" />
                  Bon de sortie
                </Button>
              ) : null}
            </>
          ) : null}
          {sale?.status === 'draft' && can('sale.create') && !editing ? (
            <Button variant="outline" onClick={ouvrirModification}>
              <Pencil className="h-4 w-4" />
              Modifier
            </Button>
          ) : null}
          {sale?.status === 'draft' && !editing ? (
            <Button onClick={openConfirm} disabled={confirm.isPending}>
              Confirmer {sale.type === 'invoice' ? '(sortie de stock)' : ''}
            </Button>
          ) : null}
          {sale && sale.status !== 'cancelled' && can('sale.cancel') ? (
            <Button variant="ghost" onClick={() => setCancelOpen(true)} disabled={cancel.isPending}>
              Annuler
            </Button>
          ) : null}
        </div>
      </div>

      {confirm.isError ? (
        <p className="whitespace-pre-line rounded border border-line bg-bad-bg px-3 py-2 text-sm text-bad">
          {errorMessage(confirm.error, 'Confirmation impossible.')}
        </p>
      ) : null}
      {cancel.isError ? (
        <p className="rounded border border-line bg-bad-bg px-3 py-2 text-sm text-bad">
          {errorMessage(cancel.error, 'Annulation impossible.')}
        </p>
      ) : null}

      {sale?.customer ? (
        <div className="grid gap-3 sm:grid-cols-3">
          <Card><CardBody><p className="text-xs uppercase text-faint">Encours client</p><p className="tabular text-lg font-semibold text-ink">{formatNumber(sale.customer.balance)} DH</p></CardBody></Card>
          <Card><CardBody><p className="text-xs uppercase text-faint">Plafond</p><p className="tabular text-lg font-semibold text-ink">{sale.customer.credit_limit > 0 ? `${formatNumber(sale.customer.credit_limit)} DH` : 'Illimité'}</p></CardBody></Card>
          <Card><CardBody><p className="text-xs uppercase text-faint">Règlement</p><p className="text-lg font-semibold text-ink">{formatNumber(sale.paid_amount)} / {formatNumber(sale.total)} DH</p></CardBody></Card>
        </div>
      ) : null}

      {editing ? (
        <Card>
          <CardHeader
            title={`Modifier ${sale?.reference ?? ''}`}
            hint={`Sous-total ${formatNumber(editSubtotal)} DH · total ${formatNumber(editTotal)} DH`}
            action={
              <div className="flex items-center gap-2">
                <label className="text-sm text-muted" htmlFor="edit-discount">Remise %</label>
                <Input
                  id="edit-discount"
                  type="number"
                  min={0}
                  max={100}
                  value={editDiscount}
                  onChange={(e) => setEditDiscount(Number(e.target.value))}
                  className="w-20"
                />
                <Button variant="ghost" onClick={() => setEditing(false)} disabled={save.isPending}>
                  Abandonner
                </Button>
                <Button
                  onClick={() => save.mutate()}
                  disabled={save.isPending || editLines.length === 0 || (!editWalkIn && editCustomerId === 0)}
                >
                  {save.isPending ? 'Enregistrement…' : 'Enregistrer'}
                </Button>
              </div>
            }
          />
          <CardBody className="space-y-4">
            {save.isError ? (
              <p className="rounded border border-line bg-bad-bg px-3 py-2 text-sm text-bad">
                {errorMessage(save.error, 'Enregistrement impossible.')}
              </p>
            ) : null}

            {/* Le client, modifiable tant que c'est un brouillon. Les prix des
                lignes déjà saisies restent ceux de la saisie. */}
            <div className="grid gap-3 rounded border border-line bg-bg p-3 sm:grid-cols-[auto_1fr] sm:items-end">
              <label className="flex items-center gap-2 text-sm text-ink">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-sky"
                  checked={editWalkIn}
                  onChange={(e) => {
                    setEditWalkIn(e.target.checked)
                    if (e.target.checked) setEditCustomerId(0)
                  }}
                />
                Client de passage
              </label>
              <Field label="Client" htmlFor="edit-customer">
                <CustomerCombobox
                  id="edit-customer"
                  value={editCustomerId}
                  onChange={(cid) => setEditCustomerId(cid)}
                  placeholder={editWalkIn ? 'Vente comptoir, sans fiche client' : 'Choisir un client…'}
                  disabled={editWalkIn}
                  warehouseId={sale?.warehouse_id ?? undefined}
                />
              </Field>
            </div>

            <Input
              placeholder="Ajouter un article — réf ou nom…"
              value={editSearch}
              onChange={(e) => setEditSearch(e.target.value)}
            />

            {debouncedEditSearch.trim().length >= 2 && editProducts.length > 0 ? (
              <div className="max-h-52 overflow-y-auto rounded border border-line">
                {editProducts.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void ajouterLigne(p)}
                    className="flex w-full items-center justify-between border-b border-line px-3 py-2 text-left text-sm last:border-0 hover:bg-bg"
                  >
                    <span>{p.name}</span>
                    <span className="mono text-xs text-faint">{p.sku}</span>
                  </button>
                ))}
              </div>
            ) : null}

            {editLines.length === 0 ? (
              <p className="text-sm text-muted">
                Aucune ligne. Un document doit garder au moins un article — ajoutez-en un ou abandonnez.
              </p>
            ) : (
              <TableauExportable>
                <thead>
                  <tr className="border-b border-line text-left text-muted">
                    <th className="px-3 py-2 font-medium">Article</th>
                    <th className="px-3 py-2 text-right font-medium">Qté</th>
                    <th className="px-3 py-2 text-right font-medium">PU (DH)</th>
                    <th className="px-3 py-2 text-right font-medium">Total (DH)</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {editLines.map((l, i) => (
                    <tr key={l.product_id} className="border-b border-line last:border-0">
                      <td className="px-3 py-2 text-ink">
                        <span className="mono text-xs text-faint">{l.sku}</span> {l.name}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Input
                          type="number"
                          min={1}
                          value={l.quantity}
                          onChange={(e) =>
                            setEditLines((prev) =>
                              prev.map((x, j) => (j === i ? { ...x, quantity: Math.max(1, Number(e.target.value)) } : x)),
                            )
                          }
                          className="w-24"
                        />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Input
                          type="number"
                          min={0}
                          step="0.01"
                          value={l.unit_price}
                          onChange={(e) =>
                            setEditLines((prev) =>
                              prev.map((x, j) => (j === i ? { ...x, unit_price: Number(e.target.value) } : x)),
                            )
                          }
                          className="w-28"
                        />
                      </td>
                      <td className="tabular px-3 py-2 text-right font-medium text-ink">
                        {formatNumber(l.quantity * l.unit_price)}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-bad hover:bg-bad-bg"
                          aria-label={`Retirer ${l.name ?? ''}`}
                          onClick={() => setEditLines((prev) => prev.filter((_, j) => j !== i))}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableauExportable>
            )}
          </CardBody>
        </Card>
      ) : (
        <Card>
          <CardHeader
            title="Lignes"
            // Un lieu soumis a TVA annonce les trois montants ; ailleurs, le
            // libelle ne change pas d'un mot.
            hint={
              (sale?.tax_amount ?? 0) > 0
                ? `Sous-total ${formatNumber(sale?.subtotal ?? 0)} DH · remise ${sale?.discount_percent ?? 0}%` +
                  ` · HT ${formatNumber(sale?.total_ht ?? 0)} DH · TVA ${sale?.tax_rate ?? 0}% ${formatNumber(sale?.tax_amount ?? 0)} DH` +
                  ` · TTC ${formatNumber(sale?.total ?? 0)} DH`
                : `Sous-total ${formatNumber(sale?.subtotal ?? 0)} DH · remise ${sale?.discount_percent ?? 0}% · total ${formatNumber(sale?.total ?? 0)} DH`
            }
          />
          <CardBody className="p-0">
            <TableauExportable>
              <thead>
                <tr className="border-b border-line text-left text-muted">
                  <th className="px-5 py-3 font-medium">Référence</th>
                  <th className="px-5 py-3 font-medium">Article</th>
                  <th className="px-5 py-3 font-medium">Niveau</th>
                  <th className="px-5 py-3 text-right font-medium">Qté</th>
                  <th className="px-5 py-3 text-right font-medium">PU (DH)</th>
                  <th className="px-5 py-3 text-right font-medium">Total (DH)</th>
                </tr>
              </thead>
              <tbody>
                {(sale?.lines ?? []).map((l, i) => (
                  <tr key={i} className="border-b border-line last:border-0">
                    <td className="mono px-5 py-3 text-muted">{l.sku}</td>
                    <td className="px-5 py-3 text-ink">{l.name}</td>
                    <td className="px-5 py-3">{l.price_type_code ? <Badge tone="sky">{l.price_type_code}</Badge> : '—'}</td>
                    <td className="tabular px-5 py-3 text-right text-muted">{l.quantity}</td>
                    <td className="tabular px-5 py-3 text-right text-muted">{formatNumber(l.unit_price)}</td>
                    <td className="tabular px-5 py-3 text-right font-medium text-ink">{formatNumber(l.line_total)}</td>
                  </tr>
                ))}
              </tbody>
            </TableauExportable>
          </CardBody>
        </Card>
      )}

      {/* Confirmation d'une facture : sortie de stock + règlement (total, partiel ou crédit). */}
      {confirmOpen && sale?.type === 'invoice' ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4"
          role="dialog"
          aria-modal="true"
          onMouseDown={() => setConfirmOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-lg border border-line bg-card p-5 shadow-lg"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <h2 className="text-base font-semibold text-ink">Confirmer {sale.reference}</h2>
            <p className="mt-1 text-sm text-muted">Le stock sera sorti automatiquement.</p>

            {(() => {
              const m = montantsConfirmation()
              return (
                <div className="mt-4 grid gap-3 rounded border border-line bg-bg p-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
                  <Field label="Remise (DH)" htmlFor="confirm-remise">
                    <Input
                      id="confirm-remise"
                      type="number"
                      min={0}
                      max={m.sousTotal}
                      step={0.01}
                      value={remiseMontant}
                      onChange={(e) => {
                        setRemiseMontant(e.target.value)
                        // Le montant payé suit le nouveau total tant qu'on paie tout.
                        if (payMode === 'paid') {
                          const saisie = Number(e.target.value)
                          const r = Number.isFinite(saisie) ? Math.min(Math.max(saisie, 0), m.sousTotal) : 0
                          const ht = Math.round((m.sousTotal - r) * 100) / 100
                          setPayAmount(String(Math.round(ht * (1 + m.taux / 100) * 100) / 100))
                        }
                      }}
                      className="text-right"
                      placeholder="0"
                    />
                  </Field>
                  <div className="text-sm">
                    <p className="text-xs font-medium text-muted">Soit</p>
                    <p className="tabular text-lg font-semibold text-ink">{m.pourcentage.toFixed(m.pourcentage % 1 === 0 ? 0 : 1)} %</p>
                  </div>
                  <div className="text-right text-sm">
                    <p className="text-xs font-medium text-muted">
                      Sous-total {formatNumber(m.sousTotal)} DH{m.remise > 0 ? ` − remise ${formatNumber(m.remise)} DH` : ''}
                      {m.taux > 0 ? ` + TVA ${m.taux} %` : ''}
                    </p>
                    <p className="tabular text-lg font-semibold text-ink">Total à payer : {formatNumber(m.total)} DH</p>
                  </div>
                  {m.pourcentage > 10 ? (
                    <p className="text-xs text-warn sm:col-span-3">
                      Au-delà de 10 % de remise, la validation demande l'autorisation « remise au-delà du plafond ».
                    </p>
                  ) : null}
                </div>
              )
            })()}

            {confirm.isError ? (
              <p className="mt-3 whitespace-pre-line rounded border border-line bg-bad-bg px-3 py-2 text-sm text-bad">
                {errorMessage(confirm.error, 'Confirmation impossible.')}
              </p>
            ) : null}

            {!sale.customer ? (
              <p className="mt-4 rounded border border-line bg-ok-bg px-3 py-2 text-sm text-ok">
                Client de passage : la vente sera marquée <strong>payée comptant intégralement</strong> — aucun crédit possible.
              </p>
            ) : null}

            {canRecordPayment && sale.customer ? (
              <div className="mt-4 space-y-4">
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => { setPayMode('paid'); setPayAmount(String(montantsConfirmation().total)) }}
                    className={`flex-1 rounded border px-3 py-2 text-sm font-medium transition-colors ${
                      payMode === 'paid' ? 'border-sky bg-bg text-sky' : 'border-line text-muted hover:text-ink'
                    }`}
                  >
                    💵 Payé (total ou partiel)
                  </button>
                  <button
                    type="button"
                    onClick={() => setPayMode('unpaid')}
                    className={`flex-1 rounded border px-3 py-2 text-sm font-medium transition-colors ${
                      payMode === 'unpaid' ? 'border-warn bg-warn-bg text-warn' : 'border-line text-muted hover:text-ink'
                    }`}
                  >
                    🕐 Non payé (tout au crédit)
                  </button>
                </div>

                {payMode === 'paid' ? (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Montant payé (DH)" htmlFor="confirm-pay-amount">
                      <div className="flex gap-2">
                        <Input
                          id="confirm-pay-amount"
                          type="number"
                          min={0}
                          step={0.01}
                          value={payAmount}
                          onChange={(e) => setPayAmount(e.target.value)}
                          className="text-right"
                        />
                        <Button variant="outline" onClick={() => setPayAmount(String(montantsConfirmation().total))} title="Tout payer">
                          Tout
                        </Button>
                      </div>
                    </Field>
                    <Field label="Méthode de paiement" htmlFor="confirm-pay-method">
                      <Select
                        id="confirm-pay-method"
                        value={payMethodId}
                        onChange={(e) => setPayMethodId(Number(e.target.value))}
                      >
                        <option value={0}>— Choisir —</option>
                        {payMethods.map((m) => (
                          <option key={m.id} value={m.id}>{m.name}</option>
                        ))}
                      </Select>
                    </Field>
                    <p className="text-sm sm:col-span-2">
                      {(() => {
                        const amount = Number(payAmount)
                        const totalNet = montantsConfirmation().total
                        const rest = totalNet - (Number.isFinite(amount) ? Math.min(amount, totalNet) : 0)
                        return rest > 0.005 ? (
                          <span className="font-medium text-warn">
                            Reste {formatNumber(rest)} DH → ajouté au crédit du client
                          </span>
                        ) : (
                          <span className="font-medium text-ok">Facture entièrement réglée — rien au crédit.</span>
                        )
                      })()}
                    </p>
                  </div>
                ) : (
                  <p className="rounded border border-line bg-warn-bg px-3 py-2 text-sm text-warn">
                    La totalité ({formatNumber(montantsConfirmation().total)} DH) sera ajoutée au <strong>crédit du client</strong>
                    {sale.customer ? <> (encours actuel : {formatNumber(sale.customer.balance)} DH)</> : null}.
                  </p>
                )}
              </div>
            ) : null}

            <div className="mt-5 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setConfirmOpen(false)}>Annuler</Button>
              <Button onClick={() => confirm.mutate()} disabled={confirm.isPending}>
                {confirm.isPending ? 'Confirmation…' : 'Confirmer la vente'}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Confirmation d'un devis : simple figement. */}
      <ConfirmDialog
        open={confirmOpen && sale?.type !== 'invoice'}
        title="Confirmer le devis"
        message={
          <>
            Confirmer <strong>{sale?.reference}</strong> ? Le devis sera figé.
          </>
        }
        confirmLabel="Confirmer"
        danger={false}
        isPending={confirm.isPending}
        error={confirm.isError ? errorMessage(confirm.error, 'Confirmation impossible.') : undefined}
        onConfirm={() => confirm.mutate()}
        onCancel={() => setConfirmOpen(false)}
      />

      <ConfirmDialog
        open={cancelOpen}
        title="Annuler la vente"
        message={
          <>
            Annuler <strong>{sale?.reference}</strong> ?
            {sale?.status === 'confirmed' && sale.type === 'invoice' ? (
              <> La marchandise <strong>reviendra en stock</strong> (mouvement retour) et la créance sera contre-passée.</>
            ) : null}
          </>
        }
        confirmLabel="Annuler la vente"
        danger
        isPending={cancel.isPending}
        error={cancel.isError ? errorMessage(cancel.error, 'Annulation impossible.') : undefined}
        onConfirm={() => cancel.mutate()}
        onCancel={() => setCancelOpen(false)}
      />
    </div>
  )
}
