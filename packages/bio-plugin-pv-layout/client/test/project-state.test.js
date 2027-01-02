import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createDefaultPvProject, derivePvProject, parsePvProject } from '@building-in-one/bio-pv-core'

import {
  createPvProjectSession,
  projectFileName,
  PV_PROJECT_SERVICE_ID,
} from '../project-state.js'

function response(json, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => json }
}

function makeFetch(initialProject = createDefaultPvProject()) {
  const calls = []
  async function fetchImpl(_endpoint, init) {
    const body = JSON.parse(init.body)
    calls.push(body)
    if (body.action === 'default') {
      const project = createDefaultPvProject({ id: body.id, name: body.name })
      return response({ ok: true, project, derived: derivePvProject(project) })
    }
    const parsed = parsePvProject(body.project)
    if (!parsed.ok) return response({ ok: false, issues: parsed.issues }, 422)
    return response({ ok: true, project: parsed.value, derived: derivePvProject(parsed.value) })
  }
  return { fetchImpl, calls, initialProject }
}

test('新建项目：默认动作返回归一化项目与摘要', async () => {
  const { fetchImpl, calls } = makeFetch()
  const session = createPvProjectSession({ fetchImpl, newId: () => 'pv-test' })
  const events = []
  const off = session.subscribe((state) => events.push(state))
  const result = await session.newProject()
  off()
  assert.equal(result.ok, true)
  assert.equal(calls[0].action, 'default')
  assert.equal(calls[0].id, 'pv-test')
  assert.equal(session.getProject().id, 'pv-test')
  assert.equal(session.getSummary().moduleCount, 18)
  assert.equal(session.getSummary().dcCapacityKWp, 9.9)
  assert.equal(events.at(-1).busy, false)
  assert.equal(PV_PROJECT_SERVICE_ID, 'pv.project.v1')
})

test('打开坏 JSON 或校验失败：保留旧项目并给出诊断', async () => {
  const { fetchImpl } = makeFetch()
  const session = createPvProjectSession({ fetchImpl, newId: () => 'pv-test' })
  await session.newProject()
  const before = session.getProject()

  const badJson = await session.openText('{oops')
  assert.equal(badJson.ok, false)
  assert.equal(session.getProject(), before)
  assert.equal(session.getState().issues[0].code, 'pv-json-invalid')

  const badProject = await session.openText(JSON.stringify({ ...before, formatVersion: 99 }))
  assert.equal(badProject.ok, false)
  assert.equal(session.getProject(), before)
  assert.equal(session.getState().issues.some((item) => item.code === 'pv-version-unsupported'), true)
})

test('缩小屋面而阵列越界：失败并保留上一个有效项目', async () => {
  const { fetchImpl } = makeFetch()
  const session = createPvProjectSession({ fetchImpl, newId: () => 'pv-test' })
  await session.newProject()
  const before = session.getProject()
  const result = await session.setRoofSizeMm(3000, 2000)
  assert.equal(result.ok, false)
  assert.equal(session.getProject(), before)
  assert.equal(session.getState().issues.some((item) => item.code === 'pv-array-outside-roof'), true)

  const names = projectFileName({ name: 'A/B:C 屋顶*?' })
  assert.equal(names.endsWith('.pv.json'), true)
  assert.equal(names.includes('/'), false)
  assert.equal(projectFileName({ name: '   ' }), 'pv-project.pv.json')
})

test('编辑第一组阵列：只提交允许字段，成功后更新摘要', async () => {
  const { fetchImpl, calls } = makeFetch()
  const session = createPvProjectSession({ fetchImpl, newId: () => 'pv-test' })
  await session.newProject()
  const result = await session.setArrayBlock({ columns: 4, rows: 2, rowGapMm: 450 })
  assert.equal(result.ok, true)
  const sent = calls.at(-1).project.arrays[0]
  assert.equal(sent.columns, 4)
  assert.equal(sent.rows, 2)
  assert.equal(sent.rowGapMm, 450)
  assert.equal(sent.orientation, 'portrait')
  assert.equal(session.getSummary().moduleCount, 8)
  assert.equal(session.getSummary().dcCapacityKWp, 4.4)
})

test('后发请求的响应才生效，过期响应不覆盖新状态', async () => {
  let resolveFirst
  let resolveSecond
  let call = 0
  const project = createDefaultPvProject({ id: 'pv-stale', name: '旧' })
  const newer = createDefaultPvProject({ id: 'pv-newer', name: '新' })
  const fetchImpl = async () => {
    call += 1
    if (call === 1) {
      return await new Promise((resolve) => {
        resolveFirst = () => resolve(response({ ok: true, project, derived: derivePvProject(project) }))
      })
    }
    return await new Promise((resolve) => {
      resolveSecond = () => resolve(response({ ok: true, project: newer, derived: derivePvProject(newer) }))
    })
  }
  const session = createPvProjectSession({ fetchImpl, newId: () => 'pv-test' })
  const first = session.inspectCandidate(project)
  const second = session.inspectCandidate(newer)
  resolveSecond()
  await second
  resolveFirst()
  await first
  assert.equal(session.getProject().id, 'pv-newer')
})

test('没有 fetch 时给出可读错误且不崩', async () => {
  const session = createPvProjectSession({ fetchImpl: null, newId: () => 'pv-test' })
  const result = await session.newProject()
  assert.equal(result.ok, false)
  assert.match(session.getState().error, /fetch/u)
})
