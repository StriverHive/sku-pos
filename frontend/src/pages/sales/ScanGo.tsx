// Scan as you shop at the till: the spot check panel, finding a basket, and Reports → Scan & go.
import { Fragment, useEffect, useRef, useState } from 'react';
import { api, tk, today, type Variant, type Sticker } from '../../app/api';
import { askWeight } from './Weigh';
import { monthPeriod, PeriodPicker, type Period } from '../../components/Period';

export type Pick = { n: number; variant_id: number; name: string; options: string; unit: string; variant_unit_id: number; weighed: boolean; label: string | null };
export type OpenBasket = { id: number; basket_no: string; phone: string; customer: { id: number; name: string; phone: string; trust: string } | null; total: number; tags: string[];
  lines: { variant_unit_id: number; quantity: number; label?: string }[];
  check: { kind: 'none' | 'spot' | 'full'; done: boolean; why: string; picks: Pick[] } };
export type CheckResult = { result: 'pass' | 'mismatch'; next?: 'full'; detail?: string[]; missing?: number; lines?: OpenBasket['lines'] };

const TRUST: Record<string, string> = { new: 'New', normal: 'Normal', trusted: 'Trusted', watch: 'Watch' };
export const trustText = (b: OpenBasket) => b.customer ? `${b.customer.name} · ${TRUST[b.customer.trust] ?? b.customer.trust}` : 'No phone number';

/**
 * Spot check: the cashier scans each picked item from the bag (every piece), and weighs the weighed ones. The
 * quantities scanned are not shown beforehand, so the count is honest. Done sends the counts; the server decides.
 */
export function SpotCheck({ b, onDone, onClose }: { b: OpenBasket; onDone: (r: CheckResult) => void; onClose: () => void }) {
  const [got, setGot] = useState<Record<number, number>>({});
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const weigh = async (p: Pick, v?: Variant) => {
    const variant = v ?? (await api<Variant[]>(`/variants?q=`)).find((x) => x.id === p.variant_id);
    if (!variant) return setErr('Item not found');
    const w = await askWeight(variant);
    if (w) setGot((g) => ({ ...g, [p.n]: w.qty }));
    box.current?.focus();
  };
  const scan = async () => {
    const c = code.trim();
    setCode(''); setErr('');
    if (!c) return;
    try {
      const r = await api<{ variant: Variant; variant_unit_id: number; sticker?: Sticker }>(`/lookup/${encodeURIComponent(c)}`);
      const p = b.check.picks.find((x) => x.variant_id === r.variant.id && (!x.label || !r.sticker || x.label === r.sticker.code));
      if (!p) return setErr(`${r.variant.product_name} is not one of the items to check`);
      if (p.weighed) return weigh(p, r.variant);
      const q = r.variant.units.find((u) => u.id === r.variant_unit_id)?.quantity ?? 1;
      setGot((g) => ({ ...g, [p.n]: (g[p.n] ?? 0) + q }));
    } catch (e) { setErr((e as Error).message); }
  };
  const done = async () => {
    setBusy(true); setErr('');
    try { onDone(await api<CheckResult>(`/baskets/${b.id}/check`, { counts: b.check.picks.map((p) => ({ n: p.n, base: got[p.n] ?? 0 })) })); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="backdrop" role="dialog" aria-modal="true" aria-label="Spot check">
      <div className="modal sg-check">
        <h2>Spot check · basket {b.basket_no}</h2>
        <p className="muted">{trustText(b)}. Why: {b.check.why}. Take these items out of the bag and scan every piece. Weighed items go on the scale.</p>
        <input ref={box} autoFocus className="wp-input" placeholder="Scan an item from the bag" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && scan()} />
        <ul className="sg-picks">{b.check.picks.map((p) => (
          <li key={p.n} className={got[p.n] ? 'on' : ''}>
            <span className="grow"><b>{p.name}</b>{p.options && ` ${p.options}`}{p.label && <span className="muted"> · sticker {p.label}</span>}</span>
            {p.weighed ? <button onClick={() => weigh(p)}>{got[p.n] ? `${(got[p.n] / 1000).toFixed(3)} · weigh again` : 'Weigh'}</button>
              : <span className="mono">{got[p.n] ? `${got[p.n]} scanned` : 'not scanned'}</span>}
            {!!got[p.n] && !p.weighed && <button className="link" onClick={() => setGot((g) => ({ ...g, [p.n]: 0 }))}>Reset</button>}
          </li>))}</ul>
        {err && <div className="err" role="alert">{err}</div>}
        <div className="row">
          <button className="primary" disabled={busy} onClick={done}>Done</button>
          <button onClick={onClose}>Later</button>
          <span className="muted">An item not in the bag: press Done; the till asks for a full check</span>
        </div>
      </div>
    </div>
  );
}

// ---------- Reports → Scan & go ----------
type Report = {
  summary: { started: number; paid: number; abandoned: number; cancelled: number; to_counter: number; live: number; avg_bill: number; sales: number; avg_minutes: number; abandoned_value: number };
  checks: { kind: 'spot' | 'full'; result: 'pass' | 'mismatch'; n: number; missing: number }[];
  cashiers: { name: string; checks: number; mismatches: number; missing: number }[];
  watch: { id: number; name: string; phone: string; watch_until: string | null; mismatches: number }[];
  baskets: { id: number; basket_no: string; status: string; phone: string; customer: string | null; started_at: string; closed_at: string | null; shown: number; invoice_no: string | null;
    paid: number | null; lines: number; removals: number; check_kind: string | null; check_result: string | null; branch: string; device: string | null }[];
};
type Ev = { id: number; at: string; kind: string; item: string | null; quantity: number | null; price: string | null; note: string; till: string | null; by_name: string };
const STATUS: Record<string, string> = { open: 'Shopping', finished: 'Waiting to pay', at_till: 'At a till', paid: 'Paid', abandoned: 'Abandoned', cancelled: 'Cancelled', to_counter: 'Sold at counter' };
const when = (s: string) => new Date(s).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

export function ScanGoReport() {
  const [p, setP] = useState<Period>(monthPeriod(today().slice(0, 7)));
  const [d, setD] = useState<Report | null>(null);
  const [open, setOpen] = useState<{ id: number; ev: Ev[] } | null>(null);
  useEffect(() => { api<Report>(`/reports/scan-go?from=${p.from}&to=${p.to}`).then(setD).catch(() => setD(null)); }, [p.from, p.to]);
  const s = d?.summary;
  const count = (k: string, r?: string) => d?.checks.filter((x) => x.kind === k && (!r || x.result === r)).reduce((t, x) => t + x.n, 0) ?? 0;
  const found = d?.checks.reduce((t, x) => t + x.missing, 0) ?? 0;
  const show = async (id: number) => setOpen(open?.id === id ? null : { id, ev: await api<Ev[]>(`/baskets/${id}/events`) });
  return (
    <>
      <div className="spread page-head"><h1>Scan &amp; go</h1><PeriodPicker value={p} onChange={setP} /></div>
      {s && d && <>
        <div className="stat-row">
          <div className="card"><span className="muted">Baskets started</span><b>{s.started}</b><span className="muted">{s.paid} paid · {s.started ? Math.round(s.paid * 100 / s.started) : 0}% of started</span></div>
          <div className="card"><span className="muted">Sales by Scan &amp; go</span><b>{tk(s.sales)}</b><span className="muted">Average bill {tk(s.avg_bill)} · {Math.round(s.avg_minutes)} min from start to paid</span></div>
          <div className="card"><span className="muted">Abandoned</span><b>{s.abandoned}</b><span className="muted">{tk(s.abandoned_value)} in baskets left unpaid · {s.cancelled} cancelled</span></div>
          <div className="card"><span className="muted">Checks</span><b>{count('spot') + count('full')}</b><span className="muted">{count('spot', 'mismatch') + count('full', 'mismatch')} with a mismatch · {tk(found)} found</span></div>
        </div>
        <div className="card">
          <h2>Checks by cashier</h2>
          <p className="muted">A cashier who checks often but never finds anything, while others do, is worth a look.</p>
          <table><thead><tr><th>Cashier</th><th className="r">Checks</th><th className="r">Mismatches</th><th className="r">Found</th></tr></thead>
            <tbody>{d.cashiers.map((c) => <tr key={c.name}><td>{c.name || 'Not named'}</td><td className="r">{c.checks}</td><td className="r">{c.mismatches}</td><td className="r">{tk(c.missing)}</td></tr>)}</tbody></table>
          {!d.cashiers.length && <div className="empty">No checks in this period</div>}
        </div>
        <div className="card">
          <h2>Customers on Watch</h2>
          <p className="muted">A check found items they had not scanned. Their baskets get a full check until the Watch ends.</p>
          <table><thead><tr><th>Customer</th><th>Phone</th><th className="r">Mismatches</th><th>Watch until</th></tr></thead>
            <tbody>{d.watch.map((c) => <tr key={c.id}><td>{c.name}</td><td>{c.phone}</td><td className="r">{c.mismatches}</td><td>{c.watch_until ? new Date(c.watch_until).toLocaleDateString('en-GB') : ''}</td></tr>)}</tbody></table>
          {!d.watch.length && <div className="empty">Nobody is on Watch</div>}
        </div>
        <div className="card">
          <h2>Baskets</h2>
          <table><thead><tr><th>Basket</th><th>Started</th><th>Customer</th><th>Status</th><th className="r">Lines</th><th className="r">Removed</th><th>Check</th><th className="r">Amount</th><th>Bill</th></tr></thead>
            <tbody>{d.baskets.map((b) => <Fragment key={b.id}>
              <tr className="click" onClick={() => show(b.id)}><td className="mono">{b.basket_no}</td><td>{when(b.started_at)}</td>
                <td>{b.customer ?? (b.phone || <span className="muted">No phone</span>)}{b.device && <span className="muted"> · {b.device}</span>}</td>
                <td>{STATUS[b.status] ?? b.status}</td><td className="r">{b.lines}</td><td className="r">{b.removals}</td>
                <td>{b.check_kind && b.check_kind !== 'none' ? `${b.check_kind === 'spot' ? 'Spot' : 'Full'}${b.check_result ? `: ${b.check_result === 'pass' ? 'passed' : 'mismatch'}` : ''}` : ''}</td>
                <td className="r">{tk(b.paid ?? b.shown)}</td><td>{b.invoice_no ?? ''}</td></tr>
              {open?.id === b.id && <tr><td colSpan={9}><table className="inner"><tbody>{open.ev.map((e) => <tr key={e.id}><td>{when(e.at)}</td><td>{e.kind}</td>
                <td>{e.item ?? ''}{e.quantity !== null && ` ${e.quantity > 0 ? '+' : ''}${e.quantity}`}</td><td>{e.note}</td><td className="muted">{[e.till, e.by_name].filter(Boolean).join(' · ')}</td></tr>)}
                {!open.ev.length && <tr><td className="muted">Steps removed after the privacy limit</td></tr>}</tbody></table></td></tr>}
            </Fragment>)}</tbody></table>
          {!d.baskets.length && <div className="empty">No baskets in this period</div>}
        </div>
      </>}
    </>
  );
}
