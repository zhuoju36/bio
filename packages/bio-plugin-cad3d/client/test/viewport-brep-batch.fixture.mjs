/**
 * M3 视口级验收（子进程）：真 three + geo-viewport 的 B-Rep bbox 占位合批。
 *
 * 覆盖：
 *  - 1200 个 bbox 占位 → 少量 LineSegments/拾取代理，draw calls 数量级下降；
 *  - 拾取语义不变（射线命中 bbox 内部 → 对象 id）；
 *  - 选择快路径只改顶点色（不重建分块）；
 *  - 网格到达后把该 id 从合批里摘掉（增量，只重建一个分块）；
 *  - 删除对象 → 记录数减少、只重建脏分块；
 *  - 小文档保持逐对象路径（阈值以下不合批），与 M1/M2 口径一致。
 */
import assert from 'node:assert/strict'
import { register } from 'node:module'

register(new URL('./three-loader.mjs', import.meta.url))

const THREE = await import('three')
const { createGeoViewportOverlay } = await import('../geo-viewport.js')
const { createStubDocument } = await import('./geo-browser-dom-stub.js')

const BREP_COUNT = 1200
const BATCH_THRESHOLD = 100

const MESH = {
  positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
  normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
  indices: [0, 1, 2],
  triangleCount: 1,
}

function brepObject(index) {
  const x = (index % 10) * 4
  const y = (Math.floor(index / 10) % 10) * 4
  const z = Math.floor(index / 100) * 4
  return {
    kind: 'brep',
    id: `bp-${index}`,
    layerId: 'ly-1',
    bounds: { min: [x, y, z], max: [x + 1, y + 1, z + 1] },
    brep: { faces: [], edges: [] },
  }
}

function makeDocument(count = BREP_COUNT) {
  const objects = []
  for (let index = 0; index < count; index += 1) objects.push(brepObject(index))
  return {
    format: 'bio-arch',
    version: 5,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: {
      point: 0,
      curve: 0,
      surface: 0,
      mesh: 0,
      annotation: 0,
      block: 0,
      layer: 1,
    },
    objects,
  }
}

function makeState(document, revision, selectedIds = []) {
  return {
    document,
    revision,
    history: { canUndo: false, canRedo: false, depth: 0 },
    selectedId: selectedIds[0] ?? null,
    selectedIds,
    selectedLayerId: null,
    controlPointSelection: null,
    controlPointSelectionSet: [],
    blockEdit: null,
    lastMutation: null,
    lastDelta: null,
  }
}

function makeOverlay(document, options = {}, selectedIds = []) {
  const listeners = new Set()
  let state = makeState(document, 1, selectedIds)
  const session = {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getState() {
      return state
    },
  }
  const documentStub = createStubDocument()
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x0b1015)
  const camera = new THREE.PerspectiveCamera(45, 1.5, 0.01, 20000)
  camera.position.set(18, -45, 70)
  camera.lookAt(18, 18, 18)
  camera.updateMatrixWorld(true)
  const element = {
    ownerDocument: documentStub,
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 1200, height: 800 }
    },
  }
  const controls = {
    target: new THREE.Vector3(18, 18, 18),
    addEventListener() {},
    removeEventListener() {},
  }
  const meshById = new Map()
  const overlay = createGeoViewportOverlay(
    session,
    { scene, camera, domElement: element, controls, requestRender() {} },
    {
      brepBatchThreshold: BATCH_THRESHOLD,
      brepMesh: (id) => meshById.get(id) ?? null,
      brepMeshTier: () => null,
      ...options,
    },
  )
  const emit = (nextState) => {
    state = nextState
    for (const listener of [...listeners]) listener(state)
  }
  return { overlay, emit, scene, camera, meshById, document }
}

const results = []
function note(label, detail) {
  results.push({ label, ...detail })
  console.error(`PASS ${label}`)
}

const baseDocument = makeDocument()

/* 1) 合批生效：1200 bbox → 少量绘制对象/拾取代理 ------------------------- */
const viewer = makeOverlay(baseDocument)
{
  const info = viewer.overlay.brepBatchInfo()
  assert.equal(info.active, true, `预期合批生效：${JSON.stringify(info)}`)
  assert.equal(info.records, BREP_COUNT)
  assert.equal(info.drawObjects, info.groups)
  assert.equal(info.pickProxies, info.groups)
  assert.ok(info.drawObjects <= 16, `1200 bbox 应压到少量 draw calls，实际 ${info.drawObjects}`)
  assert.ok(info.drawObjects < BREP_COUNT / 10, '至少一个数量级的 draw call 下降')
  const visual = viewer.overlay.objectVisual('bp-0')
  assert.equal(visual?.path, 'batch-brep')
  assert.equal(visual?.locked, false)
  assert.equal(viewer.overlay.brepVisualInfo('bp-0')?.batched, true)
  // 拾取代理不在场景里（没有 parent），只有绘制对象进 root。
  const batchObjects = viewer.overlay.brepBatchInfo().batchObjects
  assert.equal(batchObjects, info.drawObjects)
  note('合批生效', { info })
}

/* 2) 拾取语义：射线命中 bbox 内部仍返回对象 id -------------------------- */
{
  const screen = viewer.overlay.project('bp-0')
  assert.ok(screen !== null, 'bp-0 应能投影到屏幕')
  const hit = viewer.overlay.pickAt(screen.x, screen.y)
  assert.ok(hit !== null, '合批拾取代理必须能被 pickAt 命中')
  assert.equal(hit.kind, 'brep')
  assert.match(hit.id, /^bp-/)
  note('拾取语义', { id: hit.id })
}

/* 3) 选择快路径：只改顶点色，不重建分块 --------------------------------- */
{
  const before = viewer.overlay.brepBatchInfo()
  viewer.emit(makeState(baseDocument, 1, ['bp-5', 'bp-17']))
  const after = viewer.overlay.brepBatchInfo()
  assert.ok(after.selectionUpdates >= 2, `选择应有 ≥2 次颜色更新：${after.selectionUpdates}`)
  assert.equal(after.rebuildCount, before.rebuildCount, '选择不得重建分块几何')
  assert.equal(viewer.overlay.objectVisual('bp-5')?.selected, true)
  assert.equal(viewer.overlay.objectVisual('bp-17')?.selected, true)
  note('选择只改顶点色', {
    selectionUpdates: after.selectionUpdates,
    rebuildCount: after.rebuildCount,
  })
  // 还原选择，后续用例从空选择开始。
  viewer.emit(makeState(baseDocument, 1, []))
}

/* 4) 网格到达：该 id 从合批里摘掉，只重建一个分块 ----------------------- */
{
  const before = viewer.overlay.brepBatchInfo()
  viewer.meshById.set('bp-3', { ...MESH })
  const updated = viewer.overlay.updateBrepMesh('bp-3')
  assert.equal(updated, true)
  const after = viewer.overlay.brepBatchInfo()
  assert.equal(after.records, before.records - 1, '网格到达后不再用 bbox 占位')
  assert.equal(after.rebuildCount, before.rebuildCount + 1, '只重建所在分块')
  assert.equal(viewer.overlay.brepVisualInfo('bp-3')?.batched, false)
  assert.equal(viewer.overlay.brepMeshInfo('bp-3').cached, true)
  note('网格到达摘除占位', {
    records: after.records,
    rebuildCount: after.rebuildCount,
  })
}

/* 5) 删除对象：记录减少，只重建脏分块 ----------------------------------- */
{
  const before = viewer.overlay.brepBatchInfo()
  const nextDocument = {
    ...baseDocument,
    objects: baseDocument.objects.filter((object) => object.id !== 'bp-7'),
  }
  viewer.emit(makeState(nextDocument, 2, []))
  const after = viewer.overlay.brepBatchInfo()
  assert.equal(after.records, before.records - 1)
  assert.equal(viewer.overlay.brepVisualInfo('bp-7')?.batched, false)
  note('删除增量', { records: after.records })
}

/* 6) 小文档回退逐对象：阈值以下不合批（M1/M2 口径） --------------------- */
{
  const small = makeOverlay(makeDocument(3))
  const info = small.overlay.brepBatchInfo()
  assert.equal(info.active, false, '小文档不应合批')
  assert.equal(info.records, 0)
  const visual = small.overlay.brepVisualInfo('bp-0')
  assert.equal(visual?.batched, false)
  assert.ok(visual?.objects >= 2, `逐对象路径应有线框 + 拾取盒，实际 ${visual?.objects}`)
  assert.equal(small.overlay.objectVisual('bp-0')?.path, 'legacy')
  small.overlay.dispose()
  note('小文档逐对象回退', { objects: visual.objects })
}

viewer.overlay.dispose()
process.stdout.write(JSON.stringify({ ok: true, results }))
