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
