import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { dreamPaths } from '../lib/paths.js'
import { createStore } from '../lib/storage.js'

function withStore(fn) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-dream-store-'))
  const store = createStore(dreamPaths(root))
  return Promise.resolve(fn(store, root)).finally(() => rmSync(root, { recursive: true, force: true }))
}

test('stats round-trip and update are atomic', async () => {
  await withStore(async (store, root) => {
    assert.equal(store.stats.read().sessionCount, 0)
    await store.stats.update((stats) => ({ ...stats, sessionCount: 2, totalTokens: 1234 }))
    const stats = store.stats.read()
    assert.equal(stats.sessionCount, 2)
    assert.equal(stats.totalTokens, 1234)
    assert.ok(existsSync(join(root, 'stats.json')))
  })
})

test('cursor round-trip is keyed by session id', async () => {
  await withStore(async (store) => {
    store.cursor.write('session-abc', { seq: 42, tokens: 900, file: 'x.md' })
    assert.deepEqual(store.cursor.read('session-abc'), {
      seq: 42,
      tokens: 900,
      file: 'x.md',
      at: store.cursor.read('session-abc').at,
    })
    assert.equal(store.cursor.read('missing'), null)
    assert.deepEqual(store.cursor.listIds(), ['session-abc'])
    store.cursor.remove('session-abc')
    assert.equal(store.cursor.read('session-abc'), null)
  })
})

test('suggestions: invalid rows are dropped on read, valid rows normalized', async () => {
  await withStore(async (store, root) => {
    writeFileSync(
      join(root, 'suggestions.json'),
      JSON.stringify([
        { id: 'sg-1', title: 'Rule', suggestion: 'Do X', status: 'pending', type: 'rule', priority: 'high' },
        { id: 'sg-2' },
        { nope: true },
      ]),
      'utf-8',
    )
    const entries = store.suggestions.read()
    assert.equal(entries.length, 1)
    assert.equal(entries[0].status, 'pending')
    assert.equal(entries[0].priority, 'high')
  })
})

test('profile merges biases with dedupe and cap', async () => {
  await withStore(async (store) => {
    store.profile.write({ portrait: 'p1', biases: ['a', 'b'], collisions: ['c'] })
    store.profile.write({ biases: ['b', 'c', 'd'] })
    const profile = store.profile.read()
    assert.equal(profile.portrait, 'p1')
    assert.deepEqual(profile.biases, ['a', 'b', 'c', 'd'])
    assert.deepEqual(profile.collisions, ['c'])
  })
})

test('broken JSON degrades to defaults instead of throwing', async () => {
  await withStore(async (store, root) => {
    writeFileSync(join(root, 'stats.json'), '{not json', 'utf-8')
    assert.equal(store.stats.read().sessionCount, 0)
    writeFileSync(join(root, 'suggestions.json'), '[]', 'utf-8')
    assert.deepEqual(store.suggestions.read(), [])
  })
})

test('summary files are written and listed', async () => {
  await withStore(async (store, root) => {
    store.summary.write('2026-01-01-0000-abcdef.md', '# hello')
    assert.deepEqual(store.summary.list(), ['2026-01-01-0000-abcdef.md'])
    assert.equal(store.summary.read('2026-01-01-0000-abcdef.md'), '# hello')
    assert.equal(readFileSync(join(root, 'sessions', '2026-01-01-0000-abcdef.md'), 'utf-8'), '# hello')
  })
})

test('landing snapshot trims and ignores empty text', async () => {
  await withStore(async (store) => {
    assert.equal(store.landing.read(), undefined)
    store.landing.write('  ')
    assert.equal(store.landing.read(), undefined)
    store.landing.write('  AGENTS.md content  ')
    assert.equal(store.landing.read(), 'AGENTS.md content')
  })
})
