// Setup → Rules: how the shop works. Each section has its title and purpose on the left and its settings on the right;
// one save bar appears only when something changed, and saves the shop rules and the loyalty points together.
import { notesOf } from '../accounts/Drawer';
import { useEffect, useState } from 'react';
import { api, tk, type Settings, cur } from '../../app/api';
import type { PointSettings } from '../sales/Loyalty';
import type { KistiRules } from '../sales/Installments';
import type { GuardRules } from '../sales/Holds';

type Tpl = { soon: string; overdue: string; late: string; pay: string };
type RemindSettings = { gap: number; lang: 'en' | 'bn'; pay_number: string; templates: { en: Tpl; bn: Tpl }; defaults: { en: Tpl; bn: Tpl } };
const TPL = [['soon', 'Not due yet'], ['overdue', 'Overdue'], ['late', 'Unpaid 60+ days'], ['pay', 'Payment line (added when a number is set)']] as const;

type Opt<T> = readonly (readonly [T, string])[];

// Two or three choices side by side: faster to read and change than a dropdown.
export function Segmented<T extends string | number | boolean>({ value, options, onChange, label, off, tips }: { value: T; options: Opt<T>; onChange: (v: T) => void; label: string; off?: readonly T[]; tips?: Partial<Record<string, string>> }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map(([v, l]) => (
        <button type="button" key={String(v)} role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} disabled={off?.includes(v)}
          data-tip={off?.includes(v) ? 'Comes in a later update' : tips?.[String(v)]} onClick={() => onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

function Num({ value, unit, onChange, label, before }: { value: number | string; unit: string; onChange: (v: string) => void; label: string; before?: boolean }) {
  return (
    <div className={'num-unit' + (before ? ' before' : '')}>
      {before && <span>{unit}</span>}
      <input aria-label={label} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} />
      {!before && <span>{unit}</span>}
    </div>
  );
}

export const Row = ({ label, hint, rec, children }: { label: string; hint: string; rec?: string; children: React.ReactNode }) => (
  <div className="rule">
    <div><div className="rule-label">{label}</div><div className="rule-hint">{hint}</div>{rec && <div className="rule-rec">Recommended: {rec}</div>}</div>
    <div className="rule-control">{children}</div>
  </div>
);

export const Section = ({ title, about, children }: { title: string; about: string; children: React.ReactNode }) => (
  <section className="rule-section">
    <div className="rule-about"><h2>{title}</h2><p>{about}</p></div>
    <div className="card rule-card">{children}</div>
  </section>
);

const BW = [['block', 'Block'], ['warn', 'Warn']] as const;
const ONOFF = [[true, 'On'], [false, 'Off']] as const;

export function Rules() {
  const [shop, setShop] = useState<Settings | null>(null);
  const [pts, setPts] = useState<PointSettings | null>(null);
  const [rem, setRem] = useState<RemindSettings | null>(null);
  const [ks, setKs] = useState<KistiRules | null>(null);
  const [off, setOff] = useState<{ manual_with_offers: boolean } | null>(null);
  const [tplLang, setTplLang] = useState<'en' | 'bn'>('bn');
  const [showTpl, setShowTpl] = useState(false);
  const [orig, setOrig] = useState('');
  const [state, setState] = useState<'' | 'saving' | 'saved'>('');
  const [err, setErr] = useState('');
  const [gd, setGd] = useState<GuardRules | null>(null);
  const load = async () => {
    const g = await api<GuardRules>('/till-guard/rules');
    setGd(g);
    const [s, p, m, k, o] = await Promise.all([api<Settings>('/settings'), api<PointSettings>('/points/settings'), api<RemindSettings>('/reminders/settings'), api<KistiRules>('/kisti/settings'),
      api<{ manual_with_offers: boolean }>('/offers-settings')]);
    setShop(s); setPts(p); setRem(m); setKs(k); setOff(o); setOrig(JSON.stringify([s, p, m, k, o, g]));
  };
  useEffect(() => { load(); }, []);
  if (!shop || !pts || !rem || !ks || !off || !gd) return null;
  const dirty = JSON.stringify([shop, pts, rem, ks, off, gd]) !== orig;
  const eg = (p: Partial<GuardRules>) => { setState(''); setGd({ ...gd, ...p }); };
  const ek = (p: Partial<KistiRules>) => { setState(''); setKs({ ...ks, ...p }); };
  const plan = (i: number, p: Partial<KistiRules['plans'][number]>) => ek({ plans: ks.plans.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const er = (p: Partial<RemindSettings>) => { setState(''); setRem({ ...rem, ...p }); };
  const ed = (p: Partial<Settings>) => { setState(''); setShop({ ...shop, ...p }); };
  const ep = (p: Partial<PointSettings>) => { setState(''); setPts({ ...pts, ...p }); };
  const save = async () => {
    setState('saving');
    try { await api('/settings', shop); await api('/holds/rules', shop); await api('/points/settings', pts); await api('/reminders/settings', rem); await api('/kisti/settings', ks); await api('/offers-settings', off); await api('/till-guard/rules', gd); setErr(''); await load(); setState('saved'); }
    catch (e) { setErr((e as Error).message); setState(''); }
  };
  const spend = Number(pts.spend) || 0, value = Number(pts.value) || 0;
  const back = spend ? (value / spend) * 100 : 0;
  const example = 1500;

  return (
    <div className="rules-page">
      <div className="page-head"><h1>Rules</h1>
        <p className="muted">How the shop works. Each rule starts at the recommended setting; change it only if your shop works differently.</p></div>

      <Section title="Sales" about="VAT on bills and what the till does with expired stock.">
        <Row label="VAT added to bills" hint="Use 0 if your prices already include VAT.">
          <Num label="VAT percent" unit="%" value={shop.vat_percent} onChange={(v) => ed({ vat_percent: v as unknown as number })} /></Row>
        <Row label="Selling expired goods" rec={shop.expired_sale_rule !== 'block' ? 'Block' : undefined}
          hint={shop.expired_sale_rule === 'block' ? 'The till refuses a sale that needs expired stock.' : 'The cashier is asked and can still sell it. Only for goods safe past the date.'}>
          <Segmented label="Selling expired goods" value={shop.expired_sale_rule} options={BW} onChange={(v) => ed({ expired_sale_rule: v })} /></Row>
      </Section>

      <Section title="Offers" about="How offers and the cashier's own discount work together. Offers themselves are made under Sales → Offers.">
        <Row label="Cashier discount on top of an offer" rec={off.manual_with_offers ? 'Off' : undefined}
          hint={off.manual_with_offers ? 'The cashier can type an extra discount even when an offer already applies.' : 'When an offer applies, the extra discount box is locked, so one bill never gets two discounts by mistake.'}>
          <Segmented label="Discount on top of offers" value={off.manual_with_offers} options={ONOFF} onChange={(v) => { setState(''); setOff({ manual_with_offers: v }); }} /></Row>
      </Section>

      <Section title="Purchasing" about="Deliveries that don't match the order, and keeping your profit when costs go up.">
        <Row label="Supplier delivers more than ordered" rec={shop.over_receipt_rule !== 'warn' ? 'Warn' : undefined}
          hint={shop.over_receipt_rule === 'block' ? 'The receiver can never accept more than the order.'
            : shop.over_receipt_rule === 'warn' ? 'The receiver is warned but can accept the extra, which you then pay for.'
            : 'Extra within the limit is accepted without asking; above it is refused.'}>
          <Segmented label="Over-delivery" value={shop.over_receipt_rule} options={[['warn', 'Warn'], ['block', 'Block'], ['limit', 'Limit']] as const} onChange={(v) => ed({ over_receipt_rule: v })} /></Row>
        {shop.over_receipt_rule === 'limit' && <Row label="Extra allowed without asking" hint="5 means 105 accepted on an order of 100.">
          <Num label="Extra allowed" unit="%" value={shop.over_receipt_limit_pct} onChange={(v) => ed({ over_receipt_limit_pct: Number(v) || 0 })} /></Row>}
        <Row label="Minimum profit" hint="If a delivery costs more and the price would leave less profit than this, the receiver is asked to update the price.">
          <Num label="Minimum profit" unit="%" value={shop.min_margin_pct} onChange={(v) => ed({ min_margin_pct: v as unknown as number })} /></Row>
      </Section>

      <Section title="Cash and credit" about="The cash drawer, shortages, and how much credit customers can run up.">
        <Row label="Cash sales need an open drawer" rec={!shop.drawer_required ? 'On' : undefined}
          hint={shop.drawer_required ? 'Count the float each morning before the first cash sale. Card and mobile payments work any time.' : 'Cash sales work without opening the drawer.'}>
          <Segmented label="Open drawer" value={shop.drawer_required} options={ONOFF} onChange={(v) => ed({ drawer_required: v })} /></Row>
        <Row label="Flag a cash shortage from" hint="Shortages this size or bigger show in red in the day history.">
          <Num label="Shortage flag" unit={cur()} before value={shop.cash_short_flag} onChange={(v) => ed({ cash_short_flag: v as unknown as number })} /></Row>
        <Row label="Change kept in the drawer each night" hint="Suggested when closing the drawer; the rest goes to the safe. Next morning the drawer opens with this amount.">
          <Num label="Change kept" unit={cur()} before value={shop.drawer_float} onChange={(v) => ed({ drawer_float: v as unknown as number })} /></Row>
        <Row label="Notes and coins to count" hint={`Shown when counting the drawer, biggest first, separated by commas. Leave empty for the usual ones of your currency (${notesOf({ ...shop, cash_notes: "" }).join(', ')}).`}>
          <input aria-label="Notes and coins" value={shop.cash_notes} placeholder={notesOf({ ...shop, cash_notes: '' }).join(', ')} style={{ width: 260 }}
            onChange={(e) => ed({ cash_notes: e.target.value })} /></Row>
        <Row label="Customer over their credit limit" rec={shop.credit_limit_rule !== 'block' ? 'Block' : undefined}
          hint={shop.credit_limit_rule === 'block' ? 'The till refuses credit above the limit.' : 'The cashier is asked and can still allow it.'}>
          <Segmented label="Over credit limit" value={shop.credit_limit_rule} options={BW} onChange={(v) => ed({ credit_limit_rule: v })} /></Row>
        <Row label="Credit is overdue after" hint="Customers with older unpaid bills are marked overdue.">
          <Num label="Overdue days" unit="days" value={shop.credit_days} onChange={(v) => ed({ credit_days: Number(v) || 0 })} /></Row>
      </Section>

      <Section title="Loyalty points" about="Customers picked at the till earn points and spend them as money off. Points customers hold are shown as a debt in the books.">
        <Row label="Points" hint={pts.on ? 'Earned and used at the till.' : 'No points are earned or used. Points already held are kept.'}>
          <Segmented label="Loyalty points" value={pts.on} options={ONOFF} onChange={(v) => ep({ on: v })} /></Row>
        {pts.on && <>
          <div className="rule-summary">
            <div><b>{back.toFixed(2)}%</b><span>back to the customer</span></div>
            <div><b>{spend ? Math.floor(example / spend) : 0} points</b><span>on a {tk(example)} bill</span></div>
            <div><b>{pts.held.toLocaleString()}</b><span>points held now ({tk(pts.held * value)})</span></div>
          </div>
          <Row label="Spend for 1 point" hint="On the bill after discount, without VAT. Fractions are dropped.">
            <Num label="Spend for 1 point" unit={cur()} before value={pts.spend} onChange={(v) => ep({ spend: v as unknown as number })} /></Row>
          <Row label="1 point is worth" hint={pts.held ? `Changing it also changes the ${pts.held.toLocaleString()} points customers hold.` : 'Money off for each point used.'}>
            <Num label="Point value" unit={cur()} before value={pts.value} onChange={(v) => ep({ value: v as unknown as number })} /></Row>
          <Row label="Fewest points used at once" hint="Below this the till does not offer points.">
            <Num label="Minimum points" unit="points" value={pts.min} onChange={(v) => ep({ min: Number(v) || 0 })} /></Row>
          <Row label="Points expire after" hint="Unused points expire this long after the bill that earned them.">
            <Num label="Expiry" unit="months" value={pts.months} onChange={(v) => ep({ months: Number(v) || 0 })} /></Row>
          <div className="rule-sub"><div className="rule-label">Points per department</div><div className="rule-hint">Use Half or None where profit is thin, such as grocery or phones.</div></div>
          {pts.departments.map((d, i) => (
            <div className="rule dept" key={d.id}><div className="rule-label">{d.name}</div>
              <div className="rule-control"><Segmented label={`Points in ${d.name}`} value={d.points_rate} options={[[1, 'Normal'], [0.5, 'Half'], [0, 'None']] as const}
                onChange={(v) => { const departments = [...pts.departments]; departments[i] = { ...d, points_rate: v }; ep({ departments }); }} /></div></div>))}
        </>}
      </Section>

      <Section title="Installments" about="Selling on monthly installments: a down payment now, the rest in equal monthly parts. Every rule here is yours to set.">
        <Row label="Sell on installments" hint={ks.on ? 'The till offers Installments when a customer is picked.' : 'The till does not offer kisti. Running plans continue.'}>
          <Segmented label="Installments" value={ks.on} options={ONOFF} onChange={(v) => ek({ on: v })} /></Row>
        {ks.on && <>
          <Row label="Minimum down payment" hint="Share of the bill paid at the till.">
            <Num label="Minimum down payment" unit="%" value={ks.min_down_pct} onChange={(v) => ek({ min_down_pct: v as unknown as number })} /></Row>
          <div className="rule-sub"><div className="rule-label">Plans offered</div>
            <div className="rule-hint">Months and service charge (% of what is left after the down payment, added to it and counted as income).</div></div>
          {ks.plans.map((p, i) => (
            <div className="rule dept" key={i}>
              <div className="row tight">
                <Num label={`Plan ${i + 1} months`} unit="months" value={p.months} onChange={(v) => plan(i, { months: Number(v) || 0 })} />
                <Num label={`Plan ${i + 1} charge`} unit="% charge" value={p.charge} onChange={(v) => plan(i, { charge: v as unknown as number })} />
              </div>
              <div className="rule-control"><button type="button" className="link" disabled={ks.plans.length === 1}
                onClick={() => ek({ plans: ks.plans.filter((_, j) => j !== i) })}>Remove</button></div>
            </div>))}
          <div className="rule dept"><button type="button" className="link" style={{ justifySelf: "start" }} onClick={() => ek({ plans: [...ks.plans, { months: (ks.plans.at(-1)?.months ?? 0) + 3, charge: 0 }] })}>+ Add plan</button></div>
          <Row label="NID number required" hint="The customer's national ID is kept on their profile.">
            <Segmented label="NID required" value={ks.nid_required} options={ONOFF} onChange={(v) => ek({ nid_required: v })} /></Row>
          <Row label="Guarantor needed from" hint={ks.guarantor_months ? `Plans of ${ks.guarantor_months} months or more need a guarantor's name and phone.` : 'Never asked.'}>
            <Num label="Guarantor from months" unit="months" value={ks.guarantor_months} onChange={(v) => ek({ guarantor_months: Number(v) || 0 })} /></Row>
          <div className="rule-sub"><div className="rule-label">Departments that sell on installments</div></div>
          {ks.departments.map((d, i) => (
            <div className="rule dept" key={d.id}><div className="rule-label">{d.name}</div>
              <div className="rule-control"><Segmented label={`Installments in ${d.name}`} value={d.kisti_allowed} options={[[true, 'Allowed'], [false, 'No']] as const}
                onChange={(v) => { const departments = [...ks.departments]; departments[i] = { ...d, kisti_allowed: v }; ek({ departments }); }} /></div></div>))}
        </>}
      </Section>

      <Section title="Due reminders" about="Ready WhatsApp messages for customers who owe money (Sales → Customers → Remind overdue). The wording gets firmer the later they are.">
        <Row label="Remind the same customer again after" hint="Customers reminded more recently are hidden from the list.">
          <Num label="Days between reminders" unit="days" value={rem.gap} onChange={(v) => er({ gap: Number(v) || 0 })} /></Row>
        <Row label="Message language" hint="The cashier can still switch it on the Remind page.">
          <Segmented label="Message language" value={rem.lang} options={[['bn', 'বাংলা'], ['en', 'English']] as const} onChange={(v) => er({ lang: v })} /></Row>
        <Row label="Mobile payment number" hint='Added at the end of each message, e.g. "bKash 01700-112233". Leave empty to leave it out.'>
          <input className="text-control" aria-label="Payment number" value={rem.pay_number} placeholder="bKash 01700-112233 or PayPal name" onChange={(e) => er({ pay_number: e.target.value })} /></Row>
        <div className="rule-sub spread">
          <div><div className="rule-label">Message wording</div><div className="rule-hint">{'{name} {shop} {amount} {since} {days} {phone} {pay}'} are filled in for each customer.</div></div>
          <button type="button" className="link" onClick={() => setShowTpl(!showTpl)}>{showTpl ? 'Hide' : 'Edit wording'}</button>
        </div>
        {showTpl && <div className="tpl-edit">
          <div className="spread">
            <Segmented label="Wording language" value={tplLang} options={[['bn', 'বাংলা'], ['en', 'English']] as const} onChange={setTplLang} />
            <button type="button" className="link" onClick={() => er({ templates: { ...rem.templates, [tplLang]: rem.defaults[tplLang] } })}>Back to the built-in wording</button>
          </div>
          {TPL.map(([k, l]) => <label key={k} className="stack">{l}
            <textarea rows={k === 'pay' ? 1 : 3} value={rem.templates[tplLang][k]}
              onChange={(e) => er({ templates: { ...rem.templates, [tplLang]: { ...rem.templates[tplLang], [k]: e.target.value } } })} /></label>)}
        </div>}
      </Section>

      <Section title="Hold bill" about="A cashier can put a bill aside (F8) while the customer fetches something, serve the next customer, and finish it later at any counter.">
        <Row label="Allow holding bills" hint={shop.hold_enabled ? 'The till shows Hold (F8) and Held (n).' : 'The till has no Hold button.'} rec={!shop.hold_enabled ? 'On' : undefined}>
          <Segmented label="Hold bills" value={shop.hold_enabled} options={ONOFF} onChange={(v) => ed({ hold_enabled: v })} /></Row>
        {shop.hold_enabled && <>
          <Row label="Recall at" hint={shop.hold_recall === 'branch' ? 'Any counter of the same branch can finish a held bill.' : 'Only the counter that held it.'} rec={shop.hold_recall !== 'branch' ? 'Any counter in the branch' : undefined}>
            <Segmented label="Recall at" value={shop.hold_recall} options={[['branch', 'Any counter in the branch'], ['till', 'Same counter only']] as const} onChange={(v) => ed({ hold_recall: v })} /></Row>
          <Row label="Bills on hold at once" hint="Per branch. When it is full, finish or delete one first." rec={shop.hold_limit !== 20 ? '20' : undefined}>
            <input type="number" className="num" min={1} max={100} value={shop.hold_limit} onChange={(e) => ed({ hold_limit: Number(e.target.value) })} /></Row>
          <Row label="A held bill lasts" hint={shop.hold_hours ? `It disappears from the till ${shop.hold_hours} hours after it was held.` : 'Until the end of the day.'} rec={shop.hold_hours ? 'End of the day' : undefined}>
            <Segmented label="Hold lasts" value={shop.hold_hours ? 'hours' : 'day'} options={[['day', 'End of the day'], ['hours', 'Some hours']] as const} onChange={(v) => ed({ hold_hours: v === 'day' ? null : 2 })} />
            {shop.hold_hours && <input type="number" className="num" min={1} max={72} value={shop.hold_hours} aria-label="Hours" onChange={(e) => ed({ hold_hours: Number(e.target.value) || 1 })} />}</Row>
          <Row label="Print a hold slip" hint="A slip with a barcode; scan it at any counter to bring the bill back." rec={!shop.hold_slip ? 'On' : undefined}>
            <Segmented label="Hold slip" value={shop.hold_slip} options={ONOFF} onChange={(v) => ed({ hold_slip: v })} /></Row>
          <Row label="When the last drawer closes" hint={shop.hold_on_close === 'ask' ? 'Ask whether to delete the bills still on hold.' : 'Delete them by itself (kept in the record).'} rec={shop.hold_on_close !== 'ask' ? 'Ask' : undefined}>
            <Segmented label="On close" value={shop.hold_on_close} options={[['ask', 'Ask'], ['delete', 'Delete them']] as const} onChange={(v) => ed({ hold_on_close: v })} /></Row>
        </>}
      </Section>

      <Section title="Manager approval at the till" about="Risky till actions can need the manager PIN, or be recorded for the report (Sales → Approvals at the till). Off changes nothing at the till.">
        <Row label="Approval" hint={GUARD_HINT[gd.level]}>
          <Segmented label="Approval" value={gd.level} options={[['off', 'Off'], ['light', 'Light'], ['full', 'Full'], ['custom', 'Custom']] as const}
            onChange={(v) => eg({ level: v, custom: v === 'custom' && !Object.keys(gd.custom).length ? gd.modes : gd.custom })} /></Row>
        {gd.level === 'custom' && GUARD_ACTIONS.map(([a, label, hint]) => (
          <Row key={a} label={label} hint={`${hint ? `${hint}. ` : ''}${MODE_HINT[gd.custom[a] ?? 'free']}`}>
            <Segmented label={label} value={gd.custom[a] ?? 'free'} options={[['free', 'Free'], ['record', 'Record only'], ['pin', 'Needs PIN']] as const} tips={MODE_HINT}
              onChange={(v) => eg({ custom: { ...gd.custom, [a]: v } })} /></Row>
        ))}
        {gd.level !== 'off' && <>
          <Row label="A discount is big from" hint="The cashier's extra discount over either amount (whichever comes first). Offers never count.">
            <span className="row tight">
              <input type="number" className="num" min={0} max={100} step="0.5" value={gd.discount_pct} aria-label="Percent" onChange={(e) => eg({ discount_pct: Number(e.target.value) })} />%
              <span className="muted">or</span>
              <input type="number" className="num" min={0} value={gd.discount_tk} aria-label="Amount" onChange={(e) => eg({ discount_tk: Number(e.target.value) })} />{cur()}
            </span></Row>
          <Row label="A refund needs the PIN from" hint={gd.refund_tk === null ? 'Every refund follows its setting above.' : `Refunds up to ${tk(gd.refund_tk)} are only recorded. Refunds to the customer's credit are always only recorded.`}>
            <span className="row tight">
              <input type="number" className="num" min={0} placeholder="Any" value={gd.refund_tk ?? ''} aria-label="Refund amount"
                onChange={(e) => eg({ refund_tk: e.target.value === '' ? null : Number(e.target.value) })} />{cur()}
            </span></Row>
          <Row label="One PIN covers the bill" hint={gd.whole_bill ? 'After one approval, the rest of that bill needs no PIN.' : 'Every action asks again.'}>
            <Segmented label="Whole bill" value={gd.whole_bill} options={ONOFF} onChange={(v) => eg({ whole_bill: v })} /></Row>
        </>}
      </Section>

      <p className="muted rules-foot">Batch and expiry tracking is switched on per product, in Products.</p>

      {(dirty || state || err) && (
        <div className="save-bar" role="status">
          <span>{err ? <span className="bad-text">{err}</span> : state === 'saved' && !dirty ? 'Saved' : 'You have unsaved changes'}</span>
          {dirty && <div className="row tight">
            <button type="button" onClick={() => { const [s, p, m, k] = JSON.parse(orig); setShop(s); setPts(p); setRem(m); setKs(k); setErr(''); }}>Discard</button>
            <button type="button" className="primary" disabled={state === 'saving'} onClick={save}>{state === 'saving' ? 'Saving…' : 'Save changes'}</button>
          </div>}
        </div>
      )}
    </div>
  );
}

const GUARD_HINT = {
  off: 'Nothing is asked and nothing is recorded; the till works as it always has.',
  light: 'PIN for cancelling a sale and a big discount. Removing items, clearing a bill, deleting a held bill and refunds are recorded.',
  full: 'PIN for every risky action: removing items, clearing a bill, cancelling a sale, a big discount, deleting a held bill, credit over the limit, expired goods, refunds.',
  custom: 'Choose for each action below.',
} as const;
const MODE_HINT = {
  free: 'Allowed; nothing is asked or recorded.',
  record: 'Allowed without a PIN; kept in Sales → Approvals at the till.',
  pin: "Asks the manager's PIN; the approval and any wrong PIN are kept in the report.",
} as const;
const GUARD_ACTIONS = [
  ['remove_item', 'Remove an item', 'Taking an item off the bill, or lowering its quantity'],
  ['clear_bill', 'Clear the bill', 'Emptying a bill that has items'],
  ['void_sale', 'Cancel a sale', 'Cancelling a finished bill (Sales → Bills)'],
  ['discount', 'Big discount', "The cashier's extra discount over the limit below"],
  ['delete_hold', 'Delete a held bill', ''],
  ['credit_over', 'Credit over the limit', 'Only when the credit rule is Warn'],
  ['expired', 'Sell expired goods', 'Only when the expired rule is Warn'],
  ['refund', 'Return or refund', 'Money paid back to a customer. An even exchange is always free'],
  ['void_payment', 'Cancel a customer payment', 'A Credit or installment payment taken by mistake'],
] as const;
