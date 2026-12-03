/**
 * 命名质量源的**定义级检查**（唯一的实现）。
 *
 * 文档校验器（打开 / 保存时）与模型 store（编辑端点写入时）都用这一份：
 * 两处各写一套"附加质量是否合法"的判断，迟早会漂移成"界面能存、打开才报坏"。
 * 与 `validate*` 的总体约定一致：面对缺字段 / `null` / `NaN` / 未知结构时
 * **报问题并继续**，不抛异常。
 *
 * 这里只检查**单条定义**自身；跨定义的 id / 名字唯一性由调用方按集合检查
 * （校验器要同时报重复与非法，store 则直接拒绝）。
 */

import type { LoadPattern, LoadPatternV7 } from './document.ts'
import { RESERVED_MASS_SOURCE_NAMES } from './document.ts'

/** 一条可操作问题；`field` 指到具体输入（界面据此标红）。 */
export interface MassSourceIssue {
  readonly code: string
  readonly message: string
  readonly field: string
}

/** 检查所需的上下文：样式按名索引、构件 id 集合。 */
export interface MassSourceCheckContext {
  /** 文档里的荷载样式（按名字，第一条同名生效）。 */
  readonly patternByName: ReadonlyMap<string, LoadPattern | LoadPatternV7>
  /** 文档里的构件 id 集合（附加质量的锚点必须存在）。 */
  readonly memberIds: ReadonlySet<number>
}

/**
 * 质量源能转质量的线 / 面荷载方向：**世界竖向**。
 *
 * 节点荷载按 `fz`（或 `gravity` 形式的 `|q|`）转质量；线 / 面荷载的 `direction`
 * 是文档层显式字段，`local-*` 需要单元局部轴（派生层拿不到），`global-X/Y` 是
 * 水平作用，都不该被静默折算成"重量"。
 *
 * `global-Z` 与 `gravity` 都表达竖向作用（两者的正负号约定不同），合力
 * `|q|×长度/面积` 与重力方向一致，能按 `/g` 转质量。正负号一律取绝对值——
 * **质量与荷载方向无关**，只要方向是竖向（或其反号）。
 */
export const MASS_SOURCE_LOAD_DIRECTIONS = ['global-Z', 'gravity'] as const

/**
 * 检查**一条荷载**能否按质量源规则转质量（只看种类与方向；几何量由派生层算）。
 *
 * 文档校验、store 写入口与派生层共用这一份判断：三处各写一套"这条荷载能不能
 * 转质量"，迟早会漂移成"界面能存、打开才报坏"或"校验通过、派生才失败"。
 * 与 `validate*` 的约定一致：**不抛异常**，不可转时返回一条可操作问题。
 *
 * @param rawLoad 不可信荷载（可能来自 JSON）
 * @param label 消息里的可读位置，例如 `质量源 "X" 的 loadPatterns[0]`
 * @param field 问题 `field` 前缀（界面据此标红）
 */
export function massSourceLoadIssue(
  rawLoad: unknown,
  label: string,
  field: string,
): MassSourceIssue | undefined {
  if (!isRecord(rawLoad)) {
    return {
      code: 'mass-source-pattern-load-invalid',
      message: `${label} 里的荷载不是对象（实际 ${describeValue(rawLoad)}）；已跳过该条荷载。`,
      field,
    }
  }
  const kind: unknown = rawLoad['kind']
  if (kind === 'nodal') return undefined
  if (kind === 'line' || kind === 'surface') {
    const direction: unknown = rawLoad['direction']
    if ((MASS_SOURCE_LOAD_DIRECTIONS as readonly unknown[]).includes(direction)) return undefined
    const kindLabel = kind === 'line' ? '线荷载' : '面荷载'
    return {
      code: 'mass-source-pattern-direction-unsupported',
      message:
        `${label} 的${kindLabel}方向 ${describeValue(direction)} 不能转质量：` +
        `质量源转质量只支持**世界竖向**（${MASS_SOURCE_LOAD_DIRECTIONS.join(' / ')}）` +
        '线 / 面荷载（正负都按绝对值取合力）。' +
        '请把方向改成 global-Z / gravity，或改用附加节点质量 addedMasses。',
      field,
    }
  }
  return {
    code: 'mass-source-pattern-kind-unsupported',
    message:
      `${label} 是 ${describeValue(kind)} 荷载：质量源只支持节点荷载` +
      '（分量形式按 |fz|/g，gravity 形式按 |q|/g）' +
      `与世界竖向（${MASS_SOURCE_LOAD_DIRECTIONS.join(' / ')}）的线 / 面荷载。` +
      '温度 / 应变 / 强制位移不是重量，不能按 /g 折算；请改用附加节点质量 addedMasses。',
    field,
  }
}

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
 * 检查一条质量源的定义内容（名字空/唯一性由调用方负责，这里只查保留字与字段）。
 *
 * @param raw 不可信值（可能来自 JSON）
 * @param label 消息里的可读位置，例如 `质量源 "恒载+设备"`
 * @param fieldPrefix 问题 `field` 的前缀，例如 `massSource`
 */
export function massSourceDefinitionIssues(
  raw: unknown,
  label: string,
  fieldPrefix: string,
  context: MassSourceCheckContext,
): MassSourceIssue[] {
  const issues: MassSourceIssue[] = []
  const push = (code: string, message: string, field: string): void => {
    issues.push({ code, message, field })
  }
  if (!isRecord(raw)) {
    push(
      'mass-source-invalid',
      `${label} 必须是对象（实际 ${describeValue(raw)}）；` +
        '应为 { id, name, selfWeight?, loadPatterns?, addedMasses? }。',
      fieldPrefix,
    )
    return issues
  }

  const name: unknown = raw['name']
  if (typeof name === 'string' && RESERVED_MASS_SOURCE_NAMES.includes(name)) {
    push(
      'mass-source-name-reserved',
      `${label} 使用了保留名 ${JSON.stringify(name)}；它与工况上的 legacy ` +
        'spec.massSource 取值同名，会让"这是旧语义还是新定义"无法从文档看出来。' +
        '请换一个名字（例如「恒载+附加质量」）。',
      `${fieldPrefix}.name`,
    )
  }

  const selfWeight: unknown = raw['selfWeight']
  if (selfWeight !== undefined && typeof selfWeight !== 'boolean') {
    push(
      'mass-source-self-weight-invalid',
      `${label} 的 selfWeight 必须是布尔值（实际 ${describeValue(selfWeight)}）；` +
        '缺省 true 表示计入材料密度质量，false 表示把自重质量从本工况的质量矩阵移除。',
      `${fieldPrefix}.selfWeight`,
    )
  }

  // ── 荷载样式 → 质量 ─────────────────────────────────────────────
  const rawPatterns: unknown = raw['loadPatterns']
  if (rawPatterns !== undefined) {
    if (!Array.isArray(rawPatterns)) {
      push(
        'mass-source-patterns-invalid',
        `${label} 的 loadPatterns 必须是数组（实际 ${describeValue(rawPatterns)}）；` +
          '每项是 { pattern: 样式名, factor?: 系数 }；已跳过该字段检查。',
        `${fieldPrefix}.loadPatterns`,
      )
    } else {
      for (const [index, rawRef] of rawPatterns.entries()) {
        const field = `${fieldPrefix}.loadPatterns[${index}]`
        if (!isRecord(rawRef)) {
          push('mass-source-pattern-invalid', `${label} 的 loadPatterns[${index}] 必须是对象（实际 ${describeValue(rawRef)}）。`, field)
          continue
        }
        const patternName: unknown = rawRef['pattern']
        if (typeof patternName !== 'string' || patternName.trim() === '') {
          push(
            'mass-source-pattern-missing',
            `${label} 的 loadPatterns[${index}].pattern 必须是非空样式名（实际 ${describeValue(patternName)}）。`,
            `${field}.pattern`,
          )
          continue
        }
        const factor: unknown = rawRef['factor']
        if (factor !== undefined && (!isFiniteNumber(factor) || factor < 0)) {
          push(
            'mass-source-factor-invalid',
            `${label} 对样式 ${JSON.stringify(patternName)} 的 factor=${describeValue(factor)} 非法：` +
              '必须是有限非负数（缺省 1）。',
            `${field}.factor`,
          )
        }
        const pattern = context.patternByName.get(patternName)
        if (pattern === undefined) {
          const available = [...context.patternByName.keys()]
          push(
            'mass-source-pattern-missing',
            `${label} 引用了不存在的荷载样式 ${JSON.stringify(patternName)}；` +
              (available.length > 0
                ? `现有样式：${available.map((value) => JSON.stringify(value)).join('、')}。`
                : '文档里还没有任何荷载样式。'),
            `${field}.pattern`,
          )
          continue
        }
        const loads: unknown = pattern['loads']
        const entries = Array.isArray(loads) ? loads : []
        if (entries.length === 0) {
          push(
            'mass-source-pattern-empty',
            `${label} 引用的样式 ${JSON.stringify(patternName)} 没有任何荷载，` +
              '转不出质量；请给样式加节点荷载，或删掉这条引用。',
            `${field}.pattern`,
          )
          continue
        }
        for (const [loadIndex, rawLoad] of entries.entries()) {
          // 与派生层共用 `massSourceLoadIssue`：可转质量 = 节点荷载，或世界竖向
          // （global-Z / gravity）的线 / 面荷载；其它种类 / 方向在这里就点名，
          // 不留给派生才失败。
          const loadLabel =
            `${label} 引用的样式 ${JSON.stringify(patternName)} 的 loads[${loadIndex}]`
          const issue = massSourceLoadIssue(rawLoad, loadLabel, `${field}.pattern`)
          if (issue !== undefined) push(issue.code, issue.message, issue.field)
        }
      }
    }
  }

  // ── 附加节点质量 ────────────────────────────────────────────────
  const rawAdded: unknown = raw['addedMasses']
  if (rawAdded !== undefined) {
    if (!Array.isArray(rawAdded)) {
      push(
        'mass-source-added-invalid',
        `${label} 的 addedMasses 必须是数组（实际 ${describeValue(rawAdded)}）；已跳过该字段检查。`,
        `${fieldPrefix}.addedMasses`,
      )
    } else {
      for (const [index, rawMass] of rawAdded.entries()) {
        const field = `${fieldPrefix}.addedMasses[${index}]`
        if (!isRecord(rawMass)) {
          push('mass-source-added-invalid', `${label} 的 addedMasses[${index}] 必须是对象（实际 ${describeValue(rawMass)}）。`, field)
          continue
        }
        const target: unknown = rawMass['target']
        if (!isRecord(target)) {
          push(
            'mass-source-added-target-invalid',
            `${label} 的 addedMasses[${index}] 缺少施加点 target（构件端点）：应为 ` +
              '{ target: { member: 构件 id, end: "i" | "j" }, components: [...] }。',
            `${field}.target`,
          )
        } else {
          const memberId: unknown = target['member']
          if (
            typeof memberId !== 'number' ||
            !Number.isInteger(memberId) ||
            memberId <= 0 ||
            !context.memberIds.has(memberId)
          ) {
            push(
              'mass-source-added-member-missing',
              `${label} 的 addedMasses[${index}].target.member=${describeValue(memberId)} 不在当前文档中；` +
                '附加质量锚在构件端点上（与节点荷载同一套锚定），请修正构件 id。',
              `${field}.target.member`,
            )
          }
          const end: unknown = target['end']
          if (end !== 'i' && end !== 'j') {
            push(
              'mass-source-added-end-invalid',
              `${label} 的 addedMasses[${index}].target.end=${describeValue(end)} 不被识别；可用值：i / j。`,
              `${field}.target.end`,
            )
          }
        }
        const components: unknown = rawMass['components']
        if (!Array.isArray(components) || components.length !== 6) {
          push(
            'mass-source-added-components-invalid',
            `${label} 的 addedMasses[${index}].components 必须是 6 个分量 [mX, mY, mZ, rX, rY, rZ]` +
              `（kg / kg·m²），实际 ${describeValue(components)}。`,
            `${field}.components`,
          )
          continue
        }
        let anyPositive = false
        let valid = true
        for (const [componentIndex, value] of components.entries()) {
          if (!isFiniteNumber(value) || value < 0) {
            push(
              'mass-source-added-components-invalid',
              `${label} 的 addedMasses[${index}].components[${componentIndex}]=` +
                `${describeValue(value)} 非法：必须是有限非负数（质量 / 转动惯量不能为负或 NaN）。`,
              `${field}.components`,
            )
            valid = false
            break
          }
          if (value > 0) anyPositive = true
        }
        if (valid && !anyPositive) {
          push(
            'mass-source-added-components-zero',
            `${label} 的 addedMasses[${index}].components 全为 0：一条不产生质量的附加质量没有意义，` +
              '会在结果里制造"设了却没用"的假象。请至少给一个非零分量，或删掉这条。',
            `${field}.components`,
          )
        }
      }
    }
  }

  return issues
}
