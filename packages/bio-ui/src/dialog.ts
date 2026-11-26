/**
 * 非模态对话框（D0）。
 *
 * SAP2000 / MIDAS 的定义编辑对话框都是**模态**的，它们被诟病的原因不是
 * "用了对话框"，而是"改截面参数时看不见模型"：调 `h` 看不到构件变粗，
 * 只能关掉重来。用户要的是"对话框的习惯 + 能看着模型填表"，所以这里的
 * 默认形态是**非模态窗口**：
 *
 *   - 有标题栏、可拖动、可记忆位置/尺寸（与槽位尺寸同一个 layout store）；
 *   - 没有遮罩，画布仍可点击、可旋转；
 *   - 只有显式 `modal: true` 才加遮罩与焦点陷阱（例如"未保存，确认放弃？"）。
 *
 * 为什么注册表是**模块级**而不是挂在外壳实例上：
 *
 *   - 使用方（插件面板、属性编辑器）只 import 一个函数就能开窗，不需要
 *     先拿到 `shell` 实例、再往下传；`openDialog` 的调用点因此不依赖组件树。
 *   - 代价是"当前挂载在哪个文档/容器/布局"必须显式注入，见
 *     {@link configureDialogs}。外壳在 `createShell` 时注入自己的 root 与
 *     layout（保证 `--bio-*` 变量可见、坐标与槽位尺寸写进同一个 key），
 *     `shell.destroy()` 再调用 {@link closeAllDialogs} 兜底。
 *
 * 对话框**不拥有业务**：`body`（左列表 + 右表单）与 `footer`（应用/确定/取消）
 * 都由使用方填，这里只保证窗口壳、单实例、拖动、Esc、无障碍属性。
 */

import { t } from './i18n.ts'
import { injectStylesOnce } from './inject-styles.ts'
import type { StylesDisposer } from './inject-styles.ts'

import { IconButton } from './primitives.ts'
import type { PrimitiveHandle } from './primitives.ts'
import type { DialogGeometry, ShellLayout } from './layout.ts'
import {
  DIALOG_MIN_SIZE,
  createLocalStorageLayoutStore,
  createShellLayout,
} from './layout.ts'

/** 缺省宽度（CSS px）：够放"左列表 + 右表单"两栏，又不至于在小屏上盖满画布。 */
export const DIALOG_DEFAULT_WIDTH = 760

/** 缺省高度（CSS px）。 */
export const DIALOG_DEFAULT_HEIGHT = 520

/**
 * 对话框的 z-index。
 *
 * 层级约定：状态栏 1、视口提示 14–16、AI 抽屉 20、AI 提案卡 30、
 * 设置抽屉 30、**对话框 40**。对话框必须能盖住 AI 提案卡——用户正在
 * 窗口里填表时，提案卡不能抢走点击。
 */
export const DIALOG_Z_INDEX = 40

/**
 * 拖动/夹取时至少留在视口内的标题栏尺寸（px）。
 *
 * 非模态窗口可以部分移出视口（让出画布），但不能整个消失——只要还留着
 * 40px 标题栏，用户总能拖回来；给 0 就变成"窗口丢了只能刷新"。
 */
export const DIALOG_MIN_VISIBLE = 40

/** "聚焦已有窗口"时闪烁提示的时长（ms），与外壳标签的 flash 同量级。 */
const DIALOG_FLASH_MS = 600

/** 视口尺寸（CSS px）。 */
export interface DialogViewport {
  readonly width: number
  readonly height: number
}

/** {@link openDialog} 的选项。 */
export interface DialogOptions {
  /** 稳定 id：用于"同一窗口只开一个"与记忆位置/尺寸。 */
  readonly id: string
  readonly title: string
  /** 缺省 760×520（CSS px）。 */
  readonly width?: number
  readonly height?: number
  /** 缺省 false：非模态（画布仍可交互）。 */
  readonly modal?: boolean
  /** 关闭前回调：返回 false 可阻止关闭（例如表单有未保存改动）。 */
  readonly onBeforeClose?: () => boolean
  readonly onClose?: () => void
}

/** 打开后的窗口句柄。 */
export interface DialogHandle {
  readonly root: HTMLElement
  /** 两栏布局的容器（左列表 + 右表单由使用方自己摆）。 */
  readonly body: HTMLElement
  readonly footer: HTMLElement
  /** 标题右侧的附加区（可放一个"已修改"标记）；传 `null` 清空。 */
  setTitleSuffix(node: HTMLElement | null): void
  close(): void
}

/**
 * 需要监听 `resize` 的目标（浏览器里是 `window`）。
 *
 * 只声明用到的两个方法而不是直接吃 `Window`：Node 测试里用替身注入，
 * 也避免把平台的对话框机制绑死在 `window` 全局上。
 */
export interface DialogResizeTarget {
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
}

/**
 * 对话框宿主环境。
 *
 * 全部可选：浏览器里直接 `openDialog()` 也能用（自动取 `document` /
 * `<body>` / 视口尺寸）；外壳与测试用 {@link configureDialogs} 注入。
 */
export interface DialogHostOptions {
  /** 元素所属文档；缺省 `globalThis.document`。 */
  readonly doc?: Document
  /** 挂载层容器；缺省 `doc.body`。外壳注入自己的 root，让 `--bio-*` 变量可见。 */
  readonly container?: HTMLElement
  /**
   * 坐标/尺寸持久化用的布局状态机。
   *
   * 外壳注入自己的实例，保证对话框几何与槽位尺寸**写进同一个 key、
   * 同一次提交**（否则两个实例会互相覆盖对方的字段）。
   */
  readonly layout?: ShellLayout
  /** 视口尺寸来源；缺省读 `doc.defaultView.innerWidth/innerHeight`。 */
  readonly viewport?: () => DialogViewport
  /** 窗口尺寸变化的事件目标；缺省 `doc.defaultView`。 */
  readonly resizeTarget?: DialogResizeTarget
}

/**
 * 对话框样式。
 *
 * 与外壳一样内联注入：UI 机制层不该强迫使用者引入 CSS 管线。
 * 颜色全部走 `--bio-*` token（P2b），与 `primitives-styles.ts` 同一条约定：
 * 宿主没有提供 token 时**不退回硬编码兜底**——那会让对话框与外壳主题分叉。
 * 外壳在 `createShell` 里把对话框挂进 `.bio-root`，正常装配下 token 一定可见。
 */
export const DIALOG_STYLES = `
.bio-dialog-layer {
  position: fixed;
  inset: 0;
  z-index: ${DIALOG_Z_INDEX};
  pointer-events: none;
}

/* 非模态窗口不画遮罩：画布必须仍然可点；遮罩只在 modal:true 时出现 */
.bio-dialog-backdrop {
  position: absolute;
  inset: 0;
  background: var(--bio-overlay);
  pointer-events: auto;
}

.bio-dialog {
  position: absolute;
  display: flex;
  flex-direction: column;
  min-width: 200px;
  min-height: 160px;
  pointer-events: auto;
  background: var(--bio-panel);
  color: var(--bio-text);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  box-shadow: 0 18px 48px var(--bio-shadow-strong);
  overflow: hidden;
}

/* 重复 openDialog 同一个 id 时的提示：只闪边框，不改变窗口尺寸 */
.bio-dialog.is-flash {
  border-color: var(--bio-accent);
  box-shadow: 0 0 0 1px var(--bio-accent), 0 18px 48px var(--bio-shadow-strong);
}

.bio-dialog-header {
  flex: 0 0 28px;
  height: 28px;
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  padding: 0 var(--bio-space-1) 0 10px;
  background: var(--bio-surface);
  border-bottom: 1px solid var(--bio-line);
  cursor: move;
  user-select: none;
}

.bio-dialog-title {
  flex: none;
  margin: 0;
  font-size: var(--bio-font-sm);
  font-weight: 600;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

.bio-dialog-title-suffix {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  color: var(--bio-warn);
  font-size: var(--bio-font-xs);
  overflow: hidden;
  white-space: nowrap;
}

.bio-dialog-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: auto;
}

/**
 * 底部按钮条。
 *
 * P2b 起按钮外观与 bio-ui Button 使用同一组 token（.bio-ui-btn--sm 的
 * 高度/圆角/悬停），但**不强制**调用方改用原语：定义/工况/荷载对话框的
 * footer 仍由各自业务代码 append 原生 button（P2c 再迁表单与按钮）。
 * 用 :not(.bio-ui-btn) 把原语按钮排除在外，避免元素选择器覆盖原语的
 * 变体（primary/danger/ghost）——两套按钮共存时谁都不该改对方的皮肤。
 */
.bio-dialog-footer {
  flex: 0 0 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--bio-space-2);
  padding: 0 var(--bio-space-3);
  background: var(--bio-surface);
  border-top: 1px solid var(--bio-line);
}

/**
 * 为什么用 !important：P2 之前的业务对话框（工况/组合/荷载）各自在按钮上写了
 * 内联 height/padding/border/color（case-dialog.js 等），而 P2b 不改它们的
 * 业务表单（P2c 再迁）。平台只能在 footer 这一层统一观感；元素选择器 +
 * !important 是"不改业务代码、但让所有 footer 按钮同一套 token"的最小手段。
 * 作用域只有 .bio-dialog-footer 的直接按钮，对话框正文里的按钮不受影响。
 */
.bio-dialog-footer button:not(.bio-ui-btn) {
  box-sizing: border-box !important;
  height: var(--bio-control-sm) !important;
  min-height: var(--bio-control-sm) !important;
  padding: 0 var(--bio-space-3) !important;
  border: 1px solid var(--bio-line) !important;
  border-radius: var(--bio-radius-md) !important;
  background: var(--bio-control-bg) !important;
  color: var(--bio-text) !important;
  font-family: inherit !important;
  font-size: var(--bio-font-sm) !important;
  line-height: 1 !important;
  white-space: nowrap !important;
  cursor: pointer !important;
}

.bio-dialog-footer button:not(.bio-ui-btn):hover:not(:disabled) {
  border-color: var(--bio-line-hover) !important;
  background: var(--bio-row) !important;
}

.bio-dialog-footer button:not(.bio-ui-btn):focus-visible {
  outline: none !important;
  box-shadow: 0 0 0 2px var(--bio-focus-ring) !important;
}

.bio-dialog-footer button:not(.bio-ui-btn):disabled {
  opacity: 0.45 !important;
  cursor: not-allowed !important;
}

.bio-dialog-footer button.is-primary:not(.bio-ui-btn) {
  background: var(--bio-accent) !important;
  border-color: var(--bio-accent-dim) !important;
  color: var(--bio-on-accent) !important;
  font-weight: 600 !important;
}

.bio-dialog-footer button.is-primary:not(.bio-ui-btn):hover:not(:disabled) {
  border-color: var(--bio-accent) !important;
  background: var(--bio-accent) !important;
  filter: brightness(1.08) !important;
}

/* 关闭按钮是原语 IconButton（ghost / sm）：只补一个"贴着标题栏右侧"的对齐，
   不覆盖原语的尺寸与颜色。 */
.bio-dialog-close.bio-ui-btn {
  flex: none;
  margin-left: auto;
}
`

/** 宿主环境（模块级；由 {@link configureDialogs} 改写）。 */
interface DialogHost {
  readonly doc?: Document
  readonly container?: HTMLElement
  readonly layout?: ShellLayout
  readonly viewport?: () => DialogViewport
  readonly resizeTarget?: DialogResizeTarget
}

let host: DialogHost = {}

/**
 * 没有外壳注入时的布局状态机。
 *
 * 惰性创建：`openDialog` 在浏览器里可以独立使用（不要求先建外壳），
 * 但 Node 里没有 `localStorage`，`createLocalStorageLayoutStore` 会退化为
 * 内存替身，所以这里不会抛错。
 */
let fallbackLayout: ShellLayout | null = null

function layoutForDialogs(): ShellLayout {
  if (host.layout !== undefined) return host.layout
  if (fallbackLayout === null) {
    fallbackLayout = createShellLayout({ store: createLocalStorageLayoutStore() })
  }
  return fallbackLayout
}

/** 当前挂载的对话框层（每个文档/容器一份）。 */
interface ActiveLayer {
  readonly doc: Document
  readonly container: HTMLElement
  readonly layer: HTMLElement
  /** 本次真正插入样式时才有；同文档已有对话框样式时为 undefined。 */
  readonly disposeStyles: StylesDisposer | undefined
  readonly keydown: (event: Event) => void
}

let activeLayer: ActiveLayer | null = null

/** 一个已打开窗口的运行时状态。 */
interface DialogRecord {
  readonly options: DialogOptions
  readonly handle: DialogHandle
  readonly layout: ShellLayout
  readonly doc: Document
  readonly layer: HTMLElement
  readonly root: HTMLElement
  readonly backdrop: HTMLElement | null
  readonly titleSuffix: HTMLElement
  readonly resizeTarget: DialogResizeTarget | null
  /** 窗口壳自己创建的原语句柄（关闭时释放 DOM/监听/样式引用计数）。 */
  readonly primitives: readonly PrimitiveHandle[]
  onResize: (() => void) | null
  releaseDrag: (() => void) | null
  flashTimer: ReturnType<typeof setTimeout> | null
  geometry: DialogGeometry
}

/** 注册表：id → 窗口。 */
const dialogs = new Map<string, DialogRecord>()

/**
 * 叠放顺序（底 → 顶）。
 *
 * `Map` 的插入顺序不够：重复打开已有 id 要把它提到最上层（否则 Esc 关的
 * 不是用户正在看的那个窗口），所以单独维护顺序。
 */
let stack: string[] = []

/**
 * 注入宿主的文档/容器/布局/视口。
 *
 * 外壳在 `createShell` 时调用；测试用它把 DOM 替身与内存 store 换进来。
 * 返回一个**恢复上一次配置**的函数——外壳销毁时调用，避免下一个外壳
 * 继承已经拆掉的 root。
 */
export function configureDialogs(options: DialogHostOptions = {}): () => void {
  const previous = host
  host = {
    ...host,
    ...(options.doc !== undefined ? { doc: options.doc } : {}),
    ...(options.container !== undefined ? { container: options.container } : {}),
    ...(options.layout !== undefined ? { layout: options.layout } : {}),
    ...(options.viewport !== undefined ? { viewport: options.viewport } : {}),
    ...(options.resizeTarget !== undefined ? { resizeTarget: options.resizeTarget } : {}),
  }
  return () => {
    host = previous
  }
}

/** 已有的对话框 id（底 → 顶）。 */
export function listDialogs(): readonly string[] {
  return [...stack]
}

/**
 * 关闭指定窗口。
 *
 * 与标题栏 ✕ / Esc 同一条路径：`onBeforeClose` 返回 false 时**不关**。
 */
export function closeDialog(id: string): void {
  const record = dialogs.get(id)
  if (record !== undefined) closeRecord(record)
}

/**
 * 关闭全部窗口（平台销毁用）。
 *
 * 这是**强制**关闭：`onBeforeClose` 不再询问——外壳的根节点马上要被拆掉，
 * 留下一个没有容器的窗口只会变成泄漏。普通关闭请用 {@link closeDialog}
 * 或句柄的 `close()`。
 */
export function closeAllDialogs(): void {
  for (const id of [...stack].reverse()) {
    const record = dialogs.get(id)
    if (record !== undefined) closeRecord(record, { force: true })
  }
}

/**
 * 打开一个窗口；同一个 id 已存在时**聚焦并返回同一个句柄**，不叠第二个。
 *
 * 布局取值顺序：尺寸先看本次显式的 `width/height`，再看 layout store 里记过的
 * 值，最后用 760×520；位置先看记录值，没有就居中偏上。取完一律夹进当前
 * 视口（见 {@link clampDialogGeometry}）。
 */
export function openDialog(options: DialogOptions): DialogHandle {
  if (typeof options.id !== 'string' || options.id.trim() === '') {
    throw new Error(t('bio-ui.dialog.1'))
  }
  const id = options.id

  const existing = dialogs.get(id)
  if (existing !== undefined) {
    // 单实例：提到最上层、聚焦整窗、闪烁提示，不重建 DOM
    raiseDialog(existing)
    existing.root.focus()
    flashDialog(existing)
    return existing.handle
  }

  const doc = resolveDocument()
  const container = resolveContainer(doc)
  const layer = ensureLayer(doc, container)
  const viewport = resolveViewport(doc)
  const layout = layoutForDialogs()
  const stored = layout.state.dialogs[id]
  const modal = options.modal === true

  const h = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
  ): HTMLElementTagNameMap[K] => {
    const element = doc.createElement(tag)
    if (className) element.className = className
    if (text !== undefined) element.textContent = text
    return element
  }

  /* ── 窗口壳 ─────────────────────────────────────────────── */

  const root = h('div', 'bio-dialog')
  root.dataset['dialogId'] = id
  root.tabIndex = -1 // 没有可聚焦子元素时的兜底焦点目标
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-modal', modal ? 'true' : 'false')

  const titleId = `bio-dialog-title-${toDomId(id)}`
  root.setAttribute('aria-labelledby', titleId)

  const header = h('header', 'bio-dialog-header')
  const title = h('h2', 'bio-dialog-title', options.title)
  title.id = titleId
  const titleSuffix = h('div', 'bio-dialog-title-suffix')
  // 标题栏关闭按钮用原语 IconButton（ghost/sm）：与设置抽屉、属性面板的
  // 图标按钮同一套 token。`bio-dialog-close` 是保留的兼容类名——使用方
  // （求解日志对话框）仍靠它禁用标题栏关闭，自动化也按它定位。
  const closeButton = IconButton(
    {
      icon: '✕',
      ariaLabel: t('bio-ui.dialog.3', { p0: String(options.title) }),
      title: t('bio-ui.dialog.2'),
      size: 'sm',
      className: 'bio-dialog-close',
      onClick: () => {
        closeRecord(record)
      },
    },
    { doc },
  )
  header.append(title, titleSuffix, closeButton.element)

  const body = h('div', 'bio-dialog-body')
  const footer = h('footer', 'bio-dialog-footer')
  root.append(header, body, footer)

  const backdrop = modal ? h('div', 'bio-dialog-backdrop') : null
  if (backdrop !== null) layer.append(backdrop)
  layer.append(root)

  const handle: DialogHandle = {
    root,
    body,
    footer,
    setTitleSuffix(node) {
      // 替换而不是叠加：使用方反复调用（"已修改"标记开关）不该越堆越多
      for (const child of [...titleSuffix.childNodes]) child.remove()
      if (node !== null) titleSuffix.append(node)
    },
    close() {
      if (record !== null) closeRecord(record)
    },
  }

  /* ── 布局：记忆位置 → 夹进视口 ──────────────────────────── */

  const preferredWidth = positiveSize(options.width) ?? stored?.width ?? DIALOG_DEFAULT_WIDTH
  const preferredHeight = positiveSize(options.height) ?? stored?.height ?? DIALOG_DEFAULT_HEIGHT
  // 没记过的窗口居中偏上（1/3 处视线最舒服）；多个窗口依次错开，避免完全重叠
  const cascade = dialogs.size * 24
  const preferredLeft =
    stored?.left ?? Math.round((viewport.width - preferredWidth) / 2) + cascade
  const preferredTop =
    stored?.top ?? Math.round((viewport.height - preferredHeight) / 3) + cascade

  const geometry = clampDialogGeometry(
    { left: preferredLeft, top: preferredTop, width: preferredWidth, height: preferredHeight },
    viewport,
  )

  const applyGeometry = (target: DialogGeometry): void => {
    root.style.setProperty('left', `${target.left}px`)
    root.style.setProperty('top', `${target.top}px`)
    root.style.setProperty('width', `${target.width}px`)
    root.style.setProperty('height', `${target.height}px`)
  }

  const persistGeometry = (): void => {
    try {
      record.layout.setDialogGeometry(id, record.geometry)
    } catch (error) {
      // 持久化失败（隐私模式/配额）不该让拖动把窗口卡住
      console.warn(t('bio-ui.dialog.7'), error)
    }
  }

  const resizeTarget = resolveResizeTarget(doc)

  const record: DialogRecord = {
    options,
    handle,
    layout,
    doc,
    layer,
    root,
    backdrop,
    titleSuffix,
    resizeTarget,
    primitives: [closeButton],
    onResize: null,
    releaseDrag: null,
    flashTimer: null,
    geometry,
  }

  applyGeometry(geometry)
  applyInitialFocus(record)

  /* ── 交互：拖动 ─────────────────────────────────────────── */

  header.addEventListener('mousedown', (event) => {
    beginDrag(record, event)
  })

  // 模态窗口：焦点陷阱（Tab 在窗口内循环）。非模态不做——那会拦住用户去点画布
  if (modal) {
    root.addEventListener('keydown', (event) => {
      trapTab(record, event)
    })
  }

  // 尺寸变化只在关闭时解绑（这是"销毁时移除 window 监听"的断言对象）
  if (resizeTarget !== null) {
    const onResize = (): void => {
      const next = clampDialogGeometry(record.geometry, resolveViewport(doc))
      const changed =
        next.left !== record.geometry.left ||
        next.top !== record.geometry.top ||
        next.width !== record.geometry.width ||
        next.height !== record.geometry.height
      record.geometry = next
      applyGeometry(next)
      if (changed) persistGeometry()
    }
    record.onResize = onResize
    resizeTarget.addEventListener('resize', onResize)
  }

  dialogs.set(id, record)
  stack = [...stack, id]

  return handle
}

/* ── 纯函数：夹取 ───────────────────────────────────────────── */

/**
 * 把几何夹到视口内（可测试的纯函数）。
 *
 * 规则：
 *
 *  - 宽高夹到视口内（视口比窗口小时窗口变窄/变矮，至少
 *    {@link DIALOG_MIN_SIZE}）；
 *  - 标题栏必须留 {@link DIALOG_MIN_VISIBLE} 在视口里：左右允许负坐标，
 *    但最多到"标题栏还露 40px"；上边不允许为负，下边最多到视口底 -40。
 *
 * 非有限的视口/几何不会抛错：退回默认视口或最小尺寸——坐标来自鼠标与
 * 配置，畸形输入不该让整个窗口消失。
 */
export function clampDialogGeometry(
  geometry: DialogGeometry,
  viewport: DialogViewport,
): DialogGeometry {
  const vw = positiveSize(viewport.width) ?? 1280
  const vh = positiveSize(viewport.height) ?? 800

  const width = Math.min(vw, Math.max(DIALOG_MIN_SIZE.width, round(finiteOr(geometry.width, DIALOG_MIN_SIZE.width))))
  const height = Math.min(vh, Math.max(DIALOG_MIN_SIZE.height, round(finiteOr(geometry.height, DIALOG_MIN_SIZE.height))))

  const leftMin = Math.min(DIALOG_MIN_VISIBLE - width, 0)
  const leftMax = Math.max(vw - DIALOG_MIN_VISIBLE, 0)
  const topMin = 0
  const topMax = Math.max(vh - DIALOG_MIN_VISIBLE, 0)

  return {
    left: clamp(round(finiteOr(geometry.left, 0)), leftMin, leftMax),
    top: clamp(round(finiteOr(geometry.top, 0)), topMin, topMax),
    width,
    height,
  }
}

/* ── 宿主解析 ───────────────────────────────────────────────── */

function resolveDocument(): Document {
  if (host.doc !== undefined) return host.doc
  if (typeof document !== 'undefined') return document
  throw new Error(
    'openDialog: 没有可用的 Document（Node 环境请先调用 configureDialogs({ doc })）',
  )
}

function resolveContainer(doc: Document): HTMLElement {
  return host.container ?? doc.body
}

function resolveViewport(doc: Document): DialogViewport {
  let size: DialogViewport | undefined
  if (host.viewport !== undefined) {
    try {
      size = host.viewport()
    } catch {
      size = undefined
    }
  }
  if (size === undefined) {
    const view = doc.defaultView
    size =
      view !== null && view !== undefined
        ? { width: view.innerWidth, height: view.innerHeight }
        : { width: 1280, height: 800 }
  }
  return {
    width: positiveSize(size.width) ?? 1280,
    height: positiveSize(size.height) ?? 800,
  }
}

function resolveResizeTarget(doc: Document): DialogResizeTarget | null {
  if (host.resizeTarget !== undefined) return host.resizeTarget
  const view = doc.defaultView
  // `Window.addEventListener` 是重载方法，结构与 DialogResizeTarget 兼容；
  // 断言只是为了把 DOM 的 Window 类型收窄到我们用到的那两个方法。
  return view === null || view === undefined ? null : (view as unknown as DialogResizeTarget)
}

/* ── 层 / 关闭 / 层级 ───────────────────────────────────────── */

function ensureLayer(doc: Document, container: HTMLElement): HTMLElement {
  if (activeLayer !== null) {
    if (activeLayer.doc === doc && activeLayer.container === container) return activeLayer.layer
    // 宿主换了文档/容器：旧窗口已经挂在拆掉的节点上，先强制收掉
    closeAllDialogs()
  }

  const disposeStyles = injectStylesOnce('bio-ui.dialog', DIALOG_STYLES, { doc })

  const layer = doc.createElement('div')
  layer.className = 'bio-dialog-layer'

  const keydown = (event: Event): void => {
    // Esc 一律关最上层（不看焦点在不在输入框——用户按 Esc 就是"关窗"）
    const keyboard = event as KeyboardEvent
    if (keyboard.key !== 'Escape') return
    const topId = stack[stack.length - 1]
    if (topId === undefined) return
    const top = dialogs.get(topId)
    if (top === undefined) return
    if (!closeRecord(top)) return
    // 已经关掉一个窗口：在捕获阶段吞掉这次 Esc，别让设置抽屉等下层也关
    const stop = (keyboard as { stopPropagation?: () => void }).stopPropagation
    if (typeof stop === 'function') stop.call(keyboard)
    if (typeof keyboard.preventDefault === 'function') keyboard.preventDefault()
  }
  doc.addEventListener('keydown', keydown, true)

  container.append(layer)
  activeLayer = { doc, container, layer, disposeStyles, keydown }
  return layer
}

function teardownLayer(): void {
  if (activeLayer === null) return
  activeLayer.doc.removeEventListener('keydown', activeLayer.keydown, true)
  activeLayer.layer.remove()
  activeLayer.disposeStyles?.()
  activeLayer = null
}

/**
 * 关闭一个窗口。
 *
 * @returns 是否真的关了（`onBeforeClose` 阻止或窗口已不在注册表时为 false）。
 */
function closeRecord(record: DialogRecord, options: { force?: boolean } = {}): boolean {
  const force = options.force === true
  if (!force) {
    const guard = record.options.onBeforeClose
    if (guard !== undefined) {
      let allowed = true
      try {
        allowed = guard() !== false
      } catch (error) {
        // 守卫自己坏了不该把窗口锁死：报告后照常关闭
        console.error(t('bio-ui.dialog.5'), error)
      }
      if (!allowed) return false
    }
  }

  // 1) 解绑所有"挂在外面"的监听（节点上的监听随节点移除失去引用，不必显式解）
  if (record.releaseDrag !== null) record.releaseDrag()
  if (record.resizeTarget !== null && record.onResize !== null) {
    record.resizeTarget.removeEventListener('resize', record.onResize)
  }
  if (record.flashTimer !== null) clearTimeout(record.flashTimer)

  // 2) 释放窗口壳自己的原语（解绑 click、移除 DOM、减一次原语样式引用计数）。
  //    放在移除 root 之前：destroy 是幂等的，但先释放能让"最后一个窗口关闭
  //    后 style 标签清零"的顺序可预测。
  for (const primitive of record.primitives) primitive.destroy()

  // 3) 移除 DOM
  if (record.backdrop !== null) record.backdrop.remove()
  record.root.remove()

  // 4) 从注册表/叠放顺序删除
  dialogs.delete(record.options.id)
  stack = stack.filter((id) => id !== record.options.id)
  if (dialogs.size === 0) teardownLayer()

  // 5) 通知（放在最后：回调里再 openDialog 不会看到半拆状态）
  const onClose = record.options.onClose
  if (onClose !== undefined) {
    try {
      onClose()
    } catch (error) {
      console.error(t('bio-ui.dialog.6'), error)
    }
  }
  return true
}

function raiseDialog(record: DialogRecord): void {
  if (record.backdrop !== null) {
    record.backdrop.remove()
    record.layer.append(record.backdrop)
  }
  record.root.remove()
  record.layer.append(record.root)
  stack = [...stack.filter((id) => id !== record.options.id), record.options.id]
}

function flashDialog(record: DialogRecord): void {
  record.root.classList.add('is-flash')
  if (record.flashTimer !== null) clearTimeout(record.flashTimer)
  const timer = setTimeout(() => {
    record.root.classList.remove('is-flash')
    record.flashTimer = null
  }, DIALOG_FLASH_MS)
  // Node 测试里不要让这个提示计时器拖住进程
  const unref = (timer as { unref?: () => void }).unref
  if (typeof unref === 'function') unref.call(timer)
  record.flashTimer = timer
}

/* ── 拖动 / 焦点 ─────────────────────────────────────────────── */

function beginDrag(record: DialogRecord, event: Event): void {
  const mouse = event as MouseEvent
  // 标题栏上的按钮（关闭）不该触发拖动；右键/中键也不拖
  if (typeof mouse.button === 'number' && mouse.button !== 0) return
  if (hitsInteractive(mouse.target, record.root)) return
  // 上一次拖动还没结束（例如 mouseup 丢在窗口外）：先解绑，避免叠监听
  if (record.releaseDrag !== null) record.releaseDrag()

  const startX = toFinite(mouse.clientX)
  const startY = toFinite(mouse.clientY)
  if (startX === null || startY === null) return
  if (typeof mouse.preventDefault === 'function') mouse.preventDefault()

  const startLeft = record.geometry.left
  const startTop = record.geometry.top
  const doc = record.doc

  const onMove = (moveEvent: Event): void => {
    const move = moveEvent as MouseEvent
    const x = toFinite(move.clientX)
    const y = toFinite(move.clientY)
    if (x === null || y === null) return
    record.geometry = clampDialogGeometry(
      {
        left: startLeft + (x - startX),
        top: startTop + (y - startY),
        width: record.geometry.width,
        height: record.geometry.height,
      },
      resolveViewport(doc),
    )
    record.root.style.setProperty('left', `${record.geometry.left}px`)
    record.root.style.setProperty('top', `${record.geometry.top}px`)
  }

  const onUp = (): void => {
    release()
    // 拖动结束才写 store：每一帧都落盘既没必要，也会和布局订阅互相触发
    try {
      record.layout.setDialogGeometry(record.options.id, record.geometry)
    } catch (error) {
      console.warn(t('bio-ui.dialog.7'), error)
    }
  }

  const release = (): void => {
    doc.removeEventListener('mousemove', onMove)
    doc.removeEventListener('mouseup', onUp)
    record.releaseDrag = null
  }

  // mousemove/mouseup 挂在文档上：指针移出窗口/窗口边缘时拖动不能断
  doc.addEventListener('mousemove', onMove)
  doc.addEventListener('mouseup', onUp)
  record.releaseDrag = release
}

/** 事件目标是否是标题栏里的交互控件（按钮/输入框），是则不拖动。 */
function hitsInteractive(target: unknown, stop: HTMLElement): boolean {
  let node = target as { tagName?: unknown; parentNode?: unknown } | null
  while (node !== null && typeof node === 'object') {
    const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : ''
    if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'A') {
      return true
    }
    if ((node as unknown) === stop) return false
    node = node.parentNode as { tagName?: unknown; parentNode?: unknown } | null
  }
  return false
}

/**
 * 打开时的焦点：优先正文里的第一个可聚焦元素（表单的第一个字段），
 * 正文还没内容时退到窗口里的第一个（通常是 ✕），最后退到窗口本身。
 *
 * 使用方是同步 `openDialog()` 之后才往 `body` 里填内容的，所以这里聚焦
 * 到的通常是 ✕——这是"有焦点、屏幕阅读器会读出标题"的最低保证，等填完
 * 表单后使用方可以自己 `body.querySelector('input')?.focus()`。
 */
function applyInitialFocus(record: DialogRecord): void {
  const inBody = focusableWithin(record.handle.body)
  const anywhere = focusableWithin(record.root)
  const target = inBody[0] ?? anywhere[0] ?? record.root
  target.focus()
}

/** 焦点陷阱：只在模态窗口里调用。 */
function trapTab(record: DialogRecord, event: Event): void {
  const keyboard = event as KeyboardEvent
  if (keyboard.key !== 'Tab') return
  const items = focusableWithin(record.root)
  if (items.length === 0) {
    if (typeof keyboard.preventDefault === 'function') keyboard.preventDefault()
    record.root.focus()
    return
  }
  const active = record.doc.activeElement as HTMLElement | null
  const index = active === null ? -1 : items.indexOf(active)
  const backward = keyboard.shiftKey === true
  const nextIndex = backward
    ? index <= 0
      ? items.length - 1
      : index - 1
    : index < 0 || index === items.length - 1
      ? 0
      : index + 1
  if (typeof keyboard.preventDefault === 'function') keyboard.preventDefault()
  const next = items[nextIndex]
  if (next !== undefined) next.focus()
}

/** 可聚焦元素（按 DOM 顺序）。不依赖 `querySelectorAll`，替身也能跑。 */
function focusableWithin(root: HTMLElement): HTMLElement[] {
  const result: HTMLElement[] = []
  const visit = (node: unknown): void => {
    const child = node as {
      nodeType?: number
      tagName?: string
      disabled?: boolean
      hidden?: boolean
      childNodes?: ArrayLike<unknown>
    }
    if (child === null || typeof child !== 'object') return
    if (child.nodeType === 1) {
      if (child.disabled === true || child.hidden === true) return
      if (isFocusableTag(child.tagName)) result.push(child as unknown as HTMLElement)
      const children = child.childNodes
      if (children !== undefined) {
        for (const entry of Array.from(children)) visit(entry)
      }
    }
  }
  for (const child of Array.from(root.childNodes)) visit(child)
  return result
}

function isFocusableTag(tagName: string | undefined): boolean {
  if (typeof tagName !== 'string') return false
  return ['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A'].includes(tagName.toUpperCase())
}

/* ── 小工具 ─────────────────────────────────────────────────── */

/** 有限正数才接受（宽度/高度/视口尺寸都可能来自用户配置）。 */
function positiveSize(value: number | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return Math.round(value)
}

function round(value: number): number {
  return Math.round(value)
}

/** 有限值才用，否则退回兜底（NaN 参与 Math.min/max 会把整个几何变成 NaN）。 */
function finiteOr(value: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function clamp(value: number, min: number, max: number): number {
  // max 可能小于 min（视口比最小可见宽度还窄）：宁可停在 max，保证标题栏在视口里
  return Math.min(Math.max(value, min), max)
}

/** 转成有限数字；不是数字返回 null（拖动坐标来自 DOM，畸形值不参与计算）。 */
function toFinite(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return value
}

/** id → 合法 HTML id 片段（id 允许命名空间点号，标签 id 里换成下划线）。 */
function toDomId(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, '_')
}
