/**
 * 「体块」面板（`mass-panel.js`，ADR-0066 M1）的 DOM 语义测试。
 *
 * 用最小 DOM 替身 + 假 fetch / 假 sceneMesh 跑**生产面板代码**，钉住用户操作：
 *
 *  - 体块下拉列出 `sceneMesh()` 的 bodyId（不伪造）；改业态/计容/窗墙比/切片
 *    开关 → 一次 `POST /api/geo/document`；
 *  - 标高增删、底标高/层高修改写回文档；
 *  - 轴网输入按逗号/空格解析，非数字**拒绝写入**并给可读原因；
 *  - 场景没有体块 / 没有三维视口时给明确提示，不装假按钮；
 *  - 窗墙比越界拒绝写入，不钳制。
 */

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

import { DOC_STORE_KEY, createDocumentStore, serializeDocStore } from '../semantics/document-store.js'
import { MASS_PANEL_ID, createMassPanel } from '../mass-panel.js'
import { createMassState } from '../mass-state.js'
import { collectElements, createStubDocument, findByData } from './dom-stub.js'
import { boxMesh } from './mesh-fixtures.js'

const PANEL_CONTEXT = {
  workspaceId: null,
  flash() {},
  region() {
    throw new Error('体块面板没有声明区域')
  },
  setData() {},
}

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

/** 假文档后端：GET 返回当前文档，POST /api/geo/document 替换 userStrings。 */
function createBackend({ userStrings = {} } = {}) {
  const document = { format: 'bio-arch', version: 6, objects: [], userStrings: clone(userStrings) }
  const posts = []
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    if (method === 'GET' && url === '/api/geo/state') {
      return jsonResponse({ ok: true, document: clone(document) })
    }
    if (method === 'POST' && url === '/api/geo/document') {
      const body = JSON.parse(init.body)
      document.userStrings = clone(body.userStrings)
      posts.push(body)
      return jsonResponse({ ok: true })
    }
    return jsonResponse({ ok: false }, 404)
  }
  return { document, posts, fetch: fetchImpl }
}

/** 假视口：`sceneMesh()` 只提供 bodyId；可模拟场景变化。 */
function createFakeViewport(bodyIds = ['body-1', 'body-2']) {
  let ids = [...bodyIds]
  const listeners = new Set()
  return {
    attached: true,
    sceneMesh() {
      return {
        lengthUnit: 'mm',
        meshes: ids.map((bodyId) => ({
          bodyId,
          positions: new Float32Array([0, 0, 0, 1000, 1000, 3000]),
          indices: new Uint32Array([0, 1, 0]),
        })),
      }
    },
    onSceneMeshChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setBodyIds(next) {
      ids = [...next]
      for (const listener of [...listeners]) listener({ kinds: ['geometry'] })
    },
    listenerCount() {
      return listeners.size
    },
  }
}

function createDocStoreFixture(initial) {
  const userStrings =
    initial === undefined
      ? {}
      : { [DOC_STORE_KEY]: serializeDocStore(initial) }
  return createBackend({ userStrings })
}

function mountPanel({ viewport = createFakeViewport(), initial } = {}) {
  const backend = createDocStoreFixture(initial)
  const store = createDocumentStore({ fetch: backend.fetch })
  const state = createMassState()
  const stubDocument = createStubDocument()
  const container = stubDocument.createElement('div')
  const panel = createMassPanel({ store, state, viewport })
  const unmount = panel.mount(container, PANEL_CONTEXT)
  return { backend, store, state, container, panel, unmount }
}

async function settle(rounds = 4) {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

/** 从文档里解析当前体块语义。 */
async function readDoc(harness) {
  const raw = harness.backend.document.userStrings[DOC_STORE_KEY]
  if (typeof raw !== 'string') return null
  const { parseDocStore } = await import('../semantics/document-store.js')
  const parsed = parseDocStore(raw)
  assert.equal(parsed.ok, true, `文档里的体块语义应可解析：${parsed.reason ?? ''}`)
  return parsed.value
}

function role(container, name) {
  const found = findByData(container, 'role', name)
  assert.ok(found.length > 0, `缺少 data-role="${name}"`)
  return found
}

function roleOne(container, name) {
  return role(container, name)[0]
}

afterEach(() => {
  // 每个用例在 finally 里卸载；这里只清全局（面板不写全局）。
})

test('装配面：面板 id / 三段 / 初始降级与摘要', async () => {
  const harness = mountPanel()
  try {
    assert.equal(MASS_PANEL_ID, 'bio-plugin-arch-mass.panel')
    assert.equal(harness.panel.id, MASS_PANEL_ID)
    assert.equal(harness.panel.slot, 'right')
    assert.equal(harness.panel.group, 'analysis')
    await settle()
    for (const section of ['levels', 'buildings', 'grids']) {
      assert.equal(
        collectElements(harness.container, (element) => element.dataset.section === section).length,
        1,
        `缺少 ${section} 段`,
      )
    }
    const summary = roleOne(harness.container, 'mass-summary')
    assert.match(summary.textContent, /文档还没有体块语义/)
    const levelsNote = roleOne(harness.container, 'mass-levels-note')
    assert.match(levelsNote.textContent, /还没有标高表/)
  } finally {
    harness.unmount()
    harness.store.dispose()
    harness.state.dispose()
  }
})

test('体块列表来自 sceneMesh().bodyId（不伪造），选择后显示未标注', async () => {
  const harness = mountPanel()
  try {
    await settle()
    const select = roleOne(harness.container, 'mass-building-select')
    const options = select.children.filter((child) => child.tagName === 'OPTION')
    assert.deepEqual(
      options.map((option) => option.value),
      ['', 'body-1', 'body-2'],
      '下拉 = 占位 + 场景真实 bodyId',
    )
    const note = roleOne(harness.container, 'mass-buildings-note')
    assert.match(note.textContent, /场景有 2 个体块/)

    select.value = 'body-1'
    select.dispatch('change')
    assert.equal(harness.state.get().selectedBodyId, 'body-1')
    assert.match(roleOne(harness.container, 'mass-buildings-note').textContent, /body-1 还没有标注/)
  } finally {
    harness.unmount()
    harness.store.dispose()
    harness.state.dispose()
  }
})

test('体块语义保存：业态/计容/窗墙比/切片开关各写一次（一条 undo）', async () => {
  const harness = mountPanel()
  try {
    await settle()
    const select = roleOne(harness.container, 'mass-building-select')
    select.value = 'body-1'
    select.dispatch('change')

    const useType = roleOne(harness.container, 'mass-building-usetype')
    useType.value = '住宅'
    useType.dispatch('change')
    await settle()
    assert.equal(harness.backend.posts.length, 1, '业态变化 = 一次写 = 一条 undo')
    let doc = await readDoc(harness)
    assert.equal(doc.buildings['body-1'].useType, '住宅')
    assert.equal(doc.buildings['body-1'].counted, true, '缺省计容勾选 → 显式 true')
    assert.equal(doc.buildings['body-1'].enableLevels, true)

    const counted = roleOne(harness.container, 'mass-building-counted')
    assert.equal(counted.checked, true)
    counted.checked = false
    counted.dispatch('change')
    await settle()
    doc = await readDoc(harness)
    assert.equal(doc.buildings['body-1'].counted, false)

    const wwr = roleOne(harness.container, 'mass-building-wwr')
    wwr.value = '0.35'
    wwr.dispatch('change')
    await settle()
    doc = await readDoc(harness)
    assert.equal(doc.buildings['body-1'].wwr, 0.35)

    const enableLevels = roleOne(harness.container, 'mass-building-enable-levels')
    enableLevels.checked = false
    enableLevels.dispatch('change')
    await settle()
    doc = await readDoc(harness)
    assert.equal(doc.buildings['body-1'].enableLevels, false)
    assert.equal(harness.backend.posts.length, 4, '业态 + 计容 + 窗墙比 + 切片开关 = 四条 undo')
  } finally {
    harness.unmount()
    harness.store.dispose()
    harness.state.dispose()
  }
})

test('窗墙比越界/非数字：拒绝写入，不钳制、不发 POST', async () => {
  const harness = mountPanel()
  try {
    await settle()
    const select = roleOne(harness.container, 'mass-building-select')
    select.value = 'body-1'
    select.dispatch('change')
    const wwr = roleOne(harness.container, 'mass-building-wwr')

    wwr.value = '2'
    wwr.dispatch('change')
    await settle()
    assert.equal(harness.backend.posts.length, 0, '越界不得写入')
    assert.match(roleOne(harness.container, 'mass-status').textContent, /窗墙比必须在 0–1/)

    wwr.value = 'abc'
    wwr.dispatch('change')
    await settle()
    assert.equal(harness.backend.posts.length, 0)
    assert.match(roleOne(harness.container, 'mass-status').textContent, /不是有效数字/)
  } finally {
    harness.unmount()
    harness.store.dispose()
    harness.state.dispose()
  }
})

test('标高增删：添加两层 → 删除一层 → 至少保留 1 层', async () => {
  const harness = mountPanel()
  try {
    await settle()
    // 没有文档时「添加层」= 打底 1F。
    roleOne(harness.container, 'mass-level-add').dispatch('click')
    await settle()
    let doc = await readDoc(harness)
    assert.equal(doc.levels.levels.length, 1)
    assert.equal(doc.levels.levels[0].elevation, 0)
    assert.equal(doc.levels.levels[0].height, 3000)

    roleOne(harness.container, 'mass-level-add').dispatch('click')
    await settle()
    doc = await readDoc(harness)
    assert.equal(doc.levels.levels.length, 2)
    assert.equal(doc.levels.levels[1].elevation, 3000, '新层底标高 = 上一层顶')
    assert.deepEqual(
      doc.levels.levels.map((level) => level.id),
      ['L1', 'L2'],
    )
    assert.equal(role(harness.container, 'mass-level-item').length, 2, '列表渲染两层')

    // 改第二层层高。
    const heights = role(harness.container, 'mass-level-height')
    heights[1].value = '3600'
    heights[1].dispatch('change')
    await settle()
    doc = await readDoc(harness)
    assert.equal(doc.levels.levels[1].height, 3600)

    // 删除第二层。
    role(harness.container, 'mass-level-remove')[1].dispatch('click')
    await settle()
    doc = await readDoc(harness)
    assert.equal(doc.levels.levels.length, 1)

    // 删除最后一层被拒绝（层表不能为空）。
    const before = harness.backend.posts.length
    role(harness.container, 'mass-level-remove')[0].dispatch('click')
    await settle()
    assert.equal(harness.backend.posts.length, before, '至少保留 1 层：不得写空层表')
    assert.match(roleOne(harness.container, 'mass-status').textContent, /至少保留 1 层/)
    doc = await readDoc(harness)
    assert.equal(doc.levels.levels.length, 1)
  } finally {
    harness.unmount()
    harness.store.dispose()
    harness.state.dispose()
  }
})

test('标高非法修改（层高 <= 0 / 重叠）：拒绝写入并显示原因', async () => {
  const harness = mountPanel({
    initial: {
      version: 1,
      levels: {
        version: 1,
        levels: [
          { id: 'L1', name: '1F', elevation: 0, height: 3000 },
          { id: 'L2', name: '2F', elevation: 3000, height: 3000 },
        ],
      },
      buildings: {},
      grids: { x: { values: [] }, y: { values: [] }, labels: {} },
    },
  })
  try {
    await settle()
    const heights = role(harness.container, 'mass-level-height')
    heights[0].value = '0'
    heights[0].dispatch('change')
    await settle()
    assert.equal(harness.backend.posts.length, 0)
    assert.match(roleOne(harness.container, 'mass-status').textContent, /层高必须 > 0/)

    const elevations = role(harness.container, 'mass-level-elevation')
    elevations[1].value = '1500'
    elevations[1].dispatch('change')
    await settle()
    assert.equal(harness.backend.posts.length, 0, '与上一层重叠不得写入')
    assert.match(roleOne(harness.container, 'mass-status').textContent, /重叠/)
  } finally {
    harness.unmount()
    harness.store.dispose()
    harness.state.dispose()
  }
})

test('轴网：逗号/空格解析后写文档；非数字整条拒绝、不发 POST', async () => {
  const harness = mountPanel()
  try {
    await settle()
    const gridsX = roleOne(harness.container, 'mass-grids-x')
    const gridsY = roleOne(harness.container, 'mass-grids-y')
    assert.ok(gridsX !== undefined && gridsX.type === 'text')

    gridsX.value = '0 6000, 12000'
    gridsY.value = '0，6000'
    roleOne(harness.container, 'mass-grids-apply').dispatch('click')
    await settle()
    let doc = await readDoc(harness)
    assert.deepEqual(doc.grids.x.values, [0, 6000, 12000])
    assert.deepEqual(doc.grids.y.values, [0, 6000])

    const before = harness.backend.posts.length
    gridsX.value = '0, abc, 6000'
    roleOne(harness.container, 'mass-grids-apply').dispatch('click')
    await settle()
    assert.equal(harness.backend.posts.length, before, '非数字不得写入')
    assert.match(roleOne(harness.container, 'mass-status').textContent, /「abc」不是有效数字/)
    doc = await readDoc(harness)
    assert.deepEqual(doc.grids.x.values, [0, 6000, 12000], '旧轴网保持不变')
  } finally {
    harness.unmount()
    harness.store.dispose()
    harness.state.dispose()
  }
})

test('场景没有体块：明确说明且下拉禁用，不伪造 bodyId', async () => {
  const viewport = createFakeViewport([])
  const harness = mountPanel({ viewport })
  try {
    await settle()
    const note = roleOne(harness.container, 'mass-buildings-note')
    assert.match(note.textContent, /场景没有体块/)
    const select = roleOne(harness.container, 'mass-building-select')
    assert.equal(select.disabled, true)
    const options = select.children.filter((child) => child.tagName === 'OPTION')
    assert.deepEqual(options.map((option) => option.value), [''], '没有体块时不列任何假 bodyId')
    assert.equal(roleOne(harness.container, 'mass-building-usetype').disabled, true)
  } finally {
    harness.unmount()
    harness.store.dispose()
    harness.state.dispose()
  }
})

test('没有 api.viewport：明确降级；标高仍可写文档', async () => {
  const harness = mountPanel({ viewport: null })
  try {
    await settle()
    const warning = roleOne(harness.container, 'mass-viewport-warning')
    assert.match(warning.textContent, /api\.viewport/)
    assert.equal(warning.hidden, false)
    assert.match(roleOne(harness.container, 'mass-buildings-note').textContent, /没有 api\.viewport/)

    roleOne(harness.container, 'mass-level-add').dispatch('click')
    await settle()
    const doc = await readDoc(harness)
    assert.equal(doc.levels.levels.length, 1, '没有视口也能编辑并写回文档')
  } finally {
    harness.unmount()
    harness.store.dispose()
    harness.state.dispose()
  }
})

test('卸载：退订 store 与 sceneMesh 变化，DOM 节点移除', async () => {
  const viewport = createFakeViewport()
  const harness = mountPanel({ viewport })
  await settle()
  assert.ok(viewport.listenerCount() >= 1)
  harness.unmount()
  assert.equal(viewport.listenerCount(), 0, '卸载必须退订场景变化')
  assert.equal(harness.container.childNodes.length, 0, '卸载必须移除面板 DOM')
  harness.store.dispose()
  harness.state.dispose()
})

/* ───────────────────────── M2：立面 / 窗墙比 / 体形系数 ───────────────────────── */

/** 真实立方体网格（10 m × 10 m × 6 m）的假视口。 */
function createBoxViewport(mesh = boxMesh(), bodyIds = ['body-1']) {
  const ids = [...bodyIds]
  return {
    attached: true,
    sceneMesh() {
      return {
        lengthUnit: 'mm',
        meshes: ids.map((bodyId) => ({
          bodyId,
          positions: mesh.positions,
          indices: mesh.indices,
        })),
      }
    },
    onSceneMeshChange() {
      return () => {}
    },
  }
}

test('立面分段：添加 → 改窗墙比/区间/朝向 → 删除，每次一条 undo', async () => {
  const harness = mountPanel({ viewport: createBoxViewport() })
  try {
    await settle()
    const select = roleOne(harness.container, 'mass-building-select')
    select.value = 'body-1'
    select.dispatch('change')

    // 添加：默认区间按体块高度 6000 mm，默认朝向 N、窗墙比 0.4。
    roleOne(harness.container, 'mass-facade-add').dispatch('click')
    await settle()
    assert.equal(harness.backend.posts.length, 1, '添加一段 = 一条 undo')
    let doc = await readDoc(harness)
    let facades = doc.buildings['body-1'].facades
    assert.equal(facades.length, 1)
    assert.deepEqual(
      { orientation: facades[0].orientation, from: facades[0].from, to: facades[0].to, wwr: facades[0].wwr },
      { orientation: 'N', from: 0, to: 6000, wwr: 0.4 },
    )
    assert.equal(role(harness.container, 'mass-facade-item').length, 1)

    // 改窗墙比。
    const wwrInput = roleOne(harness.container, 'mass-facade-wwr')
    wwrInput.value = '0.5'
    wwrInput.dispatch('change')
    await settle()
    doc = await readDoc(harness)
    assert.equal(doc.buildings['body-1'].facades[0].wwr, 0.5)

    // 改底标高（仍在顶标高之下）。
    const fromInput = roleOne(harness.container, 'mass-facade-from')
    fromInput.value = '3000'
    fromInput.dispatch('change')
    await settle()
    doc = await readDoc(harness)
    assert.equal(doc.buildings['body-1'].facades[0].from, 3000)
    assert.equal(doc.buildings['body-1'].facades[0].to, 6000)

    // 改朝向 N → S。
    const orientationSelect = roleOne(harness.container, 'mass-facade-orientation')
    orientationSelect.value = 'S'
    orientationSelect.dispatch('change')
    await settle()
    doc = await readDoc(harness)
    assert.equal(doc.buildings['body-1'].facades[0].orientation, 'S')

    // 再加一段：N 朝向此时空闲（0–6000）。
    roleOne(harness.container, 'mass-facade-add').dispatch('click')
    await settle()
    doc = await readDoc(harness)
    facades = doc.buildings['body-1'].facades
    assert.equal(facades.length, 2)
    assert.deepEqual(
      facades.map((facade) => `${facade.orientation}:${facade.from}-${facade.to}`),
      ['N:0-6000', 'S:3000-6000'],
    )

    // 删除第一段。
    role(harness.container, 'mass-facade-remove')[0].dispatch('click')
    await settle()
    doc = await readDoc(harness)
    assert.equal(doc.buildings['body-1'].facades.length, 1)
  } finally {
    harness.unmount()
    harness.store.dispose()
    harness.state.dispose()
  }
})

test('面朝向窗墙比：写入/清除；越界拒绝且不发 POST', async () => {
  const harness = mountPanel({ viewport: createBoxViewport() })
  try {
    await settle()
    const select = roleOne(harness.container, 'mass-building-select')
    select.value = 'body-1'
    select.dispatch('change')

    const south = roleOne(harness.container, 'mass-wwr-south')
    south.value = '0.6'
    south.dispatch('change')
    await settle()
    let doc = await readDoc(harness)
    assert.deepEqual(doc.buildings['body-1'].wwrByOrientation, { south: 0.6 })
    assert.equal(harness.backend.posts.length, 1)

    // 留空 = 清除该朝向（整块为空时删掉字段）。
    south.value = ''
    south.dispatch('change')
    await settle()
    doc = await readDoc(harness)
    assert.equal('wwrByOrientation' in doc.buildings['body-1'], false)

    const before = harness.backend.posts.length
    south.value = '2'
    south.dispatch('change')
    await settle()
    assert.equal(harness.backend.posts.length, before, '越界不得写入')
    assert.match(roleOne(harness.container, 'mass-status').textContent, /窗墙比必须在 0–1/)
  } finally {
    harness.unmount()
    harness.store.dispose()
    harness.state.dispose()
  }
})

test('立面分段重叠：store 拒绝写入并显示原因，旧文档保持不变', async () => {
  const harness = mountPanel({
    viewport: createBoxViewport(),
    initial: {
      version: 1,
      levels: {
        version: 1,
        levels: [{ id: 'L1', name: '1F', elevation: 0, height: 3000 }],
      },
      buildings: {
        'body-1': {
          version: 1,
          useType: '住宅',
          facades: [
            { orientation: 'S', from: 0, to: 3000, wwr: 0.4 },
            { orientation: 'S', from: 3000, to: 6000, wwr: 0.4 },
          ],
        },
      },
      grids: { x: { values: [] }, y: { values: [] }, labels: {} },
    },
  })
  try {
    await settle()
    const select = roleOne(harness.container, 'mass-building-select')
    select.value = 'body-1'
    select.dispatch('change')
    await settle()
    assert.equal(role(harness.container, 'mass-facade-item').length, 2)

    const before = harness.backend.posts.length
    const fromInputs = role(harness.container, 'mass-facade-from')
    fromInputs[1].value = '2000'
    fromInputs[1].dispatch('change')
    await settle()
    assert.equal(harness.backend.posts.length, before, '重叠不得写入')
    assert.match(roleOne(harness.container, 'mass-status').textContent, /区间重叠/)
    const doc = await readDoc(harness)
    assert.equal(doc.buildings['body-1'].facades[1].from, 3000, '旧分段保持不变')
  } finally {
    harness.unmount()
    harness.store.dispose()
    harness.state.dispose()
  }
})

test('体形系数：逐体块显示 1/m；开网格明确显示不可用（不显示 0）', async () => {
  const harness = mountPanel({ viewport: createBoxViewport() })
  try {
    await settle()
    const text = roleOne(harness.container, 'mass-shape-coefficient').textContent
    assert.match(text, /body-1/)
    assert.match(text, /0\.7333 1\/m/)
    assert.match(text, /外表面积 440\.0 m²/)
    assert.match(text, /体积 600\.0 m³/)
    assert.match(
      roleOne(harness.container, 'mass-shape-note').textContent,
      /外表面积 \/ 体积/,
    )
  } finally {
    harness.unmount()
    harness.store.dispose()
    harness.state.dispose()
  }

  const open = boxMesh()
  const openMesh = {
    positions: open.positions,
    indices: open.indices.subarray(0, open.indices.length - 6),
  }
  const brokenHarness = mountPanel({ viewport: createBoxViewport(openMesh) })
  try {
    await settle()
    const text = roleOne(brokenHarness.container, 'mass-shape-coefficient').textContent
    assert.match(text, /不可用——/)
    assert.match(text, /未闭合/)
    assert.doesNotMatch(text, /0\.0000 1\/m/)
  } finally {
    brokenHarness.unmount()
    brokenHarness.store.dispose()
    brokenHarness.state.dispose()
  }
})
