/**
 * Landing-spot snapshot: what the user's instruction/skill surfaces currently
 * contain.
 *
 * The next analysis diffs this snapshot against the one captured when the last
 * suggestions were proposed: "absent then, present now" means the user
 * implemented it; "present in both" means the suggestion was redundant. This is
 * the review layer's key signal, so it must be deterministic and text-only.
 * @module dsh-bk-dream/analyze/landing
 */
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readTextFile } from '../storage.js'

const AGENTS_MAX_CHARS = 6000
const SKILL_LIST_MAX = 120

/** Every place the plugin looks for rules or skills. */
export function landingSources({ dshHome, cwd, homeDir = homedir() }) {
  const sources = []
  if (typeof dshHome === 'string' && dshHome.length > 0) {
    sources.push({ kind: 'file', path: join(dshHome, 'AGENTS.md'), label: '<dsh-home>/AGENTS.md' })
    sources.push({ kind: 'dir', path: join(dshHome, 'skills'), label: '<dsh-home>/skills' })
  }
  if (typeof homeDir === 'string' && homeDir.length > 0) {
    sources.push({ kind: 'dir', path: join(homeDir, '.agents', 'skills'), label: '~/.agents/skills' })
  }
  if (typeof cwd === 'string' && cwd.length > 0) {
    sources.push({ kind: 'file', path: join(cwd, 'AGENTS.md'), label: '<cwd>/AGENTS.md' })
    sources.push({ kind: 'dir', path: join(cwd, '.dsh', 'skills'), label: '<cwd>/.dsh/skills' })
    sources.push({ kind: 'dir', path: join(cwd, '.agents', 'skills'), label: '<cwd>/.agents/skills' })
  }
  return sources
}

function readAgentsFile(path) {
  const text = readTextFile(path, undefined)
  if (typeof text !== 'string' || text.trim().length === 0) return undefined
  const trimmed = text.trim()
  return trimmed.length > AGENTS_MAX_CHARS ? `${trimmed.slice(0, AGENTS_MAX_CHARS - 1)}…` : trimmed
}

function listDir(path) {
  if (!existsSync(path)) return undefined
  try {
    const names = readdirSync(path)
      .filter((name) => !name.startsWith('.'))
      .sort()
    return names.length > SKILL_LIST_MAX ? [...names.slice(0, SKILL_LIST_MAX), `… 共 ${names.length} 项`] : names
  } catch {
    return undefined
  }
}

/**
 * Build the normalized landing snapshot text.
 *
 * Missing files/directories are silently skipped; an entirely absent
 * environment yields an empty string (the store ignores empty snapshots).
 * @param {{ dshHome?: string, cwd?: string, homeDir?: string }} options
 * @returns {string}
 */
export function collectLandingSnapshot(options = {}) {
  const sections = []
  for (const source of landingSources(options)) {
    if (source.kind === 'file') {
      const content = readAgentsFile(source.path)
      if (content !== undefined) sections.push(`--- ${source.label} ---\n${content}`)
      continue
    }
    const names = listDir(source.path)
    if (names !== undefined) sections.push(`--- skills under ${source.label} (${names.length}) ---\n${names.join(', ')}`)
  }
  return sections.join('\n\n')
}

/** Refresh and persist the landing snapshot. Returns the snapshot text. */
export function refreshLanding(runtime, { cwd } = {}) {
  const text = collectLandingSnapshot({ dshHome: runtime.dshHome, cwd })
  if (text.trim().length > 0) runtime.store.landing.write(text)
  return text
}

/**
 * Textual diff between two snapshots, used as review evidence.
 * Reports added lines only (rules the user added after the proposals).
 * @param {string|undefined} before snapshot at proposal time
 * @param {string|undefined} after current snapshot
 * @returns {string} empty string when nothing was added
 */
export function landingAddedLines(before, after) {
  const beforeLines = new Set(
    String(before ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
  )
  const added = []
  for (const line of String(after ?? '').split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0 || beforeLines.has(trimmed)) continue
    added.push(trimmed)
  }
  return added
    .filter((line) => !line.startsWith('--- '))
    .slice(0, 60)
    .join('\n')
}
