// Setup → Backups: the daily copies of all shop data, and "Back up now".
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../app/api';

type Info = { folder: string; keep: number; files: { name: string; size: number; created_at: string }[] };
const onThisPc = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

export function Backups() {
  const [info, setInfo] = useState<Info | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const load = () => api<Info>('/backups').then(setInfo);
  useEffect(() => { load(); }, []);
  const now = async () => {
    setBusy(true); setMsg({});
    try { const r = await api<{ name: string }>('/backups', {}); setMsg({ ok: `Saved ${r.name}` }); load(); }
    catch (e) { setMsg({ err: (e as ApiError).message }); }
    setBusy(false);
  };
  const latest = info?.files[0];
  return (
    <>
      <div className="spread page-head">
        <div><h1>Backups</h1>
          <p className="muted">A full copy of all shop data is made every day by itself. The newest {info?.keep ?? 30} are kept.</p></div>
        <button className="primary" disabled={busy} onClick={now}>{busy ? 'Backing up…' : 'Back up now'}</button>
      </div>
      {msg.ok && <div className="ok">{msg.ok}</div>}
      {msg.err && <div className="err" role="alert">{msg.err}</div>}
      <div className="card">
        <p style={{ marginTop: 0 }}>{latest ? <>Last backup: <b>{new Date(latest.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</b></>
          : <b>No backup yet. Click "Back up now".</b>}</p>
        <p className="muted">Saved on this computer in <span className="mono">{info?.folder}</span>. Copy the newest file to a USB drive or cloud folder now and then, so a broken disk can't take everything.</p>
        <p className="muted" style={{ marginBottom: 0 }}>To go back to a backup: stop SKU POS, then on this computer run <span className="mono">npm run db:restore -- &lt;file name&gt;</span>. Today's data is saved first, so a restore can be undone.</p>
      </div>
      <div className="card flush">
        {!info ? <p className="muted pad">Loading…</p> : !info.files.length ? <p className="muted pad">No backups yet.</p> : (
          <table>
            <thead><tr><th>File</th><th>Made</th><th className="r">Size</th><th /></tr></thead>
            <tbody>{info.files.map((f) => (
              <tr key={f.name}>
                <td className="mono">{f.name}</td>
                <td>{new Date(f.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</td>
                <td className="r num-cell">{(f.size / 1e6).toFixed(1)} MB</td>
                <td className="r">{onThisPc ? <a href={`/api/backups/${f.name}`} download>Download</a> : <span className="muted">Download on the shop PC</span>}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </>
  );
}
