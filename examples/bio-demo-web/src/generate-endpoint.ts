/**
 * `POST /api/struct/generate` 与 `POST /api/struct/preview-generate` 的**服务端逻辑**。
 *
 * 与 HTTP 帧分开：两条端点真正做的事（解析请求、选基准文档、生成/预演、
 * 把异常翻成可操作错误）都在这里，测试可以直接调，不需要起进程。
 *
 * ## 为什么生成要放在服务端
 *
 * 轴网 → 节点的公式只有一份，住在 `@building-in-one/bio-struct-model` 的
 * `generate-frame.ts`。浏览器如果自己再算一遍数量与坐标，迟早与生成器分叉：
 * 对话框说"将生成 48 节点"，真生成出来却是 47——这类错误用户无法自查。
 * 所以对话框的统计/预览与最终生成**都请求这两个端点**，前端不复制公式。
 *
 * ## 两种模式
 *
 * | 模式 | 基准文档 | 语义 |
 * |---|---|---|
 * | `replace`（缺省） | 只保留身份（`guid` / `name` / `conventions` / 特化 / 规范集） | **从零建一个模型**：旧构件/支座/荷载/定义都不保留 |
 * | `append` | 完整基准文档 | 在**已打开**文档上追加（加第二个塔楼、加层） |
 *
 * `replace` 刻意**不**保留旧的截面 / 材料 / 荷载样式：否则同一份请求在不同
 * 机器上（一份空文档 vs 一份已经建过 C30 的文档）会得到"将新建"不同的界面，
 * 而用户看到的是"从零生成"。需要沿用已有定义时用 `append`。
 *
 * 基准文档的来源：请求里的 `document` 优先；`append` 缺省回退到**当前已打开
 * 文档**（由 HTTP 层通过 `context.currentDocument` 提供）。`replace` 在没有
 * `document` 时新建一份空白文档（缺省名 {@link NEW_DOCUMENT_NAME}）。
 *
 * ## 失败一律 400 + 结构化错误
 *
 * 生成器抛的是**给人看的中文**（"X 向第 2 跨跨度必须为正，当前 0（单位：米）…"）。
 * HTTP 层不改写它，原样放进 `error.message`；额外给 `code` 与 `field`
 * （例如 `axisX.spans[1]`）让界面能定位到具体输入框。
 *
 * `field` 是**诊断信息**，不是第二套校验：成功与否仍由生成器决定；这里只在
 * 它已经抛错之后，回头找出最可能出错的那个输入项。因此即使定位错了，也只会
 * 让错误提示的落点不精确，不会把一次合法生成判成失败。
 *
 * ## 生成后**不**求解
 *
 * 与"编辑不自动重算"的约定一致（ADR-0017 §一）：端点只返回文档与统计，
 * 不碰任何求解器；要不要算由调用方显式发起。
 */

import type {
  FrameGenerationOptions,
  FrameGenerationPreview,
  FrameGenerationReport,
} from '@building-in-one/bio-struct-model'
import { generateFrame, previewFrameGeneration, StructModelStore } from '@building-in-one/bio-struct-model'
import type { DocumentRegistries, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { validateDocumentForOpen } from '@building-in-one/bio-struct-analysis'

import { normalizeOpenDocument } from './document.ts'

/** 缺省生成模式：从零建一个模型。 */
export const DEFAULT_GENERATE_MODE = 'replace'

/** `replace` 且请求里没有基准文档时，新文档的名字。 */
export const NEW_DOCUMENT_NAME = '新工程'

/** 生成模式。 */
export type GenerateMode = 'replace' | 'append'

/**
 * 请求体（**运行时不可信**）。
 *
 * 三个字段都收成 `unknown`：它们来自 JSON，可能是数字 / 数组 / 未知枚举。
 * 先校验再交给生成器，而不是用类型断言把"未知"硬说成某个形状。
 */
export interface GenerateRequestBody {
  /** 基准文档（`ProjectDocumentV8`，v1 会先升级）。 */
  readonly document?: unknown
  /** 生成参数（`FrameGenerationOptions` 的形状由生成器校验）。 */
  readonly options?: unknown
  /** `'replace'`（缺省）或 `'append'`；其它值显式拒绝。 */
  readonly mode?: unknown
}

/** 结构化错误：HTTP 400 的响应体。 */
export interface GenerateErrorBody {
  /** 机器可读的错误种类（`invalid-mode` / `generation-failed` …）。 */
  readonly code: string
  /** 中文、可操作的原因；生成器抛出的原文，不改写。 */
  readonly message: string
  /** 出错的输入路径（如 `axisX.spans[1]`）；无法定位时为 `options`。 */
  readonly field: string
}

/** 生成成功。 */
export interface GenerateSuccess {
  readonly ok: true
  readonly mode: GenerateMode
  /** 生成后的完整文档（`replace` 时是"旧身份 + 新内容"）。 */
  readonly document: ProjectDocumentV8
  /** 本次生成的统计（节点坐标数 / 构件 / 支座 / 板 / 层数 / 说明）。 */
  readonly report: FrameGenerationReport
  /**
   * 生成结果是否"只能编辑、不能分析"。
   *
 * 口径与打开文档一致：用调用方传入的宿主特化注册表校验（未传时为空表），
 * 存在 `error` 级问题才为 `true`。生成器正常工作时恒为 `false`；留这个字段是为了让调用方在
   * "生成成功但文档仍有问题"时不必重新打开一次才知道。
   */
  readonly analysisBlocked: boolean
}

/** 生成失败（一律对应 HTTP 400）。 */
export interface GenerateFailure {
  readonly ok: false
  readonly status: 400
  readonly error: GenerateErrorBody
}

export type GenerateAttempt = GenerateSuccess | GenerateFailure

/** 预演成功：只有统计，**不写任何状态**。 */
export interface PreviewSuccess {
  readonly ok: true
  readonly preview: FrameGenerationPreview
}

export type PreviewAttempt = PreviewSuccess | GenerateFailure

/**
 * 端点需要的外部状态。
 *
 * 目前只有一项：`append` 缺省基准文档。把它做成注入而不是让本模块读工作台，
 * 是为了让纯函数在测试里不依赖进程内服务。
 */
export interface GenerateContext {
  /**
   * 当前已打开的文档；没打开时返回 `undefined`，**不要抛**。
   *
   * 只在 `append` 且请求没带 `document` 时调用。
   */
  readonly currentDocument?: () => ProjectDocumentV8 | undefined
  /**
   * 生成结果的分析禁令要用的宿主特化注册表。
   *
   * 与打开文档共用同一张活表：装了 multistory 后，生成结果里插件特有的
   * error 也必须进入分析禁令；不能再用空的默认注册表算。
   */
  readonly registries?: DocumentRegistries
}

/** 普通对象守卫（请求体来自 JSON，运行时不可信）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 安全地写出未知值（`String` / 模板插值对畸形对象可能抛）。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON：退回类型名。
  }
  return `<${typeof value}>`
}

/** 任意异常 → 可显示的一行文本（`String` 对畸形对象可能抛）。 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 造一条结构化错误。 */
function failure(code: string, message: string, field: string): GenerateFailure {
  return { ok: false, status: 400, error: { code, message, field } }
}

/** 判别 `T | GenerateFailure` 里的失败分支（`ok` 只出现在失败/成功包装上）。 */
function isGenerateFailure(value: unknown): value is GenerateFailure {
  return isRecord(value) && value['ok'] === false
}

/**
 * 解析 `mode`。
 *
 * 缺省 `replace`；未知值**不静默当 replace**——拼错 `append` 却拿到一次
 * "替换整份模型"，比直接报错危险得多。
 */
function parseMode(raw: unknown): GenerateMode | GenerateFailure {
  if (raw === undefined) return DEFAULT_GENERATE_MODE
  if (raw === 'replace' || raw === 'append') return raw
  return failure(
    'invalid-mode',
    `生成模式 ${describeValue(raw)} 不受支持；可用值：'${DEFAULT_GENERATE_MODE}'` +
      "（缺省，从零建一个模型）与 'append'（在已打开文档上追加）。",
    'mode',
  )
}

/** 解析并校验 `options` 的存在性；具体形状交给生成器。 */
function parseOptions(raw: unknown): FrameGenerationOptions | GenerateFailure {
  if (raw === undefined) {
    return failure(
      'invalid-options',
      '缺少 options：请按 FrameGenerationOptions 的形状传入 axisX / axisY / stories 等生成参数。',
      'options',
    )
  }
  if (!isRecord(raw)) {
    return failure(
      'invalid-options',
      `options 必须是对象（实际 ${describeValue(raw)}）；` +
        '请按 FrameGenerationOptions 的形状传入 axisX / axisY / stories 等生成参数。',
      'options',
    )
  }
  // 断言说明：形状由生成器的 validateOptions 负责（它对畸形输入报可操作错误，
  // 不抛 TypeError）。这里断言只表示"是一个对象"，不假装已经验过字段。
  return raw as unknown as FrameGenerationOptions
}

/**
 * 从一份已有文档抽出"身份"并清空模型内容（`replace` 用）。
 *
 * 保留：`guid` / `name` / `conventions` / `specializations` / `codes`。
 * 不保留：构件、支座、分组、荷载样式 / 工况 / 组合、截面、材料、`nextId`、
 * `analysisConfig`（回到缺省）。
 *
 * 为什么保留身份：替换的是"这份文档的内容"，不是"另存一份新工程"。
 * 保 `guid` 让后续 `/api/struct/open` 打开的仍是同一个工程标识，界面上的
 * 名称/工作区不会突然变成另一份。
 *
 * 为什么**不**保留定义：见文件头的"两种模式"。
 *
 * 所有身份字段都先过类型检查：基准文档来自磁盘 / 请求体，缺字段或类型不对
 * 时退回缺省，而不是把畸形值塞进新文档。
 */
function clearedDocument(source: ProjectDocumentV8): ProjectDocumentV8 {
  const name =
    typeof source.name === 'string' && source.name.trim() !== '' ? source.name : NEW_DOCUMENT_NAME
  const conventions =
    typeof source.conventions === 'string' && source.conventions !== ''
      ? source.conventions
      : undefined
  const specializations = Array.isArray(source.specializations)
    ? source.specializations.filter((item): item is string => typeof item === 'string')
    : undefined
  const codes = Array.isArray(source.codes)
    ? source.codes.filter((item): item is string => typeof item === 'string')
    : undefined
  const guid = typeof source.guid === 'string' ? source.guid : undefined

  // `StructModelStore` 的构造器会给缺省字段补齐分析设置等；这里用 documentV7
  // 得到一份完整 v8 文档，不手写第二份文档形状。
  return new StructModelStore({
    name,
    members: [],
    ...(guid === undefined ? {} : { guid }),
    ...(conventions === undefined ? {} : { conventions }),
    ...(specializations === undefined ? {} : { specializations }),
    ...(codes === undefined ? {} : { codes }),
  }).documentV8()
}

/** 一份全新的空白文档（`replace` 且没有基准文档时用）。 */
function blankDocument(): ProjectDocumentV8 {
  return new StructModelStore({ name: NEW_DOCUMENT_NAME, members: [] }).documentV8()
}

/**
 * 解析基准文档。
 *
 * 返回 `GenerateFailure` 或 `{ document }`。`append` 且既没给 `document`、
 * 也没有已打开文档时显式失败——静默建一份空文档再"追加"会得到一个看起来
 * 成功、实则只含本次生成内容的模型。
 */
function resolveBase(
  request: GenerateRequestBody,
  mode: GenerateMode,
  context: GenerateContext,
): ProjectDocumentV8 | GenerateFailure {
  if (request.document !== undefined) {
    let loaded: ProjectDocumentV8
    try {
      // v10 原样接受；v9 先过版本门与唯一迁移（v8 及更早拒绝；生成器只消费当前格式）。
      loaded = normalizeOpenDocument(request.document)
    } catch (error) {
      return failure('invalid-document', messageOf(error), 'document')
    }
    return mode === 'replace' ? clearedDocument(loaded) : loaded
  }

  if (mode === 'replace') return blankDocument()

  const current = context.currentDocument
  if (current === undefined) {
    return failure(
      'missing-document',
      'append 模式需要基准文档：请在 document 字段传入 ProjectDocumentV8，' +
        '或先在界面里打开一份文档再追加。',
      'document',
    )
  }
  let opened: ProjectDocumentV8 | undefined
  try {
    opened = current()
  } catch (error) {
    // 工作台在"未打开文档"时会抛；对端点来说这就是"没有基准文档"。
    return failure(
      'missing-document',
      `没有可追加的已打开文档：${messageOf(error)}；` +
        '请先打开文档，或在 document 字段显式传入基准文档。',
      'document',
    )
  }
  if (opened === undefined) {
    return failure(
      'missing-document',
      'append 模式需要基准文档：当前工作台没有已打开文档；' +
        '请先打开文档，或在 document 字段显式传入基准文档。',
      'document',
    )
  }
  return opened
}

/**
 * 从基准文档开仓库。
 *
 * `replace` 的基准已经由 {@link clearedDocument} 归一化，走严格 `from` 一定
 * 通过；`append` 的基准可能是用户给的外部文档，**严格**打开——带 error 的
 * 文档上生成会把"文档本来就不自洽"掩盖成"生成成功"，所以这类失败直接 400。
 */
function openBase(
  base: ProjectDocumentV8,
): StructModelStore | GenerateFailure {
  try {
    return StructModelStore.from(base)
  } catch (error) {
    return failure('invalid-document', messageOf(error), 'document')
  }
}

/**
 * 生成结果的分析禁令（与打开文档同一口径：宿主特化注册表、只认 `error`）。
 *
 * 校验器承诺对畸形输入报问题而不抛，所以这里不包 try/catch——包了只会把
 * "校验器坏了"变成静默的 `true`。真出现畸形文档时，会得到一条条 issue。
 */
function decideAnalysisBlocked(
  document: ProjectDocumentV8,
  registries?: DocumentRegistries,
): boolean {
  return validateDocumentForOpen(document, registries).some(
    (issue) => issue.severity === 'error',
  )
}

/** 正数校验（跨度 / 层高 / 板厚 / 恒载）。 */
function invalidPositive(value: unknown): boolean {
  return typeof value !== 'number' || !Number.isFinite(value) || value <= 0
}

/** 定位跨度数组里的第一个坏项。 */
function invalidSpanField(axis: unknown, path: string): string | undefined {
  if (!isRecord(axis)) return path
  const spans = axis['spans']
  if (!Array.isArray(spans) || spans.length === 0) return `${path}.spans`
  for (const [index, value] of spans.entries()) {
    if (invalidPositive(value)) return `${path}.spans[${index}]`
  }
  return undefined
}

/**
 * 生成器已经抛错后，回头找最可能出错的输入路径（**只用于诊断**）。
 *
 * 顺序与生成器的校验顺序一致（X 轴 → Y 轴 → 层高 → 定义 → 开关 → 荷载），
 * 这样最常见的 `axisX.spans[1]` 这类错误能精确落到输入框。定位不到时返回
 * `'options'`，表示"错误在参数整体，界面显示在底部即可"。
 */
export function locateOptionField(rawOptions: unknown): string {
  if (!isRecord(rawOptions)) return 'options'

  const axisX = invalidSpanField(rawOptions['axisX'], 'axisX')
  if (axisX !== undefined) return axisX
  const axisY = invalidSpanField(rawOptions['axisY'], 'axisY')
  if (axisY !== undefined) return axisY

  const stories = rawOptions['stories']
  if (!isRecord(stories)) return 'stories'
  const heights = stories['heights']
  if (!Array.isArray(heights) || heights.length === 0) return 'stories.heights'
  for (const [index, value] of heights.entries()) {
    if (invalidPositive(value)) return `stories.heights[${index}]`
  }
  const baseElevation = stories['baseElevation']
  if (
    baseElevation !== undefined &&
    (typeof baseElevation !== 'number' || !Number.isFinite(baseElevation))
  ) {
    return 'stories.baseElevation'
  }

  const defaults = rawOptions['defaults']
  if (defaults !== undefined && !isRecord(defaults)) return 'defaults'
  if (isRecord(defaults)) {
    for (const key of ['materialName', 'columnSection', 'beamSection'] as const) {
      const value = defaults[key]
      if (value !== undefined && (typeof value !== 'string' || value.trim() === '')) {
        return `defaults.${key}`
      }
    }
    const slabThickness = defaults['slabThickness']
    if (slabThickness !== undefined && invalidPositive(slabThickness)) {
      return 'defaults.slabThickness'
    }
  }

  const want = rawOptions['want']
  if (want !== undefined) {
    if (!isRecord(want)) return 'want'
    for (const key of ['columns', 'beams', 'slabs', 'supports'] as const) {
      const value = want[key]
      if (value !== undefined && typeof value !== 'boolean') return `want.${key}`
    }
  }

  const load = rawOptions['load']
  if (load !== undefined) {
    if (!isRecord(load)) return 'load'
    const floorDead = load['floorDead']
    if (floorDead !== undefined && invalidPositive(floorDead)) return 'load.floorDead'
    const patternName = load['patternName']
    if (
      patternName !== undefined &&
      (typeof patternName !== 'string' || patternName.trim() === '')
    ) {
      return 'load.patternName'
    }
  }

  return 'options'
}

/**
 * 处理一次生成请求（纯函数：不读写进程内状态，除 `context.currentDocument` 外无外部依赖）。
 *
 * 步骤：解析 mode → 解析 options → 选基准文档 → 开仓库 → `generateFrame` →
 * 返回文档 + 统计 + 分析禁令。`replace` 的基准只保留身份，见文件头。
 *
 * 失败**不留半成品**：生成在基准的临时仓库里进行，进程内的工作台文档完全
 * 没被碰过；调用方要么拿到完整的新文档，要么什么都没发生。
 */
export function generateRequest(
  request: GenerateRequestBody,
  context: GenerateContext = {},
): GenerateAttempt {
  const mode = parseMode(request.mode)
  if (typeof mode !== 'string') return mode

  const options = parseOptions(request.options)
  if (isGenerateFailure(options)) return options

  const base = resolveBase(request, mode, context)
  if (isGenerateFailure(base)) return base

  const store = openBase(base)
  if (isGenerateFailure(store)) return store

  let report: FrameGenerationReport
  try {
    report = generateFrame(store, options)
  } catch (error) {
    return failure('generation-failed', messageOf(error), locateOptionField(request.options))
  }

  const document = store.documentV8()
  return {
    ok: true,
    mode,
    document,
    report,
    analysisBlocked: decideAnalysisBlocked(document, context.registries),
  }
}

/**
 * 处理一次预演请求：与生成走**同一套**基准解析与生成器校验，但只返回统计，
 * 不写任何文档、不占撤销步。
 *
 * 预演与生成共用 {@link resolveBase}：对话框看到"将新建 C30"时，生成就真的
 * 会新建 C30——两处各算一套判断迟早会分叉。
 */
export function previewGenerationRequest(
  request: GenerateRequestBody,
  context: GenerateContext = {},
): PreviewAttempt {
  const mode = parseMode(request.mode)
  if (typeof mode !== 'string') return mode

  const options = parseOptions(request.options)
  if (isGenerateFailure(options)) return options

  const base = resolveBase(request, mode, context)
  if (isGenerateFailure(base)) return base

  const store = openBase(base)
  if (isGenerateFailure(store)) return store

  let preview: FrameGenerationPreview
  try {
    // 用仓库的 snapshot（与生成同一份文档形状）而不是外部原始对象：
    // 版本升级 / 归一化已经发生，预演读到的就是生成将要读到的。
    preview = previewFrameGeneration(store.documentV8(), options)
  } catch (error) {
    return failure('generation-failed', messageOf(error), locateOptionField(request.options))
  }

  return { ok: true, preview }
}
