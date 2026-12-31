/**
 * `GET /api/state` 的契约测试。
 *
 * 要锁住的事只有一件，但它是整条演示链路的前提：**这个接口必须同时给
 * "显示用摘要"与"打开用完整文档"**。
 *
 * 为什么不能只有摘要：结构工作台的面板（模型树 / 属性 / 底栏表格）读的是
 * `ctx.structAnalysis` 的文档，而浏览器把文档交给工作台的唯一方式
 * `POST /api/struct/open` 要的是完整 `ProjectDocument`。摘要（version/name/guid）
 * 补字段也变不成文档——于是前端永远"没有打开文档"，界面卡在空白。
 *
 * 所以这里验证的是**数据能走通**，而不是字段名对不对：
 *
 *  1. `projectDocument` 经 `JSON.stringify` 往返后，`StructModelStore.from`
 *     **不抛**（证明它真是一份能被工作台接受的文档，而不是索引/摘要）；
 *  2. 把同一份正文交给 `openRequest`，`editable` 打开成功；
 *  3. 坏文档（`E <= 0`）在 `editable` 下 200 + `analysisBlocked: true`，
 *     快照里仍有文档（面板要能显示"哪里坏了"），求解入口仍拒绝。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CheckRegistry,
  FORMAT_VERSION,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
} from '@building-in-one/bio-struct-analysis'
import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { StructWorkbench } from '@building-in-one/bio-plugin-struct-workbench'
import { deriveAnalysisModelV8, StructModelStore } from '@building-in-one/bio-struct-model'

import { buildWorkspace, listWorkspaces } from './model.ts'
import { solveRequest } from './solve.ts'
import { annotateJointNodes, buildStateMembers, buildStateResponse, indexMemberByElement } from './state.ts'
import type { StateResponse } from './state.ts'
import { openRequest } from './struct-open.ts'
import { buildStructSnapshot } from './struct-snapshot.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */

/**
 * 不带求解器的工作台：`open()` / 快照都不需要选求解器，装上 femrs 只会让
 * 这组用例依赖 WASM 构建物（那是另一个测试文件的事）。
 */
function createWorkbench(): StructWorkbench {
  return new StructWorkbench({
    solvers: new StructSolverRegistryImpl(),
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })
}

/** `JSON.stringify` → `JSON.parse`：模拟浏览器真正收到的东西。 */
function overTheWire(response: StateResponse): { projectDocument: ProjectDocumentV8 } {
  return JSON.parse(JSON.stringify(response)) as { projectDocument: ProjectDocumentV8 }
}

/** 内容层坏掉的文档：第一个材料的 E 为负（文件层字段全对）。 */
function withInvalidMaterial(document: ProjectDocumentV8): ProjectDocumentV8 {
  return {
    ...document,
    materials: document.materials.map((material, index) =>
      index === 0 ? { ...material, elastic: { ...material.elastic, E: -1 } } : material,
    ),
  }
}

/* ─────────────────────── 完整文档：能反序列化 ─────────────────────── */


test('annotateJointNodes：只有文档节点 isJoint:true，派生结点（an: 命名空间）不算节点', () => {
  const nodes = [
    { id: 1, coords: [0, 0, 0] as const },
    { id: 2, coords: [0, 0, 4] as const },
    { id: 99, coords: [0, 0, 1] as const },
    { id: 100, coords: [0, 0, 2] as const },
    { id: 101, coords: [0, 0, 3] as const },
  ]
  const annotated = annotateJointNodes(nodes, { joints: [{ id: 1 }, { id: 2 }] })
  assert.deepEqual(
    annotated.map((node) => [node.id, node.isJoint]),
    [[1, true], [2, true], [99, false], [100, false], [101, false]],
    '分段结点（an: 命名空间）只用于求解，不能冒充可选节点',
  )
  assert.deepEqual(
    annotated.map((node) => node.index),
    [0, 1, 2, 3, 4],
    'v8 结点 id 可以是 joint id；顺序号必须随响应下发，供结果数组定位',
  )
  assert.equal(annotated.length, nodes.length, '不裁剪数组：变形 / 包围盒 / 拾取按完整结点列表索引')
})

test('state：每个演示工作区都同时给摘要与完整文档，完整文档可反序列化', () => {
  const workspaces = listWorkspaces()
  assert.ok(workspaces.length > 0, '演示至少要有一个工作区')

  for (const workspace of workspaces) {
    const response = buildStateResponse(workspace.id)

    // 摘要：既有客户端（视口 / 状态栏）读的就是这几个字段，不能换形状。
    assert.equal(response.document.formatVersion, FORMAT_VERSION, workspace.id)
    assert.equal(response.document.name, response.projectDocument.name, workspace.id)
    assert.equal(response.document.guid, response.projectDocument.guid, workspace.id)

    // 正文：真正的文档实体都在，不是另一份摘要。
    // 显示路径直接下发当前格式文档（joints 一等实体、材料/截面对象化）。
    assert.equal(response.projectDocument.formatVersion, FORMAT_VERSION, workspace.id)
    assert.ok(response.projectDocument.joints.length > 0, `${workspace.id} 没有 joints`)
    for (const member of response.projectDocument.members) {
      assert.ok(Array.isArray(member.joints), `${workspace.id} 构件 #${member.id} 缺 joints`)
      assert.ok(member.joints.length >= 2, `${workspace.id} 构件 #${member.id} 的 joints 不足`)
      assert.equal('points' in member, false, 'v8 不再有 points')
      assert.equal('corners' in member, false, 'v8 不再有 corners')
      assert.equal('vertices' in member, false, 'v8 不再有 vertices')
    }
    assert.equal('isolatedNodes' in response.projectDocument, false, 'v8 取消 isolatedNodes')
    assert.equal('supports' in response.projectDocument, false, 'v8 不再有 supports 数组（ADR-0057）')
    for (const joint of response.projectDocument.joints) {
      if (joint.support === undefined) continue
      assert.equal(typeof joint.support.preset, 'string', `${workspace.id} 支座必须有 preset`)
      assert.equal('target' in joint.support, false, 'v8 不再有 support.target')
    }
    for (const group of response.projectDocument.groups) {
      assert.equal('nodeRefs' in group, false, 'v8 编组不再有 nodeRefs')
      if (group.jointIds !== undefined) {
        assert.ok(Array.isArray(group.jointIds))
      }
    }
    assert.ok(response.projectDocument.members.length > 0, `${workspace.id} 没有构件`)
    // `solid-block` 是体块显示夹具：体块不引用截面（只引用材料），因此该工作区
    // 允许没有截面定义；其余工作区仍必须带截面。
    if (workspace.id === 'cable-suspension') {
      // 索工作区只有索截面（cableSections），没有框架截面。
      assert.ok(response.projectDocument.cableSections.length > 0, `${workspace.id} 没有索截面`)
    } else if (workspace.id !== 'solid-block') {
      assert.ok(response.projectDocument.frameSections.length > 0, `${workspace.id} 没有截面`)
    }
    assert.ok(response.projectDocument.materials.length > 0, `${workspace.id} 没有材料`)

    // 过一遍真正的传输边界：JSON 里不允许有 TypedArray / Map 的残影。
    const received = overTheWire(response).projectDocument
    const store = StructModelStore.from(received)
    const derived = store.derive()
    assert.ok(derived.model.elements.length > 0, `${workspace.id} 反序列化后派不出单元`)
  }
})

test('state：portal-frame 的完整文档带截面/材料定义引用与荷载（不是只有摘要）', () => {
  const response = buildStateResponse('portal-frame')
  const document = response.projectDocument

  const sectionIds = new Set(document.frameSections.map((section) => section.id))
  for (const member of document.members) {
    // 截面 / 材料引用可缺省（变截面构件只有 `taper`，未指定材料的构件也合法），
    // 但**给出**的引用必须指向真实定义——悬空 id 在派生时才报错就太晚了。
    if (member.sectionId !== undefined) {
      assert.ok(sectionIds.has(member.sectionId), `构件 #${member.id} 引用了不存在的截面`)
    }
    // v8 删掉了构件级 materialId：材料只由截面 parts 引用。
    assert.equal('materialId' in member, false, `构件 #${member.id} 不应再有 materialId`)
    assert.ok(
      member.sectionId !== undefined || member.taper !== undefined,
      `构件 #${member.id} 既没有截面引用也没有变截面定义`,
    )
  }

  // 荷载分两级：`patterns` 带真实荷载，工况按系数引用。
  assert.ok(
    (document.patterns ?? []).some((pattern) => pattern.loads.length > 0),
    '完整文档里应能看到真实荷载，而不只是工况名',
  )
  assert.ok(document.loadCases.length > 0, '完整文档里应有工况')

  // 传输行按构件给截面/材料**名称**（文档里是 id 引用）。
  assert.ok(response.members.length >= document.members.length)
  assert.ok(response.members.every((member) => member.section.length > 0))
  assert.ok(response.members.every((member) => member.material.length > 0))
})

/* ─────────────────── 正文 → /api/struct/open（真链路） ─────────────────── */

test('state → open：把 projectDocument 原样交给工作台，editable 打开成功且可分析', () => {
  const response = buildStateResponse('portal-frame')
  const workbench = createWorkbench()

  const attempt = openRequest(workbench, {
    document: overTheWire(response).projectDocument,
    mode: 'editable',
  })
  assert.equal(attempt.ok, true, attempt.ok ? '' : attempt.error)
  if (!attempt.ok) return
  assert.equal(attempt.analysisBlocked, false, '合法文档打开后应可分析')

  // 打开之后，面板读的快照里才有文档（否则就是"还没有打开文档"那张空界面）。
  const snapshot = buildStructSnapshot(workbench)
  assert.notEqual(snapshot.document, null, '打开后快照必须带文档')
  assert.equal(snapshot.documentError, null)
  assert.equal(snapshot.analysisBlocked, false)
  assert.ok(snapshot.memberToElements !== undefined, '可分析文档应有构件→单元映射')
})

test('state → open：坏文档 editable 打开 → 200 + analysisBlocked，快照仍带文档与原因', async () => {
  const broken = withInvalidMaterial(overTheWire(buildStateResponse('portal-frame')).projectDocument)
  const workbench = createWorkbench()

  const attempt = openRequest(workbench, { document: broken, mode: 'editable' })
  assert.equal(attempt.ok, true, 'editable 允许打开内容层坏文档')
  if (!attempt.ok) return
  assert.equal(attempt.analysisBlocked, true, '坏文档只能编辑，不能分析')
  assert.ok(
    attempt.documentIssues.some((issue) => issue.code === 'material-elastic-invalid'),
    `展示口径应指出坏在哪，实际：${JSON.stringify(attempt.documentIssues)}`,
  )

  // 前端不卡在白屏：快照里有文档（能画模型树）也有禁令与问题清单。
  const snapshot = buildStructSnapshot(workbench)
  assert.notEqual(snapshot.document, null)
  assert.equal(snapshot.analysisBlocked, true)
  assert.equal(snapshot.memberToElements, undefined, '禁止分析时不给派生映射')
  assert.ok(
    snapshot.documentIssues !== undefined &&
      snapshot.documentIssues.some((issue) => issue.code === 'material-elastic-invalid'),
  )

  // 求解入口仍然严格：宽松打开只用于编辑修复。
  // 求解入口仍严格：宽松打开只用于编辑修复，`/api/solve ?document` 收 v8 文档，
  // 同一份坏文档必须被严格校验拦下。
  const brokenSolve = withInvalidMaterial(buildWorkspace('portal-frame').document)
  await assert.rejects(
    solveRequest(workbench, { document: brokenSolve }),
    /material-elastic-invalid|文档不可自洽/,
  )
})

/* ─────────── 读路径：分析结点 = joint、与 v6 派生对拍 ─────────── */

test('/api/state：nodes[].id 与工作台 store.joints() 的 id 完全一致', () => {
  const workbench = createWorkbench()
  workbench.open(buildWorkspace('portal-frame').document)

  // 取工作台**同一个 store** 的 joints：`edit` 是唯一能拿到内部仓库的公开入口，
  // 回调只读、不改文档（不会换 revision）。
  let jointIds: readonly number[] = []
  workbench.edit((store) => {
    jointIds = store.joints().map((joint) => joint.id)
  })
  assert.ok(jointIds.length > 0, '夹具必须真的含有 joints')

  const response = buildStateResponse('portal-frame', {
    workbench: { structAnalysis: workbench },
  })
  assert.ok(response.nodes.length > 0, '门式刚架应派生出分析结点')
  // 客户端拾取与结果绑定用 joint id（不是 v6 时期按坐标容差重新发的号）：
  // 两个 id 空间必须逐位一致，否则选中 / 端力表 / 变形都会错位。
  assert.deepEqual(
    response.nodes.map((node) => node.id),
    jointIds,
    '分析结点 id 必须与文档 joint id 完全一致（含顺序）',
  )
})

test('/api/struct/state：memberToElements / derivationFingerprint 与 v6 派生对拍一致', () => {
  const document = buildWorkspace('portal-frame').document
  const workbench = createWorkbench()
  workbench.open(document)

  // 生产读路径：带 workspaceId → revision 模式，派生走工作台的只读出口（v7）。
  const snapshot = buildStructSnapshot(workbench, undefined, {
    workspaceId: 'portal-frame',
  })
  assert.equal(snapshot.derivationError, null, '正常文档不应有派生错误')
  assert.ok(snapshot.derivationFingerprint !== undefined, '快照应带派生指纹')
  assert.ok(snapshot.memberToElements !== undefined, '快照应带构件→单元映射')

  // 对拍基准：另起一次 v8 派生（与工作台 `deriveReadOnly` 同一条实现）。
  const derived = deriveAnalysisModelV8(document)
  assert.equal(
    snapshot.derivationFingerprint,
    derived.fingerprint,
    '派生指纹只覆盖求解输入',
  )
  assert.deepEqual(
    snapshot.memberToElements,
    Object.fromEntries(
      [...derived.memberToElements].map(([memberId, elementIds]) => [String(memberId), [...elementIds]]),
    ),
    '构件→单元映射必须与派生结果逐字段一致',
  )
})

test('state：未知工作区报可操作错误，不返回半份响应', () => {
  assert.throws(() => buildStateResponse('no-such-workspace'), /未知工作区：no-such-workspace/)
})

/* ───────────── 万构件夹具：O(n²) 反查改为索引（p69 性能验收） ───────────── */

/**
 * 只包裹映射表的 `entries()` / `[Symbol.iterator]`，用来数"整表被遍历了几次"。
 *
 * 这条断言锁的是**决策**而不是耗时：原来的实现对**每个单元**执行一次
 * `[...memberToElements.entries()].find(… includes …)`（9800 构件 ≈ 25 s）；
 * 现在只允许一次整表遍历 + 每单元 `Map.get`。耗时阈值会随机器负载抖动，
 * 遍历次数不会。
 */
class CountingMemberMap extends Map<number, readonly number[]> {
  entriesCalls = 0
  iteratorCalls = 0

  override entries(): ReturnType<Map<number, readonly number[]>['entries']> {
    this.entriesCalls += 1
    return super.entries()
  }

  override [Symbol.iterator](): ReturnType<Map<number, readonly number[]>['entries']> {
    this.iteratorCalls += 1
    return super[Symbol.iterator]()
  }
}

test('state：构件→单元反查是同一单元两条声明的"先到先得"（与 .find 语义一致）', () => {
  const memberToElements = new Map<number, readonly number[]>([
    [3, [7]],
    [4, [7, 8]],
  ])
  const byElement = indexMemberByElement(memberToElements)
  assert.equal(byElement.get(7), 3, '单元 7 先由构件 3 声明，取构件 3')
  assert.equal(byElement.get(8), 4)
})

test('state：构件行构造只遍历映射表一次，结点按 id 索引（不再逐单元线性扫）', () => {
  const { model, memberToElements } = buildWorkspace('portal-frame').derived
  const counted = new CountingMemberMap(memberToElements)

  const rows = buildStateMembers(model, counted)

  assert.equal(rows.length, model.elements.length)
  assert.equal(
    counted.entriesCalls + counted.iteratorCalls,
    1,
    `构造 ${rows.length} 行只应整表遍历一次，实际 ${counted.entriesCalls + counted.iteratorCalls} 次`,
  )

  // 行内容与"原实现"（逐单元扫表，取第一个包含该单元的构件）逐条一致。
  const expectedMemberId = new Map<number, number>()
  for (const [memberId, elementIds] of memberToElements) {
    for (const elementId of elementIds) {
      if (!expectedMemberId.has(elementId)) expectedMemberId.set(elementId, memberId)
    }
  }
  for (const row of rows) {
    assert.equal(row.id, expectedMemberId.get(row.elementId) ?? row.elementId, `单元 ${row.elementId}`)
    // 坐标只随 nodes 下发：构件行不能再带 from/to（客户端补水一次）。
    assert.equal('from' in row, false, `单元 ${row.elementId} 的构件行不应含 from`)
    assert.equal('to' in row, false, `单元 ${row.elementId} 的构件行不应含 to`)
    assert.equal(row.nodeIds.length, 2, `单元 ${row.elementId} 仍要给出两端结点 id`)
  }
})

test('state：构件行透出 beta 后的 hDir、截面 id 与 i/j 端部偏移（实体截面显示用）', () => {
  const { model, memberToElements } = buildWorkspace('portal-frame').derived
  const base = model.elements[0]!
  const bDir = [0, Math.cos(0.3), Math.sin(0.3)]
  const hDir = [0, -Math.sin(0.3), Math.cos(0.3)]
  const patched = {
    ...base,
    props: {
      ...(base.props ?? {}),
      sectionId: 'sec-2',
      bDir,
      hDir,
      offI: [0.25, 0, 0],
      offJ: [-0.1, 0.2, -0.3],
    },
  }
  // 第二个单元故意删掉 bDir/hDir：传输层必须给空数组（视口补内核默认基），
  // 而不是伪造世界 [1,0,0] 让水平梁截面朝向错掉。
  const bareBase = model.elements[1]!
  const { bDir: _bDir, hDir: _hDir, ...bareProps } = bareBase.props ?? {}
  const bare = { ...bareBase, props: bareProps }
  const analysis = {
    ...model,
    elements: [patched, bare, ...model.elements.slice(2)],
  }
  const rows = buildStateMembers(analysis, memberToElements)
  const row = rows.find((candidate) => candidate.elementId === base.id)
  assert.notEqual(row, undefined)
  assert.equal(row?.sectionId, 'sec-2')
  assert.deepEqual(row?.bDir, bDir)
  assert.deepEqual(row?.hDir, hDir)
  assert.deepEqual(row?.offI, [0.25, 0, 0])
  assert.deepEqual(row?.offJ, [-0.1, 0.2, -0.3])
  const bareRow = rows.find((candidate) => candidate.elementId === bareBase.id)
  assert.deepEqual(bareRow?.bDir, [], '缺 bDir 时给空数组，不伪造 [1,0,0]')
  assert.equal(bareRow?.hDir, undefined)
  assert.equal(bareRow?.sectionId, 'sec-2', '缺 bDir/hDir 不影响 props.sectionId 的转写')
})

test('state：space-truss（9800 构件 / 2521 结点）每个单元映射到正确的构件与结点坐标', (t) => {
  const started = performance.now()
  const response = buildStateResponse('space-truss')
  // 只报告、不卡阈值：这是性能夹具，耗时受机器负载影响（p69 报告里另记 loadavg）。
  t.diagnostic(`buildStateResponse('space-truss') = ${Math.round(performance.now() - started)} ms`)

  assert.equal(response.nodes.length, 2521)
  assert.equal(response.members.length, 9800)

  const nodeById = new Map(response.nodes.map((node) => [node.id, node]))
  const jointById = new Map(response.projectDocument.joints.map((joint) => [joint.id, joint]))
  const documentMemberById = new Map(
    response.projectDocument.members.map((member) => [member.id, member]),
  )
  const elementIds = new Set<number>()
  const memberIds = new Set<number>()
  for (const row of response.members) {
    const member = documentMemberById.get(row.id)
    assert.ok(member !== undefined, `单元 ${row.elementId} 的构件 id ${row.id} 不在文档里`)
    // 网架每根构件派生一个 frame3d 单元，端点顺序 = 文档 joint 顺序。
    assert.equal(member.joints.length, 2, `构件 ${row.id} 不是两结点杆件`)
    const startJoint = jointById.get(member.joints[0]!)
    const endJoint = jointById.get(member.joints[1]!)
    assert.ok(startJoint !== undefined && endJoint !== undefined, `构件 ${row.id} 的 joint 缺失`)
    // 坐标不随构件行下发：客户端按 nodeIds[0] / nodeIds[1] 从 nodes 补水。
    assert.equal('from' in row, false, `构件 ${row.id} 的构件行不应含 from`)
    assert.equal('to' in row, false, `构件 ${row.id} 的构件行不应含 to`)
    assert.equal(row.nodeIds.length, 2)
    assert.deepEqual(
      nodeById.get(row.nodeIds[0]!)?.coords,
      startJoint.coords,
      `构件 ${row.id} 的 i 端结点`,
    )
    assert.deepEqual(
      nodeById.get(row.nodeIds[1]!)?.coords,
      endJoint.coords,
      `构件 ${row.id} 的 j 端结点`,
    )
    assert.equal(elementIds.has(row.elementId), false, `单元 id ${row.elementId} 重复`)
    elementIds.add(row.elementId)
    memberIds.add(row.id)
  }
  assert.equal(elementIds.size, 9800, '每个单元只出现一次')
  assert.equal(memberIds.size, 9800, '9800 根构件各有且只有一个单元（反查是双射）')
})

test('派生失败不 500：荷载相关派生失败时 /api/state 给骨架显示几何 + derivationError（求解仍无 derived）', async () => {
  const base = buildWorkspace('portal-frame').document
  // 复现真实故障链：温度荷载没给 alpha，材料的 elastic.alpha 也缺省
  // → 文档有内容层 error → 派生失败。读路径必须仍能返回文档。
  const broken: ProjectDocumentV8 = {
    ...base,
    // 温度荷载没给 alpha、材料也没有 elastic.alpha：派生必须拒绝（不猜材料 α）。
    materials: base.materials.map((material) => {
      const { alpha: _removed, ...elastic } = material.elastic
      return { ...material, elastic }
    }),
    patterns: base.patterns.map((pattern, index) =>
      index === 0
        ? {
            ...pattern,
            loads: [...pattern.loads, { kind: 'temperature', member: 2, dtUniform: 30 }],
          }
        : pattern,
    ),
  }
  const response = buildStateResponse('portal-frame', {
    workbench: { structAnalysis: { document: () => broken } },
  })
  assert.equal(typeof response.derivationError, 'string')
  assert.match(response.derivationError ?? '', /无法派生/)
  // 显示路径直接下发 v8 文档（joints 一等实体）。
  // 文档内容必须完整返回，用户才能修正（不再要求对象同一性）。
  assert.equal(response.projectDocument.formatVersion, FORMAT_VERSION)
  assert.equal(response.projectDocument.guid, broken.guid)
  assert.equal(response.projectDocument.materials.length, broken.materials.length)
  assert.ok(response.projectDocument.joints.length > 0)
  // 骨架可派生：提供仅供视口显示的骨架几何（缩放/显示可用），但 dofs 保持 0 且 derivationError 保留。
  assert.ok(response.members.length > 0, '骨架可派生时 members 给视口显示几何')
  assert.ok(response.nodes.length > 0, '骨架可派生时 nodes 给视口显示几何')
  assert.equal(response.dofs, 0, '无分析结果时 dofs 仍为 0，不假装可算')
  assert.equal(response.displayGeometryFallback, true)
  assert.ok(response.loadCases.includes('恒载'), '工况名从文档取，不依赖 IR')

  // 求解路径隔离验证：共享读路径 resolveCurrentDocument.derived 仍为 undefined，求解不会误拿兜底骨架 IR。
  const { resolveCurrentDocument } = await import('./current-document.ts')
  const resolved = resolveCurrentDocument(
    { structAnalysis: { document: () => broken } },
    'portal-frame',
  )
  assert.equal(resolved.derived, undefined, '兜底骨架几何绝不能进入共享派生槽')
  assert.ok(resolved.derivationError !== undefined)

  // 正常文档不带这两个键（旧响应逐位不变）。
  const okResponse = buildStateResponse('portal-frame')
  assert.equal('derivationError' in okResponse, false)
  assert.equal('displayGeometryFallback' in okResponse, false)
})

test('派生失败且骨架本身也无法派生：/api/state 仍降级为空几何而不抛错', () => {
  const base = buildWorkspace('portal-frame').document
  const firstMember = base.members[0]
  assert.ok(firstMember !== undefined)
  const dropJoint = firstMember.joints[0]
  const broken: ProjectDocumentV8 = {
    ...base,
    joints: base.joints.filter((joint) => joint.id !== dropJoint),
  }
  const response = buildStateResponse('portal-frame', {
    workbench: { structAnalysis: { document: () => broken } },
  })
  assert.equal(typeof response.derivationError, 'string')
  assert.deepEqual(response.members, [])
  assert.deepEqual(response.nodes, [])
  assert.deepEqual(response.restraints, [])
  assert.equal(response.dofs, 0)
  assert.equal('displayGeometryFallback' in response, false)
})

test('state：sectionSummaries 覆盖 v8 三族；体块截面只带材料引用（不伪造 parts / 派生量）', () => {
  const response = buildStateResponse('solid-block')
  const solid = response.sectionSummaries.find((section) => section.family === 'solid')
  assert.ok(solid, '体块工作区必须把 solidSections 带进 sectionSummaries')
  assert.equal(solid.id, 'sec-1')
  assert.equal(solid.name, '体块 C30')
  assert.equal(solid.kind, 'uniform')
  // 体块没有 parts / 厚度 / 派生量；材料是它唯一的内容。
  assert.deepEqual(solid.parts, [])
  assert.deepEqual(solid.materialIds, ['mat-1'])
  assert.equal(solid.thickness, undefined)
  assert.equal(solid.derived, undefined)
  // 材料摘要同形给出，界面按 materialId 能找到名字。
  const material = response.materialSummaries.find((item) => item.id === 'mat-1')
  assert.ok(material)
  assert.equal(material.name, 'C30')
  assert.equal(material.kind, 'concrete')

  // 框架 / 面两族的摘要仍按 parts 给出（三族共用同一条摘要出口）。
  const portal = buildStateResponse('portal-frame')
  assert.ok(portal.sectionSummaries.some((section) => section.family === 'frame'))
  assert.ok(
    portal.sectionSummaries
      .filter((section) => section.family !== 'solid')
      .every((section) => section.parts.length > 0),
    '框架 / 面截面必须由 parts 描述几何',
  )
  const ids = portal.sectionSummaries.map((section) => section.id)
  assert.equal(new Set(ids).size, ids.length, '三族截面共用一个 id 空间，摘要里不得重号')

  // 索截面（P4-A）：材料 + 面积，没有 parts / 厚度 / 框架派生量。
  const cableResponse = buildStateResponse('cable-suspension')
  const cable = cableResponse.sectionSummaries.find((section) => section.family === 'cable')
  assert.ok(cable, '索工作区必须把 cableSections 带进 sectionSummaries')
  assert.equal(cable.family, 'cable')
  assert.deepEqual(cable.parts, [])
  assert.deepEqual(cable.materialIds, ['mat-2'])
  assert.ok(Math.abs((cable.area ?? 0) - Math.PI * 0.025 * 0.025) < 1e-12)
  assert.equal(cable.derived, undefined)
})
