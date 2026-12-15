import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { readHeader, splitStatements, stripLeadingComments } from '../src/sql.ts'

describe('splitStatements', () => {
  it.each([
    ['plain', 'select 1; select 2', ['select 1', 'select 2']],
    ['quoted semicolon', `select 'a;b'; select 2`, [`select 'a;b'`, 'select 2']],
    ['doubled quote', `select 'it''s;'; select 2`, [`select 'it''s;'`, 'select 2']],
    ['escape string', `select E'\\';'; select 2`, [`select E'\\';'`, 'select 2']],
    ['backslash in a normal string', `select '\\'; select 2`, [`select '\\'`, 'select 2']],
    ['identifier ending in e before a string', `select date'\\'; select 2`, [`select date'\\'`, 'select 2']],
    ['quoted identifier', 'select "a;b"; select 2', ['select "a;b"', 'select 2']],
    ['dollar body', 'do $$ begin; end $$; select 2', ['do $$ begin; end $$', 'select 2']],
    ['tagged dollar body', 'do $x$ a; $$ b; $x$; select 2', ['do $x$ a; $$ b; $x$', 'select 2']],
    ['positional parameters', 'select $1; select $2', ['select $1', 'select $2']],
    ['line comment', 'select 1 -- a;b\n; select 2', ['select 1 -- a;b', 'select 2']],
    ['nested block comment', 'select /* a; /* b; */ c; */ 1; select 2', ['select /* a; /* b; */ c; */ 1', 'select 2']],
    ['comment only', '-- nothing here;\n/* or here; */;', []],
  ])('%s', (_name, source, expected) => {
    expect(splitStatements(source)).toEqual(expected)
  })

  it('rejects unterminated strings', () => {
    expect(() => splitStatements(`select 'oops; select 2`)).toThrow('Unterminated')
    expect(() => splitStatements('do $$ begin; end')).toThrow('Unterminated')
  })

  it('returns the same statements that were joined, whatever the literals contain', () => {
    const text = fc.string({ maxLength: 12 })
    const statement = fc.oneof(
      text.map((t) => `select '${t.replaceAll("'", "''")}'`),
      text.map((t) => `select "${t.replaceAll('"', '""')}"`),
      text.map((t) => `do $q$ ${t.replaceAll('$', '')} $q$`),
      text.map((t) => `select 1 /* ${t.replaceAll(/[*/]/g, '')} */ + 1`),
    )
    fc.assert(
      fc.property(fc.array(statement, { maxLength: 6 }), (statements) => {
        expect(splitStatements(statements.join(';\n'))).toEqual(statements)
      }),
    )
  })
})

it('strips leading comments of both kinds', () => {
  expect(stripLeadingComments('-- a\n/* b */ -- c\nselect 1 -- d')).toBe('select 1 -- d')
})

it('reads the header only up to the first line of SQL', () => {
  const header = readHeader('-- title: A: b\n-- budget: 10\nselect 1\n-- budget: 99')
  expect([...header]).toEqual([['title', 'A: b'], ['budget', '10']])
})
