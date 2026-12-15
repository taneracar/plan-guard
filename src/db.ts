import { randomBytes } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'

export type Row = Record<string, unknown>

/** A throwaway database with one session. Everything plan-guard runs, it runs in one of these. */
export interface ScratchDb {
  readonly engine: string
  query<T = Row>(sql: string, params?: unknown[]): Promise<T[]>
  exec(sql: string): Promise<void>
  close(): Promise<void>
  /** Connection string of the scratch database. Null for PGlite, which has a single session. */
  readonly url: string | null
}

/**
 * Without a URL: Postgres compiled to WebAssembly, in memory.
 * With a URL: a new `plan_guard_*` database on that server, dropped on close.
 * The database named in the URL is only used to issue CREATE/DROP DATABASE, so
 * pointing this at the wrong server cannot run a migration against real tables.
 */
export async function openScratch(url?: string): Promise<ScratchDb> {
  return url ? openServer(url) : openPglite()
}

async function openPglite(): Promise<ScratchDb> {
  const db = await PGlite.create()
  const engine = await serverVersion(async (sql) => (await db.query<{ v: string }>(sql)).rows)
  return {
    engine: `${engine} (PGlite)`,
    url: null,
    query: async <T>(sql: string, params?: unknown[]) => (await db.query<T>(sql, params)).rows,
    exec: async (sql) => void (await db.exec(sql)),
    close: () => db.close(),
  }
}

async function openServer(url: string): Promise<ScratchDb> {
  const name = `plan_guard_${randomBytes(6).toString('hex')}`
  await withClient(url, (admin) => admin.query(`create database ${name}`))
  const scratchUrl = new URL(url)
  scratchUrl.pathname = `/${name}`
  const drop = () => withClient(url, (admin) => admin.query(`drop database if exists ${name} with (force)`))
  const client = new pg.Client({ connectionString: scratchUrl.href })
  try {
    await client.connect()
    const engine = await serverVersion(async (sql) => (await client.query(sql)).rows)
    return {
      engine,
      url: scratchUrl.href,
      query: async <T>(sql: string, params?: unknown[]) => (await client.query(sql, params)).rows as T[],
      exec: async (sql) => void (await client.query(sql)),
      close: async () => {
        await client.end()
        await drop()
      },
    }
  } catch (error) {
    await client.end().catch(() => {})
    await drop()
    throw error
  }
}

async function withClient(url: string, run: (client: pg.Client) => Promise<unknown>): Promise<void> {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    await run(client)
  } finally {
    await client.end()
  }
}

async function serverVersion(query: (sql: string) => Promise<{ v: string }[]>): Promise<string> {
  const rows = await query(`select current_setting('server_version') as v`)
  return `PostgreSQL ${rows[0]!.v.split(' ')[0]}`
}

export function sqlState(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : undefined
}
