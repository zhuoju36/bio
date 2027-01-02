/**
 * 「场地参数」面板（`site-panel.js`）的 DOM 语义测试（ADR-0065 M1）。
 *
 * 用最小 DOM 替身 + 假 `fetch` 跑**生产面板代码**，钉住用户操作链路：
 *
 *  - 城市切换 → 真的 `POST /api/geo/document`（写的是文档级 `SiteContext`，
 *    且不丢已绑定的红线/约束）；
 *  - 纬度/经度越界 → **拒绝写入并给可读原因**，不钳制用户输入、不发请求；
 *  - 红线候选来自文档里的**闭合**对象（未闭合/不支持的 kind 不出现），
 *    绑定会写两次（对象 role + 文档 siteBoundary），页面显示 m²；
 *  - 退距失败（退距超过红线内切尺寸）→ 显示 reason，且**不创建任何对象**
 *    （没有任何 `POST /api/geo/script` / `/api/geo/objects`）；
 *  - 包络开关写的是界面状态（`envelopeVisible`），控高写入文档；
 *  - 点击罗盘指定真北 → 输入框与文档同步。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SITE_STRING_KEYS, serializeSiteContext } from '@building-in-one/bio-site-context'
import { createSiteSession } from '../site-session.js'
import { createSiteState } from '../site-state.js'
import { SITE_PANEL_ID, createSitePanel } from '../site-panel.js'
import { createStubDocument, findByData } from './dom-stub.js'

const PANEL_CONTEXT = {
  workspaceId: null,
  flash() {},
  region() {
    throw new Error('场地面板没有声明区域')
  },
  setData() {},
}

/** 上海市的场地上下文。 */
const CONTEXT = {
  version: 1,
  location: { cityName: '上海市', lat: 31.23, lng: 121.47, trueNorthDeg: 10 },
}

/** 10 m × 10 m 的闭合红线（mm）= 100 m²。 */
const RED_LINE = {
  kind: 'polyline',
  id: 'cv-1',
  layerId: 'ly-1',
  vertices: [
    [0, 0, 0],
    [10000, 0, 0],
    [10000, 10000, 0],
    [0, 10000, 0],
  ],
  closed: true,
  userStrings: { [SITE_STRING_KEYS.role]: 'site-boundary' },
}

/** 未闭合的折线：不能当红线。 */
const OPEN_LINE = {
  kind: 'polyline',
  id: 'cv-2',
  layerId: 'ly-1',
  vertices: [
    [0, 0, 0],
    [10000, 0, 0],
  ],
  closed: false,
}

/** 整圆：M0 支持从整圆取红线。 */
const WHOLE_CIRCLE = {
  kind: 'arc',
  id: 'cv-3',
  layerId: 'ly-1',
  center: [5000, 5000, 0],
  normal: [0, 0, 1],
  radius: 3000,
  startAngle: 0,
  endAngle: Math.PI * 2,
}

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

/**
 * 假后端：一条真·可变的 `ArchDocument`，写接口真的改它，随后 GET 能读到。
 *
 * 这样"绑红线 → 重读文档 → 下拉框显示当前红线"这类链路才是在测面板语义，
 * 而不是只对着一条固定响应空转。
 */
function createBackend({ context = null, objects = [] } = {}) {
  // 计数器要跟着现有曲线 id 走：真实 store 用 `cv-{counters.curve+1}` 分配 id，
  // 夹具里 counters 停在 0 会让新建对象撞上已有 id（测试替身不能比真后端宽松）。
  const curveNumbers = objects
    .map((object) => /^cv-(\d+)$/.exec(typeof object?.id === 'string' ? object.id : ''))
    .filter((match) => match !== null)
    .map((match) => Number(match[1]))
  const document = {
    format: 'bio-arch',
    version: 6,
    units: 'mm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认', visible: true, locked: false }],
    currentLayerId: 'ly-1',
    counters: {
      point: 0,
      curve: curveNumbers.length === 0 ? 0 : Math.max(...curveNumbers),
      surface: 0,
      mesh: 0,
      annotation: 0,
      block: 0,
      layer: 1,
    },
    objects: clone(objects),
    ...(context === null
      ? {}
      : { userStrings: { [SITE_STRING_KEYS.context]: serializeSiteContext(context) } }),
  }
  const calls = []

  function findObject(id) {
    return document.objects.find((object) => object.id === id)
  }

  function createObject(spec) {
    const id = `cv-${document.counters.curve + 1}`
    document.counters.curve += 1
    document.objects.push({
      kind: spec.kind,
      id,
      layerId: document.currentLayerId,
      vertices: clone(spec.vertices),
      closed: spec.closed,
    })
    return id
  }

  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const body = init.body === undefined ? undefined : JSON.parse(init.body)
    calls.push({ url, method, body })
    if (method === 'GET' && url === '/api/geo/state') {
      return jsonResponse({ ok: true, document: clone(document) })
    }
    if (method === 'POST' && url === '/api/geo/document') {
      document.userStrings = clone(body.userStrings)
      return jsonResponse({ ok: true, document: clone(document) })
    }
    if (method === 'POST' && url === '/api/geo/update') {
      const object = findObject(body.id)
      if (object === undefined) {
        return jsonResponse({ ok: false, error: { message: `找不到对象 ${body.id}` } }, 404)
      }
      object.userStrings = clone(body.patch.userStrings)
      return jsonResponse({ ok: true })
    }
    if (method === 'POST' && url === '/api/geo/objects') {
      const id = createObject(body.objects[0])
      return jsonResponse({ ok: true, id, document: clone(document) })
    }
    if (method === 'POST' && url === '/api/geo/script') {
      const ids = []
      for (const action of body.actions) {
        if (action.op === 'create') {
          for (const spec of action.objects) ids.push(createObject(spec))
        } else if (action.op === 'update') {
          for (const update of action.patches) {
            const object = findObject(update.id)
            if (object === undefined) {
              return jsonResponse(
                { ok: false, error: { message: `未找到几何对象 ${update.id}` } },
                404,
              )
            }
            object.userStrings = clone(update.patch.userStrings)
          }
        }
      }
      return jsonResponse({ ok: true, ids, document: clone(document) })
    }
    return jsonResponse({ ok: false }, 404)
  }

  return { calls, document, fetch }
}

async function waitFor(predicate, label = 'condition', timeoutMs = 2000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.fail(`等待超时：${label}`)
}

function mountPanel({ backend, state = createSiteState(), viewport = null } = {}) {
  const session = createSiteSession({ fetch: backend.fetch })
  const document = createStubDocument()
  const container = document.createElement('div')
  const styleCalls = []
  const notifications = []
  const panel = createSitePanel({
    session,
    state,
    viewport,
    injectStylesOnce: (id, css) => {
      styleCalls.push({ id, css })
      return () => {}
    },
    styles: '.bio-site-panel{}',
    notify: (message, kind) => notifications.push({ message, kind }),
  })
  const unmount = panel.mount(container, PANEL_CONTEXT)
  const byRole = (role) => findByData(container, 'role', role)[0]
  return { session, state, container, byRole, unmount, styleCalls, notifications }
}

function postOf(backend, url) {
  return backend.calls.filter((call) => call.method === 'POST' && call.url === url)
}

/** 从请求体的 userStrings 里解出场地上下文。 */
function contextOf(call) {
  return JSON.parse(call.body.userStrings[SITE_STRING_KEYS.context])
}

test('面板身份与样式注入：id 带命名空间，injectStylesOnce 只调一次', () => {
  const backend = createBackend({ context: CONTEXT })
  const { styleCalls, unmount } = mountPanel({ backend })
  assert.equal(SITE_PANEL_ID, 'bio-plugin-site.panel')
  assert.equal(styleCalls.length, 1)
  assert.equal(styleCalls[0].id, SITE_PANEL_ID)
  unmount()
})

test('城市切换：真的 POST /api/geo/document，保留已绑定红线与约束', async () => {
  const boundContext = {
    ...CONTEXT,
    siteBoundary: { objectId: 'cv-1', netArea: 100_000_000 },
    constraints: { maxHeight: 30000 },
  }
  const backend = createBackend({ context: boundContext, objects: [RED_LINE, OPEN_LINE] })
  const { byRole, state, unmount } = mountPanel({ backend })
  await waitFor(() => state.get().context !== null, '面板读到场地上下文')
  const citySelect = byRole('site-city')
  assert.equal(citySelect.value, 'shanghai', '城市下拉框按经纬度/城市名回填')

  citySelect.value = 'beijing'
  citySelect.dispatch('change')
  await waitFor(() => postOf(backend, '/api/geo/document').length === 1, '城市切换写文档')

  const written = contextOf(postOf(backend, '/api/geo/document')[0])
  assert.equal(written.location.cityName, '北京')
  assert.equal(written.location.lat, 39.9)
  assert.equal(written.location.lng, 116.4)
  assert.equal(written.location.trueNorthDeg, 10, '真北角不能被城市切换冲掉')
  assert.equal(written.siteBoundary?.objectId, 'cv-1', '城市切换不能丢掉已绑定的红线')
  assert.equal(written.siteBoundary?.netArea, 100_000_000)
  assert.equal(written.siteBoundary?.polygon2d?.length, 4, 'M0 会从角色对象补出 polygon2d')
  assert.deepEqual(written.constraints, { maxHeight: 30000 }, '城市切换不能丢掉控高')
  assert.deepEqual(state.get().context, written)
  unmount()
})

test('纬度越界：拒绝写入、给可读原因、不钳制用户输入、不发请求', async () => {
  const backend = createBackend({ context: CONTEXT })
  const { byRole, state, unmount } = mountPanel({ backend })
  await waitFor(() => state.get().context !== null, '面板读到场地上下文')
  const latitude = byRole('site-latitude')

  latitude.value = '120'
  latitude.dispatch('change')
  await waitFor(
    () => String(byRole('site-status').textContent).includes('纬度'),
    '状态行给出纬度越界原因',
  )
  const message = byRole('site-status').textContent
  assert.match(message, /纬度必须在 \[-90, 90\] 内/)
  assert.match(message, /120/)
  assert.equal(latitude.value, '120', '不钳制用户输入（否则用户以为已经改成 90 了）')
  assert.equal(postOf(backend, '/api/geo/document').length, 0, '越界不得写文档')

  // 经度同样拒绝。
  latitude.value = '31.23'
  const longitude = byRole('site-longitude')
  longitude.value = '181'
  longitude.dispatch('change')
  await waitFor(
    () => String(byRole('site-status').textContent).includes('经度'),
    '状态行给出经度越界原因',
  )
  assert.match(byRole('site-status').textContent, /经度必须在 \[-180, 180\] 内/)
  assert.equal(postOf(backend, '/api/geo/document').length, 0)
  unmount()
})

test('红线候选只列闭合对象；绑定写两次（role + 文档）并显示 m²', async () => {
  const backend = createBackend({ context: CONTEXT, objects: [RED_LINE, OPEN_LINE, WHOLE_CIRCLE] })
  const { byRole, state, unmount } = mountPanel({ backend })
  await waitFor(() => byRole('site-boundary-select').children.length > 1, '列出闭合对象')

  const options = byRole('site-boundary-select').children.map((option) => option.value)
  assert.ok(options.includes('cv-1'), '闭合折线必须是候选')
  assert.ok(options.includes('cv-3'), '整圆必须是候选')
  assert.ok(!options.includes('cv-2'), '未闭合折线不能当红线')
  assert.match(
    byRole('site-boundary-select').children[1].textContent,
    /cv-1 · polyline · 100\.00 m²/,
    '候选里显示 m² 面积（存储仍是 mm²）',
  )

  const select = byRole('site-boundary-select')
  select.value = 'cv-1'
  byRole('site-bind-boundary').dispatch('click')
  await waitFor(() => postOf(backend, '/api/geo/document').length === 1, '绑定写文档')

  const calls = backend.calls.filter((call) => call.method === 'POST')
  assert.deepEqual(
    calls.map((call) => call.url),
    ['/api/geo/update', '/api/geo/document'],
    '绑红线 = 两次写、两条 undo（对象 role + 文档 siteBoundary）',
  )
  assert.equal(
    calls[0].body.patch.userStrings[SITE_STRING_KEYS.role],
    'site-boundary',
    '第一次写对象角色',
  )
  const written = contextOf(calls[1])
  assert.equal(written.siteBoundary.objectId, 'cv-1')
  assert.equal(written.siteBoundary.netArea, 100_000_000, '面积按 mm² 存')
  assert.equal(written.siteBoundary.polygon2d.length, 4)
  assert.equal(byRole('site-boundary-area').textContent, '100.00 m²')
  assert.equal(state.get().context.siteBoundary.objectId, 'cv-1')
  unmount()
})

test('退距失败：显示 reason 且不创建对象（无 script / objects 请求）', async () => {
  const boundContext = {
    ...CONTEXT,
    siteBoundary: {
      objectId: 'cv-1',
      netArea: 100_000_000,
      polygon2d: [
        [0, 0],
        [10000, 0],
        [10000, 10000],
        [0, 10000],
      ],
    },
  }
  const backend = createBackend({ context: boundContext, objects: [RED_LINE] })
  const { byRole, state, unmount } = mountPanel({ backend })
  await waitFor(() => state.get().context !== null, '面板读到场地上下文')
  await waitFor(() => byRole('site-generate-setback').disabled === false, '有红线后可生成退界线')

  byRole('site-setback-default').value = '6000'
  byRole('site-generate-setback').dispatch('click')
  await waitFor(
    () => String(byRole('site-status').textContent).includes('退距'),
    '状态行给出退距失败原因',
  )
  const message = byRole('site-status').textContent
  assert.match(message, /退距/)
  assert.match(message, /内切尺寸|自交|退化|超过/, '原因要能指导用户减小退距')
  assert.equal(postOf(backend, '/api/geo/script').length, 0, '失败时不得创建退界线')
  assert.equal(postOf(backend, '/api/geo/objects').length, 0)
  assert.equal(state.get().setbackPolygon, null)
  unmount()
})

test('退距成功：script 一次事务（create+role）+ 文档 setbackRules，共 2 条 undo', async () => {
  const boundContext = {
    ...CONTEXT,
    siteBoundary: {
      objectId: 'cv-1',
      netArea: 100_000_000,
      polygon2d: [
        [0, 0],
        [10000, 0],
        [10000, 10000],
        [0, 10000],
      ],
    },
  }
  const backend = createBackend({ context: boundContext, objects: [RED_LINE] })
  const { byRole, state, unmount } = mountPanel({ backend })
  await waitFor(() => state.get().context !== null, '面板读到场地上下文')

  byRole('site-setback-default').value = '1000'
  byRole('site-setback-east').value = '2000'
  byRole('site-generate-setback').dispatch('click')
  await waitFor(() => postOf(backend, '/api/geo/document').length === 1, '写文档 setbackRules')

  const script = postOf(backend, '/api/geo/script')
  assert.equal(script.length, 1, '创建退界线用一次脚本事务')
  assert.deepEqual(
    script[0].body.actions.map((action) => action.op),
    ['create', 'update'],
  )
  assert.equal(script[0].body.actions[0].objects[0].kind, 'polyline')
  assert.equal(script[0].body.actions[0].objects[0].closed, true)
  assert.equal(
    script[0].body.actions[1].patches[0].patch.userStrings[SITE_STRING_KEYS.role],
    'setback',
  )
  const written = contextOf(postOf(backend, '/api/geo/document')[0])
  assert.equal(written.constraints.setbackRules.default, 1000)
  assert.equal(written.constraints.setbackRules.bySide['edge-2'], 2000, '东侧逐边退距按边序号落盘')

  // 生成后：界面拿到退界线多边形 + 对象 id。
  // 南/北/西 = 默认 1000，东 = 2000 → 宽 10000−2000−1000，高 10000−1000−1000。
  const expectedArea = (10000 - 2000 - 1000) * (10000 - 1000 - 1000)
  assert.equal(ringArea(state.get().setbackPolygon), expectedArea)
  assert.match(state.get().setbackObjectId, /^cv-\d+$/)
  assert.match(byRole('site-setback-object').textContent, /^cv-\d+$/)
  assert.match(byRole('site-status').textContent, /2 条 undo/)
  unmount()
})

/** 用 shoelace 独立算闭合环面积（测试自己算，不抄实现的中间量）。 */
function ringArea(polygon) {
  let sum = 0
  for (let index = 0; index < polygon.length; index += 1) {
    const current = polygon[index]
    const next = polygon[(index + 1) % polygon.length]
    sum += current[0] * next[1] - next[0] * current[1]
  }
  return Math.abs(sum / 2)
}

test('包络开关与控高：开关是界面状态，控高写文档（mm），清除后 envelope 关', async () => {
  const backend = createBackend({ context: CONTEXT, objects: [RED_LINE] })
  const { byRole, state, unmount } = mountPanel({ backend })
  await waitFor(() => state.get().context !== null, '面板读到场地上下文')

  const toggle = byRole('site-envelope-toggle')
  toggle.checked = true
  toggle.dispatch('change')
  assert.equal(state.get().envelopeVisible, true)
  assert.equal(state.get().context.constraints, undefined, '开关不该写文档')
  assert.match(byRole('site-status').textContent, /控高|包络/)

  byRole('site-max-height').value = '30000'
  byRole('site-max-height').dispatch('change')
  await waitFor(() => state.get().context?.constraints?.maxHeight === 30000, '控高写入文档')
  const written = contextOf(postOf(backend, '/api/geo/document')[0])
  assert.equal(written.constraints.maxHeight, 30000)

  byRole('site-max-height').value = ''
  byRole('site-max-height').dispatch('change')
  await waitFor(() => state.get().context?.constraints === undefined, '清空控高')
  const cleared = contextOf(postOf(backend, '/api/geo/document')[1])
  assert.equal(cleared.constraints, undefined, '空控高不写成空壳')

  toggle.checked = false
  toggle.dispatch('change')
  assert.equal(state.get().envelopeVisible, false)
  unmount()
})

test('罗盘点击指定真北：角度写入输入框与文档', async () => {
  const backend = createBackend({ context: CONTEXT })
  const { byRole, state, unmount } = mountPanel({ backend })
  await waitFor(() => state.get().context !== null, '面板读到场地上下文')

  const compass = byRole('site-compass')
  compass.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 })
  // 点击正右方（罗盘中心 50,50）：相对正上方顺时针 90°。
  compass.dispatch('click', { clientX: 100, clientY: 50 })
  await waitFor(() => postOf(backend, '/api/geo/document').length === 1, '罗盘点选写文档')

  assert.equal(byRole('site-true-north').value, '90.00')
  const written = contextOf(postOf(backend, '/api/geo/document')[0])
  assert.equal(written.location.trueNorthDeg, 90)
  assert.equal(written.location.cityName, '上海市', '只改真北不能丢掉已选城市')
  assert.equal(state.get().context.location.trueNorthDeg, 90)
  // 真北按 M0 归一化：点正上方 = 0°，点正左方 = -90°。
  compass.dispatch('click', { clientX: 0, clientY: 50 })
  await waitFor(() => postOf(backend, '/api/geo/document').length === 2, '第二次罗盘点选')
  assert.equal(byRole('site-true-north').value, '-90.00')
  unmount()
})

test('命令目标段：activeSection 显示提示，四个分段带稳定 dataset 钩子', async () => {
  const backend = createBackend({ context: CONTEXT })
  const { byRole, state, container, unmount } = mountPanel({ backend })
  await waitFor(() => state.get().context !== null, '面板读到场地上下文')
  const sections = findByData(container, 'section', 'setback')
  assert.equal(sections.length, 1)
  assert.equal(findByData(container, 'section', 'location').length, 1)
  assert.equal(findByData(container, 'section', 'boundary').length, 1)
  assert.equal(findByData(container, 'section', 'envelope').length, 1)

  assert.equal(byRole('site-active-section').hidden, true)
  state.set({ activeSection: 'setback' })
  const hint = byRole('site-active-section')
  assert.equal(hint.hidden, false)
  assert.match(hint.textContent, /退距控制线/)
  state.set({ activeSection: null })
  assert.equal(byRole('site-active-section').hidden, true)
  unmount()
})

test('视口未附着：面板顶部有可读降级提示，参数仍可写', async () => {
  const backend = createBackend({ context: CONTEXT })
  const { byRole, state, unmount } = mountPanel({
    backend,
    viewport: { attached: false },
  })
  await waitFor(() => state.get().context !== null, '面板读到场地上下文')
  const warning = byRole('site-viewport-warning')
  assert.equal(warning.hidden, false)
  assert.match(warning.textContent, /尚未附着|未就绪/)
  // 参数照常可写。
  byRole('site-latitude').value = '30'
  byRole('site-latitude').dispatch('change')
  await waitFor(() => postOf(backend, '/api/geo/document').length === 1, '参数写入不受视口影响')
  unmount()
})

/* ── M2：周边遮挡体 + 地形 + 摘要复制 ───────────────────────────── */

/** 假视口：只实现面板/场景网格用到的两个方法。 */
function createFakeViewport(initialSnapshot) {
  let snapshot = initialSnapshot
  const listeners = new Set()
  return {
    attached: true,
    sceneMesh: () => snapshot,
    onSceneMeshChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setSnapshot(next) {
      snapshot = next
      for (const listener of [...listeners]) listener({ revision: 2, kinds: ['geometry'] })
    },
    get listenerCount() {
      return listeners.size
    },
  }
}

/** 一个 body 的网格条目（positions/indices 是 M0 契约的扁平数组）。 */
function meshEntry(bodyId, points) {
  const flat = []
  for (const point of points) flat.push(point[0], point[1], point[2])
  return {
    bodyId,
    positions: new Float32Array(flat),
    indices: new Uint32Array([0, 1, 2, 0, 2, 1]),
  }
}

const BODY_A = meshEntry('body-a', [
  [0, 0, 0],
  [1000, 0, 0],
  [0, 1000, 0],
])
const BODY_B = meshEntry('body-b', [
  [2000, 0, 0],
  [3000, 0, 0],
  [2000, 1000, 5000],
])

test('M2 遮挡体：列表来自 sceneMesh，勾选写 contextOccluders，开关只切叠加层', async () => {
  const backend = createBackend({ context: CONTEXT })
  const viewport = createFakeViewport({ revision: 1, lengthUnit: 'mm', meshes: [BODY_A, BODY_B] })
  const { byRole, state, unmount } = mountPanel({ backend, viewport })
  await waitFor(() => byRole('site-occluder-list').children.length === 2, '列出两个 body')
  await waitFor(() => state.get().context !== null, '面板读到场地上下文')

  const items = byRole('site-occluder-list').children
  assert.match(items[0].textContent, /body-a/)
  assert.match(items[0].textContent, /2 三角形/)
  assert.match(items[0].textContent, /X 0–1000/)
  const checkboxes = findByData(byRole('site-occluder-list'), 'role', 'site-occluder-checkbox')
  assert.equal(checkboxes.length, 2)
  assert.equal(checkboxes[0].checked, false)

  checkboxes[0].checked = true
  checkboxes[0].dispatch('change')
  await waitFor(() => postOf(backend, '/api/geo/document').length === 1, '勾选写文档')
  const written = contextOf(postOf(backend, '/api/geo/document')[0])
  assert.deepEqual(written.contextOccluders, ['body-a'])
  assert.equal(state.get().context.contextOccluders[0], 'body-a')

  // 显隐开关只改界面状态，不写文档、不碰 cad3d 本体。
  const toggle = byRole('site-occluders-visible')
  assert.equal(toggle.checked, true)
  toggle.checked = false
  toggle.dispatch('change')
  assert.equal(state.get().occludersVisible, false)
  assert.equal(postOf(backend, '/api/geo/document').length, 1, '显隐开关不写文档')

  // 再取消勾选 → 清空标记（字段被删除，不写空数组）。
  findByData(byRole('site-occluder-list'), 'role', 'site-occluder-checkbox')[0].checked = false
  findByData(byRole('site-occluder-list'), 'role', 'site-occluder-checkbox')[0].dispatch('change')
  await waitFor(() => postOf(backend, '/api/geo/document').length === 2, '取消勾选写文档')
  const cleared = contextOf(postOf(backend, '/api/geo/document')[1])
  assert.equal('contextOccluders' in cleared, false)
  unmount()
})

test('M2 遮挡体：快照消失的 body 保留标记并在摘要提示「未加载」', async () => {
  const backend = createBackend({
    context: { ...CONTEXT, contextOccluders: ['body-a', 'ghost-body'] },
  })
  const viewport = createFakeViewport({ revision: 1, lengthUnit: 'mm', meshes: [BODY_B] })
  const { byRole, state, unmount } = mountPanel({ backend, viewport })
  await waitFor(() => state.get().sceneBodies.length === 1, '读到当前快照')
  await waitFor(() => state.get().context !== null, '面板读到场地上下文')

  const note = byRole('site-occluder-note').textContent
  assert.match(note, /已标记 2 个/)
  assert.match(note, /未加载 2 个：body-a、ghost-body/)
  assert.match(byRole('site-report-text').textContent, /未加载 2 个：body-a、ghost-body/)

  // body 增删 → 重新读快照并更新列表；标记仍保留。
  viewport.setSnapshot({
    revision: 3,
    lengthUnit: 'mm',
    meshes: [BODY_A, BODY_B],
  })
  await waitFor(() => byRole('site-occluder-list').children.length === 2, '快照变化后列表更新')
  assert.equal(state.get().context.contextOccluders.length, 2, '标记不因快照变化被删')
  assert.match(byRole('site-occluder-note').textContent, /未加载 1 个：ghost-body/)
  unmount()
})

test('M2 地形：基准高程写入文档；坏 JSON 只报原因、零写入', async () => {
  const backend = createBackend({ context: CONTEXT })
  const { byRole, state, unmount, notifications } = mountPanel({ backend })
  await waitFor(() => state.get().context !== null, '面板读到场地上下文')

  byRole('site-terrain-elevation').value = '12000'
  byRole('site-terrain-elevation-apply').dispatch('click')
  await waitFor(() => postOf(backend, '/api/geo/document').length === 1, '写基准高程')
  const written = contextOf(postOf(backend, '/api/geo/document')[0])
  assert.deepEqual(written.terrain, { kind: 'elevation', elevation: 12000 })
  assert.equal(state.get().context.terrain.kind, 'elevation')
  assert.match(byRole('site-terrain-readout').textContent, /12000\.0 mm/)
  assert.match(byRole('site-report-text').textContent, /场地地形：基准高程 12000\.0 mm/)

  // 坏 JSON：给可读原因，不发请求。
  byRole('site-terrain-heights').value = '{bad json'
  byRole('site-terrain-import').dispatch('click')
  await waitFor(() => /JSON 解析失败/.test(byRole('site-terrain-status').textContent), '显示坏 JSON 原因')
  assert.match(byRole('site-status').textContent, /JSON 解析失败/)
  assert.equal(postOf(backend, '/api/geo/document').length, 1, '坏 JSON 不得写文档')

  // 好 JSON：写入 heightmap。
  byRole('site-terrain-heights').value = JSON.stringify({
    origin: [0, 0],
    spacing: 1000,
    rows: 2,
    cols: 2,
    heights: [0, 1000, 2000, 3000],
  })
  byRole('site-terrain-import').dispatch('click')
  await waitFor(() => postOf(backend, '/api/geo/document').length === 2, '写高程网格')
  const heightmap = contextOf(postOf(backend, '/api/geo/document')[1])
  assert.equal(heightmap.terrain.kind, 'heightmap')
  assert.deepEqual(heightmap.terrain.heights, [0, 1000, 2000, 3000])
  assert.match(byRole('site-terrain-status').textContent, /高程网格/)
  assert.ok(notifications.length >= 1)
  unmount()
})

test('M2 摘要复制：没有剪贴板时把 Markdown 发到提示栏（不写文件）', async () => {
  const backend = createBackend({
    context: {
      ...CONTEXT,
      siteBoundary: { objectId: 'cv-1', netArea: 100_000_000 },
      constraints: { maxHeight: 30000, setbackRules: { default: 1000, bySide: { east: 2000 } } },
      contextOccluders: ['body-a'],
      terrain: { kind: 'elevation', elevation: 12000 },
    },
  })
  const viewport = createFakeViewport({ revision: 1, lengthUnit: 'mm', meshes: [BODY_A] })
  const { byRole, state, unmount, notifications } = mountPanel({ backend, viewport })
  await waitFor(() => state.get().context !== null, '面板读到场地上下文')
  const before = notifications.length
  byRole('site-copy-summary').dispatch('click')
  await waitFor(() => notifications.length > before, '摘要发到提示栏')
  const summary = notifications.at(-1)
  assert.equal(summary.kind, 'info')
  assert.match(summary.message, /^## 场地摘要/m)
  assert.match(summary.message, /真北偏角：10\.00°/)
  assert.match(summary.message, /净用地面积 100\.00 m²/)
  assert.match(summary.message, /规划控高：30000 mm（30\.00 m）/)
  assert.match(summary.message, /退距规则：默认 1000 mm；east 2000 mm/)
  assert.match(summary.message, /周边遮挡体：已标记 1 个（当前快照加载 1 个）/)
  assert.match(summary.message, /场地地形：基准高程 12000\.0 mm/)
  unmount()
})

test('M2 视口缺失：遮挡体列表给可读原因，地形仍可写', async () => {
  const backend = createBackend({ context: CONTEXT })
  const { byRole, state, unmount } = mountPanel({ backend, viewport: null })
  await waitFor(() => state.get().context !== null, '面板读到场地上下文')
  assert.match(byRole('site-occluder-note').textContent, /三维视口未就绪/)
  assert.equal(byRole('site-occluder-list').children.length, 0)
  byRole('site-terrain-elevation').value = '500'
  byRole('site-terrain-elevation-apply').dispatch('click')
  await waitFor(() => postOf(backend, '/api/geo/document').length === 1, '无视口也能写地形')
  unmount()
})
