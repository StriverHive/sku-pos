// Stock → Products → Import: upload the spreadsheet, see every row checked by the server, then save.
import { useEffect, useState } from 'react';
import { ApiError, api, download, tk, upload } from '../../app/api';

type Decision = 'add' | 'update' | 'skip';
type Msg = { level: 'error' | 'warn' | 'note'; text: string };
type Row = { row: number; status: 'new' | 'update' | 'warn' | 'error' | 'skip'; sku: string; name: string; options: string; messages: Msg[]; changes: string[]; choices: Decision[]; decision: Decision | null };
type Checked = { rows: Row[]; counts: { rows: number; add: number; update: number; skip: number; error: number; warn: number };
  missing: { categories: string[]; values: { attribute: string; value: string }[]; suppliers: string[] }; value: { store: string; amount: number }[] };
export type ImportDone = { imp_no: string; add: number; update: number; rows: number; error: number; stock_docs: string[] };
type Hist = { id: number; imp_no: string; file_name: string; mode: string; added: number; updated: number; skipped: number; problems: { row: number; text: string }[]; prepared_by: string; created_at: string };

const STATUS: Record<Row['status'], [string, string]> = {
  new: ['New', 'green'], update: ['Update', 'blue'], warn: ['Needs a decision', 'amber'], error: ['Mistake', 'out'], skip: ['Skipped', ''],
};
const CHOICE: Record<Decision, string> = { skip: 'Skip this row', add: 'Add as a new item', update: 'Update the existing item' };
type Show = 'all' | Row['status'];

export const Busy = ({ text }: { text: string }) => (
  <div className="busy" role="status" aria-live="polite">{text}<div className="bar" /></div>
);

export function ImportProducts({ close }: { close: (done: ImportDone | null) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<'new' | 'update'>('new');
  const [create, setCreate] = useState(false);
  const [decide, setDecide] = useState<Record<number, Decision>>({});
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [res, setRes] = useState<Checked | null>(null);
  const [show, setShow] = useState<Show>('all');
  const [hist, setHist] = useState<Hist[]>([]);
  const [tpl, setTpl] = useState(false);
  useEffect(() => { api<Hist[]>('/products/imports').then(setHist).catch(() => {}); }, []);

  const query = (o: { mode: string; create: boolean; decide: Record<number, Decision> }, f: File) =>
    `?mode=${o.mode}${o.create ? '&create=1' : ''}&decide=${Object.entries(o.decide).map(([n, d]) => `${n}:${d}`).join(',')}&name=${encodeURIComponent(f.name)}`;

  const run = async (f: File, o = { mode, create, decide }) => {
    setErr(''); setBusy(res ? 'Checking again…' : 'Uploading and checking every row…');
    try { setRes(await upload<Checked>('/products/import/check' + query(o, f), f)); }
    catch (e) { setErr((e as Error).message); if ((e as ApiError).status === 400) setRes(null); }
    finally { setBusy(''); }
  };
  const pick = (f: File | null) => { setFile(f); setRes(null); setDecide({}); setShow('all'); if (f) run(f, { mode, create, decide: {} }); };
  const change = (o: Partial<{ mode: 'new' | 'update'; create: boolean; decide: Record<number, Decision> }>) => {
    const n = { mode, create, decide, ...o };
    if (o.mode) setMode(o.mode); if (o.create !== undefined) setCreate(o.create); if (o.decide) setDecide(o.decide);
    if (file) run(file, n);
  };
  const save = async () => {
    if (!file || !res) return;
    setErr(''); setBusy(`Saving ${res.counts.add + res.counts.update} rows…`);
    try { close(await upload<ImportDone>('/products/import' + query({ mode, create, decide }, file), file)); }
    catch (e) { setErr((e as Error).message + '. Nothing was saved; you can try again.'); }
    finally { setBusy(''); }
  };
  const getTemplate = async () => { setTpl(true); setErr(''); try { await download('/products/template'); } catch (e) { setErr((e as Error).message); } finally { setTpl(false); } };

  const missingCount = res ? res.missing.categories.length + res.missing.values.length + res.missing.suppliers.length : 0;
  const todo = res ? res.counts.add + res.counts.update : 0;
  const rows = res?.rows.filter((r) => show === 'all' || r.status === show) ?? [];
  const working = !!busy;

  return (
    <div className="backdrop">
      <div className="modal wide" role="dialog" aria-label="Import products">
        <div className="spread"><h2 style={{ margin: 0 }}>Import products</h2>
          <button onClick={getTemplate} disabled={tpl} data-tip="An Excel file with your categories, units, stores and suppliers as dropdowns">
            {tpl ? <><span className="spin" aria-hidden="true" /> Preparing file…</> : 'Download template'}</button></div>
        <p className="muted" style={{ fontSize: 13 }}>Fill in the template, one row for each size or colour, and upload it here. Every row is checked before anything is saved.</p>

        <div className="row" style={{ alignItems: 'center', gap: 16 }}>
          <label className="btn-like" data-tip="Excel (.xlsx) or CSV, up to 5,000 rows">
            {file ? 'Choose another file' : 'Choose file'}
            <input type="file" accept=".xlsx,.csv" disabled={working} style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer' }}
              onChange={(e) => { pick(e.target.files?.[0] ?? null); e.target.value = ''; }} />
          </label>
          {file && <span className="mono">{file.name}</span>}
          <span className="row tight" role="radiogroup" aria-label="What to do with items already in the system">
            <label data-tip="Rows with a SKU, or the same item already in the system, are skipped"><input type="radio" checked={mode === 'new'} disabled={working} onChange={() => change({ mode: 'new' })} /> Add new only</label>
            <label data-tip="Rows with a SKU update that item's prices, MRP, barcodes, min stock and supplier"><input type="radio" checked={mode === 'update'} disabled={working} onChange={() => change({ mode: 'update' })} /> Add new and update existing</label>
          </span>
        </div>

        {busy && <Busy text={busy} />}
        {err && <div className="err" role="alert">{err}</div>}

        {res && !busy && <>
          {missingCount > 0 && <div className="card" style={{ background: '#fffaeb', borderColor: '#fedf89', marginTop: 12 }}>
            <b>Not in the system yet</b>
            <div className="muted" style={{ fontSize: 13, margin: '4px 0 8px' }}>
              {res.missing.categories.length > 0 && <div>Categories: {res.missing.categories.join(', ')}</div>}
              {res.missing.values.length > 0 && <div>Options: {res.missing.values.map((v) => `${v.attribute} ${v.value}`).join(', ')}</div>}
              {res.missing.suppliers.length > 0 && <div>Suppliers: {res.missing.suppliers.join(', ')}</div>}
            </div>
            <label><input type="checkbox" checked={create} onChange={(e) => change({ create: e.target.checked })} /> Create these {missingCount} when importing</label>
            <div className="muted">Check the names first: a typo here becomes a new category or supplier.</div>
          </div>}

          <div className="row" style={{ marginTop: 12 }}>
            {([['all', `All (${res.counts.rows})`], ['new', `New (${res.rows.filter((r) => r.status === 'new').length})`], ['update', `Update (${res.rows.filter((r) => r.status === 'update').length})`],
              ['warn', `Needs a decision (${res.counts.warn})`], ['error', `Mistakes (${res.counts.error})`], ['skip', `Skipped (${res.rows.filter((r) => r.status === 'skip').length})`]] as [Show, string][])
              .map(([k, t]) => <span key={k} className={'chip' + (show === k ? ' on' : '')} onClick={() => setShow(k)}>{t}</span>)}
          </div>
          {res.value.length > 0 && <div className="muted" style={{ fontSize: 13 }}>Opening stock at cost: {res.value.map((v) => `${v.store} ${tk(v.amount)}`).join(' · ')}</div>}

          <div style={{ maxHeight: '48vh', overflow: 'auto', marginTop: 8, border: '1px solid var(--line)', borderRadius: 8 }}>
            <table>
              <thead><tr><th className="r">Row</th><th>Item</th><th>Status</th><th>What happens</th></tr></thead>
              <tbody>{rows.map((r) => (
                <tr key={r.row}>
                  <td className="r muted">{r.row}</td>
                  <td><b>{r.name || <span className="muted">No name</span>}</b>{r.options && <div className="muted">{r.options}</div>}{r.sku && <div className="mono muted">{r.sku}</div>}</td>
                  <td><span className={'badge ' + STATUS[r.status][1]}>{STATUS[r.status][0]}</span></td>
                  <td style={{ fontSize: 13 }}>
                    {r.changes.length > 0 && <div>{r.changes.join(' · ')}</div>}
                    {r.messages.map((m, i) => <div key={i} className={m.level === 'error' ? 'err' : m.level === 'warn' ? '' : 'muted'} style={{ margin: 0 }}>{m.text}</div>)}
                    {r.choices.length > 0 && <select style={{ marginTop: 4 }} aria-label={`Row ${r.row}: what to do`} value={r.decision ?? 'skip'}
                      onChange={(e) => change({ decide: { ...decide, [r.row]: e.target.value as Decision } })}>
                      {r.choices.map((c) => <option key={c} value={c}>{CHOICE[c]}</option>)}</select>}
                  </td>
                </tr>))}</tbody>
            </table>
            {rows.length === 0 && <p className="muted" style={{ padding: 12 }}>No rows here.</p>}
          </div>
          {res.counts.error > 0 && <div className="muted" style={{ marginTop: 6 }}>Rows with mistakes are left out. Fix them in the file and upload it again, or import the good rows now.</div>}
        </>}

        {!res && !busy && hist.length > 0 && <div style={{ marginTop: 16 }}>
          <b>Past imports</b>
          <table style={{ marginTop: 6 }}><thead><tr><th>Import</th><th>File</th><th className="r">Added</th><th className="r">Updated</th><th className="r">Skipped</th><th>By</th></tr></thead>
            <tbody>{hist.map((h) => <tr key={h.id}>
              <td><span className="mono">{h.imp_no}</span><div className="muted">{new Date(h.created_at).toLocaleString()}</div></td>
              <td>{h.file_name}{h.problems.length > 0 && <details><summary className="muted" style={{ cursor: 'pointer' }}>{h.problems.length} rows not imported</summary>
                <div style={{ fontSize: 12 }}>{h.problems.slice(0, 50).map((p) => <div key={p.row}>Row {p.row}: {p.text}</div>)}</div></details>}</td>
              <td className="r">{h.added}</td><td className="r">{h.updated}</td><td className="r">{h.skipped}</td><td>{h.prepared_by || <span className="muted">-</span>}</td></tr>)}</tbody></table>
        </div>}

        <div className="row end" style={{ marginTop: 16 }}>
          <button onClick={() => close(null)} disabled={working && busy.startsWith('Saving')}>Cancel</button>
          {res && <span data-tip={todo ? undefined : 'No rows to import: fix the mistakes or choose what to do with the rows that need a decision'}>
            <button className="primary" disabled={!todo || working} onClick={save}>Import {todo} row{todo === 1 ? '' : 's'}</button></span>}
        </div>
      </div>
    </div>
  );
}
