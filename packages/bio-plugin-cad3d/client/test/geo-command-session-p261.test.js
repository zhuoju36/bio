/**
 * P261：多重曲面子对象接入命令选择（C3）的会话单测。
 *
 * 钉住：
 *  - `selection.subObjects.kinds` 接受 `poly-face`，提示行 chips 给出「面」；
 *  - required 命令进入时自动打开子对象模式并切到面档；
 *  - 面点选写回 poly-face 子选择、所属多重曲面同步进对象选择；
 *  - 命令允许网格面时点多重曲面面被拒绝（家族闸门），反之亦然；
 *  - 隐藏/锁定的多重曲面上的面逐项拒绝。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createGeoCommandSelection,
  normalizeSubObjectSpec,
  subObjectCounts,
  subObjectObjectReason,
  subObjectSpecReason,
} from '../geo-command-session.js'

function makeDocument(objects) {
  return {
    format: 'bio-arch',
    units: 'm',
    version: 4,
    layers: [
      { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 },
      { id: 'ly-lock', name: '锁定层', visible: true, locked: true, order: 1 },
    ],
    currentLayerId: 'ly-1',
    objects,
  }
}

function polySurface(id, layerId = 'ly-1', style) {
  return {
    kind: 'polysurface',
    id,
    layerId,
    sources: [],
    brep: { codec: 'occt-brep@1', dataBase64: 'AAAA' },
    topology: {
      solid: false,
      faces: [
        { area: 16, triangleCount: 2 },
        { area: 9, triangleCount: 2 },
      ],
      edges: [{ points: [[0, 0, 0], [4, 0, 0]], faceIndices: [0, 1] }],
    },
    mesh: { positionsBase64: '', indicesBase64: '', triangleCount: 4, vertexCount: 4 },
    area: 25,
    bounds: { min: [0, 0, 0], max: [4, 4, 0] },
    valid: true,
    ...(style === undefined ? {} : { style }),
  }
}

function mesh() {
  return { kind: 'mesh', id: 'ms-1', layerId: 'ly-1', positionsBase64: '', indicesBase64: '' }
}

function fixture() {
  return {
    state: {
      document: makeDocument([
        polySurface('sf-1'),
        polySurface('sf-hidden', 'ly-1', { visible: false }),
        polySurface('sf-locked', 'ly-lock'),
        mesh(),
      ]),
      loaded: true,
      busy: false,
      selectedId: null,
      selectedIds: [],
      history: { canUndo: false, canRedo: false, depth: 0 },
    },
  }
}

function harness() {
  const box = fixture()
  const calls = {
    subSelections: [],
    subModes: [],
    subObjectModes: [],
    selection: [],
    runs: 0,
  }
  box.subState = { mode: false, subMode: 'face', selections: [] }
  const controller = createGeoCommandSelection({
    getState: () => box.state,
    getSelectedIds: () => [...box.state.selectedIds],
    setSelection: (ids) => {
      calls.selection.push([...ids])
      box.state.selectedIds = [...ids]
    },
    getSubSelection: () => ({
      ...box.subState,
      selections: box.subState.selections.map((selection) => ({ ...selection })),
    }),
    setSubSelection: (selections) => {
      calls.subSelections.push(selections.map((selection) => ({ ...selection })))
      box.subState.selections = selections.map((selection) => ({ ...selection }))
    },
    setSubMode: (mode) => {
      calls.subModes.push(mode)
      box.subState.mode = true
      box.subState.subMode = mode
      box.subState.selections = []
    },
    setSubObjectMode: (on) => {
      calls.subObjectModes.push(on === true)
      box.subState.mode = on === true
      if (on !== true) box.subState.selections = []
    },
    setPrompt: () => {},
    clearPrompt: () => {},
    getViewport: () => ({ setHint: () => {} }),
    notify: () => {},
    refresh: () => {},
  })
  return { ...box, controller, calls }
}

const EXTRACT_SPEC = Object.freeze({
  label: '多重曲面面',
  min: 1,
  action: '提取面',
  subObjects: Object.freeze({
    kinds: ['poly-face'],
    min: 1,
    label: '多重曲面面',
    action: '提取面',
    required: true,
  }),
})

test('P261：normalizeSubObjectSpec 接受 poly-face / poly-edge，其它非法值丢弃', () => {
  const spec = normalizeSubObjectSpec({
    kinds: ['poly-face', 'bogus', 'mesh-face'],
    min: 1,
    required: true,
  })
  assert.deepEqual(spec.kinds, ['poly-face', 'mesh-face'])
  assert.equal(spec.required, true)
})

test('P261：required 面命令进入即打开子对象模式并切到「面」档', () => {
  const run = harness()
  const started = run.controller.start({
    commandId: 'cad3d.surface.extract-face',
    title: '提取面',
    spec: EXTRACT_SPEC,
    run: () => {
      run.calls.runs += 1
      return { ok: true }
    },
  })
  assert.equal(started.ok, true)
  assert.equal(started.awaitSelection, true)
  assert.deepEqual(run.calls.subObjectModes, [true])
  assert.deepEqual(run.calls.subModes, ['face'])
  // 提示行 chips 含「面」与完成/取消（提示行由 session 统一生成，这里查状态）。
  const state = run.controller.state()
  assert.equal(state.subKinds.includes('poly-face'), true)
  assert.equal(state.subLabel, '多重曲面面')
})

test('P261：点选多重曲面面 → 子选择 poly-face + 所属曲面进对象选择', () => {
  const run = harness()
  run.controller.start({
    commandId: 'cad3d.surface.extract-face',
    title: '提取面',
    spec: EXTRACT_SPEC,
    run: () => {
      run.calls.runs += 1
      return { ok: true }
    },
  })
  const picked = run.controller.handleSubPick({
    objectId: 'sf-1',
    kind: 'poly-face',
    faceIndex: 1,
  })
  assert.equal(picked.ok, true)
  assert.deepEqual(run.calls.subSelections.at(-1), [
    { objectId: 'sf-1', kind: 'poly-face', faceIndex: 1 },
  ])
  assert.deepEqual(run.state.selectedIds, ['sf-1'])
  assert.deepEqual(subObjectCounts(picked.subSelections), {
    vertex: 0,
    edge: 0,
    face: 1,
    total: 1,
  })
  // Enter 完成：写回子选择、执行一次动作。
  const completed = run.controller.complete()
  assert.equal(completed.ok, true)
  assert.equal(run.calls.runs, 1)
})

test('P261：命令家族闸门——网格命令拒绝多重曲面面，面命令拒绝网格面', () => {
  const state = fixture().state
  const meshSpec = {
    subObjects: { kinds: ['mesh-face'], min: 1, required: true, label: '网格面' },
  }
  // 网格命令 + 多重曲面面：档位闸门拒绝（提示里只接受“面”）。
  const faceOnMeshCommand = subObjectObjectReason(
    state,
    { objectId: 'sf-1', kind: 'poly-face', faceIndex: 0 },
    meshSpec,
  )
  assert.match(faceOnMeshCommand, /只接受面/)
  // 面命令 + 网格面：同样被档位闸门拒绝。
  const polySpec = EXTRACT_SPEC
  const meshOnPolyCommand = subObjectObjectReason(
    state,
    { objectId: 'ms-1', kind: 'mesh-face', faceIndex: 0, triangleIndex: 0 },
    polySpec,
  )
  assert.match(meshOnPolyCommand, /只接受面/)
  // 家族闸门本身：poly-face 子选择指向网格对象（数据损坏/跨命令串味）→ 明说不是多重曲面。
  assert.match(
    subObjectObjectReason(
      state,
      { objectId: 'ms-1', kind: 'poly-face', faceIndex: 0 },
      polySpec,
    ),
    /不是多重曲面/,
  )
  // 面号越界由属性层判，这里只保证 kind 允许时通过家族/可见闸门。
  assert.equal(
    subObjectObjectReason(
      state,
      { objectId: 'sf-1', kind: 'poly-face', faceIndex: 0 },
      polySpec,
    ),
    null,
  )
})

test('P261：隐藏/锁定的多重曲面上的面逐项拒绝；数量/档位原因可读', () => {
  const state = fixture().state
  assert.match(
    subObjectObjectReason(
      state,
      { objectId: 'sf-hidden', kind: 'poly-face', faceIndex: 0 },
      EXTRACT_SPEC,
    ),
    /已隐藏/,
  )
  assert.match(
    subObjectObjectReason(
      state,
      { objectId: 'sf-locked', kind: 'poly-face', faceIndex: 0 },
      EXTRACT_SPEC,
    ),
    /锁定图层/,
  )
  assert.match(
    subObjectSpecReason(
      state,
      [
        { objectId: 'sf-1', kind: 'poly-face', faceIndex: 0 },
        { objectId: 'sf-hidden', kind: 'poly-face', faceIndex: 0 },
      ],
      EXTRACT_SPEC,
    ),
    /已隐藏/,
  )
  // 没选：可操作原因 + 档位标签。
  assert.match(subObjectSpecReason(state, [], EXTRACT_SPEC), /请选择多重曲面面/)
})
