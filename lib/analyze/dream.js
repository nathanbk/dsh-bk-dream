/**
 * Dream stage: the "mirror" half of the report.
 *
 * Takes aggregated data, sampled user messages (≤120 × 150 chars) and the
 * previous portrait, and returns a portrait, a bias radar, and cross-domain
 * collisions. Everything is normalized and clamped before storage.
 * @module dsh-bk-dream/analyze/dream
 */
import { runStructured } from '../llm.js'
import { clampText, isRecord, requiredText } from './validate.js'

export const SAMPLE_LIMIT = 120
export const SAMPLE_CHARS = 150
export const PORTRAIT_CHARS = 4000
export const BIAS_LIMIT = 5
export const COLLISION_LIMIT = 5

export const DREAM_TOOL = Object.freeze({
  name: 'bk_dream_profile',
  description:
    'Write the developer portrait, bias radar and cross-domain collisions from the session data. Call exactly once.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['portrait', 'biases', 'collisions'],
    properties: {
      portrait: { type: 'string', minLength: 1, description: '关于你：用户画像，第二人称' },
      biases: {
        type: 'array',
        maxItems: BIAS_LIMIT,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['bias', 'evidence', 'cost', 'requirement'],
          properties: {
            bias: { type: 'string', minLength: 1 },
            evidence: { type: 'string' },
            cost: { type: 'string' },
            requirement: { type: 'string' },
          },
        },
      },
      collisions: { type: 'array', maxItems: COLLISION_LIMIT, items: { type: 'string' } },
    },
  },
})

const DREAM_SYSTEM = `You are the dream analyst for bk-dream, a background memory extension for the DeepSeek Harness coding agent.

You look at a developer's session data and produce three things: a personal portrait, a bias radar, and cross-domain collisions. This is NOT a workflow report — it is a mirror and a catalyst.

Rules:
- PORTRAIT (关于你): who the user is as a thinker and worker. Infer decision style, emotional patterns, energy patterns, strengths and struggles. Write in second person ("你"). Tone: 中性客观：先陈述观察到的模式，再给一句可操作的引导.
- BIASES (偏见雷达): blind spots in how the user works. Each bias must have: the bias name, concrete data evidence, the cost the user pays, and a discipline-level improvement requirement. Tone: 直接具体：指出偏见、代价与改进要求，不绕弯子.
- COLLISIONS (碰撞): unexpected connections ACROSS different data dimensions (time x quality, project x project, tool x behavior). Frame each as a question ("你有没有注意到……？") that sparks an aha. Do not restate suggestions.
- Write in Chinese.
- Never invent facts not present in the data. When unsure, phrase as possibility ("数据显示你有……倾向"), not certainty.
- The previous portrait is context: evolve it, don't reset it.
- Return the result ONLY by calling the bk_dream_profile function with a valid JSON argument object.`

export const DREAM_PROMPT = `Analyze this developer's session data and produce a portrait, bias radar, and collisions by calling bk_dream_profile exactly once.`

/** Clamp a message sample list into the send budget. */
export function normalizeSamples(samples) {
  return (Array.isArray(samples) ? samples : [])
    .map((sample) => clampText(sample, SAMPLE_CHARS))
    .filter((sample) => sample.length > 0)
    .slice(0, SAMPLE_LIMIT)
}

/** Render the dream-stage data context. */
export function buildDreamDataContext(data, samples, profile = {}) {
  const sampleLines = normalizeSamples(samples)
    .map((sample, index) => `${index + 1}. ${sample}`)
    .join('\n')
  return [
    `Sessions analyzed: ${data.totalSessions}`,
    `Date range: ${data.dateRange.start} ~ ${data.dateRange.end}`,
    `Total hours: ${data.totalHours}`,
    `Top tools: ${data.topTools.map((item) => `${item.tool}x${item.count}`).join(', ') || '(none)'}`,
    `Top projects: ${data.topProjects.map((item) => `${item.project}(${item.count})`).join(', ') || '(none)'}`,
    `Tool errors: ${data.friction.totalToolErrors} (${Object.entries(data.friction.toolErrorCategories)
      .map(([category, count]) => `${category}x${count}`)
      .join(', ')})`,
    `Short sessions (<10min): ${data.friction.shortSessions}`,
    `Repeated file edits: ${data.friction.repeatedFileEdits.map((item) => `${item.file}x${item.count}`).join(', ') || 'none'}`,
    `Git commits: ${data.gitCommits}`,
    '',
    'SESSION SUMMARIES:',
    data.facets
      .slice(0, 30)
      .map(
        (facet) =>
          `- [${String(facet.sessionId).slice(0, 8)}] goal: ${clampText(facet.goal, 100)} | outcome: ${clampText(facet.outcome, 60)}`,
      )
      .join('\n') || '(none)',
    '',
    'USER MESSAGE SAMPLES:',
    sampleLines || '(none)',
    '',
    'PREVIOUS PORTRAIT:',
    typeof profile.portrait === 'string' && profile.portrait.length > 0 ? profile.portrait : '(none)',
    '',
    'PREVIOUS BIASES:',
    (Array.isArray(profile.biases) ? profile.biases : []).map((bias, index) => `${index + 1}. ${bias}`).join('\n') || '(none)',
  ].join('\n')
}

/** Validate and clamp the model's dream output. Throws on an unusable shape. */
export function validateDream(value) {
  if (!isRecord(value)) throw new Error('dream: expected an object')
  const portrait = requiredText(value.portrait, PORTRAIT_CHARS)
  if (portrait.length === 0) throw new Error('dream: empty portrait')
  const biases = []
  for (const item of Array.isArray(value.biases) ? value.biases : []) {
    if (!isRecord(item)) continue
    const bias = requiredText(item.bias, 60)
    if (bias.length === 0) continue
    biases.push({
      bias,
      evidence: clampText(item.evidence, 200),
      cost: clampText(item.cost, 200),
      requirement: clampText(item.requirement, 200),
    })
    if (biases.length >= BIAS_LIMIT) break
  }
  const collisions = (Array.isArray(value.collisions) ? value.collisions : [])
    .map((item) => clampText(item, 200))
    .filter((item) => item.length > 0)
    .slice(0, COLLISION_LIMIT)
  return { portrait, biases, collisions }
}

/**
 * Run the dream stage. Returns `null` on failure (the report degrades, the old
 * profile is kept).
 */
export async function generateDream(runtime, options) {
  const { data, samples, profile, route, signal } = options
  try {
    const result = await runStructured(runtime, {
      provider: route.provider,
      model: route.model,
      system: DREAM_SYSTEM,
      prompt: `${DREAM_PROMPT}\n\nDATA:\n${buildDreamDataContext(data, samples, profile)}`,
      tool: { ...DREAM_TOOL, validate: validateDream },
      maxOutputTokens: 4096,
      timeoutMs: runtime.config.timeoutMs,
      signal,
      label: 'dream',
    })
    return result.value
  } catch (error) {
    runtime.logger.warn(`dream: generation failed: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}
