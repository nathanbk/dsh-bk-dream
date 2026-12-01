/**
 * dsh-bk-dream — Web panel for the right Sidebar (host module: `dsh-bk-dream`).
 *
 * The Host half already exposes a read-only JSON API under `/bk-dream/api`
 * (status / report / excerpt). This browser half is the panel users read it in:
 * a status strip with live analysis animation, the newest report rendered as
 * markdown (React elements, never markup injection), a report picker, a
 * refresh control, and the recent excerpts with an inline full-text viewer.
 *
 * Conventions: a single hand-written file, no build step, no external
 * dependencies. React comes from the Host's client module table through
 * `require('react')`; everything else is plain DOM-free React elements plus one
 * `<style>` tag rendered inside the panel root.
 */
window.__ModuleLoader__.load({
  id: 'dsh-bk-dream',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect } = React

    /** Locale namespace for this panel's copy. */
    const NS = 'bkDream'
    /** This package's identity in the tab system (also the slot key). */
    const ID = 'dsh-bk-dream'
    /** The page kind this package owns. */
    const KIND = 'bk-dream'
    /** Guide-page entry identity. */
    const GUIDE_ID = 'dream'
    /** Same-origin JSON endpoints served by the Host half. */
    const API_STATUS = '/bk-dream/api/status'
    const API_REPORT = '/bk-dream/api/report'
    const API_EXCERPT = '/bk-dream/api/excerpt'
    /** Poll interval while an analysis is running. */
    const POLL_ACTIVE_MS = 1000
    /** Poll interval while nothing is running. */
    const POLL_IDLE_MS = 5000
    /** Longest markdown source the renderer will expand in one pass. */
    const MAX_RENDER_CHARS = 200000
    /** Excerpts listed before the section just says how many more exist. */
    const MAX_EXCERPT_ITEMS = 12

    /* ------------------------------------------------------------------ */
    /* Host-provided stage keys → human labels. Unknown keys pass through,  */
    /* so a Host that adds a stage needs no change here.                    */
    /* ------------------------------------------------------------------ */

    const STAGE_LABELS = {
      start: '准备',
      scan: '扫描会话',
      scanner: '扫描会话',
      parse: '解析会话',
      parser: '解析会话',
      facet: '提取摘录',
      facets: '提取摘录',
      aggregate: '聚合统计',
      landing: '采集落点',
      ledger: '整理建议账本',
      review: '回顾上轮建议',
      advisor: '生成建议',
      dream: '构建画像',
      report: '渲染报告',
      summarize: '总结对话',
      done: '收尾',
    }

    /* ------------------------------------------------------------------ */
    /* Copy. `t` comes from the Host locale service; registered below.      */
    /* ------------------------------------------------------------------ */

    const ZH = {
      tabTitle: 'Dream',
      guideTitle: 'Dream 报告',
      guideDescription: '会话总结与工作模式分析报告',
      guideA11y: '打开 Dream 报告',
      refresh: '刷新',
      refreshHint: '重新读取状态与报告',
      statSessions: '已总结',
      statTokens: '累计 tokens',
      statLastSummary: '上次总结',
      statLastAnalyze: '上次分析',
      timesUnit: '次',
      llmCalls: 'LLM 调用',
      llmFailures: '失败',
      never: '从未',
      running: '分析中',
      runningHint: '分析进行中，完成后报告会自动刷新',
      elapsed: '耗时',
      passive: '被动模式',
      passiveHint: '自动总结已关闭（passive），只有手动命令会运行',
      statusError: '状态接口不可用',
      retry: '重试',
      reportSection: '报告',
      reportSelectA11y: '选择要查看的报告',
      reportEmptyTitle: '还没有分析报告',
      reportEmptyHint: '在输入框运行 /bk-dream analyze 生成第一份报告',
      reportEmptyRunning: '分析完成后，报告会自动出现在这里',
      reportLoading: '正在加载报告…',
      reportFailed: '报告加载失败',
      reportTooLarge: '报告过长，仅显示前 200000 字符',
      analyzeHint: '在输入框运行 /bk-dream analyze 生成新报告',
      excerptSection: '最近摘录',
      countUnit: '条',
      excerptEmptyTitle: '还没有摘录',
      excerptEmptyHint: '会话达到总结阈值后，摘录会自动出现在这里',
      excerptLoading: '正在加载摘录…',
      excerptFailed: '摘录加载失败',
      excerptBack: '返回列表',
      lastError: '上次分析失败',
      a11yRoot: 'Dream：会话总结与工作模式分析',
      metaDate: '时间',
      metaProject: '项目',
      metaTokens: 'tokens',
      metaSession: '会话',
      metaSummarizer: '总结器',
    }

    const EN = {
      tabTitle: 'Dream',
      guideTitle: 'Dream report',
      guideDescription: 'Session summaries and working-pattern analysis',
      guideA11y: 'Open the Dream report',
      refresh: 'Refresh',
      refreshHint: 'Read the status and the report again',
      statSessions: 'Summaries',
      statTokens: 'Total tokens',
      statLastSummary: 'Last summary',
      statLastAnalyze: 'Last analysis',
      timesUnit: '×',
      llmCalls: 'LLM calls',
      llmFailures: 'failures',
      never: 'never',
      running: 'Analyzing',
      runningHint: 'Analysis is running; the report refreshes when it finishes',
      elapsed: 'elapsed',
      passive: 'passive',
      passiveHint: 'Automatic summaries are off (passive); only manual commands run',
      statusError: 'Status API unavailable',
      retry: 'Retry',
      reportSection: 'Report',
      reportSelectA11y: 'Choose a report to read',
      reportEmptyTitle: 'No analysis report yet',
      reportEmptyHint: 'Run /bk-dream analyze in the composer to generate the first one',
      reportEmptyRunning: 'The report appears here as soon as the run finishes',
      reportLoading: 'Loading report…',
      reportFailed: 'Could not load the report',
      reportTooLarge: 'Report is long; only the first 200000 characters are shown',
      analyzeHint: 'Run /bk-dream analyze in the composer to produce a new report',
      excerptSection: 'Recent excerpts',
      countUnit: '',
      excerptEmptyTitle: 'No excerpts yet',
      excerptEmptyHint: 'Excerpts appear automatically once a session crosses the summary threshold',
      excerptLoading: 'Loading excerpt…',
      excerptFailed: 'Could not load the excerpt',
      excerptBack: 'Back to list',
      lastError: 'Last analysis failed',
      a11yRoot: 'Dream: session summaries and working-pattern analysis',
      metaDate: 'time',
      metaProject: 'project',
      metaTokens: 'tokens',
      metaSession: 'session',
      metaSummarizer: 'summarizer',
    }

    /* ------------------------------------------------------------------ */
    /* Styles: theme tokens only, scoped under dshbd-.                     */
    /* ------------------------------------------------------------------ */

    const CSS = `
.dshbd-root { --dshbd-ink: var(--dsw-alias-label-primary, #1f2328); --dshbd-ink-2: var(--dsw-alias-label-secondary, #57606a);
  --dshbd-ink-3: var(--dsw-alias-label-tertiary, #8c959f); --dshbd-bg: var(--dsw-alias-bg-layer-1, #ffffff);
  --dshbd-bg-2: var(--dsw-alias-bg-layer-2, #f6f8fa); --dshbd-line: var(--dsw-alias-border-l1, #d8dee4);
  --dshbd-line-2: var(--dsw-alias-border-l2, #d0d7de); --dshbd-accent: var(--dsw-alias-brand-primary, #4f7cff);
  --dshbd-warn: var(--dsw-alias-state-warn-primary, #9a6700); --dshbd-error: var(--dsw-alias-state-error-primary, #cf222e);
  --dshbd-hover: var(--dsw-alias-interactive-bg-hover, var(--dshbd-bg-2));
  box-sizing: border-box; display: flex; flex-direction: column; height: 100%; width: 100%; min-width: 0; min-height: 0;
  overflow: hidden; color: var(--dshbd-ink); font-family: inherit; font-size: 12.5px; line-height: 1.5;
  -webkit-font-smoothing: antialiased; }
.dshbd-root *, .dshbd-root *::before, .dshbd-root *::after { box-sizing: border-box; }
.dshbd-bar { flex: none; display: flex; align-items: center; gap: 6px; height: 32px; padding: 0 10px;
  border-bottom: 1px solid var(--dshbd-line); min-width: 0; }
.dshbd-bar-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--dshbd-ink-3); }
.dshbd-bar-dot.is-live { background: var(--dshbd-accent); animation: dshbd-pulse 1.1s ease-in-out infinite; }
.dshbd-bar-title { flex: none; font-size: 12.5px; font-weight: 600; letter-spacing: .2px; }
.dshbd-badge { flex: none; font-size: 10px; line-height: 1; padding: 3px 6px; border-radius: 999px;
  color: var(--dshbd-ink-2); border: 1px solid var(--dshbd-line); background: var(--dshbd-bg-2); }
.dshbd-bar-spacer { flex: 1 1 auto; min-width: 4px; }
.dshbd-bar-meta { flex: none; font-size: 10.5px; color: var(--dshbd-ink-3); font-variant-numeric: tabular-nums; }
.dshbd-btn { flex: none; height: 24px; padding: 0 9px; border: 1px solid var(--dshbd-line); border-radius: 7px;
  background: var(--dshbd-bg); color: var(--dshbd-ink-2); font: inherit; font-size: 11.5px; font-weight: 600;
  white-space: nowrap; cursor: pointer; }
.dshbd-btn:hover { background: var(--dshbd-hover); border-color: var(--dshbd-line-2); }
.dshbd-btn:focus-visible { outline: 2px solid var(--dshbd-accent); outline-offset: 1px; }
.dshbd-stats { flex: none; display: grid; grid-template-columns: 1fr 1fr; gap: 6px; padding: 8px 10px 10px; }
.dshbd-stat { min-width: 0; padding: 5px 8px; border: 1px solid var(--dshbd-line); border-radius: 8px;
  background: var(--dshbd-bg-2); }
.dshbd-stat-label { font-size: 10px; line-height: 1.4; color: var(--dshbd-ink-3); white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis; }
.dshbd-stat-value { font-size: 12.5px; line-height: 1.5; font-weight: 600; font-variant-numeric: tabular-nums;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dshbd-live { flex: none; display: flex; flex-direction: column; gap: 7px; margin: 0 10px 10px; padding: 8px 10px 9px;
  border: 1px solid var(--dshbd-line); border-left: 2px solid var(--dshbd-accent); border-radius: 8px;
  background: var(--dshbd-bg-2); }
.dshbd-live-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.dshbd-live-text { flex: 1 1 auto; min-width: 0; }
.dshbd-live-title { font-size: 12px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dshbd-live-msg { font-size: 10.5px; color: var(--dshbd-ink-3); white-space: nowrap; overflow: hidden;
  text-overflow: ellipsis; }
.dshbd-live-time { flex: none; font-size: 11px; color: var(--dshbd-ink-2); font-variant-numeric: tabular-nums; }
.dshbd-spinner { flex: none; width: 13px; height: 13px; border-radius: 50%; border: 2px solid var(--dshbd-line-2);
  border-top-color: var(--dshbd-accent); animation: dshbd-spin .8s linear infinite; }
.dshbd-bar-wrap { position: relative; height: 3px; border-radius: 999px; background: var(--dshbd-line);
  overflow: hidden; }
.dshbd-bar-fill { position: absolute; top: 0; bottom: 0; left: 0; width: 34%; border-radius: 999px;
  background: var(--dshbd-accent); animation: dshbd-slide 1.25s ease-in-out infinite; }
.dshbd-error, .dshbd-warn { flex: none; display: flex; align-items: flex-start; gap: 6px; margin: 0 10px 10px;
  padding: 6px 8px; border: 1px solid var(--dshbd-line); border-radius: 8px; font-size: 11px; line-height: 1.45;
  color: var(--dshbd-ink-2); background: var(--dshbd-bg-2); }
.dshbd-error { border-color: var(--dshbd-error); }
.dshbd-warn { border-color: var(--dshbd-warn); }
.dshbd-error-text { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.dshbd-report { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column;
  border-top: 1px solid var(--dshbd-line); }
.dshbd-head { flex: none; display: flex; align-items: center; gap: 6px; min-width: 0; padding: 7px 10px 5px; }
.dshbd-head-title { flex: none; font-size: 11px; font-weight: 600; color: var(--dshbd-ink-2); }
.dshbd-head-meta { flex: 0 1 auto; margin-left: auto; min-width: 0; font-size: 10.5px;
  color: var(--dshbd-ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dshbd-select { flex: 1 1 auto; min-width: 0; height: 24px; padding: 0 6px; border: 1px solid var(--dshbd-line);
  border-radius: 7px; background: var(--dshbd-bg); color: var(--dshbd-ink); font: inherit; font-size: 11.5px;
  cursor: pointer; }
.dshbd-select:focus-visible { outline: 2px solid var(--dshbd-accent); outline-offset: 1px; }
.dshbd-report-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden;
  padding: 0 10px 12px; scrollbar-width: thin; }
.dshbd-progress { display: flex; flex-direction: column; gap: 8px; margin: 8px 0 0; padding: 10px 11px;
  border: 1px solid var(--dshbd-line); border-left: 2px solid var(--dshbd-accent); border-radius: 8px;
  background: var(--dshbd-bg-2); }
.dshbd-progress-head { display: flex; align-items: center; gap: 7px; min-width: 0; }
.dshbd-progress-title { flex: 1 1 auto; min-width: 0; font-size: 12px; font-weight: 600; white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis; }
.dshbd-progress-time { flex: none; font-size: 10.5px; color: var(--dshbd-ink-2); font-variant-numeric: tabular-nums; }
.dshbd-progress-msg { font-size: 11px; color: var(--dshbd-ink-2); overflow-wrap: anywhere; }
.dshbd-progress-hint { font-size: 10px; color: var(--dshbd-ink-3); }
.dshbd-empty { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; padding: 14px 2px; }
.dshbd-empty-title { font-size: 12.5px; font-weight: 600; }
.dshbd-empty-hint { font-size: 11px; color: var(--dshbd-ink-3); line-height: 1.5; overflow-wrap: anywhere; }
.dshbd-empty-code { font: 11.5px/1 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; padding: 4px 7px;
  border: 1px solid var(--dshbd-line); border-radius: 6px; background: var(--dshbd-bg-2); }
.dshbd-loading { padding: 10px 2px; font-size: 11px; color: var(--dshbd-ink-3); }
.dshbd-hintbar { flex: none; padding: 0 10px 7px; font-size: 10px; line-height: 1.4;
  color: var(--dshbd-ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dshbd-md { font-size: 13px; line-height: 1.7; overflow-wrap: anywhere; }
.dshbd-md-h { margin: 14px 0 6px; font-weight: 600; line-height: 1.4; }
.dshbd-md-h:first-child { margin-top: 2px; }
.dshbd-md-h1 { font-size: 15px; }
.dshbd-md-h2 { font-size: 13.5px; }
.dshbd-md-h3 { font-size: 13px; }
.dshbd-md-h4 { font-size: 12.5px; color: var(--dshbd-ink-2); }
.dshbd-p { margin: 0 0 8px; }
.dshbd-ul { margin: 0 0 8px; padding-left: 17px; }
.dshbd-li { margin: 2px 0; }
.dshbd-strong { font-weight: 600; }
.dshbd-inline-code { font: 11.5px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  padding: 1px 4px; border: 1px solid var(--dshbd-line); border-radius: 4px; background: var(--dshbd-bg-2);
  overflow-wrap: anywhere; }
.dshbd-pre { margin: 8px 0; padding: 8px 10px; max-width: 100%; overflow-x: auto; border: 1px solid var(--dshbd-line);
  border-radius: 6px; background: var(--dshbd-bg-2); }
.dshbd-code { font: 11.5px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre; }
.dshbd-link { color: var(--dshbd-accent); text-decoration: none; overflow-wrap: anywhere; }
.dshbd-link:hover { text-decoration: underline; }
.dshbd-link-plain { color: var(--dshbd-ink-2); text-decoration: underline dotted; }
.dshbd-quote { margin: 0 0 8px; padding: 2px 0 2px 10px; border-left: 2px solid var(--dshbd-line-2);
  color: var(--dshbd-ink-2); }
.dshbd-hr { margin: 10px 0; border: 0; border-top: 1px solid var(--dshbd-line); }
.dshbd-muted { color: var(--dshbd-ink-3); font-size: 11px; }
.dshbd-meta { display: flex; flex-wrap: wrap; gap: 3px 10px; margin: 2px 0 10px; padding: 6px 8px;
  border: 1px solid var(--dshbd-line); border-radius: 7px; background: var(--dshbd-bg-2); }
.dshbd-meta-item { font-size: 10px; color: var(--dshbd-ink-3); overflow-wrap: anywhere; }
.dshbd-meta-key { color: var(--dshbd-ink-2); font-weight: 600; margin-right: 3px; }
.dshbd-excerpts { flex: 0 0 auto; display: flex; flex-direction: column; min-height: 0; max-height: 42%;
  border-top: 1px solid var(--dshbd-line); }
.dshbd-excerpts.is-open { max-height: 62%; }
.dshbd-excerpt-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden;
  padding: 0 10px 10px; scrollbar-width: thin; }
.dshbd-excerpt-item { display: flex; flex-direction: column; gap: 2px; width: 100%; margin: 0 0 6px;
  padding: 6px 8px; text-align: left; color: var(--dshbd-ink); background: var(--dshbd-bg-2);
  border: 1px solid var(--dshbd-line); border-radius: 8px; font: inherit; cursor: pointer; }
.dshbd-excerpt-item:hover { border-color: var(--dshbd-line-2); background: var(--dshbd-hover); }
.dshbd-excerpt-item:focus-visible { outline: 2px solid var(--dshbd-accent); outline-offset: 1px; }
.dshbd-excerpt-name { font-size: 11.5px; font-weight: 600; font-variant-numeric: tabular-nums;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dshbd-excerpt-meta { font-size: 10px; color: var(--dshbd-ink-3); }
.dshbd-excerpt-more { padding: 2px 2px 8px; font-size: 10px; color: var(--dshbd-ink-3); }
.dshbd-back { flex: none; height: 22px; padding: 0 8px; border: 1px solid var(--dshbd-line); border-radius: 7px;
  background: var(--dshbd-bg); color: var(--dshbd-ink-2); font: inherit; font-size: 11px; font-weight: 600;
  white-space: nowrap; cursor: pointer; }
.dshbd-back:hover { background: var(--dshbd-hover); }
.dshbd-back:focus-visible { outline: 2px solid var(--dshbd-accent); outline-offset: 1px; }
.dshbd-chip { display: contents; }
.dshbd-chip-label { font-size: 12px; }
.dshbd-guide-entry { box-sizing: border-box; width: 100%; min-height: 56px; display: flex; align-items: center;
  gap: 14px; padding: 14px 20px; text-align: left; font: inherit; cursor: pointer;
  color: var(--dsw-alias-label-primary, #1f2328); background: var(--dsw-alias-bg-layer-1, #ffffff);
  border: .5px solid var(--dsw-alias-border-l3, #d0d7de);
  border-radius: var(--dsl-guide-entry-radius, 16px); }
.dshbd-guide-entry:hover { background: var(--dsw-alias-interactive-bg-hover, #f6f8fa); }
.dshbd-guide-entry:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #4f7cff);
  outline-offset: 1px; }
.dshbd-guide-entry:disabled { cursor: default; opacity: .6; }
.dshbd-guide-icon { flex: none; width: 26px; height: 26px; display: flex; align-items: center;
  justify-content: center; color: var(--dsw-alias-label-secondary, #57606a); }
.dshbd-guide-text { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.dshbd-guide-title { font-size: 14px; line-height: 1.4; white-space: nowrap; overflow: hidden;
  text-overflow: ellipsis; }
.dshbd-guide-desc { font-size: 11px; line-height: 1.4; color: var(--dsw-alias-label-tertiary, #8c959f);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dshbd-guide-cta { flex: none; font-size: 13px; color: var(--dsw-alias-label-tertiary, #8c959f); }
@keyframes dshbd-spin { to { transform: rotate(360deg); } }
@keyframes dshbd-pulse { 0%, 100% { opacity: .35; } 50% { opacity: 1; } }
@keyframes dshbd-slide { 0% { transform: translateX(-110%); } 100% { transform: translateX(330%); } }
@media (prefers-reduced-motion: reduce) {
  .dshbd-spinner { animation: none; }
  .dshbd-bar-dot.is-live { animation: none; }
  .dshbd-bar-fill { animation: none; width: 100%; opacity: .4; }
}
`

    /* ------------------------------------------------------------------ */
    /* Formatting helpers (pure; also exercised by the offline test).       */
    /* ------------------------------------------------------------------ */

    /** @param {string} value @returns {string} two-digit number */
    function pad2(value) {
      return String(value).padStart(2, '0')
    }

    /**
     * Read an epoch timestamp from the Host payload. Accepts numbers and ISO
     * strings; anything else is unavailable.
     * @param {unknown} value
     * @returns {number | null} epoch milliseconds
     */
    function parseTimestamp(value) {
      if (typeof value === 'number' && Number.isFinite(value)) return value
      if (typeof value === 'string') {
        const trimmed = value.trim()
        if (trimmed === '') return null
        if (/^\d+$/.test(trimmed)) {
          const numeric = Number(trimmed)
          return Number.isFinite(numeric) ? numeric : null
        }
        const parsed = Date.parse(trimmed)
        return Number.isFinite(parsed) ? parsed : null
      }
      return null
    }

    /** @param {unknown} value @returns {string} `MM-DD HH:mm`, `YYYY-MM-DD HH:mm` across years, or `—` */
    function formatDateTime(value) {
      const ms = parseTimestamp(value)
      if (ms === null) return '—'
      const date = new Date(ms)
      const sameYear = date.getFullYear() === new Date().getFullYear()
      const day = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
      const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
      return sameYear ? `${day} ${time}` : `${date.getFullYear()}-${day} ${time}`
    }

    /** @param {number} ms @returns {string} `HH:mm:ss` clock text */
    function formatClock(ms) {
      const date = new Date(Number.isFinite(ms) ? ms : Date.now())
      return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
    }

    /** @param {unknown} value @returns {string} `mm:ss`, or `h:mm:ss` past an hour */
    function formatElapsed(value) {
      const total = Math.max(0, Math.floor(Number(value) || 0) / 1000)
      const seconds = Math.floor(total % 60)
      const minutes = Math.floor((total / 60) % 60)
      const hours = Math.floor(total / 3600)
      return hours > 0 ? `${hours}:${pad2(minutes)}:${pad2(seconds)}` : `${pad2(minutes)}:${pad2(seconds)}`
    }

    /** @param {unknown} value @returns {string} compact token count, e.g. `12.3k` */
    function formatTokens(value) {
      const numeric = Number(value)
      if (!Number.isFinite(numeric) || numeric < 0) return '—'
      if (numeric < 1000) return String(Math.round(numeric))
      if (numeric < 1000000) {
        const thousands = numeric / 1000
        return `${thousands < 10 ? thousands.toFixed(1) : thousands.toFixed(0)}k`
      }
      return `${(numeric / 1000000).toFixed(1)}m`
    }

    /** @param {unknown} value @returns {string} human byte size */
    function formatBytes(value) {
      const numeric = Number(value)
      if (!Number.isFinite(numeric) || numeric < 0) return '—'
      if (numeric < 1024) return `${Math.round(numeric)} B`
      if (numeric < 1024 * 1024) return `${(numeric / 1024).toFixed(1)} KB`
      return `${(numeric / (1024 * 1024)).toFixed(1)} MB`
    }

    /** @param {unknown} value @returns {string} integer or `—` */
    function formatInt(value) {
      const numeric = Number(value)
      return Number.isFinite(numeric) && numeric >= 0 ? String(Math.trunc(numeric)) : '—'
    }

    /**
     * Pretty label for an artifact file name: `2026-12-01-1430-ab12cd.md`
     * becomes `12-01 14:30`; anything unparsed is shown without its extension.
     * @param {unknown} file @returns {string}
     */
    function prettyFileLabel(file) {
      const name = String(file === undefined || file === null ? '' : file).replace(/\.md$/i, '')
      const match = name.match(/^(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(?:-(\d{2}))?(?:-[0-9a-f]+)?$/i)
      if (match === null) return name
      const [, , month, day, hour, minute, second] = match
      return `${month}-${day} ${hour}:${minute}${second === undefined ? '' : `:${second}`}`
    }

    /** @param {unknown} stage @returns {string} human stage text; unknown keys pass through */
    function stageLabel(stage) {
      if (typeof stage !== 'string' || stage.trim() === '') return '…'
      const raw = stage.trim()
      return STAGE_LABELS[raw.toLowerCase()] === undefined ? raw : STAGE_LABELS[raw.toLowerCase()]
    }

    /* ------------------------------------------------------------------ */
    /* Markdown → React elements. No markup strings are ever injected:     */
    /* every block and span below is a React element.                      */
    /* ------------------------------------------------------------------ */

    /**
     * Strip a leading YAML frontmatter block (used by excerpt files).
     * @param {unknown} text
     * @returns {{ meta: string[], body: string }}
     */
    function splitFrontmatter(text) {
      if (typeof text !== 'string') return { meta: [], body: '' }
      const normalized = text.replace(/\r\n?/g, '\n')
      const match = normalized.match(/^\uFEFF?---\n([\s\S]*?)\n---(?:\n|$)/)
      if (match === null) return { meta: [], body: normalized }
      const meta = match[1]
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
      return { meta, body: normalized.slice(match[0].length) }
    }

    /** @param {string} href @returns {string | null} an anchor-safe href */
    function safeHref(href) {
      if (typeof href !== 'string') return null
      const trimmed = href.trim()
      if (/^https?:\/\/[^\s]+$/i.test(trimmed)) return trimmed
      if (/^mailto:[^\s]+$/i.test(trimmed)) return trimmed
      return null
    }

    /** @param {string} line @returns {boolean} whether `---`-style thematic break */
    function isThematicBreak(line) {
      return /^\s*(?:-\s*){3,}$/.test(line) || /^\s*(?:\*\s*){3,}$/.test(line) || /^\s*(?:_\s*){3,}$/.test(line)
    }

    /** @param {string} line @returns {boolean} whether the line opens a non-paragraph block */
    function isBlockStart(line) {
      return (
        /^\s*(?:`{3,}|~{3,})/.test(line) ||
        /^#{1,4}\s/.test(line) ||
        /^\s*[-*+]\s+/.test(line) ||
        /^\s*\d+[.)]\s+/.test(line) ||
        /^\s*>/.test(line) ||
        isThematicBreak(line)
      )
    }

    /**
     * Render inline spans: inline code, bold, and links.
     * @param {string} text
     * @param {string} keyBase
     * @returns {Array<import('react').ReactNode>}
     */
    function renderInline(text, keyBase) {
      const value = typeof text === 'string' ? text : ''
      const nodes = []
      const pattern = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)/g
      let cursor = 0
      let counter = 0
      let match = pattern.exec(value)
      while (match !== null) {
        if (match.index > cursor) nodes.push(value.slice(cursor, match.index))
        if (match[1] !== undefined) {
          nodes.push(h('code', { key: `${keyBase}-c${counter++}`, className: 'dshbd-inline-code' }, match[1]))
        } else if (match[2] !== undefined) {
          nodes.push(
            h(
              'strong',
              { key: `${keyBase}-s${counter++}`, className: 'dshbd-strong' },
              ...renderInline(match[2], `${keyBase}-s${counter}`),
            ),
          )
        } else {
          const label = match[3]
          const href = match[4]
          const target = safeHref(href)
          if (target === null) {
            nodes.push(
              h(
                'span',
                { key: `${keyBase}-l${counter++}`, className: 'dshbd-link dshbd-link-plain', title: href },
                ...renderInline(label, `${keyBase}-l${counter}`),
              ),
            )
          } else {
            nodes.push(
              h(
                'a',
                {
                  key: `${keyBase}-a${counter++}`,
                  className: 'dshbd-link',
                  href: target,
                  target: '_blank',
                  rel: 'noreferrer noopener',
                },
                ...renderInline(label, `${keyBase}-a${counter}`),
              ),
            )
          }
        }
        cursor = pattern.lastIndex
        match = pattern.exec(value)
      }
      if (cursor < value.length) nodes.push(value.slice(cursor))
      return nodes
    }

    /**
     * Parse a markdown document into React blocks.
     *
     * Supported: `#`–`####` headings, fenced code, unordered/ordered lists,
     * blockquotes, thematic breaks, paragraphs, and the inline spans handled by
     * {@link renderInline}. Unknown syntax degrades to paragraph text.
     * @param {unknown} text
     * @returns {Array<import('react').ReactNode>}
     */
    function parseMarkdown(text) {
      if (typeof text !== 'string' || text.length === 0) return []
      const source = text.length > MAX_RENDER_CHARS ? text.slice(0, MAX_RENDER_CHARS) : text
      const lines = source.replace(/\r\n?/g, '\n').split('\n')
      const blocks = []
      let index = 0
      let key = 0
      const nextKey = (prefix) => `${prefix}-${key++}`

      while (index < lines.length) {
        const line = lines[index]
        if (/^\s*$/.test(line)) {
          index += 1
          continue
        }

        const fence = line.match(/^\s*(`{3,}|~{3,})\s*([\w.+#-]*)\s*$/)
        if (fence !== null) {
          const markerChar = fence[1][0]
          const code = []
          index += 1
          while (index < lines.length) {
            const closing = lines[index].match(/^\s*(`{3,}|~{3,})\s*$/)
            if (closing !== null && closing[1][0] === markerChar) {
              index += 1
              break
            }
            code.push(lines[index])
            index += 1
          }
          blocks.push(
            h(
              'pre',
              { key: nextKey('code'), className: 'dshbd-pre' },
              h('code', { className: 'dshbd-code' }, code.join('\n')),
            ),
          )
          continue
        }

        const heading = line.match(/^(#{1,4})\s+(.*)$/)
        if (heading !== null) {
          const level = heading[1].length
          blocks.push(
            h(
              `h${level}`,
              { key: nextKey('h'), className: `dshbd-md-h dshbd-md-h${level}` },
              ...renderInline(heading[2], nextKey('hi')),
            ),
          )
          index += 1
          continue
        }

        if (isThematicBreak(line)) {
          blocks.push(h('hr', { key: nextKey('hr'), className: 'dshbd-hr' }))
          index += 1
          continue
        }

        if (/^\s*>/.test(line)) {
          const quoted = []
          while (index < lines.length && /^\s*>/.test(lines[index])) {
            quoted.push(lines[index].replace(/^\s*>\s?/, ''))
            index += 1
          }
          blocks.push(
            h(
              'blockquote',
              { key: nextKey('quote'), className: 'dshbd-quote' },
              h('p', { className: 'dshbd-p' }, ...renderInline(quoted.join(' '), nextKey('qi'))),
            ),
          )
          continue
        }

        const ordered = /^\s*\d+[.)]\s+/.test(line)
        const bulleted = /^\s*[-*+]\s+/.test(line)
        if (ordered || bulleted) {
          const items = []
          while (index < lines.length) {
            const current = lines[index]
            const item = ordered
              ? current.match(/^\s*\d+[.)]\s+(.*)$/)
              : current.match(/^\s*[-*+]\s+(.*)$/)
            if (item !== null) {
              items.push(item[1])
              index += 1
              continue
            }
            if (/^\s*$/.test(current) || isBlockStart(current)) break
            if (items.length > 0) {
              items[items.length - 1] = `${items[items.length - 1]} ${current.trim()}`
              index += 1
              continue
            }
            break
          }
          blocks.push(
            h(
              ordered ? 'ol' : 'ul',
              { key: nextKey('list'), className: 'dshbd-ul' },
              ...items.map((item, itemIndex) =>
                h('li', { key: `li-${itemIndex}`, className: 'dshbd-li' }, ...renderInline(item, nextKey('li'))),
              ),
            ),
          )
          continue
        }

        const paragraph = []
        while (
          index < lines.length &&
          !/^\s*$/.test(lines[index]) &&
          (paragraph.length === 0 || !isBlockStart(lines[index]))
        ) {
          paragraph.push(lines[index].trim())
          index += 1
        }
        if (paragraph.length === 0) {
          index += 1
          continue
        }
        blocks.push(h('p', { key: nextKey('p'), className: 'dshbd-p' }, ...renderInline(paragraph.join(' '), nextKey('pi'))))
      }

      if (text.length > MAX_RENDER_CHARS) {
        blocks.push(h('p', { key: nextKey('trunc'), className: 'dshbd-p dshbd-muted' }, '…'))
      }
      return blocks
    }

    /**
     * Render one markdown document inside the panel's typography wrapper.
     * @param {{text: unknown, extra?: string}} props
     */
    function Markdown(props) {
      const className = props.extra === undefined ? 'dshbd-md' : `dshbd-md ${props.extra}`
      return h('div', { className }, ...parseMarkdown(props.text))
    }

    /* ------------------------------------------------------------------ */
    /* Network helpers                                                     */
    /* ------------------------------------------------------------------ */

    /** @returns {AbortController | null} a controller when the platform has one */
    function makeController() {
      return typeof AbortController === 'function' ? new AbortController() : null
    }

    /** @param {unknown} value @returns {string} a short human message */
    function messageOf(value) {
      if (value instanceof Error) return value.message
      if (typeof value === 'string') return value
      return String(value)
    }

    /** @param {unknown} value @returns {boolean} whether the value is a plain record */
    function isRecord(value) {
      return typeof value === 'object' && value !== null && !Array.isArray(value)
    }

    /**
     * Fetch one JSON payload from the Host API.
     * @param {string} url same-origin URL
     * @param {AbortSignal | undefined} signal
     * @returns {Promise<Record<string, unknown>>}
     */
    async function readJson(url, signal) {
      const headers = { accept: 'application/json' }
      const options = signal === undefined ? { headers } : { signal, headers }
      const response = await fetch(url, options)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      if (!isRecord(payload)) throw new Error('unexpected response')
      if (payload.ok !== true) {
        throw new Error(typeof payload.error === 'string' && payload.error.length > 0 ? payload.error : 'request failed')
      }
      return payload
    }

    /** @param {unknown} payload @returns {boolean} whether an analysis is running */
    function isRunning(payload) {
      return isRecord(payload) && isRecord(payload.analyze) && payload.analyze.running === true
    }

    /**
     * Poll `/bk-dream/api/status`: fast while analyzing, slow while idle.
     * The effect owns its timer and abort controller, so unmounting the panel
     * stops both.
     * @param {number} revision manual-refresh token; a new value re-fetches now
     */
    function useStatusFeed(revision) {
      const [feed, setFeed] = useState({ phase: 'loading', data: null, error: null, updatedAt: null })

      useEffect(() => {
        let alive = true
        let timer = null
        let controller = null

        const tick = async () => {
          if (!alive) return
          controller = makeController()
          let delay = POLL_IDLE_MS
          try {
            const payload = await readJson(API_STATUS, controller === null ? undefined : controller.signal)
            if (!alive) return
            setFeed({ phase: 'ready', data: payload, error: null, updatedAt: Date.now() })
            delay = isRunning(payload) ? POLL_ACTIVE_MS : POLL_IDLE_MS
          } catch (error) {
            if (!alive) return
            setFeed((previous) => ({
              phase: previous.data === null ? 'error' : 'ready',
              data: previous.data,
              error: messageOf(error),
              updatedAt: previous.updatedAt,
            }))
            delay = POLL_IDLE_MS
          }
          if (!alive) return
          timer = setTimeout(tick, delay)
        }

        tick()
        return () => {
          alive = false
          if (timer !== null) clearTimeout(timer)
          if (controller !== null) controller.abort()
          controller = null
        }
      }, [revision])

      return feed
    }

    /**
     * Fetch one report/excerpt body on demand.
     * @param {'report' | 'excerpt'} kind
     * @param {string | null} file file name from the status payload
     * @param {number} revision manual-refresh token
     */
    function useArtifact(kind, file, revision) {
      const [state, setState] = useState({ phase: 'idle', file: null, content: '', error: null })

      useEffect(() => {
        if (typeof file !== 'string' || file.length === 0) {
          setState({ phase: 'idle', file: null, content: '', error: null })
          return undefined
        }
        let alive = true
        const controller = makeController()
        setState((previous) => ({
          phase: previous.file === file && previous.phase !== 'idle' ? 'refreshing' : 'loading',
          file,
          content: previous.file === file ? previous.content : '',
          error: null,
        }))
        const endpoint = kind === 'report' ? API_REPORT : API_EXCERPT
        const url = `${endpoint}?file=${encodeURIComponent(file)}`
        readJson(url, controller === null ? undefined : controller.signal)
          .then((payload) => {
            if (!alive) return
            setState({
              phase: 'ready',
              file,
              content: typeof payload.content === 'string' ? payload.content : '',
              error: null,
            })
          })
          .catch((error) => {
            if (!alive) return
            setState({ phase: 'error', file, content: '', error: messageOf(error) })
          })
        return () => {
          alive = false
          if (controller !== null) controller.abort()
        }
      }, [kind, file, revision])

      return state
    }

    /**
     * A ticking clock used for the elapsed/`updated at` text. Ticks only while
     * `active`, so an idle panel schedules nothing extra.
     * @param {boolean} active
     */
    function useNow(active) {
      const [now, setNow] = useState(() => Date.now())
      useEffect(() => {
        if (!active) return undefined
        setNow(Date.now())
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [active])
      return now
    }

    /* ------------------------------------------------------------------ */
    /* Artwork                                                             */
    /* ------------------------------------------------------------------ */

    /** Crescent-moon glyph shared by the tab chip and the guide card. */
    function MoonGlyph(props) {
      const size = isRecord(props) && typeof props.size === 'number' ? props.size : 16
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { d: 'M12.7 9.6A5.1 5.1 0 0 1 6.4 3.3a5.2 5.2 0 1 0 6.3 6.3Z' }),
        h('path', { d: 'M12.1 3.1v2M11.1 4.1h2' }),
      )
    }

    /* ------------------------------------------------------------------ */
    /* Small pieces                                                        */
    /* ------------------------------------------------------------------ */

    /** One stat card in the top strip. */
    function StatCell(props) {
      const hint = typeof props.hint === 'string' && props.hint.length > 0 ? props.hint : undefined
      return h(
        'div',
        { className: 'dshbd-stat', title: hint },
        h('div', { className: 'dshbd-stat-label' }, props.label),
        h('div', { className: 'dshbd-stat-value' }, props.value),
      )
    }

    /** The animated analysis card used both in the status strip and the report pane. */
    function ProgressCard(props) {
      const stage = stageLabel(props.stage)
      return h(
        'div',
        { className: 'dshbd-progress', role: 'status', 'aria-live': 'polite' },
        h(
          'div',
          { className: 'dshbd-progress-head' },
          h('span', { className: 'dshbd-spinner', 'aria-hidden': 'true' }),
          h('span', { className: 'dshbd-progress-title' }, `${props.t('running')} · ${stage}`),
          h(
            'span',
            { className: 'dshbd-progress-time' },
            props.elapsedText === '' ? '' : `${props.t('elapsed')} ${props.elapsedText}`,
          ),
        ),
        h('div', { className: 'dshbd-bar-wrap', 'aria-hidden': 'true' }, h('span', { className: 'dshbd-bar-fill' })),
        props.message === '' ? null : h('div', { className: 'dshbd-progress-msg' }, props.message),
        h('div', { className: 'dshbd-progress-hint' }, props.t('runningHint')),
      )
    }

    /** Empty / loading / error body for the report pane. */
    function ReportBody(props) {
      const { t, state, running, hasReport } = props
      if (state.phase === 'idle') {
        if (hasReport === true) return h('div', { className: 'dshbd-loading' }, t('reportLoading'))
        return h(
          'div',
          { className: 'dshbd-empty' },
          h('div', { className: 'dshbd-empty-title' }, t('reportEmptyTitle')),
          h('div', { className: 'dshbd-empty-hint' }, t('reportEmptyHint')),
          h('div', { className: 'dshbd-empty-code' }, '/bk-dream analyze'),
          running ? h('div', { className: 'dshbd-empty-hint' }, t('reportEmptyRunning')) : null,
        )
      }
      if (state.phase === 'loading' || state.phase === 'refreshing') {
        if (state.content === '') return h('div', { className: 'dshbd-loading' }, t('reportLoading'))
      }
      if (state.phase === 'error') {
        return h(
          'div',
          { className: 'dshbd-empty' },
          h('div', { className: 'dshbd-empty-title' }, t('reportFailed')),
          h('div', { className: 'dshbd-empty-hint' }, state.error === null ? '' : state.error),
        )
      }
      const split = splitFrontmatter(state.content)
      return h(
        'div',
        { className: 'dshbd-report-body' },
        h(Markdown, { text: split.body }),
      )
    }

    /** The report pane: picker, refresh, progress card while running, markdown body. */
    function ReportPane(props) {
      const { t, running, reports, reportFile, onPickReport, onRefresh, reportState } = props
      const { progressStage, progressMessage, elapsedText } = props
      return h(
        'div',
        { className: 'dshbd-report' },
        h(
          'div',
          { className: 'dshbd-head' },
          h('span', { className: 'dshbd-head-title' }, t('reportSection')),
          reports.length === 0
            ? h('span', { className: 'dshbd-head-meta' }, '')
            : h(
                'select',
                {
                  className: 'dshbd-select',
                  value: reportFile === null ? '' : reportFile,
                  'aria-label': t('reportSelectA11y'),
                  onChange: (event) => onPickReport(event.currentTarget.value === '' ? null : event.currentTarget.value),
                },
                reports.map((entry) => h('option', { key: entry.file, value: entry.file }, prettyFileLabel(entry.file))),
              ),
          h('button', { type: 'button', className: 'dshbd-btn', onClick: onRefresh, title: t('refreshHint') }, t('refresh')),
        ),
        h(
          'div',
          { className: 'dshbd-report-scroll' },
          running
            ? h(ProgressCard, { t, stage: progressStage, message: progressMessage, elapsedText })
            : null,
          h(ReportBody, { t, state: reportState, running, hasReport: reportFile !== null }),
        ),
        running ? null : h('div', { className: 'dshbd-hintbar' }, t('analyzeHint')),
      )
    }

    /** One excerpt row. */
    function ExcerptRow(props) {
      const { entry, onOpen } = props
      return h(
        'button',
        {
          type: 'button',
          className: 'dshbd-excerpt-item',
          onClick: () => onOpen(entry.file),
          title: entry.file,
        },
        h('span', { className: 'dshbd-excerpt-name' }, prettyFileLabel(entry.file)),
        h('span', { className: 'dshbd-excerpt-meta' }, `${formatDateTime(entry.mtime)} · ${formatBytes(entry.size)}`),
      )
    }

    /** The excerpt pane: list, or the inline full-text reader with frontmatter meta. */
    function ExcerptPane(props) {
      const { t, excerpts, activeFile, onOpen, onBack, excerptState } = props
      const open = typeof activeFile === 'string' && activeFile.length > 0
      const listed = excerpts.slice(0, MAX_EXCERPT_ITEMS)
      const hidden = excerpts.length - listed.length

      let content = null
      if (!open) {
        content =
          excerpts.length === 0
            ? h(
                'div',
                { className: 'dshbd-empty' },
                h('div', { className: 'dshbd-empty-title' }, t('excerptEmptyTitle')),
                h('div', { className: 'dshbd-empty-hint' }, t('excerptEmptyHint')),
              )
            : h(
                'div',
                null,
                listed.map((entry) => h(ExcerptRow, { key: entry.file, entry, onOpen })),
                hidden > 0
                  ? h('div', { className: 'dshbd-excerpt-more' }, `${hidden} ${t('countUnit')}`)
                  : null,
              )
      } else if (
        excerptState.phase === 'idle' ||
        excerptState.phase === 'loading' ||
        excerptState.file !== activeFile ||
        (excerptState.phase === 'refreshing' && excerptState.content === '')
      ) {
        content = h('div', { className: 'dshbd-loading' }, t('excerptLoading'))
      } else if (excerptState.phase === 'error') {
        content = h(
          'div',
          { className: 'dshbd-empty' },
          h('div', { className: 'dshbd-empty-title' }, t('excerptFailed')),
          h('div', { className: 'dshbd-empty-hint' }, excerptState.error === null ? '' : excerptState.error),
        )
      } else {
        const split = splitFrontmatter(excerptState.content)
        content = h(
          'div',
          null,
          split.meta.length === 0 ? null : h('div', { className: 'dshbd-meta' }, metaNodes(split.meta, t)),
          h(Markdown, { text: split.body }),
        )
      }

      return h(
        'div',
        { className: open ? 'dshbd-excerpts is-open' : 'dshbd-excerpts' },
        h(
          'div',
          { className: 'dshbd-head' },
          open
            ? h('button', { type: 'button', className: 'dshbd-back', onClick: onBack }, `← ${t('excerptBack')}`)
            : h('span', { className: 'dshbd-head-title' }, t('excerptSection')),
          h(
            'span',
            { className: 'dshbd-head-meta' },
            open ? prettyFileLabel(activeFile) : `${excerpts.length} ${t('countUnit')}`,
          ),
        ),
        h('div', { className: 'dshbd-excerpt-scroll' }, content),
      )
    }

    /**
     * Frontmatter `key: value` pairs as small meta chips.
     * @param {string[]} meta
     * @param {(key: string) => string} t
     */
    function metaNodes(meta, t) {
      const labels = {
        date: t('metaDate'),
        project: t('metaProject'),
        sourceTokens: t('metaTokens'),
        sessionId: t('metaSession'),
        summarizer: t('metaSummarizer'),
      }
      return meta.slice(0, 6).map((line, index) => {
        const colon = line.indexOf(':')
        const key = colon <= 0 ? line : line.slice(0, colon).trim()
        const value = colon <= 0 ? '' : line.slice(colon + 1).trim()
        const label = labels[key] === undefined ? key : labels[key]
        return h(
          'span',
          { key: `meta-${index}`, className: 'dshbd-meta-item' },
          h('span', { className: 'dshbd-meta-key' }, label),
          value,
        )
      })
    }

    /* ------------------------------------------------------------------ */
    /* The panel                                                           */
    /* ------------------------------------------------------------------ */

    /**
     * Pick the file the report pane should show: the user's pick while it still
     * exists, otherwise the newest report.
     * @param {Array<Record<string, unknown>>} reports newest first
     * @param {string | null} picked
     * @returns {string | null}
     */
    function chooseReportFile(reports, picked) {
      const files = reports.map((entry) => entry.file).filter((file) => typeof file === 'string' && file.length > 0)
      if (files.length === 0) return null
      if (typeof picked === 'string' && files.includes(picked)) return picked
      return files[0]
    }

    /** The tab body: status strip, live analysis animation, report reader, excerpts. */
    function DreamPanel(props) {
      const t = props.t
      const [revision, setRevision] = useState(0)
      const [pickedReport, setPickedReport] = useState(null)
      const [activeExcerpt, setActiveExcerpt] = useState(null)

      const feed = useStatusFeed(revision)
      const data = isRecord(feed.data) ? feed.data : null
      const analyze = isRecord(data === null ? null : data.analyze) ? data.analyze : {}
      const stats = isRecord(data === null ? null : data.stats) ? data.stats : {}
      const running = analyze.running === true
      const now = useNow(running)
      const startedAt = parseTimestamp(
        typeof analyze.startedAtMs === 'number' ? analyze.startedAtMs : analyze.startedAt,
      )
      const elapsedMs = running && startedAt !== null ? Math.max(0, now - startedAt) : null
      const elapsedText = elapsedMs === null ? '' : formatElapsed(elapsedMs)
      const progress = isRecord(analyze.progress) ? analyze.progress : null
      const progressStage = progress === null ? '' : progress.stage
      const progressMessage = progress !== null && typeof progress.message === 'string' ? progress.message : ''

      const reports = Array.isArray(data === null ? null : data.reports)
        ? data.reports.filter((entry) => isRecord(entry) && typeof entry.file === 'string')
        : []
      const excerpts = Array.isArray(data === null ? null : data.excerpts)
        ? data.excerpts.filter((entry) => isRecord(entry) && typeof entry.file === 'string')
        : []
      const reportFile = chooseReportFile(reports, pickedReport)
      const reportState = useArtifact('report', reportFile, revision)
      const excerptState = useArtifact('excerpt', activeExcerpt, revision)

      const refresh = () => setRevision((value) => value + 1)

      const summaryCells = [
        h(StatCell, {
          key: 'sessions',
          label: t('statSessions'),
          value: data === null ? '—' : `${formatInt(stats.sessionCount)} ${t('timesUnit')}`,
        }),
        h(StatCell, {
          key: 'tokens',
          label: t('statTokens'),
          value: formatTokens(stats.totalTokens),
          hint: `${t('llmCalls')} ${formatInt(stats.llmCalls)} · ${t('llmFailures')} ${formatInt(stats.llmFailures)}`,
        }),
        h(StatCell, {
          key: 'summary',
          label: t('statLastSummary'),
          value: data === null ? '—' : formatDateTime(stats.lastSummaryAt),
        }),
        h(StatCell, {
          key: 'analyze',
          label: t('statLastAnalyze'),
          value: data === null ? '—' : formatDateTime(stats.lastAnalyzeAt),
        }),
      ]

      const banners = []
      if (feed.error !== null && data === null) {
        banners.push(
          h(
            'div',
            { key: 'status-error', className: 'dshbd-error', role: 'alert' },
            h('span', { className: 'dshbd-error-text' }, `${t('statusError')} · ${feed.error}`),
            h('button', { type: 'button', className: 'dshbd-btn', onClick: refresh }, t('retry')),
          ),
        )
      }
      if (!running && typeof analyze.lastError === 'string' && analyze.lastError.length > 0) {
        banners.push(
          h(
            'div',
            { key: 'last-error', className: 'dshbd-warn', role: 'alert' },
            h(
              'span',
              { className: 'dshbd-error-text' },
              `${t('lastError')} · ${formatDateTime(analyze.lastErrorAt)} · ${analyze.lastError}`,
            ),
          ),
        )
      }

      return h(
        'div',
        { className: 'dshbd-root', 'aria-label': t('a11yRoot') },
        h('style', { key: 'style' }, CSS),
        h(
          'div',
          { className: 'dshbd-bar' },
          h('span', { className: running ? 'dshbd-bar-dot is-live' : 'dshbd-bar-dot', 'aria-hidden': 'true' }),
          h('span', { className: 'dshbd-bar-title' }, t('tabTitle')),
          data !== null && data.passive === true
            ? h('span', { className: 'dshbd-badge', title: t('passiveHint') }, t('passive'))
            : null,
          h('span', { className: 'dshbd-bar-spacer' }),
          feed.updatedAt === null ? null : h('span', { className: 'dshbd-bar-meta' }, formatClock(feed.updatedAt)),
          h('button', { type: 'button', className: 'dshbd-btn', onClick: refresh, title: t('refreshHint') }, t('refresh')),
        ),
        h('div', { className: 'dshbd-stats' }, ...summaryCells),
        running
          ? h(
              'div',
              { className: 'dshbd-live', role: 'status', 'aria-live': 'polite' },
              h(
                'div',
                { className: 'dshbd-live-row' },
                h('span', { className: 'dshbd-spinner', 'aria-hidden': 'true' }),
                h(
                  'span',
                  { className: 'dshbd-live-text' },
                  h('span', { className: 'dshbd-live-title' }, `${t('running')} · ${stageLabel(progressStage)}`),
                  h(
                    'span',
                    { className: 'dshbd-live-msg' },
                    progressMessage === '' ? t('runningHint') : progressMessage,
                  ),
                ),
                h('span', { className: 'dshbd-live-time' }, elapsedText),
              ),
              h('div', { className: 'dshbd-bar-wrap', 'aria-hidden': 'true' }, h('span', { className: 'dshbd-bar-fill' })),
            )
          : null,
        ...banners,
        h(ReportPane, {
          t,
          running,
          reports,
          reportFile,
          onPickReport: setPickedReport,
          onRefresh: refresh,
          reportState,
          progressStage,
          progressMessage,
          elapsedText,
        }),
        h(ExcerptPane, {
          t,
          excerpts,
          activeFile: activeExcerpt,
          onOpen: setActiveExcerpt,
          onBack: () => setActiveExcerpt(null),
          excerptState,
        }),
      )
    }

    /* ------------------------------------------------------------------ */
    /* Tab chip and guide card                                             */
    /* ------------------------------------------------------------------ */

    /** The tab chip: moon glyph plus "Dream". */
    function TabChip(props) {
      const ctx = props.ctx
      const t = ctx === undefined ? (key) => key : ctx.locale.bind(NS)
      const [, setTick] = useState(0)
      useEffect(() => {
        if (ctx === undefined || typeof ctx.locale.subscribe !== 'function') return undefined
        return ctx.locale.subscribe(() => setTick((value) => value + 1))
      }, [ctx])
      return h(
        'span',
        { className: 'dshbd-chip' },
        h('style', { key: 'style' }, CSS),
        h(MoonGlyph, { size: 14 }),
        h('span', { className: 'dshbd-chip-label' }, t('tabTitle')),
      )
    }

    /**
     * The guide-page card for this tab type. It replaces the shipped card purely
     * to carry the Dream glyph; opening is the same `openTab` call the shipped
     * card makes.
     */
    function GuideCard(props) {
      const title = typeof props.title === 'string' && props.title.length > 0 ? props.title : 'Dream'
      const description = typeof props.description === 'string' ? props.description : ''
      const kind = typeof props.kind === 'string' && props.kind.length > 0 ? props.kind : KIND
      const tabInfo = typeof props.useTabInfo === 'function' ? props.useTabInfo() : null
      const actions = tabInfo !== null && isRecord(tabInfo.tab) ? tabInfo.tab.actions : null
      const onOpen =
        isRecord(actions) && typeof actions.openTab === 'function'
          ? () => actions.openTab(KIND, { replaceTab: true })
          : null
      return h(
        'button',
        {
          type: 'button',
          className: 'dshbd-guide-entry',
          'data-sidebar-right-guide-entry': kind,
          'aria-label': description === '' ? title : `${title} ${description}`,
          disabled: onOpen === null,
          onClick: onOpen === null ? undefined : onOpen,
        },
        h('span', { className: 'dshbd-guide-icon', 'aria-hidden': 'true' }, h(MoonGlyph, { size: 22 })),
        h(
          'span',
          { className: 'dshbd-guide-text' },
          h('span', { className: 'dshbd-guide-title' }, title),
          description === '' ? null : h('span', { className: 'dshbd-guide-desc' }, description),
        ),
        h('span', { className: 'dshbd-guide-cta', 'aria-hidden': 'true' }, '→'),
      )
    }

    /* ------------------------------------------------------------------ */
    /* Wiring                                                              */
    /* ------------------------------------------------------------------ */

    /** Services this plugin needs from the Client runtime. */
    const inject = ['slots', 'locale', 'sidebarRightTabs']

    const DICTS = { zh: ZH, en: EN }

    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      const Body = (props) => h(DreamPanel, { ...props, t })
      const Chip = (props) => h(TabChip, { ...props, ctx })
      const Guide = (props) => h(GuideCard, props)

      ctx.effect(() => ctx.locale.register(NS, DICTS), 'bk-dream: dictionaries')

      ctx.effect(
        () =>
          ctx.sidebarRightTabs.register({
            id: ID,
            kind: KIND,
            priority: 'extension',
            keepMounted: true,
            title: () => t('tabTitle'),
            guide: [
              {
                id: GUIDE_ID,
                order: 20,
                title: () => t('guideTitle'),
                description: () => t('guideDescription'),
                icon: MoonGlyph,
              },
            ],
          }),
        'bk-dream: tab type',
      )

      ctx.effect(
        () =>
          ctx.slots.inject('sidebar.right.pane.tab', () =>
            ctx.slots.register({ name: 'sidebar.right.pane.tab', key: ID, locale: NS }, Body),
          ),
        'bk-dream: tab body',
      )

      ctx.effect(
        () =>
          ctx.slots.inject('sidebar.right.pane.tab.title', () =>
            ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: ID, locale: NS }, Chip),
          ),
        'bk-dream: tab chip',
      )

      ctx.effect(
        () =>
          ctx.slots.inject('sidebar.right.tab.guide.entry', () =>
            ctx.slots.register({ name: 'sidebar.right.tab.guide.entry', key: ID, locale: NS }, Guide),
          ),
        'bk-dream: guide card',
      )
    }

    /* Offline-test seam: the pure formatters and the markdown renderer, so the
       Node test can exercise them without a browser. The Host only reads
       `inject` and `apply`. */
    const __internals = {
      parseMarkdown,
      renderInline,
      splitFrontmatter,
      safeHref,
      formatDateTime,
      formatClock,
      formatElapsed,
      formatTokens,
      formatBytes,
      prettyFileLabel,
      stageLabel,
      chooseReportFile,
      isRunning,
    }

    return { inject, apply, __internals }
  },
})
