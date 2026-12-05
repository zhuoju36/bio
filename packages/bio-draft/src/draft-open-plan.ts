/**
 * 打开图纸的**文件名白名单、路线选择与加载策略**（纯函数，可单测）。
 *
 * 这三件事在桌面端与网页演示端必须**只有一份口径**：
 *
 *  1. 文件名只允许图纸目录内的纯文件名，扩展名白名单 `.dxf` / `.dwg`，
 *     并**保留原扩展名**——旧实现会把 `x.dwg` 强行补成 `x.dwg.dxf`，等于
 *     让用户永远打不开 DWG。
 *  2. `.dwg` 只能走原生 sidecar（wasm 解析 218MB 真实图纸会 `unreachable`），
 *     缺 sidecar 时给出可操作错误，**不回退成 wasm 读字节**（回退只会产出
 *     乱码或超时，比明确报错更糟）。`.dxf` 保持既有 wasm 路径。
 *  3. 默认加载策略（2D-B 起）：DWG **按图层/可见范围 + 20 万顶层实体兜底
 *     + 大文件只加载顶层（块按需）**。首屏固定 `maxEntities = 200000`，
 *     返回 `truncated` 与 `totalEntities`；调用方可用 `layers` 先只加载需要
 *     的图层。大于 100 MiB 的 DWG 默认 `blocksMode = 'top-level'`：块内图元
 *     不展开（218MB 真机文件 3,559,845 个图元里 3,546,357 个在块定义里），
 *     `done.blockNames` 给块名清单，客户端按需加载；显式传
 *     `blocksMode: 'all'` 即恢复整份打开。命名编组默认加载（`groups: true`）。
 *     `backgroundFullIndex` 是协议预留位（首屏后继续 `stream` 全量建索引，
 *     不阻塞 UI）。
 *
 * 本模块不读文件、不起进程：服务端/桌面端拿到 `plan` 后自己决定怎么执行。
 */

/** 打开图纸时允许的扩展名（白名单；顺序即错误提示顺序）。 */
export const DRAFT_FILE_FORMATS = ['dxf', 'dwg'] as const

/** 图纸文件格式。 */
export type DraftFileFormat = (typeof DRAFT_FILE_FORMATS)[number]

/** 文件格式对应的扩展名。 */
export const DRAFT_FILE_EXTENSIONS: Readonly<Record<DraftFileFormat, string>> = Object.freeze({
  dxf: '.dxf',
  dwg: '.dwg',
})

/**
 * DWG 首屏默认实体上限（顶层 + 块内）。
 *
 * 与 draft-rs `--max-entities` 的实测一致：218MB / 356 万图元的真实图纸，
 * 20 万实体只输出 44.4 MiB、约 27s（解析仍要 18–22s），而全量是 815 MiB /
 * 2.7 GiB 常驻内存。首屏不应该要 2.7 GiB。
 */
export const DRAFT_DEFAULT_MAX_ENTITIES = 200_000

/** 超过这个大小（100 MiB）就给"首屏截断 + 可后台补全"的提示。 */
export const DRAFT_LARGE_FILE_BYTES = 100 * 1024 * 1024

/**
 * 块定义输出模式（2D-B）。
 *
 * - `all`：输出块定义与块内图元（历史行为，也是小图默认）；
 * - `top-level`：只输出顶层图元，块内图元不展开（**大图默认**：218MB 真机
 *   文件 3,559,845 个图元里 3,546,357 个在块定义里，展开它们要 29 秒 / 44MB+）；
 * - `none`：不输出块定义。
 *
 * 默认策略见 {@link draftDefaultBlocksMode}：可解释、可关闭（显式传
 * `blocksMode: 'all'` 即恢复整份打开）。
 */
export const DRAFT_BLOCKS_MODES = ['all', 'top-level', 'none'] as const

/** 块定义输出模式。 */
export type DraftBlocksMode = (typeof DRAFT_BLOCKS_MODES)[number]

/**
 * 大图（DWG > 100 MiB）的默认块模式：`top-level`。
 *
 * 小图 / DXF（wasm 路径）保持 `all`：它们的块内图元本来就少，按需加载只会
 * 多一次交互。默认值只根据**文件大小**（stat 得到，不读内容）判断，不猜内容。
 */
export function draftDefaultBlocksMode(
  format: DraftFileFormat,
  bytes: number | undefined,
): DraftBlocksMode {
  if (format !== 'dwg' || bytes === undefined) return 'all'
  return bytes > DRAFT_LARGE_FILE_BYTES ? 'top-level' : 'all'
}

/** sidecar 缺失时的安装/配置步骤（服务端与桌面端共用同一份文案）。 */
export const DRAFT_SIDECAR_INSTALL_STEPS: readonly string[] = Object.freeze([
  '桌面端：安装包随包携带 draft-sidecar（无需额外配置）',
  '开发环境：bash draft-rs/scripts/build-sidecar.sh（产物 target/release/draft-sidecar）',
  '显式指定：DRAFT_SIDECAR_BIN=/path/to/draft-sidecar 后重启服务',
])

/** 文件名解析选项。 */
export interface DraftFileNameOptions {
  /**
   * 允许的格式；缺省 `.dxf` + `.dwg`（打开/参照）。
   *
   * 写回只支持 DXF（DWG 不做写回），所以保存入口传 `['dxf']`。
   */
  readonly formats?: readonly DraftFileFormat[]
}

/** 文件名解析结果。 */
export type DraftFileNameResult =
  | { readonly ok: true; readonly name: string; readonly format: DraftFileFormat }
  | { readonly ok: false; readonly message: string }

function isFormat(value: string): value is DraftFileFormat {
  return (DRAFT_FILE_FORMATS as readonly string[]).includes(value)
}

/** 允许格式的扩展名清单（错误提示用）。 */
function formatsToText(formats: readonly DraftFileFormat[]): string {
  return formats.map((format) => DRAFT_FILE_EXTENSIONS[format]).join(' / ')
}

/**
 * 校验图纸文件名并保留原扩展名。
 *
 * - 只接受**纯文件名**（不含路径分隔符、不以 `.` 开头、不含 `..`）；
 * - 扩展名必须在白名单里（大小写不敏感，返回时保留用户写法）；
 * - **没有扩展名**时补 `.dxf`（沿用旧 UX；DWG 从不猜——猜错会把 DXF 内容
 *   当 DWG 打开）；
 * - `formats: ['dxf']` 时 `.dwg` 给出"只读、不能写回"的可读错误。
 */
export function resolveDraftFileName(
  raw: unknown,
  options: DraftFileNameOptions = {},
): DraftFileNameResult {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { ok: false, message: '文件名不能为空' }
  }
  const value = raw.trim()
  if (
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('..') ||
    value.startsWith('.')
  ) {
    return {
      ok: false,
      message: `文件名非法：${value}（只允许图纸目录内的文件名，不能带路径或以 . 开头）`,
    }
  }
  const formats = (options.formats ?? DRAFT_FILE_FORMATS).filter(isFormat)
  if (formats.length === 0) {
    return { ok: false, message: '没有允许的图纸格式（内部错误）' }
  }
  const dot = value.lastIndexOf('.')
  const hasExtension = dot > 0
  if (!hasExtension) {
    if (formats.includes('dxf')) {
      return { ok: true, name: `${value}.dxf`, format: 'dxf' }
    }
    return {
      ok: false,
      message: `文件名缺少扩展名：${value}（只支持 ${formatsToText(formats)}）`,
    }
  }
  const extension = value.slice(dot).toLowerCase()
  if (extension === '.') {
    return {
      ok: false,
      message: `文件名扩展名无效：${value}（只支持 ${formatsToText(formats)}）`,
    }
  }
  const format = extension.slice(1)
  if (!isFormat(format) || !formats.includes(format)) {
    const dwgOnlyReadOnly = format === 'dwg' && !formats.includes('dwg')
    return {
      ok: false,
      message: dwgOnlyReadOnly
        ? `DWG 是只读格式，不能写回：${value}；请另存为 .dxf`
        : `文件名非法：${value}（只支持 ${formatsToText(formats)}）`,
    }
  }
  return { ok: true, name: value, format }
}

/** 一次打开的加载参数。 */
export interface DraftOpenLimits {
  /** 最多输出多少实体（all 模式：顶层 + 块内；top-level/none：只算顶层）。`null` = 全量。 */
  readonly maxEntities: number | null
  /** 只加载这些图层；空数组 = 全部图层。 */
  readonly layers: readonly string[]
  /** 首屏后是否继续全量建索引（协议预留，不阻塞 UI）。 */
  readonly backgroundFullIndex: boolean
  /** 块定义输出模式（默认见 {@link draftDefaultBlocksMode}）。 */
  readonly blocksMode: DraftBlocksMode
  /** 是否加载命名编组（默认 `true`；DWG 大于 100MiB 时仍默认开）。 */
  readonly groups: boolean
}

/** 打开路线。 */
export type DraftOpenRoute = 'sidecar' | 'wasm'

/** 打开计划。 */
export type DraftOpenPlan =
  | {
      readonly ok: true
      readonly endpoint: 'open' | 'xref'
      readonly name: string
      readonly format: 'dwg'
      readonly route: 'sidecar'
      readonly limits: DraftOpenLimits
      /** 大文件提示（>100 MiB 且首屏截断）；没有则 `null`。 */
      readonly notice: string | null
      readonly largeFile: boolean
    }
  | {
      readonly ok: true
      readonly endpoint: 'open' | 'xref'
      readonly name: string
      readonly format: 'dxf'
      readonly route: 'wasm'
      /** DXF 走 wasm，不经过 sidecar 参数；保留同形结果便于调用方少分支。 */
      readonly limits: DraftOpenLimits
      readonly notice: null
      readonly largeFile: false
    }
  | {
      readonly ok: false
      readonly code: 'draft-sidecar-unavailable' | 'draft-open-invalid'
      readonly message: string
      /** 缺 sidecar 时的安装/配置步骤。 */
      readonly install?: readonly string[]
    }

/** 打开计划输入。 */
export interface DraftOpenPlanInput {
  /** 打开入口：主图纸 or 外部参照（两者共用同一套路线与默认策略）。 */
  readonly endpoint: 'open' | 'xref'
  /** 已通过 {@link resolveDraftFileName} 的文件名。 */
  readonly name: string
  readonly format: DraftFileFormat
  /** 文件字节数（`stat` 得到，**不读内容**）。 */
  readonly bytes?: number
  /** 原生 sidecar 是否可用。 */
  readonly sidecarAvailable?: boolean
  /** 实体上限；缺省 20 万，`0` = 不设上限。 */
  readonly maxEntities?: unknown
  /** 只加载的图层（数组）。 */
  readonly layers?: unknown
  /** 首屏后全量建索引（默认 `false`）。 */
  readonly backgroundFullIndex?: unknown
  /** 块定义输出模式；缺省按 {@link draftDefaultBlocksMode}。 */
  readonly blocksMode?: unknown
  /** 是否加载命名编组（默认 `true`）。 */
  readonly groups?: unknown
}

function formatCount(value: number): string {
  return value.toLocaleString('en-US')
}

/** 解析实体上限；返回 `null` 表示不设上限。 */
export function resolveDraftMaxEntities(
  raw: unknown,
  fallback: number | null = DRAFT_DEFAULT_MAX_ENTITIES,
): { readonly ok: true; readonly value: number | null } | { readonly ok: false; readonly message: string } {
  if (raw === undefined || raw === null) return { ok: true, value: fallback }
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
    return {
      ok: false,
      message: `maxEntities 需要非负整数（0 = 不设上限），收到 ${String(raw)}`,
    }
  }
  return { ok: true, value: raw === 0 ? null : raw }
}

/** 解析图层列表：去空白、去重、保留文件里的原始大小写。 */
export function resolveDraftLayers(
  raw: unknown,
): { readonly ok: true; readonly value: string[] } | { readonly ok: false; readonly message: string } {
  if (raw === undefined || raw === null) return { ok: true, value: [] }
  if (!Array.isArray(raw)) {
    return { ok: false, message: 'layers 需要字符串数组（图层名列表）' }
  }
  const value: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') {
      return { ok: false, message: 'layers 里每一项都应是图层名字符串' }
    }
    const trimmed = entry.trim()
    if (trimmed !== '' && !value.includes(trimmed)) value.push(trimmed)
  }
  return { ok: true, value }
}

/**
 * 解析块模式：缺省按大图策略；非法值明确报错（不静默回退）。
 */
export function resolveDraftBlocksMode(
  raw: unknown,
  fallback: DraftBlocksMode,
): { readonly ok: true; readonly value: DraftBlocksMode } | { readonly ok: false; readonly message: string } {
  if (raw === undefined || raw === null) return { ok: true, value: fallback }
  if (typeof raw !== 'string' || !(DRAFT_BLOCKS_MODES as readonly string[]).includes(raw)) {
    return {
      ok: false,
      message: `blocksMode 只支持 ${DRAFT_BLOCKS_MODES.join(' / ')}，收到 ${String(raw)}`,
    }
  }
  return { ok: true, value: raw as DraftBlocksMode }
}

/** 解析编组开关：缺省 `true`（2D-B：编组是文档数据，默认导入）。 */
export function resolveDraftGroups(
  raw: unknown,
): { readonly ok: true; readonly value: boolean } | { readonly ok: false; readonly message: string } {
  if (raw === undefined || raw === null) return { ok: true, value: true }
  if (typeof raw !== 'boolean') {
    return { ok: false, message: 'groups 需要布尔值（true = 加载命名编组，false = 不加载）' }
  }
  return { ok: true, value: raw }
}

function resolveBackgroundFullIndex(
  raw: unknown,
): { readonly ok: true; readonly value: boolean } | { readonly ok: false; readonly message: string } {
  if (raw === undefined || raw === null) return { ok: true, value: false }
  if (typeof raw !== 'boolean') {
    return { ok: false, message: 'backgroundFullIndex 需要布尔值' }
  }
  return { ok: true, value: raw }
}

/**
 * 大文件首屏提示（只在 DWG + 超过 100 MiB 时出现）。
 *
 * **不阻塞**：它是随打开结果返回/命令栏显示的一句话，不是对话框。用户可
 * 显式传 `blocksMode: 'all'` 关闭 `top-level` 默认策略。
 */
function largeFileNotice(
  bytes: number | undefined,
  format: DraftFileFormat,
  limits: DraftOpenLimits,
): string | null {
  if (format !== 'dwg' || bytes === undefined || bytes <= DRAFT_LARGE_FILE_BYTES) return null
  const megabytes = Math.round(bytes / (1024 * 1024))
  const scope =
    limits.layers.length > 0
      ? `图层 ${limits.layers.join('、')}`
      : limits.maxEntities === null
        ? '全量顶层实体'
        : `${formatCount(limits.maxEntities)} 个顶层实体`
  if (limits.blocksMode === 'top-level') {
    return (
      `文件 ${megabytes} MB（较大）：默认只加载「${scope}」与块名清单，` +
      '块内图元不展开（块可在「块管理器 → 未加载的块」按需加载）；' +
      '如需整份打开，可在打开时选「全部块」或传 blocksMode:"all"。'
    )
  }
  if (limits.blocksMode === 'none') {
    return (
      `文件 ${megabytes} MB（较大）：按「${scope}」打开，且不加载块定义；` +
      '块可按需加载（blocksMode:"all" 可恢复整份打开）。'
    )
  }
  return (
    `文件 ${megabytes} MB（较大）：将按「${scope}」打开，` +
    '其余部分可在首屏后于后台补全全量索引（不阻塞界面）。'
  )
}

/**
 * 决定一张图纸怎么打开。
 *
 * 返回错误时调用方**必须**把 `message` 原样交给用户（或写进 HTTP `error`），
 * 不要静默回退到另一个后端。
 */
export function planDraftOpen(input: DraftOpenPlanInput): DraftOpenPlan {
  const maxEntities = resolveDraftMaxEntities(input.maxEntities)
  if (maxEntities.ok !== true) {
    return { ok: false, code: 'draft-open-invalid', message: maxEntities.message }
  }
  const layers = resolveDraftLayers(input.layers)
  if (layers.ok !== true) {
    return { ok: false, code: 'draft-open-invalid', message: layers.message }
  }
  const background = resolveBackgroundFullIndex(input.backgroundFullIndex)
  if (background.ok !== true) {
    return { ok: false, code: 'draft-open-invalid', message: background.message }
  }
  // 外部参照默认仍整份加载块定义（`all`）：参照内容不会单独做"按需块加载"，
  // 默认 top-level 会让大参照在画布上直接变空。显式传 blocksMode 才改变它。
  const blocksMode = resolveDraftBlocksMode(
    input.blocksMode,
    input.endpoint === 'xref' ? 'all' : draftDefaultBlocksMode(input.format, input.bytes),
  )
  if (blocksMode.ok !== true) {
    return { ok: false, code: 'draft-open-invalid', message: blocksMode.message }
  }
  const groups = resolveDraftGroups(input.groups)
  if (groups.ok !== true) {
    return { ok: false, code: 'draft-open-invalid', message: groups.message }
  }

  if (input.format === 'dxf') {
    // DXF 走既有 wasm 路径：sidecar 参数不适用（保持同形 limits 只是少分支）。
    return {
      ok: true,
      endpoint: input.endpoint,
      name: input.name,
      format: 'dxf',
      route: 'wasm',
      limits: {
        maxEntities: null,
        layers: [],
        backgroundFullIndex: false,
        // DXF 走 wasm，块定义与编组本来就整份读入（旧路径不变）。
        blocksMode: 'all',
        groups: true,
      },
      notice: null,
      largeFile: false,
    }
  }

  if (input.sidecarAvailable !== true) {
    return {
      ok: false,
      code: 'draft-sidecar-unavailable',
      message:
        `打开 DWG 需要原生 draft-sidecar（这个进程按路径读大图纸，避免把整份文件读进 JS）：` +
        `未找到可执行文件（DRAFT_SIDECAR_BIN 与随包路径都没有）。不会回退到 wasm——` +
        'wasm 解析 218MB 级真实 DWG 会长时间无响应。',
      install: [...DRAFT_SIDECAR_INSTALL_STEPS],
    }
  }

  const value: DraftOpenLimits = {
    maxEntities: maxEntities.value,
    layers: layers.value,
    backgroundFullIndex: background.value,
    blocksMode: blocksMode.value,
    groups: groups.value,
  }
  const bytes = input.bytes
  return {
    ok: true,
    endpoint: input.endpoint,
    name: input.name,
    format: 'dwg',
    route: 'sidecar',
    limits: value,
    notice: largeFileNotice(bytes, input.format, value),
    largeFile: bytes !== undefined && bytes > DRAFT_LARGE_FILE_BYTES,
  }
}

/** sidecar 可执行文件探测输入。 */
export interface DraftSidecarBinaryInput {
  /** 插件配置里的显式路径（最高优先级）。 */
  readonly configured?: string | undefined
  /** 环境变量（默认读 `DRAFT_SIDECAR_BIN`）。 */
  readonly env?: NodeJS.ProcessEnv
  /** 随包 / 开发态候选路径。 */
  readonly candidates?: readonly string[]
  /** 存在性判断（测试注入）。 */
  readonly exists: (path: string) => boolean
}

/** sidecar 可执行文件解析结果。 */
export interface DraftSidecarBinaryResolution {
  readonly path: string | null
  readonly source: 'config' | 'env' | 'candidate' | null
  /** 探测过的全部路径（错误提示/日志用，按探测顺序）。 */
  readonly checked: readonly string[]
}

/**
 * 解析 sidecar 可执行文件路径：配置 → 环境变量 → 候选路径。
 *
 * 显式配置/环境变量指向的文件不存在时**继续探测候选**（例如开发机换过
 * 构建目录），但结果里的 `checked` 会保留这些路径，便于用户排查。
 */
export function resolveDraftSidecarBinaryPath(
  input: DraftSidecarBinaryInput,
): DraftSidecarBinaryResolution {
  const checked: string[] = []
  const configured = typeof input.configured === 'string' ? input.configured.trim() : ''
  const fromEnv = typeof input.env?.['DRAFT_SIDECAR_BIN'] === 'string'
    ? input.env['DRAFT_SIDECAR_BIN']!.trim()
    : ''
  const explicit: { path: string; source: 'config' | 'env' }[] = []
  if (configured !== '') explicit.push({ path: configured, source: 'config' })
  if (fromEnv !== '' && fromEnv !== configured) explicit.push({ path: fromEnv, source: 'env' })
  for (const entry of explicit) {
    checked.push(entry.path)
    if (input.exists(entry.path)) return { path: entry.path, source: entry.source, checked }
  }
  for (const candidate of input.candidates ?? []) {
    if (candidate === '' || checked.includes(candidate)) continue
    checked.push(candidate)
    if (input.exists(candidate)) return { path: candidate, source: 'candidate', checked }
  }
  return { path: null, source: null, checked }
}
