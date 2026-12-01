import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildToolNameMap,
  describeEvent,
  estimateEventTokens,
  estimateEventsTokens,
  estimateTextTokens,
  formatTimestamp,
  serializeBacklog,
  truncateText,
} from '../lib/serialize.js'

const T0 = Date.UTC(2026, 0, 2, 3, 4)

function userEvent(seq, text, sourceKind = 'user') {
  return { type: 'user/message', seq, time: T0, data: { role: 'user', content: [{ type: 'text', text }], source: { kind: sourceKind } } }
}

function assistantEvent(seq, blocks) {
  return {
    type: 'assistant/message',
    seq,
    time: T0,
    data: { message: { role: 'assistant', content: blocks }, usage: { inputTokens: 10, outputTokens: 5 } },
  }
}

function toolCallEvent(seq, callId, name, args) {
  return { type: 'tool/call', seq, time: T0, data: { callId, name, arguments: args } }
}

function toolResultEvent(seq, callId, text, isError = false) {
  return {
    type: 'tool/result',
    seq,
    time: T0,
    data: { message: { role: 'tool', content: [{ type: 'text', text }], isError, toolCallId: callId } },
  }
}

test('token estimate is chars/4 rounded up and truncation is visible', () => {
  assert.equal(estimateTextTokens(''), 0)
  assert.equal(estimateTextTokens('abcd'), 1)
  assert.equal(estimateTextTokens('abcde'), 2)
  assert.equal(truncateText('abcdef', 3), 'abc … [truncated 3 chars]')
  assert.equal(truncateText('ab', 3), 'ab')
})

test('formatTimestamp is local and stable', () => {
  assert.match(formatTimestamp(T0), /^2026-01-02 \d{2}:\d{2}$/)
  assert.equal(formatTimestamp('nope'), '????-??-?? ??:??')
})

test('injected user context is skipped, human input is rendered', () => {
  assert.equal(describeEvent(userEvent(1, 'hello', 'file-change')), null)
  const line = describeEvent(userEvent(2, 'hello'))
  assert.equal(line.seq, 2)
  assert.match(line.text, /\[User @ /)
  assert.match(line.text, /hello/)
})

test('assistant lines keep tool calls with truncated arguments and hide reasoning', () => {
  const longArgs = 'x'.repeat(1000)
  const line = describeEvent(
    assistantEvent(3, [
      { type: 'text', text: 'done' },
      { type: 'reasoning', text: 'secret chain of thought' },
      { type: 'tool-call', id: 'c1', name: 'write', arguments: longArgs },
    ]),
    { toolArgsChars: 10 },
  )
  assert.match(line.text, /Assistant/)
  assert.match(line.text, /done/)
  assert.match(line.text, /\[reasoning omitted\]/)
  assert.match(line.text, /\[write\(xxxxxxxxxx … \[truncated 990 chars\]\)\]/)
})

test('tool results are truncated and error-tagged with the call name', () => {
  const events = [toolCallEvent(1, 'c1', 'bash', '{"command":"ls"}'), toolResultEvent(2, 'c1', 'y'.repeat(100), true)]
  const names = buildToolNameMap(events)
  const line = describeEvent(events[1], { toolNames: names, toolResultChars: 10 })
  assert.match(line.text, /Tool result for bash \[ERROR\]/)
  assert.match(line.text, /truncated 90 chars/)
})

test('serializeBacklog respects sinceSeq, token budget and reports coversUpToSeq', () => {
  const events = [
    userEvent(1, 'old message should be skipped'),
    assistantEvent(2, [{ type: 'text', text: 'a'.repeat(400) }]),
    assistantEvent(3, [{ type: 'text', text: 'b'.repeat(400) }]),
    assistantEvent(4, [{ type: 'text', text: 'c'.repeat(400) }]),
  ]
  const backlog = serializeBacklog(events, 1, { maxTokens: 150 })
  assert.equal(backlog.lines.length, 1)
  assert.equal(backlog.lines[0].seq, 2)
  assert.equal(backlog.coversUpToSeq, 2)
  assert.equal(backlog.tokens, 100)

  const everything = serializeBacklog(events, 1, { maxTokens: 10000 })
  assert.equal(everything.coversUpToSeq, 4)
  assert.equal(everything.lines.length, 3)
  assert.ok(everything.text.includes('seq 4'))
})

test('serializeBacklog always keeps at least one line even over budget', () => {
  const events = [assistantEvent(1, [{ type: 'text', text: 'z'.repeat(4000) }])]
  const backlog = serializeBacklog(events, 0, { maxTokens: 1 })
  assert.equal(backlog.lines.length, 1)
  assert.equal(backlog.coversUpToSeq, 1)
})

test('estimateEventsTokens counts full content after the cursor only', () => {
  const events = [userEvent(1, 'a'.repeat(400)), assistantEvent(2, [{ type: 'text', text: 'b'.repeat(400) }])]
  assert.equal(estimateEventsTokens(events, 0), 200)
  assert.equal(estimateEventsTokens(events, 1), 100)
  assert.equal(estimateEventsTokens(events, 2), 0)
  assert.equal(estimateEventTokens({ type: 'turn/end', seq: 3, time: T0, data: {} }), 0)
})
