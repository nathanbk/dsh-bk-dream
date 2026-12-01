/**
 * The summarizer: turn finished conversation into durable dream excerpts.
 *
 * Flow: `session/event` → `turn/end` (cheap in-memory token estimate) → async
 * detached read of the session log → backlog slice → one background LLM call →
 * atomic excerpt + stats + cursor. The turn boundary never awaits this work.
 * @module dsh-bk-dream/summarize
 */
import { anySignal, runStructured } from './llm.js'
import { estimateEventTokens, estimateEventsTokens, serializeBacklog } from './serialize.js'
import {
  initialCoveredSeq,
  isSubagentHeader,
  readSessionSnapshot,
  resolveRoute,
} from './session-source.js'

const SUMMARY_TOOL = Object.freeze({
  name: 'bk_dream_summary',
  description:
    'Write the extracted input/output pair and the insights for one conversation chunk. Call exactly once.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['input', 'output', 'insights'],
    properties: {
      input: { type: 'string', minLength: 1, description: 'What the user actually wanted, one sentence.' },
      output: { type: 'string', minLength: 1, description: 'What was achieved, described in words. No code.' },
      insights: {
        type: 'array',
        minItems: 1,
        maxItems: 6,
        description: '2-5 sharp observations: decisions and rationale, recurring patterns, risks, reusable takeaways.',
        items: { type: 'string', minLength: 1 },
      },
    },
  },
})

const SYSTEM_PROMPT = `You are the insight analyst for bk-dream, a background memory extension for the DeepSeek Harness coding agent.

Given one conversation chunk, extract the essential input/output pair and generate insights. Do NOT summarize the conversation blow-by-blow, and do NOT include code details.

Rules:
- INPUT: what the user actually wanted — the core request, in the conversation's language.
- OUTPUT: what was achieved — the final state or result, described in words. No code snippets, no file contents.
- INSIGHTS: 2-5 sharp observations, one sentence each, under 60 characters each. Prefer:
  - decisions made and their rationale
  - patterns or recurring themes in the work
  - unresolved questions, risks, or blockers
  - reusable takeaways or suggestions
- Write in the same language as the conversation (Chinese conversation -> Chinese).
- Never invent facts that are not present in the conversation.
- Return the result ONLY by calling the bk_dream_summary function with a valid JSON argument object.`

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

/** Validate and normalise the model's structured summary. */
export function validateSummary(value) {
  if (!isRecord(value)) throw new Error('summary: expected an object')
  const input = asString(value.input)
  const output = asString(value.output)
  if (input.length === 0) throw new Error('summary: empty input')
  if (output.length === 0) throw new Error('summary: empty output')
  const insights = (Array.isArray(value.insights) ? value.insights : [])
    .map((item) => asString(item))
    .filter((item) => item.length > 0)
    .slice(0, 6)
  if (insights.length === 0) throw new Error('summary: empty insights')
  return { input, output, insights }
}

/** Render the pi-compatible excerpt body. */
export function renderSummaryMarkdown(record) {
  return [
    '## 输入',
    record.input.trim(),
    '',
    '## 输出',
    record.output.trim(),
    '',
    '## 洞察',
    ...record.insights.map((line) => `- ${line.trim()}`),
    '',
  ].join('\n')
}

function pad2(value) {
  return String(value).padStart(2, '0')
}

/** `YYYY-MM-DD-HHmm-xxxxxx.md` — same convention as the pi extension. */
export function summaryFileName(date) {
  const suffix = Math.random().toString(16).slice(2, 8)
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}-${suffix}.md`
}

/** Full excerpt file content (frontmatter + rendered body). */
export function renderSummaryFile({ date, project, sourceTokens, sessionId, summarizer, record }) {
  const lines = [
    '---',
    `date: ${date.toISOString()}`,
    `project: ${project ?? ''}`,
    `sourceTokens: ${sourceTokens}`,
  ]
  if (sessionId) lines.push(`sessionId: ${sessionId}`)
  if (summarizer) lines.push(`summarizer: ${summarizer}`)
  lines.push('---', '', renderSummaryMarkdown(record).trim(), '')
  return lines.join('\n')
}

function buildUserPrompt({ conversation, project, time }) {
  return `Current local time: ${time}
Project directory: ${project ?? 'unknown'}

Extract the input/output pair and generate insights from the following conversation by calling bk_dream_summary exactly once, then reply with a short plain-text confirmation.

CONVERSATION:
${conversation}`
}

/**
 * Run one summary pass for a session.
 *
 * @param {object} runtime
 * @param {{ sessionId: string, force?: boolean, session?: any, signal?: AbortSignal }} options
 * @returns {Promise<{kind:'ok'|'skipped', reason?: string, fileName?: string, rawTokens?: number, backlogTokens?: number, coveredSeq?: number, route?: {provider:string,model:string}}>}
 */
export async function summarizeSession(runtime, options) {
  const { config, store } = runtime
  const sessionId = options.sessionId
  const snapshot = await readSessionSnapshot(runtime.ctx, sessionId)
  const cursor = store.cursor.read(sessionId)
  const sinceSeq = initialCoveredSeq({
    header: snapshot.header,
    inheritedEventCount: snapshot.inheritedEventCount,
    cursor,
  })
  const rawTokens = estimateEventsTokens(snapshot.events, sinceSeq)

  if (!options.force && rawTokens < config.summarizeAfterTokens) {
    return { kind: 'skipped', reason: 'below-threshold', rawTokens, coveredSeq: sinceSeq }
  }

  const backlog = serializeBacklog(snapshot.events, sinceSeq, {
    maxTokens: config.maxChunkTokens,
    maxBytes: config.maxInputBytes,
    toolResultChars: config.toolResultChars,
    toolArgsChars: config.toolArgsChars,
  })
  if (backlog.coversUpToSeq === null || backlog.text.trim().length === 0) {
    return { kind: 'skipped', reason: 'empty-backlog', rawTokens, coveredSeq: sinceSeq }
  }

  const route = resolveRoute(config, {
    session: options.session,
    events: snapshot.events,
    modelKey: 'summarizeModel',
  })
  if (route === null) {
    return { kind: 'skipped', reason: 'no-route', rawTokens, coveredSeq: sinceSeq }
  }

  const now = new Date()
  const result = await runStructured(runtime, {
    provider: route.provider,
    model: route.model,
    system: SYSTEM_PROMPT,
    prompt: buildUserPrompt({
      conversation: backlog.text,
      project: snapshot.header?.cwd,
      time: now.toLocaleString(),
    }),
    tool: { ...SUMMARY_TOOL, validate: validateSummary },
    maxOutputTokens: config.maxOutputTokens,
    timeoutMs: config.timeoutMs,
    signal: options.signal,
    label: 'summarize',
  })

  const fileName = summaryFileName(now)
  const content = renderSummaryFile({
    date: now,
    project: snapshot.header?.cwd,
    sourceTokens: rawTokens,
    sessionId,
    summarizer: `${route.provider}/${route.model}`,
    record: result.value,
  })

  store.summary.write(fileName, content)
  await store.stats.update((stats) => ({
    ...stats,
    sessionCount: stats.sessionCount + 1,
    totalTokens: stats.totalTokens + rawTokens,
    lastSummaryAt: now.toISOString(),
    lastSummaryFile: fileName,
  }))
  store.cursor.write(sessionId, {
    seq: backlog.coversUpToSeq,
    tokens: rawTokens,
    file: fileName,
    at: now.toISOString(),
  })

  return {
    kind: 'ok',
    fileName,
    rawTokens,
    backlogTokens: backlog.tokens,
    coveredSeq: backlog.coversUpToSeq,
    route,
  }
}

/**
 * Install the auto-summary hooks. Returns a disposer that removes them.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {ReturnType<import('./runtime.js').createRuntime>} runtime
 */
export function installSummarizer(ctx, runtime) {
  const disposers = []
  runtime.logger.info('summarizer: installed')
  const states = runtime.summaryState

  function stateFor(session) {
    const id = session.id
    const existing = states.get(id)
    if (existing) return existing
    const cursor = runtime.store.cursor.read(id)
    const sinceSeq = initialCoveredSeq({
      header: session.header,
      inheritedEventCount: session.inheritedEventCount,
      cursor,
    })
    const state = { sinceSeq, tokens: null, checking: false, backoffUntil: 0 }
    states.set(id, state)
    return state
  }

  function scheduleCheck(session, state, force) {
    if (state.checking) return
    if (!force && Date.now() < state.backoffUntil) return
    state.checking = true
    const sessionId = session.id
    const controller = new AbortController()
    const entry = { abort: () => controller.abort(new Error('bk-dream cancelled')), kind: force ? 'manual' : 'auto' }
    runtime.inflight.set(sessionId, entry)
    const signal = anySignal([runtime.lifecycleSignal, controller.signal])

    void (async () => {
      try {
        runtime.logger.info(`summarize: start session=${sessionId} force=${force === true}`)
        const result = await summarizeSession(runtime, { sessionId, force, session, signal })
        if (result.kind === 'ok') {
          state.sinceSeq = result.coveredSeq
          state.tokens = 0
          state.backoffUntil = 0
          runtime.logger.info(
            `summarize: ok session=${sessionId} file=${result.fileName} tokens=${result.rawTokens} route=${result.route.provider}/${result.route.model}`,
          )
          return
        }
        if (Number.isInteger(result.rawTokens)) state.tokens = result.rawTokens
        if (result.reason === 'no-route') {
          runtime.logger.warn('summarize skipped: no provider/model route is available for this session')
        } else {
          runtime.logger.info(`summarize: skipped session=${sessionId} reason=${result.reason} tokens=${result.rawTokens}`)
        }
      } catch (error) {
        if (runtime.disposed) return
        state.backoffUntil = Date.now() + 10 * 60 * 1000
        state.tokens = null
        runtime.recordError(error)
        runtime.logger.error(
          `summarize: failed session=${sessionId}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`,
        )
      } finally {
        state.checking = false
        runtime.inflight.delete(sessionId)
      }
    })()
  }

  const onSessionEvent = (session, event) => {
    if (runtime.disposed || !session || !event) return
    if (!runtime.config.includeSubagents && isSubagentHeader(session.header)) return
    const state = stateFor(session)

    if (event.type === 'turn/end') {
      if (runtime.config.passive) return
      if (state.checking) return
      const due = state.tokens === null || state.tokens >= runtime.config.summarizeAfterTokens
      if (due) scheduleCheck(session, state, false)
      return
    }

    if (Number.isInteger(event.seq) && event.seq > state.sinceSeq) {
      const tokens = estimateEventTokens(event)
      if (tokens > 0) state.tokens = (state.tokens ?? 0) + tokens
    }
  }

  const onSessionCreated = (session) => {
    if (runtime.disposed || !session) return
    if (!runtime.config.includeSubagents && isSubagentHeader(session.header)) return
    const state = stateFor(session)
    // A resumed session can already carry a large unsummarized backlog.
    if (!runtime.config.passive && session.seq > 0 && !state.checking) {
      scheduleCheck(session, state, false)
    }
  }

  const onSessionDisposed = (session) => {
    if (!session) return
    const entry = runtime.inflight.get(session.id)
    entry?.abort?.()
    states.delete(session.id)
  }

  disposers.push(ctx.on('session/event', onSessionEvent))
  disposers.push(ctx.on('session/created', onSessionCreated))
  disposers.push(ctx.on('session/disposed', onSessionDisposed))

  runtime.summarizeNow = async ({ session, signal }) => {
    const sessionId = session.id
    if (runtime.inflight.has(sessionId)) return { kind: 'busy' }
    const controller = new AbortController()
    runtime.inflight.set(sessionId, { abort: () => controller.abort(new Error('bk-dream cancelled')), kind: 'manual' })
    const combined = anySignal([runtime.lifecycleSignal, controller.signal, signal].filter(Boolean))
    try {
      const result = await summarizeSession(runtime, { sessionId, force: true, session, signal: combined })
      if (result.kind === 'ok') {
        const state = states.get(sessionId)
        if (state) {
          state.sinceSeq = result.coveredSeq
          state.tokens = 0
          state.backoffUntil = 0
        }
      }
      return result
    } finally {
      runtime.inflight.delete(sessionId)
    }
  }

  return () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        /* already disposed */
      }
    }
    runtime.summarizeNow = undefined
  }
}
