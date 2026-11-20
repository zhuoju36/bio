import type { AnalysisModel } from './model.ts'

/**
 * 求解器服务契约。
 *
 * 求解器是**可替换**的：femrs、YJK、自研内核……
 * 因此模型插件只依赖本接口，不依赖任何具体求解器。
 *
 * 服务的 ctx 槽位名见 {@link STRUCT_SOLVER_SLOT}。
 *
 * > **为什么这个接口不在平台核心里？**
 * > 求解的载荷是结构域的分析模型 IR，核心里没有"结点/单元"的概念
 * > （[ADR-0001](../../../../docs/adr/0001-federated-discipline-models.md)）。
 * > 通用机制（服务槽位、依赖注入）由 Cordis 提供，接口本身属结构域。
 */

/** 求解器服务占用的 ctx 槽位名。 */
export const STRUCT_SOLVER_SLOT = 'structSolver'

/** 求解选项。 */
export interface SolveOptions {
  /** 只解指定工况；不指定则解全部工况。 */
  readonly caseName?: string
  /** 超时（毫秒）。超时应当由宿主强制中断，而不是让求解器自己放弃。 */
  readonly timeoutMs?: number
}

/**
 * 结果溯源信息。
 *
 * 进入计算书与图纸的每个数值都必须能说清"从哪来"——
 * 这是工程可追溯性的机器可读形式，也是审查与存档的硬要求。
 */
export interface Provenance {
  /** 求解器标识。 */
  readonly solverId: string
  /** 求解器版本。 */
  readonly solverVersion: string
  /** 内核版本（如 femrs 的 `KERNEL_VERSION`）。 */
  readonly kernelVersion?: string
  /** 输入模型的哈希——同样的输入必然得到同样的哈希。 */
  readonly inputHash: string
  /** 派生规则指纹（若模型由工程模型派生而来）。 */
  readonly derivationFingerprint?: string
  /** 本次计算用到的单元类型。 */
  readonly elementTypes: readonly string[]
  /** 收敛残差。 */
  readonly residual?: {
    readonly max: number
    readonly norm: number
  }
  /** 求解器代码的哈希。 */
  readonly codeHash?: string
  /** 求解时刻（ISO-8601）。 */
  readonly timestamp: string
  /** 引用的规范版本，如 `GB50009-2012`。 */
  readonly standards?: readonly string[]
}

/** 单个工况或组合的求解结果。 */
export interface CaseResult {
  /** 全局位移。 */
  readonly displacements?: Float64Array
  /** 支座反力。 */
  readonly reactions?: Float64Array
  /** 质量。 */
  readonly mass?: Float64Array
}

/**
 * 求解结果。
 *
 * 按**工况名 / 组合名**索引。线性静力下，组合结果由各工况结果**叠加**得到
 * （叠加原理对线性问题成立）。
 */
export interface SolveResult {
  readonly cases: Readonly<Record<string, CaseResult>>
  /** 溯源信息。 */
  readonly provenance: Provenance
}

/** 结构求解器服务。 */
export interface StructSolverService {
  /** 求解器标识，如 `femrs`。 */
  readonly solverId: string
  /** 求解器版本。 */
  readonly solverVersion: string
  /** 支持的单元类型标识。 */
  readonly supportedTypes: readonly string[]
  /**
   * 求解。
   *
   * 实现必须：
   *  - 在求解前检查模型用到的单元类型是否全部被支持，不支持则**显式失败**；
   *  - 返回带完整 {@link Provenance} 的结果。
   */
  solve(model: AnalysisModel, options?: SolveOptions): Promise<SolveResult>
}

/**
 * 计算分析模型的**确定性哈希**。
 *
 * 同样的模型必然得到同样的哈希——它是 provenance 的基础，
 * 让"这次结果对应的是哪一份输入"可被机器核对。
 *
 * **覆盖整个 IR，而不是一份手维护的字段清单。**
 * IR 按 [ADR-0007](../../../docs/adr/0007-engineering-model-vs-analysis-model.md)
 * 只含求解语义、不含展示数据或时间戳，所以"整个 IR 参与哈希"是正确的默认；
 * 将来给 IR 加任何**影响结果**的字段，本函数都无需改动。
 * 反过来，手维护清单一定会漂移：`releases`、`restraint.springs`
 * 就曾漏在哈希之外，导致"不同输入、相同 inputHash"——
 * 错误的结果会被当成没过期，这是最危险的一类静默错误。
 *
 * 规范化规则（见 {@link canonicalizeIr}）：对象键排序、数字 `toPrecision(12)`、
 * 数组保持顺序。输出再过 FNV-1a 32 位，得到 8 位十六进制。
 */
export function hashAnalysisModel(model: AnalysisModel): string {
  return fnv1a(canonicalizeIr(model))
}

/**
 * 把 IR 规范化成稳定的字符串。
 *
 * - **对象键排序**：字面量、JSON、插件产出的键顺序可能不同，但语义相同；
 * - **数字 `toPrecision(12)`**：沿用坐标的既有精度，消除浮点末位噪声；
 * - **数组保持顺序**：结点/单元/荷载的顺序在 IR 里是有意义的（如单元结点顺序定 i/j 端）；
 * - **值为 `undefined` 的键视为不存在的键**：IR 的可选字段"缺省"与"显式 undefined"
 *   语义相同，不应算出两个哈希。
 */
function canonicalizeIr(value: unknown): string {
  if (value === null) return 'null'
  switch (typeof value) {
    case 'number':
      // 非有限数（NaN/Infinity）不合法，但哈希函数不该因此崩溃：给稳定文本。
      return Number.isFinite(value) ? value.toPrecision(12) : String(value)
    case 'string':
      return JSON.stringify(value)
    case 'boolean':
      return value ? 'true' : 'false'
    case 'undefined':
      return 'undefined'
    case 'object': {
      if (Array.isArray(value)) return `[${value.map(canonicalizeIr).join(',')}]`
      const record = value as Readonly<Record<string, unknown>>
      const entries = Object.keys(record)
        .sort()
        .filter((key) => record[key] !== undefined)
        .map((key) => `${JSON.stringify(key)}:${canonicalizeIr(record[key])}`)
      return `{${entries.join(',')}}`
    }
    default:
      return String(value)
  }
}

/** FNV-1a 32 位哈希。 */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}
