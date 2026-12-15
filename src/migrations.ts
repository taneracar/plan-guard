import { sqlState, type ScratchDb } from './db.ts'
import { fmt } from './plan.ts'
import { splitStatements, stripLeadingComments } from './sql.ts'

/**
 * Runs migrations and records what each statement did: the locks the session
 * holds afterwards (pg_locks), the rows it read or changed (pg_stat_xact_user_tables)
 * and whether a table got a new file on disk (pg_relation_filenode). Nothing is
 * inferred from the SQL text, so DO blocks, version differences and Postgres's
 * own shortcuts are covered without a rule for each.
 */

export interface MigrationFile {
  name: string
  sql: string
}

export type Blocks = 'reads and writes' | 'writes' | null

/** What ordinary traffic a table-level lock stops. From the conflict table in the Postgres docs. */
export function blockedBy(mode: string): Blocks {
  switch (mode) {
    case 'AccessExclusiveLock':
      return 'reads and writes'
    case 'ExclusiveLock':
    case 'ShareRowExclusiveLock':
    case 'ShareLock':
      return 'writes'
    default:
      return null
  }
}

export interface HeldLock {
  table: string
  mode: string
  blocks: Blocks
  /** Index of the statement that took it. */
  since: number
}

export interface TableWork {
  table: string
  scanned: number
  changed: number
  rewritten: boolean
}

export type MigrationRule = 'long-lock' | 'no-lock-timeout' | 'large-change' | 'invalid-index'

export interface MigrationFinding {
  rule: MigrationRule
  severity: 'error' | 'warning' | 'allowed'
  statement: number
  message: string
}

export interface StatementReport {
  sql: string
  /** False for statements Postgres refuses to run in a transaction, such as CREATE INDEX CONCURRENTLY. */
  observed: boolean
  locks: HeldLock[]
  work: TableWork[]
}

export interface MigrationReport {
  name: string
  transaction: boolean
  statements: StatementReport[]
  findings: MigrationFinding[]
}

export interface MigrationOptions {
  /** Reading or changing this many rows of existing tables counts as long work. */
  longWorkRows: number
}

export const defaultOptions: MigrationOptions = { longWorkRows: 10_000 }

interface TableState {
  oid: number
  name: string
  filenode: number | null
  scanned: number
  changed: number
}

const SNAPSHOT = `
  select c.oid::int as oid,
         case n.nspname when 'public' then c.relname else n.nspname || '.' || c.relname end as name,
         pg_relation_filenode(c.oid)::int as filenode,
         coalesce(s.seq_tup_read, 0)::int as scanned,
         coalesce(s.n_tup_ins + s.n_tup_upd + s.n_tup_del, 0)::int as changed
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    left join pg_stat_xact_user_tables s on s.relid = c.oid
   where c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg_t%'`

const LOCKS = `
  select relation::int as oid, mode from pg_locks
   where locktype = 'relation' and granted and pid = pg_backend_pid()`

const CANNOT_RUN_IN_TRANSACTION = '25001'

export async function runMigration(db: ScratchDb, file: MigrationFile, options = defaultOptions): Promise<MigrationReport> {
  const directives = readDirectives(file)
  const statements = splitStatements(file.sql).map(stripLeadingComments)
  for (const sql of statements) {
    if (/^(begin|commit|rollback|end|abort|start\s+transaction)\b/i.test(sql)) {
      throw new Error(`${file.name}: remove "${sql}". plan-guard opens the transaction; use "-- plan-guard: no-transaction" to run statements on their own.`)
    }
  }

  const report: MigrationReport = { name: file.name, transaction: directives.transaction, statements: [], findings: [] }
  // A file run on its own starts without the previous file's session settings.
  await db.exec('reset lock_timeout')
  // Each inner array is one transaction.
  const groups = directives.transaction ? [statements] : statements.map((sql) => [sql])
  for (const group of groups) await runGroup(db, file, group, report, options)
  // A failed CREATE INDEX CONCURRENTLY leaves an index that costs writes and serves no reads.
  for (const { name } of await db.query<{ name: string }>(`select indexrelid::regclass::text as name from pg_index where not indisvalid`)) {
    report.findings.push({ rule: 'invalid-index', severity: 'error', statement: statements.length - 1, message: `Index ${name} is invalid. Drop it and build it again.` })
  }
  for (const finding of report.findings) {
    if (finding.severity === 'error' && directives.allowed.has(finding.rule)) {
      finding.severity = 'allowed'
      finding.message += ` Allowed: ${directives.allowed.get(finding.rule)}`
    }
  }
  return report
}

async function runGroup(db: ScratchDb, file: MigrationFile, group: string[], report: MigrationReport, options: MigrationOptions) {
  const fail = (sql: string, error: unknown) =>
    new Error(`${file.name}: ${error instanceof Error ? error.message : error}\n  in: ${firstLine(sql)}`, { cause: error })

  await db.exec('begin')
  // Locks on tables this transaction creates block nobody, so only tables that were already there count.
  const existing = new Map((await db.query<TableState>(SNAPSHOT)).map((t) => [t.oid, t]))
  let previous = existing
  const held = new Map<string, HeldLock>()

  for (const sql of group) {
    const index = report.statements.length
    try {
      await db.exec(sql)
    } catch (error) {
      await db.exec('rollback')
      if (sqlState(error) !== CANNOT_RUN_IN_TRANSACTION) throw fail(sql, error)
      if (report.transaction) throw new Error(`${file.name}: "${firstLine(sql)}" cannot run inside a transaction. Add "-- plan-guard: no-transaction".`, { cause: error })
      await db.exec(sql).catch((e: unknown) => Promise.reject(fail(sql, e)))
      report.statements.push({ sql, observed: false, locks: [], work: [] })
      return
    }

    const current = new Map((await db.query<TableState>(SNAPSHOT)).map((t) => [t.oid, t]))
    for (const { oid, mode } of await db.query<{ oid: number; mode: string }>(LOCKS)) {
      const table = existing.get(oid)
      const key = `${oid} ${mode}`
      if (table && mode !== 'AccessShareLock' && !held.has(key)) held.set(key, { table: table.name, mode, blocks: blockedBy(mode), since: index })
    }
    const work: TableWork[] = []
    for (const [oid, before] of previous) {
      const after = current.get(oid)
      if (!after || !existing.has(oid)) continue
      const done = { table: after.name, scanned: after.scanned - before.scanned, changed: after.changed - before.changed, rewritten: after.filenode !== before.filenode }
      if (done.scanned > 0 || done.changed > 0 || done.rewritten) work.push(done)
    }
    previous = current
    const [setting] = await db.query<{ off: boolean }>(`select setting = '0' as off from pg_settings where name = 'lock_timeout'`)

    const statement: StatementReport = { sql, observed: true, locks: [...held.values()], work }
    report.statements.push(statement)
    report.findings.push(...judgeStatement(statement, index, setting!.off, options))
  }
  await db.exec('commit')
}

export function judgeStatement(statement: StatementReport, index: number, waitsForever: boolean, options: MigrationOptions): MigrationFinding[] {
  const findings: MigrationFinding[] = []
  const blocking = statement.locks.filter((lock) => lock.blocks !== null)
  const long = statement.work.filter((w) => w.scanned + w.changed >= options.longWorkRows)

  if (long.length > 0 && blocking.length > 0) {
    const what = long.map(describeWork).join(' and ')
    // One finding per table, for the lock that blocks the most.
    const worst = new Map<string, HeldLock>()
    for (const lock of blocking) if (!worst.has(lock.table) || lock.blocks === 'reads and writes') worst.set(lock.table, lock)
    for (const lock of worst.values()) {
      const origin = lock.since === index ? '' : ` The lock was taken by statement ${lock.since + 1} and is held until commit.`
      findings.push({ rule: 'long-lock', severity: 'error', statement: index, message: `Blocks ${lock.blocks} on ${lock.table} while it ${what}.${origin}` })
    }
  }
  const taken = blocking.filter((lock) => lock.since === index)
  if (waitsForever && taken.length > 0) {
    const tables = [...new Set(taken.map((lock) => lock.table))].join(', ')
    findings.push({
      rule: 'no-lock-timeout',
      severity: 'warning',
      statement: index,
      message: `Waits for a lock on ${tables} with no lock_timeout. While it waits behind a long query, every later query on the table waits behind it.`,
    })
  }
  for (const w of statement.work) {
    if (w.changed >= options.longWorkRows) {
      findings.push({ rule: 'large-change', severity: 'warning', statement: index, message: `Changes ${fmt(w.changed)} rows of ${w.table} in one transaction. Their row locks last until commit; run it in batches.` })
    }
  }
  return findings
}

function describeWork(w: TableWork): string {
  if (w.rewritten) return `rewrites ${w.table} (${fmt(w.scanned)} rows read)`
  if (w.changed > 0) return `changes ${fmt(w.changed)} rows of ${w.table}`
  return `reads ${fmt(w.scanned)} rows of ${w.table}`
}

interface Directives {
  transaction: boolean
  allowed: Map<string, string>
}

/** `-- plan-guard: no-transaction` and `-- plan-guard: allow long-lock because <reason>`. */
export function readDirectives(file: MigrationFile): Directives {
  const directives: Directives = { transaction: true, allowed: new Map() }
  for (const [, text] of file.sql.matchAll(/^--\s*plan-guard:\s*(.+?)\s*$/gm)) {
    const allow = /^allow (long-lock|invalid-index) because (.+)$/.exec(text!)
    if (text === 'no-transaction') directives.transaction = false
    else if (allow) directives.allowed.set(allow[1]!, allow[2]!)
    else throw new Error(`${file.name}: unknown directive "${text}". An allow needs a reason: "allow long-lock because ...".`)
  }
  return directives
}

export const firstLine = (sql: string): string => sql.split('\n')[0]!.trim()
