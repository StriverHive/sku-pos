// Restricted items at the till: what an item needs before it is sold (Setup → Features → Restricted items),
// and the box the cashier answers. The server checks the same answers again when the bill is saved.
import { useEffect, useState } from 'react';
import type { Customer, Restriction, Variant } from '../../app/api';
export type { Restriction };
export type Check =
  | { type: 'age'; age: number; variant_id?: number }
  | { type: 'rx'; variant_id: number; rx_no: string; seen: boolean; doctor: string; patient: string }
  | { type: 'buyer'; name: string; phone: string; nid: string };
export type RestrictedRules = { types: { age: boolean; rx: boolean; buyer: boolean; qty: boolean; hours: boolean; note: boolean };
  min_age: number; confirm: 'ask' | 'pin'; once_per_bill: boolean; qty_per_day: boolean };
export type Need = 'age' | 'rx' | 'buyer';

const inWindow = (t: string, h: { from: string; to: string }) => h.from <= h.to ? t >= h.from && t < h.to : t >= h.from || t < h.to;
const nowHM = () => new Date().toTimeString().slice(0, 5);

/** What the till must still ask for this item, given what this bill already confirmed; or a reason it can't be sold now. */
export function needsOf(R: RestrictedRules | null | undefined, v: Variant, checks: Check[]) {
  const r = v.restrict;
  if (!R || !r || !Object.keys(r).length) return { need: [] as Need[], age: 0, stop: '' };
  const t = R.types;
  if (t.hours && r.hours && !inWindow(nowHM(), r.hours)) return { need: [] as Need[], age: 0, stop: `${v.product_name} can only be sold ${r.hours.from}–${r.hours.to}` };
  const age = t.age && r.age !== undefined ? r.age || R.min_age : 0;
  const need: Need[] = [];
  if (age && !checks.some((k) => k.type === 'age' && k.age >= age && (R.once_per_bill || k.variant_id === v.id))) need.push('age');
  if (t.rx && r.rx && !checks.some((k) => k.type === 'rx' && k.variant_id === v.id)) need.push('rx');
  if (t.buyer && r.buyer && !checks.some((k) => k.type === 'buyer')) need.push('buyer');
  return { need, age, stop: '' };
}

export function RestrictedDialog({ v, need, age, customer, pin, onDone }: {
  v: Variant; need: Need[]; age: number; customer: Customer | null; pin: boolean; onDone: (answers: Check[] | null) => void;
}) {
  const [rx, setRx] = useState({ rx_no: '', seen: false, doctor: '', patient: customer?.name ?? '' });
  const [buyer, setBuyer] = useState({ name: customer?.name ?? '', phone: customer?.phone ?? '', nid: '' });
  const onlyAge = need.length === 1 && need[0] === 'age';
  const why = need.includes('rx') && !rx.rx_no.trim() && !rx.seen ? 'Enter the prescription number or tick "Prescription seen"'
    : need.includes('buyer') && (!buyer.name.trim() || buyer.phone.replace(/\D/g, '').length < 6) ? "Enter the buyer's name and phone" : '';
  const yes = () => {
    if (why) return;
    onDone([
      ...(need.includes('age') ? [{ type: 'age' as const, age }] : []),
      ...(need.includes('rx') ? [{ type: 'rx' as const, variant_id: v.id, ...rx }] : []),
      ...(need.includes('buyer') ? [{ type: 'buyer' as const, ...buyer }] : []),
    ]);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDone(null);
      if (onlyAge && (e.key === 'y' || e.key === 'Y')) { e.preventDefault(); yes(); }
      if (onlyAge && (e.key === 'n' || e.key === 'N')) { e.preventDefault(); onDone(null); }
    };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  });
  const name = `${v.product_name}${v.options ? ` ${v.options}` : ''}`;
  return (
    <div className="backdrop"><div className="modal restricted" style={{ maxWidth: 440 }} role="alertdialog" aria-labelledby="rq-title">
      <h2 id="rq-title">{need.includes('rx') ? 'Prescription item' : need.includes('buyer') ? 'Record the buyer' : 'Age-restricted item'}</h2>
      <p><b>{name}</b>{age > 0 && <span className="badge low" style={{ marginLeft: 8 }}>{age}+</span>}</p>
      {need.includes('age') && <p className="big-q">Is the customer {age} or older?</p>}
      {need.includes('rx') && <div className="stack-form">
        <div className="pair">
          <label className="stack">Prescription no.<input autoFocus value={rx.rx_no} onChange={(e) => setRx({ ...rx, rx_no: e.target.value })} /></label>
          <label className="row tight" style={{ alignSelf: 'end', marginBottom: 10 }}><input type="checkbox" checked={rx.seen} onChange={(e) => setRx({ ...rx, seen: e.target.checked })} /> Prescription seen</label>
        </div>
        <div className="pair">
          <label className="stack">Doctor<input value={rx.doctor} onChange={(e) => setRx({ ...rx, doctor: e.target.value })} /></label>
          <label className="stack">Patient<input value={rx.patient} onChange={(e) => setRx({ ...rx, patient: e.target.value })} /></label>
        </div>
      </div>}
      {need.includes('buyer') && <div className="stack-form">
        <div className="pair">
          <label className="stack">Buyer's name<input autoFocus={!need.includes('rx')} value={buyer.name} onChange={(e) => setBuyer({ ...buyer, name: e.target.value })} /></label>
          <label className="stack">Phone<input inputMode="tel" value={buyer.phone} onChange={(e) => setBuyer({ ...buyer, phone: e.target.value })} /></label>
        </div>
        <label className="stack">NID (optional)<input value={buyer.nid} onChange={(e) => setBuyer({ ...buyer, nid: e.target.value })} /></label>
      </div>}
      {pin && <p className="muted">A manager's PIN is asked when the bill is charged.</p>}
      <div className="row end" style={{ marginTop: 12 }}>
        <button onClick={() => onDone(null)}>{onlyAge ? 'No, remove (N)' : 'Not sold'}</button>
        <span data-tip={why || undefined}><button className="primary" disabled={!!why} autoFocus={onlyAge} onClick={yes}>{onlyAge ? 'Yes, sell (Y)' : 'Sell'}</button></span>
      </div>
    </div></div>
  );
}
