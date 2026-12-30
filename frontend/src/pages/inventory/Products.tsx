import { ask } from '../../components/Dialog';
import { useEffect, useMemo, useState } from 'react';
import { HistoryModal } from './History';
import { showDate } from './Batches';
import { RestrictionFields, useRestrictedRules } from '../setup/RestrictionEdit';
import type { Restriction } from '../../app/api';
import { PrintLabels, useLabels, type PrintItem } from './Labels';
import { StoresPopup } from './StoresPopup';
import { Busy, ImportProducts, type ImportDone } from './Import';
import { download, api, apiAll, packs, pathOf, qtyText, tk, type Attribute, type Category, type Supplier, type Unit, type Variant, cur } from '../../app/api';

// Amounts typed in the selling unit (0.25 kg) ↔ kept in the smallest unit (250 g).
const toBase = (s: string, size: number) => Math.round((Number(s) || 0) * size);
const fromBase = (n: number | null | undefined, size: number) => n ? String(Number((n / size).toFixed(3))) : '';

type Filter = 'all' | 'low' | 'out' | 'inactive';

export function Products({ sub = '' }: { sub?: string }) {
  const [list, setList] = useState<Variant[]>([]);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Variant | null>(null);
  const [where, setWhere] = useState<Variant | null>(null);
  const [q, setQ] = useState(decodeURIComponent(sub)); // #products/<sku> opens filtered (from Search)
  const [filter, setFilter] = useState<Filter>('all');
  const L = useLabels();
  const [pick, setPick] = useState<Set<number>>(new Set());
  const [printing, setPrinting] = useState<PrintItem[] | null>(null);
  const load = () => apiAll<Variant>('/variants?all=1').then(setList);
  useEffect(() => { load(); }, []);
  const [canImport, setCanImport] = useState(false);
  useEffect(() => { api<{ features: { key: string; on: boolean }[] }>('/features').then((f) => setCanImport(!!f.features.find((x) => x.key === 'product_import')?.on)).catch(() => {}); }, []);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [done, setDone] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { if (!done?.ok) return; const t = window.setTimeout(() => setDone(null), 6000); return () => window.clearTimeout(t); }, [done]);
  const exportList = async () => {
    setExporting(true); setDone(null);
    try { await download(`/products/export?show=${filter}&q=${encodeURIComponent(q)}`); }
    catch (e) { setDone({ ok: false, text: (e as Error).message }); }
    finally { setExporting(false); }
  };
  const imported = (d: ImportDone | null) => {
    setImporting(false);
    if (!d) return;
    load();
    const skipped = d.rows - d.add - d.update;
    setDone({ ok: true, text: `${d.add} added, ${d.update} updated${skipped ? `, ${skipped} skipped` : ''} (${d.imp_no})${d.stock_docs.length ? `. Opening stock: ${d.stock_docs.join(', ')}` : ''}` });
  };

  const active = (v: Variant) => v.is_active && v.product_active;
  const tests: Record<Filter, (v: Variant) => boolean> = {
    all: active, low: (v) => active(v) && v.stock_quantity > 0 && v.stock_quantity <= v.reorder_level,
    out: (v) => active(v) && v.stock_quantity === 0, inactive: (v) => !active(v),
  };
  const t = q.trim().toLowerCase();
  const shown = list.filter((v) => tests[filter](v) && (!t || `${v.product_name} ${v.options} ${v.sku} ${v.category_name}`.toLowerCase().includes(t)));

  return (
    <>
      <div className="spread"><h1>Products</h1>
        <span className="row tight">
          {L && <span data-tip={pick.size ? undefined : 'Tick items in the list first'}><button disabled={!pick.size} onClick={() => setPrinting(list.filter((v) => pick.has(v.id)).map((v) => (
            { variant_unit_id: v.units[0].id, copies: 1, batches: v.batches ?? undefined })))}>Print labels{pick.size ? ` (${pick.size})` : ''}</button></span>}
          <button onClick={exportList} disabled={exporting} data-tip="Download the items in this list as an Excel file; it can be imported again">
            {exporting ? <><span className="spin" aria-hidden="true" /> Preparing file…</> : 'Export'}</button>
          {canImport && <button onClick={() => setImporting(true)} data-tip="Add or update many products from an Excel or CSV file">Import</button>}
          {!adding && <button className="primary" onClick={() => setAdding(true)}>+ Add product</button>}</span></div>
      {exporting && <Busy text="Preparing the Excel file…" />}
      {done && <div className={done.ok ? 'ok toast-line' : 'err'} role="status">{done.ok ? 'Import done: ' : ''}{done.text}</div>}
      {importing && <ImportProducts close={imported} />}
      {printing && <PrintLabels items={printing} onClose={(ok) => { setPrinting(null); if (ok) setPick(new Set()); }} />}
      {adding && <AddProduct done={() => { setAdding(false); load(); }} />}
      <div className="row">
        <input className="grow" placeholder="Search name, SKU or category" value={q} onChange={(e) => setQ(e.target.value)} />
        {(['all', 'low', 'out', 'inactive'] as Filter[]).map((f) => (
          <span key={f} className={'chip' + (filter === f ? ' on' : '')} onClick={() => setFilter(f)}>
            {{ all: 'Active', low: 'Low stock', out: 'Out of stock', inactive: 'Inactive' }[f]} ({list.filter(tests[f]).length})
          </span>
        ))}
      </div>
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <table>
          <thead><tr>{L && <th><input type="checkbox" aria-label="Select all shown" checked={shown.length > 0 && shown.every((v) => pick.has(v.id))}
            onChange={(e) => setPick(e.target.checked ? new Set(shown.map((v) => v.id)) : new Set())} /></th>}<th>Product</th><th>SKU</th><th>Category</th><th>Sells as</th><th className="r">Cost / piece</th><th className="r">Margin</th><th className="r">Stock</th><th><span className="sr-only">Edit</span></th></tr></thead>
          <tbody>{shown.map((v) => {
            const base = v.units[0], m = v.measure;
            return (
              <tr key={v.id} className={active(v) ? '' : 'void'}>
                {L && <td><input type="checkbox" aria-label={`Select ${v.product_name} ${v.options}`} checked={pick.has(v.id)}
                  onChange={() => setPick((s) => { const n = new Set(s); if (n.has(v.id)) n.delete(v.id); else n.add(v.id); return n; })} /></td>}
                <td><button className="name-link" onClick={() => setEditing(v)} data-tip="Open product details">{v.product_name}</button>{v.restrict && Object.keys(v.restrict).length > 0 && <span className="badge low" style={{ marginLeft: 6 }} title="Restricted item">{v.restrict.age !== undefined ? `${v.restrict.age || 18}+` : v.restrict.rx ? 'Rx' : 'Restricted'}</span>}<div className="muted">{v.options}</div></td>
                <td className="mono">{v.sku}</td>
                <td>{v.category_name}</td>
                <td>{v.units.map((u) => <div key={u.id}>{m && u.quantity === 1 ? `per ${m.code.toLowerCase()}` : `${u.unit}${u.quantity > 1 ? ` of ${qtyText(u.quantity, m)}` : ''}`} · {tk(u.selling_price)}{u.next_price != null && <span className="badge low" data-tip="New price, starts after the last drawer closes" style={{ marginLeft: 6 }}>{tk(Number(u.next_price))} next</span>}</div>)}</td>
                <td className="r">{tk(v.cost_price * (m?.size ?? 1))}{m && <div className="muted">per {m.code.toLowerCase()}</div>}</td>
                <td className="r">{base.selling_price ? Math.round(((base.selling_price - v.cost_price * (m?.size ?? 1)) / base.selling_price) * 100) : 0}%</td>
                <td className="r"><button className="stock-btn" onClick={() => setWhere(v)} aria-label={`Stock by location for ${v.product_name}`}
                    data-tip={'See stock in each store and warehouse' + ((v.stores ?? []).length ? ': ' + (v.stores ?? []).map((x) => `${x.name} ${x.quantity}`).join(' · ') : '')}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.5" /></svg>
                  <span className={'badge ' + (v.stock_quantity === 0 ? 'out' : v.stock_quantity <= v.reorder_level ? 'low' : '')}>{qtyText(v.stock_quantity, m)}</span></button>
                  {!m && <div className="muted">{packs(v.stock_quantity, v.units)}</div>}
                  {!!v.expired_qty && <span className="badge expired">{v.expired_qty} expired</span>}</td>
                <td className="r"><button className="icon-btn" onClick={() => setEditing(v)} aria-label={`Edit ${v.product_name}`} data-tip="Edit product">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z" /><path d="M13.5 6.5l4 4" /></svg></button></td>
              </tr>
            );
          })}</tbody>
        </table>
        {shown.length === 0 && <p className="muted" style={{ padding: 16 }}>Nothing here.</p>}
      </div>
      {where && <StoresPopup v={where} close={(changed) => { setWhere(null); if (changed) load(); }} />}
      {editing && <EditVariant v={editing} close={(changed) => { setEditing(null); if (changed) load(); }} />}
    </>
  );
}

function EditVariant({ v, close }: { v: Variant; close: (changed: boolean) => void }) {
  const [hist, setHist] = useState(false);
  const [where, setWhere] = useState(false);
  const [name, setName] = useState(v.product_name);
  const [sup, setSup] = useState(v.supplier_id ?? 0);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  useEffect(() => { api<Supplier[]>('/suppliers').then(setSuppliers); }, []);
  const [reorder, setReorder] = useState(v.measure ? fromBase(v.reorder_level, v.measure.size) || '0' : String(v.reorder_level));
  const [track, setTrack] = useState(!!v.track_batch);
  const [warn, setWarn] = useState(String(v.expiry_warn_days ?? 30));
  const [prices, setPrices] = useState<{ id: number; unit: string; pack: number; old_price: number; new_price: number; reason: string; prepared_by: string; created_at: string }[] | null>(null);
  const [units, setUnits] = useState(v.units.map((u) => ({ id: u.id, selling_price: String(u.next_price ?? u.selling_price), barcode: u.barcode ?? '', mrp: u.mrp == null ? '' : String(u.mrp) })));
  // Labels (Setup → Features): MRP, the name in a 2nd language, net content for the price per kg / litre.
  const L = useLabels();
  const [rmode, setRmode] = useState(v.reorder_mode ?? 'auto');
  const [maxLv, setMaxLv] = useState(v.max_level ? (v.measure ? fromBase(v.max_level, v.measure.size) : String(v.max_level)) : '');
  const [labelName, setLabelName] = useState(v.label_name ?? '');
  const [net, setNet] = useState({ qty: v.net_qty ? String(v.net_qty) : '', unit: v.net_unit_id ?? 0 });
  const [measures, setMeasures] = useState<Unit[]>([]);
  useEffect(() => { api<Unit[]>('/units').then((u) => setMeasures(u.filter((x) => x.measure !== 'count'))).catch(() => {}); }, []);
  const [printing, setPrinting] = useState(false);
  const makeCodes = async () => {
    try {
      await api('/labels/barcodes', { variant_ids: [v.id] });
      const now = (await api<Variant[]>(`/variants?all=1&q=${encodeURIComponent(v.sku)}`)).find((x) => x.id === v.id);
      if (now) setUnits((x) => x.map((y) => ({ ...y, barcode: y.barcode || (now.units.find((u) => u.id === y.id)?.barcode ?? '') })));
    } catch (e) { setErr((e as Error).message); }
  };
  // Sold by measure (weighing scale): amounts are shown in the selling unit (kg) and kept in the smallest (g).
  const m = v.measure, size = m?.size ?? 1;
  const [ms, setMs] = useState({ scale: v.scale_code ?? '', tare: fromBase(v.tare, size), min: fromBase(v.min_qty, size), confirm: fromBase(v.confirm_qty, size),
    quick: (v.quick_qty ?? []).map((q) => fromBase(q, size)).join(', '), shelf: v.shelf_hours ? String(v.shelf_hours) : '' });
  const R = useRestrictedRules();
  // Restricted items: same as its category (null), none ({}), or its own rule.
  const [rs, setRs] = useState<Restriction | null>(v.own_restrict ?? null);
  const rsMode = rs === null ? 'cat' : Object.keys(rs).length ? 'own' : 'none';
  const [err, setErr] = useState('');
  const run = async (fn: () => Promise<unknown>) => { try { await fn(); close(true); } catch (e) { setErr((e as Error).message); } };

  const save = () => run(async () => {
    if (!track && v.track_batch && !await ask(`Stop tracking batches for every variant of ${v.product_name}? Its expiry dates are forgotten.`)) throw new Error('Not saved');
    if (name !== v.product_name || sup !== (v.supplier_id ?? 0) || track !== !!v.track_batch || Number(warn) !== v.expiry_warn_days || m || labelName !== (v.label_name ?? ''))
      await api(`/products/${v.product_id}`, { name, supplier_id: sup || null, track_batch: track, expiry_warn_days: Number(warn) || 30, label_name: labelName,
        ...(m ? { tare: toBase(ms.tare, size), min_qty: toBase(ms.min, size), confirm_qty: toBase(ms.confirm, size) || null,
          quick_qty: ms.quick.split(',').map((x) => toBase(x.trim(), size)).filter((x) => x > 0), shelf_hours: Number(ms.shelf) || null } : {}) });
    if (JSON.stringify(rs) !== JSON.stringify(v.own_restrict ?? null)) await api(`/products/${v.product_id}/restrictions`, { restrictions: rs });
    await api(`/variants/${v.id}`, { reorder_level: m ? toBase(reorder, size) : Number(reorder), reorder_mode: rmode, max_level: maxLv ? (m ? toBase(maxLv, size) : Number(maxLv)) : null, ...(m ? { scale_code: ms.scale } : {}), units: units.map((u) => ({ ...u, selling_price: Number(u.selling_price), mrp: u.mrp === '' ? null : Number(u.mrp) })),
      ...(!m && net.qty && !net.unit ? (() => { throw new Error('Pick the unit of the net content'); })() : {}),
      ...(!m ? { net_qty: Number(net.qty) || null, net_unit_id: net.unit || null } : {}) });
  });

  return (
    <div className="backdrop" onClick={() => close(false)}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="spread"><h2>Edit {v.product_name} {v.options}</h2><span><span className="mono">{v.sku}</span> <button onClick={() => { location.hash = `stock-count/${v.sku}`; }}>Count this item</button> <button onClick={() => setWhere(true)}>Stock by location</button> <button onClick={() => setHist(true)}>Stock history</button>{L && <> <button onClick={() => setPrinting(true)}>Print labels</button></>}</span></div>
        {printing && <PrintLabels items={v.units.map((u, i) => ({ variant_unit_id: u.id, copies: i === 0 ? 1 : 0, batches: v.batches ?? undefined }))} onClose={() => setPrinting(false)} />}
        {hist && <HistoryModal v={v} onClose={() => setHist(false)} />}
        {where && <StoresPopup v={v} close={() => setWhere(false)} />}
        <p className="muted">The SKU and pack sizes are fixed once saved. Cost is the average of all deliveries and changes when you receive stock. To change the stock number, use Stock count.</p>
        <div className="row"><span style={{ width: 150 }}>Product name</span><input className="grow" value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="row"><span style={{ width: 150 }}>Usual supplier</span>
          <select className="grow" value={sup} onChange={(e) => setSup(Number(e.target.value))}>
            <option value={0}>None</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
        <div className="row"><span style={{ width: 150 }}>Reorder when at or below</span>
          <input className="num" value={reorder} onChange={(e) => setReorder(e.target.value.replace(m ? /[^\d.]/g : /\D/g, ''))} /> {m ? m.code.toLowerCase() : v.units[0].unit}</div>
        <div className="row"><span style={{ width: 150 }}>Re-order</span>
          <select aria-label="Re-order" value={rmode} onChange={(e) => setRmode(e.target.value as 'auto')} data-tip="Auto: from how fast it sells. Fixed: always back up to the max. Don't: never suggested">
            <option value="auto">Auto, from sales</option><option value="minmax">Fixed min / max</option><option value="off">Don't re-order</option></select>
          {rmode !== 'off' && <>fill up to <input className="num" aria-label="Max level" value={maxLv} placeholder={rmode === 'auto' ? 'auto' : ''} onChange={(e) => setMaxLv(e.target.value.replace(m ? /[^\d.]/g : /\D/g, ''))} /> {m ? m.code.toLowerCase() : v.units[0].unit}</>}</div>
        {L?.rules.second_name && <div className="row"><span style={{ width: 150 }}>Name on labels, 2nd language</span>
          <input className="grow" value={labelName} maxLength={150} placeholder="e.g. মিনিকেট চাল" onChange={(e) => setLabelName(e.target.value)} /></div>}
        {L && L.rules.unit_price !== 'off' && !m && <div className="row"><span style={{ width: 150 }} data-tip="For the price per kg or litre on shelf labels">Net content of one {v.units[0].unit.toLowerCase()}</span>
          <input className="num" aria-label="Net content" value={net.qty} onChange={(e) => setNet((x) => ({ ...x, qty: e.target.value.replace(/[^\d.]/g, '') }))} />
          <select aria-label="Net content unit" value={net.unit} onChange={(e) => setNet((x) => ({ ...x, unit: Number(e.target.value) }))}>
            <option value={0}>unit…</option>{measures.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
          <span className="muted">e.g. 500 Gram, 1.5 Litre</span></div>}
        {m && <MeasureRows unit={m.code.toLowerCase()} value={ms} onChange={(p) => setMs((x) => ({ ...x, ...p }))} fixed={`Sold by ${m.name}, price per ${m.code.toLowerCase()}. Fixed once saved`} />}
        <div className="row"><span style={{ width: 150 }}>Batches and expiry</span>
          <label><input type="checkbox" checked={track} onChange={(e) => setTrack(e.target.checked)} /> Track expiry dates (all variants of this product)</label>
          {track && <>warn <input className="num" value={warn} onChange={(e) => setWarn(e.target.value.replace(/\D/g, ''))} /> days before</>}</div>
        {R && <div className="row" style={{ alignItems: 'flex-start' }}><span style={{ width: 150 }}>Restrictions</span>
          <div className="grow">
            <select value={rsMode} onChange={(e) => setRs(e.target.value === 'cat' ? null : e.target.value === 'none' ? {} : { age: 0 })}>
              <option value="cat">Same as category{v.restrict && rs === v.own_restrict && v.own_restrict === null && Object.keys(v.restrict).length ? ' (restricted)' : ''}</option>
              <option value="none">None, sell freely</option><option value="own">Its own rule</option>
            </select>
            {rsMode === 'own' && <RestrictionFields value={rs!} onChange={(r) => setRs(Object.keys(r).length ? r : { age: 0 })} R={R} />}
            <div className="muted" style={{ fontSize: 12 }}>For every variant of {v.product_name}.</div>
          </div></div>}
        {track && !v.track_batch && <p className="muted">Stock on hand now goes into one batch with "expiry not known". Enter its dates later in Inventory → Expiry.</p>}
        {v.track_batch && v.batches && v.batches.length > 0 && (
          <table className="inner" style={{ margin: '4px 0 8px' }}>
            <thead><tr><th>Batch</th><th>Expiry</th><th className="r">Qty</th></tr></thead>
            <tbody>{v.batches.map((b) => (
              <tr key={b.id}><td className="mono">{b.batch_no}</td>
                <td>{showDate(b.expiry_date)} {b.expired && <span className="badge expired">Expired</span>}{!b.expiry_date && <span className="badge unknown">Check packs</span>}</td>
                <td className="r">{b.quantity}</td></tr>))}</tbody>
          </table>)}
        <table style={{ margin: '8px 0 12px' }}>
          <thead><tr><th>Sold as</th><th>Price ({cur()})</th>{L?.rules.mrp && <th data-tip="The printed maximum price, where the law asks for it">MRP</th>}
            <th>Barcode{L && units.some((u) => !u.barcode.trim()) && <> <button className="link" onClick={makeCodes}>Make barcodes</button></>}</th><th className="r">Margin</th></tr></thead>
          <tbody>{v.units.map((u, i) => {
            const price = Number(units[i].selling_price);
            const cost = v.cost_price * (m && u.quantity === 1 ? size : u.quantity);
            return (
              <tr key={u.id}>
                <td>{m && u.quantity === 1 ? `Per ${m.code.toLowerCase()}` : <>{u.unit}{u.quantity > 1 && ` of ${qtyText(u.quantity, m)}`}</>}<div className="muted">cost {tk(cost)}</div></td>
                <td><input className="num" value={units[i].selling_price} onChange={(e) => setUnits((x) => x.map((y, j) => (j === i ? { ...y, selling_price: e.target.value } : y)))} />
                  {u.next_price != null && <div className="muted" style={{ fontSize: 12 }}>Selling at {tk(u.selling_price)} until the drawers close</div>}</td>
                {L?.rules.mrp && <td><input className="num" aria-label="MRP" value={units[i].mrp} onChange={(e) => setUnits((x) => x.map((y, j) => (j === i ? { ...y, mrp: e.target.value.replace(/[^\d.]/g, '') } : y)))} /></td>}
                <td><input value={units[i].barcode} onChange={(e) => setUnits((x) => x.map((y, j) => (j === i ? { ...y, barcode: e.target.value } : y)))} /></td>
                <td className={'r ' + (price < cost ? 'err' : '')}>{price ? Math.round(((price - cost) / price) * 100) : 0}%</td>
              </tr>
            );
          })}</tbody>
        </table>
        {prices === null
          ? <button className="link" onClick={() => api<NonNullable<typeof prices>>(`/variants/${v.id}/prices`).then(setPrices)}>Price changes</button>
          : prices.length === 0 ? <p className="muted">No price changes yet.</p>
          : <table className="inner" style={{ marginBottom: 12 }}>
              <thead><tr><th>When</th><th>Sold as</th><th className="r">Was</th><th className="r">Now</th><th>Why</th></tr></thead>
              <tbody>{prices.map((p) => (
                <tr key={p.id}><td>{new Date(p.created_at).toLocaleDateString('en-GB')}</td><td>{p.unit}{p.pack > 1 && ` of ${p.pack}`}</td>
                  <td className="r">{tk(Number(p.old_price))}</td><td className="r">{tk(Number(p.new_price))}</td>
                  <td className="muted">{p.reason}{p.prepared_by && ` · ${p.prepared_by}`}</td></tr>))}</tbody>
            </table>}
        {err && <div className="err">{err}</div>}
        <div className="spread">
          <div className="row" style={{ margin: 0 }}>
            {v.is_active
              ? <button onClick={() => run(() => api(`/variants/${v.id}`, { is_active: false }))}>Stop selling this variant</button>
              : <button onClick={() => run(() => api(`/variants/${v.id}`, { is_active: true }))}>Sell this variant again</button>}
            {v.product_active
              ? <button onClick={async () => await ask(`Stop selling every variant of ${v.product_name}?`) && run(() => api(`/products/${v.product_id}`, { is_active: false }))}>Stop selling product</button>
              : <button onClick={() => run(() => api(`/products/${v.product_id}`, { is_active: true }))}>Sell product again</button>}
          </div>
          <div className="row" style={{ margin: 0 }}>
            <button onClick={() => close(false)}>Cancel</button>
            <button className="primary" onClick={save}>Save</button>
          </div>
        </div>
      </div>
    </div>
  );
}

type Pack = { unitId: number; quantity: number };
type Row = { cost: string; prices: string[]; barcodes: string[] };

function AddProduct({ done }: { done: () => void }) {
  const [cats, setCats] = useState<Category[]>([]);
  const [attrs, setAttrs] = useState<Attribute[]>([]);
  const [units, setUnits] = useState<Unit[]>([]);
  const [catId, setCatId] = useState(0);
  const [name, setName] = useState('');
  const [model, setModel] = useState('');
  const [picked, setPicked] = useState<number[]>([]); // attribute value ids
  const [pk, setPk] = useState<Pack[]>([]); // [0] is the base unit (quantity 1)
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [err, setErr] = useState('');
  const [sup, setSup] = useState(0);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [track, setTrack] = useState(false);
  const [warn, setWarn] = useState('30');
  // Sold by: pieces and packs (0), or a unit of weight, length or volume from Setup → Units (price per that unit).
  const [soldBy, setSoldBy] = useState(0);
  const [ms, setMs] = useState({ scale: '', tare: '', min: '', confirm: '', quick: '', shelf: '' });

  useEffect(() => {
    api<Supplier[]>('/suppliers').then(setSuppliers);
    api<Category[]>('/categories').then(setCats);
    api<Attribute[]>('/attributes').then(setAttrs);
    api<Unit[]>('/units').then((u) => { setUnits(u); setPk([{ unitId: u[0]?.id ?? 0, quantity: 1 }]); });
  }, []);

  const leaves = cats.filter((c) => !c.has_children);
  const cat = cats.find((c) => c.id === catId);

  // Every combination of the picked values, one value per attribute, in position order.
  const combos = useMemo(() => {
    const groups = attrs.map((a) => a.values.filter((v) => picked.includes(v.id))).filter((g) => g.length);
    return groups.reduce<typeof groups>((acc, g) => acc.flatMap((c) => g.map((v) => [...c, v])), [[]]);
  }, [attrs, picked]);

  const row = (key: string): Row => rows[key] ?? { cost: '', prices: [], barcodes: [] };
  const setRow = (key: string, p: Partial<Row>) => setRows((r) => ({ ...r, [key]: { ...row(key), ...p } }));
  const unitName = (id: number) => units.find((u) => u.id === id)?.name ?? '';
  const mu = units.find((u) => u.id === soldBy), size = Number(mu?.size ?? 1);
  const baseOf = (u: Unit) => units.find((x) => x.measure === u.measure && Number(x.size) === 1);
  const pickSoldBy = (id: number) => {
    setSoldBy(id);
    const u = units.find((x) => x.id === id), b = u && baseOf(u);
    setPk((x) => [{ unitId: b ? b.id : units.find((y) => y.measure === 'count')?.id ?? units[0].id, quantity: 1 }, ...x.slice(1).map((p) => ({ ...p, unitId: units.find((y) => y.measure === 'count')!.id }))]);
  };

  const save = async () => {
    setErr('');
    try {
      await api('/products', {
        category_id: catId, name, model_code: model, supplier_id: sup || null, track_batch: track, expiry_warn_days: Number(warn) || 30,
        ...(mu ? { measure_unit_id: mu.id, tare: toBase(ms.tare, size), min_qty: toBase(ms.min, size), confirm_qty: toBase(ms.confirm, size) || null,
          quick_qty: ms.quick.split(',').map((x) => toBase(x.trim(), size)).filter((x) => x > 0), shelf_hours: Number(ms.shelf) || null } : {}),
        variants: combos.map((c) => {
          const r = row(c.map((v) => v.id).join('-'));
          return { value_ids: c.map((v) => v.id), cost_price: mu ? (Number(r.cost) || 0) / size : r.cost || 0, scale_code: combos.length === 1 ? ms.scale : r.barcodes[99] ?? '',
            units: pk.map((p, i) => ({ unit_id: p.unitId, quantity: p.quantity, selling_price: r.prices[i] || 0, barcode: r.barcodes[i] })) };
        }),
      });
      done();
    } catch (e) { setErr((e as Error).message); }
  };

  return (
    <div className="backdrop">
    <div className="modal wide" role="dialog" aria-label="New product">
      <div className="spread"><h2 style={{ margin: 0 }}>New product</h2><button onClick={done} aria-label="Close">Close</button></div>
      <div className="row">
        <select value={catId} onChange={(e) => setCatId(Number(e.target.value))}>
          <option value={0}>Category…</option>
          {leaves.map((c) => <option key={c.id} value={c.id}>{pathOf(c, cats)}</option>)}
        </select>
        <input placeholder="Product name" value={name} onChange={(e) => setName(e.target.value)} />
        <input placeholder="Model code" value={model} onChange={(e) => setModel(e.target.value.toUpperCase())} style={{ width: 110 }} />
        <select value={sup} onChange={(e) => setSup(Number(e.target.value))}>
          <option value={0}>Usual supplier…</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      </div>
      <div className="row">
        <label><input type="checkbox" checked={track} onChange={(e) => setTrack(e.target.checked)} /> Track batches and expiry dates</label>
        {track ? <>warn <input className="num" value={warn} onChange={(e) => setWarn(e.target.value.replace(/\D/g, ''))} /> days before expiry</>
          : <span className="muted">For food, drinks, medicine, cosmetics: anything with a date on the pack.</span>}
      </div>

      <p className="muted">Options (leave all empty for a product with no options, like a charger):</p>
      {attrs.map((a) => (
        <div key={a.id} className="row">
          <span style={{ width: 70 }}>{a.name}</span>
          {a.values.map((v) => (
            <span key={v.id} className={'chip' + (picked.includes(v.id) ? ' on' : '')} style={{ cursor: 'pointer' }}
              onClick={() => setPicked((p) => (p.includes(v.id) ? p.filter((x) => x !== v.id) : [...p, v.id]))}>{v.value}</span>
          ))}
        </div>
      ))}

      <div className="row"><span style={{ width: 70 }}>Sold by</span>
        <select value={soldBy} onChange={(e) => pickSoldBy(Number(e.target.value))}>
          <option value={0}>Pieces and packs</option>
          {(['weight', 'length', 'volume'] as const).map((k) => {
            const list = units.filter((u) => u.measure === k);
            return list.length ? <optgroup key={k} label={{ weight: 'By weight', length: 'By length', volume: 'By volume' }[k]}>
              {list.map((u) => <option key={u.id} value={u.id}>Per {u.name.toLowerCase()} ({u.code.toLowerCase()})</option>)}</optgroup> : null;
          })}
        </select>
        <span className="muted">{mu ? `Price is per ${mu.code.toLowerCase()}. Stock is kept in ${unitName(pk[0]?.unitId).toLowerCase()}s, so any amount can be sold` : 'Rice, fish, sweets, cloth or loose oil: pick a weight, length or volume unit (Setup → Units)'}</span>
      </div>
      {mu && <MeasureRows unit={mu.code.toLowerCase()} value={ms} onChange={(p) => setMs((x) => ({ ...x, ...p }))} scale={combos.length === 1} />}

      <p className="muted">{mu ? 'Also sold as (a sack bought from the supplier, or a piece of an average weight):' : 'Sold as (first line is the single piece; stock is counted in it):'}</p>
      {pk.map((p, i) => (
        <div key={i} className="row">
          {i === 0 && mu ? <span className="muted">Loose, by the {mu.code.toLowerCase()}</span> : <select value={p.unitId} onChange={(e) => setPk((x) => x.map((y, j) => (j === i ? { ...y, unitId: Number(e.target.value) } : y)))}>
            {units.filter((u) => (u.measure ?? 'count') === 'count').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>}
          {i === 0 ? (!mu && <span className="muted">1 piece</span>) : mu ? <>
            holds <input className="num" inputMode="decimal" value={fromBase(p.quantity, size)}
              onChange={(e) => setPk((x) => x.map((y, j) => (j === i ? { ...y, quantity: toBase(e.target.value, size) } : y)))} /> {mu.code.toLowerCase()}
            <button onClick={() => setPk((x) => x.filter((_, j) => j !== i))}>✕</button>
          </> : <>
            holds <input className="num" type="number" min={2} value={p.quantity}
              onChange={(e) => setPk((x) => x.map((y, j) => (j === i ? { ...y, quantity: Number(e.target.value) } : y)))} />
            {unitName(pk[0].unitId)}
            <button onClick={() => setPk((x) => x.filter((_, j) => j !== i))}>✕</button>
          </>}
        </div>
      ))}
      <button onClick={() => setPk((x) => [...x, { unitId: units.find((u) => (u.measure ?? 'count') === 'count' && u.id !== x[0].unitId)?.id ?? units[0].id, quantity: mu ? Math.round(size * 25) : 24 }])}>+ pack size</button>

      <table style={{ marginTop: 12 }}>
        <thead><tr><th>SKU</th><th>Cost per {mu ? mu.code.toLowerCase() : unitName(pk[0]?.unitId)}</th>
          {pk.map((p, i) => <th key={i}>Price per {i === 0 && mu ? mu.code.toLowerCase() : unitName(p.unitId)}{i > 0 && ` / barcode`}</th>)}
          {mu && combos.length > 1 && <th>Scale code</th>}</tr></thead>
        <tbody>{combos.map((c) => {
          const key = c.map((v) => v.id).join('-');
          const r = row(key);
          return (
            <tr key={key}>
              <td className="mono">{['XS', cat?.code ?? '?', model || '?', ...c.map((v) => v.code)].join('-')}</td>
              <td><input className="num" type="number" value={r.cost} onChange={(e) => setRow(key, { cost: e.target.value })} /></td>
              {pk.map((_, i) => (
                <td key={i}>
                  <input className="num" type="number" value={r.prices[i] ?? ''} onChange={(e) => { const p = [...r.prices]; p[i] = e.target.value; setRow(key, { prices: p }); }} />
                  {i > 0 && <input style={{ width: 100 }} placeholder="barcode" value={r.barcodes[i] ?? ''} onChange={(e) => { const b = [...r.barcodes]; b[i] = e.target.value; setRow(key, { barcodes: b }); }} />}
                </td>
              ))}
              {mu && combos.length > 1 && <td><input className="num" style={{ width: 80 }} value={r.barcodes[99] ?? ''} onChange={(e) => { const b = [...r.barcodes]; b[99] = e.target.value.replace(/\D/g, '').slice(0, 6); setRow(key, { barcodes: b }); }} /></td>}
            </tr>
          );
        })}</tbody>
      </table>
      <p className="muted">"XS" is the shop code from the server's SHOP_CODE setting.</p>
      {err && <div className="err" role="alert">{err}</div>}
      <div className="row end">
        <button onClick={done}>Cancel</button>
        <span data-tip={!catId || !name || !model ? 'Pick a category, and type a product name and model code' : undefined}>
          <button className="primary" disabled={!catId || !name || !model} onClick={save}>Save {combos.length} variant{combos.length === 1 ? '' : 's'}</button></span>
      </div>
    </div>
    </div>
  );
}

type MS = { scale: string; tare: string; min: string; confirm: string; quick: string; shelf: string };
// Weighing scale settings of an item sold by measure. Amounts are in the selling unit (kg); tare is the tray or bag.
function MeasureRows({ unit, value: v, onChange, scale = true, fixed }: { unit: string; value: MS; onChange: (p: Partial<MS>) => void; scale?: boolean; fixed?: string }) {
  const num = (k: keyof MS, w = 80) => <input className="num" inputMode="decimal" style={{ width: w }} value={v[k]} onChange={(e) => onChange({ [k]: e.target.value.replace(/[^\d.]/g, '') })} />;
  return <div className="measure-rows">
    {fixed && <p className="muted" style={{ margin: 0 }}>{fixed}</p>}
    <div className="row">
      {scale && <label data-tip="The item number a scale prints on its sticker (PLU), up to 6 digits">Scale code <input className="num" style={{ width: 80 }} value={v.scale}
        onChange={(e) => onChange({ scale: e.target.value.replace(/\D/g, '').slice(0, 6) })} /></label>}
      <label data-tip="Tray or bag weight taken off a scale reading">Tare {num('tare')} {unit}</label>
      <label data-tip="Less than this cannot be sold">Smallest {num('min')} {unit}</label>
      <label data-tip="More than this asks the cashier to confirm (catches 12.35 written for 1.235)">Ask above {num('confirm')} {unit}</label>
    </div>
    <div className="row">
      <label data-tip="Buttons on the weight pad, e.g. 0.25, 0.5, 1">Quick amounts <input style={{ width: 140 }} value={v.quick} placeholder="0.25, 0.5, 1" onChange={(e) => onChange({ quick: e.target.value.replace(/[^\d., ]/g, '') })} /> {unit}</label>
      <label data-tip="Use-by printed on the Weigh & label sticker, and how long the sticker can be sold">Use within {num('shelf', 60)} hours</label>
    </div>
  </div>;
}
