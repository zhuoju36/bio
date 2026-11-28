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
  commandCandidates,
  createCommandHistory,
  formatCommandHelp,
  parseCommandLine,
} from '../geo-commandline.js'

/** 题目点名要求的别名 → 命令 id（顺序无关）。 */
const REQUIRED_ALIASES = Object.freeze({
  l: 'cad3d.geo.line',
  line: 'cad3d.geo.line',
  pl: 'cad3d.geo.polyline',
  polyline: 'cad3d.geo.polyline',
  c: 'cad3d.geo.circle',
  circle: 'cad3d.geo.circle',
  a: 'cad3d.geo.arc',
  arc: 'cad3d.geo.arc',
  e: 'cad3d.geo.ellipse',
  ellipse: 'cad3d.geo.ellipse',
  s: 'cad3d.geo.spline',
  spline: 'cad3d.geo.spline',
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
})

const CATALOG = [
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
    commandId: 'cad3d.geo.line',
    viaAlias: true,
  })
  assert.equal(parseCommandLine('LINE ').commandId, 'cad3d.geo.line')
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
