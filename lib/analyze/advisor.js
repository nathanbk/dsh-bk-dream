/**
 * Advisor stage: aggregated data + layered ledger history + current landing
 * spots → 3-6 concrete suggestions in four categories.
 *
 * Model output is untrusted: every field is type-checked, enum-clamped and
 * length-limited before it reaches the ledger.
 * @module dsh-bk-dream/analyze/advisor
 */
import { buildLedgerHistory } from '../ledger.js'
import { runStructured } from '../llm.js'
import { clampText, isRecord, oneOf, requiredText } from './validate.js'

export const SUGGESTION_TYPES = Object.freeze(['rule', 'skill', 'mcp-hook', 'workflow'])
export const SUGGESTION_PRIORITIES = Object.freeze(['high', 'medium', 'low'])
export const MAX_SUGGESTIONS = 6
const TITLE_CHARS = 80
const SUGGESTION_CHARS = 400
const EVIDENCE_CHARS = 300
const TARGET_CHARS = 120

export const ADVISOR_TOOL = Object.freeze({
  name: 'bk_dream_advisor',
  description:
    'Propose 3-6 evidence-backed workflow improvements for this developer. Call exactly once.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['suggestions'],
    properties: {
      suggestions: {
        type: 'array',
        minItems: 1,
        maxItems: MAX_SUGGESTIONS,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['type', 'title', 'suggestion', 'evidence', 'priority', 'target'],
          properties: {
            type: { type: 'string', enum: [...SUGGESTION_TYPES] },
            title: { type: 'string', minLength: 1 },
            suggestion: { type: 'string', minLength: 1 },
            evidence: { type: 'string' },
            priority: { type: 'string', enum: [...SUGGESTION_PRIORITIES] },
            target: { type: 'string' },
          },
        },
      },
    },
  },
})

const ADVISOR_SYSTEM = `You are a workflow improvement analyst for a developer using the DeepSeek Harness coding agent.

Analyze the aggregated session data and produce concrete, actionable suggestions. Rules:
- Only suggest things supported by EVIDENCE in the data. No generic advice.
- Type meanings:
  - rule: a rule to add to AGENTS.md (a convention the user repeats or keeps forgetting)
  - skill: a reusable skill to create (a multi-step task that recurs across sessions)
  - mcp-hook: an MCP server or harness hook/extension to add (repeated external operations or safety checks)
  - workflow: a workflow change (task sequencing, confirmation timing, tool usage habits)
- ALWAYS write every field (title, suggestion, evidence) in Chinese, regardless of the data language.
- CURRENT LANDING SPOT STATE (if present) shows what the user's AGENTS.md files and skills already contain. NEVER suggest a rule or skill that already exists there.
- 3-6 suggestions total. Prioritize repeated patterns over one-off events.
- For each suggestion, cite specific evidence (dates, file paths, error counts, session facets).
- PREVIOUS SUGGESTIONS (if present) are from earlier reports, with their status:
  - resolved: the friction is gone — NEVER propose it again.
  - rejected: declined — by the user explicitly, or by default after one review cycle without effect. NEVER propose it or a close variant again.
  - pending/persisted/stale: still up for review — do not re-propose unless this data clearly re-triggers it with new evidence.
- Do not propose something semantically identical to any previous suggestion, regardless of wording.
- Return the result ONLY by calling the bk_dream_advisor function with a valid JSON argument object.`

export const ADVISOR_PROMPT = `Analyze this DeepSeek Harness usage data and produce improvement suggestions by calling bk_dream_advisor exactly once.

IMPORTANT: Prioritize patterns that appear MULTIPLE times in the data. Every suggestion must cite evidence.`

/**
 * Render the analyzer context shared by the advisor and review prompts.
 * The ledger history is layered: active entries in full, terminal titles one line.
 * @param {Record<string, any>} data AggregatedData
 * @param {{ previous?: Array<Record<string, any>>, landingSpots?: string }} [options]
 */
export function buildDataContext(data, options = {}) {
  const facetLines = data.facets
    .slice(0, 30)
    .map(
      (facet) =>
        `- [${String(facet.sessionId).slice(0, 8)}] goal: ${clampText(facet.goal, 120)} | outcome: ${clampText(facet.outcome, 80)}${facet.friction ? ` | friction: ${clampText(facet.friction, 120)}` : ''}`,
    )
    .join('\n')
  const previousLines = buildLedgerHistory(options.previous)

  return [
    `Sessions analyzed: ${data.totalSessions}`,
    `Date range: ${data.dateRange.start} ~ ${data.dateRange.end}`,
    `Total hours: ${data.totalHours}`,
    `Git commits: ${data.gitCommits}`,
    `Input tokens: ${data.totalInputTokens.toLocaleString('en-US')} / Output tokens: ${data.totalOutputTokens.toLocaleString('en-US')}`,
    `Top tools: ${data.topTools.map((item) => `${item.tool}x${item.count}`).join(', ') || '(none)'}`,
    `Top projects: ${data.topProjects.map((item) => `${item.project}(${item.count})`).join(', ') || '(none)'}`,
    `Tool errors: ${data.friction.totalToolErrors} (${Object.entries(data.friction.toolErrorCategories)
      .map(([category, count]) => `${category}x${count}`)
      .join(', ')})`,
    `Short sessions (<10min): ${data.friction.shortSessions}`,
    `Repeated file edits: ${data.friction.repeatedFileEdits.map((item) => `${item.file}x${item.count}`).join(', ') || 'none'}`,
    '',
    'SESSION FACETS:',
    facetLines || '(none)',
    '',
    'RECENT FIRST PROMPTS:',
    data.firstPrompts.map((prompt, index) => `${index + 1}. ${prompt}`).join('\n') || '(none)',
    ...(previousLines
      ? ['', 'PREVIOUS SUGGESTIONS (from earlier reports, do not repeat resolved/rejected ones):', previousLines]
      : []),
    ...(options.landingSpots
      ? ['', 'CURRENT LANDING SPOT STATE (do not suggest what already exists here):', options.landingSpots]
      : []),
  ].join('\n')
}

/** Validate and clamp the model's suggestion list. Throws on an unusable shape. */
export function validateSuggestions(value) {
  if (!isRecord(value)) throw new Error('advisor: expected an object')
  const raw = Array.isArray(value.suggestions) ? value.suggestions : []
  const suggestions = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const title = requiredText(item.title, TITLE_CHARS)
    const suggestion = requiredText(item.suggestion, SUGGESTION_CHARS)
    if (title.length === 0 || suggestion.length === 0) continue
    suggestions.push({
      type: oneOf(item.type, SUGGESTION_TYPES, 'rule'),
      title,
      suggestion,
      evidence: clampText(item.evidence, EVIDENCE_CHARS),
      priority: oneOf(item.priority, SUGGESTION_PRIORITIES, 'medium'),
      target: clampText(item.target, TARGET_CHARS),
    })
    if (suggestions.length >= MAX_SUGGESTIONS) break
  }
  if (suggestions.length === 0) throw new Error('advisor: no usable suggestions')
  return suggestions
}

/**
 * Run the advisor stage. Returns `null` (never throws) when the model fails, so
 * a failed stage degrades the report instead of aborting the whole analysis.
 * @param {object} runtime
 * @param {{ data: Record<string, any>, ledger?: Array<Record<string, any>>, landingSpots?: string, route: {provider:string,model:string}, signal?: AbortSignal }} options
 */
export async function generateSuggestions(runtime, options) {
  const { data, route, ledger, landingSpots, signal } = options
  try {
    const result = await runStructured(runtime, {
      provider: route.provider,
      model: route.model,
      system: ADVISOR_SYSTEM,
      prompt: `${ADVISOR_PROMPT}\n\nDATA:\n${buildDataContext(data, { previous: ledger, landingSpots })}`,
      tool: { ...ADVISOR_TOOL, validate: validateSuggestions },
      maxOutputTokens: 4096,
      timeoutMs: runtime.config.timeoutMs,
      signal,
      label: 'advisor',
    })
    return result.value
  } catch (error) {
    runtime.logger.warn(`advisor: generation failed: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}
