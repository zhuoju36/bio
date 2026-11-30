/**
 * 命令行纯函数测试（M7）：解析/别名/历史/候选。
 *
 * 钉住的契约：
 *  - 题目要求的 17 组别名（l/line … cp/cplane）都指向真实命令 id；
 *  - `?` 列命令、`?xx` 按前缀过滤、完整 id 可直接执行；
 *  - 历史只去连续重复、有上限、↑↓ 游标边界；
 *  - 候选按别名/id/标题前缀命中，输出按别名列对齐。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  COMMANDLINE_ALIASES,
  COMMANDLINE_COMPLETION_LIMIT,
  COMMANDLINE_REPEAT_EMPTY_HINT,
  commandCandidates,
  createCommandHistory,
  createCompletionState,
  createRepeatState,
  formatCommandHelp,
  parseCommandLine,
  pickCompletionLabel,
  rankCommandCandidates,
} from '../geo-commandline.js'

/** 题目点名要求的别名 → 命令 id（顺序无关）。 */
const REQUIRED_ALIASES = Object.freeze({
  // P236/P267：line/pl 与曲线创建短名都指向交互式绘制；旧点选命令已移除。
  l: 'cad3d.draw.line',
  line: 'cad3d.draw.line',
  pl: 'cad3d.draw.polyline',
  polyline: 'cad3d.draw.polyline',
  c: 'cad3d.geo.circle',
  circle: 'cad3d.geo.circle',
  a: 'cad3d.geo.arc',
  arc: 'cad3d.geo.arc',
  e: 'cad3d.geo.ellipse',
  ellipse: 'cad3d.geo.ellipse',
  s: 'cad3d.geo.spline',
  spline: 'cad3d.geo.spline',
  nurbs: 'cad3d.geo.nurbs',
  p: 'cad3d.geo.point',
  point: 'cad3d.geo.point',
  m: 'cad3d.edit.move',
  move: 'cad3d.edit.move',
  co: 'cad3d.edit.copy',
  copy: 'cad3d.edit.copy',
  ro: 'cad3d.edit.rotate',
  rotate: 'cad3d.edit.rotate',
  sc: 'cad3d.edit.scale',
  scale: 'cad3d.edit.scale',
  d: 'cad3d.geo.delete',
  del: 'cad3d.geo.delete',
  u: 'cad3d.geo.undo',
  undo: 'cad3d.geo.undo',
  r: 'cad3d.geo.redo',
  redo: 'cad3d.geo.redo',
  ze: 'cad3d.view.zoom-extents',
  zoom: 'cad3d.view.zoom-extents',
  sa: 'cad3d.edit.select-all',
  selectall: 'cad3d.edit.select-all',
  cp: 'cad3d.cplane.status',
  cplane: 'cad3d.cplane.status',
  gb: 'cad3d.gumball.toggle',
  gumball: 'cad3d.gumball.toggle',
})

const CATALOG = [
  { id: 'cad3d.draw.line', title: '直线（绘制）' },
  { id: 'cad3d.draw.polyline', title: '多段线（绘制）' },
  { id: 'cad3d.geo.line', title: '直线' },
  { id: 'cad3d.geo.polyline', title: '多段线' },
  { id: 'cad3d.geo.circle', title: '圆…' },
  { id: 'cad3d.geo.point', title: '点…' },
  { id: 'cad3d.edit.copy', title: '复制…' },
  { id: 'cad3d.edit.move', title: '移动…' },
  { id: 'cad3d.cplane.status', title: '工作平面' },
]

test('别名：题目要求的短名/全拼都存在且指向命令 id', () => {
  for (const [alias, commandId] of Object.entries(REQUIRED_ALIASES)) {
    assert.equal(COMMANDLINE_ALIASES[alias], commandId, `别名 ${alias}`)
  }
  for (const [alias, commandId] of Object.entries(COMMANDLINE_ALIASES)) {
    assert.equal(alias, alias.toLowerCase(), `别名应小写：${alias}`)
    assert.ok(commandId.startsWith('cad3d.'), `命令 id 前缀：${commandId}`)
  }
  assert.ok(Object.isFrozen(COMMANDLINE_ALIASES))
})

test('解析：空输入/`?`/别名/大小写/完整 id/未知', () => {
  assert.deepEqual(parseCommandLine('   '), { kind: 'empty', token: '' })
  assert.deepEqual(parseCommandLine(null), { kind: 'empty', token: '' })

  const help = parseCommandLine('?')
  assert.equal(help.kind, 'help')
  assert.equal(help.query, '')
  assert.equal(parseCommandLine('?co').query, 'co')

  const line = parseCommandLine('l')
  assert.deepEqual(line, {
    kind: 'command',
    token: 'l',
    commandId: 'cad3d.draw.line',
    viaAlias: true,
  })
  assert.equal(parseCommandLine('LINE ').commandId, 'cad3d.draw.line')
  assert.equal(parseCommandLine(' Co ').commandId, 'cad3d.edit.copy')

  const full = parseCommandLine('cad3d.edit.rotate')
  assert.deepEqual(full, {
    kind: 'command',
    token: 'cad3d.edit.rotate',
    commandId: 'cad3d.edit.rotate',
    viaAlias: false,
  })

  const unknown = parseCommandLine('qqq')
  assert.equal(unknown.kind, 'unknown')
  assert.match(unknown.message, /未知命令「qqq」/)
  assert.match(unknown.message, /输入 \?/)
})

test('历史：去连续重复、上限、↑↓ 游标边界、副本隔离', () => {
  const history = createCommandHistory({ limit: 3 })
  history.push('l')
  history.push('co')
  history.push('   ')
  history.push('co')
  history.push('u')
  history.push('l')
  assert.deepEqual(history.entries(), ['co', 'u', 'l'])
  assert.equal(history.size, 3)

  // 游标在末尾：↑ 先给最近一条。
  assert.equal(history.previous(), 'l')
  assert.equal(history.previous(), 'u')
  assert.equal(history.previous(), 'co')
  assert.equal(history.previous(), 'co')
  // ↓ 往回走，越过最后一条给 null。
  assert.equal(history.next(), 'u')
  assert.equal(history.next(), 'l')
  assert.equal(history.next(), null)
  assert.equal(history.next(), null)

  // 执行后 reset 再 ↑ 从最后一条开始。
  history.push('ze')
  history.reset()
  assert.equal(history.previous(), 'ze')

  const copy = history.entries()
  copy.push('外部改动')
  assert.deepEqual(history.entries(), ['u', 'l', 'ze'])

  // 默认上限 50。
  const big = createCommandHistory()
  for (let index = 0; index < 60; index += 1) big.push(`cmd-${index}`)
  assert.equal(big.size, 50)
  assert.equal(big.entries()[0], 'cmd-10')
  assert.equal(big.previous(), 'cmd-59')
})

test('候选：按别名/id/标题前缀过滤，无别名也保留 id', () => {
  const all = commandCandidates('', CATALOG)
  assert.deepEqual(
    all.map((row) => row.id),
    CATALOG.map((entry) => entry.id),
  )
  assert.deepEqual(all[0].aliases.sort(), ['l', 'line'])

  const copy = commandCandidates('co', CATALOG)
  assert.deepEqual(
    copy.map((row) => row.id),
    ['cad3d.edit.copy'],
  )

  const c = commandCandidates('c', CATALOG)
  // c/circle、co/copy、cp/cplane 都以 c 开头；pl/l 等不命中。
  assert.deepEqual(
    c.map((row) => row.id),
    ['cad3d.geo.circle', 'cad3d.edit.copy', 'cad3d.cplane.status'],
  )

  const byTitle = commandCandidates('工作', CATALOG)
  assert.deepEqual(
    byTitle.map((row) => row.id),
    ['cad3d.cplane.status'],
  )

  const byId = commandCandidates('cad3d.geo.poi', CATALOG)
  assert.deepEqual(
    byId.map((row) => row.id),
    ['cad3d.geo.point'],
  )

  assert.deepEqual(commandCandidates('zzz', CATALOG), [])
  assert.deepEqual(commandCandidates('', null), [])
})

test('候选输出：别名列对齐、去掉标题省略号、空结果显示提示', () => {
  const text = formatCommandHelp(commandCandidates('co', CATALOG))
  const lines = text.split('\n')
  assert.match(lines[0], /共 1 条/)
  assert.match(lines[1], /co \/ copy/)
  assert.match(lines[1], /复制/)
  assert.ok(!lines[1].includes('…'))

  const all = formatCommandHelp(commandCandidates('', CATALOG))
  // 每行都有命令标题；行数 = 表头 + 命令数。
  assert.equal(all.split('\n').length, CATALOG.length + 1)
  assert.equal(formatCommandHelp([]), '没有匹配的命令。')
})

const COMPLETION_CATALOG = [
  { id: 'cad3d.draw.line', title: '直线（绘制）' },
  { id: 'cad3d.draw.polyline', title: '多段线（绘制）' },
  { id: 'cad3d.geo.line', title: '直线' },
  { id: 'cad3d.geo.polyline', title: '多段线' },
  { id: 'cad3d.geo.circle', title: '圆…' },
  { id: 'cad3d.cplane.status', title: '工作平面' },
  { id: 'cad3d.cplane.world', title: 'World XY' },
  { id: 'cad3d.edit.copy', title: '复制…' },
]

const COMPLETION_ALIASES = Object.freeze({
  ...COMMANDLINE_ALIASES,
  myline: 'cad3d.geo.line',
})

test('补全候选（P199）：内置/自定义别名 + 全部 id/标题，前缀/包含、大小写不敏感', () => {
  const cp = rankCommandCandidates('cp', COMPLETION_CATALOG, { aliases: COMPLETION_ALIASES })
  // 精确别名永远第一：cp 不能被更长的 cad3d.cplane.* 挤下去。
  assert.equal(cp[0].id, 'cad3d.cplane.status')
  assert.equal(cp[0].label, 'cp')
  assert.ok(cp.some((row) => row.id === 'cad3d.cplane.world'), '含 cp 的命令 id 也要出现')

  const upper = rankCommandCandidates('LINE', COMPLETION_CATALOG, { aliases: COMPLETION_ALIASES })
  assert.equal(upper[0].id, 'cad3d.draw.line')

  const custom = rankCommandCandidates('myl', COMPLETION_CATALOG, { aliases: COMPLETION_ALIASES })
  assert.equal(custom[0].id, 'cad3d.geo.line')
  assert.equal(custom[0].label, 'myline')

  // 包含匹配（别名中间）：oly → polyline。
  const contains = rankCommandCandidates('oly', COMPLETION_CATALOG, { aliases: COMPLETION_ALIASES })
  assert.ok(contains.some((row) => row.id === 'cad3d.geo.polyline'))

  // 标题前缀（中文）也能搜到；标题里的省略号先去掉。
  const byTitle = rankCommandCandidates('工作', COMPLETION_CATALOG, { aliases: COMPLETION_ALIASES })
  assert.equal(byTitle[0].id, 'cad3d.cplane.status')
  assert.equal(byTitle[0].title, '工作平面')

  // 无别名的命令也能按 id 前缀/包含搜到。
  const byId = rankCommandCandidates('cplane.wor', COMPLETION_CATALOG, { aliases: COMPLETION_ALIASES })
  assert.equal(byId[0].id, 'cad3d.cplane.world')
  assert.ok(
    rankCommandCandidates('geo.cir', COMPLETION_CATALOG, { aliases: COMPLETION_ALIASES }).some(
      (row) => row.id === 'cad3d.geo.circle',
    ),
  )

  // 候选去重：同一 id 在目录里出现两次只保留一条。
  const duplicated = rankCommandCandidates(
    'lin',
    [...COMPLETION_CATALOG, COMPLETION_CATALOG[0]],
    { aliases: COMPLETION_ALIASES },
  )
  assert.equal(duplicated.filter((row) => row.id === 'cad3d.geo.line').length, 1)

  // 空输入/已经在写选项（含空格）时没有下拉，不干扰 cplane top。
  assert.deepEqual(rankCommandCandidates('', COMPLETION_CATALOG, { aliases: COMPLETION_ALIASES }), [])
  assert.deepEqual(
    rankCommandCandidates('cplane ', COMPLETION_CATALOG, { aliases: COMPLETION_ALIASES }),
    [],
  )
  assert.deepEqual(rankCommandCandidates('cp', null, { aliases: COMPLETION_ALIASES }), [])
})

test('`?` 帮助列表：空输入显式 all 返回全部命令，补全下拉仍不下拉', () => {
  const rows = rankCommandCandidates('', COMPLETION_CATALOG, {
    aliases: COMPLETION_ALIASES,
    all: true,
  })
  // 列表模式 = 注册表全量（去重、保持注册顺序），无别名的命令也在表里。
  assert.deepEqual(
    rows.map((row) => row.id),
    COMPLETION_CATALOG.map((entry) => entry.id),
  )
  assert.ok(rows.some((row) => row.id === 'cad3d.cplane.world' && row.aliases.length === 0))

  const text = formatCommandHelp(rows)
  assert.match(text.split('\n')[0], /共 8 条/)
  assert.ok(text.includes('l / line'))
  assert.ok(text.includes('pl / polyline'))
  assert.ok(text.includes('c / circle'))

  // 补全下拉不传 all：空输入仍然没有候选（回归点）。
  assert.deepEqual(rankCommandCandidates('', COMPLETION_CATALOG, { aliases: COMPLETION_ALIASES }), [])
  // 有输入时 all 不改变过滤/排序结果。
  assert.deepEqual(
    rankCommandCandidates('co', COMPLETION_CATALOG, { aliases: COMPLETION_ALIASES, all: true }),
    rankCommandCandidates('co', COMPLETION_CATALOG, { aliases: COMPLETION_ALIASES }),
  )
  // 列表模式也不越过“已在写选项（有空格）”的闭嘴规则。
  assert.deepEqual(
    rankCommandCandidates('cplane ', COMPLETION_CATALOG, {
      aliases: COMPLETION_ALIASES,
      all: true,
    }),
    [],
  )
  // 目录重复时只列一次。
  const duplicated = rankCommandCandidates(
    '',
    [...COMPLETION_CATALOG, COMPLETION_CATALOG[0]],
    { aliases: COMPLETION_ALIASES, all: true },
  )
  assert.equal(duplicated.filter((row) => row.id === 'cad3d.geo.line').length, 1)
})

test('补全回填：优先匹配前缀的最短别名，其次 id 前缀，最后退最短别名', () => {
  assert.equal(pickCompletionLabel({ id: 'cad3d.geo.line', aliases: ['l', 'line'] }, 'li'), 'line')
  assert.equal(pickCompletionLabel({ id: 'cad3d.geo.line', aliases: ['l', 'line'] }, 'l'), 'l')
  assert.equal(
    pickCompletionLabel({ id: 'cad3d.geo.line', aliases: ['l', 'line'] }, 'cad3d.geo.li'),
    'cad3d.geo.line',
  )
  assert.equal(pickCompletionLabel({ id: 'cad3d.geo.line', aliases: [] }, 'line'), 'cad3d.geo.line')
  assert.equal(pickCompletionLabel(null, 'x'), '')
})

test('补全选择状态：上限 8、↑↓ 夹边界、选中项/清空、快照隔离', () => {
  const rows = Array.from({ length: 12 }, (_, index) => ({
    id: `cad3d.test.${index}`,
    title: `命令 ${index}`,
    aliases: [],
    label: `cad3d.test.${index}`,
    score: 0,
  }))
  const state = createCompletionState()
  assert.equal(COMMANDLINE_COMPLETION_LIMIT, 8)
  const snapshot = state.set(rows)
  assert.equal(snapshot.rows.length, 8)
  assert.equal(snapshot.index, 0)
  assert.equal(state.isActive(), true)
  assert.equal(state.size, 8)

  assert.equal(state.current().id, 'cad3d.test.0')
  assert.equal(state.move(1).id, 'cad3d.test.1')
  assert.equal(state.move(1).id, 'cad3d.test.2')
  assert.equal(state.move(100).id, 'cad3d.test.7', '越界夹在最后一条')
  assert.equal(state.move(-100).id, 'cad3d.test.0', '越界夹在第一条')
  assert.equal(state.select(3).id, 'cad3d.test.3')
  assert.equal(state.select(99), null)
  assert.equal(state.select(-1), null)

  const copy = state.snapshot()
  copy.rows[0].title = '外部改动'
  assert.equal(state.current().title, '命令 3', '快照必须是副本')

  state.clear()
  assert.equal(state.isActive(), false)
  assert.equal(state.current(), null)
  assert.equal(state.move(1), null)
  assert.equal(state.set(null).rows.length, 0)
  assert.equal(state.set([{ id: 'a' }]).rows[0].label, '')
})

test('重复上一命令状态：只记成功文本、空输入解析、失败不覆盖', () => {
  const repeat = createRepeatState()
  assert.equal(repeat.last(), null)
  assert.equal(repeat.hasLast(), false)
  assert.equal(repeat.resolve(''), null)
  assert.match(COMMANDLINE_REPEAT_EMPTY_HINT, /没有可重复的命令/)

  assert.equal(repeat.mark('   '), null, '空白不记录')
  assert.equal(repeat.hasLast(), false)

  assert.equal(repeat.mark('ze'), 'ze')
  assert.equal(repeat.resolve(''), 'ze')
  assert.equal(repeat.resolve('l'), null, '非空输入按普通解析')
  assert.equal(repeat.mark('cplane top'), 'cplane top')
  assert.equal(repeat.resolve('   '), 'cplane top', '空输入带空白也重复')

  // 失败命令不调用 mark：ui 层用 ok&&executed 控制；这里明确 clear 的语义。
  repeat.clear()
  assert.equal(repeat.last(), null)
  assert.equal(repeat.resolve(''), null)
})
