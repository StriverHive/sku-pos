// Setup → Automations: rules that run by themselves (now: re-order). Each says when, what it looks at and what it does.
// Sending orders to suppliers comes with email, WhatsApp and SMS; until then a rule only tells or makes drafts.
import { useEffect, useState } from 'react';
import { api, type Supplier } from '../../app/api';
import { ask } from '../../components/Dialog';
import { Segmented } from './Rules';

type When = 'daily' | 'order_days' | 'running_out';
type Filter = { supplier_ids?: number[]; warehouse_id?: number | null; only_urgent?: boolean };
type Run = { id: number; automation_id: number; started_at: string; ok: boolean; dry: boolean; summary: string; run_by: string; name?: string;
  detail?: { items?: { name: string; qty: number; unit: string; status: string; supplier: string | null }[] } };
type Rule = { id: number; name: string; is_on: boolean; run_when: When; at_time: string; action: 'tell' | 'draft'; filter: Filter; fails: number; last: Run | null };
const WHEN: Record<When, string> = { daily: 'Every day', order_days: "On each supplier's order days", running_out: 'When items run out (checked every hour)' };
const when = (d: string) => new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

export function Automations() {
  const [d, setD] = useState<{ rules: Rule[]; runs: Run[] } | null>(null);
  const [sups, setSups] = useState<Supplier[]>([]);
  const [stores, setStores] = useState<{ id: number; name: string }[]>([]);
  const [err, setErr] = useState('');
  const load = () => api<{ rules: Rule[]; runs: Run[] }>('/automations').then(setD).catch((e) => setErr(e.message));
  useEffect(() => {
    load();
    api<Supplier[]>('/suppliers').then(setSups).catch(() => {});
    api<{ warehouses: { id: number; name: string }[] }>('/reorder').then((x) => setStores(x.warehouses)).catch(() => {});
  }, []);
  if (!d) return err ? <><h1>Automations</h1><div className="err">{err}</div></> : null;
  const add = () => api('/automations', { name: 'New rule', is_on: false, run_when: 'daily', at_time: '07:00', action: 'tell', filter: {} }).then(load).catch((e) => setErr(e.message));
  return (
    <>
      <div className="spread page-head"><h1>Automations</h1><button onClick={add}>Add a rule</button></div>
      <p className="muted">Jobs the system does by itself while it is running. Re-order rules use the numbers in Buying → What to buy. Orders are only made as drafts for you to check; sending to suppliers comes with email, WhatsApp and SMS.</p>
      {err && <div className="err" role="alert">{err}</div>}
      {d.rules.map((r) => <RuleCard key={r.id} r={r} sups={sups} stores={stores} reload={load} />)}
      <h2>Record</h2>
      <div className="card flush"><table>
        <thead><tr><th>When</th><th>Rule</th><th>Result</th><th>By</th></tr></thead>
        <tbody>{d.runs.map((x) => <tr key={x.id}><td>{when(x.started_at)}</td><td>{x.name}{x.dry && <span className="muted"> · try</span>}</td>
          <td className={x.ok ? '' : 'bad-text'}>{x.summary}</td><td>{x.run_by}</td></tr>)}</tbody>
      </table>{d.runs.length === 0 && <p className="muted" style={{ padding: 16 }}>No runs yet.</p>}</div>
    </>
  );
}

function RuleCard({ r, sups, stores, reload }: { r: Rule; sups: Supplier[]; stores: { id: number; name: string }[]; reload: () => void }) {
  const [f, setF] = useState(r);
  const [err, setErr] = useState('');
  const [out, setOut] = useState<Run | null>(null);
  const dirty = JSON.stringify(f) !== JSON.stringify(r);
  const set = (p: Partial<Rule>) => setF({ ...f, ...p, ...(p.run_when === 'running_out' ? { action: 'tell' as const } : {}) });
  const fl = (p: Partial<Filter>) => setF({ ...f, filter: { ...f.filter, ...p } });
  const body = { name: f.name, is_on: f.is_on, run_when: f.run_when, at_time: f.at_time.slice(0, 5), action: f.action, filter: f.filter };
  const save = () => api(`/automations/${r.id}`, body).then(reload).catch((e) => setErr(e.message));
  const go = async (how: 'try' | 'run') => {
    setErr(''); setOut(null);
    try {
      if (dirty) await api(`/automations/${r.id}`, body);
      setOut(await api<Run>(`/automations/${r.id}/${how}`, {}));
      reload();
    } catch (e) { setErr((e as Error).message); }
  };
  const remove = async () => { if (await ask(`Delete "${r.name}"? A rule that already ran is turned off instead, so its record stays.`)) api(`/automations/${r.id}/delete`, {}).then(reload).catch((e) => setErr(e.message)); };
  const picked = f.filter.supplier_ids ?? [];
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="spread">
        <input aria-label="Rule name" value={f.name} onChange={(e) => set({ name: e.target.value })} style={{ fontWeight: 500, width: 280 }} />
        <span className="row tight">{r.fails > 0 && <span className="badge out" data-tip="Turns itself off after 3 failures in a row">{r.fails} failed</span>}
          <Segmented label="On or off" value={f.is_on} onChange={(v) => set({ is_on: v })} options={[[true, 'On'], [false, 'Off']]} /></span>
      </div>
      <div className="row"><span style={{ width: 110 }}>When</span>
        <select aria-label="When" value={f.run_when} onChange={(e) => set({ run_when: e.target.value as When })}>
          {(Object.keys(WHEN) as When[]).map((k) => <option key={k} value={k}>{WHEN[k]}</option>)}</select>
        {f.run_when !== 'running_out' && <>at <input type="time" aria-label="Time" value={f.at_time.slice(0, 5)} onChange={(e) => set({ at_time: e.target.value })} /></>}
      </div>
      <div className="row"><span style={{ width: 110 }}>Then</span>
        <Segmented label="Action" value={f.action} onChange={(v) => set({ action: v })} options={[['tell', 'Tell me'], ['draft', 'Make draft orders']]}
          off={f.run_when === 'running_out' ? ['draft'] : []} tips={{ tell: 'A line in the record and the Dashboard', draft: 'One draft per supplier and store, at most once a day' }} />
        <span data-tip="Comes with email, WhatsApp and SMS"><button disabled>Send to supplier</button></span>
      </div>
      <div className="row"><span style={{ width: 110 }}>Looks at</span>
        <select aria-label="Store" value={f.filter.warehouse_id ?? 0} onChange={(e) => fl({ warehouse_id: Number(e.target.value) || null })}>
          <option value={0}>Every store</option>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        <select aria-label="Add a supplier" value={0} onChange={(e) => { const v = Number(e.target.value); if (v) fl({ supplier_ids: [...picked, v] }); }}>
          <option value={0}>{picked.length ? 'Add a supplier…' : 'Every supplier'}</option>
          {sups.filter((s) => !picked.includes(s.id)).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        {picked.map((p) => <span key={p} className="chip on">{sups.find((s) => s.id === p)?.name ?? p} <button className="link" aria-label="Remove supplier"
          onClick={() => fl({ supplier_ids: picked.filter((x) => x !== p) })}>×</button></span>)}
        <label className="row tight"><input type="checkbox" checked={!!f.filter.only_urgent} onChange={(e) => fl({ only_urgent: e.target.checked })} />Only items running out</label>
      </div>
      <div className="spread">
        <span className="muted">{r.last ? `Last ran ${when(r.last.started_at)}: ${r.last.summary}` : 'Not run yet'}</span>
        <span className="row tight">
          <button className="link" onClick={remove}>Delete</button>
          <button onClick={() => go('try')} data-tip="Shows what it would do now; changes nothing">Try it</button>
          <button onClick={() => go('run')}>Run now</button>
          <span data-tip={dirty ? undefined : 'No changes'}><button className="primary" disabled={!dirty} onClick={save}>Save</button></span>
        </span>
      </div>
      {err && <div className="err" role="alert">{err}</div>}
      {out && <div className={out.ok ? 'ok' : 'err'} role="status"><b>{out.dry ? 'Try: ' : ''}{out.summary}</b>
        {!!out.detail?.items?.length && <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{out.detail.items.slice(0, 30).map((i, k) => <li key={k}>{i.name}: {i.qty} {i.unit}{i.supplier ? ` · ${i.supplier}` : ''}{i.status === 'urgent' ? ' · running out' : ''}</li>)}
          {out.detail.items.length > 30 && <li>and {out.detail.items.length - 30} more</li>}</ul>}</div>}
    </div>
  );
}
