/**
 * Analyze pipeline orchestration (P2).
 *
 * Full flow: scan corpus → parse sessions → collect facets → aggregate →
 * review last round's ledger → advise → snapshot landing spots → dream profile →
 * render + persist report. Every LLM stage degrades gracefully: a failed stage
 * is recorded in the report's "本轮异常" section instead of aborting the run.
 *
 * Slots installed on the runtime (consumed by `lib/commands.js`):
 *  - `runtime.runAnalyze({ agent, signal }) → {kind:'success'|'error', text}`
 *  - `runtime.rejectSuggestion({ query }) → {kind:'success'|'error', text}`
 *  - `runtime.analyzeDue() → {due, fresh, threshold, total}`
 * @module dsh-bk-dream/analyze
 */
import { anySignal } from '../llm.js'
import {
  activeEntries,
  appendSuggestions,
  applyRejection,
  applyReviews,
  findSuggestion,
  planRejection,
  suggestionsToReview,
} from '../ledger.js'
import { listSessionRecords, readSessionSnapshot, resolveRoute, routeFromEvents } from '../session-source.js'
import { aggregateData } from './aggregate.js'
import { generateSuggestions } from './advisor.js'
import { generateDream, normalizeSamples } from './dream.js'
import { collectFacets } from './facets.js'
import { collectLandingSnapshot, refreshLanding } from './landing.js'
import { isAnalyzable, scanSessions, selectSessionRecords } from './scanner.js'
import { parseSessionMeta } from './parser.js'
import { renderReport, writeReport } from './report.js'
import { reviewSuggestions } from './review.js'

const ANALYZE_ABORT_MESSAGE = '分析已取消。'

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

function nowIso() {
  return new Date().toISOString()
}

/** cwd of the invoking session, falling back to the process cwd. */
export function resolveAnalyzeCwd(agent) {
  const session = agent?.session
  if (typeof session?.header?.cwd === 'string' && session.header.cwd.length > 0) return session.header.cwd
  if (typeof session?.cwd === 'string' && session.cwd.length > 0) return session.cwd
  return process.cwd()
}

/** Compact analyzed session count / locator for the command output. */
function renderAnalyzeSuccess({ scan, metas, data, reviewed, suggestions, dream, reportPath, failures }) {
  const resolved = reviewed.filter((entry) => entry.status === 'resolved').length
  const rejected = reviewed.filter((entry) => entry.status === 'rejected').length
  const lines = ['## 分析完成', '']
  lines.push(`- 扫描会话：**${scan.total}** 个（跳过子会话 ${scan.subagents} 个、空会话 ${scan.skippedEmpty} 个）`)
  lines.push(`- 可分析：**${metas.length}** 个；覆盖 **${data.totalHours}** 小时、**${data.topTools.reduce((sum, item) => sum + item.count, 0)}** 次工具调用`)
  if (reviewed.length > 0) {
    lines.push(`- 回顾历史建议：**${reviewed.length}** 条（已生效 ${resolved} / 默认否决 ${rejected}）`)
  } else {
    lines.push('- 回顾历史建议：无待回顾条目（首次分析或账本已清空）')
  }
  lines.push(`- 新增建议：**${suggestions?.length ?? 0}** 条`)
  lines.push(`- 画像：${dream ? '已更新' : '未生成（保留旧画像）'}`)
  lines.push(`- 报告：\`${reportPath}\``)
  if (failures.length > 0) lines.push(`- 异常：${failures.join('；')}`)
  return lines.join('\n')
}

/**
 * Run one full analysis. Single-flight via `runtime.analyzeState.running`.
 * @param {object} runtime plugin runtime
 * @param {{ agent?: any, signal?: AbortSignal }} [options]
 * @returns {Promise<{kind:'success'|'error', text:string}>}
 */
export async function runAnalyze(runtime, options = {}) {
  const { config, store, logger } = runtime
  const state = runtime.analyzeState
  if (state.running) return { kind: 'error', text: '已有分析任务在运行，请稍后再试。' }
  if (runtime.disposed) return { kind: 'error', text: '插件已卸载，无法分析。' }

  state.running = true
  state.startedAt = nowIso()
  state.startedAtMs = Date.now()
  state.lastError = undefined
  state.lastErrorAt = undefined
  runtime.setAnalyzeProgress('scan', '扫描最近会话…')
  const startedAt = Date.now()
  const abort = anySignal([runtime.lifecycleSignal, options.signal].filter(Boolean))

  try {
    store.log('info', `analyze: start (maxSessions=${config.maxSessions}, maxFacets=${config.maxFacets})`)
    const scan = await scanSessions(runtime.ctx, { maxSessions: config.maxSessions, signal: abort })
    if (scan.total === 0) {
      return { kind: 'error', text: '没有找到任何会话：暂无历史记录可分析。' }
    }
    runtime.setAnalyzeProgress('parse', `解析 ${scan.sessions.length} 个候选会话…`)

    // ── 1. parse candidate sessions into SessionMeta ────────────────────────
    let route = resolveRoute(config, { session: options.agent?.session, modelKey: 'analyzeModel' })
    const metas = []
    const failures = []
    let parseFailures = 0
    let parseIndex = 0
    for (const record of scan.sessions) {
      if (abort.aborted) throw abort.reason ?? new Error(ANALYZE_ABORT_MESSAGE)
      parseIndex += 1
      if (parseIndex % 5 === 0) {
        runtime.setAnalyzeProgress('parse', `解析会话 ${parseIndex}/${scan.sessions.length}…`)
      }
      try {
        const snapshot = await readSessionSnapshot(runtime.ctx, record.header.id)
        const header = snapshot.header && typeof snapshot.header === 'object' ? snapshot.header : record.header
        if (route === null) route = routeFromEvents(snapshot.events)
        const meta = parseSessionMeta({
          sessionId: record.header.id,
          header,
          events: snapshot.events,
          inheritedEventCount: snapshot.inheritedEventCount,
        })
        if (isAnalyzable(meta)) metas.push(meta)
      } catch (error) {
        parseFailures += 1
        logger.warn(`analyze: session ${record.header.id} skipped: ${errorText(error)}`)
      }
    }
    if (parseFailures > 0) failures.push(`读取会话失败 ${parseFailures} 个`)
    if (metas.length === 0) {
      return {
        kind: 'error',
        text: `没有可分析的会话（扫描 ${scan.total} 个，均未达到“时长 ≥1 分钟且用户消息 ≥2”）。`,
      }
    }
    if (route === null) {
      return {
        kind: 'error',
        text: '没有可用的模型路由：请配置 analyzeModel，或在当前会话先发送一条消息后重试。',
      }
    }
    store.log('info', `analyze: parsed ${metas.length}/${scan.total} sessions; route=${route.provider}/${route.model}`)

    // ── 2. landing snapshots (current + at last proposal) ──────────────────
    const cwd = resolveAnalyzeCwd(options.agent)
    const currentLanding = collectLandingSnapshot({ dshHome: runtime.dshHome, cwd })
    const previousLanding = store.landing.read()

    // ── 3. facets → aggregate ──────────────────────────────────────────────
    runtime.setAnalyzeProgress('facets', `提取摘要与元数据（${metas.length} 个会话）…`)
    const facetResult = await collectFacets(runtime, metas, {
      route,
      signal: abort,
      maxFacets: config.maxFacets,
    })
    if (facetResult.failed > 0) failures.push(`facet 提取失败 ${facetResult.failed} 个会话`)
    runtime.setAnalyzeProgress('aggregate', '聚合工作模式与摩擦信号…')
    const data = aggregateData(metas, facetResult.facets)

    // ── 4. review last round's ledger (gating) ─────────────────────────────
    runtime.setAnalyzeProgress('review', '回顾上一轮建议…')
    let ledger = store.suggestions.read()
    const toReview = suggestionsToReview(ledger)
    let reviewed = []
    if (toReview.length > 0) {
      const reviews = await reviewSuggestions(runtime, {
        data,
        entries: toReview,
        landing: currentLanding,
        snapshotAtProposal: previousLanding,
        route,
        signal: abort,
      })
      if (reviews === null) {
        failures.push('历史建议回顾失败（本轮不改动账本状态）')
      } else if (reviews.length > 0) {
        const applied = applyReviews(ledger, reviews, nowIso())
        ledger = applied.ledger
        reviewed = applied.reviewed
        store.log('info', `analyze: reviewed ${reviewed.length} suggestion(s)`)
      }
    }

    // ── 5. advisor → ledger append ─────────────────────────────────────────
    runtime.setAnalyzeProgress('advisor', '生成新的工作模式建议…')
    const suggestions = await generateSuggestions(runtime, {
      data,
      ledger,
      landingSpots: currentLanding,
      route,
      signal: abort,
    })
    if (suggestions === null) failures.push('新建议生成失败')
    else ledger = appendSuggestions(ledger, suggestions, nowIso())
    store.suggestions.write(ledger)

    // Snapshot AFTER proposing: this becomes "state at proposal time" next round.
    if (currentLanding.trim().length > 0) refreshLanding(runtime, { cwd })

    // ── 6. dream profile ───────────────────────────────────────────────────
    runtime.setAnalyzeProgress('dream', '生成画像与偏见雷达…')
    const samples = normalizeSamples(metas.flatMap((meta) => meta.userMessageSamples))
    const profile = store.profile.read()
    const dream = await generateDream(runtime, { data, samples, profile, route, signal: abort })
    if (dream === null) failures.push('画像生成失败（保留旧画像）')
    else {
      store.profile.write({
        updatedAt: nowIso(),
        portrait: dream.portrait,
        biases: dream.biases.map((bias) => bias.bias),
        collisions: dream.collisions,
      })
    }

    // ── 7. stats + report ──────────────────────────────────────────────────
    const finishedAt = new Date()
    await store.stats.update((stats) => ({
      ...stats,
      lastAnalyzeAt: finishedAt.toISOString(),
      lastAnalyzeSessionCount: scan.total,
    }))
    runtime.setAnalyzeProgress('report', '渲染报告并落盘…')
    const report = renderReport({
      data,
      suggestions,
      dream,
      reviewed,
      generatedAt: finishedAt,
      failures,
    })
    const written = writeReport(runtime.paths, report, finishedAt)
    state.lastReport = written.path
    state.finishedAt = finishedAt.toISOString()
    store.log('info', `analyze: done in ${Date.now() - startedAt}ms -> ${written.path}`)

    return {
      kind: 'success',
      text: renderAnalyzeSuccess({ scan, metas, data, reviewed, suggestions, dream, reportPath: written.path, failures }),
    }
  } catch (error) {
    state.lastError = errorText(error)
    state.lastErrorAt = Date.now()
    runtime.recordError(error)
    logger.error(`analyze failed: ${errorText(error)}`)
    if (abort.aborted) return { kind: 'error', text: ANALYZE_ABORT_MESSAGE }
    return { kind: 'error', text: `分析失败：${errorText(error)}` }
  } finally {
    state.running = false
    state.startedAt = undefined
    state.startedAtMs = undefined
    state.progress = null
  }
}

/**
 * `/bk-dream reject <id前缀|标题关键词> [理由]`.
 *
 * The command surface hands over the whole argument string, so the first token
 * is the matcher and the rest is the user's reason (same split as pi).
 * @param {object} runtime
 * @param {{ query?: string }} [options]
 */
export async function rejectSuggestion(runtime, options = {}) {
  const text = typeof options.query === 'string' ? options.query.trim() : ''
  const parts = text.length > 0 ? text.split(/\s+/) : []
  const query = parts[0] ?? ''
  const reason = parts.slice(1).join(' ')

  const ledger = runtime.store.suggestions.read()
  if (query.length === 0) {
    const open = activeEntries(ledger)
    if (open.length === 0) return { kind: 'success', text: '没有可否决的建议（全部已生效或已否决）。' }
    const list = open.map((entry) => `- ${entry.id} [${entry.status}] ${entry.title}`).join('\n')
    return {
      kind: 'success',
      text: `用法：/bk-dream reject <id前缀|标题关键词> [理由]。\n\n可否决的建议：\n${list}`,
    }
  }

  const plan = planRejection(ledger, query)
  if (plan.outcome === 'none') {
    return { kind: 'error', text: `没有匹配「${query}」的未结建议（终态建议无需否决）。` }
  }
  if (plan.outcome === 'multiple') {
    const list = plan.hits.map((entry) => `- ${entry.id} [${entry.status}] ${entry.title}`).join('\n')
    return { kind: 'error', text: `「${query}」匹配多条，请用更精确的 id：\n${list}` }
  }
  if (plan.outcome !== 'ok' || !plan.entry) {
    const hits = findSuggestion(ledger, query)
    return { kind: 'error', text: `「${query}」匹配异常（${hits.length} 条），请重试。` }
  }

  const entry = plan.entry
  const note = reason.length > 0 ? `用户否决：${reason}` : '用户否决'
  await runtime.store.suggestions.update((entries) => applyRejection(entries, entry.id, { note, now: nowIso() }))
  runtime.store.log('info', `analyze: suggestion rejected via command: ${entry.id} (${reason || 'no reason'})`)
  return {
    kind: 'success',
    text: `已否决 [${entry.id}] ${entry.title}${reason.length > 0 ? `（${reason}）` : ''}——不再回顾，后续分析不会再提。`,
  }
}

/** True when enough new sessions have appeared since the last analysis. */
export async function computeAnalyzeDue(runtime) {
  const records = await listSessionRecords(runtime.ctx)
  const threshold = runtime.config.analyzePromptAfter
  const stats = runtime.store.stats.read()
  const total = selectSessionRecords(records).total
  const fresh = Math.max(0, total - stats.lastAnalyzeSessionCount)
  return { due: fresh >= threshold, fresh, threshold, total }
}

/**
 * Install the analyzer slots. Returns a disposer that clears them.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {ReturnType<import('../runtime.js').createRuntime>} runtime
 */
export function installAnalyzer(ctx, runtime) {
  runtime.runAnalyze = (options) => runAnalyze(runtime, options)
  runtime.rejectSuggestion = (options) => rejectSuggestion(runtime, options)
  runtime.analyzeDue = () => computeAnalyzeDue(runtime)
  void ctx

  return () => {
    runtime.runAnalyze = undefined
    runtime.rejectSuggestion = undefined
    runtime.analyzeDue = undefined
  }
}
