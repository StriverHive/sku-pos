// First-run questions for a new shop: a few plain answers set up counters, a godown, buying, returns and the
// manager PIN. A shop that is already selling never sees this. Everything can be changed later in Setup.
import { useEffect, useState } from 'react';
import { api, ApiError } from '../app/api';
import { Segmented } from '../pages/setup/Rules';

const Q = ({ n, q, hint, children }: { n: number; q: string; hint: string; children: React.ReactNode }) => (
  <div style={{ marginBottom: 16 }}><div><b>{n}. {q}</b></div><div className="muted" style={{ margin: '2px 0 8px' }}>{hint}</div>{children}</div>
);

export function SetupWizard() {
  const [show, setShow] = useState(false);
  const [a, setA] = useState({ counters: 1, godown: 'none', buying: 'branch', returns_at: 'any', pin: '', again: '' });
  const [err, setErr] = useState('');
  useEffect(() => { api<{ setup_done: boolean }>('/foundation').then((f) => setShow(!f.setup_done)); }, []);
  if (!show) return null;
  const set = (k: keyof typeof a, v: unknown) => setA((o) => ({ ...o, [k]: v }));
  const finish = async () => {
    setErr('');
    if (a.pin !== a.again) return setErr('The two PINs are different');
    try { await api('/foundation/setup', a); setShow(false); location.hash = 'branches'; } catch (e) { setErr((e as ApiError).message); }
  };
  return (
    <div className="backdrop">
      <div className="modal" role="dialog" aria-label="Set up your shop" style={{ maxWidth: 560 }}>
        <h2 style={{ marginTop: 0 }}>Set up your shop</h2>
        <p className="muted">Six quick questions. The recommended answer is already picked; you can change any of it later in Setup.</p>
        <Q n={1} q="How many counters sell in this shop?" hint="Each counter gets its own cash drawer. More branches can be added afterwards.">
          <input type="number" min={1} max={20} value={a.counters} onChange={(e) => set('counters', Number(e.target.value))} style={{ width: 80 }} aria-label="Counters" />
        </Q>
        <Q n={2} q="Do you keep stock in a godown?" hint="A back store for this shop, or a central warehouse that will supply several branches.">
          <Segmented label="Godown" value={a.godown} onChange={(v) => set('godown', v)} options={[['none', 'No'], ['branch', 'For this shop'], ['central', 'Central, for all']]} />
        </Q>
        <Q n={3} q="Who buys from suppliers?" hint="Recommended: each branch. Choose head office if one office buys for every branch.">
          <Segmented label="Buying" value={a.buying} onChange={(v) => set('buying', v)} options={[['branch', 'Each branch'], ['central', 'Head office'], ['both', 'Both']]} />
        </Q>
        <Q n={4} q="Where can customers return or exchange?" hint="Recommended: any branch. The refund comes from the counter that takes the return.">
          <Segmented label="Returns" value={a.returns_at} onChange={(v) => set('returns_at', v)} options={[['till', 'Same counter'], ['branch', 'Same branch'], ['any', 'Any branch']]} />
        </Q>
        <Q n={5} q="How should stock be valued?" hint="Average cost: what most shops use, and what profit is worked out with. FIFO and per-item cost come in a later update.">
          <Segmented label="Costing" value="average" onChange={() => {}} options={[['average', 'Average cost'], ['fifo', 'FIFO'], ['item', 'Each item']]} off={['fifo', 'item']} />
        </Q>
        <Q n={6} q="Choose a manager PIN" hint="4 to 8 digits, known only to the owner or manager. Needed to change locked settings.">
          <div className="pair">
            <input type="password" inputMode="numeric" autoComplete="off" maxLength={8} placeholder="PIN" aria-label="PIN" value={a.pin} onChange={(e) => set('pin', e.target.value)} />
            <input type="password" inputMode="numeric" autoComplete="off" maxLength={8} placeholder="PIN again" aria-label="PIN again" value={a.again} onChange={(e) => set('again', e.target.value)} />
          </div>
        </Q>
        {err && <div className="err" role="alert">{err}</div>}
        <div className="row ask-actions"><button className="primary" disabled={!a.pin} onClick={finish}>Finish setup</button></div>
      </div>
    </div>
  );
}
