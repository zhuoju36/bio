/**
 * 对话框壳（P318）——`openDialog` 之上的**统一壳层**。
 *
 * `openDialog` 已经拥有窗口机制：标题、尺寸档位、拖动、Esc、焦点策略、
 * 错误条、处理中状态、单实例。但每个插件仍在各自补"壳里那层"：
 *
 *  - CAD 的 `scaffold()` 自己追加 `form` + `.bio-cad-dialog-error` + footer；
 *  - 三维的本地 `openDialogShell()` 自己建 form/error/footer；
 *  - 结构的各处对话框各自 append 正文与页脚按钮。
 *
 * 于是同一个"标题 → 正文 → 页脚"在不同插件里 padding、错误条位置、
 * 按钮变体、关闭后焦点都不一致。本模块把这一层收成公共函数：
 *
 *  1. **正文**：`content` 进 `.bio-dialog-shell-body`（统一 padding / 纵向间距），
 *     使用方仍可直接 `handle.body.append(...)` 保留原有布局；
 *  2. **页脚**：`actions` 声明式渲染成 `Button` 原语（primary/secondary/danger），
 *     顺序、变体、禁用、类名统一，业务代码不再手写 `<button>`;
 *  3. **错误条**：直接用平台窗口的 `role="alert"` 错误条（`setError`），
 *     不再让每个插件自建一条不同颜色/位置的内联错误；
 *  4. **关闭/焦点/尺寸**：缺省 `standard` 档、`first-field` 焦点、Esc 关闭、
 *     单实例（同 id 重复打开只提层并返回同一个句柄）；
 *  5. **忙碌**：`setBusy` 交给平台，✕/Esc 被拒时会说明原因。
 *
 * 句柄**同时实现 {@link DialogHandle}**：迁移时把 `api.openDialog({...})`
 * 换成 `api.openDialogShell({...})`，原来的 `handle.body/footer/setError/
 * setOnSubmit/close` 全部继续可用，业务内容不需要重写。
 */

import { injectStylesOnce } from './inject-styles.ts'
import type { StylesDisposer } from './inject-styles.ts'
import { openDialog } from './dialog.ts'
import type { DialogHandle, DialogInitialFocus, DialogSize } from './dialog.ts'
import { Button } from './primitives.ts'
import type { ButtonHandle, ButtonSize, ButtonVariant } from './primitives.ts'

/**
 * 页脚动作。
 *
 * `closeOnClick` 缺省 false：保存类动作要等异步请求成功才关窗，由业务自己
 * `close()`；"取消/关闭"类动作显式传 `closeOnClick: true`。
 */
export interface DialogShellAction {
  readonly id?: string
  readonly label: string
  readonly variant?: ButtonVariant
  readonly size?: ButtonSize
  /** 额外类名（沿用业务既有的 `data-*`/类名定位时用）。 */
  readonly className?: string
  readonly title?: string
  readonly disabled?: boolean
  readonly closeOnClick?: boolean
  readonly onClick?: () => void | Promise<void>
}

/** {@link openDialogShell} 的选项；窗口机制字段与 `DialogOptions` 同义。 */
export interface DialogShellOptions {
  readonly id: string
  readonly title: string
  /** @deprecated 标题栏不再显示副标题；保留兼容旧调用方，值会被忽略。 */
  readonly description?: string
  /** 尺寸档位；未给 `size` 且未给 `width/height` 时用 `standard`。 */
  readonly size?: DialogSize
  readonly width?: number
  readonly height?: number
  readonly modal?: boolean
  readonly initialFocus?: DialogInitialFocus
  readonly closeOnEscape?: boolean
  readonly closeOnBackdrop?: boolean
  readonly onBeforeClose?: () => boolean | Promise<boolean>
  readonly onClose?: () => void
  /** 正文内容；进 `.bio-dialog-shell-body`。 */
  readonly content?: HTMLElement | readonly HTMLElement[] | null
  /** 页脚自定义内容（与 `actions` 二选一；都给时先自定义、后动作）。 */
  readonly footerContent?: HTMLElement | readonly HTMLElement[] | null
  /** 声明式页脚动作；按数组顺序渲染。 */
  readonly actions?: readonly DialogShellAction[]
  /** 打开即显示的错误（平台错误条）。 */
  readonly error?: string
  /** 正文里按 Enter 提交（简单表单）。 */
  readonly onSubmit?: () => void
  /** 加在 `.bio-dialog` 上的作用域类（插件覆盖字号/间距时用）。 */
  readonly className?: string
}

/**
 * 对话框壳句柄。
 *
 * 继承 `DialogHandle`：迁移后的调用方不需要改 `handle.body/footer/...` 的写法。
 */
export interface DialogShellHandle extends DialogHandle {
  /** 平台窗口句柄（需要更底层的机制时用）。 */
  readonly dialog: DialogHandle
  /** 正文宿主：有 `content` 时是 `.bio-dialog-shell-body`，否则是平台 body。 */
  readonly content: HTMLElement
  /** 页脚动作容器（`.bio-dialog-shell-actions`）。 */
  readonly actions: HTMLElement
  /** 重建页脚动作（例如保存中禁用主按钮）。 */
  setActions(actions: readonly DialogShellAction[]): void
  /** 窗口当前是否还开着。 */
  readonly open: boolean
  /** 关闭窗口并释放本壳注入的样式；重复调用安全。 */
  destroy(): void
}

/** 对话框壳样式：只补正文/页脚的统一排版，颜色全部 token。 */
export const DIALOG_SHELL_STYLES = `
.bio-dialog-shell-body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: var(--bio-space-2);
  min-width: 0;
  min-height: 0;
  /* 宿主平台的 .bio-dialog-body 已经有 --bio-dialog-padding(12px)：壳再补一份会
     变成 24px 双份留白（钢/混验算对话框实测）。正文只负责排版，内边距交给
     平台 body。 */
  padding: 0;
  overflow: auto;
}

.bio-dialog-shell-body > :only-child {
  flex: 1 1 auto;
  min-width: 0;
}

.bio-dialog-shell-actions {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  justify-content: flex-end;
  gap: var(--bio-space-2);
  min-width: 0;
}
`

/** 当前打开的壳：同一个 `id` 重复调用只提层并复用，不挂第二份正文。 */
const openShells = new Map<string, DialogShellHandle>()

function toNodes(
  value: HTMLElement | readonly HTMLElement[] | null | undefined,
): readonly HTMLElement[] {
  if (value === null || value === undefined) return []
  if (Array.isArray(value)) return value as readonly HTMLElement[]
  return [value as HTMLElement]
}

/** 直接子元素里第一个带指定类名的节点（替身文档没有 querySelector）。 */
function childWithClass(parent: HTMLElement, className: string): HTMLElement | null {
  for (const child of [...parent.childNodes]) {
    if (child.nodeType !== 1) continue
    const element = child as unknown as HTMLElement
    if (element.classList?.contains(className) === true) return element
  }
  return null
}

/**
 * 打开一个统一壳的对话框。
 *
 * 句柄在关闭后自动从单实例表里移除；关闭时用户传入的 `onClose` 仍会被调用。
 * 宿主不支持对话框（没有 Document）时与 `openDialog` 一样抛可操作的错误。
 */
export function openDialogShell(options: DialogShellOptions): DialogShellHandle {
  const existing = openShells.get(options.id)
  if (existing !== undefined) {
    // 与 openDialog 的单实例语义一致：提层、聚焦、闪烁，不重建 DOM。
    openDialog({ id: options.id, title: options.title })
    existing.root.focus()
    return existing
  }

  let disposeStyles: StylesDisposer | undefined
  let stylesReleased = false
  const buttons: ButtonHandle[] = []

  const destroyButtons = (): void => {
    while (buttons.length > 0) {
      const button = buttons.pop()
      button?.destroy()
    }
  }

  /** 释放壳样式与页脚按钮原语引用：关闭与 destroy 走同一条幂等路径（P324 A7 / B3-L11）。 */
  const releaseResources = (): void => {
    destroyButtons()
    if (stylesReleased) return
    stylesReleased = true
    disposeStyles?.()
  }

  const dialog = openDialog({
    id: options.id,
    title: options.title,
    ...(options.description === undefined ? {} : { description: options.description }),
    ...(options.size === undefined && options.width === undefined && options.height === undefined
      ? { size: 'standard' as const }
      : {}),
    ...(options.size === undefined ? {} : { size: options.size }),
    ...(options.width === undefined ? {} : { width: options.width }),
    ...(options.height === undefined ? {} : { height: options.height }),
    ...(options.modal === undefined ? {} : { modal: options.modal }),
    initialFocus: options.initialFocus ?? 'first-field',
    ...(options.closeOnEscape === undefined ? {} : { closeOnEscape: options.closeOnEscape }),
    ...(options.closeOnBackdrop === undefined ? {} : { closeOnBackdrop: options.closeOnBackdrop }),
    ...(options.onBeforeClose === undefined ? {} : { onBeforeClose: options.onBeforeClose }),
    onClose: () => {
      openShells.delete(options.id)
      // 正常关闭也要释放壳样式与页脚按钮原语引用：否则每次开关窗口都把
      // bio-ui.dialog-shell / bio-ui.primitives 引用计数加一并永久泄漏。
      releaseResources()
      options.onClose?.()
    },
  })

  const doc = dialog.root.ownerDocument
  disposeStyles = injectStylesOnce(
    'bio-ui.dialog-shell',
    DIALOG_SHELL_STYLES,
    { doc },
  )

  dialog.root.classList.add('bio-dialog-shell')
  if (options.className !== undefined && options.className !== '') {
    for (const token of options.className.split(/\s+/)) {
      if (token !== '') dialog.root.classList.add(token)
    }
  }

  let contentHost: HTMLElement = dialog.body
  // 单例复用保护：如果同一个窗口根节点上已经装过壳（例如两份模块实例、
  // HMR，或 openDialogShell 的单实例表意外丢失），再 append 一次会产生
  // 两份正文/页脚（P324 审计 A4）。以根节点上的标记为准，已装过就复用。
  const alreadyMounted = dialog.root.dataset['shellMounted'] === '1'
  if (!alreadyMounted) {
    const nodes = toNodes(options.content)
    if (nodes.length > 0) {
      const wrapper = doc.createElement('div')
      wrapper.className = 'bio-dialog-shell-body'
      for (const node of nodes) wrapper.append(node)
      dialog.body.append(wrapper)
      contentHost = wrapper
    }

    const footerNodes = toNodes(options.footerContent)
    for (const node of footerNodes) dialog.footer.append(node)
  } else {
    contentHost = childWithClass(dialog.body, 'bio-dialog-shell-body') ?? dialog.body
  }

  const existingActions = childWithClass(dialog.footer, 'bio-dialog-shell-actions')
  const actionsElement = existingActions ?? doc.createElement('div')
  if (existingActions === null) {
    actionsElement.className = 'bio-dialog-shell-actions'
    dialog.footer.append(actionsElement)
  } else {
    // 旧壳的按钮句柄已随上个实例丢失；清掉 DOM 再由本句柄重建，避免叠加。
    for (const child of [...actionsElement.childNodes]) child.remove()
  }
  dialog.root.dataset['shellMounted'] = '1'

  const renderActions = (actions: readonly DialogShellAction[]): void => {
    destroyButtons()
    for (const action of actions) {
      const button = Button(
        {
          label: action.label,
          variant: action.variant ?? 'secondary',
          size: action.size ?? 'sm',
          ...(action.className === undefined ? {} : { className: action.className }),
          ...(action.title === undefined ? {} : { title: action.title }),
          disabled: action.disabled === true,
          onClick: () => {
            runAction(action)
          },
        },
        { doc },
      )
      if (action.id !== undefined) button.element.dataset['action'] = action.id
      actionsElement.append(button.element)
      buttons.push(button)
    }
  }

  /**
   * 执行页脚动作。
   *
   * 同步动作立即关窗（用户点"取消"不该等一个微任务）；异步动作等成功后再关，
   * 失败把原因写到平台错误条——未处理的 Promise 拒绝只在控制台里出现，
   * 用户看不到为什么窗口没关。
   */
  const runAction = (action: DialogShellAction): void => {
    try {
      const result = action.onClick?.()
      if (result !== null && typeof result === 'object' && typeof (result as Promise<void>).then === 'function') {
        void (result as Promise<void>).then(
          () => {
            if (action.closeOnClick === true) handle.close()
          },
          (error: unknown) => {
            handle.setError(error instanceof Error ? error.message : String(error))
          },
        )
        return
      }
      if (action.closeOnClick === true) handle.close()
    } catch (error) {
      handle.setError(error instanceof Error ? error.message : String(error))
    }
  }

  renderActions(options.actions ?? [])
  if (options.error !== undefined && options.error !== '') dialog.setError(options.error)
  if (options.onSubmit !== undefined) dialog.setOnSubmit(options.onSubmit)

  const handle: DialogShellHandle = {
    dialog,
    root: dialog.root,
    body: dialog.body,
    footer: dialog.footer,
    content: contentHost,
    actions: actionsElement,
    get open(): boolean {
      return openShells.get(options.id) === handle
    },
    setTitleSuffix(node: HTMLElement | null): void {
      dialog.setTitleSuffix(node)
    },
    setDescription(text: string | null): void {
      dialog.setDescription(text)
    },
    setError(message: string | null): void {
      dialog.setError(message)
    },
    setBusy(busy: boolean, reason?: string): void {
      dialog.setBusy(busy, reason)
    },
    focusInitial(): void {
      dialog.focusInitial()
    },
    setOnSubmit(handler: (() => void) | null): void {
      dialog.setOnSubmit(handler)
    },
    setActions(actions: readonly DialogShellAction[]): void {
      renderActions(actions)
    },
    close(): void {
      dialog.close()
    },
    destroy(): void {
      dialog.close()
      releaseResources()
    },
  }

  openShells.set(options.id, handle)

  // 内容填完再按策略聚焦（与直接使用 openDialog 的时序一致）。
  handle.focusInitial()

  return handle
}

/** 关闭所有壳窗口（主要给测试收尾；外壳销毁时 `openDialog` 自己会兜底）。 */
export function closeAllDialogShells(): void {
  for (const handle of [...openShells.values()]) handle.close()
  openShells.clear()
}
