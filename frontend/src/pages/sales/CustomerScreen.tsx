// Customer display (Setup → Features → Customer display): the screen facing the customer, opened as a second
// window (#customer-screen) on the till's computer. The till sends the bill over a BroadcastChannel in the same
// browser, so it updates instantly and needs no server; the server only gives the waiting screen's data.
import { useEffect, useRef, useState } from 'react';
import { api, tillId, tk } from '../../app/api';

export type DisplayState = {
  mode: 'idle' | 'bill' | 'paid' | 'held';
  at?: number;                       // when a paid / held moment started (it ends by itself)
  lines: { name: string; options?: string; cat?: string; qty: number; unit: string; amount: number; offer?: { label: string; off: number } }[];
  saved: number; total: number; credit: number; due: number; subtotal?: number; vat?: number; vat_pct?: number;
  customer?: { first: string; points: number | null; worth?: number };
  method_id?: number; method?: string;
  paid?: number; change?: number;
  pay?: { kind: string; given?: number; change?: number; parts?: { id: number; name: string; kind: string; amount: number }[]; points?: number; on_credit?: number; down?: number };
};
type Info = { on: false } | { on: true; shop: string; till: string; open: boolean; offers: { name: string; describe: string }[]; qr: { id: number; name: string; qr: string }[]; methods?: string[];
  rules: { lines: boolean; savings: boolean; name_points: boolean; welcome: string; offers: boolean; offer_seconds: number; clock: boolean; thanks_seconds: number } };

// A soft colour per category, so the list reads at a glance (the same category always gets the same colour).
const TINTS = [['#e3f3ee', '#0f7b5f'], ['#e8eefc', '#3557b7'], ['#fdf0e3', '#a65b12'], ['#f3e8fb', '#7a3fa8'], ['#e6f4f8', '#1d6f86'], ['#fbe9ec', '#a8324a']];
const tint = (k = '') => TINTS[[...k].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % TINTS.length];

const channel = () => new BroadcastChannel(`pos-display-${tillId.get() || '0'}`);

/** Opens the customer screen; on a second monitor when the browser can tell (Chrome asks once). */
export async function openCustomerScreen() {
  let place = 'popup,width=1024,height=700';
  try {
    const w = window as unknown as { getScreenDetails?: () => Promise<{ screens: { isPrimary: boolean; availLeft: number; availTop: number; availWidth: number; availHeight: number }[] }> };
    const other = (await w.getScreenDetails?.())?.screens.find((s) => !s.isPrimary);
    if (other) place = `popup,left=${other.availLeft},top=${other.availTop},width=${other.availWidth},height=${other.availHeight}`;
  } catch { /* not allowed: opens beside the till; drag it over once */ }
  window.open(`${location.pathname}#customer-screen`, 'pos-customer-screen', place);
}

/** The till's side: sends every change, answers the screen's hello, and tells whether a screen is listening. */
export function useCustomerScreen(on: boolean, state: DisplayState) {
  const ch = useRef<BroadcastChannel | null>(null);
  const last = useRef(state);
  last.current = state;
  const [heard, setHeard] = useState(0);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const c = channel(); ch.current = c;
    c.onmessage = (e) => { if (e.data?.t === 'hello') { setHeard(Date.now()); c.postMessage({ t: 'state', s: last.current }); } };
    c.postMessage({ t: 'state', s: last.current });
    const tick = setInterval(() => setNow(Date.now()), 4000);
    return () => { c.close(); ch.current = null; clearInterval(tick); };
  }, [on]);
  const key = JSON.stringify(state);
  useEffect(() => { ch.current?.postMessage({ t: 'state', s: state }); }, [key]);
  return on && now - heard < 8000; // connected
}

export function CustomerScreen() {
  const [info, setInfo] = useState<Info | null>(null);
  const [s, setS] = useState<DisplayState | null>(null);
  const [heardAt, setHeardAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [slide, setSlide] = useState(0);
  useEffect(() => {
    document.title = 'Customer screen';
    const load = () => api<Info>('/customer-display').then(setInfo).catch(() => {});
    load();
    const c = channel();
    c.onmessage = (e) => { if (e.data?.t === 'state') { setS(e.data.s); setHeardAt(Date.now()); } };
    const hello = () => c.postMessage({ t: 'hello' });
    hello();
    const h = setInterval(hello, 3000), l = setInterval(load, 60_000), t = setInterval(() => setNow(Date.now()), 1000);
    return () => { c.close(); clearInterval(h); clearInterval(l); clearInterval(t); };
  }, []);
  const R = info?.on ? info.rules : null;
  useEffect(() => {
    if (!R?.offers) return;
    const t = setInterval(() => setSlide((n) => n + 1), R.offer_seconds * 1000);
    return () => clearInterval(t);
  }, [R?.offers, R?.offer_seconds]);

  if (!info) return <div className="cs" />;
  if (!info.on) return <div className="cs"><div className="cs-full"><h1>Customer screen is off</h1><p>Turn it on in Setup → Features.</p></div></div>;
  const r = info.rules;
  // No word from the till for a while (closed or crashed): show the waiting screen, never an old bill.
  const live = s && now - heardAt < 10_000 ? s : null;
  const moment = live && (live.mode === 'paid' || live.mode === 'held') && now - (live.at ?? 0) < r.thanks_seconds * 1000 ? live : null;
  const bill = live?.mode === 'bill' && live.lines.length ? live : null;
  const d = new Date(now);
  const head = (
    <header className="cs-head">
      <div className="cs-mark" aria-hidden="true">{info.shop.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase()}</div>
      <div><div className="cs-name">{info.shop}</div><div className="cs-sub">{info.till}</div></div>
      {r.clock && <div className="cs-clock">{d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
        <small>{d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</small></div>}
    </header>
  );
  const offers = r.offers ? info.offers : [];
  const offerCard = offers.length > 0 && (
    <div className="cs-card">
      <div className="cs-offer" key={slide}><small>Today's offer</small><b>{offers[slide % offers.length].name}</b><span>{offers[slide % offers.length].describe}</span></div>
      {offers.length > 1 && <div className="cs-dots" aria-hidden="true">{offers.map((_, i) => <i key={i} className={i === slide % offers.length ? 'on' : ''} />)}</div>}
    </div>
  );

  if (moment) return (
    <div className="cs">{head}
      <div className="cs-full">
        {moment.mode === 'paid' ? <>
          <div className="cs-tick" aria-hidden="true"><svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg></div>
          <h1>Thank you{r.name_points && moment.customer ? `, ${moment.customer.first}` : ''}</h1>
          <div className="cs-paid">
            <div><span>Total</span><b>{tk(moment.total)}</b></div>
            <div><span>Paid</span><b>{tk(moment.paid ?? moment.total)}</b></div>
            {(moment.change ?? 0) > 0 && <div className="chg"><span>Your change</span><b>{tk(moment.change!)}</b></div>}
          </div>
          {r.name_points && moment.customer?.points != null && <p>You now have {moment.customer.points} points</p>}
          <p>Please come again</p>
        </> : <><h1>Next customer, please</h1><p>{r.welcome}</p></>}
      </div>
    </div>
  );

  if (bill) {
    const qr = bill.due > 0 && ['mobile', 'bank'].includes(bill.pay?.kind ?? '') ? info.qr.find((q) => q.id === bill.method_id) : undefined;
    const count = bill.lines.reduce((t, l) => t + (Number.isInteger(l.qty) ? l.qty : 1), 0);
    const rows = bill.lines.map((l, i) => ({ ...l, n: i + 1 })).reverse(); // the newest scan on top
    const c = bill.customer && r.name_points ? bill.customer : undefined;
    return (
      <div className="cs">{head}
        <div className="cs-body">
          <section className="cs-card cs-list">
            <h2>{c ? <span>Hello, <span className="cs-hi">{c.first}</span></span> : 'Your items'}<small>{bill.lines.length} line{bill.lines.length === 1 ? '' : 's'} · {count} pcs</small></h2>
            {r.lines ? <ul className="cs-lines">{rows.map((l, i) => {
              const [bg, fg] = tint(l.cat);
              return (
                <li key={`${l.n}-${l.name}`} className={i === 0 ? 'new' : ''}>
                  <span className="av" style={{ background: bg, color: fg }} aria-hidden="true">{l.name.trim()[0]?.toUpperCase()}</span>
                  <span className="nm"><b>{l.name}</b>{l.options && <em> {l.options}</em>}
                    <small>{l.qty} {l.unit} × {tk(l.amount / l.qty)}{l.offer && <span className="off">{l.offer.label} − {tk(l.offer.off)}</span>}</small></span>
                  <b className="amt">{tk(l.amount)}</b>
                </li>);
            })}</ul>
              : <p className="cs-sub">The cashier is scanning your items.</p>}
            <div className="cs-sums">
              <div><span>Subtotal</span><b>{tk(bill.subtotal ?? bill.total)}</b></div>
              {r.savings && bill.saved > 0 && <div className="good"><span>Savings</span><b>− {tk(bill.saved)}</b></div>}
              {(bill.vat ?? 0) > 0 && <div><span>VAT {bill.vat_pct}%</span><b>{tk(bill.vat!)}</b></div>}
              {bill.credit > 0 && <div><span>Returned items</span><b>− {tk(bill.credit)}</b></div>}
            </div>
          </section>
          <div className="cs-side">
            <section className={'cs-pay' + (qr ? ' has-qr' : '')} aria-live="polite">
              <span className="lbl">{bill.credit > 0 ? 'Still to pay' : 'Total to pay'}</span>
              <span className="amt">{tk(bill.due)}</span>
              {r.savings && bill.saved > 0 && <span className="cs-saved">You save {tk(bill.saved)} today</span>}
              {bill.method && bill.due > 0 && <div className="row2"><span>Paying by</span><b>{bill.method}</b></div>}
              {(bill.pay?.points ?? 0) > 0 && <div className="row2"><span>Points used</span><b>− {tk(bill.pay!.points!)}</b></div>}
              {bill.due > 0 && payPart(bill, info.qr)}
            </section>
            {c?.points != null && !qr && (
              <section className="cs-card cs-points">
                <span className="star" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6L2.5 9.4l6.6-.8z" /></svg></span>
                <div><b>{c.points.toLocaleString()} points</b><small>{c.worth ? `Worth ${tk(c.worth)} on your next bill` : 'Loyalty points'}</small></div>
              </section>
            )}
            {!qr && offerCard}
            {!qr && (info.methods?.length ?? 0) > 1 && (
              <section className="cs-card cs-ways">
                <small>Ways to pay</small>
                <div>{info.methods!.map((m) => <span key={m} className={m === bill.method ? 'on' : ''}>{m}</span>)}</div>
              </section>
            )}
            <p className="cs-note">Please check each item as it is scanned</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="cs">{head}
      <div className={'cs-idle' + (info.open && offerCard ? '' : ' solo')}>
        <div className="cs-hello">
          <h1>{info.open ? r.welcome : 'This counter is closed'}</h1>
          <p className={info.open ? '' : 'cs-closed'}>{info.open ? 'Your items and the total will show here' : 'Please use another counter'}</p>
        </div>
        {info.open && offerCard}
      </div>
    </div>
  );
}

const CARD = <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="2" /><path d="M2.5 9.5h19M6 15h4" /></svg>;

/** What the customer does to pay: scan a QR, use the card machine, or see their change while the cashier types. */
function payPart(bill: DisplayState, qrs: { id: number; name: string; qr: string }[]) {
  const p = bill.pay;
  if (!p) return null;
  const qrOf = (id?: number) => qrs.find((q) => q.id === id);
  const scan = (name: string, amount: number, img?: string) => img
    ? <figure className="cs-qr"><figcaption>Scan with {name}</figcaption><img src={img} alt={`${name} QR code`} /><small>Pay exactly <b>{tk(amount)}</b>, then show the cashier</small></figure>
    : <div className="cs-step"><b>Pay {tk(amount)} by {name}</b><small>Then show the cashier the confirmation</small></div>;
  const cashBox = (given: number, change: number) => change >= 0
    ? <div className="cs-cash"><div><span>You gave</span><b>{tk(given)}</b></div><div className="chg"><span>Your change</span><b>{tk(change)}</b></div></div>
    : <div className="cs-cash short"><div><span>You gave</span><b>{tk(given)}</b></div><div className="chg"><span>Still short</span><b>{tk(-change)}</b></div></div>;
  if (p.kind === 'cash') return p.given ? cashBox(p.given, p.change ?? 0) : null;
  if (p.kind === 'card') return <div className="cs-step cs-card-pay">{CARD}<div><b>Tap, insert or swipe your card</b><small>On the card machine · {tk(bill.due)}</small></div></div>;
  if (p.kind === 'mobile' || p.kind === 'bank') return scan(bill.method ?? '', bill.due, qrOf(bill.method_id)?.qr);
  if (p.kind === 'credit') return <div className="cs-step"><b>Added to your account: {tk(p.on_credit ?? bill.due)}</b>{p.given ? <small>Paid now {tk(p.given)}</small> : null}</div>;
  if (p.kind === 'kisti') return <div className="cs-step"><b>Installments: {tk(p.on_credit ?? 0)}</b><small>Paid now {tk(p.down ?? 0)}</small></div>;
  if (p.kind === 'split' && p.parts?.length) {
    const cashGiven = p.parts.filter((x) => x.kind === 'cash').reduce((t, x) => t + x.amount, 0);
    const paid = p.parts.reduce((t, x) => t + x.amount, 0);
    const other = p.parts.find((x) => x.kind === 'mobile' || x.kind === 'bank');
    return <>
      <div className="cs-parts">{p.parts.map((x, i) => <div key={i}><span>{x.name}</span><b>{tk(x.amount)}</b></div>)}</div>
      {other && scan(other.name, other.amount, qrOf(other.id)?.qr)}
      {cashGiven > 0 && paid >= bill.due && paid - bill.due > 0 && <div className="cs-cash"><div className="chg"><span>Your change</span><b>{tk(Math.round((paid - bill.due) * 100) / 100)}</b></div></div>}
      {paid < bill.due && <div className="cs-cash short"><div className="chg"><span>Still to pay</span><b>{tk(Math.round((bill.due - paid) * 100) / 100)}</b></div></div>}
    </>;
  }
  return null;
}
