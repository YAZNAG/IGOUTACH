import { api, ensureCsrfCookie } from '@/lib/api'
import { downloadFile } from '@/lib/download'
import type { Category, Paginated, Product } from '@/types'

export interface ImportResult {
  created: number
  updated: number
  skipped: number
}

export interface ArticleInput {
  sku: string
  barcode: string | null
  name: string
  description: string | null
  category_id: number
  brand_id: number | null
  unit_id: number | null
  tax_rate: number | null
  is_serialized: boolean
  min_stock: number | null
  is_active: boolean
}

export interface ArticleFilters {
  search?: string
  category_id?: number
  brand_id?: number
  /** '1' actifs, '0' inactifs, absent = tous. */
  is_active?: '1' | '0'
  /** '1' avec image, '0' sans image, absent = tous. */
  has_image?: '1' | '0'
  /** Articles sans prix d'achat enregistré. */
  without_cost?: 1
  page?: number
  per_page?: number
  sort?: string
  direction?: 'asc' | 'desc'
}

export async function fetchArticles(filters: ArticleFilters = {}): Promise<Paginated<Product>> {
  const { data } = await api.get<Paginated<Product>>('/products', { params: filters })
  return data
}

export async function fetchCategoryOptions(): Promise<Category[]> {
  const { data } = await api.get<Paginated<Category>>('/categories')
  return data.data
}

export async function createArticle(input: ArticleInput): Promise<Product> {
  await ensureCsrfCookie()
  const { data } = await api.post<{ data: Product }>('/products', input)
  return data.data
}

export async function updateArticle(id: number, input: ArticleInput): Promise<Product> {
  await ensureCsrfCookie()
  const { data } = await api.put<{ data: Product }>(`/products/${id}`, input)
  return data.data
}

export async function deleteArticle(id: number): Promise<void> {
  await ensureCsrfCookie()
  await api.delete(`/products/${id}`)
}

export interface BulkDeleteResult {
  deleted: number
  blocked: { id: number; name: string; reason: string }[]
}

export async function bulkDeleteArticles(ids: number[]): Promise<BulkDeleteResult> {
  await ensureCsrfCookie()
  const { data } = await api.post<{ data: BulkDeleteResult }>('/products/bulk-delete', { ids })
  return data.data
}

export async function exportArticles(
  format: 'xlsx' | 'pdf',
  filters: ArticleFilters = {},
): Promise<void> {
  await downloadFile('/products/export', `articles.${format}`, { ...filters, format })
}

export async function importArticles(file: File): Promise<ImportResult> {
  await ensureCsrfCookie()
  const form = new FormData()
  form.append('file', file)
  const { data } = await api.post<{ data: ImportResult }>('/products/import', form)
  return data.data
}

export interface ProductDetail extends Product {
  brand?: { id: number; name: string }
  unit?: { id: number; name: string; symbol: string }
  category?: { id: number; name: string }
  cost_price: string
  created_at: string
  updated_at: string
  /** Principale en tete. Absent tant qu'aucune image n'a ete deposee. */
  images?: Array<{ id: number; url: string; is_main: boolean; position: number }>
}

export interface StockLocation {
  id: number
  warehouse_id: number
  warehouse_name: string
  quantity: number
  reserved: number
  available: number
  valuation: string | null
}

export interface StockDetail {
  product_id: number
  total_quantity: number
  total_reserved: number
  total_available: number
  /** null sans « product.view_cost_price ». */
  total_valuation: string | null
  in_transit: number
  locations: StockLocation[]
}

export interface Movement {
  id: number
  product_id: number
  warehouse_id: number
  /** Absent tant que la relation n'est pas chargee par l'appelant. */
  warehouse_name: string | null
  warehouse_code: string | null
  /** Code du type de mouvement : entry, exit, transfer_in… */
  type: string | null
  quantity: number
  reference_type: string | null
  reference_id: number | null
  note: string | null
  created_at: string
  /**
   * Auteur du mouvement, ou `null`.
   *
   * Un import initial n'a pas d'auteur, et un compte supprime laisse ses
   * mouvements orphelins. Le declarer non nullable a fait tomber l'ecran des
   * le premier cas rencontre.
   */
  user: { id: number; name: string } | null
  /** Solde du lieu juste apres ce mouvement. */
  balance_after: number
  /**
   * Document d'origine, deja traduit en numero lisible par le serveur.
   *
   * `reference_type` melange des noms de classe et des chaines courtes :
   * l'ecran ne doit pas avoir a connaitre cette convention.
   */
  document: { label: string; kind: string | null; id: number | null } | null
}

/** Recapitulatif par magasin, calcule sur TOUS les mouvements. */
export interface MovementSummaryRow {
  warehouse_code: string | null
  warehouse_name: string | null
  movements: number
  entries: number
  exits: number
  balance: number
  last_movement: string | null
}

export interface MovementsPage {
  data: Movement[]
  meta: {
    current_page: number
    last_page: number
    per_page: number
    total: number
    summary: MovementSummaryRow[]
  }
}

export interface PriceInfo {
  cost_price: string
  sale_price: string
  quantity_on_hand: number
  turnover_rate: number
}

export async function fetchProductDetail(id: number): Promise<ProductDetail> {
  const { data } = await api.get<{ data: ProductDetail }>(`/products/${id}`)
  return data.data
}

export async function fetchProductStock(id: number): Promise<StockDetail> {
  const { data } = await api.get<{ data: StockDetail }>(`/products/${id}/stock`)
  return data.data
}

export interface MovementFilters {
  type?: string
  warehouse_id?: number
  date_from?: string
  date_to?: string
  limit?: number
  page?: number
  per_page?: number
}

export async function fetchProductMovements(
  id: number,
  filters?: MovementFilters,
): Promise<MovementsPage> {
  const { data } = await api.get<MovementsPage>(`/products/${id}/movements`, { params: filters })
  return data
}

// ─── Médias ────────────────────────────────────────────────────────────────

export interface ProductImage {
  id: number
  url: string
  is_main: boolean
}

export async function fetchProductImages(id: number): Promise<ProductImage[]> {
  const { data } = await api.get<{ data: ProductImage[] }>(`/products/${id}/images`)
  return data.data
}

export async function uploadProductImage(id: number, file: File): Promise<ProductImage[]> {
  const form = new FormData()
  form.append('image', file)
  const { data } = await api.post<{ data: ProductImage[] }>(`/products/${id}/images`, form)
  return data.data
}

export async function setMainProductImage(id: number, imageId: number): Promise<ProductImage[]> {
  const { data } = await api.patch<{ data: ProductImage[] }>(`/products/${id}/images/${imageId}/main`)
  return data.data
}

export async function deleteProductImage(id: number, imageId: number): Promise<ProductImage[]> {
  const { data } = await api.delete<{ data: ProductImage[] }>(`/products/${id}/images/${imageId}`)
  return data.data
}

// ─── Statistiques & historique ─────────────────────────────────────────────

export interface ProductStatistics {
  product_id: number
  period: string
  sales_volume: number
  revenue: number
  average_sale_price: number
  cost_of_goods: number
  gross_margin: number
  margin_percent: number
  purchased_quantity: number
  monthly: Array<{ month: string; label: string; quantity: number; revenue: number }>
  by_warehouse: Array<{ warehouse: string; name: string; quantity: number; revenue: number }>
  top_customers: Array<{ customer: string; quantity: number; revenue: number }>
  /**
   * Prix applique mois par mois. `null` sur un mois sans vente : un prix nul
   * n'a jamais ete pratique, la courbe ne doit pas y plonger.
   *
   * `cost` est absent sans la permission « product.view_cost_price ».
   */
  price_history: Array<{
    month: string
    label: string
    min: number | null
    avg: number | null
    max: number | null
    cost?: number
  }>
  /** Chaque vente, avec le prix qui y a ete applique. */
  recent_sales: Array<{
    sale_id: number
    reference: string
    date: string
    customer: string | null
    warehouse: string | null
    quantity: number
    unit_price: number
    line_total: number
    price_type: string | null
  }>
  /** Absent sans la permission de voir les couts. */
  recent_purchases?: Array<{
    receipt_id: number
    reference: string
    date: string
    supplier: string | null
    warehouse: string | null
    quantity: number
    unit_price: number
    line_total: number
  }>
}

export type HistoryModule = 'sale' | 'quote' | 'receipt' | 'transfer' | 'inventory'

export interface ProductHistoryEntry {
  module: HistoryModule
  label: string
  date: string
  reference: string
  quantity: number
  amount: number | null
  party: string
  warehouse: string | null
  link: string
}

export async function fetchProductStatistics(id: number, period = '12m'): Promise<ProductStatistics> {
  const { data } = await api.get<{ data: ProductStatistics }>(`/products/${id}/statistics`, {
    params: { period },
  })
  return data.data
}

export async function fetchProductHistory(id: number): Promise<ProductHistoryEntry[]> {
  const { data } = await api.get<{ data: ProductHistoryEntry[] }>(`/products/${id}/history`)
  return data.data
}

/** Compteurs du catalogue (sous recherche, famille et marque). */
export interface ArticlesSummary {
  total: number
  active: number
  inactive: number
  with_image: number
  without_image: number
  image_share: number
  without_cost_price: number | null
}

export async function fetchArticlesSummary(filters: Pick<ArticleFilters, 'search' | 'category_id' | 'brand_id'>): Promise<ArticlesSummary> {
  const { data } = await api.get<{ data: ArticlesSummary }>('/products-summary', { params: filters })
  return data.data
}
