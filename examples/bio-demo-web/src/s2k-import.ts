/**
 * SAP2000 `.s2k` 导入（P7.17，ADR-0053）的**纯函数层**：解析 → 映射计划 →
 * 预览 / 应用两阶段请求。HTTP 帧在 `server.ts`，界面在
 * `bio-plugin-struct-workbench/client/s2k-import-dialog.js`。
 *
 * ## 格式与容错
 *
 * `.s2k` 是 TABLE 分块文本：`TABLE:  "名称"`、每行 `Key=Value`、值可带引号
 * （引号内可含空格）、物理行尾 ` _` 表示续行。导出的是"选中的数据库表"，因此
 * **表集合不保证齐全**：缺表降级并给出 warning，未知表名也报出来，不静默。
 *
 * 解析器对大小写与多余空格容错（同一张表在不同版本里后缀不同，例如
 * `MATERIAL PROPERTIES 01 - GENERAL`），表名按"大写 + 压空格"归一化后按
 * **精确名 → 同前缀最短名**查找；键名按"先原样、后忽略大小写"查找。
 *
 * ## 单位
 *
 * `CurrUnits` 决定数值单位（样例 `N, mm, C`）。文档层一律 SI（N、m、Pa），
 * 换算是本模块的职责；不支持的单位**显式 422 并点名**，不猜。
 *
 * ## 映射决策（ADR-0021 SAP2000 `(u, v, w)` 对齐）
 *
 *  - **SAP 局部轴方向 ↔ 本仓库局部轴**：SAP 的局部 1/2/3 轴直接对应本仓库的
 *    `u / v / w`（`local-u / local-v / local-w`）：`I33 → Iw`、`I22 → Iv`、
 *    `Dir=Local 2 → local-v`、`Dir=Local 3 → local-w`。
 *  - **beta（`FRAME LOCAL AXES` 的 `Angle`）**：SAP 的局部 2/3 轴是"默认基再
 *    绕 1 轴转 Angle"。本仓库的 `local-v/w` 是**几何轴**（`frameAxes(p1, p2)`，与截面
 *    `beta` 无关，见 `bio-struct-model/src/derive.ts` 的说明）。所以：
 *    - 全局方向荷载：直接投影到几何 `v/w`，**不**旋转 beta
 *      （旋转会把一份全局竖向荷载转成斜向，样例里 Angle=180 的构件会反向）；
 *    - `Dir=Gravity`：直接写成文档层 `direction: 'gravity'`（q > 0 向下），
 *      不再折成全局 −Z / `global-Z` 再看投影；竖杆 / 斜杆的轴向分量由派生层
 *      折算成等效端节点力（IR `equivalentLoads`），导入阶段不丢分量；
 *    - `Dir=Local 2/3` 荷载：先把 SAP 的旋转轴按 beta 求出方向向量，再投影到
 *      几何 `v/w`（等价于"从 SAP 局部轴解释荷载、换算回全局、再分解"）。
 *
 * ## 替换语义，不是编辑；但留**一步**撤销
 *
 * apply 构建**全新 v8 文档**（新 `guid`、`nextId` 从 1 重发）并 `service.open()`：
 * 整份替换当前模型，不合并、不 append。它不是 `edit()` 命令，但路由层把
 * "替换前文档 → 替换后文档"记成**一步** `replacement` 历史：Ctrl+Z 回到导入前
 * 的模型（含 joints / nextJointId），再按一次重做回到导入结果。失败（候选文档
 * 有 error / open 被拒）一个字节都不写，历史也不动。
 *
 * ## v7：joints 是一等实体
 *
 * 解析 `JOINT COORDINATES` 后**直接建 v8 文档**：坐标按 1 µm 吸附成文档
 * `joints`，构件只存 `members[].joints` 引用，支座锚 `support.joint`、节点力
 * 锚 `nodal.joint`、编组节点成员是 `group.jointIds`。不再构造 v6 的
 * `points / corners / target:{kind:'member-end'} / nodeRefs` 再迁移——那样会
 * 多一次坐标合并、丢掉 joint 身份与中段连接点。
 *
 * 吸附（同一坐标的多条 joint 行合并成一个 joint）在报告里显式计数
 * （`counts.mergedPoints`），不静默改拓扑；SAP 里合法的重复节点是常见的。
 */

import { newGuid } from '@building-in-one/bio-core'
import { deriveAnalysisModelV8 } from '@building-in-one/bio-struct-model'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  NODE_SNAP_TOLERANCE,
  createBuiltinSectionShapeRegistry,
  frameAxes,
  nodeKey,
  planU2fConversion,
  surfacePlanarity,
  surfacePlanarityExceedsSolverTolerance,
  validateDocumentForOpen,
} from '@building-in-one/bio-struct-analysis'
import type {
  ComputedSection,
  DocumentIssue,
  DocumentMemberV8,
  DocumentRegistries,
  FrameSection,
  GroupV7,
  Joint,
  LineLoad,
  LoadCaseKind,
  LoadPatternV7,
  LoadV7,
  StructMaterial,
  StructMaterialKind,
  NodalLoadV7,
  Point3,
  ProjectDocumentV8,
  ReleaseDof,
  SectionProperties,
  SectionRole,
  SurfaceSection,
  SurfaceLoad,
  SurfaceLoadDistribution,
  SurfaceLoadTransfer,
  Vector3,
} from '@building-in-one/bio-struct-analysis'

import {
  defaultRoleOfKind,
  frameSectionFromShape,
  materialOf,
  surfaceSectionOf,
} from './struct-v8.ts'
import { buildS2kLinkLibrary } from './s2k-link.ts'

/* ─────────────────────────── 常量与错误 ─────────────────────────── */

/** 端点路径（与其它结构端点同风格）。 */
export const S2K_IMPORT_ENDPOINT = '/api/struct/import-s2k'

/** 原始 `.s2k` 字节上限：64 MB（样例 35 MB；base64 后约 86 MB）。 */
export const MAX_S2K_BYTES = 64 * 1024 * 1024

/** 解析期错误（文件根本不是 S2K / 空文件）→ HTTP 400。 */
export class S2kParseError extends Error {
  override readonly name = 'S2kParseError'
  readonly code: string
  readonly field: string

  constructor(code: string, message: string, field = 'file') {
    super(message)
    this.code = code
    this.field = field
  }
}

/** 映射期错误（单位不支持 / 空模型）→ HTTP 422。 */
export class S2kPlanError extends Error {
  override readonly name = 'S2kPlanError'
  readonly code: string
  readonly field: string

  constructor(code: string, message: string, field = 'file') {
    super(message)
    this.code = code
    this.field = field
  }
}

/* ───────────────────────────── 解析 ───────────────────────────── */

/** 一行 S2K 记录：键值对 + 起始物理行号（1 基，诊断用）。 */
export interface S2kRow {
  readonly values: Readonly<Record<string, string>>
  readonly line: number
}

/** 一张表：原始名 + 归一化键 + 行。 */
export interface S2kTable {
  readonly name: string
  readonly key: string
  readonly rows: readonly S2kRow[]
}

/** `CurrUnits` 解析结果（原始文本 + 结构化分量）。 */
export interface S2kUnits {
  readonly raw: string
  readonly force: string
  readonly length: string
  readonly temperature: string
}

/** 文件头信息（只用于报告，不参与映射）。 */
export interface S2kSourceInfo {
  readonly file?: string
  readonly program?: string
  readonly version?: string
}

/** `parseS2k` 的结果。 */
export interface S2kParsed {
  /** 归一化表名 → 表。 */
  readonly tables: ReadonlyMap<string, S2kTable>
  /** `PROGRAM CONTROL` 的 `CurrUnits`；缺失时 `undefined`（映射期显式报错）。 */
  readonly units: S2kUnits | undefined
  readonly source: S2kSourceInfo
  /** 物理行数（诊断用）。 */
  readonly lineCount: number
  /** 表名（原始大小写，按出现顺序）。 */
  readonly tableNames: readonly string[]
}

const TABLE_LINE = /^[ \t]*TABLE:[ \t]*"?(.*?)"?[ \t]*$/

/** 表名归一化：大写、压多余空格、去首尾。 */
export function normalizeTableKey(name: string): string {
  return name.trim().replace(/\s+/gu, ' ').toUpperCase()
}

/** 去掉行尾续行标记。
 *
 * 只在 `_` 是**独立的尾 token**、且不在引号内时才算续行：值本身可能以 `_`
 * 结尾（名字、Notes），把那种当成续行会把两行拼成一条无法解释的记录。
 */
function stripContinuation(line: string): { readonly text: string; readonly continued: boolean } {
  if (line.length === 0 || line[line.length - 1] !== '_') return { text: line, continued: false }
  // 引号状态：序列里最后一个字符是 `_`；若它落在引号内就不是续行。
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '"') inQuotes = !inQuotes
  }
  if (inQuotes) return { text: line, continued: false }
  const before = line.slice(0, -1)
  // 续行标记前必须是空白（或整行只有一个 `_`）；`Key=a_b` 是值的一部分。
  if (before.length > 0 && !/\s/u.test(before[before.length - 1] ?? '')) {
    return { text: line, continued: false }
  }
  return { text: before.trimEnd(), continued: true }
}

/**
 * 一行（已拼好续行）→ 键值对。
 *
 * 规则：
 *  - 键 = `=` 前的非空白串（SAP 的键不含空格）；
 *  - 值 = 引号内任意文本（含空格），或到下一个空白为止；
 *  - **重复键保留首个**：SAP 导出的同一行内不该重复；若出现（手改文件），
 *    取首个比"后者覆盖前者"更可预测，也不会让前一个值悄悄消失成空。
 *  - 没有 `=` 的 token 跳过（畸形行仍可尽量读出别的字段，不整行丢弃）。
 */
export function parseS2kRowText(text: string): Readonly<Record<string, string>> {
  const values: Record<string, string> = {}
  const length = text.length
  let index = 0
  // 逐字符用 charCodeAt 判空白而不是正则：35 MB 的文件里这个函数要跑上百万次，
  // 每次一个 `/\s/.test()` 会让解析从亚秒级掉到数秒级。
  const spaceAt = (position: number): boolean => {
    const code = text.charCodeAt(position)
    return code === 32 || code === 9 || code === 10 || code === 13
  }
  while (index < length) {
    while (index < length && spaceAt(index)) index += 1
    if (index >= length) break
    const keyStart = index
    while (index < length && text[index] !== '=' && !spaceAt(index)) index += 1
    if (index >= length) break
    if (text[index] !== '=') {
      while (index < length && !spaceAt(index)) index += 1
      continue
    }
    const key = text.slice(keyStart, index)
    index += 1
    let value = ''
    if (index < length && text[index] === '"') {
      index += 1
      const valueStart = index
      while (index < length && text[index] !== '"') index += 1
      value = text.slice(valueStart, index)
      if (index < length) index += 1
    } else {
      const valueStart = index
      while (index < length && !spaceAt(index)) index += 1
      value = text.slice(valueStart, index)
    }
    if (key !== '' && values[key] === undefined) values[key] = value
  }
  return values
}

/**
 * 解析整份 `.s2k` 文本。
 *
 * @throws {S2kParseError} 文本为空、或根本没有 `TABLE:` 段（不是 S2K）。
 */
export function parseS2k(text: string): S2kParsed {
  if (typeof text !== 'string') {
    throw new S2kParseError('s2k-parse-failed', '导入内容不是文本；请确认选择的是 .s2k 文件。')
  }
  if (text.trim() === '') {
    throw new S2kParseError('s2k-parse-failed', '文件是空的（0 个非空字符），没有任何 TABLE 段。')
  }
  const lines = text.split(/\r?\n/u)
  const tables = new Map<string, S2kTable>()
  const tableNames: string[] = []
  let current: { name: string; rows: S2kRow[]; key: string } | undefined
  let pending: { text: string; line: number } | undefined
  let header = ''

  const flush = (): void => {
    if (pending === undefined) return
    const row = pending
    pending = undefined
    if (current === undefined) return
    const values = parseS2kRowText(row.text)
    if (Object.keys(values).length === 0) return
    current.rows.push({ values, line: row.line })
  }

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? ''
    const match = TABLE_LINE.exec(raw)
    if (match !== null) {
      flush()
      const name = (match[1] ?? '').replace(/"$/u, '').trim()
      if (name === '') continue
      const key = normalizeTableKey(name)
      const existing = tables.get(key)
      if (existing !== undefined) {
        // 同名表重复出现（SAP 偶尔分段导出）：行合并到同一张表，不丢数据。
        // 断言说明：`S2kTable.rows` 对外是只读数组，但 `tables` 里存放的实例在
        // 解析期间就是同一个可变数组；除了这里也没有别的追加路径。
        current = { name: existing.name, rows: existing.rows as S2kRow[], key }
      } else {
        const table: { name: string; rows: S2kRow[]; key: string } = { name, rows: [], key }
        tables.set(key, table)
        tableNames.push(name)
        current = table
      }
      continue
    }
    const trimmed = raw.trim()
    if (trimmed === '') {
      flush()
      continue
    }
    if (current === undefined) {
      if (header === '') header = trimmed
      continue
    }
    if (pending !== undefined) {
      const part = stripContinuation(trimmed)
      pending.text = `${pending.text} ${part.text}`.trimEnd()
      if (!part.continued) flush()
      continue
    }
    const part = stripContinuation(trimmed)
    pending = { text: part.text, line: index + 1 }
    if (!part.continued) flush()
  }
  flush()

  if (tables.size === 0) {
    throw new S2kParseError(
      's2k-not-s2k',
      '文件里没有任何 `TABLE: "名称"` 段，无法按 SAP2000 .s2k 解析。' +
        '请确认选择的是 SAP2000 导出的 .s2k 文本文件（不是 .$2k 二进制、不是 ETABS .e2k）。',
    )
  }
  return {
    tables,
    units: readUnits(tables),
    source: readSource(tables, header),
    lineCount: lines.length,
    tableNames,
  }
}

/** `PROGRAM CONTROL` 的 `CurrUnits`（不做支持性判断：那是映射期的事）。 */
function readUnits(tables: ReadonlyMap<string, S2kTable>): S2kUnits | undefined {
  const table = tables.get('PROGRAM CONTROL')
  const row = table?.rows[0]
  if (row === undefined) return undefined
  const raw = field(row, 'CurrUnits')
  if (raw === undefined || raw.trim() === '') return undefined
  const parts = raw.split(',').map((part) => part.trim())
  return {
    raw: raw.trim(),
    force: parts[0] ?? '',
    length: parts[1] ?? '',
    temperature: parts.slice(2).join(', '),
  }
}

/** 文件头 + `PROGRAM CONTROL` 的程序名 / 版本。 */
function readSource(
  tables: ReadonlyMap<string, S2kTable>,
  header: string,
): S2kSourceInfo {
  const row = tables.get('PROGRAM CONTROL')?.rows[0]
  const fileMatch = /^File\s+(.*?)\s+was saved on\b/u.exec(header)
  const program = row === undefined ? undefined : field(row, 'ProgramName')
  const version = row === undefined ? undefined : field(row, 'Version')
  return {
    ...(fileMatch !== null && (fileMatch[1] ?? '') !== '' ? { file: fileMatch[1] } : {}),
    ...(program === undefined || program === '' ? {} : { program }),
    ...(version === undefined || version === '' ? {} : { version }),
  }
}

/**
 * 按名称取表（导出表名带后缀，例如 `MATERIAL PROPERTIES 01 - GENERAL`）。
 *
 * 先精确匹配归一化名；否则取所有"以它开头"的表里名称最短的那个（最接近）。
 */
export function s2kTableOf(parsed: S2kParsed, name: string): S2kTable | undefined {
  const key = normalizeTableKey(name)
  const exact = parsed.tables.get(key)
  if (exact !== undefined) return exact
  let best: S2kTable | undefined
  let bestKey = ''
  for (const [candidateKey, table] of parsed.tables) {
    // 只接受" `-` 后缀"的变体（`MATERIAL PROPERTIES 01 - GENERAL`）。不能用
    // 任意前缀：`AREA LOADS - UNIFORM TO FRAME` 也以 `AREA LOADS - UNIFORM `
    // 开头，把它当成 `AREA LOADS - UNIFORM` 会静默读错一张表。
    if (!candidateKey.startsWith(`${key} -`)) continue
    if (best === undefined || candidateKey.length < bestKey.length) {
      best = table
      bestKey = candidateKey
    }
  }
  return best
}

/**
 * 取字段：先原样，再忽略大小写。
 *
 * 样例里键名就是 SAP 的原样拼写（`Frame`、`FOverLA`）。忽略大小写只是容错，
 * 命中概率低，所以放在慢路径上——25k 行 × 多次取值的热路径仍是 O(1)。
 */
export function field(row: S2kRow, name: string): string | undefined {
  const direct = row.values[name]
  if (direct !== undefined) return direct
  const upper = name.toUpperCase()
  for (const key of Object.keys(row.values)) {
    if (key.toUpperCase() === upper) return row.values[key]
  }
  return undefined
}

/** 数值字段；缺失 / 非有限数返回 `undefined`（调用方决定警告还是跳过）。 */
export function numberField(row: S2kRow, name: string): number | undefined {
  const raw = field(row, name)
  if (raw === undefined || raw.trim() === '') return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

/** `Yes` / `No` 字段（大小写不敏感）；其它值按 `false`（并可由调用方报告）。 */
export function boolField(row: S2kRow, name: string): boolean {
  const raw = field(row, name)
  return raw !== undefined && raw.trim().toLowerCase() === 'yes'
}

/**
 * 取表并记录"用过"（报告里的 `tables.used`）。
 *
 * 返回 `undefined` = 文件里没有这张表；调用方降级并说明。
 */
function useTable(
  parsed: S2kParsed,
  used: Set<string>,
  name: string,
): S2kTable | undefined {
  const table = s2kTableOf(parsed, name)
  if (table !== undefined) used.add(table.name)
  return table
}

/* ───────────────────────────── 单位 ───────────────────────────── */

/** 支持的单位制换算因子（内部用；单位制由 `CurrUnits` 决定）。 */
export interface S2kUnitScale {
  readonly units: S2kUnits
  readonly lengthToM: number
  readonly forceToN: number
  readonly areaToM2: number
  readonly inertiaToM4: number
  readonly sectionModulusToM3: number
  readonly modulusToPa: number
  readonly momentToNm: number
  readonly lineLoadToNm: number
  readonly surfaceLoadToNm2: number
  /** `UnitMass`（质量/体积）→ kg/m³。 */
  readonly unitMassToKgM3: number
  /** `UnitWeight`（力/体积）→ N/m³。 */
  readonly unitWeightToNm3: number
}

/** 重力加速度（SAP 用 9.80665；由 `UnitWeight` 折算密度时用它）。 */
const GRAVITY = 9.80665

/**
 * `CurrUnits` → 换算因子。
 *
 * 支持 `N`/`kN` × `mm`/`m`（设计文档要求的最小集合）。温度单位不参与任何
 * 导入量（本期不导入温度荷载），只原样记录。
 *
 * @throws {S2kPlanError} 单位缺失 / 不支持时点名实际值。
 */
export function unitScaleOf(units: S2kUnits | undefined): S2kUnitScale {
  if (units === undefined) {
    throw new S2kPlanError(
      's2k-units-missing',
      '文件缺少 `PROGRAM CONTROL` 的 `CurrUnits`（单位制），无法把数值换算到 SI。' +
        '请在 SAP2000 里重新导出（导出时带上 Program Control 表）。',
      'units',
    )
  }
  const force = units.force.trim().toUpperCase()
  const length = units.length.trim().toUpperCase()
  const forceToN = force === 'N' ? 1 : force === 'KN' ? 1e3 : undefined
  const lengthToM = length === 'MM' ? 1e-3 : length === 'M' ? 1 : undefined
  if (forceToN === undefined || lengthToM === undefined) {
    throw new S2kPlanError(
      's2k-units-unsupported',
      `单位制 "CurrUnits=${units.raw}" 不受支持：本程序支持 N / kN 与 mm / m 的组合` +
        '（N, mm / N, m / kN, mm / kN, m；样例是 "N, mm, C"）。' +
        '请导出时把 SAP2000 的单位制改成其中一种后重新导出，不要手工改数字。',
      'units',
    )
  }
  const areaToM2 = lengthToM ** 2
  const inertiaToM4 = lengthToM ** 4
  return {
    units,
    lengthToM,
    forceToN,
    areaToM2,
    inertiaToM4,
    sectionModulusToM3: lengthToM ** 3,
    modulusToPa: forceToN / areaToM2,
    momentToNm: forceToN * lengthToM,
    lineLoadToNm: forceToN / lengthToM,
    surfaceLoadToNm2: forceToN / areaToM2,
    // 质量单位 = 力单位 /（长度单位 / s²）。N/mm 下是 1000 kg，kN/m 下是 1000 kg，
    // 即 `forceToN / lengthToM`；再除以体积单位长度³。
    unitMassToKgM3: forceToN / lengthToM / lengthToM ** 3,
    unitWeightToNm3: forceToN / lengthToM ** 3,
  }
}

/* ───────────────────────────── 报告 ───────────────────────────── */

/** 一条可操作警告（与文档 issue 同形，界面按 `code` 折叠）。 */
export interface S2kWarning {
  readonly code: string
  readonly message: string
  readonly field?: string
}

/** 一类被跳过的数据（计数 + 示例，界面折叠展示）。 */
export interface S2kSkipGroup {
  readonly code: string
  readonly count: number
  readonly reason: string
  readonly examples: readonly string[]
}

/** 导入规模（预览 / 应用共用同一份）。 */
export interface S2kImportCounts {
  /** `JOINT COORDINATES` 里可解析的行数（S2K 源文件 joint 数）。 */
  readonly joints: number
  /**
   * 吸附后写进 v8 文档的 joint 数（同一坐标的多条源行合并成一个 joint）。
   *
   * `documentJoints + mergedPoints === joints`（有非法行时除外，那类行既不算
   * 源 joint 也不算文档 joint，warning 单独报告）。
   */
  readonly documentJoints: number
  /**
   * 因 1 µm 坐标吸附而合并掉的源 joint 数（同一物理节点的多条源行）。
   *
   * SAP 模型里重复节点很常见；v7 只有一份 joints 表，所以导入必须显式合并并
   * 报告，而不是让两条同坐标 joint 各带一个身份（构件会看起来相连、实际断开）。
   */
  readonly mergedPoints: number
  readonly frames: number
  readonly areas: number
  /** 构件总数（框架 + 面 + Link；Link 也计入 `members`，没有单独的 counts.links）。 */
  readonly members: number
  readonly materials: number
  readonly frameSections: number
  readonly surfaceSections: number
  readonly supports: number
  readonly patterns: number
  /** 荷载条目总数（节点力 + 线荷载 + 面荷载）。 */
  readonly loads: number
  readonly groups: number
}

/** 包围盒（米）。 */
export interface S2kBbox {
  readonly min: Point3
  readonly max: Point3
}

export interface S2kImportReport {
  readonly source: S2kSourceInfo
  /** 本次实际使用的单位制原文。 */
  readonly units: string
  readonly counts: S2kImportCounts
  readonly bbox?: S2kBbox
  readonly tables: {
    readonly total: number
    readonly used: readonly string[]
    readonly missing: readonly string[]
  }
  readonly warnings: readonly S2kWarning[]
  readonly skipped: readonly S2kSkipGroup[]
  readonly notes: readonly string[]
}

/** 计划（候选 v8 文档 + 报告）。 */
export interface S2kImportPlan {
  readonly document: ProjectDocumentV8
  readonly report: S2kImportReport
}

/** 计划选项。 */
export interface S2kPlanOptions {
  /** 新文档名；缺省取文件名（去扩展名）。 */
  readonly name?: string
  /** 特化插件 id 列表；缺省空（替换语义下不沿用旧文档的插件集合）。 */
  readonly specializations?: readonly string[]
  /** 规范 id 列表；缺省空。 */
  readonly codes?: readonly string[]
}

/* ─────────────────────── 报告收集器（内部） ─────────────────────── */

const MAX_EXAMPLES = 5

class Collector {
  readonly warnings: S2kWarning[] = []
  readonly #skipped = new Map<string, { count: number; reason: string; examples: string[] }>()

  warn(code: string, message: string, field?: string): void {
    this.warnings.push(field === undefined ? { code, message } : { code, message, field })
  }

  skip(code: string, reason: string, example?: string): void {
    const existing = this.#skipped.get(code)
    if (existing === undefined) {
      this.#skipped.set(code, {
        count: 1,
        reason,
        examples: example === undefined ? [] : [example],
      })
      return
    }
    existing.count += 1
    if (example !== undefined && existing.examples.length < MAX_EXAMPLES) {
      existing.examples.push(example)
    }
  }

  /** 已经按大类统计过的跳过（例如整张表不导入）：不逐条累加。 */
  skipMany(code: string, count: number, reason: string, examples: readonly string[]): void {
    if (count <= 0) return
    this.#skipped.set(code, {
      count,
      reason,
      examples: examples.slice(0, MAX_EXAMPLES),
    })
  }

  skipped(): readonly S2kSkipGroup[] {
    return [...this.#skipped.entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([code, group]) => ({
        code,
        count: group.count,
        reason: group.reason,
        examples: group.examples,
      }))
  }
}

/* ─────────────────────── 名称 / 数值小工具（内部） ─────────────────────── */

/** 标签（S2K 的 Frame / Area / Joint 名）原样去首尾空白。 */
function labelOf(row: S2kRow, name: string): string | undefined {
  const raw = field(row, name)
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  return trimmed === '' ? undefined : trimmed
}

/** 正有限数。 */
function positive(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0
}

/** 有限数（可为零 / 负）。 */
function finite(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value)
}

/** 保证角点顺序不退化：相邻两点重合的角点会生成退化单元。 */
function degenerateCorners(corners: readonly Point3[]): boolean {
  for (let index = 0; index < corners.length; index += 1) {
    const current = corners[index]
    const next = corners[(index + 1) % corners.length]
    if (current === undefined || next === undefined) return true
    if (Math.hypot(current[0] - next[0], current[1] - next[1], current[2] - next[2]) <= NODE_SNAP_TOLERANCE) {
      return true
    }
  }
  return false
}

/** 取 `Joint1`…`Joint4` 这些按索引的键（S2K 的键名固定，不按行序猜）。 */
function jointKeyAt(index: number): string {
  return `Joint${index + 1}`
}

/**
 * `LINK PROPERTY ASSIGNMENTS` 的 `LinkJoints` 口径。
 *
 * 真实 SAP 样例写 `TwoJoint`；1-joint Link 在不同版本里可能写 `OneJoint` 或
 * `SingleJoint`（两者都按 1-joint 处理）。**未知值返回 `unknown`**，调用方
 * 必须显式跳过/告警，不能默认当 TwoJoint。
 */
type S2kLinkJointKind = 'one' | 'two' | 'unknown'

function s2kLinkJointKindOf(value: string | undefined): S2kLinkJointKind | undefined {
  if (value === undefined) return undefined
  const token = value.trim().toLowerCase().replace(/[\s_-]+/gu, '')
  if (token === '') return undefined
  if (token === 'onejoint' || token === 'singlejoint') return 'one'
  if (token === 'twojoint') return 'two'
  return 'unknown'
}

/* ───────────────────────── 材料定义（内部） ───────────────────────── */

const MATERIAL_KIND_OF: Readonly<Record<string, StructMaterialKind>> = {
  steel: 'steel',
  concrete: 'concrete',
  // SAP 的 Rebar / Tendon 在 v8 有独立的 `rebar`（只影响验算语义；E / ν / ρ 一样）。
  rebar: 'rebar',
  tendon: 'rebar',
  aluminum: 'aluminum',
  coldformed: 'steel',
  // `other` 类型（SAP 的 `Other`）在 v8 有 `other`。
  other: 'other',
}

/**
 * GB 50010-2010 混凝土弹性模量（N/mm²）。
 *
 * 只用于"截面引用了材料表里没有定义的材料"时生成**有警告的占位材料**；
 * 已定义的材料永远不使用这张表。样例的 `C30B` 缺少 MATERIAL PROPERTIES 01
 * 行，但被 19 个截面和变截面端点引用；不建占位就只能让这些构件缺截面。
 */
const CONCRETE_GRADE_MODULUS_N_PER_MM2: Readonly<Record<number, number>> = {
  15: 22000,
  20: 25500,
  25: 28000,
  30: 30000,
  35: 31500,
  40: 32500,
  45: 33500,
  50: 34500,
  55: 35500,
  60: 36000,
  65: 36500,
  70: 37000,
  75: 37500,
  80: 38000,
}

interface MissingMaterialHint {
  readonly shapes: Set<string>
}

/** 从名称/引用它的截面形状推断缺失材料的种类；只用于占位，结果必须报警告。 */
function missingMaterialKindOf(
  name: string,
  hint: MissingMaterialHint | undefined,
): StructMaterialKind {
  const upper = name.toUpperCase()
  if (/^C\d+/u.test(upper) || upper.includes('CONC')) return 'concrete'
  if (/^Q\d+/u.test(upper) || /^S\d+/u.test(upper) || upper.includes('STEEL')) return 'steel'
  if (/^(HRB|HPB|HRBF|RRB|T\d)/u.test(upper)) return 'rebar'
  const shapes = hint?.shapes ?? new Set<string>()
  if (shapes.has('I/Wide Flange') || shapes.has('Pipe')) return 'steel'
  if (shapes.has('Rectangular') || shapes.has('Circle')) return 'concrete'
  return 'steel'
}

/** 缺失材料的占位弹性模量（N/mm²）和默认 ν；用于 warning + 占位。 */
function missingMaterialDefaultsOf(
  name: string,
  kind: StructMaterialKind,
): { readonly modulusNPerMm2: number; readonly nu: number; readonly alpha: number; readonly grade?: string } {
  if (kind === 'concrete') {
    const match = /^C(\d+)/iu.exec(name.trim())
    const gradeNumber = match === null ? undefined : Number(match[1])
    const modulus =
      gradeNumber === undefined
        ? 30000
        : (CONCRETE_GRADE_MODULUS_N_PER_MM2[gradeNumber] ?? 30000)
    return {
      modulusNPerMm2: modulus,
      nu: 0.2,
      alpha: 1e-5,
      ...(gradeNumber === undefined ? {} : { grade: `C${gradeNumber}` }),
    }
  }
  if (kind === 'rebar') {
    const match = /^(HRB|HPB|HRBF|RRB|T)(\d+)/iu.exec(name.trim())
    return {
      modulusNPerMm2: 200000,
      nu: 0.3,
      alpha: 1.2e-5,
      ...(match === null ? {} : { grade: `${(match[1] ?? '').toUpperCase()}${match[2] ?? ''}` }),
    }
  }
  const match = /^([QS])(\d+)/iu.exec(name.trim())
  return {
    modulusNPerMm2: 206000,
    nu: 0.3,
    alpha: 1.2e-5,
    ...(match === null ? {} : { grade: `${(match[1] ?? '').toUpperCase()}${match[2] ?? ''}` }),
  }
}

interface MaterialBuild {
  readonly definitions: StructMaterial[]
  /** SAP 材料名 → v8 材料 id（`mat-N`）。 */
  readonly byName: Map<string, string>
}

function buildMaterials(
  parsed: S2kParsed,
  scale: S2kUnitScale,
  used: Set<string>,
  collector: Collector,
): MaterialBuild {
  const definitions: StructMaterial[] = []
  const byName = new Map<string, string>()
  const general = useTable(parsed, used, 'MATERIAL PROPERTIES 01')
  const basic = useTable(parsed, used, 'MATERIAL PROPERTIES 02')
  if (general === undefined) {
    if (basic !== undefined && basic.rows.length > 0) {
      collector.warn(
        's2k-table-missing',
        '文件有材料力学属性表（MATERIAL PROPERTIES 02），但没有 MATERIAL PROPERTIES 01（材料名 / 类型），' +
          '无法判断材料种类与名称；已跳过全部材料定义（构件将没有 materialId）。',
        'tables',
      )
    }
    return { definitions, byName }
  }

  const basicByName = new Map<string, S2kRow>()
  for (const row of basic?.rows ?? []) {
    const name = labelOf(row, 'Material')
    if (name !== undefined && !basicByName.has(name)) basicByName.set(name, row)
  }

  const unknownTypes = new Set<string>()
  let skippedNoModulus = 0
  const masslessNames: string[] = []
  let implausibleDensity = 0
  for (const row of general.rows) {
    const name = labelOf(row, 'Material')
    if (name === undefined || byName.has(name)) continue
    const typeRaw = (labelOf(row, 'Type') ?? '').trim().toLowerCase()
    const kind = MATERIAL_KIND_OF[typeRaw]
    if (kind === undefined) unknownTypes.add(labelOf(row, 'Type') ?? '<空>')
    const mechanics = basicByName.get(name)
    const modulus = mechanics === undefined ? undefined : numberField(mechanics, 'E1')
    if (!positive(modulus)) {
      skippedNoModulus += 1
      continue
    }
    const E = modulus * scale.modulusToPa
    if (!positive(E)) {
      skippedNoModulus += 1
      continue
    }
    const nuRaw = mechanics === undefined ? undefined : numberField(mechanics, 'U12')
    const alphaRaw = mechanics === undefined ? undefined : numberField(mechanics, 'A1')
    const unitMass = mechanics === undefined ? undefined : numberField(mechanics, 'UnitMass')
    const unitWeight = mechanics === undefined ? undefined : numberField(mechanics, 'UnitWeight')
    const density = densityOf(unitMass, unitWeight, scale)
    if (density > 0 && (density < 100 || density > 30000)) implausibleDensity += 1

    // 0 = 显式无质量：SAP 里 UnitMass / UnitWeight 为 0（或缺失）时按原值
    // 保留，不替用户猜一个密度。v8 已接受 density=0；这里只 warning。
    if (density === 0) masslessNames.push(name)
    const definition: StructMaterial = materialOf({
      id: `mat-${String(definitions.length + 1)}`,
      name,
      kind: kind ?? 'steel',
      E,
      ...(finite(nuRaw) && nuRaw > 0 && nuRaw < 0.5 ? { nu: nuRaw } : {}),
      density,
      ...(finite(alphaRaw) && alphaRaw > 0 ? { alphaT: alphaRaw } : {}),
    })
    definitions.push(definition)
    byName.set(name, definition.id)
  }

  if (unknownTypes.size > 0) {
    collector.warn(
      'material-kind-unknown',
      `材料类型 ${[...unknownTypes].join('、')} 不在已知集合（Steel / Concrete / Rebar / Tendon / Aluminum / ColdFormed）里；` +
        '已按 steel 导入（材料刚度只由 E / ν / 密度决定，kind 只影响验算语义）。',
      'materials',
    )
  }
  if (skippedNoModulus > 0) {
    collector.warn(
      'material-modulus-missing',
      `${skippedNoModulus} 个材料缺少有效的 E1（弹性模量），已跳过；引用它们的构件将没有截面（求解会要求补材料）。`,
      'materials',
    )
  }
  if (masslessNames.length > 0) {
    collector.warn(
      'material-massless',
      `${masslessNames.length} 个材料在 SAP 表里没有正的 UnitMass / UnitWeight（${masslessNames.join('、')}）；` +
        '已按 density=0（无质量 / 不自重）原样导入，不替用户猜密度。' +
        '模态、自振或依赖质量的验算前请补真实密度；本模型的自重和模态质量会按 0 处理。',
      'materials',
    )
  }
  if (implausibleDensity > 0) {
    collector.warn(
      'material-density-implausible',
      `${implausibleDensity} 个材料按 UnitMass / UnitWeight 换算出的密度不在 100–30000 kg/m³ 内（例如 SAP 里同一材料混用了两套单位）。` +
        '已按换算值原样导入以示忠实；若该模型启用自重（selfWeightMultiplier ≠ 0），请逐条核对材料密度。',
      'materials',
    )
  }

  // ── 被截面引用、但 MATERIAL PROPERTIES 01 里没有定义的材料 ─────────────
  // 不能静默回退到"第一条材料"（那会把 C30 混凝土算成 HRB400 钢筋），也不能
  // 让引用它的截面整体消失（框架会变成缺截面）。建一个带警告的占位材料：
  // 密度固定 0，E/ν 按牌号标准值或截面形状推断。用户必须知道哪些数是补的。
  const referenceHints = new Map<string, MissingMaterialHint>()
  const noteMaterialReference = (name: string | undefined, shape: string): void => {
    if (name === undefined) return
    const current = referenceHints.get(name)
    if (current === undefined) {
      referenceHints.set(name, { shapes: new Set([shape]) })
    } else {
      current.shapes.add(shape)
    }
  }
  const frameSectionTable = useTable(parsed, used, 'FRAME SECTION PROPERTIES 01')
  for (const row of frameSectionTable?.rows ?? []) {
    noteMaterialReference(labelOf(row, 'Material'), (labelOf(row, 'Shape') ?? '').trim() || '?')
  }
  const areaSectionTable = useTable(parsed, used, 'AREA SECTION PROPERTIES')
  for (const row of areaSectionTable?.rows ?? []) {
    noteMaterialReference(labelOf(row, 'Material'), 'area')
  }
  const sdGeneralTable = useTable(parsed, used, 'SECTION DESIGNER PROPERTIES 01')
  for (const row of sdGeneralTable?.rows ?? []) {
    noteMaterialReference(labelOf(row, 'BaseMat'), 'SD Section')
  }
  // Section Designer 的形状各自带 ShapeMat。只扫描当前真正参与几何换算的
  // I/Wide Flange 与 Solid Rectangle；不支持形状表里的材料（例如洞口填充用的
  // Opening）不建材料，否则会多出一个无截面引用的占位材料。
  for (const [key, table] of parsed.tables) {
    if (!key.startsWith('SECTION DESIGNER PROPERTIES') || !key.includes(' - SHAPE ')) continue
    if (!key.endsWith('SHAPE I/WIDE FLANGE') && !key.endsWith('SHAPE SOLID RECTANGLE')) continue
    for (const row of table.rows) {
      noteMaterialReference(labelOf(row, 'ShapeMat'), 'SD shape')
    }
  }

  const missingMaterialNames = [...referenceHints.keys()]
    .filter((name) => !byName.has(name))
    .sort()
  const placeholderDescriptions: string[] = []
  for (const name of missingMaterialNames) {
    const hint = referenceHints.get(name)
    const kind = missingMaterialKindOf(name, hint)
    const defaults = missingMaterialDefaultsOf(name, kind)
    const definition: StructMaterial = materialOf({
      id: `mat-${String(definitions.length + 1)}`,
      name,
      kind,
      ...(defaults.grade === undefined ? {} : { grade: defaults.grade }),
      E: defaults.modulusNPerMm2 * 1_000_000,
      nu: defaults.nu,
      density: 0,
      alphaT: defaults.alpha,
    })
    definitions.push(definition)
    byName.set(name, definition.id)
    placeholderDescriptions.push(
      `${name}（${kind}，E=${defaults.modulusNPerMm2} MPa，ν=${defaults.nu}，密度=0）`,
    )
  }
  if (placeholderDescriptions.length > 0) {
    collector.warn(
      'material-placeholder-created',
      `${placeholderDescriptions.length} 个被截面引用的材料在 MATERIAL PROPERTIES 01 中没有定义：` +
        `${placeholderDescriptions.join('；')}。` +
        '已按牌号标准值 / 引用形状推断建立**占位材料**并继续导入；这是补出来的数据，' +
        '不是 SAP 文件里的真实值，请核对并在 SAP 或本程序里补真实 E / ν / 密度。',
      'materials',
    )
  }
  return { definitions, byName }
}

/**
 * 密度：优先 `UnitMass`（质量/体积），缺失时用 `UnitWeight / g`。
 *
 * 两个字段在 SAP 里都可能被用户改坏（样例的 STEEL：UnitMass=0、UnitWeight=76.8，
 * 显然是把 kN/m³ 填进了 N/mm³）。这里只做**换算**，合理性交给调用方警告。
 */
function densityOf(
  unitMass: number | undefined,
  unitWeight: number | undefined,
  scale: S2kUnitScale,
): number {
  if (positive(unitMass)) {
    const density = unitMass * scale.unitMassToKgM3
    if (Number.isFinite(density) && density > 0) return density
  }
  if (positive(unitWeight)) {
    const density = (unitWeight * scale.unitWeightToNm3) / GRAVITY
    if (Number.isFinite(density) && density > 0) return density
  }
  // SAP 的 0（或字段缺失）就是"没有质量"；不在这里编默认密度。
  return 0
}

/* ───────────────────────── 截面定义（内部） ───────────────────────── */

interface FrameSectionInfo {
  readonly id: string
  readonly name: string
  /** 截面自带的材料名（SAP 的 `Material` 字段）；缺省 = 未指定。 */
  readonly materialName?: string
}

interface TaperInfo {
  readonly startSectionId: string
  readonly endSectionId: string
  readonly materialName?: string
}

interface SurfaceSectionInfo {
  readonly id: string
  readonly name: string
  readonly materialName?: string
}

/** SAP Shape → 本仓库 part 形状（列语义见 `shapeParams`）。 */
const BIO_SHAPE_OF_SAP: Readonly<Record<string, string>> = {
  Pipe: 'ring',
  'Box/Tube': 'box',
  Rectangular: 'rect',
  Circle: 'circle',
  'I/Wide Flange': 'h',
}

/** SAP 有原生列语义、本期会读回来的框架截面形状。 */
const SAP_FRAME_SHAPES: ReadonlySet<string> = new Set([
  'Pipe',
  'Box/Tube',
  'Rectangular',
  'Circle',
  'I/Wide Flange',
])

/** 形状公式注册表：Section Designer 的标准形状用同一份 A/Iv/Iw/J 公式。 */
const SECTION_DESIGNER_SHAPE_REGISTRY = createBuiltinSectionShapeRegistry()

interface SectionBuild {
  readonly frameSections: FrameSection[]
  readonly surfaceSections: SurfaceSection[]
  readonly frameByName: Map<string, FrameSectionInfo>
  readonly taperByName: Map<string, TaperInfo>
  readonly surfaceByName: Map<string, SurfaceSectionInfo>
}

/** 由表里的 `Area/TorsConst/I33/I22` 组装显式截面特性（mm→SI）。 */
function propertiesFromRow(
  row: S2kRow,
  scale: S2kUnitScale,
  options: { readonly shear: boolean },
): SectionProperties | undefined {
  const area = numberField(row, 'Area')
  const torsion = numberField(row, 'TorsConst')
  const i33 = numberField(row, 'I33')
  const i22 = numberField(row, 'I22')
  if (!positive(area) || !positive(torsion) || !positive(i33) || !positive(i22)) return undefined
  const as2 = options.shear ? numberField(row, 'AS2') : undefined
  const as3 = options.shear ? numberField(row, 'AS3') : undefined
  const s33 = numberField(row, 'S33')
  const s22 = numberField(row, 'S22')
  const z33 = numberField(row, 'Z33')
  const z22 = numberField(row, 'Z22')
  return {
    A: area * scale.areaToM2,
    J: torsion * scale.inertiaToM4,
    Iv: i22 * scale.inertiaToM4,
    Iw: i33 * scale.inertiaToM4,
    ...(positive(as2) ? { Asv: as2 * scale.areaToM2 } : {}),
    ...(positive(as3) ? { Asw: as3 * scale.areaToM2 } : {}),
    ...(positive(s22) ? { Wv: s22 * scale.sectionModulusToM3 } : {}),
    ...(positive(s33) ? { Ww: s33 * scale.sectionModulusToM3 } : {}),
    ...(positive(z22) ? { WplV: z22 * scale.sectionModulusToM3 } : {}),
    ...(positive(z33) ? { WplW: z33 * scale.sectionModulusToM3 } : {}),
  }
}

/** 显式特性截面（General / 等效 SD）：单 part，part 直接携带 A/Iv/Iw/J。 */
function generalFrameSection(options: {
  readonly id: string
  readonly name: string
  readonly materialId: string
  readonly role: SectionRole
  readonly properties: SectionProperties
}): FrameSection {
  return {
    id: options.id,
    name: options.name,
    family: 'frame',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: options.role,
        materialId: options.materialId,
        shape: 'general',
        ...options.properties,
      },
    ],
  }
}

/** 截面几何参数（米）。形状注册表只认它自己的键，所以这里逐形状显式给。 */
function shapeParams(
  shape: string,
  row: S2kRow,
  scale: S2kUnitScale,
  collector: Collector,
): Readonly<Record<string, number>> | undefined {
  if (shape === 'Pipe') {
    const d = numberField(row, 't3')
    const t = numberField(row, 'tw')
    if (!positive(d) || !positive(t)) return undefined
    if (2 * t >= d) {
      // 壁厚 ≥ 半径根本构不成圆管：`ring` 的形状公式会抛错，派生随即失败。
      // 在导入期就跳过并说明，不要写出一份"能打开、算不了"的文档。
      collector.warn(
        'frame-section-invalid-geometry',
        `圆管截面「${labelOf(row, 'SectionName') ?? '?'}」的外径 ${d} 与壁厚 ${t}（同单位）不成立（内径 = d − 2t ≤ 0）；已跳过该截面。`,
        'sections',
      )
      return undefined
    }
    return { d: d * scale.lengthToM, t: t * scale.lengthToM }
  }
  if (shape === 'Box/Tube') {
    const h = numberField(row, 't3')
    const b = numberField(row, 't2')
    const tw = numberField(row, 'tw')
    const tf = numberField(row, 'tf')
    if (!positive(h) || !positive(b) || !positive(tw)) return undefined
    if (2 * tw >= Math.min(b, h)) {
      collector.warn(
        'frame-section-invalid-geometry',
        `箱形截面「${labelOf(row, 'SectionName') ?? '?'}」的壁厚 ${tw} 不小于 b / h 的一半；内净尺寸 ≤ 0，已跳过该截面。`,
        'sections',
      )
      return undefined
    }
    if (positive(tf) && Math.abs(tf - tw) > 1e-9) {
      // 本仓库的 box 形状只有一个厚度；刚度以表里的特性为准（properties 权威），
      // 形状参数只用于显示与截面高度。取腹板厚并说明，绝不静默当成等厚。
      collector.warn(
        'frame-section-box-thickness-mismatch',
        `箱形截面「${labelOf(row, 'SectionName') ?? '?'}」的翼缘厚 tf=${tf} 与腹板厚 tw=${tw} 不等；` +
          '刚度按表里的 A/J/I33/I22 导入（权威），形状参数按腹板厚显示。需要精确几何显示请另建组合截面。',
        'sections',
      )
    }
    return {
      b: b * scale.lengthToM,
      h: h * scale.lengthToM,
      t: tw * scale.lengthToM,
    }
  }
  if (shape === 'Rectangular') {
    // SAP：t3 = 截面高 h、t2 = 宽 b（与 Pipe 的 t3=外径同一"最大尺寸在第 3 轴"口径）。
    const h = numberField(row, 't3')
    const b = numberField(row, 't2')
    if (!positive(h) || !positive(b)) return undefined
    return { b: b * scale.lengthToM, h: h * scale.lengthToM }
  }
  if (shape === 'Circle') {
    const d = numberField(row, 't3')
    if (!positive(d)) return undefined
    return { d: d * scale.lengthToM }
  }
  if (shape === 'I/Wide Flange') {
    const h = numberField(row, 't3')
    const b = numberField(row, 't2')
    const tw = numberField(row, 'tw')
    const tf = numberField(row, 'tf')
    if (!positive(h) || !positive(b) || !positive(tw) || !positive(tf)) return undefined
    const topBottomWidthRaw = field(row, 't2b')
    const bottomThicknessRaw = field(row, 'tfb')
    const topBottomWidthPresent =
      topBottomWidthRaw !== undefined && topBottomWidthRaw.trim() !== ''
    const bottomThicknessPresent =
      bottomThicknessRaw !== undefined && bottomThicknessRaw.trim() !== ''
    const bottomWidth = numberField(row, 't2b')
    const bottomThickness = numberField(row, 'tfb')
    let lowerWidth: number
    let lowerThickness: number
    if (!topBottomWidthPresent && !bottomThicknessPresent) {
      // 旧文件（或只导出上翼缘的列）没有 t2b/tfb：按等翼缘兼容，显式告知。
      lowerWidth = b
      lowerThickness = tf
      collector.warn(
        'frame-section-i-bottom-flange-default',
        `工字形截面「${labelOf(row, 'SectionName') ?? '?'}」缺少下翼缘列 t2b / tfb；已按等翼缘（下翼缘 = 上翼缘）导入。` +
          '若原截面上下翼缘不等，请从 SAP 重新导出带 t2b / tfb 的完整表。',
        'sections',
      )
    } else if (
      !topBottomWidthPresent ||
      !bottomThicknessPresent ||
      !positive(bottomWidth) ||
      !positive(bottomThickness)
    ) {
      // 只缺一列 / 数值非法：不猜另一个，按畸形行告警并跳过。
      collector.warn(
        'frame-section-i-bottom-flange-incomplete',
        `工字形截面「${labelOf(row, 'SectionName') ?? '?'}」的下翼缘列不完整或非法` +
          `（t2b=${topBottomWidthRaw ?? '缺失'}，tfb=${bottomThicknessRaw ?? '缺失'}）；` +
          '无法确定真实下翼缘尺寸，已跳过该截面（不会猜一个下翼缘）。',
        'sections',
      )
      return undefined
    } else {
      lowerWidth = bottomWidth
      lowerThickness = bottomThickness
    }
    if (h - tf - lowerThickness <= 0) {
      collector.warn(
        'frame-section-invalid-geometry',
        `工字形截面「${labelOf(row, 'SectionName') ?? '?'}」的腹板净高 h − tf − tfb = ` +
          `${h - tf - lowerThickness}（同单位）≤ 0；上下翼缘厚之和超过截面高，已跳过该截面。`,
        'sections',
      )
      return undefined
    }
    if (b < tw || lowerWidth < tw) {
      collector.warn(
        'frame-section-invalid-geometry',
        `工字形截面「${labelOf(row, 'SectionName') ?? '?'}」的翼缘宽小于腹板厚` +
          `（t2=${b} / t2b=${lowerWidth} / tw=${tw}）；已跳过该截面。`,
        'sections',
      )
      return undefined
    }
    return {
      h: h * scale.lengthToM,
      b: b * scale.lengthToM,
      tw: tw * scale.lengthToM,
      tf: tf * scale.lengthToM,
      bb: lowerWidth * scale.lengthToM,
      tb: lowerThickness * scale.lengthToM,
    }
  }
  return undefined
}

interface SectionDesignerEquivalentInfo {
  readonly properties: SectionProperties
  readonly materialId: string
  readonly materialName?: string
  readonly role: SectionRole
  /**
   * 单个 I 形状、无旋转 / 偏移、材料可确定时的**真实几何**（v10 不等翼缘 I）。
   * 有它时 buildSections 优先建真实 I part，而不是等效 General。
   */
  readonly iPart?: {
    readonly height: number
    readonly flangeWidth: number
    readonly flangeThickness: number
    readonly webThickness: number
    readonly bottomFlangeWidth: number
    readonly bottomFlangeThickness: number
    readonly materialId: string
  }
}

/**
 * SAP2000 Section Designer 组合 → 等效 General 截面。
 *
 * s2k 的 FRAME SECTION PROPERTIES 01 对 `SD Section` 通常只给名字，真正的
 * 面积/惯性矩要由 SECTION DESIGNER PROPERTIES 的形状表重算。这里按以下口径
 * 先做成一个**单材料等效 General**：
 *
 *  - 每个形状用本仓库同一份形状公式算 A/Iv/Iw/J/As；
 *  - 各材料按 E/E_base 折算（与 v8 组合截面的换算截面法同式）；
 *  - 形状 XCenter/YCenter 用平行轴合并，旋转 0°/90° 交换强/弱轴；
 *  - 输出以 BaseMat 为基准的等效 A/J，作为 `shape:'general'` part。
 *
 * 这是用户允许的"先按截面参数等效为 General"：不保留多材料组成、不扣除
 * 形状重叠、不做规范承载力验算。warning 必须保留，不能让它看起来像完整的
 * Section Designer 复现。
 */
function buildSectionDesignerEquivalents(
  parsed: S2kParsed,
  scale: S2kUnitScale,
  used: Set<string>,
  materialByName: ReadonlyMap<string, string>,
  materials: readonly StructMaterial[],
  collector: Collector,
): Map<string, SectionDesignerEquivalentInfo> {
  const equivalents = new Map<string, SectionDesignerEquivalentInfo>()
  const general = useTable(parsed, used, 'SECTION DESIGNER PROPERTIES 01')
  if (general === undefined) return equivalents

  const materialById = new Map(materials.map((material) => [material.id, material] as const))
  const shapeRowsBySection = new Map<
    string,
    { readonly kind: 'I' | 'rect'; readonly row: S2kRow }[]
  >()
  const unsupportedShapeTables = new Set<string>()
  for (const [key, table] of parsed.tables) {
    if (!key.startsWith('SECTION DESIGNER PROPERTIES') || !key.includes(' - SHAPE ')) continue
    const kind: 'I' | 'rect' | undefined = key.endsWith('SHAPE I/WIDE FLANGE')
      ? 'I'
      : key.endsWith('SHAPE SOLID RECTANGLE')
        ? 'rect'
        : undefined
    if (kind === undefined) {
      if (table.rows.length > 0) unsupportedShapeTables.add(table.name)
      continue
    }
    used.add(table.name)
    for (const row of table.rows) {
      const sectionName = labelOf(row, 'SectionName')
      if (sectionName === undefined) continue
      const entry = { kind, row }
      const existing = shapeRowsBySection.get(sectionName)
      if (existing === undefined) shapeRowsBySection.set(sectionName, [entry])
      else existing.push(entry)
    }
  }

  /** 形状的几何（SI）加上它相对自身形心的旋转/位置。返回 undefined = 尺寸非法。 */
  const contributionOf = (
    kind: 'I' | 'rect',
    row: S2kRow,
  ):
    | {
        readonly A: number
        readonly Iv: number
        readonly Iw: number
        readonly J: number
        readonly Asv: number
        readonly Asw: number
        readonly yCenter: number
        readonly zCenter: number
        readonly extentY: number
        readonly extentZ: number
      }
    | undefined => {
    const toM = scale.lengthToM
    let width: number
    let height: number
    let computed: ComputedSection
    if (kind === 'rect') {
      const rawHeight = numberField(row, 'Height')
      const rawWidth = numberField(row, 'Width')
      if (!positive(rawHeight) || !positive(rawWidth)) return undefined
      width = rawWidth * toM
      height = rawHeight * toM
      const spec = SECTION_DESIGNER_SHAPE_REGISTRY.get('rect')
      if (spec === undefined) return undefined
      computed = spec.compute({ b: width, h: height })
    } else {
      const rawHeight = numberField(row, 'Height')
      const topWidth = numberField(row, 'TopWidth')
      const botWidth = numberField(row, 'BotWidth')
      const topThick = numberField(row, 'TopThick')
      const botThick = numberField(row, 'BotThick')
      const webThick = numberField(row, 'WebThick')
      if (
        !positive(rawHeight) ||
        !positive(topWidth) ||
        !positive(botWidth) ||
        !positive(topThick) ||
        !positive(botThick) ||
        !positive(webThick)
      ) {
        return undefined
      }
      width = Math.max(topWidth, botWidth) * toM
      height = rawHeight * toM
      const spec = SECTION_DESIGNER_SHAPE_REGISTRY.get('h')
      if (spec === undefined) return undefined
      computed = spec.compute({
        h: rawHeight * toM,
        b: topWidth * toM,
        bb: botWidth * toM,
        tf: topThick * toM,
        tb: botThick * toM,
        tw: webThick * toM,
      })
    }
    const rotation = numberField(row, 'Rotation') ?? 0
    const angle = (rotation * Math.PI) / 180
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    // 0°/90° 时精确交换；非正交角会丢掉惯性积 Iuv，只能按主轴近似并 warning。
    const Iv = computed.Iv * cos ** 2 + computed.Iw * sin ** 2
    const Iw = computed.Iv * sin ** 2 + computed.Iw * cos ** 2
    const rawAsv = computed.Asv ?? (5 / 6) * computed.A
    const rawAsw = computed.Asw ?? (5 / 6) * computed.A
    return {
      A: computed.A,
      Iv,
      Iw,
      J: computed.J,
      Asv: rawAsv * cos ** 2 + rawAsw * sin ** 2,
      Asw: rawAsv * sin ** 2 + rawAsw * cos ** 2,
      yCenter: (numberField(row, 'XCenter') ?? 0) * toM,
      zCenter: (numberField(row, 'YCenter') ?? 0) * toM,
      extentY: Math.abs(width * cos) + Math.abs(height * sin),
      extentZ: Math.abs(width * sin) + Math.abs(height * cos),
    }
  }

  const skippedSections: string[] = []
  let nonOrthogonalRotations = 0
  let approximatedShapes = 0
  const iSectionsPreserved: string[] = []
  const iSectionsNotPreserved: string[] = []
  for (const row of general.rows) {
    const name = labelOf(row, 'SectionName')
    if (name === undefined || equivalents.has(name)) continue
    const shapes = shapeRowsBySection.get(name) ?? []
    if (shapes.length === 0) {
      skippedSections.push(name)
      continue
    }

    const firstShapeMaterial = shapes
      .map((shape) => labelOf(shape.row, 'ShapeMat'))
      .find((candidate) => candidate !== undefined && materialByName.has(candidate))
    const baseName = labelOf(row, 'BaseMat') ?? firstShapeMaterial
    const baseId = baseName === undefined ? undefined : materialByName.get(baseName)
    const baseMaterial = baseId === undefined ? undefined : materialById.get(baseId)
    const baseE = baseMaterial?.elastic.E
    if (baseMaterial === undefined || baseId === undefined || !positive(baseE)) {
      skippedSections.push(name)
      continue
    }

    let sumA = 0
    let sumAw = 0
    let sumAv = 0
    let sumIv = 0
    let sumIw = 0
    let sumJ = 0
    let sumAsv = 0
    let sumAsw = 0
    let minZ = Number.POSITIVE_INFINITY
    let maxZ = Number.NEGATIVE_INFINITY
    let usedShapes = 0
    for (const shape of shapes) {
      const shapeMaterialName = labelOf(shape.row, 'ShapeMat')
      const shapeMaterialId =
        shapeMaterialName === undefined ? undefined : materialByName.get(shapeMaterialName)
      const shapeMaterial =
        shapeMaterialId === undefined ? undefined : materialById.get(shapeMaterialId)
      const shapeE = shapeMaterial?.elastic.E
      if (shapeMaterial === undefined || shapeMaterialId === undefined || !positive(shapeE)) {
        // 材料表里没有这个 ShapeMat（占位材料也没建出来）时，用 BaseMat 兜底
        // 并保持 warning，不让一个形状把整条 SD 截面弄丢。
        approximatedShapes += 1
        skippedSections.push(`${name}（shape 材料 ${shapeMaterialName ?? '?'} 缺失）`)
        continue
      }
      const rotation = numberField(shape.row, 'Rotation') ?? 0
      if (Math.abs(Math.sin((2 * rotation * Math.PI) / 180)) > 1e-9) {
        nonOrthogonalRotations += 1
      }
      let geometry
      try {
        geometry = contributionOf(shape.kind, shape.row)
      } catch {
        approximatedShapes += 1
        skippedSections.push(`${name}（形状 ${labelOf(shape.row, 'ShapeName') ?? '?'} 尺寸非法）`)
        continue
      }
      if (geometry === undefined) {
        approximatedShapes += 1
        skippedSections.push(`${name}（形状 ${labelOf(shape.row, 'ShapeName') ?? '?'} 尺寸缺失）`)
        continue
      }
      usedShapes += 1
      const n = shapeE / baseE
      sumA += n * geometry.A
      sumAw += n * geometry.A * geometry.yCenter
      sumAv += n * geometry.A * geometry.zCenter
      sumIv += n * (geometry.Iv + geometry.A * geometry.yCenter ** 2)
      sumIw += n * (geometry.Iw + geometry.A * geometry.zCenter ** 2)
      sumJ += n * geometry.J
      sumAsv += n * geometry.Asv
      sumAsw += n * geometry.Asw
      minZ = Math.min(minZ, geometry.zCenter - geometry.extentZ / 2)
      maxZ = Math.max(maxZ, geometry.zCenter + geometry.extentZ / 2)
    }
    if (usedShapes === 0 || !(sumA > 0)) {
      skippedSections.push(name)
      continue
    }
    const wBar = sumAw / sumA
    const vBar = sumAv / sumA
    const Iv = sumIv - sumA * wBar ** 2
    const Iw = sumIw - sumA * vBar ** 2
    const height = maxZ > minZ ? maxZ - minZ : undefined
    if (!(Iv > 0) || !(Iw > 0) || !(sumJ > 0)) {
      skippedSections.push(name)
      continue
    }
    const properties: SectionProperties = {
      A: sumA,
      J: sumJ,
      Iv,
      Iw,
      Asv: sumAsv,
      Asw: sumAsw,
      ...(height === undefined || !(height > 0) ? {} : { h: height }),
    }
    // 单 I 形状保真：只有一个 I 形状、没有旋转 / 偏移，且形状材料可确定时，
    // 直接生成真实不等翼缘 I part（不再用 TopWidth/BotWidth 平均值）。
    let iPart: SectionDesignerEquivalentInfo['iPart']
    if (shapes.some((shape) => shape.kind === 'I')) {
      const single = shapes.length === 1 ? shapes[0] : undefined
      if (single === undefined) {
        iSectionsNotPreserved.push(`${name}（由 ${shapes.length} 个形状组成）`)
      } else if (single.kind !== 'I') {
        // shapes.some 为真但唯一形状不是 I 不会发生；保持显式，不静默。
        iSectionsNotPreserved.push(`${name}（唯一形状不是 I）`)
      } else {
        const topWidth = numberField(single.row, 'TopWidth')
        const botWidth = numberField(single.row, 'BotWidth')
        const topThick = numberField(single.row, 'TopThick')
        const botThick = numberField(single.row, 'BotThick')
        const webThick = numberField(single.row, 'WebThick')
        const rawHeight = numberField(single.row, 'Height')
        const rotation = numberField(single.row, 'Rotation') ?? 0
        const xCenter = numberField(single.row, 'XCenter') ?? 0
        const yCenter = numberField(single.row, 'YCenter') ?? 0
        const shapeMaterialName = labelOf(single.row, 'ShapeMat')
        const shapeMaterialId =
          shapeMaterialName === undefined ? baseId : materialByName.get(shapeMaterialName)
        const shapeMaterial =
          shapeMaterialId === undefined ? undefined : materialById.get(shapeMaterialId)
        let reason: string | undefined
        if (
          !positive(topWidth) ||
          !positive(botWidth) ||
          !positive(topThick) ||
          !positive(botThick) ||
          !positive(webThick) ||
          !positive(rawHeight)
        ) {
          reason = 'I 形状尺寸缺失 / 非法'
        } else if (
          topWidth < webThick ||
          botWidth < webThick ||
          rawHeight - topThick - botThick <= 0
        ) {
          reason = 'I 形状几何约束不成立'
        } else if (Math.abs(rotation % 360) > 1e-9) {
          reason = `I 形状有旋转 ${rotation}°`
        } else if (Math.abs(xCenter) > 1e-9 || Math.abs(yCenter) > 1e-9) {
          reason = `I 形状有偏移 (${xCenter}, ${yCenter})`
        } else if (
          shapeMaterial === undefined ||
          !positive(shapeMaterial.elastic.E)
        ) {
          reason = `I 形状材料 ${shapeMaterialName ?? '?'} 无法解析`
        }
        if (reason !== undefined) {
          iSectionsNotPreserved.push(`${name}（${reason}）`)
        } else if (
          topWidth !== undefined &&
          botWidth !== undefined &&
          topThick !== undefined &&
          botThick !== undefined &&
          webThick !== undefined &&
          rawHeight !== undefined &&
          shapeMaterialId !== undefined
        ) {
          iPart = {
            height: rawHeight * scale.lengthToM,
            flangeWidth: topWidth * scale.lengthToM,
            flangeThickness: topThick * scale.lengthToM,
            webThickness: webThick * scale.lengthToM,
            bottomFlangeWidth: botWidth * scale.lengthToM,
            bottomFlangeThickness: botThick * scale.lengthToM,
            materialId: shapeMaterialId,
          }
          iSectionsPreserved.push(name)
        }
      }
    }
    equivalents.set(name, {
      properties,
      materialId: baseId,
      ...(baseName === undefined ? {} : { materialName: baseName }),
      role: defaultRoleOfKind(baseMaterial.kind),
      ...(iPart === undefined ? {} : { iPart }),
    })
  }

  if (iSectionsPreserved.length > 0) {
    collector.warn(
      'frame-section-sd-i-preserved',
      `${iSectionsPreserved.length} 个 SD Section 由单个 I 形状组成（无旋转 / 偏移），已按真实上下翼缘几何导入为 I 截面` +
        `（示例：${iSectionsPreserved.slice(0, 5).join('、')}）；TopWidth / BotWidth / TopThick / BotThick 不再取平均。`,
      'sections',
    )
  }
  if (iSectionsNotPreserved.length > 0) {
    collector.warn(
      'frame-section-sd-i-not-preserved',
      `${iSectionsNotPreserved.length} 个含 I 形状的 SD Section 未能按真实不等翼缘 I 几何导入` +
        `（示例：${iSectionsNotPreserved.slice(0, 5).join('、')}）；仍按等效 General 截面导入，上下翼缘的真实轮廓不保真，请核对。`,
      'sections',
    )
  }

  if (unsupportedShapeTables.size > 0) {
    collector.warn(
      'section-designer-shape-unsupported',
      `Section Designer 里有本期未导入的形状表：${[...unsupportedShapeTables].join('、')}；` +
        '这些形状未参与等效截面换算，相关 SD 截面的 A/Iv/Iw/J 会缺这部分贡献，请核对。',
      'sections',
    )
  }
  if (skippedSections.length > 0 || nonOrthogonalRotations > 0 || approximatedShapes > 0) {
    collector.warn(
      'frame-section-sd-approximation',
      `${skippedSections.length} 处 Section Designer 形状/截面未能完整换算` +
        (skippedSections.length > 0 ? `（示例：${skippedSections.slice(0, 5).join('、')}）` : '') +
        (nonOrthogonalRotations > 0
          ? `；${nonOrthogonalRotations} 个形状的旋转不是 90° 的整数倍，惯性积 Iuv 被忽略`
          : '') +
        '。相关 SD 截面可能只有部分形状参与等效特性，请核对。',
      'sections',
    )
  }
  return equivalents
}

function buildSections(
  parsed: S2kParsed,
  scale: S2kUnitScale,
  used: Set<string>,
  collector: Collector,
  materialByName: ReadonlyMap<string, string>,
  materials: readonly StructMaterial[],
): SectionBuild {
  /**
   * 截面 → 材料：SAP 每条截面行自带 Material 名。
   *
   * 找不到时返回 undefined（由调用方跳过该截面并报 warning）——**绝不**退回
   * "第一条材料"：那会把 C30 混凝土算成 HRB400 钢筋，且用错 E 后求解结果
   * 看起来正常。真正被引用却未定义的材料已在 buildMaterials 里建成带警告的
   * 占位材料；这里只处理连名字都没给的行（SD Section 由 Section Designer
   * 表里的 BaseMat 解析）。
   */
  const materialIdForRow = (row: S2kRow): string | undefined => {
    const name = labelOf(row, 'Material')
    return name === undefined ? undefined : materialByName.get(name)
  }
  /** part 的 role 必须与材料 kind 兼容（v8 校验 role↔kind）；按材料种类给 role。 */
  const kindById = new Map(materials.map((material) => [material.id, material.kind] as const))
  const roleOfMaterial = (materialId: string): SectionRole => {
    const kind = kindById.get(materialId)
    return kind === undefined ? 'steel' : defaultRoleOfKind(kind)
  }
  const frameSections: FrameSection[] = []
  const surfaceSections: SurfaceSection[] = []
  const frameByName = new Map<string, FrameSectionInfo>()
  const taperByName = new Map<string, TaperInfo>()
  const surfaceByName = new Map<string, SurfaceSectionInfo>()
  let cursor = 1

  const general = useTable(parsed, used, 'FRAME SECTION PROPERTIES 01')
  const sectionDesignerEquivalents = buildSectionDesignerEquivalents(
    parsed,
    scale,
    used,
    materialByName,
    materials,
    collector,
  )
  const nonprismaticNames = new Set<string>()
  const shapeCounts = new Map<string, number>()
  /** 在 01 表里出现过的截面名（含本期未导入的形状）：占位创建只针对"完全没定义"的名字。 */
  const definedFrameSectionNames = new Set<string>()
  let sdCount = 0
  let sdIFidelityCount = 0
  let generalSectionCount = 0
  let propertiesMissing = 0
  let autoSelectSections = 0

  for (const row of general?.rows ?? []) {
    const name = labelOf(row, 'SectionName')
    if (name === undefined) continue
    definedFrameSectionNames.add(name)
    if (frameByName.has(name)) continue
    const materialName = labelOf(row, 'Material')
    const shape = (labelOf(row, 'Shape') ?? '').trim()
    if (shape === 'Nonprismatic') {
      // 非变截面定义本身不含几何：几何在 05 表（StartSect / EndSect）。
      nonprismaticNames.add(name)
      continue
    }
    if (shape === 'AutoSelect' || shape === 'N.A.' || shape === '') {
      autoSelectSections += 1
      continue
    }
    if (!SAP_FRAME_SHAPES.has(shape) && shape !== 'SD Section' && shape !== 'General') {
      shapeCounts.set(shape, (shapeCounts.get(shape) ?? 0) + 1)
      continue
    }

    if (shape === 'General') {
      const properties = propertiesFromRow(row, scale, { shear: true })
      if (properties === undefined) {
        propertiesMissing += 1
        continue
      }
      const materialId = materialIdForRow(row)
      if (materialId === undefined) {
        shapeCounts.set(`${name}（General 没有材料）`, (shapeCounts.get(`${name}（General 没有材料）`) ?? 0) + 1)
        continue
      }
      const section = generalFrameSection({
        id: `sec-${String(cursor)}`,
        name,
        materialId,
        role: roleOfMaterial(materialId),
        properties,
      })
      cursor += 1
      frameSections.push(section)
      frameByName.set(name, {
        id: section.id,
        name,
        ...(materialName === undefined ? {} : { materialName }),
      })
      generalSectionCount += 1
      continue
    }

    if (shape === 'SD Section') {
      // 优先用 FRAME SECTION PROPERTIES 01 里显式的 A/J/I（旧版或某些导出会带），
      // 否则用 Section Designer 形状按 E 比算出的等效 General 特性。
      const explicitProperties = propertiesFromRow(row, scale, { shear: true })
      const explicitMaterialId = materialIdForRow(row)
      const equivalent = sectionDesignerEquivalents.get(name)
      const iPart = equivalent?.iPart
      if (iPart !== undefined) {
        // 单 I 形状的 SD Section 优先建真实 I part：即使 01 表也带了显式
        // A/J/I，几何保真仍以形状表的真实上下翼缘为准。
        try {
          const section = frameSectionFromShape({
            id: `sec-${String(cursor)}`,
            name,
            materialId: iPart.materialId,
            shape: 'h',
            params: {
              h: iPart.height,
              b: iPart.flangeWidth,
              bb: iPart.bottomFlangeWidth,
              tw: iPart.webThickness,
              tf: iPart.flangeThickness,
              tb: iPart.bottomFlangeThickness,
            },
            role: roleOfMaterial(iPart.materialId),
          })
          cursor += 1
          frameSections.push(section)
          const sectionMaterial = materials.find((material) => material.id === iPart.materialId)
          frameByName.set(name, {
            id: section.id,
            name,
            ...(sectionMaterial === undefined ? {} : { materialName: sectionMaterial.name }),
          })
          sdIFidelityCount += 1
          continue
        } catch (error) {
          collector.warn(
            'frame-section-sd-i-preserved-failed',
            `SD Section「${name}」的单 I 形状无法换算成 v10 I part：` +
              `${error instanceof Error ? error.message : String(error)}；已回退为等效 General 截面。`,
            'sections',
          )
        }
      }
      const materialId = explicitMaterialId ?? equivalent?.materialId
      const properties = explicitProperties ?? equivalent?.properties
      if (materialId === undefined || properties === undefined) {
        propertiesMissing += 1
        continue
      }
      sdCount += 1
      const section = generalFrameSection({
        id: `sec-${String(cursor)}`,
        name,
        materialId,
        role: explicitMaterialId === undefined ? (equivalent?.role ?? roleOfMaterial(materialId)) : roleOfMaterial(materialId),
        properties,
      })
      cursor += 1
      frameSections.push(section)
      frameByName.set(name, {
        id: section.id,
        name,
        ...(materialName === undefined
          ? equivalent?.materialName === undefined
            ? {}
            : { materialName: equivalent.materialName }
          : { materialName }),
      })
      continue
    }

    const properties = propertiesFromRow(row, scale, { shear: true })
    const params = shapeParams(shape, row, scale, collector)
    if (params === undefined) {
      shapeCounts.set(`${shape}（缺少尺寸）`, (shapeCounts.get(`${shape}（缺少尺寸）`) ?? 0) + 1)
      continue
    }
    if (properties === undefined) propertiesMissing += 1
    const materialId = materialIdForRow(row)
    if (materialId === undefined) {
      shapeCounts.set(`${name}（没有材料）`, (shapeCounts.get(`${name}（没有材料）`) ?? 0) + 1)
      continue
    }
    // v8 的截面是 parts 组合：先从 SAP 的 Shape 映射到本仓库 part 形状，再用
    // 同一份参数表造单 part 截面。显式 A/J/I33/I22 不再写进文档（v8 由 parts
    // 现算），所以表里与几何不一致的特性会在此处**显式警告**而不是被悄悄保留。
    const bioShape = BIO_SHAPE_OF_SAP[shape]
    if (bioShape === undefined) {
      shapeCounts.set(`${shape}（缺少映射）`, (shapeCounts.get(`${shape}（缺少映射）`) ?? 0) + 1)
      continue
    }
    let section: FrameSection
    try {
      section = frameSectionFromShape({
        id: `sec-${String(cursor)}`,
        name,
        materialId,
        shape: bioShape,
        params,
        role: roleOfMaterial(materialId),
      })
    } catch (error) {
      shapeCounts.set(`${shape}（无法换算 v8 part）`, (shapeCounts.get(`${shape}（无法换算 v8 part）`) ?? 0) + 1)
      collector.warn(
        'frame-section-v8-shape-unsupported',
        `框架截面「${name}」无法换算成 v8 parts：${error instanceof Error ? error.message : String(error)}；已跳过。`,
        'sections',
      )
      continue
    }
    cursor += 1
    frameSections.push(section)
    frameByName.set(name, {
      id: section.id,
      name,
      ...(materialName === undefined ? {} : { materialName }),
    })
  }

  // ── 被构件/变截面引用、但在 01 表里完全没有定义的截面 ───────────────
  // 样例的 44 根框架用 `AnalSect=RIGIDBAR`，但 01 表没有名为 RIGIDBAR 的
  // 定义（同文件有 RIGIDBAR 材料和 B100X100JXRIGIDBAR 截面）。不建占位，
  // 这些构件就会因为缺 sectionId 而无法打开。这里只对"01 表里完全没名字"
  // 且被引用者建占位；已定义但形状不支持的仍按显式跳过处理，避免把缺特性
  // 的截面悄悄换成另一根梁。
  interface FrameSectionPlaceholderInfo {
    readonly name: string
    readonly templateName?: string
    readonly materialName?: string
  }
  const placeholderSections: FrameSectionPlaceholderInfo[] = []
  const assignmentTable = useTable(parsed, used, 'FRAME SECTION ASSIGNMENTS')
  const nonprismaticForPlaceholders = useTable(parsed, used, 'FRAME SECTION PROPERTIES 05')
  const missingReferencedNames = new Set<string>()
  const noteMissingReference = (referenced: string | undefined): void => {
    if (referenced === undefined) return
    if (frameByName.has(referenced) || definedFrameSectionNames.has(referenced)) return
    missingReferencedNames.add(referenced)
  }
  for (const row of assignmentTable?.rows ?? []) {
    noteMissingReference(labelOf(row, 'AnalSect'))
  }
  for (const row of nonprismaticForPlaceholders?.rows ?? []) {
    noteMissingReference(labelOf(row, 'StartSect'))
    noteMissingReference(labelOf(row, 'EndSect'))
  }
  for (const missingName of [...missingReferencedNames].sort()) {
    const sameNameMaterialId = materialByName.get(missingName)
    const sameNameMaterial = sameNameMaterialId === undefined
      ? undefined
      : materials.find((material) => material.id === sameNameMaterialId)
    const template = sameNameMaterialId === undefined
      ? undefined
      : frameSections.find((section) =>
          section.parts.some((part) => part.materialId === sameNameMaterialId),
        )
    if (template !== undefined) {
      const { origin: _origin, ...templateBody } = template
      const section: FrameSection = {
        ...templateBody,
        id: `sec-${String(cursor)}`,
        name: missingName,
      }
      cursor += 1
      frameSections.push(section)
      frameByName.set(missingName, {
        id: section.id,
        name: missingName,
        ...(sameNameMaterial?.name === undefined ? {} : { materialName: sameNameMaterial.name }),
      })
      placeholderSections.push({
        name: missingName,
        templateName: template.name,
        ...(sameNameMaterial?.name === undefined ? {} : { materialName: sameNameMaterial.name }),
      })
      continue
    }
    const fallbackMaterial = sameNameMaterial ?? materials[0]
    if (fallbackMaterial === undefined) continue
    let section: FrameSection
    try {
      section = frameSectionFromShape({
        id: `sec-${String(cursor)}`,
        name: missingName,
        materialId: fallbackMaterial.id,
        shape: 'rect',
        params: { b: 0.1, h: 0.1 },
        role: defaultRoleOfKind(fallbackMaterial.kind),
      })
    } catch {
      continue
    }
    cursor += 1
    frameSections.push(section)
    frameByName.set(missingName, {
      id: section.id,
      name: missingName,
      materialName: fallbackMaterial.name,
    })
    placeholderSections.push({ name: missingName, materialName: fallbackMaterial.name })
  }
  if (placeholderSections.length > 0) {
    const details = placeholderSections
      .map((entry) =>
        entry.templateName === undefined
          ? `${entry.name}（100×100 mm 矩形，材料 ${entry.materialName ?? '?'}）`
          : `${entry.name}（克隆 ${entry.templateName}，材料 ${entry.materialName ?? '?'}）`,
      )
      .join('、')
    collector.warn(
      'frame-section-placeholder-created',
      `${placeholderSections.length} 个被构件/变截面引用、但 FRAME SECTION PROPERTIES 01 没有定义的截面：${details}。` +
        '已按同名材料的已有截面克隆（找不到时用 100×100 矩形兜底）建立占位截面并继续导入；' +
        '这些占位截面的 A / I / J 不是 SAP 导出的真实值，请核对原模型的截面定义。',
      'sections',
    )
  }

  if (shapeCounts.size > 0) {
    collector.warn(
      'frame-section-shape-not-imported',
      '以下框架截面形状本期不导入（只支持 Pipe / Box·Tube / Rectangular / Circle / I·Wide Flange / General / SD Section / Nonprismatic）：' +
        [...shapeCounts.entries()].map(([shapeName, count]) => `${shapeName}×${count}`).join('、') +
        '。引用它们的构件只导入几何与材料，截面留空（会显示为未指定截面）。',
      'sections',
    )
  }
  if (propertiesMissing > 0) {
    collector.warn(
      'frame-section-properties-missing',
      `${propertiesMissing} 个框架截面缺少完整的 A / TorsConst / I33 / I22，无法建立截面特性；` +
        (frameSections.length === 0
          ? '这些截面已跳过。'
          : '这些截面已按形状参数导入（刚度由形状公式重算，可能与 SAP 里的有效特性不同）。'),
      'sections',
    )
  }
  if (generalSectionCount > 0) {
    collector.warn(
      'frame-section-general-imported',
      `${generalSectionCount} 个 General 框架截面按表里的 A / TorsConst / I33 / I22 作为显式特性导入（shape=general）；` +
        'A/I/J 以表值为准，没有真实轮廓尺寸，视图只能用等效外观显示。',
      'sections',
    )
  }
  if (sdCount > 0) {
    collector.warn(
      'frame-section-sd-equivalent-general',
      `${sdCount} 个 SD Section（Section Designer）已按**等效 General 截面**导入：` +
        '刚度按表内显式特性或 Section Designer 形状（各材料按 E/E_base 折算、按形状位置做平行轴合并）计算；' +
        '它不保留多材料组成、不扣除形状重叠，质量与规范承载力验算不可直接沿用。',
      'sections',
    )
  }
  if (sdIFidelityCount > 0) {
    collector.warn(
      'frame-section-sd-i-imported',
      `${sdIFidelityCount} 个 SD Section（单个 I 形状、无旋转 / 偏移）已按真实上下翼缘几何导入为 I 截面；` +
        'TopWidth / BotWidth / TopThick / BotThick 直接落成 flangeWidth / bottomFlangeWidth / flangeThickness / bottomFlangeThickness。',
      'sections',
    )
  }
  if (autoSelectSections > 0) {
    collector.warn(
      'frame-section-autoselect-not-imported',
      `${autoSelectSections} 条框架截面是 AutoSelect（自动选截面列表），本期不导入；引用它们的构件不留截面。`,
      'sections',
    )
  }

  // ── 非变截面（表 05：StartSect / EndSect）──
  const nonprismatic = useTable(parsed, used, 'FRAME SECTION PROPERTIES 05')
  const taperRowsByName = new Map<string, S2kRow[]>()
  for (const row of nonprismatic?.rows ?? []) {
    const name = labelOf(row, 'SectionName')
    if (name === undefined) continue
    const list = taperRowsByName.get(name)
    if (list === undefined) taperRowsByName.set(name, [row])
    else list.push(row)
  }
  let multiSegment = 0
  let approximated = 0
  let taperMissing = 0
  for (const name of nonprismaticNames) {
    const rows = taperRowsByName.get(name)
    if (rows === undefined || rows.length === 0) {
      taperMissing += 1
      continue
    }
    const sorted = [...rows].sort(
      (left, right) => (numberField(left, 'SegmentNum') ?? 1) - (numberField(right, 'SegmentNum') ?? 1),
    )
    const first = sorted[0]
    const last = sorted[sorted.length - 1]
    if (first === undefined || last === undefined) {
      taperMissing += 1
      continue
    }
    if (sorted.length > 1 || (numberField(first, 'NumSegments') ?? 1) > 1) multiSegment += 1
    if (field(first, 'EI33Var') !== undefined && (field(first, 'EI33Var') ?? '').toLowerCase() !== 'linear') {
      approximated += 1
    }
    const startName = labelOf(first, 'StartSect')
    const endName = labelOf(last, 'EndSect')
    const start = startName === undefined ? undefined : frameByName.get(startName)
    const end = endName === undefined ? undefined : frameByName.get(endName)
    if (start === undefined || end === undefined) {
      taperMissing += 1
      continue
    }
    taperByName.set(name, {
      startSectionId: start.id,
      endSectionId: end.id,
      ...(start.materialName === undefined
        ? end.materialName === undefined
          ? {}
          : { materialName: end.materialName }
        : { materialName: start.materialName }),
    })
  }
  if (taperMissing > 0) {
    collector.warn(
      'taper-section-missing',
      `${taperMissing} 个 Nonprismatic 截面缺少可解析的 StartSect / EndSect（05 表缺行或引用的截面不在 01 表），` +
        '这些变截面已跳过；引用它们的构件只导入几何。',
      'sections',
    )
  }
  if (multiSegment > 0) {
    collector.warn(
      'taper-multi-segment',
      `${multiSegment} 个 Nonprismatic 截面由多段组成；本期按"第一段起点 → 最后一段终点"建一条线性变截面，` +
        '中间段的截面变化被近似。',
      'sections',
    )
  }
  if (approximated > 0) {
    collector.warn(
      'taper-variation-approximated',
      `${approximated} 个 Nonprismatic 截面的刚度变化方式不是 Linear（EI33Var=Parabolic 等）；` +
        '本程序的 taper 只支持线性 / 阶梯插值，已按线性导入，结果与 SAP 会有差异。',
      'sections',
    )
  }

  // ── 面截面 ──
  const areaSections = useTable(parsed, used, 'AREA SECTION PROPERTIES')
  let tinyThickness = 0
  let invalidThickness = 0
  let missingMaterialCount = 0
  const missingMaterialSectionNames: string[] = []
  for (const row of areaSections?.rows ?? []) {
    const name = labelOf(row, 'Section')
    if (name === undefined || surfaceByName.has(name)) continue
    const thickness = numberField(row, 'Thickness')
    if (!positive(thickness)) {
      invalidThickness += 1
      continue
    }
    const thicknessM = thickness * scale.lengthToM
    if (thicknessM < 5e-4) tinyThickness += 1
    const materialId = materialIdForRow(row)
    if (materialId === undefined) {
      // 材料缺失不能与厚度非法混为一谈：此前写 `invalidThickness += 0` 会把
      // 整张面截面静默漏掉、一条 warning 都不发，随后成千上万个引用面全报
      // `member-section-missing` 而看不到真正原因。
      missingMaterialCount += 1
      if (!missingMaterialSectionNames.includes(name)) missingMaterialSectionNames.push(name)
      continue
    }
    const section: SurfaceSection = surfaceSectionOf(
      `sec-${String(cursor)}`,
      name,
      materialId,
      thicknessM,
      roleOfMaterial(materialId),
    )
    cursor += 1
    const materialName = labelOf(row, 'Material')
    surfaceSections.push(section)
    surfaceByName.set(name, {
      id: section.id,
      name,
      ...(materialName === undefined ? {} : { materialName }),
    })
  }
  if (invalidThickness > 0) {
    collector.warn(
      'surface-section-invalid',
      `${invalidThickness} 个面截面缺少有效的 Thickness（> 0）；面截面定义未建立，引用它们的面构件将缺少截面（严格导入不接受无截面的结构面，请在 SAP 补齐板厚或设为 Section=None 后重新导出）。`,
      'sections',
    )
  }
  if (missingMaterialCount > 0) {
    const sample = missingMaterialSectionNames.slice(0, 8).join('、')
    const more = missingMaterialSectionNames.length > 8 ? ` 等 ${missingMaterialSectionNames.length} 个` : ''
    collector.warn(
      'surface-section-material-missing',
      `${missingMaterialCount} 个面截面缺少可解析的 Material（Material 列为空或材料未建立）：${sample}${more}；面截面定义未建立，引用它们的面构件将缺少截面（请检查 MATERIAL PROPERTIES 01 / 02 表是否导出及材料 E1 是否有效）。`,
      'sections',
    )
  }
  if (tinyThickness > 0) {
    collector.warn(
      'surface-thickness-tiny',
      `${tinyThickness} 个面截面的厚度小于 0.5 mm（样例里 A-Roof 等是 0.0001 mm → 1e-7 m）。` +
        '这是 SAP 里"用极薄壳充当导荷面"的常见写法，已按原值导入；参与刚度会让壳体几乎无刚度，' +
        '若只想导荷请把面行为改成「只导荷」。',
      'sections',
    )
  }

  return {
    frameSections,
    surfaceSections,
    frameByName,
    taperByName,
    surfaceByName,
  }
}

/* ───────────────────────── 局部轴（内部） ───────────────────────── */

/** 绕 `u` 按右手定则转 `beta`（与 `frameAxes` 同一旋转）。 */
function rotateAbout(axis: Vector3, vector: Vector3, angle: number): Vector3 {
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const crossValue: Vector3 = [
    axis[1] * vector[2] - axis[2] * vector[1],
    axis[2] * vector[0] - axis[0] * vector[2],
    axis[0] * vector[1] - axis[1] * vector[0],
  ]
  const dot = axis[0] * vector[0] + axis[1] * vector[1] + axis[2] * vector[2]
  return [
    vector[0] * cos + crossValue[0] * sin + axis[0] * dot * (1 - cos),
    vector[1] * cos + crossValue[1] * sin + axis[1] * dot * (1 - cos),
    vector[2] * cos + crossValue[2] * sin + axis[2] * dot * (1 - cos),
  ]
}

/** 把 SAP 的一条局部分量（1 / 2 / 3）转成几何 `(u, v, w)` 下的单位向量。 */
function sapDirectionInBio(
  axis: 1 | 2 | 3,
  axes: { readonly u: Vector3; readonly v: Vector3; readonly w: Vector3 },
  beta: number,
): Vector3 {
  if (axis === 1) return axes.u
  if (axis === 2) return rotateAbout(axes.u, axes.v, beta)
  return rotateAbout(axes.u, axes.w, beta)
}

/* ───────────────────────── 主计划（内部数据） ───────────────────────── */

/** 一个构件端点的锚（支座 / 节点荷载共用）。 */
/** 已建框架的几何（线荷载投影用）。 */
interface FrameGeometry {
  readonly memberId: number
  readonly p1: Point3
  readonly p2: Point3
  readonly beta: number
}

/* ───────────────────────────── 计划 ───────────────────────────── */

/**
 * 解析结果 → 候选文档 + 报告。
 *
 * @throws {S2kPlanError} 单位缺失 / 不支持、没有任何可导入的构件。
 */
/** 两点向量叉积（仅用于求三角形法向比较对角线平滑度）。 */
function crossVec3(a: Point3, b: Point3): Point3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

/** 两组三角形法向的夹角（弧度，取无向夹角 ∈ [0, π/2]；退化零面积时返回 Infinity）。 */
function triNormalsAngle(u1: Point3, u2: Point3): number {
  const l1 = Math.hypot(u1[0], u1[1], u1[2])
  const l2 = Math.hypot(u2[0], u2[1], u2[2])
  if (!(l1 > 1e-12) || !(l2 > 1e-12)) return Number.POSITIVE_INFINITY
  const dot = Math.abs(u1[0] * u2[0] + u1[1] * u2[1] + u1[2] * u2[2]) / (l1 * l2)
  return Math.acos(Math.min(1, Math.max(0, dot)))
}

/**
 * 把超过导荷/壳元平面度容差的非共面四角面拆成两个共面的三角面。
 *
 * - 原构件 `id` 保留为三角面 A（引用原 id 的既有荷载/编组自然落到 A 上）；
 * - 新三角面 B 追加在 `members` 末尾（不改变其它既有构件的数组顺序与 id），继承相同
 *   `sectionId`、`surface` 行为与 `groupIds`；
 * - 原面上的压力面荷载（`kind:'surface'`，单位 N/m² 的 `q`）复制同值一份指向 B，
 *   保证 `q × A₁ + q × A₂` 的总压力与分布方向不变；
 * - 对角线取两侧三角形法向夹角较小者（更接近共面、法向更平顺），打平固定取 `0–2`。
 */
function triangulateWarpedSurfaceMembers(
  members: readonly DocumentMemberV8[],
  patterns: readonly LoadPatternV7[],
  joints: readonly Joint[],
  firstNewId: number,
): {
  readonly members: DocumentMemberV8[]
  readonly patterns: readonly LoadPatternV7[]
  readonly nextId: number
  readonly addedLoadCount: number
  readonly triangulatedCount: number
  readonly maxOffPlane: number
} {
  const coordByJoint = new Map<number, Point3>()
  for (const joint of joints) coordByJoint.set(joint.id, joint.coords)

  const kept: DocumentMemberV8[] = []
  const appended: DocumentMemberV8[] = []
  /** 原面构件 id → 新三角面 B 的构件 id。 */
  const replacementByOriginal = new Map<number, number>()
  let nextNewId = firstNewId
  let maxOffPlane = 0

  for (const member of members) {
    if (member.kind !== 'surface' || member.joints.length !== 4) {
      kept.push(member)
      continue
    }
    const p0 = coordByJoint.get(member.joints[0] ?? -1)
    const p1 = coordByJoint.get(member.joints[1] ?? -1)
    const p2 = coordByJoint.get(member.joints[2] ?? -1)
    const p3 = coordByJoint.get(member.joints[3] ?? -1)
    if (p0 === undefined || p1 === undefined || p2 === undefined || p3 === undefined) {
      kept.push(member)
      continue
    }
    const planarity = surfacePlanarity([p0, p1, p2, p3])
    if (planarity === undefined || !surfacePlanarityExceedsSolverTolerance(planarity)) {
      kept.push(member)
      continue
    }

    const sub = (a: Point3, b: Point3): Point3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
    // 对角线 0–2：A=[0,1,2]，B=[0,2,3]；对角线 1–3：A=[0,1,3]，B=[1,2,3]
    const angle02 = triNormalsAngle(
      crossVec3(sub(p1, p0), sub(p2, p0)),
      crossVec3(sub(p2, p0), sub(p3, p0)),
    )
    const angle13 = triNormalsAngle(
      crossVec3(sub(p1, p0), sub(p3, p0)),
      crossVec3(sub(p2, p1), sub(p3, p1)),
    )
    const [j0, j1, j2, j3] = member.joints
    if (j0 === undefined || j1 === undefined || j2 === undefined || j3 === undefined) {
      kept.push(member)
      continue
    }
    const useDiagonal02 = angle02 <= angle13
    const jointsA: readonly number[] = useDiagonal02 ? [j0, j1, j2] : [j0, j1, j3]
    const jointsB: readonly number[] = useDiagonal02 ? [j0, j2, j3] : [j1, j2, j3]

    kept.push({ ...member, joints: jointsA })
    appended.push({ ...member, id: nextNewId, name: `${member.name}-T2`, joints: jointsB })
    replacementByOriginal.set(member.id, nextNewId)
    nextNewId += 1
    maxOffPlane = Math.max(maxOffPlane, planarity.offPlaneDistance)
  }

  if (replacementByOriginal.size === 0) {
    return {
      members: [...members],
      patterns: [...patterns],
      nextId: firstNewId,
      addedLoadCount: 0,
      triangulatedCount: 0,
      maxOffPlane: 0,
    }
  }

  let addedLoadCount = 0
  const nextPatterns: LoadPatternV7[] = patterns.map((pattern) => {
    const loads: LoadV7[] = []
    for (const load of pattern.loads) {
      loads.push(load)
      if (load.kind !== 'surface') continue
      const twinId = replacementByOriginal.get(load.member)
      if (twinId === undefined) continue
      loads.push({ ...load, member: twinId })
      addedLoadCount += 1
    }
    return { ...pattern, loads }
  })

  return {
    members: [...kept, ...appended],
    patterns: nextPatterns,
    nextId: nextNewId,
    addedLoadCount,
    triangulatedCount: replacementByOriginal.size,
    maxOffPlane,
  }
}

export function planS2kImport(parsed: S2kParsed, options: S2kPlanOptions = {}): S2kImportPlan {
  const scale = unitScaleOf(parsed.units)
  const collector = new Collector()
  const used = new Set<string>()

  // ── 材料 / 截面 ──
  const materialBuild = buildMaterials(parsed, scale, used, collector)
  const sectionBuild = buildSections(
    parsed,
    scale,
    used,
    collector,
    materialBuild.byName,
    materialBuild.definitions,
  )
  const linkLibrary = buildS2kLinkLibrary(parsed, scale, used, collector)

  // ── 节点坐标 → v7 joints（同一坐标按 1 µm 吸附成一个 joint） ──
  const jointTable = useTable(parsed, used, 'JOINT COORDINATES')
  interface SourceJoint {
    readonly name: string
    readonly point: Point3
  }
  const sourceJointByName = new Map<string, SourceJoint>()
  let jointInvalid = 0
  for (const row of jointTable?.rows ?? []) {
    const name = labelOf(row, 'Joint')
    if (name === undefined) continue
    if (sourceJointByName.has(name)) continue
    const coordSys = (labelOf(row, 'CoordSys') ?? 'GLOBAL').toUpperCase()
    const globalX = numberField(row, 'GlobalX')
    const globalY = numberField(row, 'GlobalY')
    const globalZ = numberField(row, 'GlobalZ')
    let point: Point3 | undefined
    if (finite(globalX) && finite(globalY) && finite(globalZ)) {
      point = [globalX * scale.lengthToM, globalY * scale.lengthToM, globalZ * scale.lengthToM]
    } else if (coordSys === 'GLOBAL') {
      const x = numberField(row, 'XorR') ?? numberField(row, 'X')
      const y = numberField(row, 'Y')
      const z = numberField(row, 'Z')
      if (finite(x) && finite(y) && finite(z)) {
        point = [x * scale.lengthToM, y * scale.lengthToM, z * scale.lengthToM]
      }
    }
    if (point === undefined) {
      jointInvalid += 1
      continue
    }
    sourceJointByName.set(name, { name, point })
  }
  if (jointInvalid > 0) {
    collector.warn(
      's2k-joint-coordinates-invalid',
      `${jointInvalid} 个节点没有可解析的全局坐标（缺 GlobalX/Y/Z，且不是 GLOBAL 坐标系）；已跳过。`,
      'joints',
    )
  }

  const sourceJoints = [...sourceJointByName.values()]
  /**
   * 源 joint 名里的正整数直接用作文档 joint id（SAP 的编号是用户可见身份，
   * 原样保留让 round-trip 的 "joint id == 结果节点编号" 不变量成立）；
   * 其余名字按出现顺序分配，并跳过被数字名占用的号。
   */
  const numericLabelId = (name: string): number | undefined => {
    if (!/^[0-9]+$/u.test(name)) return undefined
    const value = Number(name)
    return Number.isSafeInteger(value) && value > 0 ? value : undefined
  }
  const reservedIds = new Set<number>()
  for (const joint of sourceJoints) {
    const preferred = numericLabelId(joint.name)
    if (preferred !== undefined) reservedIds.add(preferred)
  }
  const usedJointIds = new Set<number>()
  let jointIdCursor = 1
  const allocateJointId = (): number => {
    while (usedJointIds.has(jointIdCursor) || reservedIds.has(jointIdCursor)) {
      jointIdCursor += 1
    }
    const id = jointIdCursor
    jointIdCursor += 1
    return id
  }
  // ADR-0100 D6 / ADR-0102 D2：零长两点 Link 的两个端点虽然坐标重合（距离 ≤ 1 µm），
  // 但逻辑身份不同，绝不能在 coordinate-snap 阶段合并为同一个 joint（否则变成 [id, id] 自环）。
  const sourcePointByName = new Map<string, Point3>()
  for (const joint of sourceJoints) {
    sourcePointByName.set(joint.name, joint.point)
  }
  const zeroLengthLinkJointNames = new Set<string>()
  const peekLinkConnectivity = s2kTableOf(parsed, 'CONNECTIVITY - LINK')
  for (const row of peekLinkConnectivity?.rows ?? []) {
    const ji = labelOf(row, 'JointI')
    const jj = labelOf(row, 'JointJ')
    if (ji === undefined || jj === undefined || ji === jj) continue
    const pi = sourcePointByName.get(ji)
    const pj = sourcePointByName.get(jj)
    if (pi !== undefined && pj !== undefined && nodeKey(pi) === nodeKey(pj)) {
      zeroLengthLinkJointNames.add(ji)
      zeroLengthLinkJointNames.add(jj)
    }
  }
  const jointIdByLabel = new Map<string, number>()
  const pointByLabel = new Map<string, Point3>()
  const jointByCoord = new Map<string, number>()
  const joints: Joint[] = []
  let mergedPoints = 0
  for (const joint of sourceJoints) {
    const key = nodeKey(joint.point)
    const keepDistinct = zeroLengthLinkJointNames.has(joint.name)
    const existing = keepDistinct ? undefined : jointByCoord.get(key)
    if (existing !== undefined) {
      // 同一物理节点在 SAP 里可以有多个编号（重复节点）；v7 只有一份 joints
      // 表，合并后构件/支座/荷载都接到同一个 joint。显式计数，不静默改拓扑。
      jointIdByLabel.set(joint.name, existing)
      pointByLabel.set(joint.name, joint.point)
      mergedPoints += 1
      continue
    }
    const preferred = numericLabelId(joint.name)
    const id =
      preferred !== undefined && !usedJointIds.has(preferred) ? preferred : allocateJointId()
    usedJointIds.add(id)
    joints.push({ id, coords: joint.point })
    if (!keepDistinct) jointByCoord.set(key, id)
    jointIdByLabel.set(joint.name, id)
    pointByLabel.set(joint.name, joint.point)
  }
  let nextJointId = 1
  for (const id of usedJointIds) if (id >= nextJointId) nextJointId = id + 1
  const documentJoints = joints.length

  // ── 赋值 / 释放 / 局部轴 映射 ──
  const frameAssignments = useTable(parsed, used, 'FRAME SECTION ASSIGNMENTS')
  const frameAssignmentByName = new Map<string, { section: string; material?: string }>()
  for (const row of frameAssignments?.rows ?? []) {
    const frame = labelOf(row, 'Frame')
    if (frame === undefined || frameAssignmentByName.has(frame)) continue
    const section = labelOf(row, 'AnalSect') ?? labelOf(row, 'DesignSect')
    if (section === undefined) continue
    const matProp = labelOf(row, 'MatProp')
    frameAssignmentByName.set(frame, {
      section,
      ...(matProp === undefined || matProp.toUpperCase() === 'DEFAULT' ? {} : { material: matProp }),
    })
  }

  const areaAssignments = useTable(parsed, used, 'AREA SECTION ASSIGNMENTS')
  const areaAssignmentByName = new Map<string, { section: string; material?: string }>()
  for (const row of areaAssignments?.rows ?? []) {
    const area = labelOf(row, 'Area')
    if (area === undefined || areaAssignmentByName.has(area)) continue
    const section = labelOf(row, 'Section')
    if (section === undefined) continue
    const matProp = labelOf(row, 'MatProp')
    areaAssignmentByName.set(area, {
      section,
      ...(matProp === undefined || matProp.toUpperCase() === 'DEFAULT' ? {} : { material: matProp }),
    })
  }

  const releaseTable = useTable(parsed, used, 'FRAME RELEASE ASSIGNMENTS 1')
  const releasesByFrame = new Map<string, { i: ReleaseDof[]; j: ReleaseDof[] }>()
  const RELEASE_KEYS: readonly (readonly [string, ReleaseDof])[] = [
    ['PI', 'du'],
    ['V2I', 'dv'],
    ['V3I', 'dw'],
    ['TI', 'ru'],
    ['M2I', 'rv'],
    ['M3I', 'rw'],
    ['PJ', 'du'],
    ['V2J', 'dv'],
    ['V3J', 'dw'],
    ['TJ', 'ru'],
    ['M2J', 'rv'],
    ['M3J', 'rw'],
  ]
  let partialFix = 0
  let releaseMechanism = 0
  if (releaseTable !== undefined) {
    for (const row of releaseTable.rows) {
      const frame = labelOf(row, 'Frame')
      if (frame === undefined) continue
      if (boolField(row, 'PartialFix')) {
        partialFix += 1
        collector.skip(
          'release-partial-fix',
          'SAP 的部分释放（PartialFix=Yes，半刚性端部）本期不支持，已跳过该构件的端部释放。',
          frame,
        )
        continue
      }
      const i: ReleaseDof[] = []
      const j: ReleaseDof[] = []
      for (const [key, dof] of RELEASE_KEYS) {
        if (!boolField(row, key)) continue
        if (key.endsWith('I')) i.push(dof)
        else j.push(dof)
      }
      if (i.length === 0 && j.length === 0) continue
      // 两端同时释放同一平动 / 扭转是机构（文档校验会报 error）。与其让整次导入
      // 422，不如跳过这一根构件的释放并说明——几何仍然有用。
      const mechanism = i.some((dof) => (dof === 'du' || dof === 'dv' || dof === 'dw' || dof === 'ru') && j.includes(dof))
      if (mechanism) {
        releaseMechanism += 1
        collector.skip(
          'release-mechanism',
          '两端同时释放同一平动 / 扭转自由度会形成机构（文档校验不允许），已跳过该构件的释放、保留几何。',
          frame,
        )
        continue
      }
      releasesByFrame.set(frame, { i, j })
    }
  }
  if (partialFix > 0) {
    collector.warn(
      'release-partial-fix',
      `${partialFix} 根框架带部分释放（PartialFix=Yes）；半刚性端部本期不导入，这些构件的端部按刚接处理。`,
      'releases',
    )
  }
  if (releaseMechanism > 0) {
    collector.warn(
      'release-mechanism',
      `${releaseMechanism} 根框架的释放组合构成机构，已跳过它们的释放（几何照常导入）。`,
      'releases',
    )
  }

  const localAxesTable = useTable(parsed, used, 'FRAME LOCAL AXES ASSIGNMENTS 1')
  const betaByFrame = new Map<string, number>()
  let advanceAxes = 0
  if (localAxesTable !== undefined) {
    for (const row of localAxesTable.rows) {
      const frame = labelOf(row, 'Frame')
      if (frame === undefined) continue
      if (boolField(row, 'AdvanceAxes')) {
        advanceAxes += 1
        collector.warn(
          'beta-advance-axes',
          'FRAME LOCAL AXES 里有 AdvanceAxes=Yes（高级轴：轴由两个点或向量定义）；' +
            '本期只导入 Angle（绕杆轴的转角），高级轴定义被忽略。',
          'beta',
        )
      }
      const angle = numberField(row, 'Angle')
      if (finite(angle)) betaByFrame.set(frame, (angle * Math.PI) / 180)
    }
  }

  // ── 荷载样式 ──
  const patterns: LoadPatternV7[] = []
  const patternIdByName = new Map<string, number>()
  const patternLoads = new Map<number, LoadV7[]>()
  const patternTable = useTable(parsed, used, 'LOAD PATTERN DEFINITIONS')
  let unknownPatternKind = 0
  let unsupportedPatternKind = 0
  for (const row of patternTable?.rows ?? []) {
    const name = labelOf(row, 'LoadPat')
    if (name === undefined || patternIdByName.has(name)) continue
    const designType = (labelOf(row, 'DesignType') ?? '').trim().toLowerCase()
    const kind = loadKindOf(designType)
    if (kind === undefined) {
      unknownPatternKind += 1
    } else if (kind === 'prestress' || kind === 'moving') {
      unsupportedPatternKind += 1
      collector.skipMany(
        'pattern-kind-not-imported',
        unsupportedPatternKind,
        `SAP 的 ${designType === '' ? '其它' : designType} 样式（预应力 / 移动荷载）本期没有对应机制，整条样式不导入。`,
        [name],
      )
      continue
    }
    const selfWeight = numberField(row, 'SelfWtMult')
    const id = patterns.length + 1
    const pattern: LoadPatternV7 = {
      id,
      name,
      kind: kind ?? 'dead',
      ...(positive(selfWeight) ? { selfWeightMultiplier: selfWeight } : {}),
      loads: [],
    }
    patterns.push(pattern)
    patternLoads.set(id, [])
    patternIdByName.set(name, id)
  }
  if (unknownPatternKind > 0) {
    collector.warn(
      'pattern-kind-unknown',
      `${unknownPatternKind} 个荷载样式的 DesignType 不在已知映射里；已按 dead（恒载）导入并保留荷载，请到荷载页确认种类。` +
        '（LoadCaseKind 没有 `other` 这一档，`dead` 是唯一不引入额外假定的选择。）',
      'patterns',
    )
  }

  // ── 框架 / 面 构件（v7：只存 joints 引用） ──
  const members: DocumentMemberV8[] = []
  const frameGeometryByLabel = new Map<string, FrameGeometry>()
  const memberIdByFrameLabel = new Map<string, number>()
  const memberIdByAreaLabel = new Map<string, number>()
  let memberCursor = 1

  const connectivity = useTable(parsed, used, 'CONNECTIVITY - FRAME')
  if (connectivity === undefined && (s2kTableOf(parsed, 'CONNECTIVITY - AREA')?.rows.length ?? 0) > 0) {
    collector.warn(
      's2k-table-missing',
      '文件里有面连通表（CONNECTIVITY - AREA），但没有 CONNECTIVITY - FRAME：框架构件无法导入。',
      'tables',
    )
  }
  let curvedFrames = 0
  let zeroLengthFrames = 0
  let unknownJointFrames = 0
  let framesWithoutAssignment = 0
  let framesUnknownSection = 0
  for (const row of connectivity?.rows ?? []) {
    const label = labelOf(row, 'Frame')
    if (label === undefined || memberIdByFrameLabel.has(label)) continue
    if (boolField(row, 'IsCurved')) {
      curvedFrames += 1
      collector.skip('frame-curved', '曲线框架构件本期不导入（s2k 只给端点，没有曲线几何）。', label)
      continue
    }
    const jointI = labelOf(row, 'JointI')
    const jointJ = labelOf(row, 'JointJ')
    const jointIdI = jointI === undefined ? undefined : jointIdByLabel.get(jointI)
    const jointIdJ = jointJ === undefined ? undefined : jointIdByLabel.get(jointJ)
    const p1 = jointI === undefined ? undefined : pointByLabel.get(jointI)
    const p2 = jointJ === undefined ? undefined : pointByLabel.get(jointJ)
    if (jointIdI === undefined || jointIdJ === undefined || p1 === undefined || p2 === undefined) {
      unknownJointFrames += 1
      collector.skip(
        'frame-unknown-joint',
        '框架引用的节点不在 JOINT COORDINATES 里（导出表不完整）；跳过该构件。',
        label,
      )
      continue
    }
    if (Math.hypot(p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]) <= NODE_SNAP_TOLERANCE) {
      zeroLengthFrames += 1
      collector.skip('frame-zero-length', '两端点重合（零长度框架）；跳过该构件。', label)
      continue
    }

    const assignment = frameAssignmentByName.get(label)
    let sectionId: string | undefined
    let taper: { kind: 'linear'; stations: readonly { at: number; sectionId: string }[] } | undefined
    if (assignment === undefined) {
      framesWithoutAssignment += 1
      collector.skip(
        'frame-section-assignment-missing',
        '框架没有截面赋值（FRAME SECTION ASSIGNMENTS 缺行）；只导入几何。',
        label,
      )
    } else {
      const direct = sectionBuild.frameByName.get(assignment.section)
      const taperInfo = sectionBuild.taperByName.get(assignment.section)
      if (taperInfo !== undefined) {
        taper = {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: taperInfo.startSectionId },
            { at: 1, sectionId: taperInfo.endSectionId },
          ],
        }
      } else if (direct !== undefined) {
        sectionId = direct.id
      } else {
        framesUnknownSection += 1
        collector.skip(
          'frame-section-unknown',
          '框架引用的截面不在导入的截面定义里（形状不支持 / 缺表）；只导入几何。',
          `${label} → ${assignment.section}`,
        )
      }
    }
    const releases = releasesByFrame.get(label)
    const beta = betaByFrame.get(label)
    const id = memberCursor
    memberCursor += 1
    const member: DocumentMemberV8 = {
      id,
      kind: 'frame',
      // 名称带来源前缀：SAP 的 Frame / Area 编号各自从 1 开始，两套编号会撞名
      // （同名的框架与面），带前缀才能在树/表格里无歧义地追溯回 s2k。
      name: `Frame ${label}`,
      joints: [jointIdI, jointIdJ],
      ...(sectionId === undefined ? {} : { sectionId }),
      ...(taper === undefined ? {} : { taper }),
      ...(releases === undefined
        ? {}
        : releases.i.length === 0
          ? { releases: { j: releases.j } }
          : releases.j.length === 0
            ? { releases: { i: releases.i } }
            : { releases: { i: releases.i, j: releases.j } }),
      ...(beta === undefined || beta === 0 ? {} : { beta }),
    }
    members.push(member)
    frameGeometryByLabel.set(label, { memberId: id, p1, p2, beta: beta ?? 0 })
    memberIdByFrameLabel.set(label, id)
  }
  if (curvedFrames > 0) collector.warn('frame-curved', `${curvedFrames} 根曲线框架未导入。`, 'frames')
  if (zeroLengthFrames > 0) collector.warn('frame-zero-length', `${zeroLengthFrames} 根零长度框架未导入。`, 'frames')
  if (unknownJointFrames > 0) {
    collector.warn(
      'frame-unknown-joint',
      `${unknownJointFrames} 根框架引用的节点不在 JOINT COORDINATES 里；未导入。`,
      'frames',
    )
  }
  if (framesWithoutAssignment > 0) {
    collector.warn(
      'frame-section-assignment-missing',
      `${framesWithoutAssignment} 根框架没有截面赋值（FRAME SECTION ASSIGNMENTS 表缺失、未匹配或截面名为空）。几何已保留，但严格导入要求杆件引用截面，请在 SAP 补齐截面赋值（或检查导出表选项）后重新导出。`,
      'frames',
    )
  }
  if (framesUnknownSection > 0) {
    collector.warn(
      'frame-section-unknown',
      `${framesUnknownSection} 根框架引用的截面无法解析（形状不支持、AutoSelect 或截面表不完整）。几何已保留，但严格导入要求杆件引用截面，请在 SAP 改为具体可导入的截面后重新导出。`,
      'frames',
    )
  }

  // ── 面构件 ──
  const areaConnectivity = useTable(parsed, used, 'CONNECTIVITY - AREA')
  let areaUnknownJoint = 0
  let areaCornerCount = 0
  let areaDegenerate = 0
  let areasWithoutSection = 0
  for (const row of areaConnectivity?.rows ?? []) {
    const label = labelOf(row, 'Area')
    if (label === undefined || memberIdByAreaLabel.has(label)) continue
    const count = numberField(row, 'NumJoints')
    const jointIds: number[] = []
    const corners: Point3[] = []
    const cornerLimit = count !== undefined && Number.isInteger(count) && count >= 3 && count <= 4 ? count : 4
    for (let index = 0; index < cornerLimit; index += 1) {
      const joint = labelOf(row, jointKeyAt(index))
      const jointId = joint === undefined ? undefined : jointIdByLabel.get(joint)
      const point = joint === undefined ? undefined : pointByLabel.get(joint)
      if (jointId === undefined || point === undefined) {
        jointIds.length = 0
        corners.length = 0
        break
      }
      jointIds.push(jointId)
      corners.push(point)
    }
    if (jointIds.length === 0) {
      areaUnknownJoint += 1
      collector.skip('area-unknown-joint', '面引用的节点不在 JOINT COORDINATES 里；跳过该面。', label)
      continue
    }
    if (count !== 3 && count !== 4) {
      // >4 角的面先不三角化：s2k 的角点顺序不保证凸性，自动三角化会产出
      // 无法与用户意图对照的单元。跳过并计数（设计文档允许"尝试三角化或
      // warning 跳过"——这里选跳过，保证可追溯）。
      areaCornerCount += 1
      collector.skip('area-corner-count', '角点数不是 3 或 4 的面本期不导入（不自动三角化）。', label)
      continue
    }
    if (degenerateCorners(corners)) {
      areaDegenerate += 1
      collector.skip('area-degenerate', '面的角点相邻重合 / 面积为 0；跳过该面。', label)
      continue
    }

    const assignment = areaAssignmentByName.get(label)
    let loadOnly = false
    let sectionId: string | undefined
    if (assignment === undefined) {
      areasWithoutSection += 1
    } else if (assignment.section.trim().toLowerCase() === 'none') {
      // SAP 的 Area Section=None：不参与刚度、只用于 Uniform to Frame 导荷。
      loadOnly = true
    } else {
      const section = sectionBuild.surfaceByName.get(assignment.section)
      if (section === undefined) {
        areasWithoutSection += 1
      } else {
        sectionId = section.id
      }
    }
    const id = memberCursor
    memberCursor += 1
    const member: DocumentMemberV8 = {
      id,
      kind: 'surface',
      name: `Area ${label}`,
      // v7 只存拓扑引用；角点顺序沿用 S2K 的 `Joint1…4` 顺序。
      joints: jointIds,
      ...(sectionId === undefined ? {} : { sectionId }),
      ...(loadOnly ? { surface: { behavior: 'none' as const } } : {}),
    }
    members.push(member)
    memberIdByAreaLabel.set(label, id)
  }
  if (areaUnknownJoint > 0) {
    collector.warn('area-unknown-joint', `${areaUnknownJoint} 个面引用的节点不在 JOINT COORDINATES 里；未导入。`, 'areas')
  }
  if (areaCornerCount > 0) {
    collector.warn(
      'area-corner-count',
      `${areaCornerCount} 个面的角点数不是 3 或 4；本期不自动三角化，未导入（需要的话请在 SAP 里先剖分）。`,
      'areas',
    )
  }
  if (areaDegenerate > 0) {
    collector.warn('area-degenerate', `${areaDegenerate} 个面的角点退化（相邻重合 / 零面积）；未导入。`, 'areas')
  }
  if (areasWithoutSection > 0) {
    collector.warn(
      'area-section-assignment-missing',
      `${areasWithoutSection} 个面没有可解析的截面赋值（AREA SECTION ASSIGNMENTS 表缺失、未匹配，或引用的面截面未建立，且未声明 Section=None）。几何已保留；严格导入要求非导荷面必须引用面截面，请在 SAP 补齐面截面赋值/定义（若只是几何或导荷面请设为 Section=None）后重新导出。`,
      'areas',
    )
  }

  // ── Link 构件 ──
  //
  // 构件 id 仍按 frame → area → link 的既有 memberCursor 顺序分配（不直接用
  // SAP Link 编号），并建立 Link 标签 → 构件 id 的映射。Link 属性通过
  // `LINK PROPERTY ASSIGNMENTS` 的 LinkProp 引用 v10 的 `linkPropertyId`。
  const linkConnectivity = useTable(parsed, used, 'CONNECTIVITY - LINK')
  const linkMemberIdByLabel = new Map<string, number>()
  let linkUnknownJoint = 0
  let linkJointsUnknown = 0
  let linkJointsInconsistent = 0
  let linksWithoutAssignment = 0
  let linksUnknownProperty = 0
  let oneJointLinks = 0
  for (const row of linkConnectivity?.rows ?? []) {
    const label = labelOf(row, 'Link')
    if (label === undefined || linkMemberIdByLabel.has(label)) continue
    const assignment = linkLibrary.assignments.get(label)
    const jointI = labelOf(row, 'JointI') ?? labelOf(row, 'Joint')
    const jointJ = labelOf(row, 'JointJ')
    const declaredKind = s2kLinkJointKindOf(assignment?.linkJoints)
    if (declaredKind === 'unknown') {
      linkJointsUnknown += 1
      collector.skip(
        'link-joints-unknown',
        'LINK PROPERTY ASSIGNMENTS 的 LinkJoints 不是 OneJoint / SingleJoint / TwoJoint；跳过该 Link（不按 TwoJoint 猜）。',
        `${label} (LinkJoints=${assignment?.linkJoints ?? ''})`,
      )
      continue
    }
    // LinkJoints 未写时按有没有 JointJ 判定；写了 TwoJoint 但 JointJ 为空按
    // 1-joint 处理并显式告警（源表不一致）。
    let kind: 'one' | 'two'
    if (declaredKind === undefined) {
      kind = jointJ === undefined ? 'one' : 'two'
    } else if (declaredKind === 'two' && jointJ === undefined) {
      kind = 'one'
      linkJointsInconsistent += 1
      collector.skip(
        'link-joints-inconsistent',
        'LinkJoints=TwoJoint 但 CONNECTIVITY - LINK 没有 JointJ；按 1-joint 落地 Link 导入（joints:[i] + linkGround）。',
        label,
      )
    } else {
      kind = declaredKind
    }

    if (
      assignment === undefined ||
      assignment.linkProp === undefined ||
      assignment.linkProp.trim() === '' ||
      assignment.linkProp.trim().toLowerCase() === 'none'
    ) {
      linksWithoutAssignment += 1
      collector.skip(
        'link-property-assignment-missing',
        'Link 没有可解析的属性赋值（LINK PROPERTY ASSIGNMENTS 缺行或 LinkProp 为空）；跳过该 Link。',
        label,
      )
      continue
    }
    const linkPropertyId = linkLibrary.linkPropertyIdByName.get(assignment.linkProp)
    if (linkPropertyId === undefined) {
      linksUnknownProperty += 1
      collector.skip(
        'link-property-unknown',
        'Link 引用的属性未导入（LinkType 不支持 / 属性定义缺失 / 参数不完整）；跳过该 Link。',
        `${label} → ${assignment.linkProp}`,
      )
      continue
    }

    let jointIds: number[]
    if (kind === 'one') {
      const singleLabel = jointI ?? jointJ
      const singleId = singleLabel === undefined ? undefined : jointIdByLabel.get(singleLabel)
      if (singleId === undefined) {
        linkUnknownJoint += 1
        collector.skip(
          'link-unknown-joint',
          '落地 Link 引用的节点不在 JOINT COORDINATES 里；跳过该 Link。',
          label,
        )
        continue
      }
      jointIds = [singleId]
      oneJointLinks += 1
    } else {
      const jointIdI = jointI === undefined ? undefined : jointIdByLabel.get(jointI)
      const jointIdJ = jointJ === undefined ? undefined : jointIdByLabel.get(jointJ)
      if (jointIdI === undefined || jointIdJ === undefined) {
        linkUnknownJoint += 1
        collector.skip(
          'link-unknown-joint',
          'Link 引用的节点不在 JOINT COORDINATES 里（导出表不完整）；跳过该 Link。',
          label,
        )
        continue
      }
      jointIds = [jointIdI, jointIdJ]
    }

    const beta = linkLibrary.betaByLink.get(label)
    const id = memberCursor
    memberCursor += 1
    const member: DocumentMemberV8 = {
      id,
      kind: 'link',
      // 名称带来源前缀（与 Frame / Area 一致），方便在树/表格里追溯回 s2k。
      name: `Link ${label}`,
      joints: jointIds,
      linkPropertyId,
      ...(kind === 'one' ? { linkGround: true } : {}),
      ...(beta === undefined || beta === 0 ? {} : { beta }),
    }
    members.push(member)
    linkMemberIdByLabel.set(label, id)
  }
  if (linkUnknownJoint > 0) {
    collector.warn(
      'link-unknown-joint',
      `${linkUnknownJoint} 根 Link 引用的节点不在 JOINT COORDINATES 里；未导入。`,
      'links',
    )
  }
  if (linkJointsUnknown > 0) {
    collector.warn(
      'link-joints-unknown',
      `${linkJointsUnknown} 根 Link 的 LinkJoints 值不是 OneJoint / SingleJoint / TwoJoint；未导入（不按 TwoJoint 猜）。`,
      'links',
    )
  }
  if (linkJointsInconsistent > 0) {
    collector.warn(
      'link-joints-inconsistent',
      `${linkJointsInconsistent} 根 Link 声明 TwoJoint 但缺少 JointJ；已按 1-joint 落地 Link 导入，请核对源表。`,
      'links',
    )
  }
  if (linksWithoutAssignment > 0) {
    collector.warn(
      'link-property-assignment-missing',
      `${linksWithoutAssignment} 根 Link 没有可解析的属性赋值（LINK PROPERTY ASSIGNMENTS 缺行或 LinkProp 为空）；未导入。`,
      'links',
    )
  }
  if (linksUnknownProperty > 0) {
    collector.warn(
      'link-property-unknown',
      `${linksUnknownProperty} 根 Link 引用的属性未导入（LinkType 不支持 / 属性定义缺失 / 参数不完整）；未导入。`,
      'links',
    )
  }

  // ── 支座（ADR-0057：支座是节点属性，JOINT RESTRAINT 直接写 joints[].support） ──
  //
  // 同一 joint 多行按掩码**并集**合并：SAP 里同一条约束可以分多行写，逐位取并
  // 与"把每一行的约束都加上"等价。v7 一个节点至多一条支座，因此不存在"同节点
  // 两条支座"的状态。
  const restraintTable = useTable(parsed, used, 'JOINT RESTRAINT ASSIGNMENTS')
  const supportByJoint = new Map<number, { mask: number }>()
  let supportsUnknownJoint = 0
  let supportsEmpty = 0
  let supportsMerged = 0
  const supportCodes: readonly (readonly [string, number])[] = [
    ['U1', 0b000001],
    ['U2', 0b000010],
    ['U3', 0b000100],
    ['R1', 0b001000],
    ['R2', 0b010000],
    ['R3', 0b100000],
  ]
  for (const row of restraintTable?.rows ?? []) {
    const label = labelOf(row, 'Joint')
    if (label === undefined) continue
    let mask = 0
    for (const [key, bit] of supportCodes) {
      if (boolField(row, key)) mask |= bit
    }
    if (mask === 0) {
      supportsEmpty += 1
      collector.skip('support-empty', '节点的 U1…R3 全是 No（没有约束自由度）；跳过该支座。', label)
      continue
    }
    const jointId = jointIdByLabel.get(label)
    if (jointId === undefined) {
      supportsUnknownJoint += 1
      collector.skip('support-unknown-joint', '支座引用的节点不在 JOINT COORDINATES 里；跳过该支座。', label)
      continue
    }
    const existing = supportByJoint.get(jointId)
    if (existing !== undefined) {
      if (existing.mask !== mask) supportsMerged += 1
      existing.mask |= mask
      continue
    }
    supportByJoint.set(jointId, { mask })
  }
  // 写回节点属性：不再有独立支座数组，也没有支座 id。
  const jointsWithSupports: Joint[] =
    supportByJoint.size === 0
      ? joints
      : joints.map((joint) => {
          const entry = supportByJoint.get(joint.id)
          if (entry === undefined) return joint
          return { ...joint, support: { preset: 'custom', fixed: entry.mask } }
        })
  if (supportsUnknownJoint > 0) {
    collector.warn('support-unknown-joint', `${supportsUnknownJoint} 个支座引用的节点不存在；未导入。`, 'joints')
  }
  if (supportsEmpty > 0) collector.warn('support-empty', `${supportsEmpty} 个支座没有任何约束自由度；未导入。`, 'joints')
  if (supportsMerged > 0) {
    collector.warn(
      'support-mask-merged',
      `${supportsMerged} 组重复节点（同坐标多个 joint）上的支座掩码不同，已按并集合并为一个支座。` +
        '（v7 支座是节点属性：同坐标节点在导入时已经吸附成同一个 joint，一个节点至多一条支座。）',
      'joints',
    )
  }

  // ── 节点力 ──
  const jointLoads = useTable(parsed, used, 'JOINT LOADS - FORCE')
  /**
   * 节点力累加器：同一物理节点 + 同一荷载样式的多条声明**求和**（SAP 的语义是
   * 叠加；不求和就会得到"看起来正常、偏小"的结果）。最后再按"至少一个非零分量"
   * 组建成 `NodalLoadV7`——分量全零的荷载没有物理意义，校验器也不接受。
   */
  interface NodalAccumulator {
    readonly joint: number
    fx: number
    fy: number
    fz: number
    mx: number
    my: number
    mz: number
  }
  const nodalByKey = new Map<string, NodalAccumulator>()
  let jointLoadsUnknownJoint = 0
  let jointLoadsCoordSys = 0
  let jointLoadsZero = 0
  const forceField = (row: S2kRow, key: string): number => {
    const value = numberField(row, key)
    return finite(value) ? value * scale.forceToN : 0
  }
  const momentField = (row: S2kRow, key: string): number => {
    const value = numberField(row, key)
    return finite(value) ? value * scale.momentToNm : 0
  }
  for (const row of jointLoads?.rows ?? []) {
    const joint = labelOf(row, 'Joint')
    if (joint === undefined) continue
    const patternName = labelOf(row, 'LoadPat')
    const patternId = patternName === undefined ? undefined : patternIdByName.get(patternName)
    if (patternId === undefined) {
      collector.skip(
        'load-unknown-pattern',
        '荷载引用的荷载样式不在 LOAD PATTERN DEFINITIONS 里（或该样式未导入）；跳过该条荷载。',
        `${joint} → ${patternName ?? '?'}`,
      )
      continue
    }
    const coordSys = (labelOf(row, 'CoordSys') ?? 'GLOBAL').toUpperCase()
    if (coordSys !== 'GLOBAL') {
      jointLoadsCoordSys += 1
      collector.skip('joint-load-coordsys', '节点力只支持 GLOBAL 坐标系；其它坐标系本期不导入。', joint)
      continue
    }
    const jointId = jointIdByLabel.get(joint)
    if (jointId === undefined) {
      jointLoadsUnknownJoint += 1
      collector.skip('joint-load-unknown-joint', '节点力引用的节点不存在；跳过。', joint)
      continue
    }
    const add = {
      fx: forceField(row, 'F1'),
      fy: forceField(row, 'F2'),
      fz: forceField(row, 'F3'),
      mx: momentField(row, 'M1'),
      my: momentField(row, 'M2'),
      mz: momentField(row, 'M3'),
    }
    if (add.fx === 0 && add.fy === 0 && add.fz === 0 && add.mx === 0 && add.my === 0 && add.mz === 0) {
      jointLoadsZero += 1
      collector.skip('joint-load-zero', '节点力的六个分量全为 0；跳过。', joint)
      continue
    }
    const key = `${patternId}|${jointId}`
    const existing = nodalByKey.get(key)
    if (existing !== undefined) {
      existing.fx += add.fx
      existing.fy += add.fy
      existing.fz += add.fz
      existing.mx += add.mx
      existing.my += add.my
      existing.mz += add.mz
      continue
    }
    nodalByKey.set(key, { joint: jointId, ...add })
  }
  if (jointLoadsUnknownJoint > 0) {
    collector.warn('joint-load-unknown-joint', `${jointLoadsUnknownJoint} 条节点力引用的节点不存在；未导入。`, 'loads')
  }
  if (jointLoadsCoordSys > 0) {
    collector.warn('joint-load-coordsys', `${jointLoadsCoordSys} 条节点力不是 GLOBAL 坐标系；未导入。`, 'loads')
  }
  if (jointLoadsZero > 0) collector.warn('joint-load-zero', `${jointLoadsZero} 条节点力全为 0；未导入。`, 'loads')

  let loadCount = 0
  for (const [key, accumulator] of nodalByKey) {
    // 求和后可能互相抵消回 0：这种"两条方向相反的荷载"不写进文档。
    if (
      accumulator.fx === 0 &&
      accumulator.fy === 0 &&
      accumulator.fz === 0 &&
      accumulator.mx === 0 &&
      accumulator.my === 0 &&
      accumulator.mz === 0
    ) {
      continue
    }
    const patternId = Number(key.split('|')[0])
    const bucket = patternLoads.get(patternId)
    if (bucket === undefined) continue
    const load: NodalLoadV7 = {
      kind: 'nodal',
      joint: accumulator.joint,
      components: {
        ...(accumulator.fx === 0 ? {} : { fx: accumulator.fx }),
        ...(accumulator.fy === 0 ? {} : { fy: accumulator.fy }),
        ...(accumulator.fz === 0 ? {} : { fz: accumulator.fz }),
        ...(accumulator.mx === 0 ? {} : { mx: accumulator.mx }),
        ...(accumulator.my === 0 ? {} : { my: accumulator.my }),
        ...(accumulator.mz === 0 ? {} : { mz: accumulator.mz }),
      },
    }
    bucket.push(load)
    loadCount += 1
  }

  // ── 框架分布荷载 ──
  const frameLoads = useTable(parsed, used, 'FRAME LOADS - DISTRIBUTED')
  let frameLoadPartial = 0
  let frameLoadAxial = 0
  let frameLoadUnknownFrame = 0
  let frameLoadType = 0
  let frameLoadCoordSys = 0
  for (const row of frameLoads?.rows ?? []) {
    const frameLabel = labelOf(row, 'Frame')
    if (frameLabel === undefined) continue
    const patternName = labelOf(row, 'LoadPat')
    const patternId = patternName === undefined ? undefined : patternIdByName.get(patternName)
    if (patternId === undefined) {
      collector.skip(
        'load-unknown-pattern',
        '荷载引用的荷载样式不在 LOAD PATTERN DEFINITIONS 里（或该样式未导入）；跳过该条荷载。',
        `${frameLabel} → ${patternName ?? '?'}`,
      )
      continue
    }
    const geometry = frameGeometryByLabel.get(frameLabel)
    if (geometry === undefined) {
      frameLoadUnknownFrame += 1
      collector.skip('frame-load-unknown-frame', '分布荷载引用的框架没有导入（几何缺失）；跳过。', frameLabel)
      continue
    }
    const type = (labelOf(row, 'Type') ?? 'Force').toUpperCase()
    if (type !== 'FORCE') {
      frameLoadType += 1
      collector.skip('frame-load-type', '框架分布荷载只支持 Type=Force；位移型 / 其它类型本期不导入。', frameLabel)
      continue
    }
    const distType = (labelOf(row, 'DistType') ?? '').toUpperCase()
    const relA = numberField(row, 'RelDistA')
    const relB = numberField(row, 'RelDistB')
    if (distType !== 'RELDIST' || !toleranceZero(relA, 0) || !toleranceZero(relB, 1)) {
      frameLoadPartial += 1
      collector.skip(
        'frame-load-partial',
        '框架分布荷载只支持全跨（DistType=RelDist 且 RelDistA=0 / RelDistB=1）；部分长度本期不导入（不静默截断）。',
        frameLabel,
      )
      continue
    }
    const qA = numberField(row, 'FOverLA')
    const qB = numberField(row, 'FOverLB')
    if (!finite(qA) || !finite(qB)) {
      frameLoadType += 1
      collector.skip('frame-load-type', '框架分布荷载缺少有效的 FOverLA / FOverLB；跳过。', frameLabel)
      continue
    }
    const direction = frameLoadDirection(row)
    if (direction === undefined) {
      frameLoadCoordSys += 1
      collector.skip(
        'frame-load-direction',
        '框架分布荷载的方向不是 Gravity / 全局轴 / 本地 2·3 轴；本期不导入。',
        frameLabel,
      )
      continue
    }
    const qAN = qA * scale.lineLoadToNm
    const qBN = qB * scale.lineLoadToNm
    const bucket = patternLoads.get(patternId)
    if (bucket === undefined) continue
    if (qAN === 0 && qBN === 0) continue
    if (direction.kind === 'gravity') {
      // SAP 的 `Dir=Gravity` 是**沿世界重力方向的集度**（正值向下）；文档层的
      // `direction: 'gravity'` 同口径（q > 0 向下），所以直接转写、不再折成
      // 全局 −Z 向量再投影到局部轴。
      //
      // 这条路径对竖杆 / 斜杆同样成立：重力在杆轴上的分量由派生层拆成
      // **等效端节点力**（IR `equivalentLoads` 记录），导入阶段不再整条跳过。
      // 旧行为（`global-Z` + 负 q）会把方向信息伪装成全局 Z，竖杆只能丢弃；
      // 现在方向本身携带"向下"，往返也回到 `gravity`。
      bucket.push(lineLoad(geometry.memberId, 'gravity', qAN, qBN))
      loadCount += 1
      continue
    }
    const axes = frameAxes(geometry.p1, geometry.p2)
    let unit: Vector3
    if (direction.kind === 'global') {
      // 全局方向：直接投影到几何轴，**不**旋转 beta（见文件头）。
      unit = direction.vector
    } else {
      unit = sapDirectionInBio(direction.axis, axes, geometry.beta)
    }
    const alongU = (value: number): number => value * (unit[0] * axes.u[0] + unit[1] * axes.u[1] + unit[2] * axes.u[2])
    const quMax = Math.max(Math.abs(alongU(qAN)), Math.abs(alongU(qBN)))
    const qMax = Math.max(Math.abs(qAN), Math.abs(qBN))
    if (quMax > 1e-9 * qMax) {
      frameLoadAxial += 1
      collector.skip(
        'frame-load-axial',
        '该分布荷载包含沿杆轴的分量（非 Gravity 的全局方向投射到竖杆 / 斜杆，或 Local 1），' +
          '当前求解路径仅接入局部 v/w 分布荷载；整条荷载未导入，不静默丢分量。改用 Dir=Gravity 可导入（轴向分量按等效端节点力施加）。',
        frameLabel,
      )
      continue
    }
    const dotV =
      unit[0] * axes.v[0] + unit[1] * axes.v[1] + unit[2] * axes.v[2]
    const dotW =
      unit[0] * axes.w[0] + unit[1] * axes.w[1] + unit[2] * axes.w[2]
    const qvA = qAN * dotV
    const qvB = qBN * dotV
    const qwA = qAN * dotW
    const qwB = qBN * dotW
    // 分量阈值按**相对量级**取：单位向量点积的浮点尾差（~1e-17）不该生成
    // 一条 q≈0 的线荷载——那会让"荷载条数"虚高，也会给求解器送去无意义的
    // 零荷载。
    const componentEps = 1e-12 * qMax
    if (Math.abs(qvA) > componentEps || Math.abs(qvB) > componentEps) {
      bucket.push(lineLoad(geometry.memberId, 'local-v', qvA, qvB))
      loadCount += 1
    }
    if (Math.abs(qwA) > componentEps || Math.abs(qwB) > componentEps) {
      bucket.push(lineLoad(geometry.memberId, 'local-w', qwA, qwB))
      loadCount += 1
    }
  }
  if (frameLoadPartial > 0) {
    collector.warn(
      'frame-load-partial',
      `${frameLoadPartial} 条框架分布荷载只覆盖部分长度（RelDistA/B 不是 0/1）；未导入（不静默截断）。` +
        '需要的话请在 SAP 里把它拆成两段全跨荷载后重新导出。',
      'loads',
    )
  }
  if (frameLoadAxial > 0) {
    collector.warn(
      'frame-load-axial',
      `${frameLoadAxial} 条框架分布荷载含轴向分量（非 Gravity 的全局方向投射到竖杆 / 斜杆，或 Local 1）；` +
        '当前求解路径仅接入局部 v/w，整条未导入。改用 Dir=Gravity 可导入（轴向分量由派生层按等效端节点力施加）。',
      'loads',
    )
  }
  if (frameLoadUnknownFrame > 0) {
    collector.warn('frame-load-unknown-frame', `${frameLoadUnknownFrame} 条分布荷载引用的框架未导入；未导入。`, 'loads')
  }
  if (frameLoadType > 0) {
    collector.warn('frame-load-type', `${frameLoadType} 条框架分布荷载的类型 / 数值不受支持；未导入。`, 'loads')
  }
  if (frameLoadCoordSys > 0) {
    collector.warn('frame-load-direction', `${frameLoadCoordSys} 条框架分布荷载的方向不受支持；未导入。`, 'loads')
  }

  // ── 面荷载：壳均布 + 导荷到框架（SAP 的 Uniform to Frame）──
  const surfaceByKey = new Map<
    string,
    {
      member: number
      direction: 'global-Z' | 'local-w' | 'gravity'
      q: number
      transfer?: SurfaceLoadTransfer
    }
  >()
  let areaLoadUnsupported = 0
  let areaLoadUnknownArea = 0
  let areaLoadDistributionUnsupported = 0
  const areaLoadTables: readonly (readonly [string, 'shell' | 'frames'])[] = [
    ['AREA LOADS - UNIFORM', 'shell'],
    ['AREA LOADS - UNIFORM TO FRAME', 'frames'],
  ]
  for (const [tableName, target] of areaLoadTables) {
    const table = useTable(parsed, used, tableName)
    for (const row of table?.rows ?? []) {
      const areaLabel = labelOf(row, 'Area')
      if (areaLabel === undefined) continue
      const patternName = labelOf(row, 'LoadPat')
      const patternId = patternName === undefined ? undefined : patternIdByName.get(patternName)
      if (patternId === undefined) {
        collector.skip(
          'load-unknown-pattern',
          '荷载引用的荷载样式不在 LOAD PATTERN DEFINITIONS 里（或该样式未导入）；跳过该条荷载。',
          `${areaLabel} → ${patternName ?? '?'}`,
        )
        continue
      }
      const memberId = memberIdByAreaLabel.get(areaLabel)
      if (memberId === undefined) {
        areaLoadUnknownArea += 1
        collector.skip('area-load-unknown-area', '面荷载引用的面没有导入；跳过。', areaLabel)
        continue
      }
      const coordSys = (labelOf(row, 'CoordSys') ?? 'GLOBAL').toUpperCase()
      const dir = (labelOf(row, 'Dir') ?? '').trim().toLowerCase()
      const value = numberField(row, 'UnifLoad')
      if (!finite(value) || value === 0) {
        areaLoadUnsupported += 1
        collector.skip('area-load-unsupported', '面荷载的数值缺失或为 0；跳过。', areaLabel)
        continue
      }
      let direction: 'global-Z' | 'local-w' | 'gravity' | undefined
      let q = 0
      if (dir === 'gravity') {
        // SAP 的 Gravity 是**沿世界重力方向的集度**（正值向下），文档层
        // `direction: 'gravity'` 同口径（q > 0 向下），直接转写。
        // 不再伪装成 `global-Z` + 负 q：那样竖墙上的 gravity 会因"法向投影为 0"
        // 在派生期失败，而重力在竖墙面内是真实存在的面内牵引。
        direction = 'gravity'
        q = value * scale.surfaceLoadToNm2
      } else if (coordSys === 'LOCAL' && dir === '3') {
        direction = 'local-w'
        q = value * scale.surfaceLoadToNm2
      }
      if (direction === undefined) {
        areaLoadUnsupported += 1
        collector.skip(
          'area-load-unsupported',
          '面荷载只支持 Dir=Gravity（世界重力方向）与 Local 3（局部法向）；其它方向本期不导入。',
          areaLabel,
        )
        continue
      }
      let transfer: SurfaceLoadTransfer | undefined
      if (target === 'frames') {
        const rawDistribution = (labelOf(row, 'DistType') ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '')
        let distribution: SurfaceLoadDistribution
        if (rawDistribution === '' || rawDistribution === 'auto') {
          distribution = 'auto'
        } else if (rawDistribution === 'oneway' || rawDistribution === '1') {
          distribution = 'one-way'
        } else if (rawDistribution === 'twoway' || rawDistribution === '2') {
          distribution = 'two-way'
        } else {
          areaLoadDistributionUnsupported += 1
          collector.skip(
            'area-load-distribution-unsupported',
            `面的导荷类型 DistType='${labelOf(row, 'DistType') ?? ''}' 不受支持（支持 One way / Two way）；未导入。`,
            areaLabel,
          )
          continue
        }
        transfer = { target: 'frames', distribution }
      }
      const key = `${patternId}|${memberId}|${direction}|${
        transfer === undefined ? 'shell' : `frames|${transfer.distribution ?? 'auto'}`
      }`
      const existing = surfaceByKey.get(key)
      if (existing !== undefined) {
        existing.q += q
        continue
      }
      surfaceByKey.set(key, {
        member: memberId,
        direction,
        q,
        ...(transfer === undefined ? {} : { transfer }),
      })
    }
  }
  for (const [key, accumulator] of surfaceByKey) {
    // 求和后为 0 = 同一样式上正反两条等值荷载；不写进文档。
    if (accumulator.q === 0) continue
    const patternId = Number(key.split('|')[0])
    const bucket = patternLoads.get(patternId)
    if (bucket === undefined) continue
    const load: SurfaceLoad = {
      kind: 'surface',
      member: accumulator.member,
      direction: accumulator.direction,
      q: accumulator.q,
      ...(accumulator.transfer === undefined ? {} : { transfer: accumulator.transfer }),
    }
    bucket.push(load)
    loadCount += 1
  }
  if (areaLoadUnsupported > 0) {
    collector.warn(
      'area-load-unsupported',
      `${areaLoadUnsupported} 条面荷载的方向 / 数值不受支持（只支持 Gravity 与 Local 3）；未导入。`,
      'loads',
    )
  }
  if (areaLoadDistributionUnsupported > 0) {
    collector.warn(
      'area-load-distribution-unsupported',
      `${areaLoadDistributionUnsupported} 条面的导荷类型 DistType 不受支持（只支持 One way / Two way）；未导入。`,
      'loads',
    )
  }
  if (areaLoadUnknownArea > 0) {
    collector.warn('area-load-unknown-area', `${areaLoadUnknownArea} 条面荷载引用的面未导入；未导入。`, 'loads')
  }

  // 把荷载写回样式（保持样式顺序与 id）。
  const finalPatterns: LoadPatternV7[] = patterns.map((pattern) => ({
    ...pattern,
    loads: patternLoads.get(pattern.id) ?? [],
  }))

  // ── 编组（GROUPS 1 定义 + GROUPS 2 Frame/Area/Joint 归属）──
  const groupDefinition = useTable(parsed, used, 'GROUPS 1')
  const groupAssignments = useTable(parsed, used, 'GROUPS 2')
  const knownGroupNames = new Set<string>()
  for (const row of groupDefinition?.rows ?? []) {
    const name = labelOf(row, 'GroupName')
    if (name !== undefined) knownGroupNames.add(name)
  }
  const groupMembers = new Map<string, Set<number>>()
  const groupJointMembers = new Map<string, Set<number>>()
  let groupOtherAssignments = 0
  let groupMissingAssignments = 0
  for (const row of groupAssignments?.rows ?? []) {
    const groupName = labelOf(row, 'GroupName')
    if (groupName === undefined) continue
    const objectType = (labelOf(row, 'ObjectType') ?? '').toUpperCase()
    const objectLabel = labelOf(row, 'ObjectLabel')
    if (objectType === 'JOINT') {
      if (objectLabel === undefined) continue
      const jointId = jointIdByLabel.get(objectLabel)
      if (jointId === undefined) {
        groupMissingAssignments += 1
        continue
      }
      let set = groupJointMembers.get(groupName)
      if (set === undefined) {
        set = new Set()
        groupJointMembers.set(groupName, set)
      }
      set.add(jointId)
      continue
    }
    if (objectType !== 'FRAME' && objectType !== 'AREA') {
      groupOtherAssignments += 1
      continue
    }
    if (objectLabel === undefined) continue
    const memberId =
      objectType === 'FRAME'
        ? memberIdByFrameLabel.get(objectLabel)
        : memberIdByAreaLabel.get(objectLabel)
    if (memberId === undefined) {
      groupMissingAssignments += 1
      continue
    }
    let set = groupMembers.get(groupName)
    if (set === undefined) {
      set = new Set()
      groupMembers.set(groupName, set)
    }
    set.add(memberId)
  }
  const groups: GroupV7[] = []
  const groupIdByName = new Map<string, number>()
  const groupNames = new Set<string>([...groupMembers.keys(), ...groupJointMembers.keys()])
  for (const name of [...groupNames].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))) {
    const memberSet = groupMembers.get(name) ?? new Set<number>()
    const jointSet = groupJointMembers.get(name)
    if (memberSet.size === 0 && (jointSet === undefined || jointSet.size === 0)) continue
    const id = groups.length + 1
    const group: GroupV7 = {
      id,
      // 通用编组（ADR-0035）的 kind 是自由标签；`s2k` 标明来源，便于用户区分
      // 手工编组与导入编组。核心 / 派生都不解释它。
      kind: 's2k',
      name,
      membership: 'explicit',
      ...(jointSet === undefined
        ? {}
        : { jointIds: [...jointSet].sort((left, right) => left - right) }),
      attributes: {},
    }
    groups.push(group)
    groupIdByName.set(name, id)
  }
  // 成员挂对象侧（单一真相源）：去重升序写 `groupIds`。
  const groupIdsByMember = new Map<number, number[]>()
  for (const [name, memberSet] of groupMembers) {
    const groupId = groupIdByName.get(name)
    if (groupId === undefined) continue
    for (const memberId of memberSet) {
      const list = groupIdsByMember.get(memberId)
      if (list === undefined) groupIdsByMember.set(memberId, [groupId])
      else list.push(groupId)
    }
  }
  const membersWithGroups: DocumentMemberV8[] = members.map((member) => {
    const ids = groupIdsByMember.get(member.id)
    if (ids === undefined) return member
    const sorted = [...new Set(ids)].sort((left, right) => left - right)
    return { ...member, groupIds: sorted }
  })
  if (groupOtherAssignments > 0) {
    collector.skipMany(
      'group-other-not-imported',
      groupOtherAssignments,
      'GROUPS 2 里 Frame / Area / Joint 之外的成员（Link / Solid / Cable 等）本期不导入。',
      [],
    )
  }
  if (groupMissingAssignments > 0) {
    collector.warn(
      'group-member-missing',
      `${groupMissingAssignments} 条编组成员指向未导入的构件（被跳过 / 不在连通表里）；已忽略。`,
      'groups',
    )
  }
  // GROUPS 1 里没有成员的定义不建空组（SAP 的 ALL 等自动组也这样处理）。
  const unusedGroupNames = [...knownGroupNames].filter((name) => !groupIdByName.has(name))
  if (unusedGroupNames.length > 0) {
    collector.warn(
      'group-empty-not-imported',
      `${unusedGroupNames.length} 个编组在 GROUPS 2 里没有可导入的 Frame / Area / Joint 成员（含 SAP 的自动组 ALL），未建空组：` +
        `${unusedGroupNames.slice(0, 5).join('、')}${unusedGroupNames.length > 5 ? '…' : ''}。`,
      'groups',
    )
  }

  // ── 不导入的表（计数 + 示例，不静默）──
  countTableSkip(parsed, collector, 'LOAD CASE DEFINITIONS', 'load-case-not-imported', '工况', 'LoadCase')
  countTableSkip(parsed, collector, 'COMBINATION DEFINITIONS', 'combination-not-imported', '荷载组合', 'ComboName')
  countTableSkip(parsed, collector, 'CONSTRAINT DEFINITIONS - DIAPHRAGM', 'diaphragm-not-imported', '隔板约束', 'Constraint')
  countTableSkip(parsed, collector, 'CABLE SECTION DEFINITIONS', 'cable-not-imported', '索截面', 'CableSect')
  countTableSkip(parsed, collector, 'TENDON SECTION DEFINITIONS', 'tendon-not-imported', '腱截面', 'TendonSect')
  countTableSkip(parsed, collector, 'GROUPS 3', 'group-mass-not-imported', '编组的质量 / 重量', 'GroupName')
  countTableSkip(parsed, collector, 'SOLID PROPERTY DEFINITIONS', 'solid-not-imported', '实体属性', 'SolidProp')
  const overwrite = s2kTableOf(parsed, 'OVERWRITES - STEEL DESIGN')
  if (overwrite !== undefined && overwrite.rows.length > 0) {
    collector.skipMany(
      'design-data-not-imported',
      overwrite.rows.length,
      '设计属性 / 覆盖项（Steel Design Overwrites 等）本期不导入；结构与荷载照常导入，设计参数需要在本程序里重新设置。',
      [],
    )
  }

  // ── 缺表 / 未知表 ──
  const missing: string[] = []
  const expect = (name: string, condition: boolean): void => {
    if (condition && s2kTableOf(parsed, name) === undefined) missing.push(name)
  }
  expect('JOINT COORDINATES', members.length > 0)
  expect('MATERIAL PROPERTIES 01', members.length > 0)
  expect('FRAME SECTION PROPERTIES 01', members.some((member) => member.kind === 'frame'))
  expect('FRAME SECTION ASSIGNMENTS', members.some((member) => member.kind === 'frame'))
  expect('AREA SECTION PROPERTIES', members.some((member) => member.kind === 'surface'))
  expect('AREA SECTION ASSIGNMENTS', members.some((member) => member.kind === 'surface'))
  expect('CONNECTIVITY - LINK', linkLibrary.assignments.size > 0 && linkConnectivity === undefined)
  expect(
    'LINK PROPERTY ASSIGNMENTS',
    linkConnectivity !== undefined && linkConnectivity.rows.length > 0,
  )
  expect(
    'LINK PROPERTY DEFINITIONS 01',
    linkConnectivity !== undefined && linkConnectivity.rows.length > 0,
  )
  expect('LOAD PATTERN DEFINITIONS', true)
  for (const name of missing) {
    collector.warn(
      's2k-table-missing',
      `文件缺少 ${name} 表：对应的数据无法导入（文件可能是"只导出部分表"的 s2k）。`,
      'tables',
    )
  }
  const unknownTables: string[] = []
  for (const [key, table] of parsed.tables) {
    if (RECOGNIZED_TABLE_PREFIXES.some((prefix) => key.startsWith(prefix))) continue
    unknownTables.push(table.name)
  }
  if (unknownTables.length > 0) {
    collector.warn(
      's2k-table-unknown',
      `${unknownTables.length} 个表名不在已知清单里，已忽略：` +
        `${unknownTables.slice(0, 5).join('、')}${unknownTables.length > 5 ? '…' : ''}。` +
        '（不影响已知表的导入；如果里面有需要的数据，请报告表名。）',
      'tables',
    )
  }

  // ── 文档 ──
  const frameSections = sectionBuild.frameSections
  const surfaceSections = sectionBuild.surfaceSections
  const maxId = maxEntityId([
    // v8 的截面 / 材料 id 是字符串，不参与数字 id 水位线。
    membersWithGroups.map((member) => member.id),
    finalPatterns.map((pattern) => pattern.id),
    groups.map((group) => group.id),
    [],
  ])
  // 非共面四角面拆成两个三角面（ADR-0077 对翘曲面导荷 fail-closed 的官方建议即“拆成三角形”）：
  // 在文档/荷载/编组全部按原 Area label 组装完后再做，原构件 id 不变（保留为三角面 A），
  // 新三角面 B 追加新 id 并同步复制同压力 `q` 的面荷载与 `groupIds`，因此不改变任何既有
  // 构件编号，也不会让后续创建工况引用这些面导荷载时触发 `surface-transfer-face-warped`。
  const triangulation = triangulateWarpedSurfaceMembers(
    membersWithGroups,
    finalPatterns,
    jointsWithSupports,
    maxId + 1,
  )
  if (triangulation.triangulatedCount > 0) {
    collector.warn(
      'area-warped-quad-triangulated',
      `${triangulation.triangulatedCount} 个非共面四角面（最大离面距离约 ${triangulation.maxOffPlane.toExponential(2)} m）` +
        `已沿较平滑的对角线拆成 2 个三角面导入（原构件 id 保留为第一个三角面，新追加 ${triangulation.triangulatedCount} 个三角面构件，` +
        `id 从 ${maxId + 1} 起，继承同一面截面与编组；相关 ${triangulation.addedLoadCount} 条压力面荷载已按同一 q 值复制到新三角面，总压力不变）。` +
        '原因：通用导荷对翘曲四边形无唯一平面定义而硬拒绝，三角面三点恒共面可直接导荷。若希望保持四角网格请在 SAP 中先剖分。',
      'areas',
    )
  }
  const documentName = documentNameOf(parsed, options.name)
  const document: ProjectDocumentV8 = {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: documentName,
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: options.specializations === undefined ? [] : [...options.specializations],
    codes: options.codes === undefined ? [] : [...options.codes],
    nextId: triangulation.nextId,
    nextJointId,
    joints: jointsWithSupports,
    members: triangulation.members,
    frameSections,
    surfaceSections,
    solidSections: [],
    cableSections: [],
    materials: materialBuild.definitions,
    groups,
    patterns: triangulation.patterns,
    loadCases: [],
    loadCombinations: [],
    ...(linkLibrary.linkProperties.length === 0
      ? {}
      : { linkProperties: linkLibrary.linkProperties }),
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }

  const frames = framesCount(triangulation.members)
  const importedAreas = triangulation.members.filter((member) => member.kind === 'surface').length
  if (membersWithGroups.length === 0) {
    throw new S2kPlanError(
      's2k-nothing-to-import',
      '文件里没有任何可导入的构件：需要 JOINT COORDINATES 与 CONNECTIVITY - FRAME / AREA / LINK，' +
        '且节点坐标、截面等能被解析。请检查导出时是否勾选了这些表。',
      'file',
    )
  }

  // ── 报告 ──
  const bbox = bboxOf(joints)
  const notes: string[] = [
    '文档一律 SI（米 / N / Pa）；数值已按 CurrUnits 换算。',
    '这是一次整份替换：候选文档使用新 guid，导入不会与当前模型合并；Ctrl+Z 一步回到导入前的文档。',
    '节点坐标按 1 µm 吸附成 v7 joints：同一坐标的多条源 joint 合并为一个（counts.mergedPoints 显式计数），构件 / 支座 / 荷载都接到合并后的 joint。',
    'Link 构件按 CONNECTIVITY - LINK + LINK PROPERTY ASSIGNMENTS 导入，属性写入 v10 的 linkProperties / linkPropertyId；1-joint（OneJoint / SingleJoint）Link 写 joints:[i] + linkGround:true。',
    '工况 / 组合 / 隔板 / 索 / 腱 / 设计属性不在本期范围（见 skipped 明细）。',
  ]
  if (oneJointLinks > 0) {
    notes.push(
      `${oneJointLinks} 根 1-joint（落地）Link 已按 joints:[i] + linkGround:true 导入；其局部轴缺省为全局轴（或在 LINK LOCAL AXES ASSIGNMENTS 1 给出 Angle 时按 beta 旋转）。`,
    )
  }
  if (groups.length > 0) {
    notes.push(
      '编组按 GROUPS 2 的 Frame / Area / Joint 成员建立（explicit，kind=s2k）；' +
        'Joint 成员写 v7 的 group.jointIds。',
    )
  }
  if (triangulation.triangulatedCount > 0) {
    notes.push(
      `${triangulation.triangulatedCount} 个非共面四角面已拆成 ${triangulation.triangulatedCount * 2} 个三角面（counts.areas/members 含拆分后的三角面数）；` +
        '面截面与编组同步继承，压力面荷载同 q 值作用于两个三角面。',
    )
  }

  const report: S2kImportReport = {
    source: parsed.source,
    units: scale.units.raw,
    counts: {
      joints: sourceJoints.length,
      documentJoints,
      mergedPoints,
      frames,
      areas: importedAreas,
      members: triangulation.members.length,
      materials: materialBuild.definitions.length,
      frameSections: frameSections.length,
      surfaceSections: surfaceSections.length,
      // 语义：带支座节点数（支座不再是独立实体）。
      supports: supportByJoint.size,
      patterns: triangulation.patterns.length,
      loads: loadCount + triangulation.addedLoadCount,
      groups: groups.length,
    },
    ...(bbox === undefined ? {} : { bbox }),
    tables: {
      total: parsed.tables.size,
      used: [...used].sort(),
      missing,
    },
    warnings: collector.warnings,
    skipped: collector.skipped(),
    notes,
  }
  return { document, report }
}

/* ───────────────────────── 计划辅助（内部） ───────────────────────── */

/** 已知表名前缀：不在清单里的表会报 `s2k-table-unknown`。 */
const RECOGNIZED_TABLE_PREFIXES: readonly string[] = [
  'PROGRAM CONTROL',
  'ACTIVE DEGREES OF FREEDOM',
  'ANALYSIS OPTIONS',
  'COORDINATE SYSTEMS',
  'GRID LINES',
  'MATERIAL PROPERTIES',
  'FRAME SECTION PROPERTIES',
  'AREA SECTION PROPERTIES',
  'AREA SECTION PROPERTY',
  'SOLID PROPERTY DEFINITIONS',
  'LINK PROPERTY DEFINITIONS',
  'LINK PROPERTY ASSIGNMENTS',
  'LINK FREQUENCY DEPENDENT PROPERTIES',
  'LINK LOCAL AXES ASSIGNMENTS',
  'SECTION DESIGNER PROPERTIES',
  'CABLE SECTION DEFINITIONS',
  'TENDON SECTION DEFINITIONS',
  'REBAR SIZES',
  'LOAD PATTERN DEFINITIONS',
  'AUTO WAVE',
  'FUNCTION -',
  'CONSTRAINT DEFINITIONS',
  'GROUPS',
  'JOINT PATTERN DEFINITIONS',
  'MASS SOURCE',
  'LOAD CASE DEFINITIONS',
  'CASE -',
  'COMBINATION DEFINITIONS',
  'AUTO COMBINATION',
  'JOINT COORDINATES',
  'CONNECTIVITY -',
  'JOINT CONSTRAINT ASSIGNMENTS',
  'JOINT RESTRAINT ASSIGNMENTS',
  'JOINT LOADS -',
  'FRAME SECTION ASSIGNMENTS',
  'FRAME RELEASE ASSIGNMENTS',
  'FRAME LOCAL AXES ASSIGNMENTS',
  'FRAME OUTPUT STATION ASSIGNMENTS',
  'FRAME AUTO MESH ASSIGNMENTS',
  'FRAME LOAD TRANSFER OPTIONS',
  'FRAME LOADS -',
  'FRAME DESIGN PROCEDURES',
  'OVERWRITES -',
  'AREA SECTION ASSIGNMENTS',
  'AREA LOADS -',
  'PREFERENCES -',
  'OPTIONS -',
  'DATABASE FORMAT TYPES',
  'PROJECT INFORMATION',
  'MATERIAL LIST',
  'STEEL DESIGN',
  'CONCRETE DESIGN',
  'ALUMINUM DESIGN',
  'COLD FORMED DESIGN',
  'BRIDGE',
]

/** SAP 的 `DesignType` → 本仓库 `LoadCaseKind`；未知返回 `undefined`。 */
function loadKindOf(designType: string): LoadCaseKind | undefined {
  switch (designType) {
    case 'dead':
      return 'dead'
    case 'live':
    case 'rooflive':
    case 'reduciblelive':
    case 'live load':
      return 'live'
    case 'wind':
      return 'wind'
    case 'snow':
      return 'snow'
    case 'quake':
    case 'seismic':
    case 'earthquake':
      return 'seismic'
    case 'temperature':
    case 'temp':
      return 'temperature'
    case 'prestress':
      return 'prestress'
    case 'moving':
      return 'moving'
    case '':
      return undefined
    default:
      return undefined
  }
}

/** 带容差的"等于"（SAP 的 RelDist 常带浮点尾差，如 0.499999998）。 */
function toleranceZero(value: number | undefined, target: number): boolean {
  if (value === undefined) return false
  return Math.abs(value - target) <= 1e-6
}

/** 线荷载：i 端集度 `q`，两端不同时写 `q2`。 */
function lineLoad(
  member: number,
  direction: 'local-v' | 'local-w' | 'gravity',
  q: number,
  q2: number,
): LineLoad {
  const same = Math.abs(q - q2) <= 1e-9 * Math.max(1, Math.abs(q), Math.abs(q2))
  return {
    kind: 'line',
    member,
    direction,
    q,
    ...(same ? {} : { q2 }),
  }
}

/** 框架分布荷载的方向（内部）。 */
type FrameLoadDirection =
  | { readonly kind: 'gravity' }
  | { readonly kind: 'global'; readonly vector: Vector3 }
  | { readonly kind: 'local'; readonly axis: 1 | 2 | 3 }

/**
 * 方向解析：
 *  - `Gravity` → **世界重力方向**（文档层 `direction: 'gravity'`，q > 0 向下）；
 *    不再折成全局 −Z 再投影，竖杆 / 斜杆的轴向分量交给派生层按等效端节点力处理；
 *  - `CoordSys=GLOBAL` + `Dir=X/Y/Z`（或 1/2/3）→ 全局轴正向；
 *  - `CoordSys=Local` + `Dir=1/2/3` → SAP 局部轴（1 是轴向，后续会被拒）。
 */
function frameLoadDirection(row: S2kRow): FrameLoadDirection | undefined {
  const coordSys = (labelOf(row, 'CoordSys') ?? 'GLOBAL').toUpperCase()
  const dir = (labelOf(row, 'Dir') ?? '').trim().toUpperCase()
  if (dir === 'GRAVITY') return { kind: 'gravity' }
  if (coordSys === 'GLOBAL') {
    const index = dir === 'X' || dir === '1' ? 0 : dir === 'Y' || dir === '2' ? 1 : dir === 'Z' || dir === '3' ? 2 : undefined
    if (index === undefined) return undefined
    const vector: [number, number, number] = [0, 0, 0]
    vector[index] = 1
    return { kind: 'global', vector }
  }
  if (coordSys === 'LOCAL') {
    if (dir === '1') return { kind: 'local', axis: 1 }
    if (dir === '2') return { kind: 'local', axis: 2 }
    if (dir === '3') return { kind: 'local', axis: 3 }
    return undefined
  }
  return undefined
}

/** 表整张不导入：计数 + 示例（键名按表定）。 */
function countTableSkip(
  parsed: S2kParsed,
  collector: Collector,
  tableName: string,
  code: string,
  what: string,
  exampleKey: string,
): void {
  const table = s2kTableOf(parsed, tableName)
  if (table === undefined || table.rows.length === 0) return
  const examples: string[] = []
  for (const row of table.rows) {
    const example = labelOf(row, exampleKey)
    if (example !== undefined && !examples.includes(example)) examples.push(example)
    if (examples.length >= MAX_EXAMPLES) break
  }
  collector.skipMany(code, table.rows.length, `${what}本期不导入（只导入模型、荷载样式与荷载本身）。`, examples)
}

/** 文档名：调用方给的优先，否则文件名（去 `.s2k`），再否则通用名。 */
function documentNameOf(parsed: S2kParsed, given: string | undefined): string {
  if (given !== undefined && given.trim() !== '') {
    // 用户选文件时给的名字可能带扩展名；文档名不带扩展名（与工作台其它文档一致）。
    return given.trim().replace(/\.s2k$/iu, '')
  }
  const file = parsed.source.file
  if (file !== undefined) {
    const base = file.split(/[\\/]/u).pop() ?? file
    const withoutExtension = base.replace(/\.s2k$/iu, '')
    if (withoutExtension.trim() !== '') return withoutExtension.trim()
  }
  return 'SAP2000 导入模型'
}

/** 最大实体 id（空集合返回 0）。 */
function maxEntityId(lists: readonly (readonly number[])[]): number {
  let max = 0
  for (const list of lists) {
    for (const id of list) {
      if (Number.isFinite(id) && id > max) max = id
    }
  }
  return max
}

function framesCount(members: readonly DocumentMemberV8[]): number {
  let count = 0
  for (const member of members) if (member.kind === 'frame') count += 1
  return count
}

/** 包围盒：用 v7 joints（含未连构件的节点）；没有 joint 时返回 `undefined`。 */
function bboxOf(joints: readonly Joint[]): S2kBbox | undefined {
  const points: Point3[] = joints.map((joint) => joint.coords)
  if (points.length === 0) return undefined
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (const point of points) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = point[axis] ?? 0
      if (value < (min[axis] ?? Infinity)) min[axis] = value
      if (value > (max[axis] ?? -Infinity)) max[axis] = value
    }
  }
  if (!min.every((value) => Number.isFinite(value)) || !max.every((value) => Number.isFinite(value))) {
    return undefined
  }
  return { min, max }
}

/* ───────────────────────── 请求（preview / apply） ───────────────────────── */

/** 本模块真正用到的编排服务面（`ctx.structAnalysis` 与测试替身都满足）。 */
export interface S2kImportService {
  /** 当前文档的 **v7** 形状（joints 一等实体，深副本）。未打开时抛可操作错误。 */
  document(): ProjectDocumentV8
  /** 整份替换当前文档（v7 直接写入）。 */
  open(document: ProjectDocumentV8): void
}

/** 端点返回的一条问题（与 DXF 导入同形）。 */
export interface S2kImportIssue {
  readonly code: string
  readonly message: string
  readonly field: string
  readonly severity?: DocumentIssue['severity']
}

/** apply 之后返回的摘要（读回文档后的真实数字）。 */
export interface S2kImportApplied {
  readonly guid: string
  readonly name: string
  readonly joints: number
  readonly members: number
  readonly frameSections: number
  readonly surfaceSections: number
  readonly materials: number
  /** 替换前文档的 joint / 构件数（`null` = 应用时本来没有文档）。 */
  readonly jointsBefore: number | null
  readonly membersBefore: number | null
}

/**
 * 撤销语义说明：整份替换，但路由层记**一步**替换历史。
 *
 * `undo: 'one-step'` 表示 Ctrl+Z 一次回到导入前的文档（joints / nextJointId
 * 全量恢复），Ctrl+Y 回到导入结果；不是"无撤销"。
 */
export interface S2kImportSession {
  readonly undo: 'one-step'
  readonly reason: string
  /** 路由层是否保留了旧文档的撤销历史（替换也压一步，所以是 `kept`）。 */
  readonly history?: 'kept'
}

export interface S2kImportSuccessBody {
  readonly ok: true
  readonly action: 'preview' | 'apply'
  readonly report: S2kImportReport
  readonly applied?: S2kImportApplied
  /** 写入后文档的剩余问题（warning / error；apply 才有）。 */
  readonly issues?: readonly S2kImportIssue[]
  /** 替换语义说明（apply 才有）。 */
  readonly session?: S2kImportSession
}

export interface S2kImportFailureBody {
  readonly ok: false
  readonly error: {
    readonly code: string
    readonly message: string
    readonly field: string
  }
  readonly issues?: readonly S2kImportIssue[]
  /** 候选校验失败时的根因摘要（按错误码聚合 + 表级缺失 / 截面原因线索）。 */
  readonly summary?: S2kImportFailureSummary
}

export interface S2kImportFailureSummary {
  readonly errorCount: number
  readonly errorCodes: readonly { readonly code: string; readonly count: number; readonly sample: string }[]
  readonly rootCauses: readonly string[]
  readonly missingTables: readonly string[]
}

export type S2kImportStatus = 200 | 400 | 409 | 413 | 422 | 500 | 503

export interface S2kImportResponse {
  readonly status: S2kImportStatus
  readonly body: S2kImportSuccessBody | S2kImportFailureBody
}

export interface S2kImportRequestOptions {
  /** 请求体（`JSON.parse` 的结果，运行时不可信）。 */
  readonly payload: unknown
  /** 结构工作台服务面；未装配时 503。 */
  readonly service?: S2kImportService | undefined
  /** 服务端模型锁（只拦 apply）。 */
  readonly locked?: boolean
  /** 求解在途（只拦 apply）。 */
  readonly solving?: boolean
  /** 宿主特化注册表（B-05 / ADR-0079 A-18）。 */
  readonly registries?: DocumentRegistries | undefined
  /**
   * 写入前一刻的回调：`(candidate, previous)`。
   *
   * 路由层用它登记文档归属 / 撤销历史（`DocumentSession.recordOpen`）。与 DXF
   * 的 `onWillWrite` 同一时序：在 `open()` 之前同步调用，期间没有 await，拿到
   * 的就是真正被替换的那一份。
   */
  readonly onWillReplace?: (
    candidate: ProjectDocumentV8,
    previous: ProjectDocumentV8,
  ) => void
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json.length > 80 ? `${json.slice(0, 77)}…` : json
  } catch {
    // 循环引用 / BigInt。
  }
  return `<${typeof value}>`
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

function failureResponse(
  status: S2kImportStatus,
  code: string,
  message: string,
  field: string,
  issues?: readonly S2kImportIssue[],
  summary?: S2kImportFailureSummary,
): S2kImportResponse {
  return {
    status,
    body: {
      ok: false,
      error: { code, message, field },
      ...(issues === undefined || issues.length === 0 ? {} : { issues }),
      ...(summary === undefined ? {} : { summary }),
    },
  }
}

/** `base64` 的严格形态：标准字母表、长度是 4 的倍数、至多两个 `=` 收尾。 */
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/u

interface DecodedFile {
  readonly name: string
  readonly bytes: Uint8Array
}

function parseFile(
  raw: unknown,
): { readonly ok: true; readonly file: DecodedFile } | { readonly ok: false; readonly response: S2kImportResponse } {
  if (!isRecordValue(raw)) {
    return {
      ok: false,
      response: failureResponse(
        400,
        's2k-file-missing',
        `缺少 file 对象（实际 ${describeValue(raw)}）：请求体应形如 ` +
          '{"action":"preview","file":{"name":"model.s2k","dataBase64":"RmlsZSA…"}}。',
        'file',
      ),
    }
  }
  const name = typeof raw['name'] === 'string' && raw['name'].trim() !== '' ? raw['name'].trim() : 'model.s2k'
  const dataBase64 = raw['dataBase64']
  if (typeof dataBase64 !== 'string' || dataBase64 === '') {
    return {
      ok: false,
      response: failureResponse(
        400,
        's2k-file-empty',
        `file.dataBase64 必须是非空 base64 字符串（实际 ${describeValue(dataBase64)}）；请重新选择 .s2k 文件。`,
        'file.dataBase64',
      ),
    }
  }
  const estimated = Math.floor((dataBase64.length * 3) / 4)
  if (estimated > MAX_S2K_BYTES) {
    return {
      ok: false,
      response: failureResponse(
        413,
        's2k-file-too-large',
        `S2K 文件过大：约 ${(estimated / 1024 / 1024).toFixed(1)} MB，上限 ` +
          `${(MAX_S2K_BYTES / 1024 / 1024).toFixed(0)} MB。请拆分模型或只导出需要的表。`,
        'file.dataBase64',
      ),
    }
  }
  if (dataBase64.length % 4 !== 0 || !BASE64.test(dataBase64)) {
    return {
      ok: false,
      response: failureResponse(
        400,
        's2k-file-base64-invalid',
        'file.dataBase64 不是合法的 base64（长度必须是 4 的倍数，且只含 A–Z a–z 0–9 + / =）；' +
          '请重新选择文件（不要发送 data: 前缀）。',
        'file.dataBase64',
      ),
    }
  }
  const bytes = new Uint8Array(Buffer.from(dataBase64, 'base64'))
  if (bytes.byteLength === 0) {
    return {
      ok: false,
      response: failureResponse(
        400,
        's2k-file-empty',
        'file.dataBase64 解码后是空文件；请确认选择的是 .s2k 文本文件。',
        'file.dataBase64',
      ),
    }
  }
  if (bytes.byteLength > MAX_S2K_BYTES) {
    return {
      ok: false,
      response: failureResponse(
        413,
        's2k-file-too-large',
        `S2K 文件过大：${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB，上限 ` +
          `${(MAX_S2K_BYTES / 1024 / 1024).toFixed(0)} MB。`,
        'file.dataBase64',
      ),
    }
  }
  return { ok: true, file: { name, bytes } }
}

/** 文档问题 → 端点问题（保留 code 与 severity，界面按字段定位）。 */
function issuesOfDocument(issues: readonly DocumentIssue[]): readonly S2kImportIssue[] {
  return issues.map((issue) => ({
    code: issue.code,
    message: issue.message,
    field: typeof issue.subject === 'string' ? issue.subject : 'document',
    severity: issue.severity,
  }))
}

/**
 * 把候选校验的 error 聚合成一段可操作的根因说明（preview 与 apply 共用）。
 *
 * 为什么要单独做汇总：缺一张 `AREA SECTION PROPERTIES` 或
 * `AREA SECTION ASSIGNMENTS` 表时，校验器会按构件逐个报出上万条
 * `member-section-missing`，真正的表级原因藏在 `report.warnings` 里传不到
 * 对话框；这里把错误码分布、缺表清单和对应的 warning 根因提到首屏 message 里。
 */
function candidateValidationFailure(
  action: 'preview' | 'apply',
  parsed: S2kParsed,
  plan: S2kImportPlan,
  errors: readonly DocumentIssue[],
): S2kImportResponse {
  const byCode = new Map<string, { code: string; count: number; sample: string }>()
  for (const issue of errors) {
    const existing = byCode.get(issue.code)
    if (existing === undefined) byCode.set(issue.code, { code: issue.code, count: 1, sample: issue.message })
    else existing.count += 1
  }
  const groups = [...byCode.values()]
    .sort((left, right) => right.count - left.count || left.code.localeCompare(right.code))
    .slice(0, 5)
  const countsText = groups.map((entry) => `${entry.code} ×${entry.count}`).join('、')

  const coreTables = [
    'MATERIAL PROPERTIES 01',
    'FRAME SECTION PROPERTIES 01',
    'FRAME SECTION ASSIGNMENTS',
    'AREA SECTION PROPERTIES',
    'AREA SECTION ASSIGNMENTS',
  ]
  const missingTables = coreTables.filter((name) => s2kTableOf(parsed, name) === undefined)

  const rootCauseCodes = new Set([
    's2k-table-missing',
    'area-section-assignment-missing',
    'surface-section-material-missing',
    'surface-section-invalid',
    'frame-section-assignment-missing',
    'frame-section-unknown',
    'frame-section-shape-not-imported',
    'frame-section-autoselect-not-imported',
    'taper-section-missing',
    'material-modulus-missing',
  ])
  const rootCauses = plan.report.warnings
    .filter((warning) => rootCauseCodes.has(warning.code))
    .slice(0, 5)
    .map((warning) => {
      const text = warning.message.replace(/。$/u, '')
      return `${warning.code}：${text.length > 200 ? `${text.slice(0, 200)}…` : text}`
    })

  const firstError = errors[0]
  const sampleText =
    firstError === undefined
      ? ''
      : firstError.message.length > 120
        ? `${firstError.message.slice(0, 120)}…`
        : firstError.message
  const clauses: string[] = [
    `${action === 'preview' ? '预览未通过校验' : '导入已取消'}：候选模型有 ${errors.length} 个 error，当前文档没有任何改动`,
    `错误类型：${countsText}${sampleText === '' ? '' : `（首条：${sampleText}）`}`,
  ]
  if (missingTables.length > 0) {
    clauses.push(
      `源文件缺少 S2K 表：${missingTables.join('、')}（在 SAP2000 导出 .s2k 时请勾选完整的 Model Definition、Assignments 截面赋值与 Section Properties 截面定义，不要只导出部分表或部分选中对象）`,
    )
  }
  if (rootCauses.length > 0) {
    clauses.push(`根因线索：${rootCauses.join('；')}`)
  }
  clauses.push('请按上面的根因补齐源模型截面/材料或重新完整导出 .s2k 后重试')

  return failureResponse(
    422,
    's2k-candidate-invalid',
    clauses.join('；') + '。',
    'document',
    issuesOfDocument(errors),
    {
      errorCount: errors.length,
      errorCodes: groups,
      rootCauses,
      missingTables,
    },
  )
}

/**
 * 处理一次导入请求（纯异步函数，无 HTTP 依赖）。
 *
 * @returns 状态码 + 响应体；**不抛异常**（异常一律折成可读失败）。
 */
/**
 * 候选文档派生检查（preview 与 apply 共用）。
 *
 * 文档校验（`validateDocumentForOpen`）只查引用与字段合法性，不跑几何/分析派生；
 * 此前缺少这一步时，`general` 变截面这类“文档校验通过、派生抛错”的模型会成功
 * 替换进工作台，随后 `/api/state` 返回空几何 + `derivationError`，三维视口空白。
 */
function checkCandidateDerivation(
  action: 'preview' | 'apply',
  document: ProjectDocumentV8,
):
  | { readonly ok: true; readonly warnings: readonly S2kWarning[] }
  | { readonly ok: false; readonly response: S2kImportResponse } {
  try {
    // 上面已跑过 validateDocumentForOpen；派生不再重复跑一遍完整文档校验。
    const derived = deriveAnalysisModelV8(document, undefined, { skipValidation: true })
    return {
      ok: true,
      warnings: derived.warnings.map((warning) => ({
        code: warning.code,
        message: warning.message,
        ...(warning.member === undefined ? {} : { field: `member:${String(warning.member)}` }),
      })),
    }
  } catch (error) {
    const reason = messageOf(error)
    const message =
      `${action === 'preview' ? '预览未通过' : '导入已取消'}：候选文档通过了文档校验，但结构派生失败` +
      `（无法生成三维视口几何与分析模型），当前文档没有任何改动。派生原因：${reason}。` +
      '请按提示修改源模型后重新导出（例如核对变截面两端材料是否一致、主轴转角是否一致、截面是否受支持）。'
    return {
      ok: false,
      response: failureResponse(
        422,
        's2k-candidate-derivation-failed',
        message,
        'document',
        [
          {
            code: 's2k-candidate-derivation-failed',
            message: `结构派生失败：${reason}`,
            field: 'document',
            severity: 'error',
          },
        ],
      ),
    }
  }
}

/** 把派生产生的 warning（如变截面特性插值近似）合并进导入报告，按 code+message 去重。 */
function mergeReportWarnings(
  report: S2kImportReport,
  extra: readonly S2kWarning[],
): S2kImportReport {
  if (extra.length === 0) return report
  const seen = new Set(report.warnings.map((warning) => `${warning.code}\u0000${warning.message}`))
  const additions = extra.filter((warning) => {
    const key = `${warning.code}\u0000${warning.message}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  if (additions.length === 0) return report
  return { ...report, warnings: [...report.warnings, ...additions] }
}

export async function s2kImportRequest(options: S2kImportRequestOptions): Promise<S2kImportResponse> {
  const payload = options.payload
  if (!isRecordValue(payload)) {
    return failureResponse(400, 'request-invalid', '请求体必须是 JSON 对象。', 'body')
  }
  const action = payload['action']
  if (action !== 'preview' && action !== 'apply') {
    return failureResponse(
      400,
      's2k-action-invalid',
      `action=${describeValue(action)} 不受支持；可用值：preview（只算不写）/ apply（替换当前文档）。`,
      'action',
    )
  }
  const rawU2fMode = payload['u2fMode']
  if (rawU2fMode !== undefined && typeof rawU2fMode !== 'boolean') {
    return failureResponse(
      400,
      's2k-u2f-mode-invalid',
      `u2fMode=${describeValue(rawU2fMode)} 无效：只接受布尔值 true / false（缺省 false 保持原导入行为）。`,
      'u2fMode',
    )
  }
  const u2fMode = rawU2fMode === true
  const service = options.service
  if (service === undefined) {
    return failureResponse(
      503,
      'capability-missing',
      '当前 profile 没有装配结构工作台（bio-plugin-struct-workbench），无法导入 SAP2000 .s2k。',
      'document',
    )
  }
  const decoded = parseFile(payload['file'])
  if (!decoded.ok) return decoded.response

  // 锁定 / 求解只拦**写入**：preview 不碰文档（与"查看类操作照常"同一约定）。
  if (action === 'apply' && options.locked === true) {
    return failureResponse(
      422,
      'model-locked',
      '模型已锁定，导入会整份替换文档，因此被拒绝（文档一个字节都没有改）。' +
        '请先解锁：模型 → 编辑 → 解锁模型（或 POST /api/struct/lock {"locked":false}）。预览不受影响。',
      'document',
    )
  }
  if (action === 'apply' && options.solving === true) {
    return failureResponse(
      422,
      'solve-in-progress',
      '正在计算：求解期间不能替换模型，请等它结束后重试（预览不受影响）。',
      'document',
    )
  }

  // decode：S2K 是文本；UTF-8 容错（名字里可能有中文，非 UTF-8 文件仍尽量解析）。
  const text = new TextDecoder('utf-8', { fatal: false }).decode(decoded.file.bytes)
  let parsed: S2kParsed
  try {
    parsed = parseS2k(text)
  } catch (error) {
    if (error instanceof S2kParseError) {
      return failureResponse(400, error.code, error.message, error.field)
    }
    return failureResponse(
      400,
      's2k-parse-failed',
      `解析 S2K 失败（${decoded.file.name}）：${messageOf(error)}。` +
        '请确认文件是 SAP2000 导出的文本 .s2k，且没有被截断。',
      'file',
    )
  }

  let plan: S2kImportPlan
  try {
    plan = planS2kImport(parsed, { name: documentNameOf(parsed, decoded.file.name) })
  } catch (error) {
    if (error instanceof S2kPlanError) {
      return failureResponse(422, error.code, error.message, error.field)
    }
    return failureResponse(
      422,
      's2k-plan-failed',
      `S2K 映射失败：${messageOf(error)}。请把该文件与这条消息一并报告（文件可能包含未覆盖的写法）。`,
      'file',
    )
  }

  let candidateDocument = plan.document
  let report = plan.report
  if (u2fMode) {
    // 0.5 mm 与导入器 `surface-thickness-tiny` 判据一致：SAP 极薄导荷虚面（0.0001 mm）不再派生假壳刚度
    const u2fPlan = planU2fConversion(candidateDocument, { thinVirtualThicknessMaxM: 5e-4 })
    if (!u2fPlan.ok || u2fPlan.document === undefined) {
      return failureResponse(
        422,
        's2k-u2f-convert-failed',
        `S2K 已解析但 U2F 导荷转换失败，当前文档未被替换：${u2fPlan.errors.join('；')}`,
        'u2fMode',
      )
    }
    candidateDocument = u2fPlan.document
    const s = u2fPlan.summary
    report = {
      ...report,
      notes: [
        ...report.notes,
        `已按 u2fMode 应用 SAP U2F 导荷转换（ADR-0098）：${s.newlyMethodSetCount} 条导荷面荷载设为 ` +
          `method='u2f'（${s.alreadyU2fLoadCount} 条原本已是 u2f），${s.setLoadOnlyFaceCount} 个目标面设为只导荷虚面` +
          `（surface.behavior='none'，不派生假壳刚度）；${s.keptShellFaceIds.length} 个面因另有到壳荷载保留壳刚度。` +
          (s.thinExtraFaceIds !== undefined && s.thinExtraFaceIds.length > 0
            ? `另有 ${s.thinExtraFaceIds.length} 个无目标荷载的超薄（≤0.5 mm）导荷虚面也已设为只导荷，避免近零刚度壳进入模型。`
            : ''),
      ],
      warnings: [
        ...report.warnings,
        ...u2fPlan.warnings.map((w) => ({
          code: w.code,
          message: w.message,
          field: 'loads.transfer.method',
        })),
      ],
    }
  }
  const effectivePlan: S2kImportPlan = { ...plan, document: candidateDocument, report }
  let validationIssues: readonly DocumentIssue[]
  try {
    // preview 与 apply 必须跑同一套候选校验：此前 preview 直接跳过校验返回 ok:true，
    // 用户预览看着正常、点「确认导入」才被几千条校验错误挡回。
    // 校验是纯函数，不写文档、不要求当前已打开文档，preview 不碰 service。
    validationIssues = validateDocumentForOpen(effectivePlan.document, options.registries)
  } catch (error) {
    return failureResponse(
      422,
      's2k-candidate-invalid',
      `候选文档无法校验（${messageOf(error)}），当前文档没有任何改动。`,
      'document',
    )
  }
  const errors = validationIssues.filter((issue) => issue.severity === 'error')

  if (action === 'preview') {
    if (errors.length > 0) return candidateValidationFailure('preview', parsed, effectivePlan, errors)
    const derived = checkCandidateDerivation('preview', effectivePlan.document)
    if (!derived.ok) return derived.response
    return {
      status: 200,
      body: {
        ok: true,
        action: 'preview',
        report: mergeReportWarnings(effectivePlan.report, derived.warnings),
        ...(validationIssues.length === 0 ? {} : { issues: issuesOfDocument(validationIssues) }),
      },
    }
  }

  // apply：必须有当前文档（替换语义要求"有东西可替换"），并记录替换前后快照。
  // 快照优先走 v7（撤销要恢复 joints / nextJointId；v6 投影装不下这些）。
  let previous: ProjectDocumentV8
  try {
    previous =
      service.document()
  } catch (error) {
    return failureResponse(
      400,
      'document-missing',
      `还没有打开项目文档，无法导入 S2K：${messageOf(error)}。` +
        '请先打开一个工作区（或调用 POST /api/struct/open）。',
      'document',
    )
  }
  if (errors.length > 0) return candidateValidationFailure('apply', parsed, effectivePlan, errors)

  const derived = checkCandidateDerivation('apply', effectivePlan.document)
  if (!derived.ok) return derived.response
  const applyReport = mergeReportWarnings(effectivePlan.report, derived.warnings)

  options.onWillReplace?.(effectivePlan.document, previous)
  try {
    service.open(effectivePlan.document)
  } catch (error) {
    return failureResponse(
      422,
      's2k-open-failed',
      `工作台拒绝打开导入的文档：${messageOf(error)}。当前文档没有被替换。`,
      'document',
    )
  }

  let after: ProjectDocumentV8
  try {
    after =
      service.document()
  } catch (error) {
    return failureResponse(
      500,
      's2k-readback-failed',
      `导入已应用，但读回文档失败：${messageOf(error)}。请刷新页面确认结果。`,
      'document',
    )
  }

  const previousJoints =
    'joints' in previous && Array.isArray(previous.joints) ? previous.joints.length : null
  const applied: S2kImportApplied = {
    guid: after.guid,
    name: after.name,
    joints: after.joints.length,
    members: after.members.length,
    frameSections: after.frameSections.length,
    surfaceSections: after.surfaceSections.length,
    materials: after.materials.length,
    jointsBefore: previousJoints,
    membersBefore: previous.members.length,
  }
  return {
    status: 200,
    body: {
      ok: true,
      action,
      report: applyReport,
      applied,
      issues: issuesOfDocument(validationIssues),
      session: {
        undo: 'one-step',
        reason:
          '导入是整份替换当前文档，但路由层把替换前后各记一步：Ctrl+Z 一次回到导入前的模型' +
          '（joints / nextJointId 全量恢复），Ctrl+Y 回到导入结果。',
        history: 'kept',
      },
    },
  }
}
