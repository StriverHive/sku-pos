// Sales → Offers: product and bill offers, promo codes (shared or one per customer), customer groups and personal discounts.
import { ask } from '../../components/Dialog';
import { useEffect, useState } from 'react';
import { api, day, tk, type Customer, type Variant, cur, iso } from '../../app/api';

type Kind = 'pct' | 'amount' | 'price' | 'bxgy' | 'bill';
type Target = { kind: 'product' | 'variant' | 'category' | 'department'; ref_id: number; name: string };
type Offer = {
  id: number; name: string; kind: Kind; value: number; bill_pct: boolean; buy_qty: number; get_qty: number; min_bill: number; max_off: number;
  all_items: boolean; audience: 'everyone' | 'members' | 'groups' | 'customers'; starts_on: string; ends_on: string; days: number[] | null;
  time_from: string | null; time_to: string | null; per_bill: number; stock_limit: number; code_mode: 'none' | 'shared' | 'personal'; code: string | null;
  uses_limit: number; per_customer: number; combine: boolean;
};
type Row = Offer & { status: 'running' | 'waiting' | 'scheduled' | 'ended' | 'stopped'; describe: string; bills: number; given: number; pieces: number; codes: number };
type Full = Offer & { targets: Target[]; audience_ids: number[]; audience_names: { ref_id: number; name: string }[] };
type Group = { id: number; name: string; members: number };
type Preview = { items: { id: number; sku: string; name: string; options: string; price: number; cost: number; offer: number; margin: number; below_cost: boolean; below_margin: boolean }[];
  below_cost: number; below_margin: number; min_margin_pct?: number };

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const KINDS: [Kind, string][] = [['pct', '% off'], ['amount', 'Amount off'], ['price', 'Special price'], ['bxgy', 'Buy X get Y'], ['bill', 'Bill offer']];
const STATUS: Record<Row['status'], string> = { running: 'green', waiting: 'amber', scheduled: 'blue', ended: '', stopped: '' };

export function OffersPage({ sub }: { sub: string }) {
  const tab = sub === 'groups' ? 'groups' : 'offers';
  return (
    <>
      <div className="spread page-head">
        <div><h1>Offers</h1><div className="muted">Discounts on items or the bill, promo codes, and special customers</div></div>
        <div className="seg" role="tablist">
          <button role="tab" aria-selected={tab === 'offers'} className={tab === 'offers' ? 'on' : ''} onClick={() => { location.hash = 'offers'; }}>Offers</button>
          <button role="tab" aria-selected={tab === 'groups'} className={tab === 'groups' ? 'on' : ''} onClick={() => { location.hash = 'offers/groups'; }}>Customer groups</button>
        </div>
      </div>
      {tab === 'offers' ? <OfferList /> : <Groups />}
    </>
  );
}

function OfferList() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [show, setShow] = useState<'now' | 'all'>('now');
  const [edit, setEdit] = useState<Full | 'new' | null>(null);
  const [codes, setCodes] = useState<Row | null>(null);
  const [err, setErr] = useState('');
  const load = () => api<Row[]>('/offers').then(setRows);
  useEffect(() => { load(); }, []);
  if (!rows) return null;
  const open = async (id: number, copy = false) => {
    const f = await api<Full>(`/offers/${id}`);
    setEdit(copy ? { ...f, id: 0, name: `${f.name} (copy)`, code: null, starts_on: iso(new Date()), ends_on: f.ends_on < iso(new Date()) ? iso(new Date(Date.now() + 7 * 86400000)) : f.ends_on } : f);
  };
  const stop = async (o: Row) => {
    if (!await ask(`Stop "${o.name}" now? Bills already made keep their discount.`)) return;
    try { await api(`/offers/${o.id}/stop`, {}); load(); } catch (e) { setErr((e as Error).message); }
  };
  const shown = show === 'now' ? rows.filter((r) => r.status === 'running' || r.status === 'waiting' || r.status === 'scheduled') : rows;
  const running = rows.filter((r) => r.status === 'running');
  return (
    <>
      <div className="grid4" style={{ gridTemplateColumns: 'repeat(3, 1fr)', marginBottom: 16 }}>
        <div className="card stat"><div className="label">Running now</div><div className="value">{running.length}</div><div className="muted">{rows.filter((r) => r.status === 'scheduled').length} starting later</div></div>
        <div className="card stat"><div className="label">Given on running offers</div><div className="value">{tk(running.reduce((t, r) => t + r.given, 0))}</div><div className="muted">on {running.reduce((t, r) => t + r.bills, 0)} bills</div></div>
        <div className="card stat"><div className="label">Promo codes sent</div><div className="value">{rows.reduce((t, r) => t + r.codes, 0)}</div><div className="muted">personal codes, all offers</div></div>
      </div>
      {err && <div className="err">{err}</div>}
      <div className="card flush">
        <div className="spread pad">
          <div className="seg" role="radiogroup" aria-label="Show">
            <button role="radio" aria-checked={show === 'now'} className={show === 'now' ? 'on' : ''} onClick={() => setShow('now')}>Running and coming</button>
            <button role="radio" aria-checked={show === 'all'} className={show === 'all' ? 'on' : ''} onClick={() => setShow('all')}>All ({rows.length})</button>
          </div>
          <button className="primary" onClick={() => setEdit('new')}>+ New offer</button>
        </div>
        <table>
          <thead><tr><th>Offer</th><th>When</th><th>Who</th><th className="r">Bills</th><th className="r">Given</th><th>Status</th><th /></tr></thead>
          <tbody>{shown.map((o) => (
            <tr key={o.id}>
              <td><b>{o.name}</b><div className="muted">{o.describe}{o.code_mode === 'shared' && <> · code <span className="mono">{o.code}</span></>}{o.code_mode === 'personal' && ' · personal codes'}</div></td>
              <td>{day(o.starts_on)} – {day(o.ends_on)}{o.days && <div className="muted">{o.days.map((d) => DAYS[d]).join(', ')}</div>}</td>
              <td>{o.audience === 'everyone' ? 'Everyone' : o.audience === 'members' ? 'Known customers' : o.audience === 'groups' ? 'Chosen groups' : 'Chosen customers'}</td>
              <td className="r">{o.bills}</td><td className="r">{tk(o.given)}</td>
              <td><span className={`badge ${STATUS[o.status]}`}>{o.status === 'waiting' ? 'not now (days / hours)' : o.status}</span></td>
              <td><div className="row tight end">
                {o.code_mode === 'personal' && o.status !== 'stopped' && o.status !== 'ended' && <button onClick={() => setCodes(o)}>Send codes</button>}
                <button onClick={() => open(o.id)}>Edit</button>
                <button onClick={() => open(o.id, true)}>Copy</button>
                {(o.status === 'running' || o.status === 'waiting' || o.status === 'scheduled') && <button onClick={() => stop(o)}>Stop</button>}
              </div></td>
            </tr>))}</tbody>
        </table>
        {shown.length === 0 && <div className="empty">{rows.length ? 'No offer running now' : 'No offers yet. Make one: % off a brand, buy 2 get 1, 100 off bills over 2,000, or a promo code for SMS'}</div>}
      </div>
      {edit && <OfferForm start={edit === 'new' ? null : edit} onClose={(d) => { setEdit(null); if (d) load(); }} />}
      {codes && <SendCodes offer={codes} onClose={() => { setCodes(null); load(); }} />}
    </>
  );
}

const blank = (): Full => ({
  id: 0, name: '', kind: 'pct', value: 10, bill_pct: false, buy_qty: 2, get_qty: 1, min_bill: 0, max_off: 0, all_items: false, audience: 'everyone',
  starts_on: iso(new Date()), ends_on: iso(new Date(Date.now() + 7 * 86400000)), days: null, time_from: null, time_to: null, per_bill: 0, stock_limit: 0,
  code_mode: 'none', code: null, uses_limit: 0, per_customer: 0, combine: false, targets: [], audience_ids: [], audience_names: [],
});

function OfferForm({ start, onClose }: { start: Full | null; onClose: (done: boolean) => void }) {
  const [f, setF] = useState<Full>(start ?? blank());
  const [err, setErr] = useState('');
  const [prev, setPrev] = useState<Preview | null>(null);
  const [cats, setCats] = useState<{ id: number; name: string; level: number }[]>([]);
  const [depts, setDepts] = useState<{ id: number; name: string }[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Variant[]>([]);
  const [cq, setCq] = useState('');
  const [cfound, setCfound] = useState<Customer[]>([]);
  const set = (p: Partial<Full>) => { setF((x) => ({ ...x, ...p })); setPrev(null); };
  useEffect(() => {
    api<typeof cats>('/categories').then(setCats).catch(() => {});
    api<typeof depts>('/departments').then(setDepts).catch(() => {});
    api<Group[]>('/customer-groups').then(setGroups).catch(() => {});
  }, []);
  useEffect(() => {
    if (q.trim().length < 2) return setFound([]);
    const t = setTimeout(() => api<Variant[]>(`/variants?q=${encodeURIComponent(q.trim())}`).then((l) => setFound(l.slice(0, 8))), 200);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    if (cq.trim().length < 2) return setCfound([]);
    const t = setTimeout(() => api<Customer[]>(`/customers?q=${encodeURIComponent(cq.trim())}`).then((l) => setCfound(l.slice(0, 6))), 200);
    return () => clearTimeout(t);
  }, [cq]);
  const addTarget = (t: Target) => { if (!f.targets.some((x) => x.kind === t.kind && x.ref_id === t.ref_id)) set({ targets: [...f.targets, t] }); };
  const body = () => ({ ...f, code: f.code_mode === 'shared' ? (f.code ?? '').toUpperCase() : null, audience_ids: f.audience === 'groups' || f.audience === 'customers' ? f.audience_ids : [] });
  const preview = async () => { setErr(''); try { setPrev(await api<Preview>('/offers/preview', body())); } catch (e) { setErr((e as Error).message); } };
  const save = async () => {
    setErr('');
    try { await api(f.id ? `/offers/${f.id}` : '/offers', body()); onClose(true); } catch (e) { setErr((e as Error).message); }
  };
  const isBill = f.kind === 'bill';
  const unit = f.kind === 'pct' || f.kind === 'bxgy' || (isBill && f.bill_pct) ? '%' : cur();
  const names = new Map(f.audience_names.map((a) => [a.ref_id, a.name]));
  return (
    <div className="backdrop"><div className="modal offer-form" role="dialog" aria-labelledby="of-title">
      <h2 id="of-title">{f.id ? `Edit ${start?.name}` : 'New offer'}</h2>
      <label className="stack">Offer name (shown on the receipt)<input autoFocus maxLength={80} value={f.name} placeholder="Eid sale: 20% off shoes" onChange={(e) => set({ name: e.target.value })} /></label>

      <section><h3>Discount</h3>
        <div className="seg" role="radiogroup" aria-label="Offer type">{KINDS.map(([k, l]) => (
          <button key={k} role="radio" aria-checked={f.kind === k} className={f.kind === k ? 'on' : ''} onClick={() => set({ kind: k, ...(k === 'bxgy' ? { value: 100 } : {}), ...(k === 'bill' ? { all_items: true } : {}) })}>{l}</button>))}</div>
        <div className="pair">
          {f.kind === 'bxgy' && <>
            <label className="stack">Buy<input className="num" inputMode="numeric" value={f.buy_qty} onChange={(e) => set({ buy_qty: Number(e.target.value) || 0 })} /></label>
            <label className="stack">Get<input className="num" inputMode="numeric" value={f.get_qty} onChange={(e) => set({ get_qty: Number(e.target.value) || 0 })} /></label>
          </>}
          <label className="stack">{f.kind === 'bxgy' ? 'Off the free pieces (100 = free)' : f.kind === 'price' ? 'Offer price each' : 'Discount'}
            <span className="num-unit"><input className="num" inputMode="decimal" value={f.value} onChange={(e) => set({ value: Number(e.target.value) || 0 })} /><span>{unit}</span></span></label>
          {isBill && <label className="stack">Discount as<select value={f.bill_pct ? 'pct' : 'tk'} onChange={(e) => set({ bill_pct: e.target.value === 'pct' })}><option value="tk">Amount</option><option value="pct">% of the bill</option></select></label>}
        </div>
        {isBill && <div className="pair">
          <label className="stack">Bill at least<span className="num-unit"><input className="num" inputMode="decimal" value={f.min_bill} onChange={(e) => set({ min_bill: Number(e.target.value) || 0 })} /><span>{cur()}</span></span></label>
          {f.bill_pct && <label className="stack">Most off (0 = no limit)<span className="num-unit"><input className="num" inputMode="decimal" value={f.max_off} onChange={(e) => set({ max_off: Number(e.target.value) || 0 })} /><span>{cur()}</span></span></label>}
        </div>}
      </section>

      {!isBill && <section><h3>Items</h3>
        <label className="row tight"><input type="checkbox" checked={f.all_items} onChange={(e) => set({ all_items: e.target.checked })} /> Every item in the shop</label>
        {!f.all_items && <>
          <div className="pair">
            <label className="stack">Department<select value="" onChange={(e) => { const d = depts.find((x) => x.id === Number(e.target.value)); if (d) addTarget({ kind: 'department', ref_id: d.id, name: d.name }); }}>
              <option value="">Add a department…</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
            <label className="stack">Category or brand<select value="" onChange={(e) => { const c = cats.find((x) => x.id === Number(e.target.value)); if (c) addTarget({ kind: 'category', ref_id: c.id, name: c.name }); }}>
              <option value="">Add a category…</option>{cats.map((c) => <option key={c.id} value={c.id}>{'  '.repeat(c.level)}{c.name}</option>)}</select></label>
          </div>
          <div className="dropdown-wrap">
            <input aria-label="Find a product" placeholder="Find a product by name, SKU or barcode" value={q} onChange={(e) => setQ(e.target.value)} />
            {found.length > 0 && <div className="dropdown">{found.map((v) => (
              <div key={v.id} className="option split">
                <span>{v.product_name} <span className="muted">{v.options}</span></span>
                <span className="row tight">
                  <button className="link" onClick={() => { addTarget({ kind: 'variant', ref_id: v.id, name: `${v.product_name} ${v.options}`.trim() }); setQ(''); }}>This one</button>
                  <button className="link" onClick={() => { addTarget({ kind: 'product', ref_id: v.product_id, name: `${v.product_name} (all sizes)` }); setQ(''); }}>All sizes</button>
                </span>
              </div>))}</div>}
          </div>
          <div>{f.targets.map((t) => <span key={t.kind + t.ref_id} className="chip static">{t.name} <button className="link" aria-label={`Remove ${t.name}`} onClick={() => set({ targets: f.targets.filter((x) => x !== t) })}>×</button></span>)}
            {!f.targets.length && <span className="muted">No items chosen yet</span>}</div>
        </>}
      </section>}

      <section><h3>Who gets it</h3>
        <div className="seg" role="radiogroup" aria-label="Who">{([['everyone', 'Everyone'], ['members', 'Known customers'], ['groups', 'Groups'], ['customers', 'Chosen customers']] as const).map(([k, l]) => (
          <button key={k} role="radio" aria-checked={f.audience === k} className={f.audience === k ? 'on' : ''} disabled={f.code_mode === 'personal' && k !== 'everyone'}
            onClick={() => set({ audience: k, audience_ids: [], audience_names: [] })}>{l}</button>))}</div>
        {f.audience === 'members' && <p className="muted">Only when the cashier picks the customer on the bill.</p>}
        {f.audience === 'groups' && <div>{groups.map((g) => (
          <button key={g.id} className={'chip' + (f.audience_ids.includes(g.id) ? ' on' : '')}
            onClick={() => set({ audience_ids: f.audience_ids.includes(g.id) ? f.audience_ids.filter((x) => x !== g.id) : [...f.audience_ids, g.id] })}>{g.name} · {g.members}</button>))}
          {!groups.length && <span className="muted">No groups yet. Make them under Offers → Customer groups</span>}</div>}
        {f.audience === 'customers' && <>
          <div className="dropdown-wrap">
            <input aria-label="Find a customer" placeholder="Customer phone or name" value={cq} onChange={(e) => setCq(e.target.value)} />
            {cfound.length > 0 && <div className="dropdown">{cfound.map((c) => (
              <button key={c.id} className="option" onClick={() => { if (!f.audience_ids.includes(c.id)) set({ audience_ids: [...f.audience_ids, c.id], audience_names: [...f.audience_names, { ref_id: c.id, name: `${c.name} · ${c.phone}` }] }); setCq(''); }}>
                <span>{c.name} <span className="muted">{c.phone}</span></span></button>))}</div>}
          </div>
          <div>{f.audience_ids.map((id) => <span key={id} className="chip static">{names.get(id) ?? `#${id}`} <button className="link" aria-label="Remove" onClick={() => set({ audience_ids: f.audience_ids.filter((x) => x !== id) })}>×</button></span>)}</div>
        </>}
      </section>

      <section><h3>When</h3>
        <div className="pair">
          <label className="stack">From<input type="date" value={f.starts_on} onChange={(e) => set({ starts_on: e.target.value })} /></label>
          <label className="stack">Until (last day)<input type="date" value={f.ends_on} onChange={(e) => set({ ends_on: e.target.value })} /></label>
        </div>
        <div className="row tight"><span className="muted">Days</span>{DAYS.map((d, i) => {
          const on = !f.days || f.days.includes(i);
          return <button key={d} className={'chip' + (on ? ' on' : '')} aria-pressed={on} onClick={() => {
            const cur = f.days ?? [0, 1, 2, 3, 4, 5, 6];
            const next = on ? cur.filter((x) => x !== i) : [...cur, i].sort();
            set({ days: next.length === 7 || next.length === 0 ? null : next });
          }}>{d}</button>;
        })}</div>
        <div className="pair">
          <label className="stack">From time (optional)<input type="time" value={f.time_from ?? ''} onChange={(e) => set({ time_from: e.target.value || null })} /></label>
          <label className="stack">To time<input type="time" value={f.time_to ?? ''} onChange={(e) => set({ time_to: e.target.value || null })} /></label>
        </div>
      </section>

      <section><h3>Promo code</h3>
        <div className="seg" role="radiogroup" aria-label="Promo code">{([['none', 'No code'], ['shared', 'One code for all'], ['personal', 'A code per customer']] as const).map(([k, l]) => (
          <button key={k} role="radio" aria-checked={f.code_mode === k} className={f.code_mode === k ? 'on' : ''}
            onClick={() => set({ code_mode: k, ...(k === 'personal' ? { audience: 'everyone', audience_ids: [] } : {}), ...(k !== 'none' && !['bill', 'pct', 'amount'].includes(f.kind) ? { kind: 'bill' as Kind, all_items: true } : {}) })}>{l}</button>))}</div>
        {f.code_mode === 'shared' && <div className="pair">
          <label className="stack">Code (letters and numbers)<input className="mono" maxLength={30} value={f.code ?? ''} placeholder="EID30" onChange={(e) => set({ code: e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '') })} /></label>
          <label className="stack">Uses per customer (0 = any)<input className="num" inputMode="numeric" value={f.per_customer} onChange={(e) => set({ per_customer: Number(e.target.value) || 0 })} /></label>
          <label className="stack">Total uses (0 = any)<input className="num" inputMode="numeric" value={f.uses_limit} onChange={(e) => set({ uses_limit: Number(e.target.value) || 0 })} /></label>
        </div>}
        {f.code_mode === 'personal' && <p className="muted">After saving, use Send codes to make one code for each chosen customer and send it on WhatsApp. Each code works once, for that customer.</p>}
        {f.code_mode !== 'none' && <label className="row tight"><input type="checkbox" checked={f.combine} onChange={(e) => set({ combine: e.target.checked })} /> Works on top of other offers (otherwise the customer gets whichever saves more)</label>}
      </section>

      {!isBill && <section><h3>Limits</h3>
        <div className="pair">
          <label className="stack">Pieces per bill (0 = any)<input className="num" inputMode="numeric" value={f.per_bill} onChange={(e) => set({ per_bill: Number(e.target.value) || 0 })} /></label>
          <label className="stack">Pieces in total (0 = any)<input className="num" inputMode="numeric" value={f.stock_limit} onChange={(e) => set({ stock_limit: Number(e.target.value) || 0 })} /></label>
        </div>
      </section>}

      {prev && <section><h3>Offer prices</h3>
        {prev.below_cost > 0 && <div className="err">{prev.below_cost} items sell below cost with this offer</div>}
        {prev.below_margin > 0 && <div className="warn-line">{prev.below_margin} items earn less than the {prev.min_margin_pct}% minimum profit</div>}
        <div className="preview-scroll"><table>
          <thead><tr><th>Item</th><th className="r">Price</th><th className="r">Offer</th><th className="r">Cost</th><th className="r">Profit</th></tr></thead>
          <tbody>{prev.items.slice(0, 60).map((i) => (
            <tr key={i.id} className={i.below_cost ? 'bad-row' : ''}><td>{i.name} <span className="muted">{i.options}</span></td><td className="r">{tk(i.price)}</td><td className="r">{tk(i.offer)}</td>
              <td className="r">{tk(i.cost)}</td><td className={'r' + (i.below_cost ? ' bad-text' : i.below_margin ? ' warn-text' : '')}>{i.margin}%</td></tr>))}</tbody>
        </table></div>
        {prev.items.length > 60 && <p className="muted">and {prev.items.length - 60} more</p>}
      </section>}

      {err && <div className="err">{err}</div>}
      <div className="row end">
        <button onClick={() => onClose(false)}>Cancel</button>
        {!isBill && <button onClick={preview}>Check prices</button>}
        <button className="primary" disabled={!f.name.trim()} onClick={save}>{f.id ? 'Save' : 'Start offer'}</button>
      </div>
    </div></div>
  );
}

// Personal codes: pick customers (one by one or a whole group), make codes, then send each on WhatsApp in turn.
function SendCodes({ offer, onClose }: { offer: Row; onClose: () => void }) {
  type Sent = { customer_id: number; name: string; phone: string; code: string; expires_on: string; message: string };
  const [picked, setPicked] = useState<Customer[]>([]);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Customer[]>([]);
  const [days, setDays] = useState(30);
  const [made, setMade] = useState<Sent[] | null>(null);
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [err, setErr] = useState('');
  useEffect(() => {
    if (q.trim().length < 2) return setFound([]);
    const t = setTimeout(() => api<Customer[]>(`/customers?q=${encodeURIComponent(q.trim())}`).then((l) => setFound(l.filter((c) => c.is_active).slice(0, 6))), 200);
    return () => clearTimeout(t);
  }, [q]);
  const make = async () => {
    setErr('');
    try { setMade(await api<Sent[]>(`/offers/${offer.id}/codes`, { customer_ids: picked.map((c) => c.id), days })); } catch (e) { setErr((e as Error).message); }
  };
  const wa = (s: Sent) => `https://wa.me/${s.phone.replace(/\D/g, '').replace(/^0/, '880')}?text=${encodeURIComponent(s.message)}`;
  const send = (s: Sent) => { window.open(wa(s), '_blank'); setOpened((o) => new Set(o).add(s.code)); };
  const next = made?.find((s) => !opened.has(s.code));
  return (
    <div className="backdrop"><div className="modal" style={{ maxWidth: 620 }} role="dialog" aria-labelledby="sc-title">
      <h2 id="sc-title">Send codes · {offer.name}</h2>
      {!made ? <>
        <div className="dropdown-wrap">
          <input autoFocus aria-label="Add a customer" placeholder="Add a customer by phone or name" value={q} onChange={(e) => setQ(e.target.value)} />
          {found.length > 0 && <div className="dropdown">{found.map((c) => (
            <button key={c.id} className="option" onClick={() => { if (!picked.some((p) => p.id === c.id)) setPicked([...picked, c]); setQ(''); }}>
              <span>{c.name} <span className="muted">{c.phone}</span></span></button>))}</div>}
        </div>
        <div>{picked.map((c) => <span key={c.id} className="chip static">{c.name} <button className="link" aria-label={`Remove ${c.name}`} onClick={() => setPicked(picked.filter((x) => x !== c))}>×</button></span>)}
          {!picked.length && <span className="muted">No customers chosen</span>}</div>
        <label className="stack" style={{ maxWidth: 220 }}>Code works for<span className="num-unit"><input className="num" inputMode="numeric" value={days} onChange={(e) => setDays(Number(e.target.value) || 1)} /><span>days</span></span></label>
        {err && <div className="err">{err}</div>}
        <div className="row end"><button onClick={onClose}>Cancel</button><button className="primary" disabled={!picked.length} onClick={make}>Make {picked.length || ''} codes</button></div>
      </> : <>
        <table><thead><tr><th>Customer</th><th>Code</th><th>Until</th><th /></tr></thead>
          <tbody>{made.map((s) => (
            <tr key={s.code}><td>{s.name}<div className="muted">{s.phone}</div></td><td className="mono">{s.code}</td><td>{day(s.expires_on)}</td>
              <td className="r"><button onClick={() => send(s)}>{opened.has(s.code) ? 'Sent' : 'WhatsApp'}</button></td></tr>))}</tbody></table>
        <p className="muted">Each button opens WhatsApp with the message written. Press send there, then come back for the next.</p>
        <div className="row end"><button onClick={onClose}>Done</button>{next && <button className="primary" onClick={() => send(next)}>Send next: {next.name}</button>}</div>
      </>}
    </div></div>
  );
}

function Groups() {
  const [list, setList] = useState<Group[] | null>(null);
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const load = () => api<Group[]>('/customer-groups').then(setList);
  useEffect(() => { load(); }, []);
  const add = async () => { setErr(''); try { await api('/customer-groups', { name }); setName(''); load(); } catch (e) { setErr((e as Error).message); } };
  const del = async (g: Group) => {
    if (!await ask(`Delete the group "${g.name}"? Its ${g.members} customers stay, only the group goes.`)) return;
    try { await api(`/customer-groups/${g.id}/delete`, {}); load(); } catch (e) { setErr((e as Error).message); }
  };
  if (!list) return null;
  return (
    <div className="card flush" style={{ maxWidth: 720 }}>
      <form className="spread pad" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <input aria-label="New group name" placeholder="New group, like Gold or Office staff" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="primary" disabled={name.trim().length < 2}>Add group</button>
      </form>
      {err && <div className="err pad">{err}</div>}
      <table><thead><tr><th>Group</th><th className="r">Customers</th><th /></tr></thead>
        <tbody>{list.map((g) => <tr key={g.id}><td>{g.name}</td><td className="r">{g.members}</td><td className="r"><button onClick={() => del(g)}>Delete</button></td></tr>)}</tbody></table>
      {!list.length && <div className="empty">No groups yet. Put special customers in a group, then make an offer just for them</div>}
      <p className="muted pad">Add a customer to groups from their profile: Customers → open the customer → Special.</p>
    </div>
  );
}

// On a customer's profile: their groups and personal standing discount.
export function SpecialForm({ c, onClose }: { c: Customer; onClose: () => void }) {
  const [f, setF] = useState<{ group_ids: number[]; personal_pct: number; personal_depts: number[] | null; personal_cap: number; used_this_month: number } | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [depts, setDepts] = useState<{ id: number; name: string }[]>([]);
  const [err, setErr] = useState('');
  useEffect(() => {
    api<{ groups: { id: number }[]; personal_pct: number; personal_depts: number[] | null; personal_cap: number; used_this_month: number }>(`/customers/${c.id}/special`)
      .then((s) => setF({ ...s, group_ids: s.groups.map((g) => g.id) }));
    api<Group[]>('/customer-groups').then(setGroups);
    api<typeof depts>('/departments').then(setDepts);
  }, [c.id]);
  if (!f) return null;
  const save = async () => { setErr(''); try { await api(`/customers/${c.id}/special`, f); onClose(); } catch (e) { setErr((e as Error).message); } };
  const toggle = (arr: number[], id: number) => arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id];
  return (
    <div className="backdrop"><div className="modal" style={{ maxWidth: 520 }} role="dialog" aria-labelledby="sp-title">
      <h2 id="sp-title">Special customer · {c.name}</h2>
      <h3>Groups</h3>
      <div>{groups.map((g) => <button key={g.id} className={'chip' + (f.group_ids.includes(g.id) ? ' on' : '')} aria-pressed={f.group_ids.includes(g.id)}
        onClick={() => setF({ ...f, group_ids: toggle(f.group_ids, g.id) })}>{g.name}</button>)}
        {!groups.length && <span className="muted">No groups yet. Make them under Sales → Offers → Customer groups</span>}</div>
      <h3>Personal discount</h3>
      <div className="pair">
        <label className="stack">Discount on every bill<span className="num-unit"><input className="num" inputMode="decimal" value={f.personal_pct} onChange={(e) => setF({ ...f, personal_pct: Number(e.target.value) || 0 })} /><span>%</span></span></label>
        <label className="stack">Most per month (0 = no limit)<span className="num-unit"><input className="num" inputMode="decimal" value={f.personal_cap} onChange={(e) => setF({ ...f, personal_cap: Number(e.target.value) || 0 })} /><span>{cur()}</span></span></label>
      </div>
      <div className="row tight"><span className="muted">Only in</span>
        {depts.map((d) => { const on = !!f.personal_depts?.includes(d.id); return <button key={d.id} className={'chip' + (on ? ' on' : '')} aria-pressed={on}
          onClick={() => { const n = toggle(f.personal_depts ?? [], d.id); setF({ ...f, personal_depts: n.length ? n : null }); }}>{d.name}</button>; })}
        {!f.personal_depts && <span className="muted">all departments</span>}</div>
      <p className="muted">Used this month: {tk(f.used_this_month)}. When an offer also applies, the customer gets whichever saves more.</p>
      {err && <div className="err">{err}</div>}
      <div className="row end"><button onClick={onClose}>Cancel</button><button className="primary" onClick={save}>Save</button></div>
    </div></div>
  );
}

// Reports → Offers: what each offer gave and what it brought in.
export function OfferReport() {
  const [from, setFrom] = useState(iso(new Date(Date.now() - 29 * 86400000)));
  const [to, setTo] = useState(iso(new Date()));
  type Rep = { total_discount: number; offers: { offer_id: number | null; label: string; kind: string; bills: number; pieces: number; customers: number; codes_used: number; discount: number; sales: number; profit: number }[];
    customers: { id: number; name: string; phone: string; discount: number; bills: number }[] };
  const [r, setR] = useState<Rep | null>(null);
  useEffect(() => { api<Rep>(`/reports/offers?from=${from}&to=${to}`).then(setR); }, [from, to]);
  return (
    <>
      <div className="spread page-head"><div><h1>Offers report</h1><div className="muted">Discount given and what those bills earned</div></div>
        <div className="row tight"><input type="date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} /><input type="date" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} /></div></div>
      {r && <>
        <div className="grid4" style={{ gridTemplateColumns: 'repeat(3, 1fr)', marginBottom: 16 }}>
          <div className="card stat"><div className="label">Discount from offers</div><div className="value">{tk(r.total_discount)}</div><div className="muted">{day(from)} – {day(to)}</div></div>
          <div className="card stat"><div className="label">Bills with an offer</div><div className="value">{r.offers.reduce((t, o) => t + o.bills, 0)}</div><div className="muted">a bill with two offers counts twice</div></div>
          <div className="card stat"><div className="label">Codes used</div><div className="value">{r.offers.reduce((t, o) => t + o.codes_used, 0)}</div><div className="muted">promo codes redeemed</div></div>
        </div>
        <div className="card flush">
          <table><thead><tr><th>Offer</th><th className="r">Bills</th><th className="r">Pieces</th><th className="r">Customers</th><th className="r">Sold (after offer)</th><th className="r">Discount</th><th className="r">Profit</th></tr></thead>
            <tbody>{r.offers.map((o) => (
              <tr key={String(o.offer_id)}><td>{o.label}</td><td className="r">{o.bills}</td><td className="r">{o.kind === 'bill' ? '' : o.pieces}</td><td className="r">{o.customers}</td>
                <td className="r">{tk(o.sales)}</td><td className="r">{tk(o.discount)}</td><td className={'r' + (o.profit < 0 ? ' bad-text' : '')}>{tk(o.profit)}</td></tr>))}</tbody></table>
          {!r.offers.length && <div className="empty">No offer was used in these dates</div>}
        </div>
        {r.customers.length > 0 && <div className="card flush" style={{ marginTop: 16 }}>
          <h2 className="pad" style={{ margin: 0 }}>Customers who saved most</h2>
          <table><thead><tr><th>Customer</th><th className="r">Bills</th><th className="r">Saved</th></tr></thead>
            <tbody>{r.customers.slice(0, 15).map((c) => <tr key={c.id}><td>{c.name} <span className="muted">{c.phone}</span></td><td className="r">{c.bills}</td><td className="r">{tk(c.discount)}</td></tr>)}</tbody></table>
        </div>}
      </>}
    </>
  );
}
