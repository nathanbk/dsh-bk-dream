/**
 * Session-source adapter: everything the plugin needs from the harness's
 * session log, expressed as plain data.
 *
 * Reads always go through `ctx.sessionQuery` (live-preferred, replay-validated,
 * handles zstd/migration internally). The plugin never appends to the session
 * log and never parses `~/.dsh/sessions/**` itself.
 * @module dsh-bk-dream/session-source
 */

/** Read one complete detached log snapshot. */
export async function readSessionSnapshot(ctx, sessionId) {
  const snapshot = await ctx.sessionQuery.readSession(sessionId)
  return {
    header: snapshot.session,
    inheritedEventCount: Number.isInteger(snapshot.inheritedEventCount) ? snapshot.inheritedEventCount : 0,
    events: Array.isArray(snapshot.events) ? snapshot.events : [],
  }
}

/** List the whole session corpus (live-preferred), newest first. */
export async function listSessionRecords(ctx, signal) {
  try {
    const records = await ctx.sessionQuery.listSessions(signal)
    return Array.isArray(records) ? records : []
  } catch {
    return []
  }
}

/** Subagent sessions are excluded by default (their parent already carries the work). */
export function isSubagentHeader(header) {
  if (!header || typeof header !== 'object') return false
  if (header.origin === 'subagent') return true
  return Number.isInteger(header.delegationDepth) && header.delegationDepth > 0
}

/**
 * The seq a session starts counting from.
 *
 * An explicit cursor wins (it survives restarts). A fork child starts from its
 * inherited prefix: that history already belongs to the parent's dream and must
 * not be summarized twice.
 */
export function initialCoveredSeq({ header, inheritedEventCount, cursor }) {
  if (cursor && Number.isInteger(cursor.seq)) return cursor.seq
  if (header?.isSeeded === true) return Number.isInteger(inheritedEventCount) ? inheritedEventCount : 0
  return 0
}

/** Latest logged request route from a detached event log. */
export function routeFromEvents(events) {
  if (!Array.isArray(events)) return null
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'request/header') continue
    const config = event.data?.header?.config
    if (typeof config?.provider === 'string' && config.provider.length > 0 && typeof config?.model === 'string' && config.model.length > 0) {
      return { provider: config.provider, model: config.model }
    }
  }
  return null
}

/** Latest request route from a live Session object. */
export function routeFromLiveSession(session) {
  try {
    const header = typeof session?.requestHeader === 'function' ? session.requestHeader() : undefined
    const config = header?.config
    if (typeof config?.provider === 'string' && config.provider.length > 0 && typeof config?.model === 'string' && config.model.length > 0) {
      return { provider: config.provider, model: config.model }
    }
  } catch {
    /* detached session */
  }
  return null
}

/**
 * Resolve the model route for one background call.
 *
 * Precedence: explicit config model for this purpose > the triggering session's
 * own logged route > the live agent's configured options. Absence of all three
 * means "skip this call", never "guess a provider".
 * @param {Record<string, any>} config
 * @param {{ session?: any, events?: any[], modelKey?: string }} input
 */
export function resolveRoute(config, input = {}) {
  const modelKey = input.modelKey
  const configured = modelKey && config ? config[modelKey] : undefined
  if (configured && typeof configured.provider === 'string' && typeof configured.model === 'string') {
    return { provider: configured.provider, model: configured.model, source: 'config' }
  }
  const live = routeFromLiveSession(input.session)
  if (live) return { ...live, source: 'session' }
  const fromLog = routeFromEvents(input.events)
  if (fromLog) return { ...fromLog, source: 'log' }
  return null
}
