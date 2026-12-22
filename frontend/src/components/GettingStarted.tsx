// Dashboard checklist for a new shop: the few things to set up before the first real day. Hides itself when all are done,
// or for good with "Hide this".
import { useEffect, useState } from 'react';
import { api, apiPage, type Settings } from '../app/api';

type Step = { done: boolean; label: string; why: string; go: string };

export function GettingStarted() {
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [hidden, setHidden] = useState(localStorage.getItem('pos-setup-hidden') === '1');
  useEffect(() => {
    if (hidden) return;
    Promise.all([
      api<Settings>('/settings'), apiPage('/variants', 0, 1), api<{ done: unknown }>('/opening'), api<{ files: unknown[] }>('/backups'), apiPage('/sales', 0, 1),
    ]).then(([s, items, opening, backups, sales]) => setSteps([
      { done: !!(s.name && s.phone && s.address), label: 'Shop details', why: 'Name, address and phone on every receipt; currency and time zone', go: 'shop' },
      { done: items.total > 0, label: 'Add your products', why: 'Or receive a delivery: it adds the items as it goes', go: 'products' },
      { done: !!opening.done, label: 'Starting balances', why: 'Cash, bank and what customers and suppliers owe on day one', go: 'opening' },
      { done: sales.total > 0, label: 'Make the first sale', why: 'Scan or tap items on the Sell screen', go: 'pos' },
      { done: backups.files.length > 0, label: 'First backup', why: 'Made by itself each day; check it is there', go: 'backups' },
    ])).catch(() => {});
  }, [hidden]);
  if (hidden || !steps || steps.every((x) => x.done)) return null;
  const left = steps.filter((x) => !x.done).length;
  return (
    <section className="card getting-started" aria-labelledby="gs-title">
      <div className="spread">
        <h2 id="gs-title">Getting started <span className="muted">· {steps.length - left} of {steps.length} done</span></h2>
        <button className="link" onClick={() => { localStorage.setItem('pos-setup-hidden', '1'); setHidden(true); }}>Hide this</button>
      </div>
      <ol>
        {steps.map((x) => (
          <li key={x.go} className={x.done ? 'done' : ''}>
            <span className="tick" aria-hidden="true">{x.done ? '✓' : ''}</span>
            <span className="grow"><b>{x.label}</b><span className="muted"> · {x.why}</span></span>
            {!x.done && <button onClick={() => { location.hash = x.go; }}>Open</button>}
            {x.done && <span className="sr-only">done</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}
