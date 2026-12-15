import pg from 'pg'
import { describe, expect, it } from 'vitest'
import { openScratch } from '../src/db.ts'
import { loadProject, openSeeded, runEachAlone, sqlFiles } from '../src/project.ts'

const url = process.env['DATABASE_URL']

/** Needs a second connection, which PGlite does not have. Runs in CI against a Postgres service. */
describe.skipIf(!url)('on a Postgres server', () => {
  it('blocks a second connection exactly where the report says it does', async () => {
    const project = await loadProject('examples/fleet')
    const files = [...(await sqlFiles('examples/fleet/unsafe')), project.migrations.find((m) => m.name === '003_meters_check')!]
    const reports = await runEachAlone(project, files, url)
    const seen = new Set<string>()

    for (const report of reports) {
      const db = await openSeeded(project, url)
      const other = new pg.Client({ connectionString: db.url! })
      await other.connect()
      try {
        await other.query(`set lock_timeout = '100ms'`)
        const blocked = async (sql: string) => {
          try {
            await other.query(sql)
            return false
          } catch (error) {
            if ((error as { code?: string }).code === '55P03') return true
            throw error
          }
        }
        await db.exec('begin')
        for (const [i, statement] of report.statements.entries()) {
          await db.exec(statement.sql)
          for (const table of ['pings', 'campaigns']) {
            const kinds = statement.locks.filter((l) => l.table === table).map((l) => l.blocks)
            const reads = kinds.includes('reads and writes')
            const writes = reads || kinds.includes('writes')
            const where = `${report.name} statement ${i + 1}, ${table}`
            expect(await blocked(`select 1 from ${table} limit 1`), `${where}, read`).toBe(reads)
            expect(await blocked(`delete from ${table} where false`), `${where}, write`).toBe(writes)
            seen.add(`${reads} ${writes}`)
          }
        }
        await db.exec('rollback')
      } finally {
        await other.end()
        await db.close()
      }
    }
    // All three outcomes came up, so the agreement above means something.
    expect([...seen].sort()).toEqual(['false false', 'false true', 'true true'])
  }, 180_000)

  it('lets writes through while a constraint is validated on its own', async () => {
    const project = await loadProject('examples/fleet')
    const db = await openSeeded(project, url)
    const other = new pg.Client({ connectionString: db.url! })
    await other.connect()
    try {
      await db.exec(project.migrations.find((m) => m.name === '003_meters_check')!.sql)
      await db.exec('begin')
      await db.exec('alter table pings validate constraint pings_meters_present')
      await other.query(`set lock_timeout = '100ms'`)
      const { rowCount } = await other.query('update pings set impressions = 1 where id = 1')
      expect(rowCount).toBe(1)
      await db.exec('rollback')
    } finally {
      await other.end()
      await db.close()
    }
  })

  it('never touches the database it was pointed at, and cleans up', async () => {
    const admin = new pg.Client({ connectionString: url })
    await admin.connect()
    const name = new URL(url!).pathname.slice(1)
    const db = await openScratch(url)
    const [row] = await db.query<{ current_database: string }>('select current_database()')
    expect(row!.current_database).toMatch(/^plan_guard_/)
    expect(row!.current_database).not.toBe(name)
    const exists = async () => (await admin.query('select 1 from pg_database where datname = $1', [row!.current_database])).rowCount
    expect(await exists()).toBe(1)
    await db.close()
    expect(await exists()).toBe(0)
    await admin.end()
  })
})
