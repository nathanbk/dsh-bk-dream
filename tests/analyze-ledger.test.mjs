import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { applyRejection, applyReviews, suggestionsToReview } from '../lib/ledger.js'
import { dreamPaths } from '../lib/paths.js'
import { createStore, defaultSuggestionEntry, isTerminalStatus } from '../lib/storage.js'

const NOW = '2026-04-06T08:00:00.000Z'

function withStore(fn) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-dream-ledger-'))
  const store = createStore(dreamPaths(root))
  return Promise.resolve(fn(store, root)).finally(() => rmSync(root, { recursive: true, force: true }))
}

function seed(over = {}) {
  return defaultSuggestionEntry({
    id: 'sg-store-1',
    title: '提交前跑测试',
    suggestion: '加一条规则',
    status: 'pending',
    ...over,
  })
}

test('ledger state survives the storage round-trip and default veto persists', async () => {
  await withStore(async (store, root) => {
    store.suggestions.write([seed(), seed({ id: 'sg-store-2', title: '另一个建议' })])
    const loaded = store.suggestions.read()
    assert.equal(loaded.length, 2)

    const { ledger } = applyReviews(
      loaded,
      [
        { id: 'sg-store-1', status: 'resolved', note: '用户已落实' },
        { id: 'sg-store-2', status: 'persisted', note: '同类错误仍有 2 次' },
      ],
      NOW,
    )
    store.suggestions.write(ledger)

    const raw = JSON.parse(readFileSync(join(root, 'suggestions.json'), 'utf-8'))
    assert.equal(raw[0].status, 'resolved')
    assert.equal(raw[1].status, 'rejected')
    assert.match(raw[1].note, /默认否决/)
    assert.match(raw[1].note, /persisted/)
    assert.ok(isTerminalStatus(raw[1].status))

    // A reloaded ledger never queues terminal entries for review again.
    assert.deepEqual(suggestionsToReview(store.suggestions.read()), [])
  })
})

test('explicit rejection through store.update marks the entry terminal', async () => {
  await withStore(async (store) => {
    store.suggestions.write([seed(), seed({ id: 'sg-store-2', title: '另一个建议' })])
    const entry = store.suggestions.read()[0]
    await store.suggestions.update((entries) => applyRejection(entries, entry.id, { note: '用户否决：不需要', now: NOW }))
    const reloaded = store.suggestions.read()
    const rejected = reloaded.find((item) => item.id === entry.id)
    assert.equal(rejected.status, 'rejected')
    assert.equal(rejected.note, '用户否决：不需要')
    assert.equal(rejected.lastChecked, NOW)
    assert.deepEqual(
      suggestionsToReview(reloaded).map((item) => item.id),
      ['sg-store-2'],
    )
  })
})
