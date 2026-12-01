import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { collectLandingSnapshot, landingAddedLines, refreshLanding } from '../lib/analyze/landing.js'
import { dreamPaths } from '../lib/paths.js'
import { createStore } from '../lib/storage.js'

function makeSandbox() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-dream-landing-'))
  const dshHome = join(root, 'dsh-home')
  const homeDir = join(root, 'home')
  const cwd = join(root, 'project')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(join(homeDir, '.agents', 'skills', 'global-skill'), { recursive: true })
  mkdirSync(join(cwd, '.dsh', 'skills', 'proj-skill'), { recursive: true })
  mkdirSync(join(cwd, '.agents', 'skills', 'other-skill'), { recursive: true })
  writeFileSync(join(dshHome, 'AGENTS.md'), '# 全局规则\n- 先复现再修复\n', 'utf-8')
  writeFileSync(join(cwd, 'AGENTS.md'), '# 项目规则\n- 使用 pnpm\n', 'utf-8')
  return { root, dshHome, homeDir, cwd }
}

test('collectLandingSnapshot includes AGENTS.md contents and skill listings', () => {
  const sandbox = makeSandbox()
  try {
    const text = collectLandingSnapshot({ dshHome: sandbox.dshHome, cwd: sandbox.cwd, homeDir: sandbox.homeDir })
    assert.match(text, /<dsh-home>\/AGENTS\.md/)
    assert.match(text, /先复现再修复/)
    assert.match(text, /<cwd>\/AGENTS\.md/)
    assert.match(text, /使用 pnpm/)
    assert.match(text, /skills under ~\/\.agents\/skills/)
    assert.match(text, /global-skill/)
    assert.match(text, /skills under <cwd>\/\.dsh\/skills/)
    assert.match(text, /proj-skill/)
    assert.match(text, /skills under <cwd>\/\.agents\/skills/)
    assert.match(text, /other-skill/)
  } finally {
    rmSync(sandbox.root, { recursive: true, force: true })
  }
})

test('collectLandingSnapshot skips missing surfaces and empty AGENTS.md files', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-dream-landing-empty-'))
  try {
    const emptyHome = join(root, 'nowhere')
    writeFileSync(join(root, 'empty.md'), '')
    const text = collectLandingSnapshot({ dshHome: emptyHome, cwd: join(root, 'nope'), homeDir: join(root, 'nada') })
    assert.equal(text, '')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('landingAddedLines reports only lines the user added after the proposal', () => {
  const before = '--- <cwd>/AGENTS.md ---\n- 使用 pnpm'
  const after = '--- <cwd>/AGENTS.md ---\n- 使用 pnpm\n- 提交前必须跑测试'
  const added = landingAddedLines(before, after)
  assert.equal(added, '- 提交前必须跑测试')
  assert.equal(landingAddedLines('same', 'same'), '')
  assert.match(landingAddedLines(undefined, 'fresh rule'), /fresh rule/)
})

test('refreshLanding persists the snapshot through the store', () => {
  const sandbox = makeSandbox()
  try {
    const store = createStore(dreamPaths(join(sandbox.root, 'dream')))
    const runtime = { store, dshHome: sandbox.dshHome }
    const text = refreshLanding(runtime, { cwd: sandbox.cwd })
    assert.match(text, /使用 pnpm/)
    // The snapshot writer reads the OS home for ~/.agents/skills; pass the sandbox
    // explicitly so no real user files leak into the assertion.
    assert.match(store.landing.read(), /项目规则/)
  } finally {
    rmSync(sandbox.root, { recursive: true, force: true })
  }
})
