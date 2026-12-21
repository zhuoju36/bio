/**
 * 变形放大倍数的单元测试（node --test，无 DOM、无 three）。
 *
 * 钉住 P72 用户裁决的三个决策点：
 *
 *  1. **自适应公式**：`clamp(0.08 × 包围盒对角线 / 最大位移 |u|, 1, 1000)`，
 *     没有结果 / 最大位移为 0 / 坏数据时回落 1；
 *  2. **用户指定 = 真实位移的基准**：`scale` 默认 1，且只有 `custom` 模式
 *     才直接使用它；
 *  3. **持久化**：`deformationScaleMode` 与 `scale` 一起往返；旧 localStorage
 *     缺字段时回落默认（auto / 1），不因为一条旧偏好把界面弄坏。
 *
 * store 是模块级单例；测试文件在独立进程里跑，每个用例先用
 * `resetScaleState()` 把相关字段归位，不依赖执行顺序。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFORMATION_SCALE_MODES,
  formatDeformationScale,
  isDeformationScaleMode,
  openDeformationScaleDialog,
  parseDeformationScaleInput,
} from './deformation-scale.js'
import { DEFAULT_DISPLAY_SETTINGS, createDisplayPersistence } from './persist.js'
import { store } from './store.js'

/* ────────────────────────────── 夹具 ────────────────────────────── */

/** 每个用例前把放大相关的 state 归位（不动其它字段）。 */
function resetScaleState() {
  store.geometry = null
  store.solution = null
  store.caseName = null
  store.deformationScaleMode = 'auto'
  store.scale = 1
}

/** 结点坐标：`[[x,y,z], ...]` → `geometry.nodes`（id 从 1 起）。 */
function geometryOf(points) {
  return {
    nodes: points.map((coords, index) => ({ id: index + 1, coords })),
  }
}

/** 求解响应：单工况，结点位移按 `[ux, uy, uz, 0, 0, 0]` 展开（dofs=6）。 */
function solutionOf(displacements, caseName = '恒载') {
  return {
    dofs: 6,
    cases: { [caseName]: { kind: 'static', displacements, reactions: [] } },
    combinations: {},
  }
}

/** 两个结点的位移数组；`ux` 是结点 2 的 X 向位移（米）。 */
function displacementPair(ux, uy = 0, uz = 0) {
  return [0, 0, 0, 0, 0, 0, ux, uy, uz, 0, 0, 0]
}

/** 内存 `Storage` 替身（与 localStorage 同形）。 */
function memoryStorage(initial = null) {
  const values = new Map()
  if (initial !== null) values.set('bio-plugin-struct.display.v1', initial)
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => {
      values.set(key, String(value))
    },
  }
}

/* ─────────────────────── 自适应倍数 ─────────────────────── */

test('自适应：0.08 × 包围盒对角线 / 最大位移（3-4-0 跨度 5 m，位移 10 mm → ×40）', () => {
  resetScaleState()
  store.geometry = geometryOf([
    [0, 0, 0],
    [3, 4, 0],
  ])
  store.solution = solutionOf(displacementPair(0.01))
  store.caseName = '恒载'
  // 0.08 × 5 / 0.01 = 40；不是"×150"那类经验值，可由公式复核。
  assert.equal(store.effectiveDeformationScale(), 40)
})

test('自适应：上限 1000（最大位移极小时不把模型放大到相机裁剪面外）', () => {
  resetScaleState()
  store.geometry = geometryOf([
    [0, 0, 0],
    [3, 4, 0],
  ])
  // 0.08 × 5 / 1e-7 = 4e6 → 上界 1000。
  store.solution = solutionOf(displacementPair(1e-7))
  store.caseName = '恒载'
  assert.equal(store.effectiveDeformationScale(), 1000)
})

test('自适应：下限 1（只放大、不把真实位移再缩小）', () => {
  resetScaleState()
  store.geometry = geometryOf([
    [0, 0, 0],
    [3, 4, 0],
  ])
  // 0.08 × 5 / 1 = 0.4 → 下界 1。
  store.solution = solutionOf(displacementPair(1))
  store.caseName = '恒载'
  assert.equal(store.effectiveDeformationScale(), 1)
})

test('自适应：没有结果 / 没有几何 / 最大位移为 0 / 坏位移 → 1（真实比例）', () => {
  resetScaleState()
  assert.equal(store.effectiveDeformationScale(), 1)

  store.geometry = geometryOf([
    [0, 0, 0],
    [3, 4, 0],
  ])
  assert.equal(store.effectiveDeformationScale(), 1, '没有 solution')

  store.solution = solutionOf(displacementPair(0))
  store.caseName = '恒载'
  assert.equal(store.effectiveDeformationScale(), 1, '最大位移为 0')

  store.solution = solutionOf(displacementPair(Number.NaN))
  assert.equal(store.effectiveDeformationScale(), 1, '坏位移不得算出 NaN 倍数')

  store.solution = solutionOf(displacementPair(0.01))
  store.geometry = { nodes: [{ id: 1, coords: [0, Number.NaN, 0] }] }
  assert.equal(store.effectiveDeformationScale(), 1, '包围盒退化为 0')
})

test('自适应：包围盒按**当前几何引用**缓存，几何换代后重算', () => {
  resetScaleState()
  store.geometry = geometryOf([
    [0, 0, 0],
    [3, 4, 0],
  ])
  store.solution = solutionOf(displacementPair(0.01))
  store.caseName = '恒载'
  assert.equal(store.effectiveDeformationScale(), 40)

  // 新几何引用（6-8-0 跨度 10 m）：0.08 × 10 / 0.01 = 80。
  store.geometry = geometryOf([
    [0, 0, 0],
    [6, 8, 0],
  ])
  assert.equal(store.effectiveDeformationScale(), 80)
})

test('自适应：跟随当前工况（切工况后倍数重算）', () => {
  resetScaleState()
  store.geometry = geometryOf([
    [0, 0, 0],
    [3, 4, 0],
  ])
  store.solution = {
    dofs: 6,
    cases: {
      恒载: { kind: 'static', displacements: displacementPair(0.01), reactions: [] },
      风载: { kind: 'static', displacements: displacementPair(0.005), reactions: [] },
    },
  }
  store.caseName = '恒载'
  assert.equal(store.effectiveDeformationScale(), 40)
  store.caseName = '风载'
  // 0.08 × 5 / 0.005 = 80。
  assert.equal(store.effectiveDeformationScale(), 80)
})

/* ─────────────────────── 用户指定模式 ─────────────────────── */

test('用户指定：直接使用 scale（1 = 真实位移，50 = ×50）', () => {
  resetScaleState()
  store.deformationScaleMode = 'custom'
  store.scale = 1
  assert.equal(store.effectiveDeformationScale(), 1)
  store.scale = 50
  assert.equal(store.effectiveDeformationScale(), 50)
  // 用户指定不参与自适应公式：几何/结果完全不影响它。
  store.geometry = geometryOf([
    [0, 0, 0],
    [3, 4, 0],
  ])
  store.solution = solutionOf(displacementPair(0.01))
  store.caseName = '恒载'
  assert.equal(store.effectiveDeformationScale(), 50)
})

test('用户指定：坏 scale 回落 1；setScale 拒绝非有限/非正数', () => {
  resetScaleState()
  store.deformationScaleMode = 'custom'
  store.scale = Number.NaN
  assert.equal(store.effectiveDeformationScale(), 1)

  store.scale = 1
  store.setScale(0)
  store.setScale(-5)
  store.setScale('abc')
  store.setScale(Number.POSITIVE_INFINITY)
  assert.equal(store.scale, 1, '坏值不得写进偏好')

  store.setScale(37.25)
  assert.equal(store.scale, 37.25)
})

test('模式 setter：只接受 auto/custom，同一值不重复 emit', () => {
  resetScaleState()
  let emitted = 0
  const off = store.subscribe(() => {
    emitted += 1
  })
  try {
    store.setDeformationScaleMode('nope')
    assert.equal(store.deformationScaleMode, 'auto')
    assert.equal(emitted, 0)

    store.setDeformationScaleMode('auto')
    assert.equal(emitted, 0, '同一值不 emit')

    store.setDeformationScaleMode('custom')
    assert.equal(store.deformationScaleMode, 'custom')
    assert.equal(emitted, 1)
  } finally {
    off()
  }
})

/* ─────────────────────── 持久化 ─────────────────────── */

test('持久化：deformationScaleMode 与 scale 一起往返（localStorage 替身）', () => {
  const storage = memoryStorage()
  const persistence = createDisplayPersistence(storage)
  assert.equal(
    persistence.save({
      ...DEFAULT_DISPLAY_SETTINGS,
      deformationScaleMode: 'custom',
      scale: 37.23456,
    }),
    true,
  )
  const loaded = persistence.load()
  assert.equal(loaded.deformationScaleMode, 'custom')
  assert.equal(loaded.scale, 37.23456)
  // 其它偏好照旧往返，不因为新增两个字段丢失。
  assert.equal(loaded.displayMode, 'wire')
})

test('持久化：旧 localStorage 缺 mode/scale → 默认 auto / 1（不因旧值弄坏界面）', () => {
  const legacy = createDisplayPersistence(memoryStorage('{"displayMode":"solid"}'))
  const loaded = legacy.load()
  assert.equal(loaded.deformationScaleMode, 'auto')
  assert.equal(loaded.scale, 1)
  assert.equal(loaded.displayMode, 'solid', '旧字段仍生效')

  const bad = createDisplayPersistence(
    memoryStorage('{"deformationScaleMode":"huge","scale":-3}'),
  ).load()
  assert.equal(bad.deformationScaleMode, 'auto')
  assert.equal(bad.scale, 1)
})

/* ─────────────────────── 显示 / 输入校验 ─────────────────────── */

test('formatDeformationScale：4 位有效数字、去尾零、坏值写 —', () => {
  assert.equal(formatDeformationScale(1), '1')
  assert.equal(formatDeformationScale(50), '50')
  assert.equal(formatDeformationScale(37.23456), '37.23')
  assert.equal(formatDeformationScale(1000), '1000')
  assert.equal(formatDeformationScale(0.123456), '0.1235')
  assert.equal(formatDeformationScale(Number.NaN), '—')
  assert.equal(formatDeformationScale(0), '—')
})

test('parseDeformationScaleInput：只接受大于 0 的有限数，保留 4 位有效数字', () => {
  assert.equal(parseDeformationScaleInput('1'), 1)
  assert.equal(parseDeformationScaleInput(' 50 '), 50)
  assert.equal(parseDeformationScaleInput('37.23456'), 37.23)
  for (const bad of [
    '',
    '   ',
    '0',
    '-2',
    'abc',
    'NaN',
    'Infinity',
    '1m',
    null,
    undefined,
    {},
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]) {
    assert.equal(parseDeformationScaleInput(bad), null, `应拒绝 ${String(bad)}`)
  }
})

test('模式白名单：只有 auto / custom（没有单独的"1×"模式）', () => {
  assert.deepEqual([...DEFORMATION_SCALE_MODES], ['auto', 'custom'])
  assert.equal(isDeformationScaleMode('auto'), true)
  assert.equal(isDeformationScaleMode('custom'), true)
  assert.equal(isDeformationScaleMode('real'), false)
  assert.equal(isDeformationScaleMode('1x'), false)
  assert.equal(isDeformationScaleMode(undefined), false)
})

test('对话框：宿主没有 openDialog 时返回 null，不抛异常', () => {
  assert.equal(openDeformationScaleDialog({ api: {}, value: 1, onConfirm: () => {} }), null)
  assert.equal(openDeformationScaleDialog({ api: null, value: 1, onConfirm: () => {} }), null)
})
