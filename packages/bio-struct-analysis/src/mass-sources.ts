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

import type { LoadPattern, MassSourceDef } from './document.ts'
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
  readonly patternByName: ReadonlyMap<string, LoadPattern>
  /** 文档里的构件 id 集合（附加质量的锚点必须存在）。 */
  readonly memberIds: ReadonlySet<number>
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
        for (const rawLoad of entries) {
          if (!isRecord(rawLoad)) continue
          const kind: unknown = rawLoad['kind']
          if (kind === 'nodal') continue
          push(
            'mass-source-pattern-kind-unsupported',
            `${label} 引用的样式 ${JSON.stringify(patternName)} 里有 ${describeValue(kind)} 荷载：` +
              '本期质量源只支持**节点荷载**（NodalLoad，按全局 Z 分量 fz/g 转质量）。' +
              '线荷载 / 面荷载需要先折算成节点荷载，或改用附加节点质量 addedMasses；' +
              '不做静默忽略——漏算一部分质量会让频率偏高，结果看起来正常。',
            `${field}.pattern`,
          )
          break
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

/**
 * 从不可信输入里构造一条质量源定义（store 写入用；返回规范化后的值）。
 *
 * `id` 由调用方给定（新建时来自文档计数器）。**不**在这里校验名字唯一性——
 * 那需要整张表，由调用方做。字段非法时抛出可操作错误（store 的写入口约定）。
 */
export function massSourceDefinitionFrom(
  raw: unknown,
  id: number,
  context: MassSourceCheckContext,
): MassSourceDef {
  const issues = massSourceDefinitionIssues(raw, `质量源（id ${id}）`, 'massSource', context)
  const first = issues[0]
  if (first !== undefined) throw new Error(first.message)
  if (!isRecord(raw)) throw new Error('质量源定义必须是对象。')
  const name = typeof raw['name'] === 'string' ? raw['name'] : ''
  if (name.trim() === '') throw new Error('质量源缺少名字（name 必须是非空字符串）。')
  return {
    id,
    name,
    ...(typeof raw['selfWeight'] === 'boolean' ? { selfWeight: raw['selfWeight'] } : {}),
    ...(Array.isArray(raw['loadPatterns'])
      ? {
          loadPatterns: raw['loadPatterns'].map((ref) => {
            // 断言说明：massSourceDefinitionIssues 已确认每项是含非空 pattern 的对象；
            // factor 为 undefined 时省略，保持"缺省 = 1"的文档形状。
            const entry = ref as { readonly pattern: string; readonly factor?: number }
            return entry.factor === undefined
              ? { pattern: entry.pattern }
              : { pattern: entry.pattern, factor: entry.factor }
          }),
        }
      : {}),
    ...(Array.isArray(raw['addedMasses'])
      ? {
          addedMasses: raw['addedMasses'].map((entry) => {
            // 断言说明：massSourceDefinitionIssues 已确认 target/end 与 6 分量合法；
            // 这里只做形状拷贝，不再解释语义。
            const mass = entry as {
              readonly target: { readonly member: number; readonly end: 'i' | 'j' }
              readonly components: readonly number[]
            }
            // 断言说明：上面已确认 components 是长度 6 的数组且每项是有限数，
            // 断言只把下标读取从 `number | undefined` 收窄成 `number`。
            return {
              target: { member: mass.target.member, end: mass.target.end },
              components: [
                mass.components[0]!,
                mass.components[1]!,
                mass.components[2]!,
                mass.components[3]!,
                mass.components[4]!,
                mass.components[5]!,
              ] as const,
            }
          }),
        }
      : {}),
  }
}
