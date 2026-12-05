/**
 * 「截面分析…」对话框的**接线**冒烟测试（Node DOM 替身）。
 *
 * 纯数据/几何在 `section-analysis.test.js`；这里证明界面真的把
 * 截面选择、材料参数、计算按钮、SVG 曲线与 PM 表格接上了：
 *  - 参数来自截面 parts 引用的材料（强度 MPa、本构参数带缺省）；
 *  - 点「计算」后 M-φ 曲线是**真 SVG**（`createElementNS` + `<path>`），
 *    PM 区同时有图与表；
 *  - 引擎失败 / 只有 PM 失败时给可读原因，且能显示的部分照常显示；
 *  - 换截面会重建参数块，计算用的是新截面。
 *
 * 引擎用替身注入：真实引擎的力学对拍在 `bio-struct-analysis` 的 TypeScript
 * 测试里，客户端不重复算力学量。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale } from '../i18n.js'
import { openSectionAnalysisDialog } from '../section-analysis-dialog.js'
import {
  resetSectionAnalysisEngine,
  setSectionAnalysisEngine,
} from '../section-analysis-engine.js'
import { collectElements, createStubDocument, findByClass, findByTag } from './dom-stub.js'
import { createTestDialogUi } from './dialog-ui-stub.js'

setLocale('zh-CN')

/* ─────────────────────────── 夹具 ─────────────────────────── */

function makeDocument() {
  return {
    frameSections: [
      {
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
      },
      {
        id: 'sec-s',
        name: '钢 200×400',
        family: 'frame',
        kind: 'uniform',
        parts: [
          {
            id: 'part-1',
            role: 'steel',
            materialId: 'mat-s',
            shape: 'rect',
            width: 0.2,
            height: 0.4,
          },
        ],
      },
    ],
    materials: [
      {
        id: 'mat-c',
        name: 'C30',
        kind: 'concrete',
        elastic: { E: 30e6, nu: 0.2, density: 25 },
        design: { fc: 30e3 },
        constitutive: { kind: 'confined-concrete', params: {} },
      },
      {
        id: 'mat-r',
        name: 'HRB400',
        kind: 'rebar',
        elastic: { E: 200e6, nu: 0.3, density: 78.5 },
        design: { fy: 400e3 },
        constitutive: { kind: 'plastic', params: { hardeningRatio: 0.01 } },
      },
      {
        id: 'mat-s',
        name: 'Q355',
        kind: 'steel',
        elastic: { E: 206e6, nu: 0.3, density: 78.5 },
        design: { fy: 355e3, fu: 470e3 },
        constitutive: { kind: 'plastic', params: { hardeningRatio: 0.02 } },
      },
    ],
  }
}

/** 假引擎：返回固定曲线/PM 点，并记录每次调用拿到的输入。 */
function fakeEngine(options = {}) {
  const calls = { momentCurvature: [], pmInteraction: [] }
  return {
    calls,
    fiberSection: () => ({ fibers: [] }),
    momentCurvature(input) {
      calls.momentCurvature.push(input)
      if (options.curveError !== undefined) throw new Error(options.curveError)
      return {
        points: [
          { curvature: 0, moment: 0, eps0: 0, state: 'elastic' },
          { curvature: 0.004, moment: 120, eps0: 0.001, state: 'cracked' },
          { curvature: 0.01, moment: 200, eps0: 0.002, state: 'yielding' },
          { curvature: 0.02, moment: 180, eps0: 0.003, state: 'ultimate' },
        ],
        yieldMoment: 200,
        yieldCurvature: 0.01,
        ultimateMoment: 180,
        ultimateCurvature: 0.02,
        peakMoment: 200,
        peakCurvature: 0.01,
        axialForce: input.axialForce,
        directionAngle: 0,
        elasticStiffness: 93750,
        section: { area: 0.15, centroidY: 0, centroidZ: 0, Iu: 0.003125, Iv: 0.001, fiberCount: 326, yMin: -0.25, yMax: 0.25 },
        materialModels: [],
      }
    },
    pmInteraction(input) {
      calls.pmInteraction.push(input)
      if (options.pmError !== undefined) throw new Error(options.pmError)
      return {
        points: [
          { axialForce: 0, moment: 200, curvature: 0.01, angle: 0, state: 'ultimate' },
          { axialForce: -1000, moment: 240, curvature: 0.006, angle: 0, state: 'ultimate' },
          { axialForce: 500, moment: 90, curvature: 0.012, angle: 0, state: 'ultimate' },
        ],
        angles: [0],
        axialForceLevels: [0, -1000, 500],
        compressionCapacity: 5254,
        tensionCapacity: 935,
        section: { area: 0.15, centroidY: 0, centroidZ: 0, Iu: 0.003125, Iv: 0.001, fiberCount: 326, yMin: -0.25, yMax: 0.25 },
        materialModels: [],
      }
    },
  }
}

function createDialogHost(doc) {
  const opened = []
  function openDialog(options) {
    const root = doc.createElement('div')
    const body = doc.createElement('div')
    const footer = doc.createElement('footer')
    root.append(body, footer)
    const handle = {
      root,
      body,
      footer,
      setError(message) {
        handle.error = message
      },
      setTitleSuffix() {},
      close() {
        options.onClose?.()
      },
    }
    opened.push({ options, handle, root, body, footer })
    return handle
  }
  return { openDialog, opened, last: () => opened[opened.length - 1] }
}

function openAnalysis(document, options = {}) {
  const doc = createStubDocument()
  const host = createDialogHost(doc)
  const api = {
    openDialog: host.openDialog,
    ui: createTestDialogUi(doc),
    injectStylesOnce() {},
    notify() {},
  }
  const store = { state: { document } }
  const dialog = openSectionAnalysisDialog(api, { store, ...options })
  return { doc, host, api, store, dialog, record: host.last() }
}

function byClass(root, className) {
  const found = findByClass(root, className)
  assert.ok(found.length > 0, `找不到 .${className}`)
  return found[0]
}

function maybe(root, className) {
  return findByClass(root, className)[0]
}

/**
 * SVG 节点的 class 用 `setAttribute('class', ...)` 写（真实 DOM 里 SVG 的
 * `className` 是只读的 `SVGAnimatedString`），所以不能用 `findByClass`
 * （它读的是 `className` 字符串）。测试按属性找。
 */
function findBySvgClass(root, className) {
  return collectElements(root, (element) =>
    String(element.getAttribute?.('class') ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .includes(className),
  )
}

/* ═══════════════════════ 打开与参数 ═══════════════════════ */

test('打开：列出框架截面、参数来自 parts 的材料（强度 MPa）', () => {
  const engine = fakeEngine()
  setSectionAnalysisEngine(engine)
  try {
    const { record, dialog } = openAnalysis(makeDocument())
    const root = record.root
    assert.equal(record.options.id, 'struct-workbench.analysis.section-analysis')
    assert.equal(dialog.sectionId(), 'sec-rc', '默认选中第一个截面')

    const select = byClass(root, 'bio-sa-section')
    assert.equal(select.childNodes.length, 2, '两个框架截面各一个选项')
    assert.deepEqual(
      findByTag(select, 'option').map((option) => option.value),
      ['sec-rc', 'sec-s'],
    )

    // RC 截面的两种材料各一块参数；混凝土强度 30 MPa、钢筋 fy 400 MPa。
    const fc = byClass(root, 'bio-sa-param-fc')
    assert.equal(fc.value, '30')
    const fy = maybe(root, 'bio-sa-param-fy')
    assert.ok(fy !== undefined, '钢筋要有屈服强度输入')
    assert.equal(fy.value, '400')
    const eta = maybe(root, 'bio-sa-param-hardeningRatio')
    assert.equal(eta.value, '0.01')
    // 轴力默认 0。
    assert.equal(byClass(root, 'bio-sa-axial').value, '0')
    // 页脚有计算 / 关闭按钮。
    assert.equal(findByClass(record.footer, 'bio-sa-compute').length, 1)
    assert.equal(findByClass(record.footer, 'bio-sa-close').length, 1)
    // 打开时应提示"点计算"，还没有图。
    assert.ok(maybe(root, 'bio-sa-status').textContent.includes('计算'))
    assert.equal(findByTag(byClass(root, 'bio-sa-chart'), 'svg').length, 0)
  } finally {
    resetSectionAnalysisEngine()
  }
})

test('打开：空文档（没有框架截面）显式失败，不弹空窗', () => {
  const doc = createStubDocument()
  const host = createDialogHost(doc)
  const api = { openDialog: host.openDialog, ui: createTestDialogUi(doc) }
  assert.throws(
    () => openSectionAnalysisDialog(api, { store: { state: { document: { frameSections: [] } } } }),
    /框架截面/,
  )
  assert.equal(host.opened.length, 0, '失败时不应打开窗口')
})

/* ═══════════════════════ 计算 ═══════════════════════ */

test('计算成功：M-φ 是真 SVG（path + 点），PM 有图有表，摘要含纤维数', async () => {
  const engine = fakeEngine()
  setSectionAnalysisEngine(engine)
  try {
    const { record, dialog } = openAnalysis(makeDocument())
    const root = record.root
    byClass(root, 'bio-sa-axial').value = '-1200'
    await dialog.compute()

    // 引擎真的收到轴力与材料表。
    assert.equal(engine.calls.momentCurvature.length, 1)
    assert.equal(engine.calls.momentCurvature[0].axialForce, -1200)
    assert.equal(engine.calls.momentCurvature[0].section.id, 'sec-rc')
    assert.equal(engine.calls.momentCurvature[0].materials['mat-c'].name, 'C30')
    assert.equal(engine.calls.pmInteraction.length, 1)

    // M-φ 曲线：SVG + path（4 个点 ⇒ 1 个 M + 3 个 L）+ 4 个散点。
    const curveHost = byClass(root, 'bio-sa-chart')
    const svg = findByTag(curveHost, 'svg')[0]
    assert.ok(svg !== undefined, '应有 SVG')
    const path = findByTag(curveHost, 'path')[0]
    assert.ok(path !== undefined, '应有折线 path')
    assert.equal((path.getAttribute('d').match(/[ML]/g) ?? []).length, 4)
    // 4 个曲线散点 + 屈服（黄）/ 极限（红）标记各一个。
    assert.equal(findByTag(curveHost, 'circle').length, 6)
    // 屈服（黄）/ 极限（红）标记各一个。
    assert.equal(findBySvgClass(curveHost, 'bio-sa-chart-yield').length, 1)
    assert.equal(findBySvgClass(curveHost, 'bio-sa-chart-ultimate').length, 1)

    // PM：图（半栏）+ 表（全宽，独立区域）。
    const pmHost = byClass(root, 'bio-sa-pm')
    assert.equal(findByTag(pmHost, 'svg').length, 1)
    const tableHost = byClass(root, 'bio-sa-pm-table')
    const rows = findByClass(tableHost, 'bio-sa-pm-row')
    assert.equal(rows.length, 3)
    assert.ok(rows[2].textContent.includes('90'), '表格行应含弯矩/轴力数值')

    // 摘要：纤维数 + 峰值 + 轴压/轴拉上界。
    const summary = byClass(root, 'bio-sa-summary')
    assert.equal(summary.hidden, false)
    for (const fragment of ['326', '200', '5254', '935']) {
      assert.ok(summary.textContent.includes(fragment), `摘要缺 ${fragment}：${summary.textContent}`)
    }
    assert.ok(byClass(root, 'bio-sa-status').textContent.includes('完成'))
    assert.equal(maybe(root, 'bio-sa-error').hidden, true, '成功时不应有错误行')
  } finally {
    resetSectionAnalysisEngine()
  }
})

test('计算失败：两条都失败时显示可读原因，不留空图', async () => {
  const engine = fakeEngine({ curveError: '轴力超出可行范围', pmError: '轴力超出可行范围' })
  setSectionAnalysisEngine(engine)
  try {
    const { record, dialog } = openAnalysis(makeDocument())
    const root = record.root
    await dialog.compute()
    const error = byClass(root, 'bio-sa-error')
    assert.equal(error.hidden, false)
    assert.ok(error.textContent.includes('M-φ 计算失败'))
    assert.ok(error.textContent.includes('PM 相关曲线计算失败'))
    assert.ok(error.textContent.includes('轴力超出可行范围'))
    assert.equal(findByTag(byClass(root, 'bio-sa-chart'), 'svg').length, 0)
    assert.ok(byClass(root, 'bio-sa-status').textContent.includes('失败'))
  } finally {
    resetSectionAnalysisEngine()
  }
})

test('部分失败：M-φ 成功、PM 失败（如混入弹性本构）时曲线照常显示', async () => {
  const engine = fakeEngine({ pmError: 'elastic 本构没有极限强度' })
  setSectionAnalysisEngine(engine)
  try {
    const { record, dialog } = openAnalysis(makeDocument())
    const root = record.root
    await dialog.compute()
    assert.equal(findByTag(byClass(root, 'bio-sa-chart'), 'svg').length, 1, 'M-φ 应照常显示')
    assert.equal(findByTag(byClass(root, 'bio-sa-pm'), 'svg').length, 0)
    const error = byClass(root, 'bio-sa-error')
    assert.equal(error.hidden, false)
    assert.ok(error.textContent.includes('elastic 本构'))
    assert.ok(byClass(root, 'bio-sa-status').textContent.includes('部分'))
  } finally {
    resetSectionAnalysisEngine()
  }
})

test('参数非法：轴力非数字时给可读错误，不调用引擎', async () => {
  const engine = fakeEngine()
  setSectionAnalysisEngine(engine)
  try {
    const { record, dialog } = openAnalysis(makeDocument())
    const root = record.root
    byClass(root, 'bio-sa-axial').value = 'abc'
    await dialog.compute()
    assert.equal(engine.calls.momentCurvature.length, 0)
    const error = byClass(root, 'bio-sa-error')
    assert.equal(error.hidden, false)
    assert.ok(error.textContent.includes('轴力'))
  } finally {
    resetSectionAnalysisEngine()
  }
})

test('换截面：参数块重建、计算使用新截面与它的材料', async () => {
  const engine = fakeEngine()
  setSectionAnalysisEngine(engine)
  try {
    const { record, dialog } = openAnalysis(makeDocument())
    const root = record.root
    const select = byClass(root, 'bio-sa-section')
    select.value = 'sec-s'
    select.dispatch('change')
    assert.equal(dialog.sectionId(), 'sec-s')
    // 钢截面只有 Q355 一块参数：有 fy/fu/η，没有 fc。
    assert.equal(maybe(root, 'bio-sa-param-fc'), undefined)
    assert.equal(byClass(root, 'bio-sa-param-fy').value, '355')

    await dialog.compute()
    assert.equal(engine.calls.momentCurvature[0].section.id, 'sec-s')
    assert.deepEqual(Object.keys(engine.calls.momentCurvature[0].materials).sort(), [
      'mat-c',
      'mat-r',
      'mat-s',
    ])
  } finally {
    resetSectionAnalysisEngine()
  }
})

test('参数覆盖：改输入框的值会写进材料副本（MPa → kPa），原文档不变', async () => {
  const engine = fakeEngine()
  setSectionAnalysisEngine(engine)
  try {
    const document = makeDocument()
    const { record, dialog } = openAnalysis(document)
    const root = record.root
    byClass(root, 'bio-sa-param-fc').value = '40'
    await dialog.compute()
    const input = engine.calls.momentCurvature[0]
    assert.equal(input.materials['mat-c'].design.fc, 40_000)
    assert.equal(document.materials[0].design.fc, 30_000, '文档对象保持不变')
  } finally {
    resetSectionAnalysisEngine()
  }
})

test('关闭按钮走宿主 close；关闭后不再计算', async () => {
  const engine = fakeEngine()
  setSectionAnalysisEngine(engine)
  try {
    const { record, dialog } = openAnalysis(makeDocument())
    findByClass(record.footer, 'bio-sa-close')[0].dispatch('click')
    assert.equal(dialog.sectionId(), 'sec-rc')
    await dialog.compute()
    assert.equal(engine.calls.momentCurvature.length, 0, '关闭后 compute 直接返回')
  } finally {
    resetSectionAnalysisEngine()
  }
})
