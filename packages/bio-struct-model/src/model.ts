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
 * ## 与文档层合并成一个真相
 *
 * 按 [ADR-0017](../../../docs/adr/0017-struct-core-and-specializations.md) §一/§六，
 * 工程模型不再是一套独立形状：`StructMember` 就是文档层的 `DocumentMember`，
 * 截面与材料是**定义引用**（`sectionId` / `materialId`）而不是 `'300x600'` 字面量。
 * 字段级定义归契约包 `bio-struct-analysis`；本包只负责派生与编辑，
 * 反向再声明一份构件类型必然漂移（改一处漏一处），因此这里用类型别名而非接口。
 *
 * 术语依 [terminology](../../../docs/terminology.md)：
 * 构件 `member`（梁 beam / 柱 column / 板 slab / 墙 wall）、节点 `joint`、结点 `node`。
 */

import type { Guid } from '@building-in-one/bio-core'
import type {
  AnalysisConfig,
  DocumentLink,
  DocumentRigidLink,
  DocumentLoadCase,
  DocumentLoadCombination,
  DocumentMember,
  Group,
  LoadPattern,
  MassSourceDef,
  MaterialDef,
  Point3,
  ProjectDocument,
  ResponseSpectrumDef,
  FrameSectionDef,
  Support,
  SurfaceSectionDef,
  TimeFunction,
} from '@building-in-one/bio-struct-analysis'

export type { MemberKind } from '@building-in-one/bio-struct-analysis'

/**
 * 一个结构构件。
 *
 * 字段与文档层的 `DocumentMember` 完全同一份定义（ADR-0017 §一）：
 * 截面、材料都是**定义引用**（`sectionId` / `materialId`），改一处定义二十根梁一起变。
 */
export type StructMember = DocumentMember

/**
 * 构造 / 打开仓库所需的最小文档形状。
 *
 * `StructModelStore.from(doc)` 用于打开完整 `ProjectDocument`；本类型用于**新建**：
 * 只给构件与用到的定义，其余文档字段按默认值补齐（见 `store.ts` 的 `normalizeDocument`）。
 *
 * 之所以把这些字段都做成可选：调用方（图纸提取、演示工作区）通常只知道自己那一块，
 * 强迫它填 `guid`/`conventions`/`nextId` 只会诱使大家抄一份常量，而那正是会漂移的重复。
 */
export interface StructModel {
  readonly name: string
  readonly members: readonly StructMember[]
  /**
   * 框架截面定义；框架构件通过 `sectionId` 引用。
   *
   * 与 {@link surfaceSections} 是**两个独立集合**（ADR-0045）：框架截面只有
   * 形状 + 参数（或 `properties`），面截面只有厚度。构件按 `kind` 解析到对应集合。
   */
  readonly frameSections?: readonly FrameSectionDef[]
  /** 面截面定义；面构件通过 `sectionId` 引用（口径只有 `params.thickness`）。 */
  readonly surfaceSections?: readonly SurfaceSectionDef[]
  /** 材料定义；构件通过 `materialId` 引用。 */
  readonly materials?: readonly MaterialDef[]
  /** 通用分组（ADR-0017 §三）；核心不解释具体种类，语义归声明它的特化。 */
  readonly groups?: readonly Group[]
  readonly supports?: readonly Support[]
  /**
   * 两结点之间的线性连接（`ProjectDocument.links` 的透传）。
   *
   * 它是**独立实体**而不是构件（没有截面/材料/自重），但同样占文档级 `nextId`
   * 高水位、同样可撤销：`StructModelStore` 的 Link CRUD 需要从这里读新建模型
   * 里的初始 Link，`normalizeDocument` 也要原样保留。
   */
  readonly links?: readonly DocumentLink[]
  /**
   * 刚性连接（`ProjectDocument.rigidLinks` 的透传；P5.2 / ADR-0040）。
   *
   * 与 `links` 同一取舍：独立实体、占文档级 `nextId` 高水位、可撤销；
   * 新建最小模型时可以带初始刚性连接，打开已有文档时原样保留。
   */
  readonly rigidLinks?: readonly DocumentRigidLink[]
  /**
   * 孤立结点（点画锚点；不参与分析、不能直接加支座/荷载）。
   *
   * 只是 `ProjectDocument.isolatedNodes` 的透传：新建最小模型时通常没有，
   * 打开已有文档时**原样保留**（由 `isProjectDocument` 分支直接透传）。
   */
  readonly isolatedNodes?: readonly Point3[]
  /**
   * 荷载样式：可复用的荷载组（`样式 → 工况 → 组合` 的第一级）。
   *
   * 新建最小模型时经常**只给工况不给样式**——那是不自洽的文档，派生会显式报
   * `case-pattern-missing` / `case-patterns-empty`，而不是猜"工况里的引用大概指什么"。
   */
  readonly patterns?: readonly LoadPattern[]
  /**
   * 时程函数（可复用的波形定义；SAP2000 风格）。
   *
   * 可选：缺省 = 没有时程函数。只有时程工况的新式输入
   * （`spec.timeHistoryLoads` / `spec.groundMotionFunction`）按名字引用它；
   * legacy 内联波形不依赖本字段，旧文档照常派生 / 求解。
   */
  readonly timeFunctions?: readonly TimeFunction[]
  /**
   * 命名质量源（模态 / 时程 / 反应谱的「质量从哪来」）。
   *
   * 可选：缺省 = 只有材料密度质量，旧文档的派生结果与输入哈希逐位不变。
   */
  readonly massSources?: readonly MassSourceDef[]
  /**
   * 命名反应谱库（工况按 `spec.spectrumId` 引用）。
   *
   * 可选：缺省 = 没有命名谱；legacy 内联谱不依赖本字段，旧文档照常派生 /
   * 求解，打开路径会把内联谱迁移成命名谱。
   */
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
   * 下一个可用实体 id。
   *
   * 缺省时取"现有实体最大 id + 1"；**打开已有文档时必须原样保留**
   * （`from(store.documentV7())` 的往返稳定性依赖这一点）。
   */
  readonly nextId?: number
}

/**
 * 文档是否已经是完整形状（`from(doc)` 要走"原样保留"而不是补默认值）。
 *
 * 先挡掉 `null` / 标量：对它们用 `in` 会抛原生 TypeError，而打开路径需要的是
 * "这份数据不是文档"的可操作说明（见 `assertOpenable`）。
 */
export function isProjectDocument(model: StructModel): model is ProjectDocument {
  if (typeof model !== 'object' || model === null || Array.isArray(model)) return false
  return 'formatVersion' in model && 'units' in model
}
