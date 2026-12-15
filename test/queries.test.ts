import { afterAll, beforeAll, expect, it } from 'vitest'
import { openScratch, type ScratchDb } from '../src/db.ts'
import { measure } from '../src/queries.ts'

let db: ScratchDb
beforeAll(async () => {
  db = await openScratch(process.env['DATABASE_URL'])
  await db.exec('create table jobs (id int primary key, done boolean not null default false); insert into jobs (id) select generate_series(1, 10)')
})
afterAll(() => db.close())

it('undoes what a measured query writes, so measuring one query cannot change the next', async () => {
  const m = await measure(db, { name: 'finish', sql: 'update jobs set done = true where id <= $1 returning id', params: [3] })
  expect(m.rows).toBe(3)
  expect(await db.query('select count(*)::int as n from jobs where done')).toEqual([{ n: 0 }])
})

it('names the query that failed and stays usable', async () => {
  await expect(measure(db, { name: 'typo', sql: 'select nope from jobs', params: [] })).rejects.toThrow(/^Query typo: .*nope/)
  expect(await db.query('select 1 as ok')).toEqual([{ ok: 1 }])
})
