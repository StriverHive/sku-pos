// Customer engine, kisti (installments): the till panel, the Kisti page, and plan cards on the customer profile.
import { useEffect, useState } from 'react';
import { api, day, payLabel, tk, type Customer, cur } from '../../app/api';
import { ReceivePayment } from './Customers';

export type KistiRules = { on: boolean; min_down_pct: number; plans: { months: number; charge: number }[]; guarantor_months: number; nid_required: boolean;
  departments: { id: number; name: string; kisti_allowed: boolean }[] };
export type KistiForm = { down: string; downMethod: string; months: number; first_due: string; nid: string; guarantor_name: string; guarantor_phone: string; imei: string };
type Part = { n: number; due_date: string; amount: number; paid: number; done: boolean };
type Plan = { id: number; plan_no: string; sale_id: number; invoice_no: string; customer_id: number; name: string; phone: string; nid: string; items: string; imei: string;
  guarantor_name: string; guarantor_phone: string; sold_at: string; total: number; down_payment: number; financed: number; charge_pct: number; charge: number; months: number;
  plan_total: number; left: number; schedule: Part[]; next: Part | null; late_count: number; late_amount: number; days_late: number; status: 'running' | 'late' | 'done' };

const iso = (d: Date) => d.toLocaleDateString('en-CA');
const nextMonth = () => { const d = new Date(); d.setMonth(d.getMonth() + 1); return iso(d); };
const r2 = (n: number) => Math.round(n * 100) / 100;

// Same rule as the server: same day each month, equal parts, the last one takes the rounding.
export function preview(total: number, months: number, first: string) {
  const paisa = Math.round(total * 100), part = Math.floor(paisa / months);
  const [y, m, d] = first.split('-').map(Number);
  return Array.from({ length: months }, (_, i) => {
    const last = new Date(Date.UTC(y, m - 1 + i + 1, 0)).getUTCDate();
    return { n: i + 1, due_date: new Date(Date.UTC(y, m - 1 + i, Math.min(d, last))).toISOString().slice(0, 10), amount: (i === months - 1 ? paisa - part * (months - 1) : part) / 100 };
  });
}

export const newKisti = (rules: KistiRules, due: number): KistiForm => ({
  down: String(Math.ceil(due * rules.min_down_pct) / 100), downMethod: 'Cash', months: rules.plans[0]?.months ?? 3, first_due: nextMonth(),
  nid: '', guarantor_name: '', guarantor_phone: '', imei: '',
});

// What is wrong with the form, or '' when it can be sent.
export function kistiProblem(rules: KistiRules, f: KistiForm, due: number, customer: Customer) {
  const down = Number(f.down) || 0, min = Math.ceil(due * rules.min_down_pct) / 100;
  if (down < min) return `Down payment at least ${tk(min)} (${rules.min_down_pct}%)`;
  if (down >= due) return 'The down payment covers the whole bill; use Cash instead';
  if (f.first_due <= iso(new Date())) return 'Choose the first installment date';
  if (rules.nid_required && !f.nid.trim() && !customer.nid) return 'Enter the NID number';
  if (rules.guarantor_months && f.months >= rules.guarantor_months && (!f.guarantor_name.trim() || !f.guarantor_phone.trim())) return 'Enter the guarantor';
  return '';
}

// At the till, under the payment buttons.
export function KistiPanel({ rules, f, set, due, customer }: { rules: KistiRules; f: KistiForm; set: (f: KistiForm) => void; due: number; customer: Customer }) {
  const down = Math.min(Number(f.down) || 0, due);
  const plan = rules.plans.find((p) => p.months === f.months) ?? rules.plans[0];
  const rest = r2(due - down);
  const charge = r2(Math.round(rest * plan.charge) / 100);
  const parts = rest > 0 ? preview(rest + charge, plan.months, f.first_due) : [];
  const needG = rules.guarantor_months > 0 && f.months >= rules.guarantor_months;
  const e = (p: Partial<KistiForm>) => set({ ...f, ...p });
  return (
    <section className="kisti-panel" aria-label="Installment plan">
      <div className="kp-head"><b>Installment plan</b><span className="muted">min. down {rules.min_down_pct}%</span></div>
      <div className="kp-grid">
        <label className="stack">Down payment<span className="num-unit"><input className="num" inputMode="decimal" value={f.down} onChange={(x) => e({ down: x.target.value })} /><span>{cur()}</span></span></label>
        <label className="stack">Paid by<select value={f.downMethod} onChange={(x) => e({ downMethod: x.target.value })}>
          {['Cash', 'Mobile', 'Card'].map((m) => <option key={m} value={m}>{payLabel(m)}</option>)}</select></label>
      </div>
      <div className="stack"><span>Months</span>
        <div className="seg kp-months" role="radiogroup" aria-label="Months">{rules.plans.map((p) => (
          <button type="button" key={p.months} role="radio" aria-checked={f.months === p.months} className={f.months === p.months ? 'on' : ''} onClick={() => e({ months: p.months })}>
            <b>{p.months}</b><small>{p.charge ? `+${p.charge}%` : 'no charge'}</small></button>))}</div></div>
      <div className="kp-grid">
        <label className="stack">First installment<input type="date" value={f.first_due} min={iso(new Date(Date.now() + 86400000))} onChange={(x) => e({ first_due: x.target.value })} /></label>
        <label className="stack">IMEI <span className="muted">(phones)</span><input value={f.imei} maxLength={40} inputMode="numeric" onChange={(x) => e({ imei: x.target.value })} /></label>
      </div>
      {!customer.nid && rules.nid_required && <label className="stack">NID number <span className="muted">({customer.name})</span><input value={f.nid} maxLength={30} inputMode="numeric" onChange={(x) => e({ nid: x.target.value })} /></label>}
      {needG && <div className="kp-grid">
        <label className="stack">Guarantor name<input value={f.guarantor_name} onChange={(x) => e({ guarantor_name: x.target.value })} /></label>
        <label className="stack">Guarantor phone<input inputMode="tel" value={f.guarantor_phone} onChange={(x) => e({ guarantor_phone: x.target.value })} /></label></div>}
      {parts.length > 0 && <div className="kisti-plan">
        <div className="spread"><span>Left after down payment</span><span>{tk(rest)}</span></div>
        {charge > 0 && <div className="spread muted"><span>Service charge {plan.charge}%</span><span>+ {tk(charge)}</span></div>}
        <div className="spread kp-each"><span>{plan.months} installments of</span><b>{tk(parts[0].amount)}</b></div>
        <ol className="kp-dates">{parts.map((p) => <li key={p.n}><span>{day(p.due_date)}</span><span>{tk(p.amount)}</span></li>)}</ol>
        <div className="spread muted"><span>Total to collect</span><span>{tk(r2(rest + charge))}</span></div>
      </div>}
    </section>
  );
}

const STATUS: Record<Plan['status'], [string, string]> = { running: ['On time', ''], late: ['Late', 'out'], done: ['Paid off', 'ok-badge'] };
const waLink = (phone: string, text: string) => `https://wa.me/${phone.replace(/\D/g, '').replace(/^0/, '880')}?text=${encodeURIComponent(text)}`;

function PlanCard({ p, shop, onPay }: { p: Plan; shop: string; onPay: (p: Plan) => void }) {
  const [open, setOpen] = useState(false);
  const msg = `Dear ${p.name}, your installment of ${tk(p.late_amount)} for ${p.items} (${p.plan_no}) at ${shop} was due on ${day(p.schedule.find((x) => !x.done)?.due_date ?? '')}. Please pay soon. Thank you.`;
  return (
    <>
      <tr className="click" onClick={() => setOpen(!open)}>
        <td><a href={`#customers/${p.customer_id}`} onClick={(e) => e.stopPropagation()}><b>{p.name}</b></a><div className="muted">{p.phone}</div></td>
        <td>{p.items}<div className="muted mono">{p.plan_no}{p.imei && ` · IMEI ${p.imei}`}</div></td>
        <td className="r">{tk(p.plan_total - p.left)}<div className="muted">of {tk(p.plan_total)}</div></td>
        <td className="r"><b>{tk(p.left)}</b></td>
        <td>{p.next ? <>{day(p.next.due_date)}<div className="muted">{tk(p.next.amount - p.next.paid)} · {p.next.n} of {p.months}</div></> : '—'}</td>
        <td><span className={'badge ' + STATUS[p.status][1]}>{STATUS[p.status][0]}</span>
          {p.status === 'late' && <div className="bad-text">{tk(p.late_amount)} · {p.days_late} days</div>}</td>
        <td className="r no-print" onClick={(e) => e.stopPropagation()}><div className="row end tight">
          {p.status === 'late' && <a className="btn" href={waLink(p.phone, msg)} target="_blank" rel="noreferrer"
            onClick={() => api('/reminders', { customer_id: p.customer_id, message: msg }).catch(() => {})}>WhatsApp</a>}
          {p.status !== 'done' && <button onClick={() => onPay(p)}>Take installment</button>}</div></td>
      </tr>
      {open && <tr><td colSpan={7} className="kisti-detail">
        <div className="muted">Sold {day(p.sold_at)} on {p.invoice_no} · bill {tk(p.total)} · down payment {tk(p.down_payment)}
          {p.charge > 0 && ` · service charge ${p.charge_pct}% ${tk(p.charge)}`}{p.nid && ` · NID ${p.nid}`}{p.guarantor_name && ` · guarantor ${p.guarantor_name} ${p.guarantor_phone}`}</div>
        <div className="kisti-parts">{p.schedule.map((x) => (
          <div key={x.n} className={'kisti-part' + (x.done ? ' done' : x.due_date < new Date().toLocaleDateString('en-CA') ? ' late' : '')}>
            <span>{x.n}. {day(x.due_date)}</span><b>{tk(x.amount)}</b><span className="muted">{x.done ? 'Paid' : x.paid > 0 ? `${tk(x.paid)} paid` : 'Open'}</span></div>))}</div>
      </td></tr>}
    </>
  );
}

export function KistiList({ customerId }: { customerId?: number }) {
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [show, setShow] = useState<'open' | 'late' | 'week' | 'done'>('open');
  const [pay, setPay] = useState<Plan | null>(null);
  const [shop, setShop] = useState('');
  const load = () => api<Plan[]>(`/kisti${customerId ? `?customer_id=${customerId}` : ''}`).then(setPlans);
  useEffect(() => { load(); api<{ name: string }>('/settings').then((s) => setShop(s.name)); }, [customerId]);
  if (!plans) return null;
  if (customerId && !plans.length) return null;
  const week = iso(new Date(Date.now() + 7 * 86400000));
  const shown = plans.filter((p) => show === 'done' ? p.status === 'done' : show === 'late' ? p.status === 'late'
    : show === 'week' ? p.status !== 'done' && !!p.next && p.next.due_date <= week : p.status !== 'done');
  const open = plans.filter((p) => p.status !== 'done');
  const filters = [['open', `Running (${open.length})`], ['late', `Late (${plans.filter((p) => p.status === 'late').length})`],
    ['week', 'Due in 7 days'], ['done', 'Paid off']] as const;
  return (
    <>
      {!customerId && <div className="grid4" style={{ gridTemplateColumns: 'repeat(3, 1fr)', marginBottom: 16 }}>
        <div className="card stat"><div className="label">Still to collect</div><div className="value">{tk(r2(open.reduce((t, p) => t + p.left, 0)))}</div><div className="muted">on {open.length} running plans</div></div>
        <div className="card stat"><div className="label">Late</div><div className={'value' + (plans.some((p) => p.status === 'late') ? ' bad-text' : '')}>{tk(r2(plans.reduce((t, p) => t + p.late_amount, 0)))}</div>
          <div className="muted">{plans.filter((p) => p.status === 'late').length} plans past a due date</div></div>
        <div className="card stat"><div className="label">Due in the next 7 days</div><div className="value">{tk(r2(open.filter((p) => p.next && p.next.due_date <= week).reduce((t, p) => t + (p.next!.amount - p.next!.paid), 0)))}</div>
          <div className="muted">next installments</div></div>
      </div>}
      <div className="card flush">
        <div className="spread pad">
          <h2 style={{ margin: 0 }}>{customerId ? 'Installment plans' : 'Plans'}</h2>
          {!customerId && <div className="seg" role="radiogroup" aria-label="Show">{filters.map(([k, l]) => (
            <button key={k} role="radio" aria-checked={show === k} className={show === k ? 'on' : ''} onClick={() => setShow(k)}>{l}</button>))}</div>}
        </div>
        <table>
          <thead><tr><th>Customer</th><th>Item</th><th className="r">Paid</th><th className="r">Left</th><th>Next installment</th><th>Status</th><th /></tr></thead>
          <tbody>{(customerId ? plans : shown).map((p) => <PlanCard key={p.id} p={p} shop={shop} onPay={setPay} />)}</tbody>
        </table>
        {!customerId && shown.length === 0 && <div className="empty">{plans.length ? 'No plans here' : 'No installment sales yet. Choose Installments at the till for a customer'}</div>}
      </div>
      {!customerId && <p className="muted">Click a plan to see its installments. A payment clears the customer's oldest dues first, as for all baki.</p>}
      {pay && <PayFor plan={pay} onClose={(d) => { setPay(null); if (d) load(); }} />}
    </>
  );
}

// Take installment: the usual payment form, starting at what is due now.
function PayFor({ plan, onClose }: { plan: Plan; onClose: (done: boolean) => void }) {
  const [c, setC] = useState<Customer | null>(null);
  useEffect(() => { api<Customer[]>(`/customers?q=${encodeURIComponent(plan.phone)}`).then((l) => setC(l.find((x) => x.id === plan.customer_id) ?? null)); }, [plan]);
  if (!c) return null;
  const now = plan.late_amount || (plan.next ? plan.next.amount - plan.next.paid : 0);
  return <ReceivePayment c={c} start={r2(now)} onClose={onClose} />;
}

export function KistiPage() {
  return (<><div className="page-head"><h1>Installments</h1><div className="muted">Installment plans: who pays how much, and when</div></div><KistiList /></>);
}
