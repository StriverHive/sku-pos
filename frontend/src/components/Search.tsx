// Search everything (Ctrl+K): pages, products, customers, suppliers and bill numbers, in one box.
// ↑ ↓ to move, Enter to open, Esc to close.
import { useEffect, useRef, useState } from 'react';
import { api, apiPage, tk, type Customer, type Variant } from '../app/api';

export type PageLink = { key: string; label: string; group: string };
type Hit = { kind: string; label: string; detail?: string; go: () => void };
type Supplier = { id: number; name: string; phone: string };

const go = (hash: string) => { location.hash = hash; };

// The sidebar box: type straight into it; the results open in the big search window with what was typed.
export function SearchButton({ onOpen }: { onOpen: (q: string) => void }) {
  return (
    <label className="search-btn">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
      <input className="grow" value="" placeholder="Search" aria-label="Search" aria-keyshortcuts="Control+K"
        onChange={(e) => onOpen(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'ArrowDown') onOpen(''); }} onClick={() => onOpen('')} />
      <kbd>Ctrl K</kbd>
    </label>
  );
}

export function Search({ pages, initial = '', onClose }: { pages: PageLink[]; initial?: string; onClose: () => void }) {
  const [q, setQ] = useState(initial);
  const [hits, setHits] = useState<Hit[]>([]);
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const suppliers = useRef<Supplier[] | null>(null);
  useEffect(() => { const b = box.current; if (b) { b.focus(); b.setSelectionRange(b.value.length, b.value.length); } }, []);

  useEffect(() => {
    const t = q.trim(), low = t.toLowerCase();
    const pageHits: Hit[] = pages.filter((p) => !low || `${p.label} ${p.group}`.toLowerCase().includes(low))
      .slice(0, low ? 6 : 8).map((p) => ({ kind: 'Page', label: p.label, detail: p.group, go: () => go(p.key) }));
    setHits(pageHits); setAt(0);
    if (t.length < 2) return;
    let live = true;
    const timer = setTimeout(async () => {
      setBusy(true);
      const [products, customers, sups, bill] = await Promise.all([
        apiPage<Variant>(`/variants?q=${encodeURIComponent(t)}`, 0, 5).then((r) => r.rows).catch(() => []),
        api<Customer[]>(`/customers?q=${encodeURIComponent(t)}`).then((r) => r.slice(0, 5)).catch(() => []),
        (suppliers.current ? Promise.resolve(suppliers.current) : api<Supplier[]>('/suppliers').then((r) => (suppliers.current = r)).catch(() => []))
          .then((r) => r.filter((s) => `${s.name} ${s.phone}`.toLowerCase().includes(low)).slice(0, 3)),
        /\d/.test(t) ? api<{ id: number; invoice_no: string; total: number }>(`/sales/find/${encodeURIComponent(t)}`).catch(() => null) : Promise.resolve(null),
      ]);
      if (!live) return;
      setBusy(false);
      setHits([
        ...(bill ? [{ kind: 'Bill', label: bill.invoice_no, detail: tk(Number(bill.total)), go: () => go(`sales/${bill.invoice_no}`) }] : []),
        ...products.map((v) => ({ kind: 'Product', label: `${v.product_name}${v.options ? ` · ${v.options}` : ''}`, detail: `${v.sku} · ${v.stock_quantity} in stock`,
          go: () => go(`products/${encodeURIComponent(v.sku)}`) })),
        ...customers.map((c) => ({ kind: 'Customer', label: c.name, detail: `${c.phone}${c.owes > 0 ? ` · owes ${tk(c.owes)}` : ''}`, go: () => go(`customers/${c.id}`) })),
        ...sups.map((s) => ({ kind: 'Supplier', label: s.name, detail: s.phone, go: () => go('suppliers') })),
        ...pageHits,
      ]);
      setAt(0);
    }, 200);
    return () => { live = false; clearTimeout(timer); };
  }, [q, pages]);

  const open = (h?: Hit) => { if (!h) return; h.go(); onClose(); };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => Math.min(i + 1, hits.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); open(hits[at]); }
    else if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
  };
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal search" role="dialog" aria-modal="true" aria-label="Search" onClick={(e) => e.stopPropagation()}>
        <input ref={box} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={key} placeholder="Product, customer, supplier, bill number or page"
          role="combobox" aria-expanded="true" aria-controls="search-list" aria-activedescendant={hits[at] ? `hit-${at}` : undefined} />
        <ul id="search-list" role="listbox" className="search-list">
          {hits.map((h, i) => (
            <li key={`${h.kind}-${h.label}-${i}`} id={`hit-${i}`} role="option" aria-selected={i === at} className={i === at ? 'on' : ''}
              onMouseEnter={() => setAt(i)} onClick={() => open(h)}>
              <span className="kind">{h.kind}</span><span className="grow">{h.label}</span>{h.detail && <span className="muted">{h.detail}</span>}
            </li>
          ))}
          {!hits.length && <li className="muted empty">{busy ? 'Searching…' : `Nothing found for "${q}"`}</li>}
        </ul>
        <div className="search-foot muted"><kbd>↑</kbd> <kbd>↓</kbd> to move · <kbd>Enter</kbd> to open · <kbd>Esc</kbd> to close</div>
      </div>
    </div>
  );
}
