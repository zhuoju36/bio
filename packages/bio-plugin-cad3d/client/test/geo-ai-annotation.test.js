/**
 * 阶段 5 收尾：三维标注的 AI 工具契约（`cad.create_annotation` / `cad.update_objects.text`）。
 *
 * 文档层 `createAnnotation` 与写闸门已由 `bio-geo-model` 的
 * `annotation-store.test.ts` + `geo-api.test.ts` 覆盖；这里只钉**工具表到会话**这一段：
 *  - 4 种 kind 各自发什么 `createBatch` 请求体（坐标端点先建点、试算 id 后引用；
 *    只给点 id 时不重复建点）；整批一条 undo；
 *  - 缺 text / 未知 kind / 缺端点…各自返回稳定 `code`，且**零请求**；
 *  - 读回：`cad.list_objects` 对注释对象带关键字段，`cad.get_state` 的 `byKind` 有计数；
 *  - 改文字：`cad.update_objects` 的 `text` 补丁原样进 `updateBatch`，读回一致；
 *  - 删除：既有 `cad.delete_objects` 能删注释（脚本事务一条 undo）。
 *
 * 不加载 DOM / three，可在 Node 里直接跑。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createCadClientTools } from '../geo-ai-client-tools.js'

const HISTORY = { canUndo: true, canRedo: false, depth: 1, undoLabel: '批量创建几何对象' }

function makeDocument(objects = [], counters = {}) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: {
      point: 0,
      curve: 0,
      surface: 0,
      mesh: 0,
      annotation: 0,
      layer: 1,
      block: 0,
      ...counters,
    },
    objects,
  }
}

function pointObject(id, point) {
  return { kind: 'point', id, layerId: 'ly-1', point: [...point] }
}

/**
 * 会**真的把创建/更新写进文档**的假会话：这样“创建 → 读回 → 改文字 → 再读回”
 * 能在同一个用例里走完整条链，而不是只断言请求体。
 *
 * id 分配规则与 `bio-geo` 的 `nextGeoObjectId` 同口径（点 `pt-N`、四族注释共用
 * `an-N`）；这里只实现本组工具用到的 kind。
 */
function createMockSession({ document = makeDocument() } = {}) {
  const calls = []
  const counters = { ...document.counters }
  const state = {
    document,
    loaded: true,
    selectedIds: [],
    selectedId: null,
    history: { ...HISTORY },
  }

  const pushObject = (input) => {
    if (input.kind === 'point') {
      counters.point += 1
      const id = `pt-${counters.point}`
      state.document = {
        ...state.document,
        counters: { ...state.document.counters, point: counters.point },
        objects: [...state.document.objects, { kind: 'point', id, layerId: 'ly-1', point: [...input.point] }],
      }
      return id
    }
    counters.annotation += 1
    const id = `an-${counters.annotation}`
    state.document = {
      ...state.document,
      counters: { ...state.document.counters, annotation: counters.annotation },
      objects: [...state.document.objects, { ...input, id, layerId: 'ly-1' }],
    }
    return id
  }

  const bumpHistory = (label) => {
    state.history = {
      ...state.history,
      depth: state.history.depth + 1,
      undoLabel: label,
    }
  }

  return {
    calls,
    state,
    getState: () => state,
    async createBatch(payloads) {
      calls.push({ method: 'createBatch', payloads })
      const ids = payloads.map((payload) => pushObject(payload))
      bumpHistory('批量创建几何对象')
      return { ok: true, ids, document: state.document, history: state.history }
    },
    async updateBatch(patches) {
      calls.push({ method: 'updateBatch', patches })
      const byId = new Map(patches.map((entry) => [entry.id, entry.patch]))
      state.document = {
        ...state.document,
        objects: state.document.objects.map((object) =>
          byId.has(object.id) ? { ...object, ...byId.get(object.id) } : object,
        ),
      }
      bumpHistory('批量更新几何对象')
      return {
        ok: true,
        ids: patches.map((entry) => entry.id),
        document: state.document,
        history: state.history,
      }
    },
    async script(actions) {
      calls.push({ method: 'script', actions })
      const deleted = []
      for (const action of actions) {
        if (action.op !== 'delete') continue
        for (const id of action.ids ?? []) deleted.push(id)
      }
      const remove = new Set(deleted)
      state.document = {
        ...state.document,
        objects: state.document.objects.filter((object) => !remove.has(object.id)),
      }
      bumpHistory('删除几何对象')
      return {
        ok: true,
        ids: [],
        results: actions.map((action) => ({ op: action.op, ids: [...(action.ids ?? [])] })),
        document: state.document,
        history: state.history,
      }
    },
  }
}

function table(session) {
  const tools = createCadClientTools({ session })
  return { tools, byName: new Map(tools.map((tool) => [tool.name, tool])) }
}

async function call(byName, name, args) {
  const tool = byName.get(name)
  assert.ok(tool, `工具 ${name} 应存在`)
  return tool.handler(args ?? {})
}

/** 列表里按 id 找注释对象。 */
async function annotationOf(byName, id) {
  const all = await call(byName, 'cad.list_objects')
  assert.equal(all.ok, true)
  const row = all.value.objects.find((object) => object.id === id)
  assert.ok(row, `列表里应有 ${id}`)
  return row
}

/* ───────────────────────────── 工具表 ───────────────────────────── */

test('cad.create_annotation：在册、impact=reversible、kind 必填且枚举四族', () => {
  const { byName } = table(createMockSession())
  const tool = byName.get('cad.create_annotation')
  assert.ok(tool)
  assert.equal(tool.namespace, 'cad')
  assert.equal(tool.impact, 'reversible')
  assert.equal(tool.parameters.kind.required, true)
  assert.deepEqual(tool.parameters.kind.enum, ['linear-dimension', 'text', 'leader', 'level'])
  // 端点/文字按 kind 分派，schema 层不能统一标必填（否则四种 kind 会互相误伤）。
  assert.notEqual(tool.parameters.start?.required, true)
  assert.notEqual(tool.parameters.end?.required, true)
  assert.notEqual(tool.parameters.text?.required, true)
})

/* ───────────────────────────── 4 种 kind ───────────────────────────── */

test('linear-dimension：坐标端点同批建点再引用，整批一条 undo；读回端点/偏移', async () => {
  const session = createMockSession()
  const { byName } = table(session)
  const result = await call(byName, 'cad.create_annotation', {
    kind: 'linear-dimension',
    start: [0, 0, 0],
    end: [2, 0, 0],
  })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(session.calls[0].payloads, [
    { kind: 'point', point: [0, 0, 0] },
    { kind: 'point', point: [2, 0, 0] },
    { kind: 'linear-dimension', start: 'pt-1', end: 'pt-2', offset: [0, 0, 0.5] },
  ])
  assert.equal(result.value.annotationId, 'an-1')
  assert.equal(result.value.createdPoints, 2)
  assert.equal(result.value.history.depth, 2, '一次调用只产生一条 undo（mock 从 depth 1 起）')

  const row = await annotationOf(byName, 'an-1')
  assert.deepEqual(row, {
    id: 'an-1',
    kind: 'linear-dimension',
    layerId: 'ly-1',
    start: 'pt-1',
    end: 'pt-2',
    offset: [0, 0, 0.5],
  })
  const state = await call(byName, 'cad.get_state')
  assert.equal(state.value.byKind['linear-dimension'], 1)
  assert.equal(state.value.objectCount, 3)
})

test('linear-dimension：只给已有点 id 时不重复建点；offset 可显式给', async () => {
  const document = makeDocument(
    [pointObject('pt-1', [0, 0, 0]), pointObject('pt-2', [0, 3, 0])],
    { point: 2 },
  )
  const session = createMockSession({ document })
  const { byName } = table(session)
  const result = await call(byName, 'cad.create_annotation', {
    kind: 'linear-dimension',
    start: 'pt-1',
    end: 'pt-2',
    offset: [1, 0, 0],
  })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(session.calls[0].payloads, [
    { kind: 'linear-dimension', start: 'pt-1', end: 'pt-2', offset: [1, 0, 0] },
  ])
  assert.equal(result.value.createdPoints, 0)
  assert.deepEqual((await annotationOf(byName, 'an-1')).offset, [1, 0, 0])
})

test('text：position + text + rotation（度→弧度）+ height；读回文字/字高/旋转', async () => {
  const session = createMockSession()
  const { byName } = table(session)
  const result = await call(byName, 'cad.create_annotation', {
    kind: 'text',
    position: [1, 2, 3],
    text: '  入口 A  ',
    rotation: 90,
    height: 0.5,
  })
  assert.equal(result.ok, true, result.error)
  const payloads = session.calls[0].payloads
  assert.equal(payloads.length, 2)
  assert.deepEqual(payloads[0], { kind: 'point', point: [1, 2, 3] })
  assert.equal(payloads[1].kind, 'text')
  assert.equal(payloads[1].position, 'pt-1')
  assert.equal(payloads[1].text, '入口 A', '首尾空格按 UI 同口径裁掉')
  assert.equal(payloads[1].height, 0.5)
  assert.ok(Math.abs(payloads[1].rotation - Math.PI / 2) < 1e-12)

  const row = await annotationOf(byName, 'an-1')
  assert.equal(row.kind, 'text')
  assert.equal(row.position, 'pt-1')
  assert.equal(row.text, '入口 A')
  assert.equal(row.height, 0.5)
  assert.ok(Math.abs(row.rotation - Math.PI / 2) < 1e-12)
})

test('text：省略 height 用 0.25 m、省略 rotation 不写字段（与对话框同一默认值）', async () => {
  const session = createMockSession()
  const { byName } = table(session)
  const result = await call(byName, 'cad.create_annotation', {
    kind: 'text',
    position: [0, 0, 0],
    text: 'A',
  })
  assert.equal(result.ok, true, result.error)
  const payload = session.calls[0].payloads.at(-1)
  assert.deepEqual(payload, { kind: 'text', position: 'pt-1', text: 'A', height: 0.25 })
  assert.equal('rotation' in payload, false, '没给旋转角就不要凭空写 0（保持文档默认）')
})

test('leader：≥2 个顶点（坐标或点 id 混用）+ text + height；读回折线顶点', async () => {
  const document = makeDocument([pointObject('pt-1', [0, 0, 0])], { point: 1 })
  const session = createMockSession({ document })
  const { byName } = table(session)
  const result = await call(byName, 'cad.create_annotation', {
    kind: 'leader',
    points: ['pt-1', [1, 1, 0], [2, 0, 0]],
    text: '详图 A',
    height: 0.3,
  })
  assert.equal(result.ok, true, result.error)
  const payloads = session.calls[0].payloads
  assert.equal(payloads.length, 3, '只给坐标的两个顶点各建一个点')
  assert.deepEqual(payloads[0], { kind: 'point', point: [1, 1, 0] })
  assert.deepEqual(payloads[1], { kind: 'point', point: [2, 0, 0] })
  assert.deepEqual(payloads[2], {
    kind: 'leader',
    points: ['pt-1', 'pt-2', 'pt-3'],
    text: '详图 A',
    height: 0.3,
  })
  const row = await annotationOf(byName, 'an-1')
  assert.deepEqual(row.points, ['pt-1', 'pt-2', 'pt-3'])
  assert.equal(row.text, '详图 A')
  assert.equal(row.height, 0.3)
})

test('level：锚点 + 可选 text 写入 textOverride；省略 text 时自动显示标高值', async () => {
  const session = createMockSession()
  const { byName } = table(session)
  const withText = await call(byName, 'cad.create_annotation', {
    kind: 'level',
    position: [0, 0, 3],
    text: '±0.000',
  })
  assert.equal(withText.ok, true, withText.error)
  const payload = session.calls[0].payloads.at(-1)
  assert.deepEqual(payload, { kind: 'level', point: 'pt-1', textOverride: '±0.000' })
  const row = await annotationOf(byName, 'an-1')
  assert.equal(row.kind, 'level')
  assert.equal(row.point, 'pt-1')
  assert.equal(row.textOverride, '±0.000')

  const plain = await call(byName, 'cad.create_annotation', {
    kind: 'level',
    position: [0, 0, 4],
  })
  assert.equal(plain.ok, true, plain.error)
  assert.deepEqual(session.calls[1].payloads.at(-1), { kind: 'level', point: 'pt-2' })
  const plainRow = await annotationOf(byName, 'an-2')
  assert.equal(plainRow.textOverride, undefined)
})

/* ───────────────────────────── 错误码 ───────────────────────────── */

test('非法调用：未知 kind / 缺 text / 缺端点 / 缺锚点 / 缺引线点，各自错误码且零请求', async () => {
  const session = createMockSession()
  const { byName } = table(session)
  const cases = [
    ['未知 kind', { kind: 'dimension' }, 'annotation-kind-unknown'],
    ['text 缺文字', { kind: 'text', position: [0, 0, 0] }, 'annotation-text-missing'],
    ['leader 缺文字', { kind: 'leader', points: [[0, 0, 0], [1, 0, 0]] }, 'annotation-text-missing'],
    ['leader 缺 points', { kind: 'leader', text: 'A' }, 'annotation-points-missing'],
    ['leader 只给 1 个点', { kind: 'leader', points: [[0, 0, 0]], text: 'A' }, 'annotation-points-missing'],
    ['dimension 缺 start', { kind: 'linear-dimension', end: [1, 0, 0] }, 'annotation-endpoints-missing'],
    ['dimension 缺 end', { kind: 'linear-dimension', start: [0, 0, 0] }, 'annotation-endpoints-missing'],
    ['text 缺 position', { kind: 'text', text: 'A' }, 'annotation-position-missing'],
    ['level 缺 position', { kind: 'level', text: 'A' }, 'annotation-position-missing'],
    ['坏端点坐标', { kind: 'linear-dimension', start: [0, 0], end: [1, 0, 0] }, 'annotation-point-invalid'],
    ['坏点 id', { kind: 'text', position: 'pt-404', text: 'A' }, 'annotation-point-invalid'],
    ['坏 offset 长度', { kind: 'linear-dimension', start: [0, 0, 0], end: [1, 0, 0], offset: [0, 0] }, 'annotation-offset-invalid'],
    ['坏 height', { kind: 'text', position: [0, 0, 0], text: 'A', height: 0 }, 'annotation-height-invalid'],
    ['文字超长', { kind: 'text', position: [0, 0, 0], text: 'x'.repeat(513) }, 'annotation-text-too-long'],
    ['引线点重复', { kind: 'leader', points: ['pt-1', 'pt-1'], text: 'A' }, 'annotation-point-invalid'],
  ]
  const before = session.state.document
  for (const [label, args, code] of cases) {
    const result = await call(byName, 'cad.create_annotation', args)
    assert.equal(result.ok, false, `${label} 应失败`)
    assert.equal(result.code, code, `${label}：期望 ${code}，实际 ${result.code}（${result.error}）`)
    assert.match(result.error, new RegExp(`^${code}`), `${label} 的错误文本应带同一码`)
  }
  // 全部在客户端拦下：一个请求都没发，文档逐位没变。
  assert.equal(session.calls.length, 0)
  assert.equal(session.state.document, before)
})

test('参数形状错误：空/非字符串 text、非数字 rotation 由通用校验拦下（零请求）', async () => {
  const session = createMockSession()
  const { byName } = table(session)
  for (const [label, args] of [
    ['空文字', { kind: 'text', position: [0, 0, 0], text: '   ' }],
    ['非字符串 text', { kind: 'text', position: [0, 0, 0], text: 42 }],
    ['非数字 rotation', { kind: 'text', position: [0, 0, 0], text: 'A', rotation: 'x' }],
  ]) {
    const result = await call(byName, 'cad.create_annotation', args)
    assert.equal(result.ok, false, `${label} 应失败`)
    assert.match(result.error, /参数有误|应为非空字符串|应为有限数字/, `${label}：${result.error}`)
  }
  assert.equal(session.calls.length, 0)
})

test('引线顶点重复引用同一个已有点：annotation-points-duplicate 且零请求', async () => {
  const document = makeDocument([pointObject('pt-1', [0, 0, 0])], { point: 1 })
  const session = createMockSession({ document })
  const { byName } = table(session)
  const result = await call(byName, 'cad.create_annotation', {
    kind: 'leader',
    points: ['pt-1', 'pt-1'],
    text: 'A',
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'annotation-points-duplicate')
  assert.equal(session.calls.length, 0)
})

/* ───────────────────── 改文字：cad.update_objects.text ───────────────────── */

test('cad.update_objects：text 补丁整体替换文字/引线，读回一致（一次 updateBatch）', async () => {
  const session = createMockSession()
  const { byName } = table(session)
  const created = await call(byName, 'cad.create_annotation', {
    kind: 'text',
    position: [0, 0, 0],
    text: '入口',
  })
  assert.equal(created.ok, true, created.error)

  const changed = await call(byName, 'cad.update_objects', {
    ids: ['an-1'],
    patch: { text: '主入口' },
  })
  assert.equal(changed.ok, true, changed.error)
  assert.deepEqual(changed.value.changedFields, ['text'])
  assert.deepEqual(session.calls.at(-1).patches, [{ id: 'an-1', patch: { text: '主入口' } }])
  assert.equal((await annotationOf(byName, 'an-1')).text, '主入口')

  const leader = await call(byName, 'cad.create_annotation', {
    kind: 'leader',
    points: [[0, 0, 0], [1, 0, 0]],
    text: '详图 A',
  })
  assert.equal(leader.ok, true, leader.error)
  const leaderChanged = await call(byName, 'cad.update_objects', {
    ids: ['an-2'],
    patch: { text: '详图 B' },
  })
  assert.equal(leaderChanged.ok, true, leaderChanged.error)
  assert.equal((await annotationOf(byName, 'an-2')).text, '详图 B')
})

test('cad.update_objects：text 空/超长/目标不是 text|leader 都拒绝且零请求', async () => {
  const session = createMockSession()
  const { byName } = table(session)
  await call(byName, 'cad.create_annotation', { kind: 'text', position: [0, 0, 0], text: 'A' })
  await call(byName, 'cad.create_annotation', {
    kind: 'level',
    position: [0, 0, 1],
  })
  session.calls.length = 0

  // 形状错误走通用校验（与其它工具同一句“参数有误”）。
  for (const [label, args] of [
    ['空文字', { ids: ['an-1'], patch: { text: '  ' } }],
    ['非字符串', { ids: ['an-1'], patch: { text: 42 } }],
  ]) {
    const result = await call(byName, 'cad.update_objects', args)
    assert.equal(result.ok, false, `${label} 应失败`)
    assert.match(result.error, /参数有误/, `${label}：${result.error}`)
  }
  // 语义错误在 handler 里给稳定码。
  for (const [label, args, pattern] of [
    ['超长', { ids: ['an-1'], patch: { text: 'x'.repeat(513) } }, /cad-invalid-text/],
    ['标高不能改 text', { ids: ['an-2'], patch: { text: 'A' } }, /patch-text-unsupported/],
  ]) {
    const result = await call(byName, 'cad.update_objects', args)
    assert.equal(result.ok, false, `${label} 应失败`)
    assert.match(result.error, pattern, `${label}：${result.error}`)
  }
  assert.equal(session.calls.length, 0, '客户端先拦，零请求')
})

/* ───────────────────────────── 删除 ───────────────────────────── */

test('cad.delete_objects：能删注释（脚本事务，走既有删除通道）', async () => {
  const session = createMockSession()
  const { byName } = table(session)
  await call(byName, 'cad.create_annotation', { kind: 'text', position: [0, 0, 0], text: 'A' })
  const deleted = await call(byName, 'cad.delete_objects', { ids: ['an-1'] })
  assert.equal(deleted.ok, true, deleted.error)
  assert.deepEqual(deleted.value.deleted, ['an-1'])
  const list = await call(byName, 'cad.list_objects')
  assert.equal(list.value.objects.some((object) => object.id === 'an-1'), false)
})
