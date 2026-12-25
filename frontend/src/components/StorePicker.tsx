// "Which store?" for screens that move stock. Shows nothing while the shop has one store; starts on the main counter's store.
import { useEffect, useState } from 'react';
import { api } from '../app/api';

type Store = { id: number; name: string; is_active: boolean };
let cache: Promise<{ stores: Store[]; main: number }> | null = null;
const load = () => (cache ??= api<{ warehouses: Store[]; tills: { warehouse_id: number }[] }>('/structure').then((x) => {
  const stores = x.warehouses.filter((w) => w.is_active);
  return { stores, main: x.tills[0]?.warehouse_id ?? stores[0]?.id ?? 0 };
}).catch((e) => { cache = null; throw e; }));

/** [store id, setter, picker element]. The id is 0 until loaded; the server then uses the main store. */
export function useStore(label: string): [number, (n: number) => void, React.ReactNode] {
  const [stores, setStores] = useState<Store[]>([]);
  const [store, setStore] = useState(0);
  useEffect(() => { load().then((x) => { setStores(x.stores); setStore((s) => s || x.main); }); }, []);
  const el = stores.length > 1 ? (
    <label className="row tight">{label}
      <select value={store} onChange={(e) => setStore(Number(e.target.value))}>{stores.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
    </label>
  ) : null;
  return [store, setStore, el];
}
