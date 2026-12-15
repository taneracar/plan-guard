import { createHash } from 'node:crypto'
import type { ScratchDb } from './db.ts'
import { explainCost, type Finding } from './findings.ts'
import { pagesTouched, planShape, planText, walk, type Explained } from './plan.ts'

export interface QueryFile {
  name: string
  title: string
  why: string
  sql: string
  params: unknown[]
  /** Most pages the query may touch. */
  budget: number
}

export interface Measurement {
  pages: number
  ms: number
  rows: number
  resultHash: string
  shape: string
  plan: string
  findings: Finding[]
  /** Indexes the plan read. */
  indexes: string[]
}

export async function measure(db: ScratchDb, query: Pick<QueryFile, 'name' | 'sql' | 'params'>): Promise<Measurement> {
  await db.exec('begin')
  try {
    // JIT and parallel workers add noise and depend on the machine.
    await db.exec('set local jit = off; set local max_parallel_workers_per_gather = 0; set local timezone = \'UTC\'')
    const rows = await db.query(query.sql, query.params)
    const explain = async () => {
      const [row] = await db.query<{ 'QUERY PLAN': Explained[] }>(`explain (analyze, buffers, format json) ${query.sql}`, query.params)
      return row!['QUERY PLAN'][0]!
    }
    await explain()
    const explained = await explain()
    return {
      pages: pagesTouched(explained.Plan),
      ms: explained['Execution Time'],
      rows: rows.length,
      resultHash: createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 16),
      shape: planShape(explained.Plan),
      plan: planText(explained.Plan),
      findings: explainCost(explained.Plan),
      indexes: walk(explained.Plan).flatMap(({ node }) => node['Index Name'] ?? []),
    }
  } catch (error) {
    throw new Error(`Query ${query.name}: ${error instanceof Error ? error.message : error}`, { cause: error })
  } finally {
    // Queries may write or take row locks. Nothing they do survives.
    await db.exec('rollback')
  }
}

export type Baseline = Record<string, { pages: number; shape: string }>

export interface QueryVerdict {
  name: string
  failures: string[]
  notes: string[]
}

/** Allowed growth over the baseline. Statistics are sampled, so counts may move a little between runs. */
export const allowedPages = (baselinePages: number): number => Math.ceil(baselinePages * 1.5) + 10

export function judge(query: Pick<QueryFile, 'name' | 'budget'>, now: Measurement, baseline: Baseline): QueryVerdict {
  const failures: string[] = []
  const notes: string[] = []
  if (now.pages > query.budget) failures.push(`touched ${now.pages} pages, over its budget of ${query.budget}`)
  const before = baseline[query.name]
  if (!before) failures.push('has no baseline; run `plan-guard record` and commit the file')
  else {
    if (now.pages > allowedPages(before.pages)) {
      failures.push(`touched ${now.pages} pages, baseline is ${before.pages} (limit ${allowedPages(before.pages)})`)
    }
    if (now.shape !== before.shape) notes.push(`plan changed\n  was ${before.shape}\n  now ${now.shape}`)
  }
  if (now.rows === 0) failures.push('returned no rows, so its cost says nothing; check the params against the seed')
  return { name: query.name, failures, notes }
}
