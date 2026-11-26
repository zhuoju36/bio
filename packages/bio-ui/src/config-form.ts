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
  /**
   * 两列栅格：短字段并排，长字段（密钥 / URL / 路径）整行。
   *
   * 这是**排版选项**，不改变字段顺序、值或保存路径；缺省单列，既有调用方
   * 与测试拿到的 DOM 结构不变。
   */
  readonly twoColumn?: boolean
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

  // 两列模式才包一层栅格；单列模式仍把字段直接挂在调用方容器上，
  // 既有调用方/测试的 DOM 结构不变。
  const fieldHost = options.twoColumn === true ? document.createElement('div') : container
  if (options.twoColumn === true) {
    fieldHost.className = 'bio-config-fields'
    container.append(fieldHost)
  }

  for (const { key, field } of schema.fields) {
    const wrapper = document.createElement('div')
    const wide = options.twoColumn === true && isFullWidthField(key, field)
    wrapper.className = wide ? 'bio-config-field is-full' : 'bio-config-field'

    const secret = field.kind === 'string' && field.secret === true
    const configured = options.secrets?.[key] === true
    const control = createControl(field, options.values[key], configured, (next) => {
      void options.onChange(key, next)
    })
    // 控件标签：视觉 label 不是 <label for>（布尔字段是同行复选框），
    // 没有 for 关联时 aria-label 是屏幕阅读器唯一能拿到的字段名。
    control.setAttribute('aria-label', field.label)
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

    // 敏感字段：状态 chip 与「显示/隐藏」都从"已配置"这一事实派生，
    // 不把状态塞进描述文字里；输入框本身永不回填明文。
    let applySecretState: ((isConfigured: boolean) => void) | null = null
    if (secret) {
      const chip = document.createElement('span')
      applySecretState = (isConfigured: boolean): void => {
        chip.className = `bio-config-state ${isConfigured ? 'is-on' : 'is-off'}`
        chip.textContent = isConfigured
          ? t('bio-ui.config-form.5')
          : t('bio-ui.config-form.3')
      }
      applySecretState(configured)
      label.append(chip)
    }

    // 控件宿主：敏感字段在输入框右侧加「显示」切换。
    let controlHost: HTMLElement = control
    if (secret) {
      const row = document.createElement('div')
      row.className = 'bio-config-secret'
      const toggle = document.createElement('button')
      toggle.type = 'button'
      toggle.className = 'bio-config-secret-toggle'
      const applyToggle = (revealed: boolean): void => {
        toggle.textContent = revealed ? t('bio-ui.config-form.7') : t('bio-ui.config-form.6')
        toggle.setAttribute(
          'aria-label',
          revealed ? t('bio-ui.config-form.9') : t('bio-ui.config-form.8'),
        )
        toggle.setAttribute('aria-pressed', revealed ? 'true' : 'false')
      }
      applyToggle(false)
      toggle.addEventListener('click', () => {
        const input = control as HTMLInputElement
        const revealed = input.type === 'password'
        input.type = revealed ? 'text' : 'password'
        applyToggle(revealed)
      })
      if (options.disabled === true) toggle.setAttribute('disabled', '')
      row.append(control, toggle)
      controlHost = row
    }

    // 说明文字放在控件下方：label 只留字段名，短字段并排时不会被长说明
    // 挤成"服务/商"这种一字一行。
    let hint: HTMLElement | null = null
    if (field.description !== undefined) {
      hint = document.createElement('span')
      hint.className = 'bio-config-hint'
      hint.textContent = field.description
    }

    // 布尔：复选框与标签同一行（再附说明）；其余：label 置顶、控件在下。
    if (field.kind === 'boolean') {
      wrapper.append(control, label)
    } else {
      wrapper.append(label, controlHost)
    }
    if (hint !== null) wrapper.append(hint)
    fieldHost.append(wrapper)

    controls.set(key, {
      field,
      element: control,
      sync(value, isConfigured) {
        if (field.kind === 'boolean') {
          const input = (control.querySelector('input') ?? control) as HTMLInputElement
          input.checked = value === true
        } else if (field.kind === 'select') {
          ;(control as HTMLSelectElement).value = String(value ?? field.default)
        } else if (secret) {
          // 敏感字段不回填值（服务端给的是空串）。输入框里若已有用户刚敲的
          // 新值，那是他自己的编辑，不能被一次「别的字段保存」冲掉。
          applySecretPlaceholder(control as HTMLInputElement, isConfigured)
          applySecretState?.(isConfigured)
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
