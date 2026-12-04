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
import {
  jointSpringSupportOf,
  jointSpringValuesOf,
  parseJointSpringInputs,
  supportConstraintPatch,
  supportSpringConflictDofs,
  supportWithConstraint,
} from '../assign-dialogs.js'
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

test('指定对话框的约束 patch：预设回显与 custom 切换同一口径', () => {
  assert.deepEqual(
    supportConstraintPatch({ mask: 0b111111, presetDefault: 0b111111 }).patch,
    { fixed: 0b111111 },
  )
  assert.deepEqual(supportConstraintPatch({ mask: 0b111 }).patch, { preset: 'pinned' })
  assert.deepEqual(supportConstraintPatch({ mask: 0b100 }).patch, { preset: 'roller' })
  assert.deepEqual(supportConstraintPatch({ mask: 0b011 }).patch, { preset: 'custom', fixed: 0b011 })
  assert.equal(supportConstraintPatch({ mask: 0 }).ok, false, '空组合必须拒绝')
})

/* ─────────────────── 支座 / 节点弹簧：共享冲突判据 ─────────────────── */

test('冲突判据：固定掩码 ∩ 弹簧自由度，两个对话框共用同一份', () => {
  assert.deepEqual(
    supportSpringConflictDofs({ mask: 0b110, springDofs: ['UY', 'RX'] }),
    ['UY'],
    '只报真正冲突的自由度',
  )
  assert.deepEqual(
    supportSpringConflictDofs({ mask: 0b110, springDofs: ['RX', 'RY'] }),
    [],
    '不冲突时为空',
  )
  assert.deepEqual(supportSpringConflictDofs({ mask: 0, springDofs: ['UX'] }), [])
  // 「支座」对话框：固定会撞上已有弹簧 → 拒绝，并指向「节点弹簧」。
  const conflict = supportConstraintPatch({ mask: 0b110, springDofs: ['UY'] })
  assert.equal(conflict.ok, false)
  assert.match(conflict.message, /节点弹簧/)
  assert.match(conflict.message, /UY/)
})

test('支座对话框写值：只换预设 / 掩码，弹簧与沉降原样保留', () => {
  const current = {
    preset: 'custom',
    fixed: 0,
    springs: [0, 0, 0, 5e4, 0, 0],
    settlement: [0.001, 0, 0, 0, 0, 0],
  }
  assert.deepEqual(supportWithConstraint(current, { preset: 'pinned' }), {
    preset: 'pinned',
    springs: [0, 0, 0, 5e4, 0, 0],
    settlement: [0.001, 0, 0, 0, 0, 0],
  })
  assert.deepEqual(supportWithConstraint(current, { preset: 'custom', fixed: 0b100 }), {
    preset: 'custom',
    fixed: 0b100,
    springs: [0, 0, 0, 5e4, 0, 0],
    settlement: [0.001, 0, 0, 0, 0, 0],
  })
  assert.equal(supportWithConstraint(current, null), null, '清除 = null，不合并别的字段')
})

test('节点弹簧：读值 / 解析 / 写值（无支座创建、有支座只改 springs、清空移除）', () => {
  assert.deepEqual(jointSpringValuesOf(CUSTOM_SUPPORT).values, [
    '0',
    '0',
    '1000000',
    '0',
    '0',
    '0',
  ])
  assert.equal(jointSpringValuesOf(CUSTOM_SUPPORT).hasSprings, true)
  assert.deepEqual(jointSpringValuesOf(FIXED_SUPPORT), {
    values: ['0', '0', '0', '0', '0', '0'],
    hasSprings: false,
  })

  assert.deepEqual(parseJointSpringInputs(['1000', '', '0', '0', '0', '0']), [
    1000, 0, 0, 0, 0, 0,
  ])
  assert.equal(parseJointSpringInputs(['-1', '0', '0', '0', '0', '0']), undefined)
  assert.equal(parseJointSpringInputs(['abc', '0', '0', '0', '0', '0']), undefined)
  assert.equal(parseJointSpringInputs(['0', '0', '0']), undefined, '必须 6 个分量')

  const springs = [1000, 0, 0, 0, 0, 0]
  // 无支座 + 有刚度 → custom + fixed 0（custom 没有默认掩码，必须显式写 0）。
  assert.deepEqual(jointSpringSupportOf(undefined, springs), {
    support: { preset: 'custom', fixed: 0, springs },
  })
  // 已有支座 → 只替换 springs，不动预设。
  assert.deepEqual(jointSpringSupportOf({ preset: 'pinned', springs: [0, 0, 0, 1, 0, 0] }, springs), {
    support: { preset: 'pinned', springs },
  })
  // 清空：custom + fixed 0 + 无沉降 = 只靠弹簧的支座 → 移除整个 support。
  assert.deepEqual(
    jointSpringSupportOf({ preset: 'custom', fixed: 0, springs }, undefined),
    { support: null },
  )
  assert.deepEqual(
    jointSpringSupportOf({ preset: 'spring', springs }, undefined),
    { support: null },
    '弹性预设同样只靠弹簧：清空后不能留下空支座',
  )
  // 清空但仍有固定自由度 / 沉降 / 非弹簧预设 → 只删 springs。
  assert.deepEqual(
    jointSpringSupportOf({ preset: 'custom', fixed: 0b100, springs }, undefined),
    { support: { preset: 'custom', fixed: 0b100 } },
  )
  assert.deepEqual(
    jointSpringSupportOf(
      { preset: 'custom', fixed: 0, springs, settlement: [0.001, 0, 0, 0, 0, 0] },
      undefined,
    ),
    { support: { preset: 'custom', fixed: 0, settlement: [0.001, 0, 0, 0, 0, 0] } },
    '沉降还约束着这个结点：不能顺手删掉',
  )
  assert.deepEqual(
    jointSpringSupportOf({ preset: 'pinned', springs }, undefined),
    { support: { preset: 'pinned' } },
  )
  // 无支座 + 全 0 = 无变化。
  assert.deepEqual(jointSpringSupportOf(undefined, [0, 0, 0, 0, 0, 0]), {
    support: undefined,
  })
})
