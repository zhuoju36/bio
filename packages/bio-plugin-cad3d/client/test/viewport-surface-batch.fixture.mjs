/**
 * P4 视口级验收（子进程）：真 three + geo-viewport 的曲面/网格合批。
 *
 * 覆盖：
 *  - 合批生效：180 个曲面/网格 → 极少 draw 对象；块图元/缺网格显式回退报告；
 *  - `sceneDigest().surfaces` 与未合批路径逐字段相等（同一套 entry 工厂）；
 *  - 选择快路径只改顶点色（objectVisual path = batch-surface，digest 与全量
 *    重建同选择态一致）；
 *  - P2/P3 增量：同拓扑原地、拓扑变化只重建分组、删除、隐藏都不整场景 rebuild；
 *  - surfaceSession 网格到达/更新走合批增量（不触发整层重建）；
 *  - LOD：相机拉远后 bbox 占位、draw 对象不增，拾取仍命中完整网格。
 */
import assert from 'node:assert/strict'
import { register } from 'node:module'

register(new URL('./three-loader.mjs', import.meta.url))

const THREE = await import('three')
const { createGeoViewportOverlay } = await import('../geo-viewport.js')
const { createStubDocument } = await import('./geo-browser-dom-stub.js')
const { buildDrawData, decodeMeshGeometry, encodeMeshGeometry } = await import('../geo-model.js')

const POLY_COUNT = 60
const MESH_COUNT = 60
const SURFACE_COUNT = 60
const CURVE_COUNT = 300
const SURFACE_BATCH_THRESHOLD = 64

function gridGeometry(cells, offset, size = 2) {
  const rows = cells + 1
  const positions = new Float32Array(rows * rows * 3)
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < rows; column += 1) {
      const index = row * rows + column
      positions[index * 3] = offset[0] + (column / cells) * size
      positions[index * 3 + 1] = offset[1] + (row / cells) * size
      positions[index * 3 + 2] = offset[2]
    }
  }
  const indices = new Uint32Array(cells * cells * 6)
  let cursor = 0
  for (let row = 0; row < cells; row += 1) {
    for (let column = 0; column < cells; column += 1) {
      const a = row * rows + column
      const b = a + 1
      const c = a + rows
      const d = c + 1
      indices[cursor] = a
      indices[cursor + 1] = b
      indices[cursor + 2] = d
      indices[cursor + 3] = a
      indices[cursor + 4] = d
      indices[cursor + 5] = c
      cursor += 6
    }
  }
  return { positions, indices }
}

function borderPoints(cells, offset, size = 2) {
  const points = []
  const at = (column, row) => [
    offset[0] + (column / cells) * size,
    offset[1] + (row / cells) * size,
    offset[2],
  ]
  for (let column = 0; column < cells; column += 1) points.push(at(column, 0))
  for (let row = 0; row < cells; row += 1) points.push(at(cells, row))
  for (let column = cells; column > 0; column -= 1) points.push(at(column, cells))
  for (let row = cells; row > 0; row -= 1) points.push(at(0, row))
  return points
}

function flattenBorder(points) {
  const flat = []
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index]
    const b = points[(index + 1) % points.length]
    flat.push(a[0], a[1], a[2], b[0], b[1], b[2])
  }
  return flat
}

function polyObject(id, offset) {
  const geometry = gridGeometry(6, offset)
  return {
    kind: 'polysurface',
    id,
    layerId: 'ly-1',
    mesh: encodeMeshGeometry(geometry.positions, geometry.indices),
    bounds: {
      min: [offset[0], offset[1], offset[2]],
      max: [offset[0] + 2, offset[1] + 2, offset[2]],
    },
    topology: {
      faces: [{ area: 4, triangleCount: geometry.indices.length / 3 }],
      edges: [{ points: borderPoints(6, offset), faceIndices: [0] }],
    },
    area: 4,
  }
}

function meshObject(id, offset, cells = 6) {
  const geometry = gridGeometry(cells, offset)
  return {
    kind: 'mesh',
    id,
    layerId: 'ly-1',
    // 网格对象把 base64 几何放在对象顶层（与 bio-geo 的 GeoMeshDef 一致）。
    ...encodeMeshGeometry(geometry.positions, geometry.indices),
    vertexCount: geometry.positions.length / 3,
    triangleCount: geometry.indices.length / 3,
    bounds: {
      min: [offset[0], offset[1], offset[2]],
      max: [offset[0] + 2, offset[1] + 2, offset[2]],
    },
  }
}

function surfaceMesh(id, offset, cells = 8) {
  const geometry = gridGeometry(cells, offset)
  return {
    id,
    mesh: {
      positions: geometry.positions,
      indices: geometry.indices,
      normals: new Float32Array(0),
      edges: [{ points: flattenBorder(borderPoints(cells, offset)) }],
    },
  }
}

function makeSurfaceSession() {
  const listeners = new Set()
  const meshes = new Map()
  return {
    meshes,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    get(objectId) {
      const record = meshes.get(objectId)
      if (record === undefined) return { objectId, mesh: null }
      return { objectId, mesh: record.mesh }
    },
    set(objectId, record) {
      if (record === null) meshes.delete(objectId)
      else meshes.set(objectId, record)
      for (const listener of [...listeners]) listener()
    },
    listenerCount() {
      return listeners.size
    },
  }
}

function makeDocument(surfaceSession) {
  const objects = []
  for (let index = 1; index <= CURVE_COUNT; index += 1) {
    const x = (index % 20) * 4
    const y = 120 + Math.floor(index / 20) * 4
    objects.push({
      kind: 'nurbs-curve',
      id: `cv-${index}`,
      layerId: 'ly-1',
      degree: 1,
      controlPoints: [[x, y, 0], [x + 2, y + 1, 0]],
      knots: [0, 1],
      multiplicities: [2, 2],
      periodic: false,
      primitive: { kind: 'line', start: [x, y, 0], end: [x + 2, y + 1, 0] },
    })
  }
  for (let index = 0; index < POLY_COUNT; index += 1) {
    objects.push(polyObject(`psf-${index + 1}`, [(index % 10) * 4, Math.floor(index / 10) * 4, 0]))
  }
  for (let index = 0; index < MESH_COUNT; index += 1) {
    objects.push(
      meshObject(`ms-${index + 1}`, [(index % 10) * 4, 40 + Math.floor(index / 10) * 4, 0]),
    )
  }
  for (let index = 0; index < SURFACE_COUNT; index += 1) {
    const id = `sf-${index + 1}`
    const offset = [(index % 10) * 4, 80 + Math.floor(index / 10) * 4, 2]
    objects.push({
      kind: 'extrude-surface',
      id,
      layerId: 'ly-1',
      profile: 'cv-1',
      vector: [0, 0, 1],
      options: {},
    })
    surfaceSession.meshes.set(id, surfaceMesh(id, offset))
  }
  // 内核网格还没就绪的曲面：必须显式回退（不画），并报告 mesh-pending。
  objects.push({
    kind: 'extrude-surface',
    id: 'sf-pending',
    layerId: 'ly-1',
    profile: 'cv-2',
    vector: [0, 0, 1],
    options: {},
  })
  // 块实例里的网格图元永远走逐对象路径：显式报告 block-primitive。
  const blockMesh = meshObject('blk-mesh-1', [0, -10, 0], 2)
  objects.push({
    kind: 'block-definition',
    id: 'blk-1',
    layerId: 'ly-1',
    name: '块',
    objects: [blockMesh],
  })
  objects.push({
    kind: 'block-instance',
    id: 'bin-1',
    layerId: 'ly-1',
    definitionId: 'blk-1',
    insert: [0, -10, 0],
    rotation: 0,
    scale: [1, 1, 1],
  })
  return {
    format: 'bio-arch',
    version: 5,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: {
      point: 0,
      curve: CURVE_COUNT,
      surface: SURFACE_COUNT + 1,
      mesh: MESH_COUNT,
      annotation: 0,
      block: 2,
      layer: 1,
    },
    objects,
  }
}

function makeState(document, revision, lastDelta = null, selectedIds = []) {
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
    lastDelta,
  }
}

function makeOverlay(document, options = {}, selectedIds = []) {
  const listeners = new Set()
  let state = makeState(document, 1, null, selectedIds)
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
  camera.position.set(20, 50, 60)
  camera.lookAt(20, 50, 0)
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
    target: new THREE.Vector3(20, 50, 0),
    addEventListener() {},
    removeEventListener() {},
  }
  const overlay = createGeoViewportOverlay(
    session,
    { scene, camera, domElement: element, controls, requestRender() {} },
    {
      surfaceBatchThreshold: SURFACE_BATCH_THRESHOLD,
      ...options,
    },
  )
  const emit = (nextState) => {
    state = nextState
    for (const listener of [...listeners]) listener(state)
  }
  return { overlay, emit, scene, camera }
}

const results = []
function note(label, detail) {
  results.push({ label, ...detail })
  console.error(`PASS ${label}`)
}

function assertDigestsMatch(incremental, full, label) {
  assert.deepEqual(
    incremental.sceneDigest(),
    full.sceneDigest(),
    `${label}：增量渲染结果必须与全量重建逐字段一致`,
  )
}

const surfaceSession = makeSurfaceSession()
const baseDocument = makeDocument(surfaceSession)

/* 1) 合批生效 + 显式回退报告 --------------------------------------------- */
const batched = makeOverlay(baseDocument, { surfaceSession })
{
  const info = batched.overlay.surfaceBatchInfo()
  assert.equal(info.active, true, `预期合批生效：${JSON.stringify(info)}`)
  assert.equal(info.records, POLY_COUNT + MESH_COUNT + SURFACE_COUNT, '全部可合批对象都有记录')
  assert.equal(info.pickProxies, info.records, '每个对象一个拾取代理')
  assert.ok(info.drawObjects <= 8, `180 个对象应只画少量分块，实际 ${info.drawObjects}`)
  assert.ok(info.meshObjects <= 4, `分块数应 ≤4，实际 ${info.meshObjects}`)
  const fallbacks = info.fallbacks
  assert.ok(
    fallbacks.some((fallback) => fallback.id === 'sf-pending' && fallback.reason === 'mesh-pending'),
    `缺网格曲面必须显式回退：${JSON.stringify(fallbacks)}`,
  )
  assert.ok(
    fallbacks.some(
      (fallback) => fallback.kind === 'block-instance' && fallback.reason === 'block-primitive',
    ),
    `块内网格必须显式回退：${JSON.stringify(fallbacks)}`,
  )
  const visual = batched.overlay.objectVisual('psf-1')
  assert.equal(visual?.path, 'batch-surface')
  assert.equal(visual?.lod, 'full')
  assert.ok(batched.overlay.sceneDigest().surfaces.count === info.records)
  note('合批生效 + 回退报告', { info })
}

/* 2) sceneDigest.surfaces 与未合批路径等价 ------------------------------- */
{
  const plain = makeOverlay(baseDocument, { surfaceSession, surfaceBatch: false })
  const plainInfo = plain.overlay.surfaceBatchInfo()
  assert.equal(plainInfo.active, false, '关闭合批时必须报告未启用')
  assert.deepEqual(
    batched.overlay.sceneDigest().surfaces,
    plain.overlay.sceneDigest().surfaces,
    '合批与逐对象路径的曲面摘要必须逐字段一致',
  )
  plain.overlay.dispose()
  note('合批 vs 逐对象 sceneDigest 等价', {
    surfaces: batched.overlay.sceneDigest().surfaces,
  })
}

/* 3) 选择快路径：只改顶点色，不重建 -------------------------------------- */
{
  const before = batched.overlay.sceneDigest()
  const infoBefore = batched.overlay.surfaceBatchInfo()
  batched.emit(makeState(baseDocument, 1, null, ['psf-1', 'ms-2', 'sf-3']))
  const after = batched.overlay.sceneDigest()
  const infoAfter = batched.overlay.surfaceBatchInfo()
  assert.equal(after.surfaces.count, before.surfaces.count)
  assert.notDeepEqual(after.surfaces.hash, before.surfaces.hash, '选择必须改变摘要')
  assert.equal(infoAfter.incrementalUpdates, infoBefore.incrementalUpdates, '选择不走增量 rebuild')
  assert.ok(infoAfter.selectionUpdates >= 3, `选择更新应覆盖 3 个合批对象：${infoAfter.selectionUpdates}`)
  for (const id of ['psf-1', 'ms-2', 'sf-3']) {
    const visual = batched.overlay.objectVisual(id)
    assert.equal(visual?.path, 'batch-surface')
    assert.equal(visual?.selected, true, `${id} 选择态必须落到合批记录`)
  }
  const full = makeOverlay(baseDocument, { surfaceSession }, ['psf-1', 'ms-2', 'sf-3'])
  assert.deepEqual(
    after,
    full.overlay.sceneDigest(),
    '选择快路径必须与同选择态全量重建逐字段一致',
  )
  full.overlay.dispose()
  // 还原选择，后续用例从空选择开始
  batched.emit(makeState(baseDocument, 1, null, []))
  note('选择快路径只改色', {
    selectionUpdates: infoAfter.selectionUpdates,
    digest: after.surfaces,
  })
}

/* 4) P2 增量：同拓扑原地更新 --------------------------------------------- */
function shiftedPoly(object, dx) {
  const geometry = decodeMeshGeometry(object.mesh)
  const positions = Float32Array.from(geometry.positions)
  for (let index = 0; index < positions.length; index += 3) positions[index] += dx
  const next = {
    ...object,
    mesh: encodeMeshGeometry(positions, geometry.indices),
  }
  next.bounds = {
    min: [object.bounds.min[0] + dx, object.bounds.min[1], object.bounds.min[2]],
    max: [object.bounds.max[0] + dx, object.bounds.max[1], object.bounds.max[2]],
  }
  return next
}
{
  const incremental = makeOverlay(baseDocument, { surfaceSession })
  const fullRebuildsBefore = incremental.overlay.batchInfo().fullRebuildCount
  const nextObjects = baseDocument.objects.map((object) =>
    object.id === 'psf-1' ? shiftedPoly(object, 0.5) : object,
  )
  const nextDocument = { ...baseDocument, objects: nextObjects }
  incremental.emit(
    makeState(nextDocument, 2, {
      revision: 2,
      changedIds: ['psf-1'],
      deletedIds: [],
      addedIds: [],
      structural: false,
    }),
  )
  const delta = incremental.overlay.sceneDeltaInfo()
  assert.equal(delta.applied, true, `同拓扑曲面更新应走增量：${JSON.stringify(delta)}`)
  assert.equal(delta.surfaces, 1)
  assert.equal(delta.surfaceGroups, 0, '同拓扑更新不得重建分组')
  assert.equal(
    incremental.overlay.batchInfo().fullRebuildCount,
    fullRebuildsBefore + 0,
    '增量不得触发全量重建',
  )
  const full = makeOverlay(nextDocument, { surfaceSession })
  assertDigestsMatch(incremental.overlay, full.overlay, '曲面同拓扑增量')
  incremental.overlay.dispose()
  full.overlay.dispose()
  note('曲面同拓扑增量', { delta })
}

/* 5) P2 增量：网格拓扑变化只重建分组 ------------------------------------- */
{
  const incremental = makeOverlay(baseDocument, { surfaceSession })
  const fullRebuildsBefore = incremental.overlay.batchInfo().fullRebuildCount
  const nextObjects = baseDocument.objects.map((object) => {
    if (object.id !== 'ms-1') return object
    const geometry = gridGeometry(9, [0, 40, 0])
    return {
      ...object,
      // 网格对象的 base64 几何在对象顶层（重编码后覆盖旧字段）。
      ...encodeMeshGeometry(geometry.positions, geometry.indices),
    }
  })
  const nextDocument = { ...baseDocument, objects: nextObjects }
  incremental.emit(
    makeState(nextDocument, 2, {
      revision: 2,
      changedIds: ['ms-1'],
      deletedIds: [],
      addedIds: [],
      structural: false,
    }),
  )
  const delta = incremental.overlay.sceneDeltaInfo()
  assert.equal(delta.applied, true, `网格拓扑变化也应走增量：${JSON.stringify(delta)}`)
  assert.ok(delta.surfaceGroups >= 1, '顶点数变化必须重建该分组')
  assert.equal(
    incremental.overlay.batchInfo().fullRebuildCount,
    fullRebuildsBefore,
    '拓扑变化只重建分组，不整场景 rebuild',
  )
  const full = makeOverlay(nextDocument, { surfaceSession })
  assertDigestsMatch(incremental.overlay, full.overlay, '网格拓扑变化增量')
  incremental.overlay.dispose()
  full.overlay.dispose()
  note('网格拓扑变化只重建分组', { delta })
}

/* 6) P2 增量：删除合批曲面 ----------------------------------------------- */
{
  const incremental = makeOverlay(baseDocument, { surfaceSession })
  const nextDocument = {
    ...baseDocument,
    objects: baseDocument.objects.filter((object) => object.id !== 'psf-2'),
  }
  incremental.emit(
    makeState(nextDocument, 2, {
      revision: 2,
      changedIds: [],
      deletedIds: ['psf-2'],
      addedIds: [],
      structural: false,
    }),
  )
  const delta = incremental.overlay.sceneDeltaInfo()
  assert.equal(delta.applied, true, `删除合批曲面应走增量：${JSON.stringify(delta)}`)
  assert.equal(delta.surfaces, 1)
  assert.equal(incremental.overlay.objectVisual('psf-2')?.removed, true)
  const full = makeOverlay(nextDocument, { surfaceSession })
  assertDigestsMatch(incremental.overlay, full.overlay, '删除合批曲面')
  incremental.overlay.dispose()
  full.overlay.dispose()
  note('删除合批曲面', { delta })
}

/* 7) P2 增量：隐藏合批曲面 ----------------------------------------------- */
{
  const incremental = makeOverlay(baseDocument, { surfaceSession })
  const nextObjects = baseDocument.objects.map((object) =>
    object.id === 'psf-3' ? { ...object, style: { ...object.style, visible: false } } : object,
  )
  const nextDocument = { ...baseDocument, objects: nextObjects }
  incremental.emit(
    makeState(nextDocument, 2, {
      revision: 2,
      changedIds: ['psf-3'],
      deletedIds: [],
      addedIds: [],
      structural: false,
    }),
  )
  const delta = incremental.overlay.sceneDeltaInfo()
  assert.equal(delta.applied, true, `隐藏合批曲面应走增量：${JSON.stringify(delta)}`)
  assert.equal(delta.surfaces, 1)
  assert.equal(incremental.overlay.objectVisual('psf-3')?.removed, true)
  const full = makeOverlay(nextDocument, { surfaceSession })
  assertDigestsMatch(incremental.overlay, full.overlay, '隐藏合批曲面')
  incremental.overlay.dispose()
  full.overlay.dispose()
  note('隐藏合批曲面', { delta })
}

/* 8) surfaceSession 网格到达/更新 → 合批增量 ----------------------------- */
{
  const session = makeSurfaceSession()
  const document = makeDocument(session)
  const incremental = makeOverlay(document, { surfaceSession: session })
  const fullRebuildsBefore = incremental.overlay.batchInfo().fullRebuildCount
  const deltaBefore = incremental.overlay.sceneDeltaInfo()
  const recordsBefore = incremental.overlay.surfaceBatchInfo().records
  // 内核重新 tessellate 了一个生成曲面（同拓扑位置变化）。
  session.set('sf-1', surfaceMesh('sf-1', [0, 80, 2], 10))
  const infoAfter = incremental.overlay.surfaceBatchInfo()
  assert.equal(
    incremental.overlay.batchInfo().fullRebuildCount,
    fullRebuildsBefore,
    '内核网格更新不得触发整场景 rebuild',
  )
  assert.ok(infoAfter.incrementalUpdates >= 1, '网格更新应走合批增量')
  assert.equal(infoAfter.records, recordsBefore)
  assert.equal(incremental.overlay.sceneDeltaInfo().applied, deltaBefore.applied, '网格更新不是文档 delta')
  // 缺网格的曲面网格到达：从回退报告里消失并加入合批。
  session.set('sf-pending', surfaceMesh('sf-pending', [4, 104, 2], 6))
  const infoPending = incremental.overlay.surfaceBatchInfo()
  assert.equal(infoPending.records, recordsBefore + 1, '待网格曲面到达后进入合批')
  assert.equal(
    infoPending.fallbacks.some((fallback) => fallback.id === 'sf-pending'),
    false,
    '网格就绪后不再报告 mesh-pending',
  )
  // 网格定义变化先置 null（内核重建中）：合批记录必须撤掉，不能画旧几何。
  session.set('sf-2', null)
  const infoReset = incremental.overlay.surfaceBatchInfo()
  assert.equal(infoReset.records, infoAfter.records, '网格清空后该对象不再计入渲染记录')
  assert.equal(incremental.overlay.objectVisual('sf-2')?.removed, true)
  const full = makeOverlay(document, { surfaceSession: session })
  assertDigestsMatch(incremental.overlay, full.overlay, 'surfaceSession 增量')
  incremental.overlay.dispose()
  full.overlay.dispose()
  note('surfaceSession 网格增量', {
    fullRebuildsBefore,
    incrementalUpdates: infoPending.incrementalUpdates,
  })
}

/* 9) LOD：相机拉远 bbox 占位，拾取语义不变 ------------------------------- */
{
  const overlay = batched.overlay
  const lodBefore = overlay.surfaceBatchInfo()
  const digestBeforeLod = overlay.sceneDigest()
  assert.equal(lodBefore.lodProxy, 0, '近处应全部完整网格')
  batched.camera.position.set(20, 50, 4000)
  batched.camera.lookAt(20, 50, 0)
  batched.camera.updateMatrixWorld(true)
  const changed = overlay.refreshSurfaceLod()
  assert.ok(changed > 0, '相机拉远后应切换 LOD')
  const infoFar = overlay.surfaceBatchInfo()
  assert.equal(infoFar.lodProxy, infoFar.records, '远处全部降为 bbox 占位')
  assert.equal(infoFar.lodFull, 0)
  assert.ok(infoFar.drawObjects <= 4, `LOD 后 draw 对象不增：${infoFar.drawObjects}`)
  assert.equal(infoFar.edgeObjects, 0, 'bbox 占位不画边界线')
  // LOD 只改渲染分块：摘要按源几何算，切换前后必须逐字段一致。
  assert.deepEqual(
    overlay.sceneDigest().surfaces,
    digestBeforeLod.surfaces,
    'LOD 切换不得改变曲面渲染摘要',
  )
  // 拾取语义不变：同一屏幕点仍命中同一个完整网格对象。
  const screen = overlay.project('psf-1')
  assert.ok(screen !== null, '对象中心应可投影')
  const hit = overlay.pickAt(screen.x, screen.y)
  assert.ok(hit !== null, 'bbox 渲染时仍能拾取')
  assert.equal(hit.id, 'psf-1', `拾取必须命中完整网格对象：${JSON.stringify(hit)}`)
  assert.equal(hit.kind, 'polysurface')
  // 拉回近处：恢复完整网格 + 边界线。
  batched.camera.position.set(20, 50, 60)
  batched.camera.lookAt(20, 50, 0)
  batched.camera.updateMatrixWorld(true)
  overlay.refreshSurfaceLod()
  const infoNear = overlay.surfaceBatchInfo()
  assert.equal(infoNear.lodProxy, 0)
  assert.equal(infoNear.lodFull, infoNear.records)
  assert.ok(infoNear.edgeObjects > 0, '完整网格恢复后边界线恢复')
  note('LOD bbox + 拾取语义', { lodFar: infoFar, lodNear: infoNear, hit })
}

console.log(JSON.stringify({ ok: true, results }, null, 2))
