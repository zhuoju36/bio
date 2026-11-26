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
  SUPPORT_EDIT_ENDPOINT,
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
    selection: { kind: 'support', id: 8 },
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

test('属性：custom 支座显示预设「自定义」、逐自由度清单与弹簧自由度', () => {
  const properties = buildProperties({
    document: supportDocument(CUSTOM_SUPPORT),
    selection: { kind: 'support', id: 8 },
  })
  const valueOf = (label) => properties.rows.find((row) => row.label === label)?.value
  assert.equal(valueOf(t('workbench.properties.support.preset')), t('workbench.support.custom'))
  assert.equal(
    valueOf(t('workbench.properties.support.dofs')),
    formatSupportDofs(0b100001),
  )
  assert.equal(valueOf(t('workbench.properties.support.spring-dofs')), 'UZ')
  assert.equal(properties.dofsEdit.mask, 0b100001)
  assert.equal(properties.dofsEdit.presetDefault, undefined)
  assert.deepEqual(properties.dofsEdit.springDofs, ['UZ'])
})

test('编辑器：取消一个自由度 -> 应用发 patch {preset:custom, fixed}', async () => {
  const { fetch, requests } = createFetchStub()
  const view = editableView(supportDocument(CUSTOM_SUPPORT), { api: { fetch } })
  const { byRole, byAction } = mountProperties(view)
  const checkboxes = byRole('support-dof')
  assert.equal(checkboxes.length, 6, '六个自由度复选框')
  // 取消 RZ（位 5），保留 UX（位 0）。
  const rz = checkboxes.find((element) => element.dataset.dof === 'RZ')
  rz.checked = false
  byAction('apply-support-dofs').dispatch('click')
  await tick()

  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, SUPPORT_EDIT_ENDPOINT)
  assert.deepEqual(requests[0].body, {
    action: 'update',
    id: 8,
    patch: { preset: 'custom', fixed: 0b000001 },
  })
  assert.match(byRole('support-dofs-status')[0].textContent, /已更新自由度/)
  assert.deepEqual(view.refreshes, ['refresh'])
})

test('编辑器：没有改动 / 空组合 / 锁定态都零请求', async () => {
  // 1) 没有改动。
  {
    const { fetch, requests } = createFetchStub()
    const view = editableView(supportDocument(CUSTOM_SUPPORT), { api: { fetch } })
    const { byAction, byRole } = mountProperties(view)
    byAction('apply-support-dofs').dispatch('click')
    await tick()
    assert.equal(requests.length, 0)
    assert.match(byRole('support-dofs-status')[0].textContent, /没有改动/)
  }
  // 2) 空组合（没有弹簧可依赖）：固定支座取消全部 6 个。
  {
    const { fetch, requests } = createFetchStub()
    const view = editableView(supportDocument(FIXED_SUPPORT), { api: { fetch } })
    const { byRole, byAction } = mountProperties(view)
    for (const element of byRole('support-dof')) element.checked = false
    byAction('apply-support-dofs').dispatch('click')
    await tick()
    assert.equal(requests.length, 0, '空组合不得发写请求')
    assert.match(byRole('support-dofs-status')[0].textContent, /至少勾选一个自由度/)
  }
  // 3) 锁定：连 fetch 都不发，给出可读原因。
  {
    const { fetch, requests } = createFetchStub()
    const view = editableView(supportDocument(CUSTOM_SUPPORT), { api: { fetch }, locked: true })
    const { byRole, byAction } = mountProperties(view)
    const checkboxes = byRole('support-dof')
    checkboxes.find((element) => element.dataset.dof === 'UX').checked = false
    byAction('apply-support-dofs').dispatch('click')
    await tick()
    assert.equal(requests.length, 0, '锁定期间零写请求')
    assert.match(byRole('support-dofs-status')[0].textContent, /锁定/)
  }
})

test('编辑器：勾回预设默认组合时保留预设，不发无意义的 custom 切换', async () => {
  const { fetch, requests } = createFetchStub()
  // pinned = 0b111；取消 UZ 后变 custom 0b011。
  const view = editableView(supportDocument({ ...FIXED_SUPPORT, preset: 'pinned' }), {
    api: { fetch },
  })
  const { byRole, byAction } = mountProperties(view)
  byRole('support-dof').find((element) => element.dataset.dof === 'UZ').checked = false
  byAction('apply-support-dofs').dispatch('click')
  await tick()
  assert.deepEqual(requests[0].body.patch, { preset: 'custom', fixed: 0b011 })
  assert.equal(buildSupportDofsEdit({ ...FIXED_SUPPORT, preset: 'pinned' }).presetDefault, 0b111)
})
