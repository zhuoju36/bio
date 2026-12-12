/**
 * ADR-0068 M1 输入语法的审计测试（并行会话实现，先前无测试覆盖）。
 *
 * 只测纯函数契约：直接距离/极坐标/选项别名/点输入/提示 chips；
 * 不涉及 DOM 与画布。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  normalizeOptionInput,
  parsePointInput,
  parsePolarInput,
  pointFromDistanceDirection,
} from '../command-line.js'
import { buildPromptChips, createModifySession } from '../command-session.js'

test('极坐标：@5000<45 从基准点出发', () => {
  const p = parsePolarInput('@5000<45', [1000, 2000])
  assert.ok(p !== null)
  assert.ok(Math.abs(p[0] - (1000 + 5000 * Math.cos(Math.PI / 4))) < 1e-6)
  assert.ok(Math.abs(p[1] - (2000 + 5000 * Math.sin(Math.PI / 4))) < 1e-6)
})

test('极坐标：无 @ 时相对 lastPoint（AutoCAD 口径）', () => {
  const p = parsePolarInput('1000<90', [0, 0])
  assert.ok(p !== null && Math.abs(p[0]) < 1e-9 && Math.abs(p[1] - 1000) < 1e-9)
})

test('极坐标：全角＜ 与负角', () => {
  const p = parsePolarInput('@1000＜90', [0, 0])
  assert.ok(p !== null && Math.abs(p[0]) < 1e-6 && Math.abs(p[1] - 1000) < 1e-6)
  const q = parsePolarInput('@1000<-90', [0, 0])
  assert.ok(q !== null && Math.abs(q[1] + 1000) < 1e-6)
})

test('极坐标：坏输入返回 null', () => {
  assert.equal(parsePolarInput('@<45', [0, 0]), null)
  assert.equal(parsePolarInput('@5000<', [0, 0]), null)
  assert.equal(parsePolarInput('5000<abc', [0, 0]), null)
  assert.equal(parsePolarInput('@5000<45', null), null)
})

test('直接距离：沿光标方向推进，长度精确', () => {
  const p = pointFromDistanceDirection([0, 0], [100, 0], 5000)
  assert.deepEqual(p, [5000, 0])
  const diagonal = pointFromDistanceDirection([0, 0], [100, 100], 5000)
  assert.ok(Math.abs(Math.hypot(diagonal[0], diagonal[1]) - 5000) < 1e-6)
})

test('直接距离：正交锁吸附到主轴', () => {
  assert.deepEqual(pointFromDistanceDirection([0, 0], [100, 20], 1000, true), [1000, 0])
  assert.deepEqual(pointFromDistanceDirection([0, 0], [20, 100], 1000, true), [0, 1000])
})

test('直接距离：坏输入与光标重合', () => {
  assert.equal(pointFromDistanceDirection(null, [0, 0], 100), null)
  assert.equal(pointFromDistanceDirection([0, 0], [0, 0], 0), null)
  assert.deepEqual(pointFromDistanceDirection([0, 0], [0, 0], 100), [100, 0])
})

test('点输入：极坐标优先、中文逗号、相对坐标', () => {
  const polar = parsePointInput('1000<90', [0, 0])
  assert.ok(polar !== null && Math.abs(polar[0]) < 1e-9 && Math.abs(polar[1] - 1000) < 1e-9)
  assert.deepEqual(parsePointInput('1000，2000'), [1000, 2000])
  assert.deepEqual(parsePointInput('@100,200', [10, 20]), [110, 220])
  assert.equal(parsePointInput('100,abc'), null)
})

test('选项别名：中英文与词根归一化', () => {
  assert.equal(normalizeOptionInput('C'), 'c')
  assert.equal(normalizeOptionInput('闭合'), 'c')
  assert.equal(normalizeOptionInput('U'), 'u')
  assert.equal(normalizeOptionInput(' 半径 '), 'r')
  assert.equal(normalizeOptionInput('zzz'), null)
  assert.equal(normalizeOptionInput(''), null)
})

test('提示 chips：只按 toolOptions 生成可点击项（空选项 → 空）', () => {
  assert.deepEqual(buildPromptChips('rect', []), [])
  const chips = buildPromptChips('rect', ['d'])
  assert.equal(chips.length, 1)
  assert.equal(chips[0].value, 'd')
  assert.equal(typeof chips[0].label, 'string')
})

test('Verb-Noun：未选中对象时先进入 select 阶段，Enter 提示先选', () => {
  const editor = { selection: new Set(), params: {} }
  const session = createModifySession('move', { editor, params: {} })
  const first = session.prompt()
  assert.equal(first.step, 'select')
  assert.equal(first.active, true)
  const afterEnter = session.finish()
  assert.equal(afterEnter.done, false)
  assert.match(String(afterEnter.message), /选中|点选/)
})

test('Verb-Noun：已有选中对象时直接进入基点阶段', () => {
  const editor = { selection: new Set(['a']), params: {} }
  const session = createModifySession('move', { editor, params: {} })
  const first = session.prompt()
  assert.equal(first.step, 'basePoint')
  assert.match(String(first.text), /基点/)
})
