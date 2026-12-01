import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../index.js'
import {
  buildStatusPayload,
  createDreamApiHandler,
  latestMarkdownFile,
  listMarkdownFiles,
  readMarkdownFile,
} from '../lib/api.js'
import { createFakeCtx } from './fake-ctx.mjs'

function withDream(fn) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-dream-api-'))
  return Promise.resolve(
    fn({
      root,
      reports: join(root, 'reports'),
      sessions: join(root, 'sessions'),
    }),
  ).finally(() => rmSync(root, { recursive: true, force: true }))
}

test('listMarkdownFiles sorts newest first and ignores other files', async () => {
  await withDream(async ({ reports }) => {
    const { mkdirSync } = await import('node:fs')
    mkdirSync(reports, { recursive: true })
    writeFileSync(join(reports, '2026-01-01-0000-aaaaaa.md'), 'a')
    writeFileSync(join(reports, '2026-01-02-0000-bbbbbb.md'), 'b')
    writeFileSync(join(reports, 'notes.txt'), 'ignored')
    const list = listMarkdownFiles(reports)
    assert.equal(list.length, 2)
    assert.ok(list.every((entry) => entry.file.endsWith('.md')))
    assert.equal(list[0].file, '2026-01-02-0000-bbbbbb.md')
  })
})

test('readMarkdownFile rejects traversal and non-markdown names', async () => {
  await withDream(async ({ reports }) => {
    const { mkdirSync } = await import('node:fs')
    mkdirSync(reports, { recursive: true })
    writeFileSync(join(reports, 'ok.md'), '# hi')
    assert.equal(readMarkdownFile(reports, 'ok.md'), '# hi')
    assert.equal(readMarkdownFile(reports, '../secret.md'), undefined)
    assert.equal(readMarkdownFile(reports, 'a/b.md'), undefined)
    assert.equal(readMarkdownFile(reports, '.hidden.md'), undefined)
    assert.equal(readMarkdownFile(reports, 'missing.md'), undefined)
  })
})

test('buildStatusPayload exposes stats, progress and artifact lists', async () => {
  await withDream(async ({ root, reports, sessions }) => {
    const { mkdirSync } = await import('node:fs')
    mkdirSync(reports, { recursive: true })
    mkdirSync(sessions, { recursive: true })
    writeFileSync(join(reports, 'r.md'), '# report')
    writeFileSync(join(sessions, 'e.md'), '# excerpt')
    const runtime = {
      store: { stats: { read: () => ({ sessionCount: 3, totalTokens: 42 }) } },
      analyzeState: {
        running: true,
        startedAt: '2026-01-01T00:00:00.000Z',
        startedAtMs: 1000,
        progress: { stage: 'parse', message: '解析 1/2…', updatedAt: 2000 },
        lastReport: undefined,
      },
      config: { passive: false },
      inflight: new Map([['s1', {}]]),
      paths: { root, reports, sessions },
    }
    const payload = buildStatusPayload(runtime)
    assert.equal(payload.ok, true)
    assert.equal(payload.analyze.running, true)
    assert.equal(payload.analyze.progress.stage, 'parse')
    assert.equal(payload.stats.sessionCount, 3)
    assert.deepEqual(payload.inflight, ['s1'])
    assert.equal(payload.reports.length, 1)
    assert.equal(payload.excerpts.length, 1)
  })
})

test('API routes answer status/report and reject bad paths', async () => {
  await withDream(async ({ root, reports, sessions }) => {
    const { mkdirSync } = await import('node:fs')
    mkdirSync(reports, { recursive: true })
    mkdirSync(sessions, { recursive: true })
    writeFileSync(join(reports, '2026-12-01-1200-abcdef.md'), '# report body')
    const routes = []
    const fake = createFakeCtx({
      ctx: {
        webServer: {
          register(route) {
            routes.push(route)
            return () => {}
          },
        },
      },
    })
    apply(fake.ctx, { dreamDir: root })
    assert.equal(routes.length, 1)
    assert.equal(routes[0].path, '/bk-dream')
    const handler = createDreamApiHandler({
      store: { stats: { read: () => ({}) } },
      analyzeState: {},
      config: {},
      inflight: new Map(),
      paths: { root, reports, sessions },
    })

    async function request(url, method = 'GET') {
      let statusCode = 0
      let body = ''
      const res = {
        setHeader() {},
        end(chunk) {
          body = String(chunk ?? '')
        },
      }
      const req = { method, url }
      await handler(req, res)
      statusCode = res.statusCode
      return { statusCode, json: body ? JSON.parse(body) : undefined }
    }

    const status = await request('/bk-dream/api/status')
    assert.equal(status.statusCode, 200)
    assert.equal(status.json.ok, true)
    assert.equal(status.json.reports.length, 1)

    const report = await request('/bk-dream/api/report?file=2026-12-01-1200-abcdef.md')
    assert.equal(report.json.content, '# report body')

    const traversal = await request('/bk-dream/api/report?file=../etc/passwd.md')
    assert.equal(traversal.statusCode, 404)

    const missing = await request('/bk-dream/api/nope')
    assert.equal(missing.statusCode, 404)

    const post = await request('/bk-dream/api/status', 'POST')
    assert.equal(post.statusCode, 405)

    fake.disposeAll()
  })
})

test('latestMarkdownFile returns the newest report name', async () => {
  await withDream(async ({ reports }) => {
    const { mkdirSync } = await import('node:fs')
    mkdirSync(reports, { recursive: true })
    assert.equal(latestMarkdownFile(reports), undefined)
    writeFileSync(join(reports, 'old.md'), 'o')
    writeFileSync(join(reports, 'new.md'), 'n')
    assert.equal(latestMarkdownFile(reports), 'new.md')
  })
})
