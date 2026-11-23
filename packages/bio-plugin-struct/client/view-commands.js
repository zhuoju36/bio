/**
 * 「视图」选项卡的 **10 条真命令**（功能区 → 视口 / 显示偏好）。
 *
 * ## 为什么单独一个模块
 *
 * 命令注册写在 `index.js` 的 `apply(api)` 里，但 `index.js` import 了
 * `viewport.js`——后者依赖 three.js 与 `/vendor/jsm/**`，Node 测试根本
 * import 不了。所以把"哪条命令、调哪个函数、显示什么标题"抽成**纯数据 + 注入
 * 回调**，`index.js` 只负责把 `api.registerRibbonCommand` 和真实的 store /
 * 视口注册表接进来，测试则用替身把 run 的行为钉住。
 *
 * ## 状态怎么显示
 *
 * 勾选态**不能用 `enabled`** 表达——`enabled: false` 在 bio-ui 里是"禁用"，
 * 按钮会灰掉、tooltip 变成"当前不可用"，用户会以为功能坏了。这里的做法是：
 *
 *  - `display-mode`：标题直接写当前状态 `显示模式：点线` / `显示模式：实体`；
 *  - 4 个图层开关：勾选时标题加 `✓ ` 前缀，例如 `✓ 显示荷载`；
 *  - `work-plane`：标题直接写当前平面 `工作平面：世界 XY（Z = 3.000）`
 *    （画布上方的工具条/下拉已删除，Ribbon 是唯一的状态出口）。
 *
 * 标题是**注册时快照**的（`bio-ui` 的 `registerCommand` 会 `{...command}` 复制
 * 一份，`refresh()` 只重算 enabled/tooltip，不重建按钮文字——见
 * `packages/bio-ui/src/ribbon.ts`）。所以状态一变，`index.js` 必须用返回的
 * disposer 注销后**重新注册**，新标题才会出现在按钮上。`createViewCommandRegistrar`
 * 把这件事封装起来：只在标题真的变了时重注册，不做无意义的重建。
 *
 * ## 快捷键
 *
 * 只填 `shortcut` 供 bio-ui 放进 tooltip——真正的按键绑定在视口里（`M/W/F/1/2/3`），
 * 功能区不抢键盘。这是用户裁决："快捷键只作加速器、只进 tooltip"。
 *
 * ## 和骨架占位的关系
 *
 * 这 10 个 id 与 `examples/bio-demo-web/public/ribbon-skeleton.js` 里的视图
 * 占位**故意同 id**：接真命令时应当删掉占位。本分支不能改 `examples/**`，
 * 所以 `createViewCommandRegistrar` 用 try/catch 兜住重复注册，并把"合并后必须
 * 删占位"写进告警——见 `registerViewCommands` 的注释。
 */
import { DISPLAY_MODE_LABELS } from './display.js'

/** 视图命令都挂在 `view` 选项卡。 */
export const VIEW_TAB = 'view'

/** 提示条回 idle 的延迟（ms）：命令结果只作短暂回声，不长期占着画布顶部。 */
export const VIEW_COMMAND_FEEDBACK_MS = 1500

/** 24×24 Inline SVG（与骨架同一套画法，`currentColor` 跟随按钮态）。 */
const svg = (body) =>
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  `stroke-linejoin="round" aria-hidden="true">${body}</svg>`

/**
 * 视图页图标。
 *
 * 与 `ribbon-skeleton.js` 的 10 个占位图标同形：占位删掉后按钮外观不跳变。
 * 这是**唯一**从骨架复制的部分（清单本身不 import examples，测试因此不依赖
 * 演示工程）。
 */
const ICONS = {
  display: svg('<path d="M12 5l8 7-8 7-8-7zM4 12h16"/>'),
  loads: svg('<path d="M4 18h16M6 4h12M9 6l3 3 3-3"/>'),
  labels: svg('<path d="M4 6h10l6 6-6 6H4z"/><circle cx="8" cy="12" r="1"/>'),
  supports: svg('<path d="M12 4v8M5 20l7-8 7 8M4 20h16"/>'),
  grid: svg('<path d="M4 4h16v16H4zM4 9h16M4 14h16M9 4v16M14 4v16"/>'),
  perspective: svg('<path d="M4 20h16L15 4H9zM8 20l2-16M16 20l-2-16"/>'),
  elevation: svg('<path d="M4 20V6h16v14M4 12h16"/>'),
  plan: svg('<path d="M4 4h16v16H4zM9 9h6v6H9z"/>'),
  zoom: svg('<circle cx="10" cy="10" r="5"/><path d="M14 14l6 6M8 10h4M10 8v4"/>'),
  plane: svg('<path d="M3 9l9-5 9 5-9 5zM3 9v6l9 5 9-5V9"/>'),
}

/** 显示模式的界面名（与设置分区、视口菜单共用一份文案）。 */
export function displayModeLabel(mode) {
  return DISPLAY_MODE_LABELS[mode] ?? DISPLAY_MODE_LABELS.wire
}

/** 显示模式的按钮标题：直接写"当前是什么"，而不是"点了会怎样"。 */
export function displayModeTitle(mode) {
  return `显示模式：${displayModeLabel(mode)}`
}

/** 勾选态标题：`✓ ` 前缀表示当前已开启（不是禁用）。 */
export function checkedTitle(label, checked) {
  return checked ? `✓ ${label}` : label
}

/**
 * 工作平面的按钮标题：**直接写当前平面**，例 `工作平面：世界 XY（Z = 3.000）`。
 *
 * 平面名由视口给（它掌握会话态与 mm→m 换算），这里只负责加前缀/挡坏值。
 * 视口还没挂载时用 `—`，不冒充一个假平面。
 *
 * @param {unknown} label 视口 `workplaneLabel()` 的返回值
 * @returns {string}
 */
export function workplaneTitle(label) {
  const text = typeof label === 'string' ? label.trim() : ''
  return `工作平面：${text === '' ? '—' : text}`
}

/**
 * 生成 10 条视图命令。
 *
 * @param {{
 *   store: object,
 *   viewport: {
 *     preset: (n: number) => boolean,
 *     fit: () => boolean,
 *     cycleWorkplane: () => string|null,
 *     workplaneLabel: () => string|null,
 *   },
 *   report?: (message: string) => void,
 * }} options
 * @returns {object[]} `bio-ui` 的 `RibbonCommand` 数组（顺序即注册顺序）
 */
export function createViewCommands({ store, viewport, report = () => {} } = {}) {
  if (store === null || typeof store !== 'object') {
    throw new Error('createViewCommands 需要结构数据层 store')
  }
  if (viewport === null || typeof viewport !== 'object') {
    throw new Error('createViewCommands 需要视口命令（viewportCommands）')
  }

  /** 执行一条命令并把结果写进提示条；同时把文案返回给测试/宿主。 */
  const say = (message) => {
    report(message)
    return message
  }

  const displayMode = {
    id: 'struct.view.display-mode',
    title: displayModeTitle(store.displayMode),
    tab: VIEW_TAB,
    group: '显示',
    order: 10,
    size: 'small',
    icon: ICONS.display,
    shortcut: 'M',
    run() {
      store.toggleDisplayMode()
      return say(`已切换到${displayModeLabel(store.displayMode)}显示`)
    },
  }

  /**
   * 图层开关的公共壳子。
   *
   * 每次 `run` 都从 store 现读当前值再取反（不缓存注册时的快照），否则连点
   * 两次会得到同一个值——那正是"勾选态靠缓存"的经典 bug。
   */
  const toggle = ({ id, label, noun, icon, order, read, write }) => ({
    id,
    title: checkedTitle(label, read() === true),
    tab: VIEW_TAB,
    group: '显示',
    order,
    size: 'small',
    icon,
    run() {
      const next = !(read() === true)
      write(next)
      return say(next ? `已显示${noun}` : `已隐藏${noun}`)
    },
  })

  const loads = toggle({
    id: 'struct.view.loads',
    label: '显示荷载',
    noun: '荷载',
    icon: ICONS.loads,
    order: 11,
    read: () => store.showLoads,
    write: (value) => store.setShowLoads(value),
  })

  const labels = toggle({
    id: 'struct.view.labels',
    label: '显示标签',
    noun: '标签',
    icon: ICONS.labels,
    order: 12,
    read: () => store.showLabels,
    write: (value) => store.setShowLabels(value),
  })

  const supports = toggle({
    id: 'struct.view.supports',
    label: '显示支座',
    noun: '支座',
    icon: ICONS.supports,
    order: 13,
    read: () => store.showSupports,
    write: (value) => store.setShowSupports(value),
  })

  const grid = toggle({
    id: 'struct.view.grid',
    label: '网格',
    noun: '网格',
    icon: ICONS.grid,
    order: 14,
    read: () => store.showGrid,
    write: (value) => store.setShowGrid(value),
  })

  /** 相机预设：与视口里 `1/2/3` 完全等价（透视 / 立面 / 平面）。 */
  const preset = (id, label, order, index, icon, done) => ({
    id,
    title: label,
    tab: VIEW_TAB,
    group: '视图',
    order,
    size: 'small',
    icon,
    shortcut: String(index),
    run() {
      return say(viewport.preset(index) === true ? done : '没有可显示的模型')
    },
  })

  const perspective = preset(
    'struct.view.perspective',
    '透视',
    20,
    1,
    ICONS.perspective,
    '已切换到透视视图',
  )
  const elevation = preset(
    'struct.view.elevation',
    '立面',
    21,
    2,
    ICONS.elevation,
    '已切换到立面视图',
  )
  const plan = preset('struct.view.plan', '平面', 22, 3, ICONS.plan, '已切换到平面视图')

  const zoomFit = {
    id: 'struct.view.zoom-fit',
    title: '缩放到全部',
    tab: VIEW_TAB,
    group: '视图',
    order: 23,
    size: 'small',
    icon: ICONS.zoom,
    shortcut: 'F',
    run() {
      return say(viewport.fit() === true ? '已缩放到全部' : '没有可缩放的模型')
    },
  }

  /**
   * 工作平面：等价 `W` 循环（世界 XY → XZ → YZ）。
   *
   * ## 状态显示在**标题**里（2026-11-23 调整）
   *
   * 画布上方的工具条与工作平面下拉已删除（用户裁决：视图/工作平面在 Ribbon
   * 设置即可，不在中间画布重复）。所以按钮标题就是唯一的状态显示：
   * `工作平面：世界 XY（Z = 3.000）` / `工作平面：世界 XZ（立面）`。每次
   * `createViewCommands` 都现读 `viewport.workplaneLabel()`，标题一变注册器
   * 就重注册；平面变化由 `index.js` 订阅 `viewportCommands.onWorkplaneChange`
   * 触发 sync。
   *
   * 不做 Ribbon 内嵌下拉：功能区是平台机制（`bio-ui`），插件拿不到"在按钮
   * 下方弹菜单"的能力；循环 + 标题/提示条回报当前平面，效果与 W 一致，也不
   * 引入新的跨包依赖。需要任意标高时后续由命令族补（当前只保留 W 循环）。
   */
  const workPlane = {
    id: 'struct.view.work-plane',
    title: workplaneTitle(
      typeof viewport.workplaneLabel === 'function' ? viewport.workplaneLabel() : null,
    ),
    tab: VIEW_TAB,
    group: '视图',
    order: 24,
    size: 'small',
    icon: ICONS.plane,
    shortcut: 'W',
    run() {
      const label = viewport.cycleWorkplane()
      return say(
        typeof label === 'string' && label !== ''
          ? `工作平面：${label}`
          : '工作平面未切换（视口尚未挂载）',
      )
    },
  }

  return [
    displayMode,
    loads,
    labels,
    supports,
    grid,
    perspective,
    elevation,
    plan,
    zoomFit,
    workPlane,
  ]
}

/**
 * 把 10 条视图命令注册进功能区，并在显示偏好变化时**重注册改过标题的那几条**。
 *
 * 为什么需要单独一个注册器：
 *
 *  - 标题是注册时快照的（见文件头），勾选态/显示模式变了必须重新注册；
 *  - 同 id 的骨架占位会抛错。本分支不能改 `examples/**`，所以这里 try/catch：
 *    注册失败的命令记进 `blocked`，**每个 id 只告警一次**，避免每次 store 变化
 *    都刷一条同样的错误；合并主分支删掉占位后自然恢复。
 *
 * @param {{
 *   api: {registerRibbonCommand: (command: object) => () => void},
 *   store: object,
 *   viewport: object,
 *   report?: (message: string) => void,
 *   warn?: (message: string) => void,
 * }} options
 * @returns {{sync: () => void, dispose: () => void}}
 */
export function createViewCommandRegistrar({
  api,
  store,
  viewport,
  report = () => {},
  warn = (message) => console.warn(message),
} = {}) {
  if (api === null || typeof api !== 'object' || typeof api.registerRibbonCommand !== 'function') {
    throw new Error('createViewCommandRegistrar 需要带 registerRibbonCommand 的宿主 api')
  }

  /** id → 注销函数（只在注册成功时存在）。 */
  const disposers = new Map()
  /** id → 注册时的标题快照；标题没变就不用重注册。 */
  const titles = new Map()
  /** 因同 id 占位而注册失败的 id；不再重试，避免无意义地反复抛错。 */
  const blocked = new Set()

  const sync = () => {
    const commands = createViewCommands({ store, viewport, report })
    const failed = []
    for (const command of commands) {
      if (blocked.has(command.id)) continue
      if (disposers.has(command.id) && titles.get(command.id) === command.title) continue

      // 标题变了：先注销旧命令，ribbon 里同名按钮会被新注册替换，文字才更新。
      disposers.get(command.id)?.()
      disposers.delete(command.id)

      try {
        disposers.set(command.id, api.registerRibbonCommand(command))
        titles.set(command.id, command.title)
      } catch (error) {
        blocked.add(command.id)
        titles.delete(command.id)
        failed.push({ id: command.id, error })
      }
    }

    if (failed.length > 0) {
      const first = failed[0]
      const reason = first.error instanceof Error ? first.error.message : String(first.error)
      warn(
        `[bio-plugin-struct] ${String(failed.length)} 条「视图」命令未能注册（首个：${first.id}：${reason}）。` +
          '同 id 的骨架占位仍占着功能区；合并到主分支时必须删除 ' +
          'examples/bio-demo-web/public/ribbon-skeleton.js 里 struct.view.* 的 10 条占位' +
          '（或让骨架暴露 unregister），否则这 10 条真命令在演示页里仍是禁用占位。',
      )
    }
  }

  const dispose = () => {
    for (const unregister of disposers.values()) unregister()
    disposers.clear()
    titles.clear()
    blocked.clear()
  }

  return { sync, dispose }
}
