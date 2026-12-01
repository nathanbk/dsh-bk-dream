/**
 * Plugin runtime: the single mutable object shared by the summarizer, the
 * analyzer, and the command surface.
 *
 * It owns cancellation (`lifecycle`), per-session in-flight bookkeeping, the
 * last error, and the function slots that optional capabilities install.
 * @module dsh-bk-dream/runtime
 */

/**
 * @param {object} input
 * @param {import('@deepseek-ai/cordis').Context} input.ctx
 * @param {Record<string, any>} input.config
 * @param {ReturnType<import('./paths.js').dreamPaths>} input.paths
 * @param {ReturnType<import('./storage.js').createStore>} input.store
 * @param {string} input.dshHome
 */
export function createRuntime({ ctx, config, paths, store, dshHome }) {
  const lifecycle = new AbortController()

  const logger = {
    info(message) {
      store.log('info', message)
    },
    warn(message) {
      store.log('warn', message)
      try {
        ctx.logger?.warn?.(`[bk-dream] ${message}`)
      } catch {
        /* logging must never throw */
      }
    },
    error(message) {
      store.log('error', message)
      try {
        ctx.logger?.error?.(`[bk-dream] ${message}`)
      } catch {
        /* logging must never throw */
      }
    },
  }

  const runtime = {
    ctx,
    config,
    paths,
    store,
    dshHome,
    logger,
    /** sessionId → { abort(), kind: 'auto'|'manual' } */
    inflight: new Map(),
    /** sessionId → incremental backlog state; owned by the summarizer */
    summaryState: new Map(),
    lastError: undefined,
    lastErrorAt: 0,
    analyzeState: {
      running: false,
      startedAt: undefined,
      startedAtMs: undefined,
      progress: null,
      lastReport: undefined,
      lastError: undefined,
      lastErrorAt: undefined,
    },
    /** installed by lib/analyze/index.js */
    runAnalyze: undefined,
    /** installed by lib/summarize.js */
    summarizeNow: undefined,
    /** installed by lib/analyze/index.js; set when a fresh analysis is due */
    analyzeDue: undefined,
    disposed: false,

    get lifecycleSignal() {
      return lifecycle.signal
    },

    /** Publish one analysis stage for the Web panel to animate. */
    setAnalyzeProgress(stage, message) {
      runtime.analyzeState.progress = { stage, message, updatedAt: Date.now() }
    },

    recordError(error) {
      runtime.lastError = error instanceof Error ? error.message : String(error)
      runtime.lastErrorAt = Date.now()
      store.log('error', `lastError: ${runtime.lastError}`)
    },

    dispose() {
      runtime.disposed = true
      try {
        lifecycle.abort(new Error('bk-dream disposed'))
      } catch {
        /* already aborted */
      }
      for (const entry of runtime.inflight.values()) {
        try {
          entry.abort?.()
        } catch {
          /* ignore */
        }
      }
      runtime.inflight.clear()
      runtime.summaryState.clear()
    },
  }

  return runtime
}
