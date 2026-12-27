/**
 * AI 项目权限客户端状态机（ADR-0084）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createPermissionManager } from '../permission-client.js'

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }
}

function projectState(projectId, level = 'edit', extra = {}) {
  return {
    ok: true,
    projectId,
    kind: 'project',
    level,
    canSetLevel: true,
    persisted: extra.persisted === true,
  }
}

test('refresh：按当前项目读取，默认 L1 且可保存', async () => {
  const calls = []
  const manager = createPermissionManager({
    getProjectId: () => 'proj-a',
    fetch: async (url, init) => {
      calls.push({ url, init })
      return jsonResponse(200, projectState('proj-a', 'edit'))
    },
  })
  const state = await manager.refresh()
  assert.equal(state.loaded, true)
  assert.equal(state.projectId, 'proj-a')
  assert.equal(state.kind, 'project')
  assert.equal(state.level, 'edit')
  assert.equal(state.canSetLevel, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/ai/permission?projectId=proj-a')
  assert.deepEqual(calls[0].init.headers, { accept: 'application/json' })
})

test('setLevel：POST 当前项目级别并更新状态，订阅者收到新级别', async () => {
  const calls = []
  const seen = []
  let level = 'edit'
  const manager = createPermissionManager({
    getProjectId: () => 'proj-a',
    fetch: async (url, init) => {
      calls.push({ url, init })
      if (init?.method === 'POST') {
        const body = JSON.parse(init.body)
        level = body.level
        return jsonResponse(200, projectState('proj-a', level, { persisted: true }))
      }
      return jsonResponse(200, projectState('proj-a', level))
    },
  })
  manager.subscribe((state) => seen.push(state.level))
  await manager.refresh()
  const saved = await manager.setLevel('project')
  assert.equal(saved.level, 'project')
  assert.equal(saved.persisted, true)
  assert.equal(manager.getLevel(), 'project')
  const post = calls.find((call) => call.init?.method === 'POST')
  assert.ok(post)
  assert.equal(post.url, '/api/ai/permission')
  assert.deepEqual(JSON.parse(post.init.body), { projectId: 'proj-a', level: 'project' })
  assert.ok(seen.includes('project'))
})

test('项目切换：立即回落 L1/未加载，旧项目的 L2 不会带过去；过期响应被丢弃', async () => {
  let projectId = 'proj-a'
  let releaseSecond
  const second = new Promise((resolve) => {
    releaseSecond = resolve
  })
  let request = 0
  const manager = createPermissionManager({
    getProjectId: () => projectId,
    fetch: async () => {
      request += 1
      if (request === 1) return jsonResponse(200, projectState('proj-a', 'project'))
      return second
    },
  })
  await manager.refresh()
  assert.equal(manager.getLevel(), 'project')

  projectId = 'proj-b'
  const pending = manager.refresh()
  const during = manager.snapshot()
  assert.equal(during.projectId, 'proj-b')
  assert.equal(during.level, 'edit')
  assert.equal(during.loaded, false)
  assert.equal(during.level === 'project', false, '新项目在响应前不得沿用旧 L2')

  releaseSecond(jsonResponse(200, projectState('proj-b', 'read')))
  const after = await pending
  assert.equal(after.projectId, 'proj-b')
  assert.equal(after.level, 'read')
})

test('夹具 / 无项目：不可设置，setLevel 抛出可读错误', async () => {
  const manager = createPermissionManager({
    getProjectId: () => 'portal-frame',
    fetch: async () =>
      jsonResponse(200, {
        ok: true,
        projectId: 'portal-frame',
        kind: 'fixture',
        level: 'edit',
        canSetLevel: false,
        reason: '演示夹具不是磁盘项目',
      }),
  })
  const state = await manager.refresh()
  assert.equal(state.kind, 'fixture')
  assert.equal(state.canSetLevel, false)
  assert.equal(state.reason, '演示夹具不是磁盘项目')
  await assert.rejects(() => manager.setLevel('project'), /只有磁盘项目/)
})

test('保存失败：保留旧级别、记录错误并让调用方知道', async () => {
  const manager = createPermissionManager({
    getProjectId: () => 'proj-a',
    fetch: async (_url, init) => {
      if (init?.method === 'POST') {
        return jsonResponse(400, {
          error: { code: 'ai-permission-project-only', message: '只有磁盘项目可以设置' },
        })
      }
      return jsonResponse(200, projectState('proj-a', 'edit'))
    },
  })
  await manager.refresh()
  await assert.rejects(() => manager.setLevel('project'), /只有磁盘项目可以设置/)
  const state = manager.snapshot()
  assert.equal(state.level, 'edit')
  assert.match(state.error, /只有磁盘项目可以设置/)
  assert.equal(state.saving, false)
})

test('读取失败：默认 L1，不假装加载成功', async () => {
  const manager = createPermissionManager({
    getProjectId: () => 'proj-a',
    fetch: async () => ({
      ok: false,
      status: 404,
      json: async () => ({ error: { message: '未知的工作区' } }),
    }),
  })
  const state = await manager.refresh()
  assert.equal(state.level, 'edit')
  assert.equal(state.loaded, true)
  assert.match(state.error, /未知的工作区/)
})
