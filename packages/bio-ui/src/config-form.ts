import type { ConfigDescribe, ConfigField } from '@zhuoju36/bio-core'

/**
 * 配置表单渲染器 —— **共享组件层**的第一个成员。
 *
 * 按 [ADR-0009](../../../docs/adr/0009-ui-shared-components.md)，
 * 共享组件层该在"有第二个使用者"时才抽出来。这里出现了：
 * 每个插件一块设置页，表单长得一模一样——只有字段不同。
 *
 * 它只吃 `ConfigDescribe`（`defineConfig().describe()` 的输出），
 * 因此**插件不写任何设置界面代码**，也不需要把插件类带进浏览器。
 */

import { t } from './i18n.ts'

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
  /** 移除全部 DOM。 */
  dispose(): void
}

/** 敏感字符串字段的占位文案：只说明"配没配"，永不显示值。 */
function applySecretPlaceholder(input: HTMLInputElement, configured: boolean): void {
  input.placeholder = configured ? t('bio-ui.config-form.4') : t('bio-ui.config-form.3')
}

/** 创建一个字段控件。 */
function createControl(
  field: ConfigField,
  value: unknown,
  configured: boolean,
  onInput: (next: unknown) => void,
): HTMLElement {
  if (field.kind === 'boolean') {
    // 只给复选框：标签、覆盖标记与说明都由外层那一行提供，
    // 否则同一个标签会出现两次
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.checked = value === true
    input.addEventListener('change', () => onInput(input.checked))
    return input
  }

  if (field.kind === 'select') {
    const select = document.createElement('select')
    for (const option of field.values) {
      const item = document.createElement('option')
      item.value = option
      item.textContent = option
      if (option === value) item.selected = true
      select.append(item)
    }
    select.addEventListener('change', () => onInput(select.value))
    return select
  }

  const input = document.createElement('input')
  if (field.kind === 'string' && field.secret === true) {
    // 密码框 + 永不回填：服务端不回传明文，浏览器也不该把值写进 DOM。
    // 控件初始为空，用户输入的新值在保存前只存在这个输入框里。
    input.type = 'password'
    input.autocomplete = 'new-password'
    input.value = ''
    applySecretPlaceholder(input, configured)
    input.addEventListener('change', () => onInput(input.value))
    return input
  }

  input.type = field.kind === 'number' ? 'number' : 'text'
  if (field.kind === 'number') {
    if (field.min !== undefined) input.min = String(field.min)
    if (field.max !== undefined) input.max = String(field.max)
    if (field.step !== undefined) input.step = String(field.step)
    input.value = String(value ?? field.default)
    input.addEventListener('change', () => onInput(Number(input.value)))
  } else {
    input.value = String(value ?? field.default)
    input.addEventListener('change', () => onInput(input.value))
  }
  return input
}

/**
 * 把一份 `ConfigDescribe` 渲染成表单。
 *
 * 每个字段一行：标签 + 控件；用户层覆盖过的字段打一个标记——
 * **"这个值是谁定的"必须一眼看得见**，否则用户改了却以为是默认值。
 */
export function renderConfigForm(
  container: HTMLElement,
  schema: ConfigDescribe,
  options: ConfigFormOptions,
): ConfigFormHandle {
  const controls = new Map<
    string,
    { field: ConfigField; element: HTMLElement; sync(value: unknown, configured: boolean): void }
  >()
  const status = document.createElement('p')
  status.className = 'bio-config-status'

  for (const { key, field } of schema.fields) {
    const wrapper = document.createElement('div')
    wrapper.className = 'bio-config-field'

    const control = createControl(
      field,
      options.values[key],
      options.secrets?.[key] === true,
      (next) => {
        void options.onChange(key, next)
      },
    )
    if (options.disabled === true) {
      control.setAttribute('disabled', '')
      for (const child of control.querySelectorAll('input, select')) {
        child.setAttribute('disabled', '')
      }
    }

    const label = document.createElement('div')
    label.className = 'bio-config-label'
    const name = document.createElement('span')
    name.textContent = field.label
    label.append(name)

    if (options.overridden?.has(key) === true) {
      const badge = document.createElement('span')
      badge.className = 'bio-config-override'
      badge.textContent = t('bio-ui.config-form.1')
      badge.title = t('bio-ui.config-form.2')
      label.append(badge)
    }
    if (field.description !== undefined) {
      const hint = document.createElement('span')
      hint.className = 'bio-config-hint'
      hint.textContent = field.description
      label.append(hint)
    }

    // 布尔：复选框与标签同一行（不再单独占一行标签）
    if (field.kind === 'boolean') {
      wrapper.append(control, label)
      container.append(wrapper)
    } else {
      wrapper.append(label, control)
      container.append(wrapper)
    }

    controls.set(key, {
      field,
      element: control,
      sync(value, configured) {
        if (field.kind === 'boolean') {
          const input = (control.querySelector('input') ?? control) as HTMLInputElement
          input.checked = value === true
        } else if (field.kind === 'select') {
          ;(control as HTMLSelectElement).value = String(value ?? field.default)
        } else if (field.kind === 'string' && field.secret === true) {
          // 敏感字段不回填值（服务端给的是空串）。输入框里若已有用户刚敲的
          // 新值，那是他自己的编辑，不能被一次「别的字段保存」冲掉。
          applySecretPlaceholder(control as HTMLInputElement, configured)
        } else {
          const input = control as HTMLInputElement
          if (document.activeElement !== input) input.value = String(value ?? field.default)
        }
      },
    })
  }

  return {
    update(values, secrets) {
      for (const [key, control] of controls) control.sync(values[key], secrets?.[key] === true)
    },
    setStatus(text, kind = 'info') {
      status.textContent = text
      status.className =
        `bio-config-status${kind === 'error' ? ' is-error' : kind === 'ok' ? ' is-ok' : ''}`
    },
    dispose() {
      container.textContent = ''
    },
  }
}
