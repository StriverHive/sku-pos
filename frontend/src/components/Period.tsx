// Period picker for reports: a month, a financial year (July–June), or any From/To dates.
import { useState } from 'react';
import { day, today } from '../app/api';

export type Period = { from: string; to: string; label: string; prevFrom?: string; prevTo?: string };
type Mode = 'month' | 'year' | 'custom';
// Calendar math only (no clock): format a local date as written.
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;


const capped = (d: string) => (d > today() ? today() : d);
const lastDay = (y: number, m: number) => iso(new Date(y, m, 0)); // m = 1..12
// The financial year that contains a date: it starts on 1 July.
const fyStart = (d: string) => Number(d.slice(0, 4)) - (Number(d.slice(5, 7)) < 7 ? 1 : 0);

export function monthPeriod(m: string): Period {
  const y = Number(m.slice(0, 4)), mo = Number(m.slice(5));
  const prev = new Date(y, mo - 2, 1);
  const to = capped(lastDay(y, mo));
  return { from: `${m}-01`, to, label: new Date(`${m}-01T00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) + (to < lastDay(y, mo) ? ` · up to ${day(to)}` : ''),
    prevFrom: iso(prev), prevTo: lastDay(prev.getFullYear(), prev.getMonth() + 1) };
}
export function yearPeriod(start: number): Period {
  const to = capped(`${start + 1}-06-30`);
  return { from: `${start}-07-01`, to, label: `Year ${start}–${String(start + 1).slice(2)} (July–June)` + (to < `${start + 1}-06-30` ? ` · up to ${day(to)}` : ''),
    prevFrom: `${start - 1}-07-01`, prevTo: `${start}-06-30` };
}

export function PeriodPicker({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  const [mode, setMode] = useState<Mode>('month');
  const [month, setMonth] = useState(today().slice(0, 7));
  const [year, setYear] = useState(fyStart(today()));
  const [from, setFrom] = useState(value.from);
  const [to, setTo] = useState(value.to);
  const years = Array.from({ length: 6 }, (_, i) => fyStart(today()) - i);
  const custom = (f: string, t: string) => { setFrom(f); setTo(t); if (f && t && f <= t) onChange({ from: f, to: t, label: `${day(f)} – ${day(t)}` }); };
  const pick = (m: Mode) => {
    setMode(m);
    if (m === 'month') onChange(monthPeriod(month));
    if (m === 'year') onChange(yearPeriod(year));
    if (m === 'custom') custom(value.from, value.to);
  };
  return (
    <div className="row tight period">
      <div className="row tight" role="tablist" aria-label="Period">
        {(['month', 'year', 'custom'] as const).map((m) => <button key={m} role="tab" aria-selected={mode === m} className={mode === m ? 'chip on' : 'chip'} onClick={() => pick(m)}>
          {m === 'month' ? 'Month' : m === 'year' ? 'Year' : 'Dates'}</button>)}
      </div>
      {mode === 'month' && <input type="month" aria-label="Month" value={month} max={today().slice(0, 7)} onChange={(e) => { if (!e.target.value) return; setMonth(e.target.value); onChange(monthPeriod(e.target.value)); }} />}
      {mode === 'year' && <select aria-label="Financial year" value={year} onChange={(e) => { setYear(Number(e.target.value)); onChange(yearPeriod(Number(e.target.value))); }}>
        {years.map((y) => <option key={y} value={y}>{y}–{String(y + 1).slice(2)}</option>)}</select>}
      {mode === 'custom' && <>
        <input type="date" aria-label="From" value={from} max={to || today()} onChange={(e) => custom(e.target.value, to)} />
        <span className="muted">to</span>
        <input type="date" aria-label="To" value={to} min={from} max={today()} onChange={(e) => custom(from, e.target.value)} />
      </>}
    </div>
  );
}
