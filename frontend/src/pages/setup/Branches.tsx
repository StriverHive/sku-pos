// Setup → Branches & counters: each branch with its stores (warehouses) and counters (tills), plus central warehouses.
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../app/api';

type Branch = { id: number; code: string; name: string; address: string; phone: string; is_active: boolean;
  receipt_name: string; receipt_footer: string; vat_reg: string; vat_percent: number | null; tz: string | null };
type Warehouse = { id: number; branch_id: number | null; code: string; name: string; is_active: boolean };
type Till = { id: number; branch_id: number; warehouse_id: number; code: string; name: string; cash_account: string | null; is_active: boolean };
type Structure = { branches: Branch[]; warehouses: Warehouse[]; tills: Till[] };
type Form =
  | { kind: 'branch'; v: Partial<Branch> }
  | { kind: 'warehouse'; v: Partial<Warehouse> }
  | { kind: 'till'; v: Partial<Till> };

export function Branches() {
  const [s, setS] = useState<Structure | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  useEffect(() => { api<Structure>('/structure').then(setS); }, []);
  if (!s) return null;
  const stores = (b: number | null) => s.warehouses.filter((w) => w.branch_id === b);
  const central = stores(null);

  return (
    <>
      <div className="spread page-head">
        <div><h1>Branches & counters</h1>
          <p className="muted">Each branch has stores where stock sits and counters that sell. A counter sells from a store of its own branch.</p></div>
        <button className="primary" onClick={() => setForm({ kind: 'branch', v: { is_active: true } })}>Add branch</button>
      </div>
      <p className="muted">Stock per store, transfers, a cash drawer per counter and reports per branch arrive in the next updates. Until then everything runs as it does today.</p>
      {s.branches.map((b) => (
        <div key={b.id} className={'card' + (b.is_active ? '' : ' void')}>
          <div className="spread">
            <div><h2 style={{ margin: 0 }}>{b.name} <span className="muted mono">{b.code}</span>{!b.is_active && <span className="badge">Closed</span>}</h2>
              {(b.address || b.phone) && <p className="muted" style={{ margin: '4px 0 0' }}>{[b.address, b.phone].filter(Boolean).join(' · ')}</p>}</div>
            <button onClick={() => setForm({ kind: 'branch', v: b })}>Edit</button>
          </div>
          <div className="cols" style={{ gridTemplateColumns: '1fr 1fr', marginTop: 12 }}>
            <List title="Stores" empty="No store yet" add={() => setForm({ kind: 'warehouse', v: { branch_id: b.id, is_active: true } })}
              rows={stores(b.id).map((w) => ({ key: w.id, main: w.name, meta: w.code, off: !w.is_active, edit: () => setForm({ kind: 'warehouse', v: w }) }))} />
            <List title="Counters" empty="No counter yet" add={() => setForm({ kind: 'till', v: { branch_id: b.id, warehouse_id: stores(b.id)[0]?.id, is_active: true } })}
              rows={s.tills.filter((t) => t.branch_id === b.id).map((t) => ({ key: t.id, main: t.name, off: !t.is_active, edit: () => setForm({ kind: 'till', v: t }),
                meta: `sells from ${s.warehouses.find((w) => w.id === t.warehouse_id)?.name ?? '?'}${t.cash_account ? ` · ${t.cash_account}` : ''}` }))} />
          </div>
        </div>
      ))}
      <div className="card">
        <List title="Central warehouses" empty="None. A central warehouse belongs to no branch and supplies them all, like a big godown."
          add={() => setForm({ kind: 'warehouse', v: { branch_id: null, is_active: true } })}
          rows={central.map((w) => ({ key: w.id, main: w.name, meta: w.code, off: !w.is_active, edit: () => setForm({ kind: 'warehouse', v: w }) }))} />
      </div>
      {form && <Edit form={form} s={s} onClose={() => setForm(null)} onSaved={(x) => { setS(x); setForm(null); }} />}
    </>
  );
}

function List({ title, empty, add, rows }: { title: string; empty: string; add: () => void;
  rows: { key: number; main: string; meta: string; off: boolean; edit: () => void }[] }) {
  return (
    <div>
      <div className="spread"><b>{title}</b><button className="link" onClick={add}>Add</button></div>
      {!rows.length ? <p className="muted">{empty}</p> : rows.map((r) => (
        <div key={r.key} className={'list-row spread' + (r.off ? ' void' : '')}>
          <span>{r.main} <span className="muted">{r.meta}</span>{r.off && <span className="badge">Closed</span>}</span>
          <button className="link" onClick={r.edit}>Edit</button>
        </div>
      ))}
    </div>
  );
}

function Edit({ form, s, onClose, onSaved }: { form: Form; s: Structure; onClose: () => void; onSaved: (s: Structure) => void }) {
  const [v, setV] = useState<Record<string, any>>({ code: '', name: '', ...form.v });
  const [err, setErr] = useState('');
  const set = (k: string, x: unknown) => setV((o) => ({ ...o, [k]: x }));
  const what = { branch: 'branch', warehouse: v.branch_id == null ? 'central warehouse' : 'store', till: 'counter' }[form.kind];
  const save = async () => {
    setErr('');
    // Empty VAT rate = the shop's rate, not 0%.
    const body = form.kind === 'branch' ? { ...v, vat_percent: v.vat_percent === '' || v.vat_percent == null ? null : Number(v.vat_percent), tz: v.tz || null } : v;
    try { onSaved(await api<Structure>(`/${form.kind === 'till' ? 'tills' : form.kind === 'branch' ? 'branches' : 'warehouses'}`, body)); }
    catch (e) { setErr((e as ApiError).message); }
  };
  const text = (k: string, label: string, extra: Record<string, unknown> = {}) => (
    <label className="stack">{label}<input value={v[k] ?? ''} onChange={(e) => set(k, e.target.value)} {...extra} /></label>
  );
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal ask" role="dialog" aria-label={`${v.id ? 'Edit' : 'Add'} ${what}`} onClick={(e) => e.stopPropagation()}>
        <h2>{v.id ? 'Edit' : 'Add'} {what}</h2>
        <div className="pair">{text('name', 'Name', { autoFocus: true })}{text('code', 'Short code', { maxLength: form.kind === 'warehouse' ? 6 : 4, style: { textTransform: 'uppercase' } })}</div>
        {form.kind === 'branch' && <>
          {text('address', 'Address')}{text('phone', 'Phone')}
          <details>
            <summary>Receipt, VAT and time zone for this branch</summary>
            <p className="muted">Leave empty to use the shop's (Setup → Shop details and Rules).</p>
            {text('receipt_name', 'Name on receipts', { placeholder: 'Shop name' })}
            {text('receipt_footer', 'Receipt footer', { placeholder: "Shop's footer" })}
            <div className="pair">{text('vat_reg', 'VAT registration no.')}{text('vat_percent', 'VAT %', { type: 'number', min: 0, max: 100, step: '0.01', placeholder: "Shop's rate" })}</div>
            <label className="stack">Time zone<select value={v.tz ?? ''} onChange={(e) => set('tz', e.target.value)}>
              <option value="">Shop's time zone</option>
              {Intl.supportedValuesOf('timeZone').map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}</select></label>
            <p className="muted">The branch's day follows it: bills, drawer, reports, expiry and month close start at its own midnight.</p>
          </details>
          {!v.id && <p className="muted">A new branch gets its own store and Counter 1. The code goes into its bill numbers, for example U → INV-U1-2026-00001.</p>}
        </>}
        {form.kind === 'till' && (
          <label className="stack">Sells from<select value={v.warehouse_id ?? ''} onChange={(e) => set('warehouse_id', Number(e.target.value))}>
            {s.warehouses.filter((w) => w.branch_id === v.branch_id && w.is_active).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
        )}
        {v.id && <label className="row"><input type="checkbox" checked={!v.is_active} onChange={(e) => set('is_active', !e.target.checked)} /> Closed (kept in history, can't be used)</label>}
        {err && <div className="err" role="alert">{err}</div>}
        <div className="row ask-actions"><button onClick={onClose}>Cancel</button><button className="primary" onClick={save}>Save</button></div>
      </div>
    </div>
  );
}
