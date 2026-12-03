/**
 * 读路径解析（`resolveCurrentDocument`）的 revision 缓存契约。
 *
 * `/api/state`、`/api/solve` 都从这里取"当前文档 + 显示用 IR"。一次编辑后它们
 * 与 `/api/struct/state`、`workbench.derivedModel()` 共用同一份派生结果：
 *  - 文档没变（同一 revision）→ 命中缓存，**不派生、不克隆文档**；
 *  - 编辑 / 撤销 / 重做 / 换文档（revision 变）→ 重新派生，绝不返回旧 IR；
 *  - 工作台文档属于别的工作区 → 仍退回该工作区的夹具（缓存不能绕过归属判断）；
 *  - 服务面没有 revision 出口（旧替身/旧插件）→ 退回每次现算。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ProjectDocument } from '@building-in-one/bio-struct-analysis'

import { DocumentSession, resolveCurrentDocument } from './current-document.ts'
import type { WorkbenchDocumentContext, WorkbenchDocumentService } from './current-document.ts'
import { buildWorkspace } from './model.ts'
import { StructModelStore } from '@building-in-one/bio-struct-model'

interface StoreBackedWorkbench {
  readonly context: WorkbenchDocumentContext
  readonly store: StructModelStore
  readonly documentReads: () => number
  readonly derives: () => number
}

/**
 * 用**真实仓库**当工作台替身：`revision` 是 store 的全局唯一修订号，
 * `derivation()` 走 store 的真实派生（计数用）。
 *
 * 这样"编辑 / 撤销 / 重做 / 换文档换号"是 store 的真实语义，不是测试自己编的计数器。
 */
function storeBackedWorkbench(document: ProjectDocument): StoreBackedWorkbench {
  const store = new StructModelStore(document)
  let documentReads = 0
  let derives = 0
  const service: WorkbenchDocumentService = {
    document: () => {
      documentReads += 1
      return structuredClone(store.snapshot())
    },
    // 真实工作台的面：显示路径直接读 v7，不再经过 v6 投影 / 迁移。
    documentV7: () => structuredClone(store.documentV7()),
    revision: () => store.revision,
    derivation: () => {
      derives += 1
      return store.derive()
    },
  }
  return {
    context: { structAnalysis: service },
    store,
    documentReads: () => documentReads,
    derives: () => derives,
  }
}

/** 每个用例都新建仓库：store 的 revision 进程级唯一，派生缓存不会跨用例命中。 */
test('缓存：同一 revision 的两次解析只派生一次，命中时也不再克隆文档', () => {
  const workbench = storeBackedWorkbench(buildWorkspace('portal-frame').document)
  const first = resolveCurrentDocument(workbench.context, 'portal-frame')
  const second = resolveCurrentDocument(workbench.context, 'portal-frame')

  assert.equal(workbench.derives(), 1, '第二次必须命中派生缓存')
  assert.equal(workbench.documentReads(), 1, '命中时连深副本都不用做')
  assert.equal(second.derived, first.derived, '返回同一份 IR')
  assert.equal(second.document, first.document, '文档与 IR 是缓存里同一对')
  assert.equal(second.revision, first.revision)
})

test('缓存：编辑后 revision 变化 → 重新派生，不返回旧 IR', () => {
  const workbench = storeBackedWorkbench(buildWorkspace('portal-frame').document)
  const before = resolveCurrentDocument(workbench.context, 'portal-frame')
  workbench.store.addIsolatedNode([9, 9, 9])
  const after = resolveCurrentDocument(workbench.context, 'portal-frame')

  assert.notEqual(after.revision, before.revision, '编辑必须换修订号')
  assert.equal(workbench.derives(), 2, '编辑后必须重新派生')
  assert.notEqual(after.derived, before.derived, '不能把编辑前的 IR 当成当前答案')
})

test('缓存：撤销 / 重做各自换号并重新派生', () => {
  const workbench = storeBackedWorkbench(buildWorkspace('portal-frame').document)
  workbench.store.addIsolatedNode([9, 9, 9])
  const edited = resolveCurrentDocument(workbench.context, 'portal-frame')

  workbench.store.undo()
  const undone = resolveCurrentDocument(workbench.context, 'portal-frame')
  assert.notEqual(undone.revision, edited.revision)
  assert.equal(workbench.derives(), 2, '撤销后必须重新派生（不能复用编辑态的 IR）')

  workbench.store.redo()
  const redone = resolveCurrentDocument(workbench.context, 'portal-frame')
  assert.notEqual(redone.revision, undone.revision)
  assert.equal(workbench.derives(), 3, '重做后必须重新派生')
})

test('缓存：打开 / 替换文档（新仓库）后换号，返回新文档的 IR', () => {
  const first = storeBackedWorkbench(buildWorkspace('portal-frame').document)
  const before = resolveCurrentDocument(first.context, 'portal-frame')

  // "打开另一份文档"在实现里就是新建仓库（`StructModelStore.open` 换 store）。
  const replacement = buildWorkspace('cantilever').document
  const second = storeBackedWorkbench(replacement)
  const after = resolveCurrentDocument(second.context, 'portal-frame')

  assert.notEqual(after.revision, before.revision, '换文档必须换全局唯一的修订号')
  assert.equal(after.document.guid, replacement.guid)
  assert.notEqual(after.document.guid, before.document.guid)
  assert.equal(second.derives(), 1)
})

test('归属优先于缓存：工作台文档属于别的工作区时仍退回请求工作区的夹具', () => {
  const workbench = storeBackedWorkbench(buildWorkspace('portal-frame').document)
  const session = new DocumentSession()
  session.noteOpened(buildWorkspace('portal-frame').document, 'portal-frame')

  const plate = resolveCurrentDocument(workbench.context, 'plate', {}, session)
  assert.equal(plate.origin, 'fixture', '缓存不能把 portal-frame 的文档给 plate')
  assert.equal(
    plate.document.name,
    buildWorkspace('plate').document.name,
    'plate 拿到的必须是 plate 的夹具',
  )
  assert.equal(workbench.derives(), 0, '夹具不走工作台派生出口')
})

test('旧出口（没有 revision）退回每次现算，行为与改动前一致', () => {
  const store = new StructModelStore(buildWorkspace('portal-frame').document)
  const context: WorkbenchDocumentContext = {
    structAnalysis: {
      document: () => structuredClone(store.snapshot()),
      // 刻意不实现 revision / derivation：模拟旧插件与只提供 document() 的测试替身。
    },
  }
  const first = resolveCurrentDocument(context, 'portal-frame')
  const second = resolveCurrentDocument(context, 'portal-frame')
  assert.equal(first.origin, 'workbench')
  assert.equal(second.origin, 'workbench')
  assert.notEqual(first.derived, second.derived, '没有版本号就不缓存，每次现算')
})
