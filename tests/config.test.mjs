import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DEFAULTS, normalizeConfig, resolveConfig } from '../lib/config.js'

test('defaults are the pi-compatible baseline', () => {
  assert.equal(DEFAULTS.summarizeAfterTokens, 10000)
  assert.equal(DEFAULTS.maxChunkTokens, 30000)
  assert.equal(DEFAULTS.passive, false)
  assert.equal(DEFAULTS.includeSubagents, false)
})

test('normalizeConfig keeps valid values and drops junk', () => {
  const { value, warnings } = normalizeConfig({
    summarizeAfterTokens: 5000,
    maxChunkTokens: 'nope',
    passive: 'yes',
    summarizeModel: { provider: 'deepseek-official', model: 'deepseek-flash' },
    analyzeModel: { provider: '', model: 'x' },
    unknownKey: 1,
  })
  assert.equal(value.summarizeAfterTokens, 5000)
  assert.equal(value.passive, undefined)
  assert.deepEqual(value.summarizeModel, { provider: 'deepseek-official', model: 'deepseek-flash' })
  assert.equal(value.analyzeModel, undefined)
  assert.equal(value.unknownKey, undefined)
  assert.ok(warnings.some((line) => line.includes('maxChunkTokens')))
  assert.ok(warnings.some((line) => line.includes('passive')))
})

test('normalizeConfig clamps out-of-range integers', () => {
  const { value, warnings } = normalizeConfig({ summarizeAfterTokens: 10 })
  assert.equal(value.summarizeAfterTokens, 500)
  assert.ok(warnings.some((line) => line.includes('clamped')))
})

test('normalizeConfig accepts maxFacets: 0 to disable LLM facet extraction', () => {
  const { value, warnings } = normalizeConfig({ maxFacets: 0 })
  assert.equal(value.maxFacets, 0)
  assert.equal(warnings.length, 0)
  assert.equal(normalizeConfig({ maxFacets: -1 }).value.maxFacets, undefined)
})

test('resolveConfig prefers the dream config overlay over the patch layer', () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-dream-config-'))
  try {
    const dreamDir = join(home, 'dream')
    mkdirSync(dreamDir, { recursive: true })
    writeFileSync(join(dreamDir, 'config.json'), JSON.stringify({ summarizeAfterTokens: 2000, passive: true }), 'utf-8')
    const resolved = resolveConfig({ dreamDir, summarizeAfterTokens: 1000 }, home)
    assert.equal(resolved.config.dreamDir, dreamDir)
    assert.equal(resolved.config.summarizeAfterTokens, 2000)
    assert.equal(resolved.config.passive, true)
    assert.equal(resolved.config.maxChunkTokens, DEFAULTS.maxChunkTokens)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('resolveConfig falls back to <dshHome>/dream', () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-dream-config-'))
  try {
    const resolved = resolveConfig({}, home)
    assert.equal(resolved.config.dreamDir, join(home, 'dream'))
    assert.equal(resolved.paths.root, join(home, 'dream'))
    assert.equal(resolved.paths.sessions, join(home, 'dream', 'sessions'))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
