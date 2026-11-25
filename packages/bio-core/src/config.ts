/**
 * 插件配置 schema（零依赖，实现 `@standard-schema/spec`）。
 *
 * 为什么自己写而不引入 schemastery：
 *
 * cordis 4.x 的 `Component.Config` 接受的是 **StandardSchemaV1**
 * （`@standard-schema/spec`），不是某个具体库的类型。因此任何满足该
 * interface 的对象都能直接当插件 Config 用——包括这份 120 行的实现。
 *
 * 这保住了 bio 的**契约包零运行时依赖**约定（ADR-0004），
 * 同时不牺牲"设置页从 schema 派生"的能力（ADR-0013）。
 *
 * ```ts
 * export default class MyService extends Service {
 *   static Config = defineConfig({
 *     label: '我的插件',
 *     fields: {
 *       section: { kind: 'string', label: '默认截面', default: '300x600', volatile: true },
 *     },
 *   })
 * }
 * ```
 */

/** 一个配置字段。 */
export type ConfigField =
  | {
      readonly kind: 'boolean'
      readonly label: string
      readonly default: boolean
      readonly description?: string
      /** 热改不重算。 */
      readonly volatile?: boolean
    }
  | {
      readonly kind: 'number'
      readonly label: string
      readonly default: number
      readonly min?: number
      readonly max?: number
      readonly step?: number
      readonly description?: string
      readonly volatile?: boolean
    }
  | {
      readonly kind: 'string'
      readonly label: string
      readonly default: string
      /** 正则源码（字符串，便于序列化到前端）。 */
      readonly pattern?: string
      readonly description?: string
      readonly volatile?: boolean
      /**
       * 敏感值（API Key / token 之类）。
       *
       * 只影响**展示与回传**：`describe()` 仍带这个标记，但设置服务
       * 不再把明文放进 `value`（见 `bio-settings`）；表单渲染成密码框。
       * 校验与持久化仍按普通字符串处理——插件拿到的配置里是真值。
       */
      readonly secret?: boolean
    }
  | {
      readonly kind: 'select'
      readonly label: string
      readonly default: string
      readonly values: readonly string[]
      readonly description?: string
      readonly volatile?: boolean
    }

/** 一份配置的完整声明。 */
export interface ConfigSpec {
  /** 设置页里这一节的标题。缺省用插件名。 */
  readonly label?: string
  readonly description?: string
  readonly fields: Readonly<Record<string, ConfigField>>
}

/** 校验问题（`@standard-schema/spec` 的形状）。 */
export interface ConfigIssue {
  readonly message: string
  readonly path?: readonly PropertyKey[]
}

/** 表单描述：设置页渲染所需的一切，不含运行时依赖。 */
export interface ConfigDescribe {
  readonly label?: string
  readonly description?: string
  readonly fields: readonly {
    readonly key: string
    readonly field: ConfigField
  }[]
}

/** 校验结果。 */
export type ConfigResult =
  | { readonly value: Record<string, unknown>; readonly issues?: undefined }
  | { readonly issues: readonly ConfigIssue[] }

/** bio 的配置 schema：既是 StandardSchemaV1，也能描述成表单。 */
export interface BioConfigSchema {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: 'bio'
    readonly types?: { readonly input: unknown; readonly output: Record<string, unknown> }
    readonly validate: (value: unknown) => ConfigResult
  }
  /** 供设置页使用的表单描述。 */
  describe(): ConfigDescribe
  /** 取默认值。 */
  defaults(): Record<string, unknown>
  /** 判断某个字段是否 volatile（热改不重算）。 */
  isVolatile(path: readonly string[]): boolean
}

/** 校验单个字段值。 */
function checkField(
  key: string,
  field: ConfigField,
  value: unknown,
  issues: ConfigIssue[],
): unknown {
  switch (field.kind) {
    case 'boolean':
      if (typeof value !== 'boolean') {
        issues.push({ message: `${key} 应为布尔值，实际是 ${typeof value}`, path: [key] })
        return field.default
      }
      return value
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        issues.push({ message: `${key} 应为有限数值，实际是 ${typeof value}`, path: [key] })
        return field.default
      }
      if (field.min !== undefined && value < field.min) {
        issues.push({ message: `${key} 不得小于 ${field.min}，实际是 ${value}`, path: [key] })
      }
      if (field.max !== undefined && value > field.max) {
        issues.push({ message: `${key} 不得大于 ${field.max}，实际是 ${value}`, path: [key] })
      }
      return value
    }
    case 'string': {
      if (typeof value !== 'string') {
        issues.push({ message: `${key} 应为字符串，实际是 ${typeof value}`, path: [key] })
        return field.default
      }
      if (field.pattern !== undefined && !new RegExp(field.pattern).test(value)) {
        issues.push({ message: `${key} 不匹配 ${field.pattern}`, path: [key] })
      }
      return value
    }
    case 'select':
      if (typeof value !== 'string' || !field.values.includes(value)) {
        issues.push({
          message: `${key} 只能是 ${field.values.join(' / ')} 之一，实际是 ${String(value)}`,
          path: [key],
        })
        return field.default
      }
      return value
  }
}

/**
 * 定义一个插件的配置 schema。
 *
 * 校验语义：**缺失字段补默认值，未知字段忽略**——
 * 设置页只会写已知字段，配置文件里多出的键不应让插件装载失败。
 */
export function defineConfig(spec: ConfigSpec): BioConfigSchema {
  const defaults = (): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    for (const [key, field] of Object.entries(spec.fields)) out[key] = field.default
    return out
  }

  return {
    '~standard': {
      version: 1,
      vendor: 'bio',
      validate(value: unknown): ConfigResult {
        const issues: ConfigIssue[] = []
        const input =
          value !== null && typeof value === 'object' && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : {}
        if (value !== null && typeof value === 'object' && Array.isArray(value)) {
          issues.push({ message: '配置根应为对象，实际是数组', path: [] })
        }

        const output: Record<string, unknown> = {}
        for (const [key, field] of Object.entries(spec.fields)) {
          const raw = Object.hasOwn(input, key) ? input[key] : field.default
          output[key] = checkField(key, field, raw, issues)
        }

        if (issues.length > 0) return { issues }
        return { value: output }
      },
    },

    describe(): ConfigDescribe {
      return {
        ...(spec.label !== undefined ? { label: spec.label } : {}),
        ...(spec.description !== undefined ? { description: spec.description } : {}),
        fields: Object.entries(spec.fields).map(([key, field]) => ({ key, field })),
      }
    },

    defaults,

    isVolatile(path: readonly string[]): boolean {
      const [head] = path
      if (head === undefined) return false
      const field = spec.fields[String(head)]
      return field?.volatile === true
    },
  }
}
