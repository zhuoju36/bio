/**
 * 结果面板的**时程分支**：峰值表 + 时间-位移曲线 + 空态 + 错误原文。
 *
 * 曲线用 canvas 画（不引依赖、不扩 vdom），所以测试给 canvas 一个**假 2D 上下文**：
 * 记录 fillText / lineTo 调用，断言坐标轴文字与折线真的画了。渲染函数本身仍是
 * 纯函数——数据（峰值行、坐标轴范围、选中自由度）在 `buildResults` 里算好，
 * 测试不依赖浏览器。
 *
 * 钉住的决策点：
 *  1. 峰值表按绝对值降序、位置写"结点 · 分量"、平动 mm / 转动 rad 分开；
 *  2. 曲线默认画峰值最大的自由度；点峰值表某一行切换，选中态跨重绘保留；
 *  3. 没有时程结果时给明确空态（不是空白），有问题的时程工况显示**服务端原文**；
 *  4. 体积保护裁剪历史后：峰值表仍在，曲线明确不可用并给原因；
 *  5. 求解失败（solveError）的原文持续显示，不只靠通知条。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { t } from '../i18n.js'

import { buildResults, renderResults } from '../results.js'
import { createStubDocument, findByClass, findByTag, vnodeText } from './dom-stub.js'
import { renderDom } from '../vdom.js'
import { sampleDocument, sampleRun } from './fixtures.js'

/* ─────────────────────────── 夹具 ─────────────────────────── */

/** 2 个结点 × 6 自由度 = 12 个分量的时程结果（位移历史 101 帧，t = 0…1 s）。 */
function timeHistoryRecord(overrides = {}) {
  const frames = []
  for (let step = 0; step <= 100; step += 1) {
    const time = step * 0.01
    const frame = new Array(12).fill(0)
    frame[2] = -0.001 * Math.sin((2 * Math.PI * time) / 0.5)
    frame[5] = 1e-4 * Math.sin((2 * Math.PI * time) / 0.5)
    frame[8] = -0.002 * Math.sin((2 * Math.PI * time) / 0.5)
    frames.push(frame)
  }
  const peak = new Array(12).fill(0)
  peak[2] = -0.001
  peak[5] = 1e-4
  peak[8] = 0.002
  return {
    caseName: t('workbench.case.type.time-history'),
    dt: 0.01,
    steps: 100,
    displacements: frames,
    peak: { displacements: peak },
    ...overrides,
  }
}

/** 只带时程结果的运行（时程不按工况叠加：cases 为空）。 */
function timeHistoryRun(timeHistory = timeHistoryRecord(), overrides = {}) {
  return {
    solverId: 'femrs',
    inputHash: 'th-hash',
    dofs: 6,
    result: {
      cases: {},
      statuses: { 时程: 'finished' },
      problems: {},
      timeHistory,
      provenance: { solverId: 'femrs', solverVersion: '1', inputHash: 'th', elementTypes: [], timestamp: '' },
    },
    elapsedMs: 12,
    ranAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function view(overrides = {}) {
  return {
    document: sampleDocument(),
    run: timeHistoryRun(),
    stale: false,
    checks: undefined,
    checkSpecs: undefined,
    ...overrides,
  }
}

/** 带 `<canvas>` 2D 假上下文的挂载（记录绘图调用）。 */
function mountWithCanvas(overrides = {}) {
  const document = createStubDocument()
  const original = document.createElement.bind(document)
  document.createElement = (tagName) => {
    const element = original(tagName)
    if (String(tagName).toLowerCase() !== 'canvas') return element
    const calls = []
    element.contextCalls = calls
    element.getContext = () => ({
      canvas: element,
      fillStyle: '',
      strokeStyle: '',
      font: '',
      lineWidth: 1,
      textAlign: '',
      textBaseline: '',
      clearRect() {
        calls.push({ op: 'clearRect' })
      },
      fillRect() {
        calls.push({ op: 'fillRect' })
      },
      fillText(text) {
        calls.push({ op: 'fillText', text: String(text) })
      },
      beginPath() {
        calls.push({ op: 'beginPath' })
      },
      moveTo() {
        calls.push({ op: 'moveTo' })
      },
      lineTo() {
        calls.push({ op: 'lineTo' })
      },
      stroke() {
        calls.push({ op: 'stroke' })
      },
      save() {},
      restore() {},
      translate() {},
      rotate() {},
    })
    return element
  }
  const root = renderDom(renderResults(view(overrides)), document)
  const canvases = findByTag(root, 'canvas')
  return {
    root,
    canvases,
    text: root.textContent,
    calls: canvases[0]?.contextCalls ?? [],
  }
}

function peakRows(root) {
  return findByClass(root, 'bio-th-peak-row')
}

/* ─────────────────────────── 峰值表 ─────────────────────────── */

test('时程：峰值表按自由度列出位置与峰值，平动 mm / 转动 rad 分开', () => {
  const results = buildResults(view())
  assert.equal(results.analysis.kind, 'time-history')
  assert.equal(results.analysis.caseName, t('workbench.case.type.time-history'))
  assert.equal(results.analysis.selected.dof, 8, '默认选峰值绝对值最大的自由度')
  // 12 个分量 ≤ 20：全部列出，按自由度升序。
  assert.equal(results.analysis.rows.length, 12)
  const row = results.analysis.rows.find((item) => item.dof === 8)
  assert.equal(row?.location, '结点 2 · uZ')
  assert.equal(row?.valueText, '2 mm')
  assert.equal(row?.selected, true)
  const rotation = results.analysis.rows.find((item) => item.dof === 5)
  assert.equal(rotation?.location, '结点 1 · θZ')
  assert.equal(rotation?.valueText, '1e-4 rad')

  const text = vnodeText(renderResults(view()))
  assert.match(text, /时程结果（工况「时程」）/)
  assert.match(text, /峰值表（点一行切换曲线）/)
  assert.match(text, /#8/)
  assert.match(text, /结点 2 · uZ/)
  assert.match(text, /2 mm/)
  assert.match(text, /1e-4 rad/)
})

test('时程：曲线默认画峰值最大的自由度，canvas 内部像素与数据标记都写对', () => {
  const { canvases, calls } = mountWithCanvas()
  assert.equal(canvases.length, 1, '有位移历史时必须画一条曲线（不是每个自由度一条）')
  const canvas = canvases[0]
  assert.equal(canvas.dataset.dof, '8')
  assert.equal(canvas.dataset.points, '101')
  assert.equal(canvas.dataset.unit, 'mm')
  assert.equal(canvas.dataset.tMax, '1', '横轴 0–1.0 s（dt=0.01 × 100 步）')
  // 坐标轴标题与刻度真的画了（canvas 2D 没有 DOM 文本可断言，只能看 fillText）。
  const texts = calls.filter((call) => call.op === 'fillText').map((call) => call.text)
  assert.ok(texts.includes('t (s)'), `横轴标题必须是 t (s)，实际：${texts.join(' / ')}`)
  assert.ok(texts.includes(t('workbench.th.axis-displacement')), `纵轴标题按所选分量给单位，实际：${texts.join(' / ')}`)
  assert.ok(calls.some((call) => call.op === 'lineTo'), '折线必须至少有一个 lineTo')
  assert.ok(
    calls.filter((call) => call.op === 'lineTo').length > 50,
    '101 个点应画出多段折线（正弦曲线）',
  )
})

test('时程：曲线说明行写清横轴范围、帧数与纵轴单位（无 canvas 时的替代说明）', () => {
  const text = vnodeText(renderResults(view()))
  assert.match(text, /横轴 t \(s\)：0 – 1 s（101 帧，dt = 0\.01 s）/)
  assert.match(text, /纵轴：位移 \(mm\)/)
  assert.match(text, /全局自由度 #8/)
})

test('时程：点峰值表一行切换曲线，选中态跨重绘保留', () => {
  let repaints = 0
  const ui = {
    selectedDof: undefined,
    repaint() {
      repaints += 1
    },
  }
  const { root } = mountWithCanvas({ ui })
  const row = peakRows(root).find((element) => element.dataset.dof === '2')
  assert.ok(row, '峰值表里必须有自由度 #2 的行')
  row.dispatch('click')
  assert.equal(ui.selectedDof, 2, '点行后选中的自由度写进面板 ui')
  assert.equal(repaints, 1, '点选后必须触发一次重绘')

  // 重绘（同一 ui）→ 曲线切到 #2，说明行与选中态都跟着变。
  const { text, canvases } = mountWithCanvas({ ui })
  assert.match(text, /全局自由度 #2/)
  assert.equal(canvases[0]?.dataset.dof, '2')
  const selectedRows = peakRows(renderDom(renderResults(view({ ui })), createStubDocument())).filter(
    (element) => element.dataset.selected === 'true',
  )
  assert.equal(selectedRows.length, 1)
  assert.equal(selectedRows[0]?.dataset.dof, '2')
})

test('时程：转动分量的曲线纵轴是转角 (rad)，不是位移 (mm)', () => {
  const { canvases, calls } = mountWithCanvas({
    ui: { selectedDof: 5, repaint() {} },
  })
  assert.equal(canvases[0]?.dataset.unit, 'rad')
  const texts = calls.filter((call) => call.op === 'fillText').map((call) => call.text)
  assert.ok(texts.includes(t('workbench.th.axis-rotation')), `转动自由度必须用 rad 轴，实际：${texts.join(' / ')}`)
  assert.ok(!texts.includes(t('workbench.th.axis-displacement')))
  assert.match(vnodeText(renderResults(view({ ui: { selectedDof: 5 } }))), /纵轴：转角 \(rad\)/)
})

/* ─────────────────────────── 空态 / 错误原文 ─────────────────────────── */

test('时程：没有时程结果时给明确空态（先建时程工况并求解），不画曲线', () => {
  const { canvases, text } = mountWithCanvas({
    run: sampleRun(),
    document: sampleDocument(),
  })
  assert.equal(canvases.length, 0, '没有时程结果时不应出现曲线画布')
  assert.match(text, /时程结果/)
  assert.match(text, /当前结果没有时程数据：先建时程工况并求解。/)
})

test('时程：时程工况没产出结果时，面板显示服务端错误原文（不改写）', () => {
  const message =
    "时程工况 \"时程\" 使用 method='modal'（模态叠加 / FNA）：femrs 的 solveTransient 是**直接积分**入口，" +
    '没有模态叠加；按直接积分算会得到另一套数值却自称模态法结果。'
  const document = {
    ...sampleDocument(),
    loadCases: [{ name: t('workbench.case.type.time-history'), type: 'time-history', spec: { type: 'time-history' } }],
  }
  const run = timeHistoryRun(undefined, {
    result: {
      cases: {},
      statuses: { 时程: 'could-not-start' },
      problems: {
        时程: { status: 'could-not-start', code: 'solve-failed', message },
      },
      provenance: timeHistoryRun().result.provenance,
    },
  })
  const text = vnodeText(renderResults(view({ run, document })))
  assert.match(text, /没有产出结果/)
  assert.ok(text.includes(message), '错误原文必须原样显示，不能被改写')
})

test('时程：求解直接抛错（没有新结果）时 solveError 原文持续显示', () => {
  const message = "时程工况 \"时程\" 声明 linearity='nonlinear'（非线性时程）：当前内核的瞬态积分不含材料 / 几何状态更新。"
  const text = vnodeText(
    renderResults(
      view({
        run: undefined,
        stale: false,
        solveError: message,
      }),
    ),
  )
  assert.match(text, /尚未求解/)
  assert.match(text, /求解失败（服务端原文）：/)
  assert.ok(text.includes(message), '错误原文必须原样显示')
})

/* ─────────────────────────── 体积保护 / 坏数据 ─────────────────────────── */

test('时程：历史被体积保护裁剪后峰值表仍在，曲线明确不可用并给原因', () => {
  const reason =
    '位移历史共 101 帧 × 12 自由度 = 1212 个数，超过随响应传输上限 1000：' +
    '本次只下发逐自由度峰值（峰值表可用；时间曲线需要整条历史，暂不显示）。'
  const record = timeHistoryRecord({ displacements: undefined, truncated: true, truncatedReason: reason })
  const { canvases, text } = mountWithCanvas({ run: timeHistoryRun(record) })
  assert.equal(canvases.length, 0, '没有历史时不能画一条空曲线')
  assert.match(text, /2 mm/, '峰值表必须保留')
  assert.match(text, /时间-位移曲线不可用/)
  assert.ok(text.includes(reason), '裁剪原因必须原样显示')
})

test('时程：timeHistory 形状坏掉时明确报"无法读取"，不崩、不显示假数字', () => {
  const { text } = mountWithCanvas({ run: timeHistoryRun('not-an-object') })
  assert.match(text, /timeHistory 不是对象/)
  assert.doesNotMatch(text, /\d+ mm/)
})

test('时程：dofs 非法时位置按分量编号显示并说明，不猜结点号', () => {
  const run = timeHistoryRun()
  const bad = { ...run, dofs: 0 }
  const text = vnodeText(renderResults(view({ run: bad })))
  assert.match(text, /dofs=0 非法/)
  assert.match(text, /分量 #/)
})
