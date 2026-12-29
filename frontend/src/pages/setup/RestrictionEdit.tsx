// Restricted items editor, used on a category (covers everything below it) and on a product (its own rule).
// Only the check types switched on in Setup → Features → Restricted items are shown.
import { useEffect, useState } from 'react';
import { api, type Restriction } from '../../app/api';
import type { RestrictedRules } from '../sales/Restricted';

type FeatureState = { features: { key: string; on: boolean }[]; rules: Record<string, unknown> };

/** The restricted-items rules when the feature is on, else null (then nothing is shown). */
export function useRestrictedRules() {
  const [r, setR] = useState<RestrictedRules | null>(null);
  useEffect(() => {
    api<FeatureState>('/features').then((s) => setR(s.features.find((f) => f.key === 'restricted_items')?.on ? s.rules.restricted_items as RestrictedRules : null)).catch(() => {});
  }, []);
  return r;
}

export function RestrictionFields({ value, onChange, R }: { value: Restriction; onChange: (r: Restriction) => void; R: RestrictedRules & { default_age?: number } }) {
  const t = R.types, set = (p: Partial<Restriction>) => {
    const n = { ...value, ...p } as Record<string, unknown>;
    for (const k of Object.keys(n)) if (n[k] === undefined) delete n[k];
    onChange(n as Restriction);
  };
  const def = R.default_age ?? 18;
  return (
    <div className="stack-form">
      {t.age && <label className="row tight" data-tip="The till asks the cashier to confirm the buyer's age">
        <input type="checkbox" checked={value.age !== undefined} onChange={(e) => set({ age: e.target.checked ? 0 : undefined })} /> <span style={{ whiteSpace: "nowrap" }}>Age check</span>
        {value.age !== undefined && <select value={value.age} onChange={(e) => set({ age: Number(e.target.value) })}>
          <option value={0}>Shop minimum ({def}+)</option>{[16, 18, 21].filter((a) => a !== def).map((a) => <option key={a} value={a}>{a}+</option>)}
        </select>}
      </label>}
      {t.rx && <label className="row tight" data-tip="The till records the prescription number, doctor and patient">
        <input type="checkbox" checked={!!value.rx} onChange={(e) => set({ rx: e.target.checked ? true : undefined })} /> Prescription needed</label>}
      {t.buyer && <label className="row tight" data-tip="The till records the buyer's name and phone">
        <input type="checkbox" checked={!!value.buyer} onChange={(e) => set({ buyer: e.target.checked ? true : undefined })} /> Record the buyer</label>}
      {t.qty && <label className="row tight" data-tip="Most pieces one bill may have">
        <input type="checkbox" checked={value.qty !== undefined} onChange={(e) => set({ qty: e.target.checked ? 2 : undefined })} /> <span style={{ whiteSpace: "nowrap" }}>Limit per bill</span>
        {value.qty !== undefined && <input className="num" value={value.qty} onChange={(e) => set({ qty: Math.max(1, Number(e.target.value.replace(/\D/g, '')) || 1) })} />}
      </label>}
      {t.hours && <label className="row tight" data-tip="Outside these hours the till won't sell it">
        <input type="checkbox" checked={!!value.hours} onChange={(e) => set({ hours: e.target.checked ? { from: '08:00', to: '22:00' } : undefined })} /> Sold only
        {value.hours && <><input type="time" value={value.hours.from} onChange={(e) => set({ hours: { ...value.hours!, from: e.target.value } })} /> to
          <input type="time" value={value.hours.to} onChange={(e) => set({ hours: { ...value.hours!, to: e.target.value } })} /></>}
      </label>}
      {t.note && <label className="stack" data-tip="Shown on the bill line at the till">Note for the cashier
        <input value={value.note ?? ''} maxLength={120} placeholder="e.g. Keep behind the counter" onChange={(e) => set({ note: e.target.value || undefined })} /></label>}
    </div>
  );
}

/** A category's restrictions, saved on its own. */
export function CategoryRestrictions({ id, value, onSaved }: { id: number; value: Restriction | undefined; onSaved: () => void }) {
  const R = useRestrictedRules();
  const [f, setF] = useState<Restriction>(value ?? {});
  const [err, setErr] = useState('');
  useEffect(() => setF(value ?? {}), [id, JSON.stringify(value)]);
  if (!R) return null;
  const dirty = JSON.stringify(f) !== JSON.stringify(value ?? {});
  return (
    <div className="cat-section">
      <div className="rule-label">Restrictions</div>
      <p className="muted cat-hint">Every product in this category, and below it, follows these unless the product sets its own.</p>
      <RestrictionFields value={f} onChange={setF} R={R} />
      {err && <div className="err">{err}</div>}
      <div className="row tight" style={{ marginTop: 8 }}>
        <button className="primary" disabled={!dirty} onClick={() => api(`/categories/${id}/restrictions`, { restrictions: f }).then(onSaved, (e) => setErr(e.message))}>Save restrictions</button>
        {dirty && <button onClick={() => setF(value ?? {})}>Undo</button>}
      </div>
    </div>
  );
}
