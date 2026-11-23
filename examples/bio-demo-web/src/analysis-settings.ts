/**
 * 求解设置写入口：`POST /api/struct/analysis-settings`（与 HTTP 无关的纯函数）。
 *
 * ## 为什么需要它
 *
 * 文档层有 `analysisConfig`（分析类型 / 离散化 / 质量源 / 模态阶数 / 屈曲参考工况），
 * 但演示宿主此前没有任何一条能改它的写路径：`definitions` 改材料与截面，
 * `loads` 改荷载，`generate` 整份换文档，`undo` 回退整份替换。求解设置对话框
 * 如果不新增端点，就只能 `POST /api/struct/document/open` **整份替换文档**——
 * 那会清空撤销栈（用户刚生成出来的模型撤不回去了），也不是"改一个设置"的粒度。
 *
 * ## 与其它编辑端点同构
 *
 * ```
 * 解析 { patch } → 合并到当前 analysisConfig → validateProjectDocument
 *   → service.edit(store => store.setAnalysisConfig(next))
 *   → 返回 { ok, issues, inputHash? }
 * ```
 *
 * 校验在 `edit()` **之前**：回调里抛错时前面的写入已经进了撤销栈，
 * "写了一半再报错"会让撤销粒度与用户预期对不上（与 `definitions.ts` 同一理由）。
 * 合并后的候选文档用**同一份**文档校验器验证，所以"端点接受"与"打开文档接受"
 * 是同一套判定，不会出现"对话框保存成功、重新打开却拒绝"。
 *
 * ## `patch` 语义
 *
 * - 只接受白名单键：`type` / `modal` / `buckling` / `massSource` / `discretization`；
 *   未知键**报错**而不是静默忽略——拼错 `modle` 却"保存成功"是最坏的结果。
 * - 值为 `null` = 删除该可选字段（例如清掉 `modal` 退回缺省阶数）；
 *   `type` / `discretization` 是必填字段，删除它们会被校验器报出来。
 * - `discretization` 按**整体替换**（客户端应把读到的 `shellTargetSize` 一起回传）；
 *   不做深合并：深合并不是这个端点的契约，悄悄保留旧值会让"我明明改了"变成没改。
 *
 * ## `inputHash` 为什么由这里算
 *
 * 设置写完后下一次求解是否必然重算，取决于派生 IR 的 `hashAnalysisModel`。
 * 端点算一遍并返回，界面/测试就能直接看到"改了设置 → 哈希变了"，而不必再求解一次
 * （求解可能要几秒）。算不出来（文档被编辑成暂时不可分析）时**不编造哈希**，
 * 返回可操作原因。
 */

import {
  StructSpecializationRegistry,
  hashAnalysisModel,
  validateProjectDocument,
} from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisConfig,
  AnalysisModel,
  DocumentIssue,
  ProjectDocument,
} from '@zhuoju36/bio-struct-analysis'
import type { StructModelStore } from '@zhuoju36/bio-struct-model'

/**
 * 本端点真正用到的服务面（与 `definitions.ts` 同一策略：窄接口）。
 *
 * `derivedModel` 可选：旧宿主/测试替身没有它时只是算不出 `inputHash`，
 * 编辑本身仍应成功——"看不到哈希"不等于"设置没保存"。
 */
export interface AnalysisSettingsService {
  document(): ProjectDocument
  edit(mutate: (store: StructModelStore) => void): void
  derivedModel?():
    | { readonly model: AnalysisModel; readonly fingerprint: string }
    | undefined
}

/** 允许通过本端点修改的 `analysisConfig` 键（白名单）。 */
export const ANALYSIS_SETTINGS_PATCH_KEYS = [
  'type',
  'modal',
  'buckling',
  'massSource',
  'discretization',
] as const

export type AnalysisSettingsPatchKey = (typeof ANALYSIS_SETTINGS_PATCH_KEYS)[number]

/** 请求体：`{ patch: {...} }`。 */
export interface AnalysisSettingsBody {
  readonly patch: Readonly<Partial<Record<AnalysisSettingsPatchKey, unknown>>>
}

/** 失败的形状（与其它编辑端点一致：`{ ok:false, error }`）。 */
export interface AnalysisSettingsFailure {
  readonly ok: false
  readonly error: {
    readonly code: string
    readonly message: string
    readonly field: string
  }
  /** 文档校验问题（只有走到校验那一步才有）。 */
  readonly issues?: readonly DocumentIssue[]
}

/** 成功形状：`{ ok:true, issues, inputHash? }`。 */
export interface AnalysisSettingsSuccess {
  readonly ok: true
  /** 保存后的分析设置（客户端据此刷新表单，不必再读文档）。 */
  readonly analysisConfig: AnalysisConfig
  /**
   * 候选文档的校验问题**全量**（含 warning）：例如"离散化段数 >1 但当前版本
   * 不参与派生"、"modal 设置在非 modal 类型下不生效"。没有 error 才会写入。
   */
  readonly issues: readonly DocumentIssue[]
  /** 保存后派生 IR 的哈希；算不出来时缺省（原因见 `inputHashError`）。 */
  readonly inputHash?: string
  /** 为什么没有 `inputHash`（文档暂时不可派生 / 服务没有派生入口）。 */
  readonly inputHashError?: string
}

export type AnalysisSettingsAttempt = AnalysisSettingsSuccess | AnalysisSettingsFailure

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function failure(
  code: string,
  message: string,
  field: string,
  issues?: readonly DocumentIssue[],
): AnalysisSettingsFailure {
  return {
    ok: false,
    error: { code, message, field },
    ...(issues === undefined ? {} : { issues }),
  }
}

/**
 * 校验并合并 `analysisConfig`（**不写文档**）。
 *
 * 单独导出便于测试："合并规则"与"写入口"是两件事，混在一起会让
 * "未知键被拒绝"这类判定只能经过 `edit()` 才能验证。
 */
export function mergeAnalysisSettings(
  current: AnalysisConfig,
  patch: Record<string, unknown>,
): { readonly config?: AnalysisConfig; readonly error?: AnalysisSettingsFailure } {
  const unknownKeys = Object.keys(patch).filter(
    (key) => !(ANALYSIS_SETTINGS_PATCH_KEYS as readonly string[]).includes(key),
  )
  if (unknownKeys.length > 0) {
    return {
      error: failure(
        'unknown-field',
        `不支持的求解设置字段：${unknownKeys.map((key) => JSON.stringify(key)).join('、')}；` +
          `可用字段：${ANALYSIS_SETTINGS_PATCH_KEYS.join(' / ')}。` +
          '拼错的字段不会被静默忽略（那会显示"保存成功"但设置没变）。',
        unknownKeys[0] ?? 'patch',
      ),
    }
  }

  const next: Record<string, unknown> = { ...current }
  for (const key of ANALYSIS_SETTINGS_PATCH_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue
    const value = patch[key]
    if (value === null) delete next[key]
    else next[key] = value
  }

  // 断言说明：候选对象是运行时值（patch 来自请求体），类型系统无法表达
  // "部分未知形状"；它的合法性紧接着由 validateProjectDocument 逐字段判定。
  return { config: next as unknown as AnalysisConfig }
}

/**
 * 处理一次求解设置写入。
 *
 * @param service 结构工作台服务（只用到 document / edit / derivedModel）
 * @param payload 请求体 JSON 值（`{ patch }`）
 */
export function analysisSettingsRequest(
  service: AnalysisSettingsService,
  payload: unknown,
): AnalysisSettingsAttempt {
  if (!isRecord(payload)) {
    return failure(
      'invalid-body',
      '请求体必须是对象 { patch: { … } }：求解设置按字段合并到当前 analysisConfig，' +
        '不接受整份文档替换（那会清空撤销栈）。',
      'body',
    )
  }
  if (!isRecord(payload['patch'])) {
    return failure(
      'missing-patch',
      '请求体缺少 patch 对象：请传 { patch: { type?, modal?, buckling?, massSource?, discretization? } }。' +
        '（设为 null 表示删除该可选字段。）',
      'patch',
    )
  }

  let document: ProjectDocument
  try {
    document = service.document()
  } catch (error) {
    return failure(
      'document-missing',
      `没有可编辑的文档：${messageOf(error)}。请先打开一个工作区（或调用 POST /api/struct/open）。`,
      'document',
    )
  }

  const merged = mergeAnalysisSettings(
    document.analysisConfig,
    payload['patch'] as Record<string, unknown>,
  )
  if (merged.config === undefined) {
    return merged.error ?? failure('invalid-patch', '求解设置无法合并。', 'patch')
  }
  const nextConfig = merged.config

  // 校验的是**候选文档**（其余字段原样保留）：端点接受的设置必须也是
  // 重新打开这份文档时接受的设置，不能出现"保存成功但打开被拒"。
  const report = validateProjectDocument(
    { ...document, analysisConfig: nextConfig },
    { specializations: new StructSpecializationRegistry() },
  )
  const errors = report.issues.filter((issue) => issue.severity === 'error')
  if (errors.length > 0) {
    return failure(
      'analysis-settings-invalid',
      `求解设置不合法（${errors.length} 项）：` +
        errors.map((issue) => `${issue.code}: ${issue.message}`).join('\n') +
        '\n上述设置未写入文档。',
      typeof errors[0]?.subject === 'string' ? errors[0].subject : 'analysisConfig',
      report.issues,
    )
  }

  // 写入：可撤销、发 document-changed、与求解互斥（`store.setAnalysisConfig`）。
  try {
    service.edit((store) => {
      store.setAnalysisConfig(nextConfig)
    })
  } catch (error) {
    return failure('edit-failed', `写入求解设置失败：${messageOf(error)}`, 'analysisConfig')
  }

  let inputHash: string | undefined
  let inputHashError: string | undefined
  if (typeof service.derivedModel !== 'function') {
    inputHashError = '当前宿主没有提供派生入口（derivedModel），无法给出 inputHash。'
  } else {
    try {
      const derived = service.derivedModel()
      inputHash =
        derived === undefined
          ? undefined
          : hashAnalysisModel(derived.model)
      if (inputHash === undefined) {
        inputHashError =
          '文档当前不可派生（只能编辑 / 派生失败），算不出 inputHash；' +
          '设置已保存，修好文档后再求解即可。'
      }
    } catch (error) {
      inputHashError = `派生失败，算不出 inputHash：${messageOf(error)}`
    }
  }

  return {
    ok: true,
    analysisConfig: nextConfig,
    issues: report.issues,
    ...(inputHash === undefined ? {} : { inputHash }),
    ...(inputHashError === undefined ? {} : { inputHashError }),
  }
}
