/**
 * Durable storage for dsh-bk-dream.
 *
 * Everything lives under one dream root as small files (same shape as the pi
 * extension's `~/.pi/dream`), written atomically with `tmp + rename`. Nothing
 * here ever writes to the DSH session log: the log is the harness's source of
 * truth and rejects unknown plugin events.
 * @module dsh-bk-dream/storage
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

const LOG_MAX_BYTES = 512 * 1024
const CURSOR_FILE_SAFE = /[^A-Za-z0-9._-]/g

/** Create a directory tree (idempotent). */
export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true })
}

/** Read UTF-8 text, returning the fallback when the file is missing. */
export function readTextFile(path, fallback = undefined) {
  try {
    if (!existsSync(path)) return fallback
    return readFileSync(path, 'utf-8')
  } catch {
    return fallback
  }
}

/** Read and parse JSON, returning the fallback on any failure. */
export function readJsonFile(path, fallback = undefined) {
  try {
    if (!existsSync(path)) return fallback
    return JSON.parse(readFileSync(path, 'utf-8'))
  } catch {
    return fallback
  }
}

/** Atomically write UTF-8 text via `tmp + rename`. */
export function writeTextFileAtomic(path, text) {
  ensureDir(dirname(path))
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  writeFileSync(tmp, text, 'utf-8')
  renameSync(tmp, path)
}

/** Atomically write a JSON document. */
export function writeJsonFileAtomic(path, value) {
  writeTextFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`)
}

function rotateIfNeeded(path) {
  try {
    if (!existsSync(path)) return
    if (statSync(path).size < LOG_MAX_BYTES) return
    try {
      unlinkSync(`${path}.1`)
    } catch {
      /* no previous rotation */
    }
    renameSync(path, `${path}.1`)
  } catch {
    /* logging must never break the caller */
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function positiveInt(value, fallback) {
  return Number.isInteger(value) && value >= 0 ? value : fallback
}

function isoOrUndefined(value) {
  return typeof value === 'string' ? value : undefined
}

// ── schemas ─────────────────────────────────────────────────────────────────

/** @returns {Record<string, any>} */
export function defaultStats() {
  return {
    sessionCount: 0,
    totalTokens: 0,
    providerInputTokens: 0,
    providerOutputTokens: 0,
    llmCalls: 0,
    llmFailures: 0,
    lastSummaryAt: undefined,
    lastSummaryFile: undefined,
    lastAnalyzeAt: undefined,
    lastAnalyzeSessionCount: 0,
  }
}

function normalizeStats(raw) {
  const base = defaultStats()
  if (!isRecord(raw)) return base
  return {
    sessionCount: positiveInt(raw.sessionCount, 0),
    totalTokens: positiveInt(raw.totalTokens, 0),
    providerInputTokens: positiveInt(raw.providerInputTokens, 0),
    providerOutputTokens: positiveInt(raw.providerOutputTokens, 0),
    llmCalls: positiveInt(raw.llmCalls, 0),
    llmFailures: positiveInt(raw.llmFailures, 0),
    lastSummaryAt: isoOrUndefined(raw.lastSummaryAt),
    lastSummaryFile: isoOrUndefined(raw.lastSummaryFile),
    lastAnalyzeAt: isoOrUndefined(raw.lastAnalyzeAt),
    lastAnalyzeSessionCount: positiveInt(raw.lastAnalyzeSessionCount, 0),
  }
}

export function defaultSuggestionEntry(seed = {}) {
  return {
    id: typeof seed.id === 'string' && seed.id.length > 0 ? seed.id : `sg-${Math.random().toString(16).slice(2, 8)}`,
    type: typeof seed.type === 'string' ? seed.type : 'rule',
    title: typeof seed.title === 'string' ? seed.title : '',
    suggestion: typeof seed.suggestion === 'string' ? seed.suggestion : '',
    evidence: typeof seed.evidence === 'string' ? seed.evidence : '',
    priority: typeof seed.priority === 'string' ? seed.priority : 'medium',
    target: typeof seed.target === 'string' ? seed.target : '',
    firstSeen: typeof seed.firstSeen === 'string' ? seed.firstSeen : new Date().toISOString(),
    lastChecked: typeof seed.lastChecked === 'string' ? seed.lastChecked : undefined,
    status: typeof seed.status === 'string' ? seed.status : 'pending',
    note: typeof seed.note === 'string' ? seed.note : undefined,
    kind: typeof seed.kind === 'string' ? seed.kind : undefined,
  }
}

function normalizeSuggestion(raw) {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'string' || typeof raw.title !== 'string' || typeof raw.suggestion !== 'string') return null
  return defaultSuggestionEntry(raw)
}

const TERMINAL_STATUSES = new Set(['resolved', 'rejected'])
export { TERMINAL_STATUSES }

/** True when an entry must never be reviewed or re-proposed again. */
export function isTerminalStatus(status) {
  return TERMINAL_STATUSES.has(status)
}

function sanitizeCursorId(sessionId) {
  const text = String(sessionId ?? '')
    .replace(CURSOR_FILE_SAFE, '_')
    .slice(0, 160)
  return text.length > 0 ? text : '_unknown'
}

// ── store ───────────────────────────────────────────────────────────────────

/**
 * Build the store facade bound to one resolved dream root.
 * @param {ReturnType<import('./paths.js').dreamPaths>} paths
 * @param {{ toolResultChars?: number }} [config]
 */
export function createStore(paths) {
  const locks = new Map()

  /** Serialize read-modify-write sequences for one logical record. */
  async function withLock(key, fn) {
    const previous = locks.get(key) ?? Promise.resolve()
    let release
    const current = new Promise((resolve) => {
      release = resolve
    })
    const chain = previous.then(() => current)
    locks.set(key, chain)
    await previous
    try {
      return await fn()
    } finally {
      release()
      if (locks.get(key) === chain) locks.delete(key)
    }
  }

  /** Append one line to the dream log; never throws. */
  function log(level, message) {
    try {
      ensureDir(paths.logs)
      rotateIfNeeded(paths.log)
      appendFileSync(paths.log, `${new Date().toISOString()} [${level}] ${String(message)}\n`, 'utf-8')
    } catch {
      /* ignore */
    }
  }

  return {
    paths,
    log,

    stats: {
      read: () => normalizeStats(readJsonFile(paths.stats)),
      write: (value) => writeJsonFileAtomic(paths.stats, normalizeStats(value)),
      /** Atomic read-modify-write under a process-local lock. */
      update: (mutator) =>
        withLock('stats', () => {
          const next = normalizeStats(mutator(normalizeStats(readJsonFile(paths.stats))))
          writeJsonFileAtomic(paths.stats, next)
          return next
        }),
    },

    cursor: {
      pathFor: (sessionId) => join(paths.cursors, `${sanitizeCursorId(sessionId)}.json`),
      read(sessionId) {
        const raw = readJsonFile(join(paths.cursors, `${sanitizeCursorId(sessionId)}.json`))
        if (!isRecord(raw)) return null
        if (!Number.isInteger(raw.seq) || raw.seq < 0) return null
        return {
          seq: raw.seq,
          tokens: positiveInt(raw.tokens, 0),
          file: isoOrUndefined(raw.file),
          at: isoOrUndefined(raw.at),
        }
      },
      write(sessionId, value) {
        writeJsonFileAtomic(join(paths.cursors, `${sanitizeCursorId(sessionId)}.json`), {
          seq: positiveInt(value.seq, 0),
          tokens: positiveInt(value.tokens, 0),
          file: isoOrUndefined(value.file),
          at: value.at ?? new Date().toISOString(),
        })
      },
      remove(sessionId) {
        try {
          unlinkSync(join(paths.cursors, `${sanitizeCursorId(sessionId)}.json`))
        } catch {
          /* absent is fine */
        }
      },
      listIds() {
        try {
          return readdirSync(paths.cursors)
            .filter((name) => name.endsWith('.json'))
            .map((name) => name.slice(0, -'.json'.length))
        } catch {
          return []
        }
      },
    },

    summary: {
      /** Write one excerpt file; returns the file name. */
      write(fileName, content) {
        ensureDir(paths.sessions)
        writeTextFileAtomic(join(paths.sessions, fileName), content)
        return fileName
      },
      read(fileName) {
        return readTextFile(join(paths.sessions, fileName), '')
      },
      list() {
        try {
          return readdirSync(paths.sessions)
            .filter((name) => name.endsWith('.md'))
            .sort()
        } catch {
          return []
        }
      },
    },

    suggestions: {
      read() {
        const raw = readJsonFile(paths.suggestions)
        if (!Array.isArray(raw)) return []
        return raw.map(normalizeSuggestion).filter(Boolean)
      },
      write(entries) {
        writeJsonFileAtomic(paths.suggestions, entries.map((entry) => defaultSuggestionEntry(entry)))
      },
      update(mutator) {
        return withLock('suggestions', () => {
          const next = mutator(
            (readJsonFile(paths.suggestions) ?? []).map(normalizeSuggestion).filter(Boolean),
          )
          writeJsonFileAtomic(paths.suggestions, next.map((entry) => defaultSuggestionEntry(entry)))
          return next
        })
      },
    },

    profile: {
      read() {
        const raw = readJsonFile(paths.profile)
        if (!isRecord(raw)) return {}
        return {
          updatedAt: isoOrUndefined(raw.updatedAt),
          portrait: isoOrUndefined(raw.portrait),
          biases: Array.isArray(raw.biases) ? raw.biases.filter((item) => typeof item === 'string') : [],
          collisions: Array.isArray(raw.collisions) ? raw.collisions.filter((item) => typeof item === 'string') : [],
        }
      },
      write(value) {
        const stored = readJsonFile(paths.profile)
        const previous = isRecord(stored) ? stored : {}
        const biases = [...(Array.isArray(previous.biases) ? previous.biases : []), ...(Array.isArray(value.biases) ? value.biases : [])]
          .filter((item, index, list) => typeof item === 'string' && list.indexOf(item) === index)
          .slice(0, 10)
        writeJsonFileAtomic(paths.profile, {
          updatedAt: value.updatedAt ?? new Date().toISOString(),
          portrait: value.portrait ?? previous.portrait,
          biases,
          collisions: Array.isArray(value.collisions) ? value.collisions : previous.collisions ?? [],
        })
      },
    },

    landing: {
      read() {
        const text = readTextFile(paths.landing)
        return typeof text === 'string' && text.trim().length > 0 ? text.trim() : undefined
      },
      write(text) {
        if (typeof text !== 'string' || text.trim().length === 0) return
        writeTextFileAtomic(paths.landing, text.trim())
      },
    },
  }
}
