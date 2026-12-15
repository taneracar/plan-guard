import { fmt, nodeLabel, walk, type PlanNode } from './plan.ts'

export type FindingRule =
  | 'wasted-scan'
  | 'deep-offset'
  | 'collapsed-groups'
  | 'disk-spill'
  | 'bad-estimate'
  | 'heap-fetches'
  | 'repeated-seq-scan'

export interface Finding {
  rule: FindingRule
  message: string
}

/** Below this many rows none of these patterns matter, and small tables are supposed to be scanned. */
const MIN_ROWS = 1000

/**
 * Explains why a plan is expensive. Findings never fail a check by themselves:
 * the page budget does that. A sequential scan is often the right plan.
 */
export function explainCost(plan: PlanNode): Finding[] {
  const findings: Finding[] = []
  for (const { node, underLimit } of walk(plan)) {
    const loops = node['Actual Loops']
    const kept = node['Actual Rows'] * loops
    const removed = (node['Rows Removed by Filter'] ?? 0) * loops
    const type = node['Node Type']
    const label = nodeLabel(node)

    if (type.includes('Scan') && removed >= MIN_ROWS && kept < (kept + removed) * 0.05) {
      findings.push({
        rule: 'wasted-scan',
        message: `${label} read ${fmt(kept + removed)} rows to keep ${fmt(kept)}. An index that matches the filter would skip the rest.`,
      })
    }
    if (type === 'Seq Scan' && loops >= 100) {
      findings.push({ rule: 'repeated-seq-scan', message: `${label} ran ${fmt(loops)} times, once per outer row.` })
    }

    const child = node.Plans?.[0]
    if (child) {
      const fed = child['Actual Rows'] * child['Actual Loops']
      if (type === 'Limit' && fed >= MIN_ROWS && fed > kept * 10) {
        findings.push({
          rule: 'deep-offset',
          message: `Limit produced ${fmt(fed)} rows to return ${fmt(kept)}. OFFSET reads every skipped row; page by the last seen key instead.`,
        })
      }
      if (type === 'Unique' && fed >= MIN_ROWS && fed > kept * 10) {
        findings.push({
          rule: 'collapsed-groups',
          message: `Unique read ${fmt(fed)} rows to keep ${fmt(kept)}. Fetching the first row of each group through an index avoids reading the groups.`,
        })
      }
    }

    if (node['Sort Space Type'] === 'Disk') {
      findings.push({ rule: 'disk-spill', message: `${label} did not fit in work_mem and wrote ${fmt(node['Sort Space Used'] ?? 0)} kB to disk.` })
    }
    if ((node['Hash Batches'] ?? 1) > 1) {
      findings.push({ rule: 'disk-spill', message: `${label} split into ${node['Hash Batches']} batches because it did not fit in memory.` })
    }
    if ((node['Heap Fetches'] ?? 0) >= MIN_ROWS) {
      findings.push({ rule: 'heap-fetches', message: `${label} still visited the table ${fmt(node['Heap Fetches']!)} times. The table needs a VACUUM.` })
    }

    // A node under a Limit is stopped early, so reading fewer rows than estimated is expected there.
    const actual = Math.max(node['Actual Rows'], 1)
    const estimate = Math.max(node['Plan Rows'], 1)
    const off = Math.max(actual / estimate, estimate / actual)
    const stoppedEarly = underLimit && actual < estimate
    // Group counts over an expression are nearly always a guess; only scans and joins steer the plan.
    const steers = type.includes('Scan') || node['Join Type'] !== undefined
    if (steers && loops > 0 && off >= 10 && Math.max(actual, estimate) >= MIN_ROWS && !stoppedEarly) {
      findings.push({ rule: 'bad-estimate', message: `${label}: the planner expected ${fmt(estimate)} rows and got ${fmt(node['Actual Rows'])}.` })
    }
  }
  return findings
}
