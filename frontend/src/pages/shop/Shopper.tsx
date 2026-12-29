// Scan as you shop: the shopper's page, on a shop scanner or the customer's own phone (opened from the entrance
// poster). It talks only to /api/shop/*; the basket is kept by its secret token in this browser.
import { useEffect, useRef, useState } from 'react';
import { ApiError, setCurrency, tk } from '../../app/api';
import { barcodeSvg } from '../sales/Weigh';

type Lang = 'en' | 'bn' | 'ar';
type Info = { shop: string; currency: Record<string, unknown>; branch: { id: number; name: string } | null; on: boolean; scanner: boolean; device_name: string;
  who: 'anyone' | 'phone' | 'members' | 'trusted'; langs: Lang[]; privacy_days: number };
type BLine = { name: string; options: string; unit: string; measure: { code: string; size: number } | null; quantity: number; label: string | null; price: number;
  line: number; discount: number; offer: string; problem: string; restricted: boolean };
type View = { code: string; basket_no: string; status: string; till: string; lang: Lang; items: number; lines: BLine[]; subtotal: number; saved: number; total: number;
  added?: { name: string; options: string; check: boolean; tag: boolean; sticker: boolean } };

// The shopper page's words. Add a language: one more block here and its code in Setup's language list.
const T: Record<Lang, Record<string, string>> = {
  en: {
    welcome: 'Scan as you shop', intro: 'Scan each item as you pick it. Pay at the Scan & go counter: no queue for the till.',
    phone: 'Phone number', phone_opt: 'Phone number (optional, for points)', start: 'Start shopping', privacy: 'Your basket is kept for {d} days for the shop\'s records, then your number is removed.',
    off: 'Scan as you shop is not available here today. Please shop as usual and pay at the counter.', type: 'Type the barcode', add: 'Add',
    camera: 'Camera', torch: 'Light', no_camera: 'The camera can\'t open on this page. Type the barcode under it instead, or use a shop scanner.',
    empty: 'Scan your first item', items: '{n} items', total: 'Total', saved: 'You save', finish: 'Finish and pay', back: 'Back to basket', cancel: 'Cancel basket',
    show: 'Show this at the Scan & go counter', number: 'Basket number', at_till: 'Your basket is at {t}', at_till_any: 'Your basket is at the counter', at_till_note: 'The cashier may check a few items in your bag. Then pay as usual.',
    paid: 'Thank you. Your basket is paid.', new: 'Start a new basket', gone: 'This basket is closed.', check: 'The counter will check this item', tag: 'The counter will take off the security tag',
    remove: 'Remove', confirm_cancel: 'Cancel this basket? Put the items back on the shelf, or pay for them at the counter.', added: 'Added', sure: 'Yes, cancel',
    not_found: 'Not found. Please take it to the counter.', counter: 'Please buy this item at the counter.', weigh: 'Weigh it at the scale and scan the sticker.',
    sticker: 'This sticker can\'t be used. Please ask staff.', full: 'Your basket is full. Please finish at the counter.', members: 'Scan as you shop is for members. Ask at the counter how to join.',
    busy: 'Too many tries. Wait a moment.', bad_phone: 'Check the phone number.', net: 'Can\'t reach the shop. Check that you are on the shop wifi.', lang: 'Language',
  },
  bn: {
    welcome: 'নিজে স্ক্যান করে কেনাকাটা', intro: 'পণ্য তোলার সময় প্রতিটি স্ক্যান করুন। Scan & go কাউন্টারে টাকা দিন: লাইনে দাঁড়াতে হবে না।',
    phone: 'ফোন নম্বর', phone_opt: 'ফোন নম্বর (ঐচ্ছিক, পয়েন্টের জন্য)', start: 'কেনাকাটা শুরু করুন', privacy: 'দোকানের হিসাবের জন্য আপনার বাস্কেট {d} দিন রাখা হয়, তারপর আপনার নম্বর মুছে ফেলা হয়।',
    off: 'আজ এখানে নিজে স্ক্যান করা যাচ্ছে না। স্বাভাবিকভাবে কেনাকাটা করে কাউন্টারে টাকা দিন।', type: 'বারকোড লিখুন', add: 'যোগ করুন',
    camera: 'ক্যামেরা', torch: 'আলো', no_camera: 'এই পাতায় ক্যামেরা খুলছে না। নিচে বারকোড লিখুন, অথবা দোকানের স্ক্যানার নিন।',
    empty: 'প্রথম পণ্যটি স্ক্যান করুন', items: '{n}টি পণ্য', total: 'মোট', saved: 'আপনার সাশ্রয়', finish: 'শেষ করে টাকা দিন', back: 'বাস্কেটে ফিরে যান', cancel: 'বাস্কেট বাতিল',
    show: 'Scan & go কাউন্টারে এটি দেখান', number: 'বাস্কেট নম্বর', at_till: 'আপনার বাস্কেট {t}-এ আছে', at_till_any: 'আপনার বাস্কেট কাউন্টারে আছে', at_till_note: 'ক্যাশিয়ার আপনার ব্যাগের কিছু পণ্য দেখতে পারেন। তারপর যথারীতি টাকা দিন।',
    paid: 'ধন্যবাদ। আপনার বাস্কেটের টাকা দেওয়া হয়েছে।', new: 'নতুন বাস্কেট শুরু করুন', gone: 'এই বাস্কেট বন্ধ হয়ে গেছে।', check: 'কাউন্টার এই পণ্যটি দেখবে', tag: 'কাউন্টার নিরাপত্তা ট্যাগ খুলে দেবে',
    remove: 'বাদ দিন', confirm_cancel: 'বাস্কেট বাতিল করবেন? পণ্যগুলো তাকে রেখে দিন, অথবা কাউন্টারে টাকা দিন।', added: 'যোগ হয়েছে', sure: 'হ্যাঁ, বাতিল',
    not_found: 'পাওয়া যায়নি। কাউন্টারে নিয়ে যান।', counter: 'এই পণ্যটি কাউন্টার থেকে কিনুন।', weigh: 'স্কেলে ওজন করে স্টিকারটি স্ক্যান করুন।',
    sticker: 'এই স্টিকারটি চলবে না। কর্মীকে জিজ্ঞেস করুন।', full: 'বাস্কেট ভরে গেছে। কাউন্টারে শেষ করুন।', members: 'এটি শুধু সদস্যদের জন্য। কাউন্টারে জিজ্ঞেস করুন।',
    busy: 'অনেকবার চেষ্টা হয়েছে। একটু অপেক্ষা করুন।', bad_phone: 'ফোন নম্বরটি দেখে নিন।', net: 'দোকানের সাথে সংযোগ নেই। দোকানের ওয়াইফাই-তে আছেন কিনা দেখুন।', lang: 'ভাষা',
  },
  ar: {
    welcome: 'امسح أثناء التسوق', intro: 'امسح كل منتج عند اختياره. ادفع عند منضدة Scan & go بدون انتظار.',
    phone: 'رقم الهاتف', phone_opt: 'رقم الهاتف (اختياري، للنقاط)', start: 'ابدأ التسوق', privacy: 'تُحفظ سلتك {d} يومًا لسجلات المتجر، ثم يُحذف رقمك.',
    off: 'المسح أثناء التسوق غير متاح هنا اليوم. تسوق كالمعتاد وادفع عند المنضدة.', type: 'اكتب الباركود', add: 'إضافة',
    camera: 'الكاميرا', torch: 'الضوء', no_camera: 'لا يمكن فتح الكاميرا في هذه الصفحة. اكتب الباركود بالأسفل، أو استخدم ماسح المتجر.',
    empty: 'امسح أول منتج', items: '{n} منتجات', total: 'المجموع', saved: 'وفرت', finish: 'إنهاء والدفع', back: 'العودة إلى السلة', cancel: 'إلغاء السلة',
    show: 'اعرض هذا عند منضدة Scan & go', number: 'رقم السلة', at_till: 'سلتك عند {t}', at_till_any: 'سلتك عند المنضدة', at_till_note: 'قد يتحقق أمين الصندوق من بعض المنتجات في حقيبتك. ثم ادفع كالمعتاد.',
    paid: 'شكرًا لك. تم دفع سلتك.', new: 'ابدأ سلة جديدة', gone: 'هذه السلة مغلقة.', check: 'ستتحقق المنضدة من هذا المنتج', tag: 'ستزيل المنضدة علامة الأمان',
    remove: 'إزالة', confirm_cancel: 'إلغاء هذه السلة؟ أعد المنتجات إلى الرف، أو ادفع ثمنها عند المنضدة.', added: 'تمت الإضافة', sure: 'نعم، إلغاء',
    not_found: 'غير موجود. خذه إلى المنضدة.', counter: 'يرجى شراء هذا المنتج من المنضدة.', weigh: 'زِنه على الميزان وامسح الملصق.',
    sticker: 'لا يمكن استخدام هذا الملصق. اسأل الموظفين.', full: 'سلتك ممتلئة. أكمل عند المنضدة.', members: 'هذه الخدمة للأعضاء. اسأل عند المنضدة.',
    busy: 'محاولات كثيرة. انتظر قليلًا.', bad_phone: 'تحقق من رقم الهاتف.', net: 'تعذر الوصول إلى المتجر. تأكد أنك على شبكة المتجر.', lang: 'اللغة',
  },
};
const NAMES: Record<Lang, string> = { en: 'English', bn: 'বাংলা', ar: 'العربية' };

const KEY = 'sg-basket';
async function shop<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch('/api/shop' + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .catch(() => { throw new ApiError('net', 0, { reason: 'net' }); });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(data?.error ?? `Request failed (${r.status})`, r.status, data);
  return data as T;
}

// A short beep and buzz: higher for added, lower for refused.
function beep(ok: boolean) {
  try {
    const a = new AudioContext(), o = a.createOscillator(), g = a.createGain();
    o.frequency.value = ok ? 1250 : 330; g.gain.value = 0.08;
    o.connect(g).connect(a.destination); o.start(); o.stop(a.currentTime + (ok ? 0.09 : 0.25));
    setTimeout(() => a.close(), 400);
  } catch { /* no sound */ }
  navigator.vibrate?.(ok ? 40 : [80, 60, 80]);
}

/**
 * The phone camera reading barcodes: the browser's own reader where it has one (Android Chrome), else ZXing
 * (iPhone), loaded only then. Cameras open only on a secure address (https) or on this computer.
 */
function Camera({ onCode, t }: { onCode: (code: string) => void; t: (k: string) => string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [fail, setFail] = useState('');
  const [torch, setTorch] = useState<MediaStreamTrack | null>(null);
  const [lit, setLit] = useState(false);
  const last = useRef({ code: '', at: 0 });
  const cb = useRef(onCode); cb.current = onCode;
  useEffect(() => {
    let stop = () => {}, dead = false;
    const hit = (code: string) => {
      const now = Date.now();
      if (code === last.current.code && now - last.current.at < 2000) return; // the same item still in view
      last.current = { code, at: now };
      cb.current(code);
    };
    (async () => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return setFail(t('no_camera'));
      try {
        const Detector = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> } }).BarcodeDetector;
        if (Detector) {
          const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
          if (dead) return stream.getTracks().forEach((x) => x.stop());
          video.current!.srcObject = stream; await video.current!.play();
          const track = stream.getVideoTracks()[0];
          if ((track.getCapabilities?.() as { torch?: boolean })?.torch) setTorch(track);
          const d = new Detector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'] });
          const timer = setInterval(async () => { try { const r = await d.detect(video.current!); if (r[0]) hit(r[0].rawValue); } catch { /* next frame */ } }, 250);
          stop = () => { clearInterval(timer); stream.getTracks().forEach((x) => x.stop()); };
        } else {
          const { BrowserMultiFormatReader } = await import('@zxing/browser');
          const c = await new BrowserMultiFormatReader().decodeFromConstraints({ video: { facingMode: 'environment' } }, video.current!, (r) => { if (r) hit(r.getText()); });
          if (dead) return c.stop();
          stop = () => c.stop();
        }
      } catch { setFail(t('no_camera')); }
    })();
    return () => { dead = true; stop(); };
  }, []);
  if (fail) return <p className="sh-note">{fail}</p>;
  return (
    <div className="sh-cam">
      <video ref={video} muted playsInline />
      <span className="sh-aim" aria-hidden="true" />
      {torch && <button className="sh-torch" aria-pressed={lit} onClick={() => { torch.applyConstraints({ advanced: [{ torch: !lit } as MediaTrackConstraintSet] }).then(() => setLit(!lit)).catch(() => {}); }}>{t('torch')}</button>}
    </div>
  );
}

export function Shopper() {
  const branch = Number(new URLSearchParams(location.hash.split('?')[1] ?? '').get('b')) || undefined;
  const [info, setInfo] = useState<Info | null>(null);
  const [lang, setLang] = useState<Lang>((localStorage.getItem('sg-lang') as Lang) || 'en');
  const [token, setToken] = useState(localStorage.getItem(KEY) ?? '');
  const [v, setV] = useState<View | null>(null);
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [cam, setCam] = useState(true);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const typed = useRef<HTMLInputElement>(null);
  const t = (k: string, p: Record<string, string | number> = {}) => (T[lang][k] ?? T.en[k] ?? k).replace(/\{(\w+)\}/g, (_, x) => String(p[x] ?? ''));
  const say = (e: unknown) => {
    const r = e instanceof ApiError ? e.data.reason as string | undefined : undefined;
    const k = r && ({ phone: 'bad_phone', at_till: 'at_till_any' } as Record<string, string>)[r] || r;
    setMsg({ text: k && T.en[k] ? t(k) : (e as Error).message, ok: false });
    beep(false);
  };
  const forget = () => { localStorage.removeItem(KEY); setToken(''); setV(null); setMsg(null); setSure(false); };

  useEffect(() => {
    shop<Info>(`/info${branch ? `?b=${branch}` : ''}`).then((i) => {
      setCurrency(i.currency as never); setInfo(i);
      if (!i.langs.includes(lang)) setLang(i.langs[0]);
    }).catch(() => setMsg({ text: T.en.net, ok: false }));
  }, []);
  useEffect(() => { localStorage.setItem('sg-lang', lang); document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'; }, [lang]);
  // The basket; while it waits at the counter the page checks every 3 seconds for "at the till" and "paid".
  useEffect(() => {
    if (!token) return;
    let live = true;
    const load = () => shop<View>(`/basket?t=${token}`).then((x) => { if (live) setV(x); }).catch((e) => { if (e instanceof ApiError && e.status === 404) forget(); });
    load();
    const timer = setInterval(() => { if (v?.status !== 'open') load(); }, 3000);
    return () => { live = false; clearInterval(timer); };
  }, [token, v?.status]);

  const start = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await shop<{ token: string }>('/start', { branch_id: info?.branch?.id ?? branch, phone, lang });
      localStorage.setItem(KEY, r.token); setToken(r.token);
    } catch (e) { say(e); } finally { setBusy(false); }
  };
  const scan = async (c: string) => {
    if (!c.trim() || busy) return;
    setBusy(true);
    try {
      const x = await shop<View>('/scan', { t: token, code: c.trim() });
      setV(x); beep(true);
      const a = x.added!;
      setMsg({ text: `${t('added')}: ${a.name}${a.options ? ` ${a.options}` : ''}${a.check ? ` · ${t('check')}` : ''}${a.tag ? ` · ${t('tag')}` : ''}`, ok: true });
    } catch (e) { say(e); } finally { setBusy(false); setCode(''); typed.current?.focus(); }
  };
  const qty = async (line: number, quantity: number) => {
    try { setV(await shop<View>('/qty', { t: token, line, quantity })); setMsg(null); } catch (e) { say(e); }
  };
  const move = async (to: 'finish' | 'reopen' | 'cancel') => {
    try { const x = await shop<View>(`/${to}`, { t: token }); setV(x); setMsg(null); setSure(false); } catch (e) { say(e); }
  };

  const head = (
    <header className="sh-head">
      <b>{info?.shop ?? ''}</b>
      {info && info.langs.length > 1 && <select aria-label={t('lang')} value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
        {info.langs.map((l) => <option key={l} value={l}>{NAMES[l]}</option>)}</select>}
    </header>
  );
  const note = msg && <div className={'sh-msg' + (msg.ok ? ' ok' : ' bad')} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>;

  if (!info) return <div className="sh">{head}{note ?? <p className="sh-note">…</p>}</div>;
  if (!info.on && !token) return <div className="sh">{head}<main className="sh-body"><h1>{t('welcome')}</h1><p>{t('off')}</p></main></div>;

  // Welcome: phone number (when the shop asks for it) and Start.
  if (!token || !v) return (
    <div className="sh">{head}
      <main className="sh-body">
        <h1>{t('welcome')}</h1>
        <p className="sh-sub">{t('intro')}</p>
        {info.device_name && <p className="sh-sub">{info.device_name}</p>}
        <label className="sh-field">{info.who === 'anyone' ? t('phone_opt') : t('phone')}
          <input inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && start()} /></label>
        <button className="sh-primary" disabled={busy || (info.who !== 'anyone' && phone.replace(/\D/g, '').length < 6)} onClick={start}>{t('start')}</button>
        {note}
        <p className="sh-fine">{t('privacy', { d: info.privacy_days })}</p>
      </main>
    </div>
  );

  if (v.status === 'paid' || v.status === 'cancelled' || v.status === 'abandoned' || v.status === 'to_counter') return (
    <div className="sh">{head}
      <main className="sh-body sh-center">
        <h1>{v.status === 'paid' ? t('paid') : t('gone')}</h1>
        {v.status === 'paid' && <p className="sh-big">{tk(v.total)}</p>}
        <button className="sh-primary" onClick={forget}>{t('new')}</button>
      </main>
    </div>
  );

  // Finished or at the till: the basket barcode for the cashier, and its number in case the scanner can't read it.
  if (v.status === 'finished' || v.status === 'at_till') return (
    <div className="sh">{head}
      <main className="sh-body sh-center">
        {v.status === 'at_till' ? <h1>{v.till ? t('at_till', { t: v.till }) : t('at_till_any')}</h1> : <h1>{t('show')}</h1>}
        <div className="sh-code" dangerouslySetInnerHTML={{ __html: barcodeSvg(v.code, 64, 22) }} />
        <div className="sh-mono">{v.code}</div>
        <div className="sh-no"><span>{t('number')}</span><b>{v.basket_no}</b></div>
        <p className="sh-sum">{t('items', { n: v.items })} · <b>{tk(v.total)}</b></p>
        {v.status === 'at_till' && <p className="sh-sum">{t('at_till_note')}</p>}
        {v.status === 'finished' && <button className="sh-ghost" onClick={() => move('reopen')}>{t('back')}</button>}
      </main>
    </div>
  );

  return (
    <div className="sh">{head}
      <main className="sh-body sh-scan">
        {cam ? <Camera onCode={scan} t={t} /> : null}
        <div className="sh-type">
          <input ref={typed} autoFocus={info.scanner} inputMode={info.scanner ? 'none' : 'text'} placeholder={t('type')} value={code}
            onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && scan(code)} />
          <button onClick={() => scan(code)} disabled={!code.trim() || busy}>{t('add')}</button>
          <button className="sh-ghost" aria-pressed={cam} onClick={() => setCam(!cam)}>{t('camera')}</button>
        </div>
        {note}
        <div className="sh-no-inline">{t('number')} <b>{v.basket_no}</b></div>
        <ul className="sh-lines">
          {v.lines.map((l, i) => (
            <li key={i} className={l.problem ? 'bad' : ''}>
              <div className="sh-name"><b>{l.name}</b>{l.options && <span> {l.options}</span>}
                <span className="sh-meta">{l.label ? `${(l.quantity / (l.measure?.size ?? 1)).toFixed(3)} ${l.measure?.code.toLowerCase() ?? ''}` : `${tk(l.price)} · ${l.unit}`}
                  {l.offer && <em> · {l.offer} −{tk(l.discount)}</em>}{l.restricted && ` · ${t('check')}`}{l.problem && ` · ${l.problem}`}</span></div>
              {l.label ? <button className="sh-ghost" onClick={() => qty(i, 0)}>{t('remove')}</button> : (
                <div className="sh-qty">
                  <button aria-label={t('remove')} onClick={() => qty(i, l.quantity - 1)}>−</button>
                  <span>{l.quantity}</span>
                  <button aria-label={t('add')} onClick={() => qty(i, l.quantity + 1)}>+</button>
                </div>)}
              <b className="sh-amt">{tk(l.line - l.discount)}</b>
            </li>
          ))}
          {!v.lines.length && <li className="sh-empty">{t('empty')}</li>}
        </ul>
        {sure ? <div className="sh-sure"><p>{t('confirm_cancel')}</p><button className="sh-danger" onClick={() => move('cancel')}>{t('sure')}</button><button className="sh-ghost" onClick={() => setSure(false)}>{t('back')}</button></div>
          : <button className="sh-link" onClick={() => setSure(true)}>{t('cancel')}</button>}
      </main>
      <footer className="sh-foot">
        <div><span>{t('items', { n: v.items })}{v.saved > 0 && ` · ${t('saved')} ${tk(v.saved)}`}</span><b>{t('total')} {tk(v.total)}</b></div>
        <button className="sh-primary" disabled={!v.lines.length} onClick={() => move('finish')}>{t('finish')}</button>
      </footer>
    </div>
  );
}
