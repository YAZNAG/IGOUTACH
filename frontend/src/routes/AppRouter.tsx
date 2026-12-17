import { createBrowserRouter, Navigate } from 'react-router-dom'
import { AppLayout } from '@/components/layout/AppLayout'
import { RolesPage, UsersPage } from '@/features/access'
import { ArticlesPage, ProductDetailPage } from '@/features/articles'
import { AuditPage } from '@/features/audit'
import { LoginPage } from '@/features/auth'
import { BrandsPage } from '@/features/brands'
import { AgentImagesPage } from '@/features/agent-images/pages/AgentImagesPage'
import { AssistantPage } from '@/features/assistant/pages/AssistantPage'
import { CaissesLieuxPage, CashPage } from '@/features/cash'
import { CategoriesPage } from '@/features/categories'
import { CustomerDetailPage, CustomersPage } from '@/features/customers'
import { ExpensesPage, RecurringExpensesPage } from '@/features/expenses'
import { InventoryPage } from '@/features/inventory'
import { CustomerCreditsPage, PaymentsPage } from '@/features/payments'
import { AlertsPage, BreakdownPage, ReportsPage } from '@/features/pilotage'
import {
  CreatePurchaseOrderPage,
  EditPurchaseOrderPage,
  GoodsReceiptDetailPage,
  GoodsReceiptsListPage,
  PurchaseOrderDetailPage,
  PurchaseOrdersListPage,
  PurchasesPage,
  ReceivePurchaseOrderPage,
  SupplierCreditsPage,
} from '@/features/purchases'
import { QuotesPage, SalesPage, VenteDirectePage } from '@/features/sales'
import { TransfersPage } from '@/features/transfers'
import { PricingPage, ProductCostsPage, PurchasePricesPage } from '@/features/pricing'
import { SessionsPage } from '@/features/sessions'
import {
  BackupPage,
  DocumentSequencesPage,
  ExpenseCategoriesPage,
  GeneralSettingsPage,
  ParametresLayout,
  PaymentMethodsPage,
  TaxRatesSettingsPage,
} from '@/features/settings'
import {
  CustomerReturnsPage,
  StockEntriesPage,
  StockEntryDetailPage,
  StockExitDetailPage,
  StockExitsPage,
  MovementsJournalPage,
  StockPage,
  SupplierReturnsPage,
} from '@/features/stock'
import { SupplierDetailPage, SuppliersPage } from '@/features/suppliers'
import { UnitsPage } from '@/features/units'
import { WarehouseDetailPage, WarehousesPage } from '@/features/warehouses'
import { HomePage } from './HomePage'
import { ErrorPage } from './ErrorPage'
import { ProtectedRoute } from './ProtectedRoute'
import { PublicOnlyRoute } from './PublicOnlyRoute'

export const router = createBrowserRouter([
  {
    element: <PublicOnlyRoute />,
    errorElement: <ErrorPage />,
    children: [{ path: '/login', element: <LoginPage /> }],
  },
  {
    element: <ProtectedRoute />,
    errorElement: <ErrorPage />,
    children: [
      {
        element: <AppLayout />,
        children: [
          { path: '/', element: <HomePage /> },
          { path: '/alertes', element: <AlertsPage /> },
          { path: '/rapports', element: <ReportsPage /> },
          { path: '/chiffre-affaires', element: <BreakdownPage mesure="revenue" /> },
          { path: '/benefice', element: <BreakdownPage mesure="profit" /> },
          { path: '/stock', element: <StockPage /> },
          { path: '/mouvements', element: <MovementsJournalPage /> },
          { path: '/stock-entries', element: <StockEntriesPage /> },
          { path: '/stock-entries/:id', element: <StockEntryDetailPage /> },
          { path: '/stock-exits', element: <StockExitsPage /> },
          { path: '/stock-exits/:id', element: <StockExitDetailPage /> },
          { path: '/retours-clients', element: <CustomerReturnsPage /> },
          { path: '/retours-fournisseurs', element: <SupplierReturnsPage /> },
          { path: '/inventaire', element: <InventoryPage /> },
          { path: '/transferts', element: <TransfersPage /> },
          { path: '/achats', element: <PurchasesPage /> },
          { path: '/purchase-orders', element: <PurchaseOrdersListPage /> },
          { path: '/purchase-orders/create', element: <CreatePurchaseOrderPage /> },
          { path: '/purchase-orders/:id', element: <PurchaseOrderDetailPage /> },
          { path: '/purchase-orders/:id/edit', element: <EditPurchaseOrderPage /> },
          { path: '/purchase-orders/:id/receive', element: <ReceivePurchaseOrderPage /> },
          { path: '/goods-receipts', element: <GoodsReceiptsListPage /> },
          { path: '/goods-receipts/:id', element: <GoodsReceiptDetailPage /> },
          { path: '/supplier-credits', element: <SupplierCreditsPage /> },
          { path: '/ventes', element: <SalesPage /> },
          { path: '/ventes/directe', element: <VenteDirectePage /> },
          { path: '/devis', element: <QuotesPage /> },
          { path: '/reglements', element: <PaymentsPage /> },
          { path: '/credits-clients', element: <CustomerCreditsPage /> },
          { path: '/caisse', element: <CashPage /> },
          { path: '/caisses', element: <CaissesLieuxPage /> },
          { path: '/assistant', element: <AssistantPage /> },
          { path: '/agent-images', element: <AgentImagesPage /> },
          { path: '/categories', element: <CategoriesPage /> },
          { path: '/articles', element: <ArticlesPage /> },
          { path: '/articles/:id', element: <ProductDetailPage /> },
          { path: '/tarifs', element: <PricingPage /> },
          { path: '/couts', element: <ProductCostsPage /> },
          { path: '/prix-achat', element: <PurchasePricesPage /> },
          { path: '/unites', element: <UnitsPage /> },
          { path: '/marques', element: <BrandsPage /> },
          { path: '/fournisseurs', element: <SuppliersPage /> },
          { path: '/fournisseurs/:id', element: <SupplierDetailPage /> },
          { path: '/clients', element: <CustomersPage /> },
          { path: '/clients/:id', element: <CustomerDetailPage /> },
          { path: '/charges', element: <ExpensesPage /> },
      { path: '/charges-fixes', element: <RecurringExpensesPage /> },
          { path: '/lieux', element: <WarehousesPage /> },
          { path: '/lieux/:id', element: <WarehouseDetailPage /> },
          { path: '/utilisateurs', element: <UsersPage /> },
          { path: '/roles', element: <RolesPage /> },
          { path: '/sessions', element: <SessionsPage /> },
          { path: '/audit', element: <AuditPage /> },
          { path: '*', element: <ErrorPage /> },
          {
            path: '/parametres',
            element: <ParametresLayout />,
            children: [
              { index: true, element: <Navigate to="/parametres/general" replace /> },
              { path: 'general', element: <GeneralSettingsPage /> },
              { path: 'taux-tva', element: <TaxRatesSettingsPage /> },
              { path: 'unites', element: <UnitsPage /> },
              { path: 'marques', element: <BrandsPage /> },
              { path: 'paiements', element: <PaymentMethodsPage /> },
              { path: 'types-charge', element: <ExpenseCategoriesPage /> },
              { path: 'numerotation', element: <DocumentSequencesPage /> },
              { path: 'sauvegarde', element: <BackupPage /> },
            ],
          },
        ],
      },
    ],
  },
])
