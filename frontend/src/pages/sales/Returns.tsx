import { ask, withPin } from '../../components/Dialog';
import { useEffect, useState } from 'react';
import { api, exchange, payLabel, returnValue, tk, type Return, type Sale } from '../../app/api';
import { ReceiptModal } from '../../components/Receipt';

const REASONS = ['Wrong size', 'Did not fit', 'Damaged / faulty', 'Changed mind', 'Colour not as expected', 'Other'];
type Pick = { qty: number; damaged: boolean };

export function Returns() {
  const [inv, setInv] = useState('');
  const [sale, setSale] = useState<Sale | null>(null);
  const [picks, setPicks] = useState<Record<number, Pick>>({});
  const [reason, setReason] = useState(REASONS[0]);
  const [method, setMethod] = useState('Cash');
  const [pms, setPms] = useState<string[]>(['Cash', 'Mobile', 'Card']);
  useEffect(() => { api<{ name: string }[]>('/payment-methods').then((x) => setPms(x.map((m) => m.name))).catch(() => {}); }, []);
  const [err, setErr] = useState('');
  const [list, setList] = useState<Return[]>([]);
  const [slip, setSlip] = useState<{ r: Return; sale: Sale } | null>(null);
  const [view, setView] = useState<Sale | null>(null);
  const loadList = () => api<Return[]>('/returns').then(setList);
  useEffect(() => { loadList(); }, []);

  const find = async (raw = inv) => {
    setErr(''); setSale(null); setPicks({});
    if (!raw.trim()) return setErr('Type the invoice number from the receipt, e.g. INV-2026-00123');
    try {
      const s = await api<Sale>(`/sales/find/${encodeURIComponent(raw.trim())}`);
      if (s.voided_at) return setErr(`${s.invoice_no} was cancelled; nothing to return`);
      setSale(s);
    } catch (e) { setErr((e as Error).message); }
  };

  const chosen = sale ? sale.lines.filter((l) => (picks[l.id]?.qty ?? 0) > 0) : [];
  const credit = sale ? Math.round(chosen.reduce((s, l) => s + returnValue(sale, l.line_total, picks[l.id].qty, l.quantity), 0) * 100) / 100 : 0;
  const body = () => ({
    sale_id: sale!.id, reason,
    lines: chosen.map((l) => ({ sale_line_id: l.id, quantity: picks[l.id].qty, restock: !picks[l.id].damaged })),
  });
  const set = (id: number, p: Partial<Pick>) => setPicks((x) => ({ ...x, [id]: { ...(x[id] ?? { qty: 0, damaged: reason === 'Damaged / faulty' }), ...p } }));

  const refund = async () => {
    setErr('');
    try {
      const done = await withPin((approval) => api<{ return: Return }>('/returns', { ...body(), refund_method: method, approval }));
      if (!done) return;
      const r = done.value;
      const full = (await api<Return[]>('/returns')).find((x) => x.id === r.return.id)!;
      setSlip({ r: full, sale: sale! }); setSale(null); setInv(''); loadList();
    } catch (e) { setErr((e as Error).message); }
  };

  const startExchange = () => {
    exchange.pending = { sale: sale!, ...body(), credit };
    location.hash = 'pos';
  };

  return (
    <>
      <h1>Returns & exchanges</h1>
      <div className="cols">
        <div className="card">
          <form className="row" onSubmit={(e) => { e.preventDefault(); find(); }}>
            <input autoFocus className="grow" style={{ padding: 11, fontSize: 15 }} placeholder="Invoice number from the receipt, e.g. INV-2026-00123, or just 123"
              value={inv} onChange={(e) => setInv(e.target.value)} />
            <button className="primary">Find bill</button>
          </form>
          {err && <div className="err">{err}</div>}
          {!sale && <p className="muted">The customer must bring the receipt. Items can be returned for money back, or swapped for other items (a different size, colour or product).</p>}
          {sale && (
            <>
              <div className="spread" style={{ margin: '12px 0' }}>
                <div><b>{sale.invoice_no}</b> <span className="muted">{new Date(sale.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })} · paid {tk(sale.total)} by {payLabel(sale.payment_method)}</span></div>
                <button className="link" onClick={() => setView(sale)}>View receipt</button>
              </div>
              <table>
                <thead><tr><th>Item</th><th className="r">Bought</th><th className="r">Paid each</th><th>Return</th><th>Damaged</th></tr></thead>
                <tbody>{sale.lines.map((l) => {
                  const left = l.quantity - l.returned;
                  const p = picks[l.id] ?? { qty: 0, damaged: false };
                  return (
                    <tr key={l.id} className={left ? '' : 'void'}>
                      <td>{l.name} <div className="muted">{l.options} {l.unit}</div></td>
                      <td className="r">{l.quantity}{l.returned > 0 && <div className="muted">{l.returned} returned</div>}</td>
                      <td className="r">{tk(returnValue(sale, l.line_total, 1, l.quantity))}</td>
                      <td>{left > 0 ? (
                        <span className="qty">
                          <button onClick={() => set(l.id, { qty: Math.max(0, p.qty - 1) })}>−</button>
                          <input value={p.qty} readOnly />
                          <button onClick={() => set(l.id, { qty: Math.min(left, p.qty + 1) })}>+</button>
                        </span>) : <span className="muted">all returned</span>}</td>
                      <td>{left > 0 && <label title="Damaged items are not put back in stock">
                        <input type="checkbox" checked={p.damaged} onChange={(e) => set(l.id, { damaged: e.target.checked })} /> don't restock</label>}</td>
                    </tr>
                  );
                })}</tbody>
              </table>
            </>
          )}
        </div>

        <div className="card">
          <h2>Return</h2>
          {!chosen.length ? <p className="muted">Pick the items being brought back.</p> : (
            <>
              {chosen.map((l) => <div key={l.id} className="spread">{picks[l.id].qty} × {l.name} {l.options}<span>{tk(returnValue(sale!, l.line_total, picks[l.id].qty, l.quantity))}</span></div>)}
              <div className="spread total" style={{ marginTop: 8 }}>Value <span>{tk(credit)}</span></div>
              <div className="row" style={{ marginTop: 8 }}>Reason
                <select className="grow" value={reason} onChange={(e) => setReason(e.target.value)}>{REASONS.map((r) => <option key={r}>{r}</option>)}</select></div>
              <button className="primary big" onClick={startExchange}>Exchange: pick new items →</button>
              <p className="muted" style={{ textAlign: 'center', margin: '8px 0' }}>or give the money back</p>
              <div className="row">
                {pms.map((m) => <button key={m} className={'grow ' + (m === method ? 'primary' : '')} onClick={() => setMethod(m)}>{payLabel(m)}</button>)}
              </div>
              <button className="big" onClick={async () => await ask(`Refund ${tk(credit)} by ${payLabel(method)}?`) && refund()}>Refund {tk(credit)}</button>
            </>
          )}
        </div>
      </div>

      <div className="card">
        <h2>Recent returns</h2>
        <table>
          <thead><tr><th>Return</th><th>Date</th><th>From bill</th><th>Items</th><th>Reason</th><th className="r">Value</th><th>Settled by</th></tr></thead>
          <tbody>{list.map((r) => (
            <tr key={r.id}>
              <td className="mono">{r.return_no}</td>
              <td>{new Date(r.created_at).toLocaleDateString('en-GB')}</td>
              <td className="mono">{r.sale_no}</td>
              <td>{r.lines.map((l, i) => <div key={i}>{l.quantity} × {l.name} {!l.restock && <span className="badge out">not restocked</span>}</div>)}</td>
              <td>{r.reason}</td>
              <td className="r">{tk(r.amount)}</td>
              <td>{r.exchange_sale_id ? <>Exchange <span className="mono">{r.exchange_sale_no}</span></> : null}
                {r.customer_credit > 0 && <div>Taken off what they owe {tk(r.customer_credit)}</div>}{r.refund_amount > 0 && <div>Refund {tk(r.refund_amount)} {payLabel(r.refund_method)}</div>}</td>
            </tr>
          ))}</tbody>
        </table>
        {list.length === 0 && <p className="muted">No returns yet.</p>}
      </div>

      {slip && <ReturnSlip r={slip.r} onClose={() => setSlip(null)} />}
      {view && <ReceiptModal sale={view} onClose={() => setView(null)} />}
    </>
  );
}

export function ReturnSlip({ r, onClose }: { r: Return; onClose: () => void }) {
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 380 }} onClick={(e) => e.stopPropagation()}>
        <div className="receipt">
          <div className="c big">RETURN SLIP</div>
          <div className="c">{r.return_no} · for {r.sale_no}</div>
          <div className="c">{new Date(r.created_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}</div>
          <hr />
          {r.lines.map((l, i) => <div key={i} className="spread"><span>{l.quantity} {l.unit} {l.name}</span><span>{l.amount.toFixed(2)}</span></div>)}
          <hr />
          {r.customer_credit > 0 && <div className="spread"><span>Off customer's dues</span><span>{r.customer_credit.toFixed(2)}</span></div>}
          <div className="spread big"><span>REFUND</span><span>{tk(r.refund_amount)}</span></div>
          <div>Paid back by {payLabel(r.refund_method)}</div>
          <div>Reason: {r.reason}</div>
          <hr />
          <div>Customer signature: ________________</div>
        </div>
        <div className="row" style={{ marginTop: 14, justifyContent: 'center' }}>
          <button className="primary" onClick={() => print()}>Print slip</button>
          <button onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
