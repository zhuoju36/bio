/*!
 * BiO IFC 查看契约（bio-ifc）
 *
 * 为什么单独成包：解析器（当前是 web-ifc / WASM，将来可能换 ifcopenshell
 * sidecar 或浏览器内实现）与视图逻辑（bio-bim-view、插件、AI 工具）之间需要
 * 一个稳定的数据形状。换解析器时只换实现，调用方不改。
 *
 * 本包是**纯契约**：只有类型与一个错误类，不 import three、不碰 DOM、
 * 不做文件 I/O（Node fs 也不行）。任何"读 IFC 文件"的能力都属于适配器包。
 *
 * 两个影响调用方的语义约定（ADR-0058 M0 固定）：
 *
 * 1. **id 用 IFC expressID 的十进制字符串**（如 `"40"`），不是 GUID。
 *    expressID 在一个模型内唯一且稳定，适合作为路由/选择集的键；
 *    GUID 是交换世界的业务标识，可能重复或缺失，不适合做内部键。
 *    需要按 GUID 查构件时，实现方必须同时建立 GUID 索引：
 *    `IfcSession.element(id)` 同时接受 expressID 字符串和 22 字符 GUID。
 *
 * 2. **几何坐标是"世界坐标 + 米"**：实现方负责（a）把 IFC 单位换算到米，
 *    （b）把构件自身的 placement 烘焙进顶点。因此 `IfcMeshChunk.matrix`
 *    在 M0 的实现里总是省略（省略 = 单位矩阵），保留字段是给将来的
 *    "局部几何 + 实例矩阵"优化留位。坐标轴系沿用 web-ifc 的模型系
 *    （Y 轴向上），不是 IFC 文件里的 Z 轴向上——M1 的视口按 Y-up 直接使用。
 *
 *    大坐标（场地坐标系里动辄几十万米）M0 **不做原点重定**，原样带回来，
 *    最多在诊断里记录；重定是 M2 的任务（ADR-0058 §6）。
 */

/** IFC 版本。会话只接受这三个；其他（如 IFC4X3_ADD2）会被归一化到主版本。 */
export type IfcSchema = 'IFC2X3' | 'IFC4' | 'IFC4X3'

/** 打开模型后可以立刻得到的摘要（M1 的 `/api/ifc/summary` 直接返回它）。 */
export interface IfcSummary {
  schema: IfcSchema
  /** IfcProject.Name；文件没写就是 undefined，不编造空串。 */
  projectName?: string
  /**
   * 会话输出数据的单位：`length` 恒为 `'m'`（几何已换算），
   * `force` 是 IfcProject.UnitsInContext 里声明的力单位（如 `'kN'`）。
   * 原始长度单位（可能是 `'mm'` / `'ft'`）见 `sourceLengthUnit`。
   */
  units: {
    length: string
    force?: string
  }
  /** 文件里声明的原始长度单位符号，例如 `'mm'`、`'m'`；用于给用户显示"模型单位"。 */
  sourceLengthUnit?: string
  /** 楼层（IfcBuildingStorey），按文件中的顺序。 */
  storeys: readonly IfcStorey[]
  /** 构件数（不含 project/site/building/storey 这些空间容器）。 */
  elementCount: number
}

/** 楼层摘要（IfcBuildingStorey 的轻量投影）。 */
export interface IfcStorey {
  /** IfcBuildingStorey 的 expressID 字符串。 */
  id: string
  name: string
  guid?: string
}

/** 空间树节点。树是只读的；调用方不应修改数组。 */
export interface IfcSpatialNode {
  /** expressID 字符串；element 节点与 IfcElement.id 一致。 */
  id: string
  kind: 'project' | 'site' | 'building' | 'storey' | 'element' | 'other'
  name?: string
  /**
   * IFC 实体名（大写的 STEP 名，如 `'IFCWALL'`）。
   * 放在节点上让树 UI 不必再为每个节点查一次类型。
   */
  type?: string
  guid?: string
  /** 子节点；没有子节点时是空数组，不是 undefined。 */
  children: readonly IfcSpatialNode[]
}

/** 构件（IfcProduct 的轻量投影，足够做列表、搜索、选择）。 */
export interface IfcElement {
  id: string
  /** IFC 实体名，大写 STEP 名，如 `'IFCWALL'`、`'IFCSLAB'`。 */
  type: string
  name?: string
  guid?: string
  /** 所属楼层（IfcBuildingStorey）的 expressID 字符串；构件不在任何楼层下则省略。 */
  storeyId?: string
}

/** 一个属性集（IfcPropertySet）。M0 只展开 IfcPropertySingleValue。 */
export interface IfcPropertySet {
  name: string
  properties: readonly IfcProperty[]
}

/** 单个属性。`value` 一律字符串化，避免把 IFC 的 measure/枚举类型泄漏到 UI 层。 */
export interface IfcProperty {
  name: string
  value: string
  /** 属性的显式单位名（如 `'kN'`）；IFC 多数属性不带单位，此时省略。 */
  unit?: string
}

/**
 * 一段可直接提交给渲染器的三角网格。
 * 同一个构件可能有多个 chunk（多个 representation item / 多个材质），
 * `elementId` 会重复，这是正常的。
 */
export interface IfcMeshChunk {
  /** 构件 expressID 字符串，与 IfcElement.id 一致。 */
  elementId: string
  /** 世界坐标（米），每 3 个数一个顶点。 */
  positions: Float32Array
  /** 与 positions 顶点一一对应的法线；解析器拿不到法线时省略。 */
  normals?: Float32Array
  /** 三角形索引，每 3 个组成一个三角形。 */
  indices: Uint32Array
  /** 颜色（线性 0..1）；IFC 没有显式样式时省略，由渲染器用默认材质。 */
  color?: readonly [number, number, number]
  /** 省略表示 positions 已经是世界坐标（M0 的实现即如此）。 */
  matrix?: readonly number[]
}

/** 一条可展示给用户的诊断。解析失败不静默：失败项逐条记录在这里。 */
export interface IfcDiagnostic {
  /** 稳定的机器码，例如 `'geometry.empty'`；UI/AI 可以据此分类。 */
  code: string
  message: string
  severity: 'error' | 'warning'
}

/**
 * 打开后的只读会话。所有方法同步；`open()` 已经完成了模型解析与索引构建，
 * 只有几何可以惰性生成（`geometry()` 第一次调用时才跑 WASM 三角化）。
 */
export interface IfcSession {
  summary(): IfcSummary
  tree(): IfcSpatialNode
  /** 分页取构件；`offset` 默认 0，`limit` 省略表示取到结尾。 */
  elements(offset?: number, limit?: number): readonly IfcElement[]
  /** 按 expressID 字符串或 GUID 查单个构件；查不到返回 undefined。 */
  element(id: string): IfcElement | undefined
  /** 构件挂的属性集；没有则返回空数组。 */
  properties(id: string): readonly IfcPropertySet[]
  /** 分页取几何 chunk；第一次调用触发整模型三角化。 */
  geometry(offset?: number, limit?: number): readonly IfcMeshChunk[]
  /** 解析过程中的非致命问题 + 几何失败；只读快照。 */
  diagnostics(): readonly IfcDiagnostic[]
  /** 释放 WASM 侧模型；重复调用无副作用。之后调用其它方法会抛 IfcParseError('session-closed')。 */
  close(): void
}

/** 解析入口。一个实例可以反复 open（每次返回独立会话）。 */
export interface IfcParser {
  /**
   * 解析内存中的 IFC 字节。
   * 文件结构坏到无法建立模型时抛 `IfcParseError`（带稳定 code）；
   * 单个构件几何失败不抛，记进 `diagnostics()`。
   */
  open(bytes: Uint8Array): Promise<IfcSession>
}

/** 解析器/会话的显式错误。`code` 是稳定的机器码（见适配器的错误码表）。 */
export class IfcParseError extends Error {
  readonly code: string

  constructor(message: string, code: string) {
    super(message)
    this.name = 'IfcParseError'
    this.code = code
  }
}
