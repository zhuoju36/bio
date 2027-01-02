/**
 * 「指定」页对话框：一次确认的**请求参数**、批量语义与失败 / 锁定路径。
 *
 * 这些用例直接在 Node 里打开真实对话框实现（不依赖浏览器），用 fetch 替身
 * 记录请求体——锁的是"用户填的值最终写成什么"，尤其是：
 *
 *  - 多选构件走 `POST /api/struct/members/batch-update`（一条事务 = 一步撤销）；
 *  - 局部轴按**每根构件自己的局部系**换算成全局偏移（`updates` 形态）；
 *  - 截面 / 材料 / 面行为 / 细分写的是文档既有字段；
 *  - 面厚度写**截面定义**（同一截面下的面一起变）；
 *  - 支座 / 连接走各自的既有端点；
 *  - 服务端拒绝时原文显示、不关窗；锁定态零写请求。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ASSIGN_DIALOG_IDS,
  openFrameTaperAssignDialog,
  openLinkStiffnessAssignDialog,
  openMemberOrientationAssignDialog,
  openMemberReleasesAssignDialog,
  openMemberSegmentsAssignDialog,
  openJointCsysAssignDialog,
  openJointMassAssignDialog,
  openJointSpringAssignDialog,
  openJointSupportAssignDialog,
  openNodeCoordinatesAssignDialog,
  openSurfaceBehaviorAssignDialog,
  openSurfaceSectionAssignDialog,
  openSurfaceThicknessAssignDialog,
  orientationUpdates,
  parseStiffnessInputs,
  releasesOfState,
} from '../assign-dialogs.js'
import { collectElements, createStubDocument } from './dom-stub.js'
import { sampleDocument } from './fixtures.js'

/* ─────────────────────────── 夹具 ─────────────────────────── */

function createDialogHost(doc) {
  const opened = []
  function openDialog(options) {
    const root = doc.createElement('div')
    const body = doc.createElement('div')
    const footer = doc.createElement('footer')
    root.append(body, footer)
    const state = { closed: false, description: '', error: '' }
    const handle = {
      root,
      body,
      footer,
      setTitleSuffix() {},
      setDescription(text) {
        state.description = text ?? ''
      },
      setError(message) {
        state.error = message ?? ''
      },
      setBusy() {},
      focusInitial() {},
      setOnSubmit(handler) {
        state.onSubmit = handler
      },
      close() {
        if (state.closed) return
        state.closed = true
        options.onClose?.()
      },
    }
    opened.push({ options, handle, root, state, isClosed: () => state.closed })
    return handle
  }
  return { openDialog, opened, last: () => opened[opened.length - 1] }
}

function createApi(doc) {
  const host = createDialogHost(doc)
  const notices = []
  return {
    api: {
      openDialog: host.openDialog,
      notify(message) {
        notices.push(message)
      },
    },
    host,
    notices,
  }
}

/** 记录请求的 fetch 替身；`respond` 决定响应。 */
function createFetch(respond = () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })) {
  const requests = []
  const fetch = async (url, init = {}) => {
    requests.push({ url, body: JSON.parse(init.body ?? '{}') })
    return respond(url, init, requests.length)
  }
  return { fetch, requests }
}

function flush(times = 6) {
  let chain = Promise.resolve()
  for (let index = 0; index < times; index += 1) {
    chain = chain.then(() => new Promise((resolve) => setImmediate(resolve)))
  }
  return chain
}

function viewOf(document, extra = {}) {
  const { fetch } = extra.fetchBox ?? { fetch: undefined }
  return {
    document,
    selection: { kind: 'member', id: 3 },
    locked: false,
    api: { fetch },
    refresh() {},
    ...extra,
  }
}

/** 文档里加面 / 面截面。 */
function surfaceDocument(behavior = 'shell') {
  const document = sampleDocument()
  document.members = [
    ...document.members,
    {
      id: 5,
      kind: 'surface',
      name: 'S1',
      sectionId: 'sec-60',
      joints: [1, 2, 3, 4],
      ...(behavior === 'shell' ? {} : { surface: { behavior } }),
    },
  ]
  // v8：面截面是独立集合，恰好一个 rect part，thickness 与 part 几何一致。
  document.surfaceSections = [
    {
      id: 'sec-60',
      name: '面 150',
      family: 'surface',
      kind: 'uniform',
      parts: [
        { id: 'part-1', role: 'concrete', materialId: 'mat-20', shape: 'rect', width: 0.15, height: 0.15 },
      ],
      thickness: 0.15,
    },
  ]
  return document
}

/** v6 夹具输入：支座折叠成 joint #1 的结点属性（ADR-0057）。 */
function supportDocument(support = undefined) {
  return sampleDocument({
    supports: [
      support ?? { id: 8, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
    ],
  })
}

/** 带支座的结点列表（命令的目标身份是 joint）。 */
function supportedJoints(document) {
  return document.joints.filter((joint) => joint.support !== undefined)
}

function linkDocument() {
  const document = sampleDocument()
  document.links = [
    {
      id: 12,
      positions: [
        [6, 0, 4],
        [6, 0, 3.999],
      ],
      stiffness: [0, 0, 1e6, 0, 0, 0],
    },
  ]
  return document
}

function findAction(root, action) {
  return collectElements(root, (element) => element.dataset?.action === action)[0]
}

function byClass(root, className) {
  return collectElements(root, (element) =>
    String(element.className ?? '')
      .split(/\s+/)
      .includes(className),
  )[0]
}

function typeInto(element, value) {
  element.value = value
  element.dispatch?.('input')
}

function allByClass(root, className) {
  return collectElements(root, (element) =>
    String(element.className ?? '')
      .split(/\s+/)
      .includes(className),
  )
}

async function confirmDialog(host) {
  const { handle } = host.last()
  const confirm = findAction(handle.root, 'assign-confirm')
  assert.ok(confirm, '对话框必须有确认按钮')
  confirm.dispatch('click')
  await flush()
  return handle
}

/* ─────────────────────────── 端部释放 ─────────────────────────── */

test('端部释放对话框：2 根框架批量设 i 端 rw / j 端 rv → 一条批量命令', async () => {
  const document = sampleDocument()
  const members = document.members.filter((member) => member.id === 3 || member.id === 4)
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })

  const dialog = openMemberReleasesAssignDialog(api, { view, members, onChanged: () => {} })
  assert.equal(host.last().options.id, ASSIGN_DIALOG_IDS.releases)
  assert.match(host.last().handle.footer.textContent, /2 个框架/)

  const root = host.last().handle.root
  byClass(root, 'assign-release-i-rw').checked = true
  byClass(root, 'assign-release-j-rv').checked = true
  await confirmDialog(host)
  await dialog

  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/api/struct/members/batch-update')
  assert.deepEqual(requests[0].body, {
    ids: [3, 4],
    member: { releases: { i: ['rw'], j: ['rv'] } },
  })
  assert.equal(host.last().isClosed(), true, '成功后关窗')
})

test('端部释放对话框：两端同名平动构成机构 → 本地拦下，零请求、不关窗', async () => {
  const document = sampleDocument()
  const members = [document.members[2]]
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  void openMemberReleasesAssignDialog(api, { view, members })

  const root = host.last().handle.root
  byClass(root, 'assign-release-i-du').checked = true
  byClass(root, 'assign-release-j-du').checked = true
  await confirmDialog(host)

  assert.equal(requests.length, 0, '机构规则必须在本地拦下')
  assert.equal(host.last().isClosed(), false)
  assert.match(byClass(root, 'assign-dialog-error').textContent, /机构/)
})

test('端部释放：releasesOfState 空 = null（清除字段，不写空数组）', () => {
  assert.equal(releasesOfState({ i: [], j: [] }), null)
  assert.deepEqual(releasesOfState({ i: ['rv'], j: [] }), { i: ['rv'] })
})

/* ─────────────────────────── 局部轴（β + 偏心） ─────────────────────────── */

test('局部轴对话框：多根不同朝向构件 → updates 逐根换算成全局偏移', async () => {
  const document = sampleDocument()
  const members = [document.members[0], document.members[2]] // 竖向柱 + 水平梁
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openMemberOrientationAssignDialog(api, { view, members })

  const root = host.last().handle.root
  byClass(root, 'assign-orientation-beta').value = '90'
  byClass(root, 'assign-orientation-i-z').value = '-100'
  byClass(root, 'assign-orientation-i-x').value = '0'
  byClass(root, 'assign-orientation-i-y').value = '0'
  await confirmDialog(host)
  await dialog

  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/api/struct/members/batch-update')
  const updates = requests[0].body.updates
  assert.equal(Array.isArray(updates), true)
  assert.deepEqual(
    updates.map((entry) => entry.id),
    [1, 3],
  )
  for (const entry of updates) {
    assert.ok(Math.abs(entry.member.beta - Math.PI / 2) < 1e-12, 'β 是弧度')
    assert.equal(entry.member.offsets.i.length, 3)
  }
  // 同一组局部输入在不同朝向上对应不同的全局偏移（这正是不能用单补丁的原因）。
  assert.notDeepEqual(updates[0].member.offsets.i, updates[1].member.offsets.i)
})

test('局部轴：orientationUpdates 纯函数按新 β 换算，零偏心写 null', () => {
  const document = sampleDocument()
  const vertical = orientationUpdates(document, [document.members[0]], {
    betaRadians: 0,
    local: { i: [0, 0, -0.1], j: [0, 0, 0] },
  })
  assert.equal(vertical.ok, true)
  // 竖向柱：局部 e1 = +Z，局部 z 对应全局 Y；只验证分量有限且非零。
  assert.ok(vertical.updates[0].member.offsets.i.some((value) => Math.abs(value) > 0))

  const cleared = orientationUpdates(document, [document.members[2]], {
    betaRadians: 0,
    local: { i: [0, 0, 0], j: [0, 0, 0] },
  })
  assert.equal(cleared.updates[0].member.offsets, null)
})

/* ─────────────────────────── 细分 / 截面 / 材料 / 面 ─────────────────────────── */

test('细分对话框：2 根框架设 4 段 → 批量命令带 segments', async () => {
  const document = sampleDocument()
  const members = document.members.filter((member) => member.id === 3 || member.id === 4)
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openMemberSegmentsAssignDialog(api, { view, members })
  byClass(host.last().handle.root, 'assign-segments-input').value = '4'
  await confirmDialog(host)
  await dialog
  assert.deepEqual(requests[0].body, { ids: [3, 4], member: { segments: 4 } })
})

test('面板截面对话框：选 #11 → 批量写 sectionId', async () => {
  const document = sampleDocument()
  const members = document.members.filter((member) => member.id === 3 || member.id === 4)
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const surface = surfaceDocument()
  const dialog = openSurfaceSectionAssignDialog(api, {
    view: { ...view, document: surface },
    document: surface,
    members: surface.members.filter((member) => member.kind === 'surface'),
  })
  // 面截面命令列的是面截面集合（#60），不是框架截面。
  const select = byClass(host.last().handle.root, 'assign-section-select')
  assert.equal(select.value, 'sec-60')
  await confirmDialog(host)
  await dialog
  assert.deepEqual(requests[0].body, { ids: [5], member: { sectionId: 'sec-60' } })
})

test('面行为对话框：选 plate → 批量写 surface.behavior', async () => {
  const document = surfaceDocument('shell')
  const members = document.members.filter((member) => member.kind === 'surface')
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openSurfaceBehaviorAssignDialog(api, { view, members })
  const select = byClass(host.last().handle.root, 'assign-surface-behavior')
  select.value = 'plate'
  await confirmDialog(host)
  await dialog
  // 单面沿用属性面板时代的单实体命令（同一端点、同一错误文本）。
  assert.deepEqual(requests[0].body, { action: 'update', id: 5, member: { surface: { behavior: 'plate' } } })
})

test('面行为对话框：三角面可选 none，不提供张拉膜，确认写 surface.behavior=none', async () => {
  const document = surfaceDocument()
  const surface = document.members.find((member) => member.id === 5)
  surface.joints = [1, 2, 3]
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openSurfaceBehaviorAssignDialog(api, { view, members: [surface] })
  const root = host.last().handle.root
  const options = collectElements(root, (element) => element.tagName === 'OPTION').map(
    (element) => element.value,
  )
  assert.deepEqual(options, ['shell', 'plate', 'membrane', 'none'])
  const select = byClass(root, 'assign-surface-behavior')
  select.value = 'none'
  await confirmDialog(host)
  await dialog
  assert.deepEqual(requests[0].body, { action: 'update', id: 5, member: { surface: { behavior: 'none' } } })
})

test('面厚度对话框：改 200 mm → 写截面定义（不是构件字段）', async () => {
  const document = surfaceDocument('shell')
  const members = document.members.filter((member) => member.kind === 'surface')
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openSurfaceThicknessAssignDialog(api, { view, document, members })
  byClass(host.last().handle.root, 'assign-thickness-input').value = '200'
  await confirmDialog(host)
  await dialog
  assert.equal(requests[0].url, '/api/struct/definitions/surface-section')
  assert.equal(requests[0].body.id, 'sec-60')
  assert.equal(requests[0].body.section.thickness, 0.2)
})

/* ─────────────────────────── 支座 / 连接 ─────────────────────────── */

test('节点局部坐标系对话框：α = 45° → patch {csys} 写结点', async () => {
  const document = supportDocument()
  const joints = supportedJoints(document)
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openJointCsysAssignDialog(api, { view, joints })
  typeInto(byClass(host.last().handle.root, 'assign-axes-alpha'), '45')
  await confirmDialog(host)
  await dialog
  // v7：局部系属结点（ADR-0057）：PATCH /api/struct/joints/:id body `{ csys }`。
  assert.equal(requests[0].url, `/api/struct/joints/${String(joints[0].id)}`)
  const axes = requests[0].body.csys
  assert.ok(Math.abs(axes.x[0] - Math.SQRT1_2) < 1e-6)
  assert.ok(Math.abs(axes.x[1] - Math.SQRT1_2) < 1e-6)
})

test('节点局部坐标系对话框：多选批量写 = 一条 batch 请求，不是 N 条 PATCH', async () => {
  const document = sampleDocument({
    supports: [
      { id: 8, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      { id: 9, target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'pinned' },
    ],
  })
  const joints = supportedJoints(document)
  assert.equal(joints.length, 2)
  const { fetch, requests } = createFetch()
  const { api, host, notices } = createApi(createStubDocument())
  let changed = 0
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openJointCsysAssignDialog(api, {
    view,
    joints,
    onChanged: () => (changed += 1),
  })
  typeInto(byClass(host.last().handle.root, 'assign-axes-alpha'), '45')
  await confirmDialog(host)
  await dialog
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/api/struct/joints/batch-update')
  const updates = requests[0].body.updates
  assert.deepEqual(
    updates.map((update) => update.id),
    joints.map((joint) => joint.id),
  )
  for (const update of updates) {
    assert.ok(Math.abs(update.patch.csys.x[0] - Math.SQRT1_2) < 1e-6)
    assert.ok(Math.abs(update.patch.csys.x[1] - Math.SQRT1_2) < 1e-6)
  }
  assert.equal(notices.length, 1, '整批只通知一次')
  assert.equal(changed, 1, '整批只触发一次 onChanged')
})

test('节点支座对话框：选「铰接」→ patch {support:{preset:pinned}}', async () => {
  const document = supportDocument()
  const joints = supportedJoints(document)
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openJointSupportAssignDialog(api, { view, joints })
  byClass(host.last().handle.root, 'assign-support-preset').value = 'pinned'
  await confirmDialog(host)
  await dialog
  assert.equal(requests[0].url, `/api/struct/joints/${String(joints[0].id)}`)
  assert.deepEqual(requests[0].body, { support: { preset: 'pinned' } })
})

test('节点支座对话框：多选批量写 = 一条 batch 请求，各结点弹簧保留', async () => {
  const document = sampleDocument({
    supports: [
      {
        id: 8,
        target: { kind: 'member-end', member: 1, end: 'i' },
        preset: 'custom',
        fixed: 0,
        springs: [0, 0, 0, 5e4, 0, 0],
      },
      { id: 9, target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'pinned' },
    ],
  })
  const joints = supportedJoints(document)
  assert.equal(joints.length, 2)
  const { fetch, requests } = createFetch()
  const { api, host, notices } = createApi(createStubDocument())
  let changed = 0
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openJointSupportAssignDialog(api, {
    view,
    document,
    joints,
    onChanged: () => (changed += 1),
  })
  byClass(host.last().handle.root, 'assign-support-preset').value = 'pinned'
  await confirmDialog(host)
  await dialog
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/api/struct/joints/batch-update')
  assert.deepEqual(requests[0].body, {
    updates: [
      {
        id: joints[0].id,
        patch: { support: { preset: 'pinned', springs: [0, 0, 0, 5e4, 0, 0] } },
      },
      { id: joints[1].id, patch: { support: { preset: 'pinned' } } },
    ],
  })
  assert.equal(notices.length, 1, '整批只通知一次')
  assert.equal(changed, 1, '整批只触发一次 onChanged')
})

test('节点弹簧对话框：读当前 6 个刚度；固定为 0 时不显示固定提示', async () => {
  const document = supportDocument({
    id: 8,
    target: { kind: 'member-end', member: 1, end: 'i' },
    preset: 'custom',
    fixed: 0,
    springs: [0, 0, 1e6, 0, 0, 0],
  })
  const joints = supportedJoints(document)
  const { fetch } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  void openJointSpringAssignDialog(api, { view, document, joints })
  const root = host.last().handle.root
  assert.equal(byClass(root, 'assign-joint-spring-ux').value, '0')
  assert.equal(byClass(root, 'assign-joint-spring-uz').value, '1000000')
  assert.equal(byClass(root, 'assign-joint-spring-rz').value, '0')
  assert.equal(byClass(root, 'assign-joint-spring-fixed'), undefined)
  assert.match(host.last().handle.footer.textContent, /节点/)
})

test('节点弹簧对话框：自由节点填 kx=1000 → 创建 custom + fixed 0 的弹簧支座', async () => {
  const document = sampleDocument()
  const joint = document.joints.find((candidate) => candidate.support === undefined)
  const { fetch, requests } = createFetch()
  const { api, host, notices } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openJointSpringAssignDialog(api, { view, document, joints: [joint] })
  typeInto(byClass(host.last().handle.root, 'assign-joint-spring-ux'), '1000')
  await confirmDialog(host)
  await dialog
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, `/api/struct/joints/${String(joint.id)}`)
  assert.deepEqual(requests[0].body, {
    support: { preset: 'custom', fixed: 0, springs: [1000, 0, 0, 0, 0, 0] },
  })
  assert.equal(host.last().isClosed(), true)
  assert.match(notices.at(-1), /节点的弹簧/)
})

test('节点弹簧对话框：已有铰接支座 → 只写 springs，预设保持 pinned', async () => {
  const document = supportDocument({
    id: 8,
    target: { kind: 'member-end', member: 1, end: 'i' },
    preset: 'pinned',
  })
  const joints = supportedJoints(document)
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openJointSpringAssignDialog(api, { view, document, joints })
  typeInto(byClass(host.last().handle.root, 'assign-joint-spring-rx'), '50000')
  await confirmDialog(host)
  await dialog
  assert.deepEqual(requests[0].body, {
    support: { preset: 'pinned', springs: [0, 0, 0, 50000, 0, 0] },
  })
})

test('节点弹簧对话框：多选批量写——有支座的保留预设，自由节点创建 custom', async () => {
  const document = supportDocument({
    id: 8,
    target: { kind: 'member-end', member: 1, end: 'i' },
    preset: 'pinned',
  })
  const fixedJoint = supportedJoints(document)[0]
  const freeJoint = document.joints.find((joint) => joint.support === undefined)
  const { fetch, requests } = createFetch()
  const { api, host, notices } = createApi(createStubDocument())
  let changed = 0
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openJointSpringAssignDialog(api, {
    view,
    document,
    joints: [fixedJoint, freeJoint],
    onChanged: () => (changed += 1),
  })
  typeInto(byClass(host.last().handle.root, 'assign-joint-spring-rx'), '500')
  await confirmDialog(host)
  await dialog
  assert.equal(requests.length, 1, '两个节点合成一条批量请求，不是 N 条 PATCH')
  assert.equal(requests[0].url, '/api/struct/joints/batch-update')
  assert.deepEqual(requests[0].body, {
    updates: [
      {
        id: fixedJoint.id,
        patch: { support: { preset: 'pinned', springs: [0, 0, 0, 500, 0, 0] } },
      },
      {
        id: freeJoint.id,
        patch: { support: { preset: 'custom', fixed: 0, springs: [0, 0, 0, 500, 0, 0] } },
      },
    ],
  })
  assert.equal(notices.length, 1, '整批只通知一次')
  assert.equal(changed, 1, '整批只触发一次 onChanged')
})

test('节点弹簧对话框：清空全部弹簧 → 只靠弹簧的自定义支座被移除（support:null）', async () => {
  const document = supportDocument({
    id: 8,
    target: { kind: 'member-end', member: 1, end: 'i' },
    preset: 'custom',
    fixed: 0,
    springs: [0, 0, 1e6, 0, 0, 0],
  })
  const joints = supportedJoints(document)
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openJointSpringAssignDialog(api, { view, document, joints })
  typeInto(byClass(host.last().handle.root, 'assign-joint-spring-uz'), '0')
  await confirmDialog(host)
  await dialog
  assert.deepEqual(requests[0].body, { support: null })
  assert.equal(host.last().isClosed(), true)
})

test('节点弹簧对话框：与固定掩码冲突 → 拒绝并指向「支座」，零请求', async () => {
  const document = supportDocument({
    id: 8,
    target: { kind: 'member-end', member: 1, end: 'i' },
    preset: 'pinned',
  })
  const joints = supportedJoints(document)
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  void openJointSpringAssignDialog(api, { view, document, joints })
  const root = host.last().handle.root
  typeInto(byClass(root, 'assign-joint-spring-uy'), '100')
  await confirmDialog(host)
  assert.equal(requests.length, 0, '固定 + 弹簧必须在客户端先拒')
  assert.equal(host.last().isClosed(), false)
  assert.match(byClass(root, 'assign-dialog-error').textContent, /支座/)
  assert.match(byClass(root, 'assign-dialog-error').textContent, /UY/)
})

test('节点弹簧对话框：自由节点全 0 → 无写请求，提示无需清除', async () => {
  const document = sampleDocument()
  const joint = document.joints.find((candidate) => candidate.support === undefined)
  const { fetch, requests } = createFetch()
  const { api, host, notices } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openJointSpringAssignDialog(api, { view, document, joints: [joint] })
  await confirmDialog(host)
  await dialog
  assert.equal(requests.length, 0)
  assert.equal(host.last().isClosed(), true)
  assert.match(notices.at(-1), /无需清除/)
})

test('节点附加质量对话框：回显 6 分量并写 {mass} 到节点 PATCH', async () => {
  const document = sampleDocument()
  const joint = { ...document.joints[0], mass: [1000, 0, 0, 0, 2, 0] }
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openJointMassAssignDialog(api, { view, document, joints: [joint] })
  const root = host.last().handle.root
  assert.equal(byClass(root, 'assign-joint-mass-mx').value, '1000')
  assert.equal(byClass(root, 'assign-joint-mass-ry').value, '2')
  typeInto(byClass(root, 'assign-joint-mass-mz'), '300')
  await confirmDialog(host)
  await dialog
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, `/api/struct/joints/${String(joint.id)}`)
  assert.deepEqual(requests[0].body, { mass: [1000, 0, 300, 0, 2, 0] })
})

test('节点附加质量对话框：全 0 → PATCH {mass:null} 清除', async () => {
  const document = sampleDocument()
  const joint = { ...document.joints[0], mass: [1000, 0, 0, 0, 0, 0] }
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openJointMassAssignDialog(api, { view, document, joints: [joint] })
  typeInto(byClass(host.last().handle.root, 'assign-joint-mass-mx'), '0')
  await confirmDialog(host)
  await dialog
  assert.deepEqual(requests[0].body, { mass: null })
  assert.equal(host.last().isClosed(), true)
})

test('节点附加质量对话框：多选批量写 = 一条 batch-update', async () => {
  const document = sampleDocument()
  const first = { ...document.joints[0], id: 8, mass: [1000, 0, 0, 0, 0, 0] }
  const second = { ...document.joints[1], id: 9, mass: [2000, 0, 0, 0, 0, 0] }
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openJointMassAssignDialog(api, { view, document, joints: [first, second] })
  typeInto(byClass(host.last().handle.root, 'assign-joint-mass-mx'), '2500')
  await confirmDialog(host)
  await dialog
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/api/struct/joints/batch-update')
  assert.deepEqual(requests[0].body, {
    updates: [
      { id: 8, patch: { mass: [2500, 0, 0, 0, 0, 0] } },
      { id: 9, patch: { mass: [2500, 0, 0, 0, 0, 0] } },
    ],
  })
})

test('节点附加质量对话框：负值 → 本地拒绝、零请求', async () => {
  const document = sampleDocument()
  const joint = document.joints[0]
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  void openJointMassAssignDialog(api, { view, document, joints: [joint] })
  const root = host.last().handle.root
  typeInto(byClass(root, 'assign-joint-mass-mx'), '-1')
  await confirmDialog(host)
  assert.equal(requests.length, 0)
  assert.equal(host.last().isClosed(), false)
  assert.match(byClass(root, 'assign-dialog-error').textContent, /非负/)
})

test('支座对话框：弹簧只读回显指向「节点弹簧」，改预设不删弹簧', async () => {
  const document = supportDocument({
    id: 8,
    target: { kind: 'member-end', member: 1, end: 'i' },
    preset: 'custom',
    fixed: 0,
    springs: [0, 0, 0, 5e4, 0, 0],
  })
  const joints = supportedJoints(document)
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openJointSupportAssignDialog(api, { view, document, joints })
  const root = host.last().handle.root
  assert.match(byClass(root, 'assign-support-springs').textContent, /节点弹簧/)
  byClass(root, 'assign-support-preset').value = 'pinned'
  await confirmDialog(host)
  await dialog
  assert.deepEqual(requests[0].body, {
    support: { preset: 'pinned', springs: [0, 0, 0, 5e4, 0, 0] },
  })
})

test('支座对话框：固定会撞上已有弹簧 → 拒绝并指向「节点弹簧」，零请求', async () => {
  const document = supportDocument({
    id: 8,
    target: { kind: 'member-end', member: 1, end: 'i' },
    preset: 'custom',
    fixed: 0,
    springs: [0, 0, 1e6, 0, 0, 0],
  })
  const joints = supportedJoints(document)
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  void openJointSupportAssignDialog(api, { view, document, joints })
  const root = host.last().handle.root
  byClass(root, 'assign-support-preset').value = 'fixed'
  await confirmDialog(host)
  assert.equal(requests.length, 0)
  assert.equal(host.last().isClosed(), false)
  assert.match(byClass(root, 'assign-dialog-error').textContent, /节点弹簧/)
  assert.match(byClass(root, 'assign-dialog-error').textContent, /UZ/)
})

test('连接刚度对话框：改 k3 → patch {stiffness} 写连接', async () => {
  const document = linkDocument()
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openLinkStiffnessAssignDialog(api, { view, link: document.links[0] })
  byClass(host.last().handle.root, 'assign-link-k3').value = '2000000'
  await confirmDialog(host)
  await dialog
  assert.equal(requests[0].url, '/api/struct/links')
  assert.deepEqual(requests[0].body, {
    action: 'update',
    id: 12,
    patch: { stiffness: [0, 0, 2000000, 0, 0, 0] },
  })
  assert.equal(parseStiffnessInputs(['0', '0', '0', '0', '0', '0']), undefined, '全 0 必须拒绝')
})

/* ─────────────────────────── 失败 / 锁定 ─────────────────────────── */

test('对话框：服务端拒绝时原文显示、不关窗、不刷新', async () => {
  const document = sampleDocument()
  const members = [document.members[2]]
  const { fetch } = createFetch(
    () => ({
      ok: false,
      status: 400,
      json: async () => ({ ok: false, issues: [{ message: '构件 3 的细分段数与该构件冲突' }] }),
    }),
  )
  let changed = 0
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  void openMemberSegmentsAssignDialog(api, { view, members, onChanged: () => (changed += 1) })
  byClass(host.last().handle.root, 'assign-segments-input').value = '4'
  await confirmDialog(host)

  assert.equal(host.last().isClosed(), false, '失败不关窗')
  assert.match(byClass(host.last().handle.root, 'assign-dialog-error').textContent, /细分段数/)
  assert.equal(changed, 0, '失败不得刷新 / 通知成功')
})

test('对话框：锁定态确认禁用、给出解锁路径，零写请求', async () => {
  const document = sampleDocument()
  const members = [document.members[2]]
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch }, locked: true })
  void openMemberSegmentsAssignDialog(api, { view, members })
  byClass(host.last().handle.root, 'assign-segments-input').value = '4'
  assert.equal(findAction(host.last().handle.root, 'assign-confirm').disabled, true)
  assert.match(byClass(host.last().handle.root, 'assign-lock-note').textContent, /锁定/)
  assert.equal(requests.length, 0)
})

/* ─────────────────────────── 节点坐标（P166） ─────────────────────────── */

test('节点坐标对话框：改 X +0.5 m → 一条 PATCH joints/:id（按身份移动，不再按坐标簇）', async () => {
  const document = sampleDocument()
  const { fetch, requests } = createFetch()
  const { api, host, notices } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openNodeCoordinatesAssignDialog(api, {
    view,
    node: { id: 1, point: [0, 0, 0] },
    onChanged: () => {},
  })
  const root = host.last().handle.root
  assert.match(host.last().handle.footer.textContent, /当前 X 0 m · Y 0 m · Z 0 m/)
  assert.equal(byClass(root, 'assign-node-coordinate-x').value, '0')
  byClass(root, 'assign-node-coordinate-x').value = '0.5'
  await confirmDialog(host)
  await dialog
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/api/struct/joints/1')
  assert.deepEqual(requests[0].body, { coords: [0.5, 0, 0] })
  assert.equal(host.last().isClosed(), true)
  assert.match(notices.at(-1), /节点 #1 已移动/)
})

test('节点坐标对话框：文档里找不到该 joint → 明确报错、零请求、不发 v6 端点', async () => {
  const document = sampleDocument()
  delete document.joints
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  void openNodeCoordinatesAssignDialog(api, {
    view,
    node: { id: 1, point: [0, 0, 0] },
  })
  const root = host.last().handle.root
  byClass(root, 'assign-node-coordinate-x').value = '0.5'
  await confirmDialog(host)
  assert.equal(requests.length, 0, '没有兼容回退：v6 /api/struct/nodes 已删除')
  assert.equal(host.last().isClosed(), false, '失败不关窗')
  assert.match(byClass(root, 'assign-dialog-error').textContent, /节点/)
})

test('节点坐标对话框：坐标没变 → 零请求、直接成功关闭', async () => {
  const document = sampleDocument()
  const { fetch, requests } = createFetch()
  const { api, host, notices } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openNodeCoordinatesAssignDialog(api, {
    view,
    node: { id: 1, point: [1.5, -2, 3.25] },
  })
  await confirmDialog(host)
  await dialog
  assert.equal(requests.length, 0, '坐标没变不得发请求')
  assert.equal(host.last().isClosed(), true)
  assert.match(notices.at(-1), /没有变化/)
})

test('节点坐标对话框：空 / 非数输入 → 行内错误、零请求、不关窗', async () => {
  const document = sampleDocument()
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  void openNodeCoordinatesAssignDialog(api, { view, node: { id: 1, point: [0, 0, 0] } })
  const root = host.last().handle.root
  byClass(root, 'assign-node-coordinate-y').value = ''
  await confirmDialog(host)
  assert.equal(requests.length, 0)
  assert.equal(host.last().isClosed(), false)
  assert.match(byClass(root, 'assign-dialog-error').textContent, /有限的米数/)
})

test('节点坐标对话框：服务端拒绝原文显示、不关窗、不刷新', async () => {
  const document = sampleDocument()
  const { fetch } = createFetch(() => ({
    ok: false,
    status: 400,
    json: async () => ({
      ok: false,
      issues: [{ message: '节点 (0, 0, 0) 移动后会产生零长度构件，已整条拒绝。' }],
    }),
  }))
  let changed = 0
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  void openNodeCoordinatesAssignDialog(api, {
    view,
    node: { id: 1, point: [0, 0, 0] },
    onChanged: () => (changed += 1),
  })
  byClass(host.last().handle.root, 'assign-node-coordinate-z').value = '1'
  await confirmDialog(host)
  assert.equal(host.last().isClosed(), false)
  assert.match(byClass(host.last().handle.root, 'assign-dialog-error').textContent, /零长度构件/)
  assert.equal(changed, 0)
})

test('节点坐标对话框：锁定态确认禁用、给出解锁路径，零写请求', async () => {
  const document = sampleDocument()
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch }, locked: true })
  void openNodeCoordinatesAssignDialog(api, { view, node: { id: 1, point: [0, 0, 0] } })
  byClass(host.last().handle.root, 'assign-node-coordinate-x').value = '1'
  assert.equal(findAction(host.last().handle.root, 'assign-confirm').disabled, true)
  assert.match(byClass(host.last().handle.root, 'assign-lock-note').textContent, /锁定/)
  assert.equal(requests.length, 0)
})

/* ─────────────────────────── 变截面（P166） ─────────────────────────── */

test('变截面对话框：i/j 不同截面 + stepped + 8 段 → 一条批量补丁', async () => {
  const document = sampleDocument()
  const members = document.members.filter((member) => member.id === 3 || member.id === 4)
  const { fetch, requests } = createFetch()
  const { api, host, notices } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openFrameTaperAssignDialog(api, { view, document, members })
  const root = host.last().handle.root
  assert.match(host.last().handle.footer.textContent, /2 个框架/)
  assert.equal(byClass(root, 'assign-taper-i').value, 'sec-10')
  assert.equal(byClass(root, 'assign-taper-j').value, 'sec-10')
  assert.equal(byClass(root, 'assign-taper-kind').value, 'linear')
  assert.equal(byClass(root, 'assign-taper-segments').value, '4')
  byClass(root, 'assign-taper-j').value = 'sec-11'
  byClass(root, 'assign-taper-kind').value = 'stepped'
  byClass(root, 'assign-taper-segments').value = '8'
  await confirmDialog(host)
  await dialog
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/api/struct/members/batch-update')
  assert.deepEqual(requests[0].body, {
    ids: [3, 4],
    member: {
      taper: {
        kind: 'stepped',
        stations: [
          { at: 0, sectionId: 'sec-10' },
          { at: 1, sectionId: 'sec-11' },
        ],
      },
      taperSegments: 8,
    },
  })
  assert.equal(host.last().isClosed(), true)
  assert.match(notices.at(-1), /已对 2 个框架指定变截面/)
})

test('变截面对话框：已有 taper 时回显两端截面 / 插值 / 份数', () => {
  const document = sampleDocument()
  const member = {
    ...document.members[2],
    taper: {
      kind: 'stepped',
      stations: [
        { at: 0, sectionId: 'sec-11' },
        { at: 1, sectionId: 'sec-10' },
      ],
    },
    taperSegments: 2,
  }
  const { api, host } = createApi(createStubDocument())
  void openFrameTaperAssignDialog(api, {
    view: viewOf(document),
    document,
    members: [member],
  })
  const root = host.last().handle.root
  assert.equal(byClass(root, 'assign-taper-i').value, 'sec-11')
  assert.equal(byClass(root, 'assign-taper-j').value, 'sec-10')
  assert.equal(byClass(root, 'assign-taper-kind').value, 'stepped')
  assert.equal(byClass(root, 'assign-taper-segments').value, '2')
  assert.match(byClass(root, 'assign-taper-current').textContent, /i #sec-11 → j #sec-10/)
})

test('变截面对话框：清除 → taper / taperSegments 都写 null（不删 sectionId）', async () => {
  const document = sampleDocument()
  const members = [document.members[2]]
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  const dialog = openFrameTaperAssignDialog(api, { view, document, members })
  const root = host.last().handle.root
  byClass(root, 'assign-taper-clear').checked = true
  await confirmDialog(host)
  await dialog
  assert.deepEqual(requests[0].body, {
    ids: [3],
    member: { taper: null, taperSegments: null },
  })
  assert.equal(Object.hasOwn(requests[0].body.member, 'sectionId'), false)
})

test('变截面对话框：非法份数 / 没有框架截面 → 本地拦下、零请求', async () => {
  const document = sampleDocument()
  const members = [document.members[2]]
  const { fetch, requests } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  void openFrameTaperAssignDialog(api, { view, document, members })
  const root = host.last().handle.root
  byClass(root, 'assign-taper-segments').value = '0'
  await confirmDialog(host)
  assert.equal(requests.length, 0)
  assert.equal(host.last().isClosed(), false)
  assert.match(byClass(root, 'assign-dialog-error').textContent, /细分份数必须是 1–64/)

  const empty = sampleDocument()
  empty.frameSections = []
  void openFrameTaperAssignDialog(api, {
    view: viewOf(empty, { fetchBox: { fetch } }),
    document: empty,
    members: [empty.members[2]],
  })
  assert.match(byClass(host.last().handle.root, 'assign-taper-empty').textContent, /没有框架截面/)
  await confirmDialog(host)
  assert.equal(requests.length, 0)
  assert.equal(host.last().isClosed(), false)
})

test('变截面对话框：服务端拒绝原文显示（批量原子性由解析器测试覆盖）', async () => {
  const document = sampleDocument()
  const members = document.members.filter((member) => member.id === 3 || member.id === 4)
  const { fetch } = createFetch(() => ({
    ok: false,
    status: 400,
    json: async () => ({
      ok: false,
      issues: [{ message: '构件 4 的 taper.stations 未包含 at=1，整批拒绝。' }],
    }),
  }))
  let changed = 0
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  void openFrameTaperAssignDialog(api, {
    view,
    document,
    members,
    onChanged: () => (changed += 1),
  })
  await confirmDialog(host)
  assert.equal(host.last().isClosed(), false)
  assert.match(
    byClass(host.last().handle.root, 'assign-dialog-error').textContent,
    /未包含 at=1/,
  )
  assert.equal(changed, 0)
})

test('页脚布局：状态提示在取消/确定按钮左侧（不挂在主按钮右侧）', () => {
  const document = sampleDocument()
  const members = [document.members[2]]
  const { fetch } = createFetch()
  const { api, host } = createApi(createStubDocument())
  const view = viewOf(document, { fetchBox: { fetch } })
  void openFrameTaperAssignDialog(api, { view, document, members })
  const footerChildren = host.last().handle.footer.children
  const statusIndex = footerChildren.findIndex((node) => node.className?.includes('assign-dialog-status'))
  const cancelIndex = footerChildren.findIndex((node) => node.className?.includes('assign-cancel'))
  const confirmIndex = footerChildren.findIndex((node) => node.className?.includes('assign-confirm'))
  assert.ok(statusIndex >= 0 && cancelIndex > statusIndex && confirmIndex > cancelIndex)
})
