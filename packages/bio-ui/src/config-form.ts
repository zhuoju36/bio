import type { ConfigDescribe, ConfigField } from '@building-in-one/bio-core'

/**
 * 配置表单渲染器 —— **共享组件层**的第一个成员。
 *
 * 按 [ADR-0009](../../../docs/adr/0009-ui-shared-components.md)，
 * 共享组件层该在"有第二个使用者"时才抽出来。这里出现了：
 * 每个插件一块设置页，表单长得一模一样——只有字段不同。
 *
 * 它只吃 `ConfigDescribe`（`defineConfig().describe()` 的输出），
 * 因此**插件不写任何设置界面代码**，也不需要把插件类带进浏览器。
 *
 * P1b：字段容器/控件/状态 chip 全部改用 `bio-ui` 原语（`Field` / `TextInput`
 * / `Select` / `Checkbox` / `StatusChip`），这里只剩 **schema 派生逻辑**：
 * 哪个字段用哪种控件、敏感字段如何隐藏、覆盖标记与"已配置"状态怎么表达。
 * 布局类 `.bio-config-fields` / `.bio-config-field` 保留（两列栅格是排版，
 * 不是控件），控件自身的尺寸/焦点环/错误色由原语样式负责。
 */

import { t } from './i18n.ts'
import { Checkbox, Field, Select, StatusChip, TextInput } from './primitives.ts'
import type { StatusChipHandle } from './primitives.ts'

/** 渲染器选项。 */
export interface ConfigFormOptions {
  /** 当前有效值（三层合并后的）。 */
  readonly values: Readonly<Record<string, unknown>>
  /** 用户层里出现过的键——用来标"已被覆盖"。 */
  readonly overridden?: ReadonlySet<string>
  /**
   * 敏感字段是否已配置（键 = 字段名）。
   *
   * 敏感字段的值**永远为空**（服务端不回传明文），所以"已配置/未配置"
   * 只能由这个标记表达。缺省视为未配置。
   */
  readonly secrets?: Readonly<Record<string, boolean>>
  /** 字段改动。 */
  onChange(key: string, value: unknown): void | Promise<void>
  /** 是否禁用全部控件。 */
  readonly disabled?: boolean
  /**
   * 两列栅格：短字段并排，长字段（密钥 / URL / 路径）整行。
   *
   * 这是**排版选项**，不改变字段顺序、值或保存路径；缺省单列。
   */
  readonly twoColumn?: boolean
}

/** 渲染结果。 */
export interface ConfigFormHandle {
  /** 用新的值刷新控件（不重建 DOM）。`secrets` 同理更新敏感字段的占位。 */
  update(
    values: Readonly<Record<string, unknown>>,
    secrets?: Readonly<Record<string, boolean>>,
  ): void
  /** 状态行。 */
  setStatus(text: string, kind?: 'info' | 'ok' | 'error'): void
  /** 移除全部 DOM，并解绑原语监听/样式引用。 */
  dispose(): void
}

/**
 * 长字段判定：只看字段名与类型，不读本地化标签。
 *
 * 服务商/模型是短字段（两列并排），接口地址 / 路径 / 密钥需要整行——
 * 这类字段的值通常长，挤在半列里只会被截断。
 */
function isFullWidthField(key: string, field: ConfigField): boolean {
  if (field.kind === 'string' && field.secret === true) return true
  if (field.kind !== 'string') return false
  return /url|uri|path|address|endpoint|prefix/i.test(key)
}

/** 敏感字符串字段的占位文案：只说明"配没配"，永不显示值。 */
function secretPlaceholder(configured: boolean): string {
  return configured ? t('bio-ui.config-form.4') : t('bio-ui.config-form.3')
}

/** 敏感字段的状态 chip 文案/色调。 */
function secretChip(configured: boolean): { text: string; tone: 'ok' | 'muted' } {
  return configured
    ? { text: t('bio-ui.config-form.5'), tone: 'ok' }
    : { text: t('bio-ui.config-form.3'), tone: 'muted' }
}

/** 一个字段的控件 + 同步/销毁钩子；字段容器由 `Field` 负责。 */
interface FieldControl {
  readonly key: string
  readonly field: ConfigField
  /** 控件根节点（交给 `Field.control`）。 */
  readonly element: HTMLElement
  /** 状态 chip（敏感字段的已配置/未配置）；其它字段为 null。 */
  readonly chip: StatusChipHandle | null
  /** 用新值/新密钥状态刷新控件（不重建任何节点）。 */
  sync(value: unknown, configured: boolean): void
  destroy(): void
}

/**
 * 造一个控件。
 *
 * 事件语义保持旧实现：值在原生 `change` 时回调，而不是每敲一个字都保存
 * （`/api/settings/update` 是一次网络写）。敏感字段用 `TextInput(reveal)`
 * 自带显示/隐藏，明文永远不写进 `value`。
 */
function createControl(
  field: ConfigField,
  key: string,
  value: unknown,
  configured: boolean,
  disabled: boolean,
  onChange: (next: unknown) => void,
): FieldControl {
  if (field.kind === 'boolean') {
    const checkbox = Checkbox({
      checked: value === true,
      disabled,
      onChange,
    })
    return {
      key,
      field,
      element: checkbox.element,
      chip: null,
      sync(next) {
        checkbox.update({ checked: next === true })
      },
      destroy: () => checkbox.destroy(),
    }
  }

  if (field.kind === 'select') {
    const select = Select({
      options: field.values.map((option) => ({ value: option, label: option })),
      value: String(value ?? field.default),
      disabled,
      onChange,
    })
    return {
      key,
      field,
      element: select.element,
      chip: null,
      sync(next) {
        select.update({ value: String(next ?? field.default) })
      },
      destroy: () => select.destroy(),
    }
  }

  if (field.kind === 'string' && field.secret === true) {
    const chip = StatusChip(secretChip(configured))
    const input = TextInput({
      type: 'password',
      autocomplete: 'new-password',
      placeholder: secretPlaceholder(configured),
      reveal: true,
      disabled,
      onChange,
    })
    // 服务端不回传明文：初始 value 永远为空，用户新输入的值在保存前只存在
    // 这个输入框里（update 也只换占位，不碰 value）。
    input.input.value = ''
    return {
      key,
      field,
      element: input.element,
      chip,
      sync(next, isConfigured) {
        // 敏感字段不参与值同步（next 恒为空串）；只刷新"配没配"这一事实。
        void next
        input.update({ placeholder: secretPlaceholder(isConfigured) })
        chip.update(secretChip(isConfigured))
      },
      destroy() {
        chip.destroy()
        input.destroy()
      },
    }
  }

  const input = TextInput({
    type: field.kind === 'number' ? 'number' : 'text',
    value: String(value ?? field.default),
    disabled,
    onChange: (next) => onChange(field.kind === 'number' ? Number(next) : next),
  })
  // TextInput 的公开属性刻意只覆盖文本输入；数字约束是原生属性，
  // 不另开 API（schema 的 min/max/step 仍然生效，浏览器校验不变）。
  if (field.kind === 'number') {
    if (field.min !== undefined) input.input.min = String(field.min)
    if (field.max !== undefined) input.input.max = String(field.max)
    if (field.step !== undefined) input.input.step = String(field.step)
  }
  return {
    key,
    field,
    element: input.element,
    chip: null,
    sync(next) {
      // 正在输入的框不覆盖：用户刚敲的值不能被"别的字段保存"冲掉。
      if (document.activeElement === input.input) return
      input.update({ value: String(next ?? field.default) })
    },
    destroy: () => input.destroy(),
  }
}

/**
 * 把一份 `ConfigDescribe` 渲染成表单。
 *
 * 每个字段一个 `Field`（label 置顶、说明在下）；用户层覆盖过的字段打一个
 * 状态 chip——**"这个值是谁定的"必须一眼看得见**，否则用户改了却以为是
 * 默认值。`options.twoColumn` 只决定外层栅格，不改变字段顺序或保存路径。
 */
export function renderConfigForm(
  container: HTMLElement,
  schema: ConfigDescribe,
  options: ConfigFormOptions,
): ConfigFormHandle {
  const controls: FieldControl[] = []
  const fieldHandles: ReturnType<typeof Field>[] = []
  const status = document.createElement('p')
  status.className = 'bio-config-status'
  status.hidden = true

  // 两列模式才包一层栅格；单列模式仍把字段直接挂在调用方容器上。
  const fieldHost = options.twoColumn === true ? document.createElement('div') : container
  if (options.twoColumn === true) {
    fieldHost.className = 'bio-config-fields'
    container.append(fieldHost)
  }

  for (const { key, field } of schema.fields) {
    const wide = options.twoColumn === true && isFullWidthField(key, field)
    const wrapper = document.createElement('div')
    wrapper.className = wide ? 'bio-config-field is-full' : 'bio-config-field'

    const configured = options.secrets?.[key] === true
    const control = createControl(
      field,
      key,
      options.values[key],
      configured,
      options.disabled === true,
      (next) => {
        void options.onChange(key, next)
      },
    )

    // 标签行附加内容：覆盖标记 + 敏感字段的已配置 chip。两者都是语义状态，
    // 放进 label 行而不是说明文字，避免与 `description` 混为一谈。
    const extras: HTMLElement[] = []
    if (options.overridden?.has(key) === true) {
      extras.push(
        StatusChip({
          text: t('bio-ui.config-form.1'),
          title: t('bio-ui.config-form.2'),
          tone: 'warn',
        }).element,
      )
    }
    if (control.chip !== null) extras.push(control.chip.element)

    const fieldHandle = Field({
      label: field.label,
      ...(field.description !== undefined ? { hint: field.description } : {}),
      ...(extras.length > 0 ? { labelExtra: extras } : {}),
      control: control.element,
    })
    fieldHandles.push(fieldHandle)
    wrapper.append(fieldHandle.element)
    fieldHost.append(wrapper)
    controls.push(control)
  }

  // 旧实现创建了状态行却没挂进 DOM，保存失败原因实际看不见；P1b 把它接回
  // 表单尾部（空文本时 hidden，不占位）。
  container.append(status)

  return {
    update(values, secrets) {
      for (const control of controls) {
        control.sync(values[control.key], secrets?.[control.key] === true)
      }
    },
    setStatus(text, kind = 'info') {
      status.textContent = text
      status.hidden = text === ''
      status.className =
        `bio-config-status${kind === 'error' ? ' is-error' : kind === 'ok' ? ' is-ok' : ''}`
    },
    dispose() {
      for (const control of controls) control.destroy()
      for (const handle of fieldHandles) handle.destroy()
      status.remove()
      container.textContent = ''
    },
  }
}
