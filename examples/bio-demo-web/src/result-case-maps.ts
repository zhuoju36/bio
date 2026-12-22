/**
 * 模态 / 屈曲结果：**按工况名保留**，不再只取第一个压平到顶层。
 *
 * 求解层 `SolveResult.cases[name]` 已经按工况判别联合保存每种结果；但此前
 * 传输层只把静力类结果放进 `cases`，模态/屈曲用 `firstOutcomeOfKind` 各取
 * 第一条。一个模型有两条模态工况时，第二条会静默覆盖，前端也无法把结果与
 * 工况选择器关联起来。
 *
 * 本模块只做一件事：从求解器结果中按工况名取出所有模态/屈曲结果，并用
 * `modal-results.ts` 的同一套 JSON 安全序列化器按工况返回；`serialized-result.ts`
 * 负责把它们放进每工况判别联合。这里返回的映射只是内部索引，不是传输字段。
 */

import type { ProjectDocument, ProjectDocumentV8, SolveResult } from '@building-in-one/bio-struct-analysis'

import { bucklingResultOf, modalResultOf } from './modal-results.ts'
import type { SerializedBuckling, SerializedModal } from './modal-results.ts'

/** 按工况名索引的模态/屈曲结果映射。 */
export interface SerializedCaseOutcomeMaps {
  readonly modalCases: Readonly<Record<string, SerializedModal>>
  readonly bucklingCases: Readonly<Record<string, SerializedBuckling>>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 文档里某个屈曲工况声明的参考工况。
 *
 * 找不到同名屈曲工况或无 `spec.referenceCase` 时返回 `undefined`，不猜。
 */
function declaredReferenceCaseOf(
  document: ProjectDocument | ProjectDocumentV8 | undefined,
  caseName: string,
): string | undefined {
  if (document === undefined || document === null) return undefined
  try {
    const cases: unknown = document.loadCases
    if (!Array.isArray(cases)) return undefined
    for (const loadCase of cases) {
      if (!isRecord(loadCase)) continue
      if (loadCase['name'] !== caseName || loadCase['type'] !== 'buckling') continue
      const spec = loadCase['spec']
      if (!isRecord(spec)) return undefined
      const referenceCase = spec['referenceCase']
      return typeof referenceCase === 'string' && referenceCase !== ''
        ? referenceCase
        : undefined
    }
  } catch {
    return undefined
  }
  return undefined
}

/** 文档里第一个屈曲工况声明的参考工况（旧单工况结果/旧夹具的兼容兜底）。 */
function firstDeclaredReferenceCaseOf(
  document: ProjectDocument | ProjectDocumentV8 | undefined,
): string | undefined {
  if (document === undefined || document === null) return undefined
  try {
    const cases: unknown = document.loadCases
    if (!Array.isArray(cases)) return undefined
    const bucklingCases = cases.filter(
      (loadCase): loadCase is Record<string, unknown> =>
        isRecord(loadCase) && loadCase['type'] === 'buckling',
    )
    // 只有文档里真的只有一条屈曲工况时，才允许把它作为"名字对不上"时的兜底；
    // 多条屈曲工况必须逐条按名字取，不能拿第一条的参考工况猜所有。
    if (bucklingCases.length !== 1) return undefined
    const spec = bucklingCases[0]?.['spec']
    if (!isRecord(spec)) return undefined
    const referenceCase = spec['referenceCase']
    return typeof referenceCase === 'string' && referenceCase !== ''
      ? referenceCase
      : undefined
  } catch {
    return undefined
  }
}

/**
 * 给一条屈曲结果确定 `referenceCase`。
 *
 * 优先级与旧行为一致：本次求解显式登记的 `requestedCaseName` 优先；否则取
 * 文档里同名屈曲工况声明的 `spec.referenceCase`。名字对不上（旧夹具/旧结果）
 * 时，仅当文档只有一条屈曲工况才退回它；多条时宁可不写，也不串参考工况。
 */
function referenceCaseFor(
  document: ProjectDocument | ProjectDocumentV8 | undefined,
  caseName: string,
  requestedCaseName: string | undefined,
): string | undefined {
  if (typeof requestedCaseName === 'string' && requestedCaseName !== '') {
    return requestedCaseName
  }
  return declaredReferenceCaseOf(document, caseName) ?? firstDeclaredReferenceCaseOf(document)
}

/**
 * 从求解结果提取全部模态/屈曲结果。
 *
 * `cases` 仍只放既有静力类结果（本模块不改它的形状）；这里只补齐此前被
 * `firstOutcomeOfKind` 丢掉的信息。没有该类工况时映射为空对象，调用方按
 * "键不存在/空对象 = 没有结果"处理，不伪造条目。
 */
export function serializeCaseOutcomeMaps(
  result: SolveResult,
  document: ProjectDocument | ProjectDocumentV8 | undefined,
  requestedCaseName?: string,
): SerializedCaseOutcomeMaps {
  // 工况名是用户可写数据（ADO 文档的 loadCase 名）；普通 `{}` 上写
  // `__proto__` 会改原型而不是加键。两张映射用无原型对象。
  const modalCases: Record<string, SerializedModal> = Object.create(
    null,
  ) as Record<string, SerializedModal>
  const bucklingCases: Record<string, SerializedBuckling> = Object.create(
    null,
  ) as Record<string, SerializedBuckling>
  for (const [name, outcome] of Object.entries(result.cases)) {
    if (typeof name !== 'string' || name === '') continue
    if (outcome.kind === 'modal') {
      const modal = modalResultOf(outcome.modal)
      if (modal !== undefined) modalCases[name] = modal
      continue
    }
    if (outcome.kind === 'buckling') {
      const buckling = bucklingResultOf(
        outcome.buckling,
        referenceCaseFor(document, name, requestedCaseName),
      )
      if (buckling !== undefined) bucklingCases[name] = buckling
    }
  }
  return { modalCases, bucklingCases }
}
