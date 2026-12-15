import { describe, expect, it } from 'vitest'
import { explainCost } from '../src/findings.ts'
import { planShape, type PlanNode } from '../src/plan.ts'
import { allowedPages, judge, type Measurement } from '../src/queries.ts'

const node = (type: string, rows: number, extra: Partial<PlanNode> = {}): PlanNode => ({
  'Node Type': type,
  'Plan Rows': rows,
  'Actual Rows': rows,
  'Actual Loops': 1,
  ...extra,
})
const rules = (plan: PlanNode) => explainCost(plan).map((f) => f.rule)

describe('explainCost', () => {
  it('flags a scan that throws nearly everything away', () => {
    expect(rules(node('Seq Scan', 10, { 'Rows Removed by Filter': 50_000 }))).toEqual(['wasted-scan'])
  })
  it('accepts a scan that keeps a fair share, and any scan of a small table', () => {
    expect(rules(node('Seq Scan', 20_000, { 'Rows Removed by Filter': 50_000 }))).toEqual([])
    expect(rules(node('Seq Scan', 1, { 'Rows Removed by Filter': 900 }))).toEqual([])
  })
  it('multiplies per-loop numbers by the loop count', () => {
    expect(rules(node('Index Scan', 0, { 'Rows Removed by Filter': 20, 'Actual Loops': 100 }))).toEqual(['wasted-scan'])
  })
  it('flags deep offsets but not an ordinary limit', () => {
    expect(rules(node('Limit', 50, { Plans: [node('Sort', 5050)] }))).toEqual(['deep-offset'])
    expect(rules(node('Limit', 50, { Plans: [node('Sort', 50)] }))).toEqual([])
  })
  it('flags sorts and hashes that spill', () => {
    expect(rules(node('Sort', 10, { 'Sort Space Type': 'Disk' }))).toEqual(['disk-spill'])
    expect(rules(node('Hash', 10, { 'Hash Batches': 4 }))).toEqual(['disk-spill'])
    expect(rules(node('Hash', 10, { 'Hash Batches': 1 }))).toEqual([])
  })
  it('flags bad estimates, except for a scan that a Limit stopped early', () => {
    const scan = node('Index Scan', 50, { 'Plan Rows': 100_000 })
    expect(rules(scan)).toEqual(['bad-estimate'])
    expect(rules(node('Limit', 50, { Plans: [scan] }))).toEqual([])
  })
})

it('describes a plan without numbers', () => {
  const plan = node('Nested Loop', 3, { Plans: [node('Seq Scan', 3, { 'Relation Name': 'a' }), node('Index Scan', 1, { 'Relation Name': 'b', 'Index Name': 'b_idx' })] })
  expect(planShape(plan)).toBe('Nested Loop > (Seq Scan on a, Index Scan on b_idx)')
})

describe('judge', () => {
  const now = (pages: number, over: Partial<Measurement> = {}): Measurement => ({ pages, ms: 1, rows: 5, resultHash: 'x', shape: 'A', plan: '', findings: [], indexes: [], ...over })
  const query = { name: 'q', budget: 1000 }

  it('passes at the limit and fails one page above it', () => {
    const limit = allowedPages(100)
    expect(judge(query, now(limit), { q: { pages: 100, shape: 'A' } }).failures).toEqual([])
    expect(judge(query, now(limit + 1), { q: { pages: 100, shape: 'A' } }).failures).toHaveLength(1)
  })
  it('enforces the budget even when the baseline already exceeds it', () => {
    expect(judge(query, now(1001), { q: { pages: 1001, shape: 'A' } }).failures).toEqual(['touched 1001 pages, over its budget of 1000'])
  })
  it('only notes a changed plan', () => {
    const verdict = judge(query, now(100), { q: { pages: 100, shape: 'B' } })
    expect(verdict.failures).toEqual([])
    expect(verdict.notes).toHaveLength(1)
  })
  it('fails without a baseline, and when the query matched nothing', () => {
    expect(judge(query, now(5), {}).failures[0]).toContain('no baseline')
    expect(judge(query, now(5, { rows: 0 }), { q: { pages: 5, shape: 'A' } }).failures[0]).toContain('no rows')
  })
})
