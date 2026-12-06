/**
 * 原生 sidecar 后端：spawn `draft-sidecar`（draft-rs 的 Rust 可执行文件），
 * 逐行读 NDJSON，边读边组装 `DraftDocument`。
 *
 * 存在理由（实测，见 draft-rs `crates/draft-sidecar/README.md`）：
 *
 *  * wasm 里的 acadrust 对 218MB / 356 万图元的真实 DWG 解析 >60s 后
 *    `unreachable`；原生 acadrust 0.6.9 约 20s 能解析完。
 *  * 桌面端可以起原生进程，因此大图纸走这条通道；网页演示仍用 wasm。
 *
 * 与 {@link DraftBackend} 的关系：`DraftBackend.read` 是**同步**的，
 * 而 sidecar 是异步进程。所以本后端实现的是 `DraftService.open` 的形状
 * （`Promise<DraftDocument>`），产出仍是同一份 `DraftDocument` 契约；
 * 需要 `DraftBackend` 同步接口的调用方请继续用 wasm 后端。
 *
 * 协议（v1，逐字段与 draft-io 的扁平 JSON 一致）：
 *
 * ```text
 * {"type":"header","protocol":1,"format":"dwg",...,"counts":{...}}
 * {"type":"entity","kind":"line","raw_type":"LINE","layer":"0","points":[...],...}
 * {"type":"block","name":"B1","basePoint":[...],"entities":[...]}
 * {"type":"xref","name":"X1","path":"...","insertPoint":[...],"unloaded":false}
 * {"type":"layout","name":"Layout1",...}
 * {"type":"warning","code":"truncated","message":"..."}
 * {"type":"done","entities":N,"elapsedMs":...,"bbox":[...],...}
 * ```
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

import { createDocumentFromRaw } from './document.ts'
import type { DraftBlock, DraftDocument } from './types.ts'

/** 本后端实现的 sidecar 协议版本。 */
export const DRAFT_SIDECAR_PROTOCOL_VERSION = 1

/** 默认解析超时：大图纸（>200MB）在慢盘上也要留足余量。 */
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000

/** stderr 最多保留 1MB（`--stats` 只有一行，但 acadrust 可能打印大量诊断）。 */
const MAX_STDERR_BYTES = 1024 * 1024

// ───────────────────────────── 协议类型 ─────────────────────────────

/** header 行的图层。 */
export interface DraftSidecarLayer {
  readonly name: string
  /** 可显示色 `#rrggbb`（索引色已按 ACAD 色表换算）；不是"某个颜色"时缺省。 */
  readonly color?: string
  /** 原始索引色（1–255）。 */
  readonly aci?: number
  readonly visible?: boolean
  readonly locked?: boolean
}

/** header 行里的文件事实计数（不是本次输出条数）。 */
export interface DraftSidecarCounts {
  readonly entities: number
  readonly blocks: number
  readonly xrefs: number
}

/** header 行。 */
export interface DraftSidecarHeader {
  readonly type: 'header'
  readonly protocol: number
  readonly format: 'dwg' | 'dxf'
  /** 文件版本串（`AC1032` 等）；未知时缺省。 */
  readonly version?: string
  /** `$INSUNITS`（0 = 无单位，缺省）。 */
  readonly units?: number
  readonly layers: readonly DraftSidecarLayer[]
  readonly counts: DraftSidecarCounts
  /**
   * 标注样式表（DIMSTYLE，协议加法）。
   *
   * 条目的字段校验交给契约层（`createDocumentFromRaw`）：sidecar 只转达
   * acadrust 读出的表，不在这里做第二套降级规则。老 sidecar 没有该字段。
   */
  readonly dimStyles?: readonly Readonly<Record<string, unknown>>[]
  /** 文字样式表（STYLE，协议加法）。 */
  readonly textStyles?: readonly Readonly<Record<string, unknown>>[]
  /** 当前标注样式名（`$DIMSTYLE`）。 */
  readonly dimStyleCurrent?: string
  /** 当前文字样式名（`$TEXTSTYLE`）。 */
  readonly textStyleCurrent?: string
}

/**
 * entity 行：字段与 draft-io 的扁平实体**逐字段一致**（`points` / `points3d` /
 * `text` / `loops` …），只多 `type` 与可选 `handle`。
 *
 * 这里不把每个字段都写死：契约侧的降级由 `createDocumentFromRaw` 统一做，
 * 本类型只保证"能认出来的公共字段"，其余原样交给契约层。
 */
export interface DraftSidecarEntity {
  readonly type: 'entity'
  readonly handle?: number
  readonly kind: string
  readonly raw_type: string
  readonly layer: string
  readonly [key: string]: unknown
}

/** block 行（块定义；内部图元与顶层实体同构）。 */
export interface DraftSidecarBlock {
  readonly type: 'block'
  readonly name: string
  readonly basePoint?: readonly number[]
  readonly description?: string
  readonly anonymous?: boolean
  readonly entities: readonly DraftSidecarEntity[]
  readonly [key: string]: unknown
}

/** xref 行（只元数据，不解析嵌套文件）。 */
export interface DraftSidecarXref {
  readonly type: 'xref'
  readonly name: string
  readonly path: string
  readonly insertPoint?: readonly number[]
  readonly scale?: readonly number[]
  readonly rotation?: number
  readonly overlay?: boolean
  readonly unloaded?: boolean
  readonly [key: string]: unknown
}

/** layout 行（图纸空间布局）。 */
export interface DraftSidecarLayout {
  readonly type: 'layout'
  readonly name: string
  readonly tabOrder?: number
  readonly paperWidth?: number
  readonly paperHeight?: number
  readonly [key: string]: unknown
}

/**
 * group 行（2D-B，协议加法）。
 *
 * `handles` 是成员**实体句柄**（与 `entity` 行的 `handle` 同一命名空间），
 * 不是顶层下标；本后端在组装 `DraftDocument` 时把句柄映射回实体下标，
 * 因此契约层的 `DraftGroup.entities` 语义在两个后端保持一致。
 *
 * 老 sidecar 不会输出这一行，老后端也会按 `type` 忽略它。
 */
export interface DraftSidecarGroup {
  readonly type: 'group'
  readonly name: string
  readonly description?: string
  readonly unselectable?: boolean
  /** 成员实体句柄（十进制）。 */
  readonly handles: readonly number[]
  /** GROUP 对象自身的 unnamed 标志（DWG 二进制里与字典键无关）。 */
  readonly unnamed?: boolean
}

/** warning 行（截断 / 未知图层等，不是错误）。 */
export interface DraftSidecarWarning {
  readonly type: 'warning'
  readonly code: string
  readonly message: string
  readonly detail?: number
}

/**
 * `--stats` 写到 stderr 的最后一行（JSON）。
 *
 * 为什么需要它：`done.peakRssBytes` 不存在，而"打开这张 218MB 图纸用了多少
 * 内存"是桌面端的验收指标。sidecar 的 `VmHWM` 是**子进程**峰值，Node 自己
 * 的 RSS 看不到，所以只能让 sidecar 报。
 */
export interface DraftSidecarStats {
  readonly type: 'stats'
  readonly readMs: number
  readonly parseMs: number
  readonly totalMs: number
  readonly outputBytes: number
  /** Linux `/proc/self/status` 的 `VmHWM`；非 Linux / 读不到时缺省。 */
  readonly peakRssBytes?: number
  readonly entities: number
  readonly blockEntities: number
  readonly blockEntitiesSkipped: number
  readonly emittedEntities: number
  readonly totalEntities: number
  readonly skipped: number
  readonly truncated: boolean
  readonly blocks: number
  readonly xrefs: number
  readonly layers: number
  readonly groups: number
}

/** 块名清单的一条（`done.blockNames`，2D-B）。 */
export interface DraftSidecarBlockName {
  readonly name: string
  /** 块定义里的图元数（文件事实，不受图层投影影响）。 */
  readonly entityCount: number
  /** 是否有 INSERT（顶层或嵌套）引用它。 */
  readonly referenced: boolean
  /** 本次是否真的输出了 `block` 行（top-level / none / 块名过滤时为 false）。 */
  readonly emitted: boolean
}

/** done 行：本次实际输出条数 + 耗时 + 包围盒。 */
export interface DraftSidecarDone {
  readonly type: 'done'
  /** 本次输出的顶层图元数（截断后是上限值） */
  readonly entities: number
  /** 本次输出的块内图元数（`--max-entities` 的预算同时约束它） */
  readonly blockEntities: number
  /**
   * 本次**没有**输出的块内图元数（2D-B：top-level / none / 块名过滤 / 截断）。
   *
   * `blockEntities + blockEntitiesSkipped` = 文件里所有块定义的图元数之和。
   */
  readonly blockEntitiesSkipped: number
  /** 本次实际输出的图元总数 = entities + blockEntities */
  readonly emittedEntities: number
  /** 文件里的图元总数 */
  readonly totalEntities: number
  readonly skipped: number
  readonly truncated: boolean
  readonly blocks: number
  /** 块名清单（2D-B；老 sidecar 没有时为 `[]`）。 */
  readonly blockNames: readonly DraftSidecarBlockName[]
  readonly xrefs: number
  readonly layers: number
  /** 本次输出的命名编组数（2D-B；老 sidecar 没有时为 0）。 */
  readonly groups: number
  /** `[minx, miny, maxx, maxy]`；无图元时缺省 */
  readonly bbox?: readonly [number, number, number, number]
  readonly elapsedMs: number
  readonly parseMs: number
}

/** 逐行回调。每个回调都是**同步**的；抛错会终止进程并让 open 失败。 */
export interface DraftSidecarHandlers {
  /** 第一行。 */
  header?(header: DraftSidecarHeader): void
  /** 每个顶层图元（协议原始字段，未降级）。 */
  entity?(entity: DraftSidecarEntity): void
  block?(block: DraftSidecarBlock): void
  xref?(xref: DraftSidecarXref): void
  layout?(layout: DraftSidecarLayout): void
  /** 命名编组行（2D-B；成员是实体句柄）。 */
  group?(group: DraftSidecarGroup): void
  /** 截断 / 未知图层等警告（不是错误）。 */
  warning?(warning: DraftSidecarWarning): void
  /** `--stats` 的 stderr JSON（需要 `options.stats = true` 才会出现）。 */
  stats?(stats: DraftSidecarStats): void
  /** 最后一行。 */
  done?(done: DraftSidecarDone): void
  /** 原始行（排查协议问题用）；在这一行被解析之前调用。 */
  line?(line: string): void
  /** stderr 的每一行（`--stats` 输出也走这里）。 */
  stderr?(line: string): void
}

/** 单次解析的选项。 */
export interface DraftNativeSidecarRunOptions {
  /** 超时（毫秒）；`0` 表示不限。默认 10 分钟。 */
  readonly timeoutMs?: number
  /** 最多输出多少个顶层图元（透传 `--max-entities`）。 */
  readonly maxEntities?: number
  /** 只输出这些图层（透传 `--layers`）。 */
  readonly layers?: readonly string[]
  /** 不输出块定义（透传 `--no-blocks`；与 `blocksMode` 同时出现时以旧开关为准）。 */
  readonly noBlocks?: boolean
  /**
   * 块定义输出模式（透传 `--blocks-mode`）。
   *
   * - `all`（默认）：输出块定义与块内图元；
   * - `top-level`：只输出顶层图元，块内图元不展开（大图首屏）；
   * - `none`：不输出块定义。
   */
  readonly blocksMode?: 'all' | 'top-level' | 'none'
  /** 只输出这些块定义（透传 `--block-names`；大小写不敏感）。 */
  readonly blockNames?: readonly string[]
  /**
   * 是否输出命名编组（透传 `--groups` / `--no-groups`）。
   *
   * 缺省不传参数：新 sidecar 默认开、旧 sidecar 默认关。需要确定行为时
   * 请显式给 `true` / `false`（`openFile` 的开图计划会显式给）。
   */
  readonly groups?: boolean
  /** 让 sidecar 把一行统计 JSON 写到 stderr（透传 `--stats`）。 */
  readonly stats?: boolean
  /** 强制输入格式；默认 `auto`（按文件头判断）。 */
  readonly format?: 'auto' | 'dwg' | 'dxf'
  /** 工作目录（默认继承当前进程）。 */
  readonly cwd?: string
  /** 环境变量（默认继承当前进程）。 */
  readonly env?: NodeJS.ProcessEnv
  /** 取消令牌：abort 时 kill sidecar 并以 `AbortError` 拒绝。 */
  readonly signal?: AbortSignal
}

/** 原生 sidecar 后端。 */
export interface DraftNativeSidecarBackend {
  /** 后端标识（写进溯源）。 */
  readonly name: 'draft-sidecar'
  readonly version: string
  /**
   * 打开图纸文件。桌面端主路径：**不把文件读进 JS**，直接把路径交给 sidecar。
   */
  openFile(path: string, options?: DraftNativeSidecarRunOptions): Promise<DraftDocument>
  /**
   * 打开图纸：字符串按文件路径处理；`Uint8Array` 会落到临时文件再交给 sidecar
   * （sidecar 是独立进程，只能按路径读）。
   */
  open(
    source: string | Uint8Array,
    options?: DraftNativeSidecarRunOptions,
  ): Promise<DraftDocument>
  /**
   * 同 {@link open}，但边读边回调（header / entity / block / xref / layout /
   * warning / done）。
   *
   * 注意：文档仍会**完整组装**（`DraftDocument` 契约要求全部图元）；
   * 356 万图元级别的图纸请配合 `maxEntities` / `layers` 使用。
   */
  openStream(
    source: string | Uint8Array,
    handlers: DraftSidecarHandlers,
    options?: DraftNativeSidecarRunOptions,
  ): Promise<DraftDocument>
  /** 只做流式解析、**不组装**文档（预览 / 统计用），返回 done 行。 */
  stream(
    source: string | Uint8Array,
    handlers: DraftSidecarHandlers,
    options?: DraftNativeSidecarRunOptions,
  ): Promise<DraftSidecarDone>
  /**
   * 只加载指定块定义（2D-B 按需加载）：透传 `--block-names`，不组装整张图。
   *
   * 用 `stream`（不组装文档）只收集 `block` 行，因此 218MB 图纸也能在首屏
   * 之后单独拉 1–3 个块；`maxEntities` 会被忽略（块加载不该被首屏预算截断）。
   *
   * `missing` 是请求了但文件里没有（或名字拼错）的块名——如实返回，不静默丢。
   */
  loadBlocks(
    path: string,
    names: readonly string[],
    options?: DraftNativeSidecarRunOptions,
  ): Promise<DraftNativeSidecarBlocks>
}

/** {@link DraftNativeSidecarBackend.loadBlocks} 的返回。 */
export interface DraftNativeSidecarBlocks {
  /** 请求里真实存在的块定义（契约形状）。 */
  readonly blocks: readonly DraftBlock[]
  /** 请求了但没找到的块名（原样保留用户写法）。 */
  readonly missing: readonly string[]
  /** `stream` 的 done 行（含块名清单与耗时）。 */
  readonly done: DraftSidecarDone
}

// ───────────────────────────── 校验工具 ─────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function protocolError(message: string): Error {
  return new Error(`sidecar 协议错误：${message}`)
}

function requireString(value: unknown, where: string): string {
  if (typeof value !== 'string' || value === '') throw protocolError(`${where} 应是非空字符串`)
  return value
}

function requireCount(value: unknown, where: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw protocolError(`${where} 应是非负整数`)
  }
  return value
}

function requireFinite(value: unknown, where: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw protocolError(`${where} 应是有限数`)
  }
  return value
}

/** 解析 header 行，校验协议版本与必需字段。 */
export function parseSidecarHeader(value: unknown): DraftSidecarHeader {
  if (!isRecord(value)) throw protocolError('header 行应是对象')
  if (value.type !== 'header') throw protocolError('第一行 type 必须是 "header"')
  const protocol = value.protocol
  if (protocol !== DRAFT_SIDECAR_PROTOCOL_VERSION) {
    throw new Error(
      `sidecar 协议版本不匹配：本后端只支持 v${DRAFT_SIDECAR_PROTOCOL_VERSION}，` +
        `收到 v${String(protocol)}（请统一 draft-sidecar 与 bio-draft 的版本）`,
    )
  }
  const format = value.format
  if (format !== 'dwg' && format !== 'dxf') {
    throw protocolError(`header.format 应是 "dwg" 或 "dxf"，收到 ${String(format)}`)
  }
  if (!Array.isArray(value.layers)) throw protocolError('header.layers 应是数组')
  const layers: DraftSidecarLayer[] = value.layers.map((entry, index) => {
    if (!isRecord(entry)) throw protocolError(`header.layers[${index}] 应是对象`)
    return {
      name: requireString(entry.name, `header.layers[${index}].name`),
      ...(typeof entry.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(entry.color)
        ? { color: entry.color }
        : {}),
      ...(typeof entry.aci === 'number' && Number.isInteger(entry.aci) && entry.aci >= 1 && entry.aci <= 255
        ? { aci: entry.aci }
        : {}),
      ...(typeof entry.visible === 'boolean' ? { visible: entry.visible } : {}),
      ...(typeof entry.locked === 'boolean' ? { locked: entry.locked } : {}),
    }
  })
  if (!isRecord(value.counts)) throw protocolError('header.counts 应是对象')
  const counts: DraftSidecarCounts = {
    entities: requireCount(value.counts.entities, 'header.counts.entities'),
    blocks: requireCount(value.counts.blocks, 'header.counts.blocks'),
    xrefs: requireCount(value.counts.xrefs, 'header.counts.xrefs'),
  }
  const units = value.units
  return {
    type: 'header',
    protocol: DRAFT_SIDECAR_PROTOCOL_VERSION,
    format,
    ...(typeof value.version === 'string' && value.version !== ''
      ? { version: value.version }
      : {}),
    ...(typeof units === 'number' && Number.isInteger(units) && units > 0 ? { units } : {}),
    layers,
    counts,
    ...parseSidecarStyleList(value.dimStyles, 'dimStyles'),
    ...parseSidecarStyleList(value.textStyles, 'textStyles'),
    ...(typeof value.dimStyleCurrent === 'string' && value.dimStyleCurrent !== ''
      ? { dimStyleCurrent: value.dimStyleCurrent }
      : {}),
    ...(typeof value.textStyleCurrent === 'string' && value.textStyleCurrent !== ''
      ? { textStyleCurrent: value.textStyleCurrent }
      : {}),
  }
}

/**
 * 解析 header 里的可选样式表：缺省 = 老 sidecar，不报错；给了但不是对象数组
 * 才是协议错误（那说明产物与后端版本不匹配，静默丢掉会让样式"看起来没有"）。
 */
function parseSidecarStyleList(
  value: unknown,
  field: 'dimStyles' | 'textStyles',
): { readonly [key: string]: readonly Readonly<Record<string, unknown>>[] } {
  if (value === undefined || value === null) return {}
  if (!Array.isArray(value)) throw protocolError(`header.${field} 应是数组`)
  const entries: Readonly<Record<string, unknown>>[] = []
  for (const [index, entry] of value.entries()) {
    if (!isRecord(entry)) throw protocolError(`header.${field}[${index}] 应是对象`)
    entries.push(entry)
  }
  return { [field]: entries }
}

/** 可选计数（老 sidecar 没有该字段时按 0；有但不是非负整数才是协议错误）。 */
function optionalCount(value: unknown, where: string, fallback = 0): number {
  if (value === undefined || value === null) return fallback
  return requireCount(value, where)
}

/** 解析 group 行（2D-B）：成员必须全是整数句柄，否则按协议错误拒绝。 */
export function parseSidecarGroup(value: unknown, lineNumber = 0): DraftSidecarGroup {
  if (!isRecord(value)) throw protocolError(`第 ${lineNumber} 行的 group 应是对象`)
  if (value.type !== 'group') throw protocolError('group 行的 type 必须是 "group"')
  const name = requireString(value.name, `第 ${lineNumber} 行的 group.name`)
  if (!Array.isArray(value.handles)) {
    throw protocolError(`第 ${lineNumber} 行的 group 缺少 handles 数组`)
  }
  const handles: number[] = []
  for (const handle of value.handles) {
    if (typeof handle !== 'number' || !Number.isInteger(handle) || handle < 0) {
      throw protocolError(`第 ${lineNumber} 行的 group.handles 含非法句柄 ${String(handle)}`)
    }
    handles.push(handle)
  }
  return {
    type: 'group',
    name,
    ...(typeof value.description === 'string' && value.description !== ''
      ? { description: value.description }
      : {}),
    ...(value.unselectable === true ? { unselectable: true } : {}),
    handles,
    ...(value.unnamed === true ? { unnamed: true } : {}),
  }
}

/** 解析 `done.blockNames`（2D-B；老 sidecar 没有时返回 `[]`）。 */
export function parseSidecarBlockNames(value: unknown): readonly DraftSidecarBlockName[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw protocolError('done.blockNames 应是数组')
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw protocolError(`done.blockNames[${index}] 应是对象`)
    return {
      name: requireString(entry.name, `done.blockNames[${index}].name`),
      entityCount: requireCount(entry.entityCount, `done.blockNames[${index}].entityCount`),
      referenced: entry.referenced === true,
      emitted: entry.emitted === true,
    }
  })
}

/** 解析 done 行；`bbox` 缺省 / 非法时不输出（契约层按 null 处理）。 */
export function parseSidecarDone(value: unknown): DraftSidecarDone {
  if (!isRecord(value)) throw protocolError('done 行应是对象')
  if (value.type !== 'done') throw protocolError('done 行的 type 必须是 "done"')
  let bbox: readonly [number, number, number, number] | undefined
  if (Array.isArray(value.bbox) && value.bbox.length === 4) {
    const [minX, minY, maxX, maxY] = value.bbox as unknown[]
    bbox = [
      requireFinite(minX, 'done.bbox[0]'),
      requireFinite(minY, 'done.bbox[1]'),
      requireFinite(maxX, 'done.bbox[2]'),
      requireFinite(maxY, 'done.bbox[3]'),
    ]
  }
  return {
    type: 'done',
    entities: requireCount(value.entities, 'done.entities'),
    blockEntities: requireCount(value.blockEntities, 'done.blockEntities'),
    blockEntitiesSkipped: optionalCount(value.blockEntitiesSkipped, 'done.blockEntitiesSkipped'),
    emittedEntities: requireCount(value.emittedEntities, 'done.emittedEntities'),
    totalEntities: requireCount(value.totalEntities, 'done.totalEntities'),
    skipped: requireCount(value.skipped, 'done.skipped'),
    truncated: value.truncated === true,
    blocks: requireCount(value.blocks, 'done.blocks'),
    blockNames: parseSidecarBlockNames(value.blockNames),
    xrefs: requireCount(value.xrefs, 'done.xrefs'),
    layers: requireCount(value.layers, 'done.layers'),
    groups: optionalCount(value.groups, 'done.groups'),
    ...(bbox === undefined ? {} : { bbox }),
    elapsedMs: requireFinite(value.elapsedMs, 'done.elapsedMs'),
    parseMs: requireFinite(value.parseMs, 'done.parseMs'),
  }
}

/** 解析 `--stats` 的 stderr JSON 行；字段缺失/非法时按协议错误拒绝。 */
export function parseSidecarStats(value: unknown): DraftSidecarStats {
  if (!isRecord(value)) throw protocolError('stats 行应是对象')
  if (value.type !== 'stats') throw protocolError('stats 行的 type 必须是 "stats"')
  const peakRss =
    typeof value.peakRssBytes === 'number' && Number.isFinite(value.peakRssBytes) && value.peakRssBytes >= 0
      ? value.peakRssBytes
      : undefined
  return {
    type: 'stats',
    readMs: requireFinite(value.readMs, 'stats.readMs'),
    parseMs: requireFinite(value.parseMs, 'stats.parseMs'),
    totalMs: requireFinite(value.totalMs, 'stats.totalMs'),
    outputBytes: requireCount(value.outputBytes, 'stats.outputBytes'),
    ...(peakRss === undefined ? {} : { peakRssBytes: peakRss }),
    entities: requireCount(value.entities, 'stats.entities'),
    blockEntities: requireCount(value.blockEntities, 'stats.blockEntities'),
    blockEntitiesSkipped: optionalCount(value.blockEntitiesSkipped, 'stats.blockEntitiesSkipped'),
    emittedEntities: requireCount(value.emittedEntities, 'stats.emittedEntities'),
    totalEntities: requireCount(value.totalEntities, 'stats.totalEntities'),
    skipped: requireCount(value.skipped, 'stats.skipped'),
    truncated: value.truncated === true,
    blocks: requireCount(value.blocks, 'stats.blocks'),
    xrefs: requireCount(value.xrefs, 'stats.xrefs'),
    layers: requireCount(value.layers, 'stats.layers'),
    groups: optionalCount(value.groups, 'stats.groups'),
  }
}

// ───────────────────────────── 进程生命周期 ─────────────────────────────

interface RunState {
  header: DraftSidecarHeader | undefined
  done: DraftSidecarDone | undefined
  /** 只有 `collect = true` 才攒实体；`stream()` 只计数，不占内存。 */
  entities: unknown[]
  blocks: unknown[]
  layouts: unknown[]
  xrefs: unknown[]
  /** 编组（原始行，组装时再用 entity handle 映射成下标）。 */
  groups: DraftSidecarGroup[]
  /** 实体句柄 → `entities` 数组下标（只有 collect 时维护；编组映射用）。 */
  handleIndex: Map<number, number>
  entityCount: number
  blockCount: number
  blockEntityCount: number
  layoutCount: number
  xrefCount: number
  groupCount: number
}

/** stderr 尾部（错误信息里带上它，用户才知道 sidecar 为什么失败）。 */
function stderrTail(text: string): string {
  const trimmed = text.trim()
  if (trimmed === '') return ''
  // 只取最后 20 行，避免把 acadrust 的整段诊断塞进异常
  const lines = trimmed.split('\n')
  return lines.slice(Math.max(0, lines.length - 20)).join('\n')
}

async function prepareSource(
  source: string | Uint8Array,
): Promise<{ inputPath: string; cleanup: () => Promise<void> }> {
  if (typeof source === 'string') {
    if (source === '') throw new Error('open 需要文件路径或字节；收到空字符串')
    return { inputPath: source, cleanup: async () => {} }
  }
  if (!(source instanceof Uint8Array)) {
    throw new Error('open 的输入必须是文件路径（string）或 Uint8Array')
  }
  if (source.length === 0) throw new Error('空文件：没有可解析的内容')
  const dir = await mkdtemp(join(tmpdir(), 'bio-draft-sidecar-'))
  const inputPath = join(dir, 'input.dwg')
  await writeFile(inputPath, source)
  return {
    inputPath,
    cleanup: async () => {
      await rm(dir, { recursive: true, force: true })
    },
  }
}

function buildArgs(inputPath: string, options: DraftNativeSidecarRunOptions): string[] {
  const args = [inputPath]
  if (options.maxEntities !== undefined) {
    if (!Number.isInteger(options.maxEntities) || options.maxEntities < 0) {
      throw new Error(`maxEntities 需要非负整数，收到 ${String(options.maxEntities)}`)
    }
    args.push('--max-entities', String(options.maxEntities))
  }
  if (options.layers !== undefined && options.layers.length > 0) {
    const names = options.layers.filter((name) => name !== '')
    if (names.length === 0) throw new Error('layers 需要至少一个非空图层名')
    args.push('--layers', names.join(','))
  }
  // 2D-B：块模式 / 块名过滤 / 编组。
  if (options.blocksMode !== undefined) {
    if (!['all', 'top-level', 'none'].includes(options.blocksMode)) {
      throw new Error(
        `blocksMode 只支持 all / top-level / none，收到 ${String(options.blocksMode)}`,
      )
    }
    args.push('--blocks-mode', options.blocksMode)
  }
  // 旧开关：与 blocksMode 同时出现时以 --no-blocks 为准（它更激进，且老
  // 调用方只会传这个）。
  if (options.noBlocks === true) args.push('--no-blocks')
  if (options.blockNames !== undefined) {
    const names = options.blockNames
      .map((name) => (typeof name === 'string' ? name.trim() : ''))
      .filter((name) => name !== '')
    if (names.length === 0) throw new Error('blockNames 需要至少一个非空块名')
    args.push('--block-names', names.join(','))
  }
  if (options.groups === true) args.push('--groups')
  else if (options.groups === false) args.push('--no-groups')
  if (options.stats === true) args.push('--stats')
  if (options.format !== undefined && options.format !== 'auto') {
    args.push('--format', options.format)
  }
  return args
}

/**
 * 跑一次 sidecar：`collect` 为真时组装文档，否则只返回 done。
 *
 * 进程生命周期：超时 / abort / 回调抛错都会 `SIGKILL` 子进程并清理临时文件，
 * 不留僵尸进程或临时目录。
 */
async function runSidecar(
  binPath: string,
  source: string | Uint8Array,
  options: DraftNativeSidecarRunOptions,
  handlers: DraftSidecarHandlers | undefined,
  collect: boolean,
): Promise<{ document: DraftDocument | null; done: DraftSidecarDone }> {
  const prepared = await prepareSource(source)
  try {
    const args = buildArgs(prepared.inputPath, options)
    const state: RunState = {
      header: undefined,
      done: undefined,
      entities: [],
      blocks: [],
      layouts: [],
      xrefs: [],
      groups: [],
      handleIndex: new Map(),
      entityCount: 0,
      blockCount: 0,
      blockEntityCount: 0,
      layoutCount: 0,
      xrefCount: 0,
      groupCount: 0,
    }

    const child: ChildProcess = spawn(binPath, args, {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdout = child.stdout
    const stderr = child.stderr
    if (!stdout || !stderr) {
      child.kill('SIGKILL')
      throw new Error('无法建立与 draft-sidecar 的管道（stdout/stderr 不可用）')
    }

    let stderrText = ''
    let stderrBytes = 0
    const stderrLines = createInterface({ input: stderr, crlfDelay: Infinity })
    stderrLines.on('line', (line) => {
      handlers?.stderr?.(line)
      // 诊断行里的统计 JSON（--stats）单独解析；解析失败不改变主流程——
      // 统计只是附加信息，不能因为一行诊断格式漂移就让整张图打不开。
      if (handlers?.stats !== undefined) {
        const trimmed = line.trim()
        if (trimmed.startsWith('{')) {
          try {
            const value: unknown = JSON.parse(trimmed)
            if (isRecord(value) && value.type === 'stats') {
              handlers.stats(parseSidecarStats(value))
            }
          } catch {
            // 不是统计行 / 字段不全：忽略
          }
        }
      }
      if (stderrBytes < MAX_STDERR_BYTES) {
        stderrText += line + '\n'
        stderrBytes += line.length + 1
      }
    })

    let lineNumber = 0
    const stdoutLines = createInterface({ input: stdout, crlfDelay: Infinity })

    const handleLine = (rawLine: string): void => {
      const line = rawLine.trim()
      if (line === '') return
      handlers?.line?.(line)
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        throw protocolError(`第 ${lineNumber} 行不是合法 JSON（输出被截断？）`)
      }
      if (!isRecord(value)) throw protocolError(`第 ${lineNumber} 行应是 JSON 对象`)
      const type = value.type
      if (typeof type !== 'string') throw protocolError(`第 ${lineNumber} 行缺少 type`)
      if (type === 'header') {
        if (state.header !== undefined) throw protocolError('header 重复出现')
        state.header = parseSidecarHeader(value)
        handlers?.header?.(state.header)
        return
      }
      if (state.header === undefined) {
        throw protocolError(`第 ${lineNumber} 行是 ${type}，但 header 还没出现`)
      }
      switch (type) {
        case 'entity': {
          if (typeof value.kind !== 'string' || typeof value.layer !== 'string') {
            throw protocolError(`第 ${lineNumber} 行的 entity 缺少 kind/layer`)
          }
          const index = state.entityCount
          state.entityCount += 1
          if (collect) {
            state.entities.push(value)
            // 编组成员用句柄表示：组装时映射回实体下标（不猜、不按顺序）。
            if (typeof value.handle === 'number' && Number.isInteger(value.handle)) {
              state.handleIndex.set(value.handle, index)
            }
          }
          handlers?.entity?.(value as unknown as DraftSidecarEntity)
          break
        }
        case 'block': {
          if (typeof value.name !== 'string' || !Array.isArray(value.entities)) {
            throw protocolError(`第 ${lineNumber} 行的 block 缺少 name/entities`)
          }
          state.blockCount += 1
          state.blockEntityCount += value.entities.length
          if (collect) state.blocks.push(value)
          handlers?.block?.(value as unknown as DraftSidecarBlock)
          break
        }
        case 'xref': {
          if (typeof value.name !== 'string') {
            throw protocolError(`第 ${lineNumber} 行的 xref 缺少 name`)
          }
          state.xrefCount += 1
          if (collect) state.xrefs.push(value)
          handlers?.xref?.(value as unknown as DraftSidecarXref)
          break
        }
        case 'layout': {
          if (typeof value.name !== 'string') {
            throw protocolError(`第 ${lineNumber} 行的 layout 缺少 name`)
          }
          state.layoutCount += 1
          if (collect) state.layouts.push(value)
          handlers?.layout?.(value as unknown as DraftSidecarLayout)
          break
        }
        case 'group': {
          const group = parseSidecarGroup(value, lineNumber)
          state.groupCount += 1
          if (collect) state.groups.push(group)
          handlers?.group?.(group)
          break
        }
        case 'warning': {
          if (typeof value.code !== 'string' || typeof value.message !== 'string') {
            throw protocolError(`第 ${lineNumber} 行的 warning 缺少 code/message`)
          }
          handlers?.warning?.(value as unknown as DraftSidecarWarning)
          break
        }
        case 'done': {
          if (state.done !== undefined) throw protocolError('done 重复出现')
          state.done = parseSidecarDone(value)
          handlers?.done?.(state.done)
          break
        }
        default:
          // 协议允许新增行类型：不认识就忽略（旧后端读新 sidecar 不炸）。
          break
      }
    }

    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    await new Promise<void>((resolve, reject) => {
      let settled = false
      let timer: NodeJS.Timeout | undefined
      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        stdoutLines.close()
        stderrLines.close()
        if (error) reject(error)
        else resolve()
      }
      const fail = (error: Error) => {
        if (settled) return
        child.kill('SIGKILL')
        finish(error)
      }
      const onAbort = () => {
        const error = new Error(
          `draft-sidecar 已取消（AbortSignal）${stderrTail(stderrText) === '' ? '' : `：${stderrTail(stderrText)}`}`,
        )
        error.name = 'AbortError'
        fail(error)
      }

      if (options.signal?.aborted === true) {
        onAbort()
        return
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          fail(
            new Error(
              `draft-sidecar 超时（${timeoutMs}ms）` +
                (stderrTail(stderrText) === '' ? '' : `：${stderrTail(stderrText)}`),
            ),
          )
        }, timeoutMs)
        timer.unref()
      }

      child.on('error', (error) => {
        fail(new Error(`无法启动 draft-sidecar（${binPath}）：${error.message}`))
      })
      stdoutLines.on('line', (line) => {
        if (settled) return
        lineNumber += 1
        try {
          handleLine(line)
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)))
        }
      })
      stdout.on('error', (error) => {
        fail(new Error(`读 draft-sidecar stdout 失败：${error.message}`))
      })
      child.on('close', (code, signal) => {
        if (settled) return
        try {
          if (code !== 0) {
            const tail = stderrTail(stderrText)
            throw new Error(
              `draft-sidecar 退出码 ${String(code)}${signal === null ? '' : `（信号 ${signal}）`}` +
                (tail === '' ? '' : `：${tail}`),
            )
          }
          if (state.header === undefined) {
            throw new Error('draft-sidecar 没有输出 header（不是 v1 协议产物）')
          }
          if (state.done === undefined) {
            throw new Error('draft-sidecar 没有输出 done 行（输出被截断 / 进程提前退出）')
          }
          if (state.done.entities !== state.entityCount) {
            throw protocolError(
              `done.entities=${state.done.entities} 与实际收到的 entity 行数 ${state.entityCount} 不一致`,
            )
          }
          if (state.done.blocks !== state.blockCount) {
            throw protocolError(
              `done.blocks=${state.done.blocks} 与实际收到的 block 行数 ${state.blockCount} 不一致`,
            )
          }
          if (state.done.blockEntities !== state.blockEntityCount) {
            throw protocolError(
              `done.blockEntities=${state.done.blockEntities} 与实际收到的块内图元数 ${state.blockEntityCount} 不一致`,
            )
          }
          if (state.done.emittedEntities !== state.entityCount + state.blockEntityCount) {
            throw protocolError(
              `done.emittedEntities=${state.done.emittedEntities} 与 entity + blockEntities 之和不一致`,
            )
          }
          if (state.done.groups !== state.groupCount) {
            throw protocolError(
              `done.groups=${state.done.groups} 与实际收到的 group 行数 ${state.groupCount} 不一致`,
            )
          }
          finish()
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)))
        }
      })
    })

    const header = state.header
    const done = state.done
    if (header === undefined || done === undefined) {
      // 上面的 close 校验已保证，这里只是让类型收窄
      throw new Error('draft-sidecar 输出不完整')
    }
    if (!collect) {
      return { document: null, done }
    }

    // 组装：交给契约层的同一套降级规则（不做第二份 sanitize 实现）。
    const layerColors: { name: string; rgb: string; aci?: number }[] = []
    for (const layer of header.layers) {
      if (typeof layer.color !== 'string') continue
      layerColors.push({
        name: layer.name,
        rgb: layer.color,
        ...(layer.aci === undefined ? {} : { aci: layer.aci }),
      })
    }
    // 编组：sidecar 给成员句柄，契约要顶层下标。映射不到的成员直接丢掉
    // （截断 / 图层投影后确实不在本次输出里），组本身保留——坏成员不拖垮组。
    const groups = state.groups.map((group) => {
      const entities: number[] = []
      for (const handle of group.handles) {
        const index = state.handleIndex.get(handle)
        if (index !== undefined && !entities.includes(index)) entities.push(index)
      }
      return {
        name: group.name,
        ...(group.description === undefined ? {} : { description: group.description }),
        ...(group.unselectable === true ? { unselectable: true } : {}),
        entities,
      }
    })
    const raw = {
      format: header.format,
      layers: header.layers.map((layer) => layer.name),
      ...(layerColors.length === 0 ? {} : { layerColors }),
      entities: state.entities,
      bbox: done.bbox ?? null,
      skipped: done.skipped,
      ...(header.units === undefined ? {} : { insunits: header.units }),
      blocks: state.blocks,
      layouts: state.layouts,
      xrefs: state.xrefs,
      groups,
      // 样式表：sidecar 只转达，字段降级由 createDocumentFromRaw 统一做。
      ...(header.dimStyles === undefined ? {} : { dimStyles: header.dimStyles as never }),
      ...(header.textStyles === undefined ? {} : { textStyles: header.textStyles as never }),
      ...(header.dimStyleCurrent === undefined
        ? {}
        : { dimStyleCurrent: header.dimStyleCurrent }),
      ...(header.textStyleCurrent === undefined
        ? {}
        : { textStyleCurrent: header.textStyleCurrent }),
    }
    return { document: createDocumentFromRaw(raw), done }
  } finally {
    await prepared.cleanup()
  }
}

// ───────────────────────────── 工厂 ─────────────────────────────

/**
 * 创建原生 sidecar 后端。
 *
 * `binPath` 是 `draft-rs/target/release/draft-sidecar` 的路径；
 * 相对路径按**当前进程**的 cwd 解析（不是 options.cwd）。找不到可执行文件
 * 时不会在构造期报错——第一次 `open` 会给出带路径的错误（便于探测/回退）。
 */
export function createDraftNativeSidecarBackend(options: {
  /** sidecar 可执行文件路径。 */
  readonly binPath: string
  /** 后端版本（写进溯源）；默认 `0.1.0`（与 draft-rs 同步）。 */
  readonly version?: string
}): DraftNativeSidecarBackend {
  const binPath = options.binPath
  if (typeof binPath !== 'string' || binPath === '') {
    throw new Error('createDraftNativeSidecarBackend 需要 binPath')
  }
  const version = options.version ?? '0.1.0'

  const open = (
    source: string | Uint8Array,
    runOptions: DraftNativeSidecarRunOptions = {},
  ): Promise<DraftDocument> =>
    runSidecar(binPath, source, runOptions, undefined, true).then((result) => {
      if (result.document === null) throw new Error('sidecar 未组装文档')
      return result.document
    })

  return {
    name: 'draft-sidecar',
    version,
    open,
    openFile(path, runOptions) {
      return open(path, runOptions)
    },
    openStream(source, handlers, runOptions = {}) {
      return runSidecar(binPath, source, runOptions, handlers, true).then((result) => {
        if (result.document === null) throw new Error('sidecar 未组装文档')
        return result.document
      })
    },
    stream(source, handlers, runOptions = {}) {
      return runSidecar(binPath, source, runOptions, handlers, false).then(
        (result) => result.done,
      )
    },
    async loadBlocks(path, names, runOptions = {}) {
      const requested = names
        .map((name) => (typeof name === 'string' ? name.trim() : ''))
        .filter((name) => name !== '')
      if (requested.length === 0) {
        throw new Error('loadBlocks 需要至少一个块名')
      }
      // 块加载不该被首屏预算截断：忽略 maxEntities（否则目标块可能整块被丢）。
      const { maxEntities, ...rest } = runOptions
      void maxEntities
      const collected: DraftSidecarBlock[] = []
      let header: DraftSidecarHeader | undefined
      const { done } = await runSidecar(
        binPath,
        path,
        { ...rest, blocksMode: 'all', blockNames: requested },
        {
          header: (value) => {
            header = value
          },
          block: (block) => {
            collected.push(block)
          },
        },
        false,
      )
      const document = createDocumentFromRaw({
        format: header?.format ?? 'dxf',
        layers: [],
        entities: [],
        bbox: null,
        skipped: 0,
        blocks: collected,
      })
      const loadedNames = new Set(document.blocks.map((block) => block.name.toLowerCase()))
      const missing = requested.filter((name) => !loadedNames.has(name.toLowerCase()))
      return { blocks: document.blocks, missing, done }
    },
  }
}
