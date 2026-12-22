import type { Db } from '../inventory/stock.js';

type Kind = 'customer' | 'supplier';
type Event = { party_id: number; party: string; phone: string; doc_no: string; doc_type: string; doc_id: number; date: string; due_date: string | null; amount: number; entry_id: number };
type Bill = { doc_type: string; doc_id: number; doc_no: string; date: string; due_date: string; amount: number; remaining: number };
const buckets = ['notDue', 'days1to30', 'days31to60', 'days61to90', 'days90plus'] as const;

export async function aging(c: Db, kind: Kind, asOf: string) {
  const code = kind === 'customer' ? '1500' : '2000';
  const sign = kind === 'customer' ? 1 : -1;
  const { rows } = await c.query<Event>(`
    SELECT l.party_id, p.name AS party, p.phone, e.doc_no, e.doc_type, e.doc_id,
      e.entry_date::text AS date,
      CASE WHEN e.doc_type = 'supplier_bill' THEN b.due_date::text
        WHEN e.doc_type = 'sale' THEN (e.entry_date + (SELECT credit_days FROM shop_settings))::text
        ELSE NULL END AS due_date,
      ((l.debit - l.credit) * 100 * $3)::bigint AS amount, e.id AS entry_id
    FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
    JOIN ledger_accounts a ON a.id = l.account_id
    LEFT JOIN supplier_bills b ON e.doc_type = 'supplier_bill' AND b.id = e.doc_id
    JOIN ${kind === 'customer' ? 'customers' : 'suppliers'} p ON p.id = l.party_id
    WHERE a.code = $1 AND l.party_type = $2 AND e.entry_date <= $4::date
    ORDER BY l.party_id, e.entry_date, e.id, l.id`, [code, kind, sign, asOf]);
  const parties = new Map<number, { id: number; name: string; phone: string; bills: Bill[]; advance: number; buckets: Record<string, number>; total: number }>();
  for (const event of rows) {
    let party = parties.get(event.party_id);
    if (!party) {
      party = { id: event.party_id, name: event.party, phone: event.phone, bills: [], advance: 0,
        buckets: Object.fromEntries(buckets.map((key) => [key, 0])), total: 0 };
      parties.set(event.party_id, party);
    }
    if (event.amount > 0) {
      const applied = Math.min(event.amount, party.advance);
      party.advance -= applied;
      const remaining = event.amount - applied;
      if (remaining) party.bills.push({ doc_type: event.doc_type, doc_id: event.doc_id, doc_no: event.doc_no, date: event.date, due_date: event.due_date ?? event.date,
        amount: event.amount, remaining });
    } else {
      let credit = -event.amount;
      // A cancellation clears its own bill first; payments and returns clear the oldest bills first.
      const own = party.bills.filter((b) => b.doc_type === event.doc_type && b.doc_id === event.doc_id);
      for (const bill of [...own, ...party.bills.filter((b) => !own.includes(b))]) {
        const applied = Math.min(credit, bill.remaining);
        bill.remaining -= applied;
        credit -= applied;
        if (!credit) break;
      }
      party.advance += credit;
    }
  }
  const asOfDay = Date.parse(asOf + 'T00:00:00Z');
  for (const party of parties.values()) {
    for (const bill of party.bills) {
      if (!bill.remaining) continue;
      const overdue = Math.round((asOfDay - Date.parse(bill.due_date + 'T00:00:00Z')) / 86400000);
      const key = overdue <= 0 ? 'notDue' : overdue <= 30 ? 'days1to30' : overdue <= 60 ? 'days31to60' : overdue <= 90 ? 'days61to90' : 'days90plus';
      party.buckets[key] += bill.remaining;
      party.total += bill.remaining;
    }
  }
  const list = [...parties.values()].filter((party) => party.total || party.advance).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const totals = { ...Object.fromEntries(buckets.map((key) => [key, list.reduce((sum, party) => sum + party.buckets[key], 0)])),
    total: list.reduce((sum, party) => sum + party.total, 0), advance: list.reduce((sum, party) => sum + party.advance, 0) };
  const overdue = totals.total - (totals as Record<string, number>).notDue;
  return { asOf, kind, parties: list, totals, overdue };
}
