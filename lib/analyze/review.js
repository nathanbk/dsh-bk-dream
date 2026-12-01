/**
 * Review stage: judge last round's still-active suggestions against this
 * round's data plus the landing-spot diff.
 *
 * Only active (non-terminal) entries are ever reviewed. A verdict of
 * `persisted` / `stale` becomes the default-veto `rejected` in the ledger
 * (see `lib/ledger.js`); only `resolved` survives as a terminal success.
 * @module dsh-bk-dream/analyze/review
 */
import { runStructured } from '../llm.js'
import { buildDataContext } from './advisor.js'
import { landingAddedLines } from './landing.js'
import { clampText, isRecord, oneOf } from './validate.js'

export const REVIEW_VERDICTS = Object.freeze(['resolved', 'persisted', 'stale'])
const NOTE_CHARS = 300

export const REVIEW_TOOL = Object.freeze({
  name: 'bk_dream_review',
  description: 'Review each previously proposed suggestion against the new data. Call exactly once.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['reviews'],
    properties: {
      reviews: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'status', 'note'],
          properties: {
            id: { type: 'string', minLength: 1, description: '对应的建议 id，必须原样返回' },
            status: { type: 'string', enum: [...REVIEW_VERDICTS] },
            note: { type: 'string', description: '判定依据（一句话，中文）' },
          },
        },
      },
    },
  },
})

const REVIEW_SYSTEM = `You are reviewing previously made workflow suggestions against a NEW period of session data, plus the CURRENT state of their landing spots (AGENTS.md / skills directories).

For each suggestion, judge by DIFFING the landing spot snapshot (at proposal time) against the current landing spot state:
1. Snapshot does NOT contain it, current state DOES -> the user implemented it after seeing the suggestion -> resolved, note must say so (e.g. "用户已落实：AGENTS.md 新增该规则").
2. Snapshot ALREADY contains it, current state too -> the rule/skill already existed when proposed (redundant suggestion) -> resolved, note must say "冗余建议：提议时该规则已存在".
3. Neither contains it -> not implemented; fall back to friction signals:
   - resolved: the evidence pattern behind it is GONE from this data.
   - persisted: the same friction clearly STILL appears (cite the current evidence).
   - stale: the related scenario does not appear in this data at all.

Rules:
- Judge ONLY from the data provided. Never invent signals.
- Return exactly one review per suggestion id below, unchanged. Write notes in Chinese.
- Return the result ONLY by calling the bk_dream_review function with a valid JSON argument object.`

export const REVIEW_PROMPT = `Review each previous suggestion against the new session data below by calling bk_dream_review exactly once.`

/** Validate reviews against the known entry ids; unknown ids are dropped. Throws when none survive. */
export function validateReviews(value, knownIds) {
  if (!isRecord(value)) throw new Error('review: expected an object')
  const allowed = knownIds instanceof Set ? knownIds : new Set(Array.isArray(knownIds) ? knownIds : [])
  const seen = new Set()
  const reviews = []
  for (const item of Array.isArray(value.reviews) ? value.reviews : []) {
    if (!isRecord(item) || typeof item.id !== 'string') continue
    if (!allowed.has(item.id) || seen.has(item.id)) continue
    if (!REVIEW_VERDICTS.includes(item.status)) continue
    seen.add(item.id)
    reviews.push({
      id: item.id,
      status: oneOf(item.status, REVIEW_VERDICTS, 'stale'),
      note: clampText(item.note, NOTE_CHARS),
    })
  }
  if (reviews.length === 0) throw new Error('review: no usable reviews')
  return reviews
}

/**
 * Run the review stage. Returns `[]` when there is nothing to review, `null`
 * when the model fails (the ledger is then left untouched this round).
 * @param {object} runtime
 * @param {{ data: Record<string, any>, entries: Array<Record<string, any>>, landing?: string, snapshotAtProposal?: string, route: {provider:string,model:string}, signal?: AbortSignal }} options
 */
export async function reviewSuggestions(runtime, options) {
  const entries = Array.isArray(options.entries) ? options.entries : []
  if (entries.length === 0) return []
  const { data, route, landing, snapshotAtProposal, signal } = options

  const list = entries
    .map(
      (entry) =>
        `- ${entry.id}: ${clampText(entry.title, 80)} | target: ${entry.target || 'none'} | suggestion: ${clampText(entry.suggestion, 200)} | original evidence: ${clampText(entry.evidence, 160)}`,
    )
    .join('\n')
  const added = landingAddedLines(snapshotAtProposal, landing)

  try {
    const result = await runStructured(runtime, {
      provider: route.provider,
      model: route.model,
      system: REVIEW_SYSTEM,
      prompt: [
        REVIEW_PROMPT,
        '',
        'SUGGESTIONS TO REVIEW:',
        list,
        ...(snapshotAtProposal
          ? ['', 'LANDING SPOT AT PROPOSAL TIME (when these suggestions were made):', snapshotAtProposal]
          : []),
        ...(landing ? ['', 'CURRENT LANDING SPOT STATE:', landing] : []),
        ...(added ? ['', 'LINES ADDED SINCE PROPOSAL (strong evidence the user implemented something):', added] : []),
        '',
        'DATA:',
        buildDataContext(data),
      ].join('\n'),
      tool: {
        ...REVIEW_TOOL,
        validate: (value) => validateReviews(value, new Set(entries.map((entry) => entry.id))),
      },
      maxOutputTokens: 2048,
      timeoutMs: runtime.config.timeoutMs,
      signal,
      label: 'review',
    })
    return result.value
  } catch (error) {
    runtime.logger.warn(`review: failed: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}
