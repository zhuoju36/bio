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
} from '@zhuoju36/bio-struct-analysis'
import type { ProjectDocument } from '@zhuoju36/bio-struct-analysis'
import { StructWorkbench } from '@zhuoju36/bio-plugin-struct-workbench'
import { StructModelStore } from '@zhuoju36/bio-struct-model'

import { listWorkspaces } from './model.ts'
import { solveRequest } from './solve.ts'
import { buildStateResponse } from './state.ts'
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
function overTheWire(response: StateResponse): { projectDocument: ProjectDocument } {
  return JSON.parse(JSON.stringify(response)) as { projectDocument: ProjectDocument }
}

/** 内容层坏掉的文档：第一个材料的 E 为负（文件层字段全对）。 */
function withInvalidMaterial(document: ProjectDocument): ProjectDocument {
  return {
    ...document,
    materials: document.materials.map((material, index) =>
      index === 0 ? { ...material, E: -1 } : material,
    ),
  }
}

/* ─────────────────────── 完整文档：能反序列化 ─────────────────────── */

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
    assert.ok(response.projectDocument.members.length > 0, `${workspace.id} 没有构件`)
    assert.ok(response.projectDocument.sections.length > 0, `${workspace.id} 没有截面`)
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

  const sectionIds = new Set(document.sections.map((section) => section.id))
  const materialIds = new Set(document.materials.map((material) => material.id))
  for (const member of document.members) {
    // 截面 / 材料引用可缺省（变截面构件只有 `taper`，未指定材料的构件也合法），
    // 但**给出**的引用必须指向真实定义——悬空 id 在派生时才报错就太晚了。
    if (member.sectionId !== undefined) {
      assert.ok(sectionIds.has(member.sectionId), `构件 #${member.id} 引用了不存在的截面`)
    }
    if (member.materialId !== undefined) {
      assert.ok(materialIds.has(member.materialId), `构件 #${member.id} 引用了不存在的材料`)
    }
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

test('state：cantilever-v1 的正文已升级到当前版本，摘要保留 migratedFrom', () => {
  const response = buildStateResponse('cantilever-v1')
  assert.equal(response.document.migratedFrom, 1, '摘要要如实标注"由 v1 升级而来"')
  assert.equal(response.projectDocument.formatVersion, FORMAT_VERSION)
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
    attempt.documentIssues.some((issue) => issue.code === 'material-E-invalid'),
    `展示口径应指出坏在哪，实际：${JSON.stringify(attempt.documentIssues)}`,
  )

  // 前端不卡在白屏：快照里有文档（能画模型树）也有禁令与问题清单。
  const snapshot = buildStructSnapshot(workbench)
  assert.notEqual(snapshot.document, null)
  assert.equal(snapshot.analysisBlocked, true)
  assert.equal(snapshot.memberToElements, undefined, '禁止分析时不给派生映射')
  assert.ok(
    snapshot.documentIssues !== undefined &&
      snapshot.documentIssues.some((issue) => issue.code === 'material-E-invalid'),
  )

  // 求解入口仍然严格：宽松打开只用于编辑修复。
  await assert.rejects(solveRequest(workbench, { document: broken }), /material-E-invalid|文档不可自洽/)
})

test('state：未知工作区报可操作错误，不返回半份响应', () => {
  assert.throws(() => buildStateResponse('no-such-workspace'), /未知工作区：no-such-workspace/)
})
