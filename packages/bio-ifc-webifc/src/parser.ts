/**
 * `bio-ifc` 的 web-ifc 适配器（Node 侧）。
 *
 * 为什么单独成包：bio-ifc 契约不许碰 three/DOM/Node，而 web-ifc 是 WASM +
 * Node 文件系统加载，必须待在一个允许 Node 的适配器包里。视图层（M1）只依赖
 * `bio-ifc`；将来若做浏览器静态形态，只新增另一个适配器即可（ADR-0058 §3）。
 *
 * 几个实现事实（M1/M2 会用到，写在这里免得重复踩）：
 *
 * - **单位**：web-ifc 0.0.81 的 `StreamAllMeshes` 默认
 *   `applyLinearScalingFactor = true`，`flatTransformation` 已经带上了
 *   IfcProject 的单位换算（本项目 fixture 是 mm，矩阵里能看到 0.001）。
 *   所以本适配器**不再乘第二次**，直接烘焙矩阵后就是米。
 * - **轴向**：web-ifc 的模型系是 **Y 轴向上**（它把 IFC 的 Z-up 旋转了），
 *   这是 three.js/视口的自然系。契约里写明了这一点。
 * - **大坐标**：M0 不重定原点。场地坐标系下几十万米的模型会照原样返回，
 *   坐标绝对值超过 100 km 时记一条 `geometry.large-coordinates` 诊断，
 *   留给 M2 做重定（ADR-0058 §6）。
 * - **WASM 初始化**：Node 下 `new IfcAPI()` + `Init()` 即可，wasm 由
 *   `web-ifc` 的 node 构建按自身目录解析；这里额外用
 *   `require.resolve('web-ifc')` 得到包目录并 `SetWasmPath(..., true)`，
 *   避免将来打包/换工作目录后找不到 `web-ifc-node.wasm`。
 */
import { createRequire } from 'node:module'
import { dirname } from 'node:path'

import { IfcParseError } from '@building-in-one/bio-ifc'
import type {
  IfcDiagnostic,
  IfcElement,
  IfcGeometryPartition,
  IfcGeometryStatus,
  IfcMeshChunk,
  IfcOpenOptions,
  IfcParser,
  IfcProperty,
  IfcPropertySet,
  IfcSchema,
  IfcSession,
  IfcSpatialNode,
  IfcStorey,
  IfcSummary,
} from '@building-in-one/bio-ifc'
import {
  GEOM_TRIANGLES,
  IFCBUILDING,
  IFCBUILDINGSTOREY,
  IFCCONVERSIONBASEDUNIT,
  IFCELEMENTASSEMBLY,
  IFCOPENINGELEMENT,
  IFCPRODUCT,
  IFCPROJECT,
  IFCRELAGGREGATES,
  IFCRELCONTAINEDINSPATIALSTRUCTURE,
  IFCSIUNIT,
  IFCSITE,
  IfcAPI,
} from 'web-ifc'

import { assertValidPartition, selectPartitionIds } from './partition.ts'

/** 适配器选项。M0 只有一个：覆盖 wasm 目录（用于测试或非常规部署）。 */
export interface WebIfcParserOptions {
  /**
   * 含 `web-ifc-node.wasm` 的目录，**以 `/` 结尾**或由本适配器补上。
   * 只在进程内第一次初始化 WASM 时生效；之后创建解析器会复用同一个 WASM 实例。
   */
  wasmPath?: string
}

/** 创建解析器。解析器无状态（WASM 实例进程内共享），可以复用。 */
export function createWebIfcParser(options: WebIfcParserOptions = {}): IfcParser {
  return {
    // `openOptions.metadata` 缺省 true（与 M0–M3-L 行为一致）；M3-L2 的辅助几何
    // Worker 传 false，跳过树/构件/属性索引构建。
    open: (bytes: Uint8Array, openOptions?: IfcOpenOptions) =>
      openSession(bytes, options, openOptions),
  }
}

// ── WASM 实例 ───────────────────────────────────────────────────────

/** web-ifc 的 wasm 实例很大（内存 + 模型表），进程内只初始化一次。 */
let sharedApi: IfcAPI | undefined
let sharedInit: Promise<IfcAPI> | undefined

/**
 * 取共享 IfcAPI。
 *
 * 为什么共享：每次 Init 都会新载入一份 1.6 MB wasm 和独立内存；M1 的 host
 * 会反复打开文件，按解析器实例初始化会线性吃内存。web-ifc 的模型用 modelID
 * 区分，单实例完全可以承载"打开 N 个文件"。
 */
async function getApi(options: WebIfcParserOptions): Promise<IfcAPI> {
  if (sharedApi !== undefined) return sharedApi
  if (sharedInit === undefined) {
    sharedInit = (async () => {
      const api = new IfcAPI()
      const wasmPath = options.wasmPath ?? defaultWasmPath()
      if (wasmPath !== undefined) {
        // 第二个参数 true = 绝对路径。web-ifc 会在该前缀后拼 wasm 文件名。
        api.SetWasmPath(wasmPath.endsWith('/') ? wasmPath : `${wasmPath}/`, true)
      }
      await api.Init()
      sharedApi = api
      return api
    })()
  }
  try {
    return await sharedInit
  } catch (error) {
    // 初始化失败不能让失败 promise 永远缓存，否则一次环境问题会让整个进程不可用。
    sharedInit = undefined
    throw new IfcParseError(
      `web-ifc WASM 初始化失败：${describeError(error)}`,
      'wasm-init-failed',
    )
  }
}

/**
 * web-ifc 的 node 构建默认按自身脚本目录找 `web-ifc-node.wasm`；这里显式
 * 解析出包目录，避免调用方 cwd 或打包产物改变后失效。
 */
function defaultWasmPath(): string | undefined {
  try {
    const require = createRequire(import.meta.url)
    // exports 的 "require"/"node" 条件指向 web-ifc-api-node.js，旁边就是 wasm。
    return dirname(require.resolve('web-ifc'))
  } catch {
    return undefined
  }
}

// ── 打开流程 ────────────────────────────────────────────────────────

async function openSession(
  bytes: Uint8Array,
  options: WebIfcParserOptions,
  openOptions?: IfcOpenOptions,
): Promise<IfcSession> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new IfcParseError('IFC 输入为空：没有任何字节可供解析。', 'empty-input')
  }

  // 先做文本级预检：坏文件不应该让 WASM 去猜，也不该抛出无法归类的 TypeError。
  const head = decodeHead(bytes)
  if (!head.includes('ISO-10303-21')) {
    throw new IfcParseError(
      '不是 STEP/ISO-10303-21 文件：文件头里找不到 "ISO-10303-21"。',
      'not-step-ifc',
    )
  }
  const declaredRaw = detectDeclaredSchema(head)
  if (declaredRaw !== undefined && normalizeSchema(declaredRaw) === undefined) {
    throw new IfcParseError(
      `不支持的 IFC schema：${declaredRaw}（只支持 IFC2X3 / IFC4 / IFC4X3）。`,
      'schema-unsupported',
    )
  }
  const declaredSchema = declaredRaw === undefined ? undefined : normalizeSchema(declaredRaw)

  const api = await getApi(options)

  let modelID: number
  try {
    modelID = api.OpenModel(bytes)
  } catch (error) {
    throw new IfcParseError(`IFC 打开失败：${describeError(error)}`, 'parse-failed')
  }
  if (!Number.isInteger(modelID) || modelID < 0) {
    throw new IfcParseError(
      'IFC 打开失败：web-ifc 未能建立模型（文件可能被截断或结构非法）。',
      'parse-failed',
    )
  }

  try {
    let schema: IfcSchema | undefined
    try {
      schema = normalizeSchema(api.GetModelSchema(modelID))
    } catch (error) {
      throw new IfcParseError(`读取 IFC schema 失败：${describeError(error)}`, 'parse-failed')
    }
    if (schema === undefined) {
      throw new IfcParseError(
        `不支持的 IFC schema：${safeSchemaText(api, modelID)}（只支持 IFC2X3 / IFC4 / IFC4X3）。`,
        'schema-unsupported',
      )
    }
    const metadata = openOptions?.metadata !== false
    const state = buildState(api, modelID, schema, metadata)
    if (!hasStepTrailer(bytes)) {
      // 截断的 STEP 文件常常仍能被 web-ifc 勉强打开；这不是"正常文件"，必须留下 error。
      pushDiagnostic(
        state,
        'file.truncated',
        '文件缺少 STEP 结束标记 "END-ISO-10303-21"：文件被截断或写入不完整，读到的模型可能缺构件。',
        'error',
      )
    }
    if (declaredSchema !== undefined && declaredSchema !== schema) {
      state.diagnosticsList.push({
        code: 'schema.header-mismatch',
        message: `文件头声明 ${declaredSchema}，web-ifc 实际解析为 ${schema}；按实际 schema 处理。`,
        severity: 'warning',
      })
    }
    return new WebIfcSession(state)
  } catch (error) {
    // 建会话失败必须把模型还回 WASM，否则反复打开坏文件会泄漏模型槽位。
    try {
      api.CloseModel(modelID)
    } catch {
      // 关闭失败没有补救手段，原始错误更重要。
    }
    throw error instanceof IfcParseError
      ? error
      : new IfcParseError(`IFC 解析失败：${describeError(error)}`, 'parse-failed')
  }
}

/** 只解码文件头，避免把整个大文件复制成字符串（M0 文件小，但接口不为此退化）。 */
function decodeHead(bytes: Uint8Array): string {
  const limit = Math.min(bytes.byteLength, 1 << 20)
  return Buffer.from(bytes.buffer, bytes.byteOffset, limit).toString('latin1')
}

/** 从 `FILE_SCHEMA(('IFC4'));` 提取原始 schema 字符串；没有声明返回 undefined。 */
function detectDeclaredSchema(text: string): string | undefined {
  const match = /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/i.exec(text)
  return match?.[1]
}

/** STEP 文件必须以 END-ISO-10303-21; 收尾；用于识别截断文件（web-ifc 对此很宽容）。 */
function hasStepTrailer(bytes: Uint8Array): boolean {
  const tailStart = Math.max(0, bytes.byteLength - 4096)
  const tail = Buffer.from(bytes.buffer, bytes.byteOffset + tailStart, bytes.byteLength - tailStart).toString('latin1')
  return tail.includes('END-ISO-10303-21')
}

/** IFC4X3_ADD2 之类的补丁版本归一化到主版本；IFC5 等返回 undefined。 */
function normalizeSchema(raw: string): IfcSchema | undefined {
  const schema = raw.trim().replace(/^'+|'+$/g, '').toUpperCase()
  if (schema.startsWith('IFC2X3')) return 'IFC2X3'
  if (schema.startsWith('IFC4X3')) return 'IFC4X3'
  if (schema.startsWith('IFC4')) return 'IFC4'
  return undefined
}

function safeSchemaText(api: IfcAPI, modelID: number): string {
  try {
    return api.GetModelSchema(modelID)
  } catch {
    return '未知'
  }
}

// ── 会话状态 ────────────────────────────────────────────────────────

interface SessionState {
  api: IfcAPI
  modelID: number
  schema: IfcSchema
  /**
   * 是否构建了元数据（M3-L2）。
   *
   * `false` = `open(bytes, { metadata: false })`：空间树/构件列表/GUID 索引/
   * 属性索引都没有建，`tree()/elements()/element()/properties()` 返回空结果，
   * `primeProperties()` 是空操作。`summary()` 与几何流（含分区）完全可用。
   */
  metadata: boolean
  /** 本模型的 typeID → 大写 STEP 名（如 `IFCWALL`）。 */
  typeNames: ReadonlyMap<number, string>
  /** 大写 STEP 名 → 本模型的 typeID。 */
  typeIds: ReadonlyMap<string, number>
  summaryValue: IfcSummary
  treeValue: IfcSpatialNode
  elementList: readonly IfcElement[]
  elementByExpress: ReadonlyMap<string, IfcElement>
  elementByGuid: ReadonlyMap<string, IfcElement>
  diagnosticsList: IfcDiagnostic[]
  /** 构件 expressID → 属性集 expressID 列表；首次 properties()/primeProperties() 时构建。 */
  propertySetIds: Map<number, number[]> | undefined
  propertySetsByElement: Map<string, readonly IfcPropertySet[]>
  /** 几何流状态；chunk 边三角化边进缓存（M2）。 */
  geometry: GeometryStreamState
  /** 诊断去重：同一个构件/同一类问题只记一条，避免大模型刷屏。 */
  diagnosticKeys: Set<string>
  closed: boolean
}

function buildState(
  api: IfcAPI,
  modelID: number,
  schema: IfcSchema,
  metadata: boolean,
): SessionState {
  // 元数据关闭时只建"几何流 + summary 真正会用到的类型名"（单位/空间容器/跳过
  // 规则），不再调用 `GetAllTypesOfModel` 拿本模型的完整类型表。后者实测只有
  // 24 ms / 68 个类型，但少一层依赖，也让"这个模式不需要元数据"这件事在代码里
  // 是显式的。
  const { names, ids } = metadata ? buildTypeMaps(api, modelID) : buildMinimalTypeMaps()

  const state: SessionState = {
    api,
    modelID,
    schema,
    metadata,
    typeNames: names,
    typeIds: ids,
    summaryValue: {
      schema,
      units: { length: 'm' },
      storeys: [],
      elementCount: 0,
    },
    // metadata:false 时保持这个空占位（不建树）；metadata:true 会在下面换成真树。
    treeValue: { id: '0', kind: 'other', children: [] },
    elementList: [],
    elementByExpress: new Map(),
    elementByGuid: new Map(),
    diagnosticsList: [],
    propertySetIds: undefined,
    propertySetsByElement: new Map(),
    geometry: {
      chunks: [],
      started: false,
      complete: false,
      startedAt: undefined,
      finishedAt: undefined,
      vertexCount: 0,
      triangleCount: 0,
      largeCoordinateReported: new Set(),
      productIds: undefined,
    },
    diagnosticKeys: new Set(),
    closed: false,
  }

  const projects = lineIds(state, 'IFCPROJECT')
  const projectID = projects[0]
  if (projectID === undefined) {
    throw new IfcParseError(
      'IFC 里没有 IFCPROJECT：文件可能被截断，或根本不是建筑模型。',
      'no-project',
    )
  }
  if (projects.length > 1) {
    pushDiagnostic(state, 'hierarchy.multiple-projects', `文件包含 ${projects.length} 个 IfcProject，只使用第一个（expressID ${projectID}）。`, 'warning')
  }

  const projectLine = readLine(state, projectID)
  if (projectLine === undefined) {
    throw new IfcParseError(`读不到 IFCPROJECT #${projectID} 的实体行。`, 'no-project')
  }

  const units = readUnits(state, projectLine)
  state.summaryValue = {
    schema,
    units: units.force === undefined ? { length: 'm' } : { length: 'm', force: units.force },
    storeys: [],
    elementCount: 0,
  }
  if (units.sourceLengthUnit !== undefined) {
    state.summaryValue.sourceLengthUnit = units.sourceLengthUnit
  } else {
    pushDiagnostic(state, 'units.length-missing', 'IfcProject.UnitsInContext 里没有长度单位；几何仍按 web-ifc 的缩放因子输出为米。', 'warning')
  }
  const projectName = stringValue(projectLine.Name)
  if (projectName !== undefined) state.summaryValue.projectName = projectName

  const hierarchy = buildHierarchy(state)
  if (metadata) {
    const seen = new Set<number>()
    const storeyOfElement = new Map<number, string>()
    const elements: IfcElement[] = []
    const tree = buildNode(state, projectID, hierarchy, undefined, seen, elements, storeyOfElement)
    if (tree === undefined) {
      throw new IfcParseError('无法从 IFCPROJECT 构建空间树。', 'parse-failed')
    }
    state.treeValue = tree
    state.elementList = elements
    const byExpress = new Map<string, IfcElement>()
    const byGuid = new Map<string, IfcElement>()
    for (const element of elements) {
      byExpress.set(element.id, element)
      if (element.guid !== undefined) byGuid.set(element.guid, element)
      const storeyId = storeyOfElement.get(Number(element.id))
      if (storeyId !== undefined) element.storeyId = storeyId
    }
    state.elementByExpress = byExpress
    state.elementByGuid = byGuid
    state.summaryValue.storeys = buildStoreys(state, hierarchy.storeyIds)
    state.summaryValue.elementCount = elements.length
  } else {
    // metadata:false：不建树、不建构件对象，但 summary 的字段口径必须与
    // metadata:true 完全相同（"元数据分离不改变 summary"）。
    //
    // 注意这里**没有**直接用 `GetLineIDsWithType(IFCPRODUCT, true)` 计数：
    // IFCPRODUCT 是继承展开，会把洞口（本机 148.5 MiB 模型里多出 3581 个）和
    // site/building/storey 这些空间容器一起算进来（28387 vs 真实构件 24803），
    // 直接用它会让两种模式的 elementCount 不一致。改为只遍历空间关系
    // （IFCRELAGGREGATES / IFCRELCONTAINEDINSPATIALSTRUCTURE，实测 ~40 ms），
    // 用 ID 判断空间容器、**不读任何产品行**，计数口径与 buildNode 逐行等价。
    state.summaryValue.storeys = buildStoreys(state, hierarchy.storeyIds)
    state.summaryValue.elementCount = countElements(state, projectID, hierarchy)
  }

  return state
}

/** 楼层摘要（两条路径共用）：只读 IfcBuildingStorey 自身，与产品遍历无关。 */
function buildStoreys(state: SessionState, storeyIds: readonly number[]): IfcStorey[] {
  const storeys: IfcStorey[] = []
  for (const storeyID of storeyIds) {
    const line = readLine(state, storeyID)
    if (line === undefined) continue
    const storey: IfcStorey = {
      id: String(storeyID),
      name: stringValue(line.Name) ?? '',
    }
    const guid = stringValue(line.GlobalId)
    if (guid !== undefined) storey.guid = guid
    storeys.push(storey)
  }
  return storeys
}

/**
 * metadata:false 的构件计数：与 `buildNode` 同一套空间关系遍历，但**不读产品行**。
 *
 * 规则（与 buildNode 一致）：从 IFCPROJECT 出发沿聚合/空间包含关系走，凡是
 * 类型不是 project/site/building/storey 的节点都算构件；`seen` 去重防环。
 * 空间容器按"整模型里该类实体的 ID 集合"判定，因此每个节点只需一次 Set 查询，
 * 不会产生逐个产品的 WASM 调用。
 */
function countElements(
  state: SessionState,
  projectID: number,
  hierarchy: Hierarchy,
): number {
  const spatial = new Set<number>()
  for (const id of lineIds(state, 'IFCPROJECT')) spatial.add(id)
  for (const typeName of ['IFCSITE', 'IFCBUILDING', 'IFCBUILDINGSTOREY']) {
    for (const id of lineIds(state, typeName)) spatial.add(id)
  }
  const seen = new Set<number>()
  const stack: number[] = [projectID]
  let count = 0
  while (stack.length > 0) {
    const expressID = stack.pop()
    if (expressID === undefined || seen.has(expressID)) continue
    seen.add(expressID)
    if (!spatial.has(expressID)) count += 1
    const children = [
      ...(hierarchy.decomposed.get(expressID) ?? []),
      ...(hierarchy.contained.get(expressID) ?? []),
    ]
    for (const child of children) {
      if (!seen.has(child)) stack.push(child)
    }
  }
  return count
}

/** 本模型的实体类型表。用模型自身的类型表而不是全量常量表，跨 schema 更稳。 */
function buildTypeMaps(
  api: IfcAPI,
  modelID: number,
): { names: Map<number, string>; ids: Map<string, number> } {
  const names = new Map<number, string>()
  const ids = new Map<string, number>()
  for (const type of api.GetAllTypesOfModel(modelID)) {
    const name = String(type.typeName).toUpperCase()
    names.set(type.typeID, name)
    if (!ids.has(name)) ids.set(name, type.typeID)
  }
  return { names, ids }
}

/**
 * `metadata:false` 会话的最小类型表（M3-L2）。
 *
 * 只登记几何流与 summary 真正会用到的类型：
 *  - 空间容器/空间关系 → `countElements()` 的走查；
 *  - 单位识别 → `readUnits()`；
 *  - 几何跳过规则 → `geometryProductIDs()`。
 *
 * 数值直接用 web-ifc 的 schema 常量。常量与 `GetAllTypesOfModel` 返回的
 * `typeID` 是同一套编码（`partition.test.ts` 的真实文件用例间接锁住了这一点：
 * 任意漏掉一个跳过类型，分区合并结果就会与单进程流不一致）。
 */
function buildMinimalTypeMaps(): {
  names: Map<number, string>
  ids: Map<string, number>
} {
  const entries: ReadonlyArray<readonly [number, string]> = [
    [IFCPROJECT, 'IFCPROJECT'],
    [IFCSITE, 'IFCSITE'],
    [IFCBUILDING, 'IFCBUILDING'],
    [IFCBUILDINGSTOREY, 'IFCBUILDINGSTOREY'],
    [IFCRELAGGREGATES, 'IFCRELAGGREGATES'],
    [IFCRELCONTAINEDINSPATIALSTRUCTURE, 'IFCRELCONTAINEDINSPATIALSTRUCTURE'],
    [IFCSIUNIT, 'IFCSIUNIT'],
    [IFCCONVERSIONBASEDUNIT, 'IFCCONVERSIONBASEDUNIT'],
    [IFCOPENINGELEMENT, 'IFCOPENINGELEMENT'],
    [IFCELEMENTASSEMBLY, 'IFCELEMENTASSEMBLY'],
  ]
  const names = new Map<number, string>()
  const ids = new Map<string, number>()
  for (const [typeID, name] of entries) {
    names.set(typeID, name)
    ids.set(name, typeID)
  }
  return { names, ids }
}

// ── 空间结构 ────────────────────────────────────────────────────────

interface Hierarchy {
  decomposed: Map<number, number[]>
  contained: Map<number, number[]>
  storeyIds: number[]
}

function buildHierarchy(state: SessionState): Hierarchy {
  const decomposed = new Map<number, number[]>()
  for (const relationID of lineIds(state, 'IFCRELAGGREGATES')) {
    const line = readLine(state, relationID)
    if (line === undefined) continue
    const parent = refId(line.RelatingObject)
    if (parent === undefined) continue
    const children = decomposed.get(parent) ?? []
    children.push(...refIds(line.RelatedObjects))
    decomposed.set(parent, children)
  }

  const contained = new Map<number, number[]>()
  for (const relationID of lineIds(state, 'IFCRELCONTAINEDINSPATIALSTRUCTURE')) {
    const line = readLine(state, relationID)
    if (line === undefined) continue
    const parent = refId(line.RelatingStructure)
    if (parent === undefined) continue
    const children = contained.get(parent) ?? []
    children.push(...refIds(line.RelatedElements))
    contained.set(parent, children)
  }

  return {
    decomposed,
    contained,
    storeyIds: lineIds(state, 'IFCBUILDINGSTOREY'),
  }
}

function buildNode(
  state: SessionState,
  expressID: number,
  hierarchy: Hierarchy,
  parentStorey: string | undefined,
  seen: Set<number>,
  elements: IfcElement[],
  storeyOfElement: Map<number, string>,
): IfcSpatialNode | undefined {
  if (seen.has(expressID)) return undefined
  seen.add(expressID)

  const line = readLine(state, expressID)
  if (line === undefined) return undefined

  const type = state.typeNames.get(line.type) ?? 'UNKNOWN'
  const kind = spatialKind(type)
  const currentStorey = kind === 'storey' ? String(expressID) : parentStorey

  const children: IfcSpatialNode[] = []
  const childIDs = [
    ...(hierarchy.decomposed.get(expressID) ?? []),
    ...(hierarchy.contained.get(expressID) ?? []),
  ]
  for (const childID of childIDs) {
    const child = buildNode(state, childID, hierarchy, currentStorey, seen, elements, storeyOfElement)
    if (child !== undefined) children.push(child)
  }

  if (kind === 'element') {
    const element = toElement(state, expressID, line, type)
    elements.push(element)
    if (currentStorey !== undefined) storeyOfElement.set(expressID, currentStorey)
  }

  const node: IfcSpatialNode = { id: String(expressID), kind, children }
  const name = stringValue(line.Name)
  if (name !== undefined) node.name = name
  if (type !== 'UNKNOWN') node.type = type
  const guid = stringValue(line.GlobalId)
  if (guid !== undefined) node.guid = guid
  return node
}

function spatialKind(type: string): IfcSpatialNode['kind'] {
  switch (type) {
    case 'IFCPROJECT':
      return 'project'
    case 'IFCSITE':
      return 'site'
    case 'IFCBUILDING':
      return 'building'
    case 'IFCBUILDINGSTOREY':
      return 'storey'
    default:
      return 'element'
  }
}

function toElement(
  state: SessionState,
  expressID: number,
  line: IfcLine,
  type: string,
): IfcElement {
  const element: IfcElement = { id: String(expressID), type }
  const name = stringValue(line.Name)
  if (name !== undefined) element.name = name
  const guid = stringValue(line.GlobalId)
  if (guid !== undefined) element.guid = guid
  return element
}

// ── 单位 ────────────────────────────────────────────────────────────

const SI_UNIT_SYMBOLS: Readonly<Record<string, string>> = {
  METRE: 'm',
  SQUARE_METRE: 'm²',
  CUBIC_METRE: 'm³',
  GRAM: 'g',
  SECOND: 's',
  AMPERE: 'A',
  KELVIN: 'K',
  MOLE: 'mol',
  CANDELA: 'cd',
  NEWTON: 'N',
  PASCAL: 'Pa',
  JOULE: 'J',
  WATT: 'W',
  RADIAN: 'rad',
  STERADIAN: 'sr',
  HERTZ: 'Hz',
  COULOMB: 'C',
  VOLT: 'V',
  FARAD: 'F',
  OHM: 'Ω',
  SIEMENS: 'S',
  WEBER: 'Wb',
  TESLA: 'T',
  HENRY: 'H',
  LUMEN: 'lm',
  LUX: 'lx',
  BECQUEREL: 'Bq',
  GRAY: 'Gy',
  SIEVERT: 'Sv',
  DEGREE_CELSIUS: '°C',
}

const SI_PREFIXES: Readonly<Record<string, string>> = {
  EXA: 'E',
  PETA: 'P',
  TERA: 'T',
  GIGA: 'G',
  MEGA: 'M',
  KILO: 'k',
  HECTO: 'h',
  DECA: 'da',
  DECI: 'd',
  CENTI: 'c',
  MILLI: 'm',
  MICRO: 'µ',
  NANO: 'n',
  PICO: 'p',
  FEMTO: 'f',
  ATTO: 'a',
}

interface UnitInfo {
  symbol?: string
  unitType?: string
}

function readUnits(
  state: SessionState,
  projectLine: IfcLine,
): { sourceLengthUnit?: string; force?: string } {
  const assignmentID = refId(projectLine.UnitsInContext)
  if (assignmentID === undefined) return {}
  const assignment = readLine(state, assignmentID)
  if (assignment === undefined) return {}

  const result: { sourceLengthUnit?: string; force?: string } = {}
  for (const unitID of refIds(assignment.Units)) {
    const unit = unitInfo(state, unitID)
    if (unit === undefined) continue
    if (unit.unitType === 'LENGTHUNIT' && result.sourceLengthUnit === undefined) {
      if (unit.symbol !== undefined) result.sourceLengthUnit = unit.symbol
    } else if (unit.unitType === 'FORCEUNIT' && result.force === undefined) {
      if (unit.symbol !== undefined) result.force = unit.symbol
    }
  }
  return result
}

function unitInfo(state: SessionState, unitID: number): UnitInfo | undefined {
  const line = readLine(state, unitID)
  if (line === undefined) return undefined
  const type = state.typeNames.get(line.type) ?? ''
  if (type === 'IFCSIUNIT') {
    const unitType = stringValue(line.UnitType)?.toUpperCase()
    const name = stringValue(line.Name)?.toUpperCase()
    const prefix = stringValue(line.Prefix)?.toUpperCase()
    const symbol = unitSymbol(name, prefix)
    const info: UnitInfo = {}
    if (unitType !== undefined) info.unitType = unitType
    if (symbol !== undefined) info.symbol = symbol
    return info
  }
  if (type === 'IFCCONVERSIONBASEDUNIT') {
    // M0 只报告名字（如 FEET）；真正的换算由 web-ifc 的线性缩放因子负责。
    const info: UnitInfo = {}
    const symbol = stringValue(line.Name)?.toLowerCase()
    const unitType = stringValue(line.UnitType)?.toUpperCase()
    if (symbol !== undefined) info.symbol = symbol
    if (unitType !== undefined) info.unitType = unitType
    return info
  }
  return undefined
}

function unitSymbol(name: string | undefined, prefix: string | undefined): string | undefined {
  if (name === undefined) return undefined
  const base = SI_UNIT_SYMBOLS[name]
  if (base === undefined) return name.toLowerCase()
  return `${prefix === undefined ? '' : SI_PREFIXES[prefix] ?? ''}${base}`
}

// ── 属性集 ──────────────────────────────────────────────────────────

function ensurePropertyIndex(state: SessionState): Map<number, number[]> {
  if (state.propertySetIds !== undefined) return state.propertySetIds
  const map = new Map<number, number[]>()
  for (const relationID of lineIds(state, 'IFCRELDEFINESBYPROPERTIES')) {
    const line = readLine(state, relationID)
    if (line === undefined) continue
    const propertySetID = refId(line.RelatingPropertyDefinition)
    if (propertySetID === undefined) continue
    for (const elementID of refIds(line.RelatedObjects)) {
      const ids = map.get(elementID) ?? []
      ids.push(propertySetID)
      map.set(elementID, ids)
    }
  }
  state.propertySetIds = map
  return map
}

function propertySetsFor(state: SessionState, element: IfcElement): readonly IfcPropertySet[] {
  const cached = state.propertySetsByElement.get(element.id)
  if (cached !== undefined) return cached

  const sets: IfcPropertySet[] = []
  const expressID = Number(element.id)
  for (const propertySetID of ensurePropertyIndex(state).get(expressID) ?? []) {
    const propertySet = buildPropertySet(state, propertySetID)
    if (propertySet !== undefined) sets.push(propertySet)
  }
  state.propertySetsByElement.set(element.id, sets)
  return sets
}

function buildPropertySet(
  state: SessionState,
  propertySetID: number,
): IfcPropertySet | undefined {
  const line = readLine(state, propertySetID)
  if (line === undefined) return undefined
  const type = state.typeNames.get(line.type) ?? ''
  // IfcElementQuantity 等也是 IfcPropertySetDefinition，但没有 IfcProperty 列表。
  if (type !== 'IFCPROPERTYSET') return undefined

  const properties: IfcProperty[] = []
  for (const propertyID of refIds(line.HasProperties)) {
    const property = buildProperty(state, propertyID)
    if (property !== undefined) properties.push(property)
  }
  return {
    name: stringValue(line.Name) ?? type,
    properties,
  }
}

function buildProperty(state: SessionState, propertyID: number): IfcProperty | undefined {
  const line = readLine(state, propertyID)
  if (line === undefined) return undefined
  const type = state.typeNames.get(line.type) ?? ''
  const name = stringValue(line.Name) ?? ''

  let value: string
  switch (type) {
    case 'IFCPROPERTYSINGLEVALUE': {
      value = formatValue(line.NominalValue)
      const unitID = refId(line.Unit)
      const unit = unitID === undefined ? undefined : unitInfo(state, unitID)?.symbol
      return unit === undefined ? { name, value } : { name, value, unit }
    }
    case 'IFCPROPERTYENUMERATEDVALUE':
      value = formatValueList(line.EnumerationValues)
      return { name, value }
    case 'IFCPROPERTYBOUNDEDVALUE': {
      const lower = formatValue(line.LowerBoundValue)
      const upper = formatValue(line.UpperBoundValue)
      value = lower !== '' && upper !== '' ? `${lower} .. ${upper}` : lower !== '' ? lower : upper
      return { name, value }
    }
    default:
      pushDiagnostic(
        state,
        'properties.unsupported',
        `属性 #${propertyID} 的类型 ${type || '未知'} 暂不支持展开（M0 只处理单值/枚举/区间），已跳过。`,
        'warning',
      )
      return undefined
  }
}

function formatValueList(value: unknown): string {
  if (!Array.isArray(value)) return formatValue(value)
  return value.map((item) => formatValue(item)).join(', ')
}

/**
 * 把 IFC 的 typed value 变成 UI 能直接显示的字符串。
 * 为什么不用 JSON.stringify：typed value 里 `_internalValue` 之类的实现细节
 * 会泄漏到界面上，而且真实模型里会看到 `[object Object]`。
 */
function formatValue(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (Array.isArray(value)) return formatValueList(value)
  if (typeof value !== 'object') return ''

  const record = value as Record<string, unknown>
  const raw = record.value
  if (typeof raw === 'string') return raw
  if (typeof raw === 'boolean') return raw ? 'true' : 'false'
  if (typeof raw === 'number') return String(raw)
  // measure 类的真实数值在 _representationValue（例如 IfcReal）。
  const representation = record._representationValue
  if (typeof representation === 'number') return String(representation)
  const typeName = record.name
  return typeof typeName === 'string' ? `<${typeName}>` : ''
}

// ── 几何（M2：后台流式三角化 + 只读缓存） ───────────────────────────

/**
 * 一个会话的几何流状态。
 *
 * 为什么 chunk 缓存放在会话上而不是调用方：`geometry(offset, limit)` 的契约是
 * "只读已缓存结果"，缓存必须和会话同生命周期；宿主 HTTP 线程与 Worker 都不该
 * 各自再存一份（32031 个 chunk 复制一份就是 ~130 MB）。
 */
interface GeometryStreamState {
  /** 已产出的 chunk；只追加，`geometry()` 直接切片。 */
  chunks: IfcMeshChunk[]
  /** 是否已经有消费者启动过流（保证"单消费者"语义）。 */
  started: boolean
  /** 流是否结束：正常结束、异常、消费者提前 break 都置位。 */
  complete: boolean
  /** 开始/结束时刻（`Date.now()`，只用于日志与统计）。 */
  startedAt: number | undefined
  finishedAt: number | undefined
  vertexCount: number
  triangleCount: number
  /** 大坐标诊断去重：同一个构件只报一次。 */
  largeCoordinateReported: Set<string>
  /**
   * 全局产品 expressID 列表的缓存（M3-L）。
   *
   * 为什么缓存：`geometryProductIDs()` 每次都要在 WASM 里枚举一遍 IfcProduct
   * 并逐个查类型；合并方（宿主 Worker）会在开流前后各取一次，分区流自己也
   * 要用。枚举是只读且确定的，缓存一份即可。
   */
  productIds: number[] | undefined
}

/**
 * 第一批只取 32 个构件。
 *
 * 为什么不是一上来就 256：验收要求"后台开始后 <2 s 返回第一批"，第一批越小，
 * 首个 chunk 越早进缓存（实测 ~70 ms 就有 chunk）；之后指数放大到 256，
 * 让总吞吐回到批次化前的水平。批次之间生成器会 yield，消费者（Worker）可以
 * 处理消息、写日志，天然形成背压。
 */
const GEOMETRY_FIRST_BATCH = 32
/** 单批构件数上限；越大 WASM 单次阻塞越久，256 是"首包延迟/总吞吐"的折中。 */
const GEOMETRY_MAX_BATCH = 256

/**
 * 不做三角化的产品类型。
 *
 * 为什么需要这张表：web-ifc 的 `StreamAllMeshes` 会跳过洞口
 * （IfcOpeningElement）与装配体（IfcElementAssembly），而
 * `GetLineIDsWithType(..., IFCPRODUCT, true)` 是**继承**展开，会把它们都算进来。
 * 实测 148.5 MiB 模型里多出 3581 个洞口，会多产出 ~3300 个 chunk，客户端会看到
 * 本应被布尔减掉的"洞壁"。空间容器（site/building/storey/project）本身没有
 * 几何，也跳过它们以免刷出几千条 `geometry.empty` 诊断。
 */
const GEOMETRY_SKIP_TYPES: ReadonlySet<string> = new Set([
  'IFCOPENINGELEMENT',
  'IFCELEMENTASSEMBLY',
  'IFCPROJECT',
  'IFCSITE',
  'IFCBUILDING',
  'IFCBUILDINGSTOREY',
])

/**
 * 列出需要三角化的产品 expressID。
 *
 * 为什么用 `GetLineIDsWithType(IFCPRODUCT, true)` 再自己批：web-ifc 没有
 * "流式分页"的 API，`StreamAllMeshes` 是一次同步跑完（148.5 MiB 模型 17–20 s），
 * 事件循环在整个调用期间被堵死。`StreamMeshes(expressIDs)` 可以按批调用，
 * 批与批之间就能让出线程。
 *
 * 这张表同时是 M3-L 分区与合并的基准：分区按它的下标（均分或加权轮询）切分，
 * 合并按它的下标排序，所以它必须稳定且被缓存（同一个会话里多次调用返回同一份）。
 */
function geometryProductIDs(state: SessionState): number[] {
  const cached = state.geometry.productIds
  if (cached !== undefined) return cached
  const ids: number[] = []
  try {
    for (const expressID of state.api.GetLineIDsWithType(state.modelID, IFCPRODUCT, true)) {
      const typeName = state.typeNames.get(state.api.GetLineType(state.modelID, expressID))
      if (typeName !== undefined && GEOMETRY_SKIP_TYPES.has(typeName)) continue
      ids.push(expressID)
    }
  } catch (error) {
    pushDiagnostic(
      state,
      'geometry.enumerate-failed',
      `枚举 IfcProduct 失败：${describeError(error)}；改用一次性全模型三角化兜底。`,
      'warning',
    )
    state.geometry.productIds = ids
    return ids
  }
  // 去重（继承展开理论上不会重复，但 WASM 实现细节不值得依赖）。
  const unique = ids.length > 1 ? Array.from(new Set(ids)) : ids
  state.geometry.productIds = unique
  return unique
}

/**
 * 兜底：拿不到产品列表时，退回与 M0 相同的全量 `StreamAllMeshes`。
 *
 * 仍然先全部建完再交给流：这条路径只会出现在极端文件上（没有 IfcProduct 或
 * WASM 枚举失败），优先保证"能出几何"，不优先保证"不阻塞"。
 */
function triangulateAll(state: SessionState): IfcMeshChunk[] {
  const chunks: IfcMeshChunk[] = []
  try {
    state.api.StreamAllMeshes(
      state.modelID,
      (mesh) => collectMesh(state, mesh, chunks),
      true,
    )
  } catch (error) {
    pushDiagnostic(
      state,
      'geometry.stream-failed',
      `整模型几何提取中断：${describeError(error)}；已返回中断前的 ${chunks.length} 个 chunk。`,
      'error',
    )
  }
  return chunks
}

/**
 * 处理一个 `FlatMesh`（一个构件），把它的每个 placed geometry 转成 chunk。
 *
 * 为什么单独抽出来：批次化路径与兜底路径必须用同一套建 chunk 逻辑，
 * 否则两条路径的坐标/诊断/跳过规则会慢慢分叉。
 */
function collectMesh(
  state: SessionState,
  mesh: { readonly expressID: number; readonly geometries: { size(): number; get(index: number): PlacedGeometryLike } },
  out: IfcMeshChunk[],
): void {
  const elementId = String(mesh.expressID)
  const count = mesh.geometries.size()
  // 缓存**只在单个构件内**复用：同一构件的多个 placed geometry 指向同一
  // geometryExpressID 时（同构件重复体）才可安全复用。
  //
  // 为什么不能跨构件复用（M3-L 对拍发现的正确性缺陷）：web-ifc 的
  // `GetGeometry(modelID, geometryExpressID)` 返回的是**当前构件上下文里处理过的**
  // 几何——同一 representation item 被不同构件引用时，开洞 / 布尔 / 材质差异会
  // 让结果不同。按 geometryExpressID 跨构件缓存，会把"先处理的构件"的几何复用给
  // 后一个构件，实测 24 个构件的顶点/三角形因此错位（与"单构件单独流"不一致）。
  const cache = new Map<number, GeometryBuffers>()
  if (count === 0) {
    pushDiagnostic(
      state,
      'geometry.empty',
      `构件 #${elementId} 没有可三角化的几何（可能是纯属性构件或表达方式未支持）。`,
      'warning',
    )
    return
  }
  for (let index = 0; index < count; index += 1) {
    const placed = mesh.geometries.get(index)
    try {
      const buffers = geometryBuffers(state, placed.geometryExpressID, cache)
      if (buffers === undefined) continue
      const chunk = buildChunk(state, mesh.expressID, placed, buffers)
      if (chunk !== undefined) out.push(chunk)
    } catch (error) {
      pushDiagnostic(
        state,
        'geometry.chunk-failed',
        `构件 #${elementId} 的几何片段 ${placed.geometryExpressID} 提取失败：${describeError(error)}`,
        'error',
      )
    }
  }
}

interface PlacedGeometryLike {
  readonly geometryExpressID: number
  readonly geomType: number
  readonly flatTransformation: ArrayLike<number>
  readonly hasColor: boolean
  readonly color: { readonly x: number; readonly y: number; readonly z: number; readonly w: number }
}

interface GeometryBuffers {
  vertexData: Float32Array
  indexData: Uint32Array
}

/**
 * 取一个 geometryExpressID 的局部几何，**复制**出 WASM 内存。
 *
 * 为什么必须复制：`GetVertexArray` 返回的是 WASM heap 上的视图，`GetGeometry`
 * 对象 delete 之后指针失效；不复制就可能在后续内存增长时读到脏数据。
 *
 * 为什么缓存由调用方按批次清空：同一 geometryExpressID 常被多个构件共享
 * （标准层、重复门窗），批内复用能省掉重复拷贝；跨批保留则会把 ~110 MB 的
 * 局部顶点常驻在堆里（大模型实测），而跨批重读只是 web-ifc 内部缓存上的一次
 * 内存拷贝，远比常驻内存划算。
 */
function geometryBuffers(
  state: SessionState,
  geometryExpressID: number,
  cache: Map<number, GeometryBuffers>,
): GeometryBuffers | undefined {
  const cached = cache.get(geometryExpressID)
  if (cached !== undefined) return cached

  let geometry
  try {
    geometry = state.api.GetGeometry(state.modelID, geometryExpressID)
  } catch (error) {
    pushDiagnostic(
      state,
      'geometry.get-failed',
      `几何 ${geometryExpressID} 读取失败：${describeError(error)}`,
      'error',
    )
    return undefined
  }

  try {
    const buffers: GeometryBuffers = {
      vertexData: new Float32Array(
        state.api.GetVertexArray(geometry.GetVertexData(), geometry.GetVertexDataSize()),
      ),
      indexData: new Uint32Array(
        state.api.GetIndexArray(geometry.GetIndexData(), geometry.GetIndexDataSize()),
      ),
    }
    cache.set(geometryExpressID, buffers)
    return buffers
  } catch (error) {
    pushDiagnostic(
      state,
      'geometry.read-failed',
      `几何 ${geometryExpressID} 的顶点/索引读取失败：${describeError(error)}`,
      'error',
    )
    return undefined
  } finally {
    // IfcGeometry 是 WASM 对象，必须显式 delete，否则反复打开文件会泄漏。
    geometry.delete()
  }
}

function buildChunk(
  state: SessionState,
  expressID: number,
  placed: PlacedGeometryLike,
  buffers: GeometryBuffers,
): IfcMeshChunk | undefined {
  if (placed.geomType !== GEOM_TRIANGLES) {
    pushDiagnostic(
      state,
      'geometry.unsupported-representation',
      `构件 #${expressID} 的几何 ${placed.geometryExpressID} 不是三角网格（geomType ${placed.geomType}），已跳过；M0 只渲染实体/面。`,
      'warning',
    )
    return undefined
  }

  const matrix = Array.from(placed.flatTransformation)
  if (matrix.length !== 16 || !matrix.every((component) => Number.isFinite(component))) {
    pushDiagnostic(
      state,
      'geometry.invalid-transform',
      `构件 #${expressID} 的几何 ${placed.geometryExpressID} 变换矩阵非法（长度 ${matrix.length}），已跳过。`,
      'error',
    )
    return undefined
  }

  const { vertexData, indexData } = buffers

  const stride = vertexData.length % 6 === 0 ? 6 : vertexData.length % 3 === 0 ? 3 : 0
  if (stride === 0) {
    pushDiagnostic(
      state,
      'geometry.invalid-vertices',
      `构件 #${expressID} 的几何 ${placed.geometryExpressID} 顶点数据长度 ${vertexData.length} 不是 3/6 的倍数，已跳过。`,
      'error',
    )
    return undefined
  }
  if (indexData.length === 0 || indexData.length % 3 !== 0) {
    pushDiagnostic(
      state,
      'geometry.invalid-indices',
      `构件 #${expressID} 的几何 ${placed.geometryExpressID} 索引数量 ${indexData.length} 不是非零 3 的倍数，已跳过。`,
      'error',
    )
    return undefined
  }

  const vertexCount = vertexData.length / stride
  for (const index of indexData) {
    if (index >= vertexCount) {
      pushDiagnostic(
        state,
        'geometry.invalid-indices',
        `构件 #${expressID} 的几何 ${placed.geometryExpressID} 索引 ${index} 超出顶点数 ${vertexCount}，已跳过。`,
        'error',
      )
      return undefined
    }
  }

  const positions = new Float32Array(vertexCount * 3)
  const normals = stride === 6 ? new Float32Array(vertexCount * 3) : undefined
  const m = (index: number): number => matrix[index] ?? 0
  const maxAbs = Math.max(
    Math.abs(m(12)),
    Math.abs(m(13)),
    Math.abs(m(14)),
    Math.abs(m(0)),
    Math.abs(m(5)),
    Math.abs(m(10)),
  )
  const largeCoordinateReported = state.geometry.largeCoordinateReported
  if (maxAbs > LARGE_COORDINATE_LIMIT && !largeCoordinateReported.has(String(expressID))) {
    largeCoordinateReported.add(String(expressID))
    pushDiagnostic(
      state,
      'geometry.large-coordinates',
      `构件 #${expressID} 的坐标绝对值约 ${Math.round(maxAbs)} m，M0 原样返回、不重定原点；M2 再做场地原点归一（ADR-0058 §6）。`,
      'warning',
    )
  }

  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const offset = vertex * stride
    const x = vertexData[offset] ?? 0
    const y = vertexData[offset + 1] ?? 0
    const z = vertexData[offset + 2] ?? 0
    const target = vertex * 3
    positions[target] = m(0) * x + m(4) * y + m(8) * z + m(12)
    positions[target + 1] = m(1) * x + m(5) * y + m(9) * z + m(13)
    positions[target + 2] = m(2) * x + m(6) * y + m(10) * z + m(14)

    if (normals !== undefined) {
      const nx = vertexData[offset + 3] ?? 0
      const ny = vertexData[offset + 4] ?? 0
      const nz = vertexData[offset + 5] ?? 1
      // 只旋转不平移；单位换算对法线是均匀缩放，归一化即可。
      const rx = m(0) * nx + m(4) * ny + m(8) * nz
      const ry = m(1) * nx + m(5) * ny + m(9) * nz
      const rz = m(2) * nx + m(6) * ny + m(10) * nz
      const length = Math.hypot(rx, ry, rz)
      if (length > 0 && Number.isFinite(length)) {
        normals[target] = rx / length
        normals[target + 1] = ry / length
        normals[target + 2] = rz / length
      }
    }
  }

  const chunk: IfcMeshChunk = {
    elementId: String(expressID),
    positions,
    indices: new Uint32Array(indexData),
  }
  if (normals !== undefined) chunk.normals = normals
  if (placed.hasColor) {
    chunk.color = [placed.color.x, placed.color.y, placed.color.z]
  }
  return chunk
}

/** 超过 100 km 就认为落在"场地坐标系"里，不是局部坐标。 */
const LARGE_COORDINATE_LIMIT = 100_000

// ── 会话实现 ────────────────────────────────────────────────────────

class WebIfcSession implements IfcSession {
  private readonly state: SessionState

  constructor(state: SessionState) {
    this.state = state
  }

  summary(): IfcSummary {
    this.assertOpen()
    return this.state.summaryValue
  }

  /**
   * 空间树。`metadata:false` 会话返回空占位节点（`id:'0'`, `kind:'other'`,
   * `children:[]`）——这类会话不提供元数据，调用方应先看 `summary()` 与几何。
   */
  tree(): IfcSpatialNode {
    this.assertOpen()
    return this.state.treeValue
  }

  /** 构件分页。`metadata:false` 会话恒为 `[]`（不建构件列表）。 */
  elements(offset?: number, limit?: number): readonly IfcElement[] {
    this.assertOpen()
    return paginate(this.state.elementList, offset, limit)
  }

  /** 按 expressID/GUID 查构件。`metadata:false` 会话恒为 `undefined`。 */
  element(id: string): IfcElement | undefined {
    this.assertOpen()
    const key = id.trim()
    if (key === '') return undefined
    return this.state.elementByExpress.get(key) ?? this.state.elementByGuid.get(key)
  }

  /** 构件属性集。`metadata:false` 会话恒为 `[]`（不建 GUID/属性索引）。 */
  properties(id: string): readonly IfcPropertySet[] {
    this.assertOpen()
    const element = this.element(id)
    if (element === undefined) return []
    return propertySetsFor(this.state, element)
  }

  geometry(offset?: number, limit?: number): readonly IfcMeshChunk[] {
    this.assertOpen()
    // 只读缓存：绝不在这里触发三角化。M0/M1 的"第一次 geometry() 跑完整模型"
    // 语义被 streamGeometry() 取代，读接口保持 O(limit)。
    return paginate(this.state.geometry.chunks, offset, limit)
  }

  /**
   * 逐批三角化并把 chunk 逐个 yield 给消费者。
   *
   * 生成器在 `yield` 处暂停：消费者取走一个 chunk 才继续下一批。因此
   * HTTP/Worker 侧消费得慢时，WASM 也不会无限往前跑（背压），内存上界约为
   * "已产出 chunk + 当前批次"。
   *
   * `options.partition`（M3-L；M3-L2 起支持 `weights`）只把产品列表筛一遍，
   * 之后的批次循环、跳过规则、诊断与单分区**逐行相同**——这是"分区结果与
   * 单进程等价"的保证。
   *
   * 分区流与普通流的两个语义差别（都是"合并由宿主负责"的直接后果）：
   *  - **不写会话缓存**：chunk 只 yield 给调用方，`geometry()/geometryStatus()`
   *    仍然反映"这个会话自己的缓存"（分区模式下恒为空）；合并结果在宿主的
   *    合并会话里。避免同一份几何在 Worker 与合并器里各存一份。
   *  - **可按分区多次调用**：主 Worker 除了自己的第 0 分区，还可能要给崩溃的
   *    辅助 Worker 补做别的分区；"单消费者"限制只针对那条写缓存的普通流。
   */
  async *streamGeometry(options?: {
    readonly partition?: IfcGeometryPartition
  }): AsyncIterable<IfcMeshChunk> {
    this.assertOpen()
    const state = this.state
    const stream = state.geometry
    const partition = options?.partition
    if (partition !== undefined) assertValidPartition(partition)
    const partitioned = partition !== undefined
    if (!partitioned) {
      if (stream.started || stream.complete) {
        throw new IfcParseError(
          '这个会话的几何流已经启动过；流只能由一个消费者启动一次，后续请用 geometry() 读缓存、geometryStatus() 看进度。',
          'geometry-already-streaming',
        )
      }
      stream.started = true
      stream.startedAt = Date.now()
    }
    /** 普通流：产出即进会话缓存（`geometry()` 读的就是它）。分区流：只 yield。 */
    const emit = (chunk: IfcMeshChunk): void => {
      if (partitioned) return
      stream.chunks.push(chunk)
      stream.vertexCount += chunk.positions.length / 3
      stream.triangleCount += chunk.indices.length / 3
    }

    try {
      const all = geometryProductIDs(state)
      const expressIDs = partition === undefined ? all : selectPartitionIds(all, partition)
      if (expressIDs.length === 0) {
        if (partition !== undefined) {
          // 分区模式下的空分区有两种来源：整个模型没有可三角化的产品（枚举失败
          // 或全是空间容器），或产品数比分区数少。两种都不能在这里悄悄退回
          // `triangulateAll`——那会让 N 个进程各自产出全量几何，合并后是 N 份。
          // 前一种由宿主协调器识别（主 Worker 发现全量列表为空就改用不分区的
          // 兜底流，并通知宿主终止辅助 Worker），后一种正常结束即可。
          return
        }
        // 极端文件（没有 IfcProduct / WASM 枚举失败）退回全量三角化。
        for (const chunk of triangulateAll(state)) {
          emit(chunk)
          yield chunk
        }
        return
      }

      let batchSize = GEOMETRY_FIRST_BATCH
      // 注意：游标必须由 `batch.length` 推进，不能用 `start += batchSize`——
      // batchSize 每轮翻倍，用旧的/新的 batchSize 推进都会跳批（实测漏掉 224 堵墙）。
      let start = 0
      while (start < expressIDs.length) {
        // 会话在流式过程中被关掉：停止产出，让消费者自然结束。
        if (state.closed) return
        const batch = expressIDs.slice(start, start + batchSize)
        start += batch.length
        const built: IfcMeshChunk[] = []
        try {
          state.api.StreamMeshes(
            state.modelID,
            batch,
            (mesh) => collectMesh(state, mesh, built),
            true,
          )
        } catch (error) {
          // 单批失败不中断整条流：与 M0 一致，坏几何记诊断、继续后面的批次。
          pushDiagnostic(
            state,
            'geometry.stream-failed',
            `几何批次 [${start}, ${start + batch.length}) 三角化中断：${describeError(error)}；已继续后续批次。`,
            'error',
          )
        }
        for (const chunk of built) {
          emit(chunk)
          // 这里就是背压点：消费者不取下一个，批次循环不会继续。
          yield chunk
        }
        batchSize = Math.min(GEOMETRY_MAX_BATCH, batchSize * 2)
      }
    } finally {
      if (!partitioned) {
        stream.finishedAt = Date.now()
        stream.complete = true
      }
    }
  }

  geometryStatus(): IfcGeometryStatus {
    this.assertOpen()
    const stream = this.state.geometry
    const elapsedMs =
      stream.startedAt === undefined
        ? 0
        : (stream.finishedAt ?? Date.now()) - stream.startedAt
    return {
      ready: stream.chunks.length > 0,
      cached: stream.chunks.length,
      complete: stream.complete,
      ...(stream.startedAt === undefined
        ? {}
        : {
            stats: {
              chunkCount: stream.chunks.length,
              vertexCount: stream.vertexCount,
              triangleCount: stream.triangleCount,
              elapsedMs,
              complete: stream.complete,
            },
          }),
    }
  }

  /**
   * 需要三角化的产品 expressID（稳定顺序）。不触发三角化。
   *
   * 宿主用它给分区流的每个 chunk 算"全局产品序号"排序键（见
   * `partition.ts` 的 `productOrdinalMap`），从而把 N 个分区的产物归并成与
   * 单进程一致的顺序。
   */
  geometryProductIDs(): readonly number[] {
    this.assertOpen()
    const stream = this.state.geometry
    if (stream.productIds === undefined) stream.productIds = geometryProductIDs(this.state)
    return stream.productIds
  }

  primeProperties(): void {
    this.assertOpen()
    // metadata:false 会话不提供属性（也没有构件索引），预建索引无从谈起；显式
    // 空操作，而不是悄悄建一份"查不到元素"的索引。
    if (!this.state.metadata) return
    // 幂等：已经有索引就直接返回。宿主用 setImmediate 调它，把 1.4 s 的
    // IFCRELDEFINESBYPROPERTIES 遍历挪出"用户第一次点构件"的关键路径。
    ensurePropertyIndex(this.state)
  }

  diagnostics(): readonly IfcDiagnostic[] {
    this.assertOpen()
    return this.state.diagnosticsList
  }

  close(): void {
    if (this.state.closed) return
    this.state.closed = true
    try {
      this.state.api.CloseModel(this.state.modelID)
    } catch {
      // 释放失败无补救手段；关闭语义"尽力而为"，不能让调用方崩在收尾上。
    }
  }

  private assertOpen(): void {
    if (this.state.closed) {
      throw new IfcParseError('IFC 会话已关闭，不能再读取数据。', 'session-closed')
    }
  }
}

// ── 行读取 / 类型守卫 ───────────────────────────────────────────────

type IfcLine = Record<string, unknown> & { expressID: number; type: number }

function readLine(state: SessionState, expressID: number): IfcLine | undefined {
  try {
    const raw: unknown = state.api.GetLine(state.modelID, expressID, false)
    return isIfcLine(raw) ? raw : undefined
  } catch {
    return undefined
  }
}

function isIfcLine(value: unknown): value is IfcLine {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record.expressID === 'number' && typeof record.type === 'number'
}

/** 取 expressID 类型的引用（web-ifc 非 flatten 模式下是 `{ value, type }`）。 */
function refId(value: unknown): number | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const raw = (value as Record<string, unknown>).value
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : undefined
}

function refIds(value: unknown): number[] {
  if (Array.isArray(value)) {
    const ids: number[] = []
    for (const item of value) ids.push(...refIds(item))
    return ids
  }
  const id = refId(value)
  return id === undefined ? [] : [id]
}

/** IfcLabel / IfcIdentifier / IfcText 等字符串型属性。 */
function stringValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (typeof value !== 'object' || value === null) return undefined
  const raw = (value as Record<string, unknown>).value
  return typeof raw === 'string' ? raw : undefined
}

function lineIds(state: SessionState, typeName: string): number[] {
  const typeID = state.typeIds.get(typeName)
  if (typeID === undefined) return []
  try {
    return Array.from(state.api.GetLineIDsWithType(state.modelID, typeID))
  } catch {
    return []
  }
}

function pushDiagnostic(
  state: SessionState,
  code: string,
  message: string,
  severity: IfcDiagnostic['severity'],
): void {
  // 同一 code + 同一 message 只留一条；构件 id 在 message 里，天然按构件去重。
  const key = `${code}\u0000${message}`
  if (state.diagnosticKeys.has(key)) return
  state.diagnosticKeys.add(key)
  state.diagnosticsList.push({ code, message, severity })
}

function paginate<T>(items: readonly T[], offset?: number, limit?: number): readonly T[] {
  const start = offset === undefined || !Number.isFinite(offset) ? 0 : Math.max(0, Math.trunc(offset))
  if (limit === undefined || !Number.isFinite(limit)) return items.slice(start)
  return items.slice(start, start + Math.max(0, Math.trunc(limit)))
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
