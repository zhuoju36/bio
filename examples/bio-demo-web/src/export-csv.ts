/**
 * 文件页「导出」的**纯逻辑**：结果 CSV、模型表 CSV、安全文件名与 CSV 转义。
 *
 * 为什么单独一个模块、且不依赖 HTTP：
 *
 *  - 同一套数字既走「下载文件」也走「界面表格/计算书」，两处各写一份格式化迟早
 *    漂移（本项目已经因为端力序列化写了两份而出现过"接口有内力、面板全是 —"）；
 *  - 直接在 `server.ts` 里拼字符串的话，测试必须起进程 + 端口 + wasm 内核才能
 *    验一个逗号转义。这里全部是纯函数，`node --test` 直接跑。
 *
 * ## 格式约定（Excel 是主要消费方）
 *
 *  - **UTF-8 BOM**：没有 BOM 时 Excel 在中文 Windows 上按 GBK 解码，表头会乱码；
 *  - **CRLF 行尾**：Excel 与多数 CSV 工具对 `\r\n` 的支持最一致（RFC 4180）；
 *  - **数值用 `toPrecision(12)`**：直接把 `Number.toString()` 写进去会带上
 *    `0.30000000000000004` 这类浮点尾差；12 位有效数字对工程数值（Pa/N/m）
 *    足够，且同一结果在不同机器上稳定；
 *  - **NaN / Infinity 写成空串**：Excel 会把它当文本 `NaN`，后续求和/排序静默
 *    变错；空串在 CSV 里是"没有这个数"，与"结果为零"可区分。
 *
 * ## 缺省 ≠ 零
 *
 * 求解器没导出端力（`localEndForces` 缺省）或没有支座反力时，表里只有表头，
 * 并追加一段 `# 说明` 写清楚缺什么。绝不补 0：一张全是 0 的内力表看起来完全
 * 正常，却会让用户以为结构没有内力。
 */

import type {
  DocumentMemberV8,
  LoadPatternV7,
  LoadV7,
  StructMaterial,
  NodalLoadComponents,
  Point3,
  ProjectDocument,
  ProjectDocumentV8,
  FrameSection,
  SurfaceSection,
} from '@building-in-one/bio-struct-analysis'
import { isFrame3dLocalElementType, nodeKey } from '@building-in-one/bio-struct-analysis'
import type { DerivationResult } from '@building-in-one/bio-struct-model'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { sectionMaterialName } from './struct-v8.ts'
import type {
  SerializedCaseOutcome,
  SerializedCaseResult,
  SerializedEnvelopeCaseResult,
} from './serialized-result.ts'
import type { SerializedSpectrumOutcome } from './spectrum-results.ts'

/* ─────────────────────────── 对外错误形状 ─────────────────────────── */

/** 与 HTTP 层统一的错误体 `{ error: { code, message, field } }` 的载荷部分。 */
export interface CsvError {
  readonly code: string
  readonly message: string
  readonly field: string
}

/* ─────────────────────────── 快照的最小形状 ─────────────────────────── */

/**
 * 端力表（CSR 切段）的最小形状。
 *
 * 字段与 `bio-struct-analysis` 的 `ElementLocalEndForces` /
 * `end-forces.ts` 的 `SolvedLocalEndForces` 同名；`bases` / `types` 允许缺省，
 * 是为了兼容旧宿主产物——缺省时**不猜**它是局部 frame3d 表，见 {@link resultsCsv}。
 */
export interface LocalEndForcesLike {
  readonly values: readonly number[]
  readonly offsets: readonly number[]
  readonly elementIds: readonly number[]
  readonly bases?: readonly string[]
  readonly types?: readonly string[]
}

/** 一个工况/组合的求解结果（`Float64Array` 已由宿主转成普通数组）。 */
export interface CaseResultLike {
  readonly displacements?: readonly number[]
  readonly reactions?: readonly number[]
  readonly springForces?: readonly number[]
  readonly localEndForces?: LocalEndForcesLike
  readonly globalEndForces?: LocalEndForcesLike
}

/**
 * `GET /api/struct/state` 快照中本模块用到的子集。
 *
 * 刻意不 import `StructSnapshot`：那会把纯逻辑与浏览器快照的完整契约绑死，
 * 也让测试必须造十一二个字段。这里只要"文档 + 当前结果 + 过期标记"。
 */
export interface StructSnapshotLike {
  /**
   * 快照文档：生产路径恒为 v7（joints 一等实体）；结果导出只要它能派生，
   * 所以类型上同时接受 v6（旧快照 / 测试夹具，`StructModelStore.from` 两种都认）。
   */
  readonly document: ProjectDocument | ProjectDocumentV8 | null
  readonly documentError?: string | null
  readonly resultError?: string | null
  readonly stale?: boolean
  readonly run?:
    | {
        readonly result: {
          readonly cases: Readonly<Record<string, SerializedCaseOutcome>>
          readonly combinations?: Readonly<
            Record<string, SerializedCaseResult | SerializedEnvelopeCaseResult>
          >
        }
      }
    | undefined
}

/** 可以导出为 CSV 的静力类结果（组合也按静力结果处理）。 */
type ExportableStaticOutcome = Extract<
  SerializedCaseOutcome,
  { readonly kind: 'static' | 'nonlinear' | 'p-delta' | 'arc-length' }
>

/** 独立反应谱工况（正幅值结果，不走静力四表口径）。 */
type ExportableSpectrumOutcome = Extract<
  SerializedCaseOutcome,
  { readonly kind: 'response-spectrum' }
>

/**
 * 结果快照里可进入 CSV 选择器的一条结果。
 *
 * 包含静力类工况、普通静力组合（无 `kind`）、独立 RSA 工况（正幅值）与
 * 含 RSA 的组合包络（`kind: 'envelope'`）。模态 / 屈曲 / 时程没有同形状的
 * 位移/端力表，仍不进入选择器。
 */
export type ExportableCaseResult =
  | SerializedEnvelopeCaseResult
  | ExportableStaticOutcome
  | ExportableSpectrumOutcome
  | SerializedCaseResult

function isStaticOutcome(outcome: SerializedCaseOutcome): outcome is ExportableStaticOutcome {
  return (
    outcome.kind === 'static' ||
    outcome.kind === 'nonlinear' ||
    outcome.kind === 'p-delta' ||
    outcome.kind === 'arc-length'
  )
}

function isEnvelopeEntry(entry: ExportableCaseResult): entry is SerializedEnvelopeCaseResult {
  return 'kind' in entry && entry.kind === 'envelope'
}

function isSpectrumEntry(entry: ExportableCaseResult): entry is ExportableSpectrumOutcome {
  return 'kind' in entry && entry.kind === 'response-spectrum'
}

/**
 * 结果快照里可导出的工况/组合表：静力类 cases、独立 RSA 工况、普通组合与包络组合。
 *
 * 模态/屈曲/时程没有同形状的位移/端力表，不进入 CSV 选择器；也不把组合伪装成
 * cases。RSA 与包络组合各自走独立格式，不套用普通静力组合的四表口径。
 */
export function exportableCasesOf(
  result:
    | {
        readonly cases: Readonly<Record<string, SerializedCaseOutcome>>
        readonly combinations?: Readonly<
          Record<string, SerializedCaseResult | SerializedEnvelopeCaseResult>
        >
      }
    | undefined,
): Record<string, ExportableCaseResult> {
  const cases: Record<string, ExportableCaseResult> = Object.create(null) as Record<
    string,
    ExportableCaseResult
  >
  if (result === undefined) return cases
  for (const [name, outcome] of Object.entries(result.cases)) {
    if (isStaticOutcome(outcome) || outcome.kind === 'response-spectrum') {
      cases[name] = outcome
    }
  }
  for (const [name, combination] of Object.entries(result.combinations ?? {})) {
    // 含 RSA 的 linear-add 组合是逐分量 min/max 包络（ADR-0075）：进入选择器，
    // 由 {@link resultsCsv} 用独立格式导出，或在不完整时返回可操作错误。
    cases[name] = combination
  }
  return cases
}

/* ─────────────────────────── 基础格式化 ─────────────────────────── */

/** 工程数值的有效数字位数（ADR-0017 的规范化序列化用同一精度）。 */
const PRECISION = 12

/**
 * 数值 → 稳定的十进制文本；非有限值 → 空串。
 *
 * `Number(value.toPrecision(12))` 这一步是在**去掉尾随零**：`0.300000000000` →
 * `0.3`。`Number(...)` 之后 `String()` 的输出由 ECMAScript 规范定义，不随宿主
 * 区域设置变化（不像 `toLocaleString`）。
 */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return ''
  const rounded = Number(value.toPrecision(PRECISION))
  // `-0` 对工程读者没有意义，且 Excel 会把它显示成 0；统一写成 `0`。
  if (Object.is(rounded, -0)) return '0'
  return String(rounded)
}

/**
 * 单个 CSV 单元格：按 RFC 4180 转义。
 *
 * 规则：含逗号 / 双引号 / 换行（`\r` 或 `\n`）时整体加双引号，内部双引号双写。
 * 数值走 {@link formatNumber}（NaN/Infinity → 空串），`null`/`undefined` → 空串。
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return formatNumber(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  const text =
    typeof value === 'string'
      ? value
      : typeof value === 'bigint'
        ? value.toString()
        : safeJson(value)
  if (text === '') return ''
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

/** 不可序列化的对象退回空串：导出是只读旁路，不能因一个坏字段整份失败。 */
function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

/** 一行（不含行尾）。 */
function csvRow(values: readonly unknown[]): string {
  return values.map(csvCell).join(',')
}

/**
 * 一段表：`# 表名` + 表头 + 数据行。
 *
 * 空表也保留表头：读表的人要能区分"没有这一类数据"与"文件被截断"。
 */
function csvSection(
  title: string,
  header: readonly string[],
  rows: readonly (readonly unknown[])[],
): string {
  return [`# ${title}`, csvRow(header), ...rows.map(csvRow)].join('\r\n')
}

/** 文件头 BOM：Excel 打开中文表头不乱码的关键。 */
const BOM = '\uFEFF'

/** 拼整份 CSV：BOM + 各段之间空行 + 末尾 CRLF。 */
function csvFile(sections: readonly string[]): string {
  return `${BOM}${sections.join('\r\n\r\n')}\r\n`
}

/* ─────────────────────────── 安全文件名 ─────────────────────────── */

/**
 * 文件名清洗：非法字符 `/\:*?"<>|` 与 ASCII 控制字符 → `_`。
 *
 * 额外去掉末尾的点与空格：Windows 不允许文件名以它们结尾，`文件 .csv` 会被
 * 静默截成 `文件`；那种"下载成功但名字不对"比报错更难查。
 *
 * 清洗后为空（原名全是空格 / 全非法字符被替换成下划线不算空）→ 用 `fallback`；
 * `fallback` 清洗后也为空 → `'model'`（演示应用的默认模型名）。
 */
export function safeFileName(name: string, fallback = 'model'): string {
  const sanitize = (raw: string): string =>
    raw
      .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
      .trim()
      .replace(/[. ]+$/u, '')
  const primary = sanitize(name)
  if (primary !== '') return primary
  const backup = sanitize(fallback)
  return backup === '' ? 'model' : backup
}

/**
 * `Content-Disposition` 的完整值。
 *
 * HTTP 头只能是 latin-1，直接把中文文档名写进 `filename="…"` 会让 Node 抛
 * `ERR_INVALID_CHAR`（整个下载 500）。所以：
 *
 *  - ASCII 名 → `attachment; filename="…"`；
 *  - 含非 ASCII → 同时给 ASCII 兜底 `filename="…"` 与 RFC 5987 的
 *    `filename*=UTF-8''…`。浏览器优先用后者，下载到的就是中文名。
 */
export function contentDisposition(fileName: string, fallback = 'download'): string {
  const name = safeFileName(fileName, fallback)
  const ascii = name.replace(/[^\u0020-\u007e]/gu, '_')
  if (ascii === name) return `attachment; filename="${name}"`
  // RFC 5987 的编码：`encodeURIComponent` 不转义 `'`，要单独补上。
  const encoded = encodeURIComponent(name).replaceAll("'", '%27')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

/* ─────────────────────────── 结果 CSV ─────────────────────────── */

/** 列名：位移表。 */
const DISPLACEMENT_HEADER = [
  // 结果表里的位置列是**求解结点**（自由度位置），按术语规范写「结点」。
  '结点',
  'X(m)',
  'Y(m)',
  'Z(m)',
  'UX(m)',
  'UY(m)',
  'UZ(m)',
  'RX(rad)',
  'RY(rad)',
  'RZ(rad)',
] as const

/** 列名：端力表。分量顺序与 `end-forces.ts` / 客户端构件表一致。 */
const END_FORCE_HEADER = [
  '单元',
  '类型',
  '端',
  '轴力N',
  '剪力Vv',
  '剪力Vw',
  '扭矩T',
  '弯矩Mv',
  '弯矩Mw',
  '基准',
] as const

/** 支座反力分量名（前 6 个自由度）：平动反力 R / 转动反力 M。 */
const REACTION_COMPONENT_LABELS = ['RX', 'RY', 'RZ', 'MX', 'MY', 'MZ'] as const

/** 列名：支座反力表。 */
const REACTION_HEADER = [
  '结点',
  '工况',
  ...REACTION_COMPONENT_LABELS,
] as const

/** 列名：平衡表。 */
const EQUILIBRIUM_HEADER = ['项', '值'] as const

/** 从普通数组里按索引取值；越界 / 非有限 → 空串（交给 `csvCell` 统一格式化）。 */
function at(values: readonly number[] | undefined, index: number): number | '' {
  if (values === undefined) return ''
  if (index < 0 || index >= values.length) return ''
  return values[index] ?? ''
}

/** 结点分量名（前 6 个自由度）。 */
const NODE_COMPONENT_LABELS = ['UX', 'UY', 'UZ', 'RX', 'RY', 'RZ'] as const

/** 结点分量单位：平动 m / 转动 rad。 */
const NODE_COMPONENT_UNITS = ['m', 'm', 'm', 'rad', 'rad', 'rad'] as const

/** 按 `model.nodes` 在结果数组里的结点顺序取下标（id 可以稀疏）。 */
function nodeIndexById(model: {
  readonly nodes: ReadonlyArray<{ readonly id: number }>
}): Map<number, number> {
  const index = new Map<number, number>()
  for (let position = 0; position < model.nodes.length; position += 1) {
    const node = model.nodes[position]
    if (node !== undefined) index.set(node.id, position)
  }
  return index
}

/**
 * 每个支座结点**实际被约束 / 有弹簧**的自由度（0 基）。
 *
 * 自由转动分量没有约束，求解器不会给它们反力；把它们列进 RSA 反力表并标
 * 「未恢复」会误导用户以为漏了数据。固定掩码、非零沉降与非零弹簧都算支座
 * 自由度（弹簧支座的反力来自弹簧，不是固定约束，但对导出同样是有效反力）。
 */
function supportDofsByNode(model: {
  readonly dofs: number
  readonly restraints?: ReadonlyArray<{
    readonly node: number
    readonly fixed: number
    readonly springs?: readonly number[]
    readonly settlement?: readonly number[]
  }>
}): Map<number, Set<number>> {
  const byNode = new Map<number, Set<number>>()
  for (const restraint of model.restraints ?? []) {
    if (restraint === null || typeof restraint !== 'object') continue
    const node = Number(restraint.node)
    if (!Number.isFinite(node)) continue
    let components = byNode.get(node)
    if (components === undefined) {
      components = new Set<number>()
      byNode.set(node, components)
    }
    const fixed = Number(restraint.fixed)
    for (let component = 0; component < model.dofs; component += 1) {
      const fixedBit = Number.isInteger(fixed) && (fixed & (1 << component)) !== 0
      const settlement = restraint.settlement?.[component]
      const spring = restraint.springs?.[component]
      if (
        fixedBit ||
        (typeof settlement === 'number' && settlement !== 0) ||
        (typeof spring === 'number' && spring !== 0)
      ) {
        components.add(component)
      }
    }
  }
  return byNode
}

/** 矩阵局部端力可解释的框架单元类型（线性 / 塑性铰 / 共旋梁柱同为局部 12 元组）。 */
const isFrameLocalEndForceType = isFrame3dLocalElementType

/**
 * frame3d 局部 12 元组的六类分量：两端各 6 个。
 *
 * 顺序与既有端力表一致（轴力 / 剪力 Vv / 剪力 Vw / 扭矩 / 弯矩 Mv / 弯矩 Mw）。
 */
const END_FORCE_COMPONENT_DEFS = [
  { label: '轴力', unit: 'N', i: 0, j: 6 },
  { label: '剪力Vv', unit: 'N', i: 1, j: 7 },
  { label: '剪力Vw', unit: 'N', i: 2, j: 8 },
  { label: '扭矩', unit: 'N·m', i: 3, j: 9 },
  { label: '弯矩Mv', unit: 'N·m', i: 4, j: 10 },
  { label: '弯矩Mw', unit: 'N·m', i: 5, j: 11 },
] as const

/** 反应谱方向名（与 IR 的 dir 0/1/2 对应）。 */
const SPECTRUM_DIR_NAMES = ['X', 'Y', 'Z'] as const

interface ValidatedCsr {
  readonly values: readonly number[]
  readonly offsets: readonly number[]
  readonly elementIds: readonly number[]
  readonly bases: readonly string[]
  readonly types: readonly string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumberArray(value: unknown): value is readonly number[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === 'number' && Number.isFinite(item))
  )
}

function isIntegerArray(value: unknown): value is readonly number[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'number' && Number.isInteger(item))
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function csvFailure(code: string, message: string, field = 'case'): { ok: false; error: CsvError } {
  return { ok: false, error: { code, message, field } }
}

/**
 * 端力表结构校验（新格式：独立 RSA 幅值与组合包络）。
 *
 * 与旧静力导出的"不认识的段报告跳过"不同：新格式必须先把 CSR 布局查清楚，
 * 布局本身不自洽时不能安全切段，返回可操作错误而不是输出半张表。
 */
function validateCsrTable(
  value: unknown,
  label: string,
): { ok: true; table: ValidatedCsr } | { ok: false; message: string } {
  if (!isRecord(value)) return { ok: false, message: `${label} 不是对象` }
  const values = value['values']
  const offsets = value['offsets']
  const elementIds = value['elementIds']
  const bases = value['bases']
  const types = value['types']
  if (!isFiniteNumberArray(values))return { ok: false, message: `${label} 的 values 不是有限数值数组` }
  if (!isIntegerArray(offsets)) return { ok: false, message: `${label} 的 offsets 不是整数数组` }
  if (!isIntegerArray(elementIds)) return { ok: false, message: `${label} 的 elementIds 不是整数数组` }
  if (!isStringArray(bases)) return { ok: false, message: `${label} 的 bases 缺失或不是字符串数组` }
  if (!isStringArray(types)) return { ok: false, message: `${label} 的 types 缺失或不是字符串数组` }
  if (offsets.length !== elementIds.length + 1) {
    return {
      ok: false,
      message: `${label} 的 offsets 长度 ${offsets.length} 与 elementIds 长度 ${elementIds.length} 不匹配`,
    }
  }
  if (bases.length !== elementIds.length || types.length !== elementIds.length) {
    return {
      ok: false,
      message:
        `${label} 的 bases/types 长度与 elementIds 长度 ${elementIds.length} 不一致（` +
        `${bases.length}/${types.length}）`,
    }
  }
  if (offsets[0] !== 0) return { ok: false, message: `${label} 的 offsets[0] 不是 0` }
  if (offsets[offsets.length - 1] !== values.length) {
    return {
      ok: false,
      message: `${label} 的 offsets 末元素 ${String(offsets[offsets.length - 1])} 与 values 长度 ${values.length} 不一致`,
    }
  }
  for (let index = 0; index < elementIds.length; index += 1) {
    const start = offsets[index]
    const end = offsets[index + 1]
    if (
      start === undefined ||
      end === undefined ||
      start < 0 ||
      end < start ||
      end > values.length
    ) {
      return { ok: false, message: `${label} 第 ${index + 1} 段 offsets 越界` }
    }
  }
  return {
    ok: true,
    table: {
      values,
      offsets,
      elementIds,
      bases,
      types,
    },
  }
}

function sameCsrLayout(a: ValidatedCsr, b: ValidatedCsr): boolean {
  const sameNumbers = (left: readonly number[], right: readonly number[]): boolean =>
    left.length === right.length && left.every((value, index) => value === right[index])
  const sameStrings = (left: readonly string[], right: readonly string[]): boolean =>
    left.length === right.length && left.every((value, index) => value === right[index])
  return (
    sameNumbers(a.offsets, b.offsets) &&
    sameNumbers(a.elementIds, b.elementIds) &&
    sameStrings(a.bases, b.bases) &&
    sameStrings(a.types, b.types)
  )
}

/**
 * 含 RSA 的 `linear-add` 组合包络 → CSV 前的完整性校验。
 *
 * ADR-0075：**只在新包络结构完整时导出**。包络的 `omissions` 非空，或
 * min/max/governing 任一缺少位移/反力/端力、长度与模型自由度不一致、端力布局
 * 对不上时，直接返回可操作错误；不截断、不补零，也不把 governing 当普通静力
 * 组合的四表导出。
 */
function validateEnvelopeForCsv(
  selected: string,
  envelope: SerializedEnvelopeCaseResult,
  expectedDofCount: number,
): { ok: true } | { ok: false; error: CsvError } {
  const raw = envelope as unknown as Record<string, unknown>
  const omissions = raw['omissions']
  if (!Array.isArray(omissions)) {
    return csvFailure(
      'envelope-incomplete',
      `组合「${selected}」的包络结果缺少 omissions 数组，无法确认包络是否完整；` +
        'CSV 只在包络字段完整时导出，不会猜测或补零。',
    )
  }
  if (omissions.length > 0) {
    const details = omissions
      .map((item) => {
        if (!isRecord(item)) return String(item)
        const quantity = typeof item['quantity'] === 'string' ? item['quantity'] : '未知量'
        const reason = typeof item['reason'] === 'string' ? item['reason'] : '未说明原因'
        const source = typeof item['source'] === 'string' ? `（来源「${item['source']}」）` : ''
        return `${quantity}${source}：${reason}`
      })
      .join('；')
    return csvFailure(
      'envelope-incomplete',
      `组合「${selected}」的包络不完整（omissions 非空）：${details}。` +
        'CSV 只在包络字段/覆盖完整时导出；不会截断缺项或按 0 补齐，也不把 governing 冒充普通静力组合。' +
        '请先按上述原因重新求解或补全逐模端力/反力能力。',
    )
  }
  const sources = raw['sources']
  if (!Array.isArray(sources) || sources.length === 0) {
    return csvFailure(
      'envelope-incomplete',
      `组合「${selected}」的包络结果缺少 sources（分项来源），无法写明 min/max 的组合语义；` +
        'CSV 只在包络结构完整时导出。',
    )
  }
  if (
    !sources.every(
      (source) =>
        isRecord(source) &&
        typeof source['name'] === 'string' &&
        typeof source['factor'] === 'number' &&
        (source['kind'] === 'static' || source['kind'] === 'response-spectrum'),
    )
  ) {
    return csvFailure(
      'envelope-incomplete',
      `组合「${selected}」的包络来源（sources）结构不完整：每一项都需要 name / factor / kind；` +
        '无法写明 min/max 的组合语义，不导出。',
    )
  }

  const branches: { readonly name: string; readonly csr: ValidatedCsr }[] = []
  let displacementLength: number | undefined
  let reactionLength: number | undefined
  for (const branchName of ['min', 'max', 'governing'] as const) {
    const branch = raw[branchName]
    if (!isRecord(branch)) {
      return csvFailure(
        'envelope-incomplete',
        `组合「${selected}」的包络缺少 ${branchName} 支：min/max/governing 三支必须同时存在，` +
          '不会只导出其中一支。',
      )
    }
    const displacements = branch['displacements']
    if (!isFiniteNumberArray(displacements)) {
      return csvFailure(
        'envelope-incomplete',
        `组合「${selected}」的 ${branchName} 支缺少位移结果（displacements）或含非有限值；` +
          '无法导出逐分量位移包络，不按 0 补齐。',
      )
    }
    if (displacements.length !== expectedDofCount) {
      return csvFailure(
        'envelope-incomplete',
        `组合「${selected}」的 ${branchName} 支位移数组长度 ${displacements.length} 与模型自由度数 ` +
          `${expectedDofCount} 不一致；无法把位移包络可靠对应到结点，不导出截断结果。`,
      )
    }
    const reactions = branch['reactions']
    if (!isFiniteNumberArray(reactions)) {
      return csvFailure(
        'envelope-incomplete',
        `组合「${selected}」的 ${branchName} 支缺少支座反力结果（reactions）或含非有限值；` +
          '无法导出逐分量反力包络，不按 0 补齐。',
      )
    }
    if (reactions.length !== expectedDofCount) {
      return csvFailure(
        'envelope-incomplete',
        `组合「${selected}」的 ${branchName} 支反力数组长度 ${reactions.length} 与模型自由度数 ` +
          `${expectedDofCount} 不一致；无法把反力包络可靠对应到结点，不导出截断结果。`,
      )
    }
    const csr = validateCsrTable(
      branch['localEndForces'] ?? branch['globalEndForces'],
      `${branchName} 支 localEndForces / globalEndForces`,
    )
    if (!csr.ok) {
      return csvFailure(
        'envelope-incomplete',
        `组合「${selected}」的 ${branchName} 支端力表结构不完整：${csr.message}；` +
          '无法导出逐分量端力包络，不截断或补零。',
      )
    }
    if (displacementLength === undefined) displacementLength = displacements.length
    if (reactionLength === undefined) reactionLength = reactions.length
    branches.push({ name: branchName, csr: csr.table })
  }
  const [min, max, governing] = branches
  if (min === undefined || max === undefined || governing === undefined) {
    return csvFailure(
      'envelope-incomplete',
      `组合「${selected}」的包络三支不完整；CSV 只在 min/max/governing 同时存在时导出。`,
    )
  }
  if (!sameCsrLayout(min.csr, max.csr) || !sameCsrLayout(min.csr, governing.csr)) {
    return csvFailure(
      'envelope-incomplete',
      `组合「${selected}」的 min/max/governing 端力表布局不一致（单元 id/offsets/bases/types 必须相同）；` +
        '无法逐分量形成包络，不截断或按 0 补齐。',
    )
  }
  return { ok: true }
}

/** 独立 RSA 工况 → CSV 前的结构校验（幅值量，不要求端力/反力能力齐全）。 */
function validateSpectrumForCsv(
  selected: string,
  outcome: ExportableSpectrumOutcome,
  expectedDofCount: number,
): { ok: true } | { ok: false; error: CsvError } {
  const raw = outcome as unknown as Record<string, unknown>
  const spectrum = raw['responseSpectrum']
  if (!isRecord(spectrum)) {
    return csvFailure(
      'spectrum-incomplete',
      `反应谱工况「${selected}」缺少 responseSpectrum 结果，无法导出幅值表；请重新求解或检查求解器实现。`,
    )
  }
  const combined = spectrum['combined']
  if (!isFiniteNumberArray(combined)) {
    return csvFailure(
      'spectrum-incomplete',
      `反应谱工况「${selected}」缺少位移幅值 combined 或含非有限值，无法导出位移幅值表；不补零。`,
    )
  }
  if (combined.length !== expectedDofCount) {
    return csvFailure(
      'spectrum-incomplete',
      `反应谱工况「${selected}」的位移幅值数组长度 ${combined.length} 与模型自由度数 ${expectedDofCount} ` +
        '不一致；无法可靠对应到结点，不导出截断结果。',
    )
  }
  if (spectrum['method'] !== 'SRSS' && spectrum['method'] !== 'CQC' && spectrum['method'] !== 'ABS') {
    return csvFailure(
      'spectrum-incomplete',
      `反应谱工况「${selected}」的 method 不是 SRSS / CQC / ABS，无法写明组合方法，不导出。`,
    )
  }
  if (
    typeof spectrum['dampingRatio'] !== 'number' ||
    !Number.isFinite(spectrum['dampingRatio'])
  ) {
    return csvFailure(
      'spectrum-incomplete',
      `反应谱工况「${selected}」缺少有限的阻尼比 dampingRatio，不导出。`,
    )
  }
  if (
    typeof spectrum['modesUsed'] !== 'number' ||
    !Number.isInteger(spectrum['modesUsed']) ||
    spectrum['modesUsed'] < 0
  ) {
    return csvFailure(
      'spectrum-incomplete',
      `反应谱工况「${selected}」的 modesUsed 不是非负整数，不导出。`,
    )
  }
  if (!isFiniteNumberArray(spectrum['massRatioByDir'])) {
    return csvFailure(
      'spectrum-incomplete',
      `反应谱工况「${selected}」的质量参与比 massRatioByDir 不是有限数值数组，不导出。`,
    )
  }
  if (
    typeof spectrum['targetMassRatio'] !== 'number' ||
    !Number.isFinite(spectrum['targetMassRatio'])
  ) {
    return csvFailure(
      'spectrum-incomplete',
      `反应谱工况「${selected}」缺少有限的目标质量参与比 targetMassRatio，不导出。`,
    )
  }
  const periodRange = spectrum['periodRange']
  if (
    !isRecord(periodRange) ||
    typeof periodRange['min'] !== 'number' ||
    !Number.isFinite(periodRange['min']) ||
    typeof periodRange['max'] !== 'number' ||
    !Number.isFinite(periodRange['max'])
  ) {
    return csvFailure(
      'spectrum-incomplete',
      `反应谱工况「${selected}」的周期范围 periodRange 缺少有限 min / max，不导出。`,
    )
  }
  const byDirection = spectrum['byDirection']
  if (
    !Array.isArray(byDirection) ||
    byDirection.some(
      (direction) =>
        !isRecord(direction) ||
        typeof direction['dir'] !== 'number' ||
        !Number.isFinite(direction['dir']) ||
        typeof direction['factor'] !== 'number' ||
        !Number.isFinite(direction['factor']) ||
        typeof direction['modesUsed'] !== 'number' ||
        !Number.isFinite(direction['modesUsed']) ||
        typeof direction['massRatio'] !== 'number' ||
        !Number.isFinite(direction['massRatio']) ||
        typeof direction['spectrumMax'] !== 'number' ||
        !Number.isFinite(direction['spectrumMax']) ||
        typeof direction['combinedScalar'] !== 'number' ||
        !Number.isFinite(direction['combinedScalar']) ||
        typeof direction['maxDisplacement'] !== 'number' ||
        !Number.isFinite(direction['maxDisplacement']),
    )
  ) {
    return csvFailure(
      'spectrum-incomplete',
      `反应谱工况「${selected}」的方向摘要 byDirection 结构不完整或含非有限值，不导出。`,
    )
  }
  const directionalFactors = spectrum['directionalFactors']
  if (
    !Array.isArray(directionalFactors) ||
    directionalFactors.some(
      (entry) =>
        !isRecord(entry) ||
        typeof entry['dir'] !== 'number' ||
        !Number.isFinite(entry['dir']) ||
        typeof entry['factor'] !== 'number' ||
        !Number.isFinite(entry['factor']),
    )
  ) {
    return csvFailure(
      'spectrum-incomplete',
      `反应谱工况「${selected}」的方向系数 directionalFactors 结构不完整或含非有限值，不导出。`,
    )
  }
  if (!isStringArray(spectrum['warnings'])) {
    return csvFailure(
      'spectrum-incomplete',
      `反应谱工况「${selected}」的 warnings 不是字符串数组，不导出。`,
    )
  }
  const amplitude = spectrum['amplitude']
  if (amplitude === undefined) return { ok: true } // 旧结果 / 无能力：导出元数据与位移，说明中写清缺项
  if (!isRecord(amplitude)) {
    return csvFailure(
      'spectrum-incomplete',
      `反应谱工况「${selected}」的 amplitude 不是对象，无法确认端力/反力幅值；不按 0 补齐。`,
    )
  }
  const omissions = amplitude['omissions']
  if (!Array.isArray(omissions)) {
    return csvFailure(
      'spectrum-incomplete',
      `反应谱工况「${selected}」的 amplitude 缺少 omissions 数组，无法说明缺项；不猜测或补零。`,
    )
  }
  const endForces = amplitude['endForces']
  if (endForces !== undefined) {
    const csr = validateCsrTable(endForces, '端力幅值表')
    if (!csr.ok) {
      return csvFailure(
        'spectrum-incomplete',
        `反应谱工况「${selected}」的端力幅值表结构不完整：${csr.message}；无法导出逐分量幅值，不截断。`,
      )
    }
  }
  const reactions = amplitude['reactions']
  if (reactions !== undefined) {
    if (!isFiniteNumberArray(reactions)) {
      return csvFailure(
        'spectrum-incomplete',
        `反应谱工况「${selected}」的反力幅值不是有限数值数组；无法导出反力幅值，不补零。`,
      )
    }
    if (reactions.length !== expectedDofCount) {
      return csvFailure(
        'spectrum-incomplete',
        `反应谱工况「${selected}」的反力幅值长度 ${reactions.length} 与模型自由度数 ${expectedDofCount} ` +
          '不一致；无法可靠对应到约束自由度，不导出截断结果。',
      )
    }
  }
  for (const key of ['reactionDofs', 'omittedReactionDofs'] as const) {
    const dofs = amplitude[key]
    if (dofs === undefined) continue
    if (!isIntegerArray(dofs)) {
      return csvFailure(
        'spectrum-incomplete',
        `反应谱工况「${selected}」的 ${key} 不是整数数组，无法判断反力幅值覆盖范围。`,
      )
    }
    if (dofs.some((dof) => dof < 0 || dof >= expectedDofCount)) {
      return csvFailure(
        'spectrum-incomplete',
        `反应谱工况「${selected}」的 ${key} 含越界自由度下标（总自由度数 ${expectedDofCount}）。`,
      )
    }
  }
  return { ok: true }
}

/** 从文档派生模型；失败时返回可操作错误（与旧静力导出同一文案）。 */
function deriveForCsv(
  document: NonNullable<StructSnapshotLike['document']>,
): { ok: true; derived: DerivationResult } | { ok: false; error: CsvError } {
  try {
    return { ok: true, derived: StructModelStore.from(document).derive() }
  } catch (error) {
    return {
      ok: false,
      error: {
        code: 'derive-failed',
        message:
          `结果存在，但当前文档派生失败，无法把位移/反力对应到结点：` +
          `${error instanceof Error ? error.message : String(error)}；` +
          '请先按文档问题清单修正模型再导出。',
        field: 'document',
      },
    }
  }
}

/** 普通静力工况 / 静力组合 → 原有四张表（行为保持完全不变）。 */
function staticCsvSections(
  derived: DerivationResult,
  selected: string,
  caseResult: SerializedCaseResult,
): string[] {
  const model = derived.model
  const dofs = model.dofs
  const nodeIndex = nodeIndexById(model)
  const notes: (readonly unknown[])[] = []

  /* ── 结点位移 ── */
  const displacementRows: (readonly unknown[])[] = []
  for (const node of [...model.nodes].sort((a, b) => a.id - b.id)) {
    // 自由度布局按 `model.nodes` 的**位置**，不是按结点 id 减一：v8 的结点 id
    // 可以稀疏（joint id），派生后的分析结点也可能不连续。
    const base = (nodeIndex.get(node.id) ?? 0) * dofs
    const values = caseResult.displacements
    displacementRows.push([
      node.id,
      node.coords[0],
      node.coords[1],
      node.coords[2],
      at(values, base + 0),
      at(values, base + 1),
      at(values, base + 2),
      dofs >= 6 ? at(values, base + 3) : '',
      dofs >= 6 ? at(values, base + 4) : '',
      dofs >= 6 ? at(values, base + 5) : '',
    ])
  }
  if (caseResult.displacements === undefined) {
    notes.push(['结点位移', '求解器未导出位移（displacements 缺省），本表只有结点坐标。'])
  }

  /* ── 单元端力（局部坐标） ── */
  const endForceRows: (readonly unknown[])[] = []
  // 非线性参考工况把端力放在 `globalEndForces`（逐段 bases/types 仍可含局部
  // 12 元组，例如 frame3d-plastic）；线性结果在 `localEndForces`。两者都缺才
  // 是没有端力。
  const table = caseResult.localEndForces ?? caseResult.globalEndForces
  if (table === undefined) {
    notes.push([
      '单元端力',
      '求解器未导出逐单元端力（localEndForces 与 globalEndForces 均缺省），端力表只有表头。',
    ])
  } else if (table.offsets.length !== table.elementIds.length + 1) {
    notes.push([
      '单元端力',
      `端力表 offsets 长度 ${table.offsets.length} 与单元数 ${table.elementIds.length} 不匹配，` +
        '无法安全切段，端力表只有表头。',
    ])
  } else {
    const skipped: string[] = []
    for (let index = 0; index < table.elementIds.length; index += 1) {
      const start = table.offsets[index]
      const end = table.offsets[index + 1]
      const elementId = table.elementIds[index]
      if (
        start === undefined ||
        end === undefined ||
        elementId === undefined ||
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 0 ||
        end < start ||
        end > table.values.length
      ) {
        skipped.push(`第 ${index + 1} 段 offsets 越界`)
        continue
      }
      const type = table.types?.[index] ?? ''
      const basis = table.bases?.[index] ?? ''
      const values = table.values.slice(start, end)
      // 只有局部坐标的 12 元组能拆成 六分量 × 两端。壳单元是 24 元组（全局节点力），
      // 硬按 12 元组切会读成另一端的力——所以不认识的段只报告、不硬写数字。
      if (isFrameLocalEndForceType(type) && basis === 'local' && values.length === 12) {
        endForceRows.push([
          elementId,
          type,
          'i',
          values[0],
          values[1],
          values[2],
          values[3],
          values[4],
          values[5],
          basis,
        ])
        endForceRows.push([
          elementId,
          type,
          'j',
          values[6],
          values[7],
          values[8],
          values[9],
          values[10],
          values[11],
          basis,
        ])
      } else {
        skipped.push(`${elementId}（${type === '' ? '类型未知' : type}/${basis === '' ? '基准未知' : basis}，${values.length} 元组）`)
      }
    }
    if (endForceRows.some((row) => row[1] === 'frame3d-corotational')) {
      notes.push([
        '单元端力',
        '共旋单元（frame3d-corotational）局部端力基于变形后局部坐标系。',
      ])
    }
    if (skipped.length > 0) {
      notes.push([
        '单元端力',
        `跳过了 ${skipped.length} 段非局部 frame3d 端力（无法拆成六分量 × 两端）：${skipped.join('、')}`,
      ])
    }
  }

  /* ── 支座反力 ── */
  const reactions = caseResult.reactions
  const restraintNodes = [...new Set((model.restraints ?? []).map((restraint) => restraint.node))].sort(
    (a, b) => a - b,
  )
  const reactionRows: (readonly unknown[])[] = []
  const reactionByNode = new Map<number, readonly number[]>()
  if (reactions !== undefined) {
    // 反力缺省时**不写空行**：一行只有结点号和空值的"反力"看起来像零，
    // 比没有这一行更容易被误读；缺什么由后面的 `# 说明` 写清楚。
    for (const nodeId of restraintNodes) {
      const position = nodeIndex.get(nodeId)
      if (position === undefined) continue
      const base = position * dofs
      const values = [0, 1, 2, 3, 4, 5].map((offset) => at(reactions, base + offset))
      reactionRows.push([nodeId, selected, ...values])
      reactionByNode.set(
        nodeId,
        [0, 1, 2, 3, 4, 5].map((offset) => {
          const value = at(reactions, base + offset)
          return typeof value === 'number' ? value : 0
        }),
      )
    }
  }
  if (caseResult.reactions === undefined) {
    notes.push(['支座反力', '求解器未导出支座反力（reactions 缺省），反力表只有表头。'])
  } else if (restraintNodes.length === 0) {
    notes.push(['支座反力', '模型没有支座（restraints 为空），没有反力可导出。'])
  }

  /* ── 平衡：支座反力的合力与对原点的合力矩 ── */
  const equilibriumRows: (readonly unknown[])[] = []
  if (reactions !== undefined && reactionByNode.size > 0) {
    const sum = [0, 0, 0, 0, 0, 0]
    const coordsById = new Map(model.nodes.map((node) => [node.id, node.coords]))
    for (const [nodeId, values] of reactionByNode) {
      const coords = coordsById.get(nodeId) ?? [0, 0, 0]
      const fx = values[0] ?? 0
      const fy = values[1] ?? 0
      const fz = values[2] ?? 0
      const mx = values[3] ?? 0
      const my = values[4] ?? 0
      const mz = values[5] ?? 0
      sum[0] = (sum[0] ?? 0) + fx
      sum[1] = (sum[1] ?? 0) + fy
      sum[2] = (sum[2] ?? 0) + fz
      // 对原点的合力矩：结点反力矩 + r × F。只累加结点反力矩会漏掉偏心竖向
      // 反力产生的倾覆力矩，那个数字看起来像"平衡"，实际不满足整体力矩平衡。
      sum[3] = (sum[3] ?? 0) + mx + (coords[1] * fz - coords[2] * fy)
      sum[4] = (sum[4] ?? 0) + my + (coords[2] * fx - coords[0] * fz)
      sum[5] = (sum[5] ?? 0) + mz + (coords[0] * fy - coords[1] * fx)
    }
    for (const [index, label] of ['ΣFx', 'ΣFy', 'ΣFz', 'ΣMx', 'ΣMy', 'ΣMz'].entries()) {
      equilibriumRows.push([label, sum[index] ?? 0])
    }
  } else if (reactions !== undefined) {
    notes.push(['平衡', '没有支座反力，无法计算合力/合力矩。'])
  }

  const sections = [
    csvSection('结点位移', DISPLACEMENT_HEADER, displacementRows),
    csvSection('单元端力（局部坐标）', END_FORCE_HEADER, endForceRows),
    csvSection('支座反力', REACTION_HEADER, reactionRows),
    csvSection('平衡', EQUILIBRIUM_HEADER, equilibriumRows),
  ]
  if (notes.length > 0) sections.push(csvSection('说明', ['项', '值'], notes))
  return sections
}

/** 含 RSA 组合包络 → 明确的逐分量 min/max/governing 表（不套用静力四表）。 */
function envelopeCsvSections(
  derived: DerivationResult,
  selected: string,
  envelope: SerializedEnvelopeCaseResult,
): string[] {
  const model = derived.model
  const dofs = model.dofs
  const nodeIndex = nodeIndexById(model)
  const branch = {
    min: envelope.min,
    max: envelope.max,
    governing: envelope.governing,
  }

  const infoRows: (readonly unknown[])[] = [
    ['组合', selected],
    ['包络类型', '含反应谱的 linear-add 组合包络（逐分量 min/max/governing）'],
    [
      '逐分量公式',
      'min = S − R；max = S + R；S 为非 RSA 来源的 linear-add 静力线性组合，' +
        'R = Σ |factor|·M（RSA 正幅值按组合系数绝对值相加）',
    ],
    [
      'governing 约定',
      '逐分量取 |min| 与 |max| 较大者；绝对值相等取 max；逐分量最不利，' +
        '不代表单一时刻或单一受力状态',
    ],
    ['缺项', '无（omissions 为空；min/max/governing 的位移、端力、反力均存在）'],
  ]
  const sourceRows = envelope.sources.map((source) => [source.name, source.kind, source.factor])

  /* ── 结点位移包络：每个结点 × 每个分量各一行 ── */
  const displacementRows: (readonly unknown[])[] = []
  const nodes = [...model.nodes].sort((a, b) => a.id - b.id)
  const componentCount = Math.min(dofs, NODE_COMPONENT_LABELS.length)
  for (const node of nodes) {
    const base = (nodeIndex.get(node.id) ?? 0) * dofs
    for (let component = 0; component < componentCount; component += 1) {
      displacementRows.push([
        selected,
        node.id,
        node.coords[0],
        node.coords[1],
        node.coords[2],
        NODE_COMPONENT_LABELS[component],
        at(branch.min.displacements, base + component),
        at(branch.max.displacements, base + component),
        at(branch.governing.displacements, base + component),
        NODE_COMPONENT_UNITS[component],
      ])
    }
  }

  /* ── 端力包络：局部 frame3d 拆六分量；其它段按原始分量导出（不丢段） ── */
  const endForceRows: (readonly unknown[])[] = []
  const rawEndForceRows: (readonly unknown[])[] = []
  const tables = {
    min: branch.min.localEndForces ?? branch.min.globalEndForces,
    max: branch.max.localEndForces ?? branch.max.globalEndForces,
    governing: branch.governing.localEndForces ?? branch.governing.globalEndForces,
  }
  const reference = tables.governing
  if (reference !== undefined) {
    for (let index = 0; index < reference.elementIds.length; index += 1) {
      const start = reference.offsets[index] ?? 0
      const end = reference.offsets[index + 1] ?? start
      const elementId = reference.elementIds[index] ?? 0
      const type = reference.types?.[index] ?? ''
      const basis = reference.bases?.[index] ?? ''
      const segmentLength = end - start
      if (isFrameLocalEndForceType(type) && basis === 'local' && segmentLength === 12) {
        for (const def of END_FORCE_COMPONENT_DEFS) {
          for (const endName of ['i', 'j'] as const) {
            const componentOffset = endName === 'i' ? def.i : def.j
            endForceRows.push([
              selected,
              elementId,
              type,
              endName,
              def.label,
              at(tables.min?.values, start + componentOffset),
              at(tables.max?.values, start + componentOffset),
              at(tables.governing?.values, start + componentOffset),
              def.unit,
              basis,
            ])
          }
        }
      } else {
        for (let offset = 0; offset < segmentLength; offset += 1) {
          rawEndForceRows.push([
            selected,
            elementId,
            type,
            basis,
            `c${offset}`,
            at(tables.min?.values, start + offset),
            at(tables.max?.values, start + offset),
            at(tables.governing?.values, start + offset),
          ])
        }
      }
    }
  }

  /* ── 支座反力包络：只列约束结点，每个分量一行 ── */
  const restraintNodes = [
    ...new Set((model.restraints ?? []).map((restraint) => restraint.node)),
  ].sort((a, b) => a - b)
  const reactionRows: (readonly unknown[])[] = []
  for (const nodeId of restraintNodes) {
    const position = nodeIndex.get(nodeId)
    if (position === undefined) continue
    const base = position * dofs
    for (let component = 0; component < componentCount; component += 1) {
      reactionRows.push([
        selected,
        nodeId,
        REACTION_COMPONENT_LABELS[component],
        at(branch.min.reactions, base + component),
        at(branch.max.reactions, base + component),
        at(branch.governing.reactions, base + component),
        NODE_COMPONENT_UNITS[component] === 'm' ? 'N' : 'N·m',
      ])
    }
  }

  const notes: (readonly unknown[])[] = [
    [
      '包络语义',
      'min/max 是逐分量极值，不要求来自同一时刻；governing 逐分量取绝对值较大的一支' +
        '（绝对值相等取 max），不能当作真实受力状态或普通静力组合读数。',
    ],
    [
      '平衡',
      '组合包络不提供平衡表：逐分量极值不构成单一受力状态，支座反力的合力/合力矩没有物理意义。',
    ],
  ]
  if (rawEndForceRows.length > 0) {
    notes.push([
      '端力原始分量',
      '有非局部 frame3d 12 元组的端力段，未拆成六分量梁端力；' +
        '已在「其它单元端力包络（原始分量，逐分量 min/max/governing）」按原始分量导出（不截断）。',
    ])
  }
  if (restraintNodes.length === 0) {
    notes.push(['支座反力', '模型没有支座（restraints 为空），反力包络表只有表头。'])
  }

  const sections = [
    csvSection('组合包络信息', ['项', '值'], infoRows),
    csvSection('组合来源', ['来源', '类型', '系数'], sourceRows),
    csvSection(
      '结点位移包络（逐分量 min/max/governing）',
      ['组合', '结点', 'X(m)', 'Y(m)', 'Z(m)', '分量', 'min', 'max', 'governing', '单位'],
      displacementRows,
    ),
    csvSection(
      '单元端力包络（局部坐标，逐分量 min/max/governing）',
      ['组合', '单元', '类型', '端', '分量', 'min', 'max', 'governing', '单位', '基准'],
      endForceRows,
    ),
  ]
  if (rawEndForceRows.length > 0) {
    sections.push(
      csvSection(
        '其它单元端力包络（原始分量，逐分量 min/max/governing）',
        ['组合', '单元', '类型', '基准', '分量下标', 'min', 'max', 'governing'],
        rawEndForceRows,
      ),
    )
  }
  sections.push(
    csvSection(
      '支座反力包络（逐分量 min/max/governing）',
      ['组合', '结点', '分量', 'min', 'max', 'governing', '单位'],
      reactionRows,
    ),
    csvSection('说明', ['项', '值'], notes),
  )
  return sections
}

/** 独立 RSA 工况 → 幅值表（明确标注“幅值、无符号”，缺能力时写清原因）。 */
function spectrumCsvSections(
  derived: DerivationResult,
  selected: string,
  outcome: ExportableSpectrumOutcome,
): string[] {
  const model = derived.model
  const dofs = model.dofs
  const nodeIndex = nodeIndexById(model)
  const spectrum: SerializedSpectrumOutcome = outcome.responseSpectrum
  const rawSpectrum = spectrum as unknown as Record<string, unknown>
  const rawAmplitude = rawSpectrum['amplitude']
  const amplitude = isRecord(rawAmplitude) ? rawAmplitude : undefined
  const amplitudeOmissions: Record<string, unknown>[] = Array.isArray(amplitude?.['omissions'])
    ? (amplitude['omissions'] as unknown[]).filter(isRecord)
    : []
  const omissionFor = (quantity: string): string | undefined => {
    const found = amplitudeOmissions.find((entry) => entry['quantity'] === quantity)
    return found !== undefined && typeof found['reason'] === 'string' ? found['reason'] : undefined
  }

  const ratios = spectrum.massRatioByDir
    .map((ratio, dir) => `${SPECTRUM_DIR_NAMES[dir] ?? String(dir)}=${formatNumber(ratio)}`)
    .join('、')
  const directionFactors = spectrum.directionalFactors
    .map((entry) => `${SPECTRUM_DIR_NAMES[entry.dir] ?? String(entry.dir)}=${formatNumber(entry.factor)}`)
    .join('、')
  const warnings = spectrum.warnings.length > 0 ? spectrum.warnings.join('；') : '无'

  const infoRows: (readonly unknown[])[] = [
    ['工况', selected],
    ['类型', '独立反应谱工况（正幅值、无符号；不提供带符号变形/内力）'],
    ['组合方法', spectrum.method],
    ['阻尼比', spectrum.dampingRatio],
    ['使用模态数', spectrum.modesUsed],
    ['目标质量参与比', spectrum.targetMassRatio],
    ['累计质量参与比', ratios],
    ['周期范围(s)', `${formatNumber(spectrum.periodRange.min)}–${formatNumber(spectrum.periodRange.max)}`],
    ['方向系数', directionFactors],
    [
      '幅值语义',
      '幅值、无符号：位移与端力/反力都是模态及方向组合后的正幅值，同一幅值不对应任何单一时刻或方向；' +
        '独立 RSA 工况不提供带符号变形/内力。需要带符号包络时，请查看含该工况的 linear-add 组合。',
    ],
    ['警告', warnings],
  ]

  const directionRows = spectrum.byDirection.map((direction) => [
    SPECTRUM_DIR_NAMES[direction.dir] ?? String(direction.dir),
    direction.factor,
    direction.modesUsed,
    direction.massRatio,
    direction.spectrumMax,
    direction.combinedScalar,
    direction.maxDisplacement,
  ])

  /* ── 结点位移幅值 ── */
  const displacementRows: (readonly unknown[])[] = []
  for (const node of [...model.nodes].sort((a, b) => a.id - b.id)) {
    const base = (nodeIndex.get(node.id) ?? 0) * dofs
    displacementRows.push([
      node.id,
      node.coords[0],
      node.coords[1],
      node.coords[2],
      at(spectrum.combined, base + 0),
      at(spectrum.combined, base + 1),
      at(spectrum.combined, base + 2),
      dofs >= 6 ? at(spectrum.combined, base + 3) : '',
      dofs >= 6 ? at(spectrum.combined, base + 4) : '',
      dofs >= 6 ? at(spectrum.combined, base + 5) : '',
    ])
  }

  /* ── 端力幅值 ── */
  const endForceRows: (readonly unknown[])[] = []
  const rawEndForceRows: (readonly unknown[])[] = []
  const endForcesValue = amplitude?.['endForces']
  const validatedEndForces =
    endForcesValue === undefined ? undefined : validateCsrTable(endForcesValue, '端力幅值表')
  const endForces = validatedEndForces?.ok === true ? validatedEndForces.table : undefined
  if (endForces !== undefined) {
    for (let index = 0; index < endForces.elementIds.length; index += 1) {
      const start = endForces.offsets[index] ?? 0
      const end = endForces.offsets[index + 1] ?? start
      const elementId = endForces.elementIds[index] ?? 0
      const type = endForces.types[index] ?? ''
      const basis = endForces.bases[index] ?? ''
      const segmentLength = end - start
      if (isFrameLocalEndForceType(type) && basis === 'local' && segmentLength === 12) {
        for (const def of END_FORCE_COMPONENT_DEFS) {
          for (const endName of ['i', 'j'] as const) {
            const componentOffset = endName === 'i' ? def.i : def.j
            endForceRows.push([
              elementId,
              type,
              endName,
              def.label,
              at(endForces.values, start + componentOffset),
              def.unit,
              basis,
            ])
          }
        }
      } else {
        for (let offset = 0; offset < segmentLength; offset += 1) {
          rawEndForceRows.push([
            elementId,
            type,
            basis,
            `c${offset}`,
            at(endForces.values, start + offset),
          ])
        }
      }
    }
  }

  /* ── 支座反力幅值 ── */
  const reactionRows: (readonly unknown[])[] = []
  const restraintNodes = [
    ...new Set((model.restraints ?? []).map((restraint) => restraint.node)),
  ].sort((a, b) => a - b)
  const reactionsValue = amplitude?.['reactions']
  const reactions = isFiniteNumberArray(reactionsValue) ? reactionsValue : undefined
  const reactionDofsValue = amplitude?.['reactionDofs']
  const reactionDofs = Array.isArray(reactionDofsValue)
    ? new Set(reactionDofsValue.filter((value): value is number => typeof value === 'number'))
    : undefined
  const omittedReactionDofsValue = amplitude?.['omittedReactionDofs']
  const omittedReactionDofs = new Set(
    Array.isArray(omittedReactionDofsValue)
      ? omittedReactionDofsValue.filter((value): value is number => typeof value === 'number')
      : [],
  )
  let unavailableReactionCount = 0
  if (reactions !== undefined) {
    const componentCount = Math.min(dofs, NODE_COMPONENT_LABELS.length)
    const supportDofs = supportDofsByNode(model)
    for (const nodeId of restraintNodes) {
      const position = nodeIndex.get(nodeId)
      if (position === undefined) continue
      const supported = supportDofs.get(nodeId)
      if (supported === undefined || supported.size === 0) continue
      const base = position * dofs
      for (let component = 0; component < componentCount; component += 1) {
        // 只列实际被约束 / 有弹簧的分量：自由转动不是"未恢复"，而是没有反力。
        if (!supported.has(component)) continue
        const globalDof = base + component
        const omitted =
          omittedReactionDofs.has(globalDof) ||
          (reactionDofs !== undefined && !reactionDofs.has(globalDof))
        if (omitted) {
          unavailableReactionCount += 1
          reactionRows.push([
            nodeId,
            REACTION_COMPONENT_LABELS[component],
            '',
            NODE_COMPONENT_UNITS[component] === 'm' ? 'N' : 'N·m',
            '未恢复（不代表 0）',
          ])
        } else {
          reactionRows.push([
            nodeId,
            REACTION_COMPONENT_LABELS[component],
            reactions[globalDof] ?? '',
            NODE_COMPONENT_UNITS[component] === 'm' ? 'N' : 'N·m',
            '有效',
          ])
        }
      }
    }
  }

  const notes: (readonly unknown[])[] = [
    [
      '平衡',
      '本表是幅值结果，不计算平衡：逐自由度正幅值不构成单一受力状态，支座反力的合力/合力矩没有物理意义。',
    ],
  ]
  if (amplitude === undefined) {
    notes.push([
      '缺项',
      '该反应谱结果缺少 amplitude（旧版本或求解器未提供正幅值端力/反力）；端力与反力幅值均未导出，' +
        '不按 0 补。请重新求解以生成完整结果。',
    ])
  }
  if (amplitude !== undefined) {
    for (const omission of amplitudeOmissions) {
      const quantity = typeof omission['quantity'] === 'string' ? omission['quantity'] : '未知量'
      const reason = typeof omission['reason'] === 'string' ? omission['reason'] : '未说明原因'
      const detail =
        typeof omission['elementId'] === 'number'
          ? `（单元 ${omission['elementId']}${typeof omission['type'] === 'string' ? `/${omission['type']}` : ''}）`
          : ''
      notes.push([`缺项（${quantity}）`, `${reason}${detail}`])
    }
    if (endForcesValue === undefined && omissionFor('end-forces') === undefined) {
      notes.push([
        '端力幅值',
        '该反应谱结果未提供正幅值端力（内核未恢复或旧结果缺字段）；不按 0 补。',
      ])
    }
    if (reactionsValue === undefined && omissionFor('reactions') === undefined) {
      notes.push([
        '反力幅值',
        '该反应谱结果未提供正幅值支座反力（内核未恢复或旧结果缺字段）；不按 0 补。',
      ])
    }
    if (reactionsValue !== undefined && !isFiniteNumberArray(reactionsValue)) {
      notes.push(['反力幅值', '反力幅值含非有限值，未能按约束自由度导出；不补零。'])
    }
    if (unavailableReactionCount > 0) {
      notes.push([
        '反力覆盖',
        `有 ${unavailableReactionCount} 个约束自由度未恢复（弹簧支座等），表中留空并标注“未恢复”，` +
          '不代表反力为 0。',
      ])
    }
  }
  if (rawEndForceRows.length > 0) {
    notes.push([
      '端力原始分量',
      '有非局部 frame3d 12 元组的端力幅值段，未拆成六分量梁端力；' +
        '已在「其它单元端力幅值（原始分量，无符号）」按原始分量导出（不截断）。',
    ])
  }

  const sections = [
    csvSection('反应谱信息', ['项', '值'], infoRows),
    csvSection(
      '方向摘要',
      ['方向', '系数', '使用模态数', '质量参与比', '谱最大值', '组合标量', '最大位移幅值(m)'],
      directionRows,
    ),
    csvSection(
      '结点位移幅值（无符号）',
      [
        '结点',
        'X(m)',
        'Y(m)',
        'Z(m)',
        'UX幅值(m)',
        'UY幅值(m)',
        'UZ幅值(m)',
        'RX幅值(rad)',
        'RY幅值(rad)',
        'RZ幅值(rad)',
      ],
      displacementRows,
    ),
    csvSection(
      '单元端力幅值（局部坐标，无符号）',
      ['单元', '类型', '端', '分量', '幅值', '单位', '基准'],
      endForceRows,
    ),
  ]
  if (rawEndForceRows.length > 0) {
    sections.push(
      csvSection(
        '其它单元端力幅值（原始分量，无符号）',
        ['单元', '类型', '基准', '分量下标', '幅值'],
        rawEndForceRows,
      ),
    )
  }
  sections.push(
    csvSection(
      '支座反力幅值（无符号）',
      ['结点', '分量', '幅值', '单位', '状态'],
      reactionRows,
    ),
    csvSection('说明', ['项', '值'], notes),
  )
  return sections
}

/**
 * 单工况/组合结果 → CSV。
 *
 * 静态/静力组合：位移 → 端力 → 反力 → 平衡（原有四表，行为不变）。
 * 含 RSA 的组合：只导出完整包络的逐分量 min/max/governing 表。
 * 独立 RSA 工况：导出正幅值表并标明“幅值、无符号”。
 *
 * @param snapshot `GET /api/struct/state` 形状的快照（见 {@link StructSnapshotLike}）。
 * @param caseName 工况/组合名。空串表示"只有唯一工况时自动选它"，多个工况时报
 *   `case-required` 并给出可用列表——不替用户猜。
 */
export function resultsCsv(
  snapshot: StructSnapshotLike,
  caseName: string,
): { ok: true; csv: string } | { ok: false; error: CsvError } {
  const document = snapshot.document
  if (document === null) {
    return {
      ok: false,
      error: {
        code: 'no-document',
        message:
          '还没有打开文档，无法导出结果：请先打开一个工作区或调用 POST /api/struct/document/open，再求解一次。',
        field: 'document',
      },
    }
  }
  // 过期先于"有没有结果"：旧数值一律不导出，即使结果表里还有条目。
  if (snapshot.stale === true) {
    return {
      ok: false,
      error: {
        code: 'result-stale',
        message:
          '结果已过期（当前文档已变更），不导出旧数值；请重新求解后再导出。',
        field: 'case',
      },
    }
  }

  const result = snapshot.run?.result
  const cases = exportableCasesOf(result)
  if (Object.keys(cases).length === 0) {
    const hasAnyResult =
      result !== undefined &&
      (Object.keys(result.cases).length > 0 ||
        Object.keys(result.combinations ?? {}).length > 0)
    if (hasAnyResult) {
      return {
        ok: false,
        error: {
          code: 'no-exportable-case',
          message:
            '当前结果只有模态 / 屈曲 / 时程等非静力结果：CSV 结果表只支持静力工况与组合、' +
            '独立反应谱工况和含反应谱的组合包络。',
          field: 'case',
        },
      }
    }
    return {
      ok: false,
      error: {
        code: 'no-result',
        message:
          '还没有可导出的结果：请先在演示页求解一次（或调用 POST /api/solve），再导出结果表。',
        field: 'case',
      },
    }
  }

  const names = Object.keys(cases)
  let selected = caseName
  if (selected === '') {
    if (names.length !== 1) {
      return {
        ok: false,
        error: {
          code: 'case-required',
          message: `有多个工况，请用 ?case=<工况名> 指定一个；可用：${names.join('、')}`,
          field: 'case',
        },
      }
    }
    selected = names[0]!
  }
  const selectedEntry = cases[selected]
  if (selectedEntry === undefined) {
    return {
      ok: false,
      error: {
        code: 'case-not-found',
        message: `工况 "${selected}" 不存在；可用：${names.join('、')}`,
        field: 'case',
      },
    }
  }

  // 结点编号与坐标来自派生的分析模型：结果数组按 `model.nodes` 的位置（用
  // `nodeIndexById` 查）落 DOF；不能从文档的构件端点另推一套编号，否则导出表
  // 的结点号与结果对不上。
  const derivation = deriveForCsv(document)
  if (!derivation.ok) return derivation
  const derived = derivation.derived
  const expectedDofCount = derived.model.nodes.length * derived.model.dofs

  if (isEnvelopeEntry(selectedEntry)) {
    const validation = validateEnvelopeForCsv(selected, selectedEntry, expectedDofCount)
    if (!validation.ok) return validation
    return {
      ok: true,
      csv: csvFile(envelopeCsvSections(derived, selected, selectedEntry)),
    }
  }
  if (isSpectrumEntry(selectedEntry)) {
    const validation = validateSpectrumForCsv(selected, selectedEntry, expectedDofCount)
    if (!validation.ok) return validation
    return {
      ok: true,
      csv: csvFile(spectrumCsvSections(derived, selected, selectedEntry)),
    }
  }
  return { ok: true, csv: csvFile(staticCsvSections(derived, selected, selectedEntry)) }
}

/* ─────────────────────────── 模型表 CSV ─────────────────────────── */

/** 运行时数组守卫：文档可能来自宽松打开，字段形状不能信类型。 */
function asArray<T>(value: unknown): readonly T[] {
  return Array.isArray(value) ? (value as readonly T[]) : []
}

/** 运行时对象守卫（跳过 `null` / 标量条目，不抛）。 */
function asRecords<T>(value: unknown): T[] {
  return asArray<unknown>(value).filter(
    (item): item is T => typeof item === 'object' && item !== null && !Array.isArray(item),
  )
}

/** 坐标 → `x,y,z` 文本（交给 `csvCell` 加引号）；畸形坐标 → 空串。 */
function pointText(point: Point3 | undefined): string {
  if (point === undefined || !Array.isArray(point) || point.length < 3) return ''
  const [x, y, z] = point
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return ''
  return `${formatNumber(x)},${formatNumber(y)},${formatNumber(z)}`
}

/** 多段线的长度（米）；任一段非有限 → 空串（不拿 0 冒充"长度为零"）。 */
function polylineLength(points: readonly Point3[]): number | '' {
  let total = 0
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]
    const b = points[index]
    if (a === undefined || b === undefined) return ''
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const dz = b[2] - a[2]
    const length = Math.hypot(dx, dy, dz)
    if (!Number.isFinite(length)) return ''
    total += length
  }
  return points.length >= 2 ? total : ''
}

/**
 * 文档层的结点表（**派生失败时的兜底**）。
 *
 * 正常路径用派生模型的结点（编号与结果表一致，含细分结点）；只有文档坏到无法
 * 派生时才走这里：按构件控制点的出现顺序、用与派生相同的容差合并坐标。
 * 它不保证包含细分结点——这正是"兜底"的含义，注释写明，不假装等价。
 */
function fallbackNodes(
  members: readonly DocumentMemberV8[],
  jointById: ReadonlyMap<number, Point3>,
): { id: number; coords: Point3 }[] {
  const index = new Map<string, number>()
  const nodes: { id: number; coords: Point3 }[] = []
  for (const member of members) {
    const candidates: Point3[] = []
    for (const jointId of member.joints) {
      const coords = jointById.get(jointId)
      if (coords !== undefined) candidates.push(coords)
    }
    for (const point of candidates) {
      if (!Array.isArray(point) || point.length < 3) continue
      if (!point.every((value) => typeof value === 'number' && Number.isFinite(value))) continue
      const key = nodeKey([point[0], point[1], point[2]])
      if (index.has(key)) continue
      const id = nodes.length + 1
      index.set(key, id)
      nodes.push({ id, coords: [point[0], point[1], point[2]] })
    }
  }
  return nodes
}

/**
 * 模型表格 CSV：结点表 + 构件表 + 荷载表。
 *
 * 结点用**派生分析模型**的编号：这样 `model.csv` 的结点号与 `results.csv`
 * 的位移/反力表一一对应，用户拿两份表能直接对照。派生失败时退化为文档控制点
 * 合并（见 {@link fallbackNodes}），仍能导出构件与荷载。
 *
 * 荷载表把 `nodal` 的每个非零分量拆成一行：一个结点力 `{fx, fz}` 写成两行，
 * 比写成 `fx=0;fz=-20000` 更容易被 Excel 筛选/求和。温度荷载的 `alpha` 单独
 * 一行，单位 1/K——它和温差（K）不是同一个量，不能混在一列。
 */
export function modelCsv(document: ProjectDocumentV8): string {
  const members = asRecords<DocumentMemberV8>(document.members)
  const jointById = new Map(
    asRecords<{ readonly id: number; readonly coords: Point3 }>(document.joints).map(
      (joint) => [joint.id, joint.coords] as const,
    ),
  )
  // 两类截面共享 id 空间（ADR-0045）：一张表里合并查找，同时记下类别。
  const sections: { readonly section: FrameSection | SurfaceSection; readonly category: string }[] = [
    ...asRecords<FrameSection>(document.frameSections).map((section) => ({
      section,
      category: '框架',
    })),
    ...asRecords<SurfaceSection>(document.surfaceSections).map((section) => ({
      section,
      category: '面',
    })),
  ]
  const materials = asRecords<StructMaterial>(document.materials)
  const patterns = asRecords<LoadPatternV7>(document.patterns)

  const sectionById = new Map(sections.map((entry) => [entry.section.id, entry]))

  let nodeRows: (readonly unknown[])[]
  try {
    const derived = StructModelStore.from(document).derive()
    nodeRows = [...derived.model.nodes]
      .sort((a, b) => a.id - b.id)
      .map((node) => [node.id, node.coords[0], node.coords[1], node.coords[2], ''])
  } catch {
    nodeRows = fallbackNodes(members, jointById).map((node) => [
      node.id,
      node.coords[0],
      node.coords[1],
      node.coords[2],
      '',
    ])
  }

  const memberRows: (readonly unknown[])[] = []
  for (const member of [...members].sort((a, b) => a.id - b.id)) {
    const points: Point3[] = []
    for (const jointId of member.joints) {
      const coords = jointById.get(jointId)
      if (coords !== undefined) points.push(coords)
    }
    const start = points[0]
    const end = points[points.length - 1]
    const sectionEntry =
      member.sectionId === undefined ? undefined : sectionById.get(member.sectionId)
    memberRows.push([
      member.id,
      member.kind,
      // 类别单独一列：框架构件只可能对应框架截面、面构件只可能对应面截面，
      // 但导出表要能被 Excel 直接筛选，所以不在"截面"列里拼字符串。
      sectionEntry?.category ?? '',
      sectionEntry?.section.name ?? '',
      sectionMaterialName(sectionEntry?.section, materials),
      member.beta ?? 0,
      polylineLength(points),
      pointText(start),
      pointText(end),
    ])
  }

  const loadRows: (readonly unknown[])[] = []
  for (const pattern of [...patterns].sort((a, b) => a.id - b.id)) {
    if (typeof pattern.selfWeightMultiplier === 'number') {
      loadRows.push([
        pattern.name,
        '',
        '自重系数',
        'selfWeightMultiplier',
        pattern.selfWeightMultiplier,
        '—',
      ])
    }
    for (const load of asArray<LoadV7>(pattern.loads)) {
      loadRows.push(...loadRowsOf(pattern.name, load))
    }
  }

  return csvFile([
    // 模型表是**模型实体**（用户可选的节点），按术语规范写「节点」。
    csvSection('节点', ['编号', 'X(m)', 'Y(m)', 'Z(m)', '名称'], nodeRows),
    csvSection(
      '构件',
      ['编号', '类型', '截面类别', '截面', '材料', 'β', 'L(m)', '起点', '终点'],
      memberRows,
    ),
    csvSection('荷载', ['样式', '构件', '类型', '分量', '数值', '单位'], loadRows),
  ])
}

/** 一条荷载 → 若干行（分量/单位按种类展开）。 */
function loadRowsOf(patternName: string, load: LoadV7): (readonly unknown[])[] {
  if (typeof load !== 'object' || load === null) return []
  switch (load.kind) {
    case 'nodal': {
      // 重力形式没有 components：单独一行，避免把"有荷载"导出成空行。
      if (load.direction === 'gravity') {
        return [[patternName, `joint ${load.joint}`, '结点荷载', 'gravity', load.q, 'N']]
      }
      const componentValues = load.components
      if (componentValues === undefined) return []
      const rows: (readonly unknown[])[] = []
      const components: [keyof NodalLoadComponents, string][] = [
        ['fx', 'N'],
        ['fy', 'N'],
        ['fz', 'N'],
        ['mx', 'N·m'],
        ['my', 'N·m'],
        ['mz', 'N·m'],
      ]
      for (const [key, unit] of components) {
        const value = componentValues[key]
        if (typeof value !== 'number') continue
        rows.push([patternName, `joint ${load.joint}`, '结点荷载', key, value, unit])
      }
      return rows
    }
    case 'line':
      return [[patternName, load.member, '线荷载', load.direction, load.q, 'N/m']]
    case 'surface':
      return [[patternName, load.member, '面荷载', load.direction, load.q, 'N/m²']]
    case 'temperature': {
      const rows: (readonly unknown[])[] = [
        [patternName, load.member, '温度荷载', 'dtUniform', load.dtUniform, 'K'],
      ]
      if (typeof load.dtGradient === 'number') {
        rows.push([patternName, load.member, '温度荷载', 'dtGradient', load.dtGradient, 'K'])
      }
      if (typeof load.alpha === 'number') {
        rows.push([patternName, load.member, '温度荷载', 'alpha', load.alpha, '1/K'])
      }
      if (load.ignored === true) {
        rows.push([patternName, load.member, '温度荷载', 'ignored', true, '—'])
      }
      return rows
    }
    case 'strain': {
      const rows: (readonly unknown[])[] = []
      if ('eps' in load && Array.isArray(load.eps)) {
        const [ex, ey, gxy] = load.eps
        rows.push([patternName, load.member, '应变荷载', 'epsX', ex, '—'])
        rows.push([patternName, load.member, '应变荷载', 'epsY', ey, '—'])
        rows.push([patternName, load.member, '应变荷载', 'epsGamma', gxy, '—'])
      } else if ('eps0' in load) {
        rows.push([patternName, load.member, '应变荷载', 'eps0', load.eps0, '—'])
      }
      if (load.ignored === true) {
        rows.push([patternName, load.member, '应变荷载', 'ignored', true, '—'])
      }
      return rows
    }
    default:
      // 未知 kind（未来版本 / 坏数据）：至少把"有这条荷载"写出来，
      // 不让一行代码的默认分支把整条荷载静默吞掉。
      return [[patternName, '', String((load as { kind?: unknown }).kind ?? ''), '', '', '']]
  }
}
