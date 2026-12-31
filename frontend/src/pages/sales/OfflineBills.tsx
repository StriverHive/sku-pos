// Sales → Offline bills: the manager's side of the offline till. Bills that need a look, numbers given to a counter
// that never arrived, stock sold that wasn't there, quiet counters; plus paper bills and bills saved to a file.
import { useEffect, useRef, useState } from 'react';
import { api, apiAll, lineTk, tk, type PayMethod, type Variant } from '../../app/api';
import { askText } from '../../components/Dialog';
import { uuid } from '../../app/offline';

type Bill = { id: string; bill_no: string; sold_at: string | null; total: string | null; status: 'problem' | 'accepted'; problem: string; notes: string[]; invoice_no: string | null; till: string | null };
type Overview = {
  bills: Bill[];
  shortfalls: { id: number; quantity: number; created_at: string; product: string; sku: string; store: string; invoice_no: string | null }[];
  gaps: { no: string; till: string }[];
  silences: { from_at: string; to_at: string; others_seen: boolean; till: string; bills: number }[];
  waiting: { till: string; waiting: number; last_seen_at: string | null }[];
};
type Tab = 'check' | 'gaps' | 'short' | 'activity';
const when = (s: string | null) => (s ? new Date(s).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const mins = (a: string, b: string) => { const m = Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

export function OfflineBills() {
  const [d, setD] = useState<Overview | null>(null);
  const [tab, setTab] = useState<Tab>('check');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [paper, setPaper] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const load = () => api<Overview>('/offline/overview').then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const act = async (f: () => Promise<unknown>, done: string) => {
    setErr(''); setMsg('');
    try { await f(); setMsg(done); load(); } catch (e) { setErr((e as Error).message); }
  };

  const handle = async (b: Bill) => {
    const note = await askText(b.status === 'problem' ? `${b.bill_no} could not be saved: ${b.problem}. What was done about it?` : `${b.bill_no}: note (optional)`, '',
      { ok: b.status === 'problem' ? 'Close the bill' : 'Mark checked', placeholder: b.status === 'problem' ? 'e.g. Entered as a paper bill, refunded' : '' });
    if (note === null) return;
    act(() => api(`/offline/bills/${b.id}/handled`, { note }), `${b.bill_no}: done`);
  };
  const retry = (b: Bill) => act(async () => {
    const r = await api<{ status: string; problem?: string }>(`/offline/bills/${b.id}/retry`, {});
    if (r.status !== 'accepted') throw new Error(`${b.bill_no} still can't be saved: ${r.problem}`);
  }, `${b.bill_no}: saved as a sale`);
  const lost = async () => {
    const reason = await askText(`Write off ${d!.gaps.length} missing number${d!.gaps.length > 1 ? 's' : ''}? Their money is already in the drawer count. Reason`, '', { ok: 'Mark lost', placeholder: 'e.g. Counter 2 broke, bills not saved' });
    if (!reason) return;
    act(() => api('/offline/lost', { numbers: d!.gaps.map((g) => g.no), reason }), 'Missing numbers marked lost');
  };
  // A file saved from a counter (Waiting bills → Save to file), sent 50 at a time; a bill already here is not counted again.
  const loadFile = (f: File) => act(async () => {
    const j = JSON.parse(await f.text());
    if (j?.kind !== 'sku-pos-offline-bills' || !Array.isArray(j.bills)) throw new Error('This is not a file of offline bills');
    const res: { status: string }[] = [];
    for (let i = 0; i < j.bills.length; i += 50) res.push(...await api<{ status: string }[]>('/offline/sales', { bills: j.bills.slice(i, i + 50) }));
    const bad = res.filter((r) => r.status !== 'accepted').length;
    setMsg(`${res.length} bills read: ${res.length - bad} saved${bad ? `, ${bad} with a problem (below)` : ''}`);
  }, '');

  const n = { check: d?.bills.length ?? 0, gaps: d?.gaps.length ?? 0, short: d?.shortfalls.length ?? 0, activity: d?.silences.length ?? 0 };
  return (
    <>
      {paper && <PaperBill onClose={(saved) => { setPaper(false); if (saved) { setMsg(saved); load(); } }} />}
      <div className="spread page-head">
        <div><h1>Offline bills</h1><div className="muted">Bills made while a counter had no connection, and what to check about them</div></div>
        <div className="row tight">
          <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) loadFile(f); }} />
          <button onClick={() => file.current?.click()} data-tip="A file saved on a counter with Waiting bills → Save to file">Load bills from a file</button>
          <button className="primary" onClick={() => setPaper(true)} data-tip="Type in a bill written by hand while the till was down">Enter paper bill</button>
        </div>
      </div>
      {d && d.waiting.length > 0 && <div className="offline-bar">Still on a counter, not sent yet: {d.waiting.map((w) => `${w.till} ${w.waiting}`).join(', ')}</div>}
      <div className="row tight" role="tablist" aria-label="Show" style={{ marginBottom: 12 }}>
        {([['check', 'To check'], ['gaps', 'Missing numbers'], ['short', 'Sold without stock'], ['activity', 'Offline activity']] as const).map(([k, l]) =>
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'chip on' : 'chip'} onClick={() => setTab(k)}>{l}{n[k] ? ` ${n[k]}` : ''}</button>)}
      </div>
      {msg && <div className="ok" role="status">{msg}</div>}
      {err && <div className="err" role="alert">{err}</div>}
      {d && <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        {tab === 'check' && (d.bills.length ? <table>
          <thead><tr><th>Bill</th><th>Sold</th><th>Counter</th><th>What happened</th><th className="r">Total</th><th /></tr></thead>
          <tbody>{d.bills.map((b) => (
            <tr key={b.id}>
              <td className="mono">{b.bill_no}{b.invoice_no && b.invoice_no !== b.bill_no && <div className="muted">{b.invoice_no}</div>}</td>
              <td>{when(b.sold_at)}</td><td>{b.till ?? '—'}</td>
              <td>{b.status === 'problem' ? <span className="bad-text">Not saved: {b.problem}</span> : <>Saved as charged{b.notes.map((x, i) => <div key={i} className="muted">{x}</div>)}</>}</td>
              <td className="r">{b.total === null ? '—' : tk(Number(b.total))}</td>
              <td className="r"><div className="row tight end">
                {b.status === 'problem' && <button onClick={() => retry(b)} data-tip="Try to save it again, e.g. after turning the item back on">Try again</button>}
                <button className={b.status === 'problem' ? 'link danger' : ''} onClick={() => handle(b)}>{b.status === 'problem' ? 'Close' : 'Checked'}</button>
              </div></td>
            </tr>))}</tbody>
        </table> : <div className="empty" style={{ padding: 24 }}>Nothing to check. Offline bills that were saved without a difference don't show here.</div>)}

        {tab === 'gaps' && (d.gaps.length ? <>
          <div className="spread" style={{ padding: 12 }}>
            <span className="muted">Numbers a counter used before a later one arrived. Wait for that counter to send, or load its file. If the bills are lost, write them off.</span>
            <button className="link danger" onClick={lost}>Mark all lost</button>
          </div>
          <table><thead><tr><th>Number</th><th>Counter</th></tr></thead>
            <tbody>{d.gaps.map((g) => <tr key={g.no}><td className="mono">{g.no}</td><td>{g.till}</td></tr>)}</tbody></table>
        </> : <div className="empty" style={{ padding: 24 }}>No numbers missing</div>)}

        {tab === 'short' && (d.shortfalls.length ? <table>
          <thead><tr><th>Item</th><th>Store</th><th className="r">Sold without stock</th><th>Bill</th><th /></tr></thead>
          <tbody>{d.shortfalls.map((f) => (
            <tr key={f.id}><td>{f.product}<div className="muted mono">{f.sku}</div></td><td>{f.store}</td><td className="r">{f.quantity}</td><td className="mono">{f.invoice_no ?? '—'}</td>
              <td className="r"><button onClick={() => act(() => api(`/offline/shortfalls/${f.id}/resolve`, {}), `${f.product}: closed`)}
                data-tip="Do this after a stock count or a delivery put the numbers right">Sorted</button></td></tr>))}</tbody>
        </table> : <div className="empty" style={{ padding: 24 }}>Every offline sale had the stock it sold</div>)}

        {tab === 'activity' && (d.silences.length ? <table>
          <thead><tr><th>Counter</th><th>Silent from</th><th>For</th><th>Others online meanwhile</th><th className="r">Bills made</th></tr></thead>
          <tbody>{d.silences.map((s, i) => (
            <tr key={i}><td>{s.till}</td><td>{when(s.from_at)}</td><td>{mins(s.from_at, s.to_at)}</td>
              <td>{s.others_seen ? <span data-tip="Only this counter lost the connection: its cable, Wi-Fi or computer">Yes</span> : 'No (server or network down)'}</td>
              <td className="r">{s.bills}</td></tr>))}</tbody>
        </table> : <div className="empty" style={{ padding: 24 }}>No counter went quiet in the last 30 days</div>)}
      </div>}
    </>
  );
}

type PLine = { v: Variant; unitId: number; qty: string; price: string };
/** A bill written by hand while the till was down, typed in later. Saved like an offline bill at the prices written. */
function PaperBill({ onClose }: { onClose: (saved?: string) => void }) {
  const [tills, setTills] = useState<{ id: number; name: string; is_active: boolean }[]>([]);
  const [items, setItems] = useState<Variant[]>([]);
  const [pms, setPms] = useState<PayMethod[]>([]);
  const [tillId, setTillId] = useState(0);
  const [at, setAt] = useState('');
  const [paperNo, setPaperNo] = useState('');
  const [q, setQ] = useState('');
  const [lines, setLines] = useState<PLine[]>([]);
  const [method, setMethod] = useState('Cash');
  const [ref, setRef] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [id] = useState(() => uuid()); // saving twice (double click, retry) stays one bill
  useEffect(() => {
    api<{ tills: { id: number; name: string; is_active: boolean }[] }>('/structure').then((s) => { const t = s.tills.filter((x) => x.is_active); setTills(t); setTillId(t[0]?.id ?? 0); });
    apiAll<Variant>('/variants?q=').then(setItems);
    api<PayMethod[]>('/payment-methods').then((p) => setPms(p.filter((m) => m.is_active)));
  }, []);
  const measuredU = (l: PLine) => !!l.v.measure && l.v.units.find((u) => u.id === l.unitId)!.quantity === 1;
  const qtyOf = (l: PLine) => measuredU(l) ? Math.round(Number(l.qty) * l.v.measure!.size) : Math.round(Number(l.qty));
  const totalOf = (l: PLine) => lineTk(Number(l.price), qtyOf(l), measuredU(l) ? l.v.measure!.size : 1);
  const sum = lines.reduce((t, l) => t + totalOf(l), 0);
  const pick = (text: string) => {
    const t = text.trim().toLowerCase();
    const v = items.find((x) => x.sku.toLowerCase() === t || x.units.some((u) => u.barcode === text.trim()) || `${x.product_name} ${x.options}`.trim().toLowerCase() === t);
    if (!v) return;
    const u = v.units.find((x) => x.barcode === text.trim()) ?? v.units[0];
    setLines((ls) => [...ls, { v, unitId: u.id, qty: '1', price: String(u.selling_price) }]);
    setQ('');
  };
  const pm = pms.find((m) => m.name === method);
  const why = !tillId ? 'Choose the counter' : !at ? 'Enter when it was sold' : new Date(at) > new Date() ? 'The time is in the future' : !paperNo.trim() ? "Enter the number written on the paper"
    : !lines.length ? 'Add the items' : lines.some((l) => !(qtyOf(l) > 0) || !(Number(l.price) >= 0)) ? 'Every line needs a quantity and a price'
    : pm && pm.kind !== 'cash' && pm.ref_rule === 'required' && !ref.trim() ? `Enter the ${pm.name} reference` : '';
  const save = async () => {
    setErr(''); setBusy(true);
    try {
      const bill = { id, till_id: tillId, sold_at: new Date(at).toISOString(), payment_method: method,
        lines: lines.map((l) => ({ variant_unit_id: l.unitId, quantity: qtyOf(l), unit_price: Number(l.price), line_total: totalOf(l), ...(measuredU(l) ? { hand_written: true } : {}) })),
        payments: pm && pm.kind !== 'cash' ? [{ method_id: pm.id, amount: 0, reference: ref.trim() }] : undefined, checks: [] };
      const r = await api<{ status: string; no: string; problem?: string }>('/offline/paper', { bill, paper_no: paperNo.trim() });
      onClose(r.status === 'accepted' ? `Paper bill ${paperNo} saved as ${r.no}` : `Paper bill ${paperNo} kept as ${r.no} with a problem: ${r.problem}`);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="backdrop">
      <div className="modal wide" role="dialog" aria-label="Enter paper bill">
        <div className="spread"><h2>Enter paper bill</h2><button onClick={() => onClose()}>Close</button></div>
        <p className="muted">Type it as written. The prices on the paper are kept; differences from today's prices are noted for you.</p>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <label>Counter<select value={tillId} onChange={(e) => setTillId(Number(e.target.value))}>{tills.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label>Sold at<input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></label>
          <label>Number on the paper<input value={paperNo} onChange={(e) => setPaperNo(e.target.value)} placeholder="e.g. 0042" /></label>
        </div>
        <label style={{ display: 'block', marginTop: 12 }}>Add item
          <input list="paper-items" value={q} placeholder="Scan, or type SKU or name" onChange={(e) => { setQ(e.target.value); pick(e.target.value); }} onKeyDown={(e) => e.key === 'Enter' && pick(q)} />
          <datalist id="paper-items">{items.slice(0, 2000).map((v) => <option key={v.id} value={`${v.product_name} ${v.options}`.trim()}>{v.sku}</option>)}</datalist>
        </label>
        {lines.length > 0 && <table style={{ marginTop: 8 }}>
          <thead><tr><th>Item</th><th>Unit</th><th className="r">Quantity</th><th className="r">Price</th><th className="r">Amount</th><th /></tr></thead>
          <tbody>{lines.map((l, i) => {
            const set = (p: Partial<PLine>) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, ...p } : x)));
            return <tr key={i}>
              <td>{l.v.product_name}<div className="muted">{l.v.options}</div></td>
              <td>{l.v.units.length > 1 ? <select value={l.unitId} onChange={(e) => { const u = l.v.units.find((x) => x.id === Number(e.target.value))!; set({ unitId: u.id, price: String(u.selling_price) }); }}>
                {l.v.units.map((u) => <option key={u.id} value={u.id}>{u.unit}</option>)}</select> : l.v.units[0].unit}</td>
              <td className="r"><input className="num" style={{ width: 80 }} inputMode="decimal" value={l.qty} onChange={(e) => set({ qty: e.target.value })} />{measuredU(l) && ` ${l.v.measure!.code.toLowerCase()}`}</td>
              <td className="r"><input className="num" style={{ width: 90 }} inputMode="decimal" value={l.price} onChange={(e) => set({ price: e.target.value })} /></td>
              <td className="r">{tk(totalOf(l))}</td>
              <td className="r"><button className="link danger" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>Remove</button></td>
            </tr>;
          })}</tbody>
          <tfoot><tr><td colSpan={4}>Before VAT (added from the counter's rate)</td><td className="r"><b>{tk(sum)}</b></td><td /></tr></tfoot>
        </table>}
        <div className="row" style={{ marginTop: 12 }}>
          <label>Paid by<select value={method} onChange={(e) => setMethod(e.target.value)}>{pms.map((m) => <option key={m.id}>{m.name}</option>)}</select></label>
          {pm && pm.kind !== 'cash' && <label>Reference<input value={ref} onChange={(e) => setRef(e.target.value)} /></label>}
        </div>
        {err && <div className="err" role="alert">{err}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
          <button onClick={() => onClose()}>Cancel</button>
          <button className="primary" disabled={!!why || busy} data-tip={why} onClick={save}>{busy ? 'Saving…' : 'Save bill'}</button>
        </div>
      </div>
    </div>
  );
}
