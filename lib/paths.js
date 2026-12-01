/**
 * Filesystem locations for dsh-bk-dream.
 *
 * The harness keeps all user data under one root: an explicit `DSH_HOME`
 * override, then `~/.dsh`. Dream data defaults to `<dsh home>/dream` and can be
 * relocated with the plugin's `dreamDir` config value.
 * @module dsh-bk-dream/paths
 */
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

/** Expand a leading `~` / `~/` against the OS home directory. */
export function expandHomePath(value) {
  if (typeof value !== 'string') return value
  const text = value.trim()
  if (text === '~') return homedir()
  if (text.startsWith('~/')) return join(homedir(), text.slice(2))
  return text
}

/** Resolve the DeepSeek Harness home: explicit config > `$DSH_HOME` > `~/.dsh`. */
export function resolveDshHome(configured) {
  const explicit = expandHomePath(configured)
  if (typeof explicit === 'string' && explicit.length > 0) return explicit
  const fromEnv = expandHomePath(process.env.DSH_HOME)
  if (typeof fromEnv === 'string' && fromEnv.length > 0) return fromEnv
  return join(homedir(), '.dsh')
}

/** Resolve the dream data root (absolute). */
export function resolveDreamDir(config, dshHome) {
  const configured = expandHomePath(config && config.dreamDir)
  if (typeof configured === 'string' && configured.length > 0) {
    return isAbsolute(configured) ? configured : join(dshHome, configured)
  }
  return join(dshHome, 'dream')
}

/** Every path the plugin owns under one resolved dream root. */
export function dreamPaths(root) {
  return {
    root,
    sessions: join(root, 'sessions'),
    cursors: join(root, 'cursors'),
    reports: join(root, 'reports'),
    logs: join(root, 'logs'),
    configFile: join(root, 'config.json'),
    stats: join(root, 'stats.json'),
    suggestions: join(root, 'suggestions.json'),
    profile: join(root, 'profile.json'),
    landing: join(root, 'landing-last.md'),
    log: join(root, 'logs', 'dream.log'),
  }
}
