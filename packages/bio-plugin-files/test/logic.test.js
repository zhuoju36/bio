/**
 * 文件管理器纯函数与面板契约测试。
 *
 * 这些用例不碰 DOM：`logic.js` 负责排序/格式化/行模型，`index.js` 的 `apply`
 * 只调用 facade。真机交互（展开懒加载、刷新、错误态、只读 DOM）由 Playwright
 * 验收覆盖，两层各测各的。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import plugin from '../client/index.js'
import {
  buildRows,
  childPath,
  compareEntries,
  decorateEntries,
  ellipsizePath,
  entryKindKey,
  errorText,
  formatSize,
  formatTime,
  isHiddenEntry,
  parentPathOf,
  pickRootId,
  rootLabel,
  rootStatus,
  rootsFromPayload,
  sortEntries,
  toggleExpanded,
  truncatedText,
  visibleEntries,
} from '../client/logic.js'
import { filesMessages } from '../client/messages.js'
import filesMessagesDefault from '../client/messages.js'

test('formatSize：0 B / 1023 / 1024 / 1.5 MB / 无效值', () => {
  assert.equal(formatSize(0), '0 B')
  assert.equal(formatSize(1023), '1023 B')
  assert.equal(formatSize(1024), '1 KB')
  assert.equal(formatSize(1536), '1.5 KB')
  assert.equal(formatSize(1.5 * 1024 * 1024), '1.5 MB')
  assert.equal(formatSize(1024 * 1024 * 1024), '1 GB')
  assert.equal(formatSize(1024 * 1024 * 1024 * 1024), '1 TB')
  for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY, null, undefined, '12']) {
    assert.equal(formatSize(invalid), '—', `无效大小 ${String(invalid)} 应显示 —`)
  }
})

test('formatTime：本地 YYYY-MM-DD HH:mm，无效 mtime 显示 —', () => {
  const local = new Date(2024, 0, 2, 3, 4, 5).getTime()
  assert.equal(formatTime(local), '2024-01-02 03:04')
  for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY, null, undefined]) {
    assert.equal(formatTime(invalid), '—', `无效 mtime ${String(invalid)} 应显示 —`)
  }
})

test('sortEntries：目录在前、同类按码位（与 locale 无关），不改入参', () => {
  const entries = [
    { name: 'b', kind: 'file' },
    { name: 'a', kind: 'dir' },
    { name: 'a', kind: 'file' },
    { name: 'A', kind: 'file' },
    { name: 'z', kind: 'other' },
  ]
  const sorted = sortEntries(entries)
  assert.deepEqual(
    sorted.map((entry) => `${entry.kind}:${entry.name}`),
    ['dir:a', 'file:A', 'file:a', 'file:b', 'other:z'],
  )
  assert.deepEqual(entries.map((entry) => entry.name), ['b', 'a', 'a', 'A', 'z'], '入参顺序不能变')
  assert.equal(compareEntries({ name: 'x', kind: 'dir' }, { name: 'a', kind: 'file' }), -1)
  assert.deepEqual(sortEntries(undefined), [])
})

test('visibleEntries / isHiddenEntry：默认隐藏 dot 目录和 dot 文件，开关可显示全部', () => {
  const entries = [
    { name: '.git', kind: 'dir' },
    { name: '.env', kind: 'file' },
    { name: 'src', kind: 'dir' },
    { name: 'README.md', kind: 'file' },
  ]
  assert.deepEqual(
    visibleEntries(entries).map((entry) => entry.name),
    ['src', 'README.md'],
  )
  assert.deepEqual(
    visibleEntries(entries, true).map((entry) => entry.name),
    ['.git', '.env', 'src', 'README.md'],
  )
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ['.git', '.env', 'src', 'README.md'],
    '入参顺序与内容不能被修改',
  )
  assert.equal(isHiddenEntry({ name: '.git' }), true)
  assert.equal(isHiddenEntry({ name: '..env' }), true)
  assert.equal(isHiddenEntry({ name: 'src' }), false)
  assert.equal(isHiddenEntry({ name: '' }), false)
  assert.deepEqual(visibleEntries(undefined), [])
  assert.deepEqual(visibleEntries('nope'), [])
})

test('parentPathOf / childPath / decorateEntries：相对 POSIX 路径拼接', () => {
  assert.equal(parentPathOf('a/b/c'), 'a/b')
  assert.equal(parentPathOf('a'), '')
  assert.equal(parentPathOf(''), '')
  assert.equal(parentPathOf('/'), '')
  assert.equal(childPath('', 'x'), 'x')
  assert.equal(childPath('sub', 'x'), 'sub/x')
  assert.equal(childPath('/sub/', 'x'), 'sub/x')

  const decorated = decorateEntries('sub', [
    { name: 'dir', kind: 'dir', size: 0, mtimeMs: 1 },
    { name: 'f.txt', kind: 'file', size: 3, mtimeMs: 2 },
  ])
  assert.deepEqual(decorated.map((entry) => entry.path), ['sub/dir', 'sub/f.txt'])
  assert.deepEqual(decorateEntries('', undefined), [])
})

test('toggleExpanded：返回新 Set，旧集合不被修改', () => {
  const before = new Set(['a'])
  const opened = toggleExpanded(before, 'b')
  assert.deepEqual([...opened], ['a', 'b'])
  assert.deepEqual([...before], ['a'], '旧集合保持原样')
  const closed = toggleExpanded(opened, 'b')
  assert.deepEqual([...closed], ['a'])
  assert.deepEqual([...toggleExpanded(undefined, 'x')], ['x'])
})

test('buildRows：默认收起，只画根条目', () => {
  const rows = buildRows({
    entries: decorateEntries('', [
      { name: 'sub', kind: 'dir', size: 0, mtimeMs: 1 },
      { name: 'a.txt', kind: 'file', size: 1, mtimeMs: 2 },
    ]),
  })
  assert.deepEqual(
    rows.map((row) => [row.type, row.path, row.depth]),
    [
      ['entry', 'sub', 0],
      ['entry', 'a.txt', 0],
    ],
  )
  assert.equal(rows[0].expanded, false)
})

test('buildRows：默认过滤 dot 目录和 dot 文件，showHidden 后恢复显示', () => {
  const entries = decorateEntries('', [
    { name: '.git', kind: 'dir', size: 0, mtimeMs: 1 },
    { name: '.env', kind: 'file', size: 3, mtimeMs: 2 },
    { name: 'src', kind: 'dir', size: 0, mtimeMs: 3 },
    { name: 'README.md', kind: 'file', size: 9, mtimeMs: 4 },
  ])
  assert.deepEqual(
    buildRows({ entries }).map((row) => row.path),
    ['src', 'README.md'],
  )
  assert.deepEqual(
    buildRows({ entries, showHidden: true }).map((row) => row.path),
    ['.git', 'src', '.env', 'README.md'],
  )
})

test('buildRows：切换隐藏项不丢展开集合、子目录缓存、加载/错误/截断状态', () => {
  const root = decorateEntries('', [
    { name: '.config', kind: 'dir', size: 0, mtimeMs: 1 },
    { name: 'src', kind: 'dir', size: 0, mtimeMs: 2 },
  ])
  const children = new Map([
    [
      '.config',
      {
        entries: decorateEntries('.config', [{ name: 'settings.json', kind: 'file' }]),
        truncated: true,
      },
    ],
    [
      'src',
      {
        entries: decorateEntries('src', [
          { name: '.cache', kind: 'file' },
          { name: 'app.js', kind: 'file' },
        ]),
        truncated: false,
      },
    ],
  ])
  const expanded = new Set(['.config', 'src'])
  const pending = new Set()
  const errors = new Map()

  const hidden = buildRows({ entries: root, children, expanded, pending, errors })
  assert.deepEqual(
    hidden.map((row) => [row.type, row.path]),
    [
      ['entry', 'src'],
      ['entry', 'src/app.js'],
    ],
  )

  const shown = buildRows({
    entries: root,
    children,
    expanded,
    pending,
    errors,
    showHidden: true,
  })
  assert.deepEqual(
    shown.map((row) => [row.type, row.path]),
    [
      ['entry', '.config'],
      ['entry', '.config/settings.json'],
      ['truncated', '.config'],
      ['entry', 'src'],
      ['entry', 'src/.cache'],
      ['entry', 'src/app.js'],
    ],
  )
  assert.equal(shown[0].expanded, true, '隐藏再显示后 .config 仍保持展开')
  assert.deepEqual([...expanded], ['.config', 'src'], '展开集合不被 buildRows 修改')
  assert.deepEqual([...children.keys()], ['.config', 'src'], '子目录缓存不能被清空')
  assert.equal(children.get('.config').entries.length, 1)

  // 加载中 / 错误状态同样只受输出过滤影响；切换显示后仍能从原状态恢复。
  const stateEntries = decorateEntries('', [
    { name: '.loading', kind: 'dir' },
    { name: '.broken', kind: 'dir' },
  ])
  const stateExpanded = new Set(['.loading', '.broken'])
  const statePending = new Set(['.loading'])
  const failure = new Error('boom')
  failure.code = 'workspace-read-failed'
  const stateErrors = new Map([['.broken', failure]])
  assert.deepEqual(
    buildRows({
      entries: stateEntries,
      expanded: stateExpanded,
      pending: statePending,
      errors: stateErrors,
    }),
    [],
    '隐藏目录不渲染，但其加载/错误状态仍留在输入集合里',
  )
  assert.deepEqual(
    buildRows({
      entries: stateEntries,
      expanded: stateExpanded,
      pending: statePending,
      errors: stateErrors,
      showHidden: true,
    }).map((row) => [row.type, row.path]),
    [
      ['entry', '.broken'],
      ['error', '.broken'],
      ['entry', '.loading'],
      ['loading', '.loading'],
    ],
  )
  assert.equal(statePending.has('.loading'), true)
  assert.equal(stateErrors.get('.broken'), failure)
})

test('buildRows：展开目录的可见子项全被隐藏时显示空提示，截断提示仍保留', () => {
  const rows = buildRows({
    entries: decorateEntries('', [{ name: 'sub', kind: 'dir' }]),
    children: new Map([
      [
        'sub',
        {
          entries: decorateEntries('sub', [{ name: '.secret', kind: 'file' }]),
          truncated: true,
        },
      ],
    ]),
    expanded: new Set(['sub']),
  })
  assert.deepEqual(
    rows.map((row) => [row.type, row.path]),
    [
      ['entry', 'sub'],
      ['empty', 'sub'],
      ['truncated', 'sub'],
    ],
  )
})

test('buildRows：展开后子项深度 +1，目录先于文件，子项按名字排序', () => {
  const children = new Map([
    [
      'sub',
      {
        entries: decorateEntries('sub', [
          { name: 'b.txt', kind: 'file', size: 2, mtimeMs: 1 },
          { name: 'a.txt', kind: 'file', size: 1, mtimeMs: 1 },
          { name: 'inner', kind: 'dir', size: 0, mtimeMs: 1 },
        ]),
        truncated: false,
      },
    ],
  ])
  const rows = buildRows({
    entries: decorateEntries('', [
      { name: 'sub', kind: 'dir', size: 0, mtimeMs: 1 },
      { name: 'z.txt', kind: 'file', size: 9, mtimeMs: 1 },
    ]),
    children,
    expanded: new Set(['sub']),
  })
  assert.deepEqual(
    rows.map((row) => [row.type, row.path, row.depth]),
    [
      ['entry', 'sub', 0],
      ['entry', 'sub/inner', 1],
      ['entry', 'sub/a.txt', 1],
      ['entry', 'sub/b.txt', 1],
      ['entry', 'z.txt', 0],
    ],
  )
  assert.equal(rows[0].expanded, true)
})

test('buildRows：展开态的加载中 / 失败 / 空文件夹 / 截断各一行', () => {
  const root = decorateEntries('', [{ name: 'sub', kind: 'dir', size: 0, mtimeMs: 1 }])
  const expanded = new Set(['sub'])

  const pending = buildRows({ entries: root, expanded, pending: new Set(['sub']) })
  assert.deepEqual(pending.map((row) => row.type), ['entry', 'loading'])
  assert.equal(pending[1].depth, 1)

  const failure = new Error('boom')
  failure.code = 'workspace-read-failed'
  const errored = buildRows({
    entries: root,
    expanded,
    errors: new Map([['sub', failure]]),
  })
  assert.deepEqual(errored.map((row) => row.type), ['entry', 'error'])
  assert.equal(errored[1].error, failure)

  const empty = buildRows({
    entries: root,
    expanded,
    children: new Map([['sub', { entries: [], truncated: false }]]),
  })
  assert.deepEqual(empty.map((row) => row.type), ['entry', 'empty'])

  const truncated = buildRows({
    entries: root,
    expanded,
    children: new Map([
      ['sub', { entries: decorateEntries('sub', [{ name: 'x', kind: 'file' }]), truncated: true }],
    ]),
  })
  assert.deepEqual(truncated.map((row) => row.type), ['entry', 'entry', 'truncated'])
})

test('rootStatus：错误 > 加载中 > 空目录 > 可显示', () => {
  assert.equal(rootStatus({ error: new Error('x'), listing: null }).kind, 'error')
  assert.equal(rootStatus({ error: null, listing: null }).kind, 'loading')
  assert.equal(rootStatus({ error: null, listing: { entries: [] } }).kind, 'empty')
  assert.equal(rootStatus({ error: null, listing: { entries: [{}] } }).kind, 'ready')
  assert.equal(rootStatus().kind, 'loading', '缺省状态是加载中而不是空')
})

test('errorText：三个契约错误码各有可读 key，未知码兜底', () => {
  const calls = []
  const translate = (key, params) => {
    calls.push([key, params])
    return `T:${key}:${params.detail}`
  }
  for (const [code, key] of [
    ['workspace-path-outside', 'files.error.outside'],
    ['workspace-not-directory', 'files.error.not-directory'],
    ['workspace-read-failed', 'files.error.read-failed'],
  ]) {
    calls.length = 0
    const text = errorText({ code, message: '原因' }, translate)
    assert.equal(calls[0][0], key)
    assert.equal(calls[0][1].detail, '原因')
    assert.equal(text, `T:${key}:原因`)
  }

  calls.length = 0
  assert.equal(errorText({ code: 'other', message: '怪错误' }, translate), 'T:files.error.unknown:怪错误')
  calls.length = 0
  assert.equal(errorText(undefined, translate), 'T:files.error.unknown:')
})

test('truncatedText：true 给截断文案，false 空串', () => {
  assert.deepEqual(
    truncatedText(true, (key) => key),
    'files.truncated',
  )
  assert.equal(truncatedText(false, (key) => key), '')
  assert.equal(truncatedText(undefined, (key) => key), '')
})

test('ellipsizePath：短路径原样、长路径中段省略且长度不超限', () => {
  assert.equal(ellipsizePath('/home/user/project', 64), '/home/user/project')
  const long = '/home/zhuoju36/software-automation/bio-wt/files/examples/bio-demo-web'
  const clipped = ellipsizePath(long, 24)
  assert.equal(clipped.length, 24)
  assert.ok(clipped.includes('…'), '应包含省略号')
  assert.ok(clipped.startsWith('/home/'), '保留头部')
  assert.ok(clipped.endsWith('demo-web'), '保留尾部')
  assert.equal(ellipsizePath(long, 1), '…')
  assert.equal(ellipsizePath(undefined, 10), '')
  assert.equal(ellipsizePath(long, 0).length, 64, '非法 maxLength 回退 64')
})

test('entryKindKey：三种类型各有词条', () => {
  assert.equal(entryKindKey('dir'), 'files.kind.dir')
  assert.equal(entryKindKey('file'), 'files.kind.file')
  assert.equal(entryKindKey('other'), 'files.kind.other')
  assert.equal(entryKindKey('unknown'), 'files.kind.other')
})

test('客户端插件：注册右栏 files 分组的面板，缺 facade 时显式失败', () => {
  const panels = []
  plugin.apply({ registerPanel: (panel) => panels.push(panel) })
  assert.equal(panels.length, 1)
  const panel = panels[0]
  assert.equal(panel.id, 'bio-plugin-files.workspace')
  assert.equal(panel.slot, 'right')
  assert.equal(panel.group, 'files')
  assert.equal(panel.order, 40)
  assert.equal(panel.icon, 'F')
  assert.equal(panel.title, '工作区')
  assert.equal(typeof panel.mount, 'function')
  assert.throws(() => plugin.apply({}), /registerPanel/)
})

test('词条表：中英 key 集合与占位符一致', () => {
  // i18n-coverage.mjs 按默认导出统计词条；默认导出与命名导出一致才不会被漏算。
  assert.equal(filesMessagesDefault, filesMessages)
  const zh = filesMessages['zh-CN']
  const en = filesMessages['en-US']
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  const placeholders = (text) =>
    [...String(text).matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]).sort()
  for (const key of Object.keys(zh)) {
    assert.deepEqual(placeholders(zh[key]), placeholders(en[key]), `${key} 占位符不一致`)
  }
  // 用户可见的 500 项上限必须与界面文案同值；服务端常量改了这里也要改。
  assert.match(zh['files.truncated'], /500/)
  assert.match(en['files.truncated'], /500/)
  assert.equal(zh['files.show-hidden'], '显示隐藏项')
  assert.equal(zh['files.hide-hidden'], '隐藏隐藏项')
  assert.equal(en['files.show-hidden'], 'Show hidden items')
  assert.equal(en['files.hide-hidden'], 'Hide hidden items')
})

/* ───────────────────────── 工作区根选择 ───────────────────────── */

test('rootsFromPayload：解析根列表，跳过畸形/重复条目，缺字段给安全默认', () => {
  const roots = rootsFromPayload({
    roots: [
      {
        id: 'default',
        name: '项目',
        path: '/tmp/a',
        isDefault: true,
        exists: true,
        writable: true,
        projectCount: 3,
      },
      { id: 'work', name: '工作盘', path: '/tmp/b', exists: false, writable: false },
      { id: 'default', name: '重复', path: '/tmp/c' },
      { id: '', name: '空 id', path: '/tmp/d' },
      { id: 'bad', name: 42, path: '/tmp/e' },
      { id: 'bad-path', name: 'x', path: 7 },
      null,
      'nope',
    ],
  })
  assert.deepEqual(roots.map((root) => root.id), ['default', 'work'])
  assert.equal(roots[0].isDefault, true)
  assert.equal(roots[0].projectCount, 3)
  assert.equal(roots[1].exists, false)
  assert.equal(roots[1].writable, false)
  assert.equal(roots[1].projectCount, 0)

  assert.deepEqual(rootsFromPayload(null), [])
  assert.deepEqual(rootsFromPayload({}), [])
  assert.deepEqual(rootsFromPayload({ roots: 'nope' }), [])
})

test('pickRootId：保留原选择 / 退回 default / 退回第一个 / 无根返回 null', () => {
  const roots = [
    { id: 'work', isDefault: false },
    { id: 'default', isDefault: true },
  ]
  assert.equal(pickRootId(roots, 'work'), 'work')
  assert.equal(pickRootId(roots, 'gone'), 'default')
  assert.equal(pickRootId(roots, undefined), 'default')
  assert.equal(pickRootId([{ id: 'only', isDefault: false }], 'gone'), 'only')
  assert.equal(pickRootId([], 'default'), null)
  assert.equal(pickRootId(null, 'default'), null)
})

test('rootLabel：根名 + 省略后的路径；空值不崩', () => {
  const translate = (key) => key
  const label = rootLabel({ id: 'default', name: '项目', path: '/tmp/ws' }, translate)
  assert.equal(label, '项目 · /tmp/ws')
  assert.equal(rootLabel({ id: 'x', name: '', path: '/tmp/ws' }, translate), 'x · /tmp/ws')
  assert.equal(rootLabel({ id: 'x', name: 'X' }, translate), 'X')
  assert.equal(rootLabel(null, translate), '')
})
