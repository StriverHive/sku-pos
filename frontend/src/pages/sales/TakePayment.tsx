// A customer paying off Credit or an installment: by payment method (split into up to 4 parts), at the till or in
// the back office, or straight into an account (cheques, bank transfers; back office only). Rules: Setup → Features.
import { useEffect, useState } from 'react';
import { api, cur, day, tk, type Account, type Customer, type PayMethod, type Settings } from '../../app/api';
import { Segmented } from '../setup/Rules';

type Part = { method_id: number; amount: string; reference: string };
type Rules = { at_till: boolean; overpay: 'advance' | 'ask' | 'change'; unique_ref: boolean; check_mobile: boolean };
export type PaymentResult = {
  group_no: string; amount: number; cash_received: number | null; change: number; owes_before: number; owes_after: number; created_at: string;
  receipts: { rcv_no: string; amount: string; reference: string; method_id: number | null; check_status: string | null }[];
  next_due: { plan_no: string; n: number; due_date: string; left: number } | null;
};
const r2 = (n: number) => Math.round(n * 100) / 100;

export function TakePayment({ c, start, atTill = false, onClose }: { c: Customer; start?: number; atTill?: boolean; onClose: (done: boolean) => void }) {
  const owes = Math.max(0, Number(c.owes));
  const [ms, setMs] = useState<PayMethod[]>([]);
  const [rules, setRules] = useState<Rules | null>(null);
  const [parts, setParts] = useState<Part[]>([]);
  const [toAccount, setToAccount] = useState(false); // cheque or bank transfer straight into an account
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [acc, setAcc] = useState(0);
  const [ref, setRef] = useState('');
  const [isCheque, setIsCheque] = useState(false);
  const [extra, setExtra] = useState<'advance' | 'change'>('advance');
  const [next, setNext] = useState<PaymentResult['next_due']>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<PaymentResult | null>(null);
  useEffect(() => {
    api<PayMethod[]>('/payment-methods').then((m) => { setMs(m); setParts([{ method_id: m[0]?.id ?? 0, amount: String(start ?? owes), reference: '' }]); });
    api<{ rules: { customer_payments: Rules } }>('/features').then((f) => setRules(f.rules.customer_payments)).catch(() => {});
    api<{ status: string; next: { n: number; due_date: string; amount: number; paid: number } | null; plan_no: string }[]>(`/kisti?customer_id=${c.id}`)
      .then((ps) => { const p = ps.filter((x) => x.status !== 'done' && x.next).sort((a, b) => a.next!.due_date.localeCompare(b.next!.due_date))[0];
        if (p) setNext({ plan_no: p.plan_no, n: p.next!.n, due_date: p.next!.due_date, left: r2(p.next!.amount - p.next!.paid) }); }).catch(() => {});
    if (!atTill) api<Account[]>('/accounts?kind=money').then((a) => { const l = a.filter((x) => x.is_active && x.money_type !== 'cash'); setAccounts(l); setAcc(l[0]?.id ?? 0); });
  }, [c.id]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(!!done); };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [busy, done]);

  if (done) return <PaymentReceipt c={c} r={done} methods={ms} onClose={() => onClose(true)} />;
  const m = (id: number) => ms.find((x) => x.id === id);
  const set = (i: number, p: Partial<Part>) => setParts(parts.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const total = r2(parts.reduce((t, p) => t + (Number(p.amount) || 0), 0));
  const cashIn = r2(parts.reduce((t, p) => t + (m(p.method_id)?.kind === 'cash' ? Number(p.amount) || 0 : 0), 0));
  const over = toAccount ? 0 : r2(total - owes);
  const mode = rules?.overpay === 'ask' ? extra : rules?.overpay ?? 'advance';
  const change = over > 0 && mode === 'change' ? over : 0;
  const why = toAccount
    ? (!(Number(parts[0]?.amount) > 0) ? 'Enter the amount' : !ref ? 'Enter the cheque, slip or transaction number' : !acc ? 'Choose the account' : '')
    : total <= 0 ? 'Enter the amount'
      : parts.some((p) => !(Number(p.amount) > 0)) ? 'Every part needs an amount'
        : parts.find((p) => m(p.method_id)?.ref_rule === 'required' && !p.reference) ? `Enter the ${m(parts.find((p) => m(p.method_id)?.ref_rule === 'required' && !p.reference)!.method_id)!.name} reference`
          : change > cashIn ? "bKash, card and bank can't pay more than is owed; only cash gives change"
            : mode === 'change' && owes === 0 ? 'Nothing is owed' : '';

  const save = async (answer?: 'advance' | 'change') => {
    setErr(''); setBusy(true);
    try {
      const r = toAccount
        ? await api<PaymentResult>('/customer-receipts', { customer_id: c.id, amount: Number(parts[0]?.amount) || 0, account_id: acc, reference: ref, is_cheque: isCheque })
        : await api<PaymentResult>('/customer-receipts', { customer_id: c.id, at_till: atTill, extra: rules?.overpay === 'ask' ? answer ?? extra : undefined,
          payments: parts.map((p) => ({ method_id: p.method_id, amount: Number(p.amount), reference: p.reference })) });
      setDone(r);
    } catch (e) {
      const x = e as Error & { data?: { overpay?: number } };
      if (x.data?.overpay) setRules(rules ? { ...rules, overpay: 'ask' } : rules);
      setErr(x.message);
    } finally { setBusy(false); }
  };

  return (
    <div className="backdrop"><div className="modal" style={{ maxWidth: 460 }} role="dialog" aria-labelledby="rp-title">
      <h2 id="rp-title">Payment from {c.name}</h2>
      <div className="pay-summary">
        <div><span className="muted">Owes</span><b>{tk(owes)}</b></div>
        {Number(c.owes) < 0 && <div><span className="muted">Advance</span><b>{tk(-Number(c.owes))}</b></div>}
        {next && <div><span className="muted">Next installment</span><b>{tk(next.left)}</b><span className="muted">due {day(next.due_date)}</span></div>}
      </div>
      {next && owes > 0 && <div className="row tight" style={{ marginBottom: 8 }}>
        <button className="link" onClick={() => setParts([{ ...parts[0], amount: String(next.left) }])}>Pay the installment ({tk(next.left)})</button>
        <button className="link" onClick={() => setParts([{ ...parts[0], amount: String(owes) }])}>Pay all ({tk(owes)})</button>
      </div>}

      {!toAccount ? <>
        <div className="split-pay">
          {parts.map((p, i) => {
            const pm = m(p.method_id);
            return (
              <div key={i} className="split-row">
                <select aria-label="Paid by" value={p.method_id} onChange={(e) => set(i, { method_id: Number(e.target.value), reference: '' })}>
                  {ms.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
                <input aria-label="Amount" className="num" inputMode="decimal" value={p.amount} autoFocus={i === 0} onChange={(e) => set(i, { amount: e.target.value })} />
                {parts.length > 1 ? <button className="link" title="Fill in what is left" onClick={() => set(i, { amount: String(Math.max(0, r2(owes - (total - (Number(p.amount) || 0))))) })}>Rest</button> : <span />}
                {parts.length > 1 ? <button className="link" aria-label="Remove this part" onClick={() => setParts(parts.filter((_, j) => j !== i))}>×</button> : <span />}
                {pm && pm.ref_rule !== 'off' && <input className="ref" aria-label={`${pm.name} reference`} placeholder={`${pm.name} transaction ID${pm.ref_rule === 'required' ? '' : ' (optional)'}`}
                  value={p.reference} onChange={(e) => set(i, { reference: e.target.value })} />}
              </div>
            );
          })}
          <div className="row tight">
            {parts.length < 4 && ms.length > 1 && <button className="link" data-tip="Pay part by one method and the rest by another"
              onClick={() => setParts([...parts, { method_id: ms.find((x) => !parts.some((p) => p.method_id === x.id))?.id ?? ms[0].id, amount: String(Math.max(0, r2(owes - total))), reference: '' }])}>+ Split</button>}
            {!atTill && accounts.length > 0 && <button className="link" data-tip="A cheque or bank transfer goes straight into a bank or wallet account" onClick={() => setToAccount(true)}>Cheque or bank transfer</button>}
          </div>
        </div>
        {over > 0 && rules?.overpay === 'ask' && <div className="rule-ask">
          <span>{tk(over)} more than owed</span>
          <Segmented label="Extra money" value={extra} onChange={setExtra} options={[['advance', 'Keep as advance'], ['change', 'Give change']]}
            tips={{ advance: 'Used on their next Credit bill', change: 'Hand the extra cash back' }} />
        </div>}
        {over > 0 && mode === 'advance' && <p className="muted">{tk(over)} becomes an advance, used on their next Credit bill.</p>}
        {change > 0 && change <= cashIn && <p className="change-due">Give change <b>{tk(change)}</b></p>}
      </> : <>
        <div className="pair">
          <label className="stack">Amount ({cur()})<input autoFocus className="num" inputMode="decimal" value={parts[0]?.amount ?? ''} onChange={(e) => set(0, { amount: e.target.value })} /></label>
          <label className="stack">Into<select value={acc} onChange={(e) => setAcc(Number(e.target.value))}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        </div>
        <label className="stack">Cheque, slip or transaction no.<input value={ref} onChange={(e) => setRef(e.target.value)} /></label>
        {accounts.find((a) => a.id === acc)?.money_type === 'bank' && <label className="row tight" style={{ marginBottom: 12 }}>
          <input type="checkbox" checked={isCheque} onChange={(e) => setIsCheque(e.target.checked)} /> It is a cheque (shows in Money → Cheques until it clears)</label>}
        <button className="link" onClick={() => setToAccount(false)}>Back to payment methods</button>
      </>}

      {err && <div className="err" role="alert">{err}</div>}
      <div className="row end" style={{ marginTop: 12 }}>
        <button onClick={() => onClose(false)} disabled={busy}>Cancel</button>
        <span data-tip={why || undefined}><button className="primary" disabled={!!why || busy} onClick={() => save()}>{busy ? 'Saving…' : `Take ${tk(toAccount ? Number(parts[0]?.amount) || 0 : r2(total - change))}`}</button></span>
      </div>
    </div></div>
  );
}

// 80 mm slip for the customer: what they paid, how, and what they still owe.
export function PaymentReceipt({ c, r, methods, onClose }: { c: Customer; r: PaymentResult; methods: PayMethod[]; onClose: () => void }) {
  const [shop, setShop] = useState<Settings | null>(null);
  useEffect(() => { api<Settings>('/settings').then(setShop); }, []);
  if (!shop) return null;
  const pad = (a: string, b: string) => <div className="spread"><span>{a}</span><span>{b}</span></div>;
  const name = (id: number | null) => methods.find((m) => m.id === id)?.name ?? 'Account';
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 380 }} onClick={(e) => e.stopPropagation()}>
        <div className="receipt">
          <div className="c big">{shop.name}</div>
          <div className="c">{shop.address}</div>
          {shop.phone && <div className="c">Phone: {shop.phone}</div>}
          <hr />
          <div className="c big">PAYMENT RECEIVED</div>
          {pad(r.group_no, new Date().toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }))}
          <div>Customer: {c.name} {c.phone}</div>
          <hr />
          {pad('Owed before', r.owes_before.toFixed(2))}
          {r.receipts.map((x) => <div key={x.rcv_no}>{pad(`Paid by ${name(x.method_id)}${x.reference ? ` (${x.reference})` : ''}`, Number(x.amount).toFixed(2))}</div>)}
          {r.cash_received !== null && r.change > 0 && <>{pad('Cash given', r.cash_received.toFixed(2))}{pad('Change', r.change.toFixed(2))}</>}
          <hr />
          {pad(r.owes_after >= 0 ? 'Still owes' : 'Advance', Math.abs(r.owes_after).toFixed(2))}
          {r.next_due && <div className="c">Next installment {r.next_due.left.toFixed(2)} due {day(r.next_due.due_date)}</div>}
          <hr />
          <div className="c">{shop.receipt_footer}</div>
        </div>
        <div className="row" style={{ marginTop: 14, justifyContent: 'center' }}>
          <button className="primary" onClick={() => print()}>Print receipt</button>
          <button onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
