/**
 * 最小工程模型 → **完整 v8 文档**的构造路径（ADR-0059）。
 *
 * 为什么单独成文件：`StructModel`（新建输入）仍用**坐标**描述几何（可读性最好，
 * 图纸提取 / 参数化生成也天然产出坐标），而仓库内部只认 v8 的 `joints` 一等实体。
 * 所以"新建"必须有一条**构造**路径：补齐默认值 → 坐标落成 joint → 引用改 joint id。
 * 它不是旧文件格式的兼容层——不读 `formatVersion`、不做旧字段改名；旧文件格式的
 * 打开路径已删除（打开只接受 v8），本路径只服务最小模型与测试夹具。
 *
 * `normalizeDocument` 产出的是**坐标形状的 v8 输入**（材料 / 截面已经是 v8 定义，
 * 只有构件几何用 `points / corners / vertices` 描述），再由
 * {@link documentV8FromCoordinates} 一次性落成 joints。中间形状不落盘、不出包：
 * 调用方拿到的永远是 {@link normalizeDocumentV8} 的 v8 文档。
 */
import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  documentV8FromCoordinates,
  FORMAT_VERSION_COORDINATE,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisConfig,
  DocumentV8CoordinateSource,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type { StructMember, StructModel } from './model.ts'

/**
 * 新建工程模型时的分析设置默认值。
 *
 * 这些默认值一旦随文档存盘就是**输入的一部分**（离散化直接进 `inputHash`），
 * 所以不能藏在派生 / 求解代码里；这里只给一个保守的起点，由界面或特化改写。
 */
const DEFAULT_ANALYSIS_CONFIG: AnalysisConfig = {
  discretization: {},
  assumptions: {
    rigidDiaphragm: false,
    planeSection: true,
    slabInplaneStiffness: false,
  },
}

/**
 * 构件定义写入前的规范化：`segments: 1` 与省略等价，写出时删除该键。
 *
 * 为什么必须在这里做（而不是派生时忽略）：文档是**可保存的输入**。若
 * `segments: 1` 与省略都留在文档里，同一份物理模型会有两种逐位不同的 JSON，
 * 保存 / 比较 / diff 会把"等价模型"看成改动过。规范化只在写入路径做一次，
 * 读取路径（派生）仍把两者当同一件事——所以旧文档里残留 `segments: 1`
 * 也能正常计算，下一次编辑 / 保存时自动收敛。
 *
 * 只删字面量 `1`：其它值（含非法值）不在这里裁决，交给校验器 / 派生报错，
 * 编辑入口不替派生做"猜用户想干嘛"的决定。
 */
function normalizeMemberDefinition(
  definition: Omit<StructMember, 'id'>,
): Omit<StructMember, 'id'> {
  if (definition.segments !== 1) return definition
  const { segments: _segments, ...rest } = definition
  void _segments
  return rest
}

/** 安全地把未知值写成可读文本：`String` / `JSON.stringify` 对畸形对象都可能抛。 */
export function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'string') return JSON.stringify(value)
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON：退回类型名。
  }
  return `<${typeof value}>`
}

/**
 * 读取一个顶层集合；缺字段 / 类型不对时**抛可操作错误**。
 *
 * 这是 `maxEntityId` / `normalizeDocument` / 派生共同的前置守卫：
 * 对 `{ members: null }` 这类输入直接 `for...of` 会抛原生 TypeError，
 * 用户看不到"哪个字段坏了"。
 */
function requireCollection<T = unknown>(value: unknown, path: string): readonly T[] {
  if (!Array.isArray(value)) {
    throw new Error(
      `document-malformed: 文档字段 ${path} 必须是数组（实际 ${describeValue(value)}）；` +
        '请修正文档结构后再打开或派生。',
    )
  }
  return value as readonly T[]
}

/** 文档中已发出的最大实体 id（跨全部实体类型；没有实体时为 0）。 */
function maxEntityId(model: StructModel): number {
  let max = 0
  const collections = [
    requireCollection(model.members, 'members'),
    // 截面 / 材料的 id 是字符串（`sec-N` / `mat-N`），不参与 nextId 水位线；
    // 它们由各集合自己按前缀发号（见 `store.ts` 的 `#allocateStringId`）。
    model.groups === undefined ? [] : requireCollection(model.groups, 'groups'),
    model.supports === undefined ? [] : requireCollection(model.supports, 'supports'),
    // Link 与支座一样是独立实体，共用文档级 nextId 高水位：漏掉它会让
    // `#assertNextIdFresh` 与 `normalizeDocument` 发出已被 Link 占用的编号。
    model.links === undefined ? [] : requireCollection(model.links, 'links'),
    // 刚性连接与 Link 一样是独立实体、共用文档级 nextId。
    model.rigidLinks === undefined
      ? []
      : requireCollection(model.rigidLinks, 'rigidLinks'),
    model.patterns === undefined ? [] : requireCollection(model.patterns, 'patterns'),
    // 时程函数与样式共用文档级 nextId：漏掉它会让 `#assertNextIdFresh` 与
    // `normalizeDocument` 发出已被函数占用的编号。
    model.timeFunctions === undefined
      ? []
      : requireCollection(model.timeFunctions, 'timeFunctions'),
    // 质量源同样共用文档级 nextId：漏掉它会让后续分配撞上已用的编号。
    model.massSources === undefined
      ? []
      : requireCollection(model.massSources, 'massSources'),
    // 命名反应谱定义与质量源同样共用文档级 nextId：漏掉它会分配出已用的编号。
    model.responseSpectra === undefined
      ? []
      : requireCollection(model.responseSpectra, 'responseSpectra'),
    // 工况与组合在 v4 里**没有实体 id**（ADR-0024 §1/§4）：名字就是身份键，
    // 不参与 nextId 高水位，也不参与 id 查重。
  ] as readonly (readonly { readonly id: number }[])[]
  for (const collection of collections) {
    for (const entity of collection) {
      if (Number.isInteger(entity.id) && entity.id > max) max = entity.id
    }
  }
  return max
}

/**
 * 把"新建"用的最小模型补齐成**坐标形状的 v8 输入**（尚未落 joints）。
 *
 * `from(doc)` 打开已有文档时**不走这里**：完整文档必须原样保留
 * （`nextId`、`guid`、约定版本都是它的一部分），否则往返就不再稳定。
 */
function normalizeDocument(model: StructModel): DocumentV8CoordinateSource {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: model.guid ?? newGuid(),
    name: model.name,
    units: 'SI',
    conventions: model.conventions ?? CONVENTIONS,
    specializations: model.specializations ?? [],
    codes: model.codes ?? [],
    // 新建时把高水位顶到"现有最大 id + 1"，避免第一次分配就撞上已有实体。
    nextId: model.nextId ?? maxEntityId(model) + 1,
    // `segments: 1` 与省略等价：新建最小模型时也按写入路径规范化，保证构造到
    // v8 后 `members[].segments` 不会出现两种"等价的空"写法。
    members: requireCollection<StructMember>(model.members, 'members').map((member) => ({
      ...normalizeMemberDefinition(member),
      id: member.id,
    })),
    // 四族截面 / 材料是**独立集合**（ADR-0059 / P4-A）：缺省都写空数组，往返不丢字段。
    frameSections:
      model.frameSections === undefined
        ? []
        : requireCollection(model.frameSections, 'frameSections'),
    surfaceSections:
      model.surfaceSections === undefined
        ? []
        : requireCollection(model.surfaceSections, 'surfaceSections'),
    solidSections:
      model.solidSections === undefined
        ? []
        : requireCollection(model.solidSections, 'solidSections'),
    cableSections:
      model.cableSections === undefined
        ? []
        : requireCollection(model.cableSections, 'cableSections'),
    materials:
      model.materials === undefined ? [] : requireCollection(model.materials, 'materials'),
    groups: model.groups === undefined ? [] : requireCollection(model.groups, 'groups'),
    supports: model.supports === undefined ? [] : requireCollection(model.supports, 'supports'),
    // 与 `isolatedNodes` 同一取舍：缺省 = 没有 Link；写进来是为了新建最小模型
    // 也能带初始 Link（打开迁移把它并入 `members[kind:'link']`）。
    ...(model.links === undefined ? {} : { links: requireCollection(model.links, 'links') }),
    // 可选字段：缺省 = 没有刚性连接；给了就原样保留（往返不丢）。
    ...(model.rigidLinks === undefined
      ? {}
      : { rigidLinks: requireCollection(model.rigidLinks, 'rigidLinks') }),
    // 可选字段：缺省 = 没有孤立结点。写进来是为了"新建最小模型 → 打开迁移"
    // 时把这些坐标落成没有被引用的 joint（打开已有文档的路径由 isProjectDocument
    // 分支原样保留）。
    ...(model.isolatedNodes === undefined
      ? {}
      : { isolatedNodes: requireCollection(model.isolatedNodes, 'isolatedNodes') }),
    patterns: model.patterns === undefined ? [] : requireCollection(model.patterns, 'patterns'),
    // 可选字段：缺省 = 没有时程函数。只写"给了"的情况，保持旧文档逐位不变。
    ...(model.timeFunctions === undefined
      ? {}
      : { timeFunctions: requireCollection(model.timeFunctions, 'timeFunctions') }),
    // 可选字段：缺省 = 没有命名质量源（只有材料密度质量），旧文档逐位不变。
    ...(model.massSources === undefined
      ? {}
      : { massSources: requireCollection(model.massSources, 'massSources') }),
    // 可选字段：缺省 = 没有命名反应谱（legacy 内联谱仍可读）。
    ...(model.responseSpectra === undefined
      ? {}
      : { responseSpectra: requireCollection(model.responseSpectra, 'responseSpectra') }),
    loadCases:
      model.loadCases === undefined ? [] : requireCollection(model.loadCases, 'loadCases'),
    loadCombinations:
      model.loadCombinations === undefined
        ? []
        : requireCollection(model.loadCombinations, 'loadCombinations'),
    analysisConfig: model.analysisConfig ?? DEFAULT_ANALYSIS_CONFIG,
  }
}

/**
 * **最小工程模型 → 完整 v8 文档**（新建路径的唯一出口）。
 *
 * 与 `StructModelStore.from(document)` 的分工：`from` 打开**已有文档**（完整、
 * 往返稳定，不补齐字段）；本函数只接收"新建"输入，缺省字段按默认值补齐。
 * 两步都只产出 v8；仓库内部不存在旧版本文档。
 *
 * 构造期间发现的引用问题（悬空荷载锚点 / 编组坐标）已由
 * {@link documentV8FromCoordinates} 写进报告的 `issues`；打开 / 派生路径仍会
 * 跑 `validateProjectDocumentV8`，不会因为构造"丢掉一条锚点"就静默算完。
 *
 * 典型调用方：`new StructModelStore(model)` 的构造器（最小模型分支）、
 * 模板工作区、测试夹具。
 */
export function normalizeDocumentV8(model: StructModel): ProjectDocumentV8 {
  return documentV8FromCoordinates(normalizeDocument(model)).document
}

/** 内部：最小模型 → 坐标形状的 v8 输入（不导出到包主出口）。 */
export { normalizeDocument }
