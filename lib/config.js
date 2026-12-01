/**
 * Configuration: defaults, normalization, and the optional runtime overlay.
 *
 * Precedence (highest first): `<dreamDir>/config.json` overlay > the profile
 * patch entry's `config` object > built-in defaults. The loader validates the
 * patch config; this module additionally normalizes untrusted values so a hand
 * edited config can never crash the plugin.
 * @module dsh-bk-dream/config
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dreamPaths, resolveDreamDir } from './paths.js'

/** Built-in defaults. Kept behavior-compatible with the pi `bk-dream` defaults. */
export const DEFAULTS = Object.freeze({
  // ── data ────────────────────────────────────────────────────────────────
  dreamDir: null,
  // ── summarizer ──────────────────────────────────────────────────────────
  passive: false,
  summarizeAfterTokens: 10000,
  maxChunkTokens: 30000,
  maxInputBytes: 400000,
  maxOutputTokens: 1200,
  timeoutMs: 180000,
  includeSubagents: false,
  summarizeModel: null,
  // ── analysis ────────────────────────────────────────────────────────────
  maxSessions: 30,
  maxFacets: 20,
  analyzePromptAfter: 30,
  analyzeModel: null,
  // ── privacy ─────────────────────────────────────────────────────────────
  toolResultChars: 800,
  toolArgsChars: 400,
  // ── behavior ────────────────────────────────────────────────────────────
  showNotifications: true,
})

const INT_BOUNDS = Object.freeze({
  summarizeAfterTokens: [500, 10_000_000],
  maxChunkTokens: [1000, 2_000_000],
  maxInputBytes: [10_000, 10_000_000],
  maxOutputTokens: [100, 32_000],
  timeoutMs: [5_000, 1_800_000],
  maxSessions: [1, 5000],
  maxFacets: [0, 500],
  analyzePromptAfter: [1, 100_000],
  toolResultChars: [100, 100_000],
  toolArgsChars: [100, 100_000],
})

const BOOLEAN_KEYS = ['passive', 'includeSubagents', 'showNotifications']
const MODEL_KEYS = ['summarizeModel', 'analyzeModel']

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeModel(value) {
  if (!isRecord(value)) return null
  const provider = typeof value.provider === 'string' ? value.provider.trim() : ''
  const model = typeof value.model === 'string' ? value.model.trim() : ''
  if (provider.length === 0 || model.length === 0) return null
  return { provider, model }
}

/**
 * Normalize a raw config object into the known key set.
 * Unknown keys and invalid values are dropped (and reported as warnings).
 * @param {Record<string, unknown> | undefined} raw
 * @returns {{ value: Record<string, any>, warnings: string[] }}
 */
export function normalizeConfig(raw) {
  const warnings = []
  const value = {}
  if (!isRecord(raw)) return { value, warnings }

  for (const [key, bounds] of Object.entries(INT_BOUNDS)) {
    const candidate = raw[key]
    if (candidate === undefined || candidate === null) continue
    // `maxFacets: 0` is a meaningful value: it disables LLM facet extraction.
    const minimum = key === 'maxFacets' ? 0 : 1
    if (!Number.isInteger(candidate) || candidate < minimum) {
      warnings.push(`config.${key}: expected ${minimum === 0 ? 'a non-negative' : 'a positive'} integer, got ${JSON.stringify(candidate)} — ignored`)
      continue
    }
    const [min, max] = bounds
    const clamped = Math.min(max, Math.max(min, candidate))
    if (clamped !== candidate) warnings.push(`config.${key}: clamped ${candidate} to ${clamped}`)
    value[key] = clamped
  }

  for (const key of BOOLEAN_KEYS) {
    const candidate = raw[key]
    if (candidate === undefined || candidate === null) continue
    if (typeof candidate !== 'boolean') {
      warnings.push(`config.${key}: expected a boolean, got ${JSON.stringify(candidate)} — ignored`)
      continue
    }
    value[key] = candidate
  }

  for (const key of MODEL_KEYS) {
    const candidate = raw[key]
    if (candidate === undefined || candidate === null) continue
    const model = normalizeModel(candidate)
    if (model === null) warnings.push(`config.${key}: expected { provider, model } — ignored`)
    else value[key] = model
  }

  if (raw.dreamDir !== undefined && raw.dreamDir !== null) {
    if (typeof raw.dreamDir === 'string' && raw.dreamDir.trim().length > 0) value.dreamDir = raw.dreamDir.trim()
    else warnings.push('config.dreamDir: expected a non-empty string — ignored')
  }

  return { value, warnings }
}

function readJsonQuiet(path) {
  try {
    if (!existsSync(path)) return undefined
    return JSON.parse(readFileSync(path, 'utf-8'))
  } catch {
    return undefined
  }
}

/**
 * Resolve the effective configuration.
 *
 * `dreamDir` and the store paths are fixed from the patch layer + defaults;
 * the `config.json` overlay is read from that resolved directory and can
 * change behavior keys (not the directory itself, to keep the layering stable).
 * @param {Record<string, unknown> | undefined} patchConfig
 * @param {string} dshHome
 * @returns {{ config: Record<string, any>, paths: ReturnType<typeof dreamPaths>, warnings: string[] }}
 */
export function resolveConfig(patchConfig, dshHome) {
  const patch = normalizeConfig(patchConfig)
  const base = { ...DEFAULTS, ...patch.value }
  const dreamDir = resolveDreamDir(base, dshHome)
  const paths = dreamPaths(dreamDir)

  const overlayRaw = readJsonQuiet(paths.configFile)
  const overlay = normalizeConfig(overlayRaw)
  const config = { ...base, ...overlay.value }
  // The overlay must never move the data root under our feet.
  config.dreamDir = dreamDir

  return { config, paths, warnings: [...patch.warnings, ...overlay.warnings] }
}

/**
 * Persist an overlay patch into `<dreamDir>/config.json`, preserving other keys.
 * @param {ReturnType<typeof dreamPaths>} paths
 * @param {Record<string, unknown>} patch
 * @returns {Record<string, unknown>} the merged overlay document
 */
export function writeOverlay(paths, patch) {
  const current = readJsonQuiet(paths.configFile)
  const merged = { ...(isRecord(current) ? current : {}), ...patch }
  mkdirSync(paths.root, { recursive: true })
  const tmp = `${paths.configFile}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf-8')
  renameSync(tmp, paths.configFile)
  return merged
}

/** Re-read the overlay and apply it to an existing config object. */
export function reloadOverlay(paths, baseConfig) {
  const overlayRaw = readJsonQuiet(paths.configFile)
  const overlay = normalizeConfig(overlayRaw)
  const config = { ...baseConfig, ...overlay.value, dreamDir: baseConfig.dreamDir }
  return config
}
