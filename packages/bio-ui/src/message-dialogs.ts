/**
 * 统一消息对话框：`confirmDialog` / `promptDialog` / `alertDialog`。
 *
 * 为什么要有这一层：P155 之前，"未保存，确定关闭？""删除 3 个荷载样式？"
 * "输入名称" 三类交互散落在 15 个文件里，全部落到浏览器原生的
 * `confirm()` / `prompt()`：
 *
 *   - 原生弹窗是**浏览器 chrome**（浅色、系统字体、无法跟随主题），在深色
 *     工作台里像另一个程序；macOS/Windows/Linux 上按钮顺序与文案还不一样；
 *   - 原生 `confirm` 阻塞整个渲染线程：求解/预览进行中弹一个确认，日志会卡住；
 *   - 无法给"删除"用红色主操作、无法把后果写成第二行说明；
 *   - 不可测试（Node 里没有 `confirm`），各文件只好各自 `globalThis.confirm`
 *     兜底，行为随环境漂移。
 *
 * 这里复用 {@link openDialog} 的窗口壳（尺寸档位 / 页脚 / Esc / 焦点），
 * 只回答一个问题。返回 Promise，调用方 `await`，同步链路不再被阻塞。
 *
 * ## 契约
 *
 *  - 三者的窗口 id 固定（`bio-ui.message.confirm` 等）：同一时刻只会有一个
 *    同类消息框，重复调用复用同一个窗口（不会叠模态）。
 *  - 关闭（✕ / Esc / 取消）一律按"否 / null"结算，**不会**留下悬挂 Promise。
 *  - 关闭后焦点回到打开它的控件（平台对话框本身不做这件事，这里补上）。
 *  - `tone: 'danger'` 时主按钮用 danger 变体，文案必须说清对象与后果
 *    （见 docs/ui-design-spec.md §4.1）。
 */

import { t } from './i18n.ts'
import { injectStylesOnce } from './inject-styles.ts'
import { openDialog, resolveDialogDocument } from './dialog.ts'
import type { DialogHandle } from './dialog.ts'
import { Button, Field, TextInput } from './primitives.ts'

/** 主按钮语气：`danger` 用于不可逆操作。 */
export type MessageTone = 'default' | 'danger'

/** {@link confirmDialog} 的选项。 */
export interface ConfirmDialogOptions {
  /** 标题用名词短语（「删除荷载样式」），不是问句。 */
  readonly title: string
  /** 一句问句：做什么、对几个对象。 */
  readonly message: string
  /** 后果 / 可撤销性说明；显示在问题下面一行。 */
  readonly detail?: string
  readonly confirmLabel?: string
  readonly cancelLabel?: string
  /** 缺省 `default`；删除/覆盖等不可逆操作用 `danger`（红色主按钮）。 */
  readonly tone?: MessageTone
  /** 稳定 id：同一时刻只开一个同类消息框（可按语义细分）。 */
  readonly id?: string
}

/** {@link promptDialog} 的选项。 */
export interface PromptDialogOptions {
  readonly title: string
  /** 输入框的 label（必填，不许用 placeholder 代替）。 */
  readonly label: string
  /** 问题/说明；显示在输入框上方。 */
  readonly message?: string
  readonly value?: string
  readonly placeholder?: string
  readonly confirmLabel?: string
  readonly cancelLabel?: string
  /**
   * 校验：返回错误文案表示不通过（就地显示、不关窗）；返回 `null`/`''`/`undefined` 表示通过。
   *
   * 返回布尔值也接受（`false` = 不通过，用通用文案），方便旧代码迁移。
   */
  readonly validate?: (value: string) => string | boolean | null | undefined
  readonly id?: string
}

/** {@link alertDialog} 的选项。 */
export interface AlertDialogOptions {
  readonly title: string
  readonly message: string
  readonly detail?: string
  readonly confirmLabel?: string
  readonly id?: string
}

/** 稳定的窗口 id：同类消息框复用一个窗口，不叠模态。 */
export const MESSAGE_DIALOG_IDS = Object.freeze({
  confirm: 'bio-ui.message.confirm',
  prompt: 'bio-ui.message.prompt',
  alert: 'bio-ui.message.alert',
})

/** 注入消息框布局样式（幂等 + 引用计数由注入器管；不引用会把计数器漏掉）。 */
function ensureMessageStyles(doc: Document): void {
  injectStylesOnce('bio-ui.message-dialogs', MESSAGE_DIALOG_STYLES, { doc })
}

/**
 * 取当前宿主文档：与 `openDialog` 同一个解析顺序（注入的 doc → global document）。
 *
 * 不用 `globalThis.document`：Node/测试里它是 undefined，而宿主注入的 doc 才是
 * 真实窗口所在的文档。
 */
function resolveDocument(): Document {
  return resolveDialogDocument()
}

/**
 * 记住"谁打开的"：关闭后把焦点还回去。
 *
 * 平台对话框只负责自己的焦点，不记录打开者；丢失焦点对键盘用户是硬伤
 * （表格里删一行后焦点掉到 body，下一次 Tab 从页面顶部开始）。
 */
function rememberOpener(doc: Document): HTMLElement | null {
  const active = doc.activeElement as HTMLElement | null
  if (active === null || typeof active !== 'object') return null
  return typeof active.focus === 'function' ? active : null
}

function restoreFocus(opener: HTMLElement | null): void {
  if (opener === null) return
  try {
    opener.focus()
  } catch {
    // 打开者可能已经随列表重绘被移除：焦点回不去不是错误。
  }
}

/** 消息正文 + 可选的第二行说明。 */
function appendMessage(
  handle: DialogHandle,
  message: string,
  detail: string | undefined,
): HTMLElement {
  const doc = handle.body.ownerDocument ?? resolveDocument()
  const body = doc.createElement('div')
  body.className = 'bio-message-body'

  const text = doc.createElement('p')
  text.className = 'bio-message-text'
  text.textContent = message
  body.append(text)

  if (detail !== undefined && detail.trim() !== '') {
    const note = doc.createElement('p')
    note.className = 'bio-message-detail'
    note.textContent = detail
    body.append(note)
  }

  handle.body.append(body)
  return body
}

/** 页脚两个按钮（取消在左、主操作在右；全产品一致）。 */
function createActions(
  handle: DialogHandle,
  options: {
    confirmLabel: string
    cancelLabel?: string | undefined
    tone: MessageTone
    onConfirm: () => void
    onCancel: () => void
  },
): { readonly confirm: HTMLButtonElement; readonly cancel: HTMLButtonElement | null } {
  const doc = handle.body.ownerDocument ?? resolveDocument()
  const actions = doc.createElement('div')
  actions.className = 'bio-message-actions'

  let cancel: HTMLButtonElement | null = null
  if (options.cancelLabel !== undefined) {
    const cancelButton = Button(
      {
        label: options.cancelLabel,
        variant: 'secondary',
        size: 'sm',
        onClick: options.onCancel,
      },
      { doc },
    )
    cancel = cancelButton.element
    actions.append(cancel)
  }

  const confirmButton = Button(
    {
      label: options.confirmLabel,
      variant: options.tone === 'danger' ? 'danger' : 'primary',
      size: 'sm',
      onClick: options.onConfirm,
    },
    { doc },
  )
  actions.append(confirmButton.element)
  handle.footer.append(actions)
  return { confirm: confirmButton.element, cancel }
}

/**
 * 问一个是/否的问题；`true` = 用户选了主操作。
 *
 * 关闭（✕/Esc/取消）一律 `false`——调用方不需要区分"拒绝"与"关掉了"。
 */
export function confirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  const doc = resolveDocument()
  const opener = rememberOpener(doc)

  ensureMessageStyles(doc)
  return new Promise<boolean>((resolve) => {
    let settled = false
    let handle: DialogHandle
    const finish = (value: boolean): void => {
      if (settled) return
      settled = true
      handle.close()
      resolve(value)
      restoreFocus(opener)
    }

    handle = openDialog({
      id: options.id ?? MESSAGE_DIALOG_IDS.confirm,
      title: options.title,
      size: 'compact',
      modal: true,
      // 确认框没有输入：焦点给主按钮（Enter 即确认，Esc 即取消）
      initialFocus: 'primary',
      onClose: () => {
        finish(false)
      },
    })

    appendMessage(handle, options.message, options.detail)
    const actions = createActions(handle, {
      confirmLabel: options.confirmLabel ?? t('dialog.ok'),
      cancelLabel: options.cancelLabel ?? t('dialog.cancel'),
      tone: options.tone ?? 'default',
      onConfirm: () => {
        finish(true)
      },
      onCancel: () => {
        finish(false)
      },
    })
    // Enter 当主操作（焦点在正文/任意处都成立；输入框不存在，所以安全）
    handle.setOnSubmit(() => {
      finish(true)
    })
    handle.focusInitial()
    actions.confirm.focus()
  })
}

/**
 * 问一行文本；取消返回 `null`（**与空字符串区分**：空串是用户真的填了空）。
 *
 * `validate` 返回错误文案时就地显示、不关窗，并把焦点放回输入框。
 */
export function promptDialog(options: PromptDialogOptions): Promise<string | null> {
  const doc = resolveDocument()
  const opener = rememberOpener(doc)

  ensureMessageStyles(doc)
  return new Promise<string | null>((resolve) => {
    let settled = false
    let handle: DialogHandle
    const finish = (value: string | null): void => {
      if (settled) return
      settled = true
      handle.close()
      resolve(value)
      restoreFocus(opener)
    }

    handle = openDialog({
      id: options.id ?? MESSAGE_DIALOG_IDS.prompt,
      title: options.title,
      size: 'compact',
      modal: true,
      initialFocus: 'first-field',
      onClose: () => {
        finish(null)
      },
    })

    const messageBlock =
      options.message !== undefined && options.message.trim() !== ''
        ? appendMessage(handle, options.message, undefined)
        : null

    const input = TextInput(
      {
        value: options.value ?? '',
        ...(options.placeholder !== undefined ? { placeholder: options.placeholder } : {}),
        ...(options.placeholder !== undefined ? { ariaLabel: options.placeholder } : {}),
      },
      { doc },
    )
    const field = Field(
      {
        label: options.label,
        required: true,
        control: input.element,
      },
      { doc },
    )
    // prompt 的 message 与输入框必须同处一个纵向流：`.bio-dialog-body`
    // 本身是 flex 行容器（两栏对话框用），如果直接把 Field 追加到 body，
    // 会变成"说明在左、输入框在右"的并排布局（P155 实测）。把 Field 放进
    // 消息块的纵向容器里，才是"说明在上、字段在下"。
    ;(messageBlock ?? handle.body).append(field.element)

    const submit = (): void => {
      const value = input.input.value
      const verdict = options.validate?.(value)
      const problem =
        verdict === true || verdict === null || verdict === undefined
          ? ''
          : verdict === false
            ? t('bio-ui.message.2')
            : String(verdict)
      if (problem !== '') {
        handle.setError(problem)
        input.input.setAttribute('aria-invalid', 'true')
        input.input.focus()
        return
      }
      finish(value)
    }

    const actions = createActions(handle, {
      confirmLabel: options.confirmLabel ?? t('dialog.ok'),
      cancelLabel: options.cancelLabel ?? t('dialog.cancel'),
      tone: 'default',
      onConfirm: submit,
      onCancel: () => {
        finish(null)
      },
    })
    handle.setOnSubmit(submit)
    handle.focusInitial()
    void actions
  })
}

/**
 * 告知一件事，只有一个"确定"；关闭（✕/Esc）与点确定同义。
 *
 * 成功回执**不该**用这个（用 toast）；这里只放"用户必须读一眼才能继续"的
 * 错误/警告。
 */
export function alertDialog(options: AlertDialogOptions): Promise<void> {
  const doc = resolveDocument()
  const opener = rememberOpener(doc)

  ensureMessageStyles(doc)
  return new Promise<void>((resolve) => {
    let settled = false
    let handle: DialogHandle
    const finish = (): void => {
      if (settled) return
      settled = true
      handle.close()
      resolve()
      restoreFocus(opener)
    }

    handle = openDialog({
      id: options.id ?? MESSAGE_DIALOG_IDS.alert,
      title: options.title,
      size: 'compact',
      modal: true,
      initialFocus: 'primary',
      onClose: () => {
        finish()
      },
    })

    appendMessage(handle, options.message, options.detail)
    const actions = createActions(handle, {
      confirmLabel: options.confirmLabel ?? t('dialog.ok'),
      cancelLabel: undefined,
      tone: 'default',
      onConfirm: finish,
      onCancel: finish,
    })
    handle.setOnSubmit(finish)
    actions.confirm.focus()
  })
}

/**
 * 客户端插件看到的三个消息对话框能力（`api.ui.confirm/prompt/alert`）。
 *
 * 单独抽成类型而不是塞进 `UiPrimitives` 的运行时对象：插件拿到的 `api.ui`
 * 是宿主组装的普通对象，类型只需要描述这三个方法。
 */
export interface MessageDialogApi {
  confirm(options: ConfirmDialogOptions): Promise<boolean>
  prompt(options: PromptDialogOptions): Promise<string | null>
  alert(options: AlertDialogOptions): Promise<void>
}

/** 直接可用的实现（宿主 facade 注入这三个函数即可）。 */
export const messageDialogApi: MessageDialogApi = {
  confirm: confirmDialog,
  prompt: promptDialog,
  alert: alertDialog,
}

/** 消息对话框的样式（随窗口壳一起注入；只用 token）。 */
export const MESSAGE_DIALOG_STYLES = `
.bio-message-body {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  box-sizing: border-box;
  width: 100%;
  padding: var(--bio-space-3);
}

.bio-message-text {
  margin: 0;
  color: var(--bio-text);
  font-size: var(--bio-font-md);
  line-height: 1.55;
}

.bio-message-detail {
  margin: 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
  white-space: pre-wrap;
}

.bio-message-actions {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
}
`
