/**
 * 变形图纯几何的单元测试（node --test，无 three、无 DOM）。
 *
 * 只钉**决策点**：位移长度不对时整张不画、单点坏数据只跳过不抛、
 * 同一原因只 warning 一次。真机外观（变形线画得对不对）由人工截图验收，
 * 不在这里冒充。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createWarnOnce,
  displacedPoint,
  displacementMismatch,
  hermiteTangents,
  rotationAt,
} from './deformation.js'

const DOFS = 6

/** 两个 6 自由度结点的扁平位移：结点 1 平动 (0.01, 0.02, -0.03)，结点 2 全 0。 */
const TWO_NODES = [
  { id: 1, coords: [0, 0, 0] },
  { id: 2, coords: [3, 0, 0] },
]
const MATCHING_DISPLACEMENTS = [0.01, 0.02, -0.03, 0, 0, 0, 0, 0, 0, 0, 0, 0]

test('displacementMismatch：长度 = 结点数 × 自由度时返回 null', () => {
  assert.equal(displacementMismatch(MATCHING_DISPLACEMENTS, TWO_NODES.length, DOFS), null)
  assert.equal(displacementMismatch([], 0, DOFS), null)
})

test('displacementMismatch：长度不足/过多都给可操作原因，不抛异常', () => {
  const shorter = MATCHING_DISPLACEMENTS.slice(0, 6)
  const message = displacementMismatch(shorter, TWO_NODES.length, DOFS)
  assert.equal(typeof message, 'string')
  assert.match(message, /6/)
  assert.match(message, /12/)
  assert.match(message, /不是同一份模型/)

  const longer = [...MATCHING_DISPLACEMENTS, 0]
  assert.match(displacementMismatch(longer, TWO_NODES.length, DOFS), /13/)
})

test('displacementMismatch：畸形输入（缺数组 / 坏 dofs / 坏结点数）都不抛', () => {
  assert.equal(typeof displacementMismatch(undefined, 2, 6), 'string')
  assert.equal(typeof displacementMismatch(null, 2, 6), 'string')
  assert.equal(typeof displacementMismatch('abcdef', 2, 6), 'string')
  assert.equal(typeof displacementMismatch([], -1, 6), 'string')
  assert.equal(typeof displacementMismatch([], 2, 0), 'string')
  assert.equal(typeof displacementMismatch([], 2, Number.NaN), 'string')
})

test('displacedPoint：正常位移按放大系数叠加到结点坐标', () => {
  const point = displacedPoint(TWO_NODES[0], MATCHING_DISPLACEMENTS, DOFS, 100)
  assert.deepEqual(point, [1, 2, -3])
  // 放大系数非法时按 0 处理（不改动坐标），而不是让整条折线变 NaN。
  assert.deepEqual(displacedPoint(TWO_NODES[0], MATCHING_DISPLACEMENTS, DOFS, Number.NaN), [0, 0, 0])
})

test('displacedPoint：位移数组为空或长度不足 → undefined + 一次 warning，不抛', () => {
  const warnings = []
  const warn = createWarnOnce((message) => warnings.push(message))

  assert.equal(displacedPoint(TWO_NODES[0], [], DOFS, 100, warn), undefined)
  // 第二个结点越界（数组只够一个结点）。
  assert.equal(displacedPoint(TWO_NODES[1], MATCHING_DISPLACEMENTS.slice(0, DOFS), DOFS, 100, warn), undefined)
  // 同一原因连调三次只记一次。
  assert.equal(displacedPoint(TWO_NODES[1], MATCHING_DISPLACEMENTS.slice(0, DOFS), DOFS, 100, warn), undefined)
  assert.equal(displacedPoint(TWO_NODES[1], MATCHING_DISPLACEMENTS.slice(0, DOFS), DOFS, 100, warn), undefined)
  assert.ok(warnings.length > 0)
  const unique = new Set(warnings)
  assert.equal(unique.size, warnings.length, `同一原因被重复告警：${warnings.join(' / ')}`)
})

test('displacedPoint：结点不存在 / coords 缺失 → undefined，不抛', () => {
  const warnings = []
  const warn = createWarnOnce((message) => warnings.push(message))
  assert.equal(displacedPoint(undefined, MATCHING_DISPLACEMENTS, DOFS, 100, warn), undefined)
  assert.equal(displacedPoint({ id: 1 }, MATCHING_DISPLACEMENTS, DOFS, 100, warn), undefined)
  assert.equal(displacedPoint({ id: 1, coords: [0, 0] }, MATCHING_DISPLACEMENTS, DOFS, 100, warn), undefined)
  assert.equal(warnings.length, 1, '三种写法是同一个原因，只该告警一次')
})

test('displacedPoint：结点 id 不是从 1 开始的整数 → undefined（按下标猜会读错分量）', () => {
  assert.equal(displacedPoint({ id: 0, coords: [0, 0, 0] }, MATCHING_DISPLACEMENTS, DOFS, 1), undefined)
  assert.equal(displacedPoint({ id: 1.5, coords: [0, 0, 0] }, MATCHING_DISPLACEMENTS, DOFS, 1), undefined)
})

test('displacedPoint：NaN/Infinity 位移分量 → undefined（不让几何静默失效）', () => {
  const broken = MATCHING_DISPLACEMENTS.slice()
  broken[0] = Number.NaN
  assert.equal(displacedPoint(TWO_NODES[0], broken, DOFS, 1), undefined)
  broken[0] = Number.POSITIVE_INFINITY
  assert.equal(displacedPoint(TWO_NODES[0], broken, DOFS, 1), undefined)
})

test('前置校验 + 逐点兜底：位移与结点不同源时整张不画，单点兜底也不产生 NaN', () => {
  const nodes = [...TWO_NODES, { id: 3, coords: [6, 0, 0] }]
  // 3 个结点却只有 2 个结点的位移：这就是"位移与结点不同源"。
  assert.notEqual(displacementMismatch(MATCHING_DISPLACEMENTS, nodes.length, DOFS), null)

  const point = displacedPoint(nodes[2], MATCHING_DISPLACEMENTS, DOFS, 100, () => {})
  assert.equal(point, undefined)
})

test('rotationAt：dofs<6 全零；越界或非有限值也全零', () => {
  assert.deepEqual(rotationAt(TWO_NODES[0], MATCHING_DISPLACEMENTS, 3), [0, 0, 0])
  assert.deepEqual(rotationAt(TWO_NODES[1], MATCHING_DISPLACEMENTS.slice(0, DOFS), DOFS), [0, 0, 0])
  assert.deepEqual(rotationAt(undefined, MATCHING_DISPLACEMENTS, DOFS), [0, 0, 0])
  const broken = MATCHING_DISPLACEMENTS.slice()
  broken[3] = Number.NaN
  assert.deepEqual(rotationAt(TWO_NODES[0], broken, DOFS), [0, 0, 0])
})

test('hermiteTangents：转角按 θ×e1 映射（简支梁两端同号转角必须向下凹，不能上拱）', () => {
  // 6 m 简支梁，两端位移为 0；左端 θy=+5.5556e-4、右端 θy=−5.5556e-4（对称）。
  // 之前把转角分量直接当切线时，曲线整根向上拱；正确映射后必须全部 ≤ 0。
  const from = [0, 0, 0]
  const to = [6, 0, 0]
  const theta = 5.5556e-4
  const { m0, m1 } = hermiteTangents(from, to, [0, theta, 0], [0, -theta, 0], 150)
  // 切线沿杆轴分量 = 段长；竖向 = scale × (−θy) × 段长
  assert.ok(Math.abs(m0[0] - 6) < 1e-9, `m0.x 应≈6，实际 ${m0[0]}`)
  assert.ok(m0[2] < 0, `m0.z 应为负（向下），实际 ${m0[2]}`)
  assert.ok(m1[2] > 0, `m1.z 应为正（右端反向），实际 ${m1[2]}`)

  const points = []
  const count = 12
  for (let index = 0; index <= count; index += 1) {
    const t = index / count
    const t2 = t * t
    const t3 = t2 * t
    points.push(
      (2 * t3 - 3 * t2 + 1) * from[2] +
        (t3 - 2 * t2 + t) * m0[2] +
        (-2 * t3 + 3 * t2) * to[2] +
        (t3 - t2) * m1[2],
    )
  }
  assert.ok(
    points.every((z) => z <= 1e-12),
    `变形曲线不应向上拱，实际 z 采样：${points.map((z) => z.toFixed(4)).join(', ')}`,
  )
  const middle = points[Math.floor(points.length / 2)]
  assert.ok(Math.abs(middle) > 1e-6, '跨中应明显下垂')
})

test('hermiteTangents：零转角退化为直线（切线 = 段长 × 杆轴）', () => {
  const { m0, m1 } = hermiteTangents([0, 0, 0], [0, 5, 0], [0, 0, 0], [0, 0, 0], 150)
  assert.ok(Math.abs(m0[1] - 5) < 1e-12 && Math.abs(m1[1] - 5) < 1e-12)
  assert.ok(Math.abs(m0[0]) < 1e-12 && Math.abs(m0[2]) < 1e-12)
})

test('hermiteTangents：退化段（零长度）返回 undefined', () => {
  assert.equal(hermiteTangents([0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], 150), undefined)
})
