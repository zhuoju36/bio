import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

import { DocumentSession } from './current-document.ts'
import {
  DEFAULT_SESSION_ID,
  HeadlessSessionManager,
  resolveRequestSessionId,
  type HeadlessSessionStateSnapshot,
} from './headless-sessions.ts'

function fakeDoc(guid: string): ProjectDocumentV8 {
  return { guid } as unknown as ProjectDocumentV8
}

test('resolveRequestSessionId：缺失返回 default，非法字符返回 400', () => {
  assert.deepEqual(resolveRequestSessionId({}), { ok: true, sessionId: DEFAULT_SESSION_ID })
  assert.deepEqual(resolveRequestSessionId({ 'x-bio-session-id': 'agent-a_1' }), {
    ok: true,
    sessionId: 'agent-a_1',
  })
  const bad = resolveRequestSessionId({ 'x-bio-session-id': '../escape' })
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.equal(bad.status, 400)
})

test('HeadlessSessionManager：多会话切换保存/恢复独立文档，求解中拒绝切换（409），删除回切 default', () => {
  let live: HeadlessSessionStateSnapshot = {
    documentSession: new DocumentSession(),
    structDocument: fakeDoc('doc-default'),
  }
  let busy = false
  const hooks = {
    isBusy: () => busy,
    captureCurrent: () => live,
    restoreTarget: (snap: HeadlessSessionStateSnapshot) => {
      live = snap
    },
  }

  const mgr = new HeadlessSessionManager(live.documentSession, { maxSessions: 3 })
  const s1 = mgr.create({ id: 'agent-1', label: '框架分析' })
  assert.equal(s1.ok, true)
  const s2 = mgr.create({ id: 'agent-2' })
  assert.equal(s2.ok, true)
  // 超出 maxSessions（default + agent-1 + agent-2 = 3）→ 409。
  const overflow = mgr.create({ id: 'agent-3' })
  assert.equal(overflow.ok, false)
  if (!overflow.ok) assert.equal(overflow.status, 409)

  // 切到 agent-1，打开独立文档 doc-1。
  const act1 = mgr.activate('agent-1', hooks)
  assert.equal(act1.ok, true)
  if (act1.ok) assert.equal(act1.switched, true)
  assert.equal(live.structDocument, undefined, '新会话初始应为空文档')
  live = { ...live, structDocument: fakeDoc('doc-1') }

  // 求解中不允许切走 → 409。
  busy = true
  const blocked = mgr.activate('agent-2', hooks)
  assert.equal(blocked.ok, false)
  if (!blocked.ok) assert.equal(blocked.code, 'session-solve-busy')
  busy = false

  // 切到 agent-2 再切回 agent-1 与 default，三者文档完全隔离。
  assert.equal(mgr.activate('agent-2', hooks).ok, true)
  assert.equal(live.structDocument, undefined)
  live = { ...live, structDocument: fakeDoc('doc-2') }

  assert.equal(mgr.activate('agent-1', hooks).ok, true)
  assert.equal(live.structDocument?.guid, 'doc-1')

  assert.equal(mgr.activate('default', hooks).ok, true)
  assert.equal(live.structDocument?.guid, 'doc-default')

  // 删除当前激活会话自动回切 default；默认会话不可删除。
  assert.equal(mgr.activate('agent-2', hooks).ok, true)
  const del2 = mgr.delete('agent-2', hooks)
  assert.equal(del2.ok, true)
  assert.equal(mgr.activeSessionId, 'default')
  assert.equal(live.structDocument?.guid, 'doc-default')

  const delDefault = mgr.delete('default', hooks)
  assert.equal(delDefault.ok, false)
  if (!delDefault.ok) assert.equal(delDefault.code, 'session-default-protected')
})
