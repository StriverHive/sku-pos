import type { Db } from '../inventory/stock.js';

const layout = {
  has: ['money', 'stock', 'customers', 'supplierAdvances', 'staff', 'otherAssets', 'otherAssetReductions'],
  owes: ['suppliers', 'customerAdvances', 'expenses', 'vat', 'loans', 'unbilled', 'otherLiabilities', 'otherLiabilityReductions'],
  owner: ['capital', 'drawings', 'retained', 'profit', 'otherEquity', 'otherEquityReductions'],
} as const;

type RowKey = typeof layout[keyof typeof layout][number];
type LedgerBalance = {
  account_id: number; name: string; code: string; type: string; money_type: string | null;
  party_type: string | null; party_id: number | null; paisa: number;
};

function reportRow(a: LedgerBalance, amount: number): RowKey {
  if (a.type === 'income' || a.type === 'expense') return 'profit';
  if (a.money_type) return 'money';
  switch (a.code) {
    case '1400': return 'stock';
    case '1500': return amount < 0 ? 'customerAdvances' : 'customers';
    case '1600': return 'staff';
    case '2000': return amount > 0 ? 'supplierAdvances' : 'suppliers';
    case '2100': return 'unbilled';
    case '2200': return 'expenses';
    case '2300': return 'vat';
    case '2400': return 'loans';
    case '3000': return 'capital';
    case '3100': return 'drawings';
    case '3200': return 'retained';
    default:
      // Show offsetting accounts even when their combined balance would be zero.
      if (a.type === 'asset') return amount < 0 ? 'otherAssetReductions' : 'otherAssets';
      if (a.type === 'liability') return amount > 0 ? 'otherLiabilityReductions' : 'otherLiabilities';
      return amount > 0 ? 'otherEquityReductions' : 'otherEquity';
  }
}

const snapshot = (rows: LedgerBalance[]) => {
  const amounts: Partial<Record<RowKey, number>> = {};
  const members = new Map<RowKey, LedgerBalance[]>();
  for (const a of rows) {
    const balance = Number(a.paisa);
    const key = reportRow(a, balance);
    const amount = layout.has.some((row) => row === key) ? balance : -balance;
    amounts[key] = (amounts[key] ?? 0) + amount;
    const list = members.get(key) ?? [];
    list.push(a);
    members.set(key, list);
  }
  const totals = {
    has: layout.has.reduce((sum, key) => sum + (amounts[key] ?? 0), 0),
    owes: layout.owes.reduce((sum, key) => sum + (amounts[key] ?? 0), 0),
    owner: layout.owner.reduce((sum, key) => sum + (amounts[key] ?? 0), 0),
  };
  return { amounts, totals, difference: totals.has - totals.owes - totals.owner, members };
};

const balancesSql = `
  SELECT a.id AS account_id, a.code, a.name, a.type, a.money_type,
    CASE WHEN a.code IN ('1500', '2000') THEN l.party_type END AS party_type,
    CASE WHEN a.code IN ('1500', '2000') THEN l.party_id END AS party_id,
    (sum(l.debit - l.credit) * 100)::bigint AS paisa
  FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
  JOIN ledger_accounts a ON a.id = l.account_id
  WHERE e.entry_date <= $1::date
  GROUP BY a.id, 6, 7 ORDER BY a.code, 6, 7`;

export async function balanceSheet(c: Db, asOf: string) {
  const { rows } = await c.query<LedgerBalance & { comparison: boolean }>(`
    SELECT now.*, false AS comparison FROM (${balancesSql}) now
    UNION ALL
    SELECT previous.*, true AS comparison FROM (${balancesSql.replace('$1::date', "(date_trunc('month', $1::date) - interval '1 day')::date")}) previous`,
  [asOf]);
  const previous = new Date(asOf.slice(0, 7) + '-01T00:00:00Z');
  previous.setUTCDate(0);
  const publicSnapshot = (comparison: boolean) => {
    const { amounts, totals, difference } = snapshot(rows.filter((row) => row.comparison === comparison));
    return { amounts, totals, difference };
  };
  return { asOf, previous: previous.toISOString().slice(0, 10), current: publicSnapshot(false), comparison: publicSnapshot(true) };
}

export async function balanceSheetDetails(c: Db, asOf: string, row: string, account: number | undefined, offset: number) {
  const { members } = snapshot((await c.query<LedgerBalance>(balancesSql, [asOf])).rows);
  const keys = row in layout ? layout[row as keyof typeof layout] : [row as RowKey];
  const selected = keys.flatMap((key) => members.get(key) ?? []);
  if (row === 'money' && account === undefined) {
    return { accounts: selected.filter((a) => Number(a.paisa) !== 0)
      .map((a) => ({ id: a.account_id, name: a.name, paisa: Number(a.paisa) })) };
  }
  const filters = selected.filter((a) => account === undefined || a.account_id === account);
  const { rows } = await c.query(`
    SELECT l.id, e.entry_date, e.doc_no, e.memo, a.name AS account,
      COALESCE(cu.name, su.name) AS party, e.reverses_id IS NOT NULL AS cancelled,
      ((l.debit - l.credit) * 100)::bigint AS paisa
    FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
    JOIN ledger_accounts a ON a.id = l.account_id
    LEFT JOIN customers cu ON l.party_type = 'customer' AND cu.id = l.party_id
    LEFT JOIN suppliers su ON l.party_type = 'supplier' AND su.id = l.party_id
    WHERE e.entry_date <= $1::date AND EXISTS (
      SELECT 1 FROM jsonb_to_recordset($2::jsonb) AS match(account_id bigint, party_type text, party_id bigint)
      WHERE match.account_id = a.id AND (a.code NOT IN ('1500', '2000') OR
        (match.party_type IS NOT DISTINCT FROM l.party_type AND match.party_id IS NOT DISTINCT FROM l.party_id)))
    ORDER BY e.entry_date DESC, e.id DESC, l.id DESC LIMIT 51 OFFSET $3`, [asOf, JSON.stringify(filters), offset]);
  const has = (layout.has as readonly string[]).includes(row) || row === 'has';
  return { entries: rows.slice(0, 50).map((line) => ({ ...line, paisa: Number(line.paisa) * (has ? 1 : -1) })), more: rows.length > 50 };
}

export const balanceSheetRows = [...Object.keys(layout), ...Object.values(layout).flat()];
