// Money → Between branches: what each branch owes or is owed for goods sent between them (when branches own their
// stock), and paying it off from one branch's cash or bank to the other's.
import { useEffect, useState } from 'react';
import { api, ApiError, day, tk } from '../../app/api';

type Bal = { id: number; name: string; code: string; balance: number };
type Entry = { id: number; entry_no: string; kind: 'settle' | 'revalue'; from_name: string | null; to_name: string | null; amount: number; note: string; prepared_by: string; created_at: string };
type Acc = { id: number; name: string; money_type: string | null; is_active: boolean; balance: number };

export function BranchMoney() {
  const [d, setD] = useState<{ branches: Bal[]; history: Entry[] } | null>(null);
  const [accs, setAccs] = useState<Acc[]>([]);
  const [f, setF] = useState({ from_branch: 0, to_branch: 0, from_account_id: 0, to_account_id: 0, amount: '', note: '' });
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const load = () => { api<typeof d>('/branch-balances').then(setD); api<Acc[]>('/accounts?kind=money').then((a) => setAccs(a.filter((x) => x.is_active))); };
  useEffect(load, []);
  if (!d) return null;
  const owes = d.branches.filter((b) => b.balance < 0), owed = d.branches.filter((b) => b.balance > 0);
  const pick = (b: Bal) => setF({ ...f, from_branch: b.id, to_branch: owed[0]?.id ?? 0, amount: String(Math.min(-b.balance, owed[0]?.balance ?? 0)) });
  const save = async () => {
    setMsg({});
    try { const e = await api<Entry>('/branch-settle', { ...f, amount: Number(f.amount) }); setMsg({ ok: `Saved ${e.entry_no}` }); setF({ ...f, amount: '', note: '' }); load(); }
    catch (e) { setMsg({ err: (e as ApiError).message }); }
  };
  const ready = f.from_branch && f.to_branch && f.from_account_id && f.to_account_id && Number(f.amount) > 0;
  return (
    <>
      <div className="page-head"><h1>Between branches</h1>
        <p className="muted">When each branch owns its stock (Setup → Foundation), goods sent from one branch to another are owed for. Pay it off here.</p></div>
      <div className="cols">
        <div className="card">
          <h2>Who owes whom</h2>
          {d.branches.every((b) => b.balance === 0) ? <div className="empty">Nothing is owed between branches</div> : (
            <table className="ledger pl"><tbody>{d.branches.map((b) => (
              <tr key={b.id}><td>{b.name} <span className="mono muted">{b.code}</span></td>
                <td className={'r ' + (b.balance < 0 ? 'bad-text' : '')}>{b.balance === 0 ? <span className="muted">Even</span> : b.balance < 0 ? `owes ${tk(-b.balance)}` : `is owed ${tk(b.balance)}`}</td>
                <td className="r">{b.balance < 0 && owed.length > 0 && <button className="link" onClick={() => pick(b)}>Pay</button>}</td></tr>))}</tbody></table>)}
          <h2 style={{ marginTop: 16 }}>History</h2>
          {d.history.length === 0 ? <div className="muted">None yet</div> : d.history.map((e) => (
            <div key={e.id} className="spread list-row"><span>{e.kind === 'settle' ? <>{e.from_name} paid {e.to_name}</> : 'Stock value moved to the branches that hold it'}
              <div className="muted mono">{e.entry_no} · {day(e.created_at)}{e.prepared_by && ` · ${e.prepared_by}`}{e.note && ` · ${e.note}`}</div></span>
              {e.kind === 'settle' && <b>{tk(Number(e.amount))}</b>}</div>))}
        </div>
        <div className="card">
          <h2>Pay between branches</h2>
          <div className="pair">
            <label className="stack">Branch paying<select value={f.from_branch} onChange={(e) => setF({ ...f, from_branch: Number(e.target.value) })}>
              <option value={0}>Choose…</option>{owes.map((b) => <option key={b.id} value={b.id}>{b.name} (owes {tk(-b.balance)})</option>)}</select></label>
            <label className="stack">Branch paid<select value={f.to_branch} onChange={(e) => setF({ ...f, to_branch: Number(e.target.value) })}>
              <option value={0}>Choose…</option>{owed.map((b) => <option key={b.id} value={b.id}>{b.name} (owed {tk(b.balance)})</option>)}</select></label>
          </div>
          <div className="pair">
            <label className="stack">Paid from<select value={f.from_account_id} onChange={(e) => setF({ ...f, from_account_id: Number(e.target.value) })}>
              <option value={0}>Choose…</option>{accs.map((a) => <option key={a.id} value={a.id}>{a.name} ({tk(Number(a.balance))})</option>)}</select></label>
            <label className="stack">Paid into<select value={f.to_account_id} onChange={(e) => setF({ ...f, to_account_id: Number(e.target.value) })}>
              <option value={0}>Choose…</option>{accs.filter((a) => a.id !== f.from_account_id).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          </div>
          <div className="pair">
            <label className="stack">Amount<input className="num" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
            <label className="stack">Note<input value={f.note} maxLength={200} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
          </div>
          {msg.ok && <div className="ok">{msg.ok}</div>}
          {msg.err && <div className="err" role="alert">{msg.err}</div>}
          <button className="primary big" disabled={!ready} onClick={save}>Pay {Number(f.amount) > 0 ? tk(Number(f.amount)) : ''}</button>
          {!ready && <div className="muted">Choose both branches, both accounts and the amount</div>}
        </div>
      </div>
    </>
  );
}
