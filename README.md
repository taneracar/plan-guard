# plan-guard

A CI check for the two ways a database change usually hurts: a query that quietly starts reading the whole table, and a migration that locks a busy table while it works.

It builds a throwaway Postgres database from your schema and seed data, runs the new migrations, and measures your important queries. The build fails if a query touches more pages than its budget, or if a migration does long work while holding a lock that stops other traffic.

```
$ npm run check
PostgreSQL 19.0 (PGlite)
ok    003_meters_check
ok    004_meters_validate
...
ok    driver-by-email  3 pages (budget 10)
ok    last-position  1527 pages (budget 2500)

$ npm run unsafe
FAIL  validate_in_same_transaction
      error long-lock, statement 3: Blocks reads and writes on pings while it reads 300,000 rows of pings.
      The lock was taken by statement 2 and is held until commit.
```

![Report showing each query before and after the migrations](docs/report.png)

## Run it

Node 22.18 or later. No database needed: by default it uses [PGlite](https://pglite.dev), which is Postgres compiled to WebAssembly.

```bash
npm install
npm run check      # the example project: migrations and page budgets
npm run unsafe     # seven migrations it rejects, with the reason (exits 1)
npm run dev        # builds the HTML report and serves it on http://localhost:5214
```

Against a real server, set `DATABASE_URL`. plan-guard creates its own `plan_guard_*` database there and drops it afterwards. It never runs anything inside the database you named.

## The example: a fleet of cars sending GPS pings

`examples/fleet` has 300,000 pings, 20,000 drivers and 100,000 queued notifications. All of it is synthetic. Each query returns the same rows before and after; the report refuses to build if they differ.

| Query | Pages before | Pages after | What changed |
| --- | ---: | ---: | --- |
| Daily miles for one campaign | 2,804 | 24 | Covering index, so the table is never read |
| Page 101 of a feed | 2,804 | 23 | `OFFSET` replaced by "after the last row I saw" |
| Last position of every vehicle | 2,804 | 1,527 | `DISTINCT ON` replaced by one index lookup per vehicle; also no more 14 MB sort on disk |
| Sign-in by email, any case | 177 | 3 | Unique index on `lower(email)` |
| Next 50 unsent notifications | 1,035 | 151 | Partial index on unsent rows; 100 of the pages are the row locks |
| Totals for one local day | 2,804 | 225 | Filter on the day's two boundary instants instead of converting every row |

Those counts are from PGlite (Postgres 19). Postgres 18.7 gave the same numbers except the third query, which touched 1,611 pages.

## Design decisions

**Budgets are in pages, not milliseconds.** Time depends on how busy the CI machine is. The number of 8 kB pages a plan touches depends on the data and the plan. Cached and uncached pages count the same, because which is which depends on what ran earlier.

**Numbers fail the build; explanations do not.** plan-guard recognises patterns such as deep offsets, spilled sorts and scans that discard almost everything, but it only prints them to explain a failure. A sequential scan is often the right plan, so a rule against it would mostly teach people to ignore the tool.

**Locks are observed, not guessed from the SQL.** Each statement runs in a transaction, and plan-guard then asks Postgres which locks the session holds (`pg_locks`), how many rows it read or changed (`pg_stat_xact_user_tables`), and whether the table was rewritten (`pg_relation_filenode`). This handles cases that depend on more than the text:

- `ADD COLUMN ... DEFAULT 5` is instant, while `DEFAULT clock_timestamp()` rewrites the table.
- `SET NOT NULL` reads the whole table, unless a validated check already proves there are no nulls. The example uses that in three steps.
- `NOT VALID` followed by `VALIDATE` is the safe pattern, but in one transaction the first statement's lock is still held during the second.
- A `DO` block that builds its `ALTER TABLE` from strings.

**An exception needs a reason.** `-- plan-guard: allow long-lock because <reason>` lets a file through, and the reason is printed every time.

## What building it turned up

- On a real server, `CREATE INDEX` appeared to read 191,609 of 300,000 rows. Parallel workers keep their own counters. plan-guard now turns parallel builds off while it observes. PGlite has no parallel workers, so only the run against a server showed this.
- I added a BRIN index for the daily totals and the planner never used it: Postgres 18 can skip through the campaign index instead. I removed it, and plan-guard now lists indexes that no measured query uses.

## How it is tested

- 65 Vitest tests. Three need a second connection, so they run only against a server and are skipped on PGlite.
- The most important one checks the lock claims. For every unsafe migration, after every statement, a second connection tries to read and write each table. It must be blocked exactly where the report says.
- 10 Playwright runs (5 tests on desktop and phone sizes) cover the report, including accessibility checks in light and dark mode.
- I broke the code on purpose in 13 ways. The tests caught 12. The miss was a measured query's writes being kept instead of rolled back, which now has a test.
- CI runs the suite on PGlite (Node 22.18 and 24) and on a Postgres 18 service.

## Limits

- The result is only as good as the seed data. If your test table has 100 rows, no budget or lock check will tell you about production.
- Statements that cannot run in a transaction, such as `CREATE INDEX CONCURRENTLY`, are run and checked for an invalid index, but their locks are not observed. The output says so.
- Rows found through an index are not counted as migration work, only sequential reads and changed rows.
- It measures the plan for the exact parameters in the file. A prepared statement may switch to a generic plan that behaves differently.
- No concurrent load is simulated. It can say that a lock blocks writes, not for how long in production.
- The daily-totals query relies on skip scan, so its budget needs Postgres 18 or later.
- The statement splitter does not support SQL-standard function bodies (`BEGIN ATOMIC`).
- This is a portfolio project. It has not been used on a production database.
