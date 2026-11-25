/**
 * 支座局部坐标轴（ADR-0027）：属性面板编辑器与纯几何。
 *
 * 只钉**决策点**：
 *  - 由局部 X 方向生成右手单位正交基（z 尽量贴近全局 +Z，禁止左手）；
 *  - α 快捷输入与方向输入互相同步、往返一致；
 *  - 应用 / 清除都走 `/api/struct/restraints` 的 patch（只带 axes，不碰 preset 等）；
 *  - 零向量 / 非有限 / 锁定态**不发写请求**；与当前值相同也不写。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SUPPORT_PRESET_FIXED } from '@zhuoju36/bio-struct-analysis'

import { t } from '../i18n.js'
import {
  GLOBAL_AXES,
  SUPPORT_EDIT_ENDPOINT,
  SUPPORT_PRESET_MASKS,
  buildProperties,
  formatSupportAxesRows,
  formatSupportDofs,
  isValidSupportAxes,
  renderProperties,
  supportAxesAlphaDegrees,
  supportAxesAlphaText,
  supportAxesClose,
  supportAxesDirectionTexts,
  supportAxesFromAlpha,
  supportAxesFromDirection,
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

function supportDocument(support) {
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
    const axes = supportAxesFromDirection(direction)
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
  const axes = supportAxesFromDirection([1, 0, 0])
  assert.deepEqual(axes, { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] })
  const rotated = supportAxesFromDirection([0, 1, 0])
  assert.ok(rotated)
  if (rotated === undefined) return
  close(rotated.x[0], 0)
  close(rotated.x[1], 1)
  close(rotated.y[0], -1)
  close(rotated.y[1], 0)
  assert.deepEqual(rotated.z.map((value) => Math.abs(value)), [0, 0, 1])
})

test('方向 → 轴基：竖直输入退化到 y = 全局 +X，仍是右手基', () => {
  const up = supportAxesFromDirection([0, 0, 1])
  assert.ok(up)
  if (up === undefined) return
  assert.deepEqual(up.y, [1, 0, 0])
  assert.deepEqual(up.z, [0, 1, 0])

  const down = supportAxesFromDirection([0, 0, -2])
  assert.ok(down)
  if (down === undefined) return
  assert.deepEqual(down.y, [1, 0, 0])
  assert.deepEqual(down.z, [0, -1, 0])
  close(dot(down.x, cross(down.y, down.z)), 1, 1e-12)
})

test('方向 → 轴基：零向量 / 非有限 / 缺分量返回 undefined，不生成 NaN 基', () => {
  assert.equal(supportAxesFromDirection([0, 0, 0]), undefined)
  assert.equal(supportAxesFromDirection([Number.NaN, 0, 1]), undefined)
  assert.equal(supportAxesFromDirection([0, 0]), undefined)
  assert.equal(supportAxesFromDirection(null), undefined)
})

test('α ↔ 方向：45° 生成 (cos,sin,0)，方位角往返一致', () => {
  const axes = supportAxesFromAlpha(45)
  assert.ok(axes)
  if (axes === undefined) return
  close(axes.x[0], Math.SQRT1_2, 1e-15)
  close(axes.x[1], Math.SQRT1_2, 1e-15)
  close(axes.x[2], 0)
  close(axes.y[0], -Math.SQRT1_2, 1e-15)
  close(axes.y[1], Math.SQRT1_2, 1e-15)
  close(axes.z[2], 1, 1e-15)
  close(supportAxesAlphaDegrees(axes), 45, 1e-12)
  close(supportAxesAlphaDegrees(supportAxesFromAlpha(390)), 30, 1e-12)

  // 无定义：竖直局部 X 轴没有"绕 Z 方位角"，不能冒充 0°。
  const vertical = supportAxesFromDirection([0, 0, 1])
  assert.equal(supportAxesAlphaDegrees(vertical), undefined)
  assert.equal(supportAxesAlphaText(vertical), '')
  assert.equal(supportAxesFromAlpha(Number.NaN), undefined)
})

test('isValidSupportAxes：非单位 / 非正交 / 左手 / 缺行都是非法', () => {
  assert.equal(isValidSupportAxes(AXES_45), true)
  assert.equal(isValidSupportAxes(GLOBAL_AXES), true)
  assert.equal(
    isValidSupportAxes({ x: [2, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }),
    false,
  )
  assert.equal(
    isValidSupportAxes({
      x: [Math.SQRT1_2, Math.SQRT1_2, 0],
      y: [Math.SQRT1_2, Math.SQRT1_2, 0],
      z: [0, 0, 1],
    }),
    false,
  )
  assert.equal(isValidSupportAxes({ x: [1, 0, 0], y: [0, 0, 1], z: [0, 1, 0] }), false)
  assert.equal(isValidSupportAxes({ x: [1, 0, 0], y: [0, 1] }), false)
  assert.equal(isValidSupportAxes(null), false)
})

test('只读三行：4 位小数、负零归一；坏轴不生成"看起来正常"的数字', () => {
  const rows = formatSupportAxesRows(AXES_45)
  assert.deepEqual(rows, [
    'x  [0.7071, 0.7071, 0.0000]',
    'y  [-0.7071, 0.7071, 0.0000]',
    'z  [0.0000, 0.0000, 1.0000]',
  ])
  // -1e-17 不许显示成 -0.0000。
  assert.equal(
    formatSupportAxesRows({ x: [1, 0, -1e-17], y: [0, 1, 0], z: [0, 0, 1] })?.[0],
    'x  [1.0000, 0.0000, 0.0000]',
  )
  assert.equal(formatSupportAxesRows({ x: [1, 0] }), undefined)
})

test('方向输入框初值 / 轴基相等判定（用于"没有改动"不写文档）', () => {
  assert.deepEqual(supportAxesDirectionTexts(AXES_45), [
    '0.707107',
    '0.707107',
    '0',
  ])
  assert.deepEqual(supportAxesDirectionTexts(undefined), ['1', '0', '0'])
  assert.equal(supportAxesClose(AXES_45, AXES_45), true)
  assert.equal(supportAxesClose(AXES_45, supportAxesFromAlpha(30)), false)
  assert.equal(supportAxesClose(GLOBAL_AXES, { x: [1, 0, 0], y: [0, 1] }), false)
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

test('属性：选中支座显示锚点 / 预设 / 固定自由度 / 弹簧 / 沉降', () => {
  const properties = buildProperties({
    document: supportDocument({
      ...FIXED_SUPPORT,
      preset: 'spring',
      springs: [1e7, 0, 0, 0, 0, 0],
      settlement: [0.001, 0, 0, 0, 0, 0],
    }),
    selection: { kind: 'support', id: 8 },
  })
  assert.equal(properties.empty, false)
  assert.match(properties.title, /支座 #8/)
  const valueOf = (label) => properties.rows.find((row) => row.label === label)?.value
  assert.equal(valueOf(t('workbench.properties.support.target')), '构件 #1 i 端')
  assert.equal(valueOf(t('workbench.properties.support.preset')), t('workbench.support.spring'))
  // 弹簧预设不固定任何自由度。
  assert.equal(valueOf(t('workbench.properties.support.dofs')), t('workbench.properties.support.no-dofs'))
  assert.equal(valueOf(t('workbench.properties.support.springs')), '10000000 / 0 / 0 / 0 / 0 / 0')
  assert.equal(valueOf(t('workbench.properties.support.settlement')), '0.001 / 0 / 0 / 0 / 0 / 0')
})

test('属性：跟随全局 / 自定义轴的当前状态文案与三行回显', () => {
  const global = buildProperties({
    document: supportDocument(FIXED_SUPPORT),
    selection: { kind: 'support', id: 8 },
  })
  assert.equal(global.axesEdit.hasAxes, false)
  assert.equal(global.axesEdit.currentLabel, t('workbench.properties.axes.global'))
  assert.deepEqual(global.axesEdit.currentRows, [])

  const custom = buildProperties({
    document: supportDocument({ ...FIXED_SUPPORT, axes: AXES_45 }),
    selection: { kind: 'support', id: 8 },
  })
  assert.equal(custom.axesEdit.hasAxes, true)
  assert.equal(custom.axesEdit.currentLabel, t('workbench.properties.axes.custom'))
  assert.deepEqual(custom.axesEdit.currentRows, formatSupportAxesRows(AXES_45))
  assert.deepEqual(custom.axesEdit.directionTexts, ['0.707107', '0.707107', '0'])
  assert.equal(custom.axesEdit.alphaText, '45')
})

test('属性：支座已删除时明确说"不在当前文档中"', () => {
  const properties = buildProperties({
    document: supportDocument(FIXED_SUPPORT),
    selection: { kind: 'support', id: 99 },
  })
  assert.match(properties.message, /不在当前文档中/)
})

/* ─────────────────────────── 编辑器交互 ─────────────────────────── */

/** 挂载属性面板，返回 DOM 替身与按 dataset.field / data-role 找元素的助手。 */
function mountProperties(view) {
  const document = createStubDocument()
  const root = renderDom(renderProperties(view), document)
  const byField = (field) =>
    collectElements(root, (element) => element.dataset.field === field)[0]
  const byRole = (role) =>
    collectElements(root, (element) => element.dataset.role === role)[0]
  const byAction = (action) =>
    collectElements(root, (element) => element.dataset.action === action)[0]
  return { root, byField, byRole, byAction }
}

/** 造一个只接受一次写请求的 fetch 替身。 */
function createFetchStub(responseBody = { ok: true }) {
  const requests = []
  const fetch = async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) })
    return {
      ok: true,
      status: 200,
      json: async () => responseBody,
    }
  }
  return { fetch, requests }
}

function editableView(document, extra = {}) {
  const refreshes = []
  const view = {
    document,
    selection: { kind: 'support', id: 8 },
    refresh: () => refreshes.push('refresh'),
    refreshes,
    ...extra,
  }
  return view
}

function typeInto(element, text) {
  element.value = text
  element.dispatch('input')
}

test('编辑器：改 α 同步方向输入与三行预览', () => {
  const view = editableView(supportDocument(FIXED_SUPPORT))
  const { byField, byRole } = mountProperties(view)
  const alpha = byField('support-axes-alpha')
  assert.ok(alpha, '应有 α 输入框')
  typeInto(alpha, '45')
  assert.equal(byField('support-axes-x').value, '0.707107')
  assert.equal(byField('support-axes-y').value, '0.707107')
  assert.equal(byField('support-axes-z').value, '0')
  assert.match(byRole('axes-preview-x').textContent, /0\.7071/)
  assert.match(byRole('axes-preview-y').textContent, /-0\.7071/)
  assert.match(byRole('axes-preview-z').textContent, /1\.0000/)
})

test('编辑器：改方向同步 α（含 90° / 竖直输入清空 α）', () => {
  const view = editableView(supportDocument(FIXED_SUPPORT))
  const { byField } = mountProperties(view)
  typeInto(byField('support-axes-x'), '0')
  typeInto(byField('support-axes-y'), '1')
  typeInto(byField('support-axes-z'), '0')
  assert.equal(byField('support-axes-alpha').value, '90')

  typeInto(byField('support-axes-x'), '0')
  typeInto(byField('support-axes-y'), '0')
  typeInto(byField('support-axes-z'), '1')
  assert.equal(byField('support-axes-alpha').value, '')
})

test('编辑器：应用只发 patch {axes}，不夹带 preset / fixed', async () => {
  const { fetch, requests } = createFetchStub()
  const view = editableView(supportDocument(FIXED_SUPPORT), { api: { fetch } })
  const { byField, byAction, byRole } = mountProperties(view)
  typeInto(byField('support-axes-alpha'), '45')
  byAction('apply-support-axes').dispatch('click')
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, SUPPORT_EDIT_ENDPOINT)
  assert.deepEqual(requests[0].body.action, 'update')
  assert.equal(requests[0].body.id, 8)
  assert.deepEqual(Object.keys(requests[0].body.patch), ['axes'])
  const axes = requests[0].body.patch.axes
  close(axes.x[0], Math.SQRT1_2)
  close(axes.x[1], Math.SQRT1_2)
  close(axes.y[0], -Math.SQRT1_2)
  close(axes.y[1], Math.SQRT1_2)
  close(axes.z[2], 1)
  assert.match(byRole('axes-status').textContent, /已保存局部轴/)
  // 成功后按现有方式刷新文档 / 派生（与 β/偏心保存同一条路径）。
  assert.deepEqual(view.refreshes, ['refresh'])
})

test('编辑器：清除发 patch {axes:null}', async () => {
  const { fetch, requests } = createFetchStub()
  const view = editableView(supportDocument({ ...FIXED_SUPPORT, axes: AXES_45 }), {
    api: { fetch },
  })
  const { byAction } = mountProperties(view)
  byAction('clear-support-axes').dispatch('click')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests.length, 1)
  assert.deepEqual(requests[0].body, { action: 'update', id: 8, patch: { axes: null } })
})

test('编辑器：零向量 / 非有限 / 空值不提交，给出可读原因', async () => {
  const { fetch, requests } = createFetchStub()
  const view = editableView(supportDocument(FIXED_SUPPORT), { api: { fetch } })
  const { byField, byAction, byRole } = mountProperties(view)
  for (const element of [
    byField('support-axes-x'),
    byField('support-axes-y'),
    byField('support-axes-z'),
  ]) {
    typeInto(element, '0')
  }
  assert.match(byRole('axes-status').textContent, /零向量/)
  byAction('apply-support-axes').dispatch('click')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests.length, 0, '零向量不得发写请求')

  typeInto(byField('support-axes-x'), 'abc')
  typeInto(byField('support-axes-y'), '1')
  typeInto(byField('support-axes-z'), '0')
  assert.match(byRole('axes-status').textContent, /有限数值/)
  byAction('apply-support-axes').dispatch('click')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests.length, 0, '非有限输入不得发写请求')
})

test('编辑器：锁定态应用 / 清除都提示且零写请求', async () => {
  const { fetch, requests } = createFetchStub()
  const view = editableView(supportDocument({ ...FIXED_SUPPORT, axes: AXES_45 }), {
    api: { fetch },
    locked: true,
  })
  const { byField, byAction, byRole } = mountProperties(view)
  typeInto(byField('support-axes-alpha'), '30')
  byAction('apply-support-axes').dispatch('click')
  byAction('clear-support-axes').dispatch('click')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests.length, 0, '锁定期间不得发出任何写请求')
  assert.match(byRole('axes-status').textContent, /模型已锁定/)
})

test('编辑器：与当前值相同（跟随全局 + 默认输入）不写文档', async () => {
  const { fetch, requests } = createFetchStub()
  const view = editableView(supportDocument(FIXED_SUPPORT), { api: { fetch } })
  const { byAction, byRole } = mountProperties(view)
  byAction('apply-support-axes').dispatch('click')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests.length, 0)
  assert.match(byRole('axes-status').textContent, /相同/)
})

test('编辑器：挂载后区里写出"只支持线性静力"的提示', () => {
  const view = editableView(supportDocument(FIXED_SUPPORT))
  const { byField, byRole, root } = mountProperties(view)
  // 输入框初值 = 文档当前轴（无轴时全局基），不是空框：否则"应用"会先判非法。
  assert.equal(byField('support-axes-x').value, '1')
  assert.equal(byField('support-axes-y').value, '0')
  assert.equal(byField('support-axes-z').value, '0')
  assert.equal(byField('support-axes-alpha').value, '0')
  assert.match(byRole('axes-linear-only').textContent, /线性静力/)
  assert.match(vnodeText(renderProperties(view)), /局部坐标轴/)
  // 当前状态必须可见：跟随全局。
  assert.match(byRole('axes-current-label').textContent, /跟随全局/)
  assert.ok(root.childNodes.length > 0)
})
