// Printable A4 documents: purchase order (for the supplier) and goods receipt (for the file).
import { useEffect, useState, type ReactNode } from 'react';
import { api, day, STATUS, tk, type Grn, type PO, type Settings } from '../app/api';

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: (shop: Settings) => ReactNode }) {
  const [shop, setShop] = useState<Settings | null>(null);
  useEffect(() => { api<Settings>('/settings').then(setShop); }, []);
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 820 }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <span className="muted grow">{title}: choose a printer, or "Save as PDF"</span>
          <button className="primary" onClick={() => print()}>Print / PDF</button>
          <button onClick={onClose}>Close</button>
        </div>
        {shop && <div className="a4">{children(shop)}</div>}
      </div>
    </div>
  );
}

export const Head = ({ shop, doc, no, date }: { shop: Settings; doc: string; no: string; date: string }) => (
  <div className="spread" style={{ alignItems: 'flex-start', borderBottom: '2px solid #000', paddingBottom: 10, marginBottom: 14 }}>
    <div><h1>{shop.name}</h1><div>{shop.address}</div><div>Phone: {shop.phone}</div></div>
    <div style={{ textAlign: 'right' }}><h1>{doc}</h1><div className="mono" style={{ fontSize: 14 }}>{no}</div><div>Date: {day(date)}</div></div>
  </div>
);

export function PODoc({ po, onClose }: { po: PO; onClose: () => void }) {
  const total = po.lines.reduce((s, l) => s + l.quantity * l.unit_price, 0);
  return (
    <Sheet title={po.po_no} onClose={onClose}>{(shop) => (
      <>
        <Head shop={shop} doc="PURCHASE ORDER" no={po.po_no} date={po.sent_at ?? po.created_at} />
        <div className="spread" style={{ alignItems: 'flex-start', marginBottom: 14 }}>
          <div><b>To (supplier)</b><div>{po.supplier}</div><div>{po.supplier_address}</div><div>{po.supplier_phone}</div></div>
          <div style={{ textAlign: 'right' }}>
            <div>Please deliver by: <b>{day(po.expected_date)}</b></div>
            <div>Deliver to: {shop.name}</div>
            {po.status === 'draft' && <div><b>DRAFT: not yet confirmed</b></div>}
          </div>
        </div>
        <table>
          <thead><tr><th>#</th><th>Item</th><th>SKU</th><th className="r">Quantity</th><th className="r">Price</th><th className="r">Amount</th></tr></thead>
          <tbody>{po.lines.map((l, i) => (
            <tr key={l.id}><td>{i + 1}</td><td>{l.product_name} {l.options}</td><td className="mono">{l.sku}</td>
              <td className="r">{l.quantity} {l.unit}{l.pack > 1 && ` (${l.pack} ${l.base_unit} each)`}</td>
              <td className="r">{tk(l.unit_price)}</td><td className="r">{tk(l.quantity * l.unit_price)}</td></tr>
          ))}</tbody>
          <tfoot><tr><td colSpan={5} className="r"><b>Total</b></td><td className="r"><b>{tk(total)}</b></td></tr></tfoot>
        </table>
        {po.note && <p><b>Note:</b> {po.note}</p>}
        <p>Please send the delivery note with the goods, quoting <b>{po.po_no}</b>. Damaged or extra goods may be returned.</p>
        <div className="sign"><div>Prepared by{po.prepared_by && `: ${po.prepared_by}`}</div><div>Approved by</div><div>Supplier</div></div>
      </>
    )}</Sheet>
  );
}

export function GRNDoc({ grn, onClose }: { grn: Grn; onClose: () => void }) {
  const rejected = grn.lines.filter((l) => l.rejected > 0);
  return (
    <Sheet title={grn.grn_no} onClose={onClose}>{(shop) => (
      <>
        <Head shop={shop} doc="GOODS RECEIPT" no={grn.grn_no} date={grn.created_at} />
        {grn.voided_at && <p style={{ textAlign: 'center', fontSize: 18 }}><b>*** CANCELLED ***</b></p>}
        <div className="spread" style={{ marginBottom: 14 }}>
          <div><b>From:</b> {grn.supplier ?? 'Local purchase'} {grn.supplier_phone}</div>
          <div>{grn.po_no && <>Order: <span className="mono">{grn.po_no}</span>{grn.is_quick && ' (quick purchase)'}</>}{grn.bill_no && <> · Delivery note: {grn.bill_no}</>}</div>
        </div>
        <table>
          <thead><tr><th>#</th><th>Item</th><th className="r">Accepted</th><th className="r">Rejected</th><th className="r">Price</th><th className="r">Amount</th></tr></thead>
          <tbody>{grn.lines.map((l, i) => (
            <tr key={i}><td>{i + 1}</td><td>{l.name} {l.options}<div className="mono">{l.sku}</div></td>
              <td className="r">{l.quantity} {l.unit}</td><td className="r">{l.rejected || ''}</td>
              <td className="r">{l.unit_cost != null && tk(l.unit_cost)}{l.ordered_price != null && l.unit_cost !== l.ordered_price && <div>(ordered at {tk(l.ordered_price)})</div>}</td>
              <td className="r">{l.unit_cost != null && tk(l.unit_cost * l.quantity)}</td></tr>
          ))}</tbody>
          <tfoot><tr><td colSpan={5} className="r"><b>Total accepted</b></td><td className="r"><b>{tk(grn.total)}</b></td></tr></tfoot>
        </table>
        {rejected.length > 0 && <p><b>Returned to supplier with the truck:</b> {rejected.map((l) => `${l.rejected} ${l.unit} ${l.name} (${l.reason})`).join('; ')}</p>}
        <div className="sign"><div>Received by{grn.prepared_by && `: ${grn.prepared_by}`}</div><div>Checked by</div><div>Delivered by (supplier)</div></div>
      </>
    )}</Sheet>
  );
}

export const StatusBadge = ({ s }: { s: keyof typeof STATUS }) => <span className={'badge ' + STATUS[s].cls}>{STATUS[s].label}</span>;
