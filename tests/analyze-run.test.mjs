import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../index.js'
import { computeAnalyzeDue } from '../lib/analyze/index.js'
import { dreamPaths } from '../lib/paths.js'
import { createStore } from '../lib/storage.js'
import { createFakeCtx, makeSession, toolCallStream, waitFor } from './fake-ctx.mjs'

const T0 = Date.UTC(2026, 2, 4, 9, 0, 0)
const PROVIDER = 'fake-analyze'
const MODEL = 'fake-analyze-model'

const SUGGESTION_A = {
  type: 'rule',
  title: '提交前跑测试',
  suggestion: '在 AGENTS.md 增加一条：提交前必须跑测试。',
  evidence: '多个会话出现 exit code 1',
  priority: 'high',
  target: 'AGENTS.md',
}
const SUGGESTION_B = {
  type: 'workflow',
  title: '先写复现步骤再跑测试',
  suggestion: '任务开始时先写复现步骤，再动手修改。',
  evidence: '短会话占比偏高',
  priority: 'medium',
  target: '无',
}
const SUGGESTION_C = {
  type: 'skill',
  title: '创建调试 skill',
  suggestion: '把重复的调试流程沉淀成一个 skill。',
  evidence: '编辑失败在同一文件反复出现',
  priority: 'low',
  target: '.dsh/skills/',
}

function ev(type, seq, time, data) {
  return { type, seq, time, data }
}

/** Hand-written synthetic DSH log: two user messages across ~2 minutes. */
function eventsFor(firstPrompt, secondPrompt, base) {
  return [
    ev('turn/start', 0, base, { turn: 1 }),
    ev('user/message', 1, base, { role: 'user', content: [{ type: 'text', text: firstPrompt }], source: { kind: 'user' } }),
    ev('assistant/message', 2, base + 30000, {
      message: { role: 'assistant', content: [{ type: 'text', text: '处理中' }] },
      usage: { inputTokens: 200, outputTokens: 100 },
    }),
    ev('tool/call', 3, base + 40000, { callId: 'c1', name: 'edit', arguments: JSON.stringify({ file_path: 'src/app.js' }) }),
    ev('tool/result', 4, base + 50000, {
      message: { role: 'tool', toolCallId: 'c1', isError: true, content: [{ type: 'text', text: 'String to replace not found' }] },
    }),
    ev('user/message', 5, base + 90000, { role: 'user', content: [{ type: 'text', text: secondPrompt }], source: { kind: 'user' } }),
  ]
}

function excerptFor(sessionId) {
  return [
    '---',
    `date: ${new Date(T0).toISOString()}`,
    'project: /sandbox/project',
    'sourceTokens: 100',
    `sessionId: ${sessionId}`,
    '---',
    '',
    '## 输入',
    '修复登录问题',
    '',
    '## 输出',
    '登录已修复',
    '',
    '## 洞察',
    '- 先复现再修复',
    '',
  ].join('\n')
}

function makeStream(state) {
  return async function* stream(options) {
    const toolName = options?.tools?.[0]?.name
    const prompt = options?.messages?.[0]?.content?.[0]?.text ?? ''
    state.prompts.push({ toolName, prompt })
    if (state.hold) await state.hold

    if (toolName === 'bk_dream_facet') {
      yield* toolCallStream('bk_dream_facet', { goal: '处理一个重复出现的问题', outcome: '已完成', friction: '编辑冲突' })()
      return
    }
    if (toolName === 'bk_dream_review') {
      yield* toolCallStream('bk_dream_review', { reviews: state.reviews })()
      return
    }
    if (toolName === 'bk_dream_advisor') {
      const batch = state.advisorBatches[state.advisorIndex] ?? state.advisorBatches[state.advisorBatches.length - 1] ?? []
      state.advisorIndex += 1
      yield* toolCallStream('bk_dream_advisor', { suggestions: batch })()
      return
    }
    if (toolName === 'bk_dream_profile') {
      yield* toolCallStream('bk_dream_profile', {
        portrait: '你习惯先复现问题、再动手改代码。',
        biases: [{ bias: '过早下结论', evidence: '短会话占比高', cost: '返工', requirement: '先写复现步骤' }],
        collisions: ['你有没有注意到：反复修改集中在同一个文件？'],
      })()
      return
    }
    throw new Error(`unexpected tool: ${toolName}`)
  }
}

function createHarness(options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-dream-analyze-'))
  const dshHome = join(root, 'dsh-home')
  const homeDir = join(root, 'home')
  const projectDir = join(root, 'project')
  const dreamRoot = join(root, 'dream')
  for (const dir of [dshHome, homeDir, projectDir, dreamRoot]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(dshHome, 'AGENTS.md'), '# 全局规则\n- 先复现再修复\n', 'utf-8')
  writeFileSync(join(projectDir, 'AGENTS.md'), '# 项目规则\n- 使用 pnpm\n', 'utf-8')

  const previousEnv = { DSH_HOME: process.env.DSH_HOME, HOME: process.env.HOME }
  process.env.DSH_HOME = dshHome
  process.env.HOME = homeDir

  const state = {
    records: [],
    readIds: [],
    prompts: [],
    reviews: [],
    advisorIndex: 0,
    advisorBatches: [[SUGGESTION_A, SUGGESTION_B]],
    hold: null,
  }
  const eventsById = {
    'sess-good': eventsFor('帮我修复登录问题', '还是不行', T0),
    'sess-second': eventsFor('把导出改成异步', '还是没有导出', T0 - 86400000),
  }
  state.records = [
    { header: { version: 4, id: 'sess-sub', createdAt: T0, cwd: projectDir, isSeeded: false, origin: 'subagent' }, live: false, persisted: true },
    { header: { version: 4, id: 'sess-broken', createdAt: T0 - 1000, cwd: projectDir, isSeeded: false }, live: false, persisted: true },
    { header: { version: 4, id: 'sess-second', createdAt: T0 - 86400000, cwd: projectDir, isSeeded: false }, live: false, persisted: true },
    { header: { version: 4, id: 'sess-good', createdAt: T0, cwd: projectDir, isSeeded: false }, live: false, persisted: true },
  ]

  const fake = createFakeCtx({
    sessionQuery: {
      listSessions: async () => state.records,
      readSession: async (sessionId) => {
        state.readIds.push(sessionId)
        if (sessionId === 'sess-broken') throw new Error('corrupt session fixture')
        const events = eventsById[sessionId]
        if (!events) throw new Error(`unexpected session read: ${sessionId}`)
        return {
          session: {
            version: 4,
            id: sessionId,
            createdAt: sessionId === 'sess-good' ? T0 : T0 - 86400000,
            cwd: projectDir,
            isSeeded: false,
          },
          inheritedEventCount: 0,
          events,
        }
      },
    },
    stream: options.stream ?? makeStream(state),
  })

  const store = createStore(dreamPaths(dreamRoot))
  store.summary.write('2026-03-01-1000-aaaaaa.md', excerptFor('sess-good'))

  apply(fake.ctx, {
    dreamDir: dreamRoot,
    analyzeModel: { provider: PROVIDER, model: MODEL },
    timeoutMs: 5000,
    maxSessions: 10,
  })

  const command = fake.commands.find((definition) => definition.name === 'bk_dream')
  const session = makeSession({ id: 'sess-good', cwd: projectDir })

  const restore = () => {
    fake.disposeAll()
    if (previousEnv.DSH_HOME === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousEnv.DSH_HOME
    if (previousEnv.HOME === undefined) delete process.env.HOME
    else process.env.HOME = previousEnv.HOME
    rmSync(root, { recursive: true, force: true })
  }

  return { root, dreamRoot, dshHome, projectDir, fake, state, store, command, session, restore }
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf-8'))
}

function listReports(root) {
  try {
    return readdirSync(join(root, 'reports'))
      .filter((name) => name.endsWith('.md'))
      .sort()
  } catch {
    return []
  }
}

test('analyze end-to-end: report, ledger, landing snapshot, profile and reject', async () => {
  const harness = createHarness()
  try {
    // ── first run: scan → parse → facets → aggregate → advisor → dream ─────
    const result = await harness.command.handler({ agent: { session: harness.session }, rawInput: 'analyze' })
    assert.equal(result.kind, 'success', result.text)
    assert.match(result.text, /分析完成/)
    assert.match(result.text, /扫描会话：\*\*3\*\* 个/)
    assert.match(result.text, /新增建议：\*\*2\*\* 条/)
    assert.match(result.text, /报告：`/)
    assert.match(result.text, /异常：读取会话失败 1 个/)

    // subagent session was filtered before any read; broken one was tolerated.
    assert.ok(harness.state.readIds.includes('sess-good'))
    assert.ok(harness.state.readIds.includes('sess-second'))
    assert.ok(harness.state.readIds.includes('sess-broken'))
    assert.equal(harness.state.readIds.includes('sess-sub'), false)
    // excerpt reuse for sess-good, LLM facet only for sess-second.
    assert.equal(harness.state.prompts.filter((item) => item.toolName === 'bk_dream_facet').length, 1)

    const reports = listReports(harness.dreamRoot)
    assert.equal(reports.length, 1)
    const report = readFileSync(join(harness.dreamRoot, 'reports', reports[0]), 'utf-8')
    assert.match(report, /^# bk-dream 分析报告/)
    for (const heading of ['## 概览', '## 关于你', '## 偏见雷达', '## 碰撞', '## 上次建议回顾', '## 建议']) {
      assert.match(report, new RegExp(heading))
    }
    assert.match(report, /你习惯先复现问题/)
    assert.match(report, /提交前跑测试/)
    assert.match(report, /首次分析或历史建议均未回顾过/)

    const ledger1 = readJson(join(harness.dreamRoot, 'suggestions.json'))
    assert.equal(ledger1.length, 2)
    assert.ok(ledger1.every((entry) => entry.status === 'pending'))
    assert.equal(new Set(ledger1.map((entry) => entry.id)).size, 2)

    const landing = readFileSync(join(harness.dreamRoot, 'landing-last.md'), 'utf-8')
    assert.match(landing, /使用 pnpm/)
    assert.match(landing, /先复现再修复/)

    const profile = readJson(join(harness.dreamRoot, 'profile.json'))
    assert.match(profile.portrait, /先复现问题/)
    assert.deepEqual(profile.biases, ['过早下结论'])

    const stats = readJson(join(harness.dreamRoot, 'stats.json'))
    assert.equal(stats.lastAnalyzeSessionCount, 3)
    assert.equal(typeof stats.lastAnalyzeAt, 'string')

    // ── second run: review resolves one, default-vetoes the other, advises C ─
    harness.state.reviews = [
      { id: ledger1[0].id, status: 'resolved', note: '用户已落实：AGENTS.md 新增该规则' },
      { id: ledger1[1].id, status: 'persisted', note: '同类工具错误仍有 1 次' },
    ]
    harness.state.advisorBatches.push([SUGGESTION_C])

    const result2 = await harness.command.handler({ agent: { session: harness.session }, rawInput: 'analyze' })
    assert.equal(result2.kind, 'success', result2.text)
    assert.match(result2.text, /回顾历史建议：\*\*2\*\* 条（已生效 1 \/ 默认否决 1）/)
    assert.match(result2.text, /新增建议：\*\*1\*\* 条/)

    const ledger2 = readJson(join(harness.dreamRoot, 'suggestions.json'))
    const byId = new Map(ledger2.map((entry) => [entry.id, entry]))
    assert.equal(byId.get(ledger1[0].id).status, 'resolved')
    assert.equal(byId.get(ledger1[0].id).note, '用户已落实：AGENTS.md 新增该规则')
    assert.equal(byId.get(ledger1[1].id).status, 'rejected')
    assert.match(byId.get(ledger1[1].id).note, /一个周期未生效，默认否决（回顾判定：persisted/)
    assert.equal(ledger2.length, 3)
    const pending = ledger2.filter((entry) => entry.status === 'pending')
    assert.equal(pending.length, 1)
    assert.equal(pending[0].title, '创建调试 skill')

    // The advisor must have received the layered history (terminal titles only).
    const advisorPrompts = harness.state.prompts.filter((item) => item.toolName === 'bk_dream_advisor')
    assert.equal(advisorPrompts.length, 2)
    assert.match(advisorPrompts[1].prompt, /RESOLVED\/REJECTED/)
    assert.match(advisorPrompts[1].prompt, /提交前跑测试/)
    assert.match(advisorPrompts[1].prompt, /CURRENT LANDING SPOT STATE/)
    assert.match(advisorPrompts[1].prompt, /使用 pnpm/)

    const reviewPrompts = harness.state.prompts.filter((item) => item.toolName === 'bk_dream_review')
    assert.equal(reviewPrompts.length, 1)
    assert.match(reviewPrompts[0].prompt, /LANDING SPOT AT PROPOSAL TIME/)

    const reports2 = listReports(harness.dreamRoot)
    assert.equal(reports2.length, 2)
    const reportContents = reports2.map((name) => readFileSync(join(harness.dreamRoot, 'reports', name), 'utf-8'))
    const latest = reportContents.find((content) => content.includes('### 已否决'))
    assert.ok(latest, 'second report has a rejected group')
    assert.match(latest, /### 已生效/)
    assert.match(latest, /用户已落实：AGENTS.md 新增该规则/)
    assert.match(latest, /一个周期未生效，默认否决/)

    // ── reject: single hit with reason, then no open suggestions ────────────
    const rejectId = pending[0].id
    const rejected = await harness.command.handler({ agent: { session: harness.session }, rawInput: `reject ${rejectId} 不需要` })
    assert.equal(rejected.kind, 'success', rejected.text)
    assert.match(rejected.text, /已否决/)

    const ledger3 = readJson(join(harness.dreamRoot, 'suggestions.json'))
    const rejectedEntry = ledger3.find((entry) => entry.id === rejectId)
    assert.equal(rejectedEntry.status, 'rejected')
    assert.equal(rejectedEntry.note, '用户否决：不需要')

    const nothing = await harness.command.handler({ agent: { session: harness.session }, rawInput: 'reject' })
    assert.equal(nothing.kind, 'success')
    assert.match(nothing.text, /没有可否决的建议/)

    const stale = await harness.command.handler({ agent: { session: harness.session }, rawInput: `reject ${ledger1[0].id}` })
    assert.equal(stale.kind, 'error')
    assert.match(stale.text, /没有匹配/)

    assert.ok(existsSync(join(harness.dreamRoot, 'reports')))
  } finally {
    harness.restore()
  }
})

test('analyze degrades gracefully when every model call fails', async () => {
  const failingStream = async function* stream() {
    throw new Error('provider unavailable')
  }
  const harness = createHarness({ stream: failingStream })
  try {
    const result = await harness.command.handler({ agent: { session: harness.session }, rawInput: 'analyze' })
    assert.equal(result.kind, 'success', result.text)
    assert.match(result.text, /新增建议：\*\*0\*\* 条/)
    assert.match(result.text, /画像：未生成（保留旧画像）/)

    const reports = listReports(harness.dreamRoot)
    assert.equal(reports.length, 1)
    const report = readFileSync(join(harness.dreamRoot, 'reports', reports[0]), 'utf-8')
    assert.match(report, /## 本轮异常/)
    assert.match(report, /facet 提取失败 1 个会话/)
    assert.match(report, /新建议生成失败/)
    assert.match(report, /画像生成失败（保留旧画像）/)
    assert.match(report, /生成失败或无建议/)

    // Ledger is still written (empty) and no stale profile overwrite happens.
    assert.deepEqual(readJson(join(harness.dreamRoot, 'suggestions.json')), [])
    assert.equal(existsSync(join(harness.dreamRoot, 'profile.json')), false)
    // Stats still record the analysis attempt.
    assert.equal(readJson(join(harness.dreamRoot, 'stats.json')).lastAnalyzeSessionCount, 3)
  } finally {
    harness.restore()
  }
})

test('reject without arguments lists the open suggestions', async () => {
  const harness = createHarness()
  try {
    await harness.command.handler({ agent: { session: harness.session }, rawInput: 'analyze' })
    const listed = await harness.command.handler({ agent: { session: harness.session }, rawInput: 'reject' })
    assert.equal(listed.kind, 'success')
    assert.match(listed.text, /可否决的建议/)
    assert.match(listed.text, /提交前跑测试/)
    assert.match(listed.text, /先写复现步骤再跑测试/)

    const ambiguous = await harness.command.handler({ agent: { session: harness.session }, rawInput: 'reject 跑测试' })
    assert.equal(ambiguous.kind, 'error')
    assert.match(ambiguous.text, /匹配多条/)
  } finally {
    harness.restore()
  }
})

test('analyze is single-flight: a concurrent call is refused while the first runs', async () => {
  const harness = createHarness()
  try {
    let release
    harness.state.hold = new Promise((resolve) => {
      release = resolve
    })
    const first = harness.command.handler({ agent: { session: harness.session }, rawInput: 'analyze' })
    await waitFor(() => harness.state.prompts.length > 0)
    const second = await harness.command.handler({ agent: { session: harness.session }, rawInput: 'analyze' })
    assert.equal(second.kind, 'error')
    assert.match(second.text, /已有分析任务在运行/)
    release()
    const firstResult = await first
    assert.equal(firstResult.kind, 'success', firstResult.text)
  } finally {
    harness.restore()
  }
})

test('computeAnalyzeDue compares the corpus size with the last analysis', async () => {
  const harness = createHarness()
  try {
    const base = {
      ctx: harness.fake.ctx,
      config: { analyzePromptAfter: 1 },
      store: { stats: { read: () => ({ lastAnalyzeSessionCount: 0 }) } },
    }
    const due = await computeAnalyzeDue(base)
    assert.equal(due.total, 3)
    assert.equal(due.fresh, 3)
    assert.equal(due.due, true)

    const quiet = await computeAnalyzeDue({ ...base, config: { analyzePromptAfter: 10 } })
    assert.equal(quiet.due, false)

    const alreadyAnalyzed = await computeAnalyzeDue({
      ...base,
      store: { stats: { read: () => ({ lastAnalyzeSessionCount: 3 }) } },
    })
    assert.equal(alreadyAnalyzed.fresh, 0)
    assert.equal(alreadyAnalyzed.due, false)
  } finally {
    harness.restore()
  }
})

