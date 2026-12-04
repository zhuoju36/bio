/**
 * 支座**逐自由度** 3D 符号的纯几何（不 import three）。
 *
 * 只钉决策点：
 *  - 掩码 63 → 三支平动箭头 + 三个转动环，不多不少；
 *  - 仅 UZ → 只有一支朝下的箭头；仅 UX+RZ → 一支箭头 + 一个环；
 *  - 弹簧自由度 → 短螺旋，方向与箭头同一套轴约定；
 *  - 无约束自由度不产生符号；
 *  - 局部轴存在时符号沿局部轴；坏轴退回全局轴且不产生 NaN；
 *  - 转动环的基与箭头位置在几何上自洽（环平面 ⟂ 轴、箭头在环上）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  countSupportSymbols,
  perpendicularUnit,
  rotationArcPoint,
  rotationArcTangent,
  supportDofSymbols,
  supportFixedMask,
  supportJointsOf,
  supportLocalAxes,
  supportSpringValues,
} from './support-symbols.js'

const close = (actual, expected, tolerance = 1e-9) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const norm = (vector) => Math.hypot(...vector)
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const scale = (vector, factor) => vector.map((value) => value * factor)

test('掩码归一：非整数 / 越界按 0，合法 6 位原样保留', () => {
  assert.equal(supportFixedMask(0b111111), 63)
  assert.equal(supportFixedMask(0), 0)
  assert.equal(supportFixedMask(64), 0)
  assert.equal(supportFixedMask(1.5), 0)
  assert.equal(supportFixedMask(Number.NaN), 0)
  assert.equal(supportFixedMask(undefined), 0)
  // 刚度：负数 / 非有限 / 缺失按 0，不静默改成别的符号。
  assert.deepEqual(supportSpringValues([1, -2, Number.NaN, 4, Infinity, '5']), [1, 0, 0, 4, 0, 0])
})

test('全固定：三支平动箭头 + 三个转动环，无弹簧符号', () => {
  const built = supportDofSymbols({ support: { fixed: 0b111111 } }, [1, 2, 3], 0.5)
  const counts = countSupportSymbols(built.symbols)
  assert.deepEqual(counts, { translation: 3, rotation: 3, spring: 0 })

  const translations = built.symbols.filter((symbol) => symbol.kind === 'translation')
  assert.deepEqual(
    translations.map((symbol) => symbol.dof),
    [0, 1, 2],
  )
  // uX = +x、uY = +y、uZ = −z（支座在地面一侧，竖向箭头朝下）。
  assert.deepEqual(translations[0].direction, [1, 0, 0])
  assert.deepEqual(translations[1].direction, [0, 1, 0])
  assert.deepEqual(translations[2].direction, [0, 0, -1])
  // 三支箭头都有轴色键，且颜色区分 x/y/z。
  assert.deepEqual(
    translations.map((symbol) => symbol.colorKey),
    ['axisX', 'axisY', 'axisZ'],
  )
})

test('仅 UZ：只画一支朝下的箭头（无转动环、无弹簧）', () => {
  const built = supportDofSymbols({ support: { fixed: 0b000100 } }, [0, 0, 0], 0.3)
  const counts = countSupportSymbols(built.symbols)
  assert.deepEqual(counts, { translation: 1, rotation: 0, spring: 0 })
  assert.equal(built.symbols[0]?.dof, 2)
  assert.deepEqual(built.symbols[0]?.direction, [0, 0, -1])
})

test('仅 UX + RZ：一支直箭头 + 一个绕 Z 的环（形状明显不同）', () => {
  const built = supportDofSymbols({ support: { fixed: 0b100001 } }, [0, 0, 0], 0.4)
  const counts = countSupportSymbols(built.symbols)
  assert.deepEqual(counts, { translation: 1, rotation: 1, spring: 0 })
  const rotation = built.symbols.find((symbol) => symbol.kind === 'rotation')
  assert.equal(rotation?.dof, 5)
  assert.deepEqual(rotation?.normal, [0, 0, 1])
})

test('弹簧自由度：沿轴短螺旋，与固定符号区分；多自由度各一支', () => {
  const built = supportDofSymbols(
    { support: { fixed: 0b000001, springs: [0, 0, 1e6, 0, 0, 2e5] } },
    [0, 0, 0],
    0.5,
  )
  const counts = countSupportSymbols(built.symbols)
  assert.deepEqual(counts, { translation: 1, rotation: 0, spring: 2 })
  const springs = built.symbols.filter((symbol) => symbol.kind === 'spring')
  assert.deepEqual(
    springs.map((symbol) => symbol.dof),
    [2, 5],
  )
  assert.deepEqual(springs[0].direction, [0, 0, -1])
  assert.ok(springs[0].length > 0 && springs[0].radius > 0 && springs[0].coils >= 3)
  assert.equal(springs[0].colorKey, 'spring')
})

test('无约束自由度不画：掩码 0 且无弹簧 → 空符号表', () => {
  assert.deepEqual(supportDofSymbols({ support: { fixed: 0 } }, [0, 0, 0], 1).symbols, [])
  assert.deepEqual(supportDofSymbols({ support: {} }, [0, 0, 0], 1).symbols, [])
  assert.deepEqual(supportDofSymbols(null, [0, 0, 0], 1).symbols, [])
})

test('局部轴：符号沿局部轴；斜向 uX 不是全局 X', () => {
  // 绕全局 Z 转 45° 的右手单位基（与 ADR-0027 测试同一组）。
  const axes = {
    x: [Math.SQRT1_2, Math.SQRT1_2, 0],
    y: [-Math.SQRT1_2, Math.SQRT1_2, 0],
    z: [0, 0, 1],
  }
  const built = supportDofSymbols({ support: { fixed: 0b000011 }, csys: axes }, [1, 0, 0], 0.5)
  const translations = built.symbols.filter((symbol) => symbol.kind === 'translation')
  assert.deepEqual(translations[0].direction, axes.x)
  assert.deepEqual(translations[1].direction, axes.y)
  close(norm(translations[0].direction), 1)
  close(dot(translations[0].direction, translations[1].direction), 0)

  // 坏轴基（形状不对）退回全局轴，绝不把 NaN 带进 three。
  const bad = supportDofSymbols({ support: { fixed: 0b1 }, csys: { x: [Number.NaN, 0, 0] } }, [0, 0, 0], 0.5)
  assert.deepEqual(bad.symbols[0]?.direction, [1, 0, 0])
})

test('转动环几何：环平面 ⟂ 轴、箭头落在环上且切向为单位向量', () => {
  const built = supportDofSymbols({ support: { fixed: 0b111000 } }, [0, 0, 2], 0.6)
  for (const symbol of built.symbols) {
    close(dot(symbol.normal, symbol.basisU), 0)
    close(dot(symbol.normal, symbol.basisV), 0)
    close(dot(symbol.basisU, symbol.basisV), 0)
    close(norm(symbol.basisU), 1)
    close(norm(symbol.basisV), 1)
    // 箭头位置在环上：到圆心距离 = 半径；切向为单位向量且与半径垂直。
    const radiusVector = sub(symbol.head.position, symbol.center)
    close(norm(radiusVector), symbol.radius)
    close(dot(radiusVector, symbol.head.direction), 0)
    close(norm(symbol.head.direction), 1)
    // 环上任意点都在过圆心、法向为 normal 的平面内。
    const point = rotationArcPoint(symbol, 1.1)
    close(dot(sub(point, symbol.center), symbol.normal), 0)
    const tangent = rotationArcTangent(symbol, 1.1)
    close(dot(tangent, symbol.normal), 0)
  }
})

test('perpendicularUnit：对任意方向都给出单位且垂直的向量', () => {
  for (const direction of [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [Math.SQRT1_2, Math.SQRT1_2, 0],
    [1, 2, 3],
  ]) {
    const side = perpendicularUnit(direction)
    close(norm(side), 1)
    close(dot(side, direction), 0)
  }
})

test('supportJointsOf：只取带 support 的结点，身份 = joint id + csys', () => {
  const records = supportJointsOf({
    joints: [
      { id: 1, coords: [0, 0, 0], support: { preset: 'fixed' } },
      { id: 2, coords: [0, 0, 3] },
      { id: 3, coords: [1, 0, 0], support: { preset: 'spring' }, csys: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } },
      { id: 0, coords: [9, 9, 9], support: { preset: 'fixed' } },
    ],
  })
  assert.deepEqual(
    records.map((record) => record.joint),
    [1, 3],
  )
  assert.deepEqual(records[1].csys, { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] })
  assert.deepEqual(supportJointsOf(null), [])
  assert.deepEqual(supportJointsOf({ joints: 'bad' }), [])
})

test('supportLocalAxes：合法基拷贝返回，坏形状退回全局', () => {
  const axes = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }
  const copied = supportLocalAxes(axes)
  assert.deepEqual(copied, axes)
  assert.notEqual(copied.x, axes.x, '必须拷贝，不能把文档对象带进 three')
  assert.deepEqual(supportLocalAxes(null), axes)
  assert.deepEqual(supportLocalAxes({ x: [1, 0], y: [0, 1, 0], z: [0, 0, 1] }), axes)
  // 顺手用一下 add/scale 的语义（避免测试工具函数成为死代码）。
  close(norm(scale(add([1, 0, 0], [0, 1, 0]), 2)), Math.hypot(2, 2))
})
