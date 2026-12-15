/**
 * 截面分析客户端的**纯函数层** + 引擎注入 + 功能区命令。
 *
 * 这里锁的是"界面能拿到的数据对不对"：
 *  - 文档 → 参数行：强度按 MPa 预填、本构种类按映射表判、缺材料不编造；
 *  - 参数覆盖写进**材料副本**（强度回 kPa），不改原文档；
 *  - 图表几何：路径/刻度/屈服极限标记全部落在 plot 内；
 *  - PM 表格行与摘要文案；
 *  - 命令的启用条件只认"有对话框能力 + 有框架截面"。
 *
 * M-φ / PM 的力学对拍在 `bio-struct-analysis` 的
 * `moment-curvature.test.ts`，这里只用固定数据验证"点了计算以后界面拿到了什么"。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale } from '../i18n.js'
import {
  applyMaterialOverrides,
  buildSectionAnalysisRequest,
  frameSectionsOf,
  materialById,
  materialOverridesFromRow,
  materialParameterFields,
  modelKindOfMaterial,
  momentCurvatureChartModel,
  parseAxialForce,
  parseParameterText,
  pmChartModel,
  pmTableRows,
  sectionAnalysisSummary,
  sectionById,
  sectionGeometryText,
  sectionMaterialRows,
  stateLabelKey,
} from '../section-analysis.js'
import {
  isSectionAnalysisEngine,
  resetSectionAnalysisEngine,
  sectionAnalysisEngine,
  setSectionAnalysisEngine,
  ensureSectionAnalysisEngine,
} from '../section-analysis-engine.js'
import { createSectionAnalysisCommand } from '../section-analysis-command.js'

setLocale('zh-CN')

/* ─────────────────────────── 夹具 ─────────────────────────── */

function concreteMaterial() {
  return {
    id: 'mat-c',
    name: 'C30',
    kind: 'concrete',
    elastic: { E: 30e6, nu: 0.2, density: 25 },
    design: { fc: 30e3 },
    constitutive: { kind: 'confined-concrete', params: {} },
  }
}

function rebarMaterial() {
  return {
    id: 'mat-r',
    name: 'HRB400',
    kind: 'rebar',
    elastic: { E: 200e6, nu: 0.3, density: 78.5 },
    design: { fy: 400e3 },
    constitutive: { kind: 'plastic', params: { hardeningRatio: 0.01 } },
  }
}

function steelMaterial() {
  return {
    id: 'mat-s',
    name: 'Q355',
    kind: 'steel',
    elastic: { E: 206e6, nu: 0.3, density: 78.5 },
    design: { fy: 355e3, fu: 470e3 },
    constitutive: { kind: 'plastic', params: { hardeningRatio: 0.02 } },
  }
}

function elasticMaterial() {
  return {
    id: 'mat-e',
    name: 'E30',
    kind: 'other',
    elastic: { E: 30e6, nu: 0.2, density: 25 },
    constitutive: { kind: 'elastic', params: {} },
  }
}

function rcSection() {
  return {
    id: 'sec-rc',
    name: 'RC 300×500',
    family: 'frame',
    kind: 'composite',
    parts: [
      {
        id: 'part-1',
        role: 'concrete',
        materialId: 'mat-c',
        shape: 'rect',
        width: 0.3,
        height: 0.5,
        offset: [0, 0],
      },
      {
        id: 'part-2',
        role: 'rebar',
        materialId: 'mat-r',
        shape: 'rebar-layer',
        barDiameter: 0.02,
        barCount: 2,
        positions: [
          [-0.1, 0.19],
          [0.1, 0.19],
        ],
        offset: [0, 0],
      },
    ],
  }
}

function steelSection() {
  return {
    id: 'sec-s',
    name: '钢 200×400',
    family: 'frame',
    kind: 'uniform',
    parts: [
      { id: 'part-1', role: 'steel', materialId: 'mat-s', shape: 'rect', width: 0.2, height: 0.4 },
    ],
  }
}

function document() {
  return {
    frameSections: [rcSection(), steelSection()],
    materials: [concreteMaterial(), rebarMaterial(), steelMaterial(), elasticMaterial()],
  }
}

/* ═══════════════════════ 文档读取 ═══════════════════════ */

test('文档读取：截面 / 材料按 id 查，畸形文档不抛异常', () => {
  const doc = document()
  assert.equal(frameSectionsOf(doc).length, 2)
  assert.equal(sectionById(doc, 'sec-rc')?.name, 'RC 300×500')
  assert.equal(sectionById(doc, 'sec-missing'), undefined)
  assert.equal(sectionById(doc, ''), undefined)
  assert.equal(materialById(doc, 'mat-c')?.name, 'C30')
  assert.deepEqual(frameSectionsOf(null), [])
  assert.deepEqual(frameSectionsOf({ frameSections: 'bad' }), [])
})

test('本构种类：文档 kind → 界面模型名（含旧文档按材料种类缺省）', () => {
  assert.equal(modelKindOfMaterial(concreteMaterial()), 'concrete-confined')
  assert.equal(modelKindOfMaterial(steelMaterial()), 'steel-plastic')
  assert.equal(modelKindOfMaterial(elasticMaterial()), 'elastic')
  // 没有 constitutive 的旧材料：按材料种类给缺省。
  assert.equal(
    modelKindOfMaterial({ id: 'm', name: 'C25', kind: 'concrete', elastic: { E: 1 } }),
    'concrete-confined',
  )
  assert.equal(
    modelKindOfMaterial({ id: 'm', name: 'Q235', kind: 'steel', elastic: { E: 1 } }),
    'steel-plastic',
  )
  assert.equal(modelKindOfMaterial({ id: 'm', name: 'X', kind: 'other' }), 'elastic')
  // damage 尚未实现：界面按弹性显示（引擎在计算时显式拒绝）。
  assert.equal(
    modelKindOfMaterial({ id: 'm', name: 'D', kind: 'concrete', constitutive: { kind: 'damage' } }),
    'concrete-confined',
  )
})

test('参数行：强度按 MPa 预填（存储 kPa ÷1000），应变/硬化比取材料或缺省', () => {
  const steel = materialParameterFields(steelMaterial())
  assert.equal(steel.modelKind, 'steel-plastic')
  assert.deepEqual(
    steel.fields.map((field) => field.key),
    ['fy', 'fu', 'hardeningRatio'],
  )
  assert.equal(steel.fields[0]?.value, '355', '355e3 kPa = 355 MPa')
  assert.equal(steel.fields[1]?.value, '470')
  assert.equal(steel.fields[2]?.value, '0.02', 'η 取 constitutive.params')

  const concrete = materialParameterFields(concreteMaterial())
  assert.deepEqual(
    concrete.fields.map((field) => field.key),
    ['fc', 'eps0', 'ecu', 'residualRatio'],
  )
  assert.equal(concrete.fields[0]?.value, '30', '30e3 kPa = 30 MPa')
  assert.equal(concrete.fields[1]?.value, '0.002', 'eps0 缺省与引擎一致')
  assert.equal(concrete.fields[2]?.value, '0.0035')
  assert.equal(concrete.fields[3]?.value, '0.2')

  const elastic = materialParameterFields(elasticMaterial())
  assert.equal(elastic.modelKind, 'elastic')
  assert.deepEqual(elastic.fields, [], '线弹性没有强度/本构参数')

  // 旧材料缺 design.fy：留空串（引擎显式报缺），界面不猜一个强度。
  const legacy = materialParameterFields({
    id: 'mat-x',
    name: 'Q235',
    kind: 'steel',
    elastic: { E: 206e6, nu: 0.3, density: 78.5 },
  })
  assert.equal(legacy.fields[0]?.value, '')
})

test('截面材料行：按 parts 去重；缺材料给可读占位行', () => {
  const doc = document()
  const rows = sectionMaterialRows(doc, rcSection())
  assert.deepEqual(
    rows.map((row) => row.materialId),
    ['mat-c', 'mat-r'],
    '混凝土 + 钢筋各一行，顺序按 part 出现顺序',
  )
  assert.equal(rows[0]?.modelKind, 'concrete-confined')
  assert.equal(rows[1]?.modelKind, 'steel-plastic')

  const missing = sectionMaterialRows(doc, {
    id: 'sec-x',
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'p', role: 'steel', materialId: 'mat-missing', shape: 'rect' }],
  })
  assert.equal(missing.length, 1)
  assert.equal(missing[0]?.materialId, 'mat-missing')
  assert.equal(missing[0]?.fields.length, 0)
  assert.ok(missing[0]?.name.includes('mat-missing'))
})

/* ═══════════════════════ 参数解析与覆盖 ═══════════════════════ */

test('文本解析：空串 = 未给（undefined）、非数字 = null、数字原样', () => {
  assert.equal(parseParameterText(''), undefined)
  assert.equal(parseParameterText('  '), undefined)
  assert.equal(parseParameterText('0.002'), 0.002)
  assert.equal(parseParameterText(30), 30)
  assert.equal(parseParameterText('abc'), null)
  assert.equal(parseParameterText(Number.NaN), null)
  assert.equal(parseParameterText(null), null)
  // 轴力：空串按纯弯 0；非数字 null。
  assert.equal(parseAxialForce(''), 0)
  assert.equal(parseAxialForce('-1200'), -1200)
  assert.equal(parseAxialForce('x'), null)
})

test('参数覆盖：强度 MPa → kPa，写进材料副本，不改原文档对象', () => {
  const original = steelMaterial()
  const row = {
    materialId: 'mat-s',
    modelKind: 'steel-plastic',
    fields: [
      { key: 'fy', value: '300' },
      { key: 'fu', value: '' },
      { key: 'hardeningRatio', value: '0.03' },
    ],
  }
  const override = materialOverridesFromRow(row)
  assert.deepEqual(override, {
    materialId: 'mat-s',
    params: { fy: 300_000, hardeningRatio: 0.03 },
  })
  const cloned = applyMaterialOverrides(original, override)
  assert.equal(cloned.design.fy, 300_000, '300 MPa → 300 000 kPa')
  assert.equal(cloned.design.fu, 470_000, '空串 = 沿用材料值')
  assert.equal(cloned.constitutive.kind, 'plastic')
  assert.equal(cloned.constitutive.params.hardeningRatio, 0.03)
  // 原对象不变（对话框是只读分析工具，不能顺手改文档）。
  assert.equal(original.design.fy, 355_000)
  assert.equal(original.constitutive.params.hardeningRatio, 0.02)

  const concreteRow = {
    materialId: 'mat-c',
    modelKind: 'concrete-confined',
    fields: [
      { key: 'fc', value: '40' },
      { key: 'eps0', value: '0.0022' },
      { key: 'ecu', value: '0.0038' },
      { key: 'residualRatio', value: '0.15' },
    ],
  }
  const concrete = applyMaterialOverrides(
    concreteMaterial(),
    materialOverridesFromRow(concreteRow),
  )
  assert.equal(concrete.design.fc, 40_000)
  assert.equal(concrete.constitutive.kind, 'confined-concrete')
  assert.deepEqual(concrete.constitutive.params, {
    eps0: 0.0022,
    ecu: 0.0038,
    residualRatio: 0.15,
  })
})

test('组装请求：材料表含覆盖后的副本、轴力默认 0、错误可读', () => {
  const doc = document()
  const request = buildSectionAnalysisRequest({
    document: doc,
    sectionId: 'sec-rc',
    axialText: '-1200',
    rows: [
      {
        materialId: 'mat-c',
        name: 'C30',
        modelKind: 'concrete-confined',
        fields: [{ key: 'fc', value: '40' }],
      },
    ],
  })
  assert.equal(request.section.id, 'sec-rc')
  assert.equal(request.input.axialForce, -1200)
  assert.equal(request.input.materials['mat-c'].design.fc, 40_000, '覆盖后的副本')
  assert.equal(request.input.materials['mat-s'].design.fy, 355_000, '未覆盖的材料原样')
  assert.equal(request.pmInput.section.id, 'sec-rc')
  assert.equal(request.pmInput.materials['mat-c'].design.fc, 40_000)

  assert.throws(
    () => buildSectionAnalysisRequest({ document: doc, sectionId: 'sec-missing' }),
    /sec-missing/,
  )
  assert.throws(
    () => buildSectionAnalysisRequest({ document: doc, sectionId: '' }),
    /选择/,
  )
  assert.throws(
    () => buildSectionAnalysisRequest({ document: doc, sectionId: 'sec-rc', axialText: 'abc' }),
    /轴力/,
  )
  assert.throws(
    () =>
      buildSectionAnalysisRequest({
        document: doc,
        sectionId: 'sec-rc',
        rows: [
          {
            materialId: 'mat-c',
            name: 'C30',
            modelKind: 'concrete-confined',
            fields: [{ key: 'fc', value: 'x' }],
          },
        ],
      }),
    /C30/,
  )
})

/* ═══════════════════════ 图表几何 ═══════════════════════ */

/** 曲线点：0 → 峰值 → 下降。 */
function sampleCurve() {
  return [
    { curvature: 0, moment: 0, state: 'elastic' },
    { curvature: 0.001, moment: 120, state: 'cracked' },
    { curvature: 0.004, moment: 200, state: 'yielding' },
    { curvature: 0.01, moment: 180, state: 'ultimate' },
  ]
}

test('M-φ 几何：path 点数、刻度、屈服/极限标记都在 plot 内', () => {
  const model = momentCurvatureChartModel(sampleCurve(), {
    yieldMoment: 200,
    yieldCurvature: 0.004,
    ultimateMoment: 180,
    ultimateCurvature: 0.01,
  })
  assert.equal(model.empty, false)
  assert.equal(model.points.length, 4)
  assert.equal((model.path.match(/[ML]/g) ?? []).length, 4, '每个点一段：1 个 M + 3 个 L')
  assert.equal(model.xTicks.length, 5)
  assert.equal(model.yTicks.length, 5)
  assert.ok(model.domain.curvatureMax === 0.01)
  assert.ok(model.yieldPoint !== undefined && model.ultimatePoint !== undefined)
  const inside = (point) =>
    point.x >= model.plot.x - 1e-9 &&
    point.x <= model.plot.x + model.plot.width + 1e-9 &&
    point.y >= model.plot.y - 1e-9 &&
    point.y <= model.plot.y + model.plot.height + 1e-9
  for (const point of model.points) assert.ok(inside(point), '曲线点越出 plot')
  for (const tick of model.xTicks) {
    assert.ok(tick.x >= model.plot.x - 1e-9 && tick.x <= model.plot.x + model.plot.width + 1e-9)
  }
  for (const tick of model.yTicks) {
    assert.ok(tick.y >= model.plot.y - 1e-9 && tick.y <= model.plot.y + model.plot.height + 1e-9)
  }
  // 弯矩全正：y 轴下界取 0。
  assert.equal(model.domain.momentMin, 0)
  assert.equal(model.domain.momentMax, 200)
})

test('M-φ 几何：空 / 单点 / 退化 都显式给空态原因', () => {
  assert.equal(momentCurvatureChartModel([]).empty, true)
  assert.equal(momentCurvatureChartModel([{ curvature: 0, moment: 0 }]).empty, true)
  const same = momentCurvatureChartModel([
    { curvature: 0.01, moment: 100 },
    { curvature: 0.01, moment: 100 },
  ])
  assert.equal(same.empty, true)
  assert.equal(same.reason, 'degenerate')
  // 弯矩可以为负：y 轴下界跟着负值走。
  const negative = momentCurvatureChartModel([
    { curvature: 0, moment: 0 },
    { curvature: 0.01, moment: -80 },
  ])
  assert.equal(negative.empty, false)
  assert.equal(negative.domain.momentMin, -80)
})

test('PM 几何：每个方向角一条折线，点按轴力排序', () => {
  const model = pmChartModel([
    { axialForce: 0, moment: 180, angle: 0, state: 'ultimate' },
    { axialForce: -1000, moment: 220, angle: 0, state: 'ultimate' },
    { axialForce: 500, moment: 100, angle: 0, state: 'ultimate' },
    { axialForce: 0, moment: 90, angle: Math.PI / 2, state: 'ultimate' },
  ])
  assert.equal(model.empty, false)
  assert.equal(model.series.length, 2)
  const first = model.series[0]
  assert.deepEqual(
    first.points.map((point) => point.axialForce),
    [-1000, 0, 500],
    '折线按轴力升序',
  )
  assert.equal((first.path.match(/[ML]/g) ?? []).length, 3)
  assert.equal(model.points.length, 4)
  assert.equal(pmChartModel([]).empty, true)
})

test('PM 表格行与状态词条：角度换度、数值格式化', () => {
  const rows = pmTableRows({
    points: [
      { axialForce: -1000, moment: 220.5, angle: 0, curvature: 0.02, state: 'ultimate' },
      { axialForce: 0, moment: 180, angle: Math.PI / 2, curvature: 0.01, state: 'cracked' },
    ],
  })
  assert.equal(rows.length, 2)
  assert.equal(rows[0]?.angle, '0°')
  assert.equal(rows[0]?.state, '极限')
  assert.equal(rows[1]?.angle, '90°')
  assert.equal(rows[1]?.state, '开裂')
  assert.equal(stateLabelKey('yielding'), 'workbench.section-analysis.state.yielding')
  assert.equal(stateLabelKey('unknown'), 'workbench.section-analysis.state.elastic')
})

test('摘要：纤维数 / 峰值 / 屈服 / 极限 / 轴力上界齐全，缺项不编造', () => {
  const result = {
    points: sampleCurve(),
    peakMoment: 200,
    peakCurvature: 0.004,
    yieldMoment: 200,
    ultimateCurvature: 0.01,
    section: { area: 0.15, Iv: 0.001, Iw: 0.003125, fiberCount: 326 },
  }
  const text = sectionAnalysisSummary(result, { compressionCapacity: 5254, tensionCapacity: 935 })
  for (const fragment of ['326', '200', '0.01', '5254', '935']) {
    assert.ok(text.includes(fragment), `摘要应包含 ${fragment}：${text}`)
  }
  assert.equal(sectionAnalysisSummary(null), '')
  const geometry = sectionGeometryText(result)
  assert.ok(geometry.includes('0.15') && geometry.includes('Iv') && geometry.includes('Iw'))
  const minimal = sectionAnalysisSummary({ points: [], peakMoment: 0, peakCurvature: 0, section: {} })
  assert.ok(!minimal.includes('屈服'), '没有屈服弯矩就不写屈服段')
})

/* ═══════════════════════ 引擎注入 ═══════════════════════ */

function fakeEngine() {
  return {
    fiberSection: () => ({ fibers: [] }),
    momentCurvature: () => ({ points: [] }),
    pmInteraction: () => ({ points: [] }),
  }
}

test('引擎注入：契约校验、set/reset、ensure 失败不缓存', async () => {
  resetSectionAnalysisEngine()
  assert.equal(sectionAnalysisEngine(), null)
  assert.equal(isSectionAnalysisEngine(fakeEngine()), true)
  assert.equal(isSectionAnalysisEngine({ momentCurvature: () => ({}) }), false)
  assert.equal(isSectionAnalysisEngine(null), false)
  assert.equal(setSectionAnalysisEngine({ momentCurvature: () => ({}) }), false, '缺方法拒收')
  assert.equal(sectionAnalysisEngine(), null)
  const engine = fakeEngine()
  assert.equal(setSectionAnalysisEngine(engine), true)
  assert.equal(sectionAnalysisEngine(), engine)

  resetSectionAnalysisEngine()
  const loaded = await ensureSectionAnalysisEngine(() => fakeEngine())
  assert.ok(loaded !== null)
  assert.equal(sectionAnalysisEngine(), loaded, '成功应缓存')

  resetSectionAnalysisEngine()
  const failed = await ensureSectionAnalysisEngine(() => {
    throw new Error('boom')
  })
  assert.equal(failed, null)
  assert.equal(sectionAnalysisEngine(), null, '失败不缓存')
  // 失败后重试可以成功。
  const retried = await ensureSectionAnalysisEngine(() => fakeEngine())
  assert.ok(retried !== null)
  resetSectionAnalysisEngine()
})

/* ═══════════════════════ 功能区命令 ═══════════════════════ */

test('命令：id / 页签 / 分组 / 启用条件 / 禁用原因', () => {
  const doc = document()
  const api = { openDialog: () => ({ body: {}, footer: {} }) }
  const store = { state: { document: doc } }
  const { command } = createSectionAnalysisCommand({ api, store })
  assert.equal(command.id, 'struct.analysis.section-analysis')
  assert.equal(command.tab, 'frames', '用户裁决：挂框架页')
  assert.equal(command.group, 'section')
  assert.equal(command.order, 11, '紧跟「框架截面…」（10）')
  assert.equal(command.enabled(), true)
  assert.equal(typeof command.icon, 'string')

  // 没有对话框能力 → 禁用并给原因。
  const noDialog = createSectionAnalysisCommand({
    api: {},
    store,
  })
  assert.equal(noDialog.command.enabled(), false)
  assert.ok(noDialog.command.disabledReason().includes('对话框'))

  // 没有框架截面 → 禁用并给原因。
  const empty = createSectionAnalysisCommand({
    api,
    store: { state: { document: { frameSections: [], materials: [] } } },
  })
  assert.equal(empty.command.enabled(), false)
  assert.ok(empty.command.disabledReason().includes('截面'))

  // 没有 store（未连接数据源）→ 禁用。
  const noStore = createSectionAnalysisCommand({ api })
  assert.equal(noStore.command.enabled(), false)
})

test('命令：run 打开对话框并传 store；打开失败 notify 原文', () => {
  const doc = document()
  const api = { openDialog: () => ({ body: {}, footer: {} }), notify: () => {} }
  const store = { state: { document: doc } }
  const calls = []
  const { command } = createSectionAnalysisCommand({
    api,
    store,
    dialogs: {
      openSectionAnalysisDialog: (passedApi, passedOptions) => {
        calls.push({ api: passedApi, options: passedOptions })
        return {}
      },
    },
  })
  assert.equal(command.run(), true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].api, api)
  assert.equal(calls[0].options.store, store)

  const notes = []
  const failing = createSectionAnalysisCommand({
    api: { ...api, notify: (message, kind) => notes.push([message, kind]) },
    store,
    dialogs: {
      openSectionAnalysisDialog: () => {
        throw new Error('boom')
      },
    },
  })
  assert.equal(failing.command.run(), false)
  assert.equal(notes.length, 1)
  assert.ok(notes[0][0].includes('boom'))
  assert.equal(notes[0][1], 'error')

  // 禁用时 run 不调用打开函数。
  const disabled = createSectionAnalysisCommand({ api, store: { state: { document: {} } } })
  assert.equal(disabled.command.run(), false)
})
