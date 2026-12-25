// Setup → Foundation: the big choices about how the business runs (costing, stock ownership, bill numbers, branches),
// the manager PIN, and the history of every change. Locked choices need the PIN, who approved, and why.
import { useEffect, useState } from 'react';
import { api, ApiError, cur } from '../../app/api';
import { Row, Section, Segmented } from './Rules';

type Key = 'costing_method' | 'cost_scope' | 'stock_owner' | 'bill_numbers' | 'buying' | 'returns_at' | 'credit_scope' | 'points_scope' | 'price_scope';
type Hist = { setting: string; old_value: string | null; new_value: string | null; reason: string; changed_by: string; approved_by: string; created_at: string };
export type FoundationInfo = Record<Key, string> & {
  setup_done: boolean; has_pin: boolean; history: Hist[]; approve_adjust_over: number | null; approve_transfer_over: number | null;
  choices: Record<Key, { options: string[]; locked: boolean; ready: string[] }>;
};

// Plain words for each choice: label, hint, and the name of each option.
const TEXT: Record<Key, { label: string; hint: string; names: Record<string, string> }> = {
  costing_method: { label: 'How stock is valued', hint: 'Sets the cost used for profit and stock value. Average suits most shops.',
    names: { average: 'Average cost', fifo: 'FIFO', item: 'Each item' } },
  cost_scope: { label: 'Cost worked out for', hint: 'Whole company: a bottle costs the same in every branch and warehouse.',
    names: { company: 'Whole company', warehouse: 'Each warehouse' } },
  stock_owner: { label: 'Stock in shared warehouses belongs to', hint: 'The company: branches draw freely. Each branch: taking another branch\'s goods becomes a debt between them.',
    names: { company: 'The company', branch: 'Each branch' } },
  bill_numbers: { label: 'Bill numbers', hint: 'Per counter: INV-M1-2026-00042. Counters never wait for each other and can keep selling offline.',
    names: { till: 'Per counter', branch: 'Per branch', company: 'One series' } },
  buying: { label: 'Who buys from suppliers', hint: 'Each branch orders and pays for itself, or a head office buys for everyone.',
    names: { branch: 'Each branch', central: 'Head office', both: 'Both' } },
  returns_at: { label: 'Customers can return or exchange at', hint: 'The refund comes from the counter doing the return, and the goods go into its store.',
    names: { till: 'Same counter', branch: 'Same branch', any: 'Any branch' } },
  credit_scope: { label: 'Credit limit', hint: 'One limit for the whole company stops a customer borrowing again at another branch.',
    names: { company: 'Whole company', branch: 'Each branch' } },
  points_scope: { label: 'Loyalty points', hint: 'Earn at one branch, spend at any.', names: { company: 'Any branch', branch: 'Each branch' } },
  price_scope: { label: 'Selling prices', hint: 'The same price everywhere, or each branch sets its own.', names: { company: 'Same everywhere', branch: 'Each branch' } },
};
const REC: Partial<Record<Key, string>> = { costing_method: 'average', cost_scope: 'company', stock_owner: 'company', bill_numbers: 'till',
  returns_at: 'any', credit_scope: 'company', points_scope: 'company', price_scope: 'company' };
const GROUPS: { title: string; about: string; keys: Key[] }[] = [
  { title: 'Stock and cost', about: 'How stock is valued and who owns it. These change profit and stock value, so they are locked.', keys: ['costing_method', 'cost_scope', 'stock_owner'] },
  { title: 'Bill numbers', about: 'How bills are numbered. Locked, because tax offices expect one steady series.', keys: ['bill_numbers'] },
  { title: 'Branches and customers', about: 'How branches work together. These are used once you have more than one branch or counter.', keys: ['buying', 'returns_at', 'credit_scope', 'points_scope', 'price_scope'] },
];
const name = (k: string, v: string | null) => (v == null ? '—' : TEXT[k as Key]?.names[v] ?? v);

export function Foundation() {
  const [f, setF] = useState<FoundationInfo | null>(null);
  const [edit, setEdit] = useState<Partial<Record<Key, string>>>({});
  const [ok, setOk] = useState('');
  const load = () => api<FoundationInfo>('/foundation').then((x) => { setF(x); setEdit({}); });
  useEffect(() => { load(); }, []);
  if (!f) return null;
  const changed = (Object.keys(edit) as Key[]).filter((k) => edit[k] !== f[k]);
  const locked = changed.some((k) => f.choices[k].locked);
  const saved = (msg: string) => { setOk(msg); load(); };

  return (
    <div className="rules-page">
      <div className="page-head"><h1>Foundation</h1>
        <p className="muted">The big choices about how the business runs. Locked ones need the manager PIN, who approved, and why; every change is kept below.</p></div>
      {ok && <div className="ok">{ok}</div>}
      {GROUPS.map((g) => (
        <Section key={g.title} title={g.title} about={g.about}>
          {g.keys.map((k) => {
            const c = f.choices[k];
            const v = edit[k] ?? f[k];
            return (
              <Row key={k} label={TEXT[k].label + (c.locked ? ' (locked)' : '')} hint={TEXT[k].hint} rec={REC[k] && v !== REC[k] ? TEXT[k].names[REC[k]!] : undefined}>
                <Segmented label={TEXT[k].label} value={v} options={c.options.map((o) => [o, TEXT[k].names[o]] as const)}
                  off={c.options.filter((o) => !c.ready.includes(o))} onChange={(x) => setEdit((e) => ({ ...e, [k]: x }))} />
              </Row>
            );
          })}
        </Section>
      ))}
      {changed.length > 0 && <SaveBar locked={locked} changes={Object.fromEntries(changed.map((k) => [k, edit[k]]))} onCancel={() => setEdit({})}
        onSaved={() => saved('Saved. The change is in the history below.')} />}
      <Section title="Approvals" about="Big stock changes and transfers can need a manager's name and PIN. Changing these limits always needs the PIN.">
        <Limits f={f} onSaved={() => saved('Approval limits saved')} />
      </Section>
      <Section title="Manager PIN" about="Needed for locked changes and, later, for approvals like large discounts and write-offs.">
        <PinForm has={f.has_pin} onSaved={() => saved(f.has_pin ? 'PIN changed' : 'PIN set')} />
      </Section>
      <Section title="History" about="Every change to these choices: when, by whom, who approved, and why. It can't be edited or deleted.">
        {!f.history.length ? <p className="muted" style={{ margin: 0 }}>No changes yet.</p> : (
          <table>
            <thead><tr><th>When</th><th>Choice</th><th>Change</th><th>By</th><th>Approved</th><th>Why</th></tr></thead>
            <tbody>{f.history.map((h, i) => (
              <tr key={i}>
                <td>{new Date(h.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</td>
                <td>{h.setting === 'manager_pin' ? 'Manager PIN' : LIMITS.find((l) => l[0] === h.setting)?.[1] ?? TEXT[h.setting as Key]?.label ?? h.setting}</td>
                <td>{h.setting === 'manager_pin' ? (h.old_value ? 'Changed' : 'Set') : <>{name(h.setting, h.old_value)} → <b>{name(h.setting, h.new_value)}</b></>}</td>
                <td>{h.changed_by || '—'}</td><td>{h.approved_by || '—'}</td><td>{h.reason || '—'}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Section>
    </div>
  );
}

function SaveBar({ locked, changes, onCancel, onSaved }: { locked: boolean; changes: Record<string, string | undefined>; onCancel: () => void; onSaved: () => void }) {
  const [a, setA] = useState({ pin: '', approved_by: '', reason: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr('');
    try { await api('/foundation', { changes, ...a }); onSaved(); } catch (e) { setErr((e as ApiError).message); }
    setBusy(false);
  };
  return (
    <div className="card rules-foot">
      {locked && <>
        <p style={{ marginTop: 0 }}><b>A locked choice is changing.</b> It applies from today; past bills and costs stay as they were.</p>
        <div className="pair">
          <label className="stack">Approved by<input value={a.approved_by} onChange={(e) => setA({ ...a, approved_by: e.target.value })} placeholder="Owner's name" /></label>
          <label className="stack">Manager PIN<input type="password" inputMode="numeric" autoComplete="off" value={a.pin} onChange={(e) => setA({ ...a, pin: e.target.value })} /></label>
        </div>
        <label className="stack">Why<input value={a.reason} onChange={(e) => setA({ ...a, reason: e.target.value })} placeholder="For example: one bill series for the tax office" /></label>
      </>}
      {err && <div className="err" role="alert">{err}</div>}
      <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 0 }}>
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save changes'}</button>
      </div>
    </div>
  );
}

function PinForm({ has, onSaved }: { has: boolean; onSaved: () => void }) {
  const [p, setP] = useState({ old_pin: '', new_pin: '', again: '' });
  const [err, setErr] = useState('');
  const save = async () => {
    setErr('');
    if (p.new_pin !== p.again) return setErr('The two new PINs are different');
    try { await api('/foundation/pin', { old_pin: p.old_pin || undefined, new_pin: p.new_pin }); setP({ old_pin: '', new_pin: '', again: '' }); onSaved(); }
    catch (e) { setErr((e as ApiError).message); }
  };
  const field = (k: keyof typeof p, label: string) => (
    <label className="stack">{label}<input type="password" inputMode="numeric" autoComplete="off" maxLength={8} value={p[k]} onChange={(e) => setP({ ...p, [k]: e.target.value })} /></label>
  );
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>{has ? 'A PIN is set. Only someone who knows it can change it.' : 'No PIN yet. Choose 4 to 8 digits that only the owner or manager knows.'}</p>
      <div className="pair">{has && field('old_pin', 'Current PIN')}{field('new_pin', 'New PIN')}{field('again', 'New PIN again')}</div>
      {err && <div className="err" role="alert">{err}</div>}
      <button className="primary" disabled={!p.new_pin} onClick={save}>{has ? 'Change PIN' : 'Set PIN'}</button>
    </>
  );
}

const LIMITS = [['approve_adjust_over', 'Stock count, write-off or damage worth more than'], ['approve_transfer_over', 'Transfer between stores worth more than']] as const;
type Mode = 'never' | 'always' | 'above';
const modeOf = (n: number | null): Mode => (n === null ? 'never' : Number(n) === 0 ? 'always' : 'above');

function Limits({ f, onSaved }: { f: FoundationInfo; onSaved: () => void }) {
  const start = () => Object.fromEntries(LIMITS.map(([k]) => [k, { mode: modeOf(f[k]), amount: f[k] && Number(f[k]) > 0 ? String(Number(f[k])) : '5000' }]));
  const [v, setV] = useState<Record<string, { mode: Mode; amount: string }>>(start);
  const [a, setA] = useState({ pin: '', approved_by: '' });
  const [err, setErr] = useState('');
  const value = (k: string) => (v[k].mode === 'never' ? null : v[k].mode === 'always' ? 0 : Number(v[k].amount) || 0);
  const changed = LIMITS.some(([k]) => value(k) !== (f[k] === null ? null : Number(f[k])));
  const save = async () => {
    setErr('');
    try { await api('/foundation/limits', { ...Object.fromEntries(LIMITS.map(([k]) => [k, value(k)])), ...a }); setA({ pin: '', approved_by: '' }); onSaved(); }
    catch (e) { setErr((e as ApiError).message); }
  };
  return (
    <>
      {LIMITS.map(([k, label]) => (
        <Row key={k} label={label.replace(' worth more than', '')} hint={v[k].mode === 'above' ? `Asks when it is worth more than ${cur()} ${v[k].amount || 0}.` : v[k].mode === 'always' ? 'Always asks.' : 'Never asks.'}>
          <Segmented label={label} value={v[k].mode} options={[['never', 'Never'], ['above', 'Above'], ['always', 'Always']]} onChange={(m) => setV({ ...v, [k]: { ...v[k], mode: m } })} />
          {v[k].mode === 'above' && <input inputMode="decimal" aria-label={`${label} amount`} value={v[k].amount} style={{ width: 100, marginLeft: 8 }}
            onChange={(e) => setV({ ...v, [k]: { ...v[k], amount: e.target.value } })} />}
        </Row>
      ))}
      {changed && <>
        <div className="pair">
          <label className="stack">Approved by<input value={a.approved_by} onChange={(e) => setA({ ...a, approved_by: e.target.value })} placeholder="Owner's name" /></label>
          <label className="stack">Manager PIN<input type="password" inputMode="numeric" autoComplete="off" value={a.pin} onChange={(e) => setA({ ...a, pin: e.target.value })} /></label>
        </div>
        {err && <div className="err" role="alert">{err}</div>}
        <button className="primary" onClick={save}>Save limits</button>
      </>}
    </>
  );
}
