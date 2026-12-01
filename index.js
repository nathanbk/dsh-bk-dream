/**
 * dsh-bk-dream — background session summarizer and work-pattern analyst for
 * DeepSeek Harness.
 *
 * A pure host plugin: it registers slash commands and session-event listeners,
 * reads history through `ctx.sessionQuery`, runs auxiliary model calls through
 * `ctx.llm.stream`, and stores everything under `~/.dsh/dream`. It never writes
 * to the session log and never blocks a turn boundary.
 * @module dsh-bk-dream
 */
import { installAnalyzer } from './lib/analyze/index.js'
import { installDreamApi } from './lib/api.js'
import { installCommands } from './lib/commands.js'
import { resolveConfig } from './lib/config.js'
import { resolveDshHome } from './lib/paths.js'
import { createRuntime } from './lib/runtime.js'
import { createStore } from './lib/storage.js'
import { installSummarizer } from './lib/summarize.js'

export const name = 'bk-dream'

/**
 * Services this plugin cannot work without. Missing any of them keeps the
 * plugin unloaded (cordis gating) rather than half-working.
 */
export const inject = ['commands', 'sessionQuery', 'llm']

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} rawConfig profile patch entry config
 */
export function apply(ctx, rawConfig) {
  const dshHome = resolveDshHome()
  const { config, paths, warnings } = resolveConfig(rawConfig, dshHome)
  const store = createStore(paths)
  const runtime = createRuntime({ ctx, config, paths, store, dshHome })

  for (const warning of warnings) runtime.logger.warn(warning)
  runtime.logger.info(`started; dreamDir=${paths.root}`)

  ctx.effect(() => installSummarizer(ctx, runtime), 'bk-dream: summarizer')
  ctx.effect(() => installCommands(ctx, runtime), 'bk-dream: commands')
  ctx.effect(() => installAnalyzer(ctx, runtime), 'bk-dream: analyzer')
  // The read-only HTTP API for the Web panel is optional: no Web host, no route.
  ctx.inject(['webServer'], (child) => {
    child.effect(() => {
      try {
        const dispose = installDreamApi(child, runtime)
        runtime.logger.info('api: /bk-dream route registered')
        return dispose
      } catch (error) {
        runtime.logger.error(`api: registration failed: ${error instanceof Error ? error.stack : String(error)}`)
        throw error
      }
    }, 'bk-dream: api')
  })
  ctx.effect(
    () => () => {
      runtime.dispose()
      runtime.logger.info('disposed')
    },
    'bk-dream: lifecycle',
  )
}
