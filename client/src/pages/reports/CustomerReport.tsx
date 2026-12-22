// Reports → Customers (customer engine): who brings in the money, who stopped coming, who is new.
import { useEffect, useState } from 'react';
import { api, day, tk, today } from '../../app/api';
import { monthPeriod, PeriodPicker, type Period } from '../../components/Period';

type Who = { id: number; name: string; phone: string; owes: number };
type Report = {
  summary: { total: number; named: number; named_share: number; active: number; new_customers: number; member_average: number; walkin_average: number; points_given: number; points_used: number };
  top: (Who & { visits: number; spent: number; profit: number; average: number; last_visit: string | null; points: number })[];
  lost: (Who & { visits: number; last_visit: string; average: number; days_away: number; points: number })[];
  new: (Who & { first_visit: string; visits: number; came_back: boolean })[];
  away: number;
};
type SortKey = 'spent' | 'profit' | 'visits';

const open = (id: number) => { location.hash = `customers/${id}`; };
const dash = (n: number) => (n ? tk(n) : '—');

function csv(name: string, rows: (string | number)[][]) {
  const text = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
}

export function CustomerReport() {
  const [period, setPeriod] = useState<Period>(monthPeriod(today().slice(0, 7)));
  const [away, setAway] = useState(60);
  const [sort, setSort] = useState<SortKey>('spent');
  const [r, setR] = useState<Report | null>(null);
  const [shop, setShop] = useState('');
  useEffect(() => { api<{ name: string }>('/settings').then((s) => setShop(s.name)); }, []);
  useEffect(() => { api<Report>(`/reports/customers?from=${period.from}&to=${period.to}&away=${away}`).then(setR); }, [period.from, period.to, away]);
  if (!r) return null;
  const s = r.summary;
  const top = [...r.top].sort((a, b) => b[sort] - a[sort]).slice(0, 50);
  const max = Math.max(1, ...top.map((t) => t[sort]));
  const wa = (c: Report['lost'][number]) => {
    const msg = `Dear ${c.name}, we miss you at ${shop}.` + (c.points > 0 ? ` You have ${c.points} points waiting to use on your next visit.` : ' We would be glad to see you again.');
    return `https://wa.me/${c.phone.replace(/\D/g, '').replace(/^0/, '880')}?text=${encodeURIComponent(msg)}`;
  };

  return (
    <>
      <div className="spread page-head">
        <div><h1>Customers</h1><div className="muted">{period.label}</div></div>
        <div className="row tight no-print">
          <PeriodPicker value={period} onChange={setPeriod} />
          <button onClick={() => csv(`customers-${period.from}-${period.to}.csv`, [
            ['Customer', 'Phone', 'Visits', 'Spent', 'Profit', 'Average bill', 'Last visit', 'Owes', 'Points'],
            ...top.map((t) => [t.name, t.phone, t.visits, t.spent, t.profit, t.average, t.last_visit ? day(t.last_visit) : '', t.owes, t.points])])}>Download CSV</button>
          <button onClick={() => print()}>Print</button>
        </div>
      </div>

      <div className="grid4" style={{ marginBottom: 16 }}>
        <div className="card stat"><div className="label">Sales to named customers</div><div className="value">{s.named_share}%</div>
          <div className="muted">{tk(s.named)} of {tk(s.total)}; the rest is walk-in</div></div>
        <div className="card stat"><div className="label">Customers who bought</div><div className="value">{s.active}</div>
          <div className="muted">{s.new_customers} new this period</div></div>
        <div className="card stat"><div className="label">Average bill</div><div className="value">{dash(s.member_average)}</div>
          <div className="muted">named customers · walk-in {dash(s.walkin_average)}</div></div>
        <div className="card stat"><div className="label">Loyalty points</div><div className="value">{dash(s.points_given)}</div>
          <div className="muted">given · {dash(s.points_used)} used as money off</div></div>
      </div>

      <div className="card flush" style={{ marginBottom: 16 }}>
        <div className="spread pad">
          <h2 style={{ margin: 0 }}>Top customers</h2>
          <div className="seg no-print" role="radiogroup" aria-label="Rank by">
            {([['spent', 'Spent'], ['profit', 'Profit'], ['visits', 'Visits']] as const).map(([k, l]) => (
              <button key={k} role="radio" aria-checked={sort === k} className={sort === k ? 'on' : ''} onClick={() => setSort(k)}>{l}</button>))}
          </div>
        </div>
        <table>
          <thead><tr><th style={{ width: 32 }}>#</th><th>Customer</th><th style={{ width: '22%' }} /><th className="r">Spent</th><th className="r">Profit</th><th className="r">Visits</th>
            <th className="r">Average bill</th><th>Last visit</th><th className="r">Owes</th><th className="r">Points</th></tr></thead>
          <tbody>{top.map((t, i) => (
            <tr key={t.id} className="click" onClick={() => open(t.id)}>
              <td className="muted">{i + 1}</td>
              <td><b>{t.name}</b><div className="muted">{t.phone}</div></td>
              <td><div className="bar"><span style={{ width: `${Math.max(2, (t[sort] / max) * 100)}%` }} /></div></td>
              <td className="r">{tk(t.spent)}</td>
              <td className={'r' + (t.profit < 0 ? ' bad-text' : '')}>{tk(t.profit)}</td>
              <td className="r">{t.visits}</td>
              <td className="r">{tk(t.average)}</td>
              <td>{t.last_visit ? day(t.last_visit) : '—'}</td>
              <td className="r">{t.owes > 0 ? tk(t.owes) : '—'}</td>
              <td className="r">{t.points || '—'}</td>
            </tr>))}</tbody>
        </table>
        {top.length === 0 && <div className="empty">No bills with a customer picked in this period. Pick the customer at the till to see them here</div>}
      </div>

      <div className="grid2 report-cols" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.4fr) minmax(0, 1fr)', gap: 16, alignItems: 'start' }}>
        <div className="card flush">
          <div className="spread pad">
            <div><h2 style={{ margin: 0 }}>Slipping away</h2><div className="muted">Came 3 or more times, not seen for {r.away}+ days</div></div>
            <div className="seg no-print" role="radiogroup" aria-label="Days away">
              {[30, 60, 90].map((d) => <button key={d} role="radio" aria-checked={away === d} className={away === d ? 'on' : ''} onClick={() => setAway(d)}>{d} days</button>)}
            </div>
          </div>
          <table>
            <thead><tr><th>Customer</th><th>Last visit</th><th className="r">Visits</th><th className="r">Average bill</th><th className="r">Points</th><th className="no-print" /></tr></thead>
            <tbody>{r.lost.map((c) => (
              <tr key={c.id} className="click" onClick={() => open(c.id)}>
                <td><b>{c.name}</b><div className="muted">{c.phone}</div></td>
                <td>{day(c.last_visit)}<div className="muted">{c.days_away} days ago</div></td>
                <td className="r">{c.visits}</td>
                <td className="r">{tk(c.average)}</td>
                <td className="r">{c.points || '—'}</td>
                <td className="r no-print" onClick={(e) => e.stopPropagation()}><a className="btn" href={wa(c)} target="_blank" rel="noreferrer">WhatsApp</a></td>
              </tr>))}</tbody>
          </table>
          {r.lost.length === 0 && <div className="empty">No regular has been away that long</div>}
        </div>

        <div className="card flush">
          <div className="pad"><h2 style={{ margin: 0 }}>New customers</h2><div className="muted">First bill in this period</div></div>
          <table>
            <thead><tr><th>Customer</th><th>First visit</th><th>Came back</th></tr></thead>
            <tbody>{r.new.map((c) => (
              <tr key={c.id} className="click" onClick={() => open(c.id)}>
                <td><b>{c.name}</b><div className="muted">{c.phone}</div></td>
                <td>{day(c.first_visit)}</td>
                <td>{c.came_back ? <span className="badge">{c.visits} visits</span> : <span className="muted">Not yet</span>}</td>
              </tr>))}</tbody>
          </table>
          {r.new.length === 0 && <div className="empty">No new customers in this period</div>}
        </div>
      </div>
    </>
  );
}
