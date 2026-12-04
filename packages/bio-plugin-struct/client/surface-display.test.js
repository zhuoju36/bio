/**
 * 面显示模式与"变形后填充面"纯函数的单元测试（node --test，无 DOM、无 three）。
 *
 * 这里钉住 P157 的**决策点**，而不是只覆盖行：
 *
 *  1. 五种模式与默认 `wire`：旧偏好 / 坏值只能回落到线框，不能把面变没或变实；
 *  2. 面片数据只认 3 / 4 个角点：坏输入返回 `null`（不把 NaN 写进 GPU 缓冲）；
 *  3. **位移后角点原样进几何**：`surfaceMeshData` 不重复乘放大倍数；
 *  4. **顶点色与框架同源**：同一份 `range` / `mode` 走同一个
 *     `vertexColorsForValues`，四个角点值不同时颜色必须不同（不是整面单色）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFORMED_SURFACE_FALLBACK_COLOR,
  DEFAULT_SURFACE_DISPLAY_MODE,
  SURFACE_DISPLAY_MODES,
  SURFACE_BACK_FACE_DIM,
  TRANSLUCENT_SURFACE_MATERIAL,
  backFaceDimChunk,
  isSurfaceDisplayMode,
  surfaceDisplayPath,
  surfaceMeshData,
} from './surface-display.js'
import {
  contourRange,
  vertexColorsForValues,
} from './deformation-contour.js'

/** 一个已经位移过的四边形（米）。数值是任意的，用来断言"原样进几何"。 */
const DISPLACED_QUAD = [
  [0, 0, 3],
  [4, 0, 3.001],
  [4, 3, 3.002],
  [0, 3, 3.003],
]

/** 三角形角点。 */
const DISPLACED_TRIANGLE = [
  [0, 0, 0],
  [2, 0, 0.001],
  [0, 2, 0.002],
]

/** 把 Float32Array 转成便于比较的普通数组（保留 6 位小数）。 */
const round = (array) => Array.from(array, (value) => Number(value.toFixed(6)))

/** 回退橙色经过 Float32 存储后的期望值（顶点色是 Float32Array）。 */
const FALLBACK_RGB = round(Float32Array.from(DEFORMED_SURFACE_FALLBACK_COLOR))

/** 颜色三元组去重后的数量。 */
const uniqueColorCount = (colors) => {
  const seen = new Set()
  for (let index = 0; index < colors.length; index += 3) {
    seen.add(`${round(colors.slice(index, index + 3)).join(',')}`)
  }
  return seen.size
}

test('五种面显示模式：线框在前（默认），半透 / 填充 / 实体 / 隐藏；坏值一律回落线框', () => {
  assert.deepEqual(
    [...SURFACE_DISPLAY_MODES],
    ['wire', 'translucent', 'filled', 'solid', 'hidden'],
    'P14 半透必须插在线框与填充之间',
  )
  assert.equal(DEFAULT_SURFACE_DISPLAY_MODE, 'wire')
  assert.equal(isSurfaceDisplayMode('wire'), true)
  assert.equal(isSurfaceDisplayMode('translucent'), true)
  assert.equal(isSurfaceDisplayMode('filled'), true)
  assert.equal(isSurfaceDisplayMode('solid'), true)
  assert.equal(isSurfaceDisplayMode('hidden'), true)
  for (const bad of ['', 'WIRE', 'TRANSLUCENT', 'SOLID', null, undefined, 0, {}, ['filled']]) {
    assert.equal(isSurfaceDisplayMode(bad), false)
    // 坏偏好不能凭空建填充面/实体面，也不能把面"变没"。
    assert.equal(surfaceDisplayPath(bad), 'wire')
  }
  assert.equal(surfaceDisplayPath('translucent'), 'translucent')
  assert.equal(surfaceDisplayPath('filled'), 'filled')
  assert.equal(surfaceDisplayPath('solid'), 'solid')
  assert.equal(surfaceDisplayPath('hidden'), 'hidden')
})

test('半透材质参数：透明、opacity 0.45、不写深度、双面', () => {
  assert.equal(TRANSLUCENT_SURFACE_MATERIAL.transparent, true)
  assert.equal(TRANSLUCENT_SURFACE_MATERIAL.opacity, 0.45)
  assert.equal(TRANSLUCENT_SURFACE_MATERIAL.depthWrite, false, '半透面不能写深度挡住后排面/框架')
  assert.equal(TRANSLUCENT_SURFACE_MATERIAL.side, 'double')
  // 只读快照：视口与设置共用同一份参数，不能被调用方改掉。
  assert.equal(Object.isFrozen(TRANSLUCENT_SURFACE_MATERIAL), true)
})

test('surfaceMeshData：给定 thickness 时按板厚向两侧挤出（填充 = 0 = 平面）', () => {
  const flat = surfaceMeshData(DISPLACED_QUAD, [0, 1, 2, 3], null)
  assert.equal(flat.positions.length, 12, '零厚度仍是 4 顶点平面')
  const solid = surfaceMeshData(DISPLACED_QUAD, [0, 1, 2, 3], null, { thickness: 0.2 })
  assert.notEqual(solid, null)
  assert.equal(solid.count, 4)
  assert.equal(solid.positions.length, 24, '实体面 = 上下两层共 8 个顶点')
  // 底面/顶面各偏移 0.1；角点略翘，法向不是严格的 +Z，只看法向
  // 方向的偏移量（z 分量为 2.9 / 3.1）。
  assert.ok(Math.abs(solid.positions[2] - 2.9) < 1e-6)
  assert.ok(Math.abs(solid.positions[14] - 3.1) < 1e-6)
  // 上下各 2 个三角形 + 4 个侧面 × 2 = 12 个三角形。
  assert.equal(solid.indices.length, 36)
  assert.equal(solid.colors.length, 24)
})

test('surfaceMeshData(四边形)：4 个位移后角点原样进几何，两个三角形 6 个索引', () => {
  const data = surfaceMeshData(DISPLACED_QUAD, [0, 1, 2, 3], null)
  assert.notEqual(data, null)
  assert.equal(data.count, 4)
  assert.deepEqual(round(data.positions), DISPLACED_QUAD.flat())
  assert.deepEqual(Array.from(data.indices), [0, 1, 2, 0, 2, 3])
  // 没有色阶时整面用回退橙色（不是 NaN，也不是"看起来像 0 位移"的中间色）。
  assert.equal(data.colors.length, 12)
  assert.deepEqual(round(data.colors.slice(0, 3)), FALLBACK_RGB)
  assert.equal(uniqueColorCount(data.colors), 1)
})

test('surfaceMeshData(三角形)：3 个角点、3 个索引，不假装支持 5 个及以上', () => {
  const data = surfaceMeshData(DISPLACED_TRIANGLE, [0.1, 0.2, 0.3], null)
  assert.notEqual(data, null)
  assert.equal(data.count, 3)
  assert.deepEqual(round(data.positions), DISPLACED_TRIANGLE.flat())
  assert.deepEqual(Array.from(data.indices), [0, 1, 2])
  assert.equal(data.colors.length, 9)
})

test('surfaceMeshData：位置是**位移后**的角点，函数内部不再乘放大倍数', () => {
  // 放大倍数由调用方（`displacedPoint`）负责；这里传什么就画什么。
  // 若函数内部再乘一次，验收里"面与框架曲线在同一位置"会立即被这条断言抓住。
  const scaled = DISPLACED_QUAD.map((corner) => corner.map((value) => value * 2.5))
  const data = surfaceMeshData(scaled, [0, 0, 0, 0], null)
  assert.notEqual(data, null)
  assert.deepEqual(round(data.positions), round(scaled.flat()))
  assert.notDeepEqual(round(data.positions), round(DISPLACED_QUAD.flat()))
})

test('surfaceMeshData：顶点色与框架同源（同一 range/mode），四角值不同 → 颜色不同', () => {
  const values = [0, 0.25, 0.75, 1]
  const range = contourRange([0, 0.25, 0.5, 0.75, 1], { mode: 'magnitude' })
  const data = surfaceMeshData(DISPLACED_QUAD, values, range, { mode: 'magnitude' })
  assert.notEqual(data, null)
  // 逐字节等于框架变形线用的同一个纯函数——"面与框架同一色阶"不是视觉近似。
  assert.deepEqual(
    round(data.colors),
    round(vertexColorsForValues(values, range, { mode: 'magnitude' })),
  )
  assert.equal(uniqueColorCount(data.colors), 4, '四个角点必须各是各的颜色（不是整面单色）')
})

test('surfaceMeshData：分量模式用同一份对称范围与发散色阶（0 在中点）', () => {
  const values = [-2e-3, -1e-3, 1e-3, 2e-3]
  const range = contourRange(values, { mode: 'ux' })
  const data = surfaceMeshData(DISPLACED_QUAD, values, range, { mode: 'ux' })
  assert.notEqual(data, null)
  assert.deepEqual(
    round(data.colors),
    round(vertexColorsForValues(values, range, { mode: 'ux' })),
  )
  // 分量模式中间色是发散色阶的中性色；负/正两端必须不同。
  const first = round(data.colors.slice(0, 3))
  const last = round(data.colors.slice(9, 12))
  assert.notDeepEqual(first, last)
  assert.equal(uniqueColorCount(data.colors), 4)
})

test('surfaceMeshData：值变化（换工况）→ 颜色跟着变；同一值颜色稳定', () => {
  const range = contourRange([0, 0.5, 1], { mode: 'magnitude' })
  const first = surfaceMeshData(DISPLACED_QUAD, [0, 0.25, 0.5, 1], range, { mode: 'magnitude' })
  const second = surfaceMeshData(DISPLACED_QUAD, [1, 0.5, 0.25, 0], {
    ...range,
  }, { mode: 'magnitude' })
  assert.notDeepEqual(round(first.colors), round(second.colors))
  // 同一个值在两张图里必须是同一个颜色：色阶只由 range/mode 决定。
  assert.deepEqual(round(first.colors.slice(0, 3)), round(second.colors.slice(9, 12)))
})

test('surfaceMeshData：非法输入返回 null，不抛异常', () => {
  const cases = [
    [null, null, null],
    [undefined, undefined, undefined],
    [[], [], null],
    [[[0, 0, 0]], [0], null],
    [[[0, 0, 0], [1, 0, 0]], [0, 1], null],
    [
      [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1]],
      [0, 1, 2, 3, 4],
      null,
    ],
    // 角点含 NaN / Infinity / 缺分量：不能把这些值写进几何。
    [
      [[0, 0, Number.NaN], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
      [0, 1, 2, 3],
      null,
    ],
    [
      [[0, 0, 0], [1, Number.POSITIVE_INFINITY, 0], [1, 1, 0], [0, 1, 0]],
      [0, 1, 2, 3],
      null,
    ],
    [DISPLACED_QUAD.map((corner) => corner.slice(0, 2)), [0, 1, 2, 3], null],
  ]
  for (const [points, values, range] of cases) {
    assert.equal(surfaceMeshData(points, values, range), null)
  }
})

test('surfaceMeshData：有范围但值数量与角点不符 → null（不能张冠李戴）', () => {
  const range = contourRange([0, 1], { mode: 'magnitude' })
  assert.equal(surfaceMeshData(DISPLACED_QUAD, [0, 1, 2], range, { mode: 'magnitude' }), null)
  assert.equal(surfaceMeshData(DISPLACED_QUAD, null, range, { mode: 'magnitude' }), null)
  assert.equal(surfaceMeshData(DISPLACED_QUAD, [], range, { mode: 'magnitude' }), null)
})

test('surfaceMeshData：坏 range / 坏 options 按"无色阶"处理，不抛', () => {
  for (const range of [undefined, null, 'magnitude', 5]) {
    const data = surfaceMeshData(DISPLACED_QUAD, null, range, { mode: 'magnitude' })
    assert.notEqual(data, null)
    assert.equal(uniqueColorCount(data.colors), 1, '没有 range 就是整面回退色')
  }
  const custom = [0.1, 0.2, 0.3]
  const withFallback = surfaceMeshData(DISPLACED_QUAD, null, null, { fallbackColor: custom })
  assert.deepEqual(round(withFallback.colors.slice(0, 3)), custom)
  const withBadFallback = surfaceMeshData(DISPLACED_QUAD, null, null, { fallbackColor: 'oops' })
  assert.deepEqual(round(withBadFallback.colors.slice(0, 3)), FALLBACK_RGB)
})

test('面背面压暗：系数在 (0,1) 且 GLSL 片段用 gl_FrontFacing 判断', () => {
  assert.ok(SURFACE_BACK_FACE_DIM > 0 && SURFACE_BACK_FACE_DIM < 1, '系数必须是 0–1 之间的压暗值')
  const chunk = backFaceDimChunk()
  assert.match(chunk, /gl_FrontFacing/, '必须按正反面区分')
  assert.match(chunk, new RegExp(SURFACE_BACK_FACE_DIM.toFixed(3)), '系数应写进 GLSL')
  assert.match(chunk, /gl_FragColor\.rgb \*=/, '压暗的是颜色通道')
})

test('面背面压暗：非法系数退回默认值，不生成 0/负/NaN 的 GLSL', () => {
  for (const bad of [0, -1, NaN, 2]) {
    const chunk = backFaceDimChunk(bad)
    assert.match(chunk, new RegExp(SURFACE_BACK_FACE_DIM.toFixed(3)), `非法值 ${String(bad)} 应退回默认`)
  }
})
