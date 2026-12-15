import type { MigrationReport, StatementReport } from './migrations.ts'
import { fmt } from './plan.ts'
import type { Comparison } from './project.ts'
import type { Measurement } from './queries.ts'

export interface ReportInput {
  engine: string
  comparisons: Comparison[]
  migrations: MigrationReport[]
  unsafe: MigrationReport[]
  unused: string[]
}

export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const e = escapeHtml

export function renderReport(input: ReportInput): string {
  const { engine, comparisons, migrations, unsafe, unused } = input
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>plan-guard report</title>
<style>${CSS}</style>
</head>
<body>
<main>
<header>
  <h1>plan-guard report</h1>
  <p>Measured on ${e(engine)} with synthetic data. A page is 8 kB of table or index that the query had to look at, cached or not. Times are from one run on one machine and are not part of any check.</p>
</header>

<section aria-labelledby="queries">
  <h2 id="queries">Queries before and after the migrations</h2>
  <p class="key"><span class="swatch before"></span> before <span class="swatch after"></span> after. Each pair is drawn to its own “before”, so compare bars within a query, not between queries.</p>
  ${comparisons.map(queryCard).join('\n')}
  ${unused.length ? `<p class="note">Not used by any measured query: ${unused.map((n) => `<code>${e(n)}</code>`).join(', ')}.</p>` : ''}
</section>

<section aria-labelledby="migrations">
  <h2 id="migrations">Migrations in this change</h2>
  <p>Each statement ran in a scratch database. The locks and row counts come from Postgres, not from reading the SQL.</p>
  ${migrations.map(migrationCard).join('\n')}
</section>

${
  unsafe.length
    ? `<section aria-labelledby="unsafe">
  <h2 id="unsafe">What the check rejects</h2>
  <p>Common ways to write similar changes. Each ran against its own copy of the starting schema.</p>
  ${unsafe.map(migrationCard).join('\n')}
</section>`
    : ''
}
</main>
</body>
</html>
`
}

function queryCard({ query, earlierSql, before, after }: Comparison): string {
  const max = Math.max(before.pages, after.pages, 1)
  const rewritten = earlierSql !== query.sql
  return `<article class="card">
  <h3>${e(query.title)}</h3>
  <dl class="bars">
    ${bar('Before', 'before', before, max)}
    ${bar('After', 'after', after, max)}
  </dl>
  <p>${e(query.why)}</p>
  <details>
    <summary>SQL and plans for ${e(query.title)}</summary>
    ${rewritten ? pre('SQL before', earlierSql) : ''}
    ${pre(rewritten ? 'SQL after' : 'SQL (unchanged)', query.sql)}
    ${pre('Plan before', before.plan)}
    ${before.findings.length ? `<ul>${before.findings.map((f) => `<li>${e(f.message)}</li>`).join('')}</ul>` : ''}
    ${pre('Plan after', after.plan)}
    <p class="note">Both versions returned the same ${fmt(after.rows)} ${after.rows === 1 ? 'row' : 'rows'}. Budget: ${fmt(query.budget)} pages.</p>
  </details>
</article>`
}

function bar(label: string, kind: 'before' | 'after', m: Measurement, max: number): string {
  const width = ((m.pages / max) * 100).toFixed(2)
  return `<div class="row" title="${label}: ${fmt(m.pages)} pages, ${m.ms.toFixed(2)} ms">
      <dt>${label}</dt>
      <dd><span class="track"><span class="bar ${kind}" style="width:${width}%"></span></span><span class="value"><b>${fmt(m.pages)}</b> pages</span> <span class="ms">${m.ms.toFixed(2)} ms</span></dd>
    </div>`
}

function migrationCard(m: MigrationReport): string {
  const errors = m.findings.filter((f) => f.severity === 'error').length
  return `<article class="card">
  <h3><code>${e(m.name)}</code> <span class="status ${errors ? 'bad' : 'good'}">${errors ? '✕ Rejected' : '✓ Passes'}</span></h3>
  <ol class="statements">
    ${m.statements.map((s, i) => statementRow(s, i)).join('\n')}
  </ol>
  ${m.findings.length ? `<ul class="findings">${m.findings.map((f) => `<li><b>${f.severity === 'error' ? 'Error' : f.severity === 'warning' ? 'Warning' : 'Allowed'}:</b> ${e(f.message)}</li>`).join('')}</ul>` : ''}
</article>`
}

function statementRow(s: StatementReport, index: number): string {
  const locks = s.locks.filter((l) => l.mode !== 'RowShareLock')
  const facts = s.observed
    ? [
        ...locks.map((l) => `${l.mode.replace(/Lock$/, '')} lock on ${l.table}, ${l.blocks ? `blocks ${l.blocks}` : 'blocks neither reads nor writes'}${l.since < index ? ` (held since statement ${l.since + 1})` : ''}`),
        ...s.work.map((w) => (w.rewritten ? `rewrites ${w.table}` : w.changed ? `changes ${fmt(w.changed)} rows of ${w.table}` : `reads ${fmt(w.scanned)} rows of ${w.table}`)),
      ]
    : ['Cannot run in a transaction, so its locks were not observed']
  return `<li><pre tabindex="0" aria-label="Statement ${index + 1} of the migration">${e(s.sql)}</pre>${facts.length ? `<ul class="facts">${facts.map((f) => `<li>${e(f)}</li>`).join('')}</ul>` : ''}</li>`
}

const pre = (title: string, text: string): string => `<h4>${e(title)}</h4><pre tabindex="0" aria-label="${e(title)}">${e(text)}</pre>`

const CSS = `
:root { color-scheme: light; --bg: #f6f6f5; --surface: #ffffff; --text: #191919; --muted: #5c5c5c; --line: #e2e2e0; --before: #a3a3a0; --after: #257de0; --good: #0b6b1c; --bad: #b3261e; --code: #f3f3f1; }
@media (prefers-color-scheme: dark) {
  :root { color-scheme: dark; --bg: #111111; --surface: #191919; --text: #efefef; --muted: #a6a6a6; --line: #303030; --before: #7a7a78; --after: #338ced; --good: #5fce73; --bad: #ff8a80; --code: #222222; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.55 system-ui, sans-serif; }
main { max-width: 860px; margin: 0 auto; padding: 40px 20px 80px; }
h1 { font-size: 1.75rem; margin: 0 0 8px; }
h2 { font-size: 1.3rem; margin: 48px 0 4px; }
h3 { font-size: 1.05rem; margin: 0 0 12px; display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: baseline; }
h4 { font-size: .85rem; margin: 16px 0 4px; color: var(--muted); }
p { margin: 0 0 12px; max-width: 70ch; }
header p, section > p, .note { color: var(--muted); }
code, pre { font: .84rem/1.5 ui-monospace, Menlo, monospace; }
.card { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 18px 20px; margin: 14px 0; }
.card > :last-child { margin-bottom: 0; }
.swatch { display: inline-block; width: 12px; height: 12px; border-radius: 3px; vertical-align: -1px; margin-left: 8px; }
.swatch:first-child { margin-left: 0; }
.before { background: var(--before); } .after { background: var(--after); }
.bars { margin: 0 0 14px; }
.row { display: grid; grid-template-columns: 56px 1fr; align-items: center; padding: 3px 0; }
.row dt { color: var(--muted); font-size: .9rem; }
.row dd { margin: 0; display: grid; grid-template-columns: 1fr 104px 82px; gap: 12px; align-items: center; font-size: .9rem; font-variant-numeric: tabular-nums; }
.track { display: block; }
.bar { display: block; height: 14px; min-width: 2px; border-radius: 0 4px 4px 0; }
.value, .ms { text-align: right; } .ms { color: var(--muted); }
pre { margin: 0; padding: 10px 12px; background: var(--code); border-radius: 6px; overflow-x: auto; }
summary { cursor: pointer; padding: 6px 0; }
details ul, .findings { padding-left: 20px; margin: 10px 0; }
.statements { margin: 0; padding-left: 22px; } .statements > li { margin: 0 0 12px; }
.facts { list-style: none; padding: 0; margin: 4px 0 0; color: var(--muted); font-size: .9rem; }
.status { font-size: .85rem; } .good { color: var(--good); } .bad { color: var(--bad); }
:focus-visible { outline: 2px solid var(--after); outline-offset: 2px; }
@media (max-width: 560px) {
  .row { grid-template-columns: 1fr; padding: 5px 0; }
  .row dd { grid-template-columns: 1fr auto; }
  .track { grid-column: 1 / -1; }
  .value { grid-column: 1; text-align: left; }
}
`
