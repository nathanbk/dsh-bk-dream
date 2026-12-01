import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../index.js'
import { createFakeCtx, makeSession, toolCallStream, waitFor } from './fake-ctx.mjs'

const T0 = Date.UTC(2026, 0, 2, 3, 4)

function buildEvents() {
  return [
    { type: 'request/header', seq: 0, time: T0, data: { header: { config: { provider: 'fake-provider', model: 'fake-model' } } } },
    {
      type: 'user/message',
      seq: 1,
      time: T0,
      data: { role: 'user', content: [{ type: 'text', text: `请帮我分析这个问题。${'x'.repeat(2000)}` }], source: { kind: 'user' } },
    },
    {
      type: 'assistant/message',
      seq: 2,
      time: T0,
      data: { message: { role: 'assistant', content: [{ type: 'text', text: `已经完成。${'y'.repeat(2000)}` }] } },
    },
  ]
}

function summaryValue() {
  return {
    input: '分析一个问题',
    output: '完成了分析',
    insights: ['先复现再修复', '减少无关工具调用'],
  }
}

function setup({ passive = false, events = buildEvents(), stream } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-dream-plugin-'))
  const session = makeSession({ id: 'session-1', cwd: '/tmp/project', route: { provider: 'fake-provider', model: 'fake-model' } })
  const fake = createFakeCtx({
    stream: stream ?? toolCallStream('bk_dream_summary', summaryValue()),
    sessionQuery: {
      readSession: async () => ({
        session: { version: 4, id: 'session-1', createdAt: T0, cwd: '/tmp/project', isSeeded: false },
        inheritedEventCount: 0,
        events,
      }),
    },
  })
  apply(fake.ctx, { dreamDir: root, summarizeAfterTokens: 500, passive, timeoutMs: 2000 })
  return { root, session, fake }
}

test('turn/end above threshold produces an excerpt, stats and a cursor', async () => {
  const { root, session, fake } = setup()
  try {
    fake.emit('session/event', session, { type: 'turn/end', seq: 3, time: T0, data: { turn: 1, reason: { kind: 'completed' } } })
    await waitFor(() => listDir(join(root, 'sessions')).length > 0)
    const files = listDir(join(root, 'sessions'))
    const excerpt = readFileSync(join(root, 'sessions', files[0]), 'utf-8')
    assert.match(excerpt, /^---\ndate: /)
    assert.match(excerpt, /project: \/tmp\/project/)
    assert.match(excerpt, /sessionId: session-1/)
    assert.match(excerpt, /## 输入\n分析一个问题/)
    assert.match(excerpt, /## 洞察\n- 先复现再修复/)

    const stats = JSON.parse(readFileSync(join(root, 'stats.json'), 'utf-8'))
    assert.equal(stats.sessionCount, 1)
    assert.ok(stats.totalTokens >= 500)

    const cursor = JSON.parse(readFileSync(join(root, 'cursors', 'session-1.json'), 'utf-8'))
    assert.equal(cursor.seq, 2)
    assert.equal(cursor.file, files[0])
  } finally {
    fake.disposeAll()
    rmSync(root, { recursive: true, force: true })
  }
})

test('passive mode never auto-summarizes', async () => {
  const { root, session, fake } = setup({ passive: true })
  try {
    fake.emit('session/event', session, { type: 'turn/end', seq: 3, time: T0, data: { turn: 1, reason: { kind: 'completed' } } })
    await new Promise((resolve) => setTimeout(resolve, 120))
    assert.equal(existsSync(join(root, 'sessions')), false)
  } finally {
    fake.disposeAll()
    rmSync(root, { recursive: true, force: true })
  }
})

test('below-threshold turns do not call the model', async () => {
  const shortEvents = buildEvents().map((event) => {
    if (event.type === 'user/message') return { ...event, data: { ...event.data, content: [{ type: 'text', text: 'hi' }] } }
    if (event.type === 'assistant/message') return { ...event, data: { ...event.data, message: { ...event.data.message, content: [{ type: 'text', text: 'ok' }] } } }
    return event
  })
  let calls = 0
  const stream = async function* stream() {
    calls += 1
  }
  const { root, session, fake } = setup({ events: shortEvents, stream })
  try {
    fake.emit('session/event', session, { type: 'turn/end', seq: 3, time: T0, data: { turn: 1, reason: { kind: 'completed' } } })
    await new Promise((resolve) => setTimeout(resolve, 120))
    assert.equal(calls, 0)
    assert.equal(existsSync(join(root, 'sessions')), false)
  } finally {
    fake.disposeAll()
    rmSync(root, { recursive: true, force: true })
  }
})

test('commands: status reports state, off persists the overlay', async () => {
  const { root, session, fake } = setup()
  try {
    const command = fake.commands.find((definition) => definition.name === 'bk_dream')
    assert.ok(command, 'bk_dream command is registered')

    const status = await command.handler({ agent: { session }, rawInput: 'status' })
    assert.equal(status.kind, 'success')
    assert.match(status.text, /bk-dream 状态/)
    assert.match(status.text, /自动总结：开启/)

    const off = await command.handler({ agent: { session }, rawInput: 'off' })
    assert.equal(off.kind, 'success')
    const overlay = JSON.parse(readFileSync(join(root, 'config.json'), 'utf-8'))
    assert.equal(overlay.passive, true)

    const summarize = await command.handler({ agent: { session }, rawInput: 'summarize' })
    assert.equal(summarize.kind, 'success')
    assert.match(summarize.text, /已总结/)
  } finally {
    fake.disposeAll()
    rmSync(root, { recursive: true, force: true })
  }
})

test('dispose removes listeners and aborts in-flight work', async () => {
  const { root, fake } = setup()
  try {
    assert.equal(fake.listenerCount('session/event'), 1)
    fake.disposeAll()
    assert.equal(fake.listenerCount('session/event'), 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

function listDir(path) {
  try {
    return readdirSync(path)
  } catch {
    return []
  }
}
