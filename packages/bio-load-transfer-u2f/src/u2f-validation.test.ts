import assert from 'node:assert/strict'
import { test } from 'node:test'

import { computeU2fBatchLoad, computeU2fFaceLoad } from './index.ts'
import type { U2fFaceLoadInput, U2fFaceResult } from './types.ts'

const VALID: U2fFaceLoadInput = {
  memberId: 100,
  points: [
    [0, 0, 0],
    [2, 0, 0],
    [2, 3, 0],
    [0, 3, 0],
  ],
  q: 5,
  direction: [0, 0, -1],
  cornerTargets: [1, 2, 3, 4],
}

/**
 * 模拟未经过 TS 编译期约束的外部 JS 调用方传入任意 unknown 数据。
 * 断言说明：此处刻意把 unknown 断言为 U2fFaceLoadInput（不使用 any 断言），正是为了检验纯库运行期
 * 边界校验能否兜住编译期类型系统管不到的脏数据；被测函数契约保证不抛异常。
 */
function callRaw(input: unknown): U2fFaceResult {
  return computeU2fFaceLoad(input as U2fFaceLoadInput)
}

test('畸形输入一律返回结构化 ok:false 且不抛原生 TypeError/异常（字段逐个变异）', () => {
  const cases: { name: string; value: unknown }[] = [
    { name: 'null 输入', value: null },
    { name: 'undefined 输入', value: undefined },
    { name: '数字输入', value: 42 },
    { name: '字符串输入', value: 'u2f' },
    { name: '空对象', value: {} },
    { name: 'memberId NaN', value: { ...VALID, memberId: Number.NaN } },
    { name: 'points 非数组', value: { ...VALID, points: 'not-array' } },
    { name: 'points 空数组', value: { ...VALID, points: [] } },
    { name: 'points 长度 1', value: { ...VALID, points: [[0, 0, 0]] } },
    { name: 'points 长度 2', value: { ...VALID, points: [[0, 0, 0], [1, 0, 0]] } },
    { name: 'points 长度 5', value: { ...VALID, points: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [2, 2, 0]] } },
    { name: '点非数组', value: { ...VALID, points: [[0, 0, 0], 'bad', [2, 2, 0]] } },
    { name: '点坐标数不足', value: { ...VALID, points: [[0, 0], [1, 0], [0, 1]] } },
    { name: '点坐标数过多', value: { ...VALID, points: [[0, 0, 0, 1], [1, 0, 0], [0, 1, 0]] } },
    { name: '点含 NaN', value: { ...VALID, points: [[0, 0, 0], [Number.NaN, 0, 0], [1, 1, 0]] } },
    { name: '点含 Infinity', value: { ...VALID, points: [[0, 0, 0], [1, Infinity, 0], [1, 1, 0]] } },
    { name: '点含 -Infinity', value: { ...VALID, points: [[0, 0, 0], [1, 0, 0], [0, -Infinity, 0], [0, 1, 0]] } },
    { name: '点含字符串坐标', value: { ...VALID, points: [[0, 0, 0], ['1', 0, 0], [1, 1, 0]] } },
    { name: '点含 null 坐标', value: { ...VALID, points: [[0, 0, 0], [null, 0, 0], [1, 1, 0]] } },
    { name: 'cornerTargets 长度不足', value: { ...VALID, cornerTargets: [1, 2, 3] } },
    { name: 'cornerTargets 长度过长', value: { ...VALID, cornerTargets: [1, 2, 3, 4, 5] } },
    { name: 'cornerTargets 空数组', value: { ...VALID, cornerTargets: [] } },
    { name: 'cornerTargets 非数组', value: { ...VALID, cornerTargets: '1234' } },
    { name: 'cornerTargets 含 NaN', value: { ...VALID, cornerTargets: [1, Number.NaN, 3, 4] } },
    { name: 'cornerTargets 含 undefined', value: { ...VALID, cornerTargets: [1, undefined, 3, 4] } },
    { name: 'cornerTargets 含字符串', value: { ...VALID, cornerTargets: [1, '2', 3, 4] } },
    { name: 'cornerTargets 含布尔', value: { ...VALID, cornerTargets: [1, true, 3, 4] } },
    { name: 'direction 零向量', value: { ...VALID, direction: [0, 0, 0] } },
    { name: 'direction 非有限 NaN', value: { ...VALID, direction: [0, Number.NaN, -1] } },
    { name: 'direction 非有限 Infinity', value: { ...VALID, direction: [0, 0, -Infinity] } },
    { name: 'direction 长度 2', value: { ...VALID, direction: [0, -1] } },
    { name: 'direction null', value: { ...VALID, direction: null } },
    { name: 'q NaN', value: { ...VALID, q: Number.NaN } },
    { name: 'q Infinity', value: { ...VALID, q: Infinity } },
    { name: 'q -Infinity', value: { ...VALID, q: -Infinity } },
    { name: 'q 字符串', value: { ...VALID, q: '5' } },
    { name: 'q undefined', value: { ...VALID, q: undefined } },
    { name: 'dofs=4', value: { ...VALID, dofs: 4 } },
    { name: 'dofs=0', value: { ...VALID, dofs: 0 } },
    { name: 'dofs=1', value: { ...VALID, dofs: 1 } },
    { name: 'dofs=5', value: { ...VALID, dofs: 5 } },
    { name: 'dofs=7', value: { ...VALID, dofs: 7 } },
    { name: 'dofs=3.5', value: { ...VALID, dofs: 3.5 } },
    { name: 'dofs=NaN', value: { ...VALID, dofs: Number.NaN } },
    { name: 'dofs=null', value: { ...VALID, dofs: null } },
    { name: 'dofs 字符串 6', value: { ...VALID, dofs: '6' } },
  ]

  for (const c of cases) {
    let res: U2fFaceResult | undefined
    assert.doesNotThrow(() => {
      res = callRaw(c.value)
    }, `用例「${c.name}」不应抛出异常`)
    assert.ok(res !== undefined && res.ok === false, `用例「${c.name}」应返回 ok:false`)
    if (res !== undefined && !res.ok) {
      assert.equal(typeof res.code, 'string', `用例「${c.name}」code 应为字符串`)
      assert.ok(res.code.length > 0, `用例「${c.name}」code 不应为空`)
      assert.equal(typeof res.message, 'string', `用例「${c.name}」message 应为字符串`)
      assert.ok(res.message.length > 0, `用例「${c.name}」message 不应为空`)
    }
  }
})

test('退化与自交面返回 u2f-degenerate-face（共线、重合点、零面积、二维/三维蝴蝶结自交）', () => {
  const degenerateFaces: { name: string; points: unknown; targets: (number | null)[] }[] = [
    {
      name: '三点共线',
      points: [[0, 0, 0], [1, 1, 1], [2, 2, 2]],
      targets: [1, 2, 3],
    },
    {
      name: '三角形两顶点重合',
      points: [[0, 0, 0], [0, 0, 0], [1, 2, 0]],
      targets: [1, 2, 3],
    },
    {
      name: '四点全部共线',
      points: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]],
      targets: [1, 2, 3, 4],
    },
    {
      name: '对角顶点重合（p0=p2）',
      points: [[0, 0, 0], [2, 1, 0], [0, 0, 0], [1, 3, 0]],
      targets: [1, 2, 3, 4],
    },
    {
      name: '平面蝴蝶结自交',
      points: [[0, 0, 0], [1, 1, 0], [1, 0, 0], [0, 1, 0]],
      targets: [1, 2, 3, 4],
    },
    {
      name: '另一组平面交叉四边形',
      points: [[0, 0, 0], [4, 3, 0], [0, 3, 0], [4, 0, 0]],
      targets: [1, 2, 3, 4],
    },
  ]
  for (const f of degenerateFaces) {
    const res = callRaw({ ...VALID, points: f.points, cornerTargets: f.targets })
    assert.equal(res.ok, false, `「${f.name}」应失败`)
    if (!res.ok) assert.equal(res.code, 'u2f-degenerate-face', `「${f.name}」错误码`)
  }
})

test('恶意 getter / Proxy 抛错也不会让纯库入口向外抛异常', () => {
  const evil = new Proxy(
    {},
    {
      get() {
        throw new TypeError('boom from getter')
      },
    },
  )
  let res: U2fFaceResult | undefined
  assert.doesNotThrow(() => {
    res = callRaw(evil)
  })
  assert.ok(res !== undefined && res.ok === false)

  // faces 本身不是数组时 computeU2fBatchLoad 也不抛异常。
  // 断言说明：模拟未做静态类型检查的调用方把 null 当数组传入，验证运行期防御不抛错。
  const notArray = null as unknown as readonly U2fFaceLoadInput[]
  assert.doesNotThrow(() => {
    computeU2fBatchLoad(notArray)
  })
})

test('极大有限 q 导致力溢出时返回结构化错误而不是输出 Infinity', () => {
  const res = callRaw({ ...VALID, q: 1e308, points: [[0, 0, 0], [1e4, 0, 0], [1e4, 1e4, 0], [0, 1e4, 0]] })
  assert.equal(res.ok, false)
  if (!res.ok) assert.equal(res.code, 'u2f-invalid-input')
})

test('dofs 省略默认 6，显式传 3 与 6 正常工作', () => {
  const dflt = computeU2fFaceLoad({ ...VALID, points: [[0, 0, 2], [0, 0, 0], [1, 0, 0]], cornerTargets: [null, 1, 2] })
  assert.ok(dflt.ok)
  const d3 = computeU2fFaceLoad({ ...VALID, points: [[0, 0, 2], [0, 0, 0], [1, 0, 0]], cornerTargets: [null, 1, 2], dofs: 3 })
  assert.ok(d3.ok)
  assert.ok(d3.entries.every((e) => e.dof < 3))
  const d6 = computeU2fFaceLoad({ ...VALID, points: [[0, 0, 2], [0, 0, 0], [1, 0, 0]], cornerTargets: [null, 1, 2], dofs: 6 })
  assert.ok(d6.ok)
})
