import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  activeEntries,
  appendSuggestions,
  applyRejection,
  applyReviews,
  buildLedgerHistory,
  findSuggestion,
  planRejection,
  suggestionsToReview,
  summarizeLedger,
  terminalEntries,
} from '../lib/ledger.js'
import { defaultSuggestionEntry } from '../lib/storage.js'

const NOW = '2026-03-05T10:00:00.000Z'

function entry(over = {}) {
  return defaultSuggestionEntry({
    id: 'sg-aaaaaa',
    type: 'rule',
    title: '提交前跑测试',
    suggestion: '在 AGENTS.md 里加一条：提交前必须跑测试。',
    evidence: '多个会话中 test 失败后才发现问题',
    priority: 'high',
    target: 'AGENTS.md',
    firstSeen: NOW,
    status: 'pending',
    ...over,
  })
}

test('appendSuggestions adds unique pending entries and skips unusable ones', () => {
  const ledger = appendSuggestions(
    [entry({ id: 'sg-existing', title: '旧建议', status: 'resolved' })],
    [
      { type: 'workflow', title: '先写复现再改代码', suggestion: '把复现步骤写进任务开头', evidence: '短会话多', priority: 'medium', target: '无' },
      { type: 'rule', title: `  ${'t'.repeat(300)}  `, suggestion: 's'.repeat(900), evidence: 'e', priority: 'low', target: 'AGENTS.md' },
      { title: '', suggestion: 'no title' },
      null,
    ],
    NOW,
  )
  assert.equal(ledger.length, 3)
  const fresh = ledger.slice(1)
  assert.equal(fresh[0].status, 'pending')
  assert.equal(fresh[0].firstSeen, NOW)
  assert.equal(fresh[0].id.startsWith('sg-'), true)
  assert.notEqual(fresh[0].id, fresh[1].id)
  assert.ok(fresh[1].title.length <= 80)
  assert.ok(fresh[1].suggestion.length <= 400)
})

test('findSuggestion matches id prefix or title keyword and never matches terminal entries', () => {
  const ledger = [
    entry({ id: 'sg-alpha', title: '提交前跑测试' }),
    entry({ id: 'sg-beta', title: '用 pnpm 而不是 npm' }),
    entry({ id: 'sg-gamma', title: '提交前跑测试', status: 'rejected' }),
    entry({ id: 'sg-delta', title: '提交前跑测试', status: 'resolved' }),
  ]
  assert.deepEqual(
    findSuggestion(ledger, 'SG-ALP').map((item) => item.id),
    ['sg-alpha'],
  )
  assert.deepEqual(
    findSuggestion(ledger, 'pnpm').map((item) => item.id),
    ['sg-beta'],
  )
  assert.deepEqual(
    findSuggestion(ledger, '提交前').map((item) => item.id),
    ['sg-alpha'],
  )
  assert.deepEqual(findSuggestion(ledger, ''), [])
  assert.deepEqual(findSuggestion(ledger, 'gamma'), [])
  assert.deepEqual(activeEntries(ledger).map((item) => item.id), ['sg-alpha', 'sg-beta'])
  assert.deepEqual(terminalEntries(ledger).map((item) => item.id), ['sg-gamma', 'sg-delta'])
})

test('planRejection distinguishes list / none / multiple / ok', () => {
  const ledger = [
    entry({ id: 'sg-one', title: '提交前跑测试' }),
    entry({ id: 'sg-two', title: '提交前跑构建' }),
    entry({ id: 'sg-three', title: '已决', status: 'resolved' }),
  ]
  assert.equal(planRejection(ledger, '').outcome, 'list')
  assert.equal(planRejection(ledger, '').hits.length, 2)
  assert.equal(planRejection([], '').outcome, 'list')
  assert.equal(planRejection([], '').hits.length, 0)
  assert.equal(planRejection(ledger, 'nope').outcome, 'none')
  assert.equal(planRejection(ledger, '提交前').outcome, 'multiple')
  assert.equal(planRejection(ledger, 'sg-two').outcome, 'ok')
  assert.equal(planRejection(ledger, 'sg-two').entry.id, 'sg-two')
  assert.equal(planRejection(ledger, 'sg-three').outcome, 'none')
})

test('applyReviews resolves on success and default-vetoes persisted/stale', () => {
  const ledger = [
    entry({ id: 'sg-a', status: 'pending' }),
    entry({ id: 'sg-b', status: 'pending' }),
    entry({ id: 'sg-c', status: 'pending' }),
    entry({ id: 'sg-d', status: 'resolved', note: '早前已生效' }),
  ]
  const { ledger: next, reviewed } = applyReviews(
    ledger,
    [
      { id: 'sg-a', status: 'resolved', note: '用户已落实：AGENTS.md 新增该规则' },
      { id: 'sg-b', status: 'persisted', note: '同类工具错误仍有 3 次' },
      { id: 'sg-c', status: 'stale', note: '相关场景未再出现' },
      { id: 'sg-missing', status: 'resolved', note: 'ignored' },
    ],
    NOW,
  )
  assert.equal(reviewed.length, 3)
  const byId = new Map(next.map((item) => [item.id, item]))
  assert.equal(byId.get('sg-a').status, 'resolved')
  assert.equal(byId.get('sg-a').note, '用户已落实：AGENTS.md 新增该规则')
  assert.equal(byId.get('sg-a').lastChecked, NOW)
  assert.equal(byId.get('sg-b').status, 'rejected')
  assert.match(byId.get('sg-b').note, /一个周期未生效，默认否决/)
  assert.match(byId.get('sg-b').note, /回顾判定：persisted/)
  assert.match(byId.get('sg-b').note, /同类工具错误仍有 3 次/)
  assert.equal(byId.get('sg-c').status, 'rejected')
  assert.match(byId.get('sg-c').note, /回顾判定：stale/)
  assert.equal(byId.get('sg-d').status, 'resolved')
  assert.equal(byId.get('sg-d').note, '早前已生效')
  assert.equal(byId.get('sg-d').lastChecked, undefined)
  assert.equal(byId.size, 4)
  // Terminal entries are never reviewed again.
  assert.deepEqual(suggestionsToReview(next), [])
})

test('applyReviews ignores invalid reviews and leaves unmatched entries untouched', () => {
  const ledger = [entry({ id: 'sg-a' }), entry({ id: 'sg-b', status: 'persisted' })]
  const { ledger: next, reviewed } = applyReviews(
    ledger,
    [
      { id: 'sg-a', status: 'bogus', note: 'x' },
      { id: 'sg-b', status: 'persisted', note: '仍在' },
      null,
    ],
    NOW,
  )
  assert.equal(reviewed.length, 1)
  const byId = new Map(next.map((item) => [item.id, item]))
  assert.equal(byId.get('sg-a').status, 'pending')
  assert.equal(byId.get('sg-b').status, 'rejected')
})

test('applyRejection closes one entry without touching the others', () => {
  const ledger = [entry({ id: 'sg-a' }), entry({ id: 'sg-b' })]
  const next = applyRejection(ledger, 'sg-a', { note: '用户否决：不需要', now: NOW })
  assert.equal(next[0].status, 'rejected')
  assert.equal(next[0].note, '用户否决：不需要')
  assert.equal(next[0].lastChecked, NOW)
  assert.equal(next[1].status, 'pending')
  const defaulted = applyRejection(ledger, 'sg-b', { now: NOW })
  assert.equal(defaulted[1].note, '用户否决')
  assert.equal(defaulted[0].status, 'pending')
})

test('buildLedgerHistory layers active entries in full and keeps only the last 20 terminal titles', () => {
  const terminal = Array.from({ length: 25 }, (_, index) =>
    entry({
      id: `sg-t${index.toString().padStart(2, '0')}`,
      title: `终态建议 ${index}`,
      status: index % 2 === 0 ? 'rejected' : 'resolved',
      suggestion: 'THIS TERMINAL SUGGESTION BODY MUST NOT BE INJECTED',
    }),
  )
  const active = [entry({ id: 'sg-live', title: '活跃建议', suggestion: '活跃建议的完整正文在这里' })]
  const history = buildLedgerHistory([...terminal, ...active])
  assert.match(history, /ACTIVE \(still in progress\):/)
  assert.match(history, /活跃建议的完整正文/)
  assert.match(history, /RESOLVED\/REJECTED/)
  assert.match(history, /终态建议 24/)
  assert.doesNotMatch(history, /终态建议 0\n/) // oldest five titles dropped
  assert.doesNotMatch(history, /THIS TERMINAL SUGGESTION BODY MUST NOT BE INJECTED/)
  assert.equal(buildLedgerHistory([]), '')
})

test('summarizeLedger counts each status', () => {
  const counts = summarizeLedger([
    entry({ id: 'sg-1', status: 'pending' }),
    entry({ id: 'sg-2', status: 'resolved' }),
    entry({ id: 'sg-3', status: 'rejected' }),
    entry({ id: 'sg-4', status: 'persisted' }),
    entry({ id: 'sg-5', status: 'stale' }),
  ])
  assert.deepEqual(counts, { pending: 1, resolved: 1, rejected: 1, persisted: 1, stale: 1, total: 5 })
})
