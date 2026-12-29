// Setup → Features → Scan as you shop and Approved devices; Setup → Devices; the entrance poster.
import { useEffect, useState } from 'react';
import qrcode from 'qrcode-generator';
import { api, tk, type Category, pathOf } from '../../app/api';
import { ask } from '../../components/Dialog';
import { Row, Segmented } from './Rules';
import { printLabel } from '../sales/Weigh';

export type ScanRules = {
  ways: { devices: boolean; phone: boolean }; who: 'anyone' | 'phone' | 'members' | 'trusted'; member_group_id: number | null;
  max_items: number; max_bill: number; expire_hours: number; spot_normal: number; spot_trusted: number; spot_items: number;
  full_removals: number; full_bill: number; reweigh_over: number; reweigh_pct: number; to_normal: number; to_trusted: number; watch_days: number;
  marks: Record<string, { counter?: boolean; tag?: boolean; theft?: boolean }>; langs: ('en' | 'bn' | 'ar')[];
  address: string; wifi_name: string; wifi_pass: string; privacy_days: number;
};
type Branch = { id: number; name: string };

const qrSvg = (text: string, mm: number) => {
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }).replace('<svg ', `<svg style="width:${mm}mm;height:${mm}mm" `);
};
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
// Wifi QR format understood by Android and iPhone cameras: joins the network without typing.
const wifiText = (name: string, pass: string) => `WIFI:T:${pass ? 'WPA' : 'nopass'};S:${name.replace(/([\\;,:"])/g, '\\$1')};${pass ? `P:${pass.replace(/([\\;,:"])/g, '\\$1')};` : ''};`;
export const shopperUrl = (r: ScanRules, branchId: number) => `${(r.address || location.origin).replace(/\/+$/, '')}/#shop?b=${branchId}`;

/** The A4 entrance poster: join the wifi (when set), then open the shop page. */
export function printPoster(r: ScanRules, shop: string, b: Branch, size: 'A4' | 'A5') {
  const k = size === 'A4' ? 1 : 0.7;
  const step = (n: number, title: string, qr: string, under: string) => `<div class="s"><div class="n">${n}</div><h2>${title}</h2>${qr}<p>${under}</p></div>`;
  const steps = [
    ...(r.wifi_name ? [step(1, 'Join our wifi', qrSvg(wifiText(r.wifi_name, r.wifi_pass), 60 * k), `Network: <b>${esc(r.wifi_name)}</b>`)] : []),
    step(r.wifi_name ? 2 : 1, 'Open Scan &amp; go', qrSvg(shopperUrl(r, b.id), 60 * k), esc(shopperUrl(r, b.id))),
  ];
  printLabel(`<!DOCTYPE html><html><head><style>@page{size:${size};margin:12mm}body{font:${14 * k}px/1.4 Arial,sans-serif;text-align:center;color:#111}
    h1{font-size:${40 * k}px;margin:0 0 ${4 * k}mm}.sub{font-size:${18 * k}px;margin:0 0 ${10 * k}mm}.row{display:flex;justify-content:center;gap:${14 * k}mm}
    .s{flex:1;max-width:${85 * k}mm}.n{width:${12 * k}mm;height:${12 * k}mm;border-radius:50%;background:#111;color:#fff;font-size:${22 * k}px;line-height:${12 * k}mm;margin:0 auto}
    h2{font-size:${22 * k}px;margin:${3 * k}mm 0}p{word-break:break-all}.f{margin-top:${10 * k}mm;font-size:${15 * k}px}</style></head><body>
    <h1>Scan as you shop</h1><p class="sub">${esc(shop)} · ${esc(b.name)}<br>Scan each item on your phone, then pay at the Scan &amp; go counter.</p>
    <div class="row">${steps.join('')}</div>
    <p class="f">No phone? Ask for a shop scanner at the entrance.</p></body></html>`);
}

const NumberRow = ({ label, hint, value, rec, onSave, step = 1, money }: { label: string; hint: string; value: number; rec?: string; onSave: (n: number) => void; step?: number; money?: boolean }) => {
  const [v, setV] = useState(String(value));
  useEffect(() => setV(String(value)), [value]);
  return <Row label={label} hint={hint} rec={rec}>
    <span className="row tight"><input type="number" min={0} step={step} style={{ width: 110 }} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && onSave(Number(v))} />
      {money && <span className="muted">{tk(Number(v) || 0)}</span>}
      <button disabled={Number(v) === value || v === ''} onClick={() => onSave(Number(v))}>Save</button></span>
  </Row>;
};
const TextRow = ({ label, hint, value, onSave, secret, placeholder }: { label: string; hint: string; value: string; onSave: (s: string) => void; secret?: boolean; placeholder?: string }) => {
  const [v, setV] = useState(value);
  return <Row label={label} hint={hint}>
    <span className="row tight"><input type={secret ? 'password' : 'text'} style={{ width: 260 }} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} />
      <button disabled={v === value} onClick={() => onSave(v.trim())}>Save</button></span>
  </Row>;
};

const LANGS = [['en', 'English'], ['bn', 'Bangla'], ['ar', 'Arabic']] as const;
const ONOFF = [[true, 'On'], [false, 'Off']] as const;

export function ScanCard({ r, set, branches }: { r: ScanRules; set: (p: Partial<ScanRules>) => void; branches: Branch[] }) {
  const [shop, setShop] = useState('');
  const [cats, setCats] = useState<Category[]>([]);
  const [groups, setGroups] = useState<{ id: number; name: string }[]>([]);
  const [cam, setCam] = useState('');
  useEffect(() => {
    api<Category[]>('/categories').then(setCats).catch(() => {});
    api<{ id: number; name: string }[]>('/customer-groups').then(setGroups).catch(() => {});
    api<{ name: string }>('/settings').then((x) => setShop(x.name)).catch(() => {});
  }, []);
  const mark = (id: number, k: 'counter' | 'tag' | 'theft', on: boolean) => {
    const key = String(id), m: ScanRules['marks'] = { ...r.marks, [key]: { ...r.marks[key], [k]: on || undefined } };
    if (!Object.values(m[key]).some(Boolean)) delete m[key];
    set({ marks: m });
  };
  const secure = window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1';
  const testCam = async () => {
    setCam('');
    if (!window.isSecureContext) return setCam('This page is not on a secure address (https), so phone cameras will not open. Typing the code and shop scanners still work.');
    try { const s = await navigator.mediaDevices.getUserMedia({ video: true }); s.getTracks().forEach((x) => x.stop()); setCam('The camera opens on this address.'); }
    catch (e) { setCam(`The camera did not open: ${(e as Error).message}`); }
  };
  const top = cats.filter((c) => c.level <= 2).sort((a, b) => pathOf(a, cats).localeCompare(pathOf(b, cats)));
  return <>
    <Row label="Shop scanners" hint="Handhelds or phones the shop owns and lends at the entrance. Approve each one in Setup → Devices as a scanner" rec="On">
      <Segmented label="Shop scanners" value={r.ways.devices} options={ONOFF} onChange={(v) => set({ ways: { ...r.ways, devices: v } })}
        tips={{ true: 'Works in any shop, no customer phone or wifi needed', false: 'Shop scanners show "switched off"' }} />
    </Row>
    <Row label="Customers' own phones" hint="Opened from the poster's QR. The camera needs a secure address (https); typing the code always works">
      <Segmented label="Customers' own phones" value={r.ways.phone} options={ONOFF} onChange={(v) => set({ ways: { ...r.ways, phone: v } })}
        tips={{ true: 'Anyone can open the shop page from the poster', false: 'Only shop scanners' }} />
    </Row>
    <Row label="Who may use it" hint="Stricter means fewer strangers, which is where most loss happens" rec="Phone number">
      <Segmented label="Who may use it" value={r.who} onChange={(v) => set({ who: v })}
        options={[['anyone', 'Anyone'], ['phone', 'Phone number'], ['members', 'Members'], ['trusted', 'Trusted']]}
        tips={{ anyone: 'Phone number optional; no number = always checked', phone: 'A phone number is needed to start', members: 'Only customers in the group below', trusted: 'Only customers with clean checks (Normal or Trusted)' }} />
    </Row>
    {r.who === 'members' && <Row label="Members group" hint="Customers in this group may use it (Sales → Customers → groups)">
      <select value={r.member_group_id ?? ''} onChange={(e) => set({ member_group_id: e.target.value ? Number(e.target.value) : null })}>
        <option value="">Choose a group</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
    </Row>}
    <h3 className="rule-sub">Spot checks at the till</h3>
    <p className="muted">The till decides, never the cashier. Full check: Watch customers, many removals, a big bill. Spot check: new customers, restricted or tagged items, weighed items to reweigh, and a random share. Items picked favour dear and high-theft ones.</p>
    <NumberRow label="Spot check Normal customers" hint="% of their baskets" rec="20" value={r.spot_normal} onSave={(n) => set({ spot_normal: n })} />
    <NumberRow label="Spot check Trusted customers" hint="% of their baskets" rec="5" value={r.spot_trusted} onSave={(n) => set({ spot_trusted: n })} />
    <NumberRow label="Items to check" hint="Lines the cashier rescans in a spot check" rec="3" value={r.spot_items} onSave={(n) => set({ spot_items: n })} />
    <NumberRow label="Full check after removals" hint="More items taken out of the basket than this" rec="5" value={r.full_removals} onSave={(n) => set({ full_removals: n })} />
    <NumberRow label="Full check over" hint="A bill over this amount (0 = never)" rec="5,000" money value={r.full_bill} onSave={(n) => set({ full_bill: n })} />
    <NumberRow label="Reweigh weighed items over" hint="A weighed line over this is always picked and put on the scale" rec="300" money value={r.reweigh_over} onSave={(n) => set({ reweigh_over: n })} />
    <NumberRow label="Reweigh difference allowed" hint="% heavier or lighter than the sticker" rec="2" step={0.5} value={r.reweigh_pct} onSave={(n) => set({ reweigh_pct: n })} />
    <h3 className="rule-sub">Trust levels</h3>
    <p className="muted">New → Normal → Trusted after clean checks. A check that finds unscanned items moves the customer to Watch: full check every time. It is recorded in Sales → Approvals at the till.</p>
    <NumberRow label="Clean checks to become Normal" hint="From New" rec="2" value={r.to_normal} onSave={(n) => set({ to_normal: n })} />
    <NumberRow label="Clean checks to become Trusted" hint="More, after Normal" rec="10" value={r.to_trusted} onSave={(n) => set({ to_trusted: n })} />
    <NumberRow label="Watch lasts" hint="Days; then 3 clean checks bring them back to Normal" rec="30" value={r.watch_days} onSave={(n) => set({ watch_days: n })} />
    <h3 className="rule-sub">Limits</h3>
    <NumberRow label="Most items per basket" hint="A weighed item counts as one" rec="60" value={r.max_items} onSave={(n) => set({ max_items: n })} />
    <NumberRow label="Highest bill per basket" hint="Above this the shopper finishes at the counter" rec="10,000" money value={r.max_bill} onSave={(n) => set({ max_bill: n })} />
    <NumberRow label="Basket expires after" hint="Hours with no scan; then it shows as Abandoned in the report" rec="3" value={r.expire_hours} onSave={(n) => set({ expire_hours: n })} />
    <NumberRow label="Keep basket history" hint="Days; after that the phone number and steps are removed (privacy laws such as GDPR)" rec="90" value={r.privacy_days} onSave={(n) => set({ privacy_days: n })} />
    <h3 className="rule-sub">Categories</h3>
    <p className="muted">A mark covers every category below it. Counter only: the shopper is told to buy it at the counter (phones, perfume, medicines). Security tag: the till reminds the cashier to take it off. High theft: picked more often in spot checks.</p>
    <table className="inner"><thead><tr><th>Category</th><th>Counter only</th><th>Security tag</th><th>High theft</th></tr></thead>
      <tbody>{top.map((c) => <tr key={c.id}><td>{pathOf(c, cats)}</td>
        {(['counter', 'tag', 'theft'] as const).map((k) => <td key={k}><input type="checkbox" aria-label={`${c.name}: ${k}`} checked={!!r.marks[c.id]?.[k]} onChange={(e) => mark(c.id, k, e.target.checked)} /></td>)}</tr>)}</tbody></table>
    <h3 className="rule-sub">Shopper page and poster</h3>
    <Row label="Languages" hint="The first one ticked is where the page starts; shoppers can switch">
      <span className="row tight">{LANGS.map(([k, n]) => <label key={k} className="row tight"><input type="checkbox" checked={r.langs.includes(k)} disabled={r.langs.length === 1 && r.langs.includes(k)}
        onChange={(e) => set({ langs: e.target.checked ? [...r.langs, k] : r.langs.filter((x) => x !== k) })} /> {n}</label>)}</span>
    </Row>
    <TextRow label="Shopper page address" hint={`What phones open. Leave empty to use this address (${location.origin}). Use the server's network or https address, not localhost`}
      value={r.address} placeholder={location.origin} onSave={(s) => set({ address: s })} />
    {!r.address && /localhost|127\.0\.0\.1/.test(location.hostname) && <p className="warn-line">This computer is opened as localhost: phones can't open that. Type the server's network address, e.g. http://192.168.0.10:3000</p>}
    <TextRow label="Wifi name" hint="Optional. The poster gets a QR that joins this wifi. Use a guest network if your router has one" value={r.wifi_name} onSave={(s) => set({ wifi_name: s })} />
    {r.wifi_name && <TextRow label="Wifi password" hint="Printed inside the wifi QR" value={r.wifi_pass} secret onSave={(s) => set({ wifi_pass: s })} />}
    <Row label="Entrance poster" hint="One per branch: the QR opens that branch's shop page">
      <span className="row tight">{branches.map((b) => <span key={b.id} className="row tight">
        <button onClick={() => printPoster(r, shop, b, 'A4')}>{branches.length > 1 ? `${b.name}: ` : ''}Print A4</button>
        <button onClick={() => printPoster(r, shop, b, 'A5')}>A5</button>
        <a href={shopperUrl(r, b.id)} target="_blank" rel="noreferrer">Open shop page</a></span>)}</span>
    </Row>
    <Row label="Camera on phones" hint={secure ? 'This address is secure (https): phone cameras can open' : 'Phone cameras open only on an https address. Put a certificate on the server (ask your IT person), or wait for the online version. Typing codes and shop scanners work meanwhile'}>
      <span className="row tight"><button onClick={testCam}>Test camera</button>{cam && <span className="muted">{cam}</span>}</span>
    </Row>
  </>;
}

// ---------- Setup → Devices ----------
type Dev = { id: number; name: string; kind: 'staff' | 'scanner'; branch_id: number | null; branch: string | null; agent: string; approved_at: string; approved_by: string;
  last_seen_at: string; revoked_at: string | null; revoked_by: string | null; me: boolean };

const browserOf = (ua: string) => `${/Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /Firefox\//.test(ua) ? 'Firefox' : 'Browser'} on ${
  /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'unknown'}`;

export function Devices() {
  const [rows, setRows] = useState<Dev[] | null>(null);
  const [lock, setLock] = useState<boolean | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [f, setF] = useState({ code: '', name: '', kind: 'staff' as 'staff' | 'scanner', branch_id: '' });
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const load = () => {
    api<Dev[]>('/devices').then(setRows).catch((e) => setErr(e.message));
    api<{ lock: boolean }>('/devices/hello').then((h) => setLock(h.lock)).catch(() => {});
  };
  useEffect(() => { load(); api<{ branches: Branch[] }>('/features').then((d) => setBranches(d.branches)).catch(() => {}); }, []);
  const run = async (fn: () => Promise<unknown>, done = '') => { setErr(''); setOk(''); try { await fn(); setOk(done); load(); } catch (e) { setErr((e as Error).message); } };
  const approve = () => run(() => api('/devices/approve', { code: f.code, name: f.name, kind: f.kind, branch_id: f.branch_id ? Number(f.branch_id) : undefined })
    .then(() => setF({ code: '', name: '', kind: 'staff', branch_id: '' })), `${f.name} is approved. Reload the page on that device`);
  const live = rows?.filter((d) => !d.revoked_at) ?? [], gone = rows?.filter((d) => d.revoked_at) ?? [];
  return (
    <>
      <div className="page-head"><h1>Devices</h1>
        <div className="muted">Computers, tablets and shop scanners allowed to open SKU POS. Turn the lock on in <a href="#features">Setup → Features → Approved devices</a>.</div></div>
      {lock === false && <div className="warn-line">Approved devices is off: any device on the shop network can open the whole system. Turn it on before customers use the shop wifi.</div>}
      {err && <div className="err" role="alert">{err}</div>}
      {ok && <div className="ok-line" role="status">{ok}</div>}
      <div className="card">
        <h2>Approve a new device</h2>
        <p className="muted">Open SKU POS on the new device: it shows a 6-digit code. Type it here.</p>
        <div className="row">
          <label className="stack">Code<input className="mono" inputMode="numeric" maxLength={6} style={{ width: 110 }} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.replace(/\D/g, '') })} /></label>
          <label className="stack">Name<input placeholder="e.g. Counter 2 PC, Scanner 3" value={f.name} maxLength={60} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="stack">Opens<select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as 'staff' })}>
            <option value="staff">The whole system (staff)</option><option value="scanner">Only the shopper page (shop scanner)</option></select></label>
          {f.kind === 'scanner' && <label className="stack">Branch<select value={f.branch_id} onChange={(e) => setF({ ...f, branch_id: e.target.value })}>
            <option value="">Choose</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>}
          <button className="primary" disabled={f.code.length !== 6 || !f.name.trim() || (f.kind === 'scanner' && !f.branch_id)} onClick={approve}>Approve</button>
        </div>
      </div>
      <div className="card">
        <h2>Approved</h2>
        <table><thead><tr><th>Name</th><th>Opens</th><th>Browser</th><th>Approved</th><th>Last seen</th><th /></tr></thead>
          <tbody>{live.map((d) => <tr key={d.id}><td>{d.name}{d.me && <span className="muted"> · this device</span>}</td>
            <td>{d.kind === 'staff' ? 'Whole system' : `Shopper page${d.branch ? ` · ${d.branch}` : ''}`}</td><td className="muted">{browserOf(d.agent)}</td>
            <td>{new Date(d.approved_at).toLocaleDateString('en-GB')}{d.approved_by && ` · ${d.approved_by}`}</td>
            <td>{new Date(d.last_seen_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</td>
            <td className="r">{!d.me && <button className="link danger" onClick={async () => { if (await ask(`Revoke ${d.name}? It is locked out at once and must be approved again.`, { ok: 'Revoke', danger: true })) run(() => api(`/devices/${d.id}/revoke`, {})); }}>Revoke</button>}</td></tr>)}</tbody></table>
        {rows && !live.length && <div className="empty">No approved devices yet. Turning on Approved devices approves the computer that does it</div>}
        {gone.length > 0 && <details><summary>Revoked ({gone.length})</summary>
          <table className="inner"><tbody>{gone.map((d) => <tr key={d.id}><td>{d.name}</td><td className="muted">{browserOf(d.agent)}</td>
            <td>Revoked {new Date(d.revoked_at!).toLocaleDateString('en-GB')}{d.revoked_by && ` · ${d.revoked_by}`}</td></tr>)}</tbody></table></details>}
        <p className="muted">Lost every approved device? On the server computer run <span className="mono">npm run devices:reset</span>, then turn the lock on again here.</p>
      </div>
    </>
  );
}

/** Shown instead of the system on a device that is not approved (or is a shop scanner). */
export function NotApproved({ code }: { code: string | null }) {
  return (
    <div className="gate">
      <div className="card">
        <h1>This device is not approved</h1>
        {code ? <>
          <p>On a computer that already opens SKU POS, go to <b>Setup → Devices</b> and type this code:</p>
          <div className="gate-code">{code}</div>
          <p className="muted">The code changes every hour. After it is approved, reload this page.</p>
        </> : <p>Reload the page to get a code.</p>}
        <button onClick={() => location.reload()}>Reload</button>
      </div>
    </div>
  );
}
