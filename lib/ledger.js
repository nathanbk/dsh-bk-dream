/**
 * Suggestion ledger: the state machine that stops the analyzer from nagging.
 *
 * Lifecycle (pi-compatible):
 *
 *   pending ──first review──┬─ resolved   → terminal, never re-proposed
 *                           └─ persisted / stale → rejected (default veto:
 *                              the user saw it for one cycle and did not act)
 *   rejected (explicit /bk_dream reject) → terminal immediately
 *
 * `resolved` and `rejected` are TERMINAL: never reviewed, never re-proposed.
 * The advisor receives active entries in full and only the last N terminal
 * titles one line each, which keeps the prompt small without losing the
 * "already declined" guard.
 * @module dsh-bk-dream/ledger
 */
import { defaultSuggestionEntry, isTerminalStatus } from './storage.js'

export const REVIEW_STATUSES = Object.freeze(['resolved', 'persisted', 'stale'])
export const TERMINAL_TITLE_INJECTION_LIMIT = 20
export const ACTIVE_TITLE_INJECTION_LIMIT = 40
export const MAX_TITLE_CHARS = 80
export const MAX_SUGGESTION_CHARS = 400

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function clip(value, maxChars) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text.length <= maxChars) return text
  return `${text.slice(0, Math.max(1, maxChars - 1))}…`
}

function newId(existing) {
  const used = new Set(existing.map((entry) => entry.id))
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const id = `sg-${Math.random().toString(16).slice(2, 8)}`
    if (!used.has(id)) return id
  }
  return `sg-${Date.now().toString(16)}`
}

/** True when the entry may still be reviewed / re-proposed. */
export function isActive(entry) {
  return !isTerminalStatus(entry?.status)
}

/** Entries still in the review cycle (pending/persisted/stale). */
export function activeEntries(ledger) {
  return (Array.isArray(ledger) ? ledger : []).filter((entry) => isActive(entry))
}

/** Entries that must never be reviewed or proposed again. */
export function terminalEntries(ledger) {
  return (Array.isArray(ledger) ? ledger : []).filter((entry) => isTerminalStatus(entry?.status))
}

/** Entries up for this round's review — the active ones only. */
export function suggestionsToReview(ledger) {
  return activeEntries(ledger)
}

/**
 * Append freshly generated suggestions to the ledger as `pending` entries.
 * Titles/suggestions are clamped; ids are unique against the current ledger.
 */
export function appendSuggestions(ledger, suggestions, now) {
  const base = Array.isArray(ledger) ? [...ledger] : []
  const list = Array.isArray(suggestions) ? suggestions : []
  const createdAt = typeof now === 'string' ? now : new Date().toISOString()
  for (const suggestion of list) {
    if (!isRecord(suggestion)) continue
    const title = clip(suggestion.title, MAX_TITLE_CHARS)
    const body = clip(suggestion.suggestion, MAX_SUGGESTION_CHARS)
    if (title.length === 0 || body.length === 0) continue
    base.push(
      defaultSuggestionEntry({
        id: newId(base),
        type: typeof suggestion.type === 'string' ? suggestion.type : 'rule',
        title,
        suggestion: body,
        evidence: clip(suggestion.evidence, 300),
        priority: typeof suggestion.priority === 'string' ? suggestion.priority : 'medium',
        target: clip(suggestion.target, 120),
        firstSeen: createdAt,
        status: 'pending',
      }),
    )
  }
  return base
}

/**
 * Apply one round of review verdicts.
 *
 * `resolved` stays terminal; `persisted` / `stale` become `rejected` with the
 * default-veto note (the review verdict is preserved in the note). Entries
 * without a matching review are left untouched.
 *
 * @param {Array<Record<string, any>>} ledger
 * @param {Array<{id:string,status:string,note?:string}>} reviews
 * @param {string} now ISO timestamp
 * @returns {{ ledger: Array<Record<string, any>>, reviewed: Array<Record<string, any>> }}
 */
export function applyReviews(ledger, reviews, now) {
  const list = Array.isArray(ledger) ? ledger : []
  const checkedAt = typeof now === 'string' ? now : new Date().toISOString()
  const byId = new Map()
  for (const review of Array.isArray(reviews) ? reviews : []) {
    if (!isRecord(review) || typeof review.id !== 'string') continue
    if (!REVIEW_STATUSES.includes(review.status)) continue
    byId.set(review.id, review)
  }
  const reviewed = []
  const next = list.map((entry) => {
    const review = byId.get(entry.id)
    if (!review) return entry
    const note = clip(review.note, 300)
    const updated =
      review.status === 'resolved'
        ? { ...entry, status: 'resolved', note: note.length > 0 ? note : entry.note, lastChecked: checkedAt }
        : {
            ...entry,
            status: 'rejected',
            note: `一个周期未生效，默认否决（回顾判定：${review.status}——${note.length > 0 ? note : '无判定依据'}）`,
            lastChecked: checkedAt,
          }
    reviewed.push(updated)
    return updated
  })
  return { ledger: next, reviewed }
}

/**
 * Layered ledger history for the advisor prompt: active entries in full, the
 * most recent terminal entries as one-line titles (anti-repetition guard).
 * @param {Array<Record<string, any>>} ledger
 * @param {{ terminalLimit?: number }} [options]
 * @returns {string} empty string for an empty ledger
 */
export function buildLedgerHistory(ledger, options = {}) {
  const terminalLimit = Number.isInteger(options.terminalLimit) && options.terminalLimit > 0 ? options.terminalLimit : TERMINAL_TITLE_INJECTION_LIMIT
  const active = activeEntries(ledger).slice(-ACTIVE_TITLE_INJECTION_LIMIT)
  const terminal = terminalEntries(ledger).slice(-terminalLimit)
  const activeLines = active
    .map(
      (entry) =>
        `- [${entry.id}] (${entry.status}) ${clip(entry.title, MAX_TITLE_CHARS)} | target: ${entry.target || 'none'} | suggestion: ${clip(entry.suggestion, 160)}`,
    )
    .join('\n')
  const terminalLines = terminal
    .map((entry) => `- [${entry.id}] (${entry.status}) ${clip(entry.title, MAX_TITLE_CHARS)}`)
    .join('\n')
  return [
    ...(activeLines ? ['ACTIVE (still in progress):', activeLines] : []),
    ...(terminalLines ? ['RESOLVED/REJECTED (friction gone or declined — never propose again):', terminalLines] : []),
  ].join('\n')
}

/**
 * Match non-terminal suggestions by id prefix or title keyword (case-insensitive).
 * Terminal entries are never matchable: they are already closed.
 */
export function findSuggestion(ledger, query) {
  const text = typeof query === 'string' ? query.trim().toLowerCase() : ''
  if (text.length === 0) return []
  return activeEntries(ledger).filter(
    (entry) =>
      String(entry.id ?? '').toLowerCase().startsWith(text) ||
      String(entry.title ?? '').toLowerCase().includes(text),
  )
}

/**
 * Plan a `/bk_dream reject` invocation without mutating the ledger.
 * @param {Array<Record<string, any>>} ledger
 * @param {string} query raw query (caller splits "<query> [理由]")
 * @returns {{outcome:'list'|'none'|'multiple'|'ok', hits?:Array<any>, entry?:any}}
 */
export function planRejection(ledger, query) {
  const text = typeof query === 'string' ? query.trim() : ''
  if (text.length === 0) {
    const open = activeEntries(ledger)
    return open.length === 0 ? { outcome: 'list', hits: [] } : { outcome: 'list', hits: open }
  }
  const hits = findSuggestion(ledger, text)
  if (hits.length === 0) return { outcome: 'none', hits }
  if (hits.length > 1) return { outcome: 'multiple', hits }
  return { outcome: 'ok', hits, entry: hits[0] }
}

/** Mark one suggestion rejected (terminal) without touching the others. */
export function applyRejection(ledger, id, { note, now } = {}) {
  const checkedAt = typeof now === 'string' ? now : new Date().toISOString()
  return (Array.isArray(ledger) ? ledger : []).map((entry) =>
    entry.id === id
      ? { ...entry, status: 'rejected', note: typeof note === 'string' && note.length > 0 ? note : '用户否决', lastChecked: checkedAt }
      : entry,
  )
}

/** Counts used by the report and command output. */
export function summarizeLedger(ledger) {
  const counts = { pending: 0, resolved: 0, rejected: 0, persisted: 0, stale: 0, total: 0 }
  for (const entry of Array.isArray(ledger) ? ledger : []) {
    if (entry && Object.prototype.hasOwnProperty.call(counts, entry.status)) counts[entry.status] += 1
    counts.total += 1
  }
  return counts
}
