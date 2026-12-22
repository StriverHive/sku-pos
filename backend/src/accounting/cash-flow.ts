import type { Db } from '../inventory/stock.js';

type Period = { from: string; to: string };
type MoneyAccount = { id: number; name: string; start: number; end: number; previous_start: number; previous_end: number };
type Movement = {
  id: number; account_id: number; account: string; code: string; money_type: string; entry_date: string;
  doc_type: string; doc_no: string; memo: string; reversal: boolean; paisa: number;
  fee: number; safe: number; category_id: number | null; category: string | null;
};
type Group = 'trading' | 'owner' | 'transfers' | 'other';
type Line = { key: string; label: string; group: Group; order: number; paisa: number };
type Entry = Line & Pick<Movement, 'id' | 'account_id' | 'account' | 'entry_date' | 'doc_no' | 'memo'>;
type Totals = { start: number; in: number; out: number; other: number; end: number; difference: number };

const line = (key: string, label: string, group: Group, order: number, paisa: number): Line => ({ key, label, group, order, paisa });

function classify(m: Movement): Line[] {
  const trading = (key: string, label: string, order: number, amount = m.paisa) => line(key, label, 'trading', order, amount);
  const transfer = (amount: number) => amount > 0
    ? line('transfers-in', 'Moved in from another account', 'transfers', 0, amount)
    : line('transfers-out', 'Moved out to another account', 'transfers', 1, amount);
  const other = (key: string, label: string, order: number, amount = m.paisa) => line(key, label, 'other', order, amount);

  switch (m.doc_type) {
    case 'sale': {
      const method = m.money_type === 'cash' ? 'Cash' : m.money_type === 'card' ? 'Card' : 'Mobile wallet';
      const order = m.money_type === 'cash' ? 10 : m.money_type === 'card' ? 12 : 11;
      return [trading('till-' + m.money_type, 'Till · ' + method, order)];
    }
    case 'customer_receipt': return [trading('customer-payments', 'Customer credit payments', 20)];
    case 'supplier_refund': return [trading('supplier-refunds', 'Supplier refunds', 30)];
    case 'return': return [trading('customer-refunds', 'Customer refunds', 40)];
    case 'supplier_payment': return [trading('supplier-payments', 'Paid to suppliers', 50)];
    case 'other_income': return [trading('other-income', 'Other income', 25)];
    case 'loan_move': {
      const got = m.reversal ? m.paisa < 0 : m.paisa > 0;
      return [line(got ? 'loan-in' : 'loan-out', got ? 'Loans received' : 'Loans repaid (with interest)', 'owner', got ? 2 : 3, m.paisa)];
    }
    case 'vat_payment': return [trading('vat-paid', 'VAT paid to the government', 65)];
    case 'expense':
    case 'expense_pay': return [trading('expense-' + (m.category_id ?? 'other'), m.category ?? 'Other expenses', 60)];
    case 'owner': {
      const putIn = m.reversal ? m.paisa < 0 : m.paisa > 0;
      return [line(putIn ? 'owner-in' : 'owner-out', putIn ? 'Owner put money in' : 'Owner took money out', 'owner', putIn ? 0 : 1, m.paisa)];
    }
    case 'transfer': {
      // The source pays the fee. Reversed transfers also reverse the original fee.
      const paidFee = m.fee !== 0 && Math.sign(m.fee) !== Math.sign(m.paisa) ? m.fee : 0;
      return [transfer(m.paisa + paidFee), trading('fees', 'Transfer fees', 70, -paidFee)];
    }
    case 'drawer_open':
    case 'drawer_close':
      // The close entry can contain both a safe transfer and a count difference.
      return m.code === '1010' ? [transfer(m.paisa)] :
        [transfer(-m.safe), other('drawer', 'Cash count differences', 10, m.paisa + m.safe)];
    case 'opening': return [other('opening', 'First-day balance entries', 0)];
    default: return [other('other', 'Other changes', 20)];
  }
}

const periodSql = `
  WITH dates AS (
    SELECT $1::date AS start_date, $2::date AS end_date,
      $1::date - ($2::date - $1::date + 1) AS previous_start,
      $1::date - 1 AS previous_end
  ), money_accounts AS (
    SELECT a.id, a.name, a.code, a.money_type FROM ledger_accounts a WHERE a.money_type IS NOT NULL
  ), period_entries AS (
    SELECT e.* FROM journal_entries e, dates d WHERE e.entry_date BETWEEN d.previous_start AND d.end_date
  ), entry_extras AS (
    SELECT e.id,
      COALESCE(sum((l.debit - l.credit) * 100) FILTER (WHERE a.code = '5200'), 0)::bigint AS fee,
      COALESCE(sum((l.debit - l.credit) * 100) FILTER (WHERE a.code = '1010'), 0)::bigint AS safe
    FROM period_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN ledger_accounts a ON a.id = l.account_id
    WHERE e.doc_type IN ('transfer', 'drawer_close') GROUP BY e.id
  ), expense_categories AS (
    SELECT DISTINCT ON (e.doc_id) e.doc_id, a.id, a.name
    FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN ledger_accounts a ON a.id = l.account_id
    WHERE e.doc_type = 'expense' AND e.reverses_id IS NULL AND a.is_category AND l.debit > 0
      AND e.doc_id IN (SELECT doc_id FROM period_entries WHERE doc_type IN ('expense', 'expense_pay'))
    ORDER BY e.doc_id, l.debit DESC, l.id
  ), balances AS (
    SELECT a.id, a.name, a.code,
      COALESCE(sum((l.debit - l.credit) * 100) FILTER (WHERE e.entry_date < d.start_date), 0)::bigint AS start,
      COALESCE(sum((l.debit - l.credit) * 100) FILTER (WHERE e.entry_date <= d.end_date), 0)::bigint AS end,
      COALESCE(sum((l.debit - l.credit) * 100) FILTER (WHERE e.entry_date < d.previous_start), 0)::bigint AS previous_start,
      COALESCE(sum((l.debit - l.credit) * 100) FILTER (WHERE e.entry_date <= d.previous_end), 0)::bigint AS previous_end
    FROM money_accounts a CROSS JOIN dates d
    LEFT JOIN journal_lines l ON l.account_id = a.id
    LEFT JOIN journal_entries e ON e.id = l.entry_id
    GROUP BY a.id, a.name, a.code
  ), movements AS (
    SELECT l.id, a.id AS account_id, a.name AS account, a.code, a.money_type, e.entry_date,
      e.doc_type, e.doc_no, e.memo, e.reverses_id IS NOT NULL AS reversal, ((l.debit - l.credit) * 100)::bigint AS paisa,
      COALESCE(x.fee, 0) AS fee, COALESCE(x.safe, 0) AS safe, c.id AS category_id, c.name AS category
    FROM period_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN money_accounts a ON a.id = l.account_id
    LEFT JOIN entry_extras x ON x.id = e.id
    LEFT JOIN expense_categories c ON e.doc_type IN ('expense', 'expense_pay') AND c.doc_id = e.doc_id
  )
  SELECT d.previous_start::text AS "from", d.previous_end::text AS "to",
    COALESCE((SELECT json_agg(b ORDER BY b.code) FROM balances b), '[]') AS accounts,
    COALESCE((SELECT json_agg(m ORDER BY m.entry_date DESC, m.id DESC) FROM movements m), '[]') AS movements
  FROM dates d`;

async function readPeriods(c: Db, period: Period) {
  const { rows: [data] } = await c.query<Period & { accounts: MoneyAccount[]; movements: Movement[] }>(periodSql, [period.from, period.to]);
  const entries = data.movements.flatMap((m) => classify(m).filter((r) => r.paisa !== 0).map((r): Entry => ({
    ...r, id: m.id, account_id: m.account_id, account: m.account, entry_date: m.entry_date, doc_no: m.doc_no, memo: m.memo,
  })));
  return { accounts: data.accounts, entries, previous: { from: data.from, to: data.to } };
}

function summarize(entries: Entry[], start: number, end: number) {
  const totals: Totals = { start, in: 0, out: 0, other: 0, end, difference: 0 };
  const lines = new Map<string, Line>();
  const subtotals: Record<Group, number> = { trading: 0, owner: 0, transfers: 0, other: 0 };
  for (const { key, label, group, order, paisa } of entries) {
    const prior = lines.get(key)?.paisa ?? 0;
    lines.set(key, { key, label, group, order, paisa: prior + paisa });
    subtotals[group] += paisa;
    if (group === 'other') totals.other += paisa;
    else if (paisa > 0) totals.in += paisa;
    else totals.out -= paisa;
  }
  totals.difference = start + totals.in - totals.out + totals.other - end;
  return { totals, subtotals, lines: [...lines.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label)) };
}

export async function cashFlow(c: Db, period: Period, account?: number) {
  const data = await readPeriods(c, period);
  const snapshot = (previous: boolean) => {
    const entries = data.entries.filter((entry) => (entry.entry_date < period.from) === previous);
    const byAccount = new Map<number, Entry[]>();
    for (const entry of entries) {
      const list = byAccount.get(entry.account_id) ?? [];
      list.push(entry);
      byAccount.set(entry.account_id, list);
    }
    const accounts = data.accounts.map((a) => ({
      id: a.id, name: a.name,
      ...summarize(byAccount.get(a.id) ?? [], previous ? a.previous_start : a.start, previous ? a.previous_end : a.end).totals,
    }));
    const selected = accounts.filter((a) => account === undefined || a.id === account);
    return {
      ...summarize(
        entries.filter((entry) => account === undefined ? entry.group !== 'transfers' : entry.account_id === account),
        selected.reduce((sum, a) => sum + a.start, 0), selected.reduce((sum, a) => sum + a.end, 0),
      ),
      accounts,
    };
  };
  return { period, previous: data.previous, current: snapshot(false), comparison: snapshot(true) };
}

export async function cashFlowDetails(c: Db, period: Period, key: string, account: number | undefined, offset: number) {
  const { entries } = await readPeriods(c, period);
  const slice = entries.filter((e) => e.entry_date >= period.from && e.key === key &&
    (account === undefined ? e.group !== 'transfers' : e.account_id === account)).slice(offset, offset + 51);
  return { entries: slice.slice(0, 50), more: slice.length > 50 };
}
