import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { aggregateData } from '../lib/analyze/aggregate.js'
import { collectFacets, facetFromSummary, loadSummaryIndex, parseSummaryText, validateFacet } from '../lib/analyze/facets.js'
import { dreamPaths } from '../lib/paths.js'
import { createStore } from '../lib/storage.js'

function meta(over = {}) {
  return {
    sessionId: 's',
    project: '/proj',
    startTime: '2026-08-01T10:00:00.000Z',
    durationMinutes: 30,
    userMessages: 5,
    firstPrompt: 'hi',
    userMessageSamples: [],
    toolCounts: {},
    toolErrors: 0,
    toolErrorCategories: {},
    filesModified: [],
    gitCommits: 0,
    inputTokens: 0,
    outputTokens: 0,
    ...over,
  }
}

test('aggregateData totals tools, projects, hours and tokens', () => {
  const data = aggregateData(
    [
      meta({ sessionId: 'a', project: '/p1', durationMinutes: 60, inputTokens: 1000, outputTokens: 200, toolCounts: { read: 3 } }),
      meta({ sessionId: 'b', project: '/p1', durationMinutes: 30, inputTokens: 500, outputTokens: 100, toolCounts: { read: 1, edit: 2 } }),
    ],
    [],
  )
  assert.equal(data.totalSessions, 2)
  assert.equal(data.totalHours, 1.5)
  assert.equal(data.totalInputTokens, 1500)
  assert.deepEqual(data.topTools, [
    { tool: 'read', count: 4 },
    { tool: 'edit', count: 2 },
  ])
  assert.deepEqual(data.topProjects, [{ project: '/p1', count: 2 }])
  assert.deepEqual(data.dateRange, { start: '2026-08-01', end: '2026-08-01' })
})

test('aggregateData detects repeated file edits across sessions (Set or array input)', () => {
  const data = aggregateData(
    [
      meta({ sessionId: 'a', filesModified: ['src/a.ts'] }),
      meta({ sessionId: 'b', modifiedFiles: new Set(['src/a.ts']) }),
      meta({ sessionId: 'c', filesModified: ['src/a.ts', 'src/b.ts'] }),
    ],
    [],
  )
  assert.deepEqual(data.friction.repeatedFileEdits, [{ file: 'src/a.ts', count: 3 }])
  assert.equal(data.friction.shortSessions, 0)
})

test('aggregateData aggregates error categories, nested errors and short sessions', () => {
  const data = aggregateData(
    [
      meta({ sessionId: 'a', durationMinutes: 5, toolErrors: 2, toolErrorCategories: { 'Edit Failed': 2 } }),
      meta({ sessionId: 'b', durationMinutes: 30, errors: { total: 1, categories: { 'Command Failed': 1 } } }),
      meta({ sessionId: 'c', durationMinutes: 9 }),
    ],
    [],
  )
  assert.equal(data.friction.totalToolErrors, 3)
  assert.deepEqual(data.friction.toolErrorCategories, { 'Edit Failed': 2, 'Command Failed': 1 })
  assert.equal(data.friction.shortSessions, 2)
})

test('aggregateData collects the first prompts of the analyzed window', () => {
  const data = aggregateData(
    [meta({ sessionId: 'a', firstPrompt: '修复登录 bug' }), meta({ sessionId: 'b', firstPrompt: '把导出改成异步' }), meta({ sessionId: 'c', firstPrompt: '' })],
    [],
  )
  assert.deepEqual(data.firstPrompts, ['修复登录 bug', '把导出改成异步'])
  assert.equal(data.facets.length, 0)
})

const EXCERPT = [
  '---',
  'date: 2026-02-03T10:00:00.000Z',
  'project: /proj',
  'sourceTokens: 42',
  'sessionId: sess-1',
  '---',
  '',
  '## 输入',
  '修复登录问题',
  '',
  '## 输出',
  '登录已修复并补了回归测试',
  '',
  '## 洞察',
  '- 先复现再修复',
  '- 减少无关工具调用',
  '',
].join('\n')

function withStore(fn) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-dream-facets-'))
  const store = createStore(dreamPaths(root))
  return Promise.resolve(fn(store, root)).finally(() => rmSync(root, { recursive: true, force: true }))
}

test('loadSummaryIndex indexes excerpts by sessionId and facetFromSummary extracts the three sections', async () => {
  await withStore(async (store) => {
    store.summary.write('2026-02-03-1000-aaaaaa.md', EXCERPT)
    store.summary.write('2026-02-03-1100-bbbbbb.md', 'no frontmatter here')
    const index = loadSummaryIndex(store)
    assert.equal(index.size, 1)
    const digest = index.get('sess-1')
    assert.equal(digest.project, '/proj')
    assert.equal(digest.date, '2026-02-03T10:00:00.000Z')

    const facet = facetFromSummary(digest)
    assert.equal(facet.sessionId, 'sess-1')
    assert.equal(facet.goal, '修复登录问题')
    assert.equal(facet.outcome, '登录已修复并补了回归测试')
    assert.match(facet.friction, /先复现再修复/)
    assert.match(facet.friction, /减少无关工具调用/)
  })
})

test('parseSummaryText rejects files without frontmatter or body', () => {
  assert.equal(parseSummaryText('no frontmatter here'), undefined)
  assert.equal(parseSummaryText('---\ndate: x\n---\n'), undefined)
  assert.equal(parseSummaryText(undefined), undefined)
})

test('validateFacet clamps goal/outcome/friction and rejects an empty goal', () => {
  const facet = validateFacet({ goal: `  ${'g'.repeat(500)}  `, outcome: 'o'.repeat(500), friction: 'f'.repeat(900) }, 'sess-9')
  assert.equal(facet.sessionId, 'sess-9')
  assert.ok(facet.goal.length <= 300)
  assert.ok(facet.outcome.length <= 300)
  assert.ok(facet.friction.length <= 400)
  assert.throws(() => validateFacet({ goal: '   ' }, 'sess-9'), /empty goal/)
  assert.throws(() => validateFacet(null, 'sess-9'), /expected an object/)
})

test('collectFacets reuses excerpts with zero LLM calls when no route is available', async () => {
  await withStore(async (store) => {
    store.summary.write('2026-02-03-1000-aaaaaa.md', EXCERPT)
    const runtime = { store, logger: { warn() {} }, config: { timeoutMs: 1000 } }
    const metas = [
      { sessionId: 'sess-1', project: '/proj', firstPrompt: '修复登录' },
      { sessionId: 'sess-2', project: '/proj', firstPrompt: '还有别的' },
    ]
    const result = await collectFacets(runtime, metas, { route: null, maxFacets: 20 })
    assert.equal(result.facets.length, 1)
    assert.equal(result.fromSummaries, 1)
    assert.equal(result.fromLlm, 0)
    assert.equal(result.failed, 0)
  })
})
