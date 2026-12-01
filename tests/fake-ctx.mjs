/**
 * Minimal fake cordis context for plugin tests.
 *
 * It implements exactly the seams dsh-bk-dream uses: `on`/`effect`,
 * `commands.register`, `sessionQuery.readSession`, `llm.stream`, and a logger.
 * Tests can override any of them.
 */
export function createFakeCtx(overrides = {}) {
  const listeners = new Map()
  const disposers = []
  const commands = []
  const effects = []
  const logLines = []

  const ctx = {
    logger: {
      info: (message) => logLines.push(`info: ${message}`),
      warn: (message) => logLines.push(`warn: ${message}`),
      error: (message) => logLines.push(`error: ${message}`),
    },
    on(name, listener) {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {
        listeners.set(
          name,
          (listeners.get(name) ?? []).filter((item) => item !== listener),
        )
      }
    },
    effect(callback) {
      const dispose = callback()
      effects.push(dispose)
      return dispose
    },
    inject(deps, callback) {
      const keys = Array.isArray(deps) ? deps : Object.keys(deps ?? {})
      const available = keys.every((key) => ctx[key] !== undefined)
      if (available) {
        const child = { ...ctx }
        const result = callback(child)
        if (typeof result === 'function') effects.push(result)
      }
      return { dispose() {} }
    },
    commands: {
      register(definition) {
        commands.push(definition)
        return () => {
          const index = commands.indexOf(definition)
          if (index >= 0) commands.splice(index, 1)
        }
      },
    },
    sessionQuery: {
      readSession: async () => ({
        session: { version: 4, id: 'session-1', createdAt: 0, cwd: '/tmp/project', isSeeded: false },
        inheritedEventCount: 0,
        events: [],
      }),
      listSessions: async () => [],
      ...(overrides.sessionQuery ?? {}),
    },
    llm: {
      stream: overrides.stream ?? (async function* empty() {}),
      ...(overrides.llm ?? {}),
    },
    ...(overrides.ctx ?? {}),
  }

  return {
    ctx,
    listeners,
    commands,
    effects,
    disposers,
    logLines,
    emit(name, ...args) {
      for (const listener of listeners.get(name) ?? []) listener(...args)
    },
    listenerCount(name) {
      return (listeners.get(name) ?? []).length
    },
    disposeAll() {
      for (const dispose of effects) {
        if (typeof dispose === 'function') {
          try {
            dispose()
          } catch {
            /* ignore */
          }
        }
      }
      for (const dispose of disposers) {
        if (typeof dispose === 'function') dispose()
      }
    },
  }
}

/** Build a minimal live-session stub for listener tests. */
export function makeSession({ id = 'session-1', cwd = '/tmp/project', isSeeded = false, inheritedEventCount = 0, seq = 10, route } = {}) {
  return {
    id,
    seq,
    inheritedEventCount,
    header: { version: 4, id, createdAt: 0, cwd, isSeeded },
    requestHeader() {
      if (!route) return undefined
      return { config: { provider: route.provider, model: route.model } }
    },
  }
}

/** Resolve once `predicate()` is truthy, or reject after `timeoutMs`. */
export async function waitFor(predicate, { timeoutMs = 3000, intervalMs = 15 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  throw new Error('waitFor: condition not met before timeout')
}

/** A streaming fake that emits one structured tool call. */
export function toolCallStream(name, value, usage = { inputTokens: 100, outputTokens: 50 }) {
  return async function* stream() {
    const args = JSON.stringify(value)
    yield { type: 'tool-call-delta', index: 0, id: 'call-1', name, argumentsDelta: args.slice(0, 10) }
    yield { type: 'tool-call-delta', index: 0, id: 'call-1', argumentsDelta: args.slice(10) }
    yield { type: 'usage', usage }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/** A streaming fake that only emits text (to exercise the JSON fallback). */
export function textStream(text) {
  return async function* stream() {
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
