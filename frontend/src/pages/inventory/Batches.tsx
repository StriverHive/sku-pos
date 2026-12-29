// Phase 4: batch + expiry inputs, the price check at receiving, and Inventory → Expiry.
import { ask, withApproval } from '../../components/Dialog';
import { Fragment, useEffect, useState } from 'react';
import { api, tk } from '../../app/api';

// Packs print "EXP 03/2027" or "31/03/2027"; the server wants 2027-03 or 2027-03-31.
export function toIso(s: string) {
  const t = s.trim();
  let m = /^(\d{1,2})[/.-](\d{4})$/.exec(t);
  if (m) return `${m[2]}-${m[1].padStart(2, '0')}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return t;
}
export const showDate = (d: string | null) => (d ? new Date(d.slice(0, 10) + 'T00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : 'Not known');

export type BatchRow = { expiry: string; batch_no: string; qty: string };
export const newBatch = (): BatchRow => ({ expiry: '', batch_no: '', qty: '' });

// One row = all of it in one batch, so the quantity box only shows once there are two.
export function batchPayload(rows: BatchRow[], total: number) {
  const one = rows.length === 1;
  return rows.map((r) => ({ expiry: toIso(r.expiry), batch_no: r.batch_no.trim() || undefined, quantity: one ? total : Number(r.qty) || 0 }));
}
export function batchProblem(rows: BatchRow[], total: number) {
  if (total <= 0) return '';
  if (rows.some((r) => !r.expiry.trim())) return 'Enter the expiry date';
  const sum = batchPayload(rows, total).reduce((s, b) => s + b.quantity, 0);
  return sum === total ? '' : `Batches add up to ${sum}, not ${total}`;
}

export function BatchRows({ rows, total, onChange }: { rows: BatchRow[]; total: number; onChange: (r: BatchRow[]) => void }) {
  const set = (i: number, p: Partial<BatchRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const problem = batchProblem(rows, total);
  return (
    <div className="batch-rows">
      {rows.map((r, i) => (
        <div key={i} className="row">
          <input aria-label="Expiry date" placeholder="Expiry 03/2027" value={r.expiry} onChange={(e) => set(i, { expiry: e.target.value })} style={{ width: 128 }} />
          <input aria-label="Batch no." placeholder="Batch no." value={r.batch_no} onChange={(e) => set(i, { batch_no: e.target.value })} style={{ width: 96 }} />
          {rows.length > 1 && <input aria-label="Quantity" className="num" inputMode="numeric" placeholder="Qty" value={r.qty} onChange={(e) => set(i, { qty: e.target.value.replace(/\D/g, '') })} />}
          {rows.length > 1 && <button className="icon-btn" aria-label="Remove batch" onClick={() => onChange(rows.filter((_, j) => j !== i))}>×</button>}
        </div>
      ))}
      <button className="link" onClick={() => onChange([...rows, newBatch()])}>+ Another expiry date</button>
      {problem && <div className="muted warn-text">{problem}</div>}
    </div>
  );
}

export type PriceItem = { variant_unit_id: number; name: string; sku: string; unit: string; pack: number; selling_price: number; old_cost: number; new_cost: number; margin: number;
  suggested: number; change?: number; below_min?: boolean; mrp?: number | null; waiting_price?: number | null; stock?: number };

// Shown when a delivery's cost changed (Setup → Features → Price check on cost change). Empty box = keep today's price.
// waits: a drawer is open, so a higher price starts after the last drawer closes (or with this delivery when the item has no stock).
export function PriceCheck({ items, min, waits, onCancel, onSave }: { items: PriceItem[]; min: number; waits?: boolean; onCancel: () => void;
  onSave: (prices: { variant_unit_id: number; selling_price: number }[]) => void }) {
  const list = [...items].sort((x, y) => Number(!!y.below_min) - Number(!!x.below_min));
  const [p, setP] = useState<Record<number, string>>(() => Object.fromEntries(items.map((i) => [i.variant_unit_id, String(i.suggested)])));
  const val = (i: PriceItem) => Number(p[i.variant_unit_id]) || 0;
  const margin = (i: PriceItem) => { const s = val(i) || i.selling_price; return s > 0 ? ((s - i.new_cost) / s) * 100 : 0; };
  const starts = (i: PriceItem) => !waits || !(val(i) > i.selling_price) ? 'now' : (i.stock ?? 1) <= 0 ? 'with this delivery' : 'after the last drawer closes';
  const up = items.some((i) => (i.change ?? 1) > 0);
  return (
    <div className="backdrop">
      <div className="modal wide" role="dialog" aria-labelledby="pc-title">
        <h2 id="pc-title">{up ? 'Cost went up' : 'Cost went down'}: check the selling price</h2>
        <p className="muted">The suggested price keeps the profit you had before (at least {min}%). Clear a box to keep today's price.
          {waits && ' A higher price starts after every open drawer is closed, so all counters sell at one price; an item with no stock starts it with this delivery.'}</p>
        <table className="lines">
          <thead><tr><th>Item</th><th className="r">Cost was</th><th className="r">Cost now</th><th className="r">Price now</th><th>New price</th><th className="r">Profit</th><th>Starts</th></tr></thead>
          <tbody>{list.map((i) => (
            <tr key={i.variant_unit_id}>
              <td>{i.name}<div className="muted">{i.unit}{i.pack > 1 && ` of ${i.pack}`} · <span className="mono">{i.sku}</span></div>
                {i.below_min && <span className="badge out">Below {min}% profit</span>}</td>
              <td className="r">{tk(i.old_cost)}</td>
              <td className="r"><b>{tk(i.new_cost)}</b>{i.change !== undefined && <div className={i.change > 0 ? 'warn-text' : 'muted'}>{i.change > 0 ? '+' : ''}{i.change}%</div>}</td>
              <td className="r">{tk(i.selling_price)}<div className="muted">{i.margin}%</div>{i.waiting_price != null && <div className="muted">waiting {tk(i.waiting_price)}</div>}</td>
              <td><input className="num" inputMode="decimal" aria-label={`New price for ${i.name} ${i.unit}`} value={p[i.variant_unit_id]} placeholder={String(i.selling_price)}
                onChange={(e) => setP({ ...p, [i.variant_unit_id]: e.target.value.replace(/[^\d.]/g, '') })} />
                {i.mrp != null && i.mrp > 0 && val(i) > i.mrp && <div className="bad-text">Above MRP {tk(i.mrp)}</div>}</td>
              <td className={'r ' + (margin(i) < min ? 'warn-text' : '')}>{margin(i).toFixed(1)}%</td>
              <td className="muted">{val(i) && val(i) !== i.selling_price ? starts(i) : '—'}</td>
            </tr>
          ))}</tbody>
        </table>
        <div className="row end" style={{ marginTop: 16 }}>
          <button onClick={onCancel}>Back</button>
          <button onClick={() => onSave([])}>Keep all prices</button>
          <button className="primary" onClick={() => onSave(items.filter((i) => val(i) > 0).map((i) => ({ variant_unit_id: i.variant_unit_id, selling_price: val(i) })))}>Save prices</button>
        </div>
      </div>
    </div>
  );
}

type ExpRow = { id: number; batch_no: string; store?: string; expiry_date: string | null; quantity: number; unit_cost: number; variant_id: number; sku: string; cost_price: number;
  product_name: string; options: string; unit: string; unit_id: number; supplier_id: number | null; supplier: string | null; value: number; days_left: number | null; status: 'expired' | 'soon' | 'unknown' };

const GROUPS = [
  { key: 'expired', title: 'Expired', note: 'Cannot be sold. Send back to the supplier or write off.' },
  { key: 'soon', title: 'Expiring soon', note: 'Sell these first: put them at the front, or offer a discount.' },
  { key: 'unknown', title: 'Expiry not known', note: 'Stock from before batch tracking. Check the packs and enter the dates.' },
] as const;

export function Expiry() {
  const [rows, setRows] = useState<ExpRow[]>([]);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [ret, setRet] = useState<ExpRow | null>(null);
  const [dating, setDating] = useState<ExpRow | null>(null);
  const load = () => api<ExpRow[]>('/expiry').then(setRows);
  useEffect(() => { load(); }, []);
  const run = async (f: () => Promise<unknown>, ok: string) => {
    setMsg({});
    try { await f(); setMsg({ ok }); setRet(null); setDating(null); load(); } catch (e) { setMsg({ err: (e as Error).message }); }
  };
  const writeOff = async (r: ExpRow) => await ask(`Write off ${r.quantity} ${r.unit} of ${r.product_name} (batch ${r.batch_no})? ${tk(r.value)} leaves stock.`)
    && run(() => withApproval((approval) => api('/adjustments', { reason: 'Expired', note: `Batch ${r.batch_no}`, approval, lines: [{ variant_id: r.variant_id, batch_id: r.id, counted: 0 }] })), `Written off batch ${r.batch_no}`);

  return (
    <>
      <div className="spread page-head">
        <h1>Expiry</h1>
        <button onClick={() => print()}>Print list</button>
      </div>
      {msg.ok && <div className="ok">{msg.ok}</div>}
      {msg.err && <div className="err">{msg.err}</div>}
      {GROUPS.map((g) => {
        const list = rows.filter((r) => r.status === g.key);
        const value = list.reduce((s, r) => s + Number(r.value), 0);
        return (
          <div key={g.key} className="card">
            <div className="spread"><h2>{g.title} <span className="muted">{list.length}</span></h2>{list.length > 0 && <span className="muted">Worth {tk(value)} at cost</span>}</div>
            <p className="muted" style={{ marginTop: -4 }}>{g.note}</p>
            {list.length === 0 ? <div className="empty">Nothing here</div> : (
              <table>
                <thead><tr><th>Item</th><th>Batch</th><th>Expiry</th><th className="r">Qty</th><th className="r">Value</th><th className="no-print" /></tr></thead>
                <tbody>{list.map((r) => (
                  <tr key={r.id}>
                    <td>{r.product_name} <span className="muted">{r.options}</span><div className="muted mono">{r.sku}</div></td>
                    <td><span className="mono">{r.batch_no}</span>{r.store && <div className="muted">{r.store}</div>}</td>
                    <td>{showDate(r.expiry_date)}{r.days_left !== null && <div className={r.days_left < 0 ? 'bad-text' : 'warn-text'}>
                      {r.days_left < 0 ? `${-r.days_left} days ago` : r.days_left === 0 ? 'Today' : `In ${r.days_left} days`}</div>}</td>
                    <td className="r">{r.quantity} {r.unit}</td>
                    <td className="r">{tk(Number(r.value))}</td>
                    <td className="r no-print"><div className="row end">
                      {g.key === 'unknown' && <button onClick={() => setDating(r)}>Enter dates</button>}
                      {g.key !== 'unknown' && <button onClick={() => setRet(r)}>Return to supplier</button>}
                      {g.key === 'expired' && <button className="danger" onClick={() => writeOff(r)}>Write off</button>}
                    </div></td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </div>
        );
      })}
      {ret && <ReturnBatch r={ret} onCancel={() => setRet(null)} onSave={(f) => run(f, `Returned batch ${ret.batch_no}: debit note made`)} />}
      {dating && <DateBatch r={dating} onCancel={() => setDating(null)} onSave={(f) => run(f, `Dates saved for ${dating.product_name}`)} />}
    </>
  );
}

function ReturnBatch({ r, onCancel, onSave }: { r: ExpRow; onCancel: () => void; onSave: (f: () => Promise<unknown>) => void }) {
  const [qty, setQty] = useState(String(r.quantity));
  const [price, setPrice] = useState(String(Number(r.unit_cost)));
  const [supplier, setSupplier] = useState(r.supplier_id ?? 0);
  const [suppliers, setSuppliers] = useState<{ id: number; name: string }[]>([]);
  useEffect(() => { api<{ id: number; name: string }[]>('/suppliers').then(setSuppliers); }, []);
  const n = Number(qty) || 0;
  return (
    <div className="backdrop"><div className="modal" style={{ maxWidth: 480 }} role="dialog" aria-labelledby="rb-title">
      <h2 id="rb-title">Return to supplier</h2>
      <p className="muted">{r.product_name} {r.options}, batch {r.batch_no}, expiry {showDate(r.expiry_date)}. A debit note is made; the supplier owes you its value.</p>
      <label className="stack">Supplier<select value={supplier} onChange={(e) => setSupplier(Number(e.target.value))}>
          <option value={0}>Choose…</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <div className="pair">
        <label className="stack">Quantity ({r.unit}, max {r.quantity})<input className="num" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} /></label>
        <label className="stack">Credit per {r.unit}<input className="num" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
      </div>
      <div className="spread total" style={{ marginTop: 12 }}>Debit note <span>{tk(n * (Number(price) || 0))}</span></div>
      <div className="row end" style={{ marginTop: 16 }}>
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={!supplier || n < 1 || n > r.quantity}
          onClick={() => onSave(() => api('/supplier-returns', { supplier_id: supplier, reason: r.status === 'expired' ? 'Expired' : 'Near expiry',
            lines: [{ variant_unit_id: r.unit_id, quantity: n, unit_price: Number(price) || 0, batch_id: r.id }] }))}>Make debit note</button>
      </div>
      {!supplier && <div className="muted">Choose the supplier first</div>}
    </div></div>
  );
}

function DateBatch({ r, onCancel, onSave }: { r: ExpRow; onCancel: () => void; onSave: (f: () => Promise<unknown>) => void }) {
  const [rows, setRows] = useState<BatchRow[]>([{ ...newBatch(), qty: String(r.quantity) }]);
  const parts = rows.map((x) => ({ expiry: toIso(x.expiry), batch_no: x.batch_no.trim() || undefined, quantity: Number(x.qty) || 0 }));
  const sum = parts.reduce((s, p) => s + p.quantity, 0);
  const problem = rows.some((x) => !x.expiry.trim()) ? 'Enter every expiry date' : sum > r.quantity ? `Only ${r.quantity} in this batch` : '';
  const set = (i: number, p: Partial<BatchRow>) => setRows(rows.map((x, j) => (j === i ? { ...x, ...p } : x)));
  return (
    <div className="backdrop"><div className="modal" style={{ maxWidth: 560 }} role="dialog" aria-labelledby="db-title">
      <h2 id="db-title">Enter expiry dates</h2>
      <p className="muted">{r.product_name} {r.options}: {r.quantity} {r.unit} with no date. Check the packs and group them by date. Any left over stays "not known".</p>
      <table className="lines"><thead><tr><th>Expiry</th><th>Batch no.</th><th>Qty</th><th /></tr></thead>
        <tbody>{rows.map((x, i) => (
          <Fragment key={i}><tr>
            <td><input placeholder="03/2027" value={x.expiry} onChange={(e) => set(i, { expiry: e.target.value })} /></td>
            <td><input placeholder="Optional" value={x.batch_no} onChange={(e) => set(i, { batch_no: e.target.value })} /></td>
            <td><input className="num" inputMode="numeric" value={x.qty} onChange={(e) => set(i, { qty: e.target.value.replace(/\D/g, '') })} /></td>
            <td>{rows.length > 1 && <button className="icon-btn" aria-label="Remove" onClick={() => setRows(rows.filter((_, j) => j !== i))}>×</button>}</td>
          </tr></Fragment>
        ))}</tbody></table>
      <button className="link" onClick={() => setRows([...rows, newBatch()])}>+ Another date</button>
      <div className="muted">{sum} of {r.quantity} dated{sum < r.quantity && `, ${r.quantity - sum} stay not known`}</div>
      {problem && <div className="err">{problem}</div>}
      <div className="row end" style={{ marginTop: 16 }}>
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={!!problem || sum < 1} onClick={() => onSave(() => api(`/batches/${r.id}/dates`, { parts: parts.filter((p) => p.quantity > 0) }))}>Save dates</button>
      </div>
    </div></div>
  );
}
