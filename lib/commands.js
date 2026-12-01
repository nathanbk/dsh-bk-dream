/**
 * `/bk-dream` command surface.
 *
 * DSH commands return plain text (`{ kind: 'success' | 'error', text }`); long
 * artifacts (reports, excerpts) stay on disk and the command returns a summary
 * plus the path. No command mutates the session log.
 * @module dsh-bk-dream/commands
 */
import { latestMarkdownFile, listMarkdownFiles, readMarkdownFile } from './api.js'
import { writeOverlay } from './config.js'
import { estimateEventsTokens } from './serialize.js'
import { initialCoveredSeq, readSessionSnapshot, resolveRoute } from './session-source.js'

const HELP = `**/bk-dream** — 后台会话总结与工作模式分析

- /bk-dream status                 查看统计、当前会话 backlog、上次错误
- /bk-dream summarize              手动立即总结当前会话（跳过阈值）
- /bk-dream analyze                扫描近期会话，生成工作模式报告
- /bk-dream report [文件|latest|list]  在对话中查看报告全文
- /bk-dream reject <id前缀|标题关键词> [理由]   否决一条建议
- /bk-dream on | off               开关自动总结（写入 config.json）

提示：安装 Web 版后，右侧栏的 **Dream** 标签可以直接阅读报告、查看分析进度（无需翻文件）。`

function normalizeVerb(rawInput) {
  const text = typeof rawInput === 'string' ? rawInput.trim() : ''
  if (text.length === 0) return { verb: 'status', rest: [] }
  const parts = text.split(/\s+/)
  return { verb: parts[0].toLowerCase(), rest: parts.slice(1) }
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

function formatNumber(value) {
  return Number.isInteger(value) ? value.toLocaleString('en-US') : String(value ?? 0)
}

function formatTime(iso) {
  if (typeof iso !== 'string') return '从未'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '从未'
  return date.toLocaleString()
}

async function backlogOf(runtime, session) {
  const snapshot = await readSessionSnapshot(runtime.ctx, session.id)
  const cursor = runtime.store.cursor.read(session.id)
  const sinceSeq = initialCoveredSeq({
    header: snapshot.header,
    inheritedEventCount: snapshot.inheritedEventCount,
    cursor,
  })
  const tokens = estimateEventsTokens(snapshot.events, sinceSeq)
  const route = resolveRoute(runtime.config, { session, events: snapshot.events, modelKey: 'summarizeModel' })
  return { tokens, sinceSeq, cursorSeq: cursor?.seq ?? null, route, eventCount: snapshot.events.length }
}

async function statusText(runtime, invocation) {
  const stats = runtime.store.stats.read()
  const lines = ['## bk-dream 状态', '']
  lines.push(`- 已总结：**${formatNumber(stats.sessionCount)}** 次 / 累计 **${formatNumber(stats.totalTokens)}** 估算 tokens`)
  lines.push(`- 上次总结：${formatTime(stats.lastSummaryAt)}${stats.lastSummaryFile ? `（${stats.lastSummaryFile}）` : ''}`)
  lines.push(`- 上次分析：${formatTime(stats.lastAnalyzeAt)}（当时覆盖 ${formatNumber(stats.lastAnalyzeSessionCount)} 个会话）`)
  lines.push(`- 自动总结：${runtime.config.passive ? '**已关闭**' : '开启'}；阈值 ${formatNumber(runtime.config.summarizeAfterTokens)} tokens/次，单次上限 ${formatNumber(runtime.config.maxChunkTokens)}`)
  lines.push(`- 数据目录：\`${runtime.paths.root}\``)
  const latestReport = latestMarkdownFile(runtime.paths.reports)
  if (latestReport) lines.push(`- 最新报告：\`${latestReport}\`（用 \`/bk-dream report\` 查看全文）`)
  else lines.push('- 最新报告：暂无（运行 `/bk-dream analyze` 生成）')

  const cursorCount = runtime.store.cursor.listIds().length
  lines.push(`- 已覆盖会话：${formatNumber(cursorCount)} 个；建议上次分析后新增 ${formatNumber(Math.max(0, cursorCount - stats.lastAnalyzeSessionCount))} 个（达到 ${formatNumber(runtime.config.analyzePromptAfter)} 个时适合分析）`)

  const session = invocation?.agent?.session
  if (session) {
    try {
      const backlog = await backlogOf(runtime, session)
      lines.push('')
      lines.push(`### 当前会话 \`${session.id}\``)
      lines.push(`- backlog：**${formatNumber(backlog.tokens)}** 估算 tokens（游标 seq ${backlog.cursorSeq ?? '无'}，已加载 ${formatNumber(backlog.eventCount)} 个事件）`)
      lines.push(`- 总结模型：${backlog.route ? `\`${backlog.route.provider}/${backlog.route.model}\`` : '**无可用路由**（跳过自动总结）'}`)
      lines.push(`- 后台任务：${runtime.inflight.has(session.id) ? '进行中' : '空闲'}`)
    } catch (error) {
      lines.push('')
      lines.push(`- 当前会话读取失败：${errorText(error)}`)
    }
  }

  if (runtime.lastError) lines.push('', `- 最近错误（${formatTime(new Date(runtime.lastErrorAt).toISOString())}）：${runtime.lastError}`)
  return lines.join('\n')
}

async function summarizeText(runtime, invocation) {
  const session = invocation?.agent?.session
  if (!session) return { kind: 'error', text: '无法确定当前会话，无法总结。' }
  if (typeof runtime.summarizeNow !== 'function') return { kind: 'error', text: '总结器未安装。' }
  const result = await runtime.summarizeNow({ session, signal: invocation.signal })
  if (result.kind === 'busy') return { kind: 'success', text: '已有总结任务在运行，稍后再试。' }
  if (result.kind === 'skipped') {
    const reasons = {
      'below-threshold': '没有达到阈值的对话',
      'empty-backlog': '没有可总结的消息',
      'no-route': '当前会话没有可用的模型路由（请先发送至少一条消息）',
    }
    return { kind: 'success', text: `未总结：${reasons[result.reason] ?? result.reason}。` }
  }
  return {
    kind: 'success',
    text: `已总结 **${formatNumber(result.rawTokens)}** tokens → \`${result.fileName}\`（模型 ${result.route.provider}/${result.route.model}）。`,
  }
}

async function analyzeText(runtime, invocation) {
  if (typeof runtime.runAnalyze !== 'function') {
    return { kind: 'error', text: '分析管线未启用（P2 尚未安装）。' }
  }
  const result = await runtime.runAnalyze({ agent: invocation?.agent, signal: invocation.signal })
  if (result.kind === 'success') {
    const hint = latestMarkdownFile(runtime.paths.reports)
    const suffix = hint
      ? `\n\n> 在右侧 **Dream** 标签查看完整报告，或在对话中输入 \`/bk-dream report\` 查看全文（\`${hint}\`）。`
      : ''
    return { ...result, text: `${result.text}${suffix}` }
  }
  return result
}

async function reportText(runtime, rest) {
  const query = rest.join(' ').trim()
  const files = listMarkdownFiles(runtime.paths.reports, 50)
  if (files.length === 0) {
    return { kind: 'error', text: '还没有分析报告，先运行 `/bk-dream analyze` 生成。' }
  }
  if (query === 'list') {
    const lines = files.slice(0, 10).map((entry, index) => `${index + 1}. \`${entry.file}\``)
    return { kind: 'success', text: `最近的报告：\n${lines.join('\n')}` }
  }
  let file = files[0].file
  if (query.length > 0 && query !== 'latest') {
    const exact = files.find((entry) => entry.file === query)
    const partial = exact ?? files.find((entry) => entry.file.includes(query))
    if (!partial) {
      const lines = files.slice(0, 5).map((entry) => `- \`${entry.file}\``)
      return { kind: 'error', text: `找不到报告「${query}」。最近的报告：\n${lines.join('\n')}` }
    }
    file = partial.file
  }
  const content = readMarkdownFile(runtime.paths.reports, file)
  if (content === undefined) return { kind: 'error', text: `读取报告失败：${file}` }
  return { kind: 'success', text: content }
}

async function rejectText(runtime, invocation, rest) {
  if (typeof runtime.rejectSuggestion !== 'function') {
    return { kind: 'error', text: '建议账本未启用（P2 尚未安装）。' }
  }
  const query = rest.join(' ').trim()
  return runtime.rejectSuggestion({ query })
}

async function toggleText(runtime, enabled) {
  writeOverlay(runtime.paths, { passive: !enabled })
  runtime.config.passive = !enabled
  runtime.store.log('info', `auto-summary ${enabled ? 'enabled' : 'disabled'} via /bk-dream`)
  return {
    kind: 'success',
    text: `自动总结已${enabled ? '开启' : '关闭'}（写入 \`${runtime.paths.configFile}\`）。`,
  }
}

/**
 * Install the `/bk-dream` command. Returns its disposer.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {ReturnType<import('./runtime.js').createRuntime>} runtime
 */
export function installCommands(ctx, runtime) {
  return ctx.commands.register({
    name: 'bk-dream',
    description: 'bk-dream：查看后台总结统计、手动总结、生成/查看工作模式分析报告',
    input: { hint: 'status | summarize | analyze | report [file] | reject <关键词> | on | off' },
    handler: async (invocation) => {
      const { verb, rest } = normalizeVerb(invocation?.rawInput)
      try {
        if (verb === 'status') return { kind: 'success', text: await statusText(runtime, invocation) }
        if (verb === 'summarize') return await summarizeText(runtime, invocation)
        if (verb === 'analyze') return await analyzeText(runtime, invocation)
        if (verb === 'report') return await reportText(runtime, rest)
        if (verb === 'reject') return await rejectText(runtime, invocation, rest)
        if (verb === 'on') return await toggleText(runtime, true)
        if (verb === 'off') return await toggleText(runtime, false)
        if (verb === 'help') return { kind: 'success', text: HELP }
        return { kind: 'error', text: `未知子命令 "${verb}"。\n\n${HELP}` }
      } catch (error) {
        runtime.recordError(error)
        return { kind: 'error', text: `bk_dream ${verb} 失败：${errorText(error)}` }
      }
    },
  })
}
