/**
 * 工作台属性面板：支座六自由度的显示与编辑。
 *
 * 只钉决策点：
 *  - custom 的掩码来自显式 `fixed`，旧预设仍按唯一映射解析；
 *  - 模型树 / 属性面板显示**逐自由度摘要**，不是只有预设名；
 *  - 复选框勾改后应用发 `{preset:'custom', fixed}`；没有改动 / 空组合 /
 *    锁定态**零请求**；
 *  - 成功后刷新文档并广播几何变更（3D 符号要跟着变）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildProperties,
  buildSupportDofsEdit,
  formatSupportDofs,
  renderProperties,
} from '../properties.js'
import {
  SUPPORT_PRESET_MASKS,
  supportDofSummary,
  supportDofNamesOfMask,
  supportFixedMaskOf,
  supportSpringDofNamesOf,
} from '../support-display.js'
import { t } from '../i18n.js'
import { renderDom } from '../vdom.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import { sampleDocument } from './fixtures.js'

const FIXED_SUPPORT = {
  id: 8,
  target: { kind: 'member-end', member: 1, end: 'i' },
  preset: 'fixed',
}

const CUSTOM_SUPPORT = {
  id: 8,
  target: { kind: 'member-end', member: 1, end: 'i' },
  preset: 'custom',
  fixed: 0b100001,
  springs: [0, 0, 1e6, 0, 0, 0],
}

/** v6 夹具输入：支座折叠成 joint #1 的 `support`（ADR-0057）。 */
function supportDocument(support) {
  return sampleDocument({ supports: [support] })
}

function mountProperties(view) {
  const document = createStubDocument()
  const root = renderDom(renderProperties(view), document)
  const byRole = (role) =>
    collectElements(root, (element) => element.dataset.role === role)
  const byAction = (action) =>
    collectElements(root, (element) => element.dataset.action === action)[0]
  return { root, byRole, byAction, document }
}

function createFetchStub(responseBody = { ok: true }) {
  const requests = []
  const fetch = async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) })
    return { ok: true, status: 200, json: async () => responseBody }
  }
  return { fetch, requests }
}

function editableView(document, extra = {}) {
  const refreshes = []
  return {
    document,
    selection: { kind: 'node', id: 1 },
    refresh: () => refreshes.push('refresh'),
    refreshes,
    ...extra,
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

test('掩码解析：custom 用显式 fixed，旧预设用唯一映射', () => {
  assert.equal(supportFixedMaskOf(CUSTOM_SUPPORT), 0b100001)
  assert.equal(supportFixedMaskOf(FIXED_SUPPORT), 0b111111)
  assert.equal(supportFixedMaskOf({ preset: 'pinned' }), 0b111)
  assert.equal(supportFixedMaskOf({ preset: 'roller' }), 0b100)
  assert.equal(supportFixedMaskOf({ preset: 'custom' }), 0, '缺 fixed 按 0（校验器报错）')
  assert.equal(supportFixedMaskOf({ preset: 'custom', fixed: 64 }), 0, '越界掩码不显示成别的自由度')
  assert.deepEqual(supportDofNamesOfMask(0b100001), ['UX', 'RZ'])
  assert.deepEqual(supportSpringDofNamesOf(CUSTOM_SUPPORT), ['UZ'])
  assert.deepEqual(supportSpringDofNamesOf(FIXED_SUPPORT), [])
  // 预设掩码镜像与服务端数据层逐值一致（不含 custom）。
  assert.deepEqual({ ...SUPPORT_PRESET_MASKS }, {
    fixed: 0b111111,
    pinned: 0b111,
    roller: 0b100,
    'one-way': 0b100,
    spring: 0,
  })
})

test('摘要：固定 / 弹簧自由度可读，且不含预设名之外的分量噪音', () => {
  assert.equal(
    supportDofSummary(CUSTOM_SUPPORT, t),
    `${t('workbench.tree.support-dofs', { dofs: 'UX RZ' })} · ${t(
      'workbench.tree.support-spring-dofs',
      { dofs: 'UZ' },
    )}`,
  )
  assert.match(supportDofSummary(CUSTOM_SUPPORT, t), /UX RZ/)
  assert.match(supportDofSummary(CUSTOM_SUPPORT, t), /弹簧 UZ/)
  assert.match(
    supportDofSummary(FIXED_SUPPORT, t),
    /UX UY UZ RX RY RZ/,
  )
})

test('属性：custom 支座只读显示预设「自定义」、逐自由度清单与弹簧自由度', () => {
  const properties = buildProperties({
    document: supportDocument(CUSTOM_SUPPORT),
    selection: { kind: 'node', id: 1 },
  })
  const valueOf = (label) => properties.rows.find((row) => row.label === label)?.value
  assert.equal(valueOf(t('workbench.node-support')), t('workbench.support.custom'))
  assert.equal(valueOf(t('workbench.properties.support.dofs')), formatSupportDofs(0b100001))
  assert.equal(valueOf(t('workbench.properties.support.spring-dofs')), 'UZ')
  assert.equal(properties.dofsEdit, undefined, '不再返回可编辑区块')

  const root = renderDom(
    renderProperties({ document: supportDocument(CUSTOM_SUPPORT), selection: { kind: 'node', id: 1 } }),
    createStubDocument(),
  )
  assert.equal(
    collectElements(root, (element) => element.dataset?.role === 'support-dof').length,
    0,
    '属性面板不得再有六自由度复选框',
  )
  assert.equal(
    collectElements(root, (element) => element.tagName === 'INPUT').length,
    0,
  )
})

test('数据层：buildSupportDofsEdit 仍给对话框当前掩码 / 预设 / 弹簧自由度', () => {
  const edit = buildSupportDofsEdit(CUSTOM_SUPPORT)
  assert.equal(edit.mask, 0b100001)
  assert.equal(edit.presetDefault, undefined)
  assert.deepEqual(edit.springDofs, ['UZ'])
  assert.equal(buildSupportDofsEdit({ ...FIXED_SUPPORT, preset: 'pinned' }).presetDefault, 0b111)
})

test('指定对话框的约束 patch：预设回显与 custom 切换同一口径', async () => {
  const { supportConstraintPatch } = await import('../assign-dialogs.js')
  assert.deepEqual(
    supportConstraintPatch({ mask: 0b111111, presetDefault: 0b111111 }).patch,
    { fixed: 0b111111 },
  )
  assert.deepEqual(supportConstraintPatch({ mask: 0b111 }).patch, { preset: 'pinned' })
  assert.deepEqual(supportConstraintPatch({ mask: 0b100 }).patch, { preset: 'roller' })
  assert.deepEqual(supportConstraintPatch({ mask: 0b011 }).patch, { preset: 'custom', fixed: 0b011 })
  assert.equal(supportConstraintPatch({ mask: 0 }).ok, false, '空组合必须拒绝')
})
