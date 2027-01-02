/**
 * 结点附加质量的**唯一校验实现**（文档校验、store 写入口、IR 校验共用）。
 *
 * 附加质量是 `Joint.mass`：6 个分量 `[mX, mY, mZ, rX, rY, rZ]`，
 * 前三个 kg、后三个 kg·m²。它属于结点本身（类似支座 / 弹簧），不再隶属于
 * 某条质量源或某条荷载样式。
 *
 * 与其它 `validate*` 函数一样：面对缺字段 / null / NaN / 非数组时**报问题并
 * 继续**，不抛异常——只读打开坏文档时必须能列出"哪里坏了"。
 */

/** 一条可操作问题；`field` 指到具体输入（界面 / 接口据此定位）。 */
export interface JointMassIssue {
  readonly code: string
  readonly message: string
  readonly field: string
}

/** 附加质量的 6 个分量名与单位（顺序与 {@link SixDof} 一致）。 */
export const JOINT_MASS_COMPONENT_KEYS = ['mX', 'mY', 'mZ', 'rX', 'rY', 'rZ'] as const

/** 6 个分量的单位（前三个 kg，后三个 kg·m²）。 */
export const JOINT_MASS_COMPONENT_UNITS = ['kg', 'kg', 'kg', 'kg·m²', 'kg·m²', 'kg·m²'] as const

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
 * 检查一条结点附加质量。返回空数组 = 合法。
 *
 * 规则与旧的 mass-source addedMasses 相同，只是锚点从「构件端点」变成结点本身：
 *  - 必须是长度 6 的数组；
 *  - 6 个分量都必须是有限非负数；
 *  - 至少一个分量为正（全零等于没设，不应在文档里留下假象）。
 */
export function jointMassIssues(raw: unknown, label: string, field: string): JointMassIssue[] {
  if (!Array.isArray(raw) || raw.length !== 6) {
    return [
      {
        code: 'joint-mass-invalid',
        message:
          `${label}的附加质量必须是 6 个分量 [mX, mY, mZ, rX, rY, rZ]（kg / kg·m²），` +
          `实际 ${describeValue(raw)}。`,
        field,
      },
    ]
  }
  let anyPositive = false
  for (const [index, value] of raw.entries()) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return [
        {
          code: 'joint-mass-invalid',
          message:
            `${label}的附加质量第 ${index} 个分量（${JOINT_MASS_COMPONENT_KEYS[index] ?? '?'}）` +
            `=${describeValue(value)} 非法：必须是有限非负数（质量 / 转动惯量不能为负、NaN 或 Infinity）。`,
          field,
        },
      ]
    }
    if (value > 0) anyPositive = true
  }
  if (!anyPositive) {
    return [
      {
        code: 'joint-mass-zero',
        message:
          `${label}的附加质量 6 个分量全为 0：不产生质量的属性没有意义，` +
          '请至少给一个非零分量，或清除该属性（删除 mass 字段）。',
        field,
      },
    ]
  }
  return []
}
