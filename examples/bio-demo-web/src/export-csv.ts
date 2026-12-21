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
import { nodeKey } from '@building-in-one/bio-struct-analysis'
import type { DerivationResult } from '@building-in-one/bio-struct-model'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { sectionMaterialName } from './struct-v8.ts'
import type {
  SerializedCaseOutcome,
  SerializedCaseResult,
  SerializedEnvelopeCaseResult,
} from './serialized-result.ts'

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
type ExportableOutcome = Extract<
  SerializedCaseOutcome,
  { readonly kind: 'static' | 'nonlinear' | 'p-delta' | 'arc-length' }
>

function isExportableOutcome(outcome: SerializedCaseOutcome): outcome is ExportableOutcome {
  return (
    outcome.kind === 'static' ||
    outcome.kind === 'nonlinear' ||
    outcome.kind === 'p-delta' ||
    outcome.kind === 'arc-length'
  )
}

/**
 * 结果快照里可导出的工况/组合表：静力类 cases + 独立 combinations。
 *
 * 模态/屈曲/时程/反应谱没有结点位移/端力表同形状的静力结果，不进入 CSV
 * 选择器；也不把组合伪装成 cases。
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
): Record<string, CaseResultLike> {
  const cases: Record<string, CaseResultLike> = Object.create(null) as Record<
    string,
    CaseResultLike
  >
  if (result === undefined) return cases
  for (const [name, outcome] of Object.entries(result.cases)) {
    if (isExportableOutcome(outcome)) cases[name] = outcome
  }
  for (const [name, combination] of Object.entries(result.combinations ?? {})) {
    // ADR-0075：含 RSA 组合是逐分量 min/max 包络；CSV 的 complete envelope
    // 语义后续另派。这里显式跳过，不把 governing 冒充普通静力组合。
    if ((combination as { readonly kind?: unknown }).kind === 'envelope') continue
    cases[name] = combination as SerializedCaseResult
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

/** 列名：支座反力表。 */
const REACTION_HEADER = ['结点', '工况', 'RX', 'RY', 'RZ', 'MX', 'MY', 'MZ'] as const

/** 列名：平衡表。 */
const EQUILIBRIUM_HEADER = ['项', '值'] as const

/** 从普通数组里按索引取值；越界 / 非有限 → 空串（交给 `csvCell` 统一格式化）。 */
function at(values: readonly number[] | undefined, index: number): number | '' {
  if (values === undefined) return ''
  if (index < 0 || index >= values.length) return ''
  return values[index] ?? ''
}

/**
 * 单工况结果 → 四张表的 CSV。
 *
 * 表顺序固定：结点位移 → 单元端力（局部坐标）→ 支座反力 → 平衡。四张表在同一个
 * 文件里用空行 + `# 表名` 分隔——Excel 能直接打开，人也一眼能核对。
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

  const result = snapshot.run?.result
  const requestedCombination =
    caseName === '' ? undefined : result?.combinations?.[caseName]
  if (
    requestedCombination !== undefined &&
    'kind' in requestedCombination &&
    requestedCombination.kind === 'envelope'
  ) {
    return {
      ok: false,
      error: {
        code: 'envelope-export-unsupported',
        message:
          `组合「${caseName}」是含反应谱的逐分量 min/max 包络（ADR-0075）：` +
          'CSV 的 min/max 与 governing 导出语义尚未接入；' +
          '不会把 governing 冒充普通静力组合的四表结果。',
        field: 'case',
      },
    }
  }
  const cases = exportableCasesOf(result)
  if (Object.keys(cases).length === 0) {
    const hasAnyResult =
      result !== undefined &&
      (Object.keys(result.cases).length > 0 ||
        Object.keys(result.combinations ?? {}).length > 0)
    const hasEnvelope =
      result !== undefined &&
      Object.values(result.combinations ?? {}).some(
        (combination) => 'kind' in combination && combination.kind === 'envelope',
      )
    if (hasAnyResult) {
      return {
        ok: false,
        error: {
          code: 'no-exportable-case',
          message: hasEnvelope
            ? '当前结果只有含反应谱的逐分量 min/max 包络（ADR-0075）：' +
              'CSV 包络导出语义尚未接入；不会把 governing 冒充普通静力组合。'
            : '当前结果只有模态 / 屈曲 / 时程 / 反应谱等非静力结果：CSV 结果表只支持静力工况与组合。',
          field: 'case',
        },
      }
    }
    if (snapshot.stale === true) {
      return {
        ok: false,
        error: {
          code: 'result-stale',
          message:
            '结果已过期（当前文档与最近一次求解的 inputHash 不一致），不导出旧数值；请重新求解后再导出。',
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
  const caseResult = cases[selected]
  if (caseResult === undefined) {
    return {
      ok: false,
      error: {
        code: 'case-not-found',
        message: `工况 "${selected}" 不存在；可用：${names.join('、')}`,
        field: 'case',
      },
    }
  }

  // 结点编号与坐标来自派生的分析模型：与结果数组的下标布局（node.id - 1）同源，
  // 不能从文档的构件端点另推一套编号，否则导出表的结点号与结果对不上。
  let derived: DerivationResult
  try {
    derived = StructModelStore.from(document).derive()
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

  const model = derived.model
  const dofs = model.dofs
  const notes: (readonly unknown[])[] = []

  /* ── 结点位移 ── */
  const displacementRows: (readonly unknown[])[] = []
  for (const node of [...model.nodes].sort((a, b) => a.id - b.id)) {
    // 求解器的自由度布局按结点 id 的线性顺序：`(id - 1) * dofs`。派生保证
    // 结点 id 从 1 连续编号（derive.ts 的 nodeOf 用 nodes.length + 1），
    // femrs 也按这个序号落 DOF，所以这里不用再维护一张映射表。
    const base = (node.id - 1) * dofs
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
  const table = caseResult.localEndForces
  if (table === undefined) {
    notes.push([
      '单元端力',
      '求解器未导出逐单元端力（localEndForces 缺省），端力表只有表头。',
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
      if (type === 'frame3d' && basis === 'local' && values.length === 12) {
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
      const base = (nodeId - 1) * dofs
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
  return { ok: true, csv: csvFile(sections) }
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
      return rows
    }
    default:
      // 未知 kind（未来版本 / 坏数据）：至少把"有这条荷载"写出来，
      // 不让一行代码的默认分支把整条荷载静默吞掉。
      return [[patternName, '', String((load as { kind?: unknown }).kind ?? ''), '', '', '']]
  }
}
