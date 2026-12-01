/**
 * Aggregator: cross-session totals and friction signals (pure function).
 *
 * Ported from the pi extension's `src/analysis/aggregator.ts` with two
 * tolerances: `modifiedFiles` may be a Set (the DSH parser's native shape) or
 * an array, and the error counters may come either flat (`toolErrors`) or
 * nested (`errors.total`).
 * @module dsh-bk-dream/analyze/aggregate
 */

export const REPEATED_EDIT_THRESHOLD = 3
export const SHORT_SESSION_MINUTES = 10
export const TOP_TOOLS = 10
export const TOP_PROJECTS = 8
export const FIRST_PROMPTS = 15
export const REPEATED_FILE_EDITS = 10

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Day part of a start time that is either an ISO string or epoch ms. */
function dateKey(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString().slice(0, 10)
  if (typeof value === 'string' && value.length > 0) return value.slice(0, 10)
  return ''
}

function filesOf(session) {
  if (session.modifiedFiles instanceof Set) return [...session.modifiedFiles]
  if (Array.isArray(session.filesModified)) return session.filesModified
  if (Array.isArray(session.modifiedFiles)) return session.modifiedFiles
  return []
}

function toolErrorsOf(session) {
  // The DSH parser emits both shapes; the structured one wins when present.
  if (Number.isFinite(session.errors?.total)) return session.errors.total
  if (Number.isFinite(session.toolErrors)) return session.toolErrors
  return 0
}

function errorCategoriesOf(session) {
  if (isRecord(session.errors?.categories)) return session.errors.categories
  if (isRecord(session.toolErrorCategories)) return session.toolErrorCategories
  return {}
}

function topEntries(record, limit) {
  return Object.entries(record)
    .sort((left, right) => right[1] - left[1])
    .slice(0, limit)
}

/**
 * Aggregate per-session metadata into the analyzer's report input.
 * @param {Array<Record<string, any>>} sessions
 * @param {Array<{sessionId:string,goal:string,outcome:string,friction:string}>} facets
 * @returns {Record<string, any>} AggregatedData
 */
export function aggregateData(sessions, facets) {
  const list = Array.isArray(sessions) ? sessions : []
  const toolCounts = {}
  const fileEditCounts = {}
  const errorCategories = {}
  const projects = {}
  const dates = []

  let totalHours = 0
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let gitCommits = 0
  let totalToolErrors = 0
  let shortSessions = 0

  for (const session of list) {
    dates.push(session.startTime)
    totalHours += (Number.isFinite(session.durationMinutes) ? session.durationMinutes : 0) / 60
    totalInputTokens += Number.isFinite(session.inputTokens) ? session.inputTokens : 0
    totalOutputTokens += Number.isFinite(session.outputTokens) ? session.outputTokens : 0
    gitCommits += Number.isFinite(session.gitCommits) ? session.gitCommits : 0
    totalToolErrors += toolErrorsOf(session)
    const durationMinutes = Number.isFinite(session.durationMinutes) ? session.durationMinutes : 0
    if (durationMinutes < SHORT_SESSION_MINUTES) shortSessions += 1

    if (typeof session.project === 'string' && session.project.length > 0) {
      projects[session.project] = (projects[session.project] ?? 0) + 1
    }
    if (isRecord(session.toolCounts)) {
      for (const [tool, count] of Object.entries(session.toolCounts)) {
        if (!Number.isFinite(count)) continue
        toolCounts[tool] = (toolCounts[tool] ?? 0) + count
      }
    }
    for (const file of filesOf(session)) {
      if (typeof file === 'string' && file.length > 0) fileEditCounts[file] = (fileEditCounts[file] ?? 0) + 1
    }
    for (const [category, count] of Object.entries(errorCategoriesOf(session))) {
      if (!Number.isFinite(count)) continue
      errorCategories[category] = (errorCategories[category] ?? 0) + count
    }
  }

  const sortedDates = dates.filter((item) => typeof item === 'string').sort((left, right) => left.localeCompare(right))
  const repeatedFileEdits = Object.entries(fileEditCounts)
    .filter(([, count]) => count >= REPEATED_EDIT_THRESHOLD)
    .sort((left, right) => right[1] - left[1])
    .slice(0, REPEATED_FILE_EDITS)
    .map(([file, count]) => ({ file, count }))

  return {
    totalSessions: list.length,
    facets: Array.isArray(facets) ? facets : [],
    dateRange: {
      start: dateKey(sortedDates[0]),
      end: dateKey(sortedDates[sortedDates.length - 1]),
    },
    totalHours: Math.round(totalHours * 10) / 10,
    totalInputTokens,
    totalOutputTokens,
    gitCommits,
    topTools: topEntries(toolCounts, TOP_TOOLS).map(([tool, count]) => ({ tool, count })),
    topProjects: topEntries(projects, TOP_PROJECTS).map(([project, count]) => ({ project, count })),
    firstPrompts: list
      .slice(0, FIRST_PROMPTS)
      .filter((session) => typeof session.firstPrompt === 'string' && session.firstPrompt.length > 0)
      .map((session) => session.firstPrompt),
    friction: {
      repeatedFileEdits,
      toolErrorCategories: errorCategories,
      totalToolErrors,
      shortSessions,
    },
  }
}
