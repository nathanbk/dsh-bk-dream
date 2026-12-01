import assert from 'node:assert/strict'
import { test } from 'node:test'
import { anySignal, extractJsonObject, runStructured } from '../lib/llm.js'
import { textStream, toolCallStream } from './fake-ctx.mjs'

function makeRuntime(stream) {
  const stats = { llmCalls: 0, llmFailures: 0, providerInputTokens: 0, providerOutputTokens: 0 }
  return {
    stats,
    runtime: {
      ctx: { llm: { stream } },
      config: { timeoutMs: 2000, maxOutputTokens: 64 },
      logger: { warn() {} },
      store: {
        stats: {
          async update(mutator) {
            const next = mutator({ ...stats })
            Object.assign(stats, next)
            return next
          },
        },
      },
    },
  }
}

const tool = {
  name: 'emit',
  description: 'emit result',
  parameters: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } },
  validate(value) {
    if (typeof value?.ok !== 'boolean') throw new Error('bad shape')
    return value
  },
}

test('extractJsonObject finds the first balanced object', () => {
  assert.deepEqual(extractJsonObject('noise {"a":1} tail'), { a: 1 })
  assert.deepEqual(extractJsonObject('```json\n{"a":{"b":2}}\n```'), { a: { b: 2 } })
  assert.deepEqual(extractJsonObject('{"a": "brace } in string"}'), { a: 'brace } in string' })
  assert.equal(extractJsonObject('naked text'), undefined)
  assert.equal(extractJsonObject('{"a":'), undefined)
})

test('runStructured prefers tool-call arguments', async () => {
  const { runtime, stats } = makeRuntime(toolCallStream('emit', { ok: true }))
  const result = await runStructured(runtime, {
    provider: 'p',
    model: 'm',
    system: 's',
    prompt: 'p',
    tool,
  })
  assert.deepEqual(result.value, { ok: true })
  assert.equal(result.via, 'tool')
  assert.equal(stats.llmCalls, 1)
  assert.equal(stats.providerInputTokens, 100)
})

test('runStructured falls back to text JSON', async () => {
  const { runtime } = makeRuntime(textStream('here you go: {"ok": true}'))
  const result = await runStructured(runtime, { provider: 'p', model: 'm', system: 's', prompt: 'p', tool })
  assert.deepEqual(result.value, { ok: true })
  assert.equal(result.via, 'text')
})

test('runStructured retries once, then rejects and records a failure', async () => {
  let calls = 0
  const stream = async function* alwaysText() {
    calls += 1
    yield { type: 'text-delta', index: 0, text: 'not json' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const { runtime, stats } = makeRuntime(stream)
  await assert.rejects(
    runStructured(runtime, { provider: 'p', model: 'm', system: 's', prompt: 'p', tool }),
    /no usable emit arguments/,
  )
  assert.equal(calls, 2)
  assert.equal(stats.llmFailures, 1)
})

test('anySignal aborts when any input aborts', () => {
  const a = new AbortController()
  const b = new AbortController()
  const combined = anySignal([a.signal, b.signal])
  assert.equal(combined.aborted, false)
  a.abort(new Error('stop'))
  assert.equal(combined.aborted, true)
})

test('runStructured throws when the surrounding signal is aborted', async () => {
  const controller = new AbortController()
  controller.abort(new Error('cancelled'))
  const { runtime } = makeRuntime(async function* () {})
  await assert.rejects(
    runStructured(runtime, { provider: 'p', model: 'm', system: 's', prompt: 'p', tool, signal: controller.signal }),
    /cancelled/,
  )
})
