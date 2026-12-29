// Setup → Product structure: the Attributes and Units cards.
import { ask } from '../../components/Dialog';
import { Fragment, useState } from 'react';
import { api, type AttrValue, type Attribute, type MeasureKind, type Unit } from '../../app/api';

// "Navy Blue" → "NB", "Black" → "BLK", "128 GB" → "128GB": short code for SKUs, editable.
export const codeFrom = (s: string) => {
  const t = s.toUpperCase().replace(/[^A-Z0-9 ]/g, '').trim();
  if (/\d/.test(t)) return t.replace(/\s+/g, '').slice(0, 10);
  const w = t.split(/\s+/).filter(Boolean);
  if (w.length > 1) return w.map((x) => x[0]).join('').slice(0, 4);
  const x = w[0] ?? '';
  return x.length <= 3 ? x : (x[0] + x.slice(1).replace(/[AEIOU]/g, '')).slice(0, 3);
};
const clean = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

// Name + code, with the code following the name until the user types one.
function NameCode({ label, codeLabel = 'Code', placeholder, taken, onAdd, onCancel }: {
  label: string; codeLabel?: string; placeholder?: string; taken: (code: string) => boolean;
  onAdd: (name: string, code: string) => Promise<void>; onCancel?: () => void;
}) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [own, setOwn] = useState(false);
  const [err, setErr] = useState('');
  const c = own ? code : codeFrom(name);
  const clash = !!c && taken(c);
  return (
    <form className="nc-form" onSubmit={async (e) => {
      e.preventDefault(); setErr('');
      try { await onAdd(name.trim(), c); setName(''); setCode(''); setOwn(false); } catch (x) { setErr((x as Error).message); }
    }}>
      <div className="nc-row">
        <label className="stack">{label}<input autoFocus value={name} placeholder={placeholder} maxLength={50} onChange={(e) => setName(e.target.value)} /></label>
        <label className="stack nc-code">{codeLabel}<input className="mono" value={c} maxLength={10} onChange={(e) => { setOwn(true); setCode(clean(e.target.value)); }} /></label>
        <button className="primary" disabled={!name.trim() || !c || clash}>Add</button>
        {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
      </div>
      {(clash || err) && <div className="err-line">{clash ? `${c} is already used here` : err}</div>}
    </form>
  );
}

export function Attributes({ attrs, onChange }: { attrs: Attribute[]; onChange: () => Promise<unknown> }) {
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [err, setErr] = useState('');
  const run = async (p: Promise<unknown>) => { setErr(''); try { await p; await onChange(); } catch (e) { setErr((e as Error).message); } };
  const example = ['Category', ...attrs.map((a) => a.name)].join(' › ');
  return (
    <div className="card">
      <div className="spread"><h2 style={{ margin: 0 }}>Attributes</h2>
        <button onClick={() => { setAdding(true); setNewName(''); }}>+ New attribute</button></div>
      <p className="muted">What makes one item differ from another: size, colour, storage. A product uses only the ones it needs; their codes join its SKU in this order:</p>
      <div className="sku-example" aria-label="SKU order">{example}<div className="muted">e.g. a phone: XS-SPH-8GB-128GB-BLK</div></div>
      {adding && <form className="nc-row" style={{ marginBottom: 12 }} onSubmit={(e) => { e.preventDefault(); run(api<Attribute>('/attributes', { name: newName }).then((a) => { setAdding(false); setOpen(a.id); })); }}>
        <label className="stack" style={{ flex: 1 }}>Attribute name<input autoFocus value={newName} maxLength={50} placeholder="Material, Flavour, Pack" onChange={(e) => setNewName(e.target.value)} /></label>
        <button className="primary" disabled={!newName.trim()}>Add</button><button type="button" onClick={() => setAdding(false)}>Cancel</button>
      </form>}
      {err && <div className="err">{err}</div>}
      <ul className="attr-list">{attrs.map((a, i) => {
        const isOpen = open === a.id;
        return (
          <li key={a.id} className={isOpen ? 'open' : ''}>
            <div className="attr-head">
              <button className="attr-toggle" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : a.id)}>
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" style={{ transform: isOpen ? 'rotate(90deg)' : 'none' }}><path d="M4 2.5 7.5 6 4 9.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
                <span className="attr-n">{i + 1}</span><b>{a.name}</b>
                <span className="muted">{a.values.length} value{a.values.length === 1 ? '' : 's'}</span>
              </button>
              <span className="attr-order">
                <button className="icon-btn" aria-label={`Move ${a.name} earlier in SKUs`} disabled={i === 0} onClick={() => run(api(`/attributes/${a.id}/move`, { dir: 'up' }))}>↑</button>
                <button className="icon-btn" aria-label={`Move ${a.name} later in SKUs`} disabled={i === attrs.length - 1} onClick={() => run(api(`/attributes/${a.id}/move`, { dir: 'down' }))}>↓</button>
              </span>
            </div>
            {!isOpen && a.values.length > 0 && <div className="attr-peek muted">{a.values.slice(0, 6).map((v) => v.value).join(', ')}{a.values.length > 6 ? ` +${a.values.length - 6} more` : ''}</div>}
            {isOpen && <AttrBody a={a} onChange={onChange} />}
          </li>
        );
      })}</ul>
      {!attrs.length && <div className="empty">No attributes yet. Add Size or Colour to sell one product in several versions</div>}
      <p className="muted cat-hint">Changing the order affects new items only. SKUs already made stay as they are.</p>
    </div>
  );
}

function AttrBody({ a, onChange }: { a: Attribute; onChange: () => Promise<unknown> }) {
  const [name, setName] = useState(a.name);
  const [edit, setEdit] = useState<AttrValue | null>(null);
  const [err, setErr] = useState('');
  const run = async (p: Promise<unknown>) => { setErr(''); try { await p; await onChange(); } catch (e) { setErr((e as Error).message); } };
  return (
    <div className="attr-body">
      <form className="nc-row" onSubmit={(e) => { e.preventDefault(); run(api(`/attributes/${a.id}`, { name })); }}>
        <label className="stack" style={{ flex: 1 }}>Attribute name<input value={name} maxLength={50} onChange={(e) => setName(e.target.value)} /></label>
        {name !== a.name && <button className="primary" disabled={!name.trim()}>Rename</button>}
      </form>
      <div className="rule-label" style={{ marginTop: 12 }}>Values</div>
      <div className="val-chips">{a.values.map((v) => (
        <button key={v.id} className={'chip' + (edit?.id === v.id ? ' on' : '')} onClick={() => setEdit(edit?.id === v.id ? null : v)}
          title={`Code ${v.code}${v.used ? ` · used by ${v.used} item(s)` : ' · not used yet'}`}>
          {v.value}{clean(v.value) !== v.code && <span className="mono val-code">{v.code}</span>}
        </button>))}
        {!a.values.length && <span className="muted">No values yet</span>}
      </div>
      {edit && <ValueEdit key={edit.id} v={edit} onDone={async () => { setEdit(null); await onChange(); }} />}
      {err && <div className="err">{err}</div>}
      {!edit && <NameCode label={`New ${a.name.toLowerCase()}`} placeholder={a.values[0]?.value ?? ''} taken={(c) => a.values.some((v) => v.code === c)}
        onAdd={async (value, code) => { await api(`/attributes/${a.id}/values`, { value, code }); await onChange(); }} />}
    </div>
  );
}

function ValueEdit({ v, onDone }: { v: AttrValue; onDone: () => Promise<unknown> }) {
  const [value, setValue] = useState(v.value);
  const [code, setCode] = useState(v.code);
  const [err, setErr] = useState('');
  const run = async (p: Promise<unknown>) => { setErr(''); try { await p; await onDone(); } catch (e) { setErr((e as Error).message); } };
  const used = v.used ?? 0;
  return (
    <div className="val-edit">
      <div className="nc-row">
        <label className="stack">Value<input autoFocus value={value} maxLength={50} onChange={(e) => setValue(e.target.value)} /></label>
        <label className="stack nc-code">Code<input className="mono" value={code} maxLength={10} disabled={used > 0} onChange={(e) => setCode(clean(e.target.value))} /></label>
        <button className="primary" disabled={!value.trim() || !code || (value === v.value && code === v.code)} onClick={() => run(api(`/attribute-values/${v.id}`, { value, code }))}>Save</button>
        <button onClick={() => onDone()}>Close</button>
      </div>
      <div className="spread">
        <span className="muted cat-hint">{used ? `Used by ${used} item${used === 1 ? '' : 's'}: the code is in their SKUs, so it is locked` : 'Not used yet'}</span>
        {!used && <button className="link danger-link" onClick={async () => await ask(`Delete "${v.value}"?`) && run(api(`/attribute-values/${v.id}/delete`, {}))}>Delete value</button>}
      </div>
      {err && <div className="err-line">{err}</div>}
    </div>
  );
}

const MEASURES: [MeasureKind, string, string][] = [['count', 'Counting', ''], ['weight', 'Weight', 'g'], ['length', 'Length', 'mm'], ['volume', 'Volume', 'ml']];
const smallest = (m: MeasureKind) => MEASURES.find((x) => x[0] === m)![2];

// Units come from here for the whole system: counting units (Piece, Box…) and units of weight, length and volume.
// Stock of a weighed item is kept in the smallest unit (g, mm, ml); a unit's size says how many of those it holds.
export function Units({ units, onChange }: { units: Unit[]; onChange: () => Promise<unknown> }) {
  const [adding, setAdding] = useState(false);
  const [measure, setMeasure] = useState<MeasureKind>('count');
  const [size, setSize] = useState('1');
  const [edit, setEdit] = useState<Unit | null>(null);
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const run = async (p: Promise<unknown>) => { setErr(''); try { await p; setEdit(null); await onChange(); } catch (e) { setErr((e as Error).message); } };
  const sizeOk = (m: MeasureKind, s: string) => m === 'count' || Number(s) > 0;
  return (
    <div className="card">
      <div className="spread"><h2 style={{ margin: 0 }}>Units</h2>{!adding && <button onClick={() => { setAdding(true); setMeasure('count'); setSize('1'); }}>+ New unit</button>}</div>
      <p className="muted">Every unit in the system comes from this list. Counting units are for pieces and packs: how many fit in a pack is set on each product.
        Weight, length and volume units are for items sold by measure (rice by the kg, cloth by the yard). Their size is in g, mm or ml.</p>
      {adding && <div className="val-edit">
        <div className="row tight">
          <label className="stack">Measure<select value={measure} onChange={(e) => { setMeasure(e.target.value as MeasureKind); setSize(e.target.value === 'count' ? '1' : ''); }}>
            {MEASURES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          {measure !== 'count' && <label className="stack" data-tip={`How many ${smallest(measure)} in one. A seer is 933 g, a yard is 914.4 mm`}>Size in {smallest(measure)}
            <input className="num" inputMode="decimal" style={{ width: 110 }} value={size} onChange={(e) => setSize(e.target.value)} placeholder="933" /></label>}
        </div>
        <NameCode label="Unit name" placeholder={measure === 'count' ? 'Dozen' : measure === 'weight' ? 'Seer' : measure === 'length' ? 'Gaj' : 'Pint'}
          taken={(c) => units.some((u) => u.code === c)} onCancel={() => setAdding(false)}
          onAdd={async (n, code) => { if (!sizeOk(measure, size)) throw new Error('Enter the size'); await api('/units', { name: n, code, measure, size: Number(size) || 1 }); setAdding(false); await onChange(); }} />
      </div>}
      {err && <div className="err">{err}</div>}
      {MEASURES.map(([m, label, small]) => {
        const list = units.filter((u) => (u.measure ?? 'count') === m);
        if (!list.length) return null;
        return <Fragment key={m}>
          <h3 className="unit-head">{label}</h3>
          <ul className="unit-list">{list.map((u) => (
            <li key={u.id}>
              {edit?.id === u.id ? (
                <form className="nc-row" style={{ flex: 1 }} onSubmit={(e) => { e.preventDefault(); run(api(`/units/${u.id}`, { name, measure: edit.measure, size: Number(edit.size) || 1 })); }}>
                  <input autoFocus aria-label="Unit name" value={name} maxLength={30} onChange={(e) => setName(e.target.value)} style={{ flex: 1 }} />
                  {m !== 'count' && <input className="num" aria-label={`Size in ${small}`} style={{ width: 100 }} disabled={!!u.used} value={edit.size}
                    title={u.used ? 'Items use this unit, so its size stays' : `Size in ${small}`} onChange={(e) => setEdit({ ...edit, size: e.target.value })} />}
                  <button className="primary" disabled={!name.trim()}>Save</button><button type="button" onClick={() => setEdit(null)}>Cancel</button>
                </form>
              ) : <>
                <span>{u.name} <span className="mono muted">{u.code}</span>{m !== 'count' && <span className="muted"> · {Number(u.size) === 1 ? 'smallest unit, stock is kept in it' : `= ${Number(u.size).toLocaleString('en-US')} ${small}`}</span>}</span>
                <span className="row tight">
                  <span className="muted unit-used">{u.used ? `${u.used} item${u.used === 1 ? '' : 's'}` : 'not used'}</span>
                  <button className="link" onClick={() => { setEdit(u); setName(u.name); }}>Edit</button>
                  {!u.used && <button className="link danger-link" onClick={async () => await ask(`Delete the unit "${u.name}"?`) && run(api(`/units/${u.id}/delete`, {}))}>Delete</button>}
                </span>
              </>}
            </li>))}</ul>
        </Fragment>;
      })}
    </div>
  );
}

type Dept = { id: number; name: string; is_active: boolean; categories: number; auto_category_id: number | null };

// Departments group categories for profit by department, loyalty points and installments.
export function Departments({ depts, cats, onChange }: { depts: Dept[]; cats: { id: number; name: string; dept_id?: number | null }[]; onChange: () => Promise<unknown> }) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [edit, setEdit] = useState<number | null>(null);
  const [rename, setRename] = useState('');
  const [showOff, setShowOff] = useState(false);
  const [err, setErr] = useState('');
  const run = async (p: Promise<unknown>) => { setErr(''); try { await p; setEdit(null); await onChange(); } catch (e) { setErr((e as Error).message); } };
  const off = depts.filter((d) => !d.is_active);
  const shown = depts.filter((d) => d.is_active || showOff);
  return (
    <div className="card">
      <div className="spread"><h2 style={{ margin: 0 }}>Departments</h2>{!adding && <button onClick={() => { setAdding(true); setName(''); }}>+ Special department</button>}</div>
      <p className="muted">Departments are for money: profit by section, expenses, loyalty points and installment rules. Categories are for finding products.
        Each top category gets its own department automatically; link a category to another one only for a special case, like a Mobile counter covering phones and accessories.</p>
      {adding && <form className="nc-row" style={{ marginBottom: 8 }} onSubmit={(e) => { e.preventDefault(); run(api('/departments', { name }).then(() => setAdding(false))); }}>
        <label className="stack">Department name<input autoFocus value={name} maxLength={60} placeholder="Phone accessories" onChange={(e) => setName(e.target.value)} /></label>
        <button className="primary" disabled={name.trim().length < 2}>Add</button><button type="button" onClick={() => setAdding(false)}>Cancel</button>
      </form>}
      {err && <div className="err">{err}</div>}
      <ul className="unit-list">{shown.map((d) => (
        <li key={d.id}>
          {edit === d.id ? (
            <form className="nc-row" style={{ flex: 1 }} onSubmit={(e) => { e.preventDefault(); run(api(`/departments/${d.id}`, { name: rename })); }}>
              <input autoFocus aria-label="Department name" value={rename} maxLength={60} onChange={(e) => setRename(e.target.value)} style={{ flex: 1 }} />
              <button className="primary" disabled={rename.trim().length < 2}>Save</button><button type="button" onClick={() => setEdit(null)}>Cancel</button>
            </form>
          ) : <>
            <span className={d.is_active ? '' : 'muted'}>{d.name}{!d.is_active && ' (off)'}
              <div className="muted unit-used">{d.auto_category_id ? 'Automatic, follows its category'
                : (() => { const n = cats.filter((c) => c.dept_id === d.id).map((c) => c.name); return n.length ? `Set by hand: ${n.join(', ')}` : 'No categories'; })()}</div></span>
            {d.auto_category_id ? <span className="muted unit-used">Rename or delete the category to change it</span> : <span className="row tight">
              <button className="link" onClick={() => { setEdit(d.id); setRename(d.name); }}>Rename</button>
              {d.is_active
                ? <button className="link danger-link" onClick={async () => {
                    if (!await ask(`Remove "${d.name}"?`)) return;
                    setErr('');
                    api(`/departments/${d.id}/delete`, {}).then(onChange).catch(async (e) => {
                      // Used in past sales: keep it for the reports, but switch it off so it leaves the lists.
                      if (/switched off/.test(e.message) && await ask(`${e.message}. Switch "${d.name}" off now? Old reports keep it.`)) run(api(`/departments/${d.id}`, { is_active: false }));
                      else setErr(e.message);
                    });
                  }}>Remove</button>
                : <button className="link" onClick={() => run(api(`/departments/${d.id}`, { is_active: true }))}>Switch on</button>}
            </span>}
          </>}
        </li>))}</ul>
      {off.length > 0 && <button className="link" style={{ marginTop: 8 }} onClick={() => setShowOff(!showOff)}>{showOff ? 'Hide' : 'Show'} {off.length} switched off</button>}
    </div>
  );
}
