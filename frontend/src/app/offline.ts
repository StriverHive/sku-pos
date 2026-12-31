// Offline till, on the counter: is the server reachable, the copy of what the till needs, and bills made while it
// was not. Bills are kept twice (IndexedDB and localStorage) and sent oldest first as soon as the server answers.
import { useEffect, useState } from 'react';

const PING_MS = 5000, PING_TIMEOUT = 3000, DOWN_AFTER = 2, UP_AFTER = 3, KEEP_SENT_DAYS = 7;
/** Setup → Features → Offline till; the till sends its own from /api/till. */
export type OfflineRules = { hours: number; bills: number };
/** The page can open again without the server (kept by the service worker): reloading is then safe. */
export const reloadSafe = () => !!navigator.serviceWorker?.controller;

// ---------- IndexedDB (two stores: the copy, and bills) ----------
let dbp: Promise<IDBDatabase> | null = null;
const db = () => dbp ??= new Promise((ok, bad) => {
  const r = indexedDB.open('sku-pos-offline', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('copy'); r.result.createObjectStore('bills', { keyPath: 'id' }); };
  r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error);
});
const run = <T>(store: string, mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest) =>
  db().then((d) => new Promise<T>((ok, bad) => { const q = f(d.transaction(store, mode).objectStore(store)); q.onsuccess = () => ok(q.result as T); q.onerror = () => bad(q.error); }));
export const copyGet = <T>(key: string) => run<T | undefined>('copy', 'readonly', (s) => s.get(key)).catch(() => undefined);
export const copyPut = (key: string, v: unknown) => run('copy', 'readwrite', (s) => s.put(v, key)).catch(() => {});

/** A random bill id. crypto.randomUUID works only on https; counters on the shop network use plain http. */
export const uuid = () => {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

// ---------- Connection ----------
type Conn = { online: boolean; since: number; sending: boolean; waiting: number; problems: number; offset: number; copyAt: number | null };
let conn: Conn = { online: true, since: Date.now(), sending: false, waiting: 0, problems: 0, offset: 0, copyAt: null };
const subs = new Set<(c: Conn) => void>();
const set = (p: Partial<Conn>) => { conn = { ...conn, ...p }; subs.forEach((f) => f(conn)); };
export const getConn = () => conn;
export function useConn() {
  const [c, setC] = useState(conn);
  useEffect(() => { subs.add(setC); return () => { subs.delete(setC); }; }, []);
  return c;
}
/** The server's clock (learned at every ping), so a wrong clock on the counter doesn't matter. */
export const serverNow = () => new Date(Date.now() + conn.offset);
const tillHeaders = () => {
  const n = localStorage.getItem('pos-user') ?? '', t = localStorage.getItem('pos-till') ?? '';
  return { 'x-user-name': encodeURIComponent(n), ...(t ? { 'x-till-id': t } : {}) } as Record<string, string>;
};

let fails = 0, oks = 0, started = false;
async function ping() {
  try {
    const t0 = Date.now();
    const r = await fetch(`/api/ping?waiting=${conn.waiting}`, { headers: tillHeaders(), signal: AbortSignal.timeout(PING_TIMEOUT), cache: 'no-store' });
    if (!r.ok) throw new Error();
    const { now } = await r.json();
    const offset = new Date(now).getTime() - (t0 + Date.now()) / 2;
    fails = 0; oks++;
    if (!conn.online && oks >= UP_AFTER) set({ online: true, since: Date.now(), offset });
    else set({ offset });
    if (conn.online) { void sendWaiting(); void topUpBlocks(); }
  } catch {
    oks = 0; fails++;
    if (conn.online && fails >= DOWN_AFTER) set({ online: false, since: Date.now() });
  }
}
/** A request failed for lack of a connection: count it like a missed ping. */
export function noteNetworkError() { oks = 0; fails = Math.max(fails, DOWN_AFTER); if (conn.online) set({ online: false, since: Date.now() }); }
export function startConn() {
  if (started) return;
  started = true;
  navigator.storage?.persist?.().catch(() => {}); // ask the browser never to clear this storage on its own
  void refreshCount(); void ping();
  setInterval(ping, PING_MS);
}

// ---------- Offline numbers (handed out by the server in advance) ----------
type Block = { prefix: string; next: number; last: number };
const deviceTag = () => {
  let d = localStorage.getItem('pos-device');
  if (!d || !/^[A-Z]{2}$/.test(d)) { d = String.fromCharCode(65 + Math.floor(Math.random() * 26), 65 + Math.floor(Math.random() * 26)); localStorage.setItem('pos-device', d); }
  return d;
};
const blocks = (): Block[] => { try { return JSON.parse(localStorage.getItem('pos-offline-blocks') ?? '[]'); } catch { return []; } };
const saveBlocks = (b: Block[]) => localStorage.setItem('pos-offline-blocks', JSON.stringify(b));
export const numbersLeft = () => blocks().reduce((t, b) => t + b.last - b.next + 1, 0);
let topping = false;
async function topUpBlocks() {
  if (topping || numbersLeft() >= 100) return; // the server hands out 500 at a time
  topping = true;
  try {
    const r = await fetch('/api/offline/block', { method: 'POST', headers: { ...tillHeaders(), 'content-type': 'application/json' }, body: JSON.stringify({ device: deviceTag() }) });
    if (r.ok) { const b = await r.json(); saveBlocks([...blocks(), { prefix: b.prefix, next: b.first_no, last: b.last_no }]); }
  } catch { /* next ping tries again */ } finally { topping = false; }
}
function takeNumber() {
  const bs = blocks().filter((b) => b.next <= b.last);
  if (!bs.length) return null;
  const no = `${bs[0].prefix}-${String(bs[0].next).padStart(5, '0')}`;
  bs[0].next++;
  saveBlocks(bs);
  return no;
}

// ---------- Bills ----------
export type OfflineLine = { variant_unit_id: number; quantity: number; unit_price: number; line_total: number; hand_written?: boolean; label?: string; name: string; options: string; unit: string };
export type OfflineBill = { v: 1; id: string; no: string; sold_at: string; till_id: number; prepared_by: string; lines: OfflineLine[];
  subtotal: number; discount: number; vat: number; total: number; payment_method: string; payments?: { method_id: number; amount: number; reference: string }[];
  cash_received?: number; change: number; customer_id?: number | null; customer_phone?: string; checks: unknown[] };
export type Kept = { id: string; bill: OfflineBill; status: 'waiting' | 'accepted' | 'problem' | 'handled'; problem?: string; notes?: string[]; sent_at?: number };

const MIRROR = 'pos-offline-bills';
const mirror = (): Record<string, OfflineBill> => { try { return JSON.parse(localStorage.getItem(MIRROR) ?? '{}'); } catch { return {}; } };
const setMirror = (m: Record<string, OfflineBill>) => { try { localStorage.setItem(MIRROR, JSON.stringify(m)); } catch { /* full: IndexedDB still has it */ } };

export const allBills = () => run<Kept[]>('bills', 'readonly', (s) => s.getAll()).catch(() => [] as Kept[]);
const putBill = (k: Kept) => run('bills', 'readwrite', (s) => s.put(k));
async function refreshCount() {
  // A bill only in the mirror (the database was wiped) is put back first.
  const have = new Set((await allBills()).map((k) => k.id));
  for (const b of Object.values(mirror())) if (!have.has(b.id)) await putBill({ id: b.id, bill: b, status: 'waiting' }).catch(() => {});
  const all = await allBills();
  const old = Date.now() - KEEP_SENT_DAYS * 86400_000;
  for (const k of all) if (k.status === 'accepted' && (k.sent_at ?? 0) < old) await run('bills', 'readwrite', (s) => s.delete(k.id)).catch(() => {});
  set({ waiting: all.filter((k) => k.status === 'waiting').length, problems: all.filter((k) => k.status === 'problem').length });
}

/** Can this counter take an offline bill now? null = yes, else why not. */
export function offlineBlock(o: { featureOn: boolean; drawerOpen: boolean; rules?: OfflineRules | null }) {
  const L = o.rules ?? { hours: 24, bills: 500 };
  if (!o.featureOn) return 'Offline selling is off (Setup → Features → Offline till)';
  if (!o.drawerOpen) return 'The drawer was not open when the connection was lost; a drawer can only be opened online';
  if (conn.waiting >= L.bills) return `${L.bills} bills are waiting to be sent. Connect to the server to keep selling`;
  if (!conn.online && Date.now() - conn.since > L.hours * 3600_000) return `Offline for more than ${L.hours} hours. Connect to the server to keep selling`;
  if (!numbersLeft()) return 'No offline bill numbers left on this counter. Connect to the server once to get more';
  return null;
}

/** Keeps the bill on the counter (twice) before anything else; returns it with its number. */
export async function keepBill(b: Omit<OfflineBill, 'v' | 'id' | 'no' | 'sold_at'> & { id?: string }) {
  const no = takeNumber();
  if (!no) throw new Error('No offline bill numbers left on this counter');
  const bill: OfflineBill = { ...b, v: 1, id: b.id ?? uuid(), no, sold_at: serverNow().toISOString() };
  setMirror({ ...mirror(), [bill.id]: bill });
  await putBill({ id: bill.id, bill, status: 'waiting' });
  await refreshCount();
  return bill;
}

let sending = false;
export async function sendWaiting() {
  if (sending || !conn.online) return;
  const waiting = (await allBills()).filter((k) => k.status === 'waiting').sort((a, b) => a.bill.sold_at.localeCompare(b.bill.sold_at));
  if (!waiting.length) return;
  sending = true; set({ sending: true });
  try {
    for (let i = 0; i < waiting.length; i += 20) {
      const part = waiting.slice(i, i + 20);
      const bills = part.map((k) => k.bill); // extra fields (names for the receipt) are ignored by the server
      const r = await fetch('/api/offline/sales', { method: 'POST', headers: { ...tillHeaders(), 'content-type': 'application/json' }, body: JSON.stringify({ bills }), signal: AbortSignal.timeout(60_000) });
      if (!r.ok) break;
      const res = await r.json() as { id: string; status: Kept['status'] | 'invalid'; problem?: string; notes?: string[] }[];
      const m = mirror();
      for (const x of res) {
        const k = part.find((p) => p.id === x.id);
        if (!k) continue;
        await putBill({ ...k, status: x.status === 'invalid' ? 'problem' : x.status, problem: x.problem, notes: x.notes, sent_at: Date.now() });
        delete m[x.id];
      }
      setMirror(m);
      await refreshCount();
    }
  } catch { noteNetworkError(); } finally { sending = false; set({ sending: false }); }
}

/** Waiting bills to a file (USB stick, desktop): Setup can load them on any computer. */
export async function saveToFile() {
  const all = (await allBills()).filter((k) => k.status !== 'accepted');
  const blob = new Blob([JSON.stringify({ kind: 'sku-pos-offline-bills', saved_at: new Date().toISOString(), bills: all.map((k) => k.bill) }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `offline-bills-${localStorage.getItem('pos-till') || 'counter'}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return all.length;
}
export const markCopy = () => set({ copyAt: Date.now() });
