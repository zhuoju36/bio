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
import { hasOpenPopover } from './popover.ts'
import { hasVisibleTooltip } from './tooltip.ts'
import { DIALOG_LIST_STYLES } from './dialog-list.ts'

import { IconButton } from './primitives.ts'
import type { PrimitiveHandle } from './primitives.ts'
import type { DialogGeometry, ShellLayout } from './layout.ts'
import {
  DIALOG_MIN_SIZE,
  createLocalStorageLayoutStore,
  createShellLayout,
} from './layout.ts'

/**
 * 缺省宽度（CSS px）：未传 `size` 时用 `wide` 档。
 *
 * 不做第五档：四档已经覆盖"紧凑参数表 → 宽表格"；缺省就是 wide，避免
 * 出现 760 这种档位外的宽度，让设计稿/截图验收能按档位对表。
 */
export const DIALOG_DEFAULT_WIDTH = 720

/**
 * 对话框尺寸档位（P155 统一；2026-12 起只约束**宽度**）。
 *
 * 为什么会按档位而不是让每个调用方写 px：P155 审查时 20 个结构工作台对话框
 * 的宽度是 460–1080 的散点（同一种"紧凑参数表"有的 520、有的 680），用户会把
 * "窗口不一样大"读成"事情不一样重要"。四档覆盖全部既有形态，档位内宽度固定，
 * 窄屏由 CSS 的 `max-width: 92vw` 再夹一次。
 *
 * 高度不再分档：固定高度会让短表单剩下半屏空白、长表单在 body 里挤成一条
 * 滚动缝。现在高度由内容决定（`min-height:160px`、`max-height:88vh`），
 * 需要整窗定高的特殊窗口仍可显式传 `height`。
 */
export type DialogSize = 'compact' | 'standard' | 'wide' | 'xwide'

/** 档位 → 宽度（CSS px）。`compact` 单列表单、`xwide` 双列表格。 */
export const DIALOG_SIZES: Readonly<Record<DialogSize, { readonly width: number }>> = {
  compact: { width: 400 },
  standard: { width: 520 },
  wide: { width: 720 },
  xwide: { width: 900 },
}

/**
 * 自动高度窗口的纵向锚点（视口高度的比例）。
 *
 * 自动高度在打开瞬间还没有内容、量不到真实高度，"居中"无从算起；固定
 * 比例（12.5%，800px 视口约 100px）得到的观感与旧版 520px 高窗口
 * "居中偏上"一致，内容向下生长时标题栏不跳。用户拖过之后以记忆坐标为准。
 */
export const DIALOG_AUTO_TOP_RATIO = 0.125

/**
 * 打开时把焦点放在哪里。
 *
 * `first-field`：正文里第一个可聚焦控件（表单第一个输入）；
 * `primary`：页脚主操作（无字段的确认框）；
 * `none`：不主动聚焦（窗口自己管）。
 *
 * 三种都**不会**落到标题栏的 ✕——P155 之前正文为空时焦点默认给关闭按钮，
 * 用户一按 Enter 就把窗口关了。
 */
export type DialogInitialFocus = 'first-field' | 'primary' | 'none'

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
  /**
   * @deprecated 标题栏不再显示副标题；此字段保留兼容旧调用方，值会被忽略。
   *
   * 原先的说明文案请放进正文（例如表单上方的 hint），不要再期望它出现在标题下。
   */
  readonly description?: string
  /** 尺寸档位；给了 `size` 时用档位宽度，给了 `width` 时后者优先。 */
  readonly size?: DialogSize
  /** 缺省 720px（`wide` 档）。高度默认随内容自适应。 */
  readonly width?: number
  /**
   * 固定高度（CSS px）：只给"必须整窗定高"的特殊窗口用。
   *
   * 新对话框不要再传：缺省高度 auto 会包住内容，短内容不留大片空白、
   * 长内容在 body 内滚动。传了就等于声明"用户/业务已经定过尺寸"，打开时
   * 按它钉住（layout store 里记过的固定高度同样优先于 auto）。
   */
  readonly height?: number
  /** 缺省 false：非模态（画布仍可交互）。 */
  readonly modal?: boolean
  /** 缺省 `'first-field'`：正文第一个控件；见 {@link DialogInitialFocus}。 */
  readonly initialFocus?: DialogInitialFocus
  /** 缺省 true：Esc 关最上层（`onBeforeClose` 仍可拒绝）。 */
  readonly closeOnEscape?: boolean
  /** 缺省 false：模态遮罩点击不关窗（避免误点丢失填了一半的表单）。 */
  readonly closeOnBackdrop?: boolean
  /**
   * 关闭前回调：返回 false 可阻止关闭（例如表单有未保存改动）。
   *
   * 允许返回 Promise：P155 起"未保存，确定关闭？"统一走平台确认对话框
   * （`api.ui.confirm`），它是异步的。返回 Promise 时窗口先保持打开、
   * 期间拒绝重复关闭请求；resolve true 才真正关闭，resolve false 则什么都不做。
   */
  readonly onBeforeClose?: () => boolean | Promise<boolean>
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
  /** @deprecated 标题栏不再显示副标题；保留为空操作以兼容旧插件。 */
  setDescription(text: string | null): void
  /**
   * 正文上方的错误条（`role="alert"`）；传 `null`/空串收起。
   *
   * 为什么错误条在窗格而不是正文：正文会滚，错误滚出视口后用户只看到"按钮
   * 灰着"。字段级红框仍归各表单自己，这里只放"为什么提交不了"的一句话。
   */
  setError(message: string | null): void
  /**
   * 处理中状态：禁用用户发起的关闭（✕ / Esc / 遮罩点击）并说明原因。
   *
   * 不拦 `close()`：程序自己在完成回调里关窗是正常路径（那时会先 `setBusy(false)`）。
   */
  setBusy(busy: boolean, reason?: string): void
  /** 按 `initialFocus` 策略聚焦；使用方填完正文后调用。 */
  focusInitial(): void
  /**
   * 正文里按 Enter 提交（简单单列表单用）。
   *
   * 只对"纯 Enter"生效：焦点在多行文本、按钮、链接、下拉里不拦——那些
   * 控件的 Enter 有自己的含义。
   */
  setOnSubmit(handler: (() => void) | null): void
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
  /* 高度包内容：短表单不留半屏空白，长表单在 body 里滚动。
     min-height 保证"一个输入框 + 页脚"的确认框不会被压成一条；
     max-height 与窄屏兜底共用 88vh，footer 永远留在视口内。
     用户显式传 height / layout store 里记过固定高度的窗口由 JS 写内联
     height 覆盖 auto（记忆尺寸优先，见 openDialog 的取值顺序）。 */
  height: auto;
  /* border-box：max-height:88vh 必须包含边框与内边距，否则内容区拿满
     88vh 再加边框/内边距就溢出视口——1280×720 下页脚会被裁掉几像素。 */
  box-sizing: border-box;
  min-width: 200px;
  min-height: 160px;
  /* P333：每个窗口自成一个层叠上下文。窗口内容里任何 sticky/定位元素
     （例如结果表粘性表头）都不可能越过**后打开**的另一个窗口；窗口之间
     仍按 DOM 顺序叠放（后开的在上）。 */
  z-index: 1;
  /* 窄屏兜底：尺寸档位给的是"想要的宽度"，视口不够时封在 92vw / 88vh，
     否则 900px 的宽表对话框在 1280 屏幕上会顶到画布两侧。 */
  max-width: 92vw;
  max-height: 88vh;
  pointer-events: auto;
  background: var(--bio-panel);
  color: var(--bio-text);
  border: 1px solid var(--bio-line);
  /* 圆角规则 ≤2px：对话框是大面积容器，取 lg（2px）已足够柔和。 */
  border-radius: var(--bio-radius-lg);
  box-shadow: 0 18px 48px var(--bio-shadow-strong);
  overflow: hidden;
}

/* 处理中：窗口继续响应，但光标提示"别点"；✕ 仍可点（点了会说明原因）。 */
.bio-dialog.is-busy {
  cursor: progress;
}

/* 重复 openDialog 同一个 id 时的提示：只闪边框，不改变窗口尺寸 */
.bio-dialog.is-flash {
  border-color: var(--bio-accent);
  box-shadow: 0 0 0 1px var(--bio-accent), 0 18px 48px var(--bio-shadow-strong);
}

.bio-dialog-header {
  flex: 0 0 auto;
  /* 标题栏只包住图标按钮（24px）与标题行（18.75px）：min-height 取 24px、
     上下各 4px，总高 33px。之前 min-height:32 + 上下 8px = 49px，标题只占
     18.75px，视觉上方框比文字高一大截（用户实测反馈）。 */
  min-height: 24px;
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  /* header / body / errorStrip / statusStrip / footer 的水平内边距统一为
     --bio-dialog-padding（12px）：标题、正文、错误条、页脚按钮的左边缘
     必须落在同一条竖线上。 */
  padding: var(--bio-space-1) var(--bio-dialog-padding);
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

/* 错误条：贴在标题栏下面、正文上面，正文滚动时它不动。 */
.bio-dialog-error {
  flex: 0 0 auto;
  margin: 0;
  padding: var(--bio-space-1) var(--bio-dialog-padding);
  border-bottom: 1px solid var(--bio-line);
  border-left: 2px solid var(--bio-error);
  background: var(--bio-surface);
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
  white-space: pre-wrap;
}

.bio-dialog-error[hidden] {
  display: none;
}

/* 处理中/提示条（role=status，aria-live=polite）。 */
.bio-dialog-status {
  flex: 0 0 auto;
  margin: 0;
  padding: var(--bio-space-1) var(--bio-dialog-padding);
  border-bottom: 1px solid var(--bio-line);
  background: var(--bio-surface);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
}

.bio-dialog-status[hidden] {
  display: none;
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
  /* body 自己滚动（footer 不随内容滚走）；水平内边距与 header/footer 对齐。 */
  padding: var(--bio-dialog-padding);
  overflow: auto;
}

/* 只有一个内容块时（大多数对话框）让它撑满并**允许收缩**：flex 行容器里
   一个裸 div 的 min-width 是 auto = 内容的 min-content，<select> 的最长选项
   会把窗口顶出横向滚动条（P155 实测 572 > 520）。两栏布局（列表+表单）不受影响。 */
.bio-dialog-body > :only-child {
  flex: 1 1 auto;
  min-width: 0;
}

/* 正文里的下拉/输入永远不许撑破容器。 */
.bio-dialog-body select,
.bio-dialog-body input {
  max-width: 100%;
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
  /* 44px 固定条（含上下 8px 内边距）：按钮 26px + space-2*2 = 42 < 44，
     高度稳定，body 滚动时 footer 始终贴在窗口底部（等价 sticky）。 */
  box-sizing: border-box;
  flex: 0 0 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--bio-space-2);
  padding: var(--bio-space-2) var(--bio-dialog-padding);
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
  readonly errorStrip: HTMLElement
  readonly statusStrip: HTMLElement
  /**
   * 打开窗口前的焦点元素（P325）。
   *
   * 关闭后把焦点还给它：Ribbon 按钮 / 模型树行 / 属性输入框都是"打开了一个
   * 窗口"的位置，焦点不回去键盘用户就得从头 Tab 过来。窗口从别处被打开时
   * 这里是 null（不抢焦点）。
   */
  readonly resizeTarget: DialogResizeTarget | null
  /** 窗口壳自己创建的原语句柄（关闭时释放 DOM/监听/样式引用计数）。 */
  readonly primitives: readonly PrimitiveHandle[]
  /** 打开窗口时持有焦点的控件；关闭后还焦点（可能已随列表重绘被移除）。 */
  readonly restoreFocus: HTMLElement | null
  onResize: (() => void) | null
  releaseDrag: (() => void) | null
  onSubmit: (() => void) | null
  /** 处理中：用户发起的关闭会被拒绝并说明原因。 */
  busy: boolean
  /** 异步关闭守卫正在等待答复：期间拒绝重复关闭请求。 */
  guardPending: boolean
  /** 处理中时状态条上的说明（缺省为"正在处理…"）。 */
  busyReason: string
  flashTimer: ReturnType<typeof setTimeout> | null
  /** 高度是否由内容决定；auto 时几何里的 height 只是占位/上次测量值。 */
  readonly autoHeight: boolean
  /**
   * 固定高度窗口打开时的**期望高度**（显式 height 或 layout store 记过的固定高度）。
   *
   * 为什么要单独存：视口变矮时 `geometry.height` 与内联 height 会被临时夹到
   * 视口内（例如 640 → 500）；夹取值不能覆盖期望高度，否则视口恢复后窗口
   * 回不到 640，重开也会从 store 读回被夹短的 500。auto 窗口恒为 null。
   */
  readonly desiredHeight: number | null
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
  // 记下"谁打开的"：关闭后焦点回到触发控件。平台对话框只负责自己的焦点，
  // 不记录打开者的话，键盘用户关窗后焦点会掉到 body，下一次 Tab 从页首开始
  // （P324 审计 A4）。
  const restoreFocus = restoreFocusTarget(doc.activeElement)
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
        // 用户点击：处理中拒绝并说明原因（见 closeRecord 的 user 语义）
        closeRecord(record, { user: true })
      },
    },
    { doc },
  )
  header.append(title, titleSuffix, closeButton.element)

  // 错误条/状态条的 DOM 常驻、默认 hidden：避免每次报错时插入节点导致布局跳动，
  // 也让 `setError` 只管文本（使用方可能在异步回调里反复调用）。
  const errorStrip = h('p', 'bio-dialog-error')
  errorStrip.setAttribute('role', 'alert')
  errorStrip.hidden = true
  const statusStrip = h('p', 'bio-dialog-status')
  statusStrip.setAttribute('role', 'status')
  statusStrip.setAttribute('aria-live', 'polite')
  statusStrip.hidden = true

  const body = h('div', 'bio-dialog-body')
  const footer = h('footer', 'bio-dialog-footer')
  root.append(header, errorStrip, statusStrip, body, footer)

  const backdrop = modal ? h('div', 'bio-dialog-backdrop') : null
  if (backdrop !== null) {
    // 遮罩点击默认**不**关窗（表单填一半被误点关掉代价更大）；
    // 只有显式 `closeOnBackdrop: true` 的确认框才允许。
    if (options.closeOnBackdrop === true) {
      backdrop.addEventListener('click', () => {
        closeRecord(record, { user: true })
      })
    }
    layer.append(backdrop)
  }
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
    setDescription(_text) {
      // 标题栏只显示主标题；保留空操作以兼容仍调用 setDescription 的旧插件。
    },
    setError(message) {
      const text = typeof message === 'string' ? message : ''
      errorStrip.textContent = text
      errorStrip.hidden = text === ''
    },
    setBusy(busy, reason) {
      setDialogBusy(record, busy === true, reason)
    },
    focusInitial() {
      applyInitialFocus(record)
    },
    setOnSubmit(handler) {
      record.onSubmit = typeof handler === 'function' ? handler : null
    },
    close() {
      if (record !== null) closeRecord(record)
    },
  }

  /* ── 布局：记忆位置 → 夹进视口 ──────────────────────────── */

  // 宽度取值顺序：显式 px > 本 id 记过的宽度 > 尺寸档位 > 平台缺省。
  // 档位排在"记忆"之后：用户手动拖过的大小要能覆盖档位，否则每次打开
  // 都把窗口弹回档位宽度，等于没记住。
  const sizeSpec = options.size !== undefined ? DIALOG_SIZES[options.size] : undefined
  if (options.size !== undefined) root.classList.add(`bio-dialog--${options.size}`)
  const preferredWidth =
    positiveSize(options.width) ??
    stored?.width ??
    (sizeSpec !== undefined ? sizeSpec.width : DIALOG_DEFAULT_WIDTH)

  // 高度优先级：显式 height > 记忆里"用户定过"的高度 > **auto**。
  // `autoHeight` 的记忆跳过：自动高度窗口拖动后在 store 里也能看到高度，
  // 但它只是上次渲染结果，不能当成用户选择的固定高度，否则窗口再也不伸缩。
  const explicitHeight = positiveSize(options.height)
  const rememberedHeight =
    stored !== undefined && stored.autoHeight !== true ? positiveSize(stored.height) : null
  const fixedHeight = explicitHeight ?? rememberedHeight
  const autoHeight = fixedHeight === null

  // 没记过的窗口居中偏上（1/3 处视线最舒服）；多个窗口依次错开，避免完全重叠。
  // 自动高度没有可用的高度来算居中，用视口比例锚定（见 DIALOG_AUTO_TOP_RATIO）。
  const cascade = dialogs.size * 24
  const preferredLeft =
    stored?.left ?? Math.round((viewport.width - preferredWidth) / 2) + cascade
  const preferredTop =
    stored?.top ??
    (autoHeight
      ? Math.round(viewport.height * DIALOG_AUTO_TOP_RATIO) + cascade
      : Math.round((viewport.height - (fixedHeight ?? DIALOG_MIN_SIZE.height)) / 3) + cascade)

  const clamped = clampDialogGeometry(
    {
      left: preferredLeft,
      top: preferredTop,
      width: preferredWidth,
      // auto 时 height 只是几何结构里的占位（夹取/拖动需要正数），
      // 不会写进样式；真实高度由内容和 max-height 决定。
      height: fixedHeight ?? DIALOG_MIN_SIZE.height,
    },
    viewport,
  )
  const geometry: DialogGeometry = {
    ...clamped,
    ...(autoHeight ? { autoHeight: true } : {}),
  }

  const applyGeometry = (target: DialogGeometry): void => {
    root.style.setProperty('left', `${target.left}px`)
    root.style.setProperty('top', `${target.top}px`)
    root.style.setProperty('width', `${target.width}px`)
    if (target.autoHeight === true) {
      // 高度交给内容：清掉内联高度，否则窗口会保留上一次的固定高度，
      // "高度包内容"就失效了（包括同一个 DOM 被 update/重新夹取的情况）。
      root.style.removeProperty('height')
      // 视口兜底：CSS 的 max-height:88vh 不知道窗口被放在哪，auto 高度
      // 按 12.5% 视口锚定 top 时，88vh + top 会越过视口下沿（1280×720
      // 实测页脚被裁 3px）。这里按"视口高 − top − 8px 余量"实时夹取；
      // 拖动改变 top 也会重新计算（与 beginDrag 共用 autoMaxHeight）。
      const live = resolveViewport(doc)
      const available = autoMaxHeight(live.height, target.top)
      root.style.setProperty('max-height', `${available}px`)
    } else {
      root.style.setProperty('height', `${target.height}px`)
      // 固定高度窗口的夹取由 fitDialogGeometry 负责；清掉 auto 留下的
      // 内联上限，避免"先开 auto、再开定高"时继承一个过小的上限。
      root.style.removeProperty('max-height')
    }
  }

  const persistGeometry = (): void => {
    try {
      record.layout.setDialogGeometry(id, geometrySnapshotFor(record))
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
    errorStrip,
    statusStrip,
    resizeTarget,
    primitives: [closeButton],
    restoreFocus,
    onResize: null,
    releaseDrag: null,
    onSubmit: null,
    busy: false,
    busyReason: '',
    guardPending: false,
    flashTimer: null,
    autoHeight,
    desiredHeight: fixedHeight,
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

  // Enter 提交（简单单列表单）：只接"纯 Enter"，且焦点不在多行文本/按钮/
  // 链接/下拉里——那些控件的 Enter 有自己的语义（换行、触发按钮、展开选项）。
  root.addEventListener('keydown', (event) => {
    const keyboard = event as KeyboardEvent
    if (keyboard.key !== 'Enter' || keyboard.shiftKey === true) return
    if (record.onSubmit === null) return
    if (!acceptsEnterSubmit(keyboard.target)) return
    if (typeof keyboard.preventDefault === 'function') keyboard.preventDefault()
    record.onSubmit()
  })

  // 尺寸变化只在关闭时解绑（这是"销毁时移除 window 监听"的断言对象）
  if (resizeTarget !== null) {
    const onResize = (): void => {
      // 视口变小：把窗口**完整**放回视口（拖动时允许只留 40px 标题栏，
      // 但"浏览器窗口变小"不是用户意图，露出半个窗口等于内容被裁掉）。
      const viewport = resolveViewport(doc)
      // auto 窗口要用**实测高度**参与夹取：几何里的占位高度（160）会把
      // "窗口实际多高"算小，夹完仍可能有一截在视口外。
      const renderHeight = record.autoHeight
        ? measureRenderedHeight(record.root) ?? record.geometry.height
        : // 固定高度窗口始终用**期望高度**参与夹取：若用上一次被夹短的
          // geometry.height，视口恢复后高度也会停在夹取值，永远回不到 640。
          record.desiredHeight ?? record.geometry.height
      const fitted = fitDialogGeometry({ ...record.geometry, height: renderHeight }, viewport)
      const next: DialogGeometry = record.autoHeight
        ? { ...fitted, height: record.geometry.height, autoHeight: true }
        : fitted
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

/**
 * 把几何**完整**放进视口（窗口尺寸变化时用）。
 *
 * 与 {@link clampDialogGeometry} 的差别只有一处：后者按"拖动"口径只保证 40px
 * 标题栏可见（把窗口拖出屏幕边缘是用户故意的），这里要求整窗可见——视口变小
 * 不是用户意图，露出半个窗口会让右侧字段和页脚按钮直接被裁掉。
 */
export function fitDialogGeometry(
  geometry: DialogGeometry,
  viewport: DialogViewport,
): DialogGeometry {
  const vw = positiveSize(viewport.width) ?? 1280
  const vh = positiveSize(viewport.height) ?? 800
  const width = Math.min(
    vw,
    Math.max(DIALOG_MIN_SIZE.width, round(finiteOr(geometry.width, DIALOG_MIN_SIZE.width))),
  )
  const height = Math.min(
    vh,
    Math.max(DIALOG_MIN_SIZE.height, round(finiteOr(geometry.height, DIALOG_MIN_SIZE.height))),
  )
  return {
    width,
    height,
    left: clamp(round(finiteOr(geometry.left, 0)), 0, Math.max(vw - width, 0)),
    top: clamp(round(finiteOr(geometry.top, 0)), 0, Math.max(vh - height, 0)),
  }
}

/* ── 宿主解析 ───────────────────────────────────────────────── */

/**
 * 解析当前宿主文档（对外暴露给消息对话框一类"先要文档才能记打开者"的调用方）。
 *
 * 与 `openDialog` 内部走同一个解析顺序（注入的 doc → `globalThis.document`）。
 */
export function resolveDialogDocument(): Document {
  return resolveDocument()
}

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

/* ── 几何快照 / 测量 ────────────────────────────────────────── */

/**
 * 写进 layout store 的几何快照。
 *
 * auto 窗口额外记录 `autoHeight:true` 与本次**实测**高度：位置/宽度照常
 * 记忆，高度标记保证下次打开继续自适应（不会被"上次偶然高度"钉死）。
 * 实测不到（Node 替身/未渲染）就退回几何占位值；该字段在 auto 下不参与
 * 下次布局，只是让持久化结构保持完整。
 */
function geometrySnapshotFor(record: DialogRecord): DialogGeometry {
  if (!record.autoHeight) {
    // 固定高度窗口持久化**期望高度**而不是当前渲染/夹取高度：否则视口临时
    // 变矮一次，layout store 里的 640 就被改写成 500，重开和恢复视口都回不去。
    return record.desiredHeight === null
      ? record.geometry
      : { ...record.geometry, height: record.desiredHeight }
  }
  return {
    ...record.geometry,
    height: measureRenderedHeight(record.root) ?? record.geometry.height,
    autoHeight: true,
  }
}

/** 当前渲染高度；Node/替身没有布局时返回 null（调用方退回几何值）。 */
function measureRenderedHeight(root: HTMLElement): number | null {
  if (typeof root.getBoundingClientRect !== 'function') return null
  const rect = root.getBoundingClientRect()
  return Number.isFinite(rect.height) && rect.height > 0 ? Math.round(rect.height) : null
}

/* ── 层 / 关闭 / 层级 ───────────────────────────────────────── */

function ensureLayer(doc: Document, container: HTMLElement): HTMLElement {
  if (activeLayer !== null) {
    if (activeLayer.doc === doc && activeLayer.container === container) return activeLayer.layer
    // 宿主换了文档/容器：旧窗口已经挂在拆掉的节点上，先强制收掉
    closeAllDialogs()
  }

  const disposeDialogStyles = injectStylesOnce('bio-ui.dialog', DIALOG_STYLES, { doc })
  // 两栏列表是对话框层的公共模式：即使旧对话框还没迁移到 DialogListPane，
  // 只要用了共享类名就能拿到同一份样式。组件自身也会按引用计数注入一份。
  const disposeDialogListStyles = injectStylesOnce('bio-ui.dialog-list', DIALOG_LIST_STYLES, { doc })
  const disposeStyles: StylesDisposer | undefined =
    disposeDialogStyles === undefined && disposeDialogListStyles === undefined
      ? undefined
      : () => {
          disposeDialogStyles?.()
          disposeDialogListStyles?.()
        }

  const layer = doc.createElement('div')
  layer.className = 'bio-dialog-layer'

  const keydown = (event: Event): void => {
    // Esc 一律关最上层（不看焦点在不在输入框——用户按 Esc 就是"关窗"）
    const keyboard = event as KeyboardEvent
    if (keyboard.key !== 'Escape') return
    // tooltip 或浮层（Popover / ListboxSelect / Menu）打开时把 Esc 让给它：
    // 用户在对话框里打开「?」说明或下拉菜单后按 Esc，意图是先收起浮层而不是
    // 关掉整个窗口（也不能在 closeOnEscape:false 时把 Esc 吞掉导致下拉关不掉）。
    if (hasVisibleTooltip() || hasOpenPopover(doc)) return
    const topId = stack[stack.length - 1]
    if (topId === undefined) return
    const top = dialogs.get(topId)
    if (top === undefined) return
    // 显式声明 `closeOnEscape: false` 的窗口不吃 Esc（求解日志那种"必须看着
    // 它跑完"的窗口）；也不能让这次 Esc 落到下层的设置抽屉上——用户按的是
    // "关当前窗口"，不是"再关一个"。
    if (top.options.closeOnEscape === false) {
      swallowEsc(keyboard)
      return
    }
    if (closeRecord(top, { user: true })) {
      // 已经关掉一个窗口：在捕获阶段吞掉这次 Esc，别让设置抽屉等下层也关
      swallowEsc(keyboard)
      return
    }
    // 没关成（onBeforeClose 拒绝 / 处理中）：同样吃掉这次 Esc，否则它会顺手
    // 关掉下层的抽屉，用户看到的是"对话框没关，别的东西没了"。
    swallowEsc(keyboard)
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

/** 守卫返回值是否是 Promise（不依赖 `instanceof`：跨 realm 也成立）。 */
function isPromiseLike(value: unknown): value is Promise<boolean> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

/**
 * 等异步守卫的答复。
 *
 * 期间窗口保持打开且标 `is-busy`（✕ 仍可点，再点会被告知"正在等待确认"）。
 * resolve true → 强制关闭（守卫已经问过用户了，不再问第二遍）；resolve false →
 * 什么都不做。守卫抛错按"允许关闭"处理，与同步路径同一条口径。
 */
function awaitCloseGuard(record: DialogRecord, verdict: Promise<boolean>): void {
  record.guardPending = true
  record.root.classList.add('is-busy')
  const settle = (allowed: boolean): void => {
    record.guardPending = false
    record.root.classList.remove('is-busy')
    if (allowed) closeRecord(record, { force: true })
  }
  void verdict.then(
    (allowed) => {
      settle(allowed === true)
    },
    (error: unknown) => {
      console.error(t('bio-ui.dialog.5'), error)
      settle(true)
    },
  )
}

/**
 * 打开者：当前持有焦点的元素。只接受有 `focus()` 的元素（`activeElement`
 * 在部分宿主里可能是 null / 文档本身）。
 */
function restoreFocusTarget(active: Element | null): HTMLElement | null {
  if (active === null || typeof active !== 'object') return null
  const candidate = active as HTMLElement
  return typeof candidate.focus === 'function' ? candidate : null
}

/** 关闭后还焦点：打开者可能已经随重绘被移除，`focus()` 失败不是错误。 */
function restoreOpenerFocus(opener: HTMLElement | null): void {
  if (opener === null) return
  const connected = (opener as { isConnected?: boolean }).isConnected
  try {
    if (typeof connected === 'boolean') {
      if (!connected) return
    } else if (opener.parentNode === null) {
      return
    }
    opener.focus()
  } catch {
    // 打开者节点已被拆掉：焦点回不去不是错误。
  }
}

/**
 * 关闭一个窗口。
 *
 * `user` 表示"用户发起的关闭"（✕ / Esc / 遮罩点击）：这类关闭在处理中
 * （`setBusy(true)`）会被拒绝，并把原因写进状态条。程序自己的 `handle.close()`
 * 不走这条闸门——完成回调里关窗是正常路径。
 *
 * @returns 是否真的关了（`onBeforeClose` 阻止或窗口已不在注册表时为 false）。
 */
function closeRecord(
  record: DialogRecord,
  options: { force?: boolean; user?: boolean } = {},
): boolean {
  const force = options.force === true
  if (!force && options.user === true && record.busy) {
    // 拒绝并说明：不静默吞掉，否则用户会以为 ✕ 坏了。
    record.statusStrip.textContent = t('bio-ui.dialog.8')
    record.statusStrip.hidden = false
    return false
  }
  if (!force) {
    const guard = record.options.onBeforeClose
    if (guard !== undefined) {
      // 异步守卫还没答复时，再点一次 ✕/Esc 不应该排第二个确认框：
      // 直接按"拒绝本次"处理（窗口本来也还没关）。
      if (record.guardPending) return false
      let verdict: boolean | Promise<boolean> = true
      try {
        verdict = guard()
      } catch (error) {
        // 守卫自己坏了不该把窗口锁死：报告后照常关闭
        console.error(t('bio-ui.dialog.5'), error)
        verdict = true
      }
      if (isPromiseLike(verdict)) {
        awaitCloseGuard(record, verdict)
        return false
      }
      if (verdict === false) return false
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

  // 5) 从注册表/叠放顺序删除
  dialogs.delete(record.options.id)
  stack = stack.filter((id) => id !== record.options.id)
  if (dialogs.size === 0) teardownLayer()

  // 5) 焦点还给打开者（在 onClose 之前：回调里若再开窗，记录的是新窗口的打开者）
  restoreOpenerFocus(record.restoreFocus)

  // 6) 通知（放在最后：回调里再 openDialog 不会看到半拆状态）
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

function autoMaxHeight(viewportHeight: number, top: number): number {
  return Math.max(DIALOG_MIN_SIZE.height, viewportHeight - top - 8)
}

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
    const viewport = resolveViewport(doc)
    const clamped = clampDialogGeometry(
      {
        left: startLeft + (x - startX),
        top: startTop + (y - startY),
        width: record.geometry.width,
        height: record.geometry.height,
      },
      viewport,
    )
    record.geometry = record.autoHeight ? { ...clamped, autoHeight: true } : clamped
    record.root.style.setProperty('left', `${record.geometry.left}px`)
    record.root.style.setProperty('top', `${record.geometry.top}px`)
    if (record.autoHeight) {
      record.root.style.setProperty(
        'max-height',
        `${autoMaxHeight(viewport.height, record.geometry.top)}px`,
      )
    }
  }

  const onUp = (): void => {
    release()
    // 拖动结束才写 store：每一帧都落盘既没必要，也会和布局订阅互相触发。
    // 走 geometrySnapshot：auto 窗口不能把占位高度当成用户选定的固定高度。
    try {
      record.layout.setDialogGeometry(record.options.id, geometrySnapshotFor(record))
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
 * 打开时的焦点，按 `initialFocus` 策略：
 *
 *  - `first-field`（缺省）：正文里第一个可聚焦控件。使用方是同步
 *    `openDialog()` 之后才往 `body` 里填内容，所以打开瞬间正文通常是空的——
 *    此时**退回窗口本身**，等使用方填完再调 `handle.focusInitial()`。
 *  - `primary`：页脚的主按钮（无字段的确认框）。
 *  - `none`：不动焦点。
 *
 * 三种都**不会**落到标题栏的 ✕：P155 之前正文为空时焦点给了关闭按钮，
 * 用户按 Enter（以为在提交）会把窗口关掉。
 */
function applyInitialFocus(record: DialogRecord): void {
  const mode = record.options.initialFocus ?? 'first-field'
  if (mode === 'none') return
  const target = resolveInitialFocus(record, mode)
  if (target !== null) target.focus()
  else record.root.focus()
}

function resolveInitialFocus(
  record: DialogRecord,
  mode: Exclude<DialogInitialFocus, 'none'>,
): HTMLElement | null {
  const inBody = focusableWithin(record.handle.body)
  if (mode === 'primary') {
    const primary = firstWithClass(record.handle.footer, [
      'bio-ui-btn--primary',
      'is-primary',
    ])
    return primary ?? inBody[0] ?? null
  }
  return inBody[0] ?? null
}

/** 子树里第一个带指定类名的元素（按 DOM 顺序）。 */
function firstWithClass(root: HTMLElement, classNames: readonly string[]): HTMLElement | null {
  const visit = (node: unknown): HTMLElement | null => {
    const child = node as {
      nodeType?: number
      className?: unknown
      hidden?: boolean
      childNodes?: ArrayLike<unknown>
    }
    if (child === null || typeof child !== 'object') return null
    if (child.nodeType === 1) {
      const tokens = typeof child.className === 'string' ? child.className.split(/\s+/) : []
      if (child.hidden !== true && classNames.some((name) => tokens.includes(name))) {
        return child as unknown as HTMLElement
      }
      for (const entry of Array.from(child.childNodes ?? [])) {
        const hit = visit(entry)
        if (hit !== null) return hit
      }
    }
    return null
  }
  for (const child of Array.from(root.childNodes)) {
    const hit = visit(child)
    if (hit !== null) return hit
  }
  return null
}

/** 处理中状态：加类、设 aria-busy、状态条说明；解除时收起状态条。 */
function setDialogBusy(record: DialogRecord, busy: boolean, reason: string | undefined): void {
  record.busy = busy
  record.busyReason =
    typeof reason === 'string' && reason.trim() !== '' ? reason : t('bio-ui.dialog.9')
  record.root.classList.toggle('is-busy', busy)
  if (busy) record.root.setAttribute('aria-busy', 'true')
  else record.root.removeAttribute('aria-busy')
  record.statusStrip.textContent = busy ? record.busyReason : ''
  record.statusStrip.hidden = !busy
}

/**
 * Enter 是否该被当成"提交"：纯输入控件才算。
 *
 * 多行文本的 Enter 是换行；按钮/链接的 Enter 是它自己的动作（再拦一次会
 * 双触发）；下拉的 Enter 是展开/选中。只有单行输入/复选框/普通容器才换成提交。
 */
function acceptsEnterSubmit(target: unknown): boolean {
  let node = target as { tagName?: unknown; parentNode?: unknown } | null
  let depth = 0
  while (node !== null && typeof node === 'object' && depth < 4) {
    const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : ''
    if (tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'A' || tag === 'SELECT') return false
    node = node.parentNode as { tagName?: unknown; parentNode?: unknown } | null
    depth += 1
  }
  return true
}

/** 吞掉这次 Esc：不让同一按键继续关下层的抽屉/窗口。 */
function swallowEsc(event: KeyboardEvent): void {
  const stop = (event as { stopPropagation?: () => void }).stopPropagation
  if (typeof stop === 'function') stop.call(event)
  if (typeof event.preventDefault === 'function') event.preventDefault()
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
