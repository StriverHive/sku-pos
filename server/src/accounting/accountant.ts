import type { Db } from '../inventory/stock.js';
import { fail } from '../core/util.js';

type Period = { from: string; to: string };
type Filter = Period & { account?: number; party?: number };
type Amounts = { debit: number; credit: number };
type Balance = Amounts & { id: number; code: string; name: string; opening: number; closing: number };

export async function trialBalance(c: Db, { from, to }: Period) {
  const { rows } = await c.query<Balance>(`
    WITH balances AS (
      SELECT l.account_id,
        sum(l.debit - l.credit) FILTER (WHERE e.entry_date < $1::date) AS opening,
        sum(l.debit) FILTER (WHERE e.entry_date >= $1::date) AS debit,
        sum(l.credit) FILTER (WHERE e.entry_date >= $1::date) AS credit,
        sum(l.debit - l.credit) AS closing
      FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.entry_date <= $2::date GROUP BY l.account_id
    )
    SELECT a.id, a.code, a.name, (COALESCE(b.opening, 0) * 100)::bigint AS opening,
      (COALESCE(b.debit, 0) * 100)::bigint AS debit, (COALESCE(b.credit, 0) * 100)::bigint AS credit,
      (COALESCE(b.closing, 0) * 100)::bigint AS closing
    FROM ledger_accounts a LEFT JOIN balances b ON b.account_id = a.id ORDER BY a.code`, [from, to]);

  const accounts = rows.map((row) => ({
    ...row, closingDebit: Math.max(0, row.closing), closingCredit: Math.max(0, -row.closing),
    hasActivityOrBalance: row.debit !== 0 || row.credit !== 0 || row.opening !== 0 || row.closing !== 0,
  }));
  const totals = accounts.reduce((sum, a) => ({
    debit: sum.debit + a.debit,
    credit: sum.credit + a.credit,
    closingDebit: sum.closingDebit + a.closingDebit,
    closingCredit: sum.closingCredit + a.closingCredit,
  }), { debit: 0, credit: 0, closingDebit: 0, closingCredit: 0 });
  return { accounts, totals, difference: totals.closingDebit - totals.closingCredit };
}

function partyType(code: string) {
  return code === '1500' ? 'customer' : code === '2000' ? 'supplier' : null;
}

async function ledgerAccount(c: Db, account: number) {
  const { rows } = await c.query<{ id: number; code: string; name: string }>(
    'SELECT id, code, name FROM ledger_accounts WHERE id = $1', [account]);
  const record = rows[0] ?? fail(404, 'Account not found');
  return { ...record, partyType: partyType(record.code) };
}

export async function ledgerParties(c: Db, account: number) {
  const a = await ledgerAccount(c, account);
  if (!a.partyType) return [];
  const table = a.partyType === 'customer' ? 'customers' : 'suppliers';
  return (await c.query(`SELECT p.id, p.name, p.phone FROM ${table} p WHERE EXISTS (
    SELECT 1 FROM journal_lines l WHERE l.account_id = $1 AND l.party_type = $2 AND l.party_id = p.id
  ) ORDER BY p.name, p.id`, [account, a.partyType])).rows;
}

const linesSql = `
  SELECT l.id, e.id AS entry_no, e.entry_date AS date, e.doc_no, a.code, a.name AS account,
    COALESCE(cu.name, su.name) AS party, (l.debit * 100)::bigint AS debit,
    (l.credit * 100)::bigint AS credit, e.memo AS note, e.reverses_id AS reverses
  FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
  JOIN ledger_accounts a ON a.id = l.account_id
  LEFT JOIN customers cu ON l.party_type = 'customer' AND cu.id = l.party_id
  LEFT JOIN suppliers su ON l.party_type = 'supplier' AND su.id = l.party_id
  WHERE e.entry_date <= $2::date AND ($3::bigint IS NULL OR l.account_id = $3)
    AND ($4::bigint IS NULL OR (l.party_id = $4 AND l.party_type = $5))`;

async function ledgerScope(c: Db, filter: Filter) {
  const account = filter.account === undefined ? null : await ledgerAccount(c, filter.account);
  if (filter.party !== undefined && !account?.partyType) fail(400, 'Choose a customer or supplier account first');
  return { account, params: [filter.from, filter.to, filter.account ?? null, filter.party ?? null, account?.partyType ?? null] };
}

type LedgerLine = Amounts & {
  id: number; entry_no: number; date: string; doc_no: string; code: string; account: string;
  party: string | null; note: string; reverses: number | null;
};

export async function accountHistory(c: Db, filter: Filter & { account: number }, offset: number) {
  const { account, params } = await ledgerScope(c, filter);
  const { rows: [data] } = await c.query<{
    opening: number; closing: number; debit: number; credit: number; entries: (LedgerLine & { balance: number })[];
  }>(`
    WITH lines AS (${linesSql}), totals AS (
      SELECT COALESCE(sum(debit - credit) FILTER (WHERE date < $1::date), 0)::bigint AS opening,
        COALESCE(sum(debit - credit), 0)::bigint AS closing,
        COALESCE(sum(debit) FILTER (WHERE date >= $1::date), 0)::bigint AS debit,
        COALESCE(sum(credit) FILTER (WHERE date >= $1::date), 0)::bigint AS credit
      FROM lines
    ), page AS (
      SELECT l.*, (t.opening + sum(l.debit - l.credit) OVER (ORDER BY l.date, l.entry_no, l.id))::bigint AS balance
      FROM lines l CROSS JOIN totals t WHERE l.date >= $1::date
      ORDER BY l.date, l.entry_no, l.id LIMIT 51 OFFSET $6
    )
    SELECT t.*, COALESCE((SELECT json_agg(p ORDER BY p.date, p.entry_no, p.id) FROM page p), '[]') AS entries
    FROM totals t`, [...params, offset]);
  return { account, ...data, entries: data.entries.slice(0, 50), more: data.entries.length > 50 };
}

function csvText(value: string | null) {
  const text = value ?? '';
  const safe = /^(\s*[=+\-@]|[\t\r\n])/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export async function ledgerCsv(c: Db, filter: Filter) {
  const { params } = await ledgerScope(c, filter);
  const { rows } = await c.query<LedgerLine>(`${linesSql} AND e.entry_date >= $1::date
    ORDER BY e.entry_date, e.id, l.id`, params);
  const lines = rows.map((l) => [
    l.date, l.entry_no, csvText(l.doc_no), csvText(l.code), csvText(l.account), csvText(l.party),
    (l.debit / 100).toFixed(2), (l.credit / 100).toFixed(2), csvText(l.note),
  ].join(','));
  return '\uFEFF' + ['Date,Entry no,Document no,Account code,Account name,Customer/supplier,Debit,Credit,Note', ...lines].join('\r\n') + '\r\n';
}
