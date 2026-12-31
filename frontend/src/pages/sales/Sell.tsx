import { ask, askText, withPin, type TillApproval } from '../../components/Dialog';
import { HeldList, HoldSlip, waited, type Hold, type TillInfo } from './Holds';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  api,
  apiAll,
  qtyText,
  type Sticker,
  ApiError,
  exchange,
  packs,
  payLabel,
  rootOf,
  tk,
  type Category,
  type PendingExchange,
  type Return,
  type Customer,
  type Sale,
  type Settings,
  type Variant,
  type VUnit,
  cur,
  type PayMethod,
  userName,
} from "../../app/api";
import { allBills, getConn, keepBill, offlineBlock, reloadSafe, saveToFile, sendWaiting, startConn, useConn, uuid, type Kept } from "../../app/offline";
import { ReceiptModal } from "../../components/Receipt";
import { CustomerPicker } from "./Customers";
import { TakePayment } from "./TakePayment";
import { openCustomerScreen, useCustomerScreen, type DisplayState } from "./CustomerScreen";
import { needsOf, RestrictedDialog, type Check, type Need } from "./Restricted";
import { KistiPanel, kistiProblem, newKisti, type KistiForm, type KistiRules } from "./Installments";
import { askWeight, checkSticker, ScaleButton, useScale, WeightPad } from "./Weigh";
import { SpotCheck, trustText, type CheckResult, type OpenBasket } from "./ScanGo";

// Items sold by measure (weighing scale): qty is in the smallest unit (g) and the price per kg; hand = weight written
// by hand; label = the scale sticker it came from (its weight and price win); amt = the sticker's price in paisa.
type Line = { v: Variant; unitId: number; qty: number; hand?: boolean; label?: string; amt?: number; stickerPrice?: boolean };
const unitOf = (l: Line) => l.v.units.find((u) => u.id === l.unitId)!;
const isMeasured = (l: Line) => !!l.v.measure && unitOf(l).quantity === 1;
/** A line in paisa, the same way the server works it out (weighed lines rounded by the scale rule). */
const linePaisa = (l: Line, step = 1) => {
  if (l.amt !== undefined) return l.amt;
  const p = Math.round(unitOf(l).selling_price * 100);
  if (!isMeasured(l)) return p * l.qty;
  const x = Math.round(p * l.qty / l.v.measure!.size);
  return step > 1 ? Math.round(x / step) * step : x;
};

// Cheapest way to make `n` pieces from the variant's packs (largest pack first).
function cheaper(n: number, units: VUnit[]) {
  let left = n;
  const mix: { u: VUnit; qty: number }[] = [];
  for (const u of [...units].sort((a, b) => b.quantity - a.quantity)) {
    const q = Math.floor(left / u.quantity);
    if (q) {
      mix.push({ u, qty: q });
      left -= q * u.quantity;
    }
  }
  return { mix, cost: mix.reduce((s, m) => s + m.qty * m.u.selling_price, 0) };
}

type Priced = { lines: { discount: number; label: string | null }[]; applied: { label: string; pieces: number; code?: string | null; amount: number }[];
  total: number; hints: string[]; code: { code: string; ok: boolean; message: string; customer_id: number | null } | null; customer: { id: number; name: string; phone: string } | null };

export function Sell() {
  const [items, setItems] = useState<Variant[]>([]);
  const [cats, setCats] = useState<Category[]>([]);
  const [vatPct, setVatPct] = useState(0);
  const [root, setRoot] = useState(0);
  const [q, setQ] = useState("");
  const [cart, setCart] = useState<Line[]>([]);
  const [discount, setDiscount] = useState("");
  const [method, setMethod] = useState("Cash");
  const [cash, setCash] = useState("");
  // Payment methods (Setup → Payment methods), a reference for card/mobile, and split payment rows.
  const [pms, setPms] = useState<PayMethod[]>([]);
  const [ref, setRef] = useState("");
  const [split, setSplit] = useState<{ id: number; amount: string; ref: string }[]>([]);
  useEffect(() => { api<PayMethod[]>("/payment-methods").then(setPms).catch(() => {}); }, []);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [takePay, setTakePay] = useState(false);
  // Loyalty points of the picked customer, and whether the cashier is using them on this bill.
  const [pts, setPts] = useState<{ points: number; rules: { on: boolean; value: number; min: number } } | null>(null);
  const [usePts, setUsePts] = useState(false);
  const [kRules, setKRules] = useState<KistiRules | null>(null);
  const [kf, setKf] = useState<KistiForm | null>(null);
  useEffect(() => { api<KistiRules>("/kisti/settings").then(setKRules).catch(() => {}); }, []);
  // Offers engine: the server prices the cart (offers, personal discount, promo code); the till only shows it.
  const [promo, setPromo] = useState("");
  const [promoIn, setPromoIn] = useState("");
  const [offer, setOffer] = useState<Priced | null>(null);
  const [manualOk, setManualOk] = useState(false);
  useEffect(() => { api<{ manual_with_offers: boolean }>("/offers-settings").then((r) => setManualOk(r.manual_with_offers)).catch(() => {}); }, []);
  useEffect(() => {
    setPts(null); setUsePts(false);
    if (customer) api<typeof pts>(`/customers/${customer.id}/points`).then(setPts).catch(() => {});
  }, [customer?.id]);
  const [err, setErr] = useState("");
  const [receipt, setReceipt] = useState<Sale | null>(null);
  // Customer display: a short "Thank you" or "Next customer" moment after a sale or a hold.
  const [moment, setMoment] = useState<Partial<DisplayState> | null>(null);
  const [refunded, setRefunded] = useState(0);
  const [ex, setEx] = useState<PendingExchange | null>(exchange.pending);
  const dropExchange = () => {
    exchange.pending = null;
    setEx(null);
  };
  const search = useRef<HTMLInputElement>(null);
  const [till, setTill] = useState<TillInfo | null>(null);
  // What this counter can sell: its own store's stock (a sale takes it from there). Other stores show as a note.
  const here = (v: Variant) => till?.warehouse_id ? (v.stores?.find((x) => x.warehouse_id === till.warehouse_id)?.quantity ?? 0) : v.stock_quantity;
  const elsewhere = (v: Variant) => (v.stores ?? []).filter((x) => x.warehouse_id !== till?.warehouse_id && x.quantity > 0);
  const [held, setHeld] = useState(0);
  const [heldOld, setHeldOld] = useState(0); // waiting longer than Unpaid bill control's flag time
  const [showHeld, setShowHeld] = useState(false);
  const [slip, setSlip] = useState<Hold | null>(null);
  const [note, setNote] = useState("");
  // Scan as you shop: the basket this bill pays, and whether its spot check panel is showing.
  const [basket, setBasket] = useState<OpenBasket | null>(null);
  const [spot, setSpot] = useState(false);
  const fullCheck = !!basket && basket.check.kind === "full" && !basket.check.done;
  const countHeld = () => api<Hold[]>("/holds").then((h) => { setHeld(h.length); setHeldOld(till?.unpaid ? h.filter((x) => waited(x) > till.unpaid!.flag_minutes).length : 0); }).catch(() => {});

  const load = () => apiAll<Variant>("/variants?q=").then(setItems);
  // Offline till: the connection, this bill's id (the same id however many times it is sent) and the waiting bills.
  const conn = useConn();
  const billId = useRef(uuid());
  const [showWaiting, setShowWaiting] = useState(false);
  const [offPhone, setOffPhone] = useState(""); // offline: the customer's phone, for points when the bill arrives
  // One till per browser: a second tab would take the same offline numbers' turn and keep its own bills.
  const [otherTab, setOtherTab] = useState(false);
  useEffect(() => {
    const ch = new BroadcastChannel("sku-pos-till");
    ch.onmessage = (e) => { if (e.data === "hello") ch.postMessage("here"); else if (e.data === "here") setOtherTab(true); };
    ch.postMessage("hello");
    return () => ch.close();
  }, []);
  useEffect(() => { startConn(); }, []);
  useEffect(() => { if (conn.online) load(); }, [conn.online]);
  useEffect(() => {
    // While offline a reload would lose the page (no server to load it from): F5 / Ctrl+R are stopped, closing asks.
    const key = (e: KeyboardEvent) => { if (!getConn().online && !reloadSafe() && (e.key === "F5" || (e.ctrlKey && e.key.toLowerCase() === "r"))) { e.preventDefault(); setErr("Offline: reloading now would close the till. Wait for the connection to come back"); } };
    const leave = (e: BeforeUnloadEvent) => { if (!reloadSafe() && (!getConn().online || getConn().waiting)) e.preventDefault(); };
    addEventListener("keydown", key); addEventListener("beforeunload", leave);
    return () => { removeEventListener("keydown", key); removeEventListener("beforeunload", leave); };
  }, []);
  useEffect(() => {
    load();
    api<Category[]>("/categories").then(setCats);
    // This counter's VAT rate (its branch may have its own) and hold rules.
    api<TillInfo>("/till").then((t) => { setTill(t); setVatPct(t.vat_percent); }).catch(() => api<Settings>("/settings").then((s) => setVatPct(s.vat_percent)));
    countHeld();
    const t = setInterval(countHeld, 20_000);
    return () => clearInterval(t);
  }, []);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return items.filter(
      (v) =>
        (!root || rootOf(v.category_id, cats) === root) &&
        (!t ||
          `${v.product_name} ${v.options} ${v.sku}`.toLowerCase().includes(t)),
    );
  }, [items, cats, root, q]);

  // Pieces already in the bill for a variant, so tiles and + buttons respect stock.
  const inCart = (id: number, except = -1) =>
    cart.reduce(
      (s, l, i) =>
        s + (l.v.id === id && i !== except ? l.qty * unitOf(l).quantity : 0),
      0,
    );

  // Restricted items (Setup → Features): answers given on this bill (age, prescription, buyer), sent with the sale.
  const checksRef = useRef<Check[]>([]);
  const [rq, setRq] = useState<{ v: Variant; need: Need[]; age: number; done: (a: Check[] | null) => void } | null>(null);
  const askRestricted = (v: Variant, need: Need[], age: number) =>
    new Promise<Check[] | null>((done) => setRq({ v, need, age, done: (a) => { setRq(null); done(a); } }));
  // Asks what the item needs; false = not sold (refusals are kept in Approvals).
  const restrictedOk = async (v: Variant, extra = 0) => {
    const R = till?.restricted;
    const n = needsOf(R, v, checksRef.current);
    if (n.stop) { setErr(n.stop); return false; }
    const lim = R?.types.qty ? v.restrict?.qty : undefined;
    if (lim && inCart(v.id) + extra > lim) { setErr(`${v.product_name}: at most ${lim} on one bill`); return false; }
    if (!n.need.length) return true;
    const a = await askRestricted(v, n.need, n.age);
    if (!a) {
      api("/restricted/refuse", { variant_id: v.id, need: n.need, reason: "" }).catch(() => {});
      setErr(`${v.product_name} not sold`);
      return false;
    }
    checksRef.current = [...checksRef.current, ...a.map((k) => (k.type === "age" && !R!.once_per_bill ? { ...k, variant_id: v.id } : k))];
    return true;
  };

  const add = async (v: Variant, unitId: number) => {
    const u = v.units.find((x) => x.id === unitId)!;
    // Sold by measure: how much, from the scale or written by hand. Each weighing is its own line.
    if (v.measure && u.quantity === 1) {
      const w = await askWeight(v);
      if (!w) return;
      if (inCart(v.id) + w.qty > here(v)) return setErr(`Only ${qtyText(here(v), v.measure)} of ${v.product_name} in stock`);
      if (!(await restrictedOk(v, w.qty))) return;
      setErr("");
      setCart((c) => [...c, { v, unitId, qty: w.qty, hand: w.hand }]);
      return;
    }
    if (inCart(v.id) + u.quantity > here(v))
      return setErr(
        `Only ${packs(here(v), v.units)} of ${v.product_name} ${v.options} in stock`,
      );
    if (!(await restrictedOk(v, u.quantity))) return;
    setErr("");
    setCart((c) => {
      const i = c.findIndex((l) => l.v.id === v.id && l.unitId === unitId);
      return i < 0
        ? [...c, { v, unitId, qty: 1 }]
        : c.map((l, j) => (j === i ? { ...l, qty: l.qty + 1 } : l));
    });
  };

  const scan = async () => {
    if (!q.trim()) return;
    // A Scan & go basket's barcode (SG123) shown on the shopper's phone; in a full check it is just an item scan.
    if (/^SG\d+$/i.test(q.trim())) {
      const code = q.trim();
      setQ("");
      return openBasket({ code });
    }
    // A hold slip's barcode: H-M-2026-00007.
    if (/^H-[A-Z0-9]+-\d{4}-\d{5}$/i.test(q.trim())) {
      const no = q.trim();
      setQ("");
      return recall({ hold_no: no });
    }
    if (shown.length === 1) {
      add(shown[0], shown[0].units[0].id);
      setQ("");
      return;
    }
    try {
      const r = await api<{ variant: Variant; variant_unit_id: number; sticker?: Sticker }>(
        `/lookup/${encodeURIComponent(q.trim())}`,
      );
      setQ("");
      if (r.sticker) return addSticker(r.variant, r.sticker);
      add(r.variant, r.variant_unit_id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 0 && offlineScan(q.trim())) return;
      if (!shown.length) setErr((e as Error).message);
    }
  };
  // No server: an item's own barcode from this counter's copy, or a label scale's EAN-13 sticker read here
  // the same way the server reads it. Our numbered stickers (W…) need the server (each may sell only once).
  const offlineScan = (code: string) => {
    for (const v of items) { const u = v.units.find((x) => x.barcode === code); if (u) { setQ(""); add(v, u.id); return true; } }
    const R = till?.scale;
    if (/^W\d+$/i.test(code)) { setQ(""); setErr("Numbered stickers from the Weigh & label counter need the server. Weigh the item here instead"); return true; }
    if (!R || !(R.ways.sticker || R.ways.station) || !/^\d{13}$/.test(code) || !code.startsWith(R.prefix)) return false;
    setQ("");
    const check = String((10 - ([...code.slice(0, 12)].reduce((t, ch, i) => t + Number(ch) * (i % 2 ? 3 : 1), 0) % 10)) % 10);
    if (check !== code[12]) { setErr(`Sticker ${code}: the last digit does not match. Scan it again`); return true; }
    const sc = code.slice(R.prefix.length, R.prefix.length + R.code_len), value = Number(code.slice(R.prefix.length + R.code_len, 12));
    const v = items.find((x) => x.measure && x.is_active && (x.scale_code ?? "").replace(/^0+/, "") === sc.replace(/^0+/, ""));
    const u = v?.units.find((x) => x.quantity === 1);
    if (!v || !u) { setErr(`No item has scale code ${sc}`); return true; }
    if (!value) { setErr(`Sticker ${code} shows nothing weighed`); return true; }
    const per = v.measure!.size, price = Math.round(u.selling_price * 100);
    const quantity = R.carries === "weight" ? value : Math.max(1, Math.round(value * per / Math.max(1, price)));
    const raw = Math.round(price * quantity / per), today = R.rounding > 1 ? Math.round(raw / R.rounding) * R.rounding : raw;
    const printed = R.carries === "price" ? value : null;
    addSticker(v, { code, kind: "scale", variant_unit_id: u.id, variant_id: v.id, quantity, amount: printed ?? today, today, printed, label_id: null, text: "" });
    return true;
  };

  // A scale sticker: the item, weight and price come from the code. The same sticker twice warns or is refused.
  const addSticker = async (v: Variant, st: Sticker) => {
    const R = till?.scale;
    if (cart.some((l) => l.label === st.code)) {
      if (st.kind === "ours" || R?.twice !== "warn") return setErr(`Sticker ${st.code} is already on this bill`);
      if (!(await ask(`Sticker ${st.code} is already on this bill. Add it again (two bags of the same weight)?`, { ok: "Add again" }))) return;
    }
    if (inCart(v.id) + st.quantity > here(v)) return setErr(`Only ${qtyText(here(v), v.measure)} of ${v.product_name} in stock`);
    let stickerPrice = false;
    if (R?.price_wins === "ask" && st.printed !== null && st.printed !== st.today)
      stickerPrice = await ask(`${v.product_name}: the sticker says ${tk(st.printed / 100)}, today's price makes it ${tk(st.today / 100)}. Charge the sticker price?`, { ok: "Sticker price" });
    if (!(await restrictedOk(v, st.quantity))) return;
    setErr("");
    setCart((c) => [...c, { v, unitId: st.variant_unit_id, qty: st.quantity, label: st.code, amt: stickerPrice ? st.printed! : st.amount, stickerPrice }]);
  };
  const scale = useScale(till?.scale);
  // A weighed line: weigh again (the old amount is taken off like a removed item).
  const reweigh = async (i: number) => {
    const l = cart[i];
    if (l.label) return setErr("A sticker line keeps the sticker's weight. Remove it to weigh again");
    const w = await askWeight(l.v, l.qty);
    if (!w || w.qty === l.qty) return;
    const was = linePaisa(l, step) / 100, now = linePaisa({ ...l, qty: w.qty }, step) / 100;
    if (now < was && !(await guardCut("remove_item", was - now, `${l.v.product_name}: ${qtyText(l.qty, l.v.measure)} → ${qtyText(w.qty, l.v.measure)}`))) return;
    if (inCart(l.v.id, i) + w.qty > here(l.v)) return setErr(`Only ${qtyText(here(l.v), l.v.measure)} in stock`);
    setCart((c) => c.map((x, j) => (j === i ? { ...x, qty: w.qty, hand: w.hand } : x)));
  };
  const step = till?.scale?.rounding ?? 1;

  // Manager approval at the till (Setup → Rules): taking something off the bill may be recorded or need the PIN.
  const pinKeep = useRef<TillApproval | null>(null);
  const keep = () => (till?.guard?.whole_bill ? pinKeep : undefined);
  const guardCut = async (action: "remove_item" | "clear_bill", value: number, detail: string) => {
    if ((till?.guard?.modes[action] ?? "free") === "free" || value <= 0) return true;
    // Unpaid bill control: the cashier says why a bill with items is cleared.
    let reason = "";
    if (action === "clear_bill" && till?.guard?.reason_required) {
      const why = await askText(`Clear this bill (${detail}, ${tk(value)})? Reason`, "", { ok: "Clear bill", placeholder: "e.g. Customer left" });
      if (why === null) return false;
      reason = why;
    }
    try { return (await withPin((approval) => api("/till-guard", { action, value, detail, reason, approval }), keep())) !== null; }
    catch (e) { setErr((e as Error).message); return false; }
  };

  const setQty = async (i: number, qty: number) => {
    const l = cart[i];
    if (isMeasured(l) && qty > 0) return reweigh(i);
    if (isMeasured(l)) { // removing a weighed line
      if (!(await guardCut("remove_item", linePaisa(l, step) / 100, `${l.v.product_name}: ${qtyText(l.qty, l.v.measure)}`))) return;
      return setCart((c) => c.filter((_, j) => j !== i));
    }
    if (qty < l.qty && !(await guardCut("remove_item", unitOf(l).selling_price * (l.qty - Math.max(qty, 0)),
      `${l.v.product_name}${l.v.options ? ` ${l.v.options}` : ""}: ${l.qty} → ${Math.max(qty, 0)} ${unitOf(l).unit}`))) return;
    const max = Math.floor(
      (here(l.v) - inCart(l.v.id, i)) / unitOf(l).quantity,
    );
    const lim = till?.restricted?.types.qty ? l.v.restrict?.qty : undefined;
    if (lim && qty > l.qty && inCart(l.v.id, i) + qty * unitOf(l).quantity > lim)
      return setErr(`${l.v.product_name}: at most ${lim} on one bill`);
    if (qty > max)
      setErr(`Only ${packs(here(l.v), l.v.units)} in stock`);
    else setErr("");
    setCart((c) =>
      qty < 1
        ? c.filter((_, j) => j !== i)
        : c.map((x, j) => (j === i ? { ...x, qty: Math.min(qty, max) } : x)),
    );
  };

  const cartKey = cart.map((l) => `${l.unitId}x${l.qty}`).join(",");
  useEffect(() => {
    if (!cart.length) { setOffer(null); return; }
    const t = setTimeout(() => {
      api<Priced>("/offers/price", { lines: cart.map((l) => ({ variant_unit_id: l.unitId, quantity: l.qty })), customer_id: customer?.id, promo_code: promo || undefined })
        .then((p) => { setOffer(p); if (p.customer && !customer) setCustomer(p.customer as Customer); })
        .catch(() => setOffer(null));
    }, 250);
    return () => clearTimeout(t);
  }, [cartKey, customer?.id, promo]);
  const offerOff = offer && offer.lines.length === cart.length ? offer.total : 0;
  const manualLocked = offerOff > 0 && !manualOk;

  // Same whole-cent steps as the server's createSale, so the screen, the receipt and the books always agree.
  const c = (n: number) => Math.round(n * 100);
  const subC = cart.reduce((s, l) => s + linePaisa(l, step), 0);
  const discC = Math.min(c(offerOff) + (manualLocked ? 0 : c(Number(discount) || 0)), subC);
  const vatC = Math.round((subC - discC) * vatPct / 100);
  const subtotal = subC / 100, disc = discC / 100, vat = vatC / 100, total = (subC - discC + vatC) / 100;
  const credit = ex?.credit ?? 0;
  const canUse = pts && pts.rules.on ? Math.min(pts.points, Math.floor(Math.max(0, total - credit) / pts.rules.value)) : 0;
  const ptsUsed = usePts && pts && canUse >= pts.rules.min && canUse > 0 ? canUse : 0;
  const ptsTk = pts ? Math.round(ptsUsed * pts.rules.value * 100) / 100 : 0;
  const due = Math.max(0, Math.round((total - credit - ptsTk) * 100) / 100);
  const giveBack = Math.max(0, Math.round((credit - total) * 100) / 100);
  const kisti = method === "Kisti" && kRules && kf && customer ? kf : null;
  const kistiWhy = kisti ? kistiProblem(kRules!, kisti, due, customer!) : "";
  const onCredit =
    method === "Credit"
      ? Math.max(0, Math.round((due - (Number(cash) || 0)) * 100) / 100)
      : kisti
        ? Math.max(0, Math.round((due - (Number(kisti.down) || 0)) * 100) / 100)
        : 0;
  const pm = pms.find((m) => m.name === method);
  const [qrs, setQrs] = useState<Record<number, string | null>>({});
  useEffect(() => { if (pm?.has_qr && !(pm.id in qrs)) api<{ qr: string | null }>(`/payment-methods/${pm.id}/qr`).then((r) => setQrs((q) => ({ ...q, [pm.id]: r.qr }))).catch(() => {}); }, [pm?.id]);
  const isCash = method === "Cash" || pm?.kind === "cash";
  const kindOf = (id: number) => pms.find((m) => m.id === id);
  const splitPaid = split.reduce((t, r) => t + (Number(r.amount) || 0), 0);
  const splitOther = split.reduce((t, r) => t + (kindOf(r.id)?.kind === "cash" ? 0 : Number(r.amount) || 0), 0);
  const splitLeft = Math.round((due - splitPaid) * 100) / 100;
  const splitWhy = method !== "Split" || due === 0 ? ""
    : split.some((r) => !(Number(r.amount) > 0)) ? "Enter an amount on every row"
    : splitOther > due ? "Card, mobile and bank can't pay more than is due; only cash gives change"
    : splitLeft > 0 ? `Still due ${tk(splitLeft)}`
    : split.some((r) => kindOf(r.id)?.ref_rule === "required" && !r.ref.trim()) ? "Enter the reference for each card or mobile payment" : "";
  const refWhy = pm && pm.kind !== "cash" && pm.ref_rule === "required" && due > 0 && !ref.trim() ? `Enter the ${pm.name} reference` : "";
  const change = due === 0 || method === "Credit" || method === "Kisti" ? 0 : method === "Split" ? Math.round((splitPaid - due) * 100) / 100 : isCash ? Number(cash) - due : 0;
  const startSplit = () => {
    const c0 = pms.find((m) => m.kind === "cash"), o = pms.find((m) => m.kind !== "cash");
    setSplit([c0, o].filter(Boolean).map((m) => ({ id: m!.id, amount: "", ref: "" })));
  };
  const quick = [
    ...new Set([
      due,
      Math.ceil(due / 100) * 100,
      Math.ceil(due / 500) * 500,
      Math.ceil(due / 1000) * 1000,
    ]),
  ].filter((x) => x > 0);

  const screenOn = !!till?.features?.customer_display;
  const shown2: DisplayState = moment && !cart.length ? { lines: [], saved: 0, total: 0, credit: 0, due: 0, mode: "idle", ...moment }
    : {
      mode: cart.length ? "bill" : "idle", saved: disc, total, credit, due, subtotal, vat, vat_pct: vatPct,
      lines: cart.map((l, i) => ({ name: l.v.product_name, options: l.v.options, cat: l.v.category_name, qty: isMeasured(l) ? Number((l.qty / l.v.measure!.size).toFixed(3)) : l.qty, unit: isMeasured(l) ? l.v.measure!.code.toLowerCase() : unitOf(l).unit, amount: linePaisa(l, step) / 100,
        offer: offer?.lines[i]?.discount ? { label: offer.lines[i].label ?? "Offer", off: offer.lines[i].discount } : undefined })),
      customer: customer ? { first: customer.name.split(" ")[0], points: pts?.points ?? null, worth: pts?.rules.on ? Math.floor((pts.points ?? 0) * pts.rules.value) : undefined } : undefined,
      method: method === "Kisti" ? "Installments" : method, method_id: pm?.id,
      // How the customer is paying, so the screen can show the QR, the card prompt or the change as it is typed.
      pay: {
        kind: method === "Split" ? "split" : method === "Credit" ? "credit" : kisti ? "kisti" : isCash ? "cash" : pm?.kind ?? "cash",
        given: isCash && cash ? Number(cash) || 0 : undefined, change: isCash && cash ? Math.round(change * 100) / 100 : undefined,
        parts: method === "Split" ? split.filter((r) => Number(r.amount) > 0).map((r) => ({ id: r.id, name: kindOf(r.id)?.name ?? "", kind: kindOf(r.id)?.kind ?? "cash", amount: Number(r.amount) })) : undefined,
        points: ptsTk || undefined, on_credit: onCredit || undefined, down: kisti ? Number(kisti.down) || 0 : undefined,
      },
    };
  const screenLive = useCustomerScreen(screenOn, shown2);

  const lineBody = (l: Line) => ({ variant_unit_id: l.unitId, quantity: l.qty,
    ...(isMeasured(l) ? (l.label ? { label: l.label, sticker_price: l.stickerPrice || undefined } : { hand_written: l.hand !== false }) : {}) });
  const pay = async (
    flags: { confirm_expired?: boolean; confirm_credit?: boolean; approval?: TillApproval } = {},
  ): Promise<void> => {
    setErr("");
    if (basket && !basket.check.done) return setErr(fullCheck ? "Finish the full check first" : "Finish the spot check first");
    if (!getConn().online && !ex) return payOffline();
    try {
      const bill = {
        lines: cart.map(lineBody),
        discount: manualLocked ? 0 : Number(discount) || 0,
        promo_code: promo || undefined,
        payment_method: method === "Credit" || method === "Split" ? "Cash" : kisti ? kisti.downMethod : method,
        payments: method === "Split" && due > 0 ? split.map((r) => ({ method_id: r.id, amount: Number(r.amount) || 0, reference: r.ref.trim() }))
          : pm && pm.kind !== "cash" && !kisti && due > 0 && ref.trim() ? [{ method_id: pm.id, amount: due, reference: ref.trim() }] : undefined,
        ...flags,
        approval: flags.approval ?? pinKeep.current ?? undefined,
        customer_id: customer?.id,
        cash_received:
          method === "Credit"
            ? Number(cash) || 0
            : isCash && due > 0
              ? Number(cash)
              : undefined,
        on_credit: onCredit,
        points_used: ptsUsed,
        checks: checksRef.current,
        basket_id: basket?.id,
        bill_id: ex ? undefined : billId.current,
        ...(kisti ? {
          cash_received: kisti.downMethod === "Cash" ? Number(kisti.down) || 0 : undefined,
          kisti: { months: kisti.months, first_due: kisti.first_due, nid: kisti.nid, guarantor_name: kisti.guarantor_name, guarantor_phone: kisti.guarantor_phone, imei: kisti.imei },
        } : {}),
      };
      let s: Sale;
      if (ex) {
        const r = await api<{ return: Return; exchange_sale: Sale }>(
          "/returns",
          {
            sale_id: ex.sale.id,
            lines: ex.lines,
            reason: ex.reason,
            refund_method: method === "Split" ? "Cash" : method,
            exchange: bill,
          },
        );
        s = r.exchange_sale;
        setRefunded(r.return.refund_amount);
        dropExchange();
      } else {
        s = await api<Sale>("/sales", bill);
        setRefunded(0);
      }
      setMoment({ mode: "paid", at: Date.now(), total: s.total, paid: method === "Split" ? splitPaid : isCash && due > 0 ? Number(cash) || due : due,
        change: Math.max(0, change), customer: customer ? { first: customer.name.split(" ")[0], points: s.points_balance ?? null } : undefined });
      clearBill();
      setReceipt(s);
      load();
    } catch (e) {
      // The server went away while paying: keep the bill on this counter (same id, so it can't be counted twice).
      if (e instanceof ApiError && e.status === 0 && !ex) return payOffline();
      // Shop rule Warn: the server asks once; the cashier decides.
      if (e instanceof ApiError && e.data.expired && e.data.confirm) {
        if (await ask(e.message)) return pay({ ...flags, confirm_expired: true });
        return;
      }
      if (e instanceof ApiError && e.data.credit_over && e.data.confirm) {
        if (await ask(e.message)) return pay({ ...flags, confirm_credit: true });
        return;
      }
      // Restricted items the till didn't ask about yet (e.g. a rule changed meanwhile): ask, then try again.
      if (e instanceof ApiError && e.data.restricted) {
        for (const it of e.data.restricted as { variant_id: number }[]) {
          const v = cart.find((l) => l.v.id === it.variant_id)?.v;
          if (v && !(await restrictedOk(v))) return;
        }
        return pay(flags);
      }
      // Manager approval at the till: a big discount, credit over the limit or expired goods may need the PIN.
      if (e instanceof ApiError && e.data.approval) {
        const pin = await askText(e.message, "", { ok: "Approve", secret: true, placeholder: "Manager PIN" });
        if (!pin) return;
        const approval = { pin, reason: "" };
        if (till?.guard?.whole_bill) pinKeep.current = approval;
        return pay({ ...flags, approval });
      }
      if (
        e instanceof ApiError &&
        e.status === 409 &&
        /drawer/i.test(e.message)
      ) {
        setErr(e.message + " Open it from Money → Cash drawer.");
        return;
      }
      setErr((e as Error).message);
    }
  };

  // What an offline bill can't do yet: anything the server has to check or approve.
  const offlineWhy = () => {
    if (ex) return "Exchanges need the server";
    if (method === "Credit" || method === "Kisti" || method === "Split") return `${method === "Kisti" ? "Installments" : method} needs the server. Take cash, or one card or mobile payment`;
    if (ptsUsed) return "Points can't be used offline";
    if (promo) return "Promo codes need the server";
    // A discount the till's guard would let through without the manager PIN (Setup → Till rules).
    const g = till?.guard;
    if (disc > 0 && g && g.level !== "off" && (discC > Math.round(g.discount_tk * 100) || discC * 100 > subC * g.discount_pct))
      return `Offline, the discount can't be more than ${tk(Math.min(g.discount_tk, subtotal * g.discount_pct / 100))} (no manager PIN without the server)`;
    if (basket) return "Scan & go baskets need the server";
    if (pm && pm.kind !== "cash" && due > 0 && !ref.trim()) return `Enter the ${pm.name} reference`;
    if (isCash && due > 0 && !(Number(cash) >= due)) return "Enter the cash received";
    return offlineBlock({ featureOn: !!till?.features?.offline_till, drawerOpen: !!till?.drawer_open, rules: till?.offline });
  };
  const payOffline = async () => {
    const why = offlineWhy();
    if (why) return setErr(`No connection to the server. ${why}`);
    if (!till) return setErr("No connection to the server, and this counter's details were never loaded");
    try {
      const lines = cart.map((l) => ({ ...lineBody(l), unit_price: unitOf(l).selling_price, line_total: linePaisa(l, step) / 100,
        name: l.v.product_name, options: l.v.options, unit: isMeasured(l) ? l.v.measure!.code.toLowerCase() : unitOf(l).unit }));
      const card = pm && pm.kind !== "cash" && due > 0 ? pm : null;
      const b = await keepBill({ id: billId.current, till_id: till.id, prepared_by: userName.get(), lines, subtotal, vat, total,
        discount: disc, customer_phone: !customer && offPhone ? offPhone : undefined, payment_method: method, payments: card ? [{ method_id: card.id, amount: due, reference: ref.trim() }] : undefined,
        cash_received: isCash && due > 0 ? Number(cash) : undefined, change: Math.max(0, change), customer_id: customer?.id ?? null, checks: checksRef.current });
      const s = { id: 0, invoice_no: b.no, created_at: b.sold_at, prepared_by: b.prepared_by, subtotal, discount: disc, vat, total, credit: 0, returned_amount: 0,
        exchange_of: null, voided_at: null, on_credit: 0, payment_method: method, till: till.name,
        payments: card ? [{ method: card.name, kind: card.kind, amount: due, reference: ref.trim() }] : null,
        cash_received: b.cash_received ?? null, change_due: b.change, customer: customer ? { id: customer.id, name: customer.name, phone: customer.phone } : null,
        lines: lines.map((l, i) => ({ id: i, returned: 0, sku: cart[i].v.sku, name: l.name, options: l.options, unit: l.unit, quantity: l.quantity, unit_price: l.unit_price,
          line_total: l.line_total, hand_written: "hand_written" in l ? l.hand_written : undefined, measure: isMeasured(cart[i]) ? { code: cart[i].v.measure!.code, size: cart[i].v.measure!.size } : null })) } as Sale;
      // The copy on this counter goes down too, so the next bill sees what is left.
      const took = new Map<number, number>();
      for (const l of cart) took.set(l.v.id, (took.get(l.v.id) ?? 0) + l.qty * unitOf(l).quantity);
      setItems((all) => all.map((v) => !took.has(v.id) ? v : { ...v, stock_quantity: v.stock_quantity - took.get(v.id)!,
        stores: v.stores?.map((x) => x.warehouse_id === till.warehouse_id ? { ...x, quantity: x.quantity - took.get(v.id)! } : x) }));
      setMoment({ mode: "paid", at: Date.now(), total, paid: isCash && due > 0 ? Number(cash) : due, change: Math.max(0, change) });
      setRefunded(0);
      clearBill();
      setReceipt(s);
      setNote(`Saved on this counter as ${b.no}. It is sent to the server as soon as the connection is back`);
    } catch (e) { setErr(`This bill could not be saved on this counter: ${(e as Error).message}`); }
  };

  const clearBill = () => {
    billId.current = uuid();
    setOffPhone("");
    pinKeep.current = null;
    checksRef.current = [];
    setCart([]);
    setDiscount("");
    setPromo(""); setPromoIn(""); setOffer(null);
    setCash("");
    setRef(""); setSplit([]);
    setMethod("Cash");
    setCustomer(null);
    setNote("");
    setBasket(null); setSpot(false);
  };

  // Put this bill aside (F8) and serve the next customer; any counter of the branch can finish it.
  const hold = async () => {
    if (!cart.length || ex) return;
    const label = await askText("Name or note for this bill (optional)", customer?.name ?? "", { ok: "Hold bill", placeholder: "e.g. Blue shirt man" });
    if (label === null) return;
    try {
      const h = await api<Hold>("/holds", {
        label, customer_id: customer?.id, lines: cart.map(lineBody),
        discount: manualLocked ? 0 : Number(discount) || 0, promo_code: promo, total, checks: checksRef.current,
      });
      setMoment({ mode: "held", at: Date.now() });
      clearBill();
      countHeld();
      if (till?.hold_slip) setSlip({ ...h, till: till.name });
      else setNote(`Held as ${h.hold_no}${h.label ? ` (${h.label})` : ""}`);
      search.current?.focus();
    } catch (e) { setErr((e as Error).message); }
  };

  // Saved lines (a held bill, a Scan & go basket) back into a bill: today's items, stock checked now.
  const toCart = async (lines: { variant_unit_id: number; quantity: number; hand_written?: boolean; label?: string; sticker_price?: boolean }[], base: Line[]) => {
    const fresh = await apiAll<Variant>("/variants?q=");
    setItems(fresh);
    const problems: string[] = [];
    const next = [...base];
    for (const l of lines) {
      const v = fresh.find((x) => x.units.some((u) => u.id === l.variant_unit_id));
      if (!v) { problems.push("an item that is no longer sold"); continue; }
      const u = v.units.find((x) => x.id === l.variant_unit_id)!;
      const used = next.reduce((t, x) => t + (x.v.id === v.id ? x.qty * unitOf(x).quantity : 0), 0);
      const qty = Math.min(l.quantity, Math.floor((here(v) - used) / u.quantity));
      if (qty < l.quantity) problems.push(`${v.product_name} ${v.options}: ${qty ? `only ${qty} left` : "sold out"}`.trim());
      if (qty < 1) continue;
      const i = next.findIndex((x) => x.unitId === u.id && !x.label);
      if (v.measure && u.quantity === 1) next.push({ v, unitId: u.id, qty, hand: l.hand_written, label: l.label, stickerPrice: l.sticker_price }); // weighed: its own line (sticker priced again)
      else if (i < 0) next.push({ v, unitId: u.id, qty }); else next[i] = { ...next[i], qty: next[i].qty + qty };
    }
    return { next, problems };
  };

  // Scan as you shop: open a basket (its barcode, number, or found by phone). It is locked to this counter; the
  // server decides the check: none, a spot check of a few items, or a full check (everything scanned again).
  const openBasket = async (pick: { id?: number; code?: string }) => {
    if (basket) return setErr(`Basket ${basket.basket_no} is on this bill. Charge it, send it back or sell it at the counter first`);
    if (cart.length) return setErr("Charge or hold this bill first, then open the basket");
    try {
      const b = await api<OpenBasket>("/baskets/open", pick);
      setBasket(b);
      if (b.customer) api<Customer[]>("/customers").then((cs) => setCustomer(cs.find((c) => c.id === b.customer!.id) ?? null)).catch(() => {});
      const tags = b.tags.length ? ` Take off the security tags: ${b.tags.join(", ")}.` : "";
      if (b.check.kind === "full" && !b.check.done) {
        setErr("");
        setNote(`Full check of basket ${b.basket_no} (${b.check.why}): scan everything in the bag, then press Finish full check.${tags}`);
      } else {
        const { next, problems } = await toCart(b.lines, []);
        setCart(next);
        setErr(problems.length ? `Changed since it was scanned: ${problems.join(", ")}` : "");
        setNote(`Basket ${b.basket_no}: ${b.check.kind === "spot" && !b.check.done ? `spot check (${b.check.why})` : "no check needed"}. Prices are today's.${tags}`);
        if (b.check.kind === "spot" && !b.check.done) setSpot(true);
      }
      search.current?.focus();
    } catch (e) { setErr((e as Error).message); }
  };
  const findBasket = async () => {
    const q2 = await askText("Basket number or the shopper's phone number", "", { ok: "Find", placeholder: "e.g. 4821" });
    if (!q2?.trim()) return;
    try {
      const rows = await api<{ id: number; basket_no: string; customer: string | null; phone: string }[]>(`/baskets/find?q=${encodeURIComponent(q2.trim())}`);
      if (!rows.length) return setErr("No open basket matches that number");
      if (rows.length > 1) return setErr(`Several baskets match: ${rows.map((r) => `${r.basket_no}${r.customer ? ` (${r.customer})` : ""}`).join(", ")}. Type the basket number`);
      openBasket({ id: rows[0].id });
    } catch (e) { setErr((e as Error).message); }
  };
  const spotDone = (r: CheckResult) => {
    setSpot(false);
    if (!basket) return;
    if (r.result === "pass") {
      setBasket({ ...basket, check: { ...basket.check, done: true } });
      setNote(`Spot check passed. Charge basket ${basket.basket_no}.`);
    } else {
      setBasket({ ...basket, check: { ...basket.check, kind: "full" } });
      setCart([]);
      setNote(`Spot check found: ${(r.detail ?? []).join("; ")}. Full check: scan everything in the bag, then press Finish full check.`);
    }
    search.current?.focus();
  };
  const startFull = () => {
    if (!basket) return;
    setSpot(false);
    setBasket({ ...basket, check: { ...basket.check, kind: "full", done: false } });
    setCart([]);
    setNote(`Full check of basket ${basket.basket_no}: scan everything in the bag, then press Finish full check.`);
    search.current?.focus();
  };
  const finishFull = async () => {
    if (!basket) return;
    try {
      const r = await api<CheckResult>(`/baskets/${basket.id}/check`, { bag: cart.map(lineBody) });
      setBasket({ ...basket, check: { ...basket.check, kind: "full", done: true } });
      setErr("");
      setNote(r.result === "pass" ? "Full check: everything in the bag was scanned. Charge the basket."
        : `Full check found ${tk(r.missing ?? 0)} not scanned (${(r.detail ?? []).join("; ")}). It is on the bill and recorded in Approvals.`);
    } catch (e) { setErr((e as Error).message); }
  };
  const leaveBasket = async (how: "release" | "to-counter") => {
    if (!basket) return;
    try {
      await api(`/baskets/${basket.id}/${how}`, {});
      if (how === "release") { setCart([]); setCustomer(null); setNote(`Basket ${basket.basket_no} sent back to the shopper.`); }
      else {
        // During a full check nothing is on the bill yet: bring the shopper's items in, so the counter sale starts from them.
        if (!cart.length) { const { next, problems } = await toCart(basket.lines, []); setCart(next); if (problems.length) setErr(`Changed since it was scanned: ${problems.join(", ")}`); }
        setNote(`Basket ${basket.basket_no} closed: this is now a normal bill.`);
      }
      setBasket(null); setSpot(false);
    } catch (e) { setErr((e as Error).message); }
  };

  // Bring a held bill back. Prices and offers are worked out again (today's), and stock is checked now.
  const recall = async (pick: { id?: number; hold_no?: string }) => {
    setShowHeld(false);
    if (cart.length && !(await ask("This bill already has items. Add the held bill to it? (To keep them apart, hold this bill first.)", { ok: "Add to this bill" }))) return;
    try {
      const h = await api<Hold>("/holds/recall", pick);
      const { next, problems } = await toCart(h.lines, cart);
      setCart(next);
      checksRef.current = [...checksRef.current, ...(h.checks ?? [])]; // answers given before it was held still count
      if (Number(h.discount)) setDiscount(String(h.discount));
      if (h.promo_code) { setPromo(h.promo_code); setPromoIn(h.promo_code); }
      if (h.customer_id && !customer) api<Customer[]>("/customers").then((cs) => setCustomer(cs.find((c) => c.id === h.customer_id) ?? null)).catch(() => {});
      setErr(problems.length ? `Changed since it was held: ${problems.join(", ")}` : "");
      setNote(`Recalled ${h.hold_no}${h.label ? ` (${h.label})` : ""}. It was ${tk(Number(h.total))} when held; prices are today's.`);
      countHeld();
      search.current?.focus();
    } catch (e) { setErr((e as Error).message); countHeld(); }
  };

  // Bill panel without a scrollbar: rows get smaller as the bill grows (0 normal, 1 compact, 2 tight); when even
  // tight rows don't fit, the oldest items fold into one row and "View all" (F6) shows the whole bill.
  const linesRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ lvl: 0, fold: 0 });
  const [room, setRoom] = useState(0);
  const [allOpen, setAllOpen] = useState(false);
  const [showDisc, setShowDisc] = useState(false);
  const discOpen = showDisc && cart.length > 0;
  useEffect(() => {
    const el = linesRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setRoom(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const fitKey = `${cartKey}|${offer?.lines.map((l) => l.discount).join(",")}|${room}|${discOpen}|${method}`;
  useLayoutEffect(() => { setFit({ lvl: 0, fold: 0 }); }, [fitKey]);
  useLayoutEffect(() => {
    const el = linesRef.current;
    if (!el || el.scrollHeight <= el.clientHeight + 1) return;
    if (fit.lvl < 2) setFit({ lvl: fit.lvl + 1, fold: 0 });
    else if (fit.fold < cart.length - 1) setFit({ lvl: 2, fold: fit.fold + 1 });
  });
  useEffect(() => { if (!cart.length) { setAllOpen(false); setShowDisc(false); } }, [cart.length]);

  const billLine = (i: number, lvl: number) => {
    const l = cart[i];
    const u = unitOf(l);
    const meas = isMeasured(l);
    const best = meas ? { mix: [], cost: 0 } : cheaper(l.qty * u.quantity, l.v.units);
    const r = till?.restricted && l.v.restrict ? l.v.restrict : null, t = till?.restricted;
    const tags: string[] = [];
    if (r && t) {
      if (t.types.age && r.age !== undefined) tags.push(`Age checked ${r.age || t.min_age}+`);
      if (t.types.rx && r.rx) tags.push("Prescription recorded");
      if (t.types.buyer && r.buyer) tags.push("Buyer recorded");
      if (t.types.note && r.note) tags.push(`Note: ${r.note}`);
    }
    const off = offer?.lines[i]?.label && offer.lines[i].discount > 0 ? offer.lines[i] : null;
    const name = `${l.v.product_name}${l.v.options ? ` ${l.v.options}` : ""}`;
    return (
      <div key={i} className={"line" + (i === cart.length - 1 ? " new" : "")}>
        <div className="line-main">
          <span className="line-name" title={name}><b>{l.v.product_name}</b>{l.v.options && <span className="muted"> {l.v.options}</span>}</span>
          {meas ? <button className="qty-weight" onClick={() => reweigh(i)} aria-label={`Weight of ${name}`}
              data-tip={l.label ? `From sticker ${l.label}` : l.hand ? "Hand-written weight. Click to weigh again" : "From the scale. Click to weigh again"}>
              {qtyText(l.qty, l.v.measure)}{l.hand && <span className="hand-tag">Hand-written</span>}{l.label && <span className="hand-tag">Sticker</span>}</button>
            : <span className="qty">
            <button aria-label={`One less ${name}`} onClick={() => setQty(i, l.qty - 1)}>−</button>
            <input aria-label={`Quantity of ${name}`} value={l.qty} onChange={(e) => setQty(i, Number(e.target.value.replace(/\D/g, "")) || 1)} />
            <button aria-label={`One more ${name}`} onClick={() => setQty(i, l.qty + 1)}>+</button>
          </span>}
          <b className="line-amt">{tk(linePaisa(l, step) / 100)}</b>
          <button className="line-x" aria-label={`Remove ${name}`} data-tip="Remove" onClick={() => setQty(i, 0)}>×</button>
        </div>
        {lvl === 0 && meas && <div className="line-sub muted"><span>{tk(u.selling_price)}/{l.v.measure!.code.toLowerCase()}</span>{off && <span className="offer-tag">{off.label} − {tk(off.discount)}</span>}</div>}
        {lvl === 0 && !meas && (l.qty > 1 || l.v.units.length > 1 || off || tags.length > 0) && (
          <div className="line-sub muted">
            {l.v.units.length > 1 ? (
              <select aria-label={`Unit of ${name}`} value={l.unitId} onChange={async (e) => {
                const unitId = Number(e.target.value);
                const to = l.v.units.find((x) => x.id === unitId)!;
                const cut = u.selling_price * l.qty - to.selling_price;
                if (cut > 0 && !(await guardCut("remove_item", cut, `${l.v.product_name}: ${l.qty} ${u.unit} → 1 ${to.unit}`))) return;
                setCart((c) => c.map((x, j) => (j === i ? { ...x, unitId, qty: 1 } : x)));
              }}>
                {l.v.units.map((x) => <option key={x.id} value={x.id}>{x.unit}{x.quantity > 1 ? ` of ${x.quantity}` : ""}</option>)}
              </select>
            ) : null}
            {l.qty > 1 && <span>{tk(u.selling_price)} each</span>}
            {off && <span className="offer-tag">{off.label} − {tk(off.discount)}</span>}
            {tags.length > 0 && <span>{tags.join(" · ")}</span>}
          </div>
        )}
        {lvl === 0 && best.mix.length > 1 && best.cost < u.selling_price * l.qty && (
          <div className="hint">
            Cheaper as {best.mix.map((m) => `${m.qty} ${m.u.unit}`).join(" + ")}: {tk(best.cost)} (saves {tk(u.selling_price * l.qty - best.cost)}){" "}
            <button className="link" onClick={() => setCart((c) => [...c.slice(0, i), ...best.mix.map((m) => ({ v: l.v, unitId: m.u.id, qty: m.qty })), ...c.slice(i + 1)])}>Apply</button>
          </div>
        )}
      </div>
    );
  };

  // Keyboard: F2 = search, F8 = hold, F9 = pay.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "F6" && cart.length) { e.preventDefault(); setAllOpen((o) => !o); }
      if (e.key === "F7" && till?.scale) { e.preventDefault(); askText("Scan or type the sticker barcode", "", { ok: "Check", placeholder: "Sticker barcode" }).then((c) => { if (c) checkSticker(c.trim()); }); }
      if (e.key === "Escape" && allOpen) setAllOpen(false);
      if (e.key === "F2") {
        e.preventDefault();
        search.current?.focus();
      }
      if (e.key === "F8" && cart.length && !receipt && !slip && till?.hold_enabled !== false) {
        e.preventDefault();
        hold();
      }
      if (e.key === "F9" && cart.length && !receipt) {
        e.preventDefault();
        pay();
      }
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  });

  if (otherTab) return (
    <div className="card" style={{ maxWidth: 560 }}>
      <h2>The till is already open in another tab</h2>
      <p className="muted">Use that tab. One till per browser keeps offline bills and their numbers in one place.</p>
      <button onClick={() => location.reload()}>I closed the other tab</button>
    </div>
  );
  return (
    <div className="cols">
      {showWaiting && <WaitingBills onClose={() => setShowWaiting(false)} />}
      <div>
        {(!conn.online || conn.waiting > 0 || conn.problems > 0) && (
          <div className={"offline-bar" + (conn.online ? "" : " off")} role="status">
            <span>
              {!conn.online ? `No connection to the server since ${new Date(conn.since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. ${till?.features?.offline_till ? "You can keep selling: bills are kept on this counter and sent when it is back" : "Selling is stopped (Offline till is off in Setup → Features)"}`
                : conn.sending ? `Sending ${conn.waiting} bills to the server` : conn.waiting ? `${conn.waiting} bills waiting to be sent` : ""}
              {conn.problems > 0 && ` · ${conn.problems} sent with a problem; a manager will check them`}
            </span>
            {!conn.online && !customer && <button onClick={async () => { const p = await askText("Customer's phone, for points (given when the bill reaches the server)", offPhone, { ok: "Use", placeholder: "01XXXXXXXXX" }); if (p !== null) setOffPhone(p.trim()); }}>
              {offPhone ? `Points to ${offPhone}` : "Phone for points"}</button>}
            <button onClick={() => setShowWaiting(true)}>Waiting bills</button>
          </div>
        )}
        <div className="row">
          <input
            ref={search}
            autoFocus
            className="grow"
            style={{ padding: 11, fontSize: 15 }}
            value={q}
            placeholder="Scan barcode or type product / SKU, then Enter   (F2)"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && scan()}
          />
          {till?.features?.scan_shop && <button data-tip="Open a shopper's basket by its number or phone (or scan the barcode on their phone)" onClick={findBasket}>Scan &amp; go</button>}
          {till?.scale && <>
            <ScaleButton scale={scale} />
            <button data-tip="What a scale sticker says, without adding it (F7)" onClick={async () => { const c = await askText("Scan or type the sticker barcode", "", { ok: "Check", placeholder: "Sticker barcode" }); if (c) checkSticker(c.trim()); }}>Check sticker</button>
          </>}
        </div>
        <div style={{ marginBottom: 8 }}>
          <span
            className={"chip" + (root === 0 ? " on" : "")}
            onClick={() => setRoot(0)}
          >
            All
          </span>
          {cats
            .filter((c) => !c.parent_id)
            .map((c) => (
              <span
                key={c.id}
                className={"chip" + (root === c.id ? " on" : "")}
                onClick={() => setRoot(c.id)}
              >
                {c.name}
              </span>
            ))}
        </div>
        {allOpen ? (
          <div className="tiles bill-all">
            <div className="spread bill-all-head">
              <h2>Whole bill · {cart.length} items, {cart.reduce((t, l) => t + (isMeasured(l) ? 1 : l.qty), 0)} pcs <span className="muted">{tk(subtotal)}</span></h2>
              <button onClick={() => setAllOpen(false)}>Back to products (Esc)</button>
            </div>
            <div className="bill-all-grid">{cart.map((_, i) => cart.length - 1 - i).map((i) => billLine(i, 1))}</div>
          </div>
        ) : <div className="tiles">
          {shown.map((v) => {
            const left = here(v) - inCart(v.id);
            const base = v.units[0];
            return (
              <div
                key={v.id}
                className={"tile" + (left < 1 ? " disabled" : "")}
                onClick={() => left > 0 && add(v, base.id)}
              >
                <span className="name">{v.product_name}</span>
                <span className="muted">{v.options || " "}</span>
                <span>
                  <span
                    className={
                      "badge " +
                      (left < 1 ? "out" : left <= v.reorder_level ? "low" : "")
                    }
                  >
                    {left < 1 ? "Out of stock" : v.measure ? qtyText(left, v.measure) : `${left} ${base.unit}`}
                  </span>
                  {till?.warehouse_id && elsewhere(v).length > 0 && (() => { const o = elsewhere(v); const n = o.reduce((t, x) => t + x.quantity, 0);
                    return <span className="muted" style={{ fontSize: 12 }} data-tip={o.map((x) => `${x.name}: ${v.measure ? qtyText(x.quantity, v.measure) : x.quantity}`).join(', ')}>
                      {' '}+{v.measure ? qtyText(n, v.measure) : n} in {o.length === 1 ? o[0].name : `${o.length} other stores`}</span>; })()}
                  {!!v.expired_qty && (
                    <>
                      {" "}
                      <span className="badge expired">
                        {v.expired_qty} expired
                      </span>
                    </>
                  )}
                </span>
                <span className="price">{tk(base.selling_price)}{v.measure && <small className="muted">/{v.measure.code.toLowerCase()}</small>}</span>
                {v.units.slice(1).map((u) => (
                  <button
                    key={u.id}
                    className="pack"
                    disabled={left < u.quantity}
                    onClick={(e) => {
                      e.stopPropagation();
                      add(v, u.id);
                    }}
                  >
                    + {u.unit} of {v.measure ? qtyText(u.quantity, v.measure) : u.quantity} · {tk(u.selling_price)}
                  </button>
                ))}
              </div>
            );
          })}
          {shown.length === 0 && <p className="muted">No products match.</p>}
        </div>}
      </div>

      <div className="card cart">
        {ex && (
          <div className="hint" style={{ marginBottom: 10, fontSize: 13 }}>
            <div className="spread">
              <b>Exchange for {ex.sale.invoice_no}</b>
              <button className="link" onClick={dropExchange}>
                Cancel exchange
              </button>
            </div>
            Returned items are worth <b>{tk(credit)}</b>. Add the new items the
            customer takes.
          </div>
        )}
        <CustomerPicker
          value={customer}
          onChange={(c) => {
            setCustomer(c);
            if (!c && method === "Credit") setMethod("Cash");
          }}
        />
        {customer && till?.take_payment && !ex && (
          <div className="row tight take-pay">
            <span className="muted">{Number(customer.owes) > 0 ? <>Owes <b>{tk(Number(customer.owes))}</b></> : Number(customer.owes) < 0 ? <>Advance {tk(-Number(customer.owes))}</> : "Owes nothing"}</span>
            <button onClick={() => setTakePay(true)} data-tip="The customer pays off Credit or an installment. Cash goes into this drawer">Take payment</button>
          </div>
        )}
        {takePay && customer && <TakePayment c={customer} atTill onClose={(d) => {
          setTakePay(false);
          if (d) api<{ customer: Customer }>(`/customers/${customer.id}/statement`).then((s) => setCustomer({ ...customer, owes: s.customer.owes })).catch(() => {});
        }} />}
        <div className="spread bill-head">
          <h2>Current bill{cart.length > 0 && <small className="muted bill-count"> · {cart.length} item{cart.length > 1 ? "s" : ""}, {cart.reduce((t, l) => t + (isMeasured(l) ? 1 : l.qty), 0)} pcs</small>}</h2>
          <div className="row tight">
            {screenOn && <button onClick={openCustomerScreen} className={screenLive ? "screen-on" : ""}
              data-tip={screenLive ? "The customer screen is showing this bill" : "Opens the screen facing the customer; drag it to that monitor and press F11"}>
              <span className="long">{screenLive ? "Customer screen: on" : "Customer screen"}</span><span className="short">{screenLive ? "Screen: on" : "Screen"}</span></button>}
            {held > 0 && <button className={heldOld ? "held-flag" : ""} onClick={() => setShowHeld(true)} data-tip={heldOld ? `${heldOld} waiting over ${till?.unpaid?.flag_minutes} min` : undefined}>Held ({held})</button>}
            {cart.length > 0 && till?.hold_enabled !== false && !ex && !basket && <button onClick={hold} title="Put this bill aside and serve the next customer"><span className="long">Hold (F8)</span><span className="short">Hold</span></button>}
            {cart.length > 0 && !basket && (
              <button className="link" onClick={async () => {
                if (await guardCut("clear_bill", subtotal, `${cart.length} item${cart.length > 1 ? "s" : ""}`)) setCart([]);
              }}>
                Clear
              </button>
            )}
          </div>
        </div>
        {basket && (
          <div className={"sg-bar" + (fullCheck ? " full" : "")}>
            <span className="grow"><b>Scan &amp; go · basket {basket.basket_no}</b> · {trustText(basket)}
              <span className="muted"> · {basket.check.done ? (basket.check.kind === "none" ? "no check" : "checked") : fullCheck ? "full check" : "spot check"}</span>
              {fullCheck && <span className="sg-progress">Shopper scanned {basket.lines.length} item{basket.lines.length === 1 ? "" : "s"} · {tk(basket.total)}. In the bag so far: {cart.length} · {tk(subtotal)}</span>}</span>
            {!basket.check.done && basket.check.kind === "spot" && <button onClick={() => setSpot(true)}>Spot check</button>}
            {!basket.check.done && !fullCheck && <button onClick={startFull} data-tip="Scan everything in the bag instead">Full check</button>}
            {fullCheck && <span data-tip={cart.length ? 'Compare the bag with what the shopper scanned' : 'Scan the items in the bag first'}>
              <button className="primary" disabled={!cart.length} onClick={finishFull}>Finish full check</button></span>}
            <button onClick={() => leaveBasket("release")} data-tip="The shopper keeps shopping; the basket goes back to their phone">Send back</button>
            <button className="link" onClick={() => leaveBasket("to-counter")} data-tip="Close the basket and sell these items as a normal bill">Sell at counter</button>
          </div>
        )}
        {note && <p className="muted" role="status">{note}</p>}
        <div className={"lines d" + fit.lvl} ref={linesRef}>
          {cart.length === 0 && (
            <p className="muted">Scan a barcode or tap a product.</p>
          )}
          {/* Newest first; when even the tight rows don't fit, the oldest fold into one row (View all shows them). */}
          {cart.map((_, i) => cart.length - 1 - i).filter((i) => i >= fit.fold).map((i) => billLine(i, fit.lvl))}
          {fit.fold > 0 && (
            <button className="fold-row" onClick={() => setAllOpen(true)} data-tip="Shows the whole bill over the products (F6)">
              <span className="grow">{fit.fold} earlier item{fit.fold > 1 ? "s" : ""} · {cart.slice(0, fit.fold).reduce((t, l) => t + (isMeasured(l) ? 1 : l.qty), 0)} pcs</span>
              <b>{tk(cart.slice(0, fit.fold).reduce((t, l) => t + unitOf(l).selling_price * l.qty, 0))}</b>
              <span className="link">View all</span>
            </button>
          )}
        </div>

        <div style={{ borderTop: "2px solid var(--line)", paddingTop: 10 }}>
          <div className="spread">
            Subtotal <span>{tk(subtotal)}</span>
          </div>
          {offer?.applied.filter((a) => a.pieces === 0).map((a) => (
            <div key={a.label} className="spread offer-line">{a.label}{a.code ? ` · ${a.code}` : ""} <span>− {tk(a.amount)}</span></div>
          ))}
          {offerOff > 0 && <div className="spread offer-line">Offers total <span>− {tk(offerOff)}</span></div>}
          {offer?.hints.map((h) => <div key={h} className="hint">{h}</div>)}
          {!discOpen && !promo && !Number(discount) ? (
            <button className="link disc-link" onClick={() => setShowDisc(true)} disabled={!cart.length}>+ Discount / promo code</button>
          ) : <>
          <form className="promo" onSubmit={(e) => { e.preventDefault(); setPromo(promoIn.trim().toUpperCase()); }}>
            <input value={promoIn} placeholder="Promo code" aria-label="Promo code" onChange={(e) => setPromoIn(e.target.value)} />
            {promo ? <button type="button" className="link" onClick={() => { setPromo(""); setPromoIn(""); }}>Remove</button>
              : <button type="submit" disabled={!promoIn.trim() || !cart.length}>Apply</button>}
          </form>
          {promo && offer?.code && (
            <div className={offer.code.ok ? "hint" : "err-line"}>{offer.code.ok ? `${promo} applied: ${offer.code.message}` : offer.code.message}</div>
          )}
          <div className="spread" style={{ margin: "4px 0" }} title={manualLocked ? "An offer already applies. Setup → Rules decides if extra discount is allowed" : undefined}>
            Extra discount ({cur()})
            <input
              disabled={manualLocked}
              className="num"
              style={{ textAlign: "right" }}
              inputMode="decimal"
              value={discount}
              placeholder="0"
              onChange={(e) => setDiscount(e.target.value)}
            />
          </div>
          </>}
          {vat > 0 && (
            <div className="spread">
              VAT {vatPct}% <span>{tk(vat)}</span>
            </div>
          )}
          {ex ? (
            <>
              <div className="spread">
                Total <span>{tk(total)}</span>
              </div>
              <div className="spread">
                Returned items <span>− {tk(Math.min(credit, total))}</span>
              </div>
              {giveBack > 0 ? (
                <div className="spread total" style={{ color: "var(--warn)" }}>
                  Give back <span>{tk(giveBack)}</span>
                </div>
              ) : (
                <div className="spread total">
                  To pay <span>{tk(due)}</span>
                </div>
              )}
            </>
          ) : (
            <div className="spread total">
              Total <span>{tk(due)}</span>
            </div>
          )}
          {pts && pts.rules.on && pts.points > 0 && cart.length > 0 && (
            <label className="spread points-row">
              <span>
                <input type="checkbox" checked={usePts} disabled={canUse < pts.rules.min || canUse === 0} onChange={(e) => setUsePts(e.target.checked)} />{" "}
                Use points{" "}
                <span className="muted">
                  {pts.points.toLocaleString()} points ({tk(pts.points * pts.rules.value)})
                  {canUse < pts.rules.min && `, need ${pts.rules.min} to use`}
                </span>
              </span>
              {ptsUsed > 0 && <span>−{tk(ptsTk)}</span>}
            </label>
          )}
          <div className="pay-methods" role="radiogroup" aria-label="Payment">
            {[
              ...(pms.length ? pms.map((m) => m.name) : ["Cash", "Mobile", "Card"]),
              ...(pms.length > 1 && due > 0 ? ["Split"] : []),
              ...(customer && !ex ? ["Credit"] : []),
              ...(customer && !ex && kRules?.on ? ["Kisti"] : []),
            ].map((m) => (
              <button
                key={m}
                role="radio" aria-checked={m === method}
                className={m === method ? "primary" : ""}
                onClick={() => { setMethod(m); setRef(""); if (m === "Split") startSplit(); if (m === "Kisti" && kRules) setKf(newKisti(kRules, due)); }}
              >
                <span title={m}>{m === "Credit" ? "Credit" : m === "Kisti" ? "Installments" : m === "Mobile" ? "Mobile" : payLabel(m)}</span>
              </button>
            ))}
          </div>
          {pm && qrs[pm.id] && cart.length > 0 && due > 0 && (
            <div className="till-qr"><img src={qrs[pm.id]!} alt={`${pm.name} QR`} /><span>Customer scans to pay <b>{tk(due)}</b> by {pm.name}</span></div>
          )}
          {pm && pm.kind !== "cash" && pm.ref_rule !== "off" && cart.length > 0 && due > 0 && (
            <div className="spread">
              {pm.name} reference{pm.ref_rule === "required" ? "" : " (optional)"}
              <input style={{ width: 160 }} value={ref} maxLength={40} placeholder="TrxID or slip no." onChange={(e) => setRef(e.target.value)} />
            </div>
          )}
          {method === "Split" && cart.length > 0 && due > 0 && (
            <div className="split-pay">
              {split.map((r, i) => {
                const m = kindOf(r.id);
                const set = (p: Partial<typeof r>) => setSplit((x) => x.map((y, j) => (j === i ? { ...y, ...p } : y)));
                return (
                  <div key={i} className="split-row">
                    <select value={r.id} aria-label="Method" onChange={(e) => set({ id: Number(e.target.value) })}>
                      {pms.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
                    <input className="num" style={{ textAlign: "right" }} inputMode="decimal" aria-label="Amount" value={r.amount}
                      placeholder="0" onChange={(e) => set({ amount: e.target.value })} />
                    {splitLeft > 0 ? <button className="link" title={`Put the ${tk(splitLeft)} still due on this row`}
                      onClick={() => set({ amount: String(Math.round(((Number(r.amount) || 0) + splitLeft) * 100) / 100) })}>Rest</button> : <span />}
                    {split.length > 1 ? <button className="link" aria-label="Remove payment" onClick={() => setSplit((x) => x.filter((_, j) => j !== i))}>×</button> : <span />}
                    {m && m.kind !== "cash" && m.ref_rule !== "off" && (
                      <input className="ref" aria-label="Reference" maxLength={40} placeholder={`${m.name} reference${m.ref_rule === "required" ? "" : " (optional)"}`}
                        value={r.ref} onChange={(e) => set({ ref: e.target.value })} />)}
                  </div>
                );
              })}
              {split.length < 4 && <button className="link" onClick={() => setSplit((x) => [...x, { id: pms.find((m) => !x.some((y) => y.id === m.id))?.id ?? pms[0].id, amount: splitLeft > 0 ? String(splitLeft) : "", ref: "" }])}>+ Add payment</button>}
              <div className={"spread " + (splitWhy ? "" : "ok")} style={{ fontWeight: 600 }}>
                Paid {tk(splitPaid)} of {tk(due)}
                <span>{splitLeft > 0 ? `Still due ${tk(splitLeft)}` : `Change to give ${tk(change)}`}</span>
              </div>
              {splitWhy && splitLeft <= 0 && <div className="muted">{splitWhy}</div>}
            </div>
          )}
          {isCash && cart.length > 0 && due > 0 && (
            <>
              <div className="cash-row">
                <label className="grow">Cash received
                  <input className="num" style={{ textAlign: "right", width: 110 }} inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value)} />
                </label>
                {quick.slice(0, 3).map((x) => (
                  <button key={x} onClick={() => setCash(String(x))}>{x === due ? "Exact" : tk(x)}</button>
                ))}
              </div>
              {cash && (
                <div
                  className={"spread " + (change >= 0 ? "ok" : "err")}
                  style={{ fontWeight: 600 }}
                >
                  {change >= 0 ? "Change to give" : "Short by"}{" "}
                  <span>{tk(Math.abs(change))}</span>
                </div>
              )}
            </>
          )}
          {kisti && due > 0 && <KistiPanel rules={kRules!} f={kisti} set={setKf} due={due} customer={customer!} />}
          {kisti && kistiWhy && <div className="muted">{kistiWhy}</div>}
          {method === "Credit" && customer && due > 0 && (
            <>
              <div className="spread">
                Paid now in cash ({cur()})
                <input
                  className="num"
                  style={{ textAlign: "right", width: 120 }}
                  inputMode="decimal"
                  value={cash}
                  placeholder="0"
                  onChange={(e) => setCash(e.target.value)}
                />
              </div>
              <div className="spread warn-text" style={{ fontWeight: 600 }}>
                On {customer.name}'s account <span>{tk(onCredit)}</span>
              </div>
              <div className="muted">
                Owes now {tk(Number(customer.owes))}, limit{" "}
                {Number(customer.credit_limit)
                  ? tk(Number(customer.credit_limit))
                  : "none"}
              </div>
            </>
          )}
          {err && <div className="err">{err}</div>}
          <button
            className="primary big"
            style={{ marginTop: 8 }}
            disabled={
              !cart.length ||
              (!!basket && !basket.check.done) ||
              (isCash && !(change >= 0)) ||
              !!splitWhy || !!refWhy ||
              (method === "Credit" && Number(cash) > due) ||
              (method === "Kisti" && (!kisti || !!kistiWhy))
            }
            onClick={() => pay()}
          >
            {ex
              ? giveBack > 0
                ? `Finish exchange, give back ${tk(giveBack)}`
                : due > 0
                  ? `Finish exchange, charge ${tk(due)}`
                  : "Finish exchange"
              : kisti
                ? `Start installment plan: take ${tk(due - onCredit)} now`
                : method === "Credit"
                ? `Put ${tk(onCredit)} on account`
                : `Charge ${tk(due)}`}{" "}
            (F9)
          </button>
        </div>
      </div>

      <WeightPad till={till} scale={scale} />
      {spot && basket && <SpotCheck b={basket} onDone={spotDone} onClose={() => setSpot(false)} />}
      {rq && <RestrictedDialog v={rq.v} need={rq.need} age={rq.age} customer={customer} pin={till?.restricted?.confirm === "pin"} onDone={rq.done} />}
      {showHeld && <HeldList flagMin={till?.unpaid?.flag_minutes} onRecall={(h) => recall({ id: h.id })} onClose={() => setShowHeld(false)} />}
      {slip && <HoldSlip h={slip} onClose={() => { setSlip(null); search.current?.focus(); }} />}
      {receipt && (
        <ReceiptModal
          sale={receipt}
          refunded={refunded}
          onClose={() => {
            setReceipt(null);
            search.current?.focus();
          }}
        />
      )}
    </div>
  );
}

/** Bills made on this counter while offline: what is still waiting, and a way to carry them out on a file. */
function WaitingBills({ onClose }: { onClose: () => void }) {
  const conn = useConn();
  const [bills, setBills] = useState<Kept[]>([]);
  const [msg, setMsg] = useState("");
  useEffect(() => { allBills().then((b) => setBills(b.filter((k) => k.status !== "accepted").sort((a, c) => c.bill.sold_at.localeCompare(a.bill.sold_at)))); }, [conn.waiting, conn.problems]);
  return (
    <div className="backdrop">
      <div className="modal wide" role="dialog" aria-label="Waiting bills">
        <div className="row"><h2 className="grow">Bills on this counter</h2><button onClick={onClose}>Close</button></div>
        <p className="muted">Bills made while there was no connection. They are sent by themselves; a bill is never counted twice, however often it is sent.</p>
        {bills.length === 0 ? <p>Nothing waiting. Every bill has reached the server.</p> : (
          <table>
            <thead><tr><th>Bill</th><th>Time</th><th className="num">Total</th><th>State</th></tr></thead>
            <tbody>{bills.map((k) => (
              <tr key={k.id}><td>{k.bill.no}</td><td>{new Date(k.bill.sold_at).toLocaleString()}</td><td className="num">{tk(k.bill.total)}</td>
                <td>{k.status === "waiting" ? "Waiting" : k.problem ?? "Problem"}</td></tr>
            ))}</tbody>
          </table>
        )}
        {msg && <p className="toast-line">{msg}</p>}
        <div className="row" style={{ justifyContent: "flex-end", marginTop: 16 }}>
          <button data-tip="Keep a copy on a USB stick or the desktop; a manager can load it on any computer" disabled={!bills.length} onClick={async () => setMsg(`${await saveToFile()} bills saved to a file`)}>Save to file</button>
          <button className="primary" disabled={!conn.online || !conn.waiting || conn.sending} data-tip={!conn.online ? "No connection to the server yet" : ""} onClick={() => sendWaiting()}>Send now</button>
        </div>
      </div>
    </div>
  );
}
