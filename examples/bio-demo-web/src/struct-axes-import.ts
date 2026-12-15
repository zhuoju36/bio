/**
 * **DXF / DWG 轴线导入**（上传 → 图层/类型过滤 → 预览 → 批量写轴线）。
 *
 * ADR-0070 M0/M1/M2 已经给了"轴线是一等对象"与命令栈；本模块补的是**从
 * 图纸拿轴线**。它与 `dxf-import.ts`（DXF → 构件/连接/面）**不共用**服务端
 * 路由：`struct` profile 不装 `bio-plugin-cad`，`/api/draft/*` 在 struct 下
 * 503，所以这里直接调 `@building-in-one/bio-draft` 的**后端解析器**
 * （wasm `read_drawing` 或原生 `draft-sidecar`）。
 *
 * ## 两条路由
 *
 * ```
 * POST /api/struct/axes/import/scan?name=plan.dxf   body = 文件原始字节
 *      → 200 { ok, file, layers, kinds, warnings }
 * POST /api/struct/axes/import?name=plan.dxf        body = 文件原始字节
 *      请求头/查询参数携带 JSON 选项（layers/kinds/unitScale/origin/rotation）
 *      → 200 { ok, created, ids, skipped, warnings, nextAxisId }
 * ```
 *
 * 为什么是**原始字节**而不是 multipart：Node 没有内置 multipart 解析器，
 * 为一个上传接口引入依赖（busboy/formidable）不值得；浏览器用
 * `File.arrayBuffer()` 发 body、文件名放 query 就够。选项放请求头
 * `x-struct-axes-import-options`（或 query `options`），同样不引入依赖。
 *
 * ## 解析能力按需探测
 *
 * struct profile 启动时**不要求** DRAFT 内核存在（与 `dxf-import.ts` 同口径）：
 * 只有这两条路由在请求时探测：
 *
 *  - DXF：`DRAFT_MODULE` → `BIO_DRAFT_MODULE` → `draft-rs/pkg/draft_io.js`
 *    候选路径（仓库同级 / 进程工作目录）；
 *  - DWG：`BIO_DWG_SIDECAR`（兼容 `DRAFT_SIDECAR_BIN`）→ `draft-rs` 的
 *    `target/release|debug/draft-sidecar`。
 *
 * 都没有时 503 `import-parser-unavailable` + 可操作提示，**不回退**到另一种
 * 解析器：把 DWG 当 DXF 读只会得到乱码 / 超时。
 *
 * ## 契约边界（如实报告，不伪造）
 *
 * P326 起 `DRAFT_ENTITY_KINDS` 含 `ellipse` / `spline`，本模块把
 * **DXF ELLIPSE → `{kind:'ellipse'}`、SPLINE → `{kind:'nurbs-curve'}`**；
 * 可导入七类几何：`line` / `circle` / `arc` / `polyline` / `polyline3d` /
 * `ellipse` / `spline`。`point` / `text` / `mtext` / `face3d` / `hatch` /
 * `insert` / `dimension` / `viewport` / `other` 一律跳过（原因稳定分类）。
 * 旧版 DRAFT 内核仍把 ELLIPSE / SPLINE 归 `other` 时，按
 * `ellipse-spline-unsupported` 跳过并提示升级（不假装能转）。
 *
 * 多段线的 bulge（弧段）也不支持：`polyline` 契约是折线，含非零 bulge 的
 * 多段线整条跳过（离散成折线会**伪造**几何）。
 *
 * ## 椭圆 / 样条的映射口径
 *
 * - **ELLIPSE**：DXF 的中心 / 长轴向量 / ratio / 参数角是 WCS 语义，
 *   直接映射到 bio-geo 的 `ellipse`（`xAxis` = 单位长轴、`majorRadius` =
 *   长轴长、`minorRadius` = 长轴长 × ratio、起止角 = DXF 参数角——
 *   两者是同一个参数方程 `center + a·cos(t)·u + b·sin(t)·v`）。
 *   `extrusion` 非 +Z 时沿用 `ocs-unsupported` 跳过（第一版不做换基）。
 * - **SPLINE**：控制点 / 节点 / 权值直接映射到 `nurbs-curve`；DXF 的扁平
 *   节点向量在这里**合并成 `(knots, multiplicities)`**（bio-geo 的口径）。
 *   周期样条若文件给的是 clamped 具象表示（AutoCAD / acadrust 写 DWG 周期
 *   三次样条的口径），按 clamped 曲线导入并记一条 warning；真周期节点
 *   按 `periodic:true` 导入。只有拟合点、没有控制点的样条无法直接表示成
 *   NURBS，跳过并报告 `spline-fit-only-unsupported`（不拿拟合点猜控制网）。
 *
 * ## 整圆用「整圆弧」表示
 *
 * DXF `CIRCLE` 转成 `{kind:'arc', startAngle:0, endAngle:2π}`。`bio-geo` 的
 * `positiveSweep` 把 `2π` 当整圈、`curveShapeIsClosed` 判定闭合；
 * `validateAxes` 的结构判据也只要求有限半径与角度。等半径 ellipse 同样能通过
 * 校验（契约允许 `majorRadius >= minorRadius`），但整圆弧更直接、少一个
 * "退化椭圆"的解释层，所以**选择整圆弧**；测试钉住这个选择。
 *
 * ## 一条请求 = 一条 undo
 *
 * 全部转换 + 校验通过后，把创建项交给 `axesAppendRequest`（它在
 * `store.transaction` 里写 N 条轴线）。**坏图元跳过并报告**，绝不写半条坏轴；
 * 只要有一条写得进去，整批就在同一个撤销步里。路由层在写入前读一份操作前
 * 文档交给 `recordEditRequest`——撤销一次回到导入前。
 *
 * ## 单位
 *
 * 结构文档是米制。`DraftDocument.insunits` 是 DXF `$INSUNITS` 原始枚举，
 * 本模块把它映射成"一个图纸单位 = 多少米"（4=mm→0.001、6=m→1…）。缺省采用
 * 该建议；请求里的 `unitScale` 可显式覆盖。`$INSUNITS` 缺失（0 / 无）时
 * 建议值为 `null`，导入按 1（米）并在 warnings 里明说——**不猜**。
 */

import { existsSync, statSync } from 'node:fs'
import { dirname, extname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  DRAFT_ENTITY_KINDS,
  createDraftNativeSidecarBackend,
  createDraftNodeBackend,
  createDraftService,
} from '@building-in-one/bio-draft'
import type { DraftDocument, DraftEntity } from '@building-in-one/bio-draft'
import type { GeoCurveShape } from '@building-in-one/bio-geo'
import { nextAxisIdOf, validateAxes } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

import { axesAppendRequest } from './struct-axes-api.ts'
import type { StructAxesFailure } from './struct-axes-api.ts'
import type { StructEditService } from './struct-edit.ts'

/* ─────────────────────────── 端点常量 ─────────────────────────── */

/** 扫描端点：只解析与统计，不写文档。 */
export const AXES_IMPORT_SCAN_ENDPOINT = '/api/struct/axes/import/scan'

/** 导入端点：解析 + 过滤 + 一次批量写轴线（一条 undo）。 */
export const AXES_IMPORT_ENDPOINT = '/api/struct/axes/import'

/**
 * 导入选项的请求头（JSON）。
 *
 * 同时接受 query `options`（同一份 JSON）：请求头方便 `fetch`，query 方便
 * 直接用浏览器地址栏 / curl 调试。请求头优先。
 */
export const AXES_IMPORT_OPTIONS_HEADER = 'x-struct-axes-import-options'

/** 原始文件字节上限：200 MB（与需求一致；超限 400，不进解析器）。 */
export const MAX_AXES_IMPORT_BYTES = 200 * 1024 * 1024

/** 顶层图元数上限：200 万（超限 400；先挡在解析后、转换前）。 */
export const MAX_AXES_IMPORT_ENTITIES = 2_000_000

/** 可选择的图元类型（顺序即界面复选框顺序；P326 起七类）。 */
export const AXES_IMPORT_SELECTABLE_KINDS = [
  'line',
  'circle',
  'arc',
  'polyline',
  'polyline3d',
  'ellipse',
  'spline',
] as const

export type AxesImportSelectableKind = (typeof AXES_IMPORT_SELECTABLE_KINDS)[number]

/** 按图层统计的图元类别：七类几何 + 其它。 */
export const AXES_IMPORT_LAYER_KINDS = [
  'line',
  'circle',
  'arc',
  'polyline',
  'polyline3d',
  'ellipse',
  'spline',
  'other',
] as const

export type AxesImportLayerKind = (typeof AXES_IMPORT_LAYER_KINDS)[number]

/** 文件格式（由文件名扩展名决定；不靠内容嗅探）。 */
export type AxesImportFormat = 'dxf' | 'dwg'

/* ─────────────────────────── 错误 / 响应形状 ─────────────────────────── */

/** 端点问题（与 `dxf-import.ts` / `struct-edit.ts` 同形）。 */
export interface AxesImportIssue {
  readonly code: string
  readonly message: string
  readonly field: string
}

/** 任何失败：HTTP 层按 `status` 写状态码，body 原样。 */
export interface AxesImportFailureBody {
  readonly ok: false
  readonly error: AxesImportIssue
  readonly hints?: readonly string[]
  readonly issues?: readonly AxesImportIssue[]
}

/** 图层统计。`counts` 的键固定为 {@link AXES_IMPORT_LAYER_KINDS}。 */
export interface AxesImportLayerSummary {
  readonly name: string
  readonly counts: Readonly<Record<AxesImportLayerKind, number>>
  readonly total: number
}

/** 扫描结果里的文件事实。 */
export interface AxesImportFileInfo {
  readonly name: string
  readonly format: AxesImportFormat
  /** `$INSUNITS` 原始枚举；缺失 / 0（无单位）时为 `null`。 */
  readonly insunits: number | null
  /** 一个图纸单位 = 多少米；无单位时不猜，为 `null`。 */
  readonly unitScaleSuggestion: number | null
  readonly entityCount: number
}

export interface AxesImportScanSuccessBody {
  readonly ok: true
  readonly file: AxesImportFileInfo
  readonly layers: readonly AxesImportLayerSummary[]
  /** 图元类型计数（只列出出现过的类型，顺序按 `DRAFT_ENTITY_KINDS`）。 */
  readonly kinds: Readonly<Record<string, number>>
  readonly warnings: readonly string[]
}

export interface AxesImportScanResponse {
  readonly status: 200 | 400 | 503
  readonly body: AxesImportScanSuccessBody | AxesImportFailureBody
}

/** 跳过原因（稳定码；界面按它分类折叠）。 */
export type AxesImportSkipCode =
  | 'layer-not-selected'
  | 'kind-not-selected'
  | 'kind-not-importable'
  | 'ellipse-spline-unsupported'
  | 'polyline-bulge-unsupported'
  | 'ocs-unsupported'
  | 'spline-fit-only-unsupported'
  | 'curve-invalid'

/** 一类跳过原因的分组（与 `dxf-import.ts` 的 skipped 同思路）。 */
export interface AxesImportSkipReason {
  readonly code: AxesImportSkipCode
  readonly count: number
  /** 涉及的图层（排序、去重、最多 10 个）。 */
  readonly layers: readonly string[]
  /** 涉及的原始图元类型（排序、去重、最多 10 个）。 */
  readonly rawTypes: readonly string[]
  readonly message: string
}

export interface AxesImportSkipped {
  readonly total: number
  /** 跳过图元按契约 kind 计数（`text` / `point` / `other` …）。 */
  readonly byKind: Readonly<Record<string, number>>
  readonly byReason: Readonly<Record<string, number>>
  readonly reasons: readonly AxesImportSkipReason[]
}

export interface AxesImportSuccessBody {
  readonly ok: true
  /** 本次写入的轴线数。 */
  readonly created: number
  /** 分配到的轴线 id（顺序 = 图元在文件里的顺序）。 */
  readonly ids: readonly number[]
  readonly skipped: AxesImportSkipped
  readonly warnings: readonly string[]
  readonly nextAxisId: number
}

export interface AxesImportResponse {
  readonly status: 200 | 400 | 422 | 503
  readonly body: AxesImportSuccessBody | AxesImportFailureBody
}

/* ─────────────────────────── 解析能力探测 ─────────────────────────── */

/** 一个已就绪的图纸解析器（wasm 或 sidecar）。 */
export interface AxesDrawingParser {
  readonly format: AxesImportFormat
  /** 人读的来源（写进错误 / 日志）。 */
  readonly description: string
  open(bytes: Uint8Array): Promise<DraftDocument>
}

/** 解析器不可用：503 + 可操作提示。 */
export interface AxesParserUnavailable {
  readonly ok: false
  readonly code: 'import-parser-unavailable'
  readonly message: string
  readonly hints: readonly string[]
}

export type AxesParserResolution =
  | { readonly ok: true; readonly parser: AxesDrawingParser }
  | AxesParserUnavailable

/** 模块所在目录：默认候选路径按仓库布局推导（开发环境）。 */
const HERE = dirname(fileURLToPath(import.meta.url))

/** `draft-rs/pkg/draft_io.js` 的候选路径（去重后按顺序探测）。 */
const DXF_MODULE_CANDIDATES = [
  resolve(HERE, '../../../../draft-rs/pkg/draft_io.js'),
  resolve(process.cwd(), 'draft-rs/pkg/draft_io.js'),
  resolve(process.cwd(), '../../draft-rs/pkg/draft_io.js'),
  resolve(process.cwd(), '../draft-rs/pkg/draft_io.js'),
]

/** `draft-sidecar` 的候选路径（release 优先，debug 兜底）。 */
const SIDECAR_CANDIDATES = ['release', 'debug'].flatMap((profile) => [
  resolve(HERE, `../../../../draft-rs/target/${profile}/draft-sidecar`),
  resolve(process.cwd(), `draft-rs/target/${profile}/draft-sidecar`),
  resolve(process.cwd(), `../../draft-rs/target/${profile}/draft-sidecar`),
  resolve(process.cwd(), `../draft-rs/target/${profile}/draft-sidecar`),
])

/** 解析器缓存：同一路径只构造一次（wasm 模块首次使用时才真正加载）。 */
const parserCache = new Map<string, AxesDrawingParser>()

/** 清空解析器缓存（测试用；生产进程不需要）。 */
export function resetAxesImportParserCache(): void {
  parserCache.clear()
}

/** 空串 / 纯空白 = 未设置。 */
function normalizeEnvValue(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

/** 路径是绝对、存在、普通文件。 */
function isReadableFile(path: string): boolean {
  if (!isAbsolute(path)) return false
  try {
    return existsSync(path) && statSync(path).isFile()
  } catch {
    return false
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 可操作提示（错误响应与日志共用同一份文案）。 */
const DXF_HINTS = Object.freeze([
  '在 draft-rs 仓库构建 Node 产物：`wasm-pack build --target nodejs`（产物 `pkg/draft_io.js`）',
  '启动演示服务前设 `DRAFT_MODULE=/绝对路径/draft-rs/pkg/draft_io.js`（兼容 `BIO_DRAFT_MODULE`）',
  '也可以用同仓库同级的 `draft-rs/pkg/draft_io.js`（开发布局会自动探测）',
])

const DWG_HINTS = Object.freeze([
  '构建原生 sidecar：`bash draft-rs/scripts/build-sidecar.sh`（产物 `target/release/draft-sidecar`）',
  '或设 `BIO_DWG_SIDECAR=/绝对路径/draft-sidecar` 后重启服务',
  'DWG 不走 wasm（真实大图会超时）；没有 sidecar 时不会退回 DXF 解析器',
])

/**
 * 解析 DXF 内核路径（不 import：真正的加载失败在第一次 open 时报告）。
 *
 * 显式环境变量优先；设置了却无效时**不回退**到候选路径（与
 * `draft-module.ts` 的预检同口径："设了却还是不对"应当明确暴露）。
 */
function resolveDxfModulePath(
  env: Readonly<Record<string, string | undefined>>,
): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly message: string } {
  for (const key of ['DRAFT_MODULE', 'BIO_DRAFT_MODULE'] as const) {
    const value = normalizeEnvValue(env[key])
    if (value === undefined) continue
    if (isReadableFile(value)) return { ok: true, path: value }
    return {
      ok: false,
      message:
        `${key}=${value} 不是可读的 draft-rs 产物文件（需要绝对路径、普通 .js 文件）。` +
        '请修正该环境变量，或删除它让服务按仓库布局自动探测。',
    }
  }
  for (const candidate of DXF_MODULE_CANDIDATES) {
    if (isReadableFile(candidate)) return { ok: true, path: candidate }
  }
  return {
    ok: false,
    message:
      '未找到 DXF 解析器：请设置 DRAFT_MODULE（或 BIO_DRAFT_MODULE）指向 draft-rs 的 ' +
      '`pkg/draft_io.js`，或把 draft-rs 放在仓库同级。struct profile 启动不要求它，' +
      '只有「导入轴网」需要。',
  }
}

/** 解析 DWG sidecar 可执行文件（配置 → 环境变量 → 候选路径）。 */
function resolveSidecarPath(
  env: Readonly<Record<string, string | undefined>>,
): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly message: string } {
  // 显式配置优先且**不静默回退**：设了却指错，应当明确报错（与 DXF 的
  // DRAFT_MODULE 同口径）；只有完全没配置时才探测仓库候选路径。
  for (const key of ['BIO_DWG_SIDECAR', 'DRAFT_SIDECAR_BIN'] as const) {
    const value = normalizeEnvValue(env[key])
    if (value === undefined) continue
    if (isReadableFile(value)) return { ok: true, path: value }
    return {
      ok: false,
      message:
        `${key}=${value} 不是可读的 draft-sidecar 可执行文件（需要绝对路径、普通文件）。` +
        '请修正该环境变量，或删除它让服务按仓库布局探测 target/release|debug/draft-sidecar。',
    }
  }
  for (const candidate of SIDECAR_CANDIDATES) {
    if (isReadableFile(candidate)) return { ok: true, path: candidate }
  }
  return {
    ok: false,
    message:
      '未找到 DWG 解析器（draft-sidecar）：设置 BIO_DWG_SIDECAR 指向可执行文件，' +
      '或构建 draft-rs 的 `target/release/draft-sidecar`。DWG 不会退回 wasm。',
  }
}

/**
 * 解析一个图纸解析器（按格式）。
 *
 * 返回的 parser 是**惰性**的：wasm 模块在第一次 `open` 时才加载（与
 * `dxf-import.ts` 同口径），路径写错不会让进程启动失败。
 */
export function resolveAxesDrawingParser(
  format: AxesImportFormat,
  env: Readonly<Record<string, string | undefined>> = process.env,
): AxesParserResolution {
  if (format === 'dxf') {
    const resolved = resolveDxfModulePath(env)
    if (!resolved.ok) {
      return {
        ok: false,
        code: 'import-parser-unavailable',
        message: resolved.message,
        hints: DXF_HINTS,
      }
    }
    const key = `dxf:${resolved.path}`
    const cached = parserCache.get(key)
    if (cached !== undefined) return { ok: true, parser: cached }
    const service = createDraftService(createDraftNodeBackend({ modulePath: resolved.path }))
    const parser: AxesDrawingParser = {
      format: 'dxf',
      description: `draft-io wasm（${resolved.path}）`,
      open: (bytes) => service.open(bytes, 'dxf'),
    }
    parserCache.set(key, parser)
    return { ok: true, parser }
  }

  const resolved = resolveSidecarPath(env)
  if (!resolved.ok) {
    return {
      ok: false,
      code: 'import-parser-unavailable',
      message: resolved.message,
      hints: DWG_HINTS,
    }
  }
  const key = `dwg:${resolved.path}`
  const cached = parserCache.get(key)
  if (cached !== undefined) return { ok: true, parser: cached }
  const backend = createDraftNativeSidecarBackend({ binPath: resolved.path })
  const parser: AxesDrawingParser = {
    format: 'dwg',
    description: `draft-sidecar（${resolved.path}）`,
    open: (bytes) => backend.open(bytes),
  }
  parserCache.set(key, parser)
  return { ok: true, parser }
}

/* ─────────────────────────── 单位 ─────────────────────────── */

/** DXF `$INSUNITS` → 米（只列 AutoCAD 定义过的枚举；未列出的不猜）。 */
const INSUNITS_TO_METERS: Readonly<Record<number, number>> = Object.freeze({
  1: 0.0254, // 英寸
  2: 0.3048, // 英尺
  3: 1609.344, // 英里
  4: 0.001, // 毫米
  5: 0.01, // 厘米
  6: 1, // 米
  7: 1000, // 千米
  8: 2.54e-8, // 微英寸
  9: 2.54e-5, // mil
  10: 0.9144, // 码
  11: 1e-10, // 埃
  12: 1e-9, // 纳米
  13: 1e-6, // 微米
  14: 0.1, // 分米
  15: 10, // 十米
  16: 100, // 百米
  17: 1e9, // 吉米
  18: 1.495978707e11, // 天文单位
  19: 9.4607304725808e15, // 光年
  20: 3.0856775814913673e16, // 秒差距
})

/** 一个图纸单位 = 多少米；无单位 / 未知枚举返回 `null`（**不猜**）。 */
export function unitScaleFromInsunits(insunits: number | undefined): number | null {
  if (insunits === undefined || !Number.isInteger(insunits) || insunits <= 0) return null
  return INSUNITS_TO_METERS[insunits] ?? null
}

/* ─────────────────────────── 小工具 ─────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') return String(value)
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json.length > 80 ? `${json.slice(0, 77)}…` : json
  } catch {
    // BigInt / 循环引用。
  }
  return `<${typeof value}>`
}

function failure(
  status: 400 | 422 | 503,
  code: string,
  message: string,
  field: string,
  extra: { readonly hints?: readonly string[]; readonly issues?: readonly AxesImportIssue[] } = {},
): AxesImportFailureBody {
  return {
    ok: false,
    error: { code, message, field },
    ...(extra.hints === undefined ? {} : { hints: extra.hints }),
    ...(extra.issues === undefined || extra.issues.length === 0 ? {} : { issues: extra.issues }),
  }
}

/** 由文件名决定格式；其它扩展名显式拒绝（不猜内容）。 */
function formatOfName(name: string): AxesImportFormat | null {
  const extension = extname(name).toLowerCase()
  if (extension === '.dxf') return 'dxf'
  if (extension === '.dwg') return 'dwg'
  return null
}

/** 文件名的纯名称部分（只用于显示 / 错误信息，不落盘）。 */
function baseNameOf(name: string): string {
  const trimmed = typeof name === 'string' ? name.trim() : ''
  const parts = trimmed.split(/[\\/]/u)
  return parts[parts.length - 1] ?? ''
}

/** 把字节大小写成可读 MB（错误文案用）。 */
function megabytes(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(1)
}

/* ─────────────────────────── 扫描 ─────────────────────────── */

export interface ParsedDrawing {
  readonly document: DraftDocument
  readonly entities: readonly DraftEntity[]
}

/** 解析图纸并做实体数上限判定（scan / import 共用）。 */
async function parseDrawing(
  bytes: Uint8Array,
  parser: AxesDrawingParser,
): Promise<{ readonly ok: true; readonly value: ParsedDrawing } | { readonly ok: false; readonly body: AxesImportFailureBody }> {
  let document: DraftDocument
  try {
    document = await parser.open(bytes)
  } catch (error) {
    return {
      ok: false,
      body: failure(
        400,
        'import-parse-failed',
        `图纸解析失败（${parser.description}）：${messageOf(error)}`,
        'file',
      ),
    }
  }
  const entities = document.entities()
  if (entities.length > MAX_AXES_IMPORT_ENTITIES) {
    return {
      ok: false,
      body: failure(
        400,
        'import-entity-limit',
        `图纸顶层图元 ${entities.length} 个，超过上限 ${MAX_AXES_IMPORT_ENTITIES} 个。` +
          '请先拆分图纸或清理无关图元后再导入。',
        'file',
      ),
    }
  }
  return { ok: true, value: { document, entities } }
}

/**
 * 供其它结构导入入口复用同一套「解析 + 实体上限」判定的薄包装。
 *
 * 参照几何导入（`struct-reference-geometry.ts`）需要与轴线导入完全相同的
 * 错误口径（解析器原文、顶层图元上限）；不另写第二套 `parser.open`。
 */
export async function parseAxesDrawing(
  bytes: Uint8Array,
  parser: AxesDrawingParser,
): Promise<
  { readonly ok: true; readonly value: ParsedDrawing } | { readonly ok: false; readonly body: AxesImportFailureBody }
> {
  return parseDrawing(bytes, parser)
}

function emptyLayerCounts(): Record<AxesImportLayerKind, number> {
  return { line: 0, circle: 0, arc: 0, polyline: 0, polyline3d: 0, ellipse: 0, spline: 0, other: 0 }
}

function layerKindOf(entity: DraftEntity): AxesImportLayerKind {
  return (AXES_IMPORT_LAYER_KINDS as readonly string[]).includes(entity.kind)
    ? (entity.kind as AxesImportLayerKind)
    : 'other'
}

/** 扫描结果里的 warnings：只报"用户需要知道"的，不重复统计数字。 */
function scanWarnings(document: DraftDocument, entities: readonly DraftEntity[]): string[] {
  const warnings: string[] = []
  const skippedByParser = document.skipped
  if (skippedByParser > 0) {
    warnings.push(
      `解析器报告 ${skippedByParser} 个图元无法处理（document.skipped）；这些图元不会出现在轴线候选里。`,
    )
  }

  const other = entities.filter((entity) => entity.kind === 'other')
  if (other.length > 0) {
    const rawTypes = [...new Set(other.map((entity) => String(entity.rawType || 'OTHER').toUpperCase()))].sort()
    const ellipseOrSpline = other.filter((entity) =>
      /^(ELLIPSE|SPLINE)$/u.test(String(entity.rawType || '').toUpperCase()),
    )
    if (ellipseOrSpline.length > 0) {
      warnings.push(
        `${ellipseOrSpline.length} 个 ELLIPSE / SPLINE 图元被当前解析器归为 other：` +
          '可能用的是旧版 DRAFT 内核（P326 之前这两类不进契约）。升级 draft-rs wasm 后' +
          '可导入；本次会跳过，不会伪造几何。',
      )
    }
    if (ellipseOrSpline.length !== other.length) {
      warnings.push(
        `${other.length} 个图元归为 other（原始类型：${rawTypes.slice(0, 6).join('、')}` +
          `${rawTypes.length > 6 ? '…' : ''}），契约未支持，导入时会跳过。`,
      )
    }
  }

  const notImportable = entities.filter(
    (entity) =>
      entity.kind !== 'other' &&
      !(AXES_IMPORT_SELECTABLE_KINDS as readonly string[]).includes(entity.kind),
  )
  if (notImportable.length > 0) {
    const kinds = [...new Set(notImportable.map((entity) => entity.kind))].sort()
    warnings.push(
      `${notImportable.length} 个 ${kinds.join('/')} 图元不会导入：轴线只收 ` +
        `${AXES_IMPORT_SELECTABLE_KINDS.join('/')} 七种几何类型。`,
    )
  }

  if (unitScaleFromInsunits(document.insunits) === null) {
    warnings.push(
      document.insunits === undefined || document.insunits === 0
        ? '图纸没有写 $INSUNITS（无单位）：导入缺省按 1 个图纸单位 = 1 米处理，请确认图纸单位。'
        : `图纸的 $INSUNITS=${document.insunits} 没有对应的米制换算，导入缺省按 1 处理，请手动指定 unitScale。`,
    )
  }
  return warnings
}

/**
 * `POST /api/struct/axes/import/scan`：解析 + 按图层/类型统计（**不写文档**）。
 *
 * `parser` 可注入（单测用内存图纸），不传时按 `format` 探测真实后端。
 */
export async function axesImportScanRequest(input: {
  readonly name: unknown
  readonly bytes: Uint8Array
  readonly parser?: AxesDrawingParser
  readonly env?: Readonly<Record<string, string | undefined>>
}): Promise<AxesImportScanResponse> {
  const name = baseNameOf(typeof input.name === 'string' ? input.name : '')
  if (name === '') {
    return {
      status: 400,
      body: failure(
        400,
        'import-name-missing',
        '缺少文件名：请用 `?name=plan.dxf` 传原文件名（扩展名决定 DXF / DWG 解析器）。',
        'name',
      ),
    }
  }
  const format = formatOfName(name)
  if (format === null) {
    return {
      status: 400,
      body: failure(
        400,
        'import-format-unsupported',
        `不支持的文件格式「${extname(name) || '（无扩展名）'}」：只接受 .dxf / .dwg。`,
        'name',
      ),
    }
  }
  const bytes = input.bytes
  if (bytes.byteLength === 0) {
    return {
      status: 400,
      body: failure(
        400,
        'import-file-empty',
        '上传的文件是空的（0 字节）；请重新选择 .dxf / .dwg 文件。',
        'file',
      ),
    }
  }
  if (bytes.byteLength > MAX_AXES_IMPORT_BYTES) {
    return {
      status: 400,
      body: failure(
        400,
        'import-file-too-large',
        `文件 ${megabytes(bytes.byteLength)} MB，超过上限 ${MAX_AXES_IMPORT_BYTES / 1024 / 1024} MB。` +
          '请拆分图纸或先清理无关图元。',
        'file',
      ),
    }
  }

  let parser = input.parser
  if (parser === undefined) {
    const resolved = resolveAxesDrawingParser(format, input.env ?? process.env)
    if (!resolved.ok) {
      return {
        status: 503,
        body: failure(503, resolved.code, resolved.message, 'parser', { hints: resolved.hints }),
      }
    }
    parser = resolved.parser
  }

  const parsed = await parseDrawing(bytes, parser)
  if (!parsed.ok) return { status: 400, body: parsed.body }
  const { document, entities } = parsed.value

  // 图层统计：先按文档图层顺序建零值项，再补文件里出现但表里没有的图层
  // （后端容错时可能出现，不丢统计）。
  const names: string[] = []
  const seen = new Set<string>()
  for (const layer of document.layers) {
    if (seen.has(layer)) continue
    seen.add(layer)
    names.push(layer)
  }
  const extras = [...new Set(entities.map((entity) => entity.layer))]
    .filter((layer) => !seen.has(layer))
    .sort()
  names.push(...extras)

  const countsByLayer = new Map<string, Record<AxesImportLayerKind, number>>()
  for (const nameOfLayer of names) countsByLayer.set(nameOfLayer, emptyLayerCounts())
  for (const entity of entities) {
    const counts = countsByLayer.get(entity.layer)
    if (counts === undefined) continue
    counts[layerKindOf(entity)] += 1
  }

  const kinds: Record<string, number> = {}
  for (const kind of DRAFT_ENTITY_KINDS) kinds[kind] = 0
  for (const entity of entities) kinds[entity.kind] = (kinds[entity.kind] ?? 0) + 1
  const kindCounts: Record<string, number> = {}
  for (const kind of DRAFT_ENTITY_KINDS) {
    const count = kinds[kind] ?? 0
    if (count > 0) kindCounts[kind] = count
  }

  const layers: AxesImportLayerSummary[] = names.map((layerName) => {
    const counts = countsByLayer.get(layerName) ?? emptyLayerCounts()
    return {
      name: layerName,
      counts: { ...counts },
      total: AXES_IMPORT_LAYER_KINDS.reduce((sum, kind) => sum + counts[kind], 0),
    }
  })

  const insunits =
    typeof document.insunits === 'number' && Number.isInteger(document.insunits) && document.insunits > 0
      ? document.insunits
      : null

  return {
    status: 200,
    body: {
      ok: true,
      file: {
        name,
        format,
        insunits,
        unitScaleSuggestion: unitScaleFromInsunits(document.insunits),
        entityCount: entities.length,
      },
      layers,
      kinds: kindCounts,
      warnings: scanWarnings(document, entities),
    },
  }
}

/* ─────────────────────────── 选项 ─────────────────────────── */

interface NormalizedImportOptions {
  /** `null` = 全选（文档里的全部图层）。 */
  readonly layers: readonly string[] | null
  /** `null` = 全选（七种可导入类型）。 */
  readonly kinds: readonly AxesImportSelectableKind[] | null
  /** `null` = 采用 `$INSUNITS` 建议（没有建议时 1）。 */
  readonly unitScale: number | null
  readonly origin: readonly [number, number, number]
  readonly rotation: number
}

function parseOptions(
  raw: unknown,
): { readonly ok: true; readonly options: NormalizedImportOptions } | { readonly ok: false; readonly body: AxesImportFailureBody } {
  if (raw === undefined || raw === null) {
    return {
      ok: true,
      options: { layers: null, kinds: null, unitScale: null, origin: [0, 0, 0], rotation: 0 },
    }
  }
  if (!isRecord(raw)) {
    return {
      ok: false,
      body: failure(
        400,
        'import-options-invalid',
        `导入选项必须是 JSON 对象（实际 ${describeValue(raw)}）；` +
          '可用字段：layers / kinds / unitScale / origin / rotation。',
        'options',
      ),
    }
  }
  const unknown = Object.keys(raw).filter(
    (key) => !['layers', 'kinds', 'unitScale', 'origin', 'rotation'].includes(key),
  )
  if (unknown.length > 0) {
    return {
      ok: false,
      body: failure(
        400,
        'import-options-invalid',
        `导入选项含不认识的字段 ${unknown.map((key) => JSON.stringify(key)).join('、')}；` +
          '只接受 layers / kinds / unitScale / origin / rotation。',
        unknown[0] ?? 'options',
      ),
    }
  }

  const layers = raw['layers']
  let normalizedLayers: readonly string[] | null = null
  if (layers !== undefined) {
    if (!Array.isArray(layers) || !layers.every((value) => typeof value === 'string')) {
      return {
        ok: false,
        body: failure(
          400,
          'import-options-invalid',
          `options.layers 必须是字符串数组（实际 ${describeValue(layers)}）；空数组表示不选任何图层。`,
          'options.layers',
        ),
      }
    }
    normalizedLayers = [...new Set(layers as readonly string[])]
  }

  const kinds = raw['kinds']
  let normalizedKinds: readonly AxesImportSelectableKind[] | null = null
  if (kinds !== undefined) {
    if (!Array.isArray(kinds)) {
      return {
        ok: false,
        body: failure(
          400,
          'import-options-invalid',
          `options.kinds 必须是数组（实际 ${describeValue(kinds)}）；` +
            `可选 ${AXES_IMPORT_SELECTABLE_KINDS.join('/')}。`,
          'options.kinds',
        ),
      }
    }
    const list: AxesImportSelectableKind[] = []
    for (const kind of kinds) {
      if (
        typeof kind !== 'string' ||
        !(AXES_IMPORT_SELECTABLE_KINDS as readonly string[]).includes(kind)
      ) {
        return {
          ok: false,
          body: failure(
            400,
            'import-options-invalid',
            `options.kinds 含不支持的图元类型 ${describeValue(kind)}；` +
              `只接受 ${AXES_IMPORT_SELECTABLE_KINDS.join('/')}（point/text/other 等本来就跳过）。`,
            'options.kinds',
          ),
        }
      }
      if (!list.includes(kind as AxesImportSelectableKind)) {
        list.push(kind as AxesImportSelectableKind)
      }
    }
    normalizedKinds = list
  }

  const unitScale = raw['unitScale']
  let normalizedUnitScale: number | null = null
  if (unitScale !== undefined) {
    if (!isFiniteNumber(unitScale) || unitScale <= 0) {
      return {
        ok: false,
        body: failure(
          400,
          'import-options-invalid',
          `options.unitScale 必须是 > 0 的有限数（实际 ${describeValue(unitScale)}）；` +
            '它表示 1 个图纸单位 = 多少米（mm 用 0.001）。',
          'options.unitScale',
        ),
      }
    }
    normalizedUnitScale = unitScale
  }

  const origin = raw['origin']
  let normalizedOrigin: readonly [number, number, number] = [0, 0, 0]
  if (origin !== undefined) {
    if (
      !Array.isArray(origin) ||
      origin.length !== 3 ||
      !origin.every((value) => isFiniteNumber(value))
    ) {
      return {
        ok: false,
        body: failure(
          400,
          'import-options-invalid',
          `options.origin 必须是 3 个有限数 [x,y,z]（实际 ${describeValue(origin)}）。`,
          'options.origin',
        ),
      }
    }
    normalizedOrigin = [origin[0] as number, origin[1] as number, origin[2] as number]
  }

  const rotation = raw['rotation']
  let normalizedRotation = 0
  if (rotation !== undefined) {
    if (!isFiniteNumber(rotation)) {
      return {
        ok: false,
        body: failure(
          400,
          'import-options-invalid',
          `options.rotation 必须是有限数（弧度，绕 Z 轴；实际 ${describeValue(rotation)}）。`,
          'options.rotation',
        ),
      }
    }
    normalizedRotation = rotation
  }

  return {
    ok: true,
    options: {
      layers: normalizedLayers,
      kinds: normalizedKinds,
      unitScale: normalizedUnitScale,
      origin: normalizedOrigin,
      rotation: normalizedRotation,
    },
  }
}

/* ─────────────────────────── 图元 → 轴线曲线 ─────────────────────────── */

interface Transform {
  readonly unitScale: number
  readonly origin: readonly [number, number, number]
  readonly rotation: number
}

/** 导入变换（与 `buildImportOptions` 的 `unitScale` / `origin` / `rotation` 同口径）。 */
export type AxesImportTransform = Transform

export interface CurveConversionFailure {
  readonly ok: false
  readonly code: AxesImportSkipCode
  readonly message: string
}

export type CurveConversion =
  | {
      readonly ok: true
      readonly curve: GeoCurveShape
      /**
       * 周期样条以 clamped 表示导入（文件节点是 clamped、标志却是 periodic）：
       * 几何忠实，但没有保留"周期曲线"这个建模属性。调用方汇总成 warning。
       */
      readonly periodicClamped?: true
    }
  | CurveConversionFailure

const TWO_PI = Math.PI * 2

/**
 * OCS 法向只接受 +Z：其它平面要换基，超出本导入第一版的范围（如实跳过）。
 *
 * `circle` / `arc` 的法向是 `normal`；`ellipse` 的 OCS 法向在 `extrusion`
 * （P326 契约字段）。`spline` 的控制点是 WCS，倾斜平面也能直接表示，
 * 因此不受这条限制。
 */
function ocsSupported(entity: DraftEntity): boolean {
  const normal = entity.kind === 'ellipse' ? entity.extrusion : entity.normal
  if (normal === undefined) return true
  if (!Array.isArray(normal) || normal.length < 3) return false
  return (
    Math.abs(normal[0] as number) <= 1e-9 &&
    Math.abs(normal[1] as number) <= 1e-9 &&
    Math.abs((normal[2] as number) - 1) <= 1e-9
  )
}

function pointOf(
  transform: Transform,
  x: number,
  y: number,
  z: number,
): readonly [number, number, number] {
  const cos = Math.cos(transform.rotation)
  const sin = Math.sin(transform.rotation)
  const sx = x * transform.unitScale
  const sy = y * transform.unitScale
  return [
    cos * sx - sin * sy + transform.origin[0],
    sin * sx + cos * sy + transform.origin[1],
    z * transform.unitScale + transform.origin[2],
  ]
}

function zFrom3d(entity: DraftEntity, vertex: number, fallback: number): number {
  const points3d = entity.points3d
  if (points3d === undefined) return fallback
  const index = vertex * 3 + 2
  const value = points3d[index]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 运行时三向量：恰好 3 个有限数；否则 `undefined`。 */
function vec3Of(value: readonly number[] | undefined): readonly [number, number, number] | undefined {
  if (value === undefined || value.length !== 3) return undefined
  const [x, y, z] = value
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return undefined
  return [x, y, z]
}

/**
 * DXF 扁平节点向量 → bio-geo 的 `(knots, multiplicities)`。
 *
 * `knots` 是**去重后严格升序**的唯一节点；`multiplicities` 与它等长。节点必须
 * 非降序（DXF 就是这么写的）；出现下降说明文件坏了，退回 `curve-invalid`
 * 而不是替它排序（排序会改变曲线形状）。
 */
function compressKnots(
  flat: readonly number[] | undefined,
): { readonly ok: true; readonly knots: readonly number[]; readonly multiplicities: readonly number[] } | { readonly ok: false; readonly message: string } {
  if (flat === undefined || flat.length < 2) {
    return { ok: false, message: `SPLINE 的节点数 ${flat?.length ?? 0} 少于 2 个。` }
  }
  const knots: number[] = []
  const multiplicities: number[] = []
  for (let index = 0; index < flat.length; index += 1) {
    const value = flat[index]
    if (!isFiniteNumber(value)) {
      return { ok: false, message: `SPLINE 的 knots[${index}] 不是有限数。` }
    }
    if (knots.length === 0) {
      knots.push(value)
      multiplicities.push(1)
      continue
    }
    const lastIndex = knots.length - 1
    const last = knots[lastIndex]!
    if (value < last) {
      return {
        ok: false,
        message: `SPLINE 的节点必须非降序：knots[${index}]=${value} 小于前一个 ${last}。`,
      }
    }
    if (value === last) {
      multiplicities[lastIndex] = (multiplicities[lastIndex] ?? 0) + 1
    } else {
      knots.push(value)
      multiplicities.push(1)
    }
  }
  return { ok: true, knots, multiplicities }
}

/**
 * 把一条图元转成 `GeoCurveShape`（**不校验**；校验在调用方统一走
 * `validateAxes`，与打开文档同一份判据）。
 */
function convertEntity(entity: DraftEntity, transform: Transform): CurveConversion {
  if (!ocsSupported(entity)) {
    return {
      ok: false,
      code: 'ocs-unsupported',
      message:
        `图元法向 ${JSON.stringify(entity.kind === 'ellipse' ? entity.extrusion : entity.normal)} 不是 +Z：` +
        '轴线导入第一版只支持 XY 平面内的圆 / 圆弧 / 椭圆，倾斜平面会被跳过（不猜换基后的坐标）。',
    }
  }
  const elevation = typeof entity.elevation === 'number' && Number.isFinite(entity.elevation)
    ? entity.elevation
    : 0

  switch (entity.kind) {
    case 'line': {
      const points = entity.points
      if (points.length < 4) {
        return { ok: false, code: 'curve-invalid', message: `LINE 只有 ${points.length} 个坐标（需要 4 个）。` }
      }
      const x0 = points[0] as number
      const y0 = points[1] as number
      const x1 = points[2] as number
      const y1 = points[3] as number
      if (![x0, y0, x1, y1].every((value) => Number.isFinite(value))) {
        return { ok: false, code: 'curve-invalid', message: 'LINE 的坐标不是有限数。' }
      }
      const start = pointOf(transform, x0, y0, zFrom3d(entity, 0, elevation))
      const end = pointOf(transform, x1, y1, zFrom3d(entity, 1, elevation))
      return { ok: true, curve: { kind: 'line', start, end } }
    }
    case 'circle': {
      const points = entity.points
      const cx = points[0]
      const cy = points[1]
      const radius = points[2]
      if (
        !isFiniteNumber(cx) ||
        !isFiniteNumber(cy) ||
        !isFiniteNumber(radius) ||
        radius <= 0
      ) {
        return { ok: false, code: 'curve-invalid', message: `CIRCLE 的圆心 / 半径不合法（${describeValue(points)}）。` }
      }
      return {
        ok: true,
        curve: {
          kind: 'arc',
          center: pointOf(transform, cx, cy, elevation),
          normal: [0, 0, 1],
          radius: radius * transform.unitScale,
          // 整圆：bio-geo 的 positiveSweep 把 2π 当整圈，curveShapeIsClosed 判闭合。
          startAngle: 0,
          endAngle: TWO_PI,
        },
      }
    }
    case 'arc': {
      const points = entity.points
      const cx = points[0]
      const cy = points[1]
      const radius = points[2]
      const startAngle = points[3]
      const endAngle = points[4]
      if (
        !isFiniteNumber(cx) ||
        !isFiniteNumber(cy) ||
        !isFiniteNumber(radius) ||
        radius <= 0 ||
        !isFiniteNumber(startAngle) ||
        !isFiniteNumber(endAngle)
      ) {
        return { ok: false, code: 'curve-invalid', message: `ARC 的圆心 / 半径 / 起止角不合法（${describeValue(points)}）。` }
      }
      return {
        ok: true,
        curve: {
          kind: 'arc',
          center: pointOf(transform, cx, cy, elevation),
          normal: [0, 0, 1],
          radius: radius * transform.unitScale,
          startAngle: startAngle + transform.rotation,
          endAngle: endAngle + transform.rotation,
        },
      }
    }
    case 'polyline': {
      const points = entity.points
      if (points.length < 4 || points.length % 2 !== 0) {
        return { ok: false, code: 'curve-invalid', message: `POLYLINE 顶点坐标长度 ${points.length} 不是 2 的倍数或少于 2 个点。` }
      }
      const bulges = entity.bulges
      if (bulges !== undefined && bulges.some((bulge) => Math.abs(bulge) > 1e-12)) {
        return {
          ok: false,
          code: 'polyline-bulge-unsupported',
          message:
            '多段线含非零 bulge（圆弧段）：轴线 polyline 契约只支持折线，' +
            '离散成折线会伪造几何，整条跳过。',
        }
      }
      const vertices: (readonly [number, number, number])[] = []
      for (let index = 0; index + 1 < points.length; index += 2) {
        const x = points[index]
        const y = points[index + 1]
        if (!isFiniteNumber(x) || !isFiniteNumber(y)) {
          return { ok: false, code: 'curve-invalid', message: 'POLYLINE 含非有限坐标。' }
        }
        vertices.push(
          pointOf(transform, x, y, zFrom3d(entity, index / 2, elevation)),
        )
      }
      return {
        ok: true,
        curve: { kind: 'polyline', vertices, closed: entity.closed === true },
      }
    }
    case 'polyline3d': {
      const points3d = entity.points3d
      if (points3d === undefined || points3d.length < 6 || points3d.length % 3 !== 0) {
        return {
          ok: false,
          code: 'curve-invalid',
          message: `POLYLINE3D 的 points3d 长度 ${points3d?.length ?? 0} 不能构成至少 2 个三维点。`,
        }
      }
      const vertices: (readonly [number, number, number])[] = []
      for (let index = 0; index + 2 < points3d.length; index += 3) {
        const x = points3d[index]
        const y = points3d[index + 1]
        const z = points3d[index + 2]
        if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) {
          return { ok: false, code: 'curve-invalid', message: 'POLYLINE3D 含非有限坐标。' }
        }
        vertices.push(pointOf(transform, x, y, z))
      }
      return {
        ok: true,
        curve: { kind: 'polyline', vertices, closed: entity.closed === true },
      }
    }
    case 'ellipse': {
      const center = vec3Of(entity.center)
      const majorAxis = vec3Of(entity.majorAxis)
      const ratio = entity.ratio
      const startParam = entity.startParam
      const endParam = entity.endParam
      if (center === undefined || majorAxis === undefined) {
        return {
          ok: false,
          code: 'curve-invalid',
          message: 'ELLIPSE 缺少合法的 center / majorAxis（各需 3 个有限数，WCS）。',
        }
      }
      const majorLength = Math.hypot(majorAxis[0], majorAxis[1], majorAxis[2])
      if (!(majorLength > 0) || !Number.isFinite(majorLength)) {
        return { ok: false, code: 'curve-invalid', message: 'ELLIPSE 的长轴长度为 0（退化椭圆）。' }
      }
      if (!isFiniteNumber(ratio) || !(ratio > 0) || ratio > 1) {
        return {
          ok: false,
          code: 'curve-invalid',
          message: `ELLIPSE 的 ratio=${describeValue(ratio)} 不合法（要求 0 < ratio ≤ 1）。`,
        }
      }
      if (!isFiniteNumber(startParam) || !isFiniteNumber(endParam)) {
        return {
          ok: false,
          code: 'curve-invalid',
          message: `ELLIPSE 的起止参数不合法（${describeValue(startParam)} / ${describeValue(endParam)}）。`,
        }
      }
      // +Z OCS 平面里长轴必须落在 XY 平面内；有 z 分量说明 extrusion 与
      // majorAxis 自相矛盾，按坏图元跳过（不投影、不猜）。
      if (Math.abs(majorAxis[2]) > majorLength * 1e-9) {
        return {
          ok: false,
          code: 'curve-invalid',
          message:
            `ELLIPSE 的长轴 ${JSON.stringify(majorAxis)} 不在 XY 平面内（extrusion=+Z）；` +
            'P326 契约里两者必须一致，跳过而不是投影。',
        }
      }
      const planarLength = Math.hypot(majorAxis[0], majorAxis[1])
      if (!(planarLength > 0)) {
        return {
          ok: false,
          code: 'curve-invalid',
          message: 'ELLIPSE 的长轴在 XY 平面内没有分量（无法确定 xAxis）。',
        }
      }
      const cos = Math.cos(transform.rotation)
      const sin = Math.sin(transform.rotation)
      // 绕 Z 旋转的单位长轴方向（bio-geo 的 ellipse.xAxis 是平面内单位向量）。
      const xAxis: readonly [number, number, number] = [
        (cos * majorAxis[0] - sin * majorAxis[1]) / planarLength,
        (sin * majorAxis[0] + cos * majorAxis[1]) / planarLength,
        0,
      ]
      const majorRadius = planarLength * transform.unitScale
      const minorRadius = majorRadius * ratio
      return {
        ok: true,
        curve: {
          kind: 'ellipse',
          center: pointOf(transform, center[0], center[1], center[2]),
          normal: [0, 0, 1],
          xAxis,
          majorRadius,
          minorRadius,
          // DXF 的 start/end parameter 与 bio-geo 的参数角是同一个参数方程
          // （center + a·cos(t)·u + b·sin(t)·v），直接转达。
          startAngle: startParam,
          endAngle: endParam,
        },
      }
    }
    case 'spline': {
      const controlPoints = entity.controlPoints
      if (
        controlPoints === undefined ||
        controlPoints.length < 6 ||
        controlPoints.length % 3 !== 0
      ) {
        const hasFitPoints =
          entity.fitPoints !== undefined &&
          entity.fitPoints.length >= 6 &&
          entity.fitPoints.length % 3 === 0
        return hasFitPoints
          ? {
              ok: false,
              code: 'spline-fit-only-unsupported',
              message:
                'SPLINE 只有拟合点（fit points），没有控制点：NURBS 需要控制网，' +
                '本导入不拿拟合点猜控制点（不伪造几何），整条跳过。',
            }
          : {
              ok: false,
              code: 'curve-invalid',
              message: `SPLINE 的 controlPoints 长度 ${controlPoints?.length ?? 0} 不能构成至少 2 个三维点。`,
            }
      }
      const degree = entity.degree
      if (
        typeof degree !== 'number' ||
        !Number.isInteger(degree) ||
        degree < 1 ||
        degree > 25
      ) {
        return {
          ok: false,
          code: 'curve-invalid',
          message: `SPLINE 的 degree=${describeValue(degree)} 不合法（要求 1–25 的整数）。`,
        }
      }
      const poles: (readonly [number, number, number])[] = []
      for (let index = 0; index + 2 < controlPoints.length; index += 3) {
        const x = controlPoints[index]
        const y = controlPoints[index + 1]
        const z = controlPoints[index + 2]
        if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) {
          return { ok: false, code: 'curve-invalid', message: 'SPLINE 的控制点含非有限坐标。' }
        }
        poles.push(pointOf(transform, x, y, z))
      }
      if (poles.length < degree + 1) {
        return {
          ok: false,
          code: 'curve-invalid',
          message: `SPLINE 只有 ${poles.length} 个控制点，少于 degree+1=${degree + 1}。`,
        }
      }
      const compressed = compressKnots(entity.knots)
      if (!compressed.ok) {
        return { ok: false, code: 'curve-invalid', message: compressed.message }
      }
      const totalKnots = entity.knots?.length ?? 0
      let periodic = false
      let periodicClamped = false
      if (entity.periodic === true) {
        const first = compressed.multiplicities[0] as number
        const last = compressed.multiplicities[compressed.multiplicities.length - 1] as number
        if (first === last && first <= degree && totalKnots - first === poles.length) {
          // 真周期节点：sum(mult) − mult[0] = poles。
          periodic = true
        } else if (totalKnots === poles.length + degree + 1) {
          // clamped 具象表示 + periodic 标志（AutoCAD / acadrust 写 DWG 周期
          // 三次样条的口径）：几何是完整的 clamped NURBS，只是没保留周期属性。
          periodicClamped = true
        } else {
          return {
            ok: false,
            code: 'curve-invalid',
            message:
              `SPLINE 的周期节点口径不成立：knots=${totalKnots}、controlPoints=${poles.length}、` +
              `degree=${degree}（周期要求 sum(mult)-mult[0]=poles，clamped 要求 knots=poles+degree+1）。`,
          }
        }
      } else if (totalKnots !== poles.length + degree + 1) {
        return {
          ok: false,
          code: 'curve-invalid',
          message:
            `SPLINE 的节点数 ${totalKnots} 与控制点数 / 次数不匹配：` +
            `非周期 NURBS 要求 knots = controlPoints + degree + 1 = ${poles.length + degree + 1}。`,
        }
      }

      let weights: readonly number[] | undefined
      const rawWeights = entity.weights
      if (rawWeights !== undefined) {
        if (rawWeights.length !== poles.length) {
          return {
            ok: false,
            code: 'curve-invalid',
            message: `SPLINE 的 weights 长度 ${rawWeights.length} 与控制点数 ${poles.length} 不匹配。`,
          }
        }
        if (!rawWeights.every((weight) => isFiniteNumber(weight) && weight > 0)) {
          return {
            ok: false,
            code: 'curve-invalid',
            message: 'SPLINE 的 weights 必须全部是 > 0 的有限数。',
          }
        }
        // 全 1 = 非有理：契约里 weights 缺省即非有理，不把"全 1 的权"
        // 当成有理曲线落盘（几何相同，语义更干净）。
        if (!rawWeights.every((weight) => Math.abs(weight - 1) <= 1e-12)) {
          weights = [...rawWeights]
        }
      }

      return {
        ok: true,
        curve: {
          kind: 'nurbs-curve',
          degree,
          controlPoints: poles,
          knots: compressed.knots,
          multiplicities: compressed.multiplicities,
          periodic,
          ...(weights === undefined ? {} : { weights }),
        },
        ...(periodicClamped ? { periodicClamped: true as const } : {}),
      }
    }
    case 'point':
    case 'text':
    case 'mtext':
    case 'face3d':
    case 'hatch':
    case 'insert':
    case 'dimension':
    case 'viewport':
    case 'other': {
      const rawType = String(entity.rawType || '').toUpperCase()
      if (entity.kind === 'other' && (rawType === 'ELLIPSE' || rawType === 'SPLINE')) {
        return {
          ok: false,
          code: 'ellipse-spline-unsupported',
          message:
            `原始类型 ${rawType} 被当前解析器归为 other：可能用的是旧版 DRAFT 内核` +
            '（P326 之前 ELLIPSE / SPLINE 不进契约）。升级 draft-rs wasm 后即可导入；' +
            '本次跳过，不伪造几何。',
        }
      }
      return {
        ok: false,
        code: 'kind-not-importable',
        message:
          `${entity.kind} 不是可导入的几何类型（轴线只收 ` +
          'line/circle/arc/polyline/polyline3d/ellipse/spline）。',
      }
    }
  }
}

/**
 * 把一个图元按导入变换转成几何曲线（不校验；契约与轴线导入完全同一份）。
 *
 * 参照几何导入复用它，不再复制 line / circle / arc / polyline / ellipse /
 * spline 的字段校验与单位 / 原点 / 旋转换算。`insert` 与文字 / 填充等仍在
 * 这里返回 `kind-not-importable`；块展开与"跳过并给 warning"由调用方负责。
 */
export function convertAxesDrawingEntity(
  entity: DraftEntity,
  transform: AxesImportTransform,
): CurveConversion {
  return convertEntity(entity, transform)
}

/* ─────────────────────────── 跳过统计 ─────────────────────────── */

const SKIP_CODE_ORDER: readonly AxesImportSkipCode[] = [
  'layer-not-selected',
  'kind-not-selected',
  'kind-not-importable',
  'ellipse-spline-unsupported',
  'polyline-bulge-unsupported',
  'ocs-unsupported',
  'spline-fit-only-unsupported',
  'curve-invalid',
]

interface SkipBucket {
  count: number
  readonly layers: Set<string>
  readonly rawTypes: Set<string>
  readonly messages: string[]
}

function messageOfSkip(code: AxesImportSkipCode, bucket: SkipBucket): string {
  const count = bucket.count
  switch (code) {
    case 'layer-not-selected':
      return `${count} 个图元因图层未选中被跳过。`
    case 'kind-not-selected':
      return `${count} 个图元因类型未选中被跳过。`
    case 'kind-not-importable':
      return `${count} 个 point/text/mtext/face3d/hatch/insert/dimension/viewport 图元：轴线契约只收七类几何类型，已跳过。`
    case 'ellipse-spline-unsupported':
      return `${count} 个 ELLIPSE / SPLINE 被当前解析器归为 other（旧版 DRAFT 内核）：升级后可导入，本次跳过。`
    case 'polyline-bulge-unsupported':
      return `${count} 个多段线含非零 bulge（圆弧段）：polyline 契约不支持弧段，已跳过（不伪造折线）。`
    case 'ocs-unsupported':
      return `${count} 个图元的法向不是 +Z（倾斜平面）：第一版只支持 XY 平面，已跳过。`
    case 'spline-fit-only-unsupported':
      return `${count} 个 SPLINE 只有拟合点、没有控制点：NURBS 需要控制网，不拿拟合点猜控制点，已跳过。`
    case 'curve-invalid':
      return `${count} 个图元转换失败或未通过 validateAxes：已跳过，不会写入坏轴线。`
  }
}

/* ─────────────────────────── 导入 ─────────────────────────── */

/**
 * `POST /api/struct/axes/import`：解析 → 过滤 → 转换 → 校验 → 一次批量写。
 *
 * 坏图元**跳过并报告**（`skipped.reasons`）；只要有一条可写，整批在同一个
 * store 事务里完成（一条 undo）。零条可写时不写文档，返回 created=0。
 *
 * `onWillWrite` 在真正写入的**前一刻**同步调用（拿到操作前文档快照），路由层
 * 用它压撤销点；解析是 await，提前读会与并发编辑不一致。
 */
export async function axesImportApplyRequest(input: {
  readonly service: StructEditService
  readonly name: unknown
  readonly bytes: Uint8Array
  readonly options?: unknown
  readonly parser?: AxesDrawingParser
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly onWillWrite?: (document: ProjectDocumentV8) => void
}): Promise<AxesImportResponse> {
  const name = baseNameOf(typeof input.name === 'string' ? input.name : '')
  if (name === '') {
    return {
      status: 400,
      body: failure(
        400,
        'import-name-missing',
        '缺少文件名：请用 `?name=plan.dxf` 传原文件名（扩展名决定 DXF / DWG 解析器）。',
        'name',
      ),
    }
  }
  const format = formatOfName(name)
  if (format === null) {
    return {
      status: 400,
      body: failure(
        400,
        'import-format-unsupported',
        `不支持的文件格式「${extname(name) || '（无扩展名）'}」：只接受 .dxf / .dwg。`,
        'name',
      ),
    }
  }
  const bytes = input.bytes
  if (bytes.byteLength === 0) {
    return {
      status: 400,
      body: failure(400, 'import-file-empty', '上传的文件是空的（0 字节）。', 'file'),
    }
  }
  if (bytes.byteLength > MAX_AXES_IMPORT_BYTES) {
    return {
      status: 400,
      body: failure(
        400,
        'import-file-too-large',
        `文件 ${megabytes(bytes.byteLength)} MB，超过上限 ${MAX_AXES_IMPORT_BYTES / 1024 / 1024} MB。`,
        'file',
      ),
    }
  }

  const parsedOptions = parseOptions(input.options)
  if (!parsedOptions.ok) return { status: 400, body: parsedOptions.body }
  const options = parsedOptions.options

  let parser = input.parser
  if (parser === undefined) {
    const resolved = resolveAxesDrawingParser(format, input.env ?? process.env)
    if (!resolved.ok) {
      return {
        status: 503,
        body: failure(503, resolved.code, resolved.message, 'parser', { hints: resolved.hints }),
      }
    }
    parser = resolved.parser
  }

  const parsed = await parseDrawing(bytes, parser)
  if (!parsed.ok) return { status: 400, body: parsed.body }
  const { document, entities } = parsed.value

  // 单位：显式 unitScale 覆盖；否则用 $INSUNITS 建议；都没有按 1（不猜）。
  const suggestion = unitScaleFromInsunits(document.insunits)
  const unitScale = options.unitScale ?? suggestion ?? 1
  const transform: Transform = {
    unitScale,
    origin: options.origin,
    rotation: options.rotation,
  }

  const selectedLayers = options.layers === null ? null : new Set(options.layers)
  const selectedKinds =
    options.kinds === null ? new Set<AxesImportSelectableKind>(AXES_IMPORT_SELECTABLE_KINDS) : new Set(options.kinds)

  const definitions: {
    readonly name: string
    readonly curve: GeoCurveShape
  }[] = []
  const buckets = new Map<AxesImportSkipCode, SkipBucket>()
  const skippedByKind: Record<string, number> = {}
  /** 以 clamped 表示导入的周期样条数（几何忠实、周期属性未保留）。 */
  let periodicClampedCount = 0

  const recordSkip = (code: AxesImportSkipCode, entity: DraftEntity): void => {
    let bucket = buckets.get(code)
    if (bucket === undefined) {
      bucket = { count: 0, layers: new Set<string>(), rawTypes: new Set<string>(), messages: [] }
      buckets.set(code, bucket)
    }
    bucket.count += 1
    bucket.layers.add(entity.layer)
    bucket.rawTypes.add(String(entity.rawType || entity.kind).toUpperCase())
    skippedByKind[entity.kind] = (skippedByKind[entity.kind] ?? 0) + 1
  }

  for (const entity of entities) {
    if (selectedLayers !== null && !selectedLayers.has(entity.layer)) {
      recordSkip('layer-not-selected', entity)
      continue
    }
    const kind = entity.kind
    const selectable = (AXES_IMPORT_SELECTABLE_KINDS as readonly string[]).includes(kind)
    if (!selectable) {
      // 类型不可导入时，先按"类型未选中"还是"契约不支持"区分：前者只可能
      // 出现在 kind 可导入但没勾选；不可导入的类型一律走契约原因。
      if (kind === 'other') {
        const rawType = String(entity.rawType || '').toUpperCase()
        recordSkip(
          rawType === 'ELLIPSE' || rawType === 'SPLINE'
            ? 'ellipse-spline-unsupported'
            : 'kind-not-importable',
          entity,
        )
      } else {
        recordSkip('kind-not-importable', entity)
      }
      continue
    }
    if (!selectedKinds.has(kind as AxesImportSelectableKind)) {
      recordSkip('kind-not-selected', entity)
      continue
    }

    const conversion = convertEntity(entity, transform)
    if (!conversion.ok) {
      const bucketCode =
        conversion.code === 'curve-invalid' ? 'curve-invalid' : conversion.code
      // 转换失败的详细原因写进 bucket 的 messages：warnings 汇总时带上首条。
      let bucket = buckets.get(bucketCode)
      if (bucket === undefined) {
        bucket = { count: 0, layers: new Set<string>(), rawTypes: new Set<string>(), messages: [] }
        buckets.set(bucketCode, bucket)
      }
      if (bucket.messages.length < 3) bucket.messages.push(conversion.message)
      recordSkip(bucketCode, entity)
      continue
    }

    const issues = validateAxes([{ id: 1, curve: conversion.curve }], undefined)
    const curveIssues = issues.filter(
      (issue) => issue.code === 'axis-curve-unsupported' || issue.code === 'axis-curve-invalid',
    )
    if (curveIssues.length > 0) {
      let bucket = buckets.get('curve-invalid')
      if (bucket === undefined) {
        bucket = { count: 0, layers: new Set<string>(), rawTypes: new Set<string>(), messages: [] }
        buckets.set('curve-invalid', bucket)
      }
      if (bucket.messages.length < 3) {
        bucket.messages.push(curveIssues.map((issue) => issue.message).join('；'))
      }
      recordSkip('curve-invalid', entity)
      continue
    }

    definitions.push({
      name: `${entity.layer} ${String(entity.rawType || entity.kind)}`.trim(),
      curve: conversion.curve,
    })
    if (conversion.periodicClamped === true) periodicClampedCount += 1
  }

  const reasons: AxesImportSkipReason[] = []
  for (const code of SKIP_CODE_ORDER) {
    const bucket = buckets.get(code)
    if (bucket === undefined || bucket.count === 0) continue
    const base = messageOfSkip(code, bucket)
    const detail = bucket.messages.length > 0 ? `原因示例：${bucket.messages.slice(0, 2).join(' / ')}` : ''
    reasons.push({
      code,
      count: bucket.count,
      layers: [...bucket.layers].sort().slice(0, 10),
      rawTypes: [...bucket.rawTypes].sort().slice(0, 10),
      message: detail === '' ? base : `${base}${detail}`,
    })
  }
  const skippedTotal = reasons.reduce((sum, reason) => sum + reason.count, 0)
  const byReason: Record<string, number> = {}
  for (const reason of reasons) byReason[reason.code] = reason.count

  const warnings: string[] = []
  for (const reason of reasons) warnings.push(reason.message)
  if (periodicClampedCount > 0) {
    warnings.push(
      `${periodicClampedCount} 条周期样条按 clamped NURBS 导入：文件给的是 clamped 节点表示` +
        '（AutoCAD / acadrust 写 DWG 周期三次样条的口径），几何完整，但没有保留"周期曲线"的建模属性。',
    )
  }
  if (input.options === undefined || input.options === null) {
    warnings.push(
      suggestion === null
        ? '未显式给出 unitScale，且图纸没有可用的 $INSUNITS：按 1 个图纸单位 = 1 米处理，请确认。'
        : `未显式给出 unitScale，采用图纸 $INSUNITS=${String(document.insunits)} 的建议值 ${suggestion}。`,
    )
  } else if (options.unitScale === null) {
    warnings.push(
      suggestion === null
        ? '未显式给出 unitScale，且图纸没有可用的 $INSUNITS：按 1 个图纸单位 = 1 米处理，请确认。'
        : `未显式给出 unitScale，采用图纸 $INSUNITS=${String(document.insunits)} 的建议值 ${suggestion}。`,
    )
  }
  if (document.skipped > 0) {
    warnings.push(
      `解析器报告 ${document.skipped} 个图元无法处理（document.skipped）；它们不会出现在轴线候选里。`,
    )
  }
  if (definitions.length === 0) {
    warnings.push('没有可导入的图元：请检查图层 / 类型选择与 unitScale；本次没有写入任何轴线。')
  }

  // 零定义：不写文档、不占撤销步，但仍返回水位线（预览 / 提示用）。
  if (definitions.length === 0) {
    let before: ProjectDocumentV8
    try {
      before = input.service.document()
    } catch (error) {
      return {
        status: 400,
        body: failure(
          400,
          'document-missing',
          `还没有打开项目文档：${messageOf(error)}。请先打开工作区后再导入轴线。`,
          'document',
        ),
      }
    }
    return {
      status: 200,
      body: {
        ok: true,
        created: 0,
        ids: [],
        skipped: {
          total: skippedTotal,
          byKind: skippedByKind,
          byReason,
          reasons,
        },
        warnings,
        nextAxisId: nextAxisIdOf(before),
      },
    }
  }

  // 撤销点：写入前一刻同步读操作前文档（解析是 await，不能提前读）。
  try {
    input.onWillWrite?.(input.service.document())
  } catch (error) {
    return {
      status: 400,
      body: failure(
        400,
        'document-missing',
        `还没有打开项目文档：${messageOf(error)}。请先打开工作区后再导入轴线。`,
        'document',
      ),
    }
  }

  const appended = axesAppendRequest(input.service, { axes: definitions })
  if (!appended.ok) {
    return {
      status: appended.status === 422 ? 422 : 400,
      body: failureFromAxesFailure(appended),
    }
  }

  return {
    status: 200,
    body: {
      ok: true,
      created: appended.createdIds.length,
      ids: appended.createdIds,
      skipped: {
        total: skippedTotal,
        byKind: skippedByKind,
        byReason,
        reasons,
      },
      warnings,
      nextAxisId: appended.nextAxisId,
    },
  }
}

/** 把 `axesAppendRequest` 的失败形状折成导入端点的 `error + issues`。 */
function failureFromAxesFailure(result: StructAxesFailure): AxesImportFailureBody {
  const issues: AxesImportIssue[] = result.issues.map((issue) => ({
    code: issue.code,
    message: issue.message,
    field: issue.field,
  }))
  const first = issues[0]
  return failure(
    result.status === 422 ? 422 : 400,
    first?.code ?? 'axes-write-failed',
    issues.length > 0
      ? issues.map((issue) => issue.message).join('；')
      : '轴线写入失败（服务端没有给出原因）。',
    first?.field ?? 'axes',
    { issues },
  )
}

/* 让 `DraftEntity` 在类型层被用到（导出给测试构造夹具，避免只 import type）。 */
export type { DraftEntity }
