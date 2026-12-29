import { ask } from '../../components/Dialog';
import { useEffect, useMemo, useState } from 'react';
import { HistoryModal } from './History';
import { showDate } from './Batches';
import { RestrictionFields, useRestrictedRules } from '../setup/RestrictionEdit';
import type { Restriction } from '../../app/api';
import { api, apiAll, packs, pathOf, tk, type Attribute, type Category, type Supplier, type Unit, type Variant, cur } from '../../app/api';

type Filter = 'all' | 'low' | 'out' | 'inactive';

export function Products({ sub = '' }: { sub?: string }) {
  const [list, setList] = useState<Variant[]>([]);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Variant | null>(null);
  const [q, setQ] = useState(decodeURIComponent(sub)); // #products/<sku> opens filtered (from Search)
  const [filter, setFilter] = useState<Filter>('all');
  const load = () => apiAll<Variant>('/variants?all=1').then(setList);
  useEffect(() => { load(); }, []);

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
        {!adding && <button className="primary" onClick={() => setAdding(true)}>+ Add product</button>}</div>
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
          <thead><tr><th>Product</th><th>SKU</th><th>Category</th><th>Sells as</th><th className="r">Cost / piece</th><th className="r">Margin</th><th className="r">Stock</th></tr></thead>
          <tbody>{shown.map((v) => {
            const base = v.units[0];
            return (
              <tr key={v.id} className={'click' + (active(v) ? '' : ' void')} onClick={() => setEditing(v)} title="Click to edit">
                <td><b>{v.product_name}</b>{v.restrict && Object.keys(v.restrict).length > 0 && <span className="badge low" style={{ marginLeft: 6 }} title="Restricted item">{v.restrict.age !== undefined ? `${v.restrict.age || 18}+` : v.restrict.rx ? 'Rx' : 'Restricted'}</span>}<div className="muted">{v.options}</div></td>
                <td className="mono">{v.sku}</td>
                <td>{v.category_name}</td>
                <td>{v.units.map((u) => <div key={u.id}>{u.unit}{u.quantity > 1 ? ` of ${u.quantity}` : ''} · {tk(u.selling_price)}</div>)}</td>
                <td className="r">{tk(v.cost_price)}</td>
                <td className="r">{base.selling_price ? Math.round(((base.selling_price - v.cost_price) / base.selling_price) * 100) : 0}%</td>
                <td className="r"><span className={'badge ' + (v.stock_quantity === 0 ? 'out' : v.stock_quantity <= v.reorder_level ? 'low' : '')}>{v.stock_quantity}</span>
                  <div className="muted">{packs(v.stock_quantity, v.units)}</div>
                  {(v.stores?.length ?? 0) > 1 && <div className="muted">{v.stores!.map((x) => `${x.name} ${x.quantity}`).join(' · ')}</div>}
                  {!!v.expired_qty && <span className="badge expired">{v.expired_qty} expired</span>}</td>
              </tr>
            );
          })}</tbody>
        </table>
        {shown.length === 0 && <p className="muted" style={{ padding: 16 }}>Nothing here.</p>}
      </div>
      {editing && <EditVariant v={editing} close={(changed) => { setEditing(null); if (changed) load(); }} />}
    </>
  );
}

function EditVariant({ v, close }: { v: Variant; close: (changed: boolean) => void }) {
  const [hist, setHist] = useState(false);
  const [name, setName] = useState(v.product_name);
  const [sup, setSup] = useState(v.supplier_id ?? 0);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  useEffect(() => { api<Supplier[]>('/suppliers').then(setSuppliers); }, []);
  const [reorder, setReorder] = useState(String(v.reorder_level));
  const [track, setTrack] = useState(!!v.track_batch);
  const [warn, setWarn] = useState(String(v.expiry_warn_days ?? 30));
  const [prices, setPrices] = useState<{ id: number; unit: string; pack: number; old_price: number; new_price: number; reason: string; prepared_by: string; created_at: string }[] | null>(null);
  const [units, setUnits] = useState(v.units.map((u) => ({ id: u.id, selling_price: String(u.selling_price), barcode: u.barcode ?? '' })));
  const R = useRestrictedRules();
  // Restricted items: same as its category (null), none ({}), or its own rule.
  const [rs, setRs] = useState<Restriction | null>(v.own_restrict ?? null);
  const rsMode = rs === null ? 'cat' : Object.keys(rs).length ? 'own' : 'none';
  const [err, setErr] = useState('');
  const run = async (fn: () => Promise<unknown>) => { try { await fn(); close(true); } catch (e) { setErr((e as Error).message); } };

  const save = () => run(async () => {
    if (!track && v.track_batch && !await ask(`Stop tracking batches for every variant of ${v.product_name}? Its expiry dates are forgotten.`)) throw new Error('Not saved');
    if (name !== v.product_name || sup !== (v.supplier_id ?? 0) || track !== !!v.track_batch || Number(warn) !== v.expiry_warn_days)
      await api(`/products/${v.product_id}`, { name, supplier_id: sup || null, track_batch: track, expiry_warn_days: Number(warn) || 30 });
    if (JSON.stringify(rs) !== JSON.stringify(v.own_restrict ?? null)) await api(`/products/${v.product_id}/restrictions`, { restrictions: rs });
    await api(`/variants/${v.id}`, { reorder_level: Number(reorder), units: units.map((u) => ({ ...u, selling_price: Number(u.selling_price) })) });
  });

  return (
    <div className="backdrop" onClick={() => close(false)}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="spread"><h2>Edit {v.product_name} {v.options}</h2><span><span className="mono">{v.sku}</span> <button onClick={() => { location.hash = `stock-count/${v.sku}`; }}>Count this item</button> <button onClick={() => setHist(true)}>Stock history</button></span></div>
        {hist && <HistoryModal v={v} onClose={() => setHist(false)} />}
        <p className="muted">The SKU and pack sizes are fixed once saved. Cost is the average of all deliveries and changes when you receive stock. To change the stock number, use Stock count.</p>
        <div className="row"><span style={{ width: 150 }}>Product name</span><input className="grow" value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="row"><span style={{ width: 150 }}>Usual supplier</span>
          <select className="grow" value={sup} onChange={(e) => setSup(Number(e.target.value))}>
            <option value={0}>None</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
        <div className="row"><span style={{ width: 150 }}>Reorder when at or below</span>
          <input className="num" value={reorder} onChange={(e) => setReorder(e.target.value.replace(/\D/g, ''))} /> {v.units[0].unit}</div>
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
          <thead><tr><th>Sold as</th><th>Price ({cur()})</th><th>Barcode</th><th className="r">Margin</th></tr></thead>
          <tbody>{v.units.map((u, i) => {
            const price = Number(units[i].selling_price);
            const cost = v.cost_price * u.quantity;
            return (
              <tr key={u.id}>
                <td>{u.unit}{u.quantity > 1 && ` of ${u.quantity}`}<div className="muted">cost {tk(cost)}</div></td>
                <td><input className="num" value={units[i].selling_price} onChange={(e) => setUnits((x) => x.map((y, j) => (j === i ? { ...y, selling_price: e.target.value } : y)))} /></td>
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

  const save = async () => {
    setErr('');
    try {
      await api('/products', {
        category_id: catId, name, model_code: model, supplier_id: sup || null, track_batch: track, expiry_warn_days: Number(warn) || 30,
        variants: combos.map((c) => {
          const r = row(c.map((v) => v.id).join('-'));
          return { value_ids: c.map((v) => v.id), cost_price: r.cost || 0,
            units: pk.map((p, i) => ({ unit_id: p.unitId, quantity: p.quantity, selling_price: r.prices[i] || 0, barcode: r.barcodes[i] })) };
        }),
      });
      done();
    } catch (e) { setErr((e as Error).message); }
  };

  return (
    <div className="card">
      <h2>New product</h2>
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

      <p className="muted">Sold as (first line is the single piece; stock is counted in it):</p>
      {pk.map((p, i) => (
        <div key={i} className="row">
          <select value={p.unitId} onChange={(e) => setPk((x) => x.map((y, j) => (j === i ? { ...y, unitId: Number(e.target.value) } : y)))}>
            {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
          {i === 0 ? <span className="muted">1 piece</span> : <>
            holds <input className="num" type="number" min={2} value={p.quantity}
              onChange={(e) => setPk((x) => x.map((y, j) => (j === i ? { ...y, quantity: Number(e.target.value) } : y)))} />
            {unitName(pk[0].unitId)}
            <button onClick={() => setPk((x) => x.filter((_, j) => j !== i))}>✕</button>
          </>}
        </div>
      ))}
      <button onClick={() => setPk((x) => [...x, { unitId: units[1]?.id ?? units[0].id, quantity: 24 }])}>+ pack size</button>

      <table style={{ marginTop: 12 }}>
        <thead><tr><th>SKU</th><th>Cost per {unitName(pk[0]?.unitId)}</th>
          {pk.map((p, i) => <th key={i}>Price per {unitName(p.unitId)}{i > 0 && ` / barcode`}</th>)}</tr></thead>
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
            </tr>
          );
        })}</tbody>
      </table>
      <p className="muted">"XS" is the shop code from the server's SHOP_CODE setting.</p>
      <div className="row">
        <button className="primary" disabled={!catId || !name || !model} onClick={save}>Save {combos.length} variant(s)</button>
        <button onClick={done}>Cancel</button>
      </div>
      {err && <div className="err">{err}</div>}
    </div>
  );
}
