/**
 * P2 场景增量一致性验收（子进程，加载真 three 与 geo-viewport）。
 *
 * 每个用例：一份 overlay 按 `lastDelta` 增量更新，另一份 overlay 用最终文档
 * 全量重建；两份 `sceneDigest()` 必须逐项相等（曲线/点/逐对象/渲染摘要）。
 * 由于按 id 异或，与分块/记录顺序无关，比较的是“同一个对象画出来的顶点与
 * 材质”，正好覆盖“增量不能静默画错”的验收点。
 */
import assert from 'node:assert/strict'
import { register } from 'node:module'

register(new URL('./three-loader.mjs', import.meta.url))

const THREE = await import('three')
const { createGeoViewportOverlay } = await import('../geo-viewport.js')
const { createStubDocument } = await import('./geo-browser-dom-stub.js')

const BATCH = 600

function makeDocument() {
  const layers = [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }]
  const objects = []
  for (let index = 1; index <= BATCH; index += 1) {
    const x = index * 0.5
    objects.push({
      kind: 'nurbs-curve',
      id: `cv-${index}`,
      layerId: 'ly-1',
      degree: 1,
      controlPoints: [[x, 0, 0], [x, 1, 0]],
      knots: [0, 1],
      multiplicities: [2, 2],
      periodic: false,
      primitive: { kind: 'line', start: [x, 0, 0], end: [x, 1, 0] },
    })
  }
  for (let index = 1; index <= 8; index += 1) {
    objects.push({
      kind: 'point',
      id: `pt-${index}`,
      layerId: 'ly-1',
      point: [index, 2, 0],
      style: { name: `控制点 ${index}` },
    })
  }
  return {
    format: 'bio-arch',
    version: 5,
    units: 'm',
    tolerance: 1e-6,
    layers,
    currentLayerId: 'ly-1',
    counters: { point: 8, curve: BATCH, surface: 0, mesh: 0, annotation: 0, block: 0, layer: 1 },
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

function makeOverlay(document, revision = 0, options = {}) {
  const listeners = []
  let state = makeState(document, revision)
  const session = {
    subscribe(fn) {
      listeners.push(fn)
      return () => {
        const index = listeners.indexOf(fn)
        if (index >= 0) listeners.splice(index, 1)
      }
    },
    getState() {
      return state
    },
  }
  const documentStub = createStubDocument()
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(45, 1.5, 0.01, 10000)
  camera.position.set(150, 80, 220)
  camera.lookAt(150, 0, 0)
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
  const overlay = createGeoViewportOverlay(
    session,
    { scene, camera, domElement: element, requestRender() {} },
    options,
  )
  const emit = (nextState) => {
    state = nextState
    for (const listener of [...listeners]) listener(state)
  }
  return { overlay, emit }
}

function assertDigestsMatch(incremental, full, label) {
  const a = incremental.sceneDigest()
  const b = full.sceneDigest()
  assert.deepEqual(a, b, `${label}：增量渲染结果必须与全量重建逐字段一致`)
  assert.ok(a.curves.count > 0, `${label}：应有合批曲线`)
}

const results = []
function caseRun(label, mutate, options = {}) {
  const base = makeDocument()
  const incremental = makeOverlay(base, 1, options)
  const next = mutate(base)
  incremental.emit(makeState(next.document, 2, next.delta))
  const full = makeOverlay(next.document, 2, options)
  assertDigestsMatch(incremental.overlay, full.overlay, label)
  results.push({ label, delta: incremental.overlay.sceneDeltaInfo() })
  incremental.overlay.dispose()
  full.overlay.dispose()
}

// 1) 改曲线：可见曲线原地重写顶点
caseRun('更新曲线', (base) => {
  const document = {
    ...base,
    objects: base.objects.map((object) =>
      object.id === 'cv-10'
        ? {
            ...object,
            controlPoints: [[5.25, 0, 0], [5, 1, 0]],
            primitive: { kind: 'line', start: [5.25, 0, 0], end: [5, 1, 0] },
          }
        : object,
    ),
  }
  return {
    document,
    delta: { revision: 2, changedIds: ['cv-10'], deletedIds: [], addedIds: [], structural: false },
  }
})

// 2) 改点：点数不到合批阈值 → 逐对象替换（点材质/位置也必须在摘要里对上）
caseRun('更新点', (base) => {
  const document = {
    ...base,
    objects: base.objects.map((object) =>
      object.id === 'pt-3' ? { ...object, point: [3, 4.5, 0] } : object,
    ),
  }
  return {
    document,
    delta: { revision: 2, changedIds: ['pt-3'], deletedIds: [], addedIds: [], structural: false },
  }
})

// 3) 删除曲线：合批记录置 removed，摘要计数与全量一致
caseRun('删除曲线', (base) => {
  const document = { ...base, objects: base.objects.filter((object) => object.id !== 'cv-20') }
  return {
    document,
    delta: { revision: 2, changedIds: [], deletedIds: ['cv-20'], addedIds: [], structural: false },
  }
})

// 4) 新增曲线：显式回退全量重建（合批顶点数组定长），结果仍要一致
caseRun('新增曲线回退', (base) => {
  const added = {
    kind: 'nurbs-curve',
    id: `cv-${BATCH + 1}`,
    layerId: 'ly-1',
    degree: 1,
    controlPoints: [[999, 0, 0], [999, 1, 0]],
    knots: [0, 1],
    multiplicities: [2, 2],
    periodic: false,
    primitive: { kind: 'line', start: [999, 0, 0], end: [999, 1, 0] },
  }
  const document = { ...base, objects: [...base.objects, added] }
  return {
    document,
    delta: {
      revision: 2,
      changedIds: [added.id],
      deletedIds: [],
      addedIds: [added.id],
      structural: false,
    },
  }
})

// 5) 结构变化（图层改名）：session 已标 structural → 全量重建，结果一致
caseRun('图层结构变化回退', (base) => {
  const document = {
    ...base,
    layers: base.layers.map((layer) => ({ ...layer, name: '重命名图层' })),
  }
  return {
    document,
    delta: {
      revision: 2,
      changedIds: [],
      deletedIds: [],
      addedIds: [],
      structural: true,
      structuralReason: 'layers',
    },
  }
})

// 6) 选择变化但文档引用相同：只走选择快路径，不重复应用旧 delta
{
  const base = makeDocument()
  const { overlay, emit } = makeOverlay(base, 1)
  const before = overlay.sceneDigest()
  emit(makeState(base, 1, null, ['cv-10', 'pt-1']))
  const after = overlay.sceneDigest()
  // 选择会改顶点颜色（这是快路径的本职），但对象/顶点数不能变。
  assert.equal(after.curves.count, before.curves.count)
  assert.equal(after.points.count, before.points.count)
  assert.equal(overlay.objectVisual('cv-10')?.selected, true, '选择快路径必须改到合批记录')
  assert.equal(overlay.sceneDeltaInfo().applied, false, '没有新 delta 不应标记增量')
  results.push({ label: '选择快路径', applied: overlay.sceneDeltaInfo().applied })
  overlay.dispose()
}


// 7) 曲面（生成曲面）：只 dispose/重建变化 id 的 three 对象；网格来自内核会话
{
  const mesh = {
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    indices: [0, 1, 2],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    edges: [{ points: [0, 0, 0, 1, 0, 0] }],
  }
  const surfaceSession = {
    subscribe() {
      return () => {}
    },
    get() {
      return { mesh }
    },
  }
  const base = makeDocument()
  base.objects.push({
    kind: 'extrude-surface',
    id: 'sf-1',
    layerId: 'ly-1',
    profile: 'cv-1',
    vector: [0, 0, 1],
    options: {},
  })
  const { overlay: incremental, emit } = makeOverlay(base, 1, { surfaceSession })
  const document = {
    ...base,
    objects: base.objects.map((object) =>
      object.id === 'sf-1' ? { ...object, vector: [0, 0, 2] } : object,
    ),
  }
  emit(
    makeState(document, 2, {
      revision: 2,
      changedIds: ['sf-1'],
      deletedIds: [],
      addedIds: [],
      structural: false,
    }),
  )
  const full = makeOverlay(document, 2, { surfaceSession })
  assertDigestsMatch(incremental, full.overlay, '更新曲面')
  assert.equal(incremental.sceneDeltaInfo().applied, true, '曲面更新应走按 id 重建')
  results.push({ label: '更新曲面', delta: incremental.sceneDeltaInfo() })
  incremental.dispose()
  full.overlay.dispose()
}


// 8) 批量更新：一次 delta 改多条曲线，仍应逐条原地更新
caseRun('批量更新曲线', (base) => {
  const changed = new Set(['cv-1', 'cv-2', 'cv-3'])
  const document = {
    ...base,
    objects: base.objects.map((object) =>
      changed.has(object.id)
        ? {
            ...object,
            primitive: { kind: 'line', start: [object.primitive.start[0] + 0.25, 0, 0], end: object.primitive.end },
          }
        : object,
    ),
  }
  return {
    document,
    delta: {
      revision: 2,
      changedIds: [...changed],
      deletedIds: [],
      addedIds: [],
      structural: false,
    },
  }
})

// 9) 删除后撤销：撤销会把对象重新插回（addedIds）→ 必须显式回退全量重建
{
  const base = makeDocument()
  const { overlay: incremental, emit } = makeOverlay(base, 1)
  const deletedDocument = {
    ...base,
    objects: base.objects.filter((object) => object.id !== 'cv-30'),
  }
  emit(
    makeState(deletedDocument, 2, {
      revision: 2,
      changedIds: [],
      deletedIds: ['cv-30'],
      addedIds: [],
      structural: false,
    }),
  )
  assert.equal(incremental.sceneDeltaInfo().applied, true, '删除应走增量')
  // undo：新文档重新包含 cv-30，changed 里带该对象（index 回到原位置）。
  const index = base.objects.findIndex((object) => object.id === 'cv-30')
  emit(
    makeState(base, 3, {
      revision: 3,
      changedIds: ['cv-30'],
      deletedIds: [],
      addedIds: ['cv-30'],
      structural: false,
    }),
  )
  const full = makeOverlay(base, 3)
  assertDigestsMatch(incremental, full.overlay, '撤销删除回退')
  assert.equal(incremental.sceneDeltaInfo().applied, false)
  assert.equal(incremental.sceneDeltaInfo().reason, 'added-objects')
  results.push({ label: '撤销删除回退', delta: incremental.sceneDeltaInfo() })
  incremental.dispose()
  full.overlay.dispose()
  void index
}

console.log(JSON.stringify({ ok: true, results }, null, 2))
