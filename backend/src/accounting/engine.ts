// The accounting engine: the only code that writes the books.
// Other modules never build debits and credits; they call postDoc / voidDoc from ./postings with a document id.
import type { Db } from '../inventory/stock.js';
import { fail, fmtMoney } from '../core/util.js';
import { mustTill } from '../core/till.js';

// amount in paisa: + debit, − credit. party marks whose due it is (customer or supplier sub-ledger).
export type Line = { code?: string; accountId?: number; amount: number; party?: { type: 'customer' | 'supplier'; id: number }; dept?: number | null; branch?: number | null };
// branch: whose books a line belongs to (null = the company). A line's own branch wins, then a counter's cash
// account (its counter's branch), then the entry's branch.
export type Entry = { docType: string; docId: number; docNo: string; date: string; memo?: string; by?: string; branch?: number | null; lines: Line[] };

export const CASH_DRAWER = '1000'; // Counter 1's drawer; every counter has its own (tills.cash_account_id)

// The cash account of a counter: the one given, else this computer's.
export const tillCash = async (c: Db, tillId?: number | null): Promise<number> => tillId
  ? (await c.query('SELECT cash_account_id FROM tills WHERE id = $1', [tillId])).rows[0]?.cash_account_id ?? fail(404, 'Counter not found')
  : (await mustTill(c)).cash_account_id;

export const accountId = async (c: Db, code: string): Promise<number> =>
  (await c.query('SELECT id FROM ledger_accounts WHERE code = $1', [code])).rows[0]?.id ?? fail(500, `Account ${code} is missing`);

// Where till payments of a method land (Cash → that counter's drawer, Mobile → bKash, Card → card machine).
export const payAccount = async (c: Db, method: string, tillId?: number | null): Promise<number> => method === 'Cash' ? tillCash(c, tillId) :
  (await c.query('SELECT id FROM ledger_accounts WHERE pay_method = $1', [method])).rows[0]?.id ?? fail(500, `No account takes ${method} payments`);

// Supplier payment methods: cash from the drawer, bank and cheques from the first bank, mobile from bKash.
export const methodAccount = async (c: Db, method: string, chosen?: number | null): Promise<number> => {
  if (chosen) return chosen;
  if (method === 'cash') return tillCash(c);
  if (method === 'mobile') return payAccount(c, 'Mobile');
  return (await c.query(`SELECT id FROM ledger_accounts WHERE money_type = 'bank' AND is_active ORDER BY code LIMIT 1`)).rows[0]?.id ?? fail(400, 'Add a bank account first');
};

export const moneyAccount = async (c: Db, id: number) => {
  const a = (await c.query('SELECT * FROM ledger_accounts WHERE id = $1', [id])).rows[0];
  if (!a?.money_type) fail(400, 'Choose a cash, bank, mobile wallet or card account');
  if (!a.is_active) fail(400, `${a.name} is not in use`);
  return a as { id: number; code: string; name: string; money_type: string };
};

export async function balance(c: Db, o: { accountId: number; party?: { type: string; id: number } }) {
  const r = await c.query(`SELECT COALESCE(round(sum(debit - credit) * 100), 0)::bigint AS b FROM journal_lines
    WHERE account_id = $1 AND ($2::text IS NULL OR (party_type = $2 AND party_id = $3))`, [o.accountId, o.party?.type ?? null, o.party?.id ?? null]);
  return Number(r.rows[0].b); // paisa
}

export const customerBalance = async (c: Db, customerId: number) =>
  balance(c, { accountId: await accountId(c, '1500'), party: { type: 'customer', id: customerId } });

// Cash may only move through a counter's drawer while its drawer is open today (shop rule, on by default).
async function drawerGuard(c: Db, accountIds: number[]) {
  const s = (await c.query('SELECT drawer_required FROM shop_settings')).rows[0];
  if (!s?.drawer_required) return;
  const tills = (await c.query(`SELECT t.name, d.id AS open, branch_day(d.opened_at, (SELECT branch_id FROM tills WHERE id = d.till_id)) = current_date AS today, (SELECT count(*) FROM tills WHERE is_active) > 1 AS many
    FROM tills t LEFT JOIN drawer_sessions d ON d.till_id = t.id AND d.closed_at IS NULL WHERE t.cash_account_id = ANY($1)`, [accountIds])).rows;
  for (const t of tills) {
    const which = t.many ? `${t.name}'s cash drawer` : 'The cash drawer';
    if (!t.open) fail(409, `${which} is closed. Open it first (Money → Cash drawer)`);
    if (!t.today) fail(409, `${which} from yesterday was not closed. Close it first (Money → Cash drawer)`);
  }
}

export async function post(c: Db, e: Entry, o: { guard?: boolean; reverses?: number } = {}) {
  const merged = new Map<string, { accountId: number; amount: number; party?: Line['party']; dept?: number | null; branch: number | null }>();
  const tillBranch = new Map<number, number>((await c.query('SELECT cash_account_id, branch_id FROM tills')).rows.map((r) => [Number(r.cash_account_id), r.branch_id]));
  for (const l of e.lines) {
    if (!l.amount) continue;
    const aid = l.accountId ?? await accountId(c, l.code!);
    const branch = l.branch !== undefined ? l.branch : tillBranch.get(Number(aid)) ?? e.branch ?? null;
    const key = `${aid}:${l.party?.type ?? ''}:${l.party?.id ?? ''}:${l.dept ?? ''}:${branch ?? ''}`;
    const m = merged.get(key);
    if (m) m.amount += l.amount; else merged.set(key, { accountId: aid, amount: l.amount, party: l.party, dept: l.dept ?? null, branch });
  }
  const lines = [...merged.values()].filter((l) => l.amount !== 0);
  if (!lines.length) return null;
  const sum = lines.reduce((t, l) => t + l.amount, 0);
  if (sum !== 0) throw new Error(`${e.docNo} does not balance: off by ${sum / 100}`);
  if (o.guard !== false) {
    // B6: a closed month is final. Every document goes through here, so none can slip past the lock.
    const lock = (await c.query(`SELECT books_locked_to::text AS d FROM shop_settings`)).rows[0]?.d as string | null;
    if (lock && e.date <= lock) {
      const m = new Date(`${e.date}T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
      fail(409, `${m} is closed (books locked to ${lock}). Use today's date, or reopen the month in Setup → Lock past months`);
    }
    await drawerGuard(c, lines.map((l) => l.accountId));
    // Cash, bKash/Nagad and the card machine can't go below zero: you can't hand out notes or send money you don't have. A bank may overdraw.
    for (const l of lines.filter((x) => x.amount < 0)) {
      const a = (await c.query(`SELECT name, money_type FROM ledger_accounts WHERE id = $1`, [l.accountId])).rows[0];
      if (!a.money_type || a.money_type === 'bank') continue;
      const has = await balance(c, { accountId: l.accountId });
      if (has + l.amount < 0) fail(400, `${a.name} holds only ${fmtMoney(has / 100)}; it cannot pay ${fmtMoney(-l.amount / 100)}`);
    }
  }
  const entry = (await c.query(`INSERT INTO journal_entries (entry_date, doc_type, doc_id, doc_no, memo, reverses_id, prepared_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [e.date, e.docType, e.docId, e.docNo, e.memo ?? '', o.reverses ?? null, e.by ?? ''])).rows[0].id;
  // One statement for all lines, so the balance check also holds outside a transaction.
  await c.query(`INSERT INTO journal_lines (entry_id, account_id, debit, credit, party_type, party_id, dept_id, branch_id)
    SELECT $1, a, d / 100.0, cr / 100.0, pt, pi, dp, br FROM unnest($2::bigint[], $3::bigint[], $4::bigint[], $5::text[], $6::bigint[], $7::bigint[], $8::int[]) AS t(a, d, cr, pt, pi, dp, br)`,
    [entry, lines.map((l) => l.accountId), lines.map((l) => Math.max(l.amount, 0)), lines.map((l) => Math.max(-l.amount, 0)),
      lines.map((l) => l.party?.type ?? null), lines.map((l) => l.party?.id ?? null), lines.map((l) => l.dept ?? null), lines.map((l) => l.branch)]);
  return entry as number;
}

// Cancelling a document: the mirror of each of its entries, dated the day of the cancellation.
export async function reverse(c: Db, docType: string, docId: number, o: { date?: string; by?: string; guard?: boolean } = {}) {
  const entries = (await c.query(`SELECT e.* FROM journal_entries e WHERE e.doc_type = $1 AND e.doc_id = $2 AND e.reverses_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reverses_id = e.id) ORDER BY e.id`, [docType, docId])).rows;
  for (const e of entries) {
    const lines = (await c.query(`SELECT account_id, round((credit - debit) * 100)::bigint AS amount, party_type, party_id, dept_id, branch_id FROM journal_lines WHERE entry_id = $1`, [e.id])).rows;
    await post(c, { docType, docId, docNo: e.doc_no, date: o.date ?? (await c.query('SELECT current_date::text AS d')).rows[0].d,
      memo: `Cancelled: ${e.memo}`.slice(0, 200), by: o.by,
      lines: lines.map((l) => ({ accountId: l.account_id, amount: Number(l.amount), party: l.party_type ? { type: l.party_type, id: l.party_id } : undefined, dept: l.dept_id, branch: l.branch_id })) },
    { guard: o.guard, reverses: e.id });
  }
}
