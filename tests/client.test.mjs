/**
 * Offline checks for the Dream right-Sidebar panel.
 *
 * The browser module is executed against a stub module loader, a minimal React
 * stand-in and a fake Client context; nothing here needs a browser or a network.
 * Coverage:
 * - the tab type and its guide entry are registered (id / kind / guide copy);
 * - `apply` fills the three seats (body, title chip, guide card) under the tab id;
 * - the panel renders its empty state with the documented hint copy;
 * - the guide card opens the tab through the Host's own tab actions;
 * - the markdown renderer emits React elements only (headings, bold, lists,
 *   code, paragraphs, links) and refuses unsafe link targets;
 * - the source carries no markup-injection sink and no Host-package imports.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

const TAB_ID = 'dsh-bk-dream'
const TAB_KIND = 'bk-dream'
const SLOT_BODY = 'sidebar.right.pane.tab'
const SLOT_TITLE = 'sidebar.right.pane.tab.title'
const SLOT_GUIDE = 'sidebar.right.tab.guide.entry'

/** Minimal React stand-in: elements are plain objects, effects are inert. */
function stubReact() {
  return {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat(Infinity) }
    },
    useState(initial) {
      return [typeof initial === 'function' ? initial() : initial, () => {}]
    },
    useEffect() {},
    useMemo(factory) {
      return factory()
    },
    useRef(value) {
      return { current: value === undefined ? null : value }
    },
    useCallback(fn) {
      return fn
    },
  }
}

/** Minimal `document`; the panel renders its `<style>` as an element, but the
 * module is allowed to touch `document` without throwing. */
function stubDocument() {
  return {
    head: { appendChild() {} },
    createElement() {
      return { dataset: {}, textContent: '', parentNode: null, remove() {} }
    },
    querySelector() {
      return null
    },
  }
}

/**
 * Load `client.js` and return the module it registered.
 * @returns {{ id: string, plugin: Record<string, unknown> }}
 */
function loadModule() {
  let id = null
  let plugin = null
  const window = {
    __ModuleLoader__: {
      load(module) {
        id = module.id
        plugin = module.factory((specifier) => {
          if (specifier === 'react') return stubReact()
          throw new Error(`unexpected client module: ${specifier}`)
        })
      },
    },
  }
  new Function('window', 'document', `${source}\nreturn window.__ModuleLoader__;`)(window, stubDocument())
  return { id, plugin }
}

/**
 * Load the module and apply it to a fake Client context.
 * @returns {{ id: string, plugin: Record<string, unknown>, tabs: object[], registrations: object[], dictionaries: object[], effects: number, ctx: object }}
 */
function boot() {
  const { id, plugin } = loadModule()
  const tabs = []
  const registrations = []
  const dictionaries = []
  let effects = 0

  const ctx = {
    effect(callback) {
      effects += 1
      const dispose = callback()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    locale: {
      register(namespace, entries) {
        dictionaries.push({ namespace, entries })
        return () => {}
      },
      bind(namespace) {
        return (key, params) => {
          const dictionary = dictionaries.find((entry) => entry.namespace === namespace)
          const zh = dictionary === undefined ? undefined : dictionary.entries.zh
          const template =
            zh !== undefined && Object.prototype.hasOwnProperty.call(zh, key) ? zh[key] : key
          if (params === null || typeof params !== 'object') return template
          return template.replace(/\{(\w+)\}/g, (whole, name) =>
            Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole,
          )
        }
      },
      subscribe() {
        return () => {}
      },
    },
    slots: {
      inject(name, callback) {
        const dispose = callback()
        return typeof dispose === 'function' ? dispose : () => {}
      },
      register(entry, component) {
        registrations.push({ entry, component })
        return () => {}
      },
    },
    sidebarRightTabs: {
      register(definition) {
        tabs.push(definition)
        return () => {}
      },
    },
  }

  plugin.apply(ctx)
  return { id, plugin, tabs, registrations, dictionaries, effects, ctx }
}

/** Every string inside an element tree, concatenated. */
function stringsOf(node) {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(stringsOf).join('\n')
  if (node === null || typeof node !== 'object') return ''
  return stringsOf(node.children)
}

/** Walk an element tree, collecting elements that satisfy `predicate`. */
function findAll(node, predicate) {
  if (Array.isArray(node)) return node.flatMap((child) => findAll(child, predicate))
  if (node === null || typeof node !== 'object') return []
  const found = predicate(node) ? [node] : []
  return found.concat(findAll(node.children, predicate))
}

/** Expand function components the way a renderer would (the fake has no fiber). */
function expand(node) {
  if (Array.isArray(node)) return node.map(expand)
  if (node === null || typeof node !== 'object') return node
  if (typeof node.type === 'function') return expand(node.type(node.props))
  return { type: node.type, props: node.props, children: expand(node.children) }
}

/** The registration for one slot name, or a useful assertion failure. */
function registrationOf(booted, name) {
  const found = booted.registrations.filter((entry) => entry.entry.name === name)
  assert.equal(found.length, 1, `expected exactly one registration for ${name}`)
  return found[0]
}

test('the module registers itself under the dream module id', () => {
  const { id, plugin } = loadModule()
  assert.equal(id, TAB_ID)
  assert.equal(typeof plugin.apply, 'function')
  assert.deepEqual([...plugin.inject].sort(), ['locale', 'sidebarRightTabs', 'slots'])
})

test('registers one extension tab type with the Dream identity', () => {
  const booted = boot()
  assert.equal(booted.tabs.length, 1)
  const definition = booted.tabs[0]
  assert.equal(definition.id, TAB_ID)
  assert.equal(definition.kind, TAB_KIND)
  assert.equal(definition.priority, 'extension')
  assert.equal(definition.keepMounted, true)
  assert.equal(typeof definition.title, 'function')
  assert.equal(definition.title(), 'Dream')
})

test('offers one guide entry that opens the report', () => {
  const definition = boot().tabs[0]
  assert.ok(Array.isArray(definition.guide))
  assert.equal(definition.guide.length, 1)
  const guide = definition.guide[0]
  assert.equal(guide.id, 'dream')
  assert.equal(guide.order, 20)
  assert.equal(typeof guide.title, 'function')
  assert.equal(guide.title(), 'Dream 报告')
  assert.equal(typeof guide.description, 'function')
  assert.equal(guide.description(), '会话总结与工作模式分析报告')
  assert.equal(typeof guide.icon, 'function')
})

test('registers the dictionaries for the panel copy', () => {
  const booted = boot()
  const entry = booted.dictionaries.find((item) => item.namespace === 'bkDream')
  assert.ok(entry, 'expected the bkDream dictionaries')
  assert.equal(typeof entry.entries.zh, 'object')
  assert.equal(typeof entry.entries.en, 'object')
  assert.equal(entry.entries.zh.reportEmptyHint, '在输入框运行 /bk-dream analyze 生成第一份报告')
})

test('fills exactly the three sidebar seats under the tab id', () => {
  const booted = boot()
  assert.deepEqual(
    booted.registrations.map((entry) => entry.entry.name).sort(),
    [SLOT_BODY, SLOT_TITLE, SLOT_GUIDE].sort(),
  )
  for (const registration of booted.registrations) {
    assert.equal(registration.entry.key, TAB_ID)
    assert.equal(typeof registration.component, 'function')
  }
})

test('wraps every registration in a ctx.effect', () => {
  const booted = boot()
  /* dictionaries + tab type + three seats */
  assert.ok(booted.effects >= 5, `expected at least 5 effects, saw ${booted.effects}`)
})

test('the tab body renders the status strip and the empty states', () => {
  const booted = boot()
  const body = registrationOf(booted, SLOT_BODY).component({})
  const tree = expand(body)

  const root = findAll(tree, (node) => typeof node.props.className === 'string' && node.props.className.includes('dshbd-root'))
  assert.equal(root.length, 1, 'the panel root must render')
  assert.equal(findAll(tree, (node) => node.type === 'style').length, 1, 'the panel carries its own stylesheet')

  const copy = stringsOf(tree)
  assert.ok(copy.includes('刷新'), 'expected the refresh control')
  assert.ok(copy.includes('还没有分析报告'), 'expected the report empty state')
  assert.ok(copy.includes('/bk-dream analyze'), 'expected the run hint')
  assert.ok(copy.includes('最近摘录'), 'expected the excerpt section')
  assert.ok(copy.includes('还没有摘录'), 'expected the excerpt empty state')
  assert.ok(copy.includes('已总结'), 'expected the status statistics')
  assert.ok(copy.includes('累计 tokens'))
})

test('the title chip renders the Dream label', () => {
  const booted = boot()
  const chip = registrationOf(booted, SLOT_TITLE).component({})
  const tree = expand(chip)
  assert.equal(findAll(tree, (node) => node.type === 'style').length, 1)
  assert.ok(stringsOf(tree).includes('Dream'))
})

test('the guide card opens the tab through the Host tab actions', () => {
  const booted = boot()
  const opened = []
  const guide = registrationOf(booted, SLOT_GUIDE).component({
    entryId: 'dream',
    kind: TAB_KIND,
    title: 'Dream 报告',
    description: '会话总结与工作模式分析报告',
    useTabInfo: () => ({
      tab: {
        actions: {
          openTab(kind, options) {
            opened.push([kind, options])
          },
        },
      },
    }),
  })
  const tree = expand(guide)
  const button = findAll(tree, (node) => node.type === 'button')
  assert.equal(button.length, 1)
  assert.equal(button[0].props['data-sidebar-right-guide-entry'], TAB_KIND)
  button[0].props.onClick()
  assert.deepEqual(opened, [[TAB_KIND, { replaceTab: true }]])
  assert.ok(stringsOf(tree).includes('Dream 报告'))
})

test('the source has no markup-injection sink and no Host imports', () => {
  assert.equal(source.includes('dangerouslySetInnerHTML'), false)
  assert.equal(source.includes('innerHTML'), false)
  assert.equal(source.includes('@deepseek-ai'), false)
  assert.equal(/^\s*import\s/m.test(source), false, 'the client is a self-contained factory, not an ES module body')
  for (const endpoint of ['/bk-dream/api/status', '/bk-dream/api/report', '/bk-dream/api/excerpt']) {
    assert.ok(source.includes(endpoint), `expected the panel to call ${endpoint}`)
  }
  assert.match(source, /POLL_ACTIVE_MS = 1000/)
  assert.match(source, /POLL_IDLE_MS = 5000/)
  assert.match(source, /clearTimeout\(/)
  assert.match(source, /\.abort\(\)/)
})

test('the markdown renderer produces React elements for every supported block', () => {
  const { plugin } = loadModule()
  const md = plugin.__internals
  const blocks = md.parseMarkdown(
    [
      '# 标题',
      '',
      '正文**粗体**与[链接](https://example.com)和`code`。',
      '',
      '- 第一项',
      '- 第二项',
      '',
      '```js',
      'const a = 1',
      '```',
      '',
      '---',
      '',
      '## 二级标题',
      '',
      '> 引用',
    ].join('\n'),
  )

  const byType = (type) => blocks.filter((block) => block.type === type)
  assert.equal(byType('h1').length, 1)
  assert.equal(stringsOf(byType('h1')[0]).trim(), '标题')
  assert.equal(byType('h2').length, 1)
  assert.equal(byType('hr').length, 1)
  assert.equal(byType('blockquote').length, 1)

  const paragraph = byType('p')[0]
  const strongs = findAll(paragraph, (node) => node.type === 'strong')
  assert.equal(strongs.length, 1)
  assert.equal(stringsOf(strongs[0]), '粗体')
  const links = findAll(paragraph, (node) => node.type === 'a')
  assert.equal(links.length, 1)
  assert.equal(links[0].props.href, 'https://example.com')
  assert.equal(links[0].props.rel, 'noreferrer noopener')
  assert.equal(links[0].props.target, '_blank')
  assert.ok(findAll(paragraph, (node) => node.type === 'code').length >= 1)

  const list = byType('ul')[0]
  assert.equal(list.children.length, 2)
  assert.ok(stringsOf(list).includes('第一项'))

  const pre = byType('pre')[0]
  assert.ok(stringsOf(pre).includes('const a = 1'))

  /* The renderer never returns raw markup: only element objects and strings. */
  for (const block of blocks) {
    assert.equal(typeof block, 'object')
    assert.equal(typeof block.type, 'string')
  }
})

test('unsafe link targets render as plain text, never as anchors', () => {
  const { plugin } = loadModule()
  const md = plugin.__internals
  const blocks = md.parseMarkdown('[坏链接](javascript:alert(1)) 与 [相对](/etc/passwd)')
  assert.equal(findAll(blocks, (node) => node.type === 'a').length, 0)
  const plain = findAll(blocks, (node) => node.props.className === 'dshbd-link dshbd-link-plain')
  assert.equal(plain.length, 2)
  assert.equal(md.safeHref('https://ok.example/x'), 'https://ok.example/x')
  assert.equal(md.safeHref('javascript:alert(1)'), null)
  assert.equal(md.safeHref('/local/path'), null)
})

test('excerpt frontmatter is split from the body', () => {
  const { plugin } = loadModule()
  const split = plugin.__internals.splitFrontmatter(
    [
      '---',
      'date: 2026-12-01T08:00:00.000Z',
      'project: /tmp/project',
      'sourceTokens: 1234',
      'sessionId: session-1',
      '---',
      '',
      '## 输入',
      '你好',
    ].join('\n'),
  )
  assert.deepEqual(split.meta, [
    'date: 2026-12-01T08:00:00.000Z',
    'project: /tmp/project',
    'sourceTokens: 1234',
    'sessionId: session-1',
  ])
  assert.ok(split.body.includes('## 输入'))
  assert.ok(split.body.includes('你好'))
  assert.ok(split.body.startsWith('---') === false)
  assert.deepEqual(plugin.__internals.splitFrontmatter('# plain').meta, [])
})

test('the formatters stay readable and defensive', () => {
  const { plugin } = loadModule()
  const f = plugin.__internals

  assert.equal(f.formatElapsed(0), '00:00')
  assert.equal(f.formatElapsed(65000), '01:05')
  assert.equal(f.formatElapsed(3725000), '1:02:05')

  assert.equal(f.formatTokens(0), '0')
  assert.equal(f.formatTokens(999), '999')
  assert.equal(f.formatTokens(1234), '1.2k')
  assert.equal(f.formatTokens(12345), '12k')
  assert.equal(f.formatTokens(2500000), '2.5m')
  assert.equal(f.formatTokens(undefined), '—')

  assert.equal(f.formatBytes(512), '512 B')
  assert.equal(f.formatBytes(2048), '2.0 KB')
  assert.equal(f.formatBytes(undefined), '—')

  assert.equal(f.prettyFileLabel('2026-12-01-1430-ab12cd.md'), '12-01 14:30')
  assert.equal(f.prettyFileLabel('notes.md'), 'notes')
  assert.equal(f.prettyFileLabel(undefined), '')

  assert.equal(f.stageLabel('parse'), '解析会话')
  assert.equal(f.stageLabel('no-such-stage'), 'no-such-stage')
  assert.equal(f.stageLabel(''), '…')

  assert.equal(f.formatDateTime(undefined), '—')
  assert.notEqual(f.formatDateTime('2026-12-01T08:00:00.000Z'), '—')

  assert.equal(f.chooseReportFile([{ file: 'b' }, { file: 'a' }], 'a'), 'a')
  assert.equal(f.chooseReportFile([{ file: 'b' }, { file: 'a' }], 'gone'), 'b')
  assert.equal(f.chooseReportFile([], null), null)

  assert.equal(f.isRunning({ analyze: { running: true } }), true)
  assert.equal(f.isRunning({ analyze: { running: false } }), false)
  assert.equal(f.isRunning(null), false)
})
