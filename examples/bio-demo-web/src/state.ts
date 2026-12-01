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
 *  | `document` | 显示用摘要：版本、名称、`migratedFrom`（ADR-0020 §五） |
 *  | `projectDocument` | 打开用正文：原样可被 `POST /api/struct/open` 接受 |
 *
 * **不把摘要换成正文**：`document` 是既有客户端（视口 / 状态栏）读的形状，
 * 换掉字段类型会让"旧客户端读一个几 KB 的对象当摘要"。新增字段是加法，
 * 老消费者不受影响。
 *
 * ## 唯一数据来源：`currentDocument()`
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

import type { AnalysisModel, AnalysisNode, ProjectDocument } from '@building-in-one/bio-struct-analysis'

import type {
  DocumentOrigin,
  DocumentSession,
  WorkbenchDocumentContext,
} from './current-document.ts'
import { resolveCurrentDocument } from './current-document.ts'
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
  readonly from: readonly number[]
  readonly to: readonly number[]
  readonly nodeIds: readonly number[]
  /** 截面宽 / 高（米）：派生 props 给出时直接用，缺省时视口回文档截面查。 */
  readonly b: number
  readonly h: number
  /**
   * 派生 props 里的截面 id（`sectionId`）。
   *
   * 普通常截面构件与文档成员同 id；变截面构件每段 props 的 `sectionId`
   * 可能只是区间起点（插值截面的 id 复用了它），所以视口按文档 `taper`
   * 的桩号重新取段中点截面，不盲信这个字段。
   */
  readonly sectionId?: number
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

/** 显示用文档摘要。字段与派生它的 `ProjectDocument` / 迁移信息一一对应。 */
export interface StateDocumentSummary {
  readonly formatVersion: number
  readonly name: string
  readonly guid: string
  /** 出现即"这份文档由 v1 自动升级而来"（ADR-0020 §五）。 */
  readonly migratedFrom?: 4 | 5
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
   * 打开用正文：可**原样**放进 `POST /api/struct/open` 的 `document` 字段。
   *
   * 版本门已经在 {@link resolveCurrentDocument} 里过了一遍（v1 已升级到当前版本），
   * 所以这里给的是"当前版本、可直接打开"的文档；`migratedFrom` 只在摘要里。
   */
  readonly projectDocument: ProjectDocument
  readonly dofs: number
  readonly nodes: AnalysisModel['nodes']
  readonly members: readonly StateMember[]
  readonly restraints: AnalysisModel['restraints']
  readonly loadCases: readonly string[]
  readonly combinations: readonly string[]
  /**
   * 派生失败原因（内容层 error，例如温度荷载缺 alpha 且材料没有 alphaT）。
   *
   * 出现时：`nodes`/`members`/`restraints` 为空、`dofs = 0`、几何不可用，但
   * `projectDocument` 仍是完整文档 —— 前端据此仍能打开树/表格/荷载编辑让用户
   * 修正，而不是把整页打不开。没有错误时不出现该键（旧响应逐位不变）。
   */
  readonly derivationError?: string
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

/** `props[key]` 读成正整数 id；缺失 / 非正整数时为 `undefined`（不伪造 0 号截面）。 */
function propPositiveInteger(
  props: Readonly<Record<string, unknown>>,
  key: string,
): number | undefined {
  const value = props[key]
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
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
 * 结点 id → 结点。
 *
 * 与上面的构件反查同理：原实现是每单元 `nodes.find(...)`，即
 * O(单元数 × 结点数)；2521 个结点的网架有 9800 次全表扫描。
 */
export function indexNodeById(nodes: readonly AnalysisNode[]): ReadonlyMap<number, AnalysisNode> {
  const byId = new Map<number, AnalysisNode>()
  for (const node of nodes) byId.set(node.id, node)
  return byId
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
): readonly StateMember[] {
  const memberIdByElement = indexMemberByElement(memberToElements)
  const nodeById = indexNodeById(analysis.nodes)
  return analysis.elements.map((element) => {
    // 变截面构件按段派生：一根构件对应多个单元，这里反查"这个单元属于哪根构件"。
    // 找不到映射时退回 `element.id`：与既有行为一致，且 `null` 会让底栏整行失去 id。
    const memberId = memberIdByElement.get(element.id) ?? element.id
    const nodes = element.nodes.map((id) => nodeById.get(id))
    const props = element.props ?? {}
    const sectionId = propPositiveInteger(props, 'sectionId')
    const hDir = propVector(props, 'hDir', [])
    const offI = propVector(props, 'offI', [])
    const offJ = propVector(props, 'offJ', [])
    return {
      id: memberId,
      elementId: element.id,
      type: element.type,
      section: propText(props, 'section'),
      material: propText(props, 'material'),
      from: nodes[0]?.coords ?? [],
      to: nodes[1]?.coords ?? [],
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
 * @throws 未知工作区（`UnknownWorkspaceError`）、工作台文档无法派生时抛出；
 *         由 HTTP 层分别转成 400 / 500，消息原样透出（不做笼统包装）。
 */
export function buildStateResponse(
  workspaceId: string,
  sections: Readonly<Record<string, string>> = {},
  context: StateContext = {},
): StateResponse {
  const resolved = resolveCurrentDocument(
    context.workbench,
    workspaceId,
    sections,
    context.session,
    context.workspaceRoot,
  )
  const { document, info } = resolved
  const derived = resolved.derived
  if (derived === undefined) {
    // 读路径降级：文档 + 错误原因，几何为空。分析与求解在派生修好前不可用。
    // 工况/组合从**文档**取名字（不依赖 IR），树/表格仍可编辑。
    const loadCases = (Array.isArray(document.loadCases) ? document.loadCases : [])
      .map((item) => (item !== null && typeof item === 'object' ? String(item.name ?? '') : ''))
      .filter((name) => name !== '')
    const combinations = (Array.isArray(document.loadCombinations) ? document.loadCombinations : [])
      .map((item) => (item !== null && typeof item === 'object' ? String(item.name ?? '') : ''))
      .filter((name) => name !== '')
    return {
      workspace: info,
      origin: resolved.origin,
      document: {
        formatVersion: document.formatVersion,
        name: document.name,
        guid: document.guid,
        ...(resolved.migratedFrom === undefined ? {} : { migratedFrom: resolved.migratedFrom }),
      },
      projectDocument: document,
      dofs: 0,
      nodes: [],
      members: [],
      restraints: [],
      loadCases,
      combinations,
      derivationError: resolved.derivationError ?? '文档无法派生',
    }
  }
  const analysis = derived.model

  const members = buildStateMembers(analysis, derived.memberToElements)

  return {
    workspace: info,
    origin: resolved.origin,
    // 文档版本随几何一起下发：客户端拿到 `document.migratedFrom`
    // 就能提示"这份文档已升级"，不需要再发一次请求。
    document: {
      formatVersion: document.formatVersion,
      name: document.name,
      guid: document.guid,
      ...(resolved.migratedFrom === undefined ? {} : { migratedFrom: resolved.migratedFrom }),
    },
    projectDocument: document,
    dofs: analysis.dofs,
    nodes: analysis.nodes,
    members,
    restraints: analysis.restraints,
    loadCases: (analysis.cases ?? []).map((item) => item.name),
    combinations: (analysis.combinations ?? []).map((item) => item.name),
  }
}
