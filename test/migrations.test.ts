import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openScratch, type ScratchDb } from '../src/db.ts'
import { readDirectives, runMigration, type MigrationReport } from '../src/migrations.ts'

let db: ScratchDb
beforeEach(async () => {
  db = await openScratch(process.env['DATABASE_URL'])
  await db.exec(`
    set max_parallel_maintenance_workers = 0;
    create table items (id int primary key, owner int, note text);
    insert into items select g, g % 5 + 1, 'n' from generate_series(1, 2000) g;
    create table owners (id int primary key);
    insert into owners select generate_series(1, 5);`)
  await db.exec('vacuum analyze')
})
afterEach(() => db.close())

const run = (sql: string, longWorkRows = 1000) => runMigration(db, { name: 'm', sql }, { longWorkRows })
const brief = (r: MigrationReport) => r.findings.map((f) => `${f.severity} ${f.rule} #${f.statement + 1}`)

describe('long locks', () => {
  it('rejects a plain index build and accepts the concurrent one', async () => {
    expect(brief(await run(`set local lock_timeout = '1s'; create index on items (owner)`))).toEqual(['error long-lock #2'])
    const safe = await run('-- plan-guard: no-transaction\ncreate index concurrently on items (owner)')
    expect(brief(safe)).toEqual([])
    expect(safe.statements[0]!.observed).toBe(false)
  })

  it('tells a constant default from a volatile one', async () => {
    expect(brief(await run(`set local lock_timeout = '1s'; alter table items add column a int not null default 5`))).toEqual([])
    const report = await run(`set local lock_timeout = '1s'; alter table items add column b timestamptz default clock_timestamp()`)
    expect(brief(report)).toEqual(['error long-lock #2'])
    expect(report.statements[1]!.work[0]!.rewritten).toBe(true)
  })

  it('blames an earlier statement whose lock is still held', async () => {
    const report = await run(`set local lock_timeout = '1s';
      alter table items add constraint c check (owner > 0) not valid;
      alter table items validate constraint c;`)
    expect(brief(report)).toEqual(['error long-lock #3'])
    expect(report.findings[0]!.message).toContain('taken by statement 2')
  })

  it('accepts the same two statements when each commits on its own', async () => {
    const report = await run(`-- plan-guard: no-transaction
      set lock_timeout = '1s';
      alter table items add constraint c check (owner > 0) not valid;
      alter table items validate constraint c;`)
    expect(brief(report)).toEqual([])
    expect(report.statements[2]!.work).toEqual([{ table: 'items', scanned: 2000, changed: 0, rewritten: false }])
  })

  it('reports every table a foreign key blocks', async () => {
    const report = await run(`set local lock_timeout = '1s'; alter table items add foreign key (owner) references owners (id)`)
    expect(report.findings.map((f) => f.message.match(/Blocks writes on (\w+)/)?.[1]).sort()).toEqual(['items', 'owners'])
  })

  it('sees through a DO block', async () => {
    expect(brief(await run(`do $$ begin set local lock_timeout = '1s'; execute 'create index on it' || 'ems (owner)'; end $$`))).toEqual(['error long-lock #1'])
  })

  it('ignores locks and work on tables the migration creates', async () => {
    expect(brief(await run(`create table fresh as select * from items; create index on fresh (owner); alter table fresh alter column owner type bigint`))).toEqual([])
  })

  it('applies the row threshold', async () => {
    expect(brief(await run(`set local lock_timeout = '1s'; create index on items (owner)`, 2001))).toEqual([])
  })
})

describe('other findings', () => {
  it('warns about a lock without a timeout, once per statement that takes one', async () => {
    expect(brief(await run('alter table items add column a int; alter table items add column b int'))).toEqual(['warning no-lock-timeout #1'])
  })
  it('does not let one file borrow the timeout set by the file before it', async () => {
    await run(`-- plan-guard: no-transaction\nset lock_timeout = '1s'`)
    expect(brief(await run('alter table items add column a int'))).toEqual(['warning no-lock-timeout #1'])
  })
  it('warns about changing many rows at once', async () => {
    expect(brief(await run(`update items set note = 'x'`))).toEqual(['warning large-change #1'])
  })
  it('reports an index left invalid by a failed concurrent build', async () => {
    await expect(db.exec('create unique index concurrently broken on items (owner)')).rejects.toThrow()
    expect(brief(await run('select 1'))).toEqual(['error invalid-index #1'])
  })
})

describe('running', () => {
  it('applies the migration, so later files build on it', async () => {
    await run('alter table items add column a int')
    await run('alter table items drop column a')
  })
  it('leaves the session usable after a failing statement and names it', async () => {
    await expect(run('alter table items add column a int; select nope')).rejects.toThrow(/^m: .*nope.*\n {2}in: select nope/)
    expect(await db.query(`select 1 from information_schema.columns where table_name = 'items' and column_name = 'a'`)).toEqual([])
  })
  it('explains how to run statements that refuse a transaction', async () => {
    await expect(run('create index concurrently on items (owner)')).rejects.toThrow('no-transaction')
  })
  it('refuses files that manage their own transaction', async () => {
    await expect(run('begin; select 1; commit')).rejects.toThrow('remove "begin"')
  })
})

describe('directives', () => {
  it('downgrades an allowed finding and keeps the reason', async () => {
    const report = await run(`-- plan-guard: allow long-lock because the table is written once a night\nset local lock_timeout = '1s'; create index on items (owner)`)
    expect(brief(report)).toEqual(['allowed long-lock #2'])
    expect(report.findings[0]!.message).toContain('once a night')
  })
  it('rejects an allow without a reason and unknown directives', () => {
    expect(() => readDirectives({ name: 'm', sql: '-- plan-guard: allow long-lock' })).toThrow('needs a reason')
    expect(() => readDirectives({ name: 'm', sql: '-- plan-guard: no-transactoin' })).toThrow('unknown directive')
  })
})
