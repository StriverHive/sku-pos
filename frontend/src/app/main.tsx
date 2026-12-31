import { KistiPage } from '../pages/sales/Installments';
import { Features } from '../pages/setup/Features';
import { PaymentChecks } from '../pages/sales/PaymentChecks';
import { OffersPage, OfferReport } from '../pages/sales/Offers';
import { CustomerReport } from '../pages/reports/CustomerReport';
import { Rules } from '../pages/setup/Rules';
import { StrictMode, useEffect, useState, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { CustomerScreen } from '../pages/sales/CustomerScreen';
import './style.css';
import { Backups } from '../pages/setup/Backups';
import { PaymentMethods } from '../pages/setup/PaymentMethods';
import { Branches } from '../pages/setup/Branches';
import { Transfers } from '../pages/inventory/Transfers';
import { Foundation } from '../pages/setup/Foundation';
import { SetupWizard } from '../components/SetupWizard';
import { DialogHost } from '../components/Dialog';
import { Search, SearchButton } from '../components/Search';
import { api, userName, type POSummary, type Settings, setCurrency, currency } from './api';
import { StockCount } from '../pages/inventory/StockCount';
import { Purchasing } from '../pages/purchasing/Purchasing';
import { Dashboard } from '../pages/Dashboard';
import { Sell } from '../pages/sales/Sell';
import { GoodsReceived, QuickPurchase } from '../pages/purchasing/Receive';
import { Products } from '../pages/inventory/Products';
import { Setup } from '../pages/setup/Setup';
import { Sales } from '../pages/sales/Sales';
import { Returns } from '../pages/sales/Returns';
import { StockHistory } from '../pages/inventory/History';
import { Expiry } from '../pages/inventory/Batches';
import { SupplierBills, SupplierReturns, Suppliers } from '../pages/purchasing/Payables';
import { Accounts, Expenses, Opening, Owner, ProfitLoss, CounterReport } from '../pages/accounts/Money';
import { Drawer, DrawerPill, TillPicker } from '../pages/accounts/Drawer';
import { HeldReport } from '../pages/sales/Holds';
import { WeighingReport, WeighLabel } from '../pages/sales/Weigh';
import { ApprovalsReport } from '../pages/sales/Approvals';
import { OfflineBills } from '../pages/sales/OfflineBills';
import { BranchMoney } from '../pages/accounts/BranchMoney';
import { Customers } from '../pages/sales/Customers';
import { BalanceSheet } from '../pages/reports/BalanceSheet';
import { CashFlow } from '../pages/reports/CashFlow';
import { Accountant } from '../pages/reports/Accountant';
import { CloseBooks } from '../pages/accounts/CloseBooks';
import { Vat } from '../pages/reports/Vat';
import { Loans, OtherIncome } from '../pages/accounts/Loans';
import { ChartOfAccounts, DepartmentProfit } from '../pages/reports/Departments';
import { Devices, NotApproved } from '../pages/setup/ScanShop';
import { Shopper } from '../pages/shop/Shopper';
import { ScanGoReport } from '../pages/sales/ScanGo';
import { LabelsPage } from '../pages/inventory/Labels';
import { WhatToBuy, ReorderReport } from '../pages/purchasing/Reorder';
import { Automations } from '../pages/setup/Automations';
import { CostChanges, PricesWaiting } from '../pages/inventory/Prices';

// Line icons (24px grid, 1.5 stroke), one per module.
const ICONS: Record<string, string> = {
  dashboard: 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z',
  pos: 'M3 4h2l2.5 11h11L21 7H6.2M9 20h.01M18 20h.01',
  returns: 'M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3',
  sales: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  purchasing: 'M3 7h13v10H3zM16 10h3l2 3v4h-5M7 18.5a1.5 1.5 0 1 0 0 .01M17 18.5a1.5 1.5 0 1 0 0 .01',
  inventory: 'M12 3 3 7.5l9 4.5 9-4.5zM3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5',
  money: 'M3 7h18v12H3zM3 7l13-3v3M17 13h.01',
  reports: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  setup: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M16 4v4M10 10v4M18 16v4',
};
const Icon = ({ name }: { name: string }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICONS[name]} /></svg>
);

type Item = { key: string; label: string; page: ComponentType<{ sub: string }> };
type Group = { key: string; label: string; items: Item[] };
const one = (key: string, label: string, page: Item['page']): Group => ({ key, label, items: [{ key, label, page }] });
const NAV: Group[] = [
  one('dashboard', 'Dashboard', Dashboard),
  one('pos', 'Sell', Sell),
  one('returns', 'Returns & exchanges', Returns),
  { key: 'sales', label: 'Sales', items: [
    { key: 'sales', label: 'Bills', page: Sales },
    { key: 'held-bills', label: 'Held bills', page: HeldReport },
    { key: 'weigh-label', label: 'Weigh & label', page: WeighLabel },
    { key: 'till-approvals', label: 'Approvals at the till', page: ApprovalsReport },
    { key: 'customers', label: 'Customers', page: Customers },
    { key: 'installments', label: 'Installments', page: KistiPage },
    { key: 'payment-checks', label: 'Payments to check', page: PaymentChecks },
    { key: 'offline-bills', label: 'Offline bills', page: OfflineBills },
    { key: 'offers', label: 'Offers', page: OffersPage },
  ] },
  { key: 'purchasing', label: 'Buying', items: [
    { key: 'what-to-buy', label: 'What to buy', page: WhatToBuy },
    { key: 'purchase-orders', label: 'Purchase orders', page: Purchasing },
    { key: 'quick-purchase', label: 'Quick purchase', page: QuickPurchase },
    { key: 'goods-received', label: 'Deliveries received', page: GoodsReceived },
    { key: 'cost-changes', label: 'Cost changes', page: CostChanges },
    { key: 'supplier-bills', label: 'Supplier bills', page: SupplierBills },
    { key: 'supplier-returns', label: 'Returns to suppliers', page: SupplierReturns },
    { key: 'suppliers', label: 'Suppliers & payments', page: Suppliers },
  ] },
  { key: 'inventory', label: 'Stock', items: [
    { key: 'products', label: 'Products', page: Products },
    { key: 'stock-count', label: 'Stock count', page: StockCount },
    { key: 'transfers', label: 'Transfers', page: Transfers },
    { key: 'expiry', label: 'Expiry', page: Expiry },
    { key: 'labels', label: 'Labels to print', page: LabelsPage },
    { key: 'prices-waiting', label: 'Prices waiting', page: PricesWaiting },
    { key: 'stock-history', label: 'Stock history', page: StockHistory },
  ] },
  { key: 'money', label: 'Money', items: [
    { key: 'cash', label: 'Cash drawer', page: Drawer },
    { key: 'expenses', label: 'Expenses', page: Expenses },
    { key: 'other-income', label: 'Other income', page: OtherIncome },
    { key: 'accounts', label: 'Bank & wallets', page: Accounts },
    { key: 'owner', label: 'Owner in / out', page: Owner },
    { key: 'loans', label: 'Loans', page: Loans },
    { key: 'between-branches', label: 'Between branches', page: BranchMoney },
  ] },
  { key: 'reports', label: 'Reports', items: [
    { key: 'profit-loss', label: 'Profit & Loss', page: ProfitLoss },
    { key: 'department-profit', label: 'Profit by department', page: DepartmentProfit },
    { key: 'counter-report', label: 'Branches & counters', page: CounterReport },
    { key: 'customer-report', label: 'Customers', page: CustomerReport },
    { key: 'offer-report', label: 'Offers', page: OfferReport },
    { key: 'weighing', label: 'Weighing', page: WeighingReport },
    { key: 'scan-go', label: 'Scan & go', page: ScanGoReport },
    { key: 'reorder-report', label: 'Suggested vs ordered', page: ReorderReport },
    { key: 'vat', label: 'VAT', page: Vat },
    { key: 'cash-flow', label: 'Cash flow', page: CashFlow },
    { key: 'balance-sheet', label: 'Balance sheet', page: BalanceSheet },
    { key: 'accountant', label: 'For your accountant', page: Accountant },
  ] },
  { key: 'setup', label: 'Setup', items: [
    { key: 'shop', label: 'Shop details', page: () => <Setup tab="shop" /> },
    { key: 'structure', label: 'Product structure', page: () => <Setup tab="structure" /> },
    { key: 'rules', label: 'Rules', page: Rules },
    { key: 'features', label: 'Features', page: Features },
    { key: 'automations', label: 'Automations', page: Automations },
    { key: 'branches', label: 'Branches & counters', page: Branches },
    { key: 'foundation', label: 'Foundation', page: Foundation },
    { key: 'payment-methods', label: 'Payment methods', page: PaymentMethods },
    { key: 'devices', label: 'Devices', page: Devices },
    { key: 'backups', label: 'Backups', page: Backups },
    { key: 'chart-of-accounts', label: 'Account list', page: ChartOfAccounts },
    { key: 'opening', label: 'Starting balances', page: Opening },
    { key: 'close-month', label: 'Lock past months', page: CloseBooks },
  ] },
];
const ALL = NAV.flatMap((gr) => gr.items.map((it) => ({ ...it, group: gr.key })));

// The address is "#page/rest", e.g. #purchase-orders/view/12. The rest goes to the page.
const read = () => {
  const [key, ...rest] = decodeURIComponent(location.hash.slice(1)).split('/');
  return { item: ALL.find((i) => i.key === key) ?? ALL.find((i) => i.key === 'pos')!, sub: rest.join('/') };
};

function App() {
  const [{ item, sub }, setRoute] = useState(read);
  const [open, setOpen] = useState<Record<string, boolean>>({ [item.group]: true });
  const [shop, setShop] = useState<Settings | null>(null);
  const [waiting, setWaiting] = useState(0);
  const [now, setNow] = useState(new Date());
  const [user, setUser] = useState(userName.get());
  const [till, setTill] = useState(false);
  // Any request that fails without its own handling shows here, so an empty page never hides an error.
  const [failed, setFailed] = useState('');
  const [searching, setSearching] = useState<string | null>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearching(''); } };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, []);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const f = (e: PromiseRejectionEvent) => {
      if (location.hash.startsWith('#pos') && e.reason?.status === 0) { e.preventDefault(); return; } // the till's own offline bar says it
      setFailed(e.reason instanceof Error ? e.reason.message : String(e.reason)); e.preventDefault(); };
    addEventListener('unhandledrejection', f); return () => removeEventListener('unhandledrejection', f);
  }, []);
  useEffect(() => setFailed(''), [item.key, sub]);
  useEffect(() => {
    api<Settings>('/settings').then(setShop);
    api<POSummary[]>('/purchase-orders?status=open').then((r) => setWaiting(r.filter((p) => p.status !== 'draft').length));
  }, [item.key, sub]);
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(t); }, []);
  useEffect(() => {
    const f = () => { const r = read(); setRoute(r); setOpen((o) => ({ ...o, [r.item.group]: true })); };
    addEventListener('hashchange', f); return () => removeEventListener('hashchange', f);
  }, []);
  // Full-screen till: hide the menu on the POS page; Esc brings it back.
  useEffect(() => {
    document.body.classList.toggle('till', till && item.key === 'pos');
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setTill(false); };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [till, item.key]);

  const Page = item.page;
  return (
    <>
      <aside>
        <div className="brand">SKU POS</div>
        <div className="shop">{shop?.name}</div>
        <SearchButton onOpen={setSearching} />
        <nav>
          {NAV.map((gr) => {
            const single = gr.items.length === 1 && gr.key !== 'sales';
            const here = gr.key === item.group;
            return (
              <div key={gr.key} className="nav-group">
                <button className={'nav-row' + (single && here ? ' on' : '') + (!single && here ? ' in' : '')}
                  aria-expanded={single ? undefined : !!open[gr.key]} aria-current={single && here ? 'page' : undefined}
                  onClick={() => { if (single) location.hash = gr.key; else setOpen((o) => ({ ...o, [gr.key]: !o[gr.key] })); }}>
                  <Icon name={gr.key} /><span className="grow">{gr.label}</span>
                  {!single && <span className={'caret' + (open[gr.key] ? ' up' : '')} aria-hidden="true" />}
                </button>
                {!single && open[gr.key] && gr.items.map((it) => (
                  <button key={it.key} className={'nav-sub' + (it.key === item.key ? ' on' : '')} aria-current={it.key === item.key ? 'page' : undefined}
                    onClick={() => { location.hash = it.key; }}>
                    <span className="grow">{it.label}</span>
                    {it.key === 'purchase-orders' && waiting > 0 && <span className="count" title={`${waiting} orders waiting for delivery`}>{waiting}</span>}
                  </button>
                ))}
              </div>
            );
          })}
        </nav>
        <label className="foot">Your name, printed on documents
          <input value={user} placeholder="e.g. Sumi" onChange={(e) => { setUser(e.target.value); userName.set(e.target.value); }} />
        </label>
        <div className="foot">{now.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: currency.tz })}
          {' · '}{now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: currency.tz })}</div>
      </aside>
      <main>
        {item.key === 'pos' && (
          <div className="till-bar">
            <TillPicker />
            <DrawerPill />
            <button onClick={() => { location.hash = 'returns'; }}>Return / exchange</button>
            <button onClick={() => setTill(!till)}>{till ? 'Show menu (Esc)' : 'Full-screen till'}</button>
          </div>
        )}
        {failed && (
          <div className="load-error" role="alert">
            <span className="grow">Couldn't load everything on this page: {failed}</span>
            <button onClick={() => { setFailed(''); setRetry((n) => n + 1); }}>Try again</button>
            <button className="link" onClick={() => setFailed('')}>Dismiss</button>
          </div>
        )}
        <Page key={`${item.key}/${sub}/${retry}`} sub={sub} />
      </main>
      {searching !== null && <Search initial={searching} pages={ALL.map((i) => ({ key: i.key, label: i.label, group: NAV.find((g) => g.key === i.group)!.label }))} onClose={() => setSearching(null)} />}
      <DialogHost />
      <SetupWizard />
    </>
  );
}

// Who opens the page decides what it shows: the shopper page (#shop, or a shop scanner), the approval code on a
// device the shop has not approved (Setup → Features → Approved devices), else the system.
const show = (el: React.ReactNode) => createRoot(document.getElementById('root')!).render(<StrictMode>{el}</StrictMode>);
(async () => {
  if (location.hash.startsWith('#shop')) return show(<Shopper />);
  const h = await fetch('/api/devices/hello').then((r) => r.json()).catch(() => null) as { lock: boolean; approved: boolean; kind: string | null; code: string | null } | null;
  if (h?.lock && !h.approved) return show(<NotApproved code={h.code} />);
  if (h?.kind === 'scanner') return show(<Shopper />);
  // The shop's currency is needed by every amount on screen, so it loads before the first render.
  await api<Settings>('/settings').then(setCurrency).catch(() => {}); // from the till's own copy when the server is down
  // Offline till: the page itself kept on this computer, so it opens again without the server. Browsers allow
  // this only on https, on the server computer itself, or on a counter set up with Setup → Features → Offline till.
  if (isSecureContext && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  // The customer display is its own window with no menu (Setup → Features → Customer display).
  show(location.hash === '#customer-screen' ? <CustomerScreen /> : <App />);
})();
