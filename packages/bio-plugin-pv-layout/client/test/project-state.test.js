import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createDefaultPvProject, derivePvProject, parsePvProject } from '@building-in-one/bio-pv-core'

import {
  createPvProjectSession,
  isEditableOriginRectSurface,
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

test('B3-M22：本地失败路径递增 sequence，过期在途请求不会覆盖当前状态', async () => {
  const base = createDefaultPvProject({ id: 'pv-base', name: '基线' })
  const stale = createDefaultPvProject({ id: 'pv-stale', name: '过期' })
  const noRoofProject = { ...createDefaultPvProject({ id: 'pv-no-roof', name: '无屋面' }), roofs: [], arrays: [] }
  const noArrayProject = { ...createDefaultPvProject({ id: 'pv-no-arr', name: '无阵列' }), arrays: [] }

  async function runRace(initial, triggerLocalFail, expectedCode) {
    let resolveInFlight
    let call = 0
    const fetchImpl = async () => {
      call += 1
      if (call === 1 && initial !== null) {
        return response({ ok: true, project: initial, derived: derivePvProject(initial) })
      }
      return await new Promise((resolve) => {
        resolveInFlight = () =>
          resolve(response({ ok: true, project: stale, derived: derivePvProject(stale) }))
      })
    }
    const session = createPvProjectSession({ fetchImpl, newId: () => 'pv-test' })
    if (initial !== null) await session.inspectCandidate(initial)
    const pending = session.inspectCandidate(stale)
    const localResult = await triggerLocalFail(session)
    assert.equal(localResult.ok, false)
    assert.equal(session.getState().busy, false)
    assert.equal(session.getState().issues[0].code, expectedCode)
    resolveInFlight()
    await pending
    assert.equal(session.getProject(), initial)
    assert.equal(session.getState().issues[0].code, expectedCode)
  }

  await runRace(base, (s) => s.openText('{bad-json'), 'pv-json-invalid')
  await runRace(base, (s) => s.setRoofSizeMm(-100, 5000), 'pv-roof-size-invalid')
  await runRace(noRoofProject, (s) => s.setRoofSizeMm(10000, 8000), 'pv-roof-missing')
  await runRace(noArrayProject, (s) => s.setArrayBlock({ columns: 2 }), 'pv-array-missing')
})

test('B3-M23：setRoofSizeMm 拒绝覆盖非原点矩形或含孔洞屋面', async () => {
  const { fetchImpl } = makeFetch()
  const session = createPvProjectSession({ fetchImpl, newId: () => 'pv-test' })

  const lShape = createDefaultPvProject({ id: 'pv-l' })
  lShape.arrays = []
  lShape.roofs[0].surfaces[0].outline = [
    [0, 0],
    [10000, 0],
    [10000, 4000],
    [5000, 4000],
    [5000, 8000],
    [0, 8000],
  ]
  assert.equal(isEditableOriginRectSurface(lShape.roofs[0].surfaces[0]), false)
  assert.equal((await session.inspectCandidate(lShape)).ok, true)
  const lRes = await session.setRoofSizeMm(12000, 8000)
  assert.equal(lRes.ok, false)
  assert.equal(session.getState().issues[0].code, 'pv-roof-outline-unsupported')
  assert.equal(session.getProject().roofs[0].surfaces[0].outline.length, 6)

  const shifted = createDefaultPvProject({ id: 'pv-shifted' })
  shifted.arrays = []
  shifted.roofs[0].surfaces[0].outline = [
    [1000, 0],
    [15000, 0],
    [15000, 9000],
    [1000, 9000],
  ]
  assert.equal(isEditableOriginRectSurface(shifted.roofs[0].surfaces[0]), false)
  assert.equal((await session.inspectCandidate(shifted)).ok, true)
  const shiftRes = await session.setRoofSizeMm(14000, 9000)
  assert.equal(shiftRes.ok, false)
  assert.equal(session.getState().issues[0].code, 'pv-roof-outline-unsupported')

  const withHole = createDefaultPvProject({ id: 'pv-hole' })
  withHole.arrays = []
  withHole.roofs[0].surfaces[0].holes = [
    [
      [2000, 2000],
      [4000, 2000],
      [4000, 4000],
      [2000, 4000],
    ],
  ]
  assert.equal(isEditableOriginRectSurface(withHole.roofs[0].surfaces[0]), false)
  assert.equal((await session.inspectCandidate(withHole)).ok, true)
  const holeRes = await session.setRoofSizeMm(14000, 9000)
  assert.equal(holeRes.ok, false)
  assert.equal(session.getState().issues[0].code, 'pv-roof-outline-unsupported')

  const plain = createDefaultPvProject({ id: 'pv-plain' })
  assert.equal(isEditableOriginRectSurface(plain.roofs[0].surfaces[0]), true)
})
