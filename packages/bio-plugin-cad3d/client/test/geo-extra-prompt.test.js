import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createGeoExtraPromptSession } from '../geo-extra-prompt.js'

function makeHarness(overrides = {}) {
  const events = []
  const prompts = []
  let sdfState = {
    selectedId: 'sdf-1',
    resolution: 64,
    objects: [
      { id: 'sdf-1', name: 'Sphere 1' },
      { id: 'sdf-2', name: 'Box 1' },
    ],
  }
  const sdfSession = {
    getState: () => sdfState,
    addPrimitive: (kind, params) => {
      events.push({ type: 'addPrimitive', kind, params })
      return { ok: true, id: 'sdf-new', object: { id: 'sdf-new', name: kind } }
    },
    addCombine: (op, a, b, extra) => {
      events.push({ type: 'addCombine', op, a, b, extra })
      return { ok: true, id: 'sdf-comb', object: { id: 'sdf-comb', name: op } }
    },
    applyTransform: (op, target, params) => {
      events.push({ type: 'applyTransform', op, target, params })
      return { ok: true, id: target }
    },
    setResolution: (res) => {
      events.push({ type: 'setResolution', res })
      return { ok: true, resolution: res }
    },
    preview: async () => ({ ok: true }),
  }

  const session = createGeoExtraPromptSession({
    getGeoState: () => ({ loaded: true, busy: false, document: { objects: [] } }),
    getSdfState: () => sdfState,
    resolveCurveTarget: () => ({ ok: true, object: { id: 'cv-1' } }),
    applyCurveOffset: async (id, distance) => {
      events.push({ type: 'curveOffset', id, distance })
      return { ok: true, id: 'cv-2' }
    },
    resolveSurfaceTarget: () => ({ object: { id: 'sf-1' } }),
    applySurfaceScalar: async (kind, id, val) => {
      events.push({ type: kind, id, val })
      return { ok: true, id: 'sf-2' }
    },
    sdfSession,
    setPrompt: (p) => prompts.push(p),
    clearPrompt: () => prompts.push(null),
    ...overrides,
  })
  return { session, events, prompts }
}

test('curve-offset / surface-offset / surface-shell：零值拦截与回车执行', async () => {
  const h = makeHarness()
  h.session.start('curve-offset')
  const zero = await h.session.submitInput('0')
  assert.equal(zero.ok, false)
  assert.equal(h.session.isActive(), true)
  await h.session.submitInput('1.25')
  assert.deepEqual(h.events[0], { type: 'curveOffset', id: 'cv-1', distance: 1.25 })

  h.session.start('surface-shell')
  await h.session.submitInput('') // 默认 0.1
  assert.deepEqual(h.events[1], { type: 'surface-shell', id: 'sf-1', val: 0.1 })
})

test('sdf:box 支持 x,y,z 一步速输，sdf:smoothUnion 支持选 a/b + k', async () => {
  const h = makeHarness()
  h.session.start('sdf:box')
  await h.session.submitInput('2,3,4')
  assert.deepEqual(h.events[0], { type: 'addPrimitive', kind: 'box', params: { size: [2, 3, 4] } })

  h.session.start('sdf:smoothUnion')
  await h.session.submitInput('') // a = sdf-1
  await h.session.submitInput('sdf-2') // b = sdf-2
  await h.session.submitInput('0.4') // k = 0.4
  assert.deepEqual(h.events[1], {
    type: 'addCombine',
    op: 'smoothUnion',
    a: 'sdf-1',
    b: 'sdf-2',
    extra: { k: 0.4 },
  })
})

test('sdf:rotate 欧拉角转弧度 & sdf:resolution 范围校验', async () => {
  const h = makeHarness()
  h.session.start('sdf:rotate')
  await h.session.submitInput('') // target = sdf-1
  await h.session.submitInput('0,0,90')
  assert.equal(h.events[0].type, 'applyTransform')
  assert.ok(Math.abs(h.events[0].params.euler[2] - Math.PI / 2) < 1e-12)

  h.session.start('sdf:resolution')
  const bad = await h.session.submitInput('16')
  assert.equal(bad.ok, false)
  await h.session.submitInput('128')
  assert.deepEqual(h.events[1], { type: 'setResolution', res: 128 })
})

test('Phase 2 surface-trim-curve：支持 inside/outside/flip 切换实时预览，flip 不被命令名误劫持', async () => {
  const previews = []
  let keepApplied = null
  const h = makeHarness({
    resolveTrimCurveTarget: () => ({
      ok: true,
      surfaceId: 'sf-1',
      surfaceLabel: 'sf-1（planar-surface）',
      cutterIds: ['cv-1'],
      cutterLabels: ['cv-1（nurbs-curve）'],
      cutterPolygons: [[[0, 0, 0], [1, 0, 0], [1, 1, 0]]],
    }),
    setSurfacePreview: (p) => previews.push(p),
    previewSurfacePrompt: async (kind, _meta, vals) => ({
      ok: true,
      kind,
      mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] },
      keep: vals.keep,
    }),
    applySurfaceTrimCurve: async ({ keep }) => {
      keepApplied = keep
      return { ok: true, id: 'sf-trim' }
    },
    isCommandToken: (text) => text === 'flip',
  })

  const started = h.session.start('surface-trim-curve')
  assert.equal(started.ok, true)
  assert.equal(started.awaitSelection, true)
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(previews.length >= 1, true)

  const toggled = await h.session.submitInput('flip')
  assert.equal(toggled.ok, true)
  assert.equal(h.session.isActive(), true)
  assert.equal(h.session.state().values.keep, 'outside')
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(previews.some((p) => p !== null), true)

  await h.session.submitInput('')
  assert.equal(keepApplied, 'outside')
  assert.equal(h.session.isActive(), false)
  assert.equal(previews.at(-1), null, '提交完成后清理视口预览')
})

test('Phase 2 surface-edge & surface-offset inputPreview：启动即预览、Esc 清理、键入实时刷新', async () => {
  const previews = []
  const previewArgs = []
  let edgeCommitted = 0
  const h = makeHarness({
    resolveEdgeSurfaceTarget: () => ({
      ok: true,
      curveIds: ['cv-a', 'cv-b'],
      labels: ['cv-a（nurbs-curve）', 'cv-b（nurbs-curve）'],
      spec: { kind: 'patch', boundaries: [[[0, 0, 0], [1, 0, 0]], [[0, 1, 0], [1, 1, 0]]] },
    }),
    applyEdgeSurface: async () => {
      edgeCommitted += 1
      return { ok: true, id: 'sf-edge' }
    },
    setSurfacePreview: (p) => previews.push(p),
    previewSurfacePrompt: async (kind, _meta, vals) => {
      previewArgs.push({ kind, vals })
      return {
        ok: true,
        kind,
        mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] },
      }
    },
  })

  h.session.start('surface-edge')
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(previewArgs.at(-1)?.kind, 'surface-edge')
  h.session.cancel()
  assert.equal(edgeCommitted, 0)
  assert.equal(previews.at(-1), null)

  h.session.start('surface-edge')
  await h.session.submitInput('')
  assert.equal(edgeCommitted, 1)

  h.session.start('surface-offset')
  assert.equal(h.session.inputPreview('2.5'), true)
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(previewArgs.at(-1)?.vals?.distance, 2.5)
  assert.equal(h.session.inputPreview('0'), false)
  h.session.cancel()
  assert.equal(previews.at(-1), null)
})

test('Phase 3 surface-sweep2 & surface-extend：双轨反转预览与 NURBS 边界选择+距离提交', async () => {
  const previews = []
  let sweep2Arg = null
  let extendArg = null
  const h = makeHarness({
    resolveSweep2Target: () => ({
      ok: true,
      railLabels: ['cv-r1', 'cv-r2'],
      sectionLabels: ['cv-sec'],
    }),
    applySurfaceSweep2: async ({ reverseRail2 }) => {
      sweep2Arg = reverseRail2
      return { ok: true, id: 'sf-sw2' }
    },
    resolveExtendSurfaceTarget: () => ({
      ok: true,
      object: { id: 'sf-nurbs', kind: 'nurbs-surface' },
      objectKind: 'nurbs-surface',
      surfaceLabel: 'sf-nurbs（nurbs-surface）',
    }),
    applySurfaceExtend: async ({ side, distance }) => {
      extendArg = { side, distance }
      return { ok: true, id: 'sf-nurbs' }
    },
    setSurfacePreview: (p) => previews.push(p),
    previewSurfacePrompt: async (kind, _meta, vals) => ({
      ok: true,
      kind,
      mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] },
      vals,
    }),
    isCommandToken: (text) => text === 'reverse-rail2' || text === 'v0',
  })

  h.session.start('surface-sweep2')
  const rev = await h.session.submitInput('reverse-rail2')
  assert.equal(rev.ok, true)
  assert.equal(h.session.state().values.reverseRail2, true)
  await h.session.submitInput('')
  assert.equal(sweep2Arg, true)
  assert.equal(previews.at(-1), null)

  h.session.start('surface-extend')
  const pickEdge = await h.session.submitInput('v0')
  assert.equal(pickEdge.ok, true)
  assert.equal(h.session.isActive(), true)
  assert.equal(h.session.state().values.side, 'v0')
  await h.session.submitInput('2.5')
  assert.deepEqual(extendArg, { side: 'v0', distance: 2.5 })
})
