import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { compare, loadProject, openSeeded, runEachAlone, sqlFiles, type Project } from '../src/project.ts'
import { judge } from '../src/queries.ts'
import { renderReport } from '../src/report.ts'

const url = process.env['DATABASE_URL']
let project: Project
let result: Awaited<ReturnType<typeof compare>>
let engine: string

beforeAll(async () => {
  project = await loadProject('examples/fleet')
  const db = await openSeeded(project, url)
  engine = db.engine
  // compare() throws if a rewritten query returns different rows.
  result = await compare(db, project).finally(() => db.close())
})

describe('fleet example', () => {
  it('passes its own check on this engine', () => {
    for (const { query, after } of result.comparisons) expect(judge(query, after, project.baseline), query.name).toMatchObject({ failures: [] })
    expect(result.migrations.flatMap((m) => m.findings)).toEqual([])
    expect(result.unused).toEqual([])
  })

  it('would fail every query without the migrations', () => {
    for (const { query, before } of result.comparisons) expect(judge(query, before, project.baseline).failures, query.name).not.toEqual([])
  })

  it('explains every expensive starting plan', () => {
    for (const { query, before } of result.comparisons) expect(before.findings, query.name).not.toEqual([])
  })

  it('reads no rows for SET NOT NULL once the check is validated', () => {
    const last = result.migrations.at(-1)!
    expect(last.statements[1]!.sql).toContain('set not null')
    expect(last.statements[1]!.work).toEqual([])
  })

  it('counts 25 hours of pings on the day clocks go back', async () => {
    const db = await openSeeded(project, url)
    try {
      const query = project.queries.find((q) => q.name === 'fleet-day')!
      const [row] = await db.query<{ pings: number }>(query.sql, query.params)
      expect(row!.pings).toBe((25 * 3600) / 9)
    } finally {
      await db.close()
    }
  })
})

describe('unsafe migrations', () => {
  let reports: Awaited<ReturnType<typeof runEachAlone>>
  beforeAll(async () => {
    reports = await runEachAlone(project, await sqlFiles('examples/fleet/unsafe'), url)
  }, 120_000)

  it('rejects all of them', () => {
    expect(reports).toHaveLength(7)
    for (const r of reports) expect(r.findings.filter((f) => f.severity === 'error'), r.name).not.toEqual([])
  })

  it('counts every row of a plain index build, not only one worker’s share', () => {
    expect(reports.find((r) => r.name === 'plain_index')!.statements[0]!.work).toEqual([{ table: 'pings', scanned: 300_000, changed: 0, rewritten: false }])
  })

  afterAll(() => {
    const html = renderReport({ ...result, engine, unsafe: reports })
    expect(html).not.toContain('undefined')
  })
})
