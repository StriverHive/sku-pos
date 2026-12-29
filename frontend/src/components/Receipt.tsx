import { useEffect, useState } from 'react';
import { api, payLabel, qtyText, tk, type Sale, type Settings } from '../app/api';

const pad = (a: string, b: string) => <div className="spread"><span>{a}</span><span>{b}</span></div>;

// 80 mm thermal-printer receipt. Printing shows only the receipt (see @media print).
export function ReceiptModal({ sale, refunded = 0, onClose }: { sale: Sale; refunded?: number; onClose: () => void }) {
  const [shop, setShop] = useState<Settings | null>(null);
  useEffect(() => { api<Settings>('/settings').then(setShop); }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' || e.key === 'Enter') onClose(); };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [onClose]);
  if (!shop) return null;
  const items = sale.lines.reduce((s, l) => s + (l.measure ? 1 : l.quantity), 0);
  // The branch's own header, footer and clock where set; else the shop's.
  const b = sale.branch;
  const head = { name: b?.receipt_name || shop.name, address: b?.address || shop.address, phone: b?.phone || shop.phone, footer: b?.receipt_footer || shop.receipt_footer };

  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 380 }} onClick={(e) => e.stopPropagation()}>
        <div className="receipt">
          <div className="c big">{head.name}</div>
          <div className="c">{head.address}</div>
          {head.phone && <div className="c">Phone: {head.phone}</div>}
          {b?.vat_reg && <div className="c">VAT reg: {b.vat_reg}</div>}
          <hr />
          {pad(sale.invoice_no, new Date(sale.created_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short', ...(b?.tz ? { timeZone: b.tz } : {}) }))}
          {sale.voided_at && <div className="c big">*** CANCELLED ***</div>}
          {sale.exchange_of && <div className="c">EXCHANGE for {sale.exchange_of}</div>}
          {sale.prepared_by && <div>Served by: {sale.prepared_by}</div>}
          {sale.till && <div>Counter: {sale.till}</div>}
          {sale.customer && <div>Customer: {sale.customer.name} {sale.customer.phone}</div>}
          <hr />
          <table><tbody>
            {sale.lines.map((l, i) => (
              <tr key={i}><td>
                {l.name}{l.options && ` ${l.options}`}<br />
                <span>&nbsp;&nbsp;{l.measure ? `${qtyText(l.quantity, { ...l.measure, unit_id: 0, name: '', measure: 'weight' })}${l.hand_written ? ' (hand-written)' : ''} × ${l.unit_price.toFixed(2)}/${l.measure.code.toLowerCase()}` : `${l.quantity} ${l.unit} × ${l.unit_price.toFixed(2)}`}</span>
              </td><td style={{ textAlign: 'right', verticalAlign: 'bottom' }}>{l.line_total.toFixed(2)}</td></tr>
            ))}
            {(sale.offers ?? []).map((o, i) => (
              <tr key={'o' + i}><td>&nbsp;&nbsp;{o.label}{o.code ? ` (${o.code})` : ''}</td><td style={{ textAlign: 'right' }}>-{Number(o.amount).toFixed(2)}</td></tr>
            ))}
          </tbody></table>
          <hr />
          {pad(`Subtotal (${items} items)`, sale.subtotal.toFixed(2))}
          {Number(sale.offer_discount) > 0 && pad('Offers', '-' + Number(sale.offer_discount).toFixed(2))}
          {sale.discount - Number(sale.offer_discount ?? 0) > 0.004 && pad('Discount', '-' + (sale.discount - Number(sale.offer_discount ?? 0)).toFixed(2))}
          {sale.vat > 0 && pad(`VAT ${shop.vat_percent}%`, sale.vat.toFixed(2))}
          <div className="big">{pad('TOTAL', tk(sale.total))}</div>
          {sale.discount > 0 && <div style={{ textAlign: 'center' }}>You saved {tk(sale.discount)}</div>}
          {sale.credit > 0 && pad('Returned items', '-' + sale.credit.toFixed(2))}
          {sale.credit > 0 && pad('Amount due', (sale.total - sale.credit).toFixed(2))}
          <hr />
          {sale.on_credit > 0 && pad('On account', sale.on_credit.toFixed(2))}
          {Number(sale.points_paid) > 0 && pad(`Paid with ${sale.points_used} points`, Number(sale.points_paid).toFixed(2))}
          {(sale.payments?.length ?? 0) > 1 ? sale.payments!.map((p, i) => <div key={i}>{pad(`Paid by ${p.method}${p.reference ? ` (${p.reference})` : ''}`,
              (p.kind === 'cash' && sale.change_due ? Number(p.amount) + Number(sale.change_due) : Number(p.amount)).toFixed(2))}</div>)
            : sale.total - sale.credit - sale.on_credit - Number(sale.points_paid ?? 0) > 0 && pad(`Paid by ${payLabel(sale.payment_method)}${sale.payments?.[0]?.reference ? ` (${sale.payments[0].reference})` : ''}`, (sale.cash_received ?? sale.total - sale.credit - Number(sale.points_paid ?? 0)).toFixed(2))}
          {refunded > 0 && pad(`Given back (${payLabel(sale.payment_method === 'Split' ? 'Cash' : sale.payment_method)})`, refunded.toFixed(2))}
          {sale.change_due != null && sale.total - sale.credit > 0 && pad('Change', sale.change_due.toFixed(2))}
          <hr />
          {(Number(sale.points_earned) > 0 || sale.points_balance != null) && sale.customer && <div className="c">
            {Number(sale.points_earned) > 0 && `Points earned: ${sale.points_earned}. `}{sale.points_balance != null && `Points now: ${sale.points_balance}`}</div>}
          {(sale.checks ?? []).filter((k) => k.type !== 'age').map((k, i) => <div key={'k' + i}>{k.type === 'rx'
            ? `Rx ${k.rx_no || (k.seen ? 'seen' : '')}${k.doctor ? ` · Dr ${k.doctor}` : ''}${k.patient ? ` · ${k.patient}` : ''}`
            : `Buyer: ${k.name} ${k.phone}`}</div>)}
          {sale.kisti && <>
            <div className="c">INSTALLMENT PLAN {sale.kisti.plan_no}{sale.kisti.imei && ` · IMEI ${sale.kisti.imei}`}</div>
            {Number(sale.kisti_charge) > 0 && pad('Service charge', Number(sale.kisti_charge).toFixed(2))}
            {sale.kisti.parts.map((p) => <div key={p.n}>{pad(`${p.n}. ${new Date(p.due_date + 'T00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`, Number(p.amount).toFixed(2))}</div>)}
            <hr />
          </>}
          {sale.returned_amount > 0 && <div className="c">Items worth {sale.returned_amount.toFixed(2)} were returned from this bill</div>}
          <div className="c">{head.footer}</div>
        </div>
        <div className="row" style={{ marginTop: 14, justifyContent: 'center' }}>
          <button className="primary" onClick={() => print()}>Print receipt</button>
          <button onClick={onClose}>New sale (Enter)</button>
        </div>
      </div>
    </div>
  );
}
