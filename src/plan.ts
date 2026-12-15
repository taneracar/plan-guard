/** The parts of EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) that plan-guard reads. */
export interface PlanNode {
  'Node Type': string
  'Relation Name'?: string
  'Index Name'?: string
  'Join Type'?: string
  'Plan Rows': number
  /** Per loop, not total. */
  'Actual Rows': number
  'Actual Loops': number
  'Rows Removed by Filter'?: number
  'Heap Fetches'?: number
  'Sort Space Type'?: string
  'Sort Space Used'?: number
  'Hash Batches'?: number
  'Shared Hit Blocks'?: number
  'Shared Read Blocks'?: number
  'Temp Written Blocks'?: number
  Filter?: string
  'Index Cond'?: string
  Plans?: PlanNode[]
}

export interface Explained {
  Plan: PlanNode
  'Execution Time': number
}

/**
 * 8 kB pages the execution touched, cached or not. This is the gated number:
 * it depends on the data and the plan, not on how busy the CI machine is.
 * A parent node's count already includes its children, so the root is the total.
 */
export function pagesTouched(plan: PlanNode): number {
  return (plan['Shared Hit Blocks'] ?? 0) + (plan['Shared Read Blocks'] ?? 0)
}

export interface Visit {
  node: PlanNode
  depth: number
  underLimit: boolean
}

export function walk(plan: PlanNode): Visit[] {
  const visits: Visit[] = []
  const visit = (node: PlanNode, depth: number, underLimit: boolean) => {
    visits.push({ node, depth, underLimit })
    const limited = underLimit || node['Node Type'] === 'Limit'
    for (const child of node.Plans ?? []) visit(child, depth + 1, limited)
  }
  visit(plan, 0, false)
  return visits
}

export function nodeLabel(node: PlanNode): string {
  const target = node['Index Name'] ?? node['Relation Name']
  return target ? `${node['Node Type']} on ${target}` : node['Node Type']
}

/** The plan as one line of nested nodes, without numbers, so a diff shows only real plan changes. */
export function planShape(node: PlanNode): string {
  const children = (node.Plans ?? []).map(planShape)
  if (children.length === 0) return nodeLabel(node)
  return `${nodeLabel(node)} > ${children.length === 1 ? children[0] : `(${children.join(', ')})`}`
}

export function planText(plan: PlanNode): string {
  return walk(plan)
    .map(({ node, depth }) => {
      const removed = node['Rows Removed by Filter'] ?? 0
      const facts = [
        `rows ${fmt(node['Actual Rows'] * node['Actual Loops'])}`,
        `estimated ${fmt(node['Plan Rows'] * node['Actual Loops'])}`,
        `pages ${fmt(pagesTouched(node))}`,
        ...(node['Actual Loops'] > 1 ? [`loops ${fmt(node['Actual Loops'])}`] : []),
        ...(removed > 0 ? [`discarded ${fmt(removed * node['Actual Loops'])}`] : []),
      ]
      return `${'  '.repeat(depth)}${nodeLabel(node)}  (${facts.join(', ')})`
    })
    .join('\n')
}

export const fmt = (n: number): string => Math.round(n).toLocaleString('en-US')
