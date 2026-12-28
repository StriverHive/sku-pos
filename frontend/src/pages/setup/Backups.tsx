// Setup → Backups: the daily copies of all shop data, "Back up now", a second copy folder, and restore (shop PC only).
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../app/api';
import { ask, askText } from '../../components/Dialog';

type Info = { folder: string; keep: number; files: { name: string; size: number; created_at: string }[]; copy_dir: string; copy_ok: boolean; this_pc: boolean };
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
  const [dir, setDir] = useState<string | null>(null);
  const saveDir = async () => {
    setMsg({});
    try { await api('/backups/copy-folder', { dir: dir ?? '' }); setMsg({ ok: dir ? `Each backup is now also copied to ${dir}` : 'Second copy switched off' }); setDir(null); load(); }
    catch (e) { setMsg({ err: (e as ApiError).message }); }
  };
  const restore = async (name: string) => {
    if (!await ask(`Put ALL shop data back to ${name}? Everything entered after it will be gone from the screens. Today's data is backed up first, so this can be undone.`, { ok: 'Continue', danger: true })) return;
    const word = await askText('Type RESTORE to confirm', '', { ok: 'Next', placeholder: 'RESTORE' });
    if (word === null) return;
    const pin = await askText('Manager PIN', '', { ok: 'Restore now', secret: true });
    if (pin === null) return;
    setBusy(true); setMsg({});
    try { const r = await api<{ before: string }>(`/backups/${name}/restore`, { confirm: word.trim().toUpperCase(), pin }); setMsg({ ok: `Restored ${name}. Your data before the restore is saved as ${r.before}. Reload the other computers.` }); load(); }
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
        <p className="muted">Saved on this computer in <span className="mono">{info?.folder}</span>.</p>
        <p className="muted" style={{ marginBottom: 0 }}>To go back to a backup, click Restore next to it on the shop PC (manager PIN needed). Today's data is saved first, so a restore can be undone.</p>
      </div>
      <div className="card">
        <h2>Second copy</h2>
        <p className="muted">A broken disk takes the backups with it. Choose a folder on a USB drive, or a Google Drive / OneDrive folder on this PC, and every backup is copied there too.</p>
        {dir === null ? (
          <div className="spread">
            <span>{info?.copy_dir ? <>Copying to <span className="mono">{info.copy_dir}</span>{!info.copy_ok && <span className="bad-text"> · folder not found (USB drive unplugged?)</span>}</> : <span className="muted">Not set</span>}</span>
            {info?.this_pc ? <button onClick={() => setDir(info.copy_dir)}>{info.copy_dir ? 'Change' : 'Choose folder'}</button> : <span className="muted">Set on the shop PC</span>}
          </div>
        ) : (
          <div className="row tight">
            <input style={{ flex: 1 }} autoFocus value={dir} placeholder="e.g. E:\SKU POS backups" onChange={(e) => setDir(e.target.value)} aria-label="Folder" />
            <button onClick={() => setDir(null)}>Cancel</button><button className="primary" onClick={saveDir}>{dir ? 'Save' : 'Switch off'}</button>
          </div>
        )}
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
                <td className="r">{onThisPc ? <div className="row tight" style={{ justifyContent: 'flex-end' }}><a href={`/api/backups/${f.name}`} download>Download</a>
                  <button className="link" disabled={busy} onClick={() => restore(f.name)}>Restore</button></div> : <span className="muted">On the shop PC</span>}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </>
  );
}
