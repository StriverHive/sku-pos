import { GettingStarted } from '../components/GettingStarted';
import { RunningOutCard } from './purchasing/Reorder';
import { PricesWaitingCard } from './inventory/Prices';
import { useEffect, useState } from 'react';
import { api, packs, tk, type Variant } from '../app/api';

type Day = { day: string; sales: number; revenue: number; profit: number };
type Data = { days: Day[]; low: Variant[]; top: { name: string; sku: string; sold: number; revenue: number }[]; stock: { value: number; items: number }; pos: { count: number; value: number; late: number }; payable: { owed: number; advance: number; unbilled: number };
  expiry: { expired_value: number; expired: number; soon_value: number; soon: number; unknown: number } };

type Money = { customers: { owe: number; count: number; overdue: number }; month_profit: number; unpaid_expenses: { n: number; v: number };
  unpaid_bills?: { n: number; value: number; old: number } | null;
  drawer: { open: { opened_at: string } | null; expected: number; stale: boolean } };

const plural = (n: number) => `${n} batch${n === 1 ? '' : 'es'}`;

export function Dashboard() {
  const [d, setD] = useState<Data | null>(null);
  const [m, setM] = useState<Money | null>(null);
  const [off, setOff] = useState(0);
  useEffect(() => {
    api<Data>('/dashboard').then(setD); api<Money>('/accounting/summary').then(setM);
    api<{ bills: unknown[]; gaps: unknown[]; shortfalls: unknown[] }>('/offline/overview').then((o) => setOff(o.bills.length + o.gaps.length + o.shortfalls.length)).catch(() => {});
  }, []);
  if (!d) return null;
  const today = d.days[d.days.length - 1];
  const week = d.days.reduce((s, x) => ({ revenue: s.revenue + x.revenue, profit: s.profit + x.profit }), { revenue: 0, profit: 0 });
  const max = Math.max(1, ...d.days.map((x) => x.revenue));

  return (
    <>
      <h1>Dashboard</h1>
      <GettingStarted />
      <div className="grid4" style={{ gridTemplateColumns: "repeat(3, 1fr)" }}>
        <div className="card stat"><div className="label">Today's sales</div><div className="value">{tk(today.revenue)}</div><div className="muted">{today.sales} bills</div></div>
        <div className="card stat"><div className="label">Today's profit</div><div className="value">{tk(today.profit)}</div>
          <div className="muted">{today.revenue ? Math.round((today.profit / today.revenue) * 100) : 0}% margin</div></div>
        <div className="card stat"><div className="label">Last 7 days</div><div className="value">{tk(week.revenue)}</div><div className="muted">profit {tk(week.profit)}</div></div>
        <div className="card stat click" onClick={() => { location.hash = 'purchase-orders'; }}><div className="label">Orders waiting for delivery</div><div className="value">{d.pos.count}</div>
          <div className="muted">{tk(Math.round(d.pos.value))} still to come{d.pos.late > 0 && <> · <span className="badge out">{d.pos.late} late</span></>}</div></div>
        <div className="card stat click" onClick={() => { location.hash = 'suppliers'; }}><div className="label">To pay suppliers</div><div className="value">{tk(Math.round(d.payable.owed))}</div>
          <div className="muted">{d.payable.unbilled > 0 ? `${d.payable.unbilled} deliveries waiting for a bill` : 'all deliveries billed'}{d.payable.advance > 0 && ` · ${tk(Math.round(d.payable.advance))} paid in advance`}</div></div>
        <RunningOutCard />
        <PricesWaitingCard />
        <div className="card stat"><div className="label">Stock value (at cost)</div><div className="value">{tk(Math.round(d.stock.value))}</div><div className="muted">{d.stock.items} items</div></div>
        {m && <>
          <div className="card stat click" onClick={() => { location.hash = 'cash'; }}><div className="label">Cash drawer</div><div className="value">{tk(Math.round(m.drawer.expected))}</div>
            <div className="muted">{m.drawer.stale ? <span className="bad-text">yesterday not closed</span> : m.drawer.open ? 'open' : 'closed'}</div></div>
          <div className="card stat click" onClick={() => { location.hash = 'profit-loss'; }}><div className="label">Net profit this month</div><div className={'value ' + (m.month_profit < 0 ? 'bad-text' : '')}>{tk(Math.round(m.month_profit))}</div>
            <div className="muted">after expenses</div></div>
          <div className="card stat click" onClick={() => { location.hash = 'customers'; }}><div className="label">Customers owe you</div><div className="value">{tk(Math.round(m.customers.owe))}</div>
            <div className="muted">{m.customers.count} customers{m.customers.overdue > 0 && <> · <span className="bad-text">{tk(Math.round(m.customers.overdue))} overdue</span></>}{m.unpaid_expenses.n > 0 && ` · ${m.unpaid_expenses.n} expense${m.unpaid_expenses.n === 1 ? "" : "s"} to pay`}</div></div>
          {m.unpaid_bills && m.unpaid_bills.n > 0 && <div className="card stat click" onClick={() => { location.hash = 'held-bills'; }} data-tip="Held bills waiting to be charged in this branch">
            <div className="label">Unpaid now</div><div className="value">{tk(Math.round(m.unpaid_bills.value))}</div>
            <div className="muted">{m.unpaid_bills.n} held bill{m.unpaid_bills.n > 1 ? 's' : ''}{m.unpaid_bills.old > 0 && <> · <span className="bad-text">{m.unpaid_bills.old} waiting long</span></>}</div></div>}
        </>}
        {off > 0 && <div className="card stat click" onClick={() => { location.hash = 'offline-bills'; }} data-tip="Bills made while a counter had no connection">
          <div className="label">Offline bills to check</div><div className="value">{off}</div><div className="muted">Problems, missing numbers, stock sold without stock</div></div>}
        {(d.expiry.expired + d.expiry.soon + d.expiry.unknown) > 0 && (
          <div className="card stat click" style={{ gridColumn: '1 / -1' }} onClick={() => { location.hash = 'expiry'; }}>
            <div className="label">Expiry</div>
            <div className="row" style={{ gap: 32, margin: 0 }}>
              {d.expiry.expired > 0 && <div><span className="value bad-text">{tk(Math.round(d.expiry.expired_value))}</span><div className="muted">expired ({plural(d.expiry.expired)}), cannot be sold</div></div>}
              {d.expiry.soon > 0 && <div><span className="value warn-text">{tk(Math.round(d.expiry.soon_value))}</span><div className="muted">expiring soon ({plural(d.expiry.soon)}), sell first</div></div>}
              {d.expiry.unknown > 0 && <div><span className="value">{plural(d.expiry.unknown)}</span><div className="muted">with no date: check the packs</div></div>}
            </div>
          </div>)}
      </div>

      <div className="cols">
        <div>
          <div className="card">
            <h2>Sales, last 7 days</h2>
            <div className="bars">
              {d.days.map((x) => (
                <div key={x.day} title={`${tk(x.revenue)} · ${x.sales} bills`}>
                  <span>{x.revenue >= 1000 ? `${Math.round(x.revenue / 1000)}k` : x.revenue}</span>
                  <span className="bar" style={{ height: `${(x.revenue / max) * 130}px` }} />
                  <span>{new Date(x.day).toLocaleDateString('en-GB', { weekday: 'short' })}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="card">
            <h2>Best sellers, last 7 days</h2>
            <table>
              <thead><tr><th>Product</th><th>SKU</th><th className="r">Units sold</th><th className="r">Sales</th></tr></thead>
              <tbody>{d.top.map((t) => <tr key={t.sku}><td>{t.name}</td><td className="mono">{t.sku}</td><td className="r">{t.sold}</td><td className="r">{tk(t.revenue)}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
        <div className="card">
          <div className="spread"><h2>Needs reorder</h2><span className="badge low">{d.low.length}</span></div>
          {d.low.length === 0 && <p className="muted">Everything is above its reorder level.</p>}
          {d.low.map((v) => (
            <div key={v.id} className="spread" style={{ borderBottom: '1px solid var(--line)', padding: '7px 0' }}>
              <div>{v.product_name} <div className="muted">{v.options || v.sku}</div></div>
              <div style={{ textAlign: 'right' }}>
                <span className={'badge ' + (v.stock_quantity === 0 ? 'out' : 'low')}>{v.stock_quantity === 0 ? 'Out of stock' : packs(v.stock_quantity, v.units)}</span>
                <div className="muted">reorder at {v.reorder_level}</div>
              </div>
            </div>
          ))}
          <button className="link" style={{ marginTop: 10 }} onClick={() => { location.hash = 'purchase-orders'; }}>Order from suppliers →</button>
        </div>
      </div>
    </>
  );
}
