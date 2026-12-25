// Phase 3: money with suppliers. Supplier bills (with the three-way check), payments, statement, return to supplier.
import { ask, askText } from '../../components/Dialog';
import { showDate } from '../inventory/Batches';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { api, apiAll, day, packs, tk, type Account, type Variant, shift } from '../../app/api';
import { Head, Sheet } from '../../components/Docs';
import { Aging } from '../sales/Aging';
import { useStore } from '../../components/StorePicker';

type Payable = { id: number; name: string; phone: string; address: string; balance: number; owed: number; advance: number; overdue: number; unbilled: number; last_delivery: string | null };
type Bill = { id: number; bill_no: string; supplier_id: number; supplier: string; supplier_ref: string; bill_date: string; due_date: string;
  amount: number; expected: number; note: string; paid: number; due: number; status: 'paid' | 'part' | 'unpaid'; overdue: boolean; prepared_by: string;
  receipts: { id: number; grn_no: string }[] | null };
type Unbilled = { id: number; grn_no: string; challan: string | null; created_at: string; po_no: string | null; is_quick: boolean; value: number;
  lines: { name: string; sku: string; unit: string; received: number; rejected: number; ordered: number | null; order_price: number | null; unit_cost: number | null }[] };
type StLine = { kind: 'bill' | 'payment' | 'return' | 'refund'; id: number; no: string; ref: string; day: string; due: string | null; charge: number; paid: number; note: string; voided_at: string | null; balance: number };
type Statement = { supplier: Payable; lines: StLine[]; balance: number; overdue: number; bills: Bill[] };
type DebitNote = { id: number; dn_no: string; voided_at: string | null; void_reason: string; supplier: string; supplier_phone: string; supplier_address: string; reason: string; note: string; amount: number;
  prepared_by: string; created_at: string; lines: { name: string; sku: string; unit: string; quantity: number; unit_price: number }[] };

const isoIn = (days = 0) => shift({ days });
const addDays = (from: string, days: number) => { const d = new Date(from + 'T00:00'); d.setDate(d.getDate() + days); return d.toLocaleDateString('en-CA'); };
const METHODS = [['cash', 'Cash'], ['bank', 'Bank'], ['mobile', 'Mobile wallet'], ['cheque', 'Cheque']] as const;
const BILL_BADGE = { paid: ['green', 'Paid'], part: ['blue', 'Part paid'], unpaid: ['', 'Unpaid'] } as const;

const BillStatus = ({ b }: { b: Bill }) => (
  <><span className={'badge ' + BILL_BADGE[b.status][0]}>{BILL_BADGE[b.status][1]}</span>{b.overdue && <> <span className="badge out">Overdue</span></>}</>
);

// ---------- Purchasing → Supplier bills ----------
export function SupplierBills({ sub }: { sub: string }) {
  const [kind, sid] = sub.split('/');
  if (kind === 'new') return <NewBill supplierId={Number(sid) || 0} />;
  return <BillList />;
}

function BillList() {
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const [rows, setRows] = useState<Bill[] | null>(null);
  const [err, setErr] = useState('');
  const load = () => api<Bill[]>(`/supplier-bills?status=${filter}`).then(setRows);
  useEffect(() => { load(); }, [filter]);
  const cancel = async (b: Bill) => {
    if (!await ask(`Cancel ${b.bill_no}? Its deliveries become unbilled again.`)) return;
    try { setErr(''); await api(`/supplier-bills/${b.id}/void`, {}); load(); } catch (e) { setErr((e as Error).message); }
  };
  const owed = (rows ?? []).reduce((s, b) => s + b.due, 0);

  return (
    <>
      <div className="spread page-head"><h1>Supplier bills</h1>
        <button className="primary" onClick={() => { location.hash = 'supplier-bills/new'; }}>Enter a bill</button></div>
      <div className="steps" style={{ marginBottom: 12 }}>
        When the supplier's invoice comes, enter it here against the deliveries it covers. The system checks it against what you ordered and what
        actually arrived, so you only pay for goods you received at the agreed price.
      </div>
      <div className="spread" style={{ marginBottom: 8 }}>
        <div className="row tight">
          {(['open', 'all'] as const).map((f) => <button key={f} className={'chip' + (filter === f ? ' on' : '')} onClick={() => setFilter(f)}>{f === 'open' ? 'Not fully paid' : 'All'}</button>)}
        </div>
        {filter === 'open' && rows && <span className="muted">Still to pay: <b>{tk(owed)}</b></span>}
      </div>
      {err && <div className="err card" role="alert">{err}</div>}
      <div className="card flush">
        {!rows ? <p className="muted pad">Loading…</p> : rows.length === 0 ? (
          <div className="empty" style={{ margin: 16 }}><b>{filter === 'open' ? 'Every bill is paid' : 'No bills yet'}</b>
            <span className="muted">Enter a bill when a supplier's invoice arrives.</span></div>
        ) : (
          <table>
            <thead><tr><th>Bill</th><th>Supplier</th><th>Their invoice</th><th>Deliveries</th><th>Bill date</th><th>Pay by</th>
              <th className="r">Amount</th><th className="r">Still to pay</th><th>Status</th><th /></tr></thead>
            <tbody>{rows.map((b) => (
              <tr key={b.id}>
                <td className="mono">{b.bill_no}<div className="muted">{b.prepared_by}</div></td>
                <td><button className="link" onClick={() => { location.hash = `suppliers/${b.supplier_id}`; }}>{b.supplier}</button></td>
                <td>{b.supplier_ref || '—'}</td>
                <td className="mono">{b.receipts?.map((r) => <div key={r.id}>{r.grn_no}</div>)}</td>
                <td>{day(b.bill_date)}</td>
                <td>{day(b.due_date)}</td>
                <td className="r">{tk(b.amount)}{b.amount !== b.expected && <div className="muted" title={b.note}>received {tk(b.expected)}</div>}</td>
                <td className="r">{b.due ? tk(b.due) : '—'}</td>
                <td><BillStatus b={b} /></td>
                <td>{b.status === 'unpaid' && <button className="danger" onClick={() => cancel(b)}>Cancel</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </>
  );
}

function NewBill({ supplierId }: { supplierId: number }) {
  const [suppliers, setSuppliers] = useState<Payable[]>([]);
  const [supplier, setSupplier] = useState(supplierId);
  const [recs, setRecs] = useState<Unbilled[] | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [ref, setRef] = useState('');
  const [billDate, setBillDate] = useState(isoIn());
  const [due, setDue] = useState(isoIn(15));
  const [amount, setAmount] = useState('');
  const [typed, setTyped] = useState(false);
  const [note, setNote] = useState('');
  const [vat, setVat] = useState('');
  const [agree, setAgree] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { api<Payable[]>('/payables').then(setSuppliers); }, []);
  useEffect(() => {
    setRecs(null); setPicked(new Set()); setTyped(false);
    if (supplier) api<Unbilled[]>(`/suppliers/${supplier}/unbilled`).then((r) => { setRecs(r); setPicked(new Set(r.map((x) => x.id))); });
  }, [supplier]);

  const expected = (recs ?? []).filter((r) => picked.has(r.id)).reduce((s, r) => s + r.value, 0);
  useEffect(() => { if (!typed) setAmount(expected ? String(+expected.toFixed(2)) : ''); }, [expected, typed]);
  const billed = Number(amount) || 0;
  const vatTk = Number(vat) || 0;
  const diff = Math.round((billed - vatTk - expected) * 100) / 100; // goods were received at prices without VAT
  const why = !supplier ? 'Choose a supplier' : !picked.size ? 'Tick the deliveries this bill is for' : billed <= 0 ? 'Enter the bill amount' : vatTk >= billed ? 'The VAT must be less than the bill amount'
    : diff !== 0 && !note.trim() ? 'Write why the amounts differ' : diff !== 0 && !agree ? 'Tick that you checked the difference' : '';

  const save = async () => {
    setErr(''); setBusy(true);
    try {
      await api('/supplier-bills', { supplier_id: supplier, supplier_ref: ref, bill_date: billDate, due_date: due, amount: billed, input_vat: vatTk,
        receipt_ids: [...picked], note, confirm_diff: diff !== 0 && agree });
      location.hash = 'supplier-bills';
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const toggle = (rid: number) => setPicked((p) => { const n = new Set(p); if (n.has(rid)) n.delete(rid); else n.add(rid); return n; });

  return (
    <>
      <div className="spread page-head"><h1>Enter a supplier bill</h1><button onClick={() => history.back()}>Back</button></div>
      <div className="card">
        <div className="form-grid">
          <label className="stack">Supplier
            <select value={supplier} onChange={(e) => setSupplier(Number(e.target.value))}>
              <option value={0}>Choose supplier</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}{s.unbilled ? ` (${s.unbilled} to bill)` : ''}</option>)}
            </select>
          </label>
          <label className="stack">Their invoice number<input value={ref} placeholder="as printed on the bill" onChange={(e) => setRef(e.target.value)} /></label>
          <label className="stack">Bill date<input type="date" value={billDate} max={isoIn()} onChange={(e) => setBillDate(e.target.value)} /></label>
          <div className="stack">
            <label htmlFor="due">Pay by</label>
            <div className="row tight">
              <input id="due" type="date" value={due} min={billDate} onChange={(e) => setDue(e.target.value)} />
              {[7, 15, 30].map((d) => <button key={d} type="button" className={'chip' + (due === addDays(billDate, d) ? ' on' : '')} onClick={() => setDue(addDays(billDate, d))}>{d} days</button>)}
            </div>
          </div>
        </div>
      </div>

      {supplier > 0 && (
        <div className="card">
          <h2>Deliveries on this bill</h2>
          {!recs ? <p className="muted">Loading…</p> : recs.length === 0 ? (
            <div className="empty"><b>Nothing to bill</b><span className="muted">Every delivery from this supplier is already on a bill. Receive goods first.</span></div>
          ) : (
            <table>
              <thead><tr><th style={{ width: 32 }} /><th>Delivery</th><th>Date</th><th>Order</th><th>Delivery note</th><th className="r">Value at order prices</th><th /></tr></thead>
              <tbody>{recs.map((r) => (
                <Fragment key={r.id}>
                  <tr className="click" onClick={() => toggle(r.id)}>
                    <td><input type="checkbox" aria-label={r.grn_no} checked={picked.has(r.id)} onChange={() => toggle(r.id)} onClick={(e) => e.stopPropagation()} /></td>
                    <td className="mono">{r.grn_no}</td><td>{day(r.created_at)}</td>
                    <td className="mono">{r.po_no}{r.is_quick && <span className="muted"> quick</span>}</td><td>{r.challan ?? '—'}</td>
                    <td className="r">{tk(r.value)}</td>
                    <td className="r"><button className="link" onClick={(e) => { e.stopPropagation(); setOpen(open === r.id ? null : r.id); }}>{open === r.id ? 'Hide' : 'Check items'}</button></td>
                  </tr>
                  {open === r.id && (
                    <tr><td /><td colSpan={6}>
                      <table className="inner">
                        <thead><tr><th>Item</th><th className="r">Ordered</th><th className="r">Received</th><th className="r">Rejected</th><th className="r">Order price</th><th className="r">To pay</th></tr></thead>
                        <tbody>{r.lines.map((l, i) => (
                          <tr key={i}><td>{l.name}<div className="mono muted">{l.sku}</div></td>
                            <td className="r">{l.ordered ?? '—'}</td><td className="r">{l.received} {l.unit}</td><td className="r">{l.rejected || ''}</td>
                            <td className="r">{tk(l.order_price ?? l.unit_cost ?? 0)}</td><td className="r">{tk((l.order_price ?? l.unit_cost ?? 0) * l.received)}</td></tr>
                        ))}</tbody>
                      </table>
                    </td></tr>
                  )}
                </Fragment>
              ))}</tbody>
            </table>
          )}
        </div>
      )}

      {supplier > 0 && recs && recs.length > 0 && (
        <div className="card">
          <h2>Check the bill</h2>
          <div className="check3">
            <div><div className="muted">1. Received, at order prices</div><div className="total">{tk(expected)}</div><div className="muted">{picked.size} deliveries; rejected goods are not counted</div></div>
            <div><label className="muted" htmlFor="amt">2. Amount on their bill</label>
              <input id="amt" className="total-input" inputMode="decimal" value={amount} onChange={(e) => { setTyped(true); setAmount(e.target.value); }} />
              <label className="stack" style={{ marginTop: 8 }}><span className="muted">of which VAT (from their VAT invoice)</span>
                <input inputMode="decimal" value={vat} placeholder="0" onChange={(e) => { setTyped(true); setVat(e.target.value); }} /></label></div>
            <div className={'verdict ' + (diff === 0 ? 'ok' : 'warn')} role="status">
              {diff === 0 ? <><b>Matches</b><span>The bill{vatTk ? ' without VAT' : ''} equals what you received at the agreed prices</span></>
                : <><b>{tk(Math.abs(diff))} {diff > 0 ? 'more' : 'less'} than received</b><span>{diff > 0 ? 'Check for price rises, extra charges or goods you rejected' : 'A discount, or goods they did not charge for'}</span></>}
            </div>
          </div>
          <label className="stack" style={{ marginTop: 16 }}>{diff !== 0 ? 'Why do the amounts differ? (required)' : 'Note (optional)'}
            <input value={note} placeholder={diff !== 0 ? 'e.g. Transport charge 120, agreed by phone' : ''} onChange={(e) => setNote(e.target.value)} /></label>
          {diff !== 0 && <label className="row"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I checked the difference with the supplier and accept this bill</label>}
          {err && <div className="err" role="alert">{err}</div>}
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
            {why && <span className="muted">{why}</span>}
            <button className="primary" disabled={!!why || busy} onClick={save}>Save bill</button>
          </div>
        </div>
      )}
    </>
  );
}

// ---------- Purchasing → Suppliers (balances and statements) ----------
export function Suppliers({ sub }: { sub: string }) {
  if (sub === 'aging') return <Aging kind="supplier" />;
  const sid = Number(sub);
  return sid ? <SupplierStatement id={sid} /> : <SupplierList />;
}

function SupplierList() {
  const [rows, setRows] = useState<Payable[] | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [err, setErr] = useState('');
  const load = () => api<Payable[]>('/payables').then(setRows);
  useEffect(() => { load(); }, []);
  const add = async (e: React.FormEvent) => {
    e.preventDefault(); setErr('');
    try { await api('/suppliers', { name, phone, address }); setName(''); setPhone(''); setAddress(''); load(); } catch (x) { setErr((x as Error).message); }
  };
  const total = (rows ?? []).reduce((s, r) => s + r.owed, 0);
  const held = (rows ?? []).reduce((s, r) => s + r.advance, 0);
  const overdue = (rows ?? []).reduce((s, r) => s + r.overdue, 0);

  return (
    <>
      <div className="spread page-head"><h1>Suppliers</h1>
        <span className="row tight"><span className="muted">You owe <b>{tk(total)}</b>{held > 0 && <> · advances with suppliers <b>{tk(held)}</b></>}{overdue > 0 && <> · <span className="badge out">{tk(overdue)} overdue</span></>}</span><button className="no-print" onClick={() => { location.hash = 'suppliers/aging'; }}>What you owe by due date</button></span></div>
      <div className="card flush">
        {!rows ? <p className="muted pad">Loading…</p> : (
          <table>
            <thead><tr><th>Supplier</th><th>Phone</th><th>Last delivery</th><th className="r">Deliveries not billed</th><th className="r">You owe</th><th className="r">Advance with them</th><th className="r">Overdue</th></tr></thead>
            <tbody>{rows.map((s) => (
              <tr key={s.id} className="click" onClick={() => { location.hash = `suppliers/${s.id}`; }}>
                <td><b>{s.name}</b><div className="muted">{s.address}</div></td>
                <td>{s.phone}</td><td>{day(s.last_delivery)}</td>
                <td className="r">{s.unbilled || ''}</td>
                <td className="r">{s.owed ? tk(s.owed) : '—'}</td>
                <td className="r">{s.advance ? tk(s.advance) : ''}</td>
                <td className="r">{s.overdue > 0 ? <span className="badge out">{tk(s.overdue)}</span> : ''}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
      <form className="card" onSubmit={add}>
        <h2>Add a supplier</h2>
        <div className="row">
          <input placeholder="Name" aria-label="Supplier name" value={name} onChange={(e) => setName(e.target.value)} style={{ width: 220 }} />
          <input placeholder="Phone" aria-label="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} style={{ width: 160 }} />
          <input className="grow" placeholder="Address" aria-label="Address" value={address} onChange={(e) => setAddress(e.target.value)} />
          <button disabled={!name.trim()}>Add</button>
        </div>
        {err && <div className="err" role="alert">{err}</div>}
      </form>
    </>
  );
}

const KIND = { bill: 'Bill', payment: 'Payment', return: 'Goods returned', refund: 'Refund from supplier' } as const;

function SupplierStatement({ id }: { id: number }) {
  const [st, setSt] = useState<Statement | null>(null);
  const [pay, setPay] = useState<'pay' | 'refund' | null>(null);
  const [print, setPrint] = useState(false);
  const [err, setErr] = useState('');
  const load = () => api<Statement>(`/suppliers/${id}/statement`).then(setSt);
  useEffect(() => { load(); }, [id]);
  if (!st) return <p className="muted">Loading…</p>;
  const voidMoney = async (l: StLine) => {
    if (!await ask(`Cancel ${l.no} (${tk(l.paid || l.charge)})?`)) return;
    try { setErr(''); await api(`/supplier-${l.kind === 'payment' ? 'payments' : 'refunds'}/${l.id}/void`, {}); load(); } catch (e) { setErr((e as Error).message); }
  };
  const holds = Math.max(0, -st.balance);
  const open = st.bills.filter((b) => b.status !== 'paid');

  return (
    <>
      <div className="spread page-head">
        <h1>{st.supplier.name}</h1>
        <div className="row tight">
          <button onClick={() => { location.hash = 'suppliers'; }}>All suppliers</button>
          <button onClick={() => setPrint(true)}>Print statement</button>
          <button onClick={() => { location.hash = `supplier-returns/new/${id}`; }}>Return goods</button>
          <button onClick={() => { location.hash = `supplier-bills/new/${id}`; }}>Enter a bill</button>
          {holds > 0 && <button onClick={() => setPay('refund')}>Refund received</button>}
          <button className="primary" onClick={() => setPay('pay')}>{st.balance > 0 ? 'Pay supplier' : 'Pay in advance'}</button>
        </div>
      </div>
      <div className="grid4" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
        {holds > 0
          ? <div className="card stat"><div className="label">Supplier holds (advance / credit)</div><div className="value">{tk(holds)}</div><div className="muted">used on the next bills, or ask for it back</div></div>
          : <div className="card stat"><div className="label">You owe</div><div className="value">{tk(st.balance)}</div><div className="muted">{st.supplier.phone}</div></div>}
        <div className="card stat"><div className="label">Overdue</div><div className="value">{tk(st.overdue)}</div><div className="muted">past the pay-by date</div></div>
        <div className="card stat"><div className="label">Bills not fully paid</div><div className="value">{open.length}</div>
          <div className="muted">{open[0] ? `oldest due ${day(open[0].due_date)}` : 'all paid'}</div></div>
      </div>
      {err && <div className="err card" role="alert">{err}</div>}
      {open.length > 0 && (
        <div className="card flush">
          <h2 className="pad" style={{ paddingBottom: 0 }}>Bills to pay (oldest is paid first)</h2>
          <table>
            <thead><tr><th>Bill</th><th>Their invoice</th><th>Pay by</th><th className="r">Amount</th><th className="r">Paid</th><th className="r">Still to pay</th><th>Status</th></tr></thead>
            <tbody>{open.map((b) => (
              <tr key={b.id}><td className="mono">{b.bill_no}</td><td>{b.supplier_ref}</td><td>{day(b.due_date)}</td>
                <td className="r">{tk(b.amount)}</td><td className="r">{b.paid ? tk(b.paid) : ''}</td><td className="r">{tk(b.due)}</td><td><BillStatus b={b} /></td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <div className="card flush">
        <h2 className="pad" style={{ paddingBottom: 0 }}>Statement</h2>
        {st.lines.length === 0 ? <p className="muted pad">Nothing yet. Bills, payments and returns appear here.</p> : (
          <table>
            <thead><tr><th>Date</th><th>What</th><th>Number</th><th>Details</th><th className="r">Bill</th><th className="r">Paid / returned</th><th className="r">Balance after</th><th /></tr></thead>
            <tbody>{st.lines.map((l) => (
              <tr key={l.kind + l.id} className={l.voided_at ? 'void' : ''}>
                <td>{day(l.day)}</td><td>{KIND[l.kind]}{l.voided_at && <> <span className="badge out">Cancelled</span></>}</td>
                <td className="mono">{l.no}</td><td>{l.ref}{l.note && <div className="muted">{l.note}</div>}</td>
                <td className="r">{l.charge ? tk(l.charge) : ''}</td><td className="r">{l.paid ? tk(l.paid) : ''}</td>
                <td className="r">{l.voided_at ? '' : l.balance < 0 ? <span title="The supplier holds this much of your money">{tk(-l.balance)} advance</span> : tk(l.balance)}</td>
                <td>{(l.kind === 'payment' || l.kind === 'refund') && !l.voided_at && <button className="danger" onClick={() => voidMoney(l)}>Cancel</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
      {pay && <PayModal st={st} mode={pay} close={() => setPay(null)} done={() => { setPay(null); load(); }} />}
      {print && <StatementDoc st={st} onClose={() => setPrint(false)} />}
    </>
  );
}

type OpenPO = { id: number; po_no: string; supplier_id: number; total: number; status: string };

function PayModal({ st, mode, close, done }: { st: Statement; mode: 'pay' | 'refund'; close: () => void; done: () => void }) {
  const refund = mode === 'refund';
  const owed = Math.max(0, st.balance);
  const holds = Math.max(0, -st.balance);
  const [amount, setAmount] = useState(refund ? String(holds) : owed ? String(st.overdue || owed) : '');
  const [method, setMethod] = useState<(typeof METHODS)[number][0]>('cash');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [po, setPo] = useState(0);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [acc, setAcc] = useState(0);
  useEffect(() => { api<Account[]>('/accounts?kind=money').then((a) => setAccounts(a.filter((x) => x.is_active))); }, []);
  // Default account per method is chosen by the server; another one (e.g. the safe, a second bank) can be picked here.
  const fits = accounts.filter((a) => a.money_type === ({ cash: 'cash', bank: 'bank', cheque: 'bank', mobile: 'mobile' } as const)[method]);
  const [pos, setPos] = useState<OpenPO[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!refund) api<OpenPO[]>('/purchase-orders?status=open').then((r) => setPos(r.filter((p) => p.supplier_id === st.supplier.id))); }, []);
  const n = Number(amount) || 0;
  const extra = refund ? 0 : Math.round((n - owed) * 100) / 100;
  const why = n <= 0 ? 'Enter the amount' : refund && n > holds ? `They hold only ${tk(holds)} of yours` : method !== 'cash' && !reference.trim() ? 'Add the reference' : '';
  const save = async () => {
    setErr(''); setBusy(true);
    try {
      await api(refund ? '/supplier-refunds' : '/supplier-payments', { supplier_id: st.supplier.id, amount: n, method, reference, note, account_id: fits.some((a) => a.id === acc) ? acc : undefined, ...(refund ? {} : { po_id: po || null }) });
      done();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="backdrop" onClick={close}>
      <div className="modal" role="dialog" aria-label={refund ? 'Refund from supplier' : 'Pay supplier'} style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
        <div className="spread"><h2 style={{ margin: 0 }}>{refund ? `Refund from ${st.supplier.name}` : `Pay ${st.supplier.name}`}</h2><button onClick={close}>Close</button></div>
        <p className="muted">{refund ? `${st.supplier.name} holds ${tk(holds)} of your money (advance or credit from returns). Record the cash they give back.`
          : owed ? `You owe ${tk(owed)}${st.overdue > 0 ? `, of which ${tk(st.overdue)} is overdue` : ''}. The payment clears the oldest bills first.`
          : holds ? `You owe nothing; they already hold ${tk(holds)} of yours. This payment is added to the advance.` : 'You owe nothing. This payment is kept as an advance for the next bills.'}</p>
        <label className="stack">Amount
          <div className="row tight">
            <input autoFocus inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            {!refund && st.overdue > 0 && st.overdue !== owed && <button className="chip" onClick={() => setAmount(String(st.overdue))}>Overdue</button>}
            {!refund && owed > 0 && <button className="chip" onClick={() => setAmount(String(owed))}>All owed</button>}
            {refund && <button className="chip" onClick={() => setAmount(String(holds))}>All</button>}
          </div>
        </label>
        {extra > 0 && <div className="verdict warn" style={{ border: '1px solid', borderRadius: 8, padding: '8px 12px', marginBottom: 12 }}>
          {owed ? `${tk(extra)} more than you owe: it will be kept as an advance for the next bills` : `The whole ${tk(n)} is an advance`}</div>}
        {!refund && extra > 0 && pos.length > 0 && <label className="stack">For purchase order (optional)
          <select value={po} onChange={(e) => setPo(Number(e.target.value))}>
            <option value={0}>Not for a specific order</option>{pos.map((p) => <option key={p.id} value={p.id}>{p.po_no} · {tk(p.total)}</option>)}
          </select></label>}
        <div className="stack">{refund ? 'Received by' : 'Paid by'}
          <div className="row tight">{METHODS.map(([k, l]) => <button key={k} className={'chip' + (method === k ? ' on' : '')} onClick={() => setMethod(k)}>{l}</button>)}</div>
        </div>
        {method !== 'cash' && <label className="stack">{method === 'cheque' ? 'Cheque number' : method === 'bank' ? 'Bank and transfer reference' : 'Transaction ID'}
          <input value={reference} onChange={(e) => setReference(e.target.value)} /></label>}
        {fits.length > 1 && <label className="stack">{refund ? 'Into' : 'From'}<select value={fits.some((a) => a.id === acc) ? acc : 0} onChange={(e) => setAcc(Number(e.target.value))}>
          <option value={0}>{fits[0].name} (usual)</option>{fits.slice(1).map((a) => <option key={a.id} value={a.id}>{a.name} ({tk(Number(a.balance))})</option>)}</select></label>}
        <label className="stack">Note (optional)<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
        {err && <div className="err" role="alert">{err}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          {why && <span className="muted">{why}</span>}
          <button className="primary" disabled={!!why || busy} onClick={save}>{refund ? 'Save refund' : 'Save payment'} {n > 0 && tk(n)}</button>
        </div>
      </div>
    </div>
  );
}

function StatementDoc({ st, onClose }: { st: Statement; onClose: () => void }) {
  const live = st.lines.filter((l) => !l.voided_at);
  return (
    <Sheet title={`Statement ${st.supplier.name}`} onClose={onClose}>{(shop) => (
      <>
        <Head shop={shop} doc="SUPPLIER STATEMENT" no={st.supplier.name} date={new Date().toISOString()} />
        <div style={{ marginBottom: 14 }}><b>Supplier:</b> {st.supplier.name}, {st.supplier.address} {st.supplier.phone}</div>
        <table>
          <thead><tr><th>Date</th><th>Document</th><th>Details</th><th className="r">Bill</th><th className="r">Paid / returned</th><th className="r">Balance</th></tr></thead>
          <tbody>{live.map((l) => (
            <tr key={l.kind + l.id}><td>{day(l.day)}</td><td>{KIND[l.kind]} {l.no}</td><td>{l.ref}</td>
              <td className="r">{l.charge ? tk(l.charge) : ''}</td><td className="r">{l.paid ? tk(l.paid) : ''}</td><td className="r">{l.balance < 0 ? `${tk(-l.balance)} CR` : tk(l.balance)}</td></tr>
          ))}</tbody>
          <tfoot><tr><td colSpan={5} className="r"><b>{st.balance < 0 ? 'Supplier holds (our credit)' : 'Balance owed to supplier'}</b></td><td className="r"><b>{tk(Math.abs(st.balance))}</b></td></tr></tfoot>
        </table>
        <div className="sign"><div>Prepared by</div><div>Checked by</div><div>Supplier</div></div>
      </>
    )}</Sheet>
  );
}

// ---------- Purchasing → Return to supplier ----------
const REASONS = ['Damaged / leaking', 'Expired', 'Faulty', 'Wrong item sent', 'Quality problem'];
type RLine = { v: Variant; unitId: number; qty: number; price: string; batchId?: number };
// Stock available for the line: the picked batch, or the whole item.
const rAvail = (l: RLine) => l.v.batches?.find((b) => b.id === l.batchId)?.quantity ?? l.v.stock_quantity;

export function SupplierReturns({ sub }: { sub: string }) {
  const [store, , storePick] = useStore('From');
  const [, sid] = sub.split('/');
  const [list, setList] = useState<DebitNote[]>([]);
  const [suppliers, setSuppliers] = useState<Payable[]>([]);
  const [all, setAll] = useState<Variant[]>([]);
  const [supplier, setSupplier] = useState(Number(sid) || 0);
  const [reason, setReason] = useState(REASONS[0]);
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<RLine[]>([]);
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [doc, setDoc] = useState<DebitNote | null>(null);
  const cancel = async (d: DebitNote) => {
    const reason = await askText(`Cancel ${d.dn_no}? The goods come back into stock and the ${tk(d.amount)} credit is removed.\n\nReason (e.g. "Entered by mistake", "Supplier refused the return"):`);
    if (!reason?.trim()) return;
    try { setMsg({}); await api(`/supplier-returns/${d.id}/void`, { reason }); load(); } catch (e) { setMsg({ err: (e as Error).message }); }
  };
  const load = () => { api<DebitNote[]>('/supplier-returns').then(setList); apiAll<Variant>('/variants?q=').then(setAll); api<Payable[]>('/payables').then(setSuppliers); };
  useEffect(load, []);

  const owed = suppliers.find((s) => s.id === supplier)?.owed ?? 0;
  const t = q.trim().toLowerCase();
  const found = useMemo(() => all.filter((v) => v.stock_quantity > 0 && (t ? `${v.product_name} ${v.options} ${v.sku}`.toLowerCase().includes(t) : supplier && v.supplier_id === supplier))
    .filter((v) => !lines.some((l) => l.v.id === v.id)).slice(0, 8), [all, t, supplier, lines]);
  const unit = (l: RLine) => l.v.units.find((u) => u.id === l.unitId)!;
  const set = (i: number, p: Partial<RLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const total = lines.reduce((s, l) => s + l.qty * (Number(l.price) || 0), 0);
  const tooMany = lines.find((l) => l.qty * unit(l).quantity > rAvail(l));
  const why = !supplier ? 'Choose a supplier' : !lines.length ? 'Add the items going back' : tooMany ? `Only ${rAvail(tooMany)} ${tooMany.v.product_name} in ${tooMany.batchId ? 'that batch' : 'stock'}`
    : '';

  const save = async () => {
    setMsg({});
    try {
      const r = await api<DebitNote>('/supplier-returns', { supplier_id: supplier, reason, note, warehouse_id: store || undefined,
        lines: lines.map((l) => ({ variant_unit_id: l.unitId, quantity: l.qty, unit_price: Number(l.price) || 0, batch_id: l.batchId })) });
      setMsg({ ok: `Saved as ${r.dn_no}: ${tk(total)} taken off what you owe` }); setLines([]); setNote(''); load();
    } catch (e) { setMsg({ err: (e as Error).message }); }
  };

  return (
    <>
      <h1>Return to supplier</h1>
      <p className="muted">For goods already in stock that go back to the supplier (damaged, expired, faulty). They leave stock now, and a debit note lowers what you owe.
        Goods refused at delivery are handled on the goods receipt instead.</p>
      <div className="cols">
        <div className="card">
          {storePick}
          <div className="form-grid">
            <label className="stack">Supplier
              <select value={supplier} onChange={(e) => { setSupplier(Number(e.target.value)); setLines([]); }}>
                <option value={0}>Choose supplier</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select></label>
            <label className="stack">Reason
              <select value={reason} onChange={(e) => setReason(e.target.value)}>{REASONS.map((r) => <option key={r}>{r}</option>)}</select></label>
          </div>
          <input style={{ width: '100%' }} aria-label="Find item" placeholder={supplier ? "Find item (showing this supplier's items)" : 'Find item'} value={q} onChange={(e) => setQ(e.target.value)} />
          <table style={{ marginTop: 8 }}>
            <tbody>{found.map((v) => (
              <tr key={v.id}>
                <td>{v.product_name} <span className="muted">{v.options}</span><div className="mono muted">{v.sku}</div></td>
                <td className="r muted">{packs(v.stock_quantity, v.units)}</td>
                <td className="r"><button onClick={() => { setLines((ls) => [...ls, { v, unitId: v.units[0].id, qty: 1, price: String(+v.cost_price.toFixed(2)) }]); setQ(''); }}>Add</button></td>
              </tr>
            ))}</tbody>
          </table>
          {found.length === 0 && <p className="muted">{supplier ? 'No matching items in stock.' : 'Choose a supplier to see their items.'}</p>}
        </div>

        <div className="card">
          <h2>Going back</h2>
          {lines.length === 0 && <p className="muted">No items yet.</p>}
          {lines.map((l, i) => (
            <div key={l.v.id} className="list-row">
              <div className="spread">{l.v.product_name} {l.v.options}
                <button className="icon-btn" aria-label={`Remove ${l.v.product_name}`} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>×</button></div>
              <div className="row tight">
                <input className="num" inputMode="numeric" aria-label="Quantity" value={l.qty} onChange={(e) => set(i, { qty: Math.max(1, Number(e.target.value.replace(/\D/g, '')) || 1) })} />
                <select value={l.unitId} onChange={(e) => { const u = l.v.units.find((x) => x.id === Number(e.target.value))!; set(i, { unitId: u.id, price: String(+(l.v.cost_price * u.quantity).toFixed(2)) }); }}>
                  {l.v.units.map((u) => <option key={u.id} value={u.id}>{u.unit}{u.quantity > 1 ? ` of ${u.quantity}` : ''}</option>)}
                </select>
                <span className="muted">at</span>
                <input className="num" inputMode="decimal" aria-label="Credit per unit" value={l.price} onChange={(e) => set(i, { price: e.target.value })} />
              </div>
              {l.v.track_batch && !!l.v.batches?.length && (
                <select aria-label="Batch" value={l.batchId ?? 0} onChange={(e) => set(i, { batchId: Number(e.target.value) || undefined })} style={{ marginTop: 4 }}>
                  <option value={0}>Any batch (expired first)</option>
                  {l.v.batches.filter((b) => !store || b.warehouse_id === store).map((b) => <option key={b.id} value={b.id}>Batch {b.batch_no} · {showDate(b.expiry_date)} · {b.quantity}{b.expired ? ' · expired' : ''}</option>)}
                </select>)}
            </div>
          ))}
          <label className="stack" style={{ marginTop: 12 }}>Note (optional)<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <div className="spread totals"><span className="muted">Credit from supplier</span><span className="total">{tk(total)}</span></div>
          {msg.err && <div className="err" role="alert">{msg.err}</div>}
          {msg.ok && <div className="ok">{msg.ok}</div>}
          {!why && total > owed && <div className="muted" style={{ marginTop: 8 }}>{owed ? `${tk(total - owed)} more than you owe: it stays with them as credit` : 'You owe them nothing: this becomes credit (use it on the next bill, or take a refund)'}</div>}
          {why && <div className="muted" style={{ marginTop: 8 }}>{why}</div>}
          <button className="primary" style={{ width: '100%', marginTop: 8 }} disabled={!!why} onClick={save}>Save return and debit note</button>
        </div>
      </div>

      <div className="card flush">
        <h2 className="pad" style={{ paddingBottom: 0 }}>Debit notes</h2>
        {list.length === 0 ? <p className="muted pad">No returns to suppliers yet.</p> : (
          <table>
            <thead><tr><th>Number</th><th>Date</th><th>Supplier</th><th>Items</th><th>Reason</th><th className="r">Credit</th><th /></tr></thead>
            <tbody>{list.map((d) => (
              <tr key={d.id}><td className="mono">{d.dn_no}{d.voided_at && <div><span className="badge out">Cancelled</span></div>}</td><td>{day(d.created_at)}</td><td>{d.supplier}</td>
                <td className={d.voided_at ? 'void' : ''}>{d.lines.map((l, i) => <div key={i}>{l.quantity} {l.unit} {l.name}</div>)}</td>
                <td>{d.reason}{d.voided_at && <div className="muted">Cancelled: {d.void_reason}</div>}</td>
                <td className={'r' + (d.voided_at ? ' void' : '')}>{tk(d.amount)}</td>
                <td><span className="row tight"><button onClick={() => setDoc(d)}>Print</button>{!d.voided_at && <button className="danger" onClick={() => cancel(d)}>Cancel</button>}</span></td></tr>
            ))}</tbody>
          </table>
        )}
      </div>
      {doc && <DebitNoteDoc d={doc} onClose={() => setDoc(null)} />}
    </>
  );
}

function DebitNoteDoc({ d, onClose }: { d: DebitNote; onClose: () => void }) {
  return (
    <Sheet title={d.dn_no} onClose={onClose}>{(shop) => (
      <>
        <Head shop={shop} doc="DEBIT NOTE" no={d.dn_no} date={d.created_at} />
        {d.voided_at && <p style={{ textAlign: 'center', fontSize: 18 }}><b>*** CANCELLED: {d.void_reason} ***</b></p>}
        <div style={{ marginBottom: 14 }}><b>To (supplier):</b> {d.supplier}, {d.supplier_address} {d.supplier_phone}</div>
        <p>The goods below are returned to you. Please credit our account with <b>{tk(d.amount)}</b>.</p>
        <table>
          <thead><tr><th>#</th><th>Item</th><th className="r">Quantity</th><th className="r">Price</th><th className="r">Amount</th></tr></thead>
          <tbody>{d.lines.map((l, i) => (
            <tr key={i}><td>{i + 1}</td><td>{l.name}<div className="mono">{l.sku}</div></td><td className="r">{l.quantity} {l.unit}</td>
              <td className="r">{tk(l.unit_price)}</td><td className="r">{tk(l.unit_price * l.quantity)}</td></tr>
          ))}</tbody>
          <tfoot><tr><td colSpan={4} className="r"><b>Total credit</b></td><td className="r"><b>{tk(d.amount)}</b></td></tr></tfoot>
        </table>
        <p><b>Reason:</b> {d.reason}{d.note && ` (${d.note})`}</p>
        <div className="sign"><div>Prepared by{d.prepared_by && `: ${d.prepared_by}`}</div><div>Approved by</div><div>Received by (supplier)</div></div>
      </>
    )}</Sheet>
  );
}
