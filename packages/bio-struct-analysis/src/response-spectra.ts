/**
 * 命名反应谱库的**定义级检查**与**引用解析**（唯一实现）。
 *
 * 文档校验器（打开 / 保存）、模型 store（编辑端点写入）、派生层（求解前解析）
 * 都用这一份：
 *  - 校验器：把 {@link responseSpectrumDefinitionIssues} 的每条问题翻成
 *    `DocumentIssue`（`subject` 按定义下标 / id）；
 *  - store：写定义前直接取第一条问题拒绝，错误消息带具体字段；
 *  - 派生：`resolveCaseSpectrumSpec` 按 `spectrumId` 解析成
 *    `{ points, interpolation, kind }` 再交给 IR——**缺失 id 显式失败**，
 *    绝不静默按空谱 / 默认谱继续算。
 *
 * 为什么独立成文件而不是塞进 `validate-document.ts`：store 与派生层不能
 * import 校验器（那是"打开时"的逻辑，带特化注册表等重依赖），否则
 * "校验能过、派生报错"或反过来就会成为常态。与 `mass-sources.ts` 同一取舍。
 *
 * 与校验器总体约定一致：面对缺字段 / `null` / `NaN` / 未知结构时
 * **报问题并继续**，不抛异常。
 */

import type {
  DocumentLoadCase,
  ProjectDocument,
  ResponseSpectrumDef,
  ResponseSpectrumInterpolation,
  ResponseSpectrumPoint,
  ResponseSpectrumSpec,
  ResponseSpectrumUnit,
} from './document.ts'
import { RESPONSE_SPECTRUM_UNITS, spectrumValueKindOfUnit } from './document.ts'

/** 一条可操作问题；`field` 指到具体输入（界面据此标红）。 */
export interface ResponseSpectrumIssue {
  readonly code: string
  readonly message: string
  readonly field: string
}

/** 解析结果：成功给谱与定义，失败给可操作错误。 */
export type ResponseSpectrumResolution =
  | { readonly ok: true; readonly spec: ResponseSpectrumSpec; readonly definition: ResponseSpectrumDef }
  | { readonly ok: false; readonly code: string; readonly message: string; readonly field: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 安全地把未知值写进消息（不依赖可能抛错的 ToPrimitive）。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value)
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON
  }
  return `<${typeof value}>`
}

function isResponseSpectrumUnit(value: unknown): value is ResponseSpectrumUnit {
  return typeof value === 'string' && (RESPONSE_SPECTRUM_UNITS as readonly string[]).includes(value)
}

function isInterpolation(value: unknown): value is ResponseSpectrumInterpolation {
  return value === 'linear' || value === 'log-log'
}

/**
 * 检查一条**命名反应谱定义**的内容。
 *
 * `label` / `fieldPrefix` 由调用方给：校验器传 `responseSpectra[2]`，端点传
 * `谱 "GB 谱"`——错误消息要指到用户真正看得见的位置。
 *
 * 名字的空 / 唯一性**不在这里**：那需要整张定义表（唯一性）与实体 id
 * （更新时排除自己），由调用方按集合检查；这里只查字段内容。
 */
export function responseSpectrumDefinitionIssues(
  raw: unknown,
  label: string,
  fieldPrefix: string,
): ResponseSpectrumIssue[] {
  const issues: ResponseSpectrumIssue[] = []
  const push = (code: string, message: string, field: string): void => {
    issues.push({ code, message, field })
  }
  if (!isRecord(raw)) {
    push(
      'response-spectrum-invalid',
      `${label} 必须是对象 { id, name, points, damping, unit, description? }` +
        `（实际 ${describeValue(raw)}）。`,
      fieldPrefix,
    )
    return issues
  }
  const name: unknown = raw['name']
  if (typeof name !== 'string' || name.trim() === '') {
    push(
      'response-spectrum-name-invalid',
      `${label} 的 name 必须是非空字符串（实际 ${describeValue(name)}）；` +
        '谱名是列表与报告里唯一的可读标识。',
      `${fieldPrefix}.name`,
    )
  }
  const unit: unknown = raw['unit']
  if (!isResponseSpectrumUnit(unit)) {
    push(
      'response-spectrum-unit-invalid',
      `${label} 的 unit=${describeValue(unit)} 非法：只接受 'm/s²'（伪加速度谱）或 'm'（位移谱）。` +
        '量纲判断错会让响应差一个 ω² 因子。',
      `${fieldPrefix}.unit`,
    )
  }
  const damping: unknown = raw['damping']
  if (!isFiniteNumber(damping) || damping < 0 || damping >= 1) {
    push(
      'response-spectrum-damping-invalid',
      `${label} 的 damping=${describeValue(damping)} 非法：必须是 0 ≤ ζ < 1 的有限数` +
        '（CQC 的相关性系数用它；ζ ≥ 1 没有物理意义）。',
      `${fieldPrefix}.damping`,
    )
  }
  const interpolation: unknown = raw['interpolation']
  if (interpolation !== undefined && !isInterpolation(interpolation)) {
    push(
      'response-spectrum-interpolation-invalid',
      `${label} 的 interpolation=${describeValue(interpolation)} 非法：` +
        "只接受 'linear' 或 'log-log'（缺省 linear）。",
      `${fieldPrefix}.interpolation`,
    )
  }
  const description: unknown = raw['description']
  if (description !== undefined && typeof description !== 'string') {
    push(
      'response-spectrum-description-invalid',
      `${label} 的 description 必须是字符串（备注只做标注，不参与计算）。`,
      `${fieldPrefix}.description`,
    )
  }

  // 点列：与内联谱同一套规则（非空、有限、周期严格升序、值非负、log-log 全正）。
  const effectiveInterpolation: ResponseSpectrumInterpolation =
    interpolation === 'log-log' ? 'log-log' : 'linear'
  const points: unknown = raw['points']
  if (!Array.isArray(points) || points.length === 0) {
    push(
      'response-spectrum-points-invalid',
      `${label} 的 points 必须是非空数组（实际 ${describeValue(points)}）：` +
        '至少一个 { period（s）, value } 数据点。',
      `${fieldPrefix}.points`,
    )
    return issues
  }
  let previousPeriod: number | undefined
  let positivityReported = false
  for (let index = 0; index < points.length; index += 1) {
    const point: unknown = points[index]
    const pointPath = `${fieldPrefix}.points[${index}]`
    if (!isRecord(point)) {
      push(
        'response-spectrum-point-invalid',
        `${pointPath} 必须是对象 { period, value }（实际 ${describeValue(point)}）。`,
        pointPath,
      )
      continue
    }
    const period: unknown = point['period']
    if (!isFiniteNumber(period) || period < 0) {
      push(
        'response-spectrum-period-invalid',
        `${pointPath}.period=${describeValue(period)} 非法：必须是 ≥ 0 的有限数（单位 s）。`,
        `${pointPath}.period`,
      )
    } else {
      if (previousPeriod !== undefined && !(period > previousPeriod)) {
        push(
          'response-spectrum-period-order',
          `${label} 的 points 周期必须严格升序：${pointPath}.period=${String(period)} ` +
            `不大于前一个 ${String(previousPeriod)}。乱序点列会让同一周期落在不同插值区间。`,
          `${pointPath}.period`,
        )
      }
      previousPeriod = period
      if (effectiveInterpolation === 'log-log' && !(period > 0) && !positivityReported) {
        positivityReported = true
        push(
          'response-spectrum-log-log-period',
          `${label} 使用 log-log 插值，但 ${pointPath}.period=${String(period)}：` +
            "对数插值要求周期 > 0。若谱在 T=0 处有值（如 PGA），请显式写 interpolation: 'linear'。",
          `${pointPath}.period`,
        )
      }
    }
    const value: unknown = point['value']
    if (!isFiniteNumber(value) || value < 0) {
      push(
        'response-spectrum-value-invalid',
        `${pointPath}.value=${describeValue(value)} 非法：谱值是幅值，必须是有限非负数。`,
        `${pointPath}.value`,
      )
    } else if (effectiveInterpolation === 'log-log' && !(value > 0) && !positivityReported) {
      positivityReported = true
      push(
        'response-spectrum-log-log-value',
        `${label} 使用 log-log 插值，但 ${pointPath}.value=${String(value)}：` +
          "对数插值要求谱值 > 0。请换一组点列，或显式写 interpolation: 'linear'。",
        `${pointPath}.value`,
      )
    }
  }
  return issues
}

/**
 * 一条**已通过检查**的定义 → IR / 求解器使用的 {@link ResponseSpectrumSpec}。
 *
 * 不做校验：调用方必须先跑 `responseSpectrumDefinitionIssues`（或直接走
 * {@link resolveCaseSpectrumSpec}）。这样"检查"与"转换"只有一份映射，
 * 不会出现检查认 `m/s²`、转换却只认 `acceleration` 的分叉。
 */
export function responseSpectrumSpecOfDefinition(definition: ResponseSpectrumDef): ResponseSpectrumSpec {
  return {
    points: definition.points.map((point) => ({ period: point.period, value: point.value })),
    ...(definition.interpolation === undefined ? {} : { interpolation: definition.interpolation }),
    kind: spectrumValueKindOfUnit(definition.unit),
  }
}

/**
 * 文档里按 id 查命名谱。
 *
 * 返回 `undefined` 表示"没有这条定义"（缺失），调用方必须把它当**错误**处理：
 * 静默退回空谱 / 默认谱会让结果看起来完整却无据。
 */
export function findResponseSpectrum(
  responseSpectra: unknown,
  spectrumId: unknown,
): ResponseSpectrumDef | undefined {
  if (!Array.isArray(responseSpectra)) return undefined
  if (!isFiniteNumber(spectrumId) || !Number.isInteger(spectrumId)) return undefined
  for (const entry of responseSpectra) {
    if (!isRecord(entry)) continue
    if (entry['id'] === spectrumId) return entry as unknown as ResponseSpectrumDef
  }
  return undefined
}

/** 现有命名谱的可读清单（错误消息用；最多列 8 条）。 */
function describeSpectra(responseSpectra: unknown): string {
  if (!Array.isArray(responseSpectra) || responseSpectra.length === 0) return '（空）'
  const names: string[] = []
  for (const entry of responseSpectra) {
    if (!isRecord(entry)) continue
    const name: unknown = entry['name']
    const id: unknown = entry['id']
    if (typeof name === 'string' && name !== '') names.push(`${name}（id ${String(id)}）`)
    if (names.length >= 8) break
  }
  return names.length === 0 ? '（空）' : names.join('、')
}

/**
 * 反应谱工况的谱引用解析（派生层的唯一入口）。
 *
 * 两种输入形态：
 *  - `spec.spectrumId`（新）：按 id 查 `document.responseSpectra`，**必须存在**；
 *  - `spec.spectrum`（legacy）：内联点列或具名谱函数引用，行为与引入谱库前
 *    逐位一致（具名引用仍显式失败，因为谱函数注册表不存在）。
 *
 * 两者**互斥**：同时给出时报 `case-spectrum-conflict`，不猜按哪条算。
 *
 * @param loadCase 一条反应谱工况（运行时结构不可信）
 * @param responseSpectra 文档的 `responseSpectra`（不可信）
 * @returns 成功时给**内联形状**的谱（IR 只认这一种），失败时给可操作错误
 */
export function resolveCaseSpectrumSpec(
  loadCase: Readonly<Record<string, unknown>>,
  responseSpectra: unknown,
): ResponseSpectrumResolution {
  const name: unknown = loadCase['name']
  const caseLabel = typeof name === 'string' && name !== '' ? `反应谱工况 ${JSON.stringify(name)}` : '反应谱工况'
  const spec: unknown = loadCase['spec']
  if (!isRecord(spec)) {
    return {
      ok: false,
      code: 'case-spec-missing',
      message: `${caseLabel} 缺少 spec（类型专属参数），无法解析反应谱。`,
      field: 'spec',
    }
  }
  const spectrumId: unknown = spec['spectrumId']
  const legacySpectrum: unknown = spec['spectrum']
  if (spectrumId !== undefined && legacySpectrum !== undefined) {
    return {
      ok: false,
      code: 'case-spectrum-conflict',
      message:
        `${caseLabel} 同时给了 spec.spectrumId（命名谱引用）与 spec.spectrum（legacy 内联谱）：` +
        '两者互斥，无法判断按哪条谱计算。请删除 spec.spectrum，只保留 spectrumId。',
      field: 'spec.spectrumId',
    }
  }
  if (spectrumId !== undefined) {
    if (!isFiniteNumber(spectrumId) || !Number.isInteger(spectrumId) || spectrumId <= 0) {
      return {
        ok: false,
        code: 'case-spectrum-id-invalid',
        message:
          `${caseLabel} 的 spec.spectrumId=${describeValue(spectrumId)} 非法：必须是正整数` +
          '（命名谱定义里的 id）。',
        field: 'spec.spectrumId',
      }
    }
    const definition = findResponseSpectrum(responseSpectra, spectrumId)
    if (definition === undefined) {
      return {
        ok: false,
        code: 'case-spectrum-not-found',
        message:
          `${caseLabel} 引用的命名反应谱 id ${spectrumId} 不在当前文档中` +
          `（现有谱：${describeSpectra(responseSpectra)}）。` +
          '请到「定义 → 反应谱」新建/选择一条谱，或修正 spectrumId；' +
          '不会按空谱或默认谱继续计算。',
        field: 'spec.spectrumId',
      }
    }
    const issues = responseSpectrumDefinitionIssues(
      definition,
      `命名反应谱 ${JSON.stringify(String(definition.name ?? ''))}`,
      `responseSpectra[${spectrumId}]`,
    )
    const first = issues[0]
    if (first !== undefined) {
      return {
        ok: false,
        code: first.code,
        message: `${caseLabel} 引用的命名谱本身不合法：${first.message}`,
        field: first.field,
      }
    }
    return { ok: true, spec: responseSpectrumSpecOfDefinition(definition), definition }
  }
  // legacy：内联谱 / 具名谱函数引用。
  if (!isRecord(legacySpectrum)) {
    return {
      ok: false,
      code: 'case-spectrum-missing',
      message:
        `${caseLabel} 缺少 spec.spectrumId（命名谱引用）：请到「定义 → 反应谱」新建一条谱，` +
        '再在工况里选择它。平台不内置任何规范谱，不会替你挑一条后继续算。' +
        '（legacy 内联 spec.spectrum 仍可读，打开时会被迁移为命名谱。）',
      field: 'spec.spectrumId',
    }
  }
  if (legacySpectrum['kind'] === 'reference') {
    return {
      ok: false,
      code: 'spectrum-reference-not-implemented',
      message:
        `${caseLabel} 引用具名谱函数 ${describeValue(legacySpectrum['name'])}；` +
        '谱函数注册表尚未落地。请改为在「定义 → 反应谱」里建一条谱并用 spectrumId 引用。',
      field: 'spec.spectrum',
    }
  }
  if (legacySpectrum['kind'] !== 'inline') {
    return {
      ok: false,
      code: 'case-spectrum-invalid',
      message:
        `${caseLabel} 的 spec.spectrum.kind=${describeValue(legacySpectrum['kind'])} 非法；` +
        "只接受 'inline' 或 'reference'。",
      field: 'spec.spectrum.kind',
    }
  }
  const valueKind: unknown = legacySpectrum['valueKind']
  if (valueKind !== 'acceleration' && valueKind !== 'displacement') {
    return {
      ok: false,
      code: 'case-spectrum-invalid',
      message:
        `${caseLabel} 的 spec.spectrum.valueKind=${describeValue(valueKind)} 非法；` +
        "只接受 'acceleration' 或 'displacement'。",
      field: 'spec.spectrum.valueKind',
    }
  }
  const points: unknown = legacySpectrum['points']
  if (!Array.isArray(points) || points.length === 0) {
    return {
      ok: false,
      code: 'case-spectrum-invalid',
      message: `${caseLabel} 的 spec.spectrum.points 必须是非空数组。`,
      field: 'spec.spectrum.points',
    }
  }
  return {
    ok: true,
    spec: {
      points: points as readonly ResponseSpectrumPoint[],
      ...(legacySpectrum['interpolation'] === 'log-log'
        ? { interpolation: 'log-log' as const }
        : {}),
      kind: valueKind,
    },
    definition: {
      id: 0,
      name: '（内联谱）',
      points: points as readonly ResponseSpectrumPoint[],
      damping: 0.05,
      unit: valueKind === 'displacement' ? 'm' : 'm/s²',
    },
  }
}

/**
 * 引用了某条命名谱的工况名（删除保护 / 改名提示用）。
 *
 * 只看 `response-spectrum` 工况的 `spec.spectrumId`：legacy 内联谱没有引用，
 * `directions[].spectrum` 也是内联数据（不按 id 引用），都不计入。
 */
export function responseSpectrumReferenceNames(
  loadCases: readonly DocumentLoadCase[],
  spectrumId: number,
): string[] {
  const names: string[] = []
  for (const loadCase of Array.isArray(loadCases) ? loadCases : []) {
    if (loadCase === null || typeof loadCase !== 'object') continue
    if (loadCase.type !== 'response-spectrum') continue
    const spec: unknown = loadCase.spec
    if (!isRecord(spec)) continue
    if (spec['spectrumId'] === spectrumId) names.push(loadCase.name)
  }
  return names
}

/** 文档里是否已有命名谱（`document()` 快照可能缺字段 → 空数组）。 */
export function responseSpectraOf(document: Pick<ProjectDocument, 'responseSpectra'> | undefined): readonly ResponseSpectrumDef[] {
  const list: unknown = document?.responseSpectra
  return Array.isArray(list) ? (list as readonly ResponseSpectrumDef[]) : []
}
