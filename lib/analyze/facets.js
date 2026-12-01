/**
 * Facets: one session's goal / outcome / friction, from dream excerpts first
 * and from a metadata-only LLM call second.
 *
 * Priority (pi-compatible):
 *  1. this session already has a dream excerpt → parse the excerpt, zero LLM cost;
 *  2. no excerpt → optional LLM extraction, capped by `maxFacets` (0 disables),
 *     sending only compact metadata (never the conversation body).
 * @module dsh-bk-dream/analyze/facets
 */
import { runStructured } from '../llm.js'
import { clampText, isRecord, requiredText } from './validate.js'

const FRONTMATTER = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/
const GOAL_CHARS = 300
const OUTCOME_CHARS = 300
const FRICTION_CHARS = 400

export const FACET_TOOL = Object.freeze({
  name: 'bk_dream_facet',
  description:
    'Infer one session facet (goal, outcome, friction) from its metadata only. Call exactly once.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['goal', 'outcome', 'friction'],
    properties: {
      goal: { type: 'string', minLength: 1, description: '这个 session 想完成什么（一句话）' },
      outcome: { type: 'string', description: '最终结果如何（一句话，无结果则写“未完成”）' },
      friction: { type: 'string', description: '遇到的摩擦/卡点（没有则空字符串）' },
    },
  },
})

const FACET_SYSTEM = `You are the facet analyst for bk-dream, a background memory extension for the DeepSeek Harness coding agent.

Given ONE session's metadata (never its full conversation), infer what the user was trying to do, the outcome, and any friction.

Rules:
- Write in the same language as the metadata (Chinese metadata -> Chinese output).
- Infer only from the metadata; when the outcome is unknowable write "未完成".
- Keep goal and outcome to one sentence each, friction under 60 characters.
- Return the result ONLY by calling the bk_dream_facet function with a valid JSON argument object.`

/** Parse one excerpt file (frontmatter + `## 输入 / ## 输出 / ## 洞察`). */
export function parseSummaryText(raw) {
  if (typeof raw !== 'string') return undefined
  const match = raw.match(FRONTMATTER)
  if (!match) return undefined
  const frontmatter = {}
  for (const line of match[1].split('\n')) {
    const index = line.indexOf(':')
    if (index > 0) frontmatter[line.slice(0, index).trim()] = line.slice(index + 1).trim()
  }
  const content = match[2].trim()
  if (content.length === 0) return undefined
  const sessionId = typeof frontmatter.sessionId === 'string' ? frontmatter.sessionId : undefined
  return {
    sessionId,
    project: typeof frontmatter.project === 'string' ? frontmatter.project : '',
    date: typeof frontmatter.date === 'string' ? frontmatter.date : '',
    content,
  }
}

/** Build a `sessionId → excerpt digest` index from the store's excerpt pool. */
export function loadSummaryIndex(store) {
  const index = new Map()
  const files = store?.summary?.list?.() ?? []
  for (const fileName of files) {
    const digest = parseSummaryText(store.summary.read(fileName))
    if (digest?.sessionId) index.set(digest.sessionId, digest)
  }
  return index
}

/** Turn an excerpt digest into a facet (goal=input, outcome=output, friction=insights). */
export function facetFromSummary(digest, sessionId) {
  const content = typeof digest?.content === 'string' ? digest.content : ''
  const inputMatch = content.match(/## 输入\n([\s\S]*?)(?=\n## )/)
  const outputMatch = content.match(/## 输出\n([\s\S]*?)(?=\n## )/)
  const insightsMatch = content.match(/## 洞察\n([\s\S]*?)$/)
  return {
    sessionId: typeof digest?.sessionId === 'string' ? digest.sessionId : sessionId ?? '',
    goal: clampText(inputMatch?.[1], GOAL_CHARS) || clampText(content, 200),
    outcome: clampText(outputMatch?.[1], OUTCOME_CHARS),
    friction: clampText(insightsMatch?.[1], FRICTION_CHARS),
  }
}

/** Validate and clamp one model-produced facet. Throws on an unusable shape. */
export function validateFacet(value, sessionId) {
  if (!isRecord(value)) throw new Error('facet: expected an object')
  const goal = requiredText(value.goal, GOAL_CHARS)
  if (goal.length === 0) throw new Error('facet: empty goal')
  return {
    sessionId: sessionId ?? '',
    goal,
    outcome: clampText(value.outcome, OUTCOME_CHARS),
    friction: clampText(value.friction, FRICTION_CHARS),
  }
}

/** Metadata-only prompt: no conversation body is ever sent. */
export function buildFacetPrompt(meta) {
  const tools =
    Object.entries(isRecord(meta.toolCounts) ? meta.toolCounts : {})
      .map(([name, count]) => `${name}x${count}`)
      .join(', ') || 'none'
  const files = Array.isArray(meta.filesModified) ? meta.filesModified.slice(0, 8).join(', ') : ''
  const errors =
    Object.entries(isRecord(meta.toolErrorCategories) ? meta.toolErrorCategories : {})
      .map(([category, count]) => `${category}x${count}`)
      .join(', ') || 'none'
  return `Session: ${String(meta.sessionId ?? '').slice(0, 8)}
Project: ${meta.project ?? 'unknown'}
Date: ${meta.startTime ?? ''}
Duration: ${meta.durationMinutes ?? 0} min
User messages: ${meta.userMessages ?? 0}
First prompt: ${clampText(meta.firstPrompt, 300) || '(none)'}
Tools: ${tools}
Files modified: ${files || 'none'}
Tool errors: ${meta.toolErrors ?? 0} (${errors})

Infer this session's facet by calling bk_dream_facet exactly once.`
}

/**
 * Collect facets for the analyzed sessions.
 *
 * @param {object} runtime plugin runtime
 * @param {Array<Record<string, any>>} metas parsed SessionMeta[]
 * @param {{ route?: {provider:string,model:string}|null, signal?: AbortSignal, maxFacets?: number }} options
 * @returns {Promise<{ facets: Array<Record<string, any>>, fromSummaries: number, fromLlm: number, failed: number }>}
 */
export async function collectFacets(runtime, metas, options = {}) {
  const index = loadSummaryIndex(runtime.store)
  const maxFacets = Number.isInteger(options.maxFacets) ? options.maxFacets : 0
  const facets = []
  let fromSummaries = 0
  let fromLlm = 0
  let failed = 0

  for (const meta of metas) {
    const digest = index.get(meta.sessionId)
    if (digest) {
      facets.push(facetFromSummary(digest, meta.sessionId))
      fromSummaries += 1
    }
  }

  if (!options.route || maxFacets <= 0) return { facets, fromSummaries, fromLlm, failed }

  const queue = metas.filter((meta) => !index.has(meta.sessionId)).slice(0, maxFacets)
  for (const meta of queue) {
    try {
      const result = await runStructured(runtime, {
        provider: options.route.provider,
        model: options.route.model,
        system: FACET_SYSTEM,
        prompt: buildFacetPrompt(meta),
        tool: { ...FACET_TOOL, validate: (value) => validateFacet(value, meta.sessionId) },
        maxOutputTokens: 1024,
        timeoutMs: runtime.config.timeoutMs,
        signal: options.signal,
        label: 'facet',
      })
      facets.push(result.value)
      fromLlm += 1
    } catch (error) {
      failed += 1
      runtime.logger.warn(`facet: session ${meta.sessionId} extraction failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return { facets, fromSummaries, fromLlm, failed }
}
