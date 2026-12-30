// "Where does it go?" on the receiving screens (Setup → Features → Split deliveries to branches).
// The receiving store keeps what is left; every other store's share leaves as a transfer the branch confirms.
// Numbers are kept in base units (pieces, grams); typed in packs unless cartons may be split.
import { useEffect, useMemo, useState } from 'react';
import { api } from '../../app/api';
import { Row as SetRow, Segmented } from '../setup/Rules';

export type SplitRules = { method: 'need' | 'share' | 'keep'; shares: Record<string, number>; cartons: 'never' | 'piece'; confirm: boolean };
type Store = { id: number; name: string; branch: string | null };
type Info = { on: boolean; stores: Store[]; rules: SplitRules; items: Record<number, Record<number, { stock: number; need: number; coming: number }>> };
export type SplitItem = { variant_id: number; name: string; base: number; pack: number; unit: string; base_unit: string };
export type SplitState = Record<number, Record<number, number>>;   // variant → store → base units
export const splitPayload = (s: SplitState) => Object.entries(s).flatMap(([v, w]) =>
  Object.entries(w).filter(([, q]) => q > 0).map(([wid, q]) => ({ variant_id: Number(v), warehouse_id: Number(wid), quantity: q })));

/** Shares out `total` among the other stores. Need: each gets its need, or the same share of it when there isn't enough
 *  (the receiving store's own need counts too, when it is a shop). Pure. */
export function suggestSplit(total: number, step: number, others: { id: number; need: number; pct: number }[], method: SplitRules['method'], ownNeed = 0) {
  const down = (n: number) => Math.max(0, Math.floor(n / step) * step);
  const out: Record<number, number> = {};
  if (method === 'keep') return out;
  if (method === 'share') { for (const o of others) out[o.id] = down(total * o.pct / 100); return out; }
  const need = others.reduce((s, o) => s + o.need, 0);
  if (!need) return out;
  const k = Math.min(1, total / (need + ownNeed));
  let left = total;
  for (const o of [...others].sort((a, b) => b.need - a.need)) {
    // Round each need up to whole packs while there is enough; scale down when there isn't.
    const q = Math.min(down(left), k < 1 ? down(o.need * k) : Math.ceil(o.need / step) * step);
    out[o.id] = q; left -= q;
  }
  return out;
}

/** Combines the delivery's lines per item (an item can come in cartons and pieces at once). */
export const splitItems = (lines: SplitItem[]) => {
  const m = new Map<number, SplitItem>();
  for (const l of lines) {
    if (l.base <= 0) continue;
    const x = m.get(l.variant_id);
    m.set(l.variant_id, x ? { ...x, base: x.base + l.base, pack: Math.max(x.pack, l.pack), unit: x.pack >= l.pack ? x.unit : l.unit } : l);
  }
  return [...m.values()];
};

export function SplitTable({ from, items, value, onChange }: { from: number; items: SplitItem[]; value: SplitState; onChange: (s: SplitState) => void }) {
  const ids = items.map((i) => i.variant_id).sort().join(',');
  const [d, setD] = useState<Info | null>(null);
  useEffect(() => { if (ids) api<Info>(`/receive-split?variant_ids=${ids}`).then(setD).catch(() => setD(null)); }, [ids]);
  const others = useMemo(() => d?.stores.filter((w) => w.id !== from) ?? [], [d, from]);
  const step = (i: SplitItem) => d?.rules.cartons === 'piece' ? 1 : i.pack;
  const fill = (method: SplitRules['method']) => {
    if (!d) return;
    onChange(Object.fromEntries(items.map((i) => [i.variant_id, suggestSplit(i.base, step(i), others.map((w) => ({
      id: w.id, need: d.items[i.variant_id]?.[w.id]?.need ?? 0, pct: d.rules.shares[String(w.id)] ?? 0 })), method, d.items[i.variant_id]?.[from]?.need ?? 0)])));
  };
  // When the numbers are known, and whenever what arrived changes: fill the Setup way.
  const key = `${items.map((i) => `${i.variant_id}:${i.base}`).join(',')}|${from}|${d ? 1 : 0}`;   // refill when what arrived changes
  const [filled, setFilled] = useState('');
  useEffect(() => { if (d?.on && others.length && filled !== key) { setFilled(key); fill(d.rules.method); } }); // eslint-disable-line react-hooks/exhaustive-deps
  if (!d?.on || !others.length || !items.length) return null;
  const set = (v: number, w: number, q: number) => onChange({ ...value, [v]: { ...value[v], [w]: q } });
  const fromName = d.stores.find((w) => w.id === from)?.name ?? 'Here';
  return (
    <div className="card flush" style={{ marginTop: 16 }} role="region" aria-label="Where does it go">
      <div className="spread" style={{ padding: '12px 16px' }}>
        <span><b>Where does it go?</b> <span className="muted">· {fromName} keeps what is left; each other store's share leaves as a transfer{d.rules.confirm ? ' that the branch confirms' : ''}</span></span>
        <span className="row tight">
          <button onClick={() => fill('need')} data-tip="Each store gets what What to buy says it needs">Fill by need</button>
          <button onClick={() => fill('share')} data-tip="The fixed shares in Setup → Features">Fill by share</button>
          <button onClick={() => fill('keep')}>Keep all here</button>
        </span>
      </div>
      <table>
        <thead><tr><th>Item</th><th className="r">Arrived</th><th className="r">{fromName}</th>{others.map((w) => <th key={w.id}>{w.name}</th>)}</tr></thead>
        <tbody>{items.map((i) => {
          const s = step(i), per = s > 1 ? i.unit : i.base_unit;
          const row = value[i.variant_id] ?? {};
          const out = others.reduce((t, w) => t + (row[w.id] ?? 0), 0), left = i.base - out;
          const show = (n: number) => `${n / s} ${per}`;
          return <tr key={i.variant_id}>
            <td>{i.name}{i.pack > 1 && <div className="muted">{i.unit} of {i.pack}</div>}</td>
            <td className="r">{show(i.base)}</td>
            <td className={'r' + (left < 0 ? ' bad-text' : '')}><b>{show(left)}</b>{left < 0 && <div>more than arrived</div>}</td>
            {others.map((w) => {
              const x = d.items[i.variant_id]?.[w.id], q = row[w.id] ?? 0;
              return <td key={w.id}>
                <input className="num" inputMode="numeric" aria-label={`${i.name} to ${w.name}`} value={q ? String(q / s) : ''} placeholder="0"
                  onChange={(e) => set(i.variant_id, w.id, (Number(e.target.value.replace(/\D/g, '')) || 0) * s)} />
                {x && <div className="muted" style={{ fontSize: 12 }}>stock {x.stock} → {x.stock + q} {i.base_unit}{x.need > 0 ? ` · needs ${x.need}` : ' · enough'}{x.coming > 0 ? ` · ${x.coming} coming` : ''}</div>}
              </td>;
            })}
          </tr>;
        })}</tbody>
      </table>
    </div>
  );
}

/** True when some store gets more than arrived. */
export const splitTooMuch = (items: SplitItem[], s: SplitState) =>
  items.some((i) => Object.values(s[i.variant_id] ?? {}).reduce((t, q) => t + q, 0) > i.base);

// ---------- Setup → Features → Split deliveries to branches ----------
export function SplitCard({ r, set }: { r: SplitRules; set: (p: Partial<SplitRules>) => void }) {
  const [stores, setStores] = useState<Store[]>([]);
  useEffect(() => { api<Info>('/receive-split').then((x) => setStores(x.stores)).catch(() => {}); }, []);
  const total = stores.reduce((t, w) => t + (r.shares[String(w.id)] ?? 0), 0);
  return <>
    <SetRow label="Suggest the split" hint="Filled in on the receiving screen; any number can be changed" rec="By need">
      <Segmented label="Suggest the split" value={r.method} onChange={(v) => set({ method: v })} options={[['need', 'By need'], ['share', 'Fixed share'], ['keep', 'Keep all here']]}
        tips={{ need: 'What to buy\'s numbers for each store', share: 'The shares below', keep: 'Nothing is shared out unless typed' }} />
    </SetRow>
    {r.method === 'share' && <SetRow label="Fixed shares" hint={`Each store's part of a delivery. Now ${total}%`}>
      <span className="row">{stores.map((w) => <label key={w.id} className="row tight">{w.name}
        <input className="num" aria-label={`${w.name} share`} defaultValue={r.shares[String(w.id)] ?? ''} placeholder="0"
          onBlur={(e) => set({ shares: { ...r.shares, [String(w.id)]: Math.min(100, Number(e.target.value.replace(/\D/g, '')) || 0) } })} />%</label>)}</span>
    </SetRow>}
    <SetRow label="Split cartons" hint="Open a carton to send a few pieces, for items also sold by the piece" rec="Never">
      <Segmented label="Split cartons" value={r.cartons} onChange={(v) => set({ cartons: v })} options={[['never', 'Never'], ['piece', 'When sold by the piece']]} />
    </SetRow>
    <SetRow label="Branches confirm arrival" hint="The branch counts what came, broken items too. Off: the share counts as received at once" rec="On">
      <Segmented label="Branches confirm arrival" value={r.confirm} onChange={(v) => set({ confirm: v })} options={[[true, 'On'], [false, 'Off']]} />
    </SetRow>
  </>;
}
