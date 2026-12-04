/**
 * 客户端测试夹具：一棵与 M0 fixture 同形的空间树 + 假 `/api/ifc` 客户端。
 *
 * 不读真实 IFC 文件：纯逻辑与面板测试要的是"树/几何/属性"的稳定形状，
 * 真实解析链路由 `bio-plugin-ifc` 的测试覆盖。这里额外造第二个楼层与
 * 第二个构件，才能测楼层过滤/隔离。
 */

export const WALL_GUID = '7YvctVUKr0kugbFTf53O9L'
export const LEVEL1_ID = '22'
export const LEVEL2_ID = '23'
export const WALL_ID = '40'
export const COLUMN_ID = '41'

export function sampleTree() {
  return {
    id: '16',
    kind: 'project',
    name: 'Minimal IFC4',
    type: 'IFCPROJECT',
    children: [
      {
        id: '18',
        kind: 'site',
        name: 'Site',
        type: 'IFCSITE',
        children: [
          {
            id: '20',
            kind: 'building',
            name: 'Building',
            type: 'IFCBUILDING',
            children: [
              {
                id: LEVEL1_ID,
                kind: 'storey',
                name: 'Level 1',
                type: 'IFCBUILDINGSTOREY',
                guid: '3YvctVUKr0kugbFTf53O9L',
                children: [
                  {
                    id: WALL_ID,
                    kind: 'element',
                    type: 'IFCWALL',
                    name: 'Wall 01',
                    guid: WALL_GUID,
                    children: [],
                  },
                ],
              },
              {
                id: LEVEL2_ID,
                kind: 'storey',
                name: 'Level 2',
                type: 'IFCBUILDINGSTOREY',
                guid: '4YvctVUKr0kugbFTf53O9L',
                children: [
                  {
                    id: COLUMN_ID,
                    kind: 'element',
                    type: 'IFCCOLUMN',
                    name: 'Column 01',
                    guid: '8YvctVUKr0kugbFTf53O9M',
                    children: [],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

export function sampleSummary() {
  return {
    schema: 'IFC4',
    projectName: 'Minimal IFC4',
    units: { length: 'm' },
    sourceLengthUnit: 'mm',
    storeys: [
      { id: LEVEL1_ID, name: 'Level 1', guid: '3YvctVUKr0kugbFTf53O9L' },
      { id: LEVEL2_ID, name: 'Level 2', guid: '4YvctVUKr0kugbFTf53O9L' },
    ],
    elementCount: 2,
  }
}

export function sampleProperties(id) {
  if (id === WALL_ID) {
    return [
      {
        name: 'Pset_WallCommon',
        properties: [
          { name: 'IsExternal', value: 'true' },
          { name: 'Reference', value: 'Wall-01' },
        ],
      },
    ]
  }
  return []
}

/** 一个 chunk 的最小三角形（3 顶点 / 1 三角形）。 */
export function sampleChunk(elementId) {
  return {
    elementId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: null,
  }
}

/**
 * 假客户端。`overrides` 可替换任一方法；`calls` 记录调用，便于断言分页/
 * 关闭确实发生了。
 */
export function createFakeClient(overrides = {}) {
  const calls = { openPath: [], openBase64: [], geometry: [], properties: [], close: 0 }
  const chunks = [sampleChunk(WALL_ID), sampleChunk(COLUMN_ID)]

  const client = {
    calls,
    async openPath(path) {
      calls.openPath.push(path)
      return {
        sessionId: 'ifc-test-session',
        summary: sampleSummary(),
        diagnostics: [],
        elapsedMs: 3.5,
        source: { kind: 'path', path, name: 'minimal-IFC4.ifc', bytes: 2048 },
      }
    },
    async openBase64(base64, name) {
      calls.openBase64.push({ base64, name })
      return {
        sessionId: 'ifc-test-session-bytes',
        summary: sampleSummary(),
        diagnostics: [],
        elapsedMs: 4.5,
        source: { kind: 'bytes', name, bytes: 2048 },
      }
    },
    async tree() {
      return { tree: sampleTree() }
    },
    async elements(offset = 0, limit = 200) {
      const all = [
        { id: WALL_ID, type: 'IFCWALL', name: 'Wall 01', guid: WALL_GUID, storeyId: LEVEL1_ID },
        { id: COLUMN_ID, type: 'IFCCOLUMN', name: 'Column 01', storeyId: LEVEL2_ID },
      ]
      return { total: all.length, offset, limit, elements: all.slice(offset, offset + limit) }
    },
    async geometry(offset = 0, limit = 64) {
      calls.geometry.push({ offset, limit })
      const page = chunks.slice(offset, offset + limit)
      return {
        meta: {
          offset,
          limit,
          total: chunks.length,
          elapsedMs: 2,
          generated: offset === 0,
          chunks: page.map((chunk) => ({
            elementId: chunk.elementId,
            positionCount: chunk.positions.length,
            normalCount: chunk.normals.length,
            indexCount: chunk.indices.length,
          })),
          stats: {
            elapsedMs: 2,
            chunkCount: chunks.length,
            vertexCount: 6,
            triangleCount: 2,
            heapUsedDelta: 0,
            rssBefore: 0,
            rssAfter: 0,
          },
          diagnostics: [],
        },
        chunks: page,
      }
    },
    async properties(id) {
      calls.properties.push(id)
      return {
        element: { id, type: id === WALL_ID ? 'IFCWALL' : 'IFCCOLUMN' },
        propertySets: sampleProperties(id),
      }
    },
    async close() {
      calls.close += 1
      return { ok: true, closed: true }
    },
  }
  return Object.assign(client, overrides)
}

/** 等一轮/多轮微任务 + 定时器，直到条件成立或超时。 */
export async function waitFor(predicate, timeoutMs = 1500) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  return false
}

/** 按 data 属性找元素。 */
export function findByData(node, key, value) {
  const result = []
  const visit = (current) => {
    if (current === null || current === undefined || current.nodeType !== 1) return
    if (current.dataset[key] === value) result.push(current)
    for (const child of current.childNodes) visit(child)
  }
  visit(node)
  return result
}

/**
 * 大规模空间树（虚拟化测试/性能基准用）。
 *
 * 形状与真实 IFC 一致：项目→场地→建筑→N 个楼层→每层 M 个构件。默认
 * 20 × 50 = 1000 构件；性能基准可传 47 × 528 ≈ 24800（148 MB 模型量级）。
 */
export function largeTree(storeys = 20, perStorey = 50) {
  let nextId = 100
  const buildingChildren = []
  for (let storey = 0; storey < storeys; storey += 1) {
    const elements = []
    for (let index = 0; index < perStorey; index += 1) {
      nextId += 1
      elements.push({
        id: String(nextId),
        kind: 'element',
        type: index % 4 === 0 ? 'IFCWALL' : index % 4 === 1 ? 'IFCSLAB' : index % 4 === 2 ? 'IFCCOLUMN' : 'IFCBEAM',
        name: `构件 ${nextId}`,
        guid: `GUID-${nextId}`,
        children: [],
      })
    }
    buildingChildren.push({
      id: `L${storey + 1}`,
      kind: 'storey',
      name: `Level ${storey + 1}`,
      type: 'IFCBUILDINGSTOREY',
      guid: `STOREY-${storey + 1}`,
      children: elements,
    })
  }
  return {
    id: '16',
    kind: 'project',
    name: 'Large IFC',
    type: 'IFCPROJECT',
    children: [
      {
        id: '18',
        kind: 'site',
        name: 'Site',
        type: 'IFCSITE',
        children: [
          { id: '20', kind: 'building', name: 'Building', type: 'IFCBUILDING', children: buildingChildren },
        ],
      },
    ],
  }
}
