/**
 * Read-only HTTP API for the Dream Web panel.
 *
 * Registered under `/bk-dream` when the Web host is present. It exposes the
 * plugin's own local artifacts (stats, report list, report/excerpt bodies) and
 * the live analysis progress; it never triggers work and never touches the
 * session log.
 * @module dsh-bk-dream/api
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'

const MAX_LIST = 50

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * List `*.md` files in a directory, newest first.
 * @returns {Array<{ file: string, mtime: number, size: number }>}
 */
export function listMarkdownFiles(dir, limit = MAX_LIST) {
  try {
    const names = readdirSync(dir).filter((name) => name.endsWith('.md'))
    const entries = []
    for (const name of names) {
      try {
        const stats = statSync(join(dir, name))
        entries.push({ file: name, mtime: stats.mtimeMs, size: stats.size })
      } catch {
        /* a file that vanished between readdir and stat is simply skipped */
      }
    }
    entries.sort((a, b) => b.mtime - a.mtime)
    return Number.isInteger(limit) && limit > 0 ? entries.slice(0, limit) : entries
  } catch {
    return []
  }
}

/**
 * Read one `*.md` file from a tracked directory. Only a bare file name is
 * accepted (no path segments), so the endpoint cannot escape `dir`.
 * @returns {string | undefined}
 */
export function readMarkdownFile(dir, file) {
  if (typeof file !== 'string' || file.length === 0 || file.length > 255) return undefined
  const name = basename(file)
  if (name !== file || !name.endsWith('.md') || name.startsWith('.')) return undefined
  const path = join(dir, name)
  try {
    if (!existsSync(path)) return undefined
    return readFileSync(path, 'utf-8')
  } catch {
    return undefined
  }
}

/** Newest report file name, or undefined. */
export function latestMarkdownFile(dir) {
  const list = listMarkdownFiles(dir, 1)
  return list.length > 0 ? list[0].file : undefined
}

/** The JSON status document consumed by the Web panel. */
export function buildStatusPayload(runtime) {
  const stats = runtime.store.stats.read()
  const state = runtime.analyzeState ?? {}
  return {
    ok: true,
    stats,
    analyze: {
      running: state.running === true,
      startedAt: state.startedAt,
      startedAtMs: state.startedAtMs,
      progress: isRecord(state.progress) ? state.progress : null,
      lastReport: state.lastReport,
      finishedAt: state.finishedAt,
      lastError: state.lastError,
      lastErrorAt: state.lastErrorAt,
    },
    passive: runtime.config.passive === true,
    inflight: [...runtime.inflight.keys()],
    dirs: {
      dream: runtime.paths.root,
      reports: runtime.paths.reports,
      sessions: runtime.paths.sessions,
    },
    reports: listMarkdownFiles(runtime.paths.reports, MAX_LIST),
    excerpts: listMarkdownFiles(runtime.paths.sessions, 20),
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload)
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(body)
}

/**
 * Build the `/bk-dream` prefix handler.
 * @param {object} runtime
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createDreamApiHandler(runtime) {
  return async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const pathname = url.pathname
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }

      if (pathname === '/bk-dream/api/status') {
        sendJson(res, 200, buildStatusPayload(runtime))
        return
      }

      if (pathname === '/bk-dream/api/report' || pathname === '/bk-dream/api/excerpt') {
        const dir = pathname.endsWith('/report') ? runtime.paths.reports : runtime.paths.sessions
        const requested = url.searchParams.get('file')
        const file = requested && requested !== 'latest' ? requested : latestMarkdownFile(dir)
        if (!file) {
          sendJson(res, 404, { ok: false, error: 'no markdown artifact yet' })
          return
        }
        const content = readMarkdownFile(dir, file)
        if (content === undefined) {
          sendJson(res, 404, { ok: false, error: `not found: ${file}` })
          return
        }
        sendJson(res, 200, { ok: true, file, content })
        return
      }

      sendJson(res, 404, { ok: false, error: 'unknown endpoint' })
    } catch (error) {
      try {
        sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      } catch {
        /* response already gone */
      }
    }
  }
}

/**
 * Register the HTTP API on the Web host. Returns the route disposer.
 * @param {import('@deepseek-ai/cordis').Context} ctx context that has `webServer`
 * @param {object} runtime
 */
export function installDreamApi(ctx, runtime) {
  return ctx.webServer.register({
    kind: 'prefix',
    path: '/bk-dream',
    handler: createDreamApiHandler(runtime),
  })
}
