/**
 * 结构**工程模型**——构件的物理描述。
 *
 * 这是 L2 专业模型的一小部分：只包含派生分析模型所需的最小语义。
 * 它与分析模型 IR 是**两个层次**（[ADR-0007](../../../docs/adr/0007-engineering-model-vs-analysis-model.md)）：
 *
 *  - **工程模型**：梁、柱、板、墙……是物理构件，长期维护、能出图、能写计算书；
 *  - **分析模型 IR**：结点、单元、约束……是离散化产物，换求解器就重来。
 *
 * 本文件属于前者，**不出现**结点/单元等求解语义。
 *
 * ## 与文档层合并成一个真相（ADR-0059 v8）
 *
 * 按 [ADR-0017](../../../docs/adr/0017-struct-core-and-specializations.md) §一/§六，
 * 工程模型不再是一套独立形状：`StructMember` 就是文档层的 v8 构件。
 * 材料是独立对象（`StructMaterial`），截面是 **parts 组合**
 * （`FrameSection` / `SurfaceSection` / 体块的 `SolidSection`），构件只引用
 * `sectionId`——**没有** `materialId`。字段级定义归契约包
 * `bio-struct-analysis`；本包只负责派生与编辑，反向再声明一份构件类型必然漂移
 * （改一处漏一处），因此这里用类型别名而非接口。
 *
 * ## 坐标几何只属于"新建 / 夹具"输入
 *
 * v8 文档的几何唯一来源是 `joints`。但**新建**（最小工程模型）与测试夹具仍以
 * 坐标描述几何（可读性最好，图纸提取 / 参数化生成也天然产出坐标）。所以
 * {@link StructMember} 用契约包的 `CoordinateMemberV8`（v8 属性 + `points /
 * corners / vertices`）；{@link StructModel} 经 `documentV8FromCoordinates`
 * 一次性落成 joints，**产出的是标准 v8 文档**。它不是可打开的文件形状，
 * 也不接受 v7 文件。
 *
 * 术语依 [terminology](../../../docs/terminology.md)：
 * 构件 `member`（梁 beam / 柱 column / 板 slab / 墙 wall）、节点 `joint`、结点 `node`。
 */

import type { Guid } from '@building-in-one/bio-core'
import type {
  AnalysisConfig,
  CoordinateMemberV8,
  DocumentLink,
  DocumentRigidLink,
  DocumentLoadCase,
  DocumentLoadCombination,
  FrameSection,
  CableSection,
  Group,
  LoadPattern,
  MassSourceDef,
  Point3,
  ProjectDocumentV8,
  ResponseSpectrumDef,
  SolidSection,
  StructMaterial,
  Support,
  SurfaceSection,
  TimeFunction,
} from '@building-in-one/bio-struct-analysis'

export type { MemberKind } from '@building-in-one/bio-struct-analysis'

/**
 * 一个结构构件（v8 属性 + 构造期坐标几何）。
 *
 * 字段与文档层的 `DocumentMemberV8` 同一份定义（ADR-0017 §一 / ADR-0059）：
 * 截面是**定义引用**（`sectionId` 字符串），材料由截面承载（frame / surface 在
 * parts 里，solid 在 `SolidSection.materialId` 里）。构造时 `points / corners /
 * vertices` 落成 joints；落成后的文档里构件只有 `joints`。
 */
export type StructMember = CoordinateMemberV8

/**
 * 构造 / 打开仓库所需的最小文档形状。
 *
 * `StructModelStore.from(doc)` 用于打开完整 v8 文档；本类型用于**新建**：
 * 只给构件与用到的定义，其余文档字段按默认值补齐（见 `document-build.ts`）。
 *
 * 之所以把这些字段都做成可选：调用方（图纸提取、演示工作区）通常只知道自己那一块，
 * 强迫它填 `guid`/`conventions`/`nextId` 只会诱使大家抄一份常量，而那正是会漂移的重复。
 */
export interface StructModel {
  readonly name: string
  readonly members: readonly StructMember[]
  /**
   * 框架截面定义（v8 parts 组合）；框架构件通过 `sectionId` 引用。
   *
   * 与 {@link surfaceSections} / {@link solidSections} 是**三个独立集合**：
   * 构件按 `kind` 解析到对应集合（frame / surface / solid），引用错族会被显式拒绝。
   */
  readonly frameSections?: readonly FrameSection[]
  /** 面截面定义（恰好 1 个 rect / circle part + 厚度）；面构件通过 `sectionId` 引用。 */
  readonly surfaceSections?: readonly SurfaceSection[]
  /** 体块截面定义（只有 `materialId`）；solid 构件通过 `sectionId` 引用。 */
  readonly solidSections?: readonly SolidSection[]
  /** 索截面定义（材料 + 面积，无 I / J）；cable 构件通过 `sectionId` 引用（P4-A）。 */
  readonly cableSections?: readonly CableSection[]
  /** 材料对象（v8：E kPa、density kN/m³）；由截面的 parts / materialId 引用。 */
  readonly materials?: readonly StructMaterial[]
  /** 通用分组（ADR-0017 §三）；构造期按坐标 nodeRefs 给出，落成 jointIds。 */
  readonly groups?: readonly Group[]
  readonly supports?: readonly Support[]
  /**
   * 两结点之间的线性连接（构造期按坐标 positions 给出）。
   *
   * 它是**独立实体**（构造时并入 `members[kind:'link']`），同样占文档级
   * `nextId` 高水位、同样可撤销。
   */
  readonly links?: readonly DocumentLink[]
  /**
   * 刚性连接（构造期按坐标 positions 给出）。
   *
   * 与 `links` 同一取舍：独立实体、占文档级 `nextId` 高水位、可撤销。
   */
  readonly rigidLinks?: readonly DocumentRigidLink[]
  /**
   * 孤立结点坐标（点画锚点；不参与分析）。
   *
   * 构造时落成"没有被任何构件引用的 joint"；v8 文档里没有 `isolatedNodes`
   * 字段（没有构件引用的 joint 就是孤立结点）。
   */
  readonly isolatedNodes?: readonly Point3[]
  /**
   * 荷载样式：可复用的荷载组（`样式 → 工况 → 组合` 的第一级）。
   *
   * 新建最小模型时经常**只给工况不给样式**——那是不自洽的文档，派生会显式报
   * `case-pattern-missing` / `case-patterns-empty`，而不是猜"工况里的引用大概指什么"。
   */
  readonly patterns?: readonly LoadPattern[]
  /** 时程函数（可复用的波形定义；SAP2000 风格）。 */
  readonly timeFunctions?: readonly TimeFunction[]
  /** 命名质量源（模态 / 时程 / 反应谱的「质量从哪来」）。 */
  readonly massSources?: readonly MassSourceDef[]
  /** 命名反应谱库（工况按 `spec.spectrumId` 引用）。 */
  readonly responseSpectra?: readonly ResponseSpectrumDef[]
  readonly loadCases?: readonly DocumentLoadCase[]
  readonly loadCombinations?: readonly DocumentLoadCombination[]
  readonly analysisConfig?: AnalysisConfig
  /** 文档标识；新建时缺省会生成一个新的。 */
  readonly guid?: Guid
  /** 符号约定版本；缺省用契约包的 `CONVENTIONS`。 */
  readonly conventions?: string
  readonly specializations?: readonly string[]
  readonly codes?: readonly string[]
  /**
   * 下一个可用实体 id（构件 / 编组 / 刚性连接 / 样式 / 时程函数…）。
   *
   * 缺省时取"现有实体最大 id + 1"；**打开已有文档时必须原样保留**
   * （`from(store.documentV8())` 的往返稳定性依赖这一点）。截面 / 材料 id 是
   * 字符串（`sec-N` / `mat-N`），不参与这个水位线。
   */
  readonly nextId?: number
}

/**
 * 文档是否已经是完整 v8 形状（`from(doc)` 要走"原样保留"而不是补默认值）。
 *
 * 先挡掉 `null` / 标量：对它们用 `in` 会抛原生 TypeError，而打开路径需要的是
 * "这份数据不是文档"的可操作说明（见 `assertOpenable`）。
 */
export function isProjectDocument(model: unknown): model is ProjectDocumentV8 {
  if (typeof model !== 'object' || model === null || Array.isArray(model)) return false
  return 'formatVersion' in model && 'units' in model
}
