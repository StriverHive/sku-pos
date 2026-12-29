// Setup → Payment methods: the buttons at the till (Cash, bKash, Nagad, each card machine, bank transfer) and the
// account each one pays into. Cash always lands in the counter's own drawer.
import { useEffect, useState } from 'react';
import { api, type Account, type PayMethod } from '../../app/api';
import { ask } from '../../components/Dialog';

const KIND = { cash: 'Cash', mobile: 'Mobile money', card: 'Card', bank: 'Bank transfer' } as const;
const REF = { off: 'Not asked', optional: 'Optional', required: 'Required' } as const;
type Form = Partial<PayMethod>;

export function PaymentMethods() {
  const [list, setList] = useState<PayMethod[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [err, setErr] = useState('');
  const load = () => api<PayMethod[]>('/payment-methods?all=1').then(setList);
  useEffect(() => { load(); api<Account[]>('/accounts?kind=money').then((a) => setAccounts(a.filter((x) => x.money_type !== 'cash'))); }, []);
  const name = (id: number | null) => accounts.find((a) => a.id === id)?.name ?? '';
  const save = async () => {
    try { setErr(''); await api('/payment-methods', form); setForm(null); load(); } catch (e) { setErr((e as Error).message); }
  };
  const [newAcc, setNewAcc] = useState<string | null>(null);
  // Delete only a method never used; a used one is switched off so old bills stay right.
  const [use, setUse] = useState<{ can_delete: boolean; used: string } | null>(null);
  useEffect(() => { setUse(null); setNewAcc(null); if (form?.id && form.kind !== 'cash') api<{ can_delete: boolean; used: string }>(`/payment-methods/${form.id}/usage`).then(setUse).catch(() => {}); }, [form?.id]);
  const remove = async () => {
    if (!(await ask(`Delete ${form!.name}? Its till button goes away. This cannot be undone.`, { ok: 'Delete', danger: true }))) return;
    try { setErr(''); await api(`/payment-methods/${form!.id}/delete`, {}); setForm(null); load(); } catch (e) { setErr((e as Error).message); }
  };
  const addAcc = async () => {
    try { setErr(''); const a = await api<Account>('/accounts', { name: newAcc, kind: form!.kind });
      setAccounts((l) => [...l, a]); set({ account_id: a.id }); setNewAcc(null); } catch (e) { setErr((e as Error).message); }
  };
  const set = (p: Form) => setForm((f) => ({ ...f, ...p }));
  return (
    <>
      <div className="spread page-head"><h1>Payment methods</h1>
        <button className="primary" onClick={() => setForm({ kind: 'mobile', ref_rule: 'optional', is_active: true, position: list.length })}>Add method</button></div>
      <p className="muted">The buttons at the till. Each method pays into its own account, so bKash, Nagad and each card machine add up on their own. A bill can be split across several.</p>
      <div className="card">
        <table className="ledger pl">
          <thead><tr><th>Method</th><th>Kind</th><th>Pays into</th><th>Reference</th><th /></tr></thead>
          <tbody>{list.map((m) => (
            <tr key={m.id} className={m.is_active ? '' : 'muted'}>
              <td><b>{m.name}</b>{!m.is_active && ' (off)'}</td>
              <td>{KIND[m.kind]}</td>
              <td>{m.kind === 'cash' ? "This counter's cash drawer" : name(m.account_id)}</td>
              <td>{m.kind === 'cash' ? '' : REF[m.ref_rule]}</td>
              <td className="r"><button className="link" onClick={() => setForm(m)}>Edit</button></td>
            </tr>))}</tbody>
        </table>
      </div>
      {form && (
        <div className="backdrop" onClick={() => setForm(null)}>
          <div className="modal ask" role="dialog" aria-label={form.id ? 'Edit payment method' : 'Add payment method'} onClick={(e) => e.stopPropagation()}>
            <h2>{form.id ? 'Edit' : 'Add'} payment method</h2>
            <label className="stack">Name<input autoFocus value={form.name ?? ''} maxLength={40} placeholder="e.g. Nagad, City Bank card" onChange={(e) => set({ name: e.target.value })} /></label>
            {form.kind !== 'cash' && <>
              <label className="stack">Kind<select value={form.kind} disabled={!!form.id} onChange={(e) => set({ kind: e.target.value as PayMethod['kind'], account_id: null })}>
                {(['mobile', 'card', 'bank'] as const).map((k) => <option key={k} value={k}>{KIND[k]}</option>)}</select></label>
              <label className="stack">Pays into<select value={newAcc !== null ? 'new' : form.account_id ?? ''} onChange={(e) => { if (e.target.value === 'new') setNewAcc(form.name ?? ''); else { setNewAcc(null); set({ account_id: Number(e.target.value) || null }); } }}>
                <option value="">Choose the account…</option>
                {accounts.filter((a) => a.is_active !== false).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                <option value="new">+ New account…</option></select></label>
              {newAcc !== null && <div className="row tight"><input autoFocus value={newAcc} placeholder="Account name, e.g. bKash merchant" onChange={(e) => setNewAcc(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addAcc(); }} />
                <button disabled={!newAcc.trim()} onClick={addAcc}>Add account</button></div>}
              <label className="stack">Reference at the till<select value={form.ref_rule} onChange={(e) => set({ ref_rule: e.target.value as PayMethod['ref_rule'] })}>
                {(['off', 'optional', 'required'] as const).map((r) => <option key={r} value={r}>{REF[r]} (transaction ID or slip no.)</option>)}</select></label>
              <label className="row tight"><input type="checkbox" checked={form.is_active !== false} onChange={(e) => set({ is_active: e.target.checked })} /> Shown at the till</label>
            </>}
            {err && <div className="err">{err}</div>}
            <div className="row tight" style={{ justifyContent: 'flex-end' }}>
              {form.id && form.kind !== 'cash' && use && (
                <span style={{ marginRight: 'auto' }} data-tip={use.can_delete ? `${form.name} was never used, so it can be deleted` : `Used on ${use.used}. Untick Shown at the till to switch it off`}>
                  <button className="danger-btn" disabled={!use.can_delete} onClick={remove}>Delete</button></span>)}
              <button onClick={() => setForm(null)}>Cancel</button>
              <button className="primary" disabled={!form.name?.trim() || (form.kind !== 'cash' && !form.account_id)} onClick={save}>Save</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
