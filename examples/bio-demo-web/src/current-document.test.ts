/**
 * `resolveCurrentDocument()` 与 `DocumentSession` 的纯函数契约。
 *
 * 要锁住的是这次修复的**唯一判据**：`/api/state` 与 `/api/solve` 看的文档，
 * 必须是"工作台当前那份"；只有工作台没有当前工作区的文档时才退回夹具。
 *
 * 这里不启动 HTTP，也不碰求解器：`resolveCurrentDocument` 只回答"用哪份文档、
 * 属于哪个工作区"，归属判断由 `DocumentSession` 记（工作区切换不能把上一份
 * 生成文档留在画布上）。旧的 `currentDocument` 别名（不判归属）已删除。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { newGuid } from '@building-in-one/bio-core'

import {
  DocumentSession,
  UnknownWorkspaceError,
  readWorkbenchDocument,
  resolveCurrentDocument,
} from './current-document.ts'
import { buildWorkspace } from './model.ts'

/** 一个只提供 `document()` 的"工作台出口"（与 `ctx.structAnalysis` 的结构子集同形）。 */
function workbenchWith(document: () => ProjectDocumentV8): {
  readonly structAnalysis: { readonly document: () => ProjectDocumentV8 }
} {
  return { structAnalysis: { document } }
}

/** 造一份"工作台里已打开"的文档（这里直接用夹具正文，内容不重要）。 */
function openedDocument(): ProjectDocumentV8 {
  return buildWorkspace('portal-frame').document
}

/* ─────────────────────────── 三种输入 ─────────────────────────── */

test('resolveCurrentDocument：工作台有文档 → 用它，来源是 workbench', () => {
  const document = openedDocument()
  const snapshot = resolveCurrentDocument(workbenchWith(() => document), 'plate')
  assert.equal(snapshot.document, document, '工作台文档必须原样返回（不重新装配夹具）')
  assert.equal(snapshot.origin, 'workbench')
})

test('resolveCurrentDocument：工作台文档是深副本，调用方可以安全序列化', () => {
  // 工作台 `document()` 的契约就是深副本；这里用一个"怎么改都不影响源"的出口
  // 模拟它，确认读路径不额外缓存/共享引用。
  const source = openedDocument()
  const snapshot = resolveCurrentDocument(workbenchWith(() => structuredClone(source)), 'portal-frame')
  assert.notEqual(snapshot.document, source, '出口给的是深副本，不是同一个对象')
  // 断言说明：只为验证"改返回值不会回写源文档"；ProjectDocument.name 在类型上只读，
  // 这里故意绕过类型去改副本——正是 `document()` 深副本承诺要挡住的那类误用。
  ;(snapshot.document as { name: string }).name = '改过'
  assert.notEqual(source.name, '改过', '改副本不能改到工作台里的文档')
})

test('resolveCurrentDocument：工作台没有文档 → 按 workspace 取夹具，来源是 fixture', () => {
  // `document()` 抛错 = 尚未打开文档（工作台的真实行为）；不是需要上报的异常。
  const ctx = workbenchWith(() => {
    throw new Error('还没有打开项目文档：请先调用 open()。')
  })
  const snapshot = resolveCurrentDocument(ctx, 'plate')
  assert.equal(snapshot.origin, 'fixture')
  assert.equal(snapshot.document.name, buildWorkspace('plate').document.name)
  assert.ok(snapshot.document.members.length > 0)
})

test('resolveCurrentDocument：工作区未知 → UnknownWorkspaceError（调用方转 400）', () => {
  assert.throws(
    () => resolveCurrentDocument(undefined, 'no-such-workspace'),
    UnknownWorkspaceError,
  )
  assert.throws(
    () => resolveCurrentDocument(undefined, 'no-such-workspace'),
    /未知工作区：no-such-workspace/,
  )
})

test('readWorkbenchDocument：未打开 / 没装工作台都返回 undefined，不抛', () => {
  assert.equal(readWorkbenchDocument(undefined), undefined)
  assert.equal(
    readWorkbenchDocument(
      workbenchWith(() => {
        throw new Error('还没有打开项目文档')
      }),
    ),
    undefined,
  )
  const document = openedDocument()
  assert.equal(readWorkbenchDocument(workbenchWith(() => document)), document)
})

/* ───────────────────── 归属：谁的工作区、从哪来 ───────────────────── */

test('resolveCurrentDocument：夹具路径登记的 guid 能把"宿主打开的那份"认回工作区', () => {
  const session = new DocumentSession()
  const fixture = resolveCurrentDocument(undefined, 'plate', {}, session)
  assert.equal(fixture.origin, 'fixture')
  assert.equal(session.isFixtureDocument(fixture.document), true)

  // 宿主把 /api/state 的正文原样 POST 回 /api/struct/open。
  session.recordOpen(undefined, fixture.document)
  assert.deepEqual(session.active, { workspaceId: 'plate', origin: 'fixture' })

  // 之后同一工作区的 /api/state 仍读工作台里的那份（内容就是夹具），来源 fixture。
  const again = resolveCurrentDocument(
    workbenchWith(() => fixture.document),
    'plate',
    {},
    session,
  )
  assert.equal(again.origin, 'fixture')
  assert.equal(again.document.guid, fixture.document.guid)
})

test('resolveCurrentDocument：工作台文档属于别的工作区 → 退回请求工作区的夹具', () => {
  const session = new DocumentSession()
  const generated = buildWorkspace('portal-frame').document
  session.recordOpen(undefined, generated) // 外部文档：来源 workbench、工作区未知
  session.noteOpened(generated, 'portal-frame')

  const ctx = workbenchWith(() => generated)
  const plate = resolveCurrentDocument(ctx, 'plate', {}, session)
  assert.equal(plate.origin, 'fixture', 'plate 不能被 portal-frame 的文档顶替')
  assert.equal(plate.document.name, buildWorkspace('plate').document.name)
  assert.notEqual(plate.document.guid, generated.guid)

  // 请求的正是工作台当前工作区 → 用工作台文档。
  const portal = resolveCurrentDocument(ctx, 'portal-frame', {}, session)
  assert.equal(portal.origin, 'workbench')
  assert.equal(portal.document.guid, generated.guid)
})

test('resolveCurrentDocument：没有会话时按"工作台有文档就用它"（简单规则，供测试/单进程）', () => {
  const document = openedDocument()
  const resolved = resolveCurrentDocument(workbenchWith(() => document), 'portal-frame')
  assert.equal(resolved.origin, 'workbench')
  assert.equal(resolved.document.guid, document.guid)
  assert.ok(resolved.derived !== undefined, 'Workbench 路径也必须有派生结果')
  assert.ok(resolved.derived.model.nodes.length > 0, 'Workbench 路径也必须派生一次')
})

test('resolveCurrentDocument：未知工作区报可操作错误，不返回半份结果', () => {
  assert.throws(
    () => resolveCurrentDocument(undefined, 'no-such-workspace'),
    UnknownWorkspaceError,
  )
})

/* ───────────────────────── 撤销点：捕获与清空 ───────────────────────── */

test('recordOpen：替换成另一份文档 → 留下撤销点；同一份重开不吃掉撤销点', () => {
  const session = new DocumentSession()
  const fixture = resolveCurrentDocument(undefined, 'portal-frame', {}, session)
  session.recordOpen(undefined, fixture.document)

  const generated = buildWorkspace('cantilever').document
  session.recordOpen(fixture.document, generated)
  assert.equal(session.undoAvailable, true)
  assert.deepEqual(session.active, { workspaceId: 'portal-frame', origin: 'workbench' })

  const entry = session.takeUndo()
  assert.ok(entry !== undefined)
  assert.equal(entry.origin, 'fixture', '撤销点记的是被替换掉那份文档的来源')
  assert.equal(entry.document.guid, fixture.document.guid)
  assert.equal(entry.workspaceId, 'portal-frame')

  // 放回后再"重开同一份"：撤销点必须原样保留。
  session.pushUndo(entry)
  session.recordOpen(generated, generated)
  const kept = session.takeUndo()
  assert.equal(kept?.document.guid, fixture.document.guid, '同一份文档重开不该覆盖撤销点')
})

test('recordOpen：打开夹具 = 切工作区，不留撤销点', () => {
  const session = new DocumentSession()
  const generated = buildWorkspace('cantilever').document
  session.noteOpened(generated, 'portal-frame')
  session.captureUndo(buildWorkspace('portal-frame').document)
  assert.equal(session.undoAvailable, true)

  const plate = resolveCurrentDocument(undefined, 'plate', {}, session)
  session.recordOpen(generated, plate.document)
  assert.equal(session.undoAvailable, false, '切工作区不是"替换模型"，Ctrl+Z 不该撤回去')
  assert.deepEqual(session.active, { workspaceId: 'plate', origin: 'fixture' })
})

test('restore：撤销成功后归属回到撤销点记录的工作区/来源', () => {
  const session = new DocumentSession()
  const fixture = resolveCurrentDocument(undefined, 'portal-frame', {}, session)
  session.recordOpen(undefined, fixture.document)

  const generated = buildWorkspace('cantilever').document
  session.recordOpen(fixture.document, generated)
  const entry = session.takeUndo()
  assert.ok(entry !== undefined)
  session.restore(entry)

  assert.deepEqual(session.active, { workspaceId: 'portal-frame', origin: 'fixture' })
  assert.equal(session.originFor('portal-frame'), 'fixture')
  assert.equal(session.originFor('plate'), undefined)
})

test('夹具 guid 表有上限：长跑进程不会无限记住历史夹具文档', () => {
  const session = new DocumentSession()
  const keep = buildWorkspace('portal-frame').document
  session.rememberFixture('portal-frame', keep)
  // 造出比上限更多的夹具（每次都是新 guid）；模板复用，避免每轮重新装配模型。
  const template = buildWorkspace('plate').document
  for (let index = 0; index < DocumentSession.MAX_REMEMBERED_FIXTURES + 10; index += 1) {
    session.rememberFixture('plate', { ...template, guid: newGuid() })
  }
  assert.equal(session.isFixtureDocument(keep), false, '最旧条目应被淘汰')
})

test('isSameWorkspaceOpen：同一工作区重开为 true（刷新保留锁）；换工作区/没给 workspace 为 false', () => {
  const session = new DocumentSession()
  const portal = resolveCurrentDocument(undefined, 'portal-frame', {}, session)
  assert.equal(session.isSameWorkspaceOpen('portal-frame'), false, '还没打开任何文档')

  session.recordOpen(undefined, portal.document, 'portal-frame')
  assert.equal(session.isSameWorkspaceOpen('portal-frame'), true, '刷新重开同一工作区必须能识别')
  assert.equal(session.isSameWorkspaceOpen('cantilever'), false, '换了工作区不能当刷新')
  assert.equal(session.isSameWorkspaceOpen(undefined), false, '调用方没表达工作区时不猜')

  // 夹具工作区由 guid 反查；即使 open 没传 workspaceId，也能识别归属。
  const plate = resolveCurrentDocument(undefined, 'plate', {}, session)
  session.recordOpen(undefined, plate.document)
  assert.equal(session.isSameWorkspaceOpen('plate'), true)
  assert.equal(session.isSameWorkspaceOpen('portal-frame'), false)
})

/* ───────────────────── 文档身份：路径 / 工作区 / 保存 ───────────────────── */

test('身份：还没打开文档 → null（不是空身份）', () => {
  const session = new DocumentSession()
  assert.equal(session.documentIdentity(), null)
})

test('身份：按路径打开 → file + realpath 后的路径；工作区打开清空 sourcePath', () => {
  const session = new DocumentSession()
  const opened = buildWorkspace('portal-frame').document
  session.recordOpen(undefined, opened, 'portal-frame', {
    clear: true,
    sourcePath: '/tmp/file-io/project.bio.json',
    sourceName: '项目.bio.json',
  })
  assert.deepEqual(session.documentIdentity(), {
    kind: 'file',
    path: '/tmp/file-io/project.bio.json',
    name: '项目.bio.json',
    workspaceId: 'portal-frame',
  })
  // 没有显式名字时用 basename，不把绝对路径当名字。
  session.recordOpen(undefined, opened, 'portal-frame', {
    clear: true,
    sourcePath: '/tmp/file-io/another.bio.json',
  })
  assert.deepEqual(session.documentIdentity(), {
    kind: 'file',
    path: '/tmp/file-io/another.bio.json',
    name: 'another.bio.json',
    workspaceId: 'portal-frame',
  })

  // 换工作区 / 替换文档：sourcePath 必须清掉，否则保存会写回上一份文件。
  const other = { ...opened, guid: newGuid() }
  session.recordOpen(opened, other, 'portal-frame')
  assert.deepEqual(session.documentIdentity(), { kind: 'workspace', workspaceId: 'portal-frame' })

  // 夹具文档按 guid 认回工作区，同样是 workspace 身份。
  const plate = resolveCurrentDocument(undefined, 'plate', {}, session)
  session.recordOpen(other, plate.document)
  assert.deepEqual(session.documentIdentity(), { kind: 'workspace', workspaceId: 'plate' })
})

test('身份：保存成功后切到新路径；撤销恢复内容不丢文件身份', () => {
  const session = new DocumentSession()
  const first = buildWorkspace('portal-frame').document
  session.recordOpen(undefined, first, 'portal-frame', {
    clear: true,
    sourcePath: '/tmp/file-io/a.bio.json',
  })
  session.noteSavedFile('/tmp/file-io/b.bio.json')
  assert.deepEqual(session.documentIdentity(), {
    kind: 'file',
    path: '/tmp/file-io/b.bio.json',
    name: 'b.bio.json',
    workspaceId: 'portal-frame',
  })

  // 一次编辑 → 撤销恢复的是同一份文档的旧内容，文件身份跟着文档走。
  session.recordStep('编辑模型', first)
  const entry = session.takeUndo()
  assert.ok(entry !== undefined)
  session.restore(entry)
  assert.deepEqual(session.documentIdentity(), {
    kind: 'file',
    path: '/tmp/file-io/b.bio.json',
    name: 'b.bio.json',
    workspaceId: 'portal-frame',
  })
})

test('身份：显式路径来源优先于夹具 guid 反查（下载的夹具 JSON 再打开仍是 file）', () => {
  const session = new DocumentSession()
  // 先让会话记住这个夹具 guid（模拟 /api/state 发出过这份文档）。
  const fixture = resolveCurrentDocument(undefined, 'portal-frame', {}, session)
  session.recordOpen(undefined, fixture.document, undefined, {
    clear: true,
    sourcePath: '/tmp/file-io/downloaded-fixture.bio.json',
  })
  const identity = session.documentIdentity()
  assert.equal(identity?.kind, 'file', '用户明确打开的是文件，不能按夹具归属吞掉路径')
  assert.equal(identity?.path, '/tmp/file-io/downloaded-fixture.bio.json')
})

test('身份：保存到磁盘项目目录内时显式合并 workspaceId（文件路径身份保留）', () => {
  const session = new DocumentSession()
  const document = buildWorkspace('portal-frame').document
  session.recordOpen(undefined, document, undefined, {
    clear: true,
    sourcePath: '/tmp/file-io/root/proj/a.bio.json',
  })
  session.noteSavedFile('/tmp/file-io/root/proj/b.bio.json', 'b.bio.json', 'root:proj')
  assert.deepEqual(session.documentIdentity(), {
    kind: 'file',
    path: '/tmp/file-io/root/proj/b.bio.json',
    name: 'b.bio.json',
    workspaceId: 'root:proj',
  })
})
