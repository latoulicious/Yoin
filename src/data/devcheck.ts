import { CapacitorSQLite, SQLiteConnection, type SQLiteDBConnection } from '@capacitor-community/sqlite'
import { getDb, persist } from './db'
import {
  accountBalances,
  addAdjustment,
  addTransaction,
  addTransferGroup,
  balanceBefore,
  createAccount,
  createRecurring,
  dayGroups,
  deleteRecurring,
  deleteTransaction,
  deleteTransferGroup,
  dueDates,
  listAccounts,
  listRecurring,
  setAccountArchived,
  listCategories,
  monthTotals,
  postDueRecurring,
  reorderCategories,
  updateRecurring,
  updateTransaction,
  type DayGroup,
  type Transaction,
} from './repo'
import { upgrades } from './schema'

declare global {
  interface Window {
    yoinCheck: () => Promise<void>
  }
}

// 1970 keeps the round-trip in a month the real ledger can never occupy.
const MONTH = '1970-01'
const ACCOUNT_NAME = 'devcheck'
const DEST_NAME = 'devcheck dest'
const MIGRATION_DB = 'yoin-devcheck-migration'

async function devcheck(): Promise<void> {
  const db = await getDb()
  await purge(db)

  const categories = await listCategories(db)
  assert(categories.length === 13, `expected 13 seeded categories, got ${categories.length}`)
  assert(
    categories.map((c) => c.code).join(',') === 'FD,TR,HM,LS,HL,BI,SH,GR,SA,BN,OT,OT,FE',
    `unexpected category order: ${categories.map((c) => c.code).join(',')}`,
  )
  const fee = categories[12]
  assert(fee.system, 'Fee category is not marked system')
  assert(
    categories.map((c) => (c.locked ? 1 : 0)).join('') === '0000000000111',
    `unexpected locked flags: ${categories.map((c) => (c.locked ? 1 : 0)).join('')}`,
  )
  assert(
    categories.map((c) => c.kind).join(',') ===
      'expense,expense,expense,expense,expense,expense,expense,expense,income,income,expense,income,expense',
    `unexpected category kinds: ${categories.map((c) => c.kind).join(',')}`,
  )
  const food = categories[0]

  const unlocked = categories.filter((c) => !c.locked).map((c) => c.id)
  await reorderCategories(db, [unlocked[1], unlocked[0], ...unlocked.slice(2)])
  const swapped = await listCategories(db)
  assert(
    swapped[0].id === unlocked[1] && swapped[1].id === unlocked[0] && swapped[12].code === 'FE',
    `reorder did not swap first two: ${swapped.map((c) => c.code).join(',')}`,
  )
  await reorderCategories(db, unlocked)
  const restored = await listCategories(db)
  assert(
    restored.map((c) => c.id).join(',') === categories.map((c) => c.id).join(','),
    'reorder did not restore original order',
  )

  const accountId = await createAccount(db, {
    name: ACCOUNT_NAME,
    roleNote: 'temporary',
    reserved: false,
    openingBalance: 0,
  })
  const accounts = await listAccounts(db)
  const account = accounts.find((a) => a.id === accountId)
  assert(account !== undefined, `created account ${accountId} not returned by listAccounts`)
  assert(account.name === ACCOUNT_NAME && !account.reserved, 'created account round-tripped wrong')
  await setAccountArchived(db, accountId, true)
  const archivedRow = (await listAccounts(db)).find((a) => a.id === accountId)
  assert(archivedRow?.archived === true, 'archive flag did not persist')
  await setAccountArchived(db, accountId, false)

  const incomeId = await addTransaction(db, {
    amount: 5000,
    kind: 'income',
    categoryId: null,
    accountId,
    note: 'devcheck income',
    occurredAt: `${MONTH}-01T09:00:00`,
  })
  const expenseId = await addTransaction(db, {
    amount: 1500,
    kind: 'expense',
    categoryId: food.id,
    accountId,
    note: 'devcheck expense',
    occurredAt: `${MONTH}-02T12:30:00`,
  })

  await assertBalance(db, accountId, 3500)
  await assertTotals(db, { income: 5000, expense: 1500 })

  const groups = await dayGroups(db, MONTH)
  assert(groups.length === 2, `expected 2 day groups, got ${groups.length}`)
  assert(groups[0].date === `${MONTH}-02`, `expected newest day first, got ${groups[0].date}`)
  assert(groups[0].subtotal === -1500, `expected day subtotal -1500, got ${groups[0].subtotal}`)
  assert(groups[1].subtotal === 5000, `expected day subtotal 5000, got ${groups[1].subtotal}`)
  assert(
    groups[0].rows[0].categoryCode === 'FD',
    `expected joined category code FD, got ${String(groups[0].rows[0].categoryCode)}`,
  )

  await updateTransaction(db, expenseId, { amount: 2500, note: 'devcheck edited' })
  await assertBalance(db, accountId, 2500)
  await assertTotals(db, { income: 5000, expense: 2500 })
  const edited = (await dayGroups(db, MONTH))[0].rows[0]
  assert(
    edited.amount === 2500 && edited.note === 'devcheck edited',
    `edited txn did not round-trip: ${edited.amount} / ${edited.note}`,
  )

  await deleteTransaction(db, expenseId)
  await assertBalance(db, accountId, 5000)
  await assertTotals(db, { income: 5000, expense: 0 })
  const afterDelete = await dayGroups(db, MONTH)
  assert(afterDelete.length === 1, `expected 1 day group after delete, got ${afterDelete.length}`)

  await deleteTransaction(db, incomeId)
  await assertTotals(db, { income: 0, expense: 0 })

  const destId = await createAccount(db, {
    name: DEST_NAME,
    roleNote: 'temporary',
    reserved: false,
    openingBalance: 0,
  })
  const groupId = await addTransferGroup(db, {
    fromId: accountId,
    toId: destId,
    amount: 2000,
    fee: 25,
    occurredAt: `${MONTH}-03T08:00:00`,
  })
  const legs = groupRows(await dayGroups(db, MONTH), groupId)
  assert(legs.length === 3, `expected 3 rows in transfer group, got ${legs.length}`)
  assert(
    legs.filter((r) => r.kind === 'fee').length === 1,
    'expected exactly one fee row in transfer group',
  )
  await assertBalance(db, accountId, -2025)
  await assertBalance(db, destId, 2000)
  await assertTotals(db, { income: 0, expense: 25 })

  await deleteTransferGroup(db, groupId)
  const afterGroupDelete = groupRows(await dayGroups(db, MONTH), groupId)
  assert(
    afterGroupDelete.length === 0,
    `expected 0 rows after deleteTransferGroup, got ${afterGroupDelete.length}`,
  )
  await assertTotals(db, { income: 0, expense: 0 })

  const seedIncomeId = await addTransaction(db, {
    amount: 10000,
    kind: 'income',
    categoryId: null,
    accountId,
    note: 'devcheck income',
    occurredAt: `${MONTH}-04T09:00:00`,
  })
  const seedExpenseId = await addTransaction(db, {
    amount: 1200,
    kind: 'expense',
    categoryId: food.id,
    accountId,
    note: 'devcheck expense',
    occurredAt: `${MONTH}-04T09:30:00`,
  })
  await assertBalance(db, accountId, 8800)
  const adjustOut = await addAdjustment(db, {
    accountId,
    actual: 8000,
    note: 'devcheck adjust',
    occurredAt: `${MONTH}-04T10:00:00`,
  })
  assert(
    adjustOut?.kind === 'adjust_out' && adjustOut.amount === 800,
    `expected adjust_out 800, got ${JSON.stringify(adjustOut)}`,
  )
  await assertBalance(db, accountId, 8000)
  const adjustIn = await addAdjustment(db, {
    accountId: destId,
    actual: 300,
    note: '',
    occurredAt: `${MONTH}-04T10:05:00`,
  })
  assert(
    adjustIn?.kind === 'adjust_in' && adjustIn.amount === 300,
    `expected adjust_in 300, got ${JSON.stringify(adjustIn)}`,
  )
  await assertBalance(db, destId, 300)
  const matched = await addAdjustment(db, {
    accountId,
    actual: 8000,
    note: 'devcheck adjust',
    occurredAt: `${MONTH}-04T10:10:00`,
  })
  assert(matched === null, `zero difference posted ${JSON.stringify(matched)}`)
  const adjustRows = (await dayGroups(db, MONTH))
    .flatMap((g) => g.rows)
    .filter((r) => r.kind === 'adjust_in' || r.kind === 'adjust_out')
  assert(adjustRows.length === 2, `expected 2 adjustment rows, got ${adjustRows.length}`)
  assert(
    adjustRows.every((r) => r.categoryId === null),
    'adjustment rows must not carry a category',
  )
  await assertTotals(db, { income: 10000, expense: 1200, adjusted: -500 })
  const carried = await balanceBefore(db, MONTH)
  const carriedOut = await balanceBefore(db, '1970-02')
  assert(
    carried + 10000 - 1200 - 500 === carriedOut,
    `carried ${carried} + month net + adjusted does not reach ${carriedOut}`,
  )
  const emptied = await addAdjustment(db, {
    accountId,
    actual: 0,
    note: '',
    occurredAt: `${MONTH}-04T10:15:00`,
  })
  assert(
    emptied?.kind === 'adjust_out' && emptied.amount === 8000,
    `expected adjust_out 8000 to empty the account, got ${JSON.stringify(emptied)}`,
  )
  await assertBalance(db, accountId, 0)
  await deleteTransaction(db, emptied.id)
  await assertBalance(db, accountId, 8000)
  await deleteTransaction(db, adjustOut.id)
  await assertBalance(db, accountId, 8800)
  await deleteTransaction(db, adjustIn.id)
  await assertBalance(db, destId, 0)
  await assertTotals(db, { income: 10000, expense: 1200 })
  await deleteTransaction(db, seedIncomeId)
  await deleteTransaction(db, seedExpenseId)
  await assertBalance(db, accountId, 0)

  assert(
    dueDates('2026-01', 31, new Date(2026, 2, 31)).join() === '2026-02-28,2026-03-31',
    'dueDates must catch up missed months and clamp to short months',
  )
  assert(dueDates('2026-10', 15, new Date(2026, 10, 14)).length === 0, 'dueDates posted before the day')
  assert(dueDates('2026-12', 1, new Date(2027, 0, 1)).join() === '2027-01-01', 'dueDates missed year rollover')

  const ruleInput = { note: 'devcheck rule', amount: 700, categoryId: fee.id, accountId, day: 20 }
  const ruleId = await createRecurring(db, ruleInput, new Date(1970, 0, 10))
  assert(
    (await listRecurring(db)).find((r) => r.id === ruleId)?.lastMonth === '1969-12',
    'rule created before its day must start this month',
  )
  await postDueRecurring(db, new Date(1970, 0, 19))
  await assertBalance(db, accountId, 0)
  await postDueRecurring(db, new Date(1970, 0, 25))
  await postDueRecurring(db, new Date(1970, 0, 25))
  await assertBalance(db, accountId, -700)
  await assertTotals(db, { income: 0, expense: 700 })
  const postedRow = (await dayGroups(db, MONTH))[0].rows[0]
  assert(
    postedRow.kind === 'fee' && postedRow.occurredAt === `${MONTH}-20T00:00:00` && postedRow.note === 'devcheck rule',
    `posted row wrong: ${postedRow.kind} / ${postedRow.occurredAt} / ${postedRow.note}`,
  )
  await deleteTransaction(db, postedRow.id)
  await postDueRecurring(db, new Date(1970, 0, 25))
  await assertBalance(db, accountId, 0)

  const lateId = await createRecurring(db, ruleInput, new Date(1970, 0, 10))
  await updateRecurring(db, lateId, { ...ruleInput, day: 5 }, new Date(1970, 0, 10))
  const moved = (await listRecurring(db)).find((r) => r.id === lateId)
  assert(moved?.lastMonth === '1970-01' && moved.day === 5, 'editing the day must not backfill')
  await deleteRecurring(db, lateId)
  await deleteRecurring(db, ruleId)
  assert(!(await listRecurring(db)).some((r) => r.id === ruleId), 'rule survived delete')

  await purge(db)
  const remaining = await listAccounts(db)
  assert(
    remaining.every((a) => a.id !== accountId && a.id !== destId),
    `devcheck accounts ${accountId}/${destId} survived cleanup`,
  )

  await migrationCheck()

  console.log('yoin devcheck OK')
}

interface MigratedRow {
  id: number
  kind: string
  amount: number
  category_id: number | null
  transfer_group_id: string | null
}

const MIGRATED_ROWS =
  'SELECT id, kind, amount, category_id, transfer_group_id FROM transactions ORDER BY id'

// Builds a real v7 database, then reopens it at v8 so the plugin runs the rebuild itself.
async function migrationCheck(): Promise<void> {
  const sqlite = new SQLiteConnection(CapacitorSQLite)
  await sqlite.addUpgradeStatement(MIGRATION_DB, upgrades)
  if ((await sqlite.isDatabase(MIGRATION_DB)).result) {
    const stale = await sqlite.createConnection(MIGRATION_DB, false, 'no-encryption', 8, false)
    await stale.delete()
    await sqlite.closeConnection(MIGRATION_DB, false)
  }
  try {
    const v7 = await sqlite.createConnection(MIGRATION_DB, false, 'no-encryption', 7, false)
    await v7.open()
    assert((await v7.getVersion()).version === 7, 'migration db did not open at v7')
    const groupId = crypto.randomUUID()
    const insert = `INSERT INTO transactions (amount, kind, category_id, account_id, note, occurred_at, transfer_group_id)
       VALUES (?, ?, (SELECT id FROM categories WHERE code = ? AND kind = 'expense'), (SELECT MIN(id) FROM accounts), ?, ?, ?)`
    await v7.executeSet([
      { statement: insert, values: [5000, 'income', null, 'salary', `${MONTH}-01T09:00:00`, null] },
      { statement: insert, values: [1500, 'expense', 'FD', 'lunch', `${MONTH}-02T12:00:00`, null] },
      { statement: insert, values: [2000, 'transfer_out', null, '', `${MONTH}-03T08:00:00`, groupId] },
      { statement: insert, values: [2000, 'transfer_in', null, '', `${MONTH}-03T08:00:00`, groupId] },
      { statement: insert, values: [25, 'fee', 'FE', '', `${MONTH}-03T08:00:00`, groupId] },
    ])
    assert(
      await rejects(() => v7.run(insert, [1, 'adjust_in', null, '', `${MONTH}-04T08:00:00`, null])),
      'v7 schema accepted adjust_in, so this check is not exercising the rebuild',
    )
    const before = (await v7.query(MIGRATED_ROWS)).values as MigratedRow[]
    assert(before.length === 5, `expected 5 v7 rows, got ${before.length}`)
    assert(
      before.filter((r) => r.category_id !== null).length === 2,
      'v7 seed rows did not resolve their categories',
    )
    await sqlite.closeConnection(MIGRATION_DB, false)

    const v8 = await sqlite.createConnection(MIGRATION_DB, false, 'no-encryption', 8, false)
    await v8.open()
    assert((await v8.getVersion()).version === 8, 'migration db did not reach v8')
    const after = (await v8.query(MIGRATED_ROWS)).values as MigratedRow[]
    assert(
      JSON.stringify(after) === JSON.stringify(before),
      `rows changed across v8: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`,
    )
    const schema = (
      await v8.query(
        `SELECT type, name, sql FROM sqlite_master
         WHERE tbl_name IN ('transactions', 'transactions_new') ORDER BY type, name`,
      )
    ).values as { type: string; name: string; sql: string }[]
    assert(
      schema.map((s) => `${s.type}:${s.name}`).join() ===
        'index:idx_txn_group,index:idx_txn_occurred,table:transactions',
      `unexpected v8 schema objects: ${schema.map((s) => `${s.type}:${s.name}`).join()}`,
    )
    assert(
      /WHERE transfer_group_id IS NOT NULL/.test(schema[0].sql),
      `idx_txn_group lost its partial WHERE: ${schema[0].sql}`,
    )
    await v8.run(insert, [1, 'adjust_in', null, '', `${MONTH}-04T08:00:00`, null])
    await v8.run(insert, [1, 'adjust_out', null, '', `${MONTH}-04T08:00:00`, null])
    assert(
      await rejects(() => v8.run(insert, [1, 'bogus', null, '', `${MONTH}-04T08:00:00`, null])),
      'v8 kind CHECK accepted an unknown kind',
    )
    assert(
      await rejects(() => v8.run(insert, [0, 'adjust_in', null, '', `${MONTH}-04T08:00:00`, null])),
      'v8 amount CHECK accepted zero',
    )
    await v8.delete()
  } finally {
    if ((await sqlite.isConnection(MIGRATION_DB, false)).result) {
      await sqlite.closeConnection(MIGRATION_DB, false)
    }
  }
}

async function rejects(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run()
    return false
  } catch {
    return true
  }
}

async function assertBalance(db: SQLiteDBConnection, accountId: number, expected: number): Promise<void> {
  const balances = await accountBalances(db)
  const found = balances.find((b) => b.accountId === accountId)
  assert(found !== undefined, `no balance row for account ${accountId}`)
  assert(found.balance === expected, `expected balance ${expected}, got ${found.balance}`)
}

async function assertTotals(
  db: SQLiteDBConnection,
  expected: { income: number; expense: number; adjusted?: number },
): Promise<void> {
  const totals = await monthTotals(db, MONTH)
  assert(
    totals.income === expected.income &&
      totals.expense === expected.expense &&
      totals.adjusted === (expected.adjusted ?? 0),
    `expected totals ${JSON.stringify(expected)}, got ${JSON.stringify(totals)}`,
  )
}

function groupRows(groups: DayGroup[], groupId: string): Transaction[] {
  return groups.flatMap((g) => g.rows).filter((r) => r.transferGroupId === groupId)
}

async function purge(db: SQLiteDBConnection): Promise<void> {
  await db.run('DELETE FROM transactions WHERE substr(occurred_at, 1, 7) = ?', [MONTH])
  await db.run("DELETE FROM recurring_rules WHERE note = 'devcheck rule'", [])
  await db.run('DELETE FROM accounts WHERE name IN (?, ?)', [ACCOUNT_NAME, DEST_NAME])
  await persist()
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`yoin devcheck: ${message}`)
}

window.yoinCheck = devcheck
