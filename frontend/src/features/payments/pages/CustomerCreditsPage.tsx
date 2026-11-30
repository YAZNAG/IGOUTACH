import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FileDown, HandCoins, Printer, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card, CardBody, CardHeader } from '@/components/ui/Card'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { Field } from '@/components/ui/Field'
import { Input } from '@/components/ui/Input'
import { SearchInput } from '@/components/ui/SearchInput'
import { SectionPliante } from '@/components/ui/SectionPliante'
import { Select } from '@/components/ui/Select'
import { chequeDraftComplet, chequeDraftVide } from '@/features/cheques/components/ChequeDraftFields'
import {
  CustomerChequePanel,
  type CustomerChequeValue,
} from '@/features/cheques/components/CustomerChequePanel'
import { useWarehouseOptions } from '@/features/access/hooks'
import { useRechercheLocale } from '@/hooks/useRechercheLocale'
import { usePermission } from '@/hooks/usePermission'
import { HistoriqueReglements } from '../components/HistoriqueReglements'
import { api, ensureCsrfCookie } from '@/lib/api'
import { openPdf } from '@/lib/download'
import { cn } from '@/lib/utils'
import { TableauExportable } from '@/components/ui/TableauExportable'

interface AgingRow {
  customer_id: number
  customer: string
  customer_code: string | null
  bucket_0_30: number
  bucket_31_60: number
  bucket_61_90: number
  bucket_over_90: number
  total_due: number
  invoices: number
  /** Ce que le client doit, lieu par lieu. */
  by_warehouse: { warehouse_id: number | null; code: string; name: string | null; due: number; invoices: number }[]
}

interface AgingMeta {
  /** Renseigné quand l'utilisateur ne voit qu'un seul lieu. */
  scoped_warehouse_id: number | null
  total_due: number
  by_warehouse: { code: string; due: number }[]
}

interface LedgerEntry {
  id: number
  /** Vrai quand l'écriture reflète une facture ou un règlement. */
  from_document: boolean
  date: string | null
  type: string
  amount: number
  balance_after: number
  note: string | null
  /** Règlement d'origine, quand la ligne en vient : son bon est imprimable. */
  payment_id?: number | null
}

interface Statement {
  customer: { id: number; code: string; name: string }
  balance: number
  credit_limit: number
  is_blocked: boolean
  entries: LedgerEntry[]
}

const LEDGER_LABELS: Record<string, { label: string; tone: 'ok' | 'warn' | 'bad' | 'sky' | 'neutral' }> = {
  invoice: { label: 'Vente à crédit', tone: 'warn' },
  sale: { label: 'Vente à crédit', tone: 'warn' },
  payment: { label: 'Règlement', tone: 'ok' },
  refund: { label: 'Remboursement', tone: 'sky' },
  adjustment: { label: 'Ajustement', tone: 'neutral' },
  cancel: { label: 'Annulation', tone: 'sky' },
}

function money(value: number): string {
  return value.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'response' in error) {
    const response = (error as { response?: { data?: { message?: string } } }).response
    if (response?.data?.message) return response.data.message
  }
  return fallback
}

/** Facture encore due, proposée au règlement. */
interface OpenInvoice {
  id: number
  reference: string
  total: number
  paid_amount: number
  remaining: number
  date: string | null
}

/**
 * Crédits clients : ce que chaque client doit, par ancienneté, avec son
 * relevé de compte et l'encaissement direct. Symétrique des crédits
 * fournisseurs. La portée suit les règles de visibilité : chacun ne voit
 * que les créances de ses ventes et de ses clients.
 */
export function CustomerCreditsPage() {
  const can = usePermission()
  const canCollect = can('payment.create')
  const qc = useQueryClient()

  const [selected, setSelected] = useState<AgingRow | null>(null)
  const [amount, setAmount] = useState('')
  const [methodId, setMethodId] = useState(0)
  const [receivedAt, setReceivedAt] = useState(() => new Date().toISOString().slice(0, 10))
  const [note, setNote] = useState('')
  const [successMessage, setSuccessMessage] = useState<string | null>(null)

  /** Dernier règlement enregistré, dont le bon reste téléchargeable. */
  const [dernierBon, setDernierBon] = useState<{ id: number; reference: string } | null>(null)
  const [cheque, setCheque] = useState<CustomerChequeValue>({
    draft: chequeDraftVide(),
    autreSignataire: false,
  })

  /**
   * Montant affecté à chaque facture, par identifiant.
   *
   * Une facture absente de cet objet n'est pas réglée par ce versement. Vide,
   * l'encaissement retombe sur l'encours global — comportement historique.
   */
  const [parFacture, setParFacture] = useState<Record<number, string>>({})

  /** Écriture dont la suppression attend confirmation. */
  const [aConfirmer, setAConfirmer] = useState<LedgerEntry | null>(null)
  const [erreurSuppression, setErreurSuppression] = useState<string | null>(null)

  // La direction peut se limiter a un lieu : les fiches clients sont
  // separees par lieu, les creances aussi.
  const [lieuFiltre, setLieuFiltre] = useState(0)
  const { data: lieux = [] } = useWarehouseOptions()

  const { data: aging, isLoading } = useQuery<{ data: AgingRow[]; meta: AgingMeta }>({
    queryKey: ['customers-aging', lieuFiltre],
    queryFn: async () => {
      const { data } = await api.get<{ data: AgingRow[]; meta: AgingMeta }>('/customers-aging', {
        params: { warehouse_id: lieuFiltre || undefined },
      })
      return data
    },
  })

  const rows = aging?.data ?? []
  const meta = aging?.meta
  // Un responsable ne voit qu'un lieu : lui montrer une colonne « Lieu » qui
  // repete toujours la meme valeur serait du bruit.
  const vueParLieu = meta?.scoped_warehouse_id === null

  // La balance agee arrive entiere : le filtre porte sur tous les clients
  // en creance, pas sur un extrait.
  const { terme, setTerme, resultats, actif } = useRechercheLocale(rows, (r) => [r.customer])

  const { data: statement } = useQuery<Statement>({
    queryKey: ['customer-statement', selected?.customer_id],
    queryFn: async () => {
      const { data } = await api.get<{ data: Statement }>(`/customers/${selected?.customer_id}/statement`)
      return data.data
    },
    enabled: selected !== null,
  })

  const { data: methods = [] } = useQuery<{ id: number; name: string; code: string }[]>({
    queryKey: ['payment-method-options'],
    queryFn: async () => {
      const { data } = await api.get<{ data: { id: number; name: string; code: string }[] }>('/payment-methods')
      return data.data
    },
    enabled: selected !== null && canCollect,
    staleTime: 5 * 60_000,
  })

  /** Factures encore dues du client sélectionné, de la plus ancienne. */
  const { data: facturesDues = [] } = useQuery<OpenInvoice[]>({
    queryKey: ['open-invoices', selected?.customer_id],
    queryFn: async () => {
      const { data } = await api.get<{ data: OpenInvoice[] }>(
        `/customers/${selected?.customer_id}/open-invoices`,
      )
      return data.data
    },
    enabled: selected !== null && canCollect,
  })

  // Le code du mode fait foi : « contient ch » dans le libelle attraperait
  // d'autres modes.
  const codeMode = (methods.find((m) => m.id === methodId)?.code ?? '').toUpperCase()
  const instrument: 'cheque' | 'traite' = codeMode === 'TRAITE' ? 'traite' : 'cheque'
  const estEffet = codeMode === 'CHEQUE' || codeMode === 'TRAITE'

  const collect = useMutation({
    mutationFn: async () => {
      await ensureCsrfCookie()
      const ventilations = Object.entries(parFacture)
        .map(([id, montant]) => ({ sale_id: Number(id), amount: Number(montant) }))
        .filter((v) => Number.isFinite(v.amount) && v.amount > 0)

      const { data: creation } = await api.post<{ data: { id: number; reference: string } }>('/payments', {
        customer_id: selected?.customer_id,
        amount: Number(amount),
        payment_method_id: methodId,
        received_at: receivedAt,
        note: note.trim() || null,
        // Sans ventilation, le versement tombe dans l'encours global : c'est
        // le comportement historique, conservé quand aucune facture n'est
        // cochée.
        ...(ventilations.length > 0 ? { allocations: ventilations } : {}),
        // L'effet entre au portefeuille au nom qu'il porte : celui du client
        // ou celui du tiers qui l'a signe.
        ...(estEffet && chequeDraftComplet(cheque.draft)
          ? {
              cheque: {
                instrument,
                number: cheque.draft.number.trim(),
                cheque_date: cheque.draft.cheque_date,
                bank: cheque.draft.bank.trim() || null,
                origin: cheque.autreSignataire ? 'third_party' : 'customer',
                drawer_name: cheque.autreSignataire ? cheque.draft.drawer_name.trim() : null,
              },
            }
          : {}),
      })

      return creation.data
    },
    onSuccess: (paiement) => {
      setSuccessMessage(`Encaissement de ${money(Number(amount))} DH enregistré pour ${selected?.customer}.`)
      // Le bon de règlement est la preuve remise au client : il doit être à
      // portée de clic tout de suite, pas à retrouver dans un relevé.
      setDernierBon(paiement)
      setSelected(null)
      setNote('')
      setParFacture({})
      setCheque({ draft: chequeDraftVide(), autreSignataire: false })
      qc.invalidateQueries({ queryKey: ['customers-aging'] })
      qc.invalidateQueries({ queryKey: ['customer-statement'] })
      qc.invalidateQueries({ queryKey: ['payments'] })
      qc.invalidateQueries({ queryKey: ['customers'] })
    },
  })

  const supprimerEcriture = useMutation({
    mutationFn: async (id: number) => {
      await ensureCsrfCookie()
      await api.delete(`/customer-ledger-entries/${id}`)
    },
    onSuccess: () => {
      setAConfirmer(null)
      qc.invalidateQueries({ queryKey: ['customer-statement'] })
      qc.invalidateQueries({ queryKey: ['customers-aging'] })
      qc.invalidateQueries({ queryKey: ['open-invoices'] })
    },
    onError: (e) => {
      setAConfirmer(null)
      setErreurSuppression(errorMessage(e, 'Suppression impossible.'))
    },
  })

  const totalDue = rows.reduce((sum, r) => sum + r.total_due, 0)
  const overdue = rows.reduce((sum, r) => sum + r.bucket_61_90 + r.bucket_over_90, 0)

  function openCollect(row: AgingRow) {
    // Repartir de zero : garder la ventilation d'un autre client affecterait
    // ses factures a celui-ci.
    setParFacture({})
    setSelected(row)
    setAmount(String(row.total_due))
    setMethodId(0)
    setReceivedAt(new Date().toISOString().slice(0, 10))
    setNote('')
    setCheque({ draft: chequeDraftVide(), autreSignataire: false })
    setSuccessMessage(null)
    collect.reset()
  }

  /**
   * Ouvre le bon de règlement, prêt à imprimer ou à enregistrer.
   *
   * Le document est servi par le serveur : il porte l'en-tête de la société,
   * le montant en lettres et les factures soldées — ce qu'un reçu manuscrit
   * ne garantit pas.
   */
  function telechargerBon(bon: { id: number; reference: string }) {
    openPdf(`/payments/${bon.id}/pdf`, `${bon.reference}.pdf`).catch(() => {
      window.alert("Le bon de règlement n'a pas pu être généré. Réessayez dans un instant.")
    })
  }

  /**
   * Imprime le relevé de crédit du client : les factures qu'il doit encore,
   * avec les articles emportés sur chacune et les règlements déjà reçus.
   *
   * Le document suit le filtre de lieu affiché : ce qu'on réclame depuis un
   * point de vente ne doit pas mélanger la dette contractée ailleurs.
   */
  function imprimerReleve(row: Pick<AgingRow, 'customer_id' | 'customer' | 'customer_code'>) {
    const lieu = lieuFiltre ? `?warehouse_id=${lieuFiltre}` : ''
    openPdf(
      `/customers/${row.customer_id}/credit-pdf${lieu}`,
      `credit-${row.customer_code ?? row.customer_id}.pdf`,
    ).catch(() => {
      window.alert("Le relevé de crédit n'a pas pu être généré. Réessayez dans un instant.")
    })
  }

  const amountValue = Number(amount)
  const invalidAmount = selected !== null && (!Number.isFinite(amountValue) || amountValue <= 0)

  const totalReparti = Object.values(parFacture)
    .reduce((somme, v) => somme + (Number(v) || 0), 0)

  // Une répartition qui ne tombe pas juste ferait disparaître la différence :
  // le serveur la refuse, autant le dire avant l'envoi.
  const ecartVentilation =
    Object.keys(parFacture).length > 0 &&
    Math.abs(totalReparti - (Number(amount) || 0)) > 0.001

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-ink">Crédits clients</h1>
        <p className="text-sm text-muted">
          Créances par ancienneté, relevé de compte et encaissement.
        </p>
      </div>

      {successMessage ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-line bg-ok-bg px-3 py-2 text-sm text-ok">
          <span>{successMessage}</span>
          <span className="flex items-center gap-2">
            {dernierBon ? (
              <Button variant="outline" size="sm" onClick={() => telechargerBon(dernierBon)}>
                <FileDown className="h-4 w-4" />
                Bon de règlement {dernierBon.reference}
              </Button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setSuccessMessage(null)
                setDernierBon(null)
              }}
              aria-label="Fermer"
            >
              <X className="h-4 w-4" />
            </button>
          </span>
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardBody>
            <p className="text-xs font-medium text-muted">Total dû</p>
            <p className="text-2xl font-semibold text-bad">{money(totalDue)} DH</p>
          </CardBody>
        </Card>
        <Card>
          <CardBody>
            <p className="text-xs font-medium text-muted">Dont plus de 60 jours</p>
            <p className={`text-2xl font-semibold ${overdue > 0 ? 'text-warn' : 'text-ok'}`}>{money(overdue)} DH</p>
          </CardBody>
        </Card>
        <Card>
          <CardBody>
            <p className="text-xs font-medium text-muted">Clients concernés</p>
            <p className="text-2xl font-semibold text-ink">{rows.length}</p>
          </CardBody>
        </Card>
      </div>

      {/* Encaissement : une fenêtre au centre, et non un bloc inséré dans la
          page. Le formulaire poussait la liste vers le bas et obligeait à
          défiler pour retrouver le bouton. */}
      {selected ? (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label={`Encaisser ${selected.customer}`}
          onClick={(e) => {
            // Un clic hors de la fenêtre ferme, comme partout ailleurs ; un
            // clic dedans ne doit rien déclencher.
            if (e.target === e.currentTarget) setSelected(null)
          }}
        >
        <Card className="my-auto w-full max-w-4xl shadow-xl">
          <CardHeader
            title={`Encaisser — ${selected.customer}`}
            hint={`Encours : ${money(selected.total_due)} DH`}
            action={
              <div className="flex items-center gap-1">
                <Button variant="outline" size="sm" onClick={() => imprimerReleve(selected)} title="Imprimer le relevé de crédit : factures dues et articles">
                  <Printer className="h-4 w-4" />
                  Imprimer le crédit
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setSelected(null)} aria-label="Fermer">
                  <X className="h-4 w-4" />
                </Button>
              </div>
            }
          />
          <CardBody className="max-h-[80vh] space-y-4 overflow-y-auto">
            {collect.isError ? (
              <p className="rounded border border-line bg-bad-bg px-3 py-2 text-sm text-bad">
                {errorMessage(collect.error, 'Encaissement impossible.')}
              </p>
            ) : null}

            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Field label="Montant (DH)" htmlFor="cc-amount">
                <div className="flex gap-2">
                  <Input
                    id="cc-amount"
                    type="number"
                    min={0}
                    step={0.01}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className={cn('text-right', invalidAmount ? 'border-bad' : '')}
                  />
                  <Button variant="outline" onClick={() => setAmount(String(selected.total_due))} title="Solder">
                    Tout
                  </Button>
                </div>
              </Field>
              <Field label="Méthode de paiement" htmlFor="cc-method">
                <Select id="cc-method" value={methodId} onChange={(e) => setMethodId(Number(e.target.value))}>
                  <option value={0}>— Choisir —</option>
                  {methods.map((m) => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Date" htmlFor="cc-date">
                <Input id="cc-date" type="date" value={receivedAt} onChange={(e) => setReceivedAt(e.target.value)} />
              </Field>
              <Field label="Note" htmlFor="cc-note">
                <Input id="cc-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Précision…" />
              </Field>
            </div>

            {estEffet ? (
              <CustomerChequePanel
                value={cheque}
                onChange={setCheque}
                customerName={selected.customer}
                instrument={instrument}
              />
            ) : null}

            {/* Règlement facture par facture. Sans sélection, le versement
                réduit l'encours global, comme auparavant. */}
            {facturesDues.length > 0 ? (
              <div className="rounded border border-line">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2">
                  <span className="text-sm font-medium text-ink">
                    Affecter à des factures ({facturesDues.length} due{facturesDues.length > 1 ? 's' : ''})
                  </span>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        // Solder au plus juste : on remplit les factures les
                        // plus anciennes tant que le montant encaissé suffit.
                        let reste = Number(amount)
                        const suivant: Record<number, string> = {}
                        for (const f of facturesDues) {
                          if (reste <= 0) break
                          const part = Math.min(reste, f.remaining)
                          suivant[f.id] = part.toFixed(2)
                          reste = Math.round((reste - part) * 100) / 100
                        }
                        setParFacture(suivant)
                      }}
                    >
                      Répartir automatiquement
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setParFacture({})}>
                      Tout décocher
                    </Button>
                  </div>
                </div>
                <div className="max-h-64 overflow-y-auto">
                  {facturesDues.map((f) => {
                    const coche = parFacture[f.id] !== undefined
                    return (
                      <div key={f.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2 last:border-0">
                        <input
                          type="checkbox"
                          checked={coche}
                          aria-label={`Régler ${f.reference}`}
                          onChange={(e) =>
                            setParFacture((prev) => {
                              const suivant = { ...prev }
                              if (e.target.checked) suivant[f.id] = f.remaining.toFixed(2)
                              else delete suivant[f.id]
                              return suivant
                            })
                          }
                        />
                        <span className="mono text-sm text-muted">{f.reference}</span>
                        <span className="text-xs text-faint">{f.date ?? ''}</span>
                        <span className="ml-auto text-sm text-muted">
                          reste {money(f.remaining)} DH
                        </span>
                        <Input
                          type="number"
                          min={0}
                          max={f.remaining}
                          step={0.01}
                          disabled={!coche}
                          value={parFacture[f.id] ?? ''}
                          onChange={(e) => setParFacture((prev) => ({ ...prev, [f.id]: e.target.value }))}
                          className="w-28 text-right"
                          aria-label={`Montant affecté à ${f.reference}`}
                        />
                      </div>
                    )
                  })}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2 text-sm">
                  <span className="text-muted">Réparti</span>
                  <span className={cn('tabular font-medium', ecartVentilation ? 'text-bad' : 'text-ink')}>
                    {money(totalReparti)} / {money(Number(amount) || 0)} DH
                  </span>
                </div>
              </div>
            ) : null}

            {ecartVentilation ? (
              <p className="rounded border border-line bg-bad-bg px-3 py-2 text-sm text-bad">
                La répartition doit égaler le montant encaissé, sinon la différence disparaîtrait
                sans trace. Ajustez les montants ou le total.
              </p>
            ) : null}

            <div className="flex gap-2">
              <Button
                onClick={() => collect.mutate()}
                disabled={collect.isPending || invalidAmount || !canCollect || !methodId || ecartVentilation}
              >
                <HandCoins className="h-4 w-4" />
                {collect.isPending ? 'Enregistrement…' : 'Encaisser'}
              </Button>
              <Button variant="ghost" onClick={() => setSelected(null)}>Fermer</Button>
            </div>

            {/* Relevé du client */}
            {statement && statement.entries.length > 0 ? (
              <div>
                <p className="mb-2 text-sm font-medium text-ink">
                  Relevé de compte — plafond {money(statement.credit_limit)} DH
                  {statement.is_blocked ? <Badge tone="bad" className="ml-2">Bloqué</Badge> : null}
                </p>
                <div className="max-h-72 overflow-auto rounded border border-line">
                  <TableauExportable>
                    <thead>
                      <tr className="border-b border-line text-left text-muted">
                        <th className="px-4 py-2 font-medium">Date</th>
                        <th className="px-4 py-2 font-medium">Opération</th>
                        <th className="px-4 py-2 font-medium">Note</th>
                        <th className="px-4 py-2 text-right font-medium">Montant</th>
                        <th className="px-4 py-2 text-right font-medium">Encours après</th>
                        <th className="px-4 py-2" />
                      </tr>
                    </thead>
                    <tbody>
                      {statement.entries.map((e, i) => {
                        const label = LEDGER_LABELS[e.type] ?? { label: e.type, tone: 'neutral' as const }
                        return (
                          <tr key={i} className="border-b border-line last:border-0">
                            <td className="px-4 py-2 text-muted">{e.date ?? '—'}</td>
                            <td className="px-4 py-2"><Badge tone={label.tone}>{label.label}</Badge></td>
                            <td className="px-4 py-2 text-muted">{e.note ?? ''}</td>
                            <td className={`tabular px-4 py-2 text-right font-medium ${e.amount > 0 ? 'text-warn' : 'text-ok'}`}>
                              {e.amount > 0 ? '+' : ''}{money(e.amount)}
                            </td>
                            <td className="tabular px-4 py-2 text-right text-ink">{money(e.balance_after)}</td>
                            <td className="px-4 py-2 text-right">
                              {/* Un règlement a son bon : il se retrouve ici,
                                  des mois après, sans refaire l'opération. */}
                              {e.payment_id ? (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  aria-label={`Bon de règlement ${e.note ?? ''}`}
                                  title="Télécharger le bon de règlement"
                                  onClick={() =>
                                    telechargerBon({
                                      id: e.payment_id as number,
                                      reference: e.note ?? `reglement-${e.payment_id}`,
                                    })
                                  }
                                >
                                  <FileDown className="h-4 w-4 text-sky" />
                                </Button>
                              ) : null}
                              {/* Une écriture issue d'une facture ou d'un
                                  règlement se défait par son document : le
                                  bouton n'apparaît pas, il serait refusé. */}
                              {!e.from_document && canCollect ? (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  aria-label="Supprimer cette écriture"
                                  onClick={() => { setErreurSuppression(null); setAConfirmer(e) }}
                                >
                                  <Trash2 className="h-4 w-4 text-bad" />
                                </Button>
                              ) : null}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </TableauExportable>
                </div>
              </div>
            ) : null}
          </CardBody>
        </Card>
        </div>
      ) : null}

      {/* Le meme client peut devoir a plusieurs points de vente : c'est la
          repartition, pas le total, qui dit a qui reclamer quoi. */}
      {vueParLieu && (meta?.by_warehouse.length ?? 0) > 0 ? (
        <SectionPliante
          titre="Crédit par lieu"
          cle="credits-par-lieu"
          hint={`${money(meta?.total_due ?? 0)} DH au total`}
          bodyClassName="p-0"
        >
            <div className="overflow-x-auto">
              <TableauExportable>
                <thead>
                  <tr className="border-b border-line text-left text-muted">
                    <th className="px-5 py-3 font-medium">Lieu</th>
                    <th className="px-5 py-3 text-right font-medium">Reste dû</th>
                    <th className="px-5 py-3 text-right font-medium">Part</th>
                  </tr>
                </thead>
                <tbody>
                  {meta?.by_warehouse.map((l) => (
                    <tr key={l.code} className="border-b border-line last:border-0">
                      <td className="px-5 py-3 text-ink">{l.code}</td>
                      <td className="tabular px-5 py-3 text-right font-semibold text-bad">
                        {money(l.due)} DH
                      </td>
                      <td className="tabular px-5 py-3 text-right text-faint">
                        {(meta?.total_due ?? 0) > 0
                          ? `${Math.round((l.due / (meta?.total_due ?? 1)) * 100)} %`
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-line bg-sky-soft/30">
                    <td className="px-5 py-3 font-semibold text-ink">Total</td>
                    <td className="tabular px-5 py-3 text-right font-semibold text-ink">
                      {money(meta?.total_due ?? 0)} DH
                    </td>
                    <td />
                  </tr>
                </tfoot>
              </TableauExportable>
            </div>
        </SectionPliante>
      ) : null}

      <SectionPliante
        titre="Créances par ancienneté"
        cle="creances-par-anciennete"
        bodyClassName="p-0"
        hint={
          actif
            ? `${resultats.length} sur ${rows.length}`
            : rows.length > 0
              ? `${rows.length} client(s)`
              : undefined
        }
        action={
          <div className="flex items-center gap-2">
            {vueParLieu ? (
              <Select
                aria-label="Filtrer par lieu"
                value={lieuFiltre || ''}
                onChange={(e) => setLieuFiltre(Number(e.target.value))}
                className="w-52"
              >
                <option value="">Tous les lieux</option>
                {lieux.map((w) => (
                  <option key={w.id} value={w.id}>{w.code} · {w.name}</option>
                ))}
              </Select>
            ) : null}
            <SearchInput value={terme} onChange={setTerme} placeholder="Client…" />
          </div>
        }
      >
          {isLoading ? (
            <p className="p-5 text-sm text-muted">Chargement…</p>
          ) : resultats.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted">
              {actif
                ? 'Aucun client ne correspond à cette recherche.'
                : 'Aucune créance en cours — tout est réglé. ✓'}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <TableauExportable>
                <thead>
                  <tr className="border-b border-line text-left text-muted">
                    <th className="px-5 py-3 font-medium">Client</th>
                    {vueParLieu ? <th className="px-5 py-3 font-medium">Lieu</th> : null}
                    <th className="px-5 py-3 text-right font-medium">0 – 30 j</th>
                    <th className="px-5 py-3 text-right font-medium">31 – 60 j</th>
                    <th className="px-5 py-3 text-right font-medium">61 – 90 j</th>
                    <th className="px-5 py-3 text-right font-medium">+ 90 j</th>
                    <th className="px-5 py-3 text-right font-medium">Total dû</th>
                    <th className="px-5 py-3 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {resultats.map((r) => (
                    <tr key={r.customer_id} className="border-b border-line last:border-0">
                      <td className="px-5 py-3">
                        <Link to={`/clients/${r.customer_id}`} className="text-ink hover:text-sky hover:underline">
                          {r.customer}
                        </Link>
                        <span className="ml-2 text-xs text-faint">
                          {r.invoices} facture(s)
                        </span>
                      </td>
                      {vueParLieu ? (
                        <td className="px-5 py-3">
                          {r.by_warehouse.map((l) => (
                            <span key={l.code} className="mr-3 whitespace-nowrap text-xs">
                              <span className="text-muted">{l.code}</span>{' '}
                              <span className="tabular font-medium text-ink">{money(l.due)}</span>
                            </span>
                          ))}
                        </td>
                      ) : null}
                      <td className="tabular px-5 py-3 text-right text-muted">{money(r.bucket_0_30)}</td>
                      <td className="tabular px-5 py-3 text-right text-muted">{money(r.bucket_31_60)}</td>
                      <td className="tabular px-5 py-3 text-right text-warn">{money(r.bucket_61_90)}</td>
                      <td className="tabular px-5 py-3 text-right text-bad">{money(r.bucket_over_90)}</td>
                      <td className="tabular px-5 py-3 text-right font-semibold text-ink">{money(r.total_due)} DH</td>
                      <td className="px-5 py-3 text-right">
                        <div className="flex items-center justify-end gap-1">
                          {/* Le relevé imprimé est ce qu'on remet au client
                              pour lui réclamer son dû : factures et articles. */}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => imprimerReleve(r)}
                            title="Imprimer le relevé de crédit"
                            aria-label={`Imprimer le crédit de ${r.customer}`}
                          >
                            <Printer className="h-4 w-4" />
                          </Button>
                          {canCollect ? (
                            <Button variant="outline" size="sm" onClick={() => openCollect(r)}>
                              <HandCoins className="h-4 w-4" />
                              Encaisser
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableauExportable>
            </div>
          )}
      </SectionPliante>

      <HistoriqueReglements />

      {erreurSuppression ? (
        <p className="rounded border border-line bg-bad-bg px-3 py-2 text-sm text-bad">{erreurSuppression}</p>
      ) : null}

      <ConfirmDialog
        open={aConfirmer !== null}
        title="Supprimer cette écriture"
        message={
          <>
            Supprimer l'écriture de <strong>{aConfirmer ? money(aConfirmer.amount) : ''} DH</strong>
            {aConfirmer?.note ? <> « {aConfirmer.note} »</> : null} ? L'encours du client et les
            soldes suivants du relevé seront recalculés. Cette opération est définitive.
          </>
        }
        confirmLabel="Supprimer"
        danger
        isPending={supprimerEcriture.isPending}
        onConfirm={() => aConfirmer && supprimerEcriture.mutate(aConfirmer.id)}
        onCancel={() => setAConfirmer(null)}
      />
    </div>
  )
}
