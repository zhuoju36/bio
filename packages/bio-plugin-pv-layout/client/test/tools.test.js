import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createPvClientTools, PV_TOOL_NAMES } from '../tools.js'

function fakeSession(project = null, summary = null, issues = []) {
  const calls = []
  const writeOk = issues.length === 0
  return {
    calls,
    getState: () => ({ issues }),
    getProject: () => project,
    getSummary: () => summary,
    serializeProject: () => (project === null ? null : JSON.stringify(project)),
    async openText(text) {
      calls.push(['openText', text])
      return { ok: true }
    },
    async setRoofSizeMm(width, height) {
      calls.push(['setRoofSizeMm', width, height])
      return { ok: writeOk }
    },
    async setArrayBlock(patch) {
      calls.push(['setArrayBlock', patch])
      return { ok: writeOk }
    },
  }
}

test('M0 光伏工具注册 5 条、全部 pv 命名空间且写工具参数声明 required', () => {
  const tools = createPvClientTools({ session: fakeSession() })
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [
      PV_TOOL_NAMES.getProject,
      PV_TOOL_NAMES.exportProject,
      PV_TOOL_NAMES.importProject,
      PV_TOOL_NAMES.updateRoof,
      PV_TOOL_NAMES.updateArrayBlock,
    ],
  )
  for (const tool of tools) assert.equal(tool.namespace, 'pv')
  const roof = tools.find((tool) => tool.name === PV_TOOL_NAMES.updateRoof)
  assert.equal(roof.parameters.widthM.required, true)
  assert.equal(roof.parameters.heightM.required, true)
  const array = tools.find((tool) => tool.name === PV_TOOL_NAMES.updateArrayBlock)
  assert.equal(array.parameters.columns.required, true)
  assert.equal(array.parameters.rows.required, true)
  assert.equal(array.parameters.orientation.required, undefined)
  const importTool = tools.find((tool) => tool.name === PV_TOOL_NAMES.importProject)
  assert.equal(importTool.parameters.projectJson.required, true)
})

test('读工具无项目时返回可读失败，有项目时返回项目与摘要', async () => {
  const empty = createPvClientTools({ session: fakeSession() })
  const getTool = empty.find((tool) => tool.name === PV_TOOL_NAMES.getProject)
  const failed = await getTool.handler({})
  assert.equal(failed.ok, false)
  assert.match(failed.error, /没有有效/u)

  const project = { id: 'pv-1', name: '屋顶' }
  const summary = { moduleCount: 6, dcCapacityKWp: 3.3 }
  const tools = createPvClientTools({ session: fakeSession(project, summary) })
  const get = tools.find((tool) => tool.name === PV_TOOL_NAMES.getProject)
  assert.deepEqual((await get.handler({})).value, { project, summary })
})

test('写工具：m 换 mm、只提交阵列允许字段，并拒绝非法输入', async () => {
  const project = { id: 'pv-1', name: '屋顶' }
  const summary = { moduleCount: 6 }
  const session = fakeSession(project, summary)
  const tools = createPvClientTools({ session })
  const roof = tools.find((tool) => tool.name === PV_TOOL_NAMES.updateRoof)
  const array = tools.find((tool) => tool.name === PV_TOOL_NAMES.updateArrayBlock)

  const badRoof = await roof.handler({ widthM: 10, heightM: 0 })
  assert.equal(badRoof.ok, false)
  assert.equal(session.calls.length, 0)

  const goodRoof = await roof.handler({ widthM: 14, heightM: 9 })
  assert.equal(goodRoof.ok, true)
  assert.deepEqual(session.calls[0], ['setRoofSizeMm', 14000, 9000])

  await array.handler({ columns: 3, rows: 2, orientation: 'landscape', extra: 'ignored' })
  assert.deepEqual(session.calls[1], [
    'setArrayBlock',
    { columns: 3, rows: 2, orientation: 'landscape' },
  ])

  const badArray = await array.handler({ columns: 1.5, rows: 2 })
  assert.equal(badArray.ok, false)
})

test('校验失败时写工具返回问题清单，导入工具走同一会话', async () => {
  const issue = { code: 'pv-array-outside-roof', path: 'arrays[0]', message: '组件超出屋面' }
  const session = fakeSession({ id: 'pv-1' }, { moduleCount: 6 }, [issue])
  const tools = createPvClientTools({ session })
  const array = tools.find((tool) => tool.name === PV_TOOL_NAMES.updateArrayBlock)
  const failed = await array.handler({ columns: 2, rows: 2 })
  assert.equal(failed.ok, false)
  assert.deepEqual(failed.issues, [issue])

  const importTool = tools.find((tool) => tool.name === PV_TOOL_NAMES.importProject)
  const imported = await importTool.handler({ projectJson: '{"formatVersion":1}' })
  assert.equal(imported.ok, true)
  assert.deepEqual(session.calls.at(-1), ['openText', '{"formatVersion":1}'])
})

test('B3-M22：传输或 HTTP 失败时写工具透出 state.error 而非误导性校验文案', async () => {
  const networkError = '无法连接光伏项目接口：fetch failed'
  const session = {
    getState: () => ({ issues: [], error: networkError }),
    getProject: () => ({ id: 'pv-1' }),
    getSummary: () => ({ moduleCount: 6 }),
    serializeProject: () => '{"id":"pv-1"}',
    openText: async () => ({ ok: false }),
    setRoofSizeMm: async () => ({ ok: false }),
    setArrayBlock: async () => ({ ok: false }),
  }
  const tools = createPvClientTools({ session })

  const importTool = tools.find((tool) => tool.name === PV_TOOL_NAMES.importProject)
  const roofTool = tools.find((tool) => tool.name === PV_TOOL_NAMES.updateRoof)
  const arrayTool = tools.find((tool) => tool.name === PV_TOOL_NAMES.updateArrayBlock)

  const r1 = await importTool.handler({ projectJson: '{"formatVersion":1}' })
  assert.equal(r1.ok, false)
  assert.equal(r1.error, networkError)
  assert.equal(r1.issues, undefined)

  const r2 = await roofTool.handler({ widthM: 14, heightM: 9 })
  assert.equal(r2.ok, false)
  assert.equal(r2.error, networkError)
  assert.equal(r2.issues, undefined)

  const r3 = await arrayTool.handler({ columns: 3, rows: 2 })
  assert.equal(r3.ok, false)
  assert.equal(r3.error, networkError)
  assert.equal(r3.issues, undefined)
})
