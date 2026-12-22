import { useEffect, useState } from 'react';
import { Categories } from './Categories';
import { Attributes, Departments, Units } from './StructureCards';
import { api, del, pathOf, type Attribute, type Category, type Settings, type Supplier, type Unit, setCurrency } from '../../app/api';

export type SetupTab = 'shop' | 'structure' | 'rules';

export function Setup({ tab }: { tab: SetupTab }) {
  const [cats, setCats] = useState<Category[]>([]);
  const [attrs, setAttrs] = useState<Attribute[]>([]);
  const [units, setUnits] = useState<Unit[]>([]);
  const [shop, setShop] = useState<Settings | null>(null);
  const [sups, setSups] = useState<Supplier[]>([]);
  const [depts, setDepts] = useState<{ id: number; name: string; is_active: boolean; categories: number; auto_category_id: number | null }[]>([]);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState('');
  const load = () => Promise.all([
    api<Category[]>('/categories').then(setCats), api<Attribute[]>('/attributes').then(setAttrs), api<Unit[]>('/units').then(setUnits),
    api<Settings>('/settings').then(setShop), api<Supplier[]>('/suppliers').then(setSups),
    api<typeof depts>('/departments').then(setDepts),
  ]);
  useEffect(() => { load(); }, []);
  const run = (p: Promise<unknown>) => p.then(() => { setErr(''); return load(); }).catch((e) => setErr(e.message));

  const field = (label: string, hint: string, control: React.ReactNode) => (
    <div className="field"><div><div>{label}</div><div className="muted">{hint}</div></div>{control}</div>
  );
  const edit = (p: Partial<Settings>) => { setSaved(false); setShop({ ...shop!, ...p }); };
  const saveBar = <div className="row" style={{ marginTop: 16 }}><button className="primary">Save</button>{saved && <span className="ok">Saved</span>}</div>;
  const submit = (e: React.FormEvent) => { e.preventDefault(); setSaved(false); run(api<Settings>('/settings', shop).then((r) => { setCurrency(r); setSaved(true); })); };

  return (
    <>
      {err && <div className="err card">{err}</div>}
      {tab === 'shop' && shop && (
        <><h1>Shop details</h1>
        <form className="card narrow" onSubmit={submit}>
          <p className="muted" style={{ marginTop: 0 }}>Printed on receipts, purchase orders and goods receipts.</p>
          {([['name', 'Shop name'], ['address', 'Address'], ['phone', 'Phone'], ['receipt_footer', 'Receipt footer']] as const).map(([k, label]) => (
            <label key={k} className="stack">{label}<input value={shop[k]} onChange={(e) => edit({ [k]: e.target.value })} /></label>
          ))}
          <h2 style={{ marginTop: 16 }}>Currency</h2>
          <p className="muted" style={{ marginTop: 0 }}>How amounts are shown on screens, receipts and messages. Amounts already saved don't change; only how they are written.</p>
          <div className="pair">
            <label className="stack">Symbol<input maxLength={8} value={shop.currency_symbol} placeholder="Tk, $, €, ₹" onChange={(e) => edit({ currency_symbol: e.target.value })} /></label>
            <label className="stack">Symbol goes<select value={shop.currency_after ? 'after' : 'before'} onChange={(e) => edit({ currency_after: e.target.value === 'after' })}>
              <option value="before">Before the amount</option><option value="after">After the amount</option></select></label>
          </div>
          <label className="stack">Number style<select value={shop.number_format} onChange={(e) => edit({ number_format: e.target.value as Settings['number_format'] })}>
            <option value="en-US">1,234,567.50</option><option value="en-IN">12,34,567.50 (lakh)</option>
            <option value="de-DE">1.234.567,50</option><option value="fr-FR">1 234 567,50</option></select></label>
          <p className="muted">Example: <b>{(() => { const s = (1234567.5).toLocaleString(shop.number_format, { minimumFractionDigits: 2 }); const c = shop.currency_symbol || '?'; return shop.currency_after ? `${s} ${c}` : `${c} ${s}`; })()}</b></p>
          <h2 style={{ marginTop: 16 }}>Time zone</h2>
          <p className="muted" style={{ marginTop: 0 }}>The shop's clock: "today", offer hours, due dates and report days all follow it.</p>
          <label className="stack">Time zone<select value={shop.time_zone} onChange={(e) => edit({ time_zone: e.target.value })}>
            {Intl.supportedValuesOf('timeZone').map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}</select></label>
          <p className="muted">Shop time now: <b>{new Date().toLocaleString('en-GB', { timeZone: shop.time_zone || 'UTC', dateStyle: 'medium', timeStyle: 'short' })}</b></p>
          {saveBar}
        </form></>
      )}
      {tab === 'structure' && (
        <><h1>Product structure</h1>
        <div className="grid3" style={{ gridTemplateColumns: 'minmax(0, 1.6fr) minmax(0, 1fr) minmax(0, 0.8fr)' }}>
          <div>
            <Categories cats={cats} depts={depts} onChange={load} />
            <div style={{ marginTop: 16 }}><Departments depts={depts} cats={cats} onChange={load} /></div>
          </div>
          <Attributes attrs={attrs} onChange={load} />
          <Units units={units} onChange={load} />
        </div></>
      )}
    </>
  );
}
