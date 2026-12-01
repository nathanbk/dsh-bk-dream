/**
 * Report renderer + on-disk report writer.
 *
 * Same section structure as the pi extension
 * (概览 / 关于你 / 偏见雷达 / 碰撞 / 上次建议回顾 / 建议), plus an explicit
 * "已否决（含默认否决）" group — the pi report silently dropped default-vetoed
 * suggestions, which hid the gating decisions from the user.
 * @module dsh-bk-dream/analyze/report
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ensureDir, writeTextFileAtomic } from '../storage.js'

const PRIORITY_LABELS = { high: '高', medium: '中', low: '低' }
const TYPE_LABELS = { rule: '规则', skill: 'Skill', 'mcp-hook': 'MCP/Hook', workflow: '工作流' }
const STATUS_LABELS = {
  resolved: '已生效',
  persisted: '摩擦仍在',
  stale: '无从判定',
  rejected: '已否决',
  pending: '待验证',
}

function pad2(value) {
  return String(value).padStart(2, '0')
}

function priorityLabel(priority) {
  return PRIORITY_LABELS[priority] ?? '中'
}

function typeLabel(type) {
  return TYPE_LABELS[type] ?? type ?? '规则'
}

function statusLabel(status) {
  return STATUS_LABELS[status] ?? status ?? '未知'
}

function listOrNone(lines, noneText = '无') {
  return lines.length > 0 ? lines : [noneText]
}

/** Render the full Chinese markdown report. */
export function renderReport({ data, suggestions, dream, reviewed, generatedAt, failures } = {}) {
  const now = generatedAt instanceof Date ? generatedAt : new Date()
  const lines = [
    '# bk-dream 分析报告',
    '',
    `- 分析时间：${now.toLocaleString()}`,
    `- 范围：${data.totalSessions} 个会话（${data.dateRange.start} ~ ${data.dateRange.end}）、${data.totalHours} 小时`,
    `- 项目：${data.topProjects.map((item) => item.project).join('、') || '无'}`,
    '',
    '## 概览',
    `- 常用工具：${data.topTools.map((item) => `${item.tool}(${item.count})`).join('、') || '无'}`,
    `- Git commits：${data.gitCommits}`,
    `- Token 消耗：${(data.totalInputTokens / 1000).toFixed(1)}K 输入 / ${(data.totalOutputTokens / 1000).toFixed(1)}K 输出`,
    `- 工具错误：${data.friction.totalToolErrors} 次${
      Object.keys(data.friction.toolErrorCategories).length
        ? `（${Object.entries(data.friction.toolErrorCategories)
            .map(([category, count]) => `${category}x${count}`)
            .join('、')}）`
        : ''
    }`,
    `- 短会话（<10 分钟）：${data.friction.shortSessions} 个`,
    `- 反复修改的文件：${data.friction.repeatedFileEdits.map((item) => `${item.file}(${item.count}次)`).join('、') || '无'}`,
  ]

  lines.push('', '## 关于你', '')
  if (dream?.portrait) lines.push(dream.portrait)
  else lines.push('（本轮画像生成失败或数据不足）')

  if (dream && dream.biases.length > 0) {
    lines.push('', '## 偏见雷达')
    for (const bias of dream.biases) {
      lines.push('', `### ${bias.bias}`, `- 证据：${bias.evidence || '无'}`, `- 代价：${bias.cost || '无'}`, `- 要求：${bias.requirement || '无'}`)
    }
  }

  if (dream && dream.collisions.length > 0) {
    lines.push('', '## 碰撞')
    for (const collision of dream.collisions) lines.push(`- ${collision}`)
  }

  lines.push('', '## 上次建议回顾')
  const reviewedList = Array.isArray(reviewed) ? reviewed : []
  if (reviewedList.length === 0) {
    lines.push('（首次分析或历史建议均未回顾过，下轮分析起自动追踪）')
  } else {
    for (const status of ['resolved', 'persisted', 'stale', 'rejected']) {
      const group = reviewedList.filter((entry) => entry.status === status)
      if (group.length === 0) continue
      lines.push('', `### ${statusLabel(status)}`)
      for (const entry of group) {
        const checked = typeof entry.lastChecked === 'string' ? entry.lastChecked.slice(0, 10) : ''
        lines.push(`- ${entry.title}${entry.note ? ` — ${entry.note}` : ''}${checked ? `（${checked} 判定）` : ''}`)
      }
    }
  }

  lines.push('', '## 建议')
  const suggestionList = Array.isArray(suggestions) ? suggestions : []
  if (suggestionList.length === 0) {
    lines.push('（生成失败或无建议）')
  } else {
    for (const suggestion of suggestionList) {
      lines.push(
        '',
        `### [${priorityLabel(suggestion.priority)}] [${typeLabel(suggestion.type)}] ${suggestion.title}`,
        `- 建议：${suggestion.suggestion}`,
        `- 证据：${suggestion.evidence || '无'}`,
        `- 落点：${suggestion.target || '无'}`,
      )
    }
  }

  if (Array.isArray(failures) && failures.length > 0) {
    lines.push('', '## 本轮异常', ...failures.map((failure) => `- ${failure}`))
  }

  lines.push('')
  return lines.join('\n')
}

/** `YYYY-MM-DD-HHmm` (pi-compatible base name). */
export function reportBaseName(date) {
  const now = date instanceof Date ? date : new Date()
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}`
}

/** Resolve a non-colliding report file name (same minute → seconds → random suffix). */
export function reportFileName(root, date) {
  const base = reportBaseName(date)
  const now = date instanceof Date ? date : new Date()
  const candidates = [
    `${base}.md`,
    `${base}-${pad2(now.getSeconds())}.md`,
    `${base}-${pad2(now.getSeconds())}-${Math.random().toString(16).slice(2, 6)}.md`,
  ]
  for (const candidate of candidates) {
    if (!existsSync(join(root, candidate))) return candidate
  }
  return `${base}-${Date.now().toString(16)}.md`
}

/** Write the report under `paths.reports`; returns `{ fileName, path }`. */
export function writeReport(paths, content, date) {
  ensureDir(paths.reports)
  const fileName = reportFileName(paths.reports, date)
  const path = join(paths.reports, fileName)
  writeTextFileAtomic(path, content)
  return { fileName, path }
}
