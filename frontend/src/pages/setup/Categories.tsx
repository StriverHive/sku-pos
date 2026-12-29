import { CategoryRestrictions } from './RestrictionEdit';
// Setup → Product structure → Categories: a foldable tree on the left, the chosen category's details on the right.
import { ask } from '../../components/Dialog';
import { useEffect, useMemo, useState } from 'react';
import { api, del, pathOf, type Category } from '../../app/api';

type Dept = { id: number; name: string; is_active: boolean };

// "Smart Watches" → "SW", "Chargers" → "CHG": first letters of words, or the consonants of one word.
const suggest = (name: string) => {
  const w = name.toUpperCase().replace(/[^A-Z0-9 ]/g, '').split(/\s+/).filter(Boolean);
  if (!w.length) return '';
  if (w.length > 1) return w.map((x) => x[0]).join('').slice(0, 4);
  const x = w[0];
  return (x[0] + x.slice(1).replace(/[AEIOU]/g, '')).slice(0, 3) || x.slice(0, 3);
};

export function Categories({ cats, depts, onChange }: { cats: Category[]; depts: Dept[]; onChange: () => Promise<unknown> }) {
  const [sel, setSel] = useState<number | null>(null);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState<{ parent: number | null } | null>(null);
  const kids = useMemo(() => {
    const m = new Map<number | null, Category[]>();
    for (const c of cats) m.set(c.parent_id, [...(m.get(c.parent_id) ?? []), c]);
    return m;
  }, [cats]);
  // Products anywhere below a category, for the counts in the tree.
  const total = useMemo(() => {
    const t = new Map<number, number>();
    const walk = (c: Category): number => { const n = c.product_count + (kids.get(c.id) ?? []).reduce((s, k) => s + walk(k), 0); t.set(c.id, n); return n; };
    (kids.get(null) ?? []).forEach(walk);
    return t;
  }, [cats, kids]);
  const chosen = cats.find((c) => c.id === sel) ?? null;
  const toggle = (id: number) => setOpen((o) => { const n = new Set(o); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const reveal = (c: Category) => setOpen((o) => { const n = new Set(o); let p = c.parent_id; while (p) { n.add(p); p = cats.find((x) => x.id === p)?.parent_id ?? null; } return n; });

  const term = q.trim().toLowerCase();
  const hits = term ? cats.filter((c) => c.name.toLowerCase().includes(term) || c.code.toLowerCase().includes(term)) : [];

  const row = (c: Category, depth: number): React.ReactNode => {
    const ch = kids.get(c.id) ?? [];
    const isOpen = open.has(c.id);
    return (
      <li key={c.id} role="treeitem" aria-expanded={ch.length ? isOpen : undefined} aria-selected={sel === c.id}>
        <div className={'cat-node' + (sel === c.id ? ' on' : '')} style={{ paddingLeft: 8 + depth * 20 }}>
          {ch.length ? <button className="cat-twist" aria-label={isOpen ? `Close ${c.name}` : `Open ${c.name}`} onClick={() => toggle(c.id)}>
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" style={{ transform: isOpen ? 'rotate(90deg)' : 'none' }}><path d="M4 2.5 7.5 6 4 9.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button> : <span className="cat-twist" />}
          <button className="cat-name" onClick={() => { setSel(c.id); setAdding(null); }}>
            <span>{c.name}</span><span className="muted">{total.get(c.id) || ''}</span>
          </button>
        </div>
        {ch.length > 0 && isOpen && <ul role="group">{ch.map((k) => row(k, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <div className="card cat-card">
      <div className="spread"><h2 style={{ margin: 0 }}>Categories</h2>
        <button className="primary" onClick={() => { setAdding({ parent: null }); setSel(null); }}>+ New category</button></div>
      <p className="muted">Products go in the last level, for example Electronics › Mobile Phones › Smartphones. The numbers count products inside.</p>
      <div className="cat-split">
        <div className="cat-tree">
          <input type="search" aria-label="Find a category" placeholder="Find a category" value={q} onChange={(e) => setQ(e.target.value)} />
          {term ? (
            <ul className="cat-hits">{hits.map((c) => (
              <li key={c.id}><button className={'cat-name' + (sel === c.id ? ' on' : '')} onClick={() => { setSel(c.id); reveal(c); setQ(''); setAdding(null); }}>
                <span>{pathOf(c, cats)}</span><span className="muted">{total.get(c.id) || ''}</span></button></li>))}
              {!hits.length && <li className="muted" style={{ padding: 8 }}>No category matches</li>}</ul>
          ) : (
            <>
              <div className="row tight" style={{ margin: '8px 0' }}>
                <button className="link" onClick={() => setOpen(new Set(cats.filter((c) => c.has_children).map((c) => c.id)))}>Open all</button>
                <button className="link" onClick={() => setOpen(new Set())}>Close all</button>
              </div>
              <ul role="tree" aria-label="Categories">{(kids.get(null) ?? []).map((c) => row(c, 0))}</ul>
            </>
          )}
        </div>
        <div className="cat-detail">
          {adding ? <NewCategory parent={cats.find((c) => c.id === adding.parent) ?? null} cats={cats}
              onDone={async (made) => { setAdding(null); await onChange(); if (made) { setSel(made); if (adding.parent) setOpen((o) => new Set(o).add(adding.parent!)); } }} />
            : chosen ? <Detail key={chosen.id} c={chosen} cats={cats} depts={depts} kids={kids.get(chosen.id) ?? []} below={total.get(chosen.id) ?? 0}
                onSelect={(id) => { setSel(id); const k = cats.find((x) => x.id === id); if (k) reveal(k); }}
                onAdd={() => setAdding({ parent: chosen.id })}
                onChange={async (gone) => { if (gone) setSel(chosen.parent_id); await onChange(); }} />
            : <div className="empty">Choose a category on the left to rename it, move it, set its department or add sub-categories</div>}
        </div>
      </div>
    </div>
  );
}

function Detail({ c, cats, depts, kids, below, onSelect, onAdd, onChange }: {
  c: Category; cats: Category[]; depts: Dept[]; kids: Category[]; below: number;
  onSelect: (id: number) => void; onAdd: () => void; onChange: (gone?: boolean) => Promise<unknown>;
}) {
  const [f, setF] = useState({ name: c.name, code: c.code, parent_id: c.parent_id });
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(false);
  const run = async (p: Promise<unknown>, gone = false) => { setErr(''); setSaved(false); try { await p; await onChange(gone); if (!gone) setSaved(true); } catch (e) { setErr((e as Error).message); } };
  const parent = cats.find((x) => x.id === c.parent_id);
  // Where it may move: not inside itself; not into a category holding products; a branch keeps its depth.
  const inside = new Set<number>([c.id]);
  for (let grew = true; grew;) { grew = false; for (const x of cats) if (x.parent_id && inside.has(x.parent_id) && !inside.has(x.id)) { inside.add(x.id); grew = true; } }
  const targets = cats.filter((x) => !inside.has(x.id) && x.product_count === 0 && (!c.has_children || x.level === c.level - 1));
  const dirty = f.name !== c.name || f.code !== c.code || f.parent_id !== c.parent_id;
  const inheritedDept = (() => { let p = parent; while (p) { if (p.dept_id) return depts.find((d) => d.id === p!.dept_id)?.name; p = cats.find((x) => x.id === p!.parent_id); } return null; })();
  const deptName = (id: number) => depts.find((d) => d.id === id)?.name ?? '';
  const why = kids.length ? `It has ${kids.length} sub-categor${kids.length === 1 ? 'y' : 'ies'}` : c.product_count ? `It holds ${c.product_count} product${c.product_count === 1 ? '' : 's'}; move them first` : '';
  return (
    <>
      <div className="muted cat-path">{pathOf(c, cats)}</div>
      <h3 style={{ margin: '4px 0 12px' }}>{c.name}</h3>
      <div className="pair">
        <label className="stack">Name<input value={f.name} maxLength={100} onChange={(e) => { setSaved(false); setF({ ...f, name: e.target.value }); }} /></label>
        <label className="stack">SKU code<input className="mono" value={f.code} maxLength={10} disabled={below > 0}
          onChange={(e) => { setSaved(false); setF({ ...f, code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') }); }} /></label>
      </div>
      <p className="muted cat-hint">{below > 0 ? `Locked: ${below} product${below === 1 ? '' : 's'} already carry ${c.code} in their SKU.` : `Becomes part of every SKU here, like XS-${f.code || 'CODE'}-…`}</p>
      <label className="stack">Sits under<select value={f.parent_id ?? ''} onChange={(e) => { setSaved(false); setF({ ...f, parent_id: e.target.value ? Number(e.target.value) : null }); }}>
        {(!c.has_children || c.level === 1) && <option value="">Top level</option>}
        {parent && !targets.some((t) => t.id === parent.id) && <option value={parent.id}>{pathOf(parent, cats)}</option>}
        {targets.map((t) => <option key={t.id} value={t.id}>{pathOf(t, cats)}</option>)}
      </select></label>
      {c.has_children && <p className="muted cat-hint">It has sub-categories, so it can move only to the same depth.</p>}
      {err && <div className="err">{err}</div>}
      <div className="row tight" style={{ marginTop: 12 }}>
        <button className="primary" disabled={!dirty || !f.name.trim() || !f.code} onClick={() => run(api(`/categories/${c.id}`, f))}>Save changes</button>
        {dirty && <button onClick={() => setF({ name: c.name, code: c.code, parent_id: c.parent_id })}>Undo</button>}
        {saved && !dirty && <span className="ok">Saved</span>}
      </div>

      <div className="cat-section">
        <div className="rule-label">Department</div>
        <p className="muted cat-hint">Profit by department adds this category's sales to the department you choose.</p>
        <select aria-label={`Department of ${c.name}`} value={c.dept_id ?? ''} onChange={async (e) => {
          const v = e.target.value ? Number(e.target.value) : null;
          if (await ask(`Count "${c.name}" in ${v ? deptName(v) : c.parent_id ? `its parent's department (${inheritedDept ?? 'none'})` : 'no department'}? Past sales move too; the shop's totals stay the same.`))
            run(api(`/categories/${c.id}/department`, { dept_id: v }));
        }}>
          <option value="">{c.parent_id ? `Same as parent${inheritedDept ? ` (${inheritedDept})` : ''}` : 'No department'}</option>
          {depts.filter((d) => d.is_active || d.id === c.dept_id).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </div>

      <CategoryRestrictions id={c.id} value={c.restrictions} onSaved={() => onChange()} />

      <div className="cat-section">
        <div className="spread"><div className="rule-label">Inside</div>
          <button onClick={onAdd} disabled={c.product_count > 0} title={c.product_count > 0 ? 'It holds products, so it is a last level' : undefined}>+ Add sub-category</button></div>
        {kids.length > 0 ? <div className="cat-kids">{kids.map((k) => <button key={k.id} className="chip" onClick={() => onSelect(k.id)}>{k.name}</button>)}</div>
          : <p className="muted cat-hint">{c.product_count ? `${c.product_count} product${c.product_count === 1 ? '' : 's'}. It is a last level, so it cannot have sub-categories.` : 'Empty. Add products to it, or sub-categories.'}</p>}
      </div>

      <div className="cat-section danger">
        <button className="danger-btn" disabled={!!why} onClick={async () => await ask(`Delete "${c.name}"? This cannot be undone.`) && run(del(`/categories/${c.id}`), true)}>Delete category</button>
        <span className="muted">{why ? `Can't delete: ${why}.` : 'It is empty, so it can be deleted.'}</span>
      </div>
    </>
  );
}

function NewCategory({ parent, cats, onDone }: { parent: Category | null; cats: Category[]; onDone: (made: number | null) => void }) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [touched, setTouched] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { if (!touched) setCode(suggest(name)); }, [name, touched]);
  const taken = cats.some((c) => c.code === code);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr('');
    try { const c = await api<Category>('/categories', { name, code, parent_id: parent?.id ?? null }); onDone(c.id); } catch (x) { setErr((x as Error).message); }
  };
  return (
    <form onSubmit={save}>
      <div className="muted cat-path">{parent ? `Inside ${pathOf(parent, cats)}` : 'Top level'}</div>
      <h3 style={{ margin: '4px 0 12px' }}>New {parent ? 'sub-category' : 'category'}</h3>
      <div className="pair">
        <label className="stack">Name<input autoFocus value={name} maxLength={100} placeholder={parent ? 'Smart Watches' : 'Home & Kitchen'} onChange={(e) => setName(e.target.value)} /></label>
        <label className="stack">SKU code<input className="mono" value={code} maxLength={10} onChange={(e) => { setTouched(true); setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '')); }} /></label>
      </div>
      <p className={taken ? 'err-line' : 'muted cat-hint'}>{taken ? `${code} is already used by another category` : `Short letters for SKUs, suggested from the name. It cannot change once products use it.${parent ? '' : ' A top category also becomes its own department.'}`}</p>
      {err && <div className="err">{err}</div>}
      <div className="row tight" style={{ marginTop: 12 }}>
        <button className="primary" disabled={!name.trim() || !code || taken}>Add</button>
        <button type="button" onClick={() => onDone(null)}>Cancel</button>
      </div>
    </form>
  );
}
