import { readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { openScratch, type ScratchDb } from './db.ts'
import { defaultOptions, runMigration, type MigrationFile, type MigrationReport } from './migrations.ts'
import { measure, type Baseline, type Measurement, type QueryFile } from './queries.ts'
import { readHeader, splitStatements } from './sql.ts'

export interface Project {
  dir: string
  schema: string
  seed: string
  migrations: MigrationFile[]
  queries: QueryFile[]
  /** Earlier versions of queries that were rewritten, by name. */
  earlier: Map<string, Pick<QueryFile, 'name' | 'sql' | 'params'>>
  baseline: Baseline
}

const BASELINE = 'plan-guard.json'

export async function loadProject(dir: string): Promise<Project> {
  const queries = (await sqlFiles(join(dir, 'queries'))).map(parseQuery)
  const earlier = (await sqlFiles(join(dir, 'before'))).map((file) => ({ name: file.name, sql: onlyStatement(file), params: parseParams(file) }))
  for (const { name } of earlier) {
    if (!queries.some((q) => q.name === name)) throw new Error(`before/${name}.sql has no match in queries/`)
  }
  return {
    dir,
    schema: await readFile(join(dir, 'schema.sql'), 'utf8'),
    seed: await readFile(join(dir, 'seed.sql'), 'utf8'),
    migrations: await sqlFiles(join(dir, 'migrations')),
    queries,
    earlier: new Map(earlier.map((q) => [q.name, q])),
    baseline: JSON.parse((await readOptional(join(dir, BASELINE))) ?? '{}') as Baseline,
  }
}

export async function sqlFiles(dir: string): Promise<MigrationFile[]> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const files = names.filter((n) => n.endsWith('.sql')).sort()
  return Promise.all(files.map(async (n) => ({ name: basename(n, '.sql'), sql: await readFile(join(dir, n), 'utf8') })))
}

async function readOptional(path: string): Promise<string | null> {
  return readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

export function parseQuery(file: MigrationFile): QueryFile {
  const header = readHeader(file.sql)
  const budget = Number(header.get('budget'))
  if (!Number.isInteger(budget) || budget <= 0) throw new Error(`queries/${file.name}.sql needs a "-- budget: <pages>" line`)
  return { name: file.name, title: header.get('title') ?? file.name, why: header.get('why') ?? '', sql: onlyStatement(file), params: parseParams(file), budget }
}

function parseParams(file: MigrationFile): unknown[] {
  const text = readHeader(file.sql).get('params') ?? '[]'
  try {
    const params: unknown = JSON.parse(text)
    if (Array.isArray(params)) return params
  } catch {}
  throw new Error(`${file.name}.sql: params must be a JSON array, got ${text}`)
}

function onlyStatement(file: MigrationFile): string {
  const statements = splitStatements(file.sql)
  if (statements.length !== 1) throw new Error(`${file.name}.sql must hold exactly one statement, found ${statements.length}`)
  // Drop the header so EXPLAIN can be put in front.
  return statements[0]!.replace(/^(\s*--.*\n)+/, '')
}

/** A scratch database with the schema and seed loaded and fresh statistics. */
export async function openSeeded(project: Project, url?: string): Promise<ScratchDb> {
  const db = await openScratch(url)
  try {
    // Parallel workers keep their own row counters, so a parallel index build would
    // look like it read only the leader's share of the table.
    await db.exec('set max_parallel_maintenance_workers = 0')
    await db.exec(project.schema)
    await db.exec(project.seed)
    await db.exec('vacuum analyze')
    return db
  } catch (error) {
    await db.close()
    throw error
  }
}

export async function runMigrations(db: ScratchDb, files: MigrationFile[], options = defaultOptions): Promise<MigrationReport[]> {
  const reports: MigrationReport[] = []
  for (const file of files) reports.push(await runMigration(db, file, options))
  await db.exec('vacuum analyze')
  return reports
}

export async function runInOrder(project: Project, files: MigrationFile[], url?: string): Promise<MigrationReport[]> {
  const db = await openSeeded(project, url)
  try {
    return await runMigrations(db, files)
  } finally {
    await db.close()
  }
}

/** Counterexamples are independent, so each one gets its own database. */
export async function runEachAlone(project: Project, files: MigrationFile[], url?: string): Promise<MigrationReport[]> {
  const reports: MigrationReport[] = []
  for (const file of files) {
    const db = await openSeeded(project, url)
    try {
      reports.push(await runMigration(db, file))
    } finally {
      await db.close()
    }
  }
  return reports
}

export interface Comparison {
  query: QueryFile
  earlierSql: string
  before: Measurement
  after: Measurement
}

export async function measureAll(db: ScratchDb, queries: Pick<QueryFile, 'name' | 'sql' | 'params'>[]): Promise<Map<string, Measurement>> {
  const results = new Map<string, Measurement>()
  for (const query of queries) results.set(query.name, await measure(db, query))
  return results
}

/** Indexes that enforce nothing and that no measured query reads. They only cost writes. */
export async function unusedIndexes(db: ScratchDb, measurements: Iterable<Measurement>): Promise<string[]> {
  const used = new Set([...measurements].flatMap((m) => m.indexes))
  const rows = await db.query<{ name: string }>(`
    select c.relname as name from pg_index i join pg_class c on c.oid = i.indexrelid join pg_namespace n on n.oid = c.relnamespace
     where not i.indisunique and not i.indisexclusion and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg_t%'
     order by 1`)
  return rows.map((r) => r.name).filter((name) => !used.has(name))
}

export async function saveBaseline(project: Project, measurements: Map<string, Measurement>): Promise<void> {
  const baseline: Baseline = {}
  for (const [name, m] of measurements) baseline[name] = { pages: m.pages, shape: m.shape }
  await writeFile(join(project.dir, BASELINE), `${JSON.stringify(baseline, null, 2)}\n`)
}

/** Measures every query before and after the migrations, and checks that a rewrite returns the same rows. */
export async function compare(db: ScratchDb, project: Project): Promise<{ comparisons: Comparison[]; migrations: MigrationReport[]; unused: string[] }> {
  const old = project.queries.map((q) => project.earlier.get(q.name) ?? q)
  const before = await measureAll(db, old)
  const migrations = await runMigrations(db, project.migrations)
  const after = await measureAll(db, project.queries)
  const comparisons = project.queries.map((query, i) => ({ query, earlierSql: old[i]!.sql, before: before.get(query.name)!, after: after.get(query.name)! }))
  for (const { query, before: b, after: a } of comparisons) {
    if (a.resultHash !== b.resultHash) throw new Error(`Query ${query.name} returns different rows after the change (${b.rows} rows before, ${a.rows} after)`)
  }
  return { comparisons, migrations, unused: await unusedIndexes(db, after.values()) }
}
