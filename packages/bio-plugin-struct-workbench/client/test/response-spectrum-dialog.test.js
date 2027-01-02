/**
 * 命名反应谱库对话框的**纯函数层**决策点。
 *
 * 这里锁三件事（UI 只做即时反馈，服务端才是权威；但反馈错了会把用户引到错方向）：
 *  - 草稿 ↔ 文档定义的往返：数值存字符串、非法值不编造；
 *  - 点列校验：周期严格升序、谱值非负、log-log 全正、阻尼 0 ≤ ζ < 1；
 *  - 单位只接受 m/s² / m——量纲写错会让响应差一个 ω² 因子。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  blankResponseSpectrumDraft,
  copyResponseSpectrumDraft,
  openResponseSpectrumDialog,
  responseSpectrumDraftErrors,
  responseSpectrumDraftOf,
  responseSpectrumFromDraft,
  responseSpectrumSummary,
  spectrumChartModel,
} from '../response-spectrum-dialog.js'
import { createStubDocument } from './dom-stub.js'
import { createTestDialogUi } from './dialog-ui-stub.js'

function definition(overrides = {}) {
  return {
    id: 7,
    name: '规范谱',
    points: [
      { period: 0.1, value: 2.5 },
      { period: 1, value: 0.6 },
    ],
    damping: 0.05,
    unit: 'm/s²',
    ...overrides,
  }
}

test('草稿往返：定义 → 草稿 → 定义，点列与阻尼逐位保留', () => {
  const draft = responseSpectrumDraftOf(definition())
  assert.equal(draft.name, '规范谱')
  assert.equal(draft.unit, 'm/s²')
  assert.equal(draft.damping, '0.05')
  assert.deepEqual(draft.points, [
    { period: '0.1', value: '2.5' },
    { period: '1', value: '0.6' },
  ])
  const back = responseSpectrumFromDraft(draft)
  assert.deepEqual(back.points, [
    { period: 0.1, value: 2.5 },
    { period: 1, value: 0.6 },
  ])
  assert.equal(back.damping, 0.05)
  assert.equal(back.unit, 'm/s²')
})

test('草稿：畸形定义按"未给"处理，不编造 0 / NaN', () => {
  const draft = responseSpectrumDraftOf({
    name: 3,
    points: 'bad',
    damping: Number.NaN,
    unit: 'N',
  })
  assert.equal(draft.name, '')
  assert.equal(draft.unit, 'm/s²')
  assert.equal(draft.damping, '0.05')
  assert.deepEqual(draft.points, [{ period: '0', value: '' }])
  assert.deepEqual(responseSpectrumDraftOf(null), blankResponseSpectrumDraft())
})

test('校验：空名 / 重名 / 坏单位 / 坏阻尼 / 点列非升序 / 负值逐项报错', () => {
  const errorsOf = (draft, options = {}) =>
    responseSpectrumDraftErrors(draft, options).map((error) => error.field)

  assert.deepEqual(errorsOf(responseSpectrumDraftOf(definition())), [])

  const blank = blankResponseSpectrumDraft()
  assert.ok(errorsOf(blank).includes('responseSpectrum.name'))
  assert.ok(errorsOf(blank).includes('responseSpectrum.points.0.value'))

  assert.ok(
    errorsOf(responseSpectrumDraftOf(definition()), { spectra: [definition()] }).includes(
      'responseSpectrum.name',
    ),
  )
  assert.ok(
    errorsOf({ ...responseSpectrumDraftOf(definition()), damping: '1' }).includes(
      'responseSpectrum.damping',
    ),
  )
  assert.ok(
    errorsOf({ ...responseSpectrumDraftOf(definition()), unit: 'N' }).includes(
      'responseSpectrum.unit',
    ),
  )

  const unordered = responseSpectrumDraftOf(
    definition({
      points: [
        { period: 1, value: 1 },
        { period: 0.5, value: 2 },
      ],
    }),
  )
  assert.ok(
    errorsOf(unordered).includes('responseSpectrum.points.1.period'),
  )

  const negative = responseSpectrumDraftOf(
    definition({ points: [{ period: 0.1, value: -1 }] }),
  )
  assert.ok(errorsOf(negative).includes('responseSpectrum.points.0.value'))

  const logLog = responseSpectrumDraftOf(
    definition({ interpolation: 'log-log', points: [{ period: 0, value: 1 }] }),
  )
  // log-log 的周期必须 > 0：第 0 点的 period 有专门错误。
  assert.ok(errorsOf(logLog).includes('responseSpectrum.points.0.period'))
})

test('复制与摘要：副本带后缀、摘要写清单位 / 点数 / 引用数', () => {
  const draft = responseSpectrumDraftOf(definition())
  const copy = copyResponseSpectrumDraft(draft)
  assert.equal(copy.name, '规范谱 副本')
  assert.notEqual(copy.points, draft.points)
  assert.equal(responseSpectrumSummary(definition(), 2), 'm/s² · 2 点 · ζ=0.05 · 被 2 个工况引用')
  assert.equal(responseSpectrumSummary(definition(), 0), 'm/s² · 2 点 · ζ=0.05')
})

/* ── 周期 - 谱值曲线（P336） ─────────────────────────────────────── */

/** 曲线几何断言：所有坐标都落在 plot 区域内（不允许点跑到轴外）。 */
function assertInsidePlot(model) {
  const { plot } = model
  for (const point of model.points) {
    assert.ok(point.x >= plot.x && point.x <= plot.x + plot.width, `点 ${point.index} 的 x 在绘图区内`)
    assert.ok(point.y >= plot.y && point.y <= plot.y + plot.height, `点 ${point.index} 的 y 在绘图区内`)
  }
  for (const tick of model.xTicks) assert.ok(tick.x >= plot.x && tick.x <= plot.x + plot.width)
  for (const tick of model.yTicks) assert.ok(tick.y >= plot.y && tick.y <= plot.y + plot.height)
}

test('曲线：点列按周期排序后连线，点数与坐标范围可断言', () => {
  const model = spectrumChartModel([
    { period: '1', value: '0.6' },
    { period: '0.1', value: '2.5' },
    { period: '2', value: '0.3' },
  ])
  assert.equal(model.empty, false)
  assert.equal(model.points.length, 3)
  assert.deepEqual(model.points.map((point) => point.period), [0.1, 1, 2], '按周期升序连线')
  assert.match(model.path, /^M[\d.]+ [\d.]+( L[\d.]+ [\d.]+){2}$/)
  assert.equal(model.domain.periodMin, 0.1)
  assert.equal(model.domain.periodMax, 2)
  assert.equal(model.domain.valueMin, 0)
  assert.ok(model.domain.valueMax >= 2.5 && model.domain.valueMax <= 2.5 * 1.08 + 1e-9)
  assert.ok(model.xTicks.length >= 3 && model.xTicks.length <= 12)
  assert.ok(model.yTicks.length >= 2 && model.yTicks.length <= 12)
  assertInsidePlot(model)
  // 首点贴左、末点贴右；最高谱值贴顶（留 headroom）。
  assert.equal(model.points[0].x, model.plot.x)
  assert.equal(model.points[2].x, model.plot.x + model.plot.width)
  assert.ok(model.points[1].y > model.plot.y, '2.5 不是最大值上限，峰值不贴上边框')
})

test('曲线：空点列 / 全非法点列显示空态；部分非法点只画有效点', () => {
  const empty = spectrumChartModel([])
  assert.equal(empty.empty, true)
  assert.equal(empty.reason, 'empty')
  assert.equal(empty.points.length, 0)

  const draftEmpty = spectrumChartModel(blankResponseSpectrumDraft().points)
  assert.equal(draftEmpty.empty, true, '新建草稿（周期 0、谱值为空）是空态')
  assert.equal(draftEmpty.reason, 'empty', '还没输入谱值时不报“非法”')

  const typedInvalid = spectrumChartModel([{ period: '0', value: '-1' }])
  assert.equal(typedInvalid.empty, true)
  assert.equal(typedInvalid.reason, 'invalid', '真的填了非法值才算 invalid')

  const invalid = spectrumChartModel([
    { period: '-1', value: '2' },
    { period: '0.5', value: 'NaN' },
    { period: 'x', value: '1' },
  ])
  assert.equal(invalid.empty, true)
  assert.equal(invalid.reason, 'invalid')
  assert.equal(invalid.invalidCount, 3)

  const partial = spectrumChartModel([
    { period: '0', value: '1' },
    { period: '', value: '2' },
    { period: '1', value: '-1' },
  ])
  assert.equal(partial.empty, false)
  assert.equal(partial.points.length, 1, '只有第 1 点有效')
  assert.equal(partial.invalidCount, 2)
  assert.equal(partial.path, '', '单点不画折线，只画圆点')
  assertInsidePlot(partial)
})

test('曲线：单点 / 相同周期时 x 轴给出对称窗口，不出现 0 除', () => {
  const one = spectrumChartModel([{ period: '2', value: '1' }])
  assert.equal(one.empty, false)
  assert.equal(one.points.length, 1)
  assert.ok(one.domain.periodMin < one.domain.periodMax)
  assert.equal(one.points[0].x, one.plot.x + one.plot.width / 2)
  assertInsidePlot(one)

  const same = spectrumChartModel([
    { period: '1', value: '1' },
    { period: '1', value: '2' },
  ])
  assert.equal(same.points.length, 2)
  assert.equal(same.points[0].x, same.points[1].x)
  assert.ok(same.domain.periodMax > same.domain.periodMin)
  assertInsidePlot(same)
})

test('曲线：自定义画布尺寸与单位透传（响应式 viewBox 的输入）', () => {
  const model = spectrumChartModel([{ period: '0', value: '0.5' }], {
    unit: 'm',
    width: 400,
    height: 180,
  })
  assert.equal(model.width, 400)
  assert.equal(model.height, 180)
  assert.equal(model.unit, 'm')
  assert.equal(model.plot.x + model.plot.width, 400 - 18)
  assert.equal(model.plot.y + model.plot.height, 180 - 36)
  assertInsidePlot(model)
})

/* ── 打开路径 ────────────────────────────────────────────────────── */

function openWithHost() {
  const doc = createStubDocument()
  const opened = []
  const api = {
    openDialog(options) {
      const root = doc.createElement('div')
      const body = doc.createElement('div')
      const footer = doc.createElement('footer')
      root.append(body, footer)
      let closed = false
      const handle = {
        root,
        body,
        footer,
        setTitleSuffix() {},
        close() {
          if (closed) return
          closed = true
          options.onClose?.()
        },
      }
      opened.push({ options, handle })
      return handle
    },
    ui: createTestDialogUi(doc),
    notify() {},
    setStatus() {},
  }
  const source = {
    async definitions() {
      return { ok: true, definitions: { responseSpectra: [], usage: { responseSpectra: {} } } }
    },
    async saveResponseSpectrum() {
      return { ok: false, error: { message: '本测试不保存' } }
    },
  }
  const handle = openResponseSpectrumDialog(api, { source })
  return { handle, record: opened[0] }
}

test('反应谱对话框：打开时固定 640px 高度（左列表 / 右表单各自滚动）', async () => {
  const { handle, record } = openWithHost()
  // `reload()` 异步读列表：等它结束，避免测试结束后还有渲染落到替身 DOM 上。
  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.ok(handle, '应返回平台对话框句柄')
  assert.equal(record.options.height, 640, '反应谱对话框固定 640px 高度：左右栏各自滚动')
})
