// Profit by department (cost centers), and the chart of accounts.
import { askText } from '../../components/Dialog';
import { useEffect, useState } from 'react';
import { api, tk, today, type Account } from '../../app/api';
import { monthPeriod, PeriodPicker, type Period } from '../../components/Period';

type Dept = { id: number; name: string; sales: number; returns: number; discounts: number; net_sales: number; cogs: number; gross: number; losses: number;
  total_expenses: number; other_income: number; own_profit: number; share: number; shared_part: number; profit: number };
type Report = { from: string; to: string; departments: Dept[]; shared: Omit<Dept, 'id' | 'name' | 'share' | 'shared_part' | 'profit'>; total: number };
const signed = (n: number) => (Math.abs(n) < 0.005 ? '—' : (n < 0 ? '−' : '') + tk(Math.abs(n)));
const pct = (x: number, base: number) => (base ? `${Math.round((x / base) * 1000) / 10}%` : '—');

export function DepartmentProfit() {
  const [period, setPeriod] = useState<Period>(monthPeriod(today().slice(0, 7)));
  const [r, setR] = useState<Report | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api<Report>(`/accounting/departments?from=${period.from}&to=${period.to}`).then(setR).catch((e) => setErr(e.message)); }, [period.from, period.to]);
  if (!r) return err ? <div className="err">{err}</div> : null;
  const d = r.departments;
  const sum = (k: keyof Dept) => d.reduce((t, x) => t + (x[k] as number), 0);
  const cell = (n: number, minus?: boolean) => (minus && Math.abs(n) >= 0.005 ? `(${tk(n)})` : signed(n));
  const row = (label: string, k: keyof Dept, opts: { cls?: string; minus?: boolean; shared?: number } = {}) => (
    <tr className={opts.cls ?? ''}><td className={opts.cls ? '' : 'indent'}>{label}</td>
      {d.map((x) => <td key={x.id} className="r">{cell(x[k] as number, opts.minus)}</td>)}
      <td className="r muted">{opts.shared === undefined ? '' : cell(opts.shared, opts.minus)}</td>
      <td className="r">{cell(sum(k) + (opts.shared ?? 0), opts.minus)}</td></tr>);

  return (
    <>
      <div className="spread page-head no-print"><h1>Profit by department</h1>
        <div className="row tight"><PeriodPicker value={period} onChange={setPeriod} /><button onClick={() => print()}>Print</button></div></div>
      <div className="card flush">
        <h2 className="pad">{period.label}</h2>
        {d.length === 0 ? <div className="empty">No sales or expenses in this period</div> : <table className="pl">
          <thead><tr><th /> {d.map((x) => <th key={x.id} className="r">{x.name}</th>)}<th className="r">Shared</th><th className="r">Whole shop</th></tr></thead>
          <tbody>
            {row('Net sales', 'net_sales', { cls: 'sub', shared: r.shared.net_sales })}
            {row('Cost of goods sold', 'cogs', { minus: true, shared: r.shared.cogs })}
            {row('Gross profit', 'gross', { cls: 'sub', shared: r.shared.gross })}
            <tr><td className="indent muted">Margin</td>{d.map((x) => <td key={x.id} className="r muted">{pct(x.gross, x.net_sales)}</td>)}<td /><td className="r muted">{pct(sum('gross') + r.shared.gross, sum('net_sales') + r.shared.net_sales)}</td></tr>
            {row('Stock losses', 'losses', { minus: true, shared: r.shared.losses })}
            {row('Own expenses', 'total_expenses', { minus: true, shared: r.shared.total_expenses })}
            {row('Other income', 'other_income', { shared: r.shared.other_income })}
            {row('Own profit', 'own_profit', { cls: 'sub', shared: r.shared.own_profit })}
            <tr><td className="indent">Share of shared costs <span className="muted">(by sales)</span></td>
              {d.map((x) => <td key={x.id} className="r">{signed(x.shared_part)}<div className="muted">{x.share}%</div></td>)}<td /><td /></tr>
            <tr className="grand"><td>Profit</td>{d.map((x) => <td key={x.id} className={'r ' + (x.profit < 0 ? 'bad-text' : '')}>{signed(x.profit)}</td>)}
              <td /><td className="r">{signed(r.total)}</td></tr>
          </tbody>
        </table>}
        <p className="muted pad">Each sale counts in the department of its product's category (Setup → Product structure). Shared costs such as rent and electricity are spread by each department's share of sales.
          The whole-shop profit equals Profit &amp; Loss.</p>
      </div>
    </>
  );
}

const GROUPS: { type: string; title: string; credit: boolean }[] = [
  { type: 'asset', title: 'What the shop has', credit: false }, { type: 'liability', title: 'What the shop owes', credit: true },
  { type: 'equity', title: "Owner's share", credit: true }, { type: 'income', title: 'Income', credit: true }, { type: 'expense', title: 'Expenses', credit: false },
];
const KINDS = [['bank', 'Bank account'], ['mobile', 'Mobile wallet'], ['card', 'Card machine'], ['cash', 'Cash box'], ['expense', 'Expense category'], ['income', 'Income kind']] as const;

export function ChartOfAccounts() {
  const [list, setList] = useState<Account[]>([]);
  const [hidden, setHidden] = useState(false);
  const [kind, setKind] = useState<string>('bank');
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const load = () => api<Account[]>('/accounts').then(setList);
  useEffect(() => { load(); }, []);
  const run = async (p: Promise<unknown>) => { try { setErr(''); await p; load(); } catch (e) { setErr((e as Error).message); } };

  return (
    <>
      <div className="spread page-head"><h1>Account list</h1>
        <label className="row tight no-print"><input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} /> Show hidden accounts</label></div>
      <p className="muted" style={{ marginTop: -8 }}>Every account the books use. Locked accounts are kept by the system; your own can be renamed or hidden. Click an account to see its entries.</p>
      {err && <div className="err" role="alert">{err}</div>}
      <div className="cols">
        <div>{GROUPS.map((g) => {
          const rows = list.filter((a) => a.type === g.type && (hidden || a.is_active));
          const total = rows.reduce((t, a) => t + Number(a.balance), 0) * (g.credit ? -1 : 1);
          return (
            <div key={g.type} className="card flush">
              <div className="spread pad"><b>{g.title}</b><span className="muted">{signed(Math.round(total * 100) / 100)}</span></div>
              <table>
                <tbody>{rows.map((a) => (
                  <tr key={a.id} className={'click' + (a.is_active ? '' : ' void')} onClick={() => { location.hash = `accounts/${a.id}`; }}>
                    <td className="mono" style={{ width: 72 }}>{a.code}</td>
                    <td>{a.name}{a.system ? <span className="muted"> · locked</span> : null}{!a.is_active && <span className="muted"> · hidden</span>}</td>
                    <td className="r">{signed(Number(a.balance) * (g.credit ? -1 : 1))}</td>
                    <td className="r" onClick={(e) => e.stopPropagation()} style={{ width: 150 }}>{!a.system && <div className="row end tight">
                      <button className="link" onClick={async () => { const n = await askText('New name', a.name); if (n?.trim() && n !== a.name) run(api(`/accounts/${a.id}`, { name: n })); }}>Rename</button>
                      <button className="link" onClick={() => run(api(`/accounts/${a.id}`, { is_active: !a.is_active }))}>{a.is_active ? 'Hide' : 'Show'}</button>
                    </div>}</td>
                  </tr>))}</tbody>
              </table>
            </div>);
        })}</div>
        <div className="card no-print">
          <h2>Add an account</h2>
          <label className="stack">Kind<select value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="stack">Name<input value={name} maxLength={60} placeholder={kind === 'bank' ? 'e.g. City Bank current account' : ''} onChange={(e) => setName(e.target.value)} /></label>
          <button className="primary" disabled={name.trim().length < 2} onClick={() => run(api('/accounts', { name, kind }).then(() => setName('')))}>Add</button>
          {name.trim().length < 2 && <div className="muted">Type the name</div>}
          <p className="muted">Sales, stock, VAT, supplier and customer accounts are posted automatically and cannot be added by hand.</p>
        </div>
      </div>
    </>
  );
}
