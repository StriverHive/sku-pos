// Customer engine, due reminders: who to remind about their baki, a ready WhatsApp message each, and a log of what was sent.
import { Fragment, useEffect, useState } from 'react';
import { api, day, tk } from '../../app/api';

type Stage = 'soon' | 'overdue' | 'late';
type Row = { id: number; name: string; phone: string; owes: number; stage: Stage; days_unpaid: number; due_on: string | null;
  last_reminded: string | null; recent: boolean; message: string };
type Data = { list: Row[]; lang: 'en' | 'bn'; gap: number; credit_days: number; month: { customers: number; owed: number; paid_customers: number; paid: number } };
export type Reminder = { id: number; owes: string; stage: Stage; message: string; prepared_by: string; created_at: string };

const STAGE: Record<Stage, [string, string]> = { soon: ['Not due yet', ''], overdue: ['Overdue', 'low'], late: ['Long overdue', 'out'] };
export const ago = (d: string) => {
  const n = Math.floor((Date.now() - new Date(d).getTime()) / 86400000);
  return n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`;
};
const waLink = (phone: string, text: string) => `https://wa.me/${phone.replace(/\D/g, '').replace(/^0/, '880')}?text=${encodeURIComponent(text)}`;

export function Remind() {
  const [lang, setLang] = useState<'en' | 'bn' | ''>('');
  const [d, setD] = useState<Data | null>(null);
  const [showRecent, setShowRecent] = useState(false);
  const [showSoon, setShowSoon] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [edited, setEdited] = useState<Record<number, string>>({});
  const [editing, setEditing] = useState<number | null>(null);
  const [sent, setSent] = useState<Set<number>>(new Set());
  const [err, setErr] = useState('');
  const load = () => api<Data>(`/reminders${lang ? `?lang=${lang}` : ''}`).then((x) => { setD(x); setEdited({}); });
  useEffect(() => { load(); }, [lang]);
  if (!d) return null;

  const rows = d.list.filter((r) => (showSoon || r.stage !== 'soon') && (showRecent || !r.recent || sent.has(r.id)));
  const text = (r: Row) => edited[r.id] ?? r.message;
  // Open WhatsApp first (inside the click, so the browser allows it), then log it.
  const send = (r: Row) => {
    window.open(waLink(r.phone, text(r)), '_blank', 'noopener');
    setSent(new Set(sent).add(r.id));
    api('/reminders', { customer_id: r.id, message: text(r), lang: d.lang }).catch((e) => setErr((e as Error).message));
  };
  const next = rows.find((r) => picked.has(r.id) && !sent.has(r.id));
  const toggle = (id: number) => { const p = new Set(picked); if (p.has(id)) p.delete(id); else p.add(id); setPicked(p); };
  const left = rows.filter((r) => picked.has(r.id) && !sent.has(r.id)).length;

  return (
    <>
      <div className="spread page-head">
        <div><h1>Remind customers</h1>
          <div className="muted">Customers who owe money, most overdue first. Credit is overdue after {d.credit_days} days.</div></div>
        <div className="row tight no-print">
          <button className="link" onClick={() => { location.hash = 'customers'; }}>Back to customers</button>
          <div className="seg" role="radiogroup" aria-label="Message language">
            {([['bn', 'বাংলা'], ['en', 'English']] as const).map(([k, l]) => (
              <button key={k} role="radio" aria-checked={d.lang === k} className={d.lang === k ? 'on' : ''} onClick={() => setLang(k)}>{l}</button>))}
          </div>
          <button className="primary" disabled={!next} onClick={() => next && send(next)}>
            {next ? `Send next: ${next.name}${left > 1 ? ` (${left} left)` : ''}` : 'Tick customers to send'}</button>
        </div>
      </div>

      <div className="grid4" style={{ gridTemplateColumns: 'repeat(3, 1fr)', marginBottom: 16 }}>
        <div className="card stat"><div className="label">Waiting for a reminder</div><div className="value">{d.list.filter((r) => r.stage !== 'soon' && !r.recent).length}</div>
          <div className="muted">overdue, not reminded in {d.gap} days</div></div>
        <div className="card stat"><div className="label">Reminded this month</div><div className="value">{d.month.customers}</div>
          <div className="muted">owing {tk(d.month.owed)} when reminded</div></div>
        <div className="card stat"><div className="label">Paid after a reminder</div><div className="value">{tk(d.month.paid)}</div>
          <div className="muted">from {d.month.paid_customers} of them this month</div></div>
      </div>

      {err && <div className="err" role="alert">{err}</div>}
      <div className="card flush">
        <div className="row pad">
          <label><input type="checkbox" checked={rows.length > 0 && rows.every((r) => picked.has(r.id))}
            onChange={(e) => setPicked(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} /> Tick all</label>
          <label><input type="checkbox" checked={showRecent} onChange={(e) => setShowRecent(e.target.checked)} /> Show customers reminded in the last {d.gap} days</label>
          <label><input type="checkbox" checked={showSoon} onChange={(e) => setShowSoon(e.target.checked)} /> Include customers not overdue yet</label>
        </div>
        <table>
          <thead><tr><th style={{ width: 36 }} /><th>Customer</th><th className="r">Owes</th><th>Due since</th><th>Status</th><th>Last reminded</th><th /></tr></thead>
          <tbody>{rows.map((r) => (
            <Fragment key={r.id}>
              <tr className={sent.has(r.id) ? 'void' : ''}>
                <td><input type="checkbox" aria-label={`Pick ${r.name}`} checked={picked.has(r.id)} onChange={() => toggle(r.id)} /></td>
                <td><a href={`#customers/${r.id}`}><b>{r.name}</b></a><div className="muted">{r.phone}</div></td>
                <td className="r"><b>{tk(r.owes)}</b></td>
                <td>{r.due_on ? day(r.due_on) : '—'}<div className="muted">unpaid {r.days_unpaid} days</div></td>
                <td><span className={'badge ' + STAGE[r.stage][1]}>{STAGE[r.stage][0]}</span></td>
                <td>{sent.has(r.id) ? <span className="ok">Sent now</span> : r.last_reminded ? <>{day(r.last_reminded)}<div className="muted">{ago(r.last_reminded)}</div></> : <span className="muted">Never</span>}</td>
                <td className="r"><div className="row end tight">
                  <button className="link" onClick={() => setEditing(editing === r.id ? null : r.id)}>{editing === r.id ? 'Close' : 'Edit message'}</button>
                  <button onClick={() => send(r)}>WhatsApp</button></div></td>
              </tr>
              {editing === r.id && <tr><td /><td colSpan={6}>
                <textarea className="msg-edit" aria-label={`Message to ${r.name}`} rows={3} value={text(r)} onChange={(e) => setEdited({ ...edited, [r.id]: e.target.value })} />
              </td></tr>}
            </Fragment>))}</tbody>
        </table>
        {rows.length === 0 && <div className="empty">{!d.list.length ? 'Nobody owes you money'
          : d.list.some((r) => r.stage !== 'soon') ? `Everyone overdue was reminded in the last ${d.gap} days`
          : `Nobody is overdue. ${d.list.length} customer(s) owe money but are within ${d.credit_days} days; tick "Include customers not overdue yet" for a friendly reminder`}</div>}
      </div>
      <p className="muted">WhatsApp opens with the message ready; press Send there. Each reminder is saved on the customer's profile. Message wording and your payment number are in Setup → Rules.</p>
    </>
  );
}

// On the customer profile: what was sent and when.
export function ReminderLog({ id }: { id: number }) {
  const [list, setList] = useState<Reminder[]>([]);
  useEffect(() => { api<Reminder[]>(`/customers/${id}/reminders`).then(setList); }, [id]);
  if (!list.length) return null;
  return (
    <div className="card">
      <h2>Reminders sent</h2>
      {list.map((r) => (
        <div key={r.id} className="list-row">
          <div className="spread"><span>{day(r.created_at)} · owed {tk(Number(r.owes))} · {STAGE[r.stage][0]}</span><span className="muted">{r.prepared_by || 'WhatsApp'}</span></div>
          <div className="muted">{r.message}</div>
        </div>))}
    </div>
  );
}
