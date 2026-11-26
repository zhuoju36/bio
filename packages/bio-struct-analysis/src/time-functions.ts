/**
 * **时程函数**（SAP2000 风格的 "time history function"）的契约与校验。
 *
 * 波形规则只在**这一份实现**里：文档校验（打开文档时）、时程函数编辑端点
 * （保存前）与派生层（生成 IR 前）都调这里。三处各写一遍必然漂移成
 * "界面能存、派生算不了"或反过来。
 *
 * 本文件承诺：`timeFunctionWaveformIssues` 面对任何畸形输入都**不抛异常**，
 * 只返回问题清单（校验器契约，见 AGENTS.md §3）。`normalizeTimeFunctionWaveform`
 * 是派生层的抛错版本，二者共用同一个 `inspect`。
 */

import {
  MAX_TIME_SERIES_POINTS,
  isTimeSeriesKind,
} from './document.ts'
import type {
  TimeFunction,
  TimeSeriesKind,
  TimeSeriesPoint,
} from './document.ts'

/** 一条可操作问题；`field` 指到具体参数（界面据此标红输入框）。 */
export interface TimeFunctionIssue {
  readonly code: string
  readonly message: string
  readonly field: string
}

/** 规范化后的波形参数（字段与内核 `TimeSeries` 一一对应）。 */
export interface TimeFunctionWaveform {
  readonly kind: TimeSeriesKind
  readonly a?: number
  readonly b?: number
  readonly c?: number
  readonly points?: readonly TimeSeriesPoint[]
}

/** 普通对象（排除 null / 数组）。 */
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

/**
 * 波形参数检查（唯一的实现）。
 *
 * @param raw 外部不可信值（可能是整个函数对象或只有波形字段的子对象）
 * @param label 消息里的可读位置（"时程函数 X" / "荷载工况 Y 的 ..."）
 * @param fieldPrefix 问题 `field` 的前缀（`timeFunction` / `spec.groundMotionFunction`）
 */
export function inspectTimeFunctionWaveform(
  raw: unknown,
  label: string,
  fieldPrefix: string,
): { readonly issues: readonly TimeFunctionIssue[]; readonly waveform?: TimeFunctionWaveform } {
  const issues: TimeFunctionIssue[] = []
  const push = (code: string, message: string, field: string): void => {
    issues.push({ code, message, field })
  }
  if (!isRecord(raw)) {
    push(
      'time-function-invalid',
      `${label} 必须是对象（实际 ${describeValue(raw)}）；` +
        "应为 { kind: 'const' | 'linear' | 'trig' | 'table', a?, b?, c?, points? }。",
      fieldPrefix,
    )
    return { issues }
  }

  const kind: unknown = raw['kind']
  if (!isTimeSeriesKind(kind)) {
    push(
      'time-function-kind-invalid',
      `${label} 的 kind=${describeValue(kind)} 非法：可用值 const（常量）、` +
        'linear（a + b·t）、trig（a·sin(2πt/b + c)）、table（离散表格，用 points）。',
      `${fieldPrefix}.kind`,
    )
    return { issues }
  }

  // 表格波形：只按 points 求值，闭式参数不参与——混填必须显式拒绝，
  // 否则用户会以为 a 还在生效（它会被内核静默忽略）。
  if (kind === 'table') {
    const mixed = ['a', 'b', 'c'].filter((field) => raw[field] !== undefined)
    if (mixed.length > 0) {
      push(
        'time-function-table-params',
        `${label} 是 table（表格）波形，但同时给了 ${mixed.join(' / ')}：` +
          '表格波形不看 a/b/c（只按 points 线性插值、区间外取端点值），请删除以免误导。',
        `${fieldPrefix}.${mixed[0] ?? 'a'}`,
      )
    }
    const points = raw['points']
    if (points === undefined) {
      push(
        'time-function-points-missing',
        `${label} 是 table（表格）波形，但缺少 points（采样点）：` +
          '请给出至少 2 个 { t, a } 采样点，t 单位 s 且严格递增。',
        `${fieldPrefix}.points`,
      )
      return { issues }
    }
    if (!Array.isArray(points)) {
      push(
        'time-function-points-missing',
        `${label} 的 points 必须是数组（实际 ${describeValue(points)}）：` +
          '每一项是 { t: 时刻(s), a: 幅值 }。',
        `${fieldPrefix}.points`,
      )
      return { issues }
    }
    if (points.length < 2) {
      push(
        'time-function-points-too-few',
        `${label} 的 points 只有 ${points.length} 点：表格波形至少需要 2 个采样点` +
          '（少于 2 点无法定义插值区间）。',
        `${fieldPrefix}.points`,
      )
      return { issues }
    }
    if (points.length > MAX_TIME_SERIES_POINTS) {
      push(
        'time-function-points-too-many',
        `${label} 的 points 有 ${points.length} 点，超过上限 ${MAX_TIME_SERIES_POINTS} 点：` +
          '表格逐点跨 wasm 边界传给内核，请先**重采样**（而不是截断——截断会让分析窗内的波形静默变成另一段）。',
        `${fieldPrefix}.points`,
      )
      return { issues }
    }
    const normalized: TimeSeriesPoint[] = []
    let previous: number | undefined
    let orderReported = false
    for (const [index, point] of points.entries()) {
      const position = `${label} 的 points 第 ${index + 1} 点`
      if (!isRecord(point)) {
        push(
          'time-function-points-invalid',
          `${position}不是对象（实际 ${describeValue(point)}）：每点应为 { t, a }。`,
          `${fieldPrefix}.points`,
        )
        continue
      }
      const t: unknown = point['t']
      const a: unknown = point['a']
      if (!isFiniteNumber(t)) {
        push(
          'time-function-points-invalid',
          `${position}的 t=${describeValue(t)} 不是有限数（单位 s，必须严格递增）。`,
          `${fieldPrefix}.points`,
        )
        continue
      }
      if (!isFiniteNumber(a)) {
        push(
          'time-function-points-invalid',
          `${position}的 a=${describeValue(a)} 不是有限数；` +
            'NaN / Infinity 会让整条时程结果变成 NaN，内核不会报错。',
          `${fieldPrefix}.points`,
        )
        continue
      }
      if (previous !== undefined && t <= previous && !orderReported) {
        // 时间非递增只报第一处：后面每一对都会接着逆序，刷屏只会淹没要改的那处。
        push(
          'time-function-points-order',
          `${label} 的 points 时间必须严格递增：第 ${index + 1} 点 t=${String(t)} ` +
            `不大于第 ${index} 点 t=${String(previous)}（第一处逆序）；请按 t 升序重排，并删除重复时刻。`,
          `${fieldPrefix}.points`,
        )
        orderReported = true
      }
      previous = t
      normalized.push({ t, a })
    }
    if (issues.length > 0) return { issues }
    return { issues, waveform: { kind, points: normalized } }
  }

  // 闭式波形：points 没有意义。
  if (raw['points'] !== undefined) {
    push(
      'time-function-points-unexpected',
      `${label} 的 kind=${kind} 不是 table，却给了 points：` +
        '闭式波形（const / linear / trig）不使用采样点，points 会被静默忽略。' +
        "请改用 kind: 'table'，或删除 points。",
      `${fieldPrefix}.points`,
    )
  }

  const a: unknown = raw['a']
  if (!isFiniteNumber(a)) {
    push(
      'time-function-a-invalid',
      `${label} 是 ${kind}（闭式波形），但 a=${describeValue(a)} 不是有限数：` +
        'const / linear / trig 必须给出有限的 a。',
      `${fieldPrefix}.a`,
    )
  }
  const b: unknown = raw['b']
  if (kind === 'linear') {
    if (!isFiniteNumber(b)) {
      push(
        'time-function-b-invalid',
        `${label} 是 linear（线性）波形，但 b=${describeValue(b)} 不是有限数；` +
          '线性波形 a + b·t 必须给出斜率 b（单位 1/s）。',
        `${fieldPrefix}.b`,
      )
    }
  } else if (kind === 'trig') {
    if (!isFiniteNumber(b) || b <= 0) {
      push(
        'time-function-period-invalid',
        `${label} 是 trig（简谐）波形，但周期 b=${describeValue(b)} 不是正数：` +
          '简谐时程 a·sin(2πt/b + c) 的周期必须 > 0（单位 s），否则没有定义的时程。',
        `${fieldPrefix}.b`,
      )
    }
  } else if (b !== undefined && !isFiniteNumber(b)) {
    push(
      'time-function-b-invalid',
      `${label} 是 ${kind} 波形，但 b=${describeValue(b)} 不是有限数；缺省为 0。`,
      `${fieldPrefix}.b`,
    )
  }
  const c: unknown = raw['c']
  if (c !== undefined && !isFiniteNumber(c)) {
    push(
      'time-function-c-invalid',
      `${label} 的相位 c=${describeValue(c)} 不是有限数（单位 rad）；缺省为 0。`,
      `${fieldPrefix}.c`,
    )
  }
  if (issues.length > 0) return { issues }
  // 上面已确认 a 是有限数；这里的二次判断只为把类型收窄到 `number`
  // （`if (!isFiniteNumber(a)) { push }` 不会在 if 之后收窄）。
  if (!isFiniteNumber(a)) return { issues }
  return {
    issues,
    waveform: {
      kind,
      a,
      ...(isFiniteNumber(b) ? { b } : {}),
      ...(isFiniteNumber(c) ? { c } : {}),
    },
  }
}

/**
 * 时程函数的**波形参数**校验（不抛异常，供文档校验 / 编辑端点共用）。
 *
 * id / name 的唯一性不在这里：那是文档级检查（需要整张表的上下文）。
 */
export function timeFunctionWaveformIssues(
  raw: unknown,
  label = '时程函数',
  fieldPrefix = 'timeFunction',
): readonly TimeFunctionIssue[] {
  return inspectTimeFunctionWaveform(raw, label, fieldPrefix).issues
}

/**
 * 时程函数 → 规范化波形；有问题时抛**带错误码**的可操作错误（派生层用）。
 *
 * 派生是公开入口（`deriveAnalysisModel(doc)` 不要求先跑校验器），所以它不能
 * 假设文档已经过校验。错误消息以错误码开头，与校验器的 code 完全一致，
 * 用户/测试可以按码分支。
 */
export function normalizeTimeFunctionWaveform(
  raw: unknown,
  label: string,
  fieldPrefix = 'timeFunction',
): TimeFunctionWaveform {
  const inspected = inspectTimeFunctionWaveform(raw, label, fieldPrefix)
  if (inspected.waveform !== undefined && inspected.issues.length === 0) {
    return inspected.waveform
  }
  const first = inspected.issues[0]
  throw new Error(
    first === undefined
      ? `time-function-invalid: ${label} 的波形无法解析；请检查 kind / a / b / c / points。`
      : `${first.code}: ${first.message}`,
  )
}

/** 文档的时程函数 → 名字索引；畸形条目跳过（校验器会单独报）。 */
export function indexTimeFunctionsByName(
  functions: unknown,
): ReadonlyMap<string, TimeFunction> {
  const index = new Map<string, TimeFunction>()
  if (!Array.isArray(functions)) return index
  for (const entry of functions) {
    if (!isRecord(entry)) continue
    const name: unknown = entry['name']
    if (typeof name !== 'string' || name.length === 0) continue
    // 重名由校验器报 `time-function-name-duplicate`；这里取第一条，不制造第二套判定。
    if (!index.has(name)) index.set(name, entry as unknown as TimeFunction)
  }
  return index
}

/**
 * 时程函数的**显示顺序**：按 id 升序（文档里数组顺序不应成为身份）。
 *
 * 返回新数组；畸形条目跳过。
 */
export function sortedTimeFunctions(functions: unknown): readonly TimeFunction[] {
  if (!Array.isArray(functions)) return []
  const valid = functions.filter(
    (entry): entry is TimeFunction =>
      isRecord(entry) &&
      typeof entry['id'] === 'number' &&
      Number.isInteger(entry['id']) &&
      typeof entry['name'] === 'string',
  )
  return [...valid].sort((a, b) => a.id - b.id)
}
