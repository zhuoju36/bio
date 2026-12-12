import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createGeoAnnotationPromptSession, measurementFromPoints } from '../geo-annotation-prompt.js'

function makeHarness(overrides = {}) {
  const batches = []
  const measurements = []
  const hints = []
  const prompts = []
  const drawFlags = []
  const previews = []

  const session = createGeoAnnotationPromptSession({
    getGeoState: () => ({
      loaded: true,
      busy: false,
      document: {
        counters: { point: 0, curve: 0, surface: 0, mesh: 0, annotation: 0 },
        objects: [],
      },
    }),
    getCPlane: () => ({
      origin: [0, 0, 0],
      xAxis: [1, 0, 0],
      yAxis: [0, 1, 0],
      normal: [0, 0, 1],
    }),
    createBatch: async (payloads) => {
      batches.push(payloads)
      let pt = 1
      let an = 1
      const ids = payloads.map((p) => (p.kind === 'point' ? `pt-${pt++}` : `an-${an++}`))
      return { ok: true, ids }
    },
    recordMeasurement: (m) => measurements.push(m),
    setDrawActive: (on) => drawFlags.push(on),
    setPreview: (p) => previews.push(p),
    setHint: (h) => hints.push(h),
    setPrompt: (p) => prompts.push(p),
    clearPrompt: () => prompts.push(null),
    ...overrides,
  })
  return { session, batches, measurements, hints, prompts, drawFlags, previews }
}

test('measure-distance：零文档点直接视口拾取两点即可测距且零写入', async () => {
  const h = makeHarness()
  const started = h.session.start('measure-distance')
  assert.equal(started.ok, true)
  assert.equal(h.drawFlags.at(-1), true)

  h.session.pickPoint([0, 0, 0])
  // 悬停实时测距预览
  h.session.pickMove([3, 4, 0])
  assert.match(h.hints.at(-1), /距离 5\.000 m/)
  // 点击第二点完成测距
  const res = h.session.pickPoint([3, 4, 0])
  assert.equal(res.ok, true)
  assert.equal(res.value, 5)
  assert.equal(h.session.isActive(), false)
  assert.equal(h.batches.length, 0)
  assert.equal(h.measurements.length, 1)
  assert.match(h.measurements[0].text, /Δx=3\.000, Δy=4\.000, Δz=0/)
})

test('measure-angle / measure-area：三点夹角与多边形面积直接输入坐标/拾取计算', async () => {
  const h = makeHarness()
  h.session.start('measure-angle')
  await h.session.submitInput('1,0,0')
  await h.session.submitInput('0,0,0')
  const ang = await h.session.submitInput('0,1,0')
  assert.equal(ang.ok, true)
  assert.ok(Math.abs(h.measurements.at(-1).value - 90) < 1e-9)

  // 面积：矩形 (0,0)-(4,0)-(4,3)-(0,3) = 12 m²
  h.session.start('measure-area')
  h.session.pickPoint([0, 0, 0])
  h.session.pickPoint([4, 0, 0])
  h.session.pickPoint([4, 3, 0])
  h.session.pickPoint([0, 3, 0])
  const area = await h.session.submitInput('')
  assert.equal(area.ok, true)
  assert.ok(Math.abs(h.measurements.at(-1).value - 12) < 1e-9)
  assert.equal(h.batches.length, 0)
})

test('dimension：零点空文档直接拾取空间点，自动批量创建锚点 + 线性尺寸（一条 undo）', async () => {
  const h = makeHarness()
  h.session.start('dimension')
  h.session.pickPoint([0, 0, 0])
  // 如果第二点复用已有 pt-9，只造 1 个新点
  h.session.pickPoint([5, 0, 0], { pointId: 'pt-9' })
  assert.equal(h.session.state().stage, 'param')

  const created = await h.session.submitInput('0,1,0')
  assert.equal(created.ok, true)
  assert.equal(h.batches.length, 1)
  assert.equal(h.batches[0].length, 2)
  assert.deepEqual(h.batches[0][0], { kind: 'point', point: [0, 0, 0] })
  assert.deepEqual(h.batches[0][1], {
    kind: 'linear-dimension',
    start: 'pt-1',
    end: 'pt-9',
    offset: [0, 1, 0],
    precision: 3,
  })
})

test('measurementFromPoints：重合点角度报错', () => {
  const res = measurementFromPoints('angle', [
    [0, 0, 0],
    [0, 0, 0],
    [1, 0, 0],
  ])
  assert.equal(res.ok, false)
})
