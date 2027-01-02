/**
 * 「视图」选项卡的命令与「结果」选项卡的命令（视图按钮 / 下拉 / 结果表 / 报告占位）。
 *
 * | 页 | 命令 | 行为 |
 * |---|---|---|
 * | 视图 | `struct.view.*` ×34 | 3 个图层开关（标签 / 网格 / 轴线）/ 显示·隐藏选中构件 3 条 / 着色 4 条 / 节点、框架与索、面、体块四个对象视图组（节点组含支座标记开关）/ 3 个相机预设 / 缩放 / **投影（透视 ⇄ 轴测）** / **截图（PNG）** / **还原视图**；工作平面在「建模」页 3 条 |
 * | 结果 | `struct.result.deformation`（**按钮**，order 10） | **变形族入口**：位移与模态/屈曲共用变形视图，旧 `mode` 仅作兼容别名；恒可用 |
 * | 结果 | `struct.result.mode-order`（下拉，order 12，`mode-commands.js`） | **统一「阶次 / 步」下拉**：按当前工况列出变形步 / 振型 / 屈曲模态 / 非线性荷载步 |
 * | 结果 | `struct.result.moment-mv|moment-mw|shear-v|shear-w|axial|torsion|stress` | `store.setResultView(...)`，标题 `弯矩 M_w` + `checked()` 勾选 |
 * | 结果 | `struct.result.scale-mode`（下拉，order 13） | 变形放大：自适应 / 用户指定；用户指定走非模态小对话框写 `store.scale` |
 * | 结果 | `struct.result.contour`（下拉，order 14） | 着色模式（位移矢量长度 / 全局 Ux·Uy·Uz），变形与振型共用 |
 * | 结果 | `struct.result.table` | 请求底栏切到「结果表」；宿主没入口就明确提示 |
 * | 结果 | `struct.result.report` | **占位**（`planned: '后续阶段'`） |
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
 * 按钮会灰掉、tooltip 变成"当前不可用"，用户会以为功能坏了。
 *
 * 勾选态也**不再写进标题**（`✓ ` 前缀会让自适应宽度的小按钮变宽，点击时整组
 * 按钮一起位移）：bio-ui 的 `checked()` 契约给按钮一个恒定的 `1em` 勾选槽，
 * 勾选只换槽内文字，按钮宽度不变。所以本模块的命令都写成"纯标题 + checked"：
 *
 *  - `display-mode`：标题直接写当前状态 `显示模式：点线` / `显示模式：实体`；
 *  - 3 个图层开关：标题是纯名称 `显示标签`，勾选态由 `checked: () => store.show*`
 *    （「显示荷载」总开关已按 P304 移到荷载页，拆成点/框架/面三个独立开关）；
 *  - 显示/隐藏选中构件：**动作**命令，没有勾选态；`enabled` 表达"现在能不能
 *    点"（没选中/已全部隐藏时禁用），`disabledReason` 写原因；
 *  - 结果视图：标题是纯名称 `弯矩 M_z`，勾选态由 `checked: () => store.resultView === view`；
 *  - 「变形」按钮：一个按钮代表**变形族**（`deformation` / `mode` 都勾选）——
 *    振型也是一种变形，用户不需要先切视图；步 / 阶次由统一下拉选择；
 *  - `work-plane`：标题直接写当前平面 `工作平面：世界 XY（Z = 3.000）`
 *    （画布上方的工具条/下拉已删除，Ribbon 是唯一的状态出口）。
 *
 * 标题用**函数**时 `refresh()` 直接重新求值；用字符串时是注册时快照。注册器
 * 统一按"解析后的标题文本"比较，标题变了才注销重注册；**勾选态 / 可用性变化
 * 时不重注册**——它调用 `ribbon.refresh()`，让功能区就地更新勾选槽与
 * `aria-disabled`/tooltip。
 *
 * ## 命令回执走哪条通道
 *
 * 视图页命令（显示模式 / 图层开关 / 预设 / 缩放 / 工作平面）都是**不需要下一步
 * 操作**的回执：`index.js` 把 `report` 接到画布顶部居中的 `.bio-vtoast`（与结果
 * 视图、模型锁同一条通道），不再占用带「取消 Esc」的 32px 提示条。提示条只留给
 * 点画命令（下一步 / 长度 / 取消，见 `draw-hint.js`）和求解进度。
 *
 * ## 快捷键
 *
 * 只填 `shortcut` 供 bio-ui 放进 tooltip——真正的按键绑定在视口里（`M/W/F/1/2/3`
 * 与 `H` / `Shift+H` / `Shift+A`），功能区不抢键盘。这是用户裁决："快捷键只作
 * 加速器、只进 tooltip"。求解的 F5 是例外：它是**全局命令**，绑定在宿主
 * `app.js`（见 workbench 的 `shortcuts.js`），不归视口。
 *
 * ## 和骨架占位的关系
 *
 * 视图页 10 条 id 曾与 `examples/bio-demo-web/public/ribbon-skeleton.js` 的占位
 * **故意同 id**；主分支已删掉那批占位（commit `9c7dd39`）。结果页的
 * `struct.result.moment` / `struct.result.shear` 也随本次拆分一并改为新的 8 条
 * 视图命令（2026-11-25 又补了「原始模型」`none`），**不保留旧 id**。
 *
 * `createRibbonCommandRegistrar` 仍用 try/catch 兜住重复注册：本分支不能改
 * `examples/**`，合并时若其它分支还留着同 id 占位，会以一条告警点名要删的
 * 文件（见该函数的注释），而不是让整个注册流程抛错。
 */
import { CONTOUR_MODES, isContourMode } from './deformation-contour.js'
import { formatDeformationScale, openDeformationScaleDialog } from './deformation-scale.js'
import { t } from './i18n.js'
import { RESULT_FORCE_VIEWS } from './loads.js'
import { normalizeProjection } from './projection.js'
import { solidDisplayPath } from './solid-display.js'
import { surfaceDisplayPath } from './surface-display.js'
import {
  hideMembers,
  normalizeMemberIds,
  pendingHide,
  pendingShow,
  showMembers,
} from './visibility.js'

/** 视图命令都挂在 `view` 选项卡。 */
export const VIEW_TAB = 'view'

/**
 * 视图页签里四个对象视图组的分组 id：与对象页签同名，组名直接用页签名称
 * （`ribbon.tab.*`）。用户要求把节点 / 框架与索 / 面 / 体块的视图按钮组
 * 集中到「视图」页签，组 id 不能再统一叫 `view`——否则会与相机预设的
 * 「视图」组混在一起。
 */
export const NODE_GROUP = 'nodes'
export const FRAME_GROUP = 'frames'
export const SURFACE_GROUP = 'surfaces'
export const SOLID_GROUP = 'solids'

/**
 * 点画命令提示条的暂停回执时长（ms）。
 *
 * P7.13 起视图页命令的回执已改走顶部 toast，这个常量只服务 `index.js` 里
 * `modelCommands` 的提示条兜底（视口未挂载等）；保留名字以免改动已注册的
 * 调用方与测试。
 */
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
  labels: svg('<path d="M4 6h10l6 6-6 6H4z"/><circle cx="8" cy="12" r="1"/>'),
  supports: svg('<path d="M12 4v8M5 20l7-8 7 8M4 20h16"/>'),
  grid: svg('<path d="M4 4h16v16H4zM4 9h16M4 14h16M9 4v16M14 4v16"/>'),
  // ADR-0070 M1：轴线（斜向参照线 + 两端定位点）。
  axes: svg('<path d="M3 21L21 3"/><circle cx="7" cy="17" r="1"/><circle cx="17" cy="7" r="1"/>'),
  // 「面显示」五条：线框 = 空心四边形，半透 = 半填充四边形，填充 = 实心四边形，
  // 实体 = 有厚度的棱柱，隐藏 = 划线四边形。
  surfaceWire: svg('<path d="M4 5h16v14H4zM9 10h6v4H9z"/>'),
  surfaceTranslucent: svg(
    '<path d="M4 5h16v14H4z"/><path d="M8 9h8v6H8z" fill="currentColor" fill-opacity=".45"/>',
  ),
  surfaceFilled: svg('<path d="M4 5h16v14H4z"/><path d="M8 9h8v6H8z" fill="currentColor"/>'),
  // P339：实体面 = 有厚度的棱柱（顶面 + 侧面），与填充的扁平块区分。
  surfaceSolid: svg('<path d="M4 6h16v12H4z"/><path d="M4 9h16M4 15h16M8 6v12M16 6v12"/>'),
  surfaceHidden: svg('<path d="M4 5h16v14H4zM4 20L20 4"/>'),
  // P313：「着色」组四个按钮。用"色块 + 不同标记"区分维度，全部 currentColor。
  colorByGroup: svg('<path d="M4 5h6v6H4zM14 5h6v6h-6zM9 13h6v6H9z"/>'),
  colorMaterial: svg('<path d="M12 3l7 4v8l-7 4-7-4V7z"/><path d="M5 7l7 4 7-4M12 11v8"/>'),
  colorSection: svg('<path d="M4 5h16v14H4zM4 12h16M12 5v14"/>'),
  colorType: svg('<path d="M3 17h6v3H3zM10 12h5v8h-5zM16 4h5v16h-5z"/>'),
  // 「体块显示」：显示 = 立方体，隐藏 = 划线立方体。
  solidShow: svg('<path d="M12 3l8 4v8l-8 4-8-4V7z"/><path d="M4 7l8 4 8-4M12 11v8"/>'),
  solidHidden: svg('<path d="M12 3l8 4v8l-8 4-8-4V7z"/><path d="M4 20L20 4" opacity=".8"/>'),
  // 「点显示」：结点圆点 / 划掉的圆点。
  pointShow: svg('<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="7"/>'),
  pointHide: svg('<circle cx="12" cy="12" r="3"/><path d="M4 4l16 16"/>'),
  // 「局部轴」（P361）：从同一点出发的三支短线。
  localAxes: svg('<path d="M7 17V6M7 17h11M7 17l7 4"/>'),
  // 「框架显示」：单线 / 实体盒 / 隐藏。
  frameWire: svg('<path d="M4 19L20 5M4 19h6M14 5h6"/>'),
  frameSolid: svg('<path d="M4 6h16v12H4zM4 6l4-2h16l-4 2M20 6l-4 2v12"/>'),
  frameHidden: svg('<path d="M4 19L20 5M4 5l16 14" opacity=".7"/>'),
  // 「显示/隐藏构件」：眼睛 = 显示，划线眼睛 = 隐藏，眼睛 + 四角 = 显示全部。
  // 三个图标只用 `currentColor` 描边，按钮态（禁用/勾选）由 bio-ui 管。
  hide: svg(
    '<path d="M4 12s3-6 8-6 8 6 8 6-3 6-8 6-8-6-8-6z"/>' +
      '<circle cx="12" cy="12" r="2.4"/><path d="M4 4l16 16"/>',
  ),
  show: svg(
    '<path d="M4 12s3-6 8-6 8 6 8 6-3 6-8 6-8-6-8-6z"/>' +
      '<circle cx="12" cy="12" r="2.4"/>',
  ),
  showAll: svg(
    '<path d="M3 8V5h3M18 5h3v3M21 16v3h-3M6 19H3v-3"/>' +
      '<path d="M7 12s2-3.5 5-3.5S17 12 17 12s-2 3.5-5 3.5S7 12 7 12z"/>' +
      '<circle cx="12" cy="12" r="1.6"/>',
  ),
  perspective: svg('<path d="M4 20h16L15 4H9zM8 20l2-16M16 20l-2-16"/>'),
  elevation: svg('<path d="M4 20V6h16v14M4 12h16"/>'),
  plan: svg('<path d="M4 4h16v16H4zM9 9h6v6H9z"/>'),
  // 「投影」：一个立方体的透视轮廓 + 平行投影的斜线，表示透视 ⇄ 轴测。
  projection: svg(
    '<path d="M12 3l8 4v10l-8 4-8-4V7z"/><path d="M4 7l8 4 8-4M12 11v10"/>',
  ),
  zoom: svg('<circle cx="10" cy="10" r="5"/><path d="M14 14l6 6M8 10h4M10 8v4"/>'),
  // 「截图」：相机轮廓 + 快门圆。
  camera: svg(
    '<path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.2"/>',
  ),
  // 「还原视图」：一个"回到原始盒子"的箭头 + 复位点，与「缩放到全部」区分。
  reset: svg(
    '<path d="M4 4h16v16H4z"/><path d="M4 12h16M12 4v16"/>' +
      '<path d="M9 9l-2 3 2 3M15 9l2 3-2 3"/>',
  ),
  plane: svg('<path d="M3 9l9-5 9 5-9 5zM3 9v6l9 5 9-5V9"/>'),
  // 「结果」页图标：沿用骨架占位的同形画法，删占位后按钮外观不跳变。
  deformation: svg('<path d="M3 17c4-10 14-10 18 0"/>'),
  // 弯矩/剪力各有两个分量按钮，但图标按"图的样子"取一份即可。
  bending: svg('<path d="M3 12c2-7 5-7 7 0s5 7 7 0 4 0 4 0"/>'),
  shearDiagram: svg('<path d="M4 8h16M4 16h16M12 8v8M9 11l3 3 3-3"/>'),
  torsion: svg('<path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/>'),
  axial: svg('<path d="M12 4v16M7 9l5-5 5 5M7 15l5 5 5-5"/>'),
  stress: svg(
    '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="1.6"/>' +
      '<circle cx="12" cy="12" r="1.6"/><circle cx="16" cy="18" r="1.6"/>',
  ),
  table: svg('<path d="M4 5h16v14H4zM4 10h16M4 15h16M10 5v14"/>'),
  report: svg('<path d="M6 3h9l3 3v15H6zM9 12h6M9 16h6M9 8h3"/>'),
}

/** 显示模式的界面名（与设置分区、视口菜单共用一份文案）。 */
export function displayModeLabel(mode) {
  if (mode === 'solid') return t('struct.display.solid')
  if (mode === 'hidden') return t('struct.display.hidden')
  // 未知值按 wire 处理（与 display.js 的 isDisplayMode 同一约定）。
  return t('struct.display.wire')
}

/** 显示模式的按钮标题：直接写"当前是什么"，而不是"点了会怎样"。 */
export function displayModeTitle(mode) {
  // 词条是 `显示模式：{mode}`：英文下变成 `Display: Wireframe`，模式名本身
  // 也走 catalog，不会留下半句中文。
  return t('struct.display.title', { mode: displayModeLabel(mode) })
}

/**
 * 面显示模式的界面名（Ribbon / 设置 / 回执共用一份文案）。
 *
 * 未知值按默认 `wire` 处理，与 `surface-display.js` 的 `surfaceDisplayPath`
 * 同一约定——旧 store 替身没有这个字段时标题也不能抛错。
 */
export function surfaceDisplayModeLabel(mode) {
  const path = surfaceDisplayPath(mode)
  return t(`struct.surface.${path}`)
}

/** 面显示模式的按钮标题（与 `displayModeTitle` 同一形态，当前状态写进标题）。 */
export function surfaceDisplayModeTitle(mode) {
  return t('struct.surface.title', { mode: surfaceDisplayModeLabel(mode) })
}

/**
 * 投影模式的界面名：`perspective` 透视 / `orthographic` 轴测。
 *
 * 未知值按透视处理（与持久化层的坏值回落同一口径）。
 */
export function projectionLabel(mode) {
  return normalizeProjection(mode) === 'orthographic'
    ? t('struct.view.projection.orthographic')
    : t('struct.view.projection.perspective')
}

/** 投影按钮标题：直接写当前模式，例 `投影：透视` / `投影：轴测`。 */
export function projectionTitle(mode) {
  return t('struct.view.projection.title', { mode: projectionLabel(mode) })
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
  return t('struct.view.workplane', { label: text === '' ? '—' : text })
}

/**
 * 生成视图命令（3 个图层开关 / 显示·隐藏 3 条 / 着色 4 条 / 节点、框架与索、
 * 面、体块四个对象视图组（显示模式 + 局部轴，节点组另含支座标记开关）/ 3 个相机预设 / 缩放 /
 * **投影（透视 ⇄ 轴测）** / **还原视图**）。
 *
 * @param {{
 *   store: object,
 *   viewport: {
 *     preset: (n: number) => boolean,
 *     fit: () => boolean,
 *     setProjection?: (mode: 'perspective'|'orthographic') => boolean,
 *     resetView?: () => {changed: boolean, available: boolean},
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

  /**
   * 执行一条命令并把结果写进画布顶部 toast；同时把文案返回给测试/宿主。
   *
   * `tone` 只分三档（info / warn / error），默认 info：把颜色决策留在
   * 调用点（"没有可缩放的模型"是警告，"已切到变形"是成功回声），
   * 而不是所有回执一律绿色。
   */
  const say = (message, tone = 'info') => {
    report(message, tone)
    return message
  }

  /**
   * 图层开关的公共壳子。
   *
   * 每次 `run` 都从 store 现读当前值再取反（不缓存注册时的快照），否则连点
   * 两次会得到同一个值——那正是"勾选态靠缓存"的经典 bug。标题保持纯名称，
   * 勾选态由 `checked` 现读同一个字段：槽位恒定占位，开关不会改变按钮宽度。
   */
  const toggle = ({
    id,
    labelKey,
    nounKey,
    icon,
    order,
    read,
    write,
    group = 'display',
    groupLabel = 'struct.group.display',
  }) => ({
    id,
    title: () => t(labelKey),
    checked: () => read() === true,
    tab: VIEW_TAB,
    group,
    groupLabel: () => t(groupLabel),
    order,
    size: 'small',
    icon,
    run() {
      const next = !(read() === true)
      write(next)
      return say(
        t(next ? 'struct.view.toggle.shown' : 'struct.view.toggle.hidden', {
          label: t(nounKey),
        }),
      )
    },
  })

  const labels = toggle({
    id: 'struct.view.labels',
    labelKey: 'struct.view.showLabels',
    nounKey: 'struct.view.noun.labels',
    icon: ICONS.labels,
    order: 10,
    read: () => store.showLabels,
    write: (value) => store.setShowLabels(value),
  })

  const grid = toggle({
    id: 'struct.view.grid',
    labelKey: 'struct.view.grid',
    nounKey: 'struct.view.noun.grid',
    icon: ICONS.grid,
    order: 12,
    read: () => store.showGrid,
    write: (value) => store.setShowGrid(value),
  })

  /**
   * 全局「显示轴线」开关（ADR-0070 M1）。
   *
   * 与网格同一组、同一套 toggle 语义：标题纯名称「轴线」，勾选态现读
   * `store.showAxes`（本地显示偏好，进 localStorage，不进文档 / undo）。
   * 逐轴 `visible` 是文档字段（PATCH /api/struct/axes/:id 写），全局开关只
   * 决定画不画；隐藏的轴线不画也不可拾取。
   */
  const axes = toggle({
    id: 'struct.view.axes',
    labelKey: 'struct.view.axes',
    nounKey: 'struct.view.noun.axes',
    icon: ICONS.axes,
    order: 9,
    read: () => store.showAxes,
    write: (value) => store.setShowAxes?.(value),
  })

  /* ── 隐藏选中 / 显示上次隐藏（视图状态，不是图层开关）────────────────
   *
   * 与上面 4 个 `toggle` 的区别：
   *
   *  - `toggle` 表达"图层开/关"，勾选槽显示当前状态；
   *  - 这三条是**动作**（把选中的构件加入/移出隐藏集合、清空集合），
   *    没有"一直在某个状态"的语义，所以只用 `enabled` 表达"现在能不能点"。
   *
   * 隐藏集合是 `store.hiddenMemberIds`（瞬态视图状态，不进文档/撤销/持久化）。
   * 动作对象与 enable 判据都来自 `visibility.js` 的纯函数，与视口快捷键同一份
   * 口径——不能让按钮和 H 键对"哪些算选中且未隐藏"有两套理解。
   *
   * 为什么用 `enabled` 而不用 `checked`：这里禁用是有意义的（没有选中构件时
   * 确实无事可做），tooltip 会给出 `disabledReason` 说明原因；而图层开关的
   * 勾选态不能用 `enabled` 表达（那会被读成"功能不可用"）。
   */

  /** 选中的构件 id；旧 store 替身没有该字段时按空集合处理（不让标题抛错）。 */
  const selected = () =>
    Array.isArray(store.selectedMembers) ? store.selectedMembers : []

  /** 选中的节点（joint）id；与视口共享同一份选择集合。 */
  const selectedNodes = () =>
    Array.isArray(store.selectedNodes) ? store.selectedNodes : []

  /** 当前隐藏集合；坏值在 normalizeMemberIds 里被忽略。 */
  const hidden = () => normalizeMemberIds(store.hiddenMemberIds)
  /** 当前隐藏节点（joint）集合。 */
  const hiddenNodes = () => normalizeMemberIds(store.hiddenJointIds)

  /**
   * 轴线选择 / 隐藏集合（ADR-0070 M1）。
   *
   * 三条「隐藏选中 / 显示上次隐藏 / 显示全部」命令**沿用构件同一套视图状态口径**：轴线写
   * `store.hiddenAxisIds`（瞬态、不进文档 / undo / localStorage），**不**去
   * PATCH 文档的逐轴 `visible`。理由：现有三条命令本来就是视图状态命令
   * （构件写 `hiddenMemberIds`），把轴线那条分支改成文档变更会让同一个按钮
   * 对两类对象产生两种撤销语义——"不要混"。
   */
  const selectedAxes = () =>
    Array.isArray(store.selectedAxisIds) ? store.selectedAxisIds : []
  const hiddenAxes = () => normalizeMemberIds(store.hiddenAxisIds)
  const axisSelection = () => selectedAxes().length > 0
  const pendingHideAxes = () => selectedAxes().filter((id) => !hiddenAxes().has(id))

  /** 隐藏/显示集合的局部别名：命令只负责选择对象，集合合并由 visibility.js 完成。 */
  const applyHiddenMembers = (current, ids) => hideMembers(current, ids)
  const applyHiddenAxes = (current, ids) => hideMembers(current, ids)
  const applyShownMembers = (current, ids) => showMembers(current, ids)
  const applyShownAxes = (current, ids) => showMembers(current, ids)

  const selectedLink = () => {
    const id = Number(store.selectedLink)
    return Number.isInteger(id) && id > 0 ? id : null
  }

  /**
   * 当前编组高亮里的连接/节点成员。
   *
   * 编组选中时构件成员走 `selectedMembers`；连接与节点成员只在视口的高亮
   * 通道里（工作台 → 视口 `bio:struct-group-highlight`），隐藏选中也要一并
   * 覆盖它们。没有视口时退回空集合（树/命令仍可工作）。
   */
  const groupHighlight = () => {
    const value = typeof viewport?.groupHighlight === 'function' ? viewport.groupHighlight() : null
    return {
      links: Array.isArray(value?.links) ? normalizeMemberIds(value.links) : [],
      jointIds: Array.isArray(value?.jointIds) ? normalizeMemberIds(value.jointIds) : [],
    }
  }

  const selectedLinkIds = () => {
    const id = selectedLink()
    return id === null ? [] : [id]
  }

  const hideMemberSources = () => [
    ...selected(),
    ...selectedLinkIds(),
    ...groupHighlight().links,
  ]

  const hideNodeSources = () => [...selectedNodes(), ...groupHighlight().jointIds]

  const pendingHideMembers = () => pendingHide(hideMemberSources(), hidden())
  const pendingHideNodesNow = () => pendingHide(hideNodeSources(), hiddenNodes())

  const linkIdsInDocument = () => {
    const ids = new Set()
    for (const member of Array.isArray(store.document?.members) ? store.document.members : []) {
      if (member?.kind !== 'link') continue
      const id = Number(member?.id)
      if (Number.isInteger(id) && id > 0) ids.add(id)
    }
    return ids
  }

  const lastHidden = () => ({
    members: normalizeMemberIds(store.lastHiddenMemberIds),
    nodes: normalizeMemberIds(store.lastHiddenJointIds),
    axes: normalizeMemberIds(store.lastHiddenAxisIds),
  })

  const hideSelected = {
    id: 'struct.view.hide-selected',
    title: () => t('struct.view.hideSelected'),
    tab: VIEW_TAB,
    group: 'display',
    groupLabel: () => t('struct.group.display'),
    order: 13,
    size: 'small',
    icon: ICONS.hide,
    shortcut: 'H',
    enabled: () => {
      if (axisSelection()) return pendingHideAxes().length > 0
      return pendingHideMembers().length > 0 || pendingHideNodesNow().length > 0
    },
    disabledReason: () => {
      if (axisSelection()) return t('struct.view.hideAxes.why')
      if (hideMemberSources().length > 0) return t('struct.view.hideSelected.why')
      if (hideNodeSources().length > 0) return t('struct.view.hideSelectedNodes.why')
      return t('struct.view.hideShow.no-selection')
    },
    run() {
      if (axisSelection()) {
        const ids = pendingHideAxes()
        if (ids.length === 0) return say(t('struct.view.hideAxes.why'), 'warn')
        store.setHiddenAxes?.(applyHiddenAxes(hiddenAxes(), ids))
        store.recordLastHidden?.({ members: [], nodes: [], axes: ids })
        return say(t('struct.view.hideAxes.done', { count: ids.length }))
      }
      const memberIds = pendingHideMembers()
      const nodeIds = pendingHideNodesNow()
      if (memberIds.length === 0 && nodeIds.length === 0) {
        const why =
          hideMemberSources().length > 0
            ? t('struct.view.hideSelected.why')
            : hideNodeSources().length > 0
              ? t('struct.view.hideSelectedNodes.why')
              : t('struct.view.hideShow.no-selection')
        return say(why, 'warn')
      }
      const linkIds = linkIdsInDocument()
      const hiddenLinks = memberIds.filter((id) => linkIds.has(id))
      const hiddenComponents = memberIds.filter((id) => !linkIds.has(id))
      const messages = []
      if (memberIds.length > 0) {
        store.setHiddenMembers?.(applyHiddenMembers(hidden(), memberIds))
        if (hiddenComponents.length > 0) {
          messages.push(t('struct.view.hideSelected.done', { count: hiddenComponents.length }))
        }
        if (hiddenLinks.length > 0) {
          messages.push(t('struct.view.hideSelected.linksDone', { count: hiddenLinks.length }))
        }
      }
      if (nodeIds.length > 0) {
        store.setHiddenJoints?.(applyHiddenMembers(hiddenNodes(), nodeIds))
        messages.push(t('struct.view.hideSelectedNodes.done', { count: nodeIds.length }))
      }
      store.recordLastHidden?.({
        members: memberIds,
        nodes: nodeIds,
        axes: [],
      })
      return say(messages.join('；'))
    },
  }

  const showSelected = {
    id: 'struct.view.show-selected',
    title: () => t('struct.view.showSelected'),
    tab: VIEW_TAB,
    group: 'display',
    groupLabel: () => t('struct.group.display'),
    order: 14,
    size: 'small',
    icon: ICONS.show,
    shortcut: 'Shift+H',
    enabled: () => {
      const history = lastHidden()
      return (
        pendingShow(history.members, hidden()).length > 0 ||
        pendingShow(history.nodes, hiddenNodes()).length > 0 ||
        pendingShow(history.axes, hiddenAxes()).length > 0
      )
    },
    disabledReason: () => t('struct.view.showSelected.why'),
    run() {
      const history = lastHidden()
      const memberIds = pendingShow(history.members, hidden())
      const nodeIds = pendingShow(history.nodes, hiddenNodes())
      const axisIds = pendingShow(history.axes, hiddenAxes())
      if (memberIds.length === 0 && nodeIds.length === 0 && axisIds.length === 0) {
        store.clearLastHidden?.()
        return say(t('struct.view.showSelected.why'), 'warn')
      }
      if (memberIds.length > 0) {
        store.setHiddenMembers?.(applyShownMembers(hidden(), memberIds))
      }
      if (nodeIds.length > 0) {
        store.setHiddenJoints?.(applyShownMembers(hiddenNodes(), nodeIds))
      }
      if (axisIds.length > 0) {
        store.setHiddenAxes?.(applyShownAxes(hiddenAxes(), axisIds))
      }
      store.clearLastHidden?.()
      return say(
        t('struct.view.showSelected.done', {
          count: memberIds.length + nodeIds.length + axisIds.length,
        }),
      )
    },
  }

  const showAll = {
    id: 'struct.view.show-all',
    title: () => t('struct.view.showAll'),
    tab: VIEW_TAB,
    group: 'display',
    groupLabel: () => t('struct.group.display'),
    order: 15,
    size: 'small',
    icon: ICONS.showAll,
    shortcut: 'Shift+A',
    // 没有隐藏项时"显示全部"确实没事可做：禁用 + 原因，而不是点了一下
    // 什么都不发生（那会被当成功能坏了）。轴线与构件一起算"隐藏项"：
    // 这条命令的语义是"显示全部（所有对象）"，只清构件会把轴线留成隐藏。
    enabled: () => hidden().size > 0 || hiddenNodes().size > 0 || hiddenAxes().size > 0,
    disabledReason: () => t('struct.view.showAll.why'),
    run() {
      const count = hidden().size
      const nodeCount = hiddenNodes().size
      const axisCount = hiddenAxes().size
      if (count === 0 && nodeCount === 0 && axisCount === 0) {
        return say(t('struct.view.showAll.why'), 'warn')
      }
      const messages = []
      if (count > 0) {
        store.setHiddenMembers?.(new Set())
        messages.push(t('struct.view.showAll.done', { count }))
      }
      if (nodeCount > 0) {
        store.setHiddenJoints?.(new Set())
        messages.push(t('struct.view.showAll.nodesDone', { count: nodeCount }))
      }
      if (axisCount > 0) {
        store.setHiddenAxes?.(new Set())
        messages.push(t('struct.view.showAll.axesDone', { count: axisCount }))
      }
      store.clearLastHidden?.()
      return say(messages.join('；'))
    },
  }

  /** 相机预设：与视口里 `1/2/3` 完全等价（透视 / 立面 / 平面）。 */
  const preset = (id, messageKey, order, index, icon, doneKey) => ({
    id,
    title: () => t(messageKey),
    tab: VIEW_TAB,
    group: 'view',
    groupLabel: () => t('struct.group.view'),
    order,
    size: 'small',
    icon,
    shortcut: String(index),
    run() {
      const done = viewport.preset(index) === true
      return say(done ? t(doneKey) : t('struct.view.no-model'), done ? 'info' : 'warn')
    },
  })

  const perspective = preset(
    'struct.view.perspective',
    'struct.view.perspective',
    30,
    1,
    ICONS.perspective,
    'struct.view.perspective.done',
  )
  const elevation = preset(
    'struct.view.elevation',
    'struct.view.elevation',
    31,
    2,
    ICONS.elevation,
    'struct.view.elevation.done',
  )
  const plan = preset(
    'struct.view.plan',
    'struct.view.plan',
    32,
    3,
    ICONS.plan,
    'struct.view.plan.done',
  )

  const zoomFit = {
    id: 'struct.view.zoom-fit',
    title: () => t('struct.view.zoomFit'),
    tab: VIEW_TAB,
    group: 'view',
    groupLabel: () => t('struct.group.view'),
    order: 33,
    size: 'small',
    icon: ICONS.zoom,
    shortcut: 'F',
    run() {
      const done = viewport.fit() === true
      return say(done ? t('struct.view.zoomFit.done') : t('struct.view.no-zoom'), done ? 'info' : 'warn')
    },
  }

  /**
   * 「投影」（透视 ⇄ 轴测）：一个按钮循环切换，标题直接写当前模式。
   *
   * 状态读 `store.projection`（本地显示偏好，进 localStorage）：标题
   * `投影：透视` / `投影：轴测` 随模式变化；勾选态表达"当前是轴测"
   * （与其它互斥开关同一套恒定 1em 勾选槽，不把 ✓ 写进标题）。
   *
   * 真正切相机的是视口（`viewport.setProjection`）：它先落 store 偏好再切
   * `camera` / `controls.object`，最后 `requestRender()`。视口未挂载时不假装
   * 切换成功，给一句可操作的警告。
   */
  const projection = {
    id: 'struct.view.projection',
    title: () => projectionTitle(store.projection),
    checked: () => normalizeProjection(store.projection) === 'orthographic',
    tab: VIEW_TAB,
    group: 'view',
    groupLabel: () => t('struct.group.view'),
    order: 34,
    size: 'small',
    icon: ICONS.projection,
    shortcut: 'P',
    hint: t('struct.view.projection.hint'),
    run() {
      const next =
        normalizeProjection(store.projection) === 'perspective'
          ? 'orthographic'
          : 'perspective'
      const applied = viewport.setProjection?.(next) === true
      return applied
        ? say(t('struct.view.projection.toast', { mode: projectionLabel(next) }))
        : say(t('struct.view.projection.not-mounted'), 'warn')
    },
  }

  /**
   * 「截图」：保存当前三维视口为 PNG。
   *
   * 实际捕获在视口实例里完成（它拥有 wrapper / 画布 / DOM 叠加层），功能区
   * 只负责触发与回执；这样命令表单测不需要 WebGL，截图失败也永远有 toast。
   * 视口里的 `captureScreenshot()` 返回 Promise，空闲时是 null。
   */
  const screenshot = {
    id: 'struct.view.screenshot',
    title: () => t('struct.view.screenshot'),
    tab: VIEW_TAB,
    group: 'view',
    groupLabel: () => t('struct.group.view'),
    order: 35,
    size: 'small',
    icon: ICONS.camera,
    hint: t('struct.view.screenshot.hint'),
    async run() {
      const task = viewport.captureScreenshot?.()
      if (task === null || task === undefined || typeof task.then !== 'function') {
        return say(t('struct.view.screenshot.not-mounted'), 'warn')
      }
      try {
        const result = await task
        return say(
          result?.includedOverlays === false
            ? t('struct.view.screenshot.doneBasic', { filename: result.filename })
            : t('struct.view.screenshot.done', { filename: result?.filename ?? '' }),
          result?.includedOverlays === false ? 'warn' : 'info',
        )
      } catch (error) {
        return say(
          t('struct.view.screenshot.failed', {
            reason: error instanceof Error ? error.message : String(error),
          }),
          'error',
        )
      }
    },
  }

  /**
   * 「还原视图」（P304）：**大按钮**，快捷键 F4。
   *
   * 语义是"回到原始结构"：清掉荷载、变形、内力图、云图、振型、屈曲、时程
   * 等所有附加显示。它**不改相机位置 / 角度**，也不改变选择（只还原画面）；
   * 求解结果本身也不删——用户再切回结果视图仍能看到同一份结果。
   *
   * 为什么是大按钮：它不是普通图层开关，而是"我迷路了，回到起点"的退出
   * 动作，视觉层级应当最高（与「缩放到全部」等价的一键复位，但清更多东西）。
   */
  const resetView = {
    id: 'struct.view.reset',
    title: () => t('struct.view.reset'),
    tab: VIEW_TAB,
    group: 'display',
    groupLabel: () => t('struct.group.display'),
    // 16：接在显示组「显示全部」(15) 之后，作为一键复位。
    order: 16,
    size: 'large',
    icon: ICONS.reset,
    shortcut: 'F4',
    run() {
      // 视口未挂载时 resetView() 返回 {changed:false,available:false}：此时只报
      // "没有可显示的模型"的警告，不假装已经还原。
      const result = viewport.resetView?.() ?? { changed: false, available: false }
      const done = result !== null && typeof result === 'object' && result.available === true
      return say(done ? t('struct.view.reset.done') : t('struct.view.reset.no-model'), done ? 'info' : 'warn')
    },
  }

  /**
   * 工作平面（P163）：建模页独立「工作平面」组，三个小按钮直接选 XY / YZ / ZX。
   *
   * 从「视图」页移出：工作平面决定建模落点，不属于"看模型"的显示偏好。
   * 三个按钮互斥勾选（`checked` 读视口当前轴），不再保留循环按钮；键盘 W
   * 仍由视口自己的快捷键处理，与这三个入口写同一份 `applyWorkplane`。
   */
  const workplaneButton = (axis, label, order, hintKey) => ({
    id: `struct.model.workplane.${axis}`,
    title: label,
    tab: 'define',
    group: 'workplane',
    groupLabel: () => t('struct.group.workplane'),
    order,
    size: 'small',
    icon: ICONS.plane,
    checked: () =>
      typeof viewport.workplaneAxis === 'function' && viewport.workplaneAxis() === axis,
    run() {
      const labelText = viewport.setWorkplane(axis)
      return say(
        typeof labelText === 'string' && labelText !== ''
          ? t('struct.view.workplane', { label: labelText })
          : t('struct.view.workplane.not-mounted'),
        typeof labelText === 'string' && labelText !== '' ? 'info' : 'warn',

      )
    },
    hint: t(hintKey),
  })

  const workplaneXy = workplaneButton('xy', 'XY', 10, 'struct.workplane.hint.xy')
  const workplaneYz = workplaneButton('yz', 'YZ', 11, 'struct.workplane.hint.yz')
  // 用户要求的标签是 ZX；视口内部轴名是 xz（世界 XZ）。
  const workplaneZx = {
    ...workplaneButton('xz', 'ZX', 12, 'struct.workplane.hint.zx'),
    id: 'struct.model.workplane.zx',
  }
  /**
   * 视图页签「面」组：五种显示模式（P339）：线框 / 半透 / 填充 / 实体 / 隐藏，互斥勾选。
   *
   * 与 `display-mode` 的区别：那条管**框架与节点**（点线 ⇄ 实体），这五条
   * 只管**面**。两者独立，所以命令不调用 `toggleDisplayMode`，也不改
   * `displayMode` 字段——切换面模式时框架一条线都不重建。
   *
   * 填充与实体的区别是**厚度**：填充是零厚度平面，实体按实际板厚挤出。
   */
  const surfaceModeOf = () => surfaceDisplayPath(store.surfaceDisplayMode)

  const surfaceMode = (mode, labelKey, order, icon) => ({
    id: `struct.view.surface.${mode}`,
    title: () => t(labelKey),
    checked: () => surfaceModeOf() === mode,
    tab: VIEW_TAB,
    group: SURFACE_GROUP,
    groupLabel: () => t('ribbon.tab.surfaces'),
    order,
    size: 'small',
    icon,
    run() {
      // 旧 store 替身没有这个方法：不抛，回执仍反映其当前（回落的）状态。
      store.setSurfaceDisplayMode?.(mode)
      return say(t('struct.view.surfaceMode.toast', { mode: t(labelKey) }))
    },
  })

  // P14：菜单顺序与 `SURFACE_DISPLAY_MODES` 一致——线框 → 半透 → 填充 →
  // 实体 → 隐藏。半透插在线框与填充之间（它本来就是"填充但半透明"）。
  const surfaceWire = surfaceMode(
    'wire',
    'struct.surface.wire',
    60,
    ICONS.surfaceWire,
  )
  const surfaceTranslucent = surfaceMode(
    'translucent',
    'struct.surface.translucent',
    61,
    ICONS.surfaceTranslucent,
  )
  const surfaceFilled = surfaceMode(
    'filled',
    'struct.surface.filled',
    62,
    ICONS.surfaceFilled,
  )
  const surfaceSolid = surfaceMode(
    'solid',
    'struct.surface.solid',
    63,
    ICONS.surfaceSolid,
  )
  const surfaceHidden = surfaceMode(
    'hidden',
    'struct.surface.hidden',
    64,
    ICONS.surfaceHidden,
  )

  /**
   * P315：视图页签「体块」组（显示 / 隐藏体块）。
   *
   * 体块（`kind: 'solid'`）是三维实体，与框架线 / 面填充是三件事。隐藏时
   * **体块本身与它的结果（应力 / 云图 / 变形线）一起不画**；结点是否显示仍由
   * 「点显示」独立决定。只改显示，不重新求解。
   */
  const solidMode = (mode, labelKey, order, icon) => ({
    id: `struct.view.solid.${mode}`,
    title: () => t(labelKey),
    checked: () => solidDisplayPath(store.solidDisplayMode) === mode,
    tab: VIEW_TAB,
    group: SOLID_GROUP,
    groupLabel: () => t('ribbon.tab.solids'),
    order,
    size: 'small',
    icon,
    run() {
      store.setSolidDisplayMode?.(mode)
      return say(t('struct.view.solidMode.toast', { mode: t(labelKey) }))
    },
  })
  const solidShow = solidMode('show', 'struct.solid.show', 70, ICONS.solidShow)
  const solidHidden = solidMode('hidden', 'struct.solid.hidden', 71, ICONS.solidHidden)

  /**
   * P313：视图页签「节点」组（显示 / 隐藏结点）。
   *
   * 结点在图元里是独立的 Points 批次，与框架线段共用 `groups.members`。
   * 隐藏只影响绘制与拾取，不删数据、不进撤销。默认**显示**，与旧行为一致。
   *
   * P334：隐藏时**点结果也一起隐藏**——位移/振型云图的结点彩点与点几何
   * 由同一个 `showNodes` 控制；框架/面的变形线、内力图与它们的色标不受
   * 影响（色标跟随仍在画的那一类结果）。反力是结果表/选中结果面板的数值，
   * 视口本来就不画反力点，因此没有额外开关。
   */
  const pointMode = (visible, labelKey, order, icon) => ({
    id: visible ? 'struct.view.points.show' : 'struct.view.points.hide',
    title: () => t(labelKey),
    checked: () => (store.showNodes !== false) === visible,
    tab: VIEW_TAB,
    group: NODE_GROUP,
    groupLabel: () => t('ribbon.tab.nodes'),
    order,
    size: 'small',
    icon,
    run() {
      store.setShowNodes?.(visible)
      return say(t('struct.view.points.toast', { mode: t(labelKey) }))
    },
  })
  const pointsShow = pointMode(true, 'struct.view.points.show', 40, ICONS.pointShow)
  const pointsHide = pointMode(false, 'struct.view.points.hide', 41, ICONS.pointHide)

  /**
   * 支座标记开关（2026-12-21 用户要求放进视图页「节点」组）。
   *
   * 支座是结点属性：开关只控制三维视口里的支座符号显隐，不改文档、不进
   * undo。标题保持「显示支座」，勾选态由 `checked()` 现读 `store.showSupports`；
   * 与「显示/隐藏结点」同一组，便于一起控制节点周边标记。
   */
  const supports = toggle({
    id: 'struct.view.supports',
    labelKey: 'struct.view.showSupports',
    nounKey: 'struct.view.noun.supports',
    icon: ICONS.supports,
    order: 43,
    group: NODE_GROUP,
    groupLabel: 'ribbon.tab.nodes',
    read: () => store.showSupports,
    write: (value) => store.setShowSupports(value),
  })

  /**
   * P313：视图页签「框架与索」组（线 / 实体 / 隐藏），互斥勾选。
   *
   * 与「面显示」同一形态：只换框架与节点的画法，不重新求解；隐藏时框架
   * 图元一条不建，结点是否还在由「点显示」独立决定。
   */
  const frameMode = (mode, labelKey, order, icon) => ({
    id: `struct.view.frame.${mode}`,
    title: () => t(labelKey),
    checked: () => store.displayMode === mode,
    tab: VIEW_TAB,
    group: FRAME_GROUP,
    groupLabel: () => t('ribbon.tab.frames'),
    order,
    size: 'small',
    icon,
    run() {
      store.setDisplayMode(mode)
      return say(t('struct.view.frame.toast', { mode: t(labelKey) }))
    },
  })
  const frameWire = frameMode('wire', 'struct.view.frame.wire', 50, ICONS.frameWire)
  const frameSolid = frameMode('solid', 'struct.view.frame.solid', 51, ICONS.frameSolid)
  const frameHidden = frameMode('hidden', 'struct.view.frame.hidden', 52, ICONS.frameHidden)

  /**
   * P361：四类对象的**局部坐标轴显示**开关（各自独立）。
   *
   * 放进视图页签对应的对象视图组末尾：节点 / 框架与索 / 面 / 体块。四个开关
   * 互不影响，状态走 store 的 `setShowLocalAxes(category, value)` 并进
   * `localStorage`（刷新保持）。
   *
   * 标题统一为「局部轴」：按钮所在的视图组已经写明对象，再写对象名只是重复。
   * 勾选态由 bio-ui 的恒定 1em 勾选槽表达——与其它图层
   * 开关同一纪律，不把 ✓ 写进标题（会改变按钮宽度）。`hint` 只进 tooltip：
   * 画出来的短线**不带文字**，u/v/w 方向说明靠这里。
   */
  const LOCAL_AXIS_STORE_FIELDS = Object.freeze({
    node: 'showNodeLocalAxes',
    frame: 'showFrameLocalAxes',
    surface: 'showSurfaceLocalAxes',
    solid: 'showSolidLocalAxes',
  })
  const localAxisToggle = (category, tab, group, groupLabelKey, order) => ({
    id: `struct.view.localAxes.${category}`,
    title: () => t(`struct.view.localAxes.${category}`),
    checked: () => store[LOCAL_AXIS_STORE_FIELDS[category]] === true,
    tab,
    group,
    groupLabel: () => t(groupLabelKey),
    order,
    size: 'small',
    icon: ICONS.localAxes,
    hint: t(`struct.view.localAxes.${category}.hint`),
    run() {
      const next = !(store[LOCAL_AXIS_STORE_FIELDS[category]] === true)
      store.setShowLocalAxes?.(category, next)
      return say(
        t(next ? 'struct.view.toggle.shown' : 'struct.view.toggle.hidden', {
          label: t(`struct.view.noun.${category}LocalAxes`),
        }),
      )
    },
  })
  const nodeLocalAxes = localAxisToggle('node', VIEW_TAB, NODE_GROUP, 'ribbon.tab.nodes', 42)
  const frameLocalAxes = localAxisToggle('frame', VIEW_TAB, FRAME_GROUP, 'ribbon.tab.frames', 53)
  // 65：面显示占 60–64（P14 半透把隐藏推到 64），局部轴排在显示组末尾。
  const surfaceLocalAxes = localAxisToggle(
    'surface',
    VIEW_TAB,
    SURFACE_GROUP,
    'ribbon.tab.surfaces',
    65,
  )
  const solidLocalAxes = localAxisToggle('solid', VIEW_TAB, SOLID_GROUP, 'ribbon.tab.solids', 72)

  /**
   * P313：「着色」组（按材料 / 按截面 / 按类型 / 按组），互斥勾选。
   *
   * 复用 store 已有的 `colorMode`（P153 的设置下拉也是它）：这里是同一个
   * 状态的第二个入口，不是第二套口径。「按组」需要最新文档颜色，切过去时
   * 重拉一次文档，避免"刚改的组色要刷新页面才生效"。
   */
  const colorMode = (mode, labelKey, order, icon) => ({
    id: `struct.view.color.${mode}`,
    title: () => t(labelKey),
    checked: () => store.colorMode === mode,
    tab: VIEW_TAB,
    group: 'color',
    groupLabel: () => t('struct.group.color'),
    order,
    size: 'small',
    icon,
    run() {
      store.setColorMode?.(mode)
      if (mode === 'group') void store.refreshDocument?.()
      return say(t('struct.view.colorMode.toast', { mode: t(labelKey) }))
    },
  })
  const colorMaterial = colorMode('material', 'struct.view.colorMode.material', 20, ICONS.colorMaterial)
  const colorSection = colorMode('section', 'struct.view.colorMode.section', 21, ICONS.colorSection)
  const colorType = colorMode('type', 'struct.view.colorMode.type', 22, ICONS.colorType)
  const colorGroup = colorMode('group', 'struct.view.colorMode.group', 23, ICONS.colorByGroup)

  return [
    labels,
    grid,
    axes,
    // 「显示」分组最后三条：隐藏选中、显示上次隐藏、显示全部（瞬态视图状态）。
    hideSelected,
    showSelected,
    showAll,
    // P313：「着色」组（按材料 / 按截面 / 按类型 / 按组）。
    colorMaterial,
    colorSection,
    colorType,
    colorGroup,
    // 节点 → 框架与索 → 面 → 体块四个对象视图组（组序由 order 决定）。
    pointsShow,
    pointsHide,
    nodeLocalAxes,
    supports,
    frameWire,
    frameSolid,
    frameHidden,
    frameLocalAxes,
    perspective,
    elevation,
    plan,
    zoomFit,
    // 投影（透视 ⇄ 轴测）：与相机预设同一组，紧跟「缩放到全部」。
    projection,
    // 当前三维视口截图（PNG）。
    screenshot,
    resetView,
    workplaneXy,
    workplaneYz,
    workplaneZx,
    // 面显示（P339/P14，组 `surfaces`，order 60–64）：互斥勾选，独立于框架
    // 显示模式；顺序 = 线框 → 半透 → 填充 → 实体 → 隐藏。
    surfaceWire,
    surfaceTranslucent,
    surfaceFilled,
    surfaceSolid,
    surfaceHidden,
    // P361：面局部轴显示（组 `surfaces`，order 65）。
    surfaceLocalAxes,
    // 体块显示（P315，组 `solids`，order 70–71）：显示 / 隐藏体块与其结果。
    solidShow,
    solidHidden,
    // P361：体块局部轴显示（组 `solids`，order 72）。
    solidLocalAxes,
  ]
}

/* ─────────────────────────── 「结果」页命令 ─────────────────────────── */

/** 结果命令都挂在 `result` 选项卡。 */
export const RESULT_TAB = 'result'

/**
 * 「结果」页的分组名（用户裁决：按**物理量**拆成三组，不再全塞「显示」）。
 *
 * 组顺序由 bio-ui 的 `orderedGroups` 决定：**组内最小 order** 即组序。所以
 * 下面的 order 段位就是可见顺序（变形与模态 10s → 框架内力 20s → 框架应力
 * 31s → 面应力 35 → 输出 40s；跨包的「工况」保持 90 排最后）。
 *
 * 「面应力」不能排在「框架应力」之前：用户 2026-12 明确要求
 * 「应力分组名称改为面应力，放在框架应力分组之后」。组序由组内最小 order
 * 决定，所以面应力取 35（框架应力 31–34 之后），而不是靠注册顺序碰运气。
 */
export const RESULT_GROUP_DEFORMATION = 'deformation'
export const RESULT_GROUP_FORCE = 'internal-force'
export const RESULT_GROUP_STRESS = 'stress'
export const RESULT_GROUP_FRAME_STRESS = 'frame-stress'
export const RESULT_GROUP_OUTPUT = 'output'

/**
 * 内力视图的按钮标题 key。
 *
 * 标题只翻 Ribbon 按钮；视图表 `RESULT_FORCE_VIEWS.label` 仍给视口图例/
 * 设置下拉用（那一轮再统一接线）。单位符号（M_y/V_z/N/T）在两种语言里相同。
 */
const FORCE_VIEW_KEYS = Object.freeze({
  momentV: 'struct.result.momentV',
  momentW: 'struct.result.momentW',
  shearV: 'struct.result.shearV',
  shearW: 'struct.result.shearW',
  axial: 'struct.result.axial',
  torsion: 'struct.result.torsion',
})

/** 内力视图命令的公共壳子：标题 key 取自视图表 → catalog 的映射。 */
function forceViewCommand(id, view, order, icon) {
  const spec = RESULT_FORCE_VIEWS[view]
  return {
    id,
    view,
    get label() { return t(FORCE_VIEW_KEYS[view]) },
    titleKey: FORCE_VIEW_KEYS[view],
    group: RESULT_GROUP_FORCE,
    // 分组标题是函数：切语言后 refresh() 现算，不冻结在注册那一刻。
    groupLabel: () => t('struct.group.internal-force'),
    order,
    icon,
  }
}

/**
 * 结果视图命令清单（用户裁决：方案 C，按分量拆成独立视图）。
 *
 * `store.setResultView(view)` 是**纯视图状态**：无结果时也允许切——视口会显示
 * "暂无结果"，而模型/荷载仍然可看。禁用按钮反而会让用户以为"结果视图坏了"。
 *
 * 分组（用户 2026-11-24 裁决）：
 *
 * | 分组 | 命令 | order |
 * |---|---|---|
 * | 变形与模态 | **变形按钮**（`struct.result.deformation`）+ 统一阶次 / 步下拉（`mode-commands.js`）+ **放大** / **着色** + 原始构形 | 10–15 |
 * | 框架内力 | 弯矩 M_v / M_w、剪力 V_v / V_w、轴力 N、扭矩 T | 20–25 |
 * | 框架应力 | 轴向应力 / v 向剪应力 / w 向剪应力 / 冯米斯应力 | 31–34 |
 * | 面应力 | 面应力（壳 / 膜面内应力） | 35 |
 * | 输出 | 结果表 / 报告… | 40–41 |
 * | 工况 | 工况 / 组合下拉（workbench） | 90 |
 *
 * 「变形」按钮不在本清单里：用户 2026-12-05 二次裁决要它代表整个**变形族**
 * （勾选态覆盖 `deformation` 与 `mode`），与“一个视图 = 一个按钮”的通用循环
 * 不同，因此在 `createResultCommands` 里单独定义；本清单只留其余 11 条
 * 「一个视图 = 一个按钮」的命令。
 *
 * **不提供「原始」按钮（P313 用户裁决）**：它与视图页的「还原视图」语义
 * 重复，且切回原始模型还能用「还原视图」/ 设置里的结果视图下拉完成。
 * `none` 仍是合法视图状态（`store.resultView = 'none'`、还原视图会写它），
 * 只是功能区不再有独立按钮。
 *
 * id 与旧骨架占位无关（旧 `struct.result.moment` / `.shear` 已被本组取代）。
 */
export const RESULT_VIEW_COMMANDS = [
  forceViewCommand('struct.result.moment-mv', 'momentV', 20, ICONS.bending),
  forceViewCommand('struct.result.moment-mw', 'momentW', 21, ICONS.bending),
  forceViewCommand('struct.result.shear-v', 'shearV', 22, ICONS.shearDiagram),
  forceViewCommand('struct.result.shear-w', 'shearW', 23, ICONS.shearDiagram),
  forceViewCommand('struct.result.axial', 'axial', 24, ICONS.axial),
  forceViewCommand('struct.result.torsion', 'torsion', 25, ICONS.torsion),
  {
    id: 'struct.result.stress',
    view: 'stress',
    get label() { return t('struct.result.stress') },
    titleKey: 'struct.result.stress',
    group: RESULT_GROUP_STRESS,
    groupLabel: () => t('struct.group.stress'),
    // 35：排在「框架应力」（31–34）之后，见上方组序注释。
    order: 35,
    icon: ICONS.stress,
  },
  {
    id: 'struct.result.frame-stress.axial',
    view: 'frameStress',
    component: 'axial',
    get label() { return t('struct.frameStress.component.axial') },
    titleKey: 'struct.frameStress.component.axial',
    group: RESULT_GROUP_FRAME_STRESS,
    groupLabel: () => t('struct.group.frameStress'),
    order: 31,
    icon: ICONS.axial,
  },
  {
    id: 'struct.result.frame-stress.shear-v',
    view: 'frameStress',
    component: 'shearV',
    get label() { return t('struct.frameStress.component.shearV') },
    titleKey: 'struct.frameStress.component.shearV',
    group: RESULT_GROUP_FRAME_STRESS,
    groupLabel: () => t('struct.group.frameStress'),
    order: 32,
    icon: ICONS.shearDiagram,
  },
  {
    id: 'struct.result.frame-stress.shear-w',
    view: 'frameStress',
    component: 'shearW',
    get label() { return t('struct.frameStress.component.shearW') },
    titleKey: 'struct.frameStress.component.shearW',
    group: RESULT_GROUP_FRAME_STRESS,
    groupLabel: () => t('struct.group.frameStress'),
    order: 33,
    icon: ICONS.shearDiagram,
  },
  {
    id: 'struct.result.frame-stress.von-mises',
    view: 'frameStress',
    component: 'vonMises',
    get label() { return t('struct.frameStress.component.vonMises') },
    titleKey: 'struct.frameStress.component.vonMises',
    group: RESULT_GROUP_FRAME_STRESS,
    groupLabel: () => t('struct.group.frameStress'),
    order: 34,
    // von Mises 是综合应力：用「应力」的图标，与单一分量区分。
    icon: ICONS.stress,
  },
]

/**
 * 「结果」页里跨包的那个标签 id 与事件名。
 *
 * 表在 `bio-plugin-struct-workbench`（底栏面板），命令在本包；两个客户端
 * 插件互不依赖，用窗口事件是仓库既有的跨包通道。契约与 workbench 的
 * `tables.js` 逐字一致：命令侧派发 `{ tab }`，对方**真的切了**才把
 * `detail.handled` 置 true。
 */
export const SHOW_TABLE_TAB_EVENT = 'bio:struct-show-table-tab'
export const RESULT_TABLE_TAB = 'results'

/**
 * 「切到某个结果视图」的跨包事件名。
 *
 * 工作台在求解成功后派发 `{ view }`，本包监听后切画布（见 `result-view.js`）。
 * P159 起**不再**用它把底栏结果表切到某个分量：底栏结果表只有概览，结果视图
 * 与表格之间没有联动。
 */
export const RESULT_VIEW_EVENT = 'bio:struct-result-view'

/**
 * 请求把底栏切到某个标签。
 *
 * @param {string} tab
 * @param {EventTarget|undefined|null} target 缺省 `globalThis`（浏览器里是 window）
 * @returns {boolean} 是否真的切了；没有监听器 / 没挂载时为 false
 */
export function requestTableTab(tab, target = globalThis) {
  if (target === null || target === undefined || typeof target.dispatchEvent !== 'function') {
    return false
  }
  if (typeof CustomEvent !== 'function') return false
  const detail = { tab, handled: false }
  try {
    target.dispatchEvent(new CustomEvent(SHOW_TABLE_TAB_EVENT, { detail }))
  } catch {
    return false
  }
  return detail.handled === true
}

/**
 * 生成「结果」页命令（变形族按钮 + 11 条视图按钮 + 放大/着色 2 个下拉 +
 * 原始构形 + 结果表 + 报告占位）。统一「阶次 / 步」下拉在 `mode-commands.js`。
 *
 * @param {{
 *   store: object,
 *   report?: (message: string) => void,
 *   target?: EventTarget,
 *   api?: { openDialog?: (options: object) => object,
 *           shell?: { ribbon?: { refresh?: () => void } } },
 * }} options `api` 只用于两件事：用户指定倍数的非模态对话框
 *   （`api.openDialog`）与 `select()` 后刷新下拉文字（功能区是可选平台能力）。
 * @returns {object[]} `bio-ui` 的 `RibbonCommand` 数组
 */
export function createResultCommands({
  store,
  report = () => {},
  target = globalThis,
  api,
} = {}) {
  if (store === null || typeof store !== 'object') {
    throw new Error('createResultCommands 需要结构数据层 store（读/写 resultView）')
  }

  const say = (message, tone = 'info') => {
    report(message, tone)
    return message
  }

  /** 功能区是可选平台能力：没有它只是下拉文字不更新，不影响 store。 */
  const refreshRibbon = () => {
    try {
      api?.shell?.ribbon?.refresh?.()
    } catch (error) {
      console.warn('[bio-plugin-struct] 刷新功能区失败', error)
    }
  }

  /** 放大模式：坏值/旧 store 替身按自适应处理（默认值）。 */
  const scaleModeOf = () => (store.deformationScaleMode === 'custom' ? 'custom' : 'auto')
  /** 用户指定倍数：坏值回落 1（真实位移）。 */
  const customScaleOf = () => {
    const value = Number(store.scale)
    return Number.isFinite(value) && value > 0 ? value : 1
  }
  /**
   * 实际生效倍数。优先问 store 的 `effectiveDeformationScale()`（唯一口径）；
   * 旧替身/单测没有该方法时按模式回落到 scale 或 1，绝不让标题抛异常。
   */
  const effectiveScaleOf = () => {
    if (typeof store.effectiveDeformationScale === 'function') {
      try {
        const value = Number(store.effectiveDeformationScale())
        if (Number.isFinite(value) && value > 0) return value
      } catch {
        // 落到下面的保守值：标题宁可显示 ×1，也不能让功能区注册失败。
      }
    }
    return scaleModeOf() === 'custom' ? customScaleOf() : 1
  }

  /** 放大只作用于位移变形；着色变形与振型共用。 */
  const isDeformationView = () => store.resultView === 'deformation'
  /** 当前变形视图里画的是模态/屈曲：幅值已经归一化，放大不适用。 */
  const isModeSource = () => {
    if (typeof store.activeModeKind === 'function') return store.activeModeKind() !== null
    const caseType = typeof store.caseTypeOf === 'function' ? store.caseTypeOf() : null
    return caseType === 'modal' || caseType === 'buckling'
  }
  const isContourView = () => store.resultView === 'deformation'
  /** 变形族 = 唯一变形视图（模态/屈曲也在其中，不再是独立 mode 视图）。 */
  const isDeformationFamily = () => store.resultView === 'deformation'
  /**
   * 当前工况是否为独立反应谱（ADR-0075）。
   *
   * 反应谱只有正幅值：没有可缩放的协调变形，也没有可着色的位移场。把
   * 「放大 / 着色」留在可用状态会让人以为改了倍数或分量真能改变结果；这里
   * 显式禁用并由 `disabledReason` 说明，切回静力 / 包络后恢复可用。
   */
  const isResponseSpectrumSource = () =>
    typeof store.activeResponseSpectrum === 'function'
      ? store.activeResponseSpectrum() !== null
      : false
  const responseSpectrumNoDeformationReason = () => {
    const reason =
      typeof store.resultUnavailableReason === 'function'
        ? store.resultUnavailableReason('deformation')
        : null
    return typeof reason === 'string' && reason !== ''
      ? reason
      : t('struct.result.reason.response-spectrum-no-deformation')
  }

  const viewCommands = RESULT_VIEW_COMMANDS.map(
    ({ id, view, component, titleKey, group, groupLabel, order, icon }) => ({
      id,
      // 小按钮（图标 + 文字横排，宽度自适应）：标题保持纯名称，不再拼 `✓ `
      // 前缀——`✓` 由 bio-ui 的恒定 1em 勾选槽表达，切视图时按钮宽度不变。
      size: 'small',
      // 函数标题：`refresh()` 会在语言变化后重新求值。
      title: () => t(titleKey),
      // 勾选态现读 store（当前视图 + 当前分量 = 勾选），不缓存注册时的快照。
      // 框架应力的四个按钮共用 view，必须再比 component，否则四个会一起亮。
      checked: () =>
        store.resultView === view &&
        (component === undefined || store.frameStressComponent === component),
      tab: RESULT_TAB,
      group,
      groupLabel,
      order,
      icon,
      run() {
        // ADR-0075：反应谱与含 RSA 的组合包络不提供应力 / 冯米斯应力：
        // 不切换到应力视图，直接说明原因（不画一份假云图）。
        if (view === 'stress' || view === 'frameStress') {
          const spectrum =
            typeof store.activeResponseSpectrum === 'function'
              ? store.activeResponseSpectrum()
              : null
          const envelope =
            typeof store.activeEnvelope === 'function' ? store.activeEnvelope() : null
          if (spectrum !== null || envelope !== null) {
            const reason =
              typeof store.resultUnavailableReason === 'function'
                ? store.resultUnavailableReason(view)
                : null
            return say(
              typeof reason === 'string' && reason !== ''
                ? reason
                : t('struct.result.stress-unavailable'),
              'warn',
            )
          }
        }
        // 无结果也允许切：视口显示"暂无结果"，模型与荷载仍可查看。
        //
        // 先问"这个视图有没有可用结果"：没有时 store 会沿注入的通道弹
        // 「暂无结果：请先在「分析」页点求解」，这里**不再**说一句"结果视图：X"
        // ——两个提示共用画布顶部同一个 toast，后一句会把指路提示盖掉。
        const available =
          typeof store.hasAvailableResult === 'function' ? store.hasAvailableResult(view) : true
        // 框架应力按分量拆按钮：先写分量再切视图，首次取数与首帧着色都用对分量。
        if (component !== undefined) store.setFrameStressComponent?.(component)
        store.setResultView(view)
        // P159：底栏结果表只有概览，结果视图不再联动表格分量。
        return available ? say(t('struct.auto.9b64b6121f', { p0: t(titleKey) })) : ''
      },
    }),
  )

  /**
   * 「变形」按钮（order 10）：用户 2026-12-05 二次裁决，取消「变形 / 振型」
   * 下拉，回到一个普通小按钮。
   *
   * 为什么勾选态覆盖 `deformation` 与 `mode`：用户裁决「振型也是一种变形，
   * 不需要切换，合二为一就可以了」。所以这个按钮表达的是**变形族**（当前看的
   * 是变形或振型），点它总是回到变形视图（保留当前步 / 终态）；阶次与步由
   * 紧邻的统一下拉（`struct.result.mode-order`）选择，不再有“先切视图、再选
   * 阶次”的两步。
   *
   * 为什么恒可用（不声明 `enabled`）：与其它结果视图按钮同一取舍——`enabled:
   * false` 在 bio-ui 里是“禁用”（灰掉 + tooltip 变“当前不可用”），无结果时
   * 禁用会被误读成“功能坏了”；切过去视口自己会写“暂无结果”。
   */
  const deformation = {
    id: 'struct.result.deformation',
    title: () => t('struct.result.deformation'),
    checked: () => isDeformationFamily(),
    tab: RESULT_TAB,
    group: RESULT_GROUP_DEFORMATION,
    groupLabel: () => t('struct.group.deformation'),
    order: 10,
    size: 'small',
    icon: ICONS.deformation,
    run() {
      // 无结果也允许切：视口显示“暂无结果”，模型与荷载仍可查看。
      //
      // 先问“变形视图有没有可用结果”：没有时 store 会弹「暂无结果：请先在
      // 「分析」页点求解」，这里**不再**追加一句“结果视图：变形”把它盖掉
      // （与其它结果视图命令同一口径）。
      // ADR-0075：独立反应谱只有正幅值，不显示缩放变形；不切视图并说明原因。
      if (typeof store.activeResponseSpectrum === 'function' && store.activeResponseSpectrum() !== null) {
        const reason =
          typeof store.resultUnavailableReason === 'function'
            ? store.resultUnavailableReason('deformation')
            : null
        return say(
          typeof reason === 'string' && reason !== ''
            ? reason
            : t('struct.result.reason.response-spectrum-no-deformation'),
          'warn',
        )
      }
      const available =
        typeof store.hasAvailableResult === 'function'
          ? store.hasAvailableResult('deformation')
          : true
      store.setResultView('deformation')
      return available ? say(t('struct.auto.9b64b6121f', { p0: t('struct.result.deformation') })) : ''
    },
  }

  /**
   * 「放大」下拉（order 13，紧跟阶次 12）。
   *
   * 只有两种模式（用户裁决）：自适应 / 用户指定。`scale` 是**用户指定**的
   * 倍数，输入 1 即真实位移；自适应倍数由 `store.effectiveDeformationScale()`
   * 统一算，标题里显示出来供用户核对。
   *
   * 为什么禁用而不是隐藏：切到振型/内力时用户仍应看到"放大在这里、只是当前
   * 不适用"，tooltip 写明原因；隐藏会让用户以为功能被删了。
   */
  const scaleMode = {
    id: 'struct.result.scale-mode',
    kind: 'dropdown',
    title: () =>
      scaleModeOf() === 'custom'
        ? t('struct.result.scaleMode.title.custom', {
            scale: formatDeformationScale(customScaleOf()),
          })
        : t('struct.result.scaleMode.title.auto', {
            scale: formatDeformationScale(effectiveScaleOf()),
          }),
    tab: RESULT_TAB,
    group: RESULT_GROUP_DEFORMATION,
    groupLabel: () => t('struct.group.deformation'),
    order: 13,
    size: 'small',
    options: () => [
      { value: 'auto', label: t('struct.result.scaleMode.auto') },
      {
        value: 'custom',
        label: t('struct.result.scaleMode.custom', {
          scale: formatDeformationScale(customScaleOf()),
        }),
      },
    ],
    selected: () => scaleModeOf(),
    select(value) {
      if (value === 'auto') {
        store.setDeformationScaleMode?.('auto')
        refreshRibbon()
        return say(t('struct.result.scaleMode.autoToast'))
      }
      if (value !== 'custom') return
      // 非模态：用户能一边改倍数一边看画布。确定才写 store；取消/关窗不改。
      const handle = openDeformationScaleDialog({
        api,
        value: customScaleOf(),
        onConfirm: (scale) => {
          store.setScale?.(scale)
          store.setDeformationScaleMode?.('custom')
          refreshRibbon()
          say(t('struct.result.scaleMode.applied', { scale: formatDeformationScale(scale) }))
        },
      })
      if (handle === null) return say(t('struct.result.scaleMode.no-dialog'), 'warn')
    },
    // 振型按最大幅值归一化、反应谱只有正幅值：两者都没有可缩放的协调变形。
    enabled: () => isDeformationView() && !isModeSource() && !isResponseSpectrumSource(),
    disabledReason: () => {
      if (isDeformationView() && !isModeSource() && !isResponseSpectrumSource()) return null
      if (isResponseSpectrumSource()) return responseSpectrumNoDeformationReason()
      return t('struct.result.scaleMode.disabled')
    },
  }

  /**
   * 「着色」下拉（order 14）：变形与振型**共用同一套**模式。
   *
   * 只有四个选项：位移矢量长度 / 全局 Ux / 全局 Uy / 全局 Uz。**结点局部
   * X/Y/Z 三个分量暂不出现**——结果侧还没有按 `joint.csys` 分解的分量
   * （ADR-0057 只定义了模型输入的局部系），做出来只能是伪选项；不在本轮
   * 伪造禁用项。
   */
  const contour = {
    id: 'struct.result.contour',
    kind: 'dropdown',
    title: () => {
      const mode = isContourMode(store.deformationContour) ? store.deformationContour : 'magnitude'
      const info = CONTOUR_MODES.find((item) => item.id === mode) ?? CONTOUR_MODES[0]
      return t('struct.result.contour.title', { label: t(info.menuKey) })
    },
    tab: RESULT_TAB,
    group: RESULT_GROUP_DEFORMATION,
    groupLabel: () => t('struct.group.deformation'),
    order: 14,
    size: 'small',
    options: () =>
      CONTOUR_MODES.map((item) => ({ value: item.id, label: t(item.menuKey) })),
    selected: () =>
      isContourMode(store.deformationContour) ? store.deformationContour : 'magnitude',
    select(value) {
      if (!isContourMode(value)) return
      store.setDeformationContour?.(value)
      refreshRibbon()
      const info = CONTOUR_MODES.find((item) => item.id === value) ?? CONTOUR_MODES[0]
      return say(t('struct.result.contour.toast', { label: t(info.menuKey) }))
    },
    enabled: () => isContourView() && !isResponseSpectrumSource(),
    disabledReason: () => {
      if (isContourView() && !isResponseSpectrumSource()) return null
      if (isResponseSpectrumSource()) return responseSpectrumNoDeformationReason()
      return t('struct.result.contour.disabled')
    },
  }

  /**
   * 「原始构形」开关（order 15）：变形 / 振型视图里是否叠加未变形的构架。
   *
   * 默认**关**（用户 2026-11-27 裁决）：变形视图只显示变形后的形状；要看原
   * 构架时点这一条。勾选态读 `store.showUndeformed`，切换由 store 统一落地
   * （设置页的同一开关也走 `setShowUndeformed`，两处不会分叉）。
   *
   * 为什么是勾选命令而不是"新建一个视图"：它不改变结果数据，只改变是否画
   * 原构形；做成视图会让"变形 + 原构形"与"只看变形"变成两份互斥状态，
   * 切来切去时结果图层还要重建。勾选只触发视口的 `updateVisibility()`。
   */
  const undeformed = {
    id: 'struct.result.undeformed',
    title: () => t('struct.result.undeformed'),
    checked: () => store.showUndeformed === true,
    tab: RESULT_TAB,
    group: RESULT_GROUP_DEFORMATION,
    groupLabel: () => t('struct.group.deformation'),
    order: 15,
    size: 'small',
    icon: ICONS.grid,
    run() {
      const next = store.showUndeformed !== true
      store.setShowUndeformed?.(next)
      refreshRibbon()
      return say(
        t(next ? 'struct.result.undeformed.shown' : 'struct.result.undeformed.hidden'),
      )
    },
  }

  const table = {
    id: 'struct.result.table',
    title: () => t('struct.result.table'),
    size: 'small',
    tab: RESULT_TAB,
    group: RESULT_GROUP_OUTPUT,
    groupLabel: () => t('struct.group.output'),
    order: 40,
    icon: ICONS.table,
    run() {
      const switched = requestTableTab(RESULT_TABLE_TAB, target)
      return say(
        switched
          ? t('struct.auto.05eb722969')
          : t('struct.auto.62231849f0'),
      )
    },
  }

  /**
   * 「报告…」：**本轮不实现**，但保留为显式占位而不是悄悄消失。
   *
   * 没有 `run` 的命令在功能区里是占位（禁用 + `planned` 进 tooltip）。
   */
  const reportCommand = {
    id: 'struct.result.report',
    title: () => t('struct.result.report'),
    size: 'small',
    tab: RESULT_TAB,
    group: RESULT_GROUP_OUTPUT,
    groupLabel: () => t('struct.group.output'),
    order: 41,
    icon: ICONS.report,
    planned: t('struct.auto.eba64ea02b'),
  }

  /**
   * P333 用户裁决：**不再**由跨包 provider 注册表动态生成「结果云图」组。
   *
   * 云图入口只放在钢结构 / 混凝土各自的 Ribbon（`steel.cloud` /
   * `concrete.cloud`）：结果页是"物理量视图"的统一入口，不该随装了哪些
   * 专业插件长出不同的按钮，也不该出现两个入口做同一件事。
   *
   * 基础视口的通用结果云图能力（P326 provider 注册表 / P331 三维着色）完全
   * 保留，只是不再有 Ribbon 按钮；专业插件按钮仍通过 `api.structResultView`
   * 切到 `resultView = 'resultColor'`。
   */
  return [
    ...viewCommands,
    // 「变形」按钮（order 10）在视图按钮之后注册；功能区按 order 排序，
    // 注册顺序不影响显示位置。
    deformation,
    scaleMode,
    contour,
    undeformed,
    table,
    reportCommand,
  ]
}

/**
 * 把命令注册进功能区，只在**标题真的变了**时重注册。
 *
 * 为什么需要单独一个注册器：
 *
 *  - `registerRibbonCommand()` 会重建整条功能区（实测 60–90 ms），标题会随
 *    显示模式/工作平面变化的命令必须换标题，但没变的命令不该跟着重建；
 *  - 勾选态 / 可用性**不是标题**：命令声明 `checked()` / `enabled()` 后，
 *    这两者变化只调用 `api.shell.ribbon.refresh()`，由功能区就地更新
 *    恒定 1em 的勾选槽与 `aria-disabled`/tooltip——既不重注册按钮，也不会
 *    改变按钮宽度/位置；
 *  - 同 id 的骨架占位会抛错。本分支不能改 `examples/**`，所以这里 try/catch：
 *    注册失败的命令记进 `blocked`，**每个 id 只告警一次**，避免每次 store 变化
 *    都刷一条同样的错误；合并主分支删掉占位后自然恢复。
 *
 * 通用版本（`createRibbonCommandRegistrar`）也供「结果」页 /「建模」页使用：
 * 三处共用"标题变了才重注册 + 勾选/可用性变化只 refresh + 同 id 占位只告警一次"。
 *
 * @param {{
 *   api: {registerRibbonCommand: (command: object) => () => void},
 *   commands: () => object[],
 *   label?: string,
 *   warn?: (message: string) => void,
 * }} options
 * @returns {{sync: () => void, dispose: () => void}}
 */
export function createRibbonCommandRegistrar({
  api,
  commands,
  label = t('struct.auto.325446a521'),
  warn = (message) => console.warn(message),
} = {}) {
  if (api === null || typeof api !== 'object' || typeof api.registerRibbonCommand !== 'function') {
    throw new Error('功能区命令注册器需要带 registerRibbonCommand 的宿主 api')
  }
  if (typeof commands !== 'function') {
    throw new Error('功能区命令注册器需要 commands()：它返回本次要注册的命令数组')
  }

  /** id → 注销函数（只在注册成功时存在）。 */
  const disposers = new Map()
  /** id → 注册时的**标题文本**；标题没变就不用重注册。 */
  const titles = new Map()
  /** id → 最近一次看到的勾选态签名（'none' / '1' / '0'）。 */
  const checkedStates = new Map()
  /** id → 最近一次看到的可用性签名（'none' / '1' / '0'）。 */
  const enabledStates = new Map()
  /**
   * id → 最近一次看到的下拉候选项签名。
   *
   * 下拉按钮的文字是**当前选中值**，只比较标题会漏掉一种最常见的失效：
   * 文档里新增/改名/删除工况后，当前值可能没变（例如当前仍是「恒载」），
   * `options()` 却已经多/少了一项。P339 的 bug 就是 AI 改文档后功能区
   * 收到 `struct/document-changed` 并 `refresh()`，但注册器以为"标题没变"
   * 直接跳过，菜单停在旧文档的工况列表。
   *
   * 只对 `kind: 'dropdown'` 求值；求值抛错按空签名处理（不拖垮其它命令）。
   */
  const optionStates = new Map()
  /** 因同 id 占位而注册失败的 id；不再重试，避免无意义地反复抛错。 */
  const blocked = new Set()

  /** 取标题文本（函数标题要现算；抛错当作空串，交给 ribbon 自己兜底）。 */
  const titleOf = (command) => {
    const title = command.title
    if (typeof title === 'string') return title
    if (typeof title === 'function') {
      try {
        return String(title())
      } catch {
        return ''
      }
    }
    return ''
  }

  /**
   * 勾选态签名：`'none'` = 没声明 checked；`'1'` / `'0'` = 勾选 / 未勾选。
   *
   * 只用来判断"要不要 refresh"，**不参与重注册判断**。求值抛错按未勾选
   * （与 bio-ui 的降级一致），不让一个坏 checked 打断整个 sync。
   */
  const checkedKeyOf = (command) => {
    if (typeof command.checked !== 'function') return 'none'
    try {
      return command.checked() === true ? '1' : '0'
    } catch {
      return '0'
    }
  }

  /**
   * 可用性签名：`'none'` = 没声明 enabled；`'1'` / `'0'` = 可点 / 禁用。
   *
   * 和勾选态同一个用途：可用性变了**不重注册**，只 `ribbon.refresh()`——
   * 功能区的 `evaluate()` 会重新跑 `enabled()` / `disabledReason()`，就地改
   * `aria-disabled` 与 tooltip。不跟踪它的话，"没选中构件"时灰掉的
   * 「隐藏选中」在用户选中构件后仍然是灰的（`disabledReason` 也会停在旧文案）。
   *
   * 求值抛错按禁用（与 bio-ui `evaluate()` 的降级一致）。
   */
  const enabledKeyOf = (command) => {
    if (typeof command.enabled !== 'function') return 'none'
    try {
      return command.enabled() === false ? '0' : '1'
    } catch {
      return '0'
    }
  }

  /**
   * 下拉候选项签名：选中值 + 每个候选项的 value/label。
   *
   * 标题函数通常已经包含选中值，但候选集合变化不会改标题；把两者一起比较，
   * 菜单内容才能在 `sync()` 时被发现"该 refresh 了"。
   */
  const optionKeyOf = (command) => {
    if (command.kind !== 'dropdown') return 'none'
    try {
      const list = typeof command.options === 'function' ? command.options() : []
      const options = Array.isArray(list) ? list : []
      const selected = typeof command.selected === 'function' ? command.selected() : undefined
      return JSON.stringify({
        selected: selected === undefined ? null : selected,
        values: options.map((choice) => [
          choice?.value ?? null,
          choice?.label ?? null,
        ]),
      })
    } catch {
      return '[]'
    }
  }

  /** 勾选态变了但标题没变：让功能区就地改勾选槽，绝不重建按钮。 */
  const refreshRibbon = () => {
    try {
      api.shell?.ribbon?.refresh?.()
    } catch (error) {
      warn(
        `[bio-plugin-struct] 刷新功能区失败：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  const sync = () => {
    const list = commands()
    const failed = []
    /** 有没有命令的勾选态/可用性变了（汇总后只 refresh 一次，不按命令刷屏）。 */
    let stateChanged = false
    for (const command of list) {
      if (blocked.has(command.id)) continue
      const title = titleOf(command)
      const checked = checkedKeyOf(command)
      const enabled = enabledKeyOf(command)
      const options = optionKeyOf(command)

      // 标题没变：按钮不能重建。只有勾选态/可用性/下拉候选项变化时标记
      // refresh，让功能区就地换槽内文字（槽宽恒定）、重算 aria-disabled/tooltip，
      // 并重新求值 `options()` 更新菜单（P339：AI 改工况后立即反映）。
      if (disposers.has(command.id) && titles.get(command.id) === title) {
        const previousChecked = checkedStates.get(command.id)
        const previousEnabled = enabledStates.get(command.id)
        const previousOptions = optionStates.get(command.id)
        checkedStates.set(command.id, checked)
        enabledStates.set(command.id, enabled)
        optionStates.set(command.id, options)
        if (previousChecked !== undefined && previousChecked !== checked) stateChanged = true
        if (previousEnabled !== undefined && previousEnabled !== enabled) stateChanged = true
        if (previousOptions !== undefined && previousOptions !== options) stateChanged = true
        continue
      }

      // 标题变了：先注销旧命令，ribbon 里同名按钮会被新注册替换，文字才更新。
      disposers.get(command.id)?.()
      disposers.delete(command.id)

      try {
        disposers.set(command.id, api.registerRibbonCommand(command))
        titles.set(command.id, title)
        checkedStates.set(command.id, checked)
        enabledStates.set(command.id, enabled)
        optionStates.set(command.id, options)
      } catch (error) {
        blocked.add(command.id)
        titles.delete(command.id)
        checkedStates.delete(command.id)
        enabledStates.delete(command.id)
        optionStates.delete(command.id)
        failed.push({ id: command.id, error })
      }
    }

    if (stateChanged) refreshRibbon()

    if (failed.length > 0) {
      const first = failed[0]
      const reason = first.error instanceof Error ? first.error.message : String(first.error)
      warn(
        `[bio-plugin-struct] ${String(failed.length)} 条${label}命令未能注册（首个：${first.id}：${reason}）。` +
          t('struct.auto.fff074fdf7') +
          t('struct.auto.127d8d6862') +
          t('struct.auto.85ebd73085'),
      )
    }
  }

  const dispose = () => {
    for (const unregister of disposers.values()) unregister()
    disposers.clear()
    titles.clear()
    checkedStates.clear()
    enabledStates.clear()
    optionStates.clear()
    blocked.clear()
  }

  return { sync, dispose }
}

/**
 * 「视图」页的注册器（保持原调用形状，内部走通用注册器）。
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
  return createRibbonCommandRegistrar({
    api,
    commands: () => createViewCommands({ store, viewport, report }),
    label: t('struct.auto.7cf6df76c3'),
    warn,
  })
}
