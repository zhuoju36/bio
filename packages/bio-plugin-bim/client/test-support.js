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

/** 从属性集里取某 `(属性集, 属性名)` 的所有显示值（与宿主 worker 同口径）。 */
export function propertyValuesOf(propertySets, propertySet, propertyName) {
  const values = []
  for (const set of Array.isArray(propertySets) ? propertySets : []) {
    if (set?.name !== propertySet) continue
    for (const property of Array.isArray(set.properties) ? set.properties : []) {
      if (property?.name !== propertyName) continue
      const value = property.value === undefined || property.value === null
        ? ''
        : String(property.value)
      if (value.trim() === '') {
        values.push('')
        continue
      }
      const unit = typeof property.unit === 'string' && property.unit !== ''
        ? ` ${property.unit}`
        : ''
      values.push(`${value}${unit}`)
    }
  }
  return values
}

/** 从属性集里汇总 distinct 属性目录（与宿主 worker 同口径）。 */
export function propertyCatalogOf(elementIds, propertiesOf) {
  const counts = new Map()
  const names = new Map()
  for (const elementId of elementIds) {
    const seen = new Set()
    for (const set of propertiesOf(elementId) ?? []) {
      for (const property of Array.isArray(set.properties) ? set.properties : []) {
        const key = `${set.name}\u0000${property.name}`
        if (seen.has(key)) continue
        seen.add(key)
        counts.set(key, (counts.get(key) ?? 0) + 1)
        names.set(key, { propertySet: set.name, propertyName: property.name })
      }
    }
  }
  return [...counts.entries()]
    .map(([key, elementCount]) => ({
      ...names.get(key),
      elementCount,
    }))
    .sort((left, right) => {
      if (left.propertySet !== right.propertySet) {
        return left.propertySet < right.propertySet ? -1 : 1
      }
      if (left.propertyName !== right.propertyName) {
        return left.propertyName < right.propertyName ? -1 : 1
      }
      return 0
    })
}

/** 树里的构件 id（按树顺序），测试模拟宿主元素分页用。 */
export function elementIdsOfTree(tree) {
  const ids = []
  const visit = (node) => {
    if (node === null || typeof node !== 'object') return
    if (node.kind === 'element' && typeof node.id === 'string') ids.push(node.id)
    for (const child of Array.isArray(node.children) ? node.children : []) visit(child)
  }
  visit(tree)
  return ids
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
  const calls = { geometry: [], properties: [], propertyCatalog: [], propertyValues: [] }
  const chunks = [sampleChunk(WALL_ID), sampleChunk(COLUMN_ID)]
  const allElements = [
    { id: WALL_ID, type: 'IFCWALL', name: 'Wall 01', guid: WALL_GUID, storeyId: LEVEL1_ID },
    { id: COLUMN_ID, type: 'IFCCOLUMN', name: 'Column 01', storeyId: LEVEL2_ID },
  ]

  const client = {
    calls,
    async tree() {
      return { tree: sampleTree() }
    },
    async elements(offset = 0, limit = 200) {
      return {
        total: allElements.length,
        offset,
        limit,
        elements: allElements.slice(offset, offset + limit),
      }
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
    async propertyCatalog() {
      calls.propertyCatalog.push(true)
      return {
        entries: propertyCatalogOf(allElements.map((element) => element.id), sampleProperties),
        totalElements: allElements.length,
        elapsedMs: 1,
        indexReady: true,
      }
    },
    async propertyValues(options = {}) {
      const offset = Number.isFinite(options.offset) ? options.offset : 0
      const limit = Number.isFinite(options.limit) ? options.limit : 500
      const propertySet = String(options.propertySet ?? '')
      const propertyName = String(options.propertyName ?? '')
      calls.propertyValues.push({ offset, limit, propertySet, propertyName })
      const page = allElements.slice(offset, offset + limit)
      return {
        total: allElements.length,
        offset,
        limit,
        entries: page.map((element) => ({
          elementId: element.id,
          values: propertyValuesOf(sampleProperties(element.id), propertySet, propertyName),
        })),
        elapsedMs: 1,
        indexReady: true,
      }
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

/**
 * 第二个链接的样本树：**节点 id 与 `sampleTree` 完全相同**（两个 IFC 的
 * expressID 都是小整数），只有名称/属性不同。
 *
 * 多链接的串台 bug 最容易出现在"按 elementId 建索引/查属性"的地方，所以
 * 夹具刻意让两份文件的 `40/41/22/23` 撞车：只要实现按 `(linkId, elementId)`
 * 隔离，测试就能通过；按裸 id 的实现会读到另一个链接的名字。
 */
export function sampleTreeB() {
  const tree = sampleTree()
  tree.name = 'Structure IFC'
  const levels = tree.children[0].children[0].children
  levels[0].name = 'Level B1'
  levels[0].children[0].name = 'Wall B'
  levels[1].name = 'Level B2'
  levels[1].children[0].name = 'Column B'
  return tree
}

export function sampleSummaryB() {
  return {
    schema: 'IFC4',
    projectName: 'Structure IFC',
    units: { length: 'm' },
    sourceLengthUnit: 'mm',
    storeys: [
      { id: LEVEL1_ID, name: 'Level B1' },
      { id: LEVEL2_ID, name: 'Level B2' },
    ],
    elementCount: 2,
  }
}

/** 一个假链接记录（宿主 `IfcLinkRecord` 的子集）。 */
export function linkRecord(overrides = {}) {
  return {
    id: 'lnk-1',
    path: '/tmp/minimal-IFC4.ifc',
    displayName: 'minimal-IFC4.ifc',
    discipline: 'other',
    size: 2048,
    mtimeMs: 1_700_000_000_000,
    summary: sampleSummary(),
    ...overrides,
  }
}

/**
 * 多链接假宿主：链接注册表 + 项目文档，全部在内存里。
 *
 * 模拟宿主语义（而不是把客户端逻辑搬到测试里）：
 *  - `POST /api/ifc/links` 同路径幂等（返回已有记录）；
 *  - `DELETE` 移除记录并记调用；
 *  - 项目 save/open 的 `probe` 按 `files`（模拟磁盘）判断 missing/changed；
 *  - `dropView` 打开时把 `view` 丢掉——当前宿主 `project.ts` 只写"校验后的
 *    文档"（不含 view），保留这个开关是为了把"客户端已经带上 view、宿主还
 *    没透传"这条偏差钉在测试里（详见报告）。
 */
export function createFakeBimHost(options = {}) {
  const calls = { addLink: [], removeLink: [], save: [], open: [], probe: [] }
  /** path → 记录（列表顺序 = 导入顺序）。 */
  const records = new Map()
  /** path → 项目文档 JSON 文本（模拟磁盘上的项目文件）。 */
  const projectFiles = new Map()
  /** 每条链接的样本数据（树/摘要/属性集/构件）。 */
  const samples = new Map()
  /** 模拟磁盘上的 IFC 文件：path → {exists, size, mtimeMs}。 */
  const files = new Map()
  let nextId = 1

  const dropView = options.dropView === true

  function sampleFor(path) {
    return samples.get(path) ?? null
  }

  function addRecord(path, meta = {}, sample = null) {
    const absolute = String(path)
    const existing = records.get(absolute)
    if (existing !== undefined) {
      if (meta.displayName !== undefined && meta.displayName !== existing.displayName) {
        const error = new Error(`同一路径已经作为链接 ${existing.id} 导入，显示名不同。`)
        error.code = 'ifc-link-duplicate'
        throw error
      }
      return existing
    }
    if (sample !== null) samples.set(absolute, sample)
    const sampleData = samples.get(absolute) ?? { summary: sampleSummary(), tree: sampleTree() }
    const record = {
      id: `lnk-${nextId}`,
      path: absolute,
      displayName:
        typeof meta.displayName === 'string' && meta.displayName !== ''
          ? meta.displayName
          : absolute.split(/[\\/]/).pop() ?? absolute,
      discipline: typeof meta.discipline === 'string' ? meta.discipline : 'other',
      size: 2048,
      mtimeMs: 1_700_000_000_000,
      summary: sampleData.summary,
    }
    nextId += 1
    records.set(absolute, record)
    if (!files.has(absolute)) files.set(absolute, { exists: true, size: record.size, mtimeMs: record.mtimeMs })
    return record
  }

  /** 每个链接一个"读接口客户端"：数据按 path 区分。 */
  function clientFor(record) {
    const sample = samples.get(record.path) ?? {
      summary: sampleSummary(),
      tree: sampleTree(),
      properties: (id) => sampleProperties(id),
      chunks: [sampleChunk(WALL_ID), sampleChunk(COLUMN_ID)],
    }
    const propertiesOf = (id) => (sample.properties ? sample.properties(id) : sampleProperties(id))
    const elementIds = elementIdsOfTree(sample.tree)
    return {
      link: record.id,
      calls: { geometry: [], properties: [] },
      async tree() {
        return { tree: sample.tree }
      },
      async properties(id) {
        return {
          element: { id, type: id === WALL_ID ? 'IFCWALL' : 'IFCCOLUMN' },
          propertySets: propertiesOf(id),
        }
      },
      async propertyCatalog() {
        return {
          entries: propertyCatalogOf(elementIds, propertiesOf),
          totalElements: elementIds.length,
          elapsedMs: 1,
          indexReady: true,
        }
      },
      async propertyValues(options = {}) {
        const offset = Number.isFinite(options.offset) ? options.offset : 0
        const limit = Number.isFinite(options.limit) ? options.limit : 500
        const propertySet = String(options.propertySet ?? '')
        const propertyName = String(options.propertyName ?? '')
        const page = elementIds.slice(offset, offset + limit)
        return {
          total: elementIds.length,
          offset,
          limit,
          entries: page.map((elementId) => ({
            elementId,
            values: propertyValuesOf(propertiesOf(elementId), propertySet, propertyName),
          })),
          elapsedMs: 1,
          indexReady: true,
        }
      },
      async geometry(offset = 0, limit = 64) {
        const chunks = sample.chunks ?? [sampleChunk(WALL_ID), sampleChunk(COLUMN_ID)]
        const page = chunks.slice(offset, offset + limit)
        return {
          meta: {
            offset,
            limit,
            total: chunks.length,
            elapsedMs: 1,
            generated: offset === 0,
            stats: { elapsedMs: 1, chunkCount: chunks.length, triangleCount: chunks.length },
          },
          chunks: page,
        }
      },
    }
  }

  const ifcClient = {
    calls,
    async listLinks() {
      return { links: [...records.values()] }
    },
    async addLink(path, meta = {}) {
      calls.addLink.push({ path, meta })
      return { link: addRecord(path, meta) }
    },
    async addLinkSource(source, meta = {}) {
      calls.addLink.push({ source, meta })
      // 模拟宿主的内容寻址落盘：同名上传落到同一路径，重复上传幂等。
      const name =
        typeof source?.name === 'string' && source.name !== '' ? source.name : 'upload.ifc'
      return { link: addRecord(`/tmp/upload/${name}`, meta) }
    },
    async removeLink(id) {
      calls.removeLink.push(id)
      const entry = [...records.entries()].find(([, record]) => record.id === id)
      if (entry === undefined) {
        const error = new Error(`找不到 IFC 链接「${id}」。`)
        error.code = 'ifc-link-not-found'
        throw error
      }
      records.delete(entry[0])
      return { removed: true }
    },
    withLink(id) {
      const record = [...records.values()].find((item) => item.id === id)
      if (record === undefined) throw new Error(`没有链接 ${id}`)
      return clientFor(record)
    },
  }

  const projectClient = {
    async saveProject(path, doc) {
      calls.save.push({ path, doc })
      if (doc === null || typeof doc !== 'object' || doc.kind !== 'bim-project') {
        const error = new Error('项目文档不合法。')
        error.code = 'bim-project-invalid'
        throw error
      }
      projectFiles.set(String(path), JSON.stringify(doc))
      const stored = JSON.parse(JSON.stringify(doc))
      if (dropView) delete stored.view
      return { path: String(path), doc: stored }
    },
    async openProject(path) {
      calls.open.push({ path: String(path) })
      const text = projectFiles.get(String(path))
      if (text === undefined) {
        const error = new Error(`项目文档不存在：${path}`)
        error.code = 'bim-project-not-found'
        throw error
      }
      const doc = JSON.parse(text)
      if (dropView) delete doc.view
      const probes = await this.probeLinks(doc.links ?? [])
      return { path: String(path), doc, links: probes.links }
    },
    async openProjectSource(source) {
      calls.open.push({ source })
      const name =
        typeof source?.name === 'string' && source.name !== ''
          ? source.name
          : 'upload.biobim.json'
      let doc
      try {
        doc = JSON.parse(Buffer.from(String(source?.bytesBase64 ?? ''), 'base64').toString('utf8'))
      } catch {
        const error = new Error(`项目文档不是合法 JSON：${name}`)
        error.code = 'bim-project-invalid'
        throw error
      }
      if (dropView && doc !== null && typeof doc === 'object') delete doc.view
      const probes = await this.probeLinks(doc.links ?? [])
      return { name, doc, links: probes.links }
    },
    async probeLinks(links) {
      calls.probe.push(links)
      const probes = (Array.isArray(links) ? links : []).map((link) => {
        const file = files.get(String(link.path))
        if (file === undefined || file.exists === false) {
          return {
            id: link.id,
            path: link.path,
            resolvedPath: link.path,
            exists: false,
            sizeMatches: 'unknown',
            mtimeMatches: 'unknown',
            status: 'missing',
            error: '文件不存在。',
          }
        }
        const changed =
          (link.size !== undefined && link.size !== file.size) ||
          (link.mtimeMs !== undefined && link.mtimeMs !== file.mtimeMs)
        return {
          id: link.id,
          path: link.path,
          resolvedPath: link.path,
          exists: true,
          size: file.size,
          mtimeMs: file.mtimeMs,
          sizeMatches: link.size === undefined ? 'unknown' : link.size === file.size,
          mtimeMatches: link.mtimeMs === undefined ? 'unknown' : link.mtimeMs === file.mtimeMs,
          status: changed ? 'changed' : 'ok',
        }
      })
      return { links: probes }
    },
  }

  return {
    ifcClient,
    projectClient,
    calls,
    records,
    projectFiles,
    files,
    samples,
    /** 预置一个已存在的 IFC 文件 + 注册表记录（模拟"上一轮已经导入过"）。 */
    preset(path, meta = {}, sample = null) {
      return addRecord(path, meta, sample)
    },
    /** 预置一份项目文件内容。 */
    presetProject(path, doc) {
      projectFiles.set(String(path), JSON.stringify(doc))
    },
    /** 模拟磁盘文件被删除/改动。 */
    setFile(path, state) {
      files.set(String(path), state)
    },
  }
}

/** 双链接样本：建筑 + 结构（节点 id 相同，名称/属性不同）。 */
export function createFakeBimHostWithTwoLinks(options = {}) {
  const host = createFakeBimHost(options)
  host.preset(
    '/tmp/建筑.ifc',
    { displayName: '建筑', discipline: 'arch' },
    {
      summary: sampleSummary(),
      tree: sampleTree(),
      properties: (id) => sampleProperties(id),
      chunks: [sampleChunk(WALL_ID)],
    },
  )
  host.preset(
    '/tmp/结构.ifc',
    { displayName: '结构', discipline: 'struct' },
    {
      summary: sampleSummaryB(),
      tree: sampleTreeB(),
      properties: (id) => [
        { name: 'Pset_Structure', properties: [{ name: 'Mark', value: `S-${id}` }] },
      ],
      chunks: [sampleChunk(COLUMN_ID)],
    },
  )
  return host
}
