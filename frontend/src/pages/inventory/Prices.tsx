// New prices that wait for drawer closing (Stock → Prices waiting, Dashboard card, drawer closing note),
// the record of delivery costs (Buying → Cost changes), and both Setup → Features cards.
import { useEffect, useState } from 'react';
import { api, tk, today } from '../../app/api';
import { ask, managerPin } from '../../components/Dialog';
import { monthPeriod, PeriodPicker, type Period } from '../../components/Period';
import { Row as SetRow, Segmented } from '../setup/Rules';

export type PriceCheckRules = { rise_pct: number; round_to: 'none' | '1' | '5' | '10' | '9'; tell_drop: boolean };
export type PriceWaitRules = { lower: 'now' | 'wait'; pin_start: boolean; stale_hours: number };
type Waiting = { id: number; variant_id: number; sku: string; product_name: string; options: string; unit: string; pack: number; old_price: number; new_price: number;
  price_now: number; reason: string; prepared_by: string; created_at: string; stock_quantity: number };
type Drawer = { till_id: number; till: string; branch: string; opened_at: string; hours: number };
type W = { on: boolean; rules: PriceWaitRules; rows: Waiting[]; drawers: Drawer[] };
const when = (d: string) => new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
export const useWaiting = () => {
  const [w, setW] = useState<W | null>(null);
  const load = () => api<W>('/prices/waiting').then(setW).catch(() => {});
  useEffect(() => { load(); }, []);
  return [w, load] as const;
};
const stale = (w: W) => w.drawers.filter((d) => d.hours >= w.rules.stale_hours);
const staleText = (w: W) => stale(w).map((d) => `${d.till} (${d.branch}) open since ${when(d.opened_at)}`).join(', ');

export function PricesWaiting() {
  const [w, load] = useWaiting();
  const [err, setErr] = useState('');
  if (!w) return null;
  const start = async (r: Waiting) => {
    setErr('');
    const pin = w.rules.pin_start ? await managerPin() : '';
    if (pin === null) return;
    api(`/prices/${r.id}/start`, { pin }).then(load).catch((e) => setErr(e.message));
  };
  const cancel = async (r: Waiting) => { if (await ask(`Cancel the new price ${tk(r.new_price)} for ${r.product_name}? It keeps selling at ${tk(r.price_now)}.`)) api(`/prices/${r.id}/cancel`, {}).then(load).catch((e) => setErr(e.message)); };
  return (
    <>
      <h1>Prices waiting</h1>
      <p className="muted">New prices start after every open drawer is closed, so all counters sell at one price. An item with no stock in any store starts its new price with the next delivery. Every bill keeps the price it was sold at.</p>
      {err && <div className="err" role="alert">{err}</div>}
      {stale(w).length > 0 && <div className="err" role="status">These prices can't start because {staleText(w)}. Close {stale(w).length === 1 ? 'it' : 'them'} in Money → Cash drawer, or use Start now.</div>}
      <p className="muted">{w.drawers.length ? `Open now: ${w.drawers.map((d) => `${d.till} (${d.branch})`).join(', ')}` : 'No drawer is open: a new price starts as soon as it is saved.'}</p>
      <div className="card flush"><table>
        <thead><tr><th>Item</th><th className="r">Selling at</th><th className="r">New price</th><th>Why</th><th>Waiting for</th><th>Asked</th><th /></tr></thead>
        <tbody>{w.rows.map((r) => <tr key={r.id}>
          <td><b>{r.product_name}</b> <span className="muted">{r.options}</span><div className="muted">{r.unit}{r.pack > 1 && ` of ${r.pack}`} · <span className="mono">{r.sku}</span></div></td>
          <td className="r">{tk(r.price_now)}</td><td className="r"><b>{tk(r.new_price)}</b></td><td>{r.reason}</td>
          <td>{r.stock_quantity <= 0 ? 'Next delivery or drawer closing' : `Drawer closing${w.drawers.length ? ` (${w.drawers.length} open)` : ''}`}</td>
          <td>{when(r.created_at)}<div className="muted">{r.prepared_by}</div></td>
          <td><span className="row tight"><button className="link" onClick={() => cancel(r)}>Cancel</button>
            <button onClick={() => start(r)} data-tip={w.rules.pin_start ? 'Needs the manager PIN' : 'Starts at every counter now'}>Start now</button></span></td>
        </tr>)}</tbody>
      </table>{w.rows.length === 0 && <p className="muted" style={{ padding: 16 }}>No prices waiting.</p>}</div>
    </>
  );
}

/** Dashboard: prices waiting, and a warning when a forgotten drawer holds them back. */
export function PricesWaitingCard() {
  const [w] = useWaiting();
  if (!w || !w.rows.length) return null;
  const s = stale(w);
  return (
    <div className="card stat click" onClick={() => { location.hash = 'prices-waiting'; }} data-tip="Stock → Prices waiting">
      <div className="label">New prices waiting</div>
      <div className="value">{w.rows.length}</div>
      <div className={s.length ? 'bad-text' : 'muted'}>{s.length ? `held back: ${staleText(w)}` : 'start after the last drawer closes'}</div>
    </div>
  );
}

/** In the closing dialog: closing the last open drawer starts the waiting prices. */
export function ClosingStartsPrices({ tillId }: { tillId: string }) {
  const [w] = useWaiting();
  if (!w || !w.rows.length) return null;
  const others = w.drawers.filter((d) => String(d.till_id) !== tillId);
  return <p className="muted" role="status">{others.length
    ? `${w.rows.length} new price${w.rows.length === 1 ? '' : 's'} start once ${others.map((d) => d.till).join(', ')} ${others.length === 1 ? 'is' : 'are'} closed too.`
    : `Closing starts ${w.rows.length} new price${w.rows.length === 1 ? '' : 's'}: ${w.rows.slice(0, 5).map((r) => `${r.product_name} ${tk(r.new_price)}`).join(', ')}${w.rows.length > 5 ? '…' : ''}`}</p>;
}

type Cost = { id: number; variant_id: number; sku: string; product_name: string; options: string; unit: string; pack: number; old_cost: number; new_cost: number; doc: string;
  action: 'changed' | 'kept' | 'not_asked'; prepared_by: string; created_at: string; price_now: number; waiting_price: number | null };
const ACTION = { changed: 'Price changed', kept: 'Price kept', not_asked: 'Not asked (small change)' };
export function CostChanges() {
  const [p, setP] = useState<Period>(monthPeriod(today().slice(0, 7)));
  const [rows, setRows] = useState<Cost[]>([]);
  const [up, setUp] = useState<'all' | 'up' | 'down'>('all');
  useEffect(() => { api<Cost[]>(`/cost-changes?from=${p.from}&to=${p.to}`).then(setRows).catch(() => {}); }, [p]);
  const ch = (r: Cost) => Number(r.old_cost) > 0 ? Math.round((Number(r.new_cost) - Number(r.old_cost)) / Number(r.old_cost) * 1000) / 10 : 0;
  const shown = rows.filter((r) => up === 'all' || (up === 'up' ? ch(r) > 0 : ch(r) < 0));
  const per = (r: Cost, n: number) => tk(Math.round(Number(n) * r.pack * 100) / 100);
  return (
    <>
      <div className="spread page-head"><h1>Cost changes</h1><PeriodPicker value={p} onChange={setP} /></div>
      <p className="muted">Deliveries that cost more or less than before, and what was done about the selling price. Profit now is at today's price.</p>
      <div className="row">{([['all', 'All'], ['up', 'Cost went up'], ['down', 'Cost went down']] as const).map(([k, t]) =>
        <span key={k} className={'chip' + (up === k ? ' on' : '')} onClick={() => setUp(k)}>{t}</span>)}</div>
      <div className="card flush"><table>
        <thead><tr><th>When</th><th>Item</th><th className="r">Cost was</th><th className="r">Cost now</th><th className="r">Change</th><th className="r">Price now</th><th className="r">Profit now</th><th>Price</th></tr></thead>
        <tbody>{shown.map((r) => {
          const cost = Number(r.new_cost) * r.pack, price = Number(r.price_now), m = price > 0 ? Math.round((price - cost) / price * 1000) / 10 : 0;
          return <tr key={r.id}><td>{when(r.created_at)}<div className="muted">{r.doc}</div></td>
            <td>{r.product_name} <span className="muted">{r.options}</span><div className="muted">{r.unit} · <span className="mono">{r.sku}</span></div></td>
            <td className="r">{per(r, r.old_cost)}</td><td className="r">{per(r, r.new_cost)}</td>
            <td className={'r' + (ch(r) > 0 ? ' warn-text' : '')}>{ch(r) > 0 ? '+' : ''}{ch(r)}%</td>
            <td className="r">{tk(price)}{r.waiting_price != null && <div className="muted">waiting {tk(Number(r.waiting_price))}</div>}</td>
            <td className="r">{m}%</td><td>{ACTION[r.action]}<div className="muted">{r.prepared_by}</div></td></tr>;
        })}</tbody>
      </table>{shown.length === 0 && <p className="muted" style={{ padding: 16 }}>No cost changes in this period.</p>}</div>
    </>
  );
}

// ---------- Setup → Features cards ----------
export function PriceCheckCard({ r, set }: { r: PriceCheckRules; set: (p: Partial<PriceCheckRules>) => void }) {
  return <>
    <SetRow label="Ask when the cost rises over" hint="At receiving. A rise that leaves less than your minimum profit always asks" rec="2%">
      <Segmented label="Ask when the cost rises over" value={r.rise_pct} onChange={(v) => set({ rise_pct: v })} options={[[0, 'Any rise'], [2, '2%'], [5, '5%'], [10, '10%']]} />
    </SetRow>
    <SetRow label="Round the suggested price" hint="The suggestion keeps your old profit, then rounds up. Never above the MRP" rec="Whole Taka">
      <Segmented label="Round the suggested price" value={r.round_to} onChange={(v) => set({ round_to: v })}
        options={[['none', 'Exact'], ['1', 'Whole'], ['5', 'To 5'], ['10', 'To 10'], ['9', 'Ends in 9']]} />
    </SetRow>
    <SetRow label="Also ask when the cost falls" hint="A chance to lower a price and sell more, or keep the extra profit" rec="Off">
      <Segmented label="Also ask when the cost falls" value={r.tell_drop} onChange={(v) => set({ tell_drop: v })} options={[[true, 'On'], [false, 'Off']]} />
    </SetRow>
    <SetRow label="Record" hint="Every delivery cost that changed"><a href="#cost-changes">Buying → Cost changes</a></SetRow>
  </>;
}

export function PriceWaitCard({ r, set }: { r: PriceWaitRules; set: (p: Partial<PriceWaitRules>) => void }) {
  return <>
    <SetRow label="Lower prices start" hint="A customer should never wait for a lower price; MRP corrections too" rec="At once">
      <Segmented label="Lower prices start" value={r.lower} onChange={(v) => set({ lower: v })} options={[['now', 'At once'], ['wait', 'After drawer closing']]} />
    </SetRow>
    <SetRow label="Start now needs the manager PIN" hint="Starting a price early, while counters are open" rec="On">
      <Segmented label="Start now needs the manager PIN" value={r.pin_start} onChange={(v) => set({ pin_start: v })} options={[[true, 'On'], [false, 'Off']]} />
    </SetRow>
    <SetRow label="Warn when a drawer stays open over" hint="A forgotten drawer holds every new price back" rec="18 hours">
      <Segmented label="Warn when a drawer stays open over" value={r.stale_hours} onChange={(v) => set({ stale_hours: v })} options={[[12, '12 h'], [18, '18 h'], [24, '24 h'], [36, '36 h']]} />
    </SetRow>
    <SetRow label="List" hint="Prices waiting, with Start now and Cancel"><a href="#prices-waiting">Stock → Prices waiting</a></SetRow>
  </>;
}
