import type { Check, RestrictedRules } from './Restricted';
// Hold bill on the till: the held list, the hold slip (with a scannable barcode) and the manager's report.
import { useEffect, useState } from 'react';
import { api, ApiError, tk, today, type ScaleRules } from '../../app/api';
import { ask, askText, withPin } from '../../components/Dialog';

export type Hold = { id: number; hold_no: string; label: string; till: string; till_id: number; customer_id: number | null; customer_name: string | null; customer_phone: string | null;
  lines: { variant_unit_id: number; quantity: number; hand_written?: boolean; label?: string; sticker_price?: boolean }[]; discount: number; promo_code: string; items: number; total: number; held_by: string; held_at: string; checks?: Check[] };
type GuardMode = 'free' | 'record' | 'pin';
export type GuardRules = { level: 'off' | 'light' | 'full' | 'custom'; modes: Record<string, GuardMode>; custom: Record<string, GuardMode>;
  discount_pct: number; discount_tk: number; whole_bill: boolean; refund_tk: number | null; reason_required?: boolean };
export type TillInfo = { offline?: { hours: number; bills: number }; drawer_open?: boolean; id: number; name: string; code: string; warehouse_id?: number; vat_percent: number; hold_enabled: boolean; hold_slip: boolean; guard?: GuardRules;
  features?: Record<string, boolean>; take_payment?: boolean; overpay?: 'advance' | 'ask' | 'change';
  unpaid?: { flag_minutes: number; on_close: 'warn' | 'block'; reason_required: boolean; record_always: boolean } | null;
  restricted?: RestrictedRules | null; scale?: ScaleRules | null };
/** Minutes a held bill has been waiting. */
export const waited = (h: { held_at: string }) => (Date.now() - new Date(h.held_at).getTime()) / 60000;

const time = (s: string) => new Date(s).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const ago = (s: string) => { const m = Math.round((Date.now() - new Date(s).getTime()) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`; };

// Code 39: read by every barcode scanner without setup. Letters, digits and '-' are enough for hold numbers.
const C39: Record<string, string> = {
  0: '000110100', 1: '100100001', 2: '001100001', 3: '101100000', 4: '000110001', 5: '100110000', 6: '001110000', 7: '000100101', 8: '100100100', 9: '001100100',
  A: '100001001', B: '001001001', C: '101001000', D: '000011001', E: '100011000', F: '001011000', G: '000001101', H: '100001100', I: '001001100', J: '000011100',
  K: '100000011', L: '001000011', M: '101000010', N: '000010011', O: '100010010', P: '001010010', Q: '000000111', R: '100000110', S: '001000110', T: '000010110',
  U: '110000001', V: '011000001', W: '111000000', X: '010010001', Y: '110010000', Z: '011010000', '-': '010000101', '*': '010010100',
};
export function Code39({ text, height = 48 }: { text: string; height?: number }) {
  const bars: { x: number; w: number }[] = [];
  let x = 0;
  for (const ch of `*${text.toUpperCase()}*`) {
    [...(C39[ch] ?? C39['-'])].forEach((b, i) => { const w = b === '1' ? 3 : 1; if (i % 2 === 0) bars.push({ x, w }); x += w; });
    x += 1; // gap between characters
  }
  return (
    <svg viewBox={`-10 0 ${x + 20} ${height}`} width="100%" height={height} role="img" aria-label={text} preserveAspectRatio="none">
      {bars.map((b, i) => <rect key={i} x={b.x} y={0} width={b.w} height={height} fill="#000" />)}
    </svg>
  );
}

// Printed when a bill is held: the customer brings it to any counter, the cashier scans it.
export function HoldSlip({ h, onClose }: { h: Hold; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' || e.key === 'Enter') onClose(); };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 380 }} role="dialog" aria-label="Hold slip" onClick={(e) => e.stopPropagation()}>
        <div className="receipt">
          <div className="c big">BILL ON HOLD</div>
          <div className="c">{h.hold_no}</div>
          {h.label && <div className="c">{h.label}</div>}
          <hr />
          <div className="spread"><span>{h.items} items</span><span>{tk(Number(h.total))}</span></div>
          <div className="spread"><span>{h.till}</span><span>{time(h.held_at)}</span></div>
          <hr />
          <Code39 text={h.hold_no} />
          <div className="c">Show this at any counter to finish your bill. Prices are checked again when you pay.</div>
        </div>
        <div className="row ask-actions no-print"><button onClick={onClose}>Close</button><button className="primary" onClick={() => print()}>Print</button></div>
      </div>
    </div>
  );
}

// "Held (n)": bills waiting in this branch. Recall one into the till, or delete it.
export function HeldList({ onRecall, onClose, flagMin }: { onRecall: (h: Hold) => void; onClose: () => void; flagMin?: number }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Hold[] | null>(null);
  const [err, setErr] = useState('');
  const load = () => api<Hold[]>(`/holds?q=${encodeURIComponent(q)}`).then(setRows).catch((e) => setErr((e as Error).message));
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [q]);
  const del = async (h: Hold) => {
    const why = await askText(`Delete held bill ${h.hold_no}${h.label ? ` (${h.label})` : ''}? It is kept in the record.`, '', { ok: 'Delete', placeholder: 'Why, e.g. customer left' });
    if (why === null) return;
    try { if (await withPin((approval) => api(`/holds/${h.id}/delete`, { reason: why, approval })) === null) return; load(); } catch (e) { setErr((e as ApiError).message); }
  };
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 640 }} role="dialog" aria-label="Held bills" onClick={(e) => e.stopPropagation()}>
        <div className="spread"><h2>Held bills</h2><button className="link" onClick={onClose}>Close</button></div>
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, phone or hold number" style={{ width: '100%' }} />
        {err && <div className="err" role="alert">{err}</div>}
        {rows && rows.length === 0 && <div className="empty">{q ? 'No held bill matches' : 'No bills on hold'}</div>}
        {rows && rows.length > 0 && (
          <table className="ledger pl">
            <thead><tr><th>Bill</th><th>Customer</th><th className="r">Items</th><th className="r">Total</th><th>Held</th><th /></tr></thead>
            <tbody>{rows.map((h) => (
              <tr key={h.id} className={flagMin && waited(h) > flagMin ? 'held-old' : ''}>
                <td>{h.label || <span className="muted">No name</span>}<div className="mono muted">{h.hold_no}</div></td>
                <td>{h.customer_name ?? <span className="muted">Walk-in</span>}{h.customer_phone && <div className="muted">{h.customer_phone}</div>}</td>
                <td className="r">{h.items}</td>
                <td className="r">{tk(Number(h.total))}</td>
                <td>{flagMin && waited(h) > flagMin ? <span className="badge low" data-tip={`Waiting over ${flagMin} min`}>{ago(h.held_at)}</span> : ago(h.held_at)}<div className="muted">{h.till}{h.held_by && ` · ${h.held_by}`}</div></td>
                <td className="r"><div className="row tight"><button className="link" onClick={() => del(h)}>Delete</button><button className="primary" onClick={() => onRecall(h)}>Recall</button></div></td>
              </tr>))}</tbody>
          </table>
        )}
      </div>
    </div>
  );
}

// Sales → Held bills: every hold and what became of it, so "hold then delete" can't hide a sale.
type HoldRow = Hold & { status: 'open' | 'recalled' | 'deleted' | 'expired'; recalled_at: string | null; recalled_by: string | null; recalled_till: string | null;
  deleted_at: string | null; deleted_by: string | null; delete_reason: string };
const STATUS: Record<HoldRow['status'], string> = { open: 'Waiting', recalled: 'Recalled', deleted: 'Deleted', expired: 'Expired' };
export function HeldReport() {
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [only, setOnly] = useState(false);
  const [rows, setRows] = useState<HoldRow[]>([]);
  useEffect(() => { api<HoldRow[]>(`/holds/history?from=${from}&to=${to}`).then(setRows); }, [from, to]);
  const shown = only ? rows.filter((r) => r.status === 'deleted' || r.status === 'expired') : rows;
  return (
    <>
      <div className="spread page-head"><h1>Held bills</h1>
        <div className="row tight">
          <label className="row tight">From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="row tight">To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <label className="row tight"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} /> Only deleted or expired</label>
        </div></div>
      <div className="card">
        {shown.length === 0 ? <div className="empty">No held bills in this period</div> : (
          <table className="ledger pl">
            <thead><tr><th>Bill</th><th>Held</th><th className="r">Items</th><th className="r">Total</th><th>What happened</th></tr></thead>
            <tbody>{shown.map((h) => (
              <tr key={h.id}>
                <td>{h.label || <span className="muted">No name</span>}<div className="mono muted">{h.hold_no}</div></td>
                <td>{new Date(h.held_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}<div className="muted">{h.till}{h.held_by && ` · ${h.held_by}`}</div></td>
                <td className="r">{h.items}</td>
                <td className="r">{tk(Number(h.total))}</td>
                <td className={h.status === 'deleted' ? 'warn-text' : ''}>{STATUS[h.status]}
                  {h.status === 'recalled' && <div className="muted">at {h.recalled_till}, {time(h.recalled_at!)}{h.recalled_by && ` · ${h.recalled_by}`}</div>}
                  {h.status === 'deleted' && <div className="muted">{time(h.deleted_at!)}{h.deleted_by && ` · ${h.deleted_by}`}{h.delete_reason && ` · ${h.delete_reason}`}</div>}
                </td>
              </tr>))}</tbody>
          </table>
        )}
      </div>
    </>
  );
}

// After the branch's last drawer closes: clear the bills still on hold (rule "ask").
export async function askClearHolds(n: number) {
  if (n > 0 && await ask(`${n} held ${n === 1 ? 'bill is' : 'bills are'} still waiting in this branch. Delete ${n === 1 ? 'it' : 'them'}? They are kept in the record.`, { ok: 'Delete' }))
    await api('/holds/clear', {});
}
