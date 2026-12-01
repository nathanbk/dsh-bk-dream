/**
 * Background LLM calls with a structured-output contract.
 *
 * One-shot auxiliary requests: the plugin never creates a turn, never injects
 * into the conversation, and never touches the session log. Output is obtained
 * preferentially from a tool call (provider-native JSON), with a text-JSON
 * fallback for models or routes that ignore the tool.
 * @module dsh-bk-dream/llm
 */

/** Combine an arbitrary set of AbortSignals into one (Node 20 friendly). */
export function anySignal(signals) {
  const active = signals.filter(Boolean)
  const controller = new AbortController()
  for (const signal of active) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      return controller.signal
    }
  }
  for (const signal of active) {
    signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true })
  }
  return controller.signal
}

/** Strip code fences / prose and return the first balanced JSON object, or undefined. */
export function extractJsonObject(text) {
  if (typeof text !== 'string') return undefined
  const start = text.indexOf('{')
  if (start < 0) return undefined
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, index + 1))
        } catch {
          return undefined
        }
      }
    }
  }
  return undefined
}

function collectStream(stream) {
  return (async () => {
    const textParts = []
    const toolCalls = new Map()
    let usage
    let finish
    for await (const chunk of stream) {
      if (!chunk || typeof chunk !== 'object') continue
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') textParts.push(chunk.text)
      else if (chunk.type === 'tool-call-delta') {
        const id = String(chunk.id ?? 'default')
        const entry = toolCalls.get(id) ?? { id, name: '', arguments: '' }
        if (typeof chunk.name === 'string' && chunk.name.length > 0) entry.name = chunk.name
        if (typeof chunk.argumentsDelta === 'string') entry.arguments += chunk.argumentsDelta
        toolCalls.set(id, entry)
      } else if (chunk.type === 'block-end') {
        // Non-streaming adapters may settle one complete block instead of deltas.
        const block = chunk.block
        if (block?.type === 'tool-call' && typeof block.arguments === 'string') {
          const id = String(block.id ?? 'default')
          toolCalls.set(id, {
            id,
            name: typeof block.name === 'string' ? block.name : '',
            arguments: block.arguments,
          })
        } else if (block?.type === 'text' && typeof block.text === 'string') {
          textParts.push(block.text)
        }
      } else if (chunk.type === 'usage' && chunk.usage) usage = chunk.usage
      else if (chunk.type === 'finish') finish = chunk.reason
    }
    return { text: textParts.join(''), toolCalls: [...toolCalls.values()], usage, finish }
  })()
}

function parseFinishError(finish) {
  if (finish && (finish.kind === 'error' || finish.kind === 'aborted')) {
    const message = finish.failure && typeof finish.failure.message === 'string' ? finish.failure.message : 'model request failed'
    const error = new Error(message)
    if (finish.failure && typeof finish.failure.code === 'string') error.code = finish.failure.code
    return error
  }
  return undefined
}

function withDeadline(signal, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()
  return {
    signal: anySignal([signal, controller.signal]),
    clear: () => clearTimeout(timer),
  }
}

/**
 * One structured background call.
 *
 * @param {object} runtime plugin runtime (ctx/config/store/logger)
 * @param {object} options
 * @param {string} options.provider
 * @param {string} options.model
 * @param {string} options.system
 * @param {string} options.prompt
 * @param {{ name: string, description: string, parameters: Record<string, unknown>, validate: (value: any) => any }} options.tool
 * @param {number} [options.maxOutputTokens]
 * @param {number} [options.timeoutMs]
 * @param {AbortSignal} [options.signal]
 * @param {string} [options.label]
 * @returns {Promise<{ value: any, via: 'tool'|'text', usage?: any }>}
 */
export async function runStructured(runtime, options) {
  const { ctx, config, store, logger } = runtime
  const timeoutMs = Number.isInteger(options.timeoutMs) ? options.timeoutMs : config.timeoutMs
  const maxTokens = Number.isInteger(options.maxOutputTokens) ? options.maxOutputTokens : config.maxOutputTokens
  const toolName = options.tool.name

  let lastError
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const deadline = withDeadline(options.signal, timeoutMs)
    try {
      const system =
        attempt === 0
          ? options.system
          : `${options.system}\n\nIMPORTANT: You MUST call the \`${toolName}\` function with a single valid JSON argument object. Do not answer with prose.`
      const stream = ctx.llm.stream({
        provider: options.provider,
        model: options.model,
        system,
        messages: [{ role: 'user', content: [{ type: 'text', text: options.prompt }] }],
        tools: [
          {
            name: toolName,
            description: options.tool.description,
            parameters: options.tool.parameters,
          },
        ],
        temperature: 0,
        maxTokens,
        signal: deadline.signal,
      })
      const result = await collectStream(stream)
      deadline.clear()
      const finishError = parseFinishError(result.finish)
      if (finishError) throw finishError

      const attemptValue = (() => {
        const tool = result.toolCalls.find((call) => call.name === toolName) ?? result.toolCalls[0]
        if (tool && tool.arguments.trim().length > 0) {
          try {
            return { parsed: JSON.parse(tool.arguments), via: 'tool' }
          } catch {
            /* fall through to text */
          }
        }
        const parsed = extractJsonObject(result.text)
        if (parsed !== undefined) return { parsed, via: 'text' }
        return undefined
      })()

      if (attemptValue === undefined) throw new Error(`model returned no usable ${toolName} arguments`)

      const value = options.tool.validate(attemptValue.parsed)
      void store.stats
        .update((stats) => ({
          ...stats,
          llmCalls: stats.llmCalls + 1,
          providerInputTokens: stats.providerInputTokens + (result.usage?.inputTokens ?? 0),
          providerOutputTokens: stats.providerOutputTokens + (result.usage?.outputTokens ?? 0),
        }))
        .catch(() => {})
      return { value, via: attemptValue.via, usage: result.usage }
    } catch (error) {
      deadline.clear()
      lastError = error
      if (options.signal?.aborted) throw options.signal.reason ?? error
      logger.warn(`${options.label ?? 'llm'}: attempt ${attempt + 1} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  await store.stats
    .update((stats) => ({ ...stats, llmFailures: stats.llmFailures + 1 }))
    .catch(() => {})
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}
