import assert from 'node:assert/strict'
import { test } from 'node:test'
import { categorizeToolError, parseSessionMeta } from '../lib/analyze/parser.js'
import { groupSessionRecords, isAnalyzable, selectSessionRecords } from '../lib/analyze/scanner.js'

const T0 = Date.UTC(2026, 1, 3, 10, 0, 0)

function ev(type, seq, time, data) {
  return { type, seq, time, data }
}

/** Hand-written DSH event fixture; synthetic content only. */
function buildEvents() {
  return [
    ev('turn/start', 0, T0, { turn: 1 }),
    ev('user/message', 1, T0, { role: 'user', content: [{ type: 'text', text: '帮我修复登录 bug' }], source: { kind: 'user' } }),
    ev('assistant/message', 2, T0 + 30000, {
      message: { role: 'assistant', content: [{ type: 'text', text: '好的' }] },
      usage: { inputTokens: 1000, outputTokens: 500 },
    }),
    ev('tool/call', 3, T0 + 31000, { callId: 'c1', name: 'read', arguments: JSON.stringify({ file_path: 'src/login.js' }) }),
    ev('tool/call', 4, T0 + 32000, { callId: 'c2', name: 'edit', arguments: JSON.stringify({ file_path: 'src/login.js', old_string: 'a', new_string: 'b' }) }),
    ev('tool/call', 5, T0 + 33000, { callId: 'c3', name: 'bash', arguments: JSON.stringify({ command: 'npm test' }) }),
    ev('tool/call', 6, T0 + 34000, { callId: 'c4', name: 'bash', arguments: JSON.stringify({ command: 'git commit -m fix' }) }),
    ev('tool/result', 7, T0 + 40000, {
      message: { role: 'tool', toolCallId: 'c3', isError: true, content: [{ type: 'text', text: 'exit code 1: tests failed' }] },
    }),
    ev('tool/result', 8, T0 + 42000, {
      message: { role: 'tool', toolCallId: 'c4', isError: false, content: [{ type: 'text', text: 'done' }] },
    }),
    ev('tool/result', 9, T0 + 60000, {
      message: { role: 'tool', toolCallId: 'c2', isError: true, content: [{ type: 'text', text: 'String to replace not found in file' }] },
    }),
    ev('user/message', 10, T0 + 120000, { role: 'user', content: [{ type: 'text', text: '还是不行' }], source: { kind: 'user' } }),
    ev('user/message', 11, T0 + 125000, {
      role: 'user',
      content: [{ type: 'text', text: '注入的上下文，不是人类输入' }],
      source: { kind: 'system-prompt' },
    }),
  ]
}

const HEADER = { version: 4, id: 'sess-1', createdAt: T0, cwd: '/proj', isSeeded: false }

test('parseSessionMeta maps DSH events to the pi-compatible SessionMeta shape', () => {
  const meta = parseSessionMeta({ sessionId: 'sess-1', header: HEADER, events: buildEvents(), inheritedEventCount: 0 })

  assert.equal(meta.sessionId, 'sess-1')
  assert.equal(meta.project, '/proj')
  assert.equal(meta.startTime, new Date(T0).toISOString())
  assert.equal(meta.durationMs, 125000)
  assert.equal(meta.durationMinutes, 2)

  // Synthetic user-role context is not human input.
  assert.equal(meta.userMessages, 2)
  assert.equal(meta.userMessageCount, 2)
  assert.equal(meta.firstPrompt, '帮我修复登录 bug')
  assert.deepEqual(meta.userMessageSamples, ['帮我修复登录 bug', '还是不行'])

  assert.deepEqual(meta.toolCounts, { read: 1, edit: 1, bash: 2 })
  assert.equal(meta.toolErrors, 2)
  assert.deepEqual(meta.toolErrorCategories, { 'Command Failed': 1, 'Edit Failed': 1 })
  assert.deepEqual(meta.errors, { total: 2, categories: { 'Command Failed': 1, 'Edit Failed': 1 } })

  // Only edit/write-style tools land in the file set, not `read`.
  assert.ok(meta.modifiedFiles instanceof Set)
  assert.deepEqual([...meta.modifiedFiles], ['src/login.js'])
  assert.deepEqual(meta.filesModified, ['src/login.js'])
  assert.equal(meta.gitCommits, 1)

  assert.equal(meta.inputTokens, 1000)
  assert.equal(meta.outputTokens, 500)
  assert.deepEqual(meta.tokens, { input: 1000, output: 500, total: 1500 })
})

test('parseSessionMeta tolerates malformed events and empty logs', () => {
  const empty = parseSessionMeta({ sessionId: 'sess-empty', header: HEADER, events: [] })
  assert.equal(empty.userMessages, 0)
  assert.equal(empty.toolErrors, 0)
  assert.equal(empty.modifiedFiles.size, 0)
  assert.equal(isAnalyzable(empty), false)

  const messy = parseSessionMeta({
    sessionId: 'sess-messy',
    header: HEADER,
    events: [null, 'nope', { type: 'user/message' }, { type: 'tool/result', data: null }, { type: 'assistant/message', data: 1 }],
  })
  assert.equal(messy.userMessages, 0)
  assert.equal(messy.toolErrors, 0)
})

test('parseSessionMeta falls back to message.usage and sessionId arguments', () => {
  const events = [
    ev('assistant/message', 0, T0, { message: { role: 'assistant', usage: { input: 7, output: 3 } } }),
    ev('user/message', 1, T0 + 61000, { role: 'user', content: [{ type: 'text', text: '再来一次' }] }),
  ]
  const meta = parseSessionMeta({ sessionId: 'fallback-id', header: { createdAt: T0 }, events })
  assert.equal(meta.sessionId, 'fallback-id')
  assert.equal(meta.project, '')
  assert.equal(meta.inputTokens, 7)
  assert.equal(meta.outputTokens, 3)
  assert.equal(meta.durationMinutes, 1)
  assert.equal(meta.userMessages, 1)
  assert.equal(isAnalyzable(meta), false)
})

test('categorizeToolError is order sensitive (pi rules)', () => {
  assert.equal(categorizeToolError('Process failed with exit code 128'), 'Command Failed')
  assert.equal(categorizeToolError('exit code 1 ... rejected by policy'), 'Command Failed')
  assert.equal(categorizeToolError("user rejected: doesn't want this"), 'User Rejected')
  assert.equal(categorizeToolError("doesn't want; string to replace not found"), 'User Rejected')
  assert.equal(categorizeToolError('string to replace not found'), 'Edit Failed')
  assert.equal(categorizeToolError('no changes were made'), 'Edit Failed')
  assert.equal(categorizeToolError('file was modified since read'), 'File Changed')
  assert.equal(categorizeToolError('file exceeds maximum size'), 'File Too Large')
  assert.equal(categorizeToolError('file not found: a.js'), 'File Not Found')
  assert.equal(categorizeToolError('file does not exist'), 'File Not Found')
  assert.equal(categorizeToolError('something unexpected'), 'Other')
  assert.equal(categorizeToolError(undefined), 'Other')
})

test('isAnalyzable keeps the pi threshold (>=1min and >=2 user messages)', () => {
  assert.equal(isAnalyzable({ durationMinutes: 0, userMessages: 5 }), false)
  assert.equal(isAnalyzable({ durationMinutes: 10, userMessages: 1 }), false)
  assert.equal(isAnalyzable({ durationMinutes: 5, userMessages: 2 }), true)
  assert.equal(isAnalyzable({ durationMinutes: 1, userMessages: 2 }), true)
  // pi-compatible field name also accepted
  assert.equal(isAnalyzable({ durationMinutes: 5, userMessageCount: 2 }), true)
  assert.equal(isAnalyzable(null), false)
})

function record(id, createdAt, extra = {}) {
  return { header: { version: 4, id, createdAt, cwd: '/proj', isSeeded: false }, live: false, persisted: true, ...extra }
}

test('selectSessionRecords filters subagents/empty shells, sorts newest-first and slices', () => {
  const records = [
    record('old', T0 - 5000),
    record('sub-origin', T0, { header: { version: 4, id: 'sub-origin', createdAt: T0, cwd: '/proj', isSeeded: false, origin: 'subagent' } }),
    record('sub-depth', T0, { header: { version: 4, id: 'sub-depth', createdAt: T0, cwd: '/proj', isSeeded: false, delegationDepth: 1 } }),
    record('newest', T0 + 5000),
    { header: { version: 4, id: 'shell', createdAt: T0 }, live: false, persisted: false },
    { header: null },
  ]
  const selected = selectSessionRecords(records, 2)
  assert.deepEqual(
    selected.sessions.map((item) => item.header.id),
    ['newest', 'old'],
  )
  assert.equal(selected.total, 2)
  assert.equal(selected.discovered, 6)
  assert.equal(selected.subagents, 2)
  assert.equal(selected.skippedEmpty, 2)
})

test('groupSessionRecords counts sessions per cwd', () => {
  const groups = groupSessionRecords([
    record('a', T0, { header: { version: 4, id: 'a', createdAt: T0, cwd: '/p1', isSeeded: false } }),
    record('b', T0, { header: { version: 4, id: 'b', createdAt: T0, cwd: '/p1', isSeeded: false } }),
    { header: { version: 4, id: 'd', createdAt: T0 }, live: true, persisted: true },
  ])
  assert.deepEqual(groups, [
    { cwd: '/p1', count: 2 },
    { cwd: '（未知目录）', count: 1 },
  ])
})
