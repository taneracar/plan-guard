#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import type { MigrationReport } from './migrations.ts'
import { compare, loadProject, measureAll, openSeeded, runEachAlone, runInOrder, runMigrations, saveBaseline, sqlFiles, unusedIndexes } from './project.ts'
import { judge } from './queries.ts'
import { renderReport } from './report.ts'

const USAGE = `plan-guard <command> <project dir> [options]

  check        run the migrations, then fail on unsafe locks and on queries over budget or baseline
  record       same run, but write the page counts to plan-guard.json
  migrations   only run and judge the migrations, in order. --dir picks another directory;
               --isolated gives every file its own copy of the starting schema
  report       measure queries before and after the migrations and write an HTML page (--out)

  --database-url   Postgres server to use instead of the built-in PGlite. plan-guard creates
                   its own database there and drops it. Also read from DATABASE_URL.`

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { 'database-url': { type: 'string' }, dir: { type: 'string' }, out: { type: 'string' }, isolated: { type: 'boolean' }, help: { type: 'boolean' } },
  })
  const [command, dir] = positionals
  if (values.help) return print(USAGE, 0)
  if (!command || !dir) return print(USAGE, 2)
  const url = values['database-url'] ?? process.env['DATABASE_URL']
  const project = await loadProject(dir)

  if (command === 'migrations') {
    const files = await sqlFiles(join(dir, values.dir ?? 'migrations'))
    if (files.length === 0) throw new Error(`No .sql files in ${join(dir, values.dir ?? 'migrations')}`)
    const reports = values.isolated ? await runEachAlone(project, files, url) : await runInOrder(project, files, url)
    return reports.map(printMigration).some((failed) => failed) ? 1 : 0
  }

  if (command === 'report') {
    const unsafeFiles = await sqlFiles(join(dir, 'unsafe'))
    const db = await openSeeded(project, url)
    let html: string
    try {
      const result = await compare(db, project)
      html = renderReport({ ...result, engine: db.engine, unsafe: await runEachAlone(project, unsafeFiles, url) })
    } finally {
      await db.close()
    }
    const out = values.out ?? 'plan-guard-report.html'
    await mkdir(dirname(out), { recursive: true })
    await writeFile(out, html)
    return print(`Wrote ${out}`, 0)
  }

  if (command !== 'check' && command !== 'record') return print(USAGE, 2)
  if (project.queries.length === 0) throw new Error(`No queries in ${join(dir, 'queries')}`)
  const db = await openSeeded(project, url)
  try {
    console.log(db.engine)
    let failed = (await runMigrations(db, project.migrations)).map(printMigration).some((f) => f)
    const measurements = await measureAll(db, project.queries)
    for (const name of await unusedIndexes(db, measurements.values())) console.log(`note  index ${name} is not used by any measured query`)
    if (command === 'record') {
      if (failed) return print('Baseline not written: fix the migrations first.', 1)
      await saveBaseline(project, measurements)
      return print(`Recorded ${measurements.size} queries.`, 0)
    }
    for (const query of project.queries) {
      const now = measurements.get(query.name)!
      const verdict = judge(query, now, project.baseline)
      const bad = verdict.failures.length > 0
      failed ||= bad
      console.log(`${bad ? 'FAIL' : 'ok  '}  ${query.name}  ${now.pages} pages (budget ${query.budget})`)
      for (const line of verdict.failures) console.log(`      ${line}`)
      for (const line of verdict.notes) console.log(`      note: ${line.replaceAll('\n', '\n      ')}`)
      if (bad) for (const finding of now.findings) console.log(`      ${finding.rule}: ${finding.message}`)
    }
    return failed ? 1 : 0
  } finally {
    await db.close()
  }
}

/** Returns true when the migration fails the check. */
function printMigration(report: MigrationReport): boolean {
  const failed = report.findings.some((f) => f.severity === 'error')
  const unseen = report.statements.filter((s) => !s.observed).length
  console.log(`${failed ? 'FAIL' : 'ok  '}  ${report.name}${unseen ? `  (${unseen} of ${report.statements.length} statements cannot be observed)` : ''}`)
  for (const f of report.findings) console.log(`      ${f.severity} ${f.rule}, statement ${f.statement + 1}: ${f.message}`)
  return failed
}

function print(text: string, code: number): number {
  ;(code === 0 ? console.log : console.error)(text)
  return code
}

try {
  process.exitCode = await main()
} catch (error) {
  console.error(`plan-guard: ${error instanceof Error ? error.message : error}`)
  process.exitCode = 2
}
