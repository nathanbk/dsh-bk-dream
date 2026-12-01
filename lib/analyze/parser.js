/**
 * Parser: one DSH session event log → one plain `SessionMeta` record.
 *
 * The pi extension parsed JSONL session entries with pi's own session parser;
 * DSH is event-sourced (`ctx.sessionQuery.readSession`), so this module maps
 * DSH event types (`user/message`, `assistant/message`, `tool/call`,
 * `tool/result`) onto the same metadata shape. Pure: no I/O, no global state.
 * @module dsh-bk-dream/analyze/parser
 */

export const USER_SAMPLE_LIMIT = 8
export const USER_SAMPLE_CHARS = 150
export const FIRST_PROMPT_CHARS = 200

// Tools whose arguments point at a file the session mutated.
const FILE_EDIT_TOOLS = new Set(['edit', 'write', 'multiedit', 'apply_patch', 'str_replace', 'create'])
// Shell tool names used by the `git commit` heuristic.
const SHELL_TOOLS = new Set(['bash', 'shell', 'exec', 'run_command', 'terminal'])

/**
 * Friction classifier — pi-compatible and ORDER SENSITIVE.
 *
 * The first matching rule wins, so `exit code` is checked before the broader
 * `file not found` rule and `rejected` before `no changes`.
 * @param {string} content tool-result text
 * @returns {string} category name
 */
export function categorizeToolError(content) {
  const lower = typeof content === 'string' ? content.toLowerCase() : ''
  if (lower.includes('exit code')) return 'Command Failed'
  if (lower.includes('rejected') || lower.includes("doesn't want")) return 'User Rejected'
  if (lower.includes('string to replace not found') || lower.includes('no changes')) return 'Edit Failed'
  if (lower.includes('modified since read')) return 'File Changed'
  if (lower.includes('exceeds maximum') || lower.includes('too large')) return 'File Too Large'
  if (lower.includes('file not found') || lower.includes('does not exist')) return 'File Not Found'
  return 'Other'
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function blocksOf(message) {
  if (Array.isArray(message)) return message
  return Array.isArray(message?.content) ? message.content : []
}

function textOf(blocks) {
  const list = typeof blocks === 'string' ? [{ type: 'text', text: blocks }] : blocks
  if (!Array.isArray(list)) return ''
  const parts = []
  for (const block of list) {
    if (!isRecord(block)) continue
    if (typeof block.text === 'string' && (block.type === 'text' || block.type === undefined)) parts.push(block.text)
  }
  return parts.join('\n')
}

function safeJson(raw) {
  if (isRecord(raw)) return raw
  if (typeof raw !== 'string' || raw.trim().length === 0) return {}
  try {
    const parsed = JSON.parse(raw)
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/** Numeric event time in epoch ms, or undefined. */
function timeOf(event) {
  return Number.isFinite(event?.time) ? event.time : undefined
}

function isoOf(ms) {
  const date = new Date(ms)
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString()
}

/**
 * Extract the metadata of one session snapshot.
 *
 * @param {object} input
 * @param {string} input.sessionId fallback id when the header has none
 * @param {Record<string, any>} [input.header] session header (`createdAt`, `cwd`, ...)
 * @param {Array<Record<string, any>>} [input.events] raw DSH event log
 * @param {number} [input.inheritedEventCount] fork-inherited prefix length (recorded only)
 * @returns {Record<string, any>} SessionMeta
 */
export function parseSessionMeta(input = {}) {
  const header = isRecord(input.header) ? input.header : {}
  const events = Array.isArray(input.events) ? input.events : []
  const sessionId =
    typeof header.id === 'string' && header.id.length > 0
      ? header.id
      : typeof input.sessionId === 'string'
        ? input.sessionId
        : ''

  // pi semantics: start = header creation time, end = last event time.
  const startFromHeader = Number.isFinite(header.createdAt) ? header.createdAt : undefined
  let firstEventMs
  let lastEventMs
  for (const event of events) {
    const time = timeOf(event)
    if (time === undefined) continue
    if (firstEventMs === undefined || time < firstEventMs) firstEventMs = time
    if (lastEventMs === undefined || time > lastEventMs) lastEventMs = time
  }
  const startMs = startFromHeader ?? firstEventMs ?? 0
  const endMs = lastEventMs ?? startFromHeader ?? 0
  const startTime = isoOf(startMs)
  const durationMs = Math.max(0, endMs - startMs)

  const toolCounts = {}
  const toolErrorCategories = {}
  const modifiedFiles = new Set()
  const userMessageSamples = []
  let userMessages = 0
  let firstPrompt = ''
  let toolErrors = 0
  let gitCommits = 0
  let inputTokens = 0
  let outputTokens = 0

  for (const event of events) {
    if (!isRecord(event) || typeof event.type !== 'string') continue

    if (event.type === 'user/message') {
      const message = isRecord(event.data) ? event.data : {}
      const source = isRecord(message.source) ? message.source : undefined
      // Synthetic/injected user-role context is not human input.
      if (source && source.kind !== 'user') continue
      const text = textOf(message.content)
      if (text.trim().length === 0) continue
      userMessages += 1
      if (firstPrompt.length === 0) firstPrompt = text.slice(0, FIRST_PROMPT_CHARS)
      if (userMessageSamples.length < USER_SAMPLE_LIMIT) userMessageSamples.push(text.slice(0, USER_SAMPLE_CHARS))
      continue
    }

    if (event.type === 'assistant/message') {
      const data = isRecord(event.data) ? event.data : {}
      const usage = isRecord(data.usage) ? data.usage : isRecord(data.message?.usage) ? data.message.usage : {}
      inputTokens += Number.isFinite(usage.inputTokens)
        ? usage.inputTokens
        : Number.isFinite(usage.input)
          ? usage.input
          : 0
      outputTokens += Number.isFinite(usage.outputTokens)
        ? usage.outputTokens
        : Number.isFinite(usage.output)
          ? usage.output
          : 0
      continue
    }

    if (event.type === 'tool/call') {
      const data = isRecord(event.data) ? event.data : {}
      const name = typeof data.name === 'string' && data.name.length > 0 ? data.name : 'unknown'
      toolCounts[name] = (toolCounts[name] ?? 0) + 1
      const args = safeJson(data.arguments)
      const filePath = args.file_path ?? args.path ?? args.filePath
      if (typeof filePath === 'string' && filePath.length > 0 && FILE_EDIT_TOOLS.has(name.toLowerCase())) {
        modifiedFiles.add(filePath)
      }
      if (SHELL_TOOLS.has(name.toLowerCase()) && typeof args.command === 'string' && args.command.includes('git commit')) {
        gitCommits += 1
      }
      continue
    }

    if (event.type === 'tool/result') {
      const data = isRecord(event.data) ? event.data : {}
      const message = isRecord(data.message) ? data.message : {}
      if (message.isError !== true) continue
      toolErrors += 1
      const errorText = [textOf(message.content), typeof data.error?.reason === 'string' ? data.error.reason : '']
        .filter((part) => part.length > 0)
        .join('\n')
      const category = categorizeToolError(errorText)
      toolErrorCategories[category] = (toolErrorCategories[category] ?? 0) + 1
      continue
    }
  }

  const durationMinutes = Math.round(durationMs / 1000 / 60)
  const files = [...modifiedFiles]

  return {
    sessionId,
    project: typeof header.cwd === 'string' ? header.cwd : '',
    startTime,
    durationMs,
    durationMinutes,
    userMessages,
    /** pi-compatible alias */
    userMessageCount: userMessages,
    firstPrompt,
    userMessageSamples,
    toolCounts,
    toolErrors,
    toolErrorCategories,
    /** structured alias of the two fields above */
    errors: { total: toolErrors, categories: toolErrorCategories },
    /** spec: a Set of absolute/relative file paths mutated by edit/write-ish tools */
    modifiedFiles,
    /** convenience alias consumed by the pi-portable aggregator */
    filesModified: files,
    gitCommits,
    inputTokens,
    outputTokens,
    tokens: { input: inputTokens, output: outputTokens, total: inputTokens + outputTokens },
  }
}
