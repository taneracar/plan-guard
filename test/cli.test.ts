import { execFile } from 'node:child_process'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { escapeHtml } from '../src/report.ts'

const CLI = resolve('src/cli.ts')
let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plan-guard-'))
  await cp('test/fixture', dir, { recursive: true })
})
afterEach(() => rm(dir, { recursive: true }))

const run = (...args: string[]) =>
  new Promise<{ code: number; out: string }>((done) => {
    execFile(process.execPath, [CLI, ...args], (error, stdout, stderr) => done({ code: error ? Number(error.code) : 0, out: stdout + stderr }))
  })

describe('cli', () => {
  it('fails without a baseline, then passes once recorded', async () => {
    const first = await run('check', dir)
    expect(first).toMatchObject({ code: 1, out: expect.stringContaining('no baseline') })
    expect((await run('record', dir)).code).toBe(0)
    expect(await run('check', dir)).toMatchObject({ code: 0, out: expect.stringContaining('ok    by-owner') })
  })

  it('fails and explains itself when an index goes missing', async () => {
    await run('record', dir)
    await writeFile(join(dir, 'migrations/001_index.sql'), 'select 1;')
    const { code, out } = await run('check', dir)
    expect(code).toBe(1)
    expect(out).toMatch(/FAIL {2}by-owner[\s\S]*over its budget[\s\S]*baseline is[\s\S]*now Sort > Seq Scan on items[\s\S]*wasted-scan/)
  })

  it('points out an index nothing uses', async () => {
    await writeFile(join(dir, 'migrations/002_extra.sql'), '-- plan-guard: no-transaction\ncreate index concurrently items_note on items (note);')
    expect((await run('record', dir)).out).toContain('index items_note is not used')
  })

  it('does not write a baseline on top of an unsafe migration', async () => {
    await writeFile(join(dir, 'migrations/002_unsafe.sql'), 'create index items_note on items (note);')
    expect((await run('record', dir)).code).toBe(1)
    await expect(readFile(join(dir, 'plan-guard.json'))).rejects.toThrow()
  })

  it('refuses to report a rewrite that returns different rows', async () => {
    await cp(join(dir, 'queries'), join(dir, 'before'), { recursive: true })
    await writeFile(join(dir, 'before/by-owner.sql'), '-- params: [8]\nselect id from items where owner = $1 order by id')
    const { code, out } = await run('report', dir, '--out', join(dir, 'r.html'))
    expect(code).toBe(2)
    expect(out).toContain('returns different rows')
  })

  it('exits 2 on bad usage and bad input', async () => {
    expect((await run('check')).code).toBe(2)
    expect((await run('frobnicate', dir)).code).toBe(2)
    await writeFile(join(dir, 'queries/by-owner.sql'), 'select 1')
    expect(await run('check', dir)).toMatchObject({ code: 2, out: expect.stringContaining('budget') })
  })
})

it('escapes SQL for the report', () => {
  expect(escapeHtml(`a < b && '"'`)).toBe('a &lt; b &amp;&amp; &#39;&quot;&#39;')
})
