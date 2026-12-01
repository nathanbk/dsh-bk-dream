/**
 * Pure serialization: DSH session events → compact conversation text.
 *
 * Mirrors the pi `bk-dream` serializer: one line per model-visible message,
 * tool results truncated, reasoning stripped, tool arguments truncated, and a
 * chars/4 token estimate used for both the trigger threshold and the send
 * budget. No I/O here, so every rule is unit-testable.
 * @module dsh-bk-dream/serialize
 */

/** pi-compatible token estimate: four characters per token, rounded up. */
export function estimateTextTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  return Math.ceil(text.length / 4)
}

/** Truncate one string, appending a visible truncation marker. */
export function truncateText(text, maxChars) {
  if (typeof text !== 'string') return ''
  if (!Number.isInteger(maxChars) || maxChars <= 0 || text.length <= maxChars) return text
  return `${text.slice(0, maxChars)} … [truncated ${text.length - maxChars} chars]`
}

function pad2(value) {
  return String(value).padStart(2, '0')
}

/** Format a millisecond timestamp as local `YYYY-MM-DD HH:mm`. */
export function formatTimestamp(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '????-??-?? ??:??'
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function blocksOf(message) {
  return Array.isArray(message?.content) ? message.content : []
}

function textOf(blocks) {
  return blocks
    .filter((block) => isRecord(block) && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

function userText(blocks) {
  return textOf(blocks)
}

function assistantText(blocks, maxToolArgsChars) {
  const parts = []
  for (const block of blocks) {
    if (!isRecord(block)) {
      parts.push('[non-text content omitted]')
      continue
    }
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
      continue
    }
    if (block.type === 'reasoning') {
      parts.push('[reasoning omitted]')
      continue
    }
    if (block.type === 'tool-call' && typeof block.name === 'string') {
      parts.push(`[${block.name}(${truncateText(String(block.arguments ?? ''), maxToolArgsChars)})]`)
      continue
    }
    parts.push('[non-text content omitted]')
  }
  return parts.filter((part) => part.length > 0).join('\n')
}

function toolResultText(blocks, maxChars) {
  return truncateText(textOf(blocks), maxChars)
}

/** Build a `callId → tool name` map from `tool/call` events. */
export function buildToolNameMap(events) {
  const map = new Map()
  for (const event of events) {
    if (event?.type !== 'tool/call') continue
    const data = event.data
    if (!isRecord(data)) continue
    if (typeof data.callId === 'string' && typeof data.name === 'string') map.set(data.callId, data.name)
  }
  return map
}

/**
 * Estimate the tokens of one message-producing event from its full content
 * (before rendering truncation), matching the pi threshold semantics.
 */
export function estimateEventTokens(event) {
  if (!isRecord(event)) return 0
  let chars = 0
  if (event.type === 'user/message') {
    for (const block of blocksOf(event.data)) {
      if (block?.type === 'text' && typeof block.text === 'string') chars += block.text.length
    }
  } else if (event.type === 'assistant/message') {
    for (const block of blocksOf(event.data?.message)) {
      if (!isRecord(block)) continue
      if (block.type === 'text' && typeof block.text === 'string') chars += block.text.length
      else if (block.type === 'reasoning' && typeof block.text === 'string') chars += block.text.length
      else if (block.type === 'tool-call' && typeof block.arguments === 'string') chars += block.arguments.length
    }
  } else if (event.type === 'tool/result') {
    for (const block of blocksOf(event.data?.message)) {
      if (block?.type === 'text' && typeof block.text === 'string') chars += block.text.length
    }
  } else {
    return 0
  }
  return Math.ceil(chars / 4)
}

/**
 * Render one message-producing event as a backlog line.
 * @param {Record<string, any>} event
 * @param {{ toolNames?: Map<string, string>, toolResultChars?: number, toolArgsChars?: number }} [options]
 * @returns {{ seq: number, role: 'user'|'assistant'|'tool', text: string } | null}
 */
export function describeEvent(event, options = {}) {
  const toolResultChars = Number.isInteger(options.toolResultChars) ? options.toolResultChars : 800
  const toolArgsChars = Number.isInteger(options.toolArgsChars) ? options.toolArgsChars : 400
  if (!isRecord(event)) return null
  const seq = event.seq
  const time = formatTimestamp(event.time)

  if (event.type === 'user/message') {
    const message = event.data
    const source = isRecord(message?.source) ? message.source : undefined
    if (source && source.kind !== 'user') return null // injected context, not human input
    const text = userText(blocksOf(message))
    if (text.trim().length === 0) return null
    return { seq, role: 'user', text: `[seq ${seq}] [User @ ${time}]: ${text}` }
  }

  if (event.type === 'assistant/message') {
    const message = event.data?.message
    const text = assistantText(blocksOf(message), toolArgsChars)
    if (text.trim().length === 0) return null
    return { seq, role: 'assistant', text: `[seq ${seq}] [Assistant @ ${time}]: ${text}` }
  }

  if (event.type === 'tool/result') {
    const message = event.data?.message
    const callId = typeof message?.toolCallId === 'string' ? message.toolCallId : undefined
    const toolName = callId !== undefined ? options.toolNames?.get(callId) : undefined
    const body = toolResultText(blocksOf(message), toolResultChars)
    if (body.trim().length === 0) return null
    const errorTag = message?.isError === true ? ' [ERROR]' : ''
    const label = toolName ? `Tool result for ${toolName}` : 'Tool result'
    return { seq, role: 'tool', text: `[seq ${seq}] [${label}${errorTag} @ ${time}]: ${body}` }
  }

  return null
}

/**
 * Slice the conversation since `sinceSeq` into a sendable backlog, respecting
 * both a token budget and a hard UTF-8 byte budget (at least one line).
 * @returns {{ lines: Array<{seq:number, role:string, text:string}>, tokens: number, bytes: number, text: string, coversUpToSeq: number | null }}
 */
export function serializeBacklog(events, sinceSeq, options = {}) {
  const maxTokens = Number.isInteger(options.maxTokens) ? options.maxTokens : 30000
  const maxBytes = Number.isInteger(options.maxBytes) ? options.maxBytes : 400000
  const toolNames = options.toolNames ?? buildToolNameMap(events)
  const describeOptions = {
    toolNames,
    toolResultChars: options.toolResultChars,
    toolArgsChars: options.toolArgsChars,
  }
  const lines = []
  let tokens = 0
  let bytes = 0
  let coversUpToSeq = null

  for (const event of events) {
    if (!isRecord(event) || !Number.isInteger(event.seq) || event.seq <= sinceSeq) continue
    const line = describeEvent(event, describeOptions)
    if (line === null) continue
    const lineTokens = estimateEventTokens(event)
    const lineBytes = Buffer.byteLength(line.text, 'utf8')
    if (lines.length > 0 && (tokens + lineTokens > maxTokens || bytes + lineBytes > maxBytes)) break
    lines.push({ seq: line.seq, role: line.role, text: line.text })
    tokens += lineTokens
    bytes += lineBytes
    coversUpToSeq = line.seq
  }

  return { lines, tokens, bytes, text: lines.map((line) => line.text).join('\n\n'), coversUpToSeq }
}

/** Sum the full-content token estimate of message events strictly after `sinceSeq`. */
export function estimateEventsTokens(events, sinceSeq) {
  let total = 0
  for (const event of events) {
    if (!isRecord(event) || !Number.isInteger(event.seq) || event.seq <= sinceSeq) continue
    total += estimateEventTokens(event)
  }
  return total
}
