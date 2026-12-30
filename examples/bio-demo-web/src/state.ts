/**
 * `GET /api/state?workspace=` 的**响应构造**（与 HTTP 分开，便于直接测试）。
 *
 * ## 为什么下发**完整**文档（`projectDocument`）
 *
 * 结构工作台的面板（模型树 / 属性 / 荷载 / 底栏表格）读的是
 * `ctx.structAnalysis` 里的**文档**，而浏览器拿不到进程内对象：它只有快照
 * （`/api/struct/state`）。快照的前提是工作台已经 `open()` 过一份文档，
 * 而打开文档的唯一入口 `POST /api/struct/open` 要的是**完整 `ProjectDocument`**。
 *
 * `/api/state` 原本只给摘要（`formatVersion` / `name` / `guid`），这足以让界面
 * 显示"算的是哪份文档"，却**不足以**把文档交给工作台打开——摘要不是文档，
 * 补字段也没有意义。所以这里新增 `projectDocument`，与摘要并列：
 *
 *  | 字段 | 用途 |
 *  |---|---|
 *  | `document` | 显示用摘要：版本、名称 |
 *  | `projectDocument` | 打开用正文：原样可被 `POST /api/struct/open` 接受 |
 *
 * **不把摘要换成正文**：`document` 是既有客户端（视口 / 状态栏）读的形状，
 * 换掉字段类型会让"旧客户端读一个几 KB 的对象当摘要"。新增字段是加法，
 * 老消费者不受影响。
 *
 * ## 唯一数据来源：`resolveCurrentDocument()`
 *
 * 几何**不再**无条件来自演示夹具，而是由 `resolveCurrentDocument` 决定：
 * 工作台打开了**当前工作区**的文档就用它，否则才退回该工作区的夹具。
 * 生成 105 构件的框架后，树 / 表 / 画布读的就是同一份文档——这正是
 * "画布还停在旧门式刚架"那个缺陷的修法。
 *
 * 响应里的 `origin` 把这次用的是哪一份标出来（`'workbench'` / `'fixture'`），
 * 前端与调试不必靠猜。
 *
 * ## 为什么正文要逐字段先过一遍
 *
 * 响应是**传输边界**：`props` 在 IR 里是 `Record<string, unknown>`（派生规则
 * 可以放任意附加属性），直接透出会让 `b` / `bDir` 这类界面要用的字段变成
 * `unknown`，客户端只好自己猜类型。这里把"界面要用的四个属性"规范成
 * 明确类型，其余字段（截面 / 材料定义、荷载、阶段）保持文档原样。
 *
 * 与 `/api/solve` 不同：这里**不求解、不打开工作台**。`resolveCurrentDocument`
 * 只做版本门 + 派生一次（显示用 IR），打开动作由调用方按用户操作触发。
 */

import type { AnalysisModel, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { deriveAnalysisModelV8 } from '@building-in-one/bio-struct-model'
import type { DerivationResult } from '@building-in-one/bio-struct-model'

import { definitionSummariesOf, sectionMaterialName } from './struct-v8.ts'
import type { MaterialSummary, SectionSummary } from './struct-v8.ts'

import type {
  DocumentOrigin,
  DocumentSession,
  ResolvedDocument,
  WorkbenchDocumentContext,
} from './current-document.ts'
import { readWorkbenchRevision, resolveCurrentDocument } from './current-document.ts'
import type { WorkspaceInfo } from './model.ts'
import type { WorkspaceProjectResolver } from './workspace-roots.ts'

/**
 * 传输层的构件行（与 `AnalysisElement` 的一对一投影）。
 *
 * 一根变截面 / 被细分加载的构件会派生多个单元：`id` 是**文档构件 id**，
 * `elementId` 是**单元 id**。界面按构件选、按单元查端力，两个 id 都要给。
 */
export interface StateMember {
  /** 文档构件 id（选中、属性面板用）。 */
  readonly id: number
  /** 派生出的单元 id（`db` 里 `element.nodes` 对应的那个）。 */
  readonly elementId: number
  readonly type: string
  /** 截面 / 材料的**名称**（文档里是 id 引用，显示需要名称）。 */
  readonly section: string
  readonly material: string
  /**
   * 单元端点节点 id（`[i, j, ...]`；板/墙单元是角点）。
   *
   * **坐标不在这里**：端点坐标已经随 `nodes[].coords` 下发过一次，10 万构件
   * 每行再带一份 `from`/`to` 是纯重复载荷（`huge` 基准实测 JSON 36.9 → 33.1 MB）。
   * 客户端在几何入口一次遍历补回
   * （`bio-plugin-struct/client/state-members.js` 的 `hydrateStateMembers`）。
   */
  readonly nodeIds: readonly number[]
  /** 截面宽 / 高（米）：派生 props 给出时直接用，缺省时视口回文档截面查。 */
  readonly b: number
  readonly h: number
  /**
   * 派生 props 里的截面 id（v8 字符串，如 `sec-1`）。
   *
   * 普通常截面构件与文档成员同 id；变截面构件每段 props 的 `sectionId`
   * 可能只是区间起点（插值截面的 id 复用了它），所以视口按文档 `taper`
   * 的桩号重新取段中点截面，不盲信这个字段。
   */
  readonly sectionId?: string
  /**
   * 截面宽方向（派生局部 y / 内核 y，**已含 beta**）。
   *
   * 缺省为空数组而不是世界 `[0,1,0]`：视口会用与内核同式的默认基补，
   * 水平梁的默认宽向是 Y、竖向构件是 X，方向不能混。
   */
  readonly bDir: readonly number[]
  /** 截面高方向（派生局部 z / 内核 z，已含 beta）；缺省时由 `axis × bDir` 得到。 */
  readonly hDir?: readonly number[]
  /**
   * 端部刚臂偏移（全局坐标、米）：派生 `props.offI/offJ` 的转写。
   *
   * 文档载入时视口优先读 `DocumentMember.offsets`（权威）；这里只在只有
   * 派生几何快照时兜底，保证“节点 → 端面”的偏移不静默丢失。
   */
  readonly offI?: readonly number[]
  readonly offJ?: readonly number[]
}

/** 显示用文档摘要（v7）。 */
export interface StateDocumentSummary {
  readonly formatVersion: number
  readonly name: string
  readonly guid: string
}

/** `GET /api/state` 的完整响应体。 */
export interface StateResponse {
  readonly workspace: WorkspaceInfo
  /**
   * 这次响应的几何**从哪来**：
   *  - `'workbench'`：结构工作台当前文档（生成/编辑后的模型）；
   *  - `'fixture'`：该工作区的演示夹具（工作台没有打开它，或打开的是别的文档）。
   *
   * 前端/调试据此判断"画布与面板是不是同一份文档"，不用再猜。
   */
  readonly origin: DocumentOrigin
  /** 显示用摘要。 */
  readonly document: StateDocumentSummary
  /**
   * 打开用正文（**v8 文档**，joints 一等实体）：可**原样**放进
   * `POST /api/struct/open` 的 `document` 字段。
   *
   * Phase 7b 起显示路径硬切 v8：`joints` / `members[].joints` /
   * `joints[].support` / `joints[].csys` / `groups[].jointIds` 是几何、支座与局部系
   * 的唯一表达（ADR-0057），不再下发
   * `points` / `corners` / `vertices` / `isolatedNodes` / `target{member,end}`。
   * 编辑端点本阶段仍收 v6 形状，但**读路径**不再经过 `toV6View` 投影
   * （投影会丢掉 `interiorJoints`）。
   */
  readonly projectDocument: ProjectDocumentV8
  readonly dofs: number
  readonly nodes: readonly (AnalysisModel['nodes'][number] & {
    readonly isJoint: boolean
    readonly index: number
  })[]
  readonly members: readonly StateMember[]
  readonly restraints: AnalysisModel['restraints']
  readonly loadCases: readonly string[]
  readonly combinations: readonly string[]
  /**
   * 截面摘要（v8：三族合集，含 parts 摘要 + 框架截面的派生量）。
   *
   * 与 `projectDocument` 并列而不是替代：正文是打开 / 编辑用的唯一真相，
   * 摘要只是让**属性面板 / 材料表**不必自己再解析 parts。派生量由 parts 现算
   * （不持久化，ADR-0059 §4），算不出来时该键省略（界面显示 `—`）。
   */
  readonly sectionSummaries: readonly SectionSummary[]
  /** 材料摘要（工程单位：E MPa、density kN/m³、强度 MPa），同样只供显示。 */
  readonly materialSummaries: readonly MaterialSummary[]
  /**
   * 派生失败原因（内容层 error，或荷载导荷几何不连续等派生期错误）。
   *
   * 出现时 `dofs = 0`（无可用分析结果）、`projectDocument` 仍是完整文档。
   * 若结构骨架本身可派生，`nodes`/`members` 仍提供**仅供视口显示的骨架几何**
   * （`displayGeometryFallback: true`，跳过荷载导荷切分）；骨架也无法派生时
   * `nodes`/`members` 为空。求解路径不经过本响应，仍会显式拒绝派生失败文档。
   * 没有错误时不出现该键（旧响应逐位不变）。
   */
  readonly derivationError?: string
  /** 仅当 `derivationError` 存在且本响应提供骨架兜底显示几何时为 `true`。 */
  readonly displayGeometryFallback?: boolean
}

/** 端点级的上下文：工作台出口 + 会话归属（测试可缺省）。 */
export interface StateContext {
  readonly workbench?: WorkbenchDocumentContext
  readonly session?: DocumentSession
  /**
   * 磁盘项目访问面：旧调用可以是 default 根路径（只认 `fs:`），服务端传的是
   * 认识全部根的解析器；夹具路径不需要。
   */
  readonly workspaceRoot?: string | WorkspaceProjectResolver
}

/** `props[key]` 读成有限数字；缺失 / 形状不对时用 `fallback`。 */
function propNumber(props: Readonly<Record<string, unknown>>, key: string, fallback: number): number {
  const value = props[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** `props[key]` 读成字符串；缺失 / 形状不对时给空串（界面显示 `—`）。 */
function propText(props: Readonly<Record<string, unknown>>, key: string): string {
  const value = props[key]
  return typeof value === 'string' ? value : ''
}

/** `props[key]` 读成数字数组；缺失 / 形状不对时给 `fallback`（不把坏值当方向）。 */
function propVector(
  props: Readonly<Record<string, unknown>>,
  key: string,
  fallback: readonly number[],
): readonly number[] {
  const value = props[key]
  if (!Array.isArray(value)) return fallback
  const numbers = value.filter((item): item is number => typeof item === 'number' && Number.isFinite(item))
  // 方向向量必须是 3 个分量：缺分量时补 0 会把"退化方向"伪装成有效朝向。
  return numbers.length === 3 ? numbers : fallback
}

/**
 * 单元 id → 构件 id 的反查表。
 *
 * 原实现是"每个单元扫一遍 `memberToElements` 再对数组 `includes`"，即
 * O(单元数 × 构件数)：9800 构件的网架一次 `/api/state` 因此要 25 s 以上
 * （p69 实测；见 `docs/ui-mockups/real/p69-open-perf.md`）。这里一次性反向
 * 写入，之后每单元 O(1)。
 *
 * **先到先得**：同一单元被两根构件声明时，保留映射表插入序里靠前的那个——
 * 与原先 `.find()` 取第一个命中的语义一致（畸形文档上的既有行为不能变）。
 */
export function indexMemberByElement(
  memberToElements: ReadonlyMap<number, readonly number[]>,
): ReadonlyMap<number, number> {
  const byElement = new Map<number, number>()
  for (const [memberId, elementIds] of memberToElements) {
    for (const elementId of elementIds) {
      if (!byElement.has(elementId)) byElement.set(elementId, memberId)
    }
  }
  return byElement
}

/**
 * 派生 IR → 传输层的构件行（`/api/state.members` 的唯一构造点）。
 *
 * 单独成函数，是为了让"反查只遍历一次映射表"能被测试**确定性地计数**
 * （见 `state.test.ts`）——退回逐单元扫表的写法不会报错，只会让打开慢几十秒，
 * 光靠输出断言看不出来。
 */
export function buildStateMembers(
  analysis: AnalysisModel,
  memberToElements: ReadonlyMap<number, readonly number[]>,
  document?: ProjectDocumentV8,
): readonly StateMember[] {
  const memberIdByElement = indexMemberByElement(memberToElements)
  // 截面 id → 参考材料名（v8 材料在截面 parts / SolidSection 里，构件没有
  // materialId；派生 props 也不写材料名）。只在给了文档时建一次。
  const materialBySection = new Map<string, string>()
  if (document !== undefined) {
    for (const section of document.frameSections) {
      materialBySection.set(section.id, sectionMaterialName(section, document.materials))
    }
    for (const section of document.surfaceSections) {
      materialBySection.set(section.id, sectionMaterialName(section, document.materials))
    }
    for (const section of document.solidSections) {
      materialBySection.set(section.id, sectionMaterialName(section, document.materials))
    }
  }
  return analysis.elements.map((element) => {
    // 变截面构件按段派生：一根构件对应多个单元，这里反查"这个单元属于哪根构件"。
    // 找不到映射时退回 `element.id`：与既有行为一致，且 `null` 会让底栏整行失去 id。
    const memberId = memberIdByElement.get(element.id) ?? element.id
    const props = element.props ?? {}
    const rawSectionId = props['sectionId']
    const sectionId = typeof rawSectionId === 'string' && rawSectionId.length > 0 ? rawSectionId : undefined
    const hDir = propVector(props, 'hDir', [])
    const offI = propVector(props, 'offI', [])
    const offJ = propVector(props, 'offJ', [])
    return {
      id: memberId,
      elementId: element.id,
      type: element.type,
      section: propText(props, 'section'),
      material: sectionId === undefined ? '' : (materialBySection.get(sectionId) ?? ''),
      nodeIds: element.nodes,
      b: propNumber(props, 'b', 0),
      h: propNumber(props, 'h', 0),
      // 空数组 = “派生没给”，由视口用与内核同式的默认基补；不要填世界 [1,0,0]。
      bDir: propVector(props, 'bDir', []),
      ...(sectionId === undefined ? {} : { sectionId }),
      ...(hDir.length === 3 ? { hDir } : {}),
      ...(offI.length === 3 ? { offI } : {}),
      ...(offJ.length === 3 ? { offJ } : {}),
    }
  })
}

/**
 * 一个工作区的 `/api/state` 响应。
 *
 * `cache` 给出时按 `(工作区, 文档修订号)` 复用**整份响应对象**：同一 revision
 * 的重复请求（首屏宿主 + 视口各拉一次、刷新、轮询）连 100k 行构件表都不再拼。
 * 只有工作台文档路径带 revision，夹具 / 纯磁盘项目每次都现算（夹具每次
 * `buildWorkspace` 都会生成新 guid，缓存会把旧正文发出去）。
 *
 * @throws 未知工作区（`UnknownWorkspaceError`）、工作台文档无法派生时抛出；
 *         由 HTTP 层分别转成 400 / 500，消息原样透出（不做笼统包装）。
 */
/**
 * 给每个派生结点打上"是不是文档节点"的标记（见 `buildStateResponse` 里的说明）。
 *
 * 抽成独立函数是为了能直接单测：视口把结点画成可点方块，派生结点（`an:<n>`）
 * 绝不能冒充 joint。`isJoint` 只影响**显示**，`nodes` 数组本身不裁剪——
 * 变形 / 包围盒 / 拾取都按完整结点列表索引。
 */
export function annotateJointNodes(
  nodes: readonly { readonly id: number; readonly coords: readonly [number, number, number] }[],
  document: { readonly joints: readonly { readonly id: number }[] },
): readonly {
  readonly id: number
  readonly coords: readonly [number, number, number]
  readonly isJoint: boolean
  /**
   * Result arrays are indexed by node order (`nodeIndex * dofs`), not by the
   * document/joint id. Keep the order on the wire so the client never has to
   * guess `id - 1` when v8 node ids are joint ids (e.g. 9000002).
   */
  readonly index: number
}[] {
  const jointIds = new Set<number>()
  for (const joint of document.joints) jointIds.add(joint.id)
  return nodes.map((node, index) =>
    jointIds.has(node.id) ? { ...node, isJoint: true, index } : { ...node, isJoint: false, index },
  )
}

export function buildStateResponse(
  workspaceId: string,
  context: StateContext = {},
  cache?: StateResponseCache,
): StateResponse {
  if (cache !== undefined) {
    const revision = readWorkbenchRevision(context.workbench)
    const attributed =
      context.session === undefined ? 'workbench' : context.session.originFor(workspaceId)
    if (revision !== undefined && (context.session === undefined || attributed !== undefined)) {
      const cached = cache.get(workspaceId, revision)
      // 归属可能在同一 revision 内被会话改写（求解路径会 `noteOpened`）：响应里的
      // `origin` 是界面判断"画布与面板是不是同一份文档"的依据，不能发旧值。
      if (cached !== undefined && (attributed === undefined || cached.origin === attributed)) {
        return cached
      }
    }
  }

  const resolved = resolveCurrentDocument(
    context.workbench,
    workspaceId,
    {},
    context.session,
    context.workspaceRoot,
  )
  const response = stateResponseOf(resolved)
  // 只有工作台文档路径带 revision；夹具 / 纯磁盘项目读路径不缓存（见上）。
  if (cache !== undefined && resolved.revision !== undefined) {
    cache.set(workspaceId, resolved.revision, response)
  }
  return response
}

/**
 * `/api/state` 的**响应对象缓存**（键 = 工作区 + 文档修订号）。
 *
 * 为什么不是"只缓存派生结果"：响应还要拼 100k 行构件表与节点表，那本身也是
 * 几十毫秒；同一 revision 的重复请求（首屏宿主 + 视口各拉一次、刷新、轮询）
 * 拿到的是**同一个对象**，拼表一次都不再做。响应内容逐字段与现算一致
 * （它就是现算出来的那一份，只是被留下来复用）。
 */
export interface StateResponseCache {
  get(workspaceId: string, revision: number): StateResponse | undefined
  set(workspaceId: string, revision: number, response: StateResponse): void
  readonly stats: { readonly hits: number; readonly misses: number; readonly builds: number }
  clear(): void
}

/**
 * 建一个 `/api/state` 响应缓存。
 *
 * @param maxEntries 最多保留几个工作区的响应；默认 2（当前打开的工作区 +
 *   刚切走的那个）。响应里的 `projectDocument` 与派生缓存共享同一份文档对象，
 *   所以这里主要是几十 MB 的构件表，不宜无界增长。
 */
export function createStateResponseCache(maxEntries = 2): StateResponseCache {
  const capacity = Math.max(1, Math.floor(maxEntries))
  const entries: { readonly key: string; readonly response: StateResponse }[] = []
  let hits = 0
  let misses = 0
  let builds = 0

  const keyOf = (workspaceId: string, revision: number): string =>
    `${workspaceId}\u0000${String(revision)}`

  return {
    get(workspaceId: string, revision: number): StateResponse | undefined {
      const wanted = keyOf(workspaceId, revision)
      const index = entries.findIndex((entry) => entry.key === wanted)
      if (index === -1) {
        misses += 1
        return undefined
      }
      const [entry] = entries.splice(index, 1)
      if (entry !== undefined) entries.push(entry)
      hits += 1
      return entry?.response
    },
    set(workspaceId: string, revision: number, response: StateResponse): void {
      builds += 1
      const key = keyOf(workspaceId, revision)
      // 同一个键只保留一份：归属变化时重建的响应必须替换旧条目，
      // 否则下一次 `findIndex` 还会先找到旧 origin 的那份。
      const existing = entries.findIndex((entry) => entry.key === key)
      if (existing !== -1) entries.splice(existing, 1)
      entries.push({ key, response })
      while (entries.length > capacity) entries.shift()
    },
    get stats() {
      return { hits, misses, builds }
    },
    clear(): void {
      entries.splice(0)
    },
  }
}

/** `resolveCurrentDocument` 的结果 → 响应体（唯一构造点，缓存与现算共用）。 */
function stateResponseOf(resolved: ResolvedDocument): StateResponse {
  const { document, info } = resolved
  const derived = resolved.derived
  if (derived === undefined) {
    // 读路径降级：文档 + 错误原因。分析与求解在派生修好前不可用（求解读共享
    // `resolveCurrentDocument.derived`，那里仍是 `undefined`，不会拿到这里的兜底 IR）。
    // 工况/组合从**文档**取名字（不依赖 IR），树/表格仍可编辑。
    const loadCases = (Array.isArray(document.loadCases) ? document.loadCases : [])
      .map((item) => (item !== null && typeof item === 'object' ? String(item.name ?? '') : ''))
      .filter((name) => name !== '')
    const combinations = (Array.isArray(document.loadCombinations) ? document.loadCombinations : [])
      .map((item) => (item !== null && typeof item === 'object' ? String(item.name ?? '') : ''))
      .filter((name) => name !== '')
    const skeleton = deriveSkeletonForDisplay(document)
    if (skeleton !== undefined) {
      // 面导荷 / 温度等荷载相关派生失败不应把 2.6 万根骨架杆件也从三维视图抹掉：
      // 用不引用工况的同文档副本派生纯骨架几何仅供视口绘制与缩放到全部；
      // `dofs` 仍为 0、`derivationError` 原样下发，避免任何把骨架当分析结果读的错觉。
      return {
        workspace: info,
        origin: resolved.origin,
        document: {
          formatVersion: document.formatVersion,
          name: document.name,
          guid: document.guid,
        },
        projectDocument: resolved.document,
        dofs: 0,
        nodes: annotateJointNodes(skeleton.model.nodes, resolved.document),
        members: buildStateMembers(skeleton.model, skeleton.memberToElements, resolved.document),
        restraints: skeleton.model.restraints,
        loadCases,
        combinations,
        ...definitionSummariesOf(resolved.document),
        derivationError: resolved.derivationError ?? '文档无法派生',
        displayGeometryFallback: true,
      }
    }
    return {
      workspace: info,
      origin: resolved.origin,
      document: {
        formatVersion: document.formatVersion,
        name: document.name,
        guid: document.guid,
      },
      projectDocument: resolved.document,
      dofs: 0,
      nodes: [],
      members: [],
      restraints: [],
      loadCases,
      combinations,
      ...definitionSummariesOf(resolved.document),
      derivationError: resolved.derivationError ?? '文档无法派生',
    }
  }
  const analysis = derived.model

  /**
   * 哪些派生结点**同时是文档节点**（`joints[]`）。
   *
   * v7 的派生结点编号有两类：文档节点直接复用 joint id；构件细分 / 导荷折点走
   * `an:<n>` 命名空间（从 `maxJointId + 1` 起）。视口把结点画成可点的方块，
   * 若不区分，给一根构件设 `segments: 4` 就会在杆上多出 3 个"节点"——用户会
   * 以为新建了 joint（实际文档里一个都没多）。所以下发时打显式标记，视口只把
   * `isJoint: true` 的画成节点标记；派生结点仍留在 `nodes` 里（变形 / 拾取 /
   * 包围盒需要完整列表，索引不能少）。
   */
  const nodes = annotateJointNodes(analysis.nodes, resolved.document)

  const members = buildStateMembers(analysis, derived.memberToElements, resolved.document)

  return {
    workspace: info,
    origin: resolved.origin,
    document: {
      formatVersion: document.formatVersion,
      name: document.name,
      guid: document.guid,
    },
    projectDocument: resolved.document,
    dofs: analysis.dofs,
    nodes,
    members,
    restraints: analysis.restraints,
    loadCases: (analysis.cases ?? []).map((item) => item.name),
    combinations: (analysis.combinations ?? []).map((item) => item.name),
    ...definitionSummariesOf(resolved.document),
  }
}

/** 仅供 `/api/state` 降级显示用的骨架派生（不读共享派生缓存、不写共享缓存）。 */
function deriveSkeletonForDisplay(document: ProjectDocumentV8): DerivationResult | undefined {
  try {
    return deriveAnalysisModelV8(
      { ...document, loadCases: [], loadCombinations: [] },
      undefined,
      { skipValidation: true },
    )
  } catch {
    return undefined
  }
}
