/**
 * 结点局部坐标系（ADR-0057）：属性面板回显与纯几何。
 *
 * 只钉**决策点**：
 *  - 由局部 X 方向生成右手单位正交基（z 尽量贴近全局 +Z，禁止左手）；
 *  - α 快捷输入与方向输入互相同步、往返一致；
 *  - 保存走 `PATCH /api/struct/joints/:id` 的 `{ csys }`（不再有支座实体端点）；
 *  - 零向量 / 非有限 / 锁定态**不发写请求**。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SUPPORT_PRESET_FIXED } from '@building-in-one/bio-struct-analysis'

import { t } from '../i18n.js'
import {
  GLOBAL_AXES,
  JOINT_BATCH_UPDATE_ENDPOINT,
  JOINT_EDIT_ENDPOINT,
  SUPPORT_PRESET_MASKS,
  buildProperties,
  buildJointCsys,
  formatLocalAxesRows,
  formatSupportDofs,
  isValidLocalAxes,
  renderProperties,
  localAxesAlphaDegrees,
  localAxesAlphaText,
  localAxesClose,
  localAxesDirectionTexts,
  localAxesFromAlpha,
  localAxesFromDirection,
} from '../properties.js'
import { renderDom } from '../vdom.js'
import { collectElements, createStubDocument, vnodeText } from './dom-stub.js'
import { sampleDocument } from './fixtures.js'

const close = (actual, expected, tolerance = 1e-12) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/** 绕全局 Z 转 45° 的右手单位正交基。 */
const AXES_45 = {
  x: [Math.SQRT1_2, Math.SQRT1_2, 0],
  y: [-Math.SQRT1_2, Math.SQRT1_2, 0],
  z: [0, 0, 1],
}

/**
 * 带结点属性的文档：v6 夹具里 member 1 的 i 端是 joint #1。
 * `supports` 是 v6 形状输入，夹具会把它折叠成 `joints[].support`（axes → csys）。
 */
function jointDocument(support) {
  return sampleDocument({ supports: [support] })
}

const FIXED_SUPPORT = {
  id: 8,
  target: { kind: 'member-end', member: 1, end: 'i' },
  preset: 'fixed',
}

/* ─────────────────────────── 纯几何 ─────────────────────────── */

test('方向 → 轴基：单位 + 两两正交 + 右手（det = +1），z 贴合全局 +Z', () => {
  for (const direction of [
    [1, 0, 0],
    [0, 1, 0],
    [3, 4, 0],
    [1, 2, 3],
    [-0.3, 0.7, 0.2],
  ]) {
    const axes = localAxesFromDirection(direction)
    assert.ok(axes, `方向 ${direction.join(',')} 应生成轴基`)
    if (axes === undefined) continue
    const rows = [axes.x, axes.y, axes.z]
    for (const row of rows) close(Math.hypot(...row), 1)
    assert.ok(Math.abs(dot(rows[0], rows[1])) < 1e-12)
    assert.ok(Math.abs(dot(rows[1], rows[2])) < 1e-12)
    assert.ok(Math.abs(dot(rows[2], rows[0])) < 1e-12)
    close(dot(rows[0], cross(rows[1], rows[2])), 1, 1e-9)
    // 非竖直方向：z 的全局 Z 分量必须为正（"尽量贴近 +Z"的策略方向）。
    if (Math.hypot(rows[0][0], rows[0][1]) > 1e-9) {
      assert.ok(rows[2][2] > 0, `方向 ${direction.join(',')} 的 z 应朝上，实际 ${rows[2][2]}`)
    }
  }
})

test('方向 → 轴基：水平 x 时 z 就是全局 +Z（与 frameAxes 约定一致）', () => {
  const axes = localAxesFromDirection([1, 0, 0])
  assert.deepEqual(axes, { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] })
  const rotated = localAxesFromDirection([0, 1, 0])
  assert.ok(rotated)
  if (rotated === undefined) return
  close(rotated.x[0], 0)
  close(rotated.x[1], 1)
  close(rotated.y[0], -1)
  close(rotated.y[1], 0)
  assert.deepEqual(rotated.z.map((value) => Math.abs(value)), [0, 0, 1])
})

test('方向 → 轴基：竖直输入退化到 y = 全局 +X，仍是右手基', () => {
  const up = localAxesFromDirection([0, 0, 1])
  assert.ok(up)
  if (up === undefined) return
  assert.deepEqual(up.y, [1, 0, 0])
  assert.deepEqual(up.z, [0, 1, 0])

  const down = localAxesFromDirection([0, 0, -2])
  assert.ok(down)
  if (down === undefined) return
  assert.deepEqual(down.y, [1, 0, 0])
  assert.deepEqual(down.z, [0, -1, 0])
  close(dot(down.x, cross(down.y, down.z)), 1, 1e-12)
})

test('方向 → 轴基：零向量 / 非有限 / 缺分量返回 undefined，不生成 NaN 基', () => {
  assert.equal(localAxesFromDirection([0, 0, 0]), undefined)
  assert.equal(localAxesFromDirection([Number.NaN, 0, 1]), undefined)
  assert.equal(localAxesFromDirection([0, 0]), undefined)
  assert.equal(localAxesFromDirection(null), undefined)
})

test('α ↔ 方向：45° 生成 (cos,sin,0)，方位角往返一致', () => {
  const axes = localAxesFromAlpha(45)
  assert.ok(axes)
  if (axes === undefined) return
  close(axes.x[0], Math.SQRT1_2, 1e-15)
  close(axes.x[1], Math.SQRT1_2, 1e-15)
  close(axes.x[2], 0)
  close(axes.y[0], -Math.SQRT1_2, 1e-15)
  close(axes.y[1], Math.SQRT1_2, 1e-15)
  close(axes.z[2], 1, 1e-15)
  close(localAxesAlphaDegrees(axes), 45, 1e-12)
  close(localAxesAlphaDegrees(localAxesFromAlpha(390)), 30, 1e-12)

  // 无定义：竖直局部 X 轴没有"绕 Z 方位角"，不能冒充 0°。
  const vertical = localAxesFromDirection([0, 0, 1])
  assert.equal(localAxesAlphaDegrees(vertical), undefined)
  assert.equal(localAxesAlphaText(vertical), '')
  assert.equal(localAxesFromAlpha(Number.NaN), undefined)
})

test('isValidLocalAxes：非单位 / 非正交 / 左手 / 缺行都是非法', () => {
  assert.equal(isValidLocalAxes(AXES_45), true)
  assert.equal(isValidLocalAxes(GLOBAL_AXES), true)
  assert.equal(
    isValidLocalAxes({ x: [2, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }),
    false,
  )
  assert.equal(
    isValidLocalAxes({
      x: [Math.SQRT1_2, Math.SQRT1_2, 0],
      y: [Math.SQRT1_2, Math.SQRT1_2, 0],
      z: [0, 0, 1],
    }),
    false,
  )
  assert.equal(isValidLocalAxes({ x: [1, 0, 0], y: [0, 0, 1], z: [0, 1, 0] }), false)
  assert.equal(isValidLocalAxes({ x: [1, 0, 0], y: [0, 1] }), false)
  assert.equal(isValidLocalAxes(null), false)
})

test('只读三行：4 位小数、负零归一；坏轴不生成"看起来正常"的数字', () => {
  const rows = formatLocalAxesRows(AXES_45)
  assert.deepEqual(rows, [
    'u  [0.7071, 0.7071, 0.0000]',
    'v  [-0.7071, 0.7071, 0.0000]',
    'w  [0.0000, 0.0000, 1.0000]',
  ])
  // -1e-17 不许显示成 -0.0000。
  assert.equal(
    formatLocalAxesRows({ x: [1, 0, -1e-17], y: [0, 1, 0], z: [0, 0, 1] })?.[0],
    'u  [1.0000, 0.0000, 0.0000]',
  )
  assert.equal(formatLocalAxesRows({ x: [1, 0] }), undefined)
})

test('方向输入框初值 / 轴基相等判定（用于"没有改动"不写文档）', () => {
  assert.deepEqual(localAxesDirectionTexts(AXES_45), [
    '0.707107',
    '0.707107',
    '0',
  ])
  assert.deepEqual(localAxesDirectionTexts(undefined), ['1', '0', '0'])
  assert.equal(localAxesClose(AXES_45, AXES_45), true)
  assert.equal(localAxesClose(AXES_45, localAxesFromAlpha(30)), false)
  assert.equal(localAxesClose(GLOBAL_AXES, { x: [1, 0, 0], y: [0, 1] }), false)
})

test('固定自由度：掩码 → 分量清单；预设镜像与数据层逐值一致', () => {
  assert.equal(formatSupportDofs(0b111111), 'uX · uY · uZ · θX · θY · θZ')
  assert.equal(formatSupportDofs(0b111), 'uX · uY · uZ')
  assert.equal(formatSupportDofs(0), t('workbench.properties.support.no-dofs'))
  assert.equal(formatSupportDofs(-1), '—')
  // 浏览器插件 import 不到 TS 包，镜像必须逐值相同（漂移会让面板显示错的自由度）。
  assert.deepEqual({ ...SUPPORT_PRESET_MASKS }, { ...SUPPORT_PRESET_FIXED })
})

/* ─────────────────────────── 属性面板 ─────────────────────────── */

test('属性：结点页显示支座 / 预设 / 固定自由度 / 弹簧 / 沉降', () => {
  const properties = buildProperties({
    document: jointDocument({
      ...FIXED_SUPPORT,
      preset: 'spring',
      springs: [1e7, 0, 0, 0, 0, 0],
      settlement: [0.001, 0, 0, 0, 0, 0],
    }),
    // v6 夹具把 member 1 的 i 端落成 joint #1。
    selection: { kind: 'node', id: 1 },
  })
  assert.equal(properties.empty, false)
  assert.match(properties.title, /节点 #1/)
  const valueOf = (label) => properties.rows.find((row) => row.label === label)?.value
  assert.equal(valueOf(t('workbench.node-support')), t('workbench.support.spring'))
  // 弹簧预设不固定任何自由度。
  assert.equal(valueOf(t('workbench.properties.support.dofs')), t('workbench.properties.support.no-dofs'))
  assert.equal(valueOf(t('workbench.properties.support.springs')), '10000000 / 0 / 0 / 0 / 0 / 0')
  assert.equal(valueOf(t('workbench.properties.support.settlement')), '0.001 / 0 / 0 / 0 / 0 / 0')
})

test('属性：结点局部坐标系只读回显——跟随全局 / 自定义三行', () => {
  const global = buildProperties({
    document: jointDocument(FIXED_SUPPORT),
    selection: { kind: 'node', id: 1 },
  })
  const rowsOf = (properties) =>
    properties.rows.find((row) => row.label === t('workbench.properties.axes'))?.value
  assert.equal(rowsOf(global), t('workbench.properties.axes.none'))

  const custom = buildProperties({
    document: jointDocument({ ...FIXED_SUPPORT, axes: AXES_45 }),
    selection: { kind: 'node', id: 1 },
  })
  assert.match(rowsOf(custom) ?? '', /0\.7071/)
  assert.match(rowsOf(custom) ?? '', /1\.0000|0\.7071/)

  // 数据层（对话框复用）仍给方向 / α 的输入初值；读的是 `joint.csys`。
  const edit = buildJointCsys({ id: 1, csys: AXES_45 })
  assert.equal(edit.hasCsys, true)
  assert.deepEqual(edit.currentRows, formatLocalAxesRows(AXES_45))
  assert.deepEqual(edit.directionTexts, ['0.707107', '0.707107', '0'])
  assert.equal(edit.alphaText, '45')
  assert.equal(buildJointCsys({ id: 1 }).hasCsys, false)
})

test('属性：结点面板没有任何输入控件 / 保存按钮（编辑在「指定」页）', () => {
  for (const support of [FIXED_SUPPORT, { ...FIXED_SUPPORT, axes: AXES_45 }]) {
    const view = { document: jointDocument(support), selection: { kind: 'node', id: 1 } }
    const root = renderDom(renderProperties(view), createStubDocument())
    const controls = collectElements(root, (element) => {
      if (element.tagName === 'INPUT' || element.tagName === 'SELECT' || element.tagName === 'TEXTAREA') {
        return true
      }
      return /^save-|^apply-|^clear-/.test(element.dataset?.action ?? '')
    })
    assert.equal(controls.length, 0, '结点面板不得有写控件')
    assert.doesNotMatch(vnodeText(renderProperties(view)), /去「指定」修改/)
  }
})

test('属性：结点不存在时明确说"不在当前文档中"', () => {
  const properties = buildProperties({
    document: jointDocument(FIXED_SUPPORT),
    selection: { kind: 'node', id: 99 },
  })
  assert.match(properties.message, /不在当前文档/)
})

test('结点局部坐标系：submitJointCsys 锁定态零请求', async () => {
  const { submitJointCsys } = await import('../properties.js')
  const requests = []
  const view = {
    locked: true,
    api: {
      fetch: async (url, options) => {
        requests.push({ url, body: JSON.parse(options.body) })
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      },
    },
  }
  const result = await submitJointCsys(view, 8, AXES_45)
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'model-locked')
  assert.equal(requests.length, 0)
})

test('结点局部坐标系：保存 = PATCH /api/struct/joints/:id { csys }（含清除为 null）', async () => {
  const { submitJointCsys } = await import('../properties.js')
  const requests = []
  const view = {
    locked: false,
    api: {
      fetch: async (url, options) => {
        requests.push({ url, method: options.method, body: JSON.parse(options.body) })
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      },
    },
  }
  assert.equal((await submitJointCsys(view, 8, AXES_45)).ok, true)
  assert.equal((await submitJointCsys(view, 8, null)).ok, true)
  assert.deepEqual(requests, [
    { url: `${JOINT_EDIT_ENDPOINT}/8`, method: 'PATCH', body: { csys: AXES_45 } },
    { url: `${JOINT_EDIT_ENDPOINT}/8`, method: 'PATCH', body: { csys: null } },
  ])
})

test('结点属性批量写：submitJointBatchUpdates = 一条 POST，锁定态零请求', async () => {
  const { submitJointBatchUpdates } = await import('../properties.js')
  const requests = []
  const view = {
    locked: false,
    api: {
      fetch: async (url, options) => {
        requests.push({ url, method: options.method, body: JSON.parse(options.body) })
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      },
    },
  }
  const result = await submitJointBatchUpdates(view, [
    { id: 8, patch: { csys: AXES_45 } },
    { id: 9, patch: { support: { preset: 'pinned' } } },
  ])
  assert.equal(result.ok, true)
  assert.deepEqual(requests, [
    {
      url: JOINT_BATCH_UPDATE_ENDPOINT,
      method: 'POST',
      body: {
        updates: [
          { id: 8, patch: { csys: AXES_45 } },
          { id: 9, patch: { support: { preset: 'pinned' } } },
        ],
      },
    },
  ])

  const lockedRequests = []
  const locked = await submitJointBatchUpdates(
    {
      locked: true,
      api: {
        fetch: async (url) => {
          lockedRequests.push(url)
          return { ok: true, status: 200, json: async () => ({ ok: true }) }
        },
      },
    },
    [{ id: 8, patch: { csys: AXES_45 } }],
  )
  assert.equal(locked.ok, false)
  assert.equal(locked.error.code, 'model-locked')
  assert.equal(lockedRequests.length, 0)
})
