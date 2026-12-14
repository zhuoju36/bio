/**
 * 几何命令表测试（Node，不加载 DOM / three）。
 *
 * 钉住验收脚本依赖的稳定契约：
 *  - 命令表的 id / 中文标题 / 页签 / 组 / 顺序（P267 移除先建点再选点的
 *    曲线创建，改由 geo-draw-commands 交互式入口承担）；
 *  - 未加载、忙、点数量不足、没有选择、没有历史时的禁用与原因；
 *  - 「移动点」只在选中点对象时启用（选曲线/面一律禁用）；
 *  - 拾取控制器：圆/椭圆拾取中心后交给对话框、弧三点直接提交、样条 Enter/
 *    双击结束；失败时 `notify` 收到原文，无论成败都刷新功能区。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildIntersectionPointPayloads,
  buildJoinScriptActions,
  buildLoftPayload,
  buildMeshBooleanPayload,
  buildPatchPayload,
  buildProjectPointPayload,
  buildSplitPayloads,
  buildSweepPayload,
  createGeoCommands,
  createGeoLayerCommands,
  createGeoMeshCommands,
  createGeoPickController,
  formatMeshRemeshNotice,
  curveEditUnavailableReason,
  findCoincidentPoint,
  geoPointCount,
  joinPolylines as joinPolylinesRaw,
  joinUnavailableReason,
  meshJoinSelectionReason,
  meshSelectionReason,
  meshTrimSelectionReason,
  nurbsInfoTarget,
  nurbsInfoUnavailableReason,
  nurbsKnotEditTarget,
  nurbsKnotEditUnavailableReason,
  nurbsWeightTarget,
  nurbsWeightUnavailableReason,
  parseMeshBooleanOp,
  parseMeshExportFormat,
  parseMeshRemeshIterations,
  parseMeshRemeshTargetEdgeLength,
  parseMeshSimplifyRatio,
  parseSplitParameters,
  projectToCurveTarget,
  projectToCurveUnavailableReason,
  selectedCurveObjects,
  selectedMeshObjects,
  selectedMeshesInDocumentOrder,
  selectedObject,
  selectedObjectIds,
  targetLayer,
} from '../geo-commands.js'
import { selectionSpecReason } from '../geo-command-session.js'

/**
 * 测试夹具包装：joinPolylines 的产品实现只认 `nurbs-curve + primitive`；旧测试
 * 里的 line/polyline 字面量在这里先按同一点表转成新契约再调用。
 */
function joinPolylines(defs, points) {
  const base = Array.isArray(points) ? points : []
  const legacy = Array.isArray(defs) ? defs : []
  const normalized = normalizeLegacyObjects([...base, ...legacy])
  return joinPolylinesRaw(normalized.slice(base.length), base)
}

function makeDocument(pointCount) {
  const objects = []
  for (let index = 1; index <= pointCount; index += 1) {
    objects.push({ kind: 'point', id: `pt-${index}`, point: [index, 0, 0] })
  }
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: pointCount, curve: 0, surface: 0 },
    objects,
  }
}

/** 两点 + 一条直线 + 一个矩形面：用于验证「移动点」只认点对象。 */
function makeMixedDocument() {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 4, curve: 1, surface: 1 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [3, 0, 0] },
      { kind: 'point', id: 'pt-3', point: [0, 4, 0] },
      { kind: 'point', id: 'pt-4', point: [3, 4, 0] },
      { kind: 'line', id: 'cv-1', start: 'pt-1', end: 'pt-2' },
      { kind: 'planar-surface', id: 'sf-1', origin: 'pt-1', u: 'pt-2', v: 'pt-3' },
    ]),
  }
}

function makeState(overrides = {}) {
  return {
    document: makeDocument(0),
    history: { canUndo: false, canRedo: false, depth: 0 },
    selectedId: null,
    loaded: true,
    busy: false,
    status: 'ready',
    lastError: null,
    objectCount: 0,
    ...overrides,
  }
}

function makeActions(calls, overrides = {}) {
  const action = (name, result = { ok: true }) => async () => {
    calls.push(name)
    return result
  }
  return {
    pointDialog: action('pointDialog'),
    startLine: action('startLine'),
    startPolyline: action('startPolyline'),
    startSurface: action('startSurface'),
    startExtrudeSurface: action('startExtrudeSurface'),
    startRevolveSurface: action('startRevolveSurface'),
    startCircle: action('startCircle'),
    startArc: action('startArc'),
    startEllipse: action('startEllipse'),
    startSpline: action('startSpline'),
    startNurbs: action('startNurbs'),
    nurbsWeight: action('nurbsWeight'),
    nurbsInfo: action('nurbsInfo'),
    nurbsInsertKnot: action('nurbsInsertKnot'),
    nurbsRemoveKnot: action('nurbsRemoveKnot'),
    curveOffset: action('curveOffset'),
    curveTrim: action('curveTrim'),
    curveSplit: action('curveSplit'),
    curveIntersect: action('curveIntersect'),
    join: action('join'),
    projectToCurve: action('projectToCurve'),
    movePoint: action('movePoint'),
    deleteSelected: action('deleteSelected'),
    undo: action('undo'),
    redo: action('redo'),
    save: action('save'),
    open: action('open'),
    newDocument: action('newDocument'),
    import3dm: action('import3dm'),
    export3dm: action('export3dm'),
    scriptDialog: action('scriptDialog'),
    aiToolsDialog: action('aiToolsDialog'),
    ...overrides,
  }
}

function harness(overrides = {}) {
  const notified = []
  const refreshed = []
  const calls = []
  let state = makeState(overrides)
  const actions = makeActions(calls, overrides.actions)
  const commands = createGeoCommands({
    getState: () => state,
    notify: (message, kind) => notified.push({ message, kind }),
    refreshRibbon: () => refreshed.push(1),
    actions,
  })
  return {
    commands,
    calls,
    notified,
    refreshed,
    setState: (next) => {
      state = { ...state, ...next }
    },
    byId: (id) => commands.find((command) => command.id === id),
  }
}

test('命令表：建模页「几何」组，32 个命令的 id/标题/顺序固定（P190 加连接/投影，阶段 B 加 NURBS，P221 加节点编辑，P267 移除点选创建）', () => {
  const { commands } = harness()
  assert.deepEqual(
    commands.map((command) => [
      command.id,
      command.title,
      command.tab,
      command.group,
      command.groupLabel,
    ]),
    [
      ['cad3d.geo.curve-offset', '偏移曲线…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.curve-divide', '定数等分…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.curve-divide-distance', '定距等分…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.curve-trim', '修剪…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.curve-split', '打断…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.curve-intersect', '相交…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.curve-extend', '延伸…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.join', '连接', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.project-to-curve', '投影到曲线…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.nurbs-weight', '编辑权重…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.nurbs-info', 'NURBS 信息', 'model', 'cad3d-geo', '几何'],
      ['cad3d.nurbs.insert-knot', '插入节点…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.nurbs.remove-knot', '删除节点…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.surface', '矩形面', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.extrude-surface', '拉伸面…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.revolve-surface', '旋转面…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.loft-surface', '放样面…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.sweep-surface', '扫掠面…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.patch-surface', '四边补面…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.delete', '删除', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.undo', '撤销', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.redo', '重做', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.save', '保存', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.save-as', '另存为…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.open', '打开', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.new', '新建', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.import-3dm', '导入 3dm…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.export-3dm', '导出 3dm…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.import-dxf', '导入 DXF…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.export-dxf', '导出 DXF…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.script', '运行脚本…', 'model', 'cad3d-geo', '几何'],
      ['cad3d.geo.ai-tools', 'AI 工具…', 'model', 'cad3d-geo', '几何'],
    ],
  )
  assert.deepEqual(
    commands.map((command) => command.order),
    [
      71, 71.6, 71.7, 72, 73, 74, 74.5, 75, 76, 77, 78, 79, 79.5, 80, 85, 86, 87, 88, 89,
      100, 110, 120, 130, 135, 140, 150, 160, 170, 172, 174, 175, 180,
    ],
  )
  assert.ok(
    commands.every((command) => typeof command.icon === 'string' && command.icon.includes('<svg')),
  )
})

test('未加载：所有命令禁用，原因可读', () => {
  const { commands } = harness({ loaded: false, document: null, status: 'idle' })
  for (const command of commands) {
    assert.equal(command.enabled(), false, command.id)
    assert.match(command.disabledReason(), /尚未加载/, command.id)
  }
})

test('加载失败时：禁用原因为服务端/网络原文', () => {
  const { commands } = harness({
    loaded: false,
    document: null,
    status: 'error',
    lastError: '几何服务暂时不可用（HTTP 503）。',
  })
  assert.match(commands[0].disabledReason(), /HTTP 503/)
})

test('忙时禁用所有几何命令，原因「正在执行几何操作」', () => {
  const { commands } = harness({ busy: true })
  for (const command of commands) {
    assert.equal(command.enabled(), false, command.id)
    assert.match(command.disabledReason(), /正在执行几何操作/, command.id)
  }
})

test('点数为 0：保存/打开/新建/3dm 交换可用；按点创建的曲面禁用', () => {
  const { byId } = harness()
  assert.equal(byId('cad3d.geo.save').enabled(), true)
  assert.equal(byId('cad3d.geo.open').enabled(), true)
  assert.equal(byId('cad3d.geo.new').enabled(), true)
  // 导入替换文档、导出空文档（1 层 0 对象）都是合法操作：只受“未加载/忙”约束。
  assert.equal(byId('cad3d.geo.import-3dm').enabled(), true)
  assert.equal(byId('cad3d.geo.export-3dm').enabled(), true)
  assert.equal(byId('cad3d.geo.import-dxf').enabled(), true)
  assert.equal(byId('cad3d.geo.export-dxf').enabled(), true)

  for (const [id, reason] of [
    ['cad3d.geo.surface', /3 个点/],
    ['cad3d.geo.extrude-surface', /3 个点/],
    ['cad3d.geo.revolve-surface', /3 个点/],
  ]) {
    assert.equal(byId(id).enabled(), false, id)
    assert.match(byId(id).disabledReason(), reason, id)
  }
  // P242：删除不再因“无选择”禁用；没有选择时命令进入选择阶段。
  // P312：独立「移动点」命令已移除（由「移动…」批量变换覆盖）。
  assert.equal(byId('cad3d.geo.move'), undefined)
  assert.equal(byId('cad3d.geo.delete').enabled(), true)
  assert.equal(byId('cad3d.geo.delete').disabledReason(), '')
  assert.equal(byId('cad3d.geo.undo').enabled(), false)
  assert.match(byId('cad3d.geo.undo').disabledReason(), /没有可撤销/)
  assert.equal(byId('cad3d.geo.redo').enabled(), false)
  assert.match(byId('cad3d.geo.redo').disabledReason(), /没有可重做/)
})

test('点数门槛：曲面仍按点对象数量禁用；曲线创建已改为交互式（P267）', () => {
  const onePoint = makeDocument(1)
  const { byId, setState } = harness({ document: onePoint, objectCount: 1 })
  assert.equal(geoPointCount(makeState({ document: onePoint })), 1)
  // 旧曲线创建命令已从命令表移除，不再有“先建 1/2/3 个点”的门槛。
  assert.equal(byId('cad3d.geo.line'), undefined)
  assert.equal(byId('cad3d.geo.polyline'), undefined)
  assert.equal(byId('cad3d.geo.circle'), undefined)
  assert.equal(byId('cad3d.geo.arc'), undefined)
  assert.equal(byId('cad3d.geo.ellipse'), undefined)
  assert.equal(byId('cad3d.geo.spline'), undefined)
  assert.equal(byId('cad3d.geo.nurbs'), undefined)
  assert.equal(byId('cad3d.geo.surface').enabled(), false)
  assert.match(byId('cad3d.geo.surface').disabledReason(), /3 个点/)

  setState({ document: makeDocument(3), objectCount: 3 })
  assert.equal(byId('cad3d.geo.surface').enabled(), true)
  assert.equal(byId('cad3d.geo.extrude-surface').enabled(), true)
  assert.equal(byId('cad3d.geo.revolve-surface').enabled(), true)
})

test('P312：独立「移动点」命令已移除（由「移动…」覆盖）', () => {
  const { byId } = harness({ document: makeMixedDocument() })
  assert.equal(byId('cad3d.geo.move'), undefined)
})

test('选择与历史：决定删除/撤销/重做是否可用', () => {
  const { byId, setState } = harness({
    history: { canUndo: true, canRedo: true, depth: 2 },
  })
  assert.equal(byId('cad3d.geo.undo').enabled(), true)
  assert.equal(byId('cad3d.geo.redo').enabled(), true)
  // P242：删除的可用性只看 loaded/busy；选择在命令执行阶段完成。
  assert.equal(byId('cad3d.geo.delete').enabled(), true)
  assert.equal(byId('cad3d.geo.delete').disabledReason(), '')

  setState({ selectedId: 'pt-1', objectCount: 1 })
  assert.equal(byId('cad3d.geo.delete').enabled(), true)
  assert.equal(byId('cad3d.geo.delete').disabledReason(), '')
})

test('run：失败把服务端原文交给 notify，并刷新功能区', async () => {
  const notified = []
  const refreshed = []
  const calls = []
  const commands = createGeoCommands({
    getState: () => makeState({ document: makeDocument(2), objectCount: 2 }),
    notify: (message, kind) => notified.push({ message, kind }),
    refreshRibbon: () => refreshed.push(1),
    actions: makeActions(calls, {
      save: async () => ({ ok: false, message: '保存失败：磁盘只读' }),
    }),
  })
  const save = commands.find((command) => command.id === 'cad3d.geo.save')
  await save.run()
  assert.deepEqual(notified, [{ message: '保存失败：磁盘只读', kind: 'error' }])
  assert.equal(refreshed.length, 1)
})

test('run：成功不弹错误；抛异常时也给出原文并刷新', async () => {
  const notified = []
  const refreshed = []
  const calls = []
  let shouldThrow = false
  const commands = createGeoCommands({
    getState: () => makeState({ document: makeDocument(3), objectCount: 3 }),
    notify: (message, kind) => notified.push({ message, kind }),
    refreshRibbon: () => refreshed.push(1),
    actions: makeActions(calls, {
      save: () =>
        shouldThrow
          ? (() => {
              throw new Error('渲染器未就绪')
            })()
          : { ok: true },
    }),
  })
  await commands.find((command) => command.id === 'cad3d.geo.save').run()
  assert.deepEqual(notified, [])
  assert.equal(refreshed.length, 1)

  shouldThrow = true
  await commands.find((command) => command.id === 'cad3d.geo.save').run()
  assert.deepEqual(notified, [{ message: '渲染器未就绪', kind: 'error' }])
  assert.equal(refreshed.length, 2)
})

test('拾取控制器：点数不足直接拒绝，不进入拾取模式', () => {
  const state = makeState({ document: makeDocument(1), objectCount: 1 })
  const controller = createGeoPickController({
    session: {
      getState: () => state,
      select: () => null,
      create: async () => ({ ok: true }),
      getSelectedId: () => null,
    },
    notify: () => {},
  })
  const result = controller.startLine()
  assert.equal(result.ok, false)
  assert.match(result.message, /至少需要 2 个点对象/)
  assert.equal(controller.isActive(), false)
  const arc = controller.startArc()
  assert.equal(arc.ok, false)
  assert.match(arc.message, /至少需要 3 个点对象/)
  const spline = controller.startSpline()
  assert.equal(spline.ok, false)
  assert.match(spline.message, /至少需要 2 个点对象/)
  const circle = controller.startCircle()
  assert.equal(circle.ok, true)
  assert.equal(controller.getMode(), 'circle')
  controller.dispose()
})

test('拾取控制器：选择同步与多段线结束规则', async () => {
  const state = makeState({ document: makeDocument(3), objectCount: 3 })
  const created = []
  let selected = null
  const session = {
    getState: () => state,
    select: (id) => {
      selected = id
      return id
    },
    getSelectedId: () => selected,
    create: async (payload) => {
      created.push(payload)
      return { ok: true, id: 'cv-1' }
    },
  }
  const controller = createGeoPickController({ session, notify: () => {} })

  // 不在拾取模式：点击交给选择，空白清空。
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  assert.equal(selected, 'pt-1')
  controller.handlePick(null)
  assert.equal(selected, null)

  const started = controller.startPolyline()
  assert.equal(started.ok, true)
  assert.equal(controller.getMode(), 'polyline')
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  controller.handlePick({ id: 'pt-2', kind: 'point' })
  // 双击的第二次点击落在同一个末点：静默忽略，不产生重复点。
  const duplicate = controller.handlePick({ id: 'pt-2', kind: 'point' })
  assert.equal(duplicate.duplicate, true)
  const ended = await controller.handleDoubleClick()
  assert.equal(ended.ok, true)
  assert.deepEqual(created[0], {
    kind: 'nurbs-curve',
    primitive: {
      kind: 'polyline',
      vertices: [
        [1, 0, 0],
        [2, 0, 0],
      ],
      closed: false,
    },
  })
  assert.equal(controller.isActive(), false)
  controller.dispose()
})

test('拾取控制器：直线/弧达到点数直接创建，payload 字段与契约一致', async () => {
  const state = makeState({ document: makeDocument(4), objectCount: 4 })
  const created = []
  const session = {
    getState: () => state,
    select: () => null,
    getSelectedId: () => null,
    create: async (payload) => {
      created.push(payload)
      return { ok: true, id: `cv-${created.length}` }
    },
  }
  const controller = createGeoPickController({ session, notify: () => {} })

  controller.startLine()
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  await controller.handlePick({ id: 'pt-2', kind: 'point' })
  assert.deepEqual(created[0], {
    kind: 'nurbs-curve',
    primitive: { kind: 'line', start: [1, 0, 0], end: [2, 0, 0] },
  })

  const arcStarted = controller.startArc()
  assert.equal(arcStarted.ok, true)
  const arcState = makeState({
    document: {
      ...makeDocument(3),
      objects: [
        { kind: 'point', id: 'pt-1', point: [1, 0, 0] },
        { kind: 'point', id: 'pt-2', point: [2, 1, 0] },
        { kind: 'point', id: 'pt-3', point: [3, 0, 0] },
      ],
    },
    objectCount: 3,
  })
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  controller.handlePick({ id: 'pt-2', kind: 'point' })
  // 控制器从 session 读文档；这里换一份非共线点文档再提交。
  const originalGetState = session.getState
  session.getState = () => arcState
  const arcDone = await controller.handlePick({ id: 'pt-3', kind: 'point' })
  session.getState = originalGetState
  assert.equal(arcDone.ok, true)
  assert.equal(created[1].kind, 'nurbs-curve')
  assert.equal(created[1].primitive.kind, 'arc')
  assert.equal(created[1].primitive.center[0], 2)
  assert.equal(created[1].primitive.center[1], 0)
  assert.equal(created[1].primitive.radius, 1)
  assert.equal(controller.isActive(), false)
  controller.dispose()
})

test('拾取控制器：圆/椭圆拾取中心后打开对话框，拾取器本身不发创建请求', async () => {
  const state = makeState({ document: makeDocument(3), objectCount: 3 })
  const created = []
  const opened = []
  const session = {
    getState: () => state,
    select: () => null,
    getSelectedId: () => null,
    create: async (payload) => {
      created.push(payload)
      return { ok: true, id: 'cv-9' }
    },
  }
  const controller = createGeoPickController({
    session,
    notify: () => {},
    dialogs: {
      circle: (centerId) => {
        opened.push(['circle', centerId])
        return { ok: true, opened: true }
      },
      ellipse: (centerId) => {
        opened.push(['ellipse', centerId])
        return { ok: true, opened: true }
      },
    },
  })

  const circle = controller.startCircle()
  assert.equal(circle.ok, true)
  assert.equal(controller.getMode(), 'circle')
  const circleResult = await controller.handlePick({ id: 'pt-2', kind: 'point' })
  assert.equal(circleResult.ok, true)
  assert.deepEqual(opened[0], ['circle', 'pt-2'])
  assert.equal(controller.isActive(), false, '打开对话框前结束拾取模式')
  assert.deepEqual(created, [], '创建请求由对话框发，控制器不重复发')

  controller.startEllipse()
  await controller.handlePick({ id: 'pt-3', kind: 'point' })
  assert.deepEqual(opened[1], ['ellipse', 'pt-3'])
  controller.dispose()
})

test('拾取控制器：圆对话框打不开时给出错误原文并退出拾取', async () => {
  const state = makeState({ document: makeDocument(1), objectCount: 1 })
  const messages = []
  const controller = createGeoPickController({
    session: {
      getState: () => state,
      select: () => null,
      getSelectedId: () => null,
      create: async () => ({ ok: true }),
    },
    notify: (message) => messages.push(message),
    dialogs: {
      circle: () => ({ ok: false, message: '当前宿主没有对话框能力（openDialog），无法创建圆。' }),
    },
  })
  controller.startCircle()
  const result = await controller.handlePick({ id: 'pt-1', kind: 'point' })
  assert.equal(result.ok, false)
  assert.match(result.message, /openDialog/)
  assert.ok(messages.some((message) => message.includes('openDialog')))
  assert.equal(controller.isActive(), false)
  controller.dispose()
})

test('拾取控制器：样条连续拾取，Enter/双击结束（≥2 点），Esc 取消', async () => {
  const state = makeState({ document: makeDocument(4), objectCount: 4 })
  const created = []
  const messages = []
  const session = {
    getState: () => state,
    select: () => null,
    getSelectedId: () => null,
    create: async (payload) => {
      created.push(payload)
      return { ok: true, id: 'cv-1' }
    },
  }
  const controller = createGeoPickController({
    session,
    notify: (message) => messages.push(message),
  })

  assert.equal(controller.startSpline().ok, true)
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  controller.handlePick({ id: 'pt-2', kind: 'point' })
  controller.handlePick({ id: 'pt-3', kind: 'point' })
  // 双击结束：第二次点击落在同一个末点，静默忽略。
  assert.equal(controller.handlePick({ id: 'pt-3', kind: 'point' }).duplicate, true)
  const ended = await controller.handleDoubleClick()
  assert.equal(ended.ok, true)
  assert.deepEqual(created[0], {
    kind: 'nurbs-curve',
    primitive: {
      kind: 'spline',
      fitPoints: [
        [1, 0, 0],
        [2, 0, 0],
        [3, 0, 0],
      ],
      closed: false,
    },
  })
  assert.equal(controller.isActive(), false)

  // 少于 2 点时结束被拒绝，不产生对象。
  controller.startSpline()
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  const short = await controller.endSpline()
  assert.equal(short.ok, false)
  assert.match(short.message, /至少需要 2 个点/)
  assert.ok(messages.some((message) => message.includes('样条至少需要 2 个点')))
  assert.equal(created.length, 1)
  controller.cancel()
  controller.dispose()
})

test('拾取控制器：只接受点对象，Esc 取消不提交', () => {
  const state = makeState({ document: makeDocument(3), objectCount: 3 })
  const messages = []
  const controller = createGeoPickController({
    session: {
      getState: () => state,
      select: () => null,
      create: async () => {
        throw new Error('不应提交')
      },
      getSelectedId: () => null,
    },
    notify: (message) => messages.push(message),
  })
  controller.startLine()
  const rejected = controller.handlePick({ id: 'cv-1', kind: 'line' })
  assert.equal(rejected.ok, false)
  assert.match(rejected.message, /请点选点对象/)
  assert.equal(controller.getPicked().length, 0)
  controller.cancel()
  assert.equal(controller.isActive(), false)
  assert.ok(messages.some((message) => message.includes('已取消')))
  controller.dispose()
})


/* ─────────────────────── P171 图层命令 ─────────────────────── */

/** v2 文档：ly-1 当前层（pt-1 可见点）、ly-2 墙体（pt-2 锁定层上的点）。 */
function layerDocument(overrides = {}) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [
      { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 },
      { id: 'ly-2', name: '墙体', color: '#FF8800', visible: true, locked: false, order: 1 },
      { id: 'ly-3', name: '锁定层', visible: true, locked: true, order: 2 },
    ],
    currentLayerId: 'ly-1',
    counters: { point: 2, curve: 0, surface: 0, layer: 3 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [1, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-3', point: [2, 0, 0] },
    ]),
    ...overrides,
  }
}

function makeLayerActions(calls, overrides = {}) {
  const action = (name, result = { ok: true }) => async () => {
    calls.push(name)
    return result
  }
  return {
    newLayer: action('newLayer'),
    renameLayer: action('renameLayer'),
    colorLayer: action('colorLayer'),
    deleteLayer: action('deleteLayer'),
    setCurrentLayer: action('setCurrentLayer'),
    assignLayer: action('assignLayer'),
    ...overrides,
  }
}

function layerHarness(overrides = {}) {
  const notified = []
  const refreshed = []
  const calls = []
  const document = overrides.document ?? layerDocument()
  let state = {
    document,
    history: { canUndo: false, canRedo: false, depth: 0 },
    selectedId: null,
    selectedIds: [],
    selectedLayerId: null,
    loaded: true,
    busy: false,
    status: 'ready',
    lastError: null,
    objectCount: document.objects.length,
    ...overrides,
  }
  const commands = createGeoLayerCommands({
    getState: () => state,
    notify: (message, kind) => notified.push({ message, kind }),
    refreshRibbon: () => refreshed.push(1),
    actions: makeLayerActions(calls, overrides.actions),
  })
  return {
    commands,
    calls,
    notified,
    refreshed,
    setState: (next) => {
      state = { ...state, ...next }
    },
    byId: (id) => commands.find((command) => command.id === id),
  }
}

test('图层命令表：建模页「图层」组，六个命令的 id/标题/顺序固定', () => {
  const { commands } = layerHarness()
  assert.deepEqual(
    commands.map((command) => [
      command.id,
      command.title,
      command.tab,
      command.group,
      command.groupLabel,
    ]),
    [
      ['cad3d.geo.layer-new', '新建图层…', 'model', 'cad3d-geo-layer', '图层'],
      ['cad3d.geo.layer-rename', '重命名图层…', 'model', 'cad3d-geo-layer', '图层'],
      ['cad3d.geo.layer-color', '图层颜色…', 'model', 'cad3d-geo-layer', '图层'],
      ['cad3d.geo.layer-delete', '删除图层…', 'model', 'cad3d-geo-layer', '图层'],
      ['cad3d.geo.layer-current', '设为当前图层', 'model', 'cad3d-geo-layer', '图层'],
      ['cad3d.geo.assign-layer', '移到图层…', 'model', 'cad3d-geo-layer', '图层'],
    ],
  )
  assert.deepEqual(
    commands.map((command) => command.order),
    [200, 210, 220, 230, 240, 250],
  )
  assert.ok(
    commands.every((command) => typeof command.icon === 'string' && command.icon.includes('<svg')),
  )
})

test('图层命令：未加载 / 忙时全部禁用，原因可读', () => {
  const notLoaded = layerHarness({ loaded: false, document: null })
  for (const command of notLoaded.commands) {
    assert.equal(command.enabled(), false, command.id)
    assert.match(command.disabledReason(), /尚未加载/, command.id)
  }
  const busy = layerHarness({ busy: true })
  for (const command of busy.commands) {
    assert.equal(command.enabled(), false, command.id)
    assert.match(command.disabledReason(), /正在执行几何操作/, command.id)
  }
})

test('目标层：选中层优先，其次当前层；删除/切换命令按文档状态禁用', () => {
  const { byId, setState } = layerHarness()
  assert.equal(
    targetLayer({ document: layerDocument(), selectedLayerId: null, loaded: true }).id,
    'ly-1',
  )
  setState({ selectedLayerId: 'ly-2' })
  assert.equal(
    targetLayer({ document: layerDocument(), selectedLayerId: 'ly-2', loaded: true }).id,
    'ly-2',
  )

  // 两层且目标层是当前层：不能删；切层命令也禁用（已经是当前层）。
  assert.equal(byId('cad3d.geo.layer-delete').enabled(), true)
  assert.equal(byId('cad3d.geo.layer-delete').disabledReason(), '')
  assert.equal(byId('cad3d.geo.layer-current').enabled(), true)

  setState({ selectedLayerId: null })
  assert.equal(byId('cad3d.geo.layer-delete').enabled(), false)
  assert.match(byId('cad3d.geo.layer-delete').disabledReason(), /不能删除当前图层/)
  assert.equal(byId('cad3d.geo.layer-current').enabled(), false)
  assert.match(byId('cad3d.geo.layer-current').disabledReason(), /已经是当前图层/)
})

test('最后一层：删除命令禁用并说明原因', () => {
  const single = layerDocument({
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    objects: normalizeLegacyObjects([]),
  })
  const { byId } = layerHarness({ document: single, objectCount: 0 })
  assert.equal(byId('cad3d.geo.layer-delete').enabled(), false)
  assert.match(byId('cad3d.geo.layer-delete').disabledReason(), /只有一个图层/)
  assert.equal(byId('cad3d.geo.layer-rename').enabled(), true, '仍可重命名最后一层')
})

test('重命名/改色：没有图层信息时禁用并提示先选层', () => {
  const legacy = { document: makeDocument(1), objectCount: 1 }
  const { byId } = layerHarness(legacy)
  for (const id of ['cad3d.geo.layer-rename', 'cad3d.geo.layer-color']) {
    assert.equal(byId(id).enabled(), false, id)
    assert.match(byId(id).disabledReason(), /先在图层面板选择一个图层/, id)
  }
  assert.equal(byId('cad3d.geo.layer-new').enabled(), true, '新建层不依赖已有图层')
})

test('移到图层：无选择也不再禁用（C1），执行时走 selection 元数据', () => {
  const { byId, setState } = layerHarness()
  const assign = byId('cad3d.geo.assign-layer')
  // C1：可用性只看 loaded/busy；无选择时命令进入 awaitSelection。
  assert.equal(assign.enabled(), true)
  assert.equal(assign.disabledReason(), '')
  assert.equal(assign.selection.action, '移到图层')
  assert.equal(assign.selection.min, 1)

  // 新建图层本来就不需要选择：保持可用（同一图层组的对照项）。
  assert.equal(byId('cad3d.geo.layer-new').enabled(), true)
  assert.equal(byId('cad3d.geo.layer-new').disabledReason(), '')
  assert.equal(byId('cad3d.geo.layer-new').selection, undefined)

  setState({ selectedId: 'pt-1', selectedIds: ['pt-1'] })
  assert.equal(byId('cad3d.geo.assign-layer').enabled(), true)

  setState({ selectedId: 'pt-1', selectedIds: ['pt-1', 'pt-2'] })
  assert.equal(byId('cad3d.geo.assign-layer').enabled(), true)
  assert.deepEqual(selectedObjectIds({ selectedId: 'pt-1', selectedIds: ['pt-1', 'pt-2'] }), [
    'pt-1',
    'pt-2',
  ])
  assert.deepEqual(selectedObjectIds({ selectedId: 'pt-1' }), ['pt-1'])
  assert.deepEqual(selectedObjectIds({ selectedId: null }), [])
})

test('执行与失败：调用对应动作、失败原文 notify、总是刷新功能区', async () => {
  const { byId, calls, notified, refreshed } = layerHarness({
    actions: {
      deleteLayer: async () => {
        calls.push('deleteLayer')
        return { ok: false, message: '图层 ly-1 是当前图层，不能删除；请先切换到其它图层' }
      },
    },
  })
  await byId('cad3d.geo.layer-new').run()
  await byId('cad3d.geo.layer-delete').run()
  assert.deepEqual(calls, ['newLayer', 'deleteLayer'])
  assert.equal(notified.length, 1)
  assert.match(notified[0].message, /当前图层，不能删除/)
  assert.equal(notified[0].kind, 'error')
  assert.ok(refreshed.length >= 2, '无论成败都刷新功能区')
})

test('锁定层：点数量不计入；移动/删除仍可进入选择，锁定原因在选对象时给出', () => {
  const state = {
    document: layerDocument(),
    selectedId: 'pt-2',
    selectedIds: ['pt-2'],
    loaded: true,
    busy: false,
    history: { canUndo: false, canRedo: false, depth: 0 },
  }
  assert.equal(geoPointCount(state), 1, '锁定层的 pt-2 不可点选')
  const commands = createGeoCommands({
    getState: () => state,
    notify: () => {},
    actions: makeActions([]),
  })
  const byId = (id) => commands.find((command) => command.id === id)
  // P242：命令本身可用；锁定对象由选择阶段拒绝并说明原因（不会静默写入）。
  assert.equal(byId('cad3d.geo.delete').enabled(), true)
  assert.match(
    selectionSpecReason(state, ['pt-2'], byId('cad3d.geo.delete').selection),
    /锁定图层/,
  )
})

/* ─────────────── P172：拉伸面/旋转面命令与轮廓拾取 ─────────────── */

test('曲面命令：至少 3 个点才启用，禁用原因为同一句话', () => {
  const { byId, setState } = harness({
    document: makeDocument(2),
    objectCount: 2,
  })
  for (const id of ['cad3d.geo.extrude-surface', 'cad3d.geo.revolve-surface']) {
    assert.equal(byId(id).enabled(), false, id)
    assert.match(byId(id).disabledReason(), /3 个点/, id)
  }

  setState({ document: makeDocument(3), objectCount: 3 })
  assert.equal(byId('cad3d.geo.extrude-surface').enabled(), true)
  assert.equal(byId('cad3d.geo.revolve-surface').enabled(), true)
  assert.equal(byId('cad3d.geo.extrude-surface').disabledReason(), '')
  assert.equal(byId('cad3d.geo.revolve-surface').disabledReason(), '')
})

test('轮廓拾取：≥3 点后 Enter/双击结束，交给参数对话框且控制器不发 create', async () => {
  const state = makeState({ document: makeDocument(4), objectCount: 4 })
  const created = []
  const opened = []
  const session = {
    getState: () => state,
    select: () => null,
    getSelectedId: () => null,
    create: async (payload) => {
      created.push(payload)
      return { ok: true, id: 'sf-1' }
    },
  }
  const controller = createGeoPickController({
    session,
    notify: () => {},
    dialogs: {
      extrudeSurface: async (profile) => {
        opened.push({ kind: 'extrude', profile })
        return { ok: true }
      },
      revolveSurface: async (profile) => {
        opened.push({ kind: 'revolve', profile })
        return { ok: true }
      },
    },
  })

  const started = controller.startExtrudeSurface()
  assert.equal(started.ok, true)
  assert.equal(controller.getMode(), 'extrude-surface')
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  controller.handlePick({ id: 'pt-2', kind: 'point' })
  controller.handlePick({ id: 'pt-3', kind: 'point' })
  assert.deepEqual(controller.getPicked(), ['pt-1', 'pt-2', 'pt-3'])
  const ended = await controller.handleDoubleClick()
  assert.equal(ended.ok, true)
  assert.deepEqual(opened[0], { kind: 'extrude', profile: ['pt-1', 'pt-2', 'pt-3'] })
  assert.equal(controller.isActive(), false)

  const revolve = controller.startRevolveSurface()
  assert.equal(revolve.ok, true)
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  controller.handlePick({ id: 'pt-2', kind: 'point' })
  controller.handlePick({ id: 'pt-3', kind: 'point' })
  controller.handlePick({ id: 'pt-4', kind: 'point' })
  const revolveEnded = await controller.endSurfaceProfile()
  assert.equal(revolveEnded.ok, true)
  assert.deepEqual(opened[1], { kind: 'revolve', profile: ['pt-1', 'pt-2', 'pt-3', 'pt-4'] })
  assert.deepEqual(created, [], '轮廓拾取器只负责拾取，创建请求由对话框发')

  // 双击的第二次点击落在同一个末点：静默忽略，不弹重复点错误。
  controller.startExtrudeSurface()
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  const duplicate = controller.handlePick({ id: 'pt-1', kind: 'point' })
  assert.equal(duplicate.duplicate, true)
  controller.cancel()
})

test('轮廓拾取：不足 3 点结束只给警告并保留拾取模式', async () => {
  const state = makeState({ document: makeDocument(3), objectCount: 3 })
  const notified = []
  const opened = []
  const controller = createGeoPickController({
    session: {
      getState: () => state,
      select: () => null,
      getSelectedId: () => null,
      create: async () => ({ ok: true }),
    },
    notify: (message, kind) => notified.push({ message, kind }),
    dialogs: {
      extrudeSurface: async (profile) => {
        opened.push(profile)
        return { ok: true }
      },
    },
  })

  controller.startExtrudeSurface()
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  controller.handlePick({ id: 'pt-2', kind: 'point' })
  const ended = await controller.endSurfaceProfile()
  assert.equal(ended.ok, false)
  assert.match(ended.message, /3 个轮廓点/)
  assert.equal(controller.isActive(), true, '不足 3 点不应结束拾取')
  assert.deepEqual(opened, [])
  assert.match(notified[0].message, /3 个轮廓点/)
  assert.equal(notified[0].kind, 'warn')

  // 补第 3 点后可以正常结束。
  controller.handlePick({ id: 'pt-3', kind: 'point' })
  const done = await controller.endSurfaceProfile()
  assert.equal(done.ok, true)
  assert.deepEqual(opened, [['pt-1', 'pt-2', 'pt-3']])
})

test('轮廓拾取：点对象不足 3 个时 start 直接拒绝', () => {
  const controller = createGeoPickController({
    session: {
      getState: () => makeState({ document: makeDocument(2), objectCount: 2 }),
      select: () => null,
      create: async () => ({ ok: true }),
    },
    notify: () => {},
  })
  const extrude = controller.startExtrudeSurface()
  assert.equal(extrude.ok, false)
  assert.match(extrude.message, /至少需要 3 个点对象/)
  assert.equal(controller.isActive(), false)
  const revolve = controller.startRevolveSurface()
  assert.equal(revolve.ok, false)
  assert.match(revolve.message, /至少需要 3 个点对象/)
})

/* ─────────── P172/M3 第二批：放样/扫掠/四边补面命令与分段拾取 ─────────── */

test('剩余曲面命令：点数门槛 6/5/8，未加载与忙时同样禁用', () => {
  const five = harness({ document: makeDocument(5), objectCount: 5 })
  assert.equal(five.byId('cad3d.geo.loft-surface').enabled(), false)
  assert.match(five.byId('cad3d.geo.loft-surface').disabledReason(), /6 个点/)
  assert.equal(five.byId('cad3d.geo.sweep-surface').enabled(), true)
  assert.equal(five.byId('cad3d.geo.sweep-surface').disabledReason(), '')
  assert.equal(five.byId('cad3d.geo.patch-surface').enabled(), false)
  assert.match(five.byId('cad3d.geo.patch-surface').disabledReason(), /8 个点/)

  five.setState({ document: makeDocument(6), objectCount: 6 })
  assert.equal(five.byId('cad3d.geo.loft-surface').enabled(), true)
  assert.equal(five.byId('cad3d.geo.patch-surface').enabled(), false)

  five.setState({ document: makeDocument(8), objectCount: 8 })
  assert.equal(five.byId('cad3d.geo.patch-surface').enabled(), true)
  assert.equal(five.byId('cad3d.geo.patch-surface').disabledReason(), '')

  const unloaded = harness({ loaded: false, document: null })
  for (const id of [
    'cad3d.geo.loft-surface',
    'cad3d.geo.sweep-surface',
    'cad3d.geo.patch-surface',
  ]) {
    assert.equal(unloaded.byId(id).enabled(), false, id)
    assert.match(unloaded.byId(id).disabledReason(), /尚未加载/, id)
  }
  const busy = harness({ busy: true })
  for (const id of [
    'cad3d.geo.loft-surface',
    'cad3d.geo.sweep-surface',
    'cad3d.geo.patch-surface',
  ]) {
    assert.equal(busy.byId(id).enabled(), false, id)
    assert.match(busy.byId(id).disabledReason(), /正在执行几何操作/, id)
  }
})

test('buildLoftPayload：两截面 ≥3 点、点数一致、跨截面不复用点', () => {
  assert.deepEqual(
    buildLoftPayload(['pt-1', 'pt-2', 'pt-3'], ['pt-4', 'pt-5', 'pt-6']),
    {
      ok: true,
      payload: {
        kind: 'loft-surface',
        sections: [
          ['pt-1', 'pt-2', 'pt-3'],
          ['pt-4', 'pt-5', 'pt-6'],
        ],
      },
    },
  )

  const tooFew = buildLoftPayload(['pt-1', 'pt-2'], ['pt-3', 'pt-4', 'pt-5'])
  assert.equal(tooFew.ok, false)
  assert.match(tooFew.message, /第 1 个截面至少需要 3 个点/)

  const empty = buildLoftPayload([], ['pt-1', 'pt-2', 'pt-3'])
  assert.equal(empty.ok, false)
  assert.match(empty.message, /不能为空/)

  const notArray = buildLoftPayload(null, ['pt-1', 'pt-2', 'pt-3'])
  assert.equal(notArray.ok, false)
  assert.match(notArray.message, /必须是点引用数组/)

  const badId = buildLoftPayload(['pt-1', 'pt-2', 3], ['pt-4', 'pt-5', 'pt-6'])
  assert.equal(badId.ok, false)
  assert.match(badId.message, /无效的点引用/)

  const repeated = buildLoftPayload(['pt-1', 'pt-1', 'pt-2'], ['pt-4', 'pt-5', 'pt-6'])
  assert.equal(repeated.ok, false)
  assert.match(repeated.message, /重复/)

  const reused = buildLoftPayload(
    ['pt-1', 'pt-2', 'pt-3'],
    ['pt-2', 'pt-4', 'pt-5'],
  )
  assert.equal(reused.ok, false)
  assert.match(reused.message, /不能复用同一个点 pt-2/)

  const uneven = buildLoftPayload(
    ['pt-1', 'pt-2', 'pt-3'],
    ['pt-4', 'pt-5', 'pt-6', 'pt-7'],
  )
  assert.equal(uneven.ok, false)
  assert.match(uneven.message, /点数必须一致/)
})

test('buildSweepPayload：轮廓 ≥3、路径 ≥2，各自去重但允许交叉复用', () => {
  assert.deepEqual(buildSweepPayload(['pt-1', 'pt-2', 'pt-3'], ['pt-4', 'pt-5']), {
    ok: true,
    payload: {
      kind: 'sweep-surface',
      profile: ['pt-1', 'pt-2', 'pt-3'],
      path: ['pt-4', 'pt-5'],
    },
  })

  const shortProfile = buildSweepPayload(['pt-1', 'pt-2'], ['pt-3', 'pt-4'])
  assert.equal(shortProfile.ok, false)
  assert.match(shortProfile.message, /扫掠轮廓至少需要 3 个点/)

  const shortPath = buildSweepPayload(['pt-1', 'pt-2', 'pt-3'], ['pt-4'])
  assert.equal(shortPath.ok, false)
  assert.match(shortPath.message, /扫掠路径至少需要 2 个点/)

  const emptyPath = buildSweepPayload(['pt-1', 'pt-2', 'pt-3'], [])
  assert.equal(emptyPath.ok, false)
  assert.match(emptyPath.message, /不能为空/)

  const repeatedProfile = buildSweepPayload(
    ['pt-1', 'pt-2', 'pt-1'],
    ['pt-3', 'pt-4'],
  )
  assert.equal(repeatedProfile.ok, false)
  assert.match(repeatedProfile.message, /重复/)

  const repeatedPath = buildSweepPayload(
    ['pt-1', 'pt-2', 'pt-3'],
    ['pt-4', 'pt-4'],
  )
  assert.equal(repeatedPath.ok, false)
  assert.match(repeatedPath.message, /重复/)

  // 轮廓与路径允许共用同一个点（服务端语义如此），不应被客户端拦掉。
  assert.deepEqual(buildSweepPayload(['pt-1', 'pt-2', 'pt-3'], ['pt-1', 'pt-4']), {
    ok: true,
    payload: {
      kind: 'sweep-surface',
      profile: ['pt-1', 'pt-2', 'pt-3'],
      path: ['pt-1', 'pt-4'],
    },
  })

  const notArray = buildSweepPayload(['pt-1', 'pt-2', 'pt-3'], null)
  assert.equal(notArray.ok, false)
  assert.match(notArray.message, /扫掠路径必须是点引用数组/)
})

test('buildPatchPayload：恰好 4 条边界、每条 ≥2 点、跨边界不复用点', () => {
  assert.deepEqual(
    buildPatchPayload([
      ['pt-1', 'pt-2'],
      ['pt-3', 'pt-4'],
      ['pt-5', 'pt-6'],
      ['pt-7', 'pt-8'],
    ]),
    {
      ok: true,
      payload: {
        kind: 'patch-surface',
        boundaries: [
          ['pt-1', 'pt-2'],
          ['pt-3', 'pt-4'],
          ['pt-5', 'pt-6'],
          ['pt-7', 'pt-8'],
        ],
      },
    },
  )

  const three = buildPatchPayload([
    ['pt-1', 'pt-2'],
    ['pt-3', 'pt-4'],
    ['pt-5', 'pt-6'],
  ])
  assert.equal(three.ok, false)
  assert.match(three.message, /恰好 4 条边界（当前 3 条）/)

  const five = buildPatchPayload([
    ['pt-1', 'pt-2'],
    ['pt-3', 'pt-4'],
    ['pt-5', 'pt-6'],
    ['pt-7', 'pt-8'],
    ['pt-9', 'pt-10'],
  ])
  assert.equal(five.ok, false)
  assert.match(five.message, /恰好 4 条边界（当前 5 条）/)

  const notArray = buildPatchPayload(null)
  assert.equal(notArray.ok, false)
  assert.match(notArray.message, /4 条边界折线/)

  const short = buildPatchPayload([
    ['pt-1'],
    ['pt-2', 'pt-3'],
    ['pt-4', 'pt-5'],
    ['pt-6', 'pt-7'],
  ])
  assert.equal(short.ok, false)
  assert.match(short.message, /第 1 条边界至少需要 2 个点/)

  const empty = buildPatchPayload([
    [],
    ['pt-1', 'pt-2'],
    ['pt-3', 'pt-4'],
    ['pt-5', 'pt-6'],
  ])
  assert.equal(empty.ok, false)
  assert.match(empty.message, /不能为空/)

  const repeatedInside = buildPatchPayload([
    ['pt-1', 'pt-1'],
    ['pt-2', 'pt-3'],
    ['pt-4', 'pt-5'],
    ['pt-6', 'pt-7'],
  ])
  assert.equal(repeatedInside.ok, false)
  assert.match(repeatedInside.message, /重复/)

  const reusedAcross = buildPatchPayload([
    ['pt-1', 'pt-2'],
    ['pt-2', 'pt-3'],
    ['pt-4', 'pt-5'],
    ['pt-6', 'pt-7'],
  ])
  assert.equal(reusedAcross.ok, false)
  assert.match(reusedAcross.message, /第 2 条边界复用了已使用的点 pt-2/)

  const badId = buildPatchPayload([
    ['pt-1', false],
    ['pt-2', 'pt-3'],
    ['pt-4', 'pt-5'],
    ['pt-6', 'pt-7'],
  ])
  assert.equal(badId.ok, false)
  assert.match(badId.message, /无效的点引用/)
})

test('分段拾取：放样两截面 Enter 结束，最后一段组装 sections 并提交', async () => {
  const state = makeState({ document: makeDocument(8), objectCount: 8 })
  const created = []
  const session = {
    getState: () => state,
    select: () => null,
    getSelectedId: () => null,
    create: async (payload) => {
      created.push(payload)
      return { ok: true, id: 'sf-1' }
    },
  }
  const controller = createGeoPickController({ session, notify: () => {} })

  assert.equal(controller.startLoftSurface().ok, true)
  assert.equal(controller.getMode(), 'loft-surface')
  for (const id of ['pt-1', 'pt-2', 'pt-3', 'pt-4']) {
    controller.handlePick({ id, kind: 'point' })
  }
  const first = await controller.endSegment()
  assert.equal(first.ok, true)
  assert.equal(first.segment, 1)
  assert.deepEqual(controller.getSegments(), [['pt-1', 'pt-2', 'pt-3', 'pt-4']])
  assert.equal(controller.isActive(), true, '第 1 段结束仍留在命令里')

  for (const id of ['pt-5', 'pt-6', 'pt-7', 'pt-8']) {
    controller.handlePick({ id, kind: 'point' })
  }
  const done = await controller.endSegment()
  assert.equal(done.ok, true)
  assert.deepEqual(created, [
    {
      kind: 'loft-surface',
      sections: [
        ['pt-1', 'pt-2', 'pt-3', 'pt-4'],
        ['pt-5', 'pt-6', 'pt-7', 'pt-8'],
      ],
    },
  ])
  assert.equal(controller.isActive(), false)
  controller.dispose()
})

test('分段拾取：扫掠轮廓不足 3 点留在本段；路径齐后提交 profile/path', async () => {
  const state = makeState({ document: makeDocument(7), objectCount: 7 })
  const created = []
  const messages = []
  const session = {
    getState: () => state,
    select: () => null,
    getSelectedId: () => null,
    create: async (payload) => {
      created.push(payload)
      return { ok: true, id: 'sf-2' }
    },
  }
  const controller = createGeoPickController({
    session,
    notify: (message, kind) => messages.push({ message, kind }),
  })

  assert.equal(controller.startSweepSurface().ok, true)
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  controller.handlePick({ id: 'pt-2', kind: 'point' })
  const short = await controller.endSegment()
  assert.equal(short.ok, false)
  assert.match(short.message, /至少需要 3 个点/)
  assert.equal(controller.isActive(), true, '点数不足不能提前进入下一段')
  assert.equal(messages[0].kind, 'warn')

  controller.handlePick({ id: 'pt-3', kind: 'point' })
  assert.equal((await controller.endSegment()).ok, true)
  for (const id of ['pt-4', 'pt-5', 'pt-6']) {
    controller.handlePick({ id, kind: 'point' })
  }
  const done = await controller.endSegment()
  assert.equal(done.ok, true)
  assert.deepEqual(created, [
    {
      kind: 'sweep-surface',
      profile: ['pt-1', 'pt-2', 'pt-3'],
      path: ['pt-4', 'pt-5', 'pt-6'],
    },
  ])
  assert.equal(controller.isActive(), false)
  controller.dispose()
})

test('分段拾取：patch 四段；同坐标的已用点自动换成另一个未用点', async () => {
  const document = {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 8, curve: 0, surface: 0 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-3', point: [4, 0, 0] },
      { kind: 'point', id: 'pt-4', point: [4, 0, 0] },
      { kind: 'point', id: 'pt-5', point: [4, 2, 0] },
      { kind: 'point', id: 'pt-6', point: [4, 2, 0] },
      { kind: 'point', id: 'pt-7', point: [0, 2, 0] },
      { kind: 'point', id: 'pt-8', point: [0, 2, 0] },
    ]),
  }
  const state = makeState({ document, objectCount: 8 })
  const created = []
  const session = {
    getState: () => state,
    select: () => null,
    getSelectedId: () => null,
    create: async (payload) => {
      created.push(payload)
      return { ok: true, id: 'sf-3' }
    },
  }
  const controller = createGeoPickController({ session, notify: () => {} })

  // 视口在重合点上永远返回下标靠前的那个 id；这里按同样的行为模拟拾取。
  const clickCorner = (id) => controller.handlePick({ id, kind: 'point' })
  assert.equal(controller.startPatchSurface().ok, true)

  clickCorner('pt-1')
  clickCorner('pt-3')
  assert.equal((await controller.endSegment()).ok, true)

  clickCorner('pt-3') // 已用 → 自动换成同坐标的 pt-4
  clickCorner('pt-5')
  assert.equal((await controller.endSegment()).ok, true)

  clickCorner('pt-5') // → pt-6
  clickCorner('pt-7')
  assert.equal((await controller.endSegment()).ok, true)

  clickCorner('pt-7') // → pt-8
  clickCorner('pt-1') // → pt-2
  const done = await controller.endSegment()
  assert.equal(done.ok, true)
  assert.deepEqual(created, [
    {
      kind: 'patch-surface',
      boundaries: [
        ['pt-1', 'pt-3'],
        ['pt-4', 'pt-5'],
        ['pt-6', 'pt-7'],
        ['pt-8', 'pt-2'],
      ],
    },
  ])
  assert.equal(controller.isActive(), false)
  controller.dispose()
})

test('分段拾取：最后一段组装失败时 notify 原文并取消整条命令', async () => {
  const state = makeState({ document: makeDocument(7), objectCount: 7 })
  const created = []
  const messages = []
  const session = {
    getState: () => state,
    select: () => null,
    getSelectedId: () => null,
    create: async (payload) => {
      created.push(payload)
      return { ok: true, id: 'sf-1' }
    },
  }
  const controller = createGeoPickController({
    session,
    notify: (message, kind) => messages.push({ message, kind }),
  })

  controller.startLoftSurface()
  for (const id of ['pt-1', 'pt-2', 'pt-3']) controller.handlePick({ id, kind: 'point' })
  await controller.endSegment()
  for (const id of ['pt-4', 'pt-5', 'pt-6', 'pt-7']) {
    controller.handlePick({ id, kind: 'point' })
  }
  const failed = await controller.endSegment()
  assert.equal(failed.ok, false)
  assert.match(failed.message, /点数必须一致/)
  assert.deepEqual(created, [], '组装失败不发创建请求')
  assert.equal(controller.isActive(), false)
  assert.equal(messages[0].kind, 'error')
  assert.match(messages[0].message, /点数必须一致/)

  // Esc 取消整条命令：已结束的段也一并清空。
  controller.startPatchSurface()
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  await controller.endSegment()
  controller.cancel()
  assert.equal(controller.isActive(), false)
  assert.deepEqual(controller.getSegments(), [])
  controller.dispose()
})

test('分段拾取：跨段点到已用点且没有同坐标替代时立刻报重复', async () => {
  const state = makeState({ document: makeDocument(8), objectCount: 8 })
  const messages = []
  const controller = createGeoPickController({
    session: {
      getState: () => state,
      select: () => null,
      getSelectedId: () => null,
      create: async () => ({ ok: true, id: 'sf-1' }),
    },
    notify: (message, kind) => messages.push({ message, kind }),
  })

  controller.startPatchSurface()
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  controller.handlePick({ id: 'pt-2', kind: 'point' })
  await controller.endSegment()
  const rejected = controller.handlePick({ id: 'pt-1', kind: 'point' })
  assert.equal(rejected.ok, false)
  assert.match(rejected.message, /重复点/)
  assert.match(messages[0].message, /点 pt-1 已被本命令使用/)
  assert.equal(messages[0].kind, 'error')
  assert.equal(controller.isActive(), true, '报错后仍留在当前段，可继续换点')
  controller.cancel()
  controller.dispose()
})

/**
 * 曲线编辑命令的测试文档：
 *  - cv-1 圆、cv-2 弧、cv-3 样条、cv-4 直线；
 *  - cv-5 = trim(cv-1)（基础曲线是圆，可偏移）；
 *  - cv-6 = offset(cv-3)（基础曲线是样条，禁止偏移）。
 *
 * 坐标不是重点（命令只看 kind 与 source 链），但字段保持与文档结构一致。
 */
function makeCurveEditState(selectedIds, overrides = {}) {
  const objects = normalizeLegacyObjects([
    { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
    { kind: 'point', id: 'pt-2', point: [1, 1, 0] },
    { kind: 'point', id: 'pt-3', point: [1, 0, 0] },
    { kind: 'circle', id: 'cv-1', center: 'pt-1', normal: [0, 0, 1], radius: 1 },
    { kind: 'arc', id: 'cv-2', start: 'pt-3', through: 'pt-2', end: 'pt-1' },
    { kind: 'spline', id: 'cv-3', fitPoints: ['pt-1', 'pt-2', 'pt-3'], closed: false },
    { kind: 'line', id: 'cv-4', start: 'pt-1', end: 'pt-3' },
    { kind: 'trimmed-curve', id: 'cv-5', source: 'cv-1', start: 0, end: 0.5 },
    { kind: 'offset-curve', id: 'cv-6', source: 'cv-3', distance: 0.5 },
  ])
  return makeState({
    document: {
      format: 'bio-arch',
      version: 1,
      units: 'm',
      tolerance: 1e-6,
      counters: { point: 1, curve: 6, surface: 0 },
      objects,
    },
    selectedId: selectedIds[0] ?? null,
    selectedIds,
    objectCount: objects.length,
    ...overrides,
  })
}

test('曲线编辑命令：偏移保留旧启用口径；等分/修剪/打断/相交/延伸改为选择元数据（P298）', () => {
  const command = harness()
  const check = (id, state) => {
    command.setState(state)
    return command.byId(id)
  }

  // 偏移仍是“选中即启用”的旧口径（P174 legacy）。
  assert.equal(
    check('cad3d.geo.curve-offset', makeCurveEditState([])).enabled(),
    false,
  )
  assert.equal(
    check('cad3d.geo.curve-offset', makeCurveEditState(['cv-1'])).enabled(),
    true,
  )
  const splineOffset = check('cad3d.geo.curve-offset', makeCurveEditState(['cv-3']))
  assert.equal(splineOffset.enabled(), false)
  assert.match(splineOffset.disabledReason(), /spline|样条/)
  assert.equal(check('cad3d.geo.curve-offset', makeCurveEditState(['cv-5'])).enabled(), true)
  assert.equal(check('cad3d.geo.curve-offset', makeCurveEditState(['cv-6'])).enabled(), false)
  const lineOffset = check('cad3d.geo.curve-offset', makeCurveEditState(['cv-4']))
  assert.equal(lineOffset.enabled(), false)
  assert.match(lineOffset.disabledReason(), /不能偏移/)
  const twoForOffset = check('cad3d.geo.curve-offset', makeCurveEditState(['cv-1', 'cv-2']))
  assert.equal(twoForOffset.enabled(), false)
  assert.match(twoForOffset.disabledReason(), /需要恰好 1 条曲线（当前选中 2 个对象）/)

  // P298：五条命令无选择也可启动（选择阶段在命令执行期由 awaitSelection 接管），
  // 因此 enabled 只受 loaded/busy 影响；数量/类型由 selection 元数据表达。
  for (const id of [
    'cad3d.geo.curve-divide',
    'cad3d.geo.curve-divide-distance',
    'cad3d.geo.curve-trim',
    'cad3d.geo.curve-split',
    'cad3d.geo.curve-intersect',
    'cad3d.geo.curve-extend',
  ]) {
    assert.equal(check(id, makeCurveEditState([])).enabled(), true, id)
  }
  assert.equal(
    command.byId('cad3d.geo.curve-divide').selection.max,
    1,
  )
  assert.equal(command.byId('cad3d.geo.curve-intersect').selection.min, 2)
  assert.equal(command.byId('cad3d.geo.curve-trim').selection.label, '切割边')
  assert.equal(command.byId('cad3d.geo.curve-extend').selection.label, '边界')

  // 纯函数仍对旧调用方（legacy 对话框/单测）保持口径。
  const state = makeCurveEditState(['cv-1', 'cv-3'])
  assert.deepEqual(
    selectedCurveObjects(state).map((object) => object.id),
    ['cv-1', 'cv-3'],
  )
  assert.equal(curveEditUnavailableReason(state, 2, 'intersect'), null)
  assert.match(curveEditUnavailableReason(state, 1, 'offset'), /需要恰好 1 条曲线/)
})

test('分割参数解析：逗号分隔、升序、0..1 内部、重复值去重', () => {
  assert.deepEqual(parseSplitParameters('0.25,0.5'), { ok: true, parameters: [0.25, 0.5] })
  assert.deepEqual(parseSplitParameters(' 0.2 , 0.2 , 0.8 '), {
    ok: true,
    parameters: [0.2, 0.8],
  })
  for (const [text, pattern] of [
    ['', /不能为空/],
    ['0.2,,0.5', /有空项/],
    ['0.2,abc', /不是有效数字/],
    ['0,0.5', /必须在 \(0,1\) 内/],
    ['1,0.5', /必须在 \(0,1\) 内/],
    ['0.5,0.25', /必须按升序/],
  ]) {
    const parsed = parseSplitParameters(text)
    assert.equal(parsed.ok, false, text)
    assert.match(parsed.message, pattern, text)
  }
})

test('分割 payload：N 个参数 → N+1 段首尾相接，覆盖 [0,1]', () => {
  const built = buildSplitPayloads('cv-1', [0.25, 0.5])
  assert.equal(built.ok, true)
  assert.deepEqual(built.payloads, [
    { kind: 'trimmed-curve', source: 'cv-1', start: 0, end: 0.25 },
    { kind: 'trimmed-curve', source: 'cv-1', start: 0.25, end: 0.5 },
    { kind: 'trimmed-curve', source: 'cv-1', start: 0.5, end: 1 },
  ])
  // 单点→2 段；重复值去重后仍 2 段。
  assert.equal(buildSplitPayloads('cv-1', [0.5]).payloads.length, 2)
  assert.deepEqual(
    buildSplitPayloads('cv-1', [0.75, 0.25, 0.25]).payloads.map((payload) => [
      payload.start,
      payload.end,
    ]),
    [
      [0, 0.25],
      [0.25, 0.75],
      [0.75, 1],
    ],
  )
  // 源 id 缺失 / 空参数 / 越界参数都拒绝，不构造半批。
  assert.equal(buildSplitPayloads('', [0.5]).ok, false)
  assert.equal(buildSplitPayloads('cv-1', []).ok, false)
  assert.equal(buildSplitPayloads('cv-1', [1.5]).ok, false)
})

test('交点 payload：坐标 round 到 1e-6 去重，无交点返回空数组', () => {
  const built = buildIntersectionPointPayloads([
    { point: [1.0000004, 2.0000004, -0.0000004], parameterA: 0.1, parameterB: 0.9 },
    { point: [1, 2, 0], parameterA: 0.2, parameterB: 0.8 },
    { point: [3, 4, 5] },
    { point: [1, Number.NaN, 0] },
    { nope: true },
  ])
  assert.equal(built.ok, true)
  assert.deepEqual(built.payloads, [
    { kind: 'point', point: [1, 2, 0] },
    { kind: 'point', point: [3, 4, 5] },
  ])
  assert.deepEqual(buildIntersectionPointPayloads([]), { ok: true, payloads: [] })
  assert.deepEqual(buildIntersectionPointPayloads(null), { ok: true, payloads: [] })
})


/* ─────────────────── 网格命令（P176/M5b） ─────────────────── */

function makeMeshObject(id, triangleCount = 12) {
  return {
    kind: 'mesh',
    id,
    layerId: 'ly-1',
    positionsBase64: '',
    indicesBase64: '',
    triangleCount,
    vertexCount: 8,
  }
}

function makeMeshDocument() {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 0, surface: 0, mesh: 2, layer: 1 },
    objects: normalizeLegacyObjects([
      makeMeshObject('ms-1'),
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      makeMeshObject('ms-2', 8),
    ]),
  }
}

function meshHarness(selectedIds = []) {
  const calls = []
  const notified = []
  const refreshed = []
  let state = makeState({ document: makeMeshDocument(), selectedId: selectedIds[0] ?? null, selectedIds })
  const action = (name) => async () => {
    calls.push(name)
    return { ok: true }
  }
  const commands = createGeoMeshCommands({
    getState: () => state,
    notify: (message, kind) => notified.push({ message, kind }),
    refreshRibbon: () => refreshed.push(1),
    actions: {
      importMesh: action('importMesh'),
      booleanMeshes: action('booleanMeshes'),
      splitMesh: action('splitMesh'),
      trimMesh: action('trimMesh'),
      joinMeshes: action('joinMeshes'),
      extrudePolyMeshFaces: action('extrudePolyMeshFaces'),
      mergePolyMeshFaces: action('mergePolyMeshFaces'),
      explodePolyMesh: action('explodePolyMesh'),
      splitPolyMeshFace: action('splitPolyMeshFace'),
      loopCutPolyMesh: action('loopCutPolyMesh'),
      collapseEdgePolyMesh: action('collapseEdgePolyMesh'),
      extractMeshEdges: action('extractMeshEdges'),
      simplifyMesh: action('simplifyMesh'),
      remeshMesh: action('remeshMesh'),
      repairMesh: action('repairMesh'),
      weldMesh: action('weldMesh'),
      unweldMesh: action('unweldMesh'),
      cleanupMesh: action('cleanupMesh'),
      normalsMesh: action('normalsMesh'),
      fillHolesMesh: action('fillHolesMesh'),
      boundaryMesh: action('boundaryMesh'),
      analyzeCurvature: action('analyzeCurvature'),
      analyzeDraft: action('analyzeDraft'),
      analyzeEdges: action('analyzeEdges'),
      analyzeStats: action('analyzeStats'),
      showMeshDisplay: action('showMeshDisplay'),
      measureMesh: action('measureMesh'),
      exportMesh: action('exportMesh'),
    },
  })
  return {
    commands,
    calls,
    notified,
    refreshed,
    setState: (next) => {
      state = { ...state, ...next }
    },
    byId: (id) => commands.find((command) => command.id === id),
  }
}

test('网格命令表：二十二个固定 id/标题/组/顺序，未加载/忙一律禁用', () => {
  const { commands } = meshHarness()
  assert.deepEqual(
    commands.map((command) => [
      command.id,
      command.title,
      command.tab,
      command.group,
      command.groupLabel,
    ]),
    [
      ['cad3d.geo.mesh-import', '导入网格…', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-boolean', '网格布尔…', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-split', '分割网格…', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-trim', '修剪网格…', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-join', '合并网格…', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-extrude-face', '挤出面', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-merge-faces', '合并面', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-explode', '炸开网格', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-split-face', '劈面', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-loop-cut', '环切边', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-collapse-edge', '坍缩边', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-simplify', '减面…', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-remesh', '重网格…', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-quadremesh', '四边重网格…', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-repair', '修复网格', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-weld', '焊接网格…', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-unweld', '拆分网格…', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-cleanup', '清理网格', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-normals', '网格法向…', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-fill-holes', '补洞…', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-boundary', '提取边界', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-extract-edges', '提取边线', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-measure', '测量网格', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-curvature', '曲率分析', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-draft', '拔模角', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-analysis-edges', '边界/非流形边', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-stats', '网格统计', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-display', '网格显示…', 'model', 'cad3d-geo-mesh', '网格'],
      ['cad3d.geo.mesh-export', '导出网格…', 'model', 'cad3d-geo-mesh', '网格'],
    ],
  )
  assert.deepEqual(
    commands.map((command) => command.order),
    [300, 310, 311, 312, 313, 314, 315, 316, 317, 318, 319, 320, 325, 326, 330, 331, 332, 333, 334, 335, 336, 337, 340, 341, 342, 343, 344, 345, 350],
  )
  assert.ok(
    commands.every((command) => typeof command.icon === 'string' && command.icon.includes('<svg')),
  )
  const idle = meshHarness()
  idle.setState({ loaded: false, document: null })
  for (const command of idle.commands) {
    assert.equal(command.enabled(), false, command.id)
    assert.match(command.disabledReason(), /尚未加载/, command.id)
  }
  const busy = meshHarness(['ms-1'])
  busy.setState({ busy: true })
  for (const command of busy.commands) {
    assert.equal(command.enabled(), false, command.id)
    assert.match(command.disabledReason(), /正在执行/, command.id)
  }
})

test('网格选择原因：数量与类型不足都给可改文案', () => {
  const empty = makeState({ document: makeMeshDocument() })
  assert.equal(meshSelectionReason(empty, 1), '先选中 1 个网格。')
  assert.equal(meshSelectionReason(empty, 2), '先选中 2 个网格。')
  const one = makeState({
    document: makeMeshDocument(),
    selectedId: 'ms-1',
    selectedIds: ['ms-1'],
  })
  assert.equal(meshSelectionReason(one, 1), null)
  assert.match(meshSelectionReason(one, 2), /需要恰好 2 个网格（当前选中 1 个对象）/)
  const wrongKind = makeState({
    document: makeMeshDocument(),
    selectedId: 'pt-1',
    selectedIds: ['pt-1'],
  })
  assert.match(meshSelectionReason(wrongKind, 1), /是点，不是网格/)
  const two = makeState({
    document: makeMeshDocument(),
    selectedId: 'ms-2',
    selectedIds: ['ms-2', 'ms-1'],
  })
  assert.equal(meshSelectionReason(two, 2), null)
  assert.deepEqual(
    selectedMeshesInDocumentOrder(two).map((object) => object.id),
    ['ms-1', 'ms-2'],
    '布尔 a/b 按对象列表顺序，不按点选先后',
  )
  assert.deepEqual(
    selectedMeshObjects(two).map((object) => object.id),
    ['ms-2', 'ms-1'],
    '选择顺序仍在 selectedMeshObjects 里保留',
  )
  // 锁定层上的选中网格（快照可能在锁定前建立）：命令层直接给锁定原因。
  const lockedDocument = makeMeshDocument()
  lockedDocument.layers[0].locked = true
  const locked = makeState({
    document: lockedDocument,
    selectedId: 'ms-1',
    selectedIds: ['ms-1'],
  })
  assert.match(meshSelectionReason(locked, 1), /在锁定图层上，不能编辑/)
  const busy = makeState({ document: makeMeshDocument(), busy: true })
  assert.match(meshSelectionReason(busy, 1), /正在执行几何操作/)
})

test('网格命令启用（C3）：选择移入 selection 元数据，无选择也可先启动；运行转给注入动作', async () => {
  const one = meshHarness(['ms-1'])
  // C3：数量门槛不再写进 enabled()，而是 selection 元数据在 awaitSelection 里执行。
  for (const id of [
    'cad3d.geo.mesh-boolean',
    'cad3d.geo.mesh-simplify',
    'cad3d.geo.mesh-remesh',
    'cad3d.geo.mesh-quadremesh',
    'cad3d.geo.mesh-repair',
    'cad3d.geo.mesh-split',
    'cad3d.geo.mesh-trim',
    'cad3d.geo.mesh-join',
    'cad3d.geo.mesh-extract-edges',
    'cad3d.geo.mesh-measure',
    'cad3d.geo.mesh-export',
  ]) {
    assert.equal(one.byId(id).enabled(), true, id)
    assert.equal(one.byId(id).disabledReason(), '', id)
    assert.ok(one.byId(id).selection !== undefined, `${id} 带 selection 元数据`)
  }
  assert.equal(one.byId('cad3d.geo.mesh-import').enabled(), true)
  assert.equal(
    one.byId('cad3d.geo.mesh-weld').selection.subObjects,
    undefined,
    '焊接只接受整个网格',
  )
  assert.deepEqual(
    one.byId('cad3d.geo.mesh-unweld').selection.subObjects.kinds,
    ['mesh-edge'],
    '拆分接受边子对象',
  )
  // P254/C2：布尔是两组计划（第一组/第二组各 1 个网格），不再是单步 min=2。
  assert.equal(Array.isArray(one.byId('cad3d.geo.mesh-boolean').selection), true)
  assert.equal(one.byId('cad3d.geo.mesh-boolean').selection.length, 2)
  assert.match(one.byId('cad3d.geo.mesh-boolean').selection[0].label, /第一组/)
  assert.match(one.byId('cad3d.geo.mesh-boolean').selection[1].label, /第二组/)
  assert.equal(one.byId('cad3d.geo.mesh-join').selection.max, undefined)

  const two = meshHarness(['ms-1', 'ms-2'])
  assert.equal(two.byId('cad3d.geo.mesh-boolean').enabled(), true)
  assert.equal(two.byId('cad3d.geo.mesh-join').enabled(), true)
  assert.equal(two.byId('cad3d.geo.mesh-simplify').enabled(), true)

  await two.byId('cad3d.geo.mesh-boolean').run()
  await two.byId('cad3d.geo.mesh-join').run()
  await two.byId('cad3d.geo.mesh-simplify').run()
  await two.byId('cad3d.geo.mesh-remesh').run()
  await two.byId('cad3d.geo.mesh-split').run()
  await two.byId('cad3d.geo.mesh-trim').run()
  await two.byId('cad3d.geo.mesh-extract-edges').run()
  await two.byId('cad3d.geo.mesh-import').run()
  assert.deepEqual(two.calls, [
    'booleanMeshes',
    'joinMeshes',
    'simplifyMesh',
    'remeshMesh',
    'splitMesh',
    'trimMesh',
    'extractMeshEdges',
    'importMesh',
  ])
  assert.equal(two.refreshed.length, 8)
})

test('M3 修剪/合并选择门槛：网格+闭合多段线可修剪，混入非网格拒绝合并', () => {
  const document = makeMeshDocument()
  document.objects.push(...normalizeLegacyObjects([{
    kind: 'polyline',
    id: 'cv-1',
    layerId: 'ly-1',
    points: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
    ],
    closed: true,
  }]))
  const meshAndBoundary = makeState({
    document,
    selectedId: 'ms-1',
    selectedIds: ['ms-1', 'cv-1'],
  })
  assert.equal(meshTrimSelectionReason(meshAndBoundary), null)
  const boundaryOnly = makeState({
    document,
    selectedId: 'cv-1',
    selectedIds: ['cv-1'],
  })
  assert.match(meshTrimSelectionReason(boundaryOnly), /1 个网格/)
  const meshAndPoint = makeState({
    document,
    selectedId: 'ms-1',
    selectedIds: ['ms-1', 'pt-1'],
  })
  assert.match(meshTrimSelectionReason(meshAndPoint), /修剪只接受 1 个网格/)
  assert.match(meshJoinSelectionReason(meshAndPoint), /不是网格；合并只接受网格/)
  const twoMeshes = makeState({
    document,
    selectedId: 'ms-1',
    selectedIds: ['ms-1', 'ms-2'],
  })
  assert.equal(meshJoinSelectionReason(twoMeshes), null)
  const emptySelection = makeState({ document })
  assert.match(meshJoinSelectionReason(emptySelection), /至少 2 个网格/)
})

test('网格 payload/参数：布尔 op 白名单、减面 0.05–0.95、导出三格式', () => {
  const built = buildMeshBooleanPayload('ms-1', 'ms-2', 'union')
  assert.equal(built.ok, true)
  assert.deepEqual(built.payload, { a: 'ms-1', b: 'ms-2', op: 'union' })
  assert.deepEqual(buildMeshBooleanPayload('ms-1', 'ms-2', 'difference').payload, {
    a: 'ms-1',
    b: 'ms-2',
    op: 'difference',
  })
  assert.equal(buildMeshBooleanPayload('ms-1', 'ms-1', 'union').ok, false)
  assert.match(buildMeshBooleanPayload('ms-1', 'ms-2', 'xor').message, /未知的布尔运算/)
  assert.equal(buildMeshBooleanPayload('', 'ms-2', 'union').ok, false)

  assert.equal(parseMeshBooleanOp('intersection'), 'intersection')
  assert.equal(parseMeshBooleanOp('xor'), undefined)
  assert.equal(parseMeshExportFormat('ply'), 'ply')
  assert.equal(parseMeshExportFormat('step'), undefined)

  assert.deepEqual(parseMeshSimplifyRatio('0.5'), { ok: true, value: 0.5 })
  assert.deepEqual(parseMeshSimplifyRatio('0.05'), { ok: true, value: 0.05 })
  assert.deepEqual(parseMeshSimplifyRatio('0.95'), { ok: true, value: 0.95 })
  assert.match(parseMeshSimplifyRatio('0.04').message, /0\.05–0\.95/)
  assert.match(parseMeshSimplifyRatio('0.96').message, /0\.05–0\.95/)
  assert.match(parseMeshSimplifyRatio('').message, /不能为空/)
  assert.match(parseMeshSimplifyRatio('abc').message, /不是有效数字/)
})

test('重网格参数：目标边长 0/留空=自动；迭代 1–100 整数；越界给可改文案', () => {
  assert.deepEqual(parseMeshRemeshTargetEdgeLength(''), { ok: true, value: undefined })
  assert.deepEqual(parseMeshRemeshTargetEdgeLength('   '), { ok: true, value: undefined })
  assert.deepEqual(parseMeshRemeshTargetEdgeLength('0'), { ok: true, value: undefined })
  assert.deepEqual(parseMeshRemeshTargetEdgeLength('0.25'), { ok: true, value: 0.25 })
  assert.deepEqual(parseMeshRemeshTargetEdgeLength('2'), { ok: true, value: 2 })
  assert.equal(parseMeshRemeshTargetEdgeLength('-0.25').ok, false)
  assert.match(parseMeshRemeshTargetEdgeLength('-0.25').message, /必须大于 0/)
  assert.match(parseMeshRemeshTargetEdgeLength('abc').message, /不是有效数字/)
  assert.match(parseMeshRemeshTargetEdgeLength('Infinity').message, /不是有效数字/)

  assert.deepEqual(parseMeshRemeshIterations('5'), { ok: true, value: 5 })
  assert.deepEqual(parseMeshRemeshIterations(' 1 '), { ok: true, value: 1 })
  assert.deepEqual(parseMeshRemeshIterations('100'), { ok: true, value: 100 })
  assert.match(parseMeshRemeshIterations('').message, /不能为空/)
  assert.match(parseMeshRemeshIterations('0').message, /1–100 的整数/)
  assert.match(parseMeshRemeshIterations('101').message, /1–100 的整数/)
  assert.match(parseMeshRemeshIterations('5.5').message, /1–100 的整数/)
  assert.match(parseMeshRemeshIterations('abc').message, /不是有效数字/)
})

test('重网格提示：三角数 → 目标 → 体积；warnings 只带首条与总数', () => {
  assert.equal(
    formatMeshRemeshNotice({
      beforeTriangleCount: 12,
      triangleCount: 240,
      targetEdgeLength: 0.25,
      info: { triangleCount: 240, volume: 0.998413 },
      warnings: [],
    }),
    '重网格 12 → 240 三角，目标 0.25 m，体积 0.998 m³。',
  )
  assert.equal(
    formatMeshRemeshNotice({
      beforeTriangleCount: 12,
      triangleCount: 240,
      info: { triangleCount: 240, volume: 1 },
      warnings: ['体积误差 3.17% 超过 1%', '第二条不该出现'],
    }),
    '重网格 12 → 240 三角，目标 自动，体积 1.000 m³；警告 1/2：体积误差 3.17% 超过 1%。',
  )
  assert.equal(
    formatMeshRemeshNotice({ triangleCount: 8, targetEdgeLength: 0.5 }),
    '重网格 8 三角，目标 0.5 m。',
  )
})

test('3dm 交换命令：导入/导出调用 action；失败原文由命令包装器弹出', async () => {
  const calls = []
  const notified = []
  const commands = createGeoCommands({
    getState: () => makeState(),
    notify: (message, kind) => notified.push({ message, kind }),
    refreshRibbon: () => {},
    actions: makeActions(calls, {
      import3dm: async () => {
        calls.push('import3dm')
        return { ok: false, message: '不是有效的 3dm 文件', code: 'geo-3dm-invalid' }
      },
      export3dm: async () => {
        calls.push('export3dm')
        return { ok: false, message: '导出 3dm 失败：编码器未就绪', code: 'geo-3dm-export-failed' }
      },
      importDxf: async () => {
        calls.push('importDxf')
        return { ok: false, message: 'DXF 解析失败：DXF 读取器初始化失败', code: 'geo-dxf-parse-failed' }
      },
      exportDxf: async () => {
        calls.push('exportDxf')
        return {
          ok: false,
          message: '未配置 DXF 内核：请设置 DXF_MODULE',
          code: 'dxf-module-missing',
        }
      },
    }),
  })
  await commands.find((command) => command.id === 'cad3d.geo.import-3dm').run()
  await commands.find((command) => command.id === 'cad3d.geo.export-3dm').run()
  await commands.find((command) => command.id === 'cad3d.geo.import-dxf').run()
  await commands.find((command) => command.id === 'cad3d.geo.export-dxf').run()
  assert.deepEqual(calls, ['import3dm', 'export3dm', 'importDxf', 'exportDxf'])
  assert.deepEqual(notified, [
    { message: '不是有效的 3dm 文件', kind: 'error' },
    { message: '导出 3dm 失败：编码器未就绪', kind: 'error' },
    { message: 'DXF 解析失败：DXF 读取器初始化失败', kind: 'error' },
    { message: '未配置 DXF 内核：请设置 DXF_MODULE', kind: 'error' },
  ])
})

/* ─────────────────── 点到曲线投影 / 连接（P190/M2b 收尾） ─────────────────── */

/** P190 文档底稿：5 个点、3 条直线、2 条多段线（开放/闭合）、1 圆、1 平面面。 */
function makeP190Document() {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 5, curve: 6, surface: 1 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [5, 0, 0] },
      { kind: 'point', id: 'pt-3', point: [5, 5, 0] },
      { kind: 'point', id: 'pt-4', point: [0, 5, 0] },
      { kind: 'point', id: 'pt-5', point: [10, 0, 0] },
      { kind: 'line', id: 'ln-1', start: 'pt-1', end: 'pt-2' },
      { kind: 'line', id: 'ln-2', start: 'pt-2', end: 'pt-3' },
      { kind: 'line', id: 'ln-3', start: 'pt-1', end: 'pt-4' },
      { kind: 'polyline', id: 'pl-1', points: ['pt-1', 'pt-2', 'pt-3'], closed: false },
      { kind: 'polyline', id: 'pl-2', points: ['pt-1', 'pt-2', 'pt-3'], closed: true },
      { kind: 'circle', id: 'cv-1', center: 'pt-5', normal: [0, 0, 1], radius: 2 },
      { kind: 'planar-surface', id: 'sf-1', origin: 'pt-1', u: 'pt-2', v: 'pt-4' },
    ]),
  }
}

function makeP190State(selectedIds, document = makeP190Document()) {
  return makeState({
    document,
    selectedId: selectedIds[0] ?? null,
    selectedIds,
    objectCount: document.objects.length,
  })
}

test('投影门槛：恰 1 点 + 1 条内核曲线；类型/数量/锁定各有可改原因', () => {
  // 数量：0 / 1 / 3 个对象。
  assert.equal(projectToCurveUnavailableReason(makeP190State([])), '先选中 1 个点和 1 条曲线。')
  assert.match(
    projectToCurveUnavailableReason(makeP190State(['pt-1'])),
    /需要恰好 2 个对象：1 个点 \+ 1 条曲线（当前选中 1 个对象）/,
  )
  assert.match(
    projectToCurveUnavailableReason(makeP190State(['pt-1', 'pt-2', 'cv-1'])),
    /当前选中 3 个对象/,
  )

  // 类型：2 个点 / 面 + 点；顺序不影响“点 + 曲线”的识别。
  assert.match(
    projectToCurveUnavailableReason(makeP190State(['pt-1', 'pt-2'])),
    /当前选中了 2 个点/,
  )
  assert.match(
    projectToCurveUnavailableReason(makeP190State(['pt-1', 'sf-1'])),
    /不是曲线/,
  )
  const target = projectToCurveTarget(makeP190State(['cv-1', 'pt-1']))
  assert.equal(target.ok, true)
  assert.equal(target.point.id, 'pt-1')
  assert.equal(target.curve.id, 'cv-1')

  // 曲线统一后 line/polyline 也是 nurbs-curve，同样可进内核链。
  assert.equal(projectToCurveUnavailableReason(makeP190State(['pt-1', 'ln-1'])), null)
  // 恰好 1 个点 + 1 条圆 → 可用。
  assert.equal(projectToCurveUnavailableReason(makeP190State(['pt-1', 'cv-1'])), null)

  // 锁定图层：点或曲线任一锁定都禁用（与曲线编辑命令同一口径）。
  const lockedDocument = makeP190Document()
  lockedDocument.objects.find((object) => object.id === 'cv-1').style = { locked: true }
  assert.match(
    projectToCurveUnavailableReason(makeP190State(['pt-1', 'cv-1'], lockedDocument)),
    /在锁定图层上/,
  )
})

test('投影 payload：只接受坐标/距离/参数三个有限值，坏结果不生成 spec', () => {
  const built = buildProjectPointPayload({ point: [2, 0, 0], distance: 1, parameter: 0.25 })
  assert.equal(built.ok, true)
  assert.deepEqual(built.payload, { kind: 'point', point: [2, 0, 0] })
  assert.equal(built.distance, 1)
  assert.equal(built.parameter, 0.25)

  for (const [label, value] of [
    ['null', null],
    ['缺坐标', { distance: 1, parameter: 0.5 }],
    ['坐标不是数字', { point: [0, '1', 0], distance: 1, parameter: 0.5 }],
    ['距离 NaN', { point: [0, 0, 0], distance: Number.NaN, parameter: 0.5 }],
    ['缺参数', { point: [0, 0, 0], distance: 1 }],
  ]) {
    const result = buildProjectPointPayload(value)
    assert.equal(result.ok, false, label)
    assert.match(result.message, /未创建点/, label)
  }
})

test('投影去重：<1e-6 命中已有点；恰好 1e-6 不合并；坏点跳过', () => {
  const document = makeP190Document()
  assert.equal(findCoincidentPoint(document, [0, 0, 0]).id, 'pt-1')
  // 0.0000005 m < 1e-6 → 吸到 pt-2。
  const close = findCoincidentPoint(document, [5.0000005, 0, 0])
  assert.equal(close.id, 'pt-2')
  assert.ok(close.distance > 0 && close.distance < 1e-6)
  // 严格小于：恰好 1e-6 不合并（避免把边界上的两个点静默合成一个）。
  assert.equal(findCoincidentPoint(document, [5.000001, 0, 0]), null)
  // 文档里的坏点不会让判重抛异常/误判。
  const dirty = {
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-bad', point: null },
      { kind: 'point', id: 'pt-nan', point: [Number.NaN, 0, 0] },
      { kind: 'point', id: 'pt-ok', point: [1, 2, 3] },
    ]),
  }
  assert.equal(findCoincidentPoint(dirty, [1, 2, 3]).id, 'pt-ok')
  assert.equal(findCoincidentPoint(dirty, [0, 0, 0]), null)
  assert.equal(findCoincidentPoint(null, [0, 0, 0]), null)
})

test('连接排链：共端点两线、反向、选择顺序无关、内部顶点保留', () => {
  const document = makeP190Document()
  const points = document.objects
  const line = (id) => document.objects.find((object) => object.id === id)

  // ① 共端点两线 → 三点开放链。
  const open = joinPolylines([line('ln-1'), line('ln-2')], points)
  assert.equal(open.ok, true)
  assert.deepEqual(open.points, [
    [0, 0, 0],
    [5, 0, 0],
    [5, 5, 0],
  ])
  assert.equal(open.closed, false)

  // ② 第二条反向（ln2 端点顺序换过来）仍可连。
  const reversed = [
    line('ln-1'),
    { kind: 'line', id: 'ln-2r', start: 'pt-3', end: 'pt-2' },
  ]
  assert.deepEqual(joinPolylines(reversed, points).points, [
    [0, 0, 0],
    [5, 0, 0],
    [5, 5, 0],
  ])

  // ③ 选择顺序反过来：链方向随之翻转，但仍是同一条三点链。
  const flipped = joinPolylines([line('ln-2'), line('ln-1')], points)
  assert.deepEqual(flipped.points, [
    [5, 5, 0],
    [5, 0, 0],
    [0, 0, 0],
  ])

  // ④ 多段线 + 直线：内部顶点按链顺序保留（pl-1 = pt-1→pt-2→pt-3）。
  const mixedChain = joinPolylines(
    [line('pl-1'), { kind: 'line', id: 'ln-9', start: 'pt-3', end: 'pt-4' }],
    points,
  )
  assert.deepEqual(mixedChain.points, [
    [0, 0, 0],
    [5, 0, 0],
    [5, 5, 0],
    [0, 5, 0],
  ])
  assert.equal(mixedChain.closed, false)
})

test('连接闭环：三条线围成三角形 → closed=true 且不重复首点', () => {
  const document = makeP190Document()
  const points = document.objects
  const triangle = [
    { kind: 'line', id: 'ln-a', start: 'pt-1', end: 'pt-2' },
    { kind: 'line', id: 'ln-b', start: 'pt-2', end: 'pt-3' },
    { kind: 'line', id: 'ln-c', start: 'pt-3', end: 'pt-1' },
  ]
  const joined = joinPolylines(triangle, points)
  assert.equal(joined.ok, true)
  assert.equal(joined.closed, true)
  assert.deepEqual(joined.points, [
    [0, 0, 0],
    [5, 0, 0],
    [5, 5, 0],
  ])
})

test('连接排链（v4 坐标曲线）：直线/折线自带坐标，不再要求点引用', () => {
  // v4 文档：line.start/end 与 polyline.points 都是 [x,y,z]。
  const document = {
    format: 'bio-arch',
    version: 4,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 0, curve: 6, surface: 0 },
    objects: normalizeLegacyObjects([
      { kind: 'line', id: 'ln-1', start: [0, 0, 0], end: [5, 0, 0] },
      { kind: 'line', id: 'ln-2', start: [5, 0, 0], end: [5, 5, 0] },
      { kind: 'polyline', id: 'pl-1', points: [[5, 5, 0], [0, 5, 0]], closed: false },
    ]),
  }
  const line = (id) => document.objects.find((object) => object.id === id)

  const open = joinPolylines([line('ln-1'), line('ln-2')], document.objects)
  assert.equal(open.ok, true)
  assert.deepEqual(open.points, [
    [0, 0, 0],
    [5, 0, 0],
    [5, 5, 0],
  ])
  assert.equal(open.closed, false)
  assert.equal(open.pointIds.length, 3)
  // 坐标顶点的标签不是文档 id；不能拿去当点引用。
  assert.equal(open.pointIds.some((id) => id.startsWith('pt-')), false)

  // 折线 + 直线混排：内部顶点按链顺序保留。
  const mixed = joinPolylines([line('ln-2'), line('pl-1')], document.objects)
  assert.equal(mixed.ok, true)
  assert.deepEqual(mixed.points, [
    [5, 0, 0],
    [5, 5, 0],
    [0, 5, 0],
  ])

  // 坐标闭环：三条线首尾相接 → closed=true 且不重复首点。
  const triangle = [
    { kind: 'line', id: 'a', start: [0, 0, 0], end: [5, 0, 0] },
    { kind: 'line', id: 'b', start: [5, 0, 0], end: [5, 5, 0] },
    { kind: 'line', id: 'c', start: [5, 5, 0], end: [0, 0, 0] },
  ]
  const closed = joinPolylines(triangle, document.objects)
  assert.equal(closed.ok, true)
  assert.equal(closed.closed, true)
  assert.equal(closed.points.length, 3)

  // 坐标分叉：三条线共用 [0,0,0] → 与点引用同一条可读错误。
  const branch = joinPolylines(
    [
      { kind: 'line', id: 'a', start: [0, 0, 0], end: [5, 0, 0] },
      { kind: 'line', id: 'b', start: [0, 0, 0], end: [5, 5, 0] },
      { kind: 'line', id: 'c', start: [0, 0, 0], end: [0, 5, 0] },
    ],
    document.objects,
  )
  assert.equal(branch.ok, false)
  assert.equal(branch.code, 'join-branch')
  assert.match(branch.message, /有 3 条线相连（分叉）/)

  // 拓扑成立后，事务动作写的是坐标（v4 新折线自带坐标）。
  const built = buildJoinScriptActions(open, ['ln-1', 'ln-2'])
  assert.equal(built.ok, true)
  assert.deepEqual(built.actions[0].objects[0], {
    kind: 'nurbs-curve',
    primitive: {
      kind: 'polyline',
      vertices: [
        [0, 0, 0],
        [5, 0, 0],
        [5, 5, 0],
      ],
      closed: false,
    },
  })
})

test('连接错误：坐标顶点非法时给可操作原因（v4）', () => {
  const invalid = joinPolylines(
    [
      { kind: 'line', id: 'ln-a', start: [0, 0, 0], end: [Number.NaN, 0, 0] },
      { kind: 'line', id: 'ln-b', start: [5, 0, 0], end: [5, 5, 0] },
    ],
    [],
  )
  assert.equal(invalid.ok, false)
  assert.equal(invalid.code, 'join-kind')
  assert.match(invalid.message, /不是直线\/多段线提示/)
})

test('连接容差：共端点不同点 id（≤1e-6）合并后取代表点', () => {
  const points = [
    { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
    { kind: 'point', id: 'pt-2', point: [5, 0, 0] },
    { kind: 'point', id: 'pt-6', point: [5.0000005, 0, 0] },
    { kind: 'point', id: 'pt-3', point: [5, 5, 0] },
  ]
  const joined = joinPolylines(
    [
      { kind: 'line', id: 'ln-1', start: 'pt-1', end: 'pt-2' },
      { kind: 'line', id: 'ln-2', start: 'pt-6', end: 'pt-3' },
    ],
    points,
  )
  assert.equal(joined.ok, true)
  // 代表点取最早出现的 pt-2；几何差 5e-7 m 在容差内。
  assert.deepEqual(joined.points, [
    [0, 0, 0],
    [5, 0, 0],
    [5, 5, 0],
  ])
})

test('连接错误：断口列出最近端点距离、分叉、T 形、闭合折线、自重合', () => {
  const document = makeP190Document()
  const points = document.objects

  // 两条互不相连的线 → 4 个自由端点，最近距离 5 m。
  const gap = joinPolylines(
    [
      { kind: 'line', id: 'ln-a', start: 'pt-1', end: 'pt-2' },
      { kind: 'line', id: 'ln-b', start: 'pt-3', end: 'pt-4' },
    ],
    points,
  )
  assert.equal(gap.ok, false)
  assert.equal(gap.code, 'join-gap')
  assert.match(gap.message, /4 个自由端点/)
  assert.match(gap.message, /最近的两个自由端点相距 5\.000 m/)

  // 三条线共用 pt-1 → 分叉，说明条数与最近端点距离。
  const branch = joinPolylines(
    [
      { kind: 'line', id: 'ln-a', start: 'pt-1', end: 'pt-2' },
      { kind: 'line', id: 'ln-b', start: 'pt-1', end: 'pt-3' },
      { kind: 'line', id: 'ln-c', start: 'pt-1', end: 'pt-4' },
    ],
    points,
  )
  assert.equal(branch.ok, false)
  assert.equal(branch.code, 'join-branch')
  assert.match(branch.message, /有 3 条线相连（分叉）/)
  assert.match(branch.message, /最近的两个自由端点相距/)

  // 线端点落在多段线中间 → T 形连接。
  const tJunction = joinPolylines(
    [
      { kind: 'polyline', id: 'pl-a', points: ['pt-1', 'pt-2', 'pt-3'], closed: false },
      { kind: 'line', id: 'ln-a', start: 'pt-4', end: 'pt-2' },
    ],
    points,
  )
  assert.equal(tJunction.ok, false)
  assert.match(tJunction.message, /T 形连接/)

  // 闭合多段线没有自由端点。
  const closedPolyline = joinPolylines(
    [
      { kind: 'polyline', id: 'pl-a', points: ['pt-1', 'pt-2', 'pt-3'], closed: true },
      { kind: 'line', id: 'ln-a', start: 'pt-1', end: 'pt-4' },
    ],
    points,
  )
  assert.equal(closedPolyline.ok, false)
  assert.match(closedPolyline.message, /是闭合的，没有自由端点/)

  // 开放折线首尾同坐标（不同 id）→ 本身构成闭环；另一条线不与它接触。
  const loopPoints = [
    ...points,
    { kind: 'point', id: 'pt-6', point: [0, 0, 0] },
  ]
  const selfLoop = joinPolylines(
    [
      { kind: 'polyline', id: 'pl-loop', points: ['pt-1', 'pt-2', 'pt-6'], closed: false },
      { kind: 'line', id: 'ln-a', start: 'pt-4', end: 'pt-5' },
    ],
    loopPoints,
  )
  assert.equal(selfLoop.ok, false)
  assert.equal(selfLoop.code, 'join-self-loop')
  assert.match(selfLoop.message, /本身构成闭环/)
})

test('连接错误：数量/类型/点数不足/重复边/多闭环/缺引用都给可读原因', () => {
  const document = makeP190Document()
  const points = document.objects
  const line = (id) => document.objects.find((object) => object.id === id)

  assert.equal(joinPolylines([line('ln-1')], points).code, 'join-too-few')
  assert.equal(joinPolylines(null, points).code, 'join-too-few')
  assert.equal(joinPolylines([line('ln-1'), line('cv-1')], points).code, 'join-kind')
  assert.match(joinPolylines([line('ln-1'), line('cv-1')], points).message, /连接只支持直线\/多段线/)

  // 两条线共享两个端点 = 同一段重复线段，去重后不足 3 点。
  const duplicate = joinPolylines(
    [
      { kind: 'line', id: 'ln-a', start: 'pt-1', end: 'pt-2' },
      { kind: 'line', id: 'ln-b', start: 'pt-2', end: 'pt-1' },
    ],
    points,
  )
  assert.equal(duplicate.ok, false)
  assert.equal(duplicate.code, 'join-too-short')
  assert.match(duplicate.message, /至少需要 3 个点/)

  // 两个独立三角形（顶点不共享）：各自闭环但互不连通。
  const twoLoopPoints = [
    { kind: 'point', id: 'a-1', point: [0, 0, 0] },
    { kind: 'point', id: 'a-2', point: [5, 0, 0] },
    { kind: 'point', id: 'a-3', point: [5, 5, 0] },
    { kind: 'point', id: 'b-1', point: [20, 0, 0] },
    { kind: 'point', id: 'b-2', point: [25, 0, 0] },
    { kind: 'point', id: 'b-3', point: [25, 5, 0] },
  ]
  const twoLoops = [
    { kind: 'line', id: 'a1', start: 'a-1', end: 'a-2' },
    { kind: 'line', id: 'a2', start: 'a-2', end: 'a-3' },
    { kind: 'line', id: 'a3', start: 'a-3', end: 'a-1' },
    { kind: 'line', id: 'b1', start: 'b-1', end: 'b-2' },
    { kind: 'line', id: 'b2', start: 'b-2', end: 'b-3' },
    { kind: 'line', id: 'b3', start: 'b-3', end: 'b-1' },
  ]
  const disconnected = joinPolylines(twoLoops, twoLoopPoints)
  assert.equal(disconnected.ok, false)
  assert.equal(disconnected.code, 'join-disconnected')
  assert.match(disconnected.message, /没有连成一条链/)

  // 点引用缺失（点数组里没有 pt-9）。
  const missing = joinPolylines(
    [
      { kind: 'line', id: 'ln-a', start: 'pt-9', end: 'pt-2' },
      { kind: 'line', id: 'ln-b', start: 'pt-2', end: 'pt-3' },
    ],
    points,
  )
  assert.equal(missing.ok, false)
  // 点 id 解析失败后这条线不再有可用的直线提示，连接按“类型不支持”拒绝。
  assert.equal(missing.code, 'join-kind')
  assert.match(missing.message, /不是直线\/多段线提示/)
})

test('连接事务：先 create polyline 再 delete 源线，一条 undo 的动作形状固定', () => {
  const document = makeP190Document()
  const joined = joinPolylines(
    [
      document.objects.find((object) => object.id === 'ln-1'),
      document.objects.find((object) => object.id === 'ln-2'),
    ],
    document.objects,
  )
  const built = buildJoinScriptActions(joined, ['ln-1', 'ln-2'])
  assert.equal(built.ok, true)
  // create 必须排在 delete 之前：失败时靠事务回滚，不能先删掉源线。
  assert.deepEqual(built.actions, [
    {
      op: 'create',
      objects: [
        {
          kind: 'nurbs-curve',
          primitive: {
            kind: 'polyline',
            vertices: [
              [0, 0, 0],
              [5, 0, 0],
              [5, 5, 0],
            ],
            closed: false,
          },
        },
      ],
    },
    { op: 'delete', ids: ['ln-1', 'ln-2'] },
  ])

  // 闭环时 closed=true。
  const closedTriangle = joinPolylines(
    [
      { kind: 'line', id: 'a', start: 'pt-1', end: 'pt-2' },
      { kind: 'line', id: 'b', start: 'pt-2', end: 'pt-3' },
      { kind: 'line', id: 'c', start: 'pt-3', end: 'pt-1' },
    ],
    document.objects,
  )
  assert.equal(
    buildJoinScriptActions(closedTriangle, ['a', 'b', 'c']).actions[0].objects[0].primitive.closed,
    true,
  )

  // 失败输入：无效 joined / 少于 2 条源对象 / 点不足，一律不返回动作。
  assert.equal(buildJoinScriptActions({ ok: false }, ['ln-1', 'ln-2']).ok, false)
  assert.equal(buildJoinScriptActions(joined, ['ln-1']).ok, false)
  assert.equal(
    buildJoinScriptActions({ ok: true, points: [[0, 0, 0], [1, 0, 0]] }, ['a', 'b']).ok,
    false,
  )
})

test('投影/连接命令：启用条件与注入动作一致（不弹对话框）', async () => {
  const document = makeP190Document()
  const state = makeP190State(['pt-1', 'cv-1'], document)
  const harnessed = harness(state)
  assert.equal(harnessed.byId('cad3d.geo.project-to-curve').enabled(), true)
  await harnessed.byId('cad3d.geo.project-to-curve').run()
  assert.deepEqual(harnessed.calls, ['projectToCurve'])

  const joinState = makeP190State(['ln-1', 'ln-2'], document)
  const joined = harness(joinState)
  assert.equal(joined.byId('cad3d.geo.join').enabled(), true)
  await joined.byId('cad3d.geo.join').run()
  assert.deepEqual(joined.calls, ['join'])

  // 不支持类型：命令禁用，原因原文可读。
  const lineState = makeP190State(['pt-1', 'ln-1'], document)
  const lineHarness = harness(lineState)
  // 曲线统一后 line 也是 nurbs-curve，投影可用。
  assert.equal(lineHarness.byId('cad3d.geo.project-to-curve').enabled(), true)

  const circleState = makeP190State(['ln-1', 'cv-1'], document)
  const circleHarness = harness(circleState)
  assert.equal(circleHarness.byId('cad3d.geo.join').enabled(), false)
  assert.match(circleHarness.byId('cad3d.geo.join').disabledReason(), /内核无精确 join/)

  assert.equal(joinUnavailableReason(makeP190State(['ln-1'], document)), '连接至少需要 2 条直线/多段线（当前选中 1 个对象）。')
  assert.equal(joinUnavailableReason(makeP190State([])), '先选中至少 2 条直线/多段线。')
})

/* ─────────────────── NURBS 曲线（阶段 B） ─────────────────── */

function makeNurbsState(selectedIds = []) {
  const document = {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 3, curve: 1, surface: 0 },
    objects: normalizeLegacyObjects([
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [2, 2, 0] },
      { kind: 'point', id: 'pt-3', point: [4, 0, 0] },
      {
        kind: 'nurbs-curve',
        id: 'cv-1',
        degree: 2,
        controlPoints: ['pt-1', 'pt-2', 'pt-3'],
        knots: [0, 1],
        multiplicities: [3, 3],
        periodic: false,
      },
    ]),
  }
  return makeState({
    document,
    objectCount: 4,
    selectedIds,
    selectedId: selectedIds[0] ?? null,
  })
}

test('NURBS 节点编辑目标：恰选 1 条 NURBS；样条/其它曲线/无内部节点各有原因', () => {
  const insert = nurbsKnotEditTarget(makeNurbsState(['cv-1']), 'insert')
  assert.equal(insert.ok, true)
  assert.equal(insert.curve.id, 'cv-1')
  assert.equal(nurbsKnotEditUnavailableReason(makeNurbsState(['cv-1']), 'insert'), null)

  // 只有首尾节点：插入可用，删除不可用（原因可操作）。
  const remove = nurbsKnotEditTarget(makeNurbsState(['cv-1']), 'remove')
  assert.equal(remove.ok, false)
  assert.match(remove.message, /只有首尾节点/)

  // 内部节点存在时删除可用。
  const withInner = makeNurbsState(['cv-1'])
  withInner.document.objects[3].knots = [0, 0.5, 1]
  withInner.document.objects[3].multiplicities = [3, 1, 3]
  assert.equal(nurbsKnotEditTarget(withInner, 'remove').ok, true)

  // 样条/圆现在也是 nurbs-curve；节点数据不完整时给出可操作原因。
  const spline = makeNurbsState(['cv-1'])
  spline.document.objects.push(...normalizeLegacyObjects([{
    kind: 'spline',
    id: 'cv-2',
    fitPoints: ['pt-1', 'pt-2', 'pt-3'],
    closed: false,
  }]))
  const splineTarget = nurbsKnotEditTarget(
    { ...spline, selectedIds: ['cv-2'], selectedId: 'cv-2' },
    'insert',
  )
  assert.equal(splineTarget.ok, false)
  assert.match(splineTarget.message, /节点数据不完整/)

  const circle = makeNurbsState(['cv-1'])
  circle.document.objects.push(...normalizeLegacyObjects([{ kind: 'circle', id: 'cv-3', center: 'pt-1', normal: [0, 0, 1], radius: 2 }]))
  const circleTarget = nurbsKnotEditTarget(
    { ...circle, selectedIds: ['cv-3'], selectedId: 'cv-3' },
    'insert',
  )
  assert.equal(circleTarget.ok, false)
  assert.match(circleTarget.message, /节点数据/)
  assert.match(nurbsKnotEditUnavailableReason(makeNurbsState(['cv-1', 'pt-2']), 'insert'), /恰好选中 1 条/)
  assert.match(nurbsKnotEditUnavailableReason(makeNurbsState([]), 'insert'), /恰好选中 1 条/)
  assert.equal(nurbsKnotEditUnavailableReason(makeNurbsState(['cv-1']), 'insert'), null)
})

test('拾取控制器：NURBS 连续拾取极点，Enter/双击后交给参数对话框', async () => {
  const state = makeNurbsState()
  const opened = []
  const controller = createGeoPickController({
    session: {
      getState: () => state,
      select: () => null,
      getSelectedId: () => null,
      create: async () => {
        throw new Error('控制器不应自己 create')
      },
    },
    notify: () => {},
    dialogs: {
      nurbs: (pointIds) => {
        opened.push(pointIds)
        return { ok: true, opened: true }
      },
    },
  })

  assert.equal(controller.startNurbs().ok, true)
  assert.equal(controller.getMode(), 'nurbs')
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  controller.handlePick({ id: 'pt-2', kind: 'point' })
  controller.handlePick({ id: 'pt-3', kind: 'point' })
  const ended = await controller.endNurbs()
  assert.equal(ended.ok, true)
  assert.deepEqual(opened[0], ['pt-1', 'pt-2', 'pt-3'])
  assert.equal(controller.isActive(), false)

  // 少于 2 点：留在拾取模式并给出同一句门槛文案。
  controller.startNurbs()
  controller.handlePick({ id: 'pt-1', kind: 'point' })
  const short = await controller.endNurbs()
  assert.equal(short.ok, false)
  assert.match(short.message, /至少需要 2 个极点/)
  assert.equal(controller.getMode(), 'nurbs')
  controller.cancel()
  controller.dispose()
})

test('NURBS 权重目标：曲线 + 极点、单极点反查、非法组合各有原因', () => {
  const both = nurbsWeightTarget(makeNurbsState(['cv-1', 'pt-2']))
  assert.equal(both.ok, true)
  assert.equal(both.curve.id, 'cv-1')
  assert.equal(both.pointIndex, 1)
  assert.equal(both.weight, 1)
  assert.equal(both.rational, false)

  const onlyPoint = nurbsWeightTarget(makeNurbsState(['pt-3']))
  assert.equal(onlyPoint.ok, true)
  assert.equal(onlyPoint.curve.id, 'cv-1')
  assert.equal(onlyPoint.pointIndex, 2)

  const onlyCurve = nurbsWeightTarget(makeNurbsState(['cv-1']))
  assert.equal(onlyCurve.ok, false)
  assert.match(onlyCurve.message, /极点/)

  const foreignDocument = makeNurbsState(['cv-1', 'pt-9'])
  foreignDocument.document.objects = [
    ...foreignDocument.document.objects,
    { kind: 'point', id: 'pt-9', point: [9, 9, 0] },
  ]
  const foreign = nurbsWeightTarget(foreignDocument)
  assert.equal(foreign.ok, false)
  assert.match(foreign.message, /不是 NURBS 曲线 cv-1 的极点/)

  const wrongKind = makeNurbsState(['cv-1', 'sf-1'])
  wrongKind.document.objects = [
    ...wrongKind.document.objects,
    { kind: 'planar-surface', id: 'sf-1' },
  ]
  const wrong = nurbsWeightTarget(wrongKind)
  assert.equal(wrong.ok, false)
  assert.match(wrong.message, /矩形面|NURBS 曲线 \+ 1 个极点/)

  const info = nurbsInfoTarget(makeNurbsState(['cv-1']))
  assert.equal(info.ok, true)
  assert.equal(info.curve.id, 'cv-1')
  assert.match(nurbsInfoUnavailableReason(makeNurbsState(['pt-1'])), /不是 NURBS 曲线/)
  assert.equal(nurbsWeightUnavailableReason(makeNurbsState(['cv-1', 'pt-2'])), null)
})
