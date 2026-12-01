/**
 * Scanner: pick the recent, human-driven sessions worth analyzing.
 *
 * DSH already lists the session corpus newest-first through
 * `ctx.sessionQuery.listSessions()`; this module only filters (subagent /
 * non-durable records), sorts defensively by `createdAt`, slices `maxSessions`,
 * and reports the cwd grouping used by the report overview.
 * @module dsh-bk-dream/analyze/scanner
 */
import { isSubagentHeader, listSessionRecords } from '../session-source.js'

/** pi-compatible analyzability filter: at least one minute and two user messages. */
export function isAnalyzable(meta) {
  if (!meta || typeof meta !== 'object') return false
  const durationMinutes = Number.isFinite(meta.durationMinutes) ? meta.durationMinutes : 0
  const userMessages = Number.isFinite(meta.userMessages)
    ? meta.userMessages
    : Number.isFinite(meta.userMessageCount)
      ? meta.userMessageCount
      : 0
  return durationMinutes >= 1 && userMessages >= 2
}

function createdAtOf(record) {
  const value = record?.header?.createdAt
  return Number.isFinite(value) ? value : 0
}

/**
 * Filter and order raw `SessionRecord`s.
 *
 * A record is skipped when it has no usable header, belongs to a subagent
 * session (its parent already carries the work), or is neither live nor
 * persisted (a created-but-empty shell with nothing to read).
 *
 * @param {Array<Record<string, any>>} records
 * @param {number} maxSessions
 * @returns {{ sessions: Array<Record<string, any>>, total: number, discovered: number, subagents: number, skippedEmpty: number }}
 */
export function selectSessionRecords(records, maxSessions) {
  const list = Array.isArray(records) ? records : []
  const kept = []
  let subagents = 0
  let skippedEmpty = 0

  for (const record of list) {
    const header = record?.header
    if (!header || typeof header.id !== 'string' || header.id.length === 0) {
      skippedEmpty += 1
      continue
    }
    if (isSubagentHeader(header)) {
      subagents += 1
      continue
    }
    if (record.persisted === false && record.live !== true) {
      skippedEmpty += 1
      continue
    }
    kept.push(record)
  }

  kept.sort((left, right) => createdAtOf(right) - createdAtOf(left))
  const limit = Number.isInteger(maxSessions) && maxSessions > 0 ? maxSessions : kept.length

  return {
    sessions: kept.slice(0, limit),
    total: kept.length,
    discovered: list.length,
    subagents,
    skippedEmpty,
  }
}

/** Group selected records by cwd, newest-first within each group. */
export function groupSessionRecords(records) {
  const groups = new Map()
  for (const record of Array.isArray(records) ? records : []) {
    const cwd = typeof record?.header?.cwd === 'string' && record.header.cwd.length > 0 ? record.header.cwd : '（未知目录）'
    groups.set(cwd, (groups.get(cwd) ?? 0) + 1)
  }
  return [...groups.entries()]
    .map(([cwd, count]) => ({ cwd, count }))
    .sort((left, right) => right.count - left.count || left.cwd.localeCompare(right.cwd))
}

/**
 * Read the corpus and select the analysis candidates.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ maxSessions?: number, signal?: AbortSignal }} [options]
 */
export async function scanSessions(ctx, options = {}) {
  const records = await listSessionRecords(ctx, options.signal)
  const selected = selectSessionRecords(records, options.maxSessions)
  return { ...selected, groups: groupSessionRecords(selected.sessions) }
}
