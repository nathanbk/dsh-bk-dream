/**
 * Validation helpers for untrusted structured model output.
 *
 * Every LLM-produced field goes through here: type check, enum clamp, and a
 * hard length bound. The analyzer never trusts the model's shape or size.
 * @module dsh-bk-dream/analyze/validate
 */

/** Plain-object check. */
export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Trim one string field and clamp it to `maxChars` (ellipsis included).
 * Non-strings become the fallback.
 */
export function clampText(value, maxChars, fallback = '') {
  if (typeof value !== 'string') return fallback
  const text = value.trim()
  if (text.length === 0) return fallback
  if (!Number.isInteger(maxChars) || maxChars <= 0 || text.length <= maxChars) return text
  if (maxChars === 1) return text.slice(0, 1)
  return `${text.slice(0, maxChars - 1)}…`
}

/** Clamp a string to a length bound and require it to stay non-empty. */
export function requiredText(value, maxChars) {
  return clampText(value, maxChars, '')
}

/** Return `value` when it is one of `allowed`, otherwise `fallback`. */
export function oneOf(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback
}
