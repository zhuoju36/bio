/**
 * 前端共享数据层。
 *
 * 面板之间不互相引用，只订阅这里的状态变化——
 * 与后端的组合式架构同构：**共享的是数据与事件，不是实现**。
 *
 * 所有数值都来自 `/api/solve`（位移/反力）与 `/api/struct/state`（文档：
 * 截面尺寸、荷载样式）。视口拿这两份数据画图，自己不做结构计算。
 *
 * ## 显示偏好
 *
 * `displayMode` / `showLoads` / `showLabels` / `showSupports` / `showGrid`
 * 是**本地界面偏好**：不进文档、不参与求解，只在 `localStorage` 里记住
 * （见 `persist.js`）。默认值按用户裁决：**点线**、不显示荷载与信息标签、
 * 不显示支座，保留网格与坐标轴。
 */
import { isContourMode } from './deformation-contour.js'
import { nodeOrderIndex } from './deformation.js'
import {
  DEFAULT_FRAME_STRESS_COMPONENT,
  isFrameStressComponent,
} from './frame-stress.js'
import { isDeformationScaleMode } from './deformation-scale.js'
import { combinedHiddenMemberIds } from './hidden-members.js'
// Phase 2：选择集合的规范化/合并与可见性判定唯一实现在 `bio-viewport`
// （`selection.ts` / `hidden-filter.ts`）。store 继续导出同名函数，
// 调用方（树/表/命令/反向事件）不受影响，但语义只有一份。
import {
  isProjectionMode,
  isSelectionHidden,
  mergeSelectionIds,
  normalizeSelectionIds,
  sameIdList,
} from '@building-in-one/bio-viewport'
import { installDerivedWarnings } from './link.js'
import { installLockMirror } from './lock-guard.js'
import { RESULT_VIEWS, isForceView, isLoadDirectionFilter } from './loads.js'
import { resolveLoadPatternSelection } from './load-patterns.js'
import {
  modeCount,
  modeSourceAvailability,
  normalizeBuckling,
  normalizeModal,
} from './mode.js'
import {
  stepAvailability as stepAvailabilityOf,
  timeHistoryFramesOf,
} from './result-step.js'
import {
  createDefaultDisplayPersistence,
  normalizeSnapGridSpacing,
  normalizeSnapKinds,
  normalizeSnapRadius,
} from './persist.js'
import { isColorMode } from './model-color.js'
import {
  getResultColorProvider,
  listResultColorProviders,
  resolveResultColorPayload,
} from './result-color.js'
import { isLocalAxisCategory } from './local-axes.js'
import { isSolidDisplayMode } from './solid-display.js'
import { SNAP_GEOMETRY_KINDS } from './snap-source.js'
import { isSurfaceDisplayMode } from './surface-display.js'
import { normalizeMemberIds, pruneHiddenMembers, sameMemberIds } from './visibility.js'
import { t } from './i18n.js'

const listeners = new Set()

/** 含有平铺位移/端力结果的四种 kind；组合不属于 cases。 */
const STATIC_LIKE_KINDS = new Set(['static', 'nonlinear', 'p-delta', 'arc-length'])

function isStaticLikeOutcome(outcome) {
  return isRecord(outcome) && typeof outcome.kind === 'string' && STATIC_LIKE_KINDS.has(outcome.kind)
}

/**
 * 反应谱工况结果（ADR-0075）：`cases[name] = { kind:'response-spectrum', responseSpectrum }`。
 *
 * 反应谱只有正幅值（位移 / 端力 / 反力），**没有**带符号变形，不能作为
 * `CaseResult` 使用。结果缺失或畸形时返回 `null`，调用方据此不给数字。
 */
function responseSpectrumOfOutcome(outcome) {
  if (!isRecord(outcome) || outcome.kind !== 'response-spectrum') return null
  return isRecord(outcome.responseSpectrum) ? outcome.responseSpectrum : null
}

/** 含 RSA 的 `linear-add` 组合包络（ADR-0075）；不是包络时 `null`。 */
function envelopeOfOutcome(outcome) {
  return isRecord(outcome) && outcome.kind === 'envelope' ? outcome : null
}

/** 持久化实例只建一次；`localStorage` 不可用时它读默认值、写返回 false。 */
const displayPersistence = createDefaultDisplayPersistence()
/** 模块加载时读一次：刷新页面后沿用上次的显示模式与图层开关。 */
const storedDisplay = displayPersistence.load()

/** 结果视图白名单：唯一来源是 `loads.js` 的 `RESULT_VIEWS`（Ribbon/设置同源）。 */
const VIEWS = new Set(RESULT_VIEWS)

/** 局部轴类别 → store 字段（写入只走 `setShowLocalAxes`，避免四个 setter 各写一份）。 */
const LOCAL_AXIS_FIELDS = Object.freeze({
  node: 'showNodeLocalAxes',
  frame: 'showFrameLocalAxes',
  surface: 'showSurfaceLocalAxes',
  solid: 'showSolidLocalAxes',
})

/**
 * 包围盒对角线缓存：几何**引用**变了才重算。
 *
 * 自适应倍数每帧都可能被功能区/图例问一次，遍历全部结点算包围盒在大模型上
 * 不便宜；几何只在加载/编辑时整份替换（仓库约定），所以按引用缓存足够。
 * 缓存只存最近一份几何——切工作区后旧几何无人引用，不会占内存。
 *
 * @type {{ geometry: unknown, diagonal: number }}
 */
let boundingDiagonalCache = { geometry: undefined, diagonal: 0 }

/**
 * 从 `store.geometry.nodes` 算包围盒对角线（米）。
 *
 * 坏坐标（缺 `coords`、`NaN`）**跳过**，不参与包围盒；全部坏/没有结点 → 0，
 * 由调用方回落到"×1"。几何节点是 `{ id, coords: [x,y,z] }`（与 `/api/state`
 * 同形，见视口的 `indexNodes`）。
 *
 * @param {unknown} geometry
 * @returns {number}
 */
function boundingDiagonal(geometry) {
  if (geometry === boundingDiagonalCache.geometry) return boundingDiagonalCache.diagonal
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  const nodes = geometry !== null && typeof geometry === 'object' ? geometry.nodes : undefined
  const list = Array.isArray(nodes) ? nodes : []
  for (const node of list) {
    const coords = node !== null && typeof node === 'object' ? node.coords : undefined
    if (!Array.isArray(coords) || coords.length < 3) continue
    const [x, y, z] = coords
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  const diagonal = Number.isFinite(minX)
    ? Math.hypot(maxX - minX, maxY - minY, maxZ - minZ)
    : 0
  boundingDiagonalCache = { geometry, diagonal }
  return diagonal
}

/**
 * 正整数 id 规范化（**实现在 `bio-viewport`**，这里只做转出）。
 *
 * 选择集合来自三条通道（点击 / 框选 / 外部脚本），任何一条都可能带 `NaN`、
 * 0、负 id 或重复项。**坏 id 一律丢弃**而不是留在集合里：集合会被直接
 * 拿去高亮与批量删除，留一个不存在的 id 只会让"删除 N 个"的计数对不上。
 */
export { normalizeSelectionIds, mergeSelectionIds }

/**
 * 同一工作区正在打开的去重表：`workspaceId → 那次加载的 promise`。
 *
 * 首屏并行加载时，宿主 open 的切换闸门与插件自己的首屏打开可能在同一拍落到
 * `openWorkspace`；共用一次 `/api/state` 比"两次几乎相同的读 + 后到的覆盖"
 * 更省也更好推理。完成后立即删除，不是缓存（见 `openWorkspace`）。
 *
 * @type {Map<string, Promise<void>>}
 */
const openInFlight = new Map()

/**
 * 框架应力请求的**在飞去重**表：`workspaceId|caseName → 那次请求的 promise`。
 *
 * 切换视图、切换分量、切换工况都会调 `ensureFrameStress()`；同一份
 * (工作区, 工况) 同时只允许一条请求。完成后立即删除——它不是在缓存结果，
 * 结果落在 `store.frameStress`。
 *
 * @type {Map<string, Promise<boolean>>}
 */
const frameStressInFlight = new Map()

/**
 * 框架应力请求的**代号**：每次清空（换工况 / 换结果 / 换工作区）自增。
 *
 * 只靠 `workspaceId|caseName` 去重会漏掉"同一工况换了一份新结果"：旧请求还在
 * 飞、新结果已经落地，新调用会拿到旧 promise，旧响应又因引用不一致被丢弃，
 * 于是永远没有数据。把代号编进 key，旧请求就与新上下文彻底分开。
 */
let frameStressGeneration = 0

function frameStressKey(workspaceId, caseName) {
  return `${String(workspaceId)}|${String(caseName)}|${frameStressGeneration}`
}

/**
 * 「切到需要结果的视图但没有可用结果」的提示出口。
 *
 * 默认空实现：Node 测试 / 没有视口的宿主里，切视图本身仍然生效，只是没有
 * toast。客户端插件在 `apply()` 里用画布顶部的短 toast 覆盖它（见
 * `installResultNotice`），不在这里 import 任何 DOM/three 依赖。
 *
 * @type {(message: string) => void}
 */
let resultNotice = () => {}

/**
 * 注入「暂无结果」提示（客户端插件接画布 toast；测试接 fake notify）。
 *
 * @param {unknown} fn `(message: string) => void`；非函数重置为空实现。
 * @returns {void}
 */
export function installResultNotice(fn) {
  resultNotice = typeof fn === 'function' ? fn : () => {}
}

/**
 * 这个视图是否需要**求解结果**才画得出东西。
 *
 * `none`（原始模型）不需要；其余都是结果视图。与 `loads.js` 的
 * `hasResultOverlay` 同一口径，但这里多一个 `mode`（模态数据来自另一条通道）。
 *
 * @param {string} view
 * @returns {boolean}
 */
export function resultViewNeedsSolution(view) {
  return view !== 'none'
}

/**
 * 清掉**附加显示**（「还原视图」的状态部分）：不动选择、不动结果数据、不 emit。
 *
 * 解锁删结果（`applyResultsCleared`）与求解收尾（`result-view.js` 先还原再进
 * 变形）都要走同一份口径，抽成一个函数是为了避免两处各写一遍、日后只改一处
 * 留下"解锁清荷载、求解不清"的半截行为。
 *
 * @param {object} target `store`
 * @returns {boolean} 是否真的改了状态
 */
function clearViewExtrasState(target) {
  const hadHidden =
    (target.hiddenMemberIds instanceof Set ? target.hiddenMemberIds.size : 0) > 0 ||
    (target.hiddenJointIds instanceof Set ? target.hiddenJointIds.size : 0) > 0 ||
    (target.hiddenAxisIds instanceof Set ? target.hiddenAxisIds.size : 0) > 0 ||
    (target.lastHiddenMemberIds instanceof Set ? target.lastHiddenMemberIds.size : 0) > 0 ||
    (target.lastHiddenJointIds instanceof Set ? target.lastHiddenJointIds.size : 0) > 0 ||
    (target.lastHiddenAxisIds instanceof Set ? target.lastHiddenAxisIds.size : 0) > 0
  const changed =
    target.resultView !== 'none' ||
    target.resultColorProviderId !== null ||
    target.showPointLoads === true ||
    target.showFrameLoads === true ||
    target.showSurfaceLoads === true ||
    target.showGravity === true ||
    target.showLabels === true ||
    target.showUndeformed === true ||
    target.deformationContour !== 'magnitude' ||
    target.frameStressComponent !== DEFAULT_FRAME_STRESS_COMPONENT ||
    target.modeOrder !== 1 ||
    target.resultStep !== 1 ||
    hadHidden
  target.resultView = 'none'
  target.resultColorProviderId = null
  target.showPointLoads = false
  target.showFrameLoads = false
  target.showSurfaceLoads = false
  target.showGravity = false
  target.showLabels = false
  target.showUndeformed = false
  target.deformationContour = 'magnitude'
  target.frameStressComponent = DEFAULT_FRAME_STRESS_COMPONENT
  target.modeOrder = 1
  target.resultStep = 1
  if (hadHidden) {
    target.hiddenMemberIds = new Set()
    target.hiddenJointIds = new Set()
    target.hiddenAxisIds = new Set()
    target.lastHiddenMemberIds = new Set()
    target.lastHiddenJointIds = new Set()
    target.lastHiddenAxisIds = new Set()
  }
  return changed
}

/**
 * 请求视口把相机 fit all（P360）。
 *
 * 为什么要经 store 传：解锁 / 求解收尾发生在**工作台 / 事件监听**里，
 * 拿不到视口实例；`resetViewExtras()` 只清状态不碰相机。递增一个版本号，
 * 视口在订阅回调里看到版本变化就补最后一步 `fitToView('all')`——与
 * 手动「还原视图」命令区分开（该命令按 2026-12-21 用户裁决保持相机不动）。
 *
 * @param {object} target `store`
 */
function requestViewCameraFit(target) {
  const current = Number.isInteger(target.viewResetRevision) ? target.viewResetRevision : 0
  target.viewResetRevision = current + 1
}


export const store = {
  workspaceId: null,
  workspace: null,
  geometry: null,
  /** 求解结果（ADR-0074：`cases` 是每工况判别联合，`combinations` 独立）。 */
  solution: null,
  selection: null,
  /** 选中对象的多态引用：`{ kind: 'member', id }`。 */
  selectionRef: null,
  /**
   * 多选集合（框选 / Shift / Ctrl 的结果）。
   *
   * 为什么保留 `selection`：右栏、模型树、表格的既有代码只看"主选中"。
   * 多选时主选中 = 最后点击（或框选结果里最后一个）的构件/结点，
   * `selectedMembers` / `selectedNodes` 才是完整集合。两者由 `selectMany`
   * 同一个入口维护，避免"高亮 3 个、属性面板说 1 个"。
   */
  selectedMembers: [],
  selectedNodes: [],
  /**
   * 单独选中的连接 id（`null` = 没有选中连接）。
   *
   * 连接不是构件/节点：它没有可高亮的三维几何（派生时才变成 `link` 单元），
   * 所以不塞进 `selectedMembers`。工作台的模型树/属性面板通过
   * `bio:struct-selection-changed` 的 `links` 字段知道"当前选的是哪条连接"。
   */
  selectedLink: null,
  /**
   * 选中的轴线 id（ADR-0070 M1）：单/多选，与构件 / 结点 / 连接**互斥**。
   *
   * 轴线不是构件：它不参与派生 / 求解 / 结果，所以不塞进 `selectedMembers`。
   * 选轴线时清空构件 / 结点 / 连接选择；选它们时清空这里（两个方向都由
   * `selectAxes` / `selectMany` / `selectLink` 的同一套入口维护）。
   */
  selectedAxisIds: [],
  /**
   * **视图隐藏**的轴线 id（瞬态视图状态：不进文档、不进 undo、不持久化）。
   *
   * 与文档字段 `axes[].visible` 分开：逐轴 visible 是文档状态（PATCH 写，
   * 占一条 undo），这里是「隐藏选中 / 显示上次隐藏 / 显示全部」三个视图命令的
   * 目标集合——与构件的 `hiddenMemberIds` 同一层、同一口径。两者取并集决定
   * 一条轴线画不画。
   */
  hiddenAxisIds: new Set(),
  /**
   * 最近一次「隐藏选中 / 隔离选中」实际隐藏的对象（构件含连接 / 节点 / 轴线）。
   *
   * P339 起隐藏对象会立刻移出选择，因此「显示选中」无法再从当前选择反推要
   * 显示谁。三个集合只服务 `Shift+H` / `struct.view.show-selected`：恢复最近
   * 一次隐藏或隔离的对象；再次隐藏/隔离会覆盖它，显示全部或恢复后清空。
   * 同样是瞬态视图状态，不进文档 / 撤销 / localStorage。
   */
  lastHiddenMemberIds: new Set(),
  lastHiddenJointIds: new Set(),
  lastHiddenAxisIds: new Set(),
  // 支座没有独立选择（ADR-0057）：支座是结点属性，选中支座 = 选中结点。
  /**
   * 结果页/求解用的当前工况（`/api/solve` 的 `cases` / 时程键）。
   *
   * **不是**荷载显示选择：荷载页读写 `loadDisplayPatternId`（需求 5 起按
   * 荷载样式显示），两个选择互不影响。
   */
  caseName: null,
  /**
   * 荷载显示选中的**荷载样式**（需求 5，替代旧的预览工况）。
   *
   * `number` = 某条样式；`'all'` = 全部样式；`null` = 还没收到工作台事件，
   * 显示时回落到文档第一条样式（用户要求「没有收到事件时默认第一个样式」）。
   * 与结果 `caseName` 完全独立：切荷载样式不会改变变形 / 内力图的当前工况。
   * **会话态、不持久化**：需求要求"没有收到工作台事件时默认第一个样式"，
   * 所以刷新后仍从第一条样式开始，等下拉 / 工作台事件再改写。不写文档。
   */
  loadDisplayPatternId: null,
  /**
   * 变形放大模式：`'auto'` 自适应（默认）/ `'custom'` 用户指定。
   *
   * 只有两种模式（用户裁决）：自适应由程序按包围盒与最大位移算；用户指定
   * 直接使用下面的 `scale`，其中 **1 = 真实位移**，不另设"1× 模式"。
   */
  deformationScaleMode: storedDisplay.deformationScaleMode,
  /**
   * **用户指定**的放大倍数（默认 1 = 真实位移）。
   *
   * 自适应模式下这个值只用于下拉选项文字（「用户指定：×N」的记忆值），
   * 不参与视口绘制——真正生效的倍数由 `effectiveDeformationScale()` 统一给。
   */
  scale: storedDisplay.scale,
  /**
   * 三维视图投影：`perspective` 透视（默认）/ `orthographic` 轴测
   * （正交 / 平行投影）。
   *
   * 与显示模式同一层：本地显示偏好，不进文档、不参与求解；视口负责把
   * 偏好落到相机（`viewportHost.setProjection` / legacy 双相机切换）。
   * 切换保持观察方向、`controls.target` 与屏幕取景，不改变选择。
   */
  projection: storedDisplay.projection,
  /**
   * 「显示原始构形」开关。默认**关**（用户 2026-11-27 裁决）：变形视图只画
   * 变形后的形状，要看原构架由「结果 · 原始构形」命令打开。振型视图同一开关。
   */
  showUndeformed: false,
  /**
   * 显示模式：`'wire'` 点线（默认）/ `'solid'` 实体 / `'hidden'` 隐藏。
   *
   * 默认 `wire` 是用户裁决：只画节点和构件的点线，不画实体截面形状。
   * `solid` 保留原来的实体盒 + 板棱柱画法；`hidden`（P313）连框架线段也
   * 不画，结点是否显示由 `showNodes` 独立决定。
   */
  displayMode: storedDisplay.displayMode,
  /**
   * 点显示开关（P313）：`true`（默认）画结点、`false` 隐藏结点。
   *
   * 与 `displayMode` 独立：框架隐藏时结点仍可单独显示，反之亦然。属于本地
   * 显示偏好，不进文档、不参与求解。
   */
  showNodes: storedDisplay.showNodes,
  /**
   * 局部坐标轴显示（P361）：节点 / 框架 / 面 / 体块四个**独立**开关。
   *
   * 与 `showNodes` / 显示模式同一层（本地显示偏好，不进文档、不参与求解）。
   * 默认全关；视口在对象中心画 u 红 / v 绿 / w 蓝三条短线，只画原始结构
   * （结果 / 变形视图不画，见 `viewport.js` 的 `rebuildLocalAxes`）。
   */
  showNodeLocalAxes: storedDisplay.showNodeLocalAxes,
  showFrameLocalAxes: storedDisplay.showFrameLocalAxes,
  showSurfaceLocalAxes: storedDisplay.showSurfaceLocalAxes,
  showSolidLocalAxes: storedDisplay.showSolidLocalAxes,
  /**
   * 面的独立显示模式（P157 / P14）：`'wire'` 线框（默认）/ `'translucent'`
   * 半透 / `'filled'` 填充 / `'solid'` 实体 / `'hidden'` 隐藏。
   *
   * 与上面的 `displayMode`（框架/节点的点线⇄实体）**互不影响**：用户要
   * "实体框架 + 面只画轮廓"或"点线框架 + 面填充"都是合法组合。默认 `wire`
   * 与 P157 之前的面外观一致。
   */
  surfaceDisplayMode: storedDisplay.surfaceDisplayMode,
  /**
   * 体块的独立显示开关（P315）：`show`（默认）/ `hidden`。
   *
   * 体块（`kind: 'solid'`）是三维实体，显示与否与框架线 / 面填充是三个问题。
   * 隐藏时**体块本身与它的结果（应力 / 云图）一起不画**；结点仍由
   * `showNodes` 独立控制。
   */
  solidDisplayMode: storedDisplay.solidDisplayMode ?? 'show',
  /**
   * 荷载显示（P304）：**点 / 框架 / 面三个独立开关**。
   *
   * 视图页的「显示荷载」总开关已按用户裁决移除；三个开关从荷载页
   * 「显示荷载」组各自读写。`showLoads` 保留为**只读聚合视图**
   * （任一分类开启 = true），旧命令 / 设置页的总开关仍能工作。
   */
  showPointLoads: storedDisplay.showPointLoads,
  showFrameLoads: storedDisplay.showFrameLoads,
  showSurfaceLoads: storedDisplay.showSurfaceLoads,
  /**
   * 荷载方向过滤（P304）：`all` / `gravity` / `global` / `local`。
   * 与三个分类开关一起进 localStorage。
   */
  loadDirectionFilter: storedDisplay.loadDirectionFilter,
  /**
   * 「显示荷载」的只读聚合视图：任一分类开启即为 true。
   *
   * 不存独立字段（否则总开关与三个分类开关会成为两个真相源）。
   */
  get showLoads() {
    return (
      this.showPointLoads === true ||
      this.showFrameLoads === true ||
      this.showSurfaceLoads === true
    )
  },
  /** 信息标签（集中力数值等 Sprite）开关；默认关（用户裁决）。 */
  showLabels: storedDisplay.showLabels,
  /** 支座符号开关；默认关（用户裁决），点线模式与实体模式共用这个开关。 */
  showSupports: storedDisplay.showSupports,
  /**
   * 框架端部释放标记开关（需求 8）：默认关。
   *
   * 工作台的「释放」按钮派发 `bio:struct-show-releases`（`detail.visible`），
   * 视口监听后写这里；本设置页的复选框也直接写它。与其他显示偏好同一层：
   * 只影响绘制，不进文档、不参与求解；进 `localStorage`，刷新后保持。
   */
  showReleases: storedDisplay.showReleases,
  /** 工作平面网格开关；默认开（属于交互反馈，不是模型信息）。 */
  showGrid: storedDisplay.showGrid,
  /**
   * 全局「显示轴线」开关（ADR-0070 M1；默认开）。
   *
   * 与网格 / 标签同一层：**本地显示偏好**，不进文档、不进 undo，进
   * `localStorage`，刷新后保持。逐轴显隐是文档字段 `axes[].visible`（PATCH），
   * 两者取与：全局关掉时所有轴线都不画，但文档字段不变。
   */
  showAxes: storedDisplay.showAxes,
  /**
   * 全局「显示参照」开关（DXF / DWG 只读显示层；默认开，本地显示偏好）。
   *
   * 逐条显隐在项目参照清单里（`references.json` 的 `visible`），这里只是
   * 本地总开关；两者取与。参照不参与拾取 / 派生 / 求解。
   */
  showReferences: storedDisplay.showReferences,
  /**
   * 对象捕捉（2026-12-05 用户需求）：总开关 / 网格吸附 / 半径 / 网格间距 /
   * 逐类型开关。与显示模式同属**本地界面偏好**：不进文档、不参与求解，
   * 由 `persist.js` 落到 `localStorage`，刷新后保持。
   *
   * `snapKinds` 只存结构候选源能生成的类型（端点 / 节点 / 中点）；交点由
   * 内核支持、结构源尚未生成（见 `snap-source.js` 的 TODO），因此不在这里
   * 提供一个"打开也永远没有候选"的开关。
   */
  snapEnabled: storedDisplay.snapEnabled,
  snapGrid: storedDisplay.snapGrid,
  snapRadius: storedDisplay.snapRadius,
  snapGridSpacing: storedDisplay.snapGridSpacing,
  snapKinds: storedDisplay.snapKinds,
  /**
   * 非结果视图的着色方式（P153）：`default` / `material` / `section` /
   * `type` / `group`。
   *
   * 默认 `default`（原默认色）；只在**原始模型**视图生效——结果视图的位移 /
   * 内力 / 应力色阶有自己的语义，叠模型色会让颜色含义不可分辨。
   */
  colorMode: storedDisplay.colorMode,
  /**
   * 兼容旧命令 / 旧测试的只读视图：按组着色 = 当前着色方式为 `group`。
   *
   * 不再存独立的布尔字段（否则 `setColorByGroup` 与 `setColorMode` 会成为
   * 两个真相源，切换后互相覆盖）。
   */
  get colorByGroup() {
    return this.colorMode === 'group'
  },
  /** 自重箭头（体积力）开关；默认关，避免画面一上来全是箭头。 */
  showGravity: storedDisplay.showGravity,
  /**
   * 结果视图：原始模型 / 变形 / 弯矩 My·Mz / 剪力 Vy·Vz / 轴力 / 扭矩 /
   * 应力云图 / 振型。
   *
   * 默认 `none`（原始模型）是用户裁决：打开工作区**不自动求解**，也就没有
   * 结果可画；先显示未变形的构架本身，要看结果由用户到「分析」页点「求解」。
   * 默认 `deformation` 会让首屏出现一条按空结果画的叠加层（或一个没有结果
   * 却被勾选的变形视图），与「尚未求解」的事实矛盾。
   */
  resultView: 'none',
  /**
   * 「相机 fit all」请求版本号（P360）：只增不减，**不进** `localStorage`。
   *
   * 解锁删结果、求解收尾都要"先还原视图"——状态由 `resetViewExtras()` 清，
   * 相机由视口补；但这两处调用发生在工作台/事件监听里，拿不到视口实例。
   * 版本号变化时视口在 `sync()` 里补 `fitToView('all')`；手动切视图 / 普通编辑
   * 不会改它，不会乱动相机。手动「还原视图」（F4）也不改它。
   */
  viewResetRevision: 0,
  /**
   * 通用结果云图（`resultView === 'resultColor'`）当前选中的 provider id。
   *
   * `null` = 没选（视口显示"未选择提供者"）；provider 由其它专业插件经
   * `result-color.js` 注册，基础包**不知道**它是什么（钢结构 D/C、混凝土
   * 利用率…）。切到 `resultColor` 而尚未选过时，`setResultView` 自动挑
   * 第一个已注册的 provider，避免用户点进一个空视图。
   */
  resultColorProviderId: null,
  /**
   * 框架应力云图的服务端 payload（`GET /api/struct/frame-stress` 的 200 响应）。
   *
   * `null` = 尚未读取 / 当前工况没有可用的框架应力数据；**不是**"应力为零"。
   * 切换工况、换求解结果、换工作区都会清空——旧工况的分量贴到新工况上比
   * 不画更危险（ADR-0017 §一 的过期结果口径）。
   */
  frameStress: null,
  /** 框架应力当前分量（白名单见 `frame-stress.js`；默认轴向）。 */
  frameStressComponent: DEFAULT_FRAME_STRESS_COMPONENT,
  /** 框架应力读取失败的可读原因；`null` = 没有错误。 */
  frameStressError: null,
  /** 框架应力请求是否在飞（视口显示"正在读取"，而不是空白画布）。 */
  frameStressLoading: false,
  /**
   * 当前工况模态/屈曲结果的**派生显示状态**（由 `cases[name]` 同步，已用
   * `normalizeModal` / `normalizeBuckling` 收敛）。`null` = 当前工况没有该类
   * 结果。它是视口/下拉共用的显示槽，不再是独立传输通道。
   */
  modal: null,
  buckling: null,
  /**
   * 当前振型阶次（1 起）。默认第 1 阶；模态数据换代后越界会**回退到第 1 阶**
   * （见 `setModeOrder`），不夹到最后一阶——跳到一个用户没选过的阶次更难理解。
   */
  modeOrder: 1,
  /**
   * 当前**结果步**（1 起）：时程工况的帧号；静力 / 非线性只有 1（末态）。
   * 与 `modeOrder`（模态阶次）分开存——两者共用同一个下拉，但语义不同。
   */
  resultStep: 1,
  /**
   * 变形着色模式：`'magnitude'`（合位移 |u|，默认）/ `'ux'` / `'uy'` / `'uz'`。
   *
   * 只影响**变形视图**的颜色与色标，不参与求解、不进文档。分量模式用对称
   * 范围 + 发散色阶（负蓝 / 0 中性 / 正红），幅值模式复用应力云图的顺序色阶。
   * 白名单在 `deformation-contour.js`，设置下拉与视口同源。
   */
  deformationContour: 'magnitude',
  /** 施工阶段未激活的构件 id；空数组 = 全部激活。 */
  inactiveMemberIds: [],
  /**
   * 「隐藏选中 / 显示上次隐藏」的**瞬态隐藏集合**（构件与连接 id）。
   *
   * 与 `inactiveMemberIds` 的区别：未激活是**施工阶段**的模型属性（求解也
   * 受影响，来自服务端）；隐藏纯粹是"看什么"的视图状态——
   *
   *  - 不进文档、不进撤销、不写 `localStorage`：刷新页面即恢复全部可见；
   *  - 不影响求解、验算、模型树与构件表（用户要求"隐藏只是视图状态"）；
   *  - 编辑/刷新几何时按 id 保持（同一构件继续隐藏），构件被删除时由
   *    `refreshGeometry()` 用 `pruneHiddenMembers()` 清掉；
   *  - 换工作区清空：id 只在文档内唯一，沿用 A 的隐藏集合到 B 会误隐藏。
   *
   * 用 `Set<number>` 而不是数组：视口每次 `sync()` 都要按 id 查隐藏，数组
   * 的 `includes` 在 10 万构件下是整屏级别的开销。
   */
  hiddenMemberIds: new Set(),
  /**
   * 「隐藏选中 / 显示上次隐藏」的**瞬态隐藏节点集合**（joint id）。
   *
   * 与构件隐藏同一层：不进文档 / 撤销 / localStorage，隐藏后不可见也不可选；
   * 结点整类开关是 `showNodes`，两者取与。刷新几何时按文档 joints 清理
   * 已被删除的 id，换工作区清空。孤立节点（点画锚点）也用同一集合隐藏。
   */
  hiddenJointIds: new Set(),
  /**
   * 结构工作台的文档快照（`/api/struct/state` 的 `document`）。
   *
   * 为什么视口需要它：`/api/state` 只给派生 IR（构件端点、截面**名**），
   * 没有 `FrameSectionDef.params`（真实 b/h）、没有荷载样式、没有板/墙角点。
   * 这些恰恰是"按真实截面画盒子、画荷载箭头、画有厚度的板"所必需的。
   * 读取是只读 GET，不改变工作台状态。
   */
  document: null,
  /**
   * 轴线渲染采样（`/api/struct/state` 的 `axesGeometry`，ADR-0070 M1）。
   *
   * `null` = 没读到快照（不是"没有轴线"）；`[]` = 读了、文档里没有轴线。
   * 采样由服务端 `sampleCurveShape` 一次算好（每条 ≤256 点，按 id 升序），
   * 客户端只连线段，**不重复实现曲线采样**。
   */
  axesGeometry: null,
  /**
   * 参照清单（`GET /api/struct/references` 的 `references`）。
   *
   * `null` = 尚未加载 / 读取失败；`[]` = 读了、当前工作区没有参照。
   * 磁盘项目的清单来自项目目录 `references.json`；内存工作台是会话级。
   */
  references: null,
  /** 参照渲染几何（`/api/struct/references/geometry` 的 `references`）。 */
  referencesGeometry: null,
  /** 参照读取失败原因（列表或几何任一失败；成功为 null）。 */
  referencesError: null,
  /** 参照是否持久化（磁盘项目 true；内存工作台 false，界面必须如实标出）。 */
  referencesPersistent: false,
  /** 每次读参照自增；旧响应回来时据此丢弃（切工作区不串数据）。 */
  referencesToken: 0,
  documentError: null,
  /**
   * `/api/state` 与 `/api/solve` 告诉我们的**文档来源**：`'workbench'` = 工作台
   * 当前文档（生成/编辑后的真实模型），`'fixture'` = 演示夹具。
   *
   * 只做诊断/调试用，不参与计算——真值仍以服务端响应为准。留着它是因为
   * "画布与面板不是同一份文档"这类问题靠状态栏看不出来，得能一眼看到来源。
   */
  documentOrigin: null,
  /** 每次读文档自增；旧响应回来时据此丢弃，避免切工作区串数据。 */
  documentToken: 0,
  /** 每次读几何自增；旧 `/api/state` 响应回来时据此丢弃（同上，只作用于几何）。 */
  geometryToken: 0,
  /**
   * 几何刷新的**单飞** promise：显式调用与 SSE 广播在同一拍里到达时共享
   * 同一个 `/api/state` 请求与同一轮视口重建（P358：批量删除只重建一次）。
   */
  geometryRefreshInFlight: null,
  /**
   * 几何刷新的**合并窗口**：`scheduleGeometryRefresh()` 把 24 ms 内的多次触发
   * 合并成一次。SSE 的 `document-changed` 与命令自己的显式刷新通常相隔几毫秒，
   * 不合并就会读两次 `/api/state`、重建模型两次。
   */
  geometryRefreshTimer: 0,
  /** 合并窗口内共享的 promise（`null` = 没有待执行）。 */
  geometryRefreshScheduled: null,
  /** 每个工作区各自记住截面覆写：`{ [workspaceId]: { [memberId]: section } }` */
  sectionsByWorkspace: {},
  /**
   * 模型锁的**镜像**（权威状态在工作台 store）。
   *
   * 视口不 import 工作台：只监听 `bio:struct-lock-changed` 更新这个字段（见
   * 文件末尾的 `installLockMirror`）。刷新页面即回到 `false`——锁不持久化。
   */
  locked: false,
  status: t('struct.status.ready'),

  subscribe(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  },

  emit() {
    for (const fn of [...listeners]) {
      try {
        fn(store)
      } catch (error) {
        console.error('[bio-demo] 订阅者执行失败', error)
      }
    }
  },

  sections(workspaceId = this.workspaceId) {
    return this.sectionsByWorkspace[workspaceId] ?? {}
  },

  async loadWorkspaces() {
    const response = await fetch('/api/workspaces')
    if (!response.ok) throw new Error(t('struct.auto.059628920e'))
    const payload = await response.json()
    return payload.workspaces
  },

  /**
   * 打开工作区：**只读几何 + 文档快照，不求解**。
   *
   * 用户裁决（2026-11-25）：打开工作区不自动求解。求解是「分析」页的显式命令
   * （F5 同一条），由用户决定何时算；客户端不再有"打开即算"的路径。首屏因此
   * 可以只等 `/api/state` 的几何，画布不必等一次求解——树与画布并行加载的
   * 前提。
   *
   * 两条去重：
   *
   *  1. **同一工作区已打开**（`geometry` 已经是它的）：直接返回。首屏并行时
   *     宿主 open 的 `onWorkspaceChange` 闸门与插件自己的首屏打开都会落到
   *     这里，不去重就会再拉一次 `/api/state`；而真正需要强制重读的
   *     `reloadAfterDocumentReplaced()` 传 `{ force: true }`。
   *  2. **同一工作区正在打开**：复用同一个 promise，不并发发两次请求。
   *
   * @param {string} workspaceId
   * @param {{ force?: boolean, geometry?: Promise<unknown> }} [options]
   *   `force` 只给"文档整份替换后重载"用：工作区没变、但文档换了，必须重新
   *   读几何。`geometry` 是宿主**首屏预取**的 `/api/state` promise：宿主在
   *   open 之前就发了同一个请求，这里直接复用，不再重复发一次（服务端 25ms
   *   在飞去重窗口内两次请求也只构建一次）。
   * @returns {Promise<void>}
   */
  async openWorkspace(workspaceId, options = {}) {
    const force = options !== null && typeof options === 'object' && options.force === true
    const prefetched =
      options !== null && typeof options === 'object' && options.geometry !== undefined
        ? options.geometry
        : null
    if (!force && this.workspaceId === workspaceId && this.geometry !== null) return
    if (!force) {
      const existing = openInFlight.get(workspaceId)
      if (existing !== undefined) return existing
    }
    const run = this.loadWorkspace(workspaceId, prefetched)
    openInFlight.set(workspaceId, run)
    try {
      await run
    } finally {
      // 只删自己这一条：同一个工作区可能已经被下一条 open 替换（force 重载）。
      if (openInFlight.get(workspaceId) === run) openInFlight.delete(workspaceId)
    }
  },

  /**
   * 一次真正的打开：清状态 → 读 `/api/state` → 读文档快照。
   *
   * 不求解（见 {@link openWorkspace}）。**不直接调用**：并发/重复打开的去重
   * 在 `openWorkspace` 里，这里假定自己已经是唯一一次加载。
   *
   * @param {string} workspaceId
   * @param {Promise<unknown> | null} [prefetchedGeometry] 宿主首屏预取的响应；
   *   `null`/拒绝/形状不可消费时回落到自己 fetch，预取只是省一次请求，不是
   *   新的数据源。
   */
  async loadWorkspace(workspaceId, prefetchedGeometry = null) {
    this.workspaceId = workspaceId
    this.workspace = null
    this.document = null
    this.documentError = null
    this.documentOrigin = null
    this.documentToken += 1
    this.geometryToken += 1
    const token = this.geometryToken
    this.selection = null
    this.selectionRef = null
    this.selectedMembers = []
    this.selectedNodes = []
    this.selectedLink = null
    // 轴线 id 只在文档内唯一：换工作区必须清空轴线选择 / 视图隐藏 / 采样
    // （沿用 A 的 id 到 B 会选中另一条线；与 hiddenMemberIds 同一口径）。
    this.selectedAxisIds = []
    this.hiddenAxisIds = new Set()
    this.axesGeometry = null
    // 参照清单属于工作区：换工作区必须清空，避免把 A 项目的参照画到 B 上。
    this.referencesToken += 1
    this.references = null
    this.referencesGeometry = null
    this.referencesError = null
    this.referencesPersistent = false
    this.solution = null
    this.modal = null
    this.buckling = null
    // 换工作区时当前工况名属于上一份文档：不清掉会在新模型上留下一句
    // "当前结果不在文档里"的假警告（新模型可能连工况都还没建）。
    this.caseName = null
    this.modeOrder = 1
    this.resultStep = 1
    this.clearFrameStress()
    this.geometry = null
    this.inactiveMemberIds = []
    // 换工作区清空隐藏集合：构件 / 节点 id 只在文档内唯一，沿用上一个模型的
    // 隐藏集合会误隐藏新模型里同号的构件或节点。
    this.hiddenMemberIds = new Set()
    this.hiddenJointIds = new Set()
    this.lastHiddenMemberIds = new Set()
    this.lastHiddenJointIds = new Set()
    this.lastHiddenAxisIds = new Set()
    this.setStatus(t('struct.auto.70516cb65d'))
    this.emit()

    let payload = null
    if (
      prefetchedGeometry !== null &&
      typeof prefetchedGeometry === 'object' &&
      typeof prefetchedGeometry.then === 'function'
    ) {
      try {
        payload = await prefetchedGeometry
      } catch {
        // 预取失败不是打开失败：回落到下面自己 fetch，错误口径与原来一致。
        payload = null
      }
    }
    if (payload === null) {
      const response = await fetch(`/api/state?workspace=${encodeURIComponent(workspaceId)}`)
      if (!response.ok) throw new Error(t('struct.auto.0427fb263d'))
      payload = await response.json()
    }
    // 请求期间用户切走了：旧响应**不能**覆盖新工作区的几何（宁可少画一帧，
    // 也不能把 A 的节点画到 B 的画布上）。
    if (token !== this.geometryToken || workspaceId !== this.workspaceId) return
    this.geometry = payload
    this.workspace = this.geometry.workspace
    // 几何来源（工作台当前文档 / 夹具）：与 `/api/solve` 同名字段同口径。
    this.documentOrigin =
      typeof this.geometry.origin === 'string' ? this.geometry.origin : null
    // 没有自动求解：打开后的事实就是「尚未求解」，不能停在「正在加载模型…」。
    this.setStatus(t('struct.auto.4bf67eab2e'))
    this.emit()

    // 文档快照（截面/荷载样式）与几何是两条通道：读不到不影响画布，读到后由
    // `refreshDocument` 自己 emit。求解后 `bio:struct-solved` 会再读一次。
    // 文档快照与参照清单 / 几何是两条独立通道：并行读，读到后各自 emit。
    // 参照读不到（旧服务端 / 无权限）不影响画布，只记录可读原因。
    await Promise.all([this.refreshDocument(), this.refreshReferences()])
    // 换模型后可见性口径变了（构件 id 全换）：把工作台镜像一起校准。
    broadcastVisibilityChanged(this.visibilitySnapshot())
  },

  /**
   * 只读读取工作台快照的文档部分。
   *
   * 不抛异常：读不到是**正常装配状态**（profile 没装工作台、尚未打开文档），
   * 视口据此显示"荷载/截面尺寸不可用"，而不是白屏或猜数据。
   */
  async refreshDocument() {
    const workspaceId = this.workspaceId
    if (!workspaceId) return
    this.documentToken += 1
    const token = this.documentToken
    try {
      const response = await fetch('/api/struct/state', { headers: { accept: 'application/json' } })
      let snapshot = null
      try {
        snapshot = await response.json()
      } catch {
        snapshot = null
      }
      if (token !== this.documentToken || workspaceId !== this.workspaceId) return
      if (!response.ok) {
        this.document = null
        this.axesGeometry = null
        this.documentError =
          typeof snapshot?.error === 'string' ? snapshot.error : t('struct.auto.f4d231a8b5', { p0: response.status })
        // 快照读失败 = 派生 warning 也读不到；清掉旧清单，避免下次保存连接时
        // 拿上一份文档的悬空判定弹提示。
        installDerivedWarnings(undefined)
      } else {
        this.document = snapshot?.document ?? null
        this.axesGeometry = Array.isArray(snapshot?.axesGeometry)
          ? snapshot.axesGeometry
          : null
        // 轴线被删除/替换后，视图隐藏集合只保留仍存在的 id；否则「显示全部」
        // 会被一个已不存在的隐藏轴线永久点亮。
        if (Array.isArray(this.axesGeometry)) {
          this.hiddenAxisIds = pruneHiddenMembers(this.hiddenAxisIds, this.axesGeometry)
          this.lastHiddenAxisIds = pruneHiddenMembers(
            this.lastHiddenAxisIds,
            this.axesGeometry,
          )
        }
        this.documentError =
          this.document === null
            ? (typeof snapshot?.documentError === 'string' && snapshot.documentError.length > 0
                ? snapshot.documentError
                : t('struct.auto.2e00a676ab'))
            : null
        // 派生 warning 是服务端单一口径（`/api/struct/state.warnings`）：
        // 视口保存连接后的提示条从这里取，不再按文档几何重算。
        installDerivedWarnings(snapshot?.warnings)
        // P150：打开项目时 `/api/struct/state` 可能已带有服务端恢复的 run
        // （重启后不求解）。只在 store 还没有结果时应用：求解响应与新快照
        // 谁先到都可以，后到的旧快照不能覆盖新结果。
        if (this.solution === null && snapshot !== null && typeof snapshot === 'object') {
          applySnapshotRun(snapshot.run)
        }
        // 快照换了文档：上一份文档的当前工况若已不存在，清掉选择。
        // 放在 applySnapshotRun 之后，让"快照自带结果"的工况名先进入候选集合。
        this.reconcileCaseName()
        // 荷载样式只认文档 `patterns`；换了文档也要清掉悬空选择。
        this.reconcileLoadDisplayPattern()
      }
    } catch (error) {
      if (token !== this.documentToken || workspaceId !== this.workspaceId) return
      this.document = null
      this.axesGeometry = null
      this.documentError = t('struct.auto.b40b77f66f', { p0: error instanceof Error ? error.message : String(error) })
      installDerivedWarnings(undefined)
    }
    // 逐轴 visible=false（文档字段）的轴线不能再留在选择里：隐藏对象不可选中
    // （与构件「隐藏后取消已选」同一口径）。全局开关不裁剪选择。
    const axesPruned = this.pruneAxesSelectionForVisibility()
    this.emit()
    if (axesPruned) broadcastSelectionChanged()
    // 文档换了，构件分类（框架 / 面 / 体块）可能变；隐藏集合与工作台镜像
    // 必须在同一拍更新，否则树/命令会按旧分类放行。
    broadcastVisibilityChanged(this.visibilitySnapshot())
  },

  /**
   * 重读参照清单与渲染几何（`/api/struct/references` + `/geometry`）。
   *
   * 与 `refreshDocument` 同一套令牌防串：切走工作区 / 后发请求回来时丢弃旧
   * 响应。读不到不抛（旧服务端 / 没装参照 API 时参照只是不可用），把原因
   * 放进 `referencesError` 供界面显示；**不会**动结构文档 / 求解 / 几何。
   *
   * @returns {Promise<boolean>} 是否完整读到（列表与几何都 ok）
   */
  async refreshReferences() {
    const workspaceId = this.workspaceId
    if (typeof workspaceId !== 'string' || workspaceId === '') return false
    this.referencesToken += 1
    const token = this.referencesToken
    const query = `workspace=${encodeURIComponent(workspaceId)}`
    const readError = (body, status) => {
      if (typeof body?.error === 'string' && body.error.trim() !== '') return body.error
      if (typeof body?.error?.message === 'string' && body.error.message.trim() !== '') {
        return body.error.message
      }
      if (typeof body?.message === 'string' && body.message.trim() !== '') return body.message
      return `HTTP ${status}`
    }
    try {
      const [listResponse, geometryResponse] = await Promise.all([
        fetch(`/api/struct/references?${query}`, {
          headers: { accept: 'application/json' },
        }),
        fetch(`/api/struct/references/geometry?${query}`, {
          headers: { accept: 'application/json' },
        }),
      ])
      if (token !== this.referencesToken || workspaceId !== this.workspaceId) return false
      let listBody = null
      let geometryBody = null
      try {
        listBody = await listResponse.json()
      } catch {
        listBody = null
      }
      try {
        geometryBody = await geometryResponse.json()
      } catch {
        geometryBody = null
      }
      if (token !== this.referencesToken || workspaceId !== this.workspaceId) return false
      let error = null
      if (listResponse.ok !== true || listBody?.ok !== true) {
        this.references = null
        error = readError(listBody, listResponse.status)
      } else {
        this.references = Array.isArray(listBody.references) ? listBody.references : []
        this.referencesPersistent = listBody.persistent === true
      }
      if (geometryResponse.ok !== true || geometryBody?.ok !== true) {
        this.referencesGeometry = []
        if (error === null) error = readError(geometryBody, geometryResponse.status)
      } else {
        this.referencesGeometry = Array.isArray(geometryBody.references)
          ? geometryBody.references
          : []
      }
      this.referencesError = error
      this.emit()
      return error === null
    } catch (error) {
      if (token !== this.referencesToken || workspaceId !== this.workspaceId) return false
      this.references = null
      this.referencesGeometry = null
      this.referencesError = t('struct.auto.d1b12564b8', { p0: error instanceof Error ? error.message : String(error) })
      this.emit()
      return false
    }
  },

  /**
   * 只重拉**几何快照**（`/api/state`），不求解。
   *
   * 3D 点画是第一条"在视口里改文档"的路径：服务端编辑成功之后，面板靠
   * `struct/document-changed`（SSE）自己刷新，但画布的节点/构件来自
   * `/api/state`，走的是另一条通道——不重拉就会"树里多了构件、画布没有"。
   *
   * ## 单飞 + 合并（P358）
   *
   * 一次编辑会同时触发两路刷新：命令自己的显式 `await store.refreshGeometry()`
   * 与 SSE `document-changed` → `bio:struct-geometry-changed`。两路都读
   * `/api/state` 时，画布会重建两遍；批量删除尤其要避免"每个触发都重建"。
   * 这里做两层合并：
   *  - 已有在飞请求 → 直接复用它（`geometryRefreshInFlight`）；
   *  - `scheduleGeometryRefresh()` 在 24 ms 窗口内共享一次（给 SSE 与命令
   *    错开几毫秒到达的场景）。
   *
   * 合并的是**读**，不是写：每次读都发生在编辑之后，读到的仍是最新文档。
   *
   * ## 为什么不直接 `openWorkspace()`（那会重算）
   *
   * 编辑不自动重算（ADR-0017 §一）：新画的构件可能还没连上结构，一重算就是
   * 奇异矩阵/求解失败，而用户的下一步很可能是继续画。所以这里只换几何，
   * 并把**旧结果**显式作废（清空 solution/modal/buckling）——保留一份按旧结点
   * 编号算出来的位移图，比不画更危险（变形图会连到错误的结点上）。
   *
   * `/api/state` 的 `projectDocument` 与几何同源，顺手落地：否则孤立节点
   * （只存在于文档层）要等下一次求解/刷新才出现。
   *
   * @returns {Promise<boolean>} 是否真的更新了（工作区在请求期间被切走时为 false）
   */
  refreshGeometry() {
    // 注意不能写成 `async`：async 会把 `return run` 再包一层 promise，
    // 两次调用就不是同一个对象了（单飞断言会失败，调用方也没法靠同一性去重）。
    if (this.geometryRefreshInFlight !== null) return this.geometryRefreshInFlight
    const run = this.refreshGeometryNow().finally(() => {
      // 只清自己：合并窗口里新起的请求不能被旧请求的收尾误清。
      if (this.geometryRefreshInFlight === run) this.geometryRefreshInFlight = null
    })
    this.geometryRefreshInFlight = run
    return run
  },

  /**
   * 合并窗口版的几何刷新：`delayMs` 内的多次调用只读一次 `/api/state`。
   *
   * 与 {@link refreshGeometry} 的关系：本方法先等待一个很短的窗口，再走单飞
   * 请求。SSE 事件与命令的显式刷新通常相隔几毫秒，窗口把两路并成一路。
   *
   * @param {number} [delayMs=24] 合并窗口（毫秒）；非法值回落 24
   * @returns {Promise<boolean>}
   */
  scheduleGeometryRefresh(delayMs = 24) {
    if (this.geometryRefreshScheduled !== null) return this.geometryRefreshScheduled
    const windowMs =
      typeof delayMs === 'number' && Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : 24
    const scheduled = new Promise((resolveRefresh) => {
      this.geometryRefreshTimer = setTimeout(() => {
        this.geometryRefreshTimer = 0
        this.geometryRefreshScheduled = null
        this.refreshGeometry().then(resolveRefresh, () => resolveRefresh(false))
      }, windowMs)
    })
    this.geometryRefreshScheduled = scheduled
    return scheduled
  },

  /**
   * 立即重新读一遍几何（不含单飞/合并）：只给 {@link refreshGeometry} 用。
   * 外部一律走 `refreshGeometry()` 或 `scheduleGeometryRefresh()`。
   *
   * @returns {Promise<boolean>}
   */
  async refreshGeometryNow() {
    const workspaceId = this.workspaceId
    if (typeof workspaceId !== 'string' || workspaceId === '') return false
    try {
      const response = await fetch(`/api/state?workspace=${encodeURIComponent(workspaceId)}`)
      if (!response.ok) return false
      const payload = await response.json()
      if (workspaceId !== this.workspaceId) return false
      if (payload === null || typeof payload !== 'object') return false
      this.geometry = payload
      this.workspace = payload.workspace ?? this.workspace
      this.documentOrigin = typeof payload.origin === 'string' ? payload.origin : this.documentOrigin
      // P339：`/api/state` 的 `projectDocument` 就是**画布这份几何的来源文档**，
      // 无论 origin 是 workbench 还是 workspace（磁盘项目）/ fixture，都必须
      // 采用它。旧逻辑只在 `origin === 'workbench'` 时更新，磁盘项目里 AI /
      // 脚本改完截面后视口文档一直停在旧快照，实体模式就画旧轮廓；而"夹具正文
      // 覆盖工作台文档"的担心不成立——`projectDocument` 与几何同源，工作台文档
      // 打开时 current-document 返回的正是工作台文档。
      if (isRecord(payload.projectDocument)) {
        this.document = payload.projectDocument
        this.documentError = null
      }
      // 隐藏集合按 id 跟着编辑走：改截面、加构件、刷新快照都保持隐藏；被删除
      // 的构件自动移出（否则 HUD 会报一个不存在的隐藏构件、"显示全部"永远可点）。
      this.hiddenMemberIds = pruneHiddenMembers(this.hiddenMemberIds, payload.members)
      this.hiddenJointIds = pruneHiddenMembers(
        this.hiddenJointIds,
        this.document?.joints ?? [],
      )
      this.lastHiddenMemberIds = pruneHiddenMembers(this.lastHiddenMemberIds, payload.members)
      this.lastHiddenJointIds = pruneHiddenMembers(
        this.lastHiddenJointIds,
        this.document?.joints ?? [],
      )
      // 几何变了，按旧结点编号算出的结果一律不再展示。
      //
      // 状态文案区分两件事：**结果被这次编辑弄失效**（P73 解锁后清过结果，
      // 就不该再喊"结果已失效"——那会让用户以为还有一份结果没删掉）。
      const hadResult = this.solution !== null
      this.solution = null
      this.modal = null
      this.buckling = null
      this.resultStep = 1
      this.clearFrameStress()
      // 文档已换、结果已清：当前工况若已不在新文档里，必须在重绘前清掉。
      // 否则下一帧会把上一份文档的工况名当成"当前结果"去展开荷载，报出
      // "当前结果不在 loadCases / loadCombinations 中"——AI 只加一个样式时
      // 这就是一条与事实无关的警告。
      this.reconcileCaseName()
      this.reconcileLoadDisplayPattern()
      this.setStatus(
        hadResult
          ? t('struct.auto.15ae04ce12')
          : t('struct.auto.2c19898c7a'),
      )
      this.emit()
      broadcastVisibilityChanged(this.visibilitySnapshot())
      return true
    } catch (error) {
      console.warn('[bio-demo] 编辑后重拉几何失败', error)
      return false
    }
  },

  setWorkspaceSections(workspaceId, sections) {
    this.sectionsByWorkspace = {
      ...this.sectionsByWorkspace,
      [workspaceId]: { ...this.sections(workspaceId), ...sections },
    }
  },

  /**
   * 选中构件（单选的兼容入口）。
   *
   * 视口按任务契约传 `{ kind: 'member', id }`；右栏旧代码按数字比较。两种都收，
   * 统一落到 `selection`（主选中），`selectionRef` 保留 kind 供后续多态选中
   * （板/墙/支座）扩展。单选等价于 `selectMany(..., { mode: 'replace' })`，
   * 这样"单选把多选清掉"只有一份实现。
   */
  select(target) {
    if (target === null || target === undefined) {
      this.selectMany({ members: [], nodes: [] }, { mode: 'replace' })
      return
    }
    if (typeof target === 'number' && Number.isFinite(target)) {
      this.selectMany({ members: [target], nodes: [] }, { mode: 'replace' })
      return
    }
    if (typeof target === 'object' && Number.isFinite(target.id)) {
      const kind = typeof target.kind === 'string' ? target.kind : 'member'
      if (kind === 'link') {
        this.selectLink(target.id)
        return
      }
      if (kind === 'axis') {
        this.selectAxes([target.id], { mode: 'replace' })
        return
      }
      this.selectMany(
        kind === 'node'
          ? { members: [], nodes: [target.id] }
          : { members: [target.id], nodes: [] },
        { mode: 'replace' },
      )
    }
  },

  /**
   * 写入多选集合（框选 / Shift 追加 / Ctrl 切换的唯一入口）。
   *
   * 主选中取"最后加入的那个"：成员优先于结点。树/表/属性面板只认主选中
   * 也不会显示一个不存在的对象。
   *
   * @param {{ members?: Iterable<number>, nodes?: Iterable<number> }} [selection]
   * @param {{ mode?: 'replace'|'add'|'toggle' }} [options]
   * @returns {boolean} 是否写入了（未知模式按 replace，坏输入得到空集合）
   */
  selectMany(selection, options = {}) {
    const source = selection !== null && typeof selection === 'object' ? selection : {}
    const mode = options !== null && typeof options === 'object' ? options.mode : undefined
    const previousMembers = Array.isArray(this.selectedMembers) ? this.selectedMembers : []
    const previousNodes = Array.isArray(this.selectedNodes) ? this.selectedNodes : []
    const previousLink = this.selectedLink
    const previousAxes = Array.isArray(this.selectedAxisIds) ? this.selectedAxisIds : []
    const nextMembers = mergeSelectionIds(previousMembers, source.members, mode)
    const nextNodes = mergeSelectionIds(previousNodes, source.nodes, mode)
    // 选择集合没变（例如同一构件被连点、点空白时本来就没有选中）就**不发事件**。
    // 树/表/属性面板会在每次 emit 后重绘；2250 构件时一次重绘的代价远大于
    // 拾取本身，反复广播"选中没变"会把性能优化直接抵消掉。
    // 轴线也算在内：轴线选中时点空白，即使构件/结点集合为空也必须走到
    // 下面清掉轴线选择，不能在这里提前返回。
    if (
      previousLink === null &&
      previousAxes.length === 0 &&
      sameIdList(previousMembers, nextMembers) &&
      sameIdList(previousNodes, nextNodes)
    ) {
      return true
    }
    this.selectedMembers = nextMembers
    this.selectedNodes = nextNodes
    // 选构件/结点会清掉连接 / 轴线选中：同一时刻只有一个"主选中"。
    this.selectedLink = null
    this.selectedAxisIds = []

    const primaryMember = this.selectedMembers.at(-1)
    const primaryNode = this.selectedNodes.at(-1)
    if (primaryMember !== undefined) {
      this.selection = primaryMember
      this.selectionRef = { kind: 'member', id: primaryMember }
    } else if (primaryNode !== undefined) {
      this.selection = primaryNode
      this.selectionRef = { kind: 'node', id: primaryNode }
    } else {
      this.selection = null
      this.selectionRef = null
    }
    this.emit()
    broadcastSelectionChanged()
    return true
  },

  /**
   * 选中一条连接（点画创建成功后，或树/属性面板反向调用）。
   *
   * 连接没有可高亮的三维几何，但仍要占据"主选中"：属性面板据此显示连接属性，
   * 模型树据此高亮行。多选集合随之清空——连接不能与构件/结点混选。
   */
  selectLink(id) {
    const wanted = Number(id)
    if (!Number.isInteger(wanted) || wanted <= 0) return false
    this.selectedMembers = []
    this.selectedNodes = []
    this.selectedAxisIds = []
    this.selection = null
    this.selectedLink = wanted
    this.selectionRef = { kind: 'link', id: wanted }
    this.emit()
    broadcastSelectionChanged()
    return true
  },

  /**
   * 选中轴线（点选 / 框选 / 反向事件的唯一入口，ADR-0070 M1）。
   *
   * 与构件 / 结点 / 连接**互斥**：这里先清空那三份选择，再把轴线集合写成本次
   * 结果。`mode` 与 `selectMany` 同一套（replace / add / toggle），框选多选用
   * replace；主选中 `selectionRef` 记 `{kind:'axis'}`，`selection`（数字主选中）
   * 置 null——属性面板 / 模型树只认构件 / 结点，不会把轴线 id 当构件 id 用。
   *
   * @param {Iterable<number>} ids 轴线 id（正整数；坏值忽略）
   * @param {{ mode?: 'replace'|'add'|'toggle' }} [options]
   * @returns {boolean}
   */
  selectAxes(ids, options = {}) {
    const mode = options !== null && typeof options === 'object' ? options.mode : undefined
    const previous = Array.isArray(this.selectedAxisIds) ? this.selectedAxisIds : []
    const previousMembers = Array.isArray(this.selectedMembers) ? this.selectedMembers : []
    const previousNodes = Array.isArray(this.selectedNodes) ? this.selectedNodes : []
    const previousLink = this.selectedLink
    const next = mergeSelectionIds(previous, ids, mode)
    if (
      previousLink === null &&
      previousMembers.length === 0 &&
      previousNodes.length === 0 &&
      sameIdList(previous, next)
    ) {
      return true
    }
    this.selectedMembers = []
    this.selectedNodes = []
    this.selectedLink = null
    this.selectedAxisIds = next
    this.selection = null
    this.selectionRef = next.length > 0 ? { kind: 'axis', id: next.at(-1) } : null
    this.emit()
    broadcastSelectionChanged()
    return true
  },

  /**
   * 逐轴 visible=false 的轴线移出选择（隐藏对象不可选中，与构件同一口径）。
   *
   * **不 emit / 不广播**：调用方（`refreshDocument` / `afterVisibilityChange`）
   * 统一做一次，避免一次快照触发两条选择事件。全局「显示轴线」开关不裁剪
   * 选择——它只是不画，文档字段没变，重新打开后选择还在。
   *
   * @returns {boolean} 选择是否真的被裁剪
   */
  pruneAxesSelectionForVisibility() {
    const selected = Array.isArray(this.selectedAxisIds) ? this.selectedAxisIds : []
    if (selected.length === 0) return false
    // 快照还没到 / 读不到时**不裁剪**：`null` 是"不知道"，不是"都不可见"。
    if (!Array.isArray(this.axesGeometry)) return false
    const visible = new Set()
    for (const geometry of this.axesGeometry) {
      if (geometry !== null && typeof geometry === 'object' && geometry.visible !== false) {
        visible.add(geometry.id)
      }
    }
    const hidden = normalizeMemberIds(this.hiddenAxisIds)
    const next = selected.filter((id) => visible.has(id) && !hidden.has(id))
    if (sameIdList(selected, next)) return false
    this.selectedAxisIds = next
    if (this.selectionRef?.kind === 'axis' && !next.includes(this.selectionRef.id)) {
      this.selection = null
      this.selectionRef = next.length > 0 ? { kind: 'axis', id: next.at(-1) } : null
    }
    return true
  },

  /** 当前多选规模（构件 / 结点）：右栏摘要、模型树/表格计数都读它。 */
  selectionCount() {
    return { members: this.selectedMembers.length, nodes: this.selectedNodes.length }
  },

  /** 当前选中的轴线 id（ADR-0070 M1；与构件/结点互斥）。 */
  axisSelectionCount() {
    return Array.isArray(this.selectedAxisIds) ? this.selectedAxisIds.length : 0
  },

  setCase(name) {
    this.caseName = name
    // 换工况回到第 1 步：上一工况的帧号在时程历史里可能根本不存在。
    this.resultStep = 1
    // 模态/屈曲也按工况切换；旧形状（maps 为 null）保持全局兼容行为。
    this.syncCaseModeResults()
    // 框架应力按工况取数：旧工况的分量贴到新工况上比不画更危险。
    this.clearFrameStress()
    if (this.resultView === 'frameStress') void this.ensureFrameStress()
    this.emit()
  },

  /**
   * 选择荷载显示样式（需求 5）。
   *
   * 只改 `loadDisplayPatternId`：不动 `caseName` / `resultStep` / `frameStress`，
   * 所以求解结果、结果页当前工况、云图都不会因为这个选择变化；画布按
   * `loadDisplayPatternOf()` 重画荷载箭头。非法值（0 / 负数 / 坏字符串）忽略；
   * `null` 表示回到"默认第一个样式"。
   *
   * @param {unknown} selection number | 'all' | null
   * @returns {boolean} 是否真的改了（同值不 emit）
   */
  setLoadDisplayPatternId(selection) {
    const next =
      selection === 'all'
        ? 'all'
        : selection === null
          ? null
          : Number.isInteger(Number(selection)) && Number(selection) > 0
            ? Number(selection)
            : undefined
    if (next === undefined) return false
    if (this.loadDisplayPatternId === next) return false
    this.loadDisplayPatternId = next
    this.persistDisplay()
    this.emit()
    return true
  },

  /**
   * 当前选中的工况/组合在**新文档**里是否仍然存在；不存在就清空选择。
   *
   * 为什么不能只在求解响应里校正：文档事件（AI 加一个荷载样式、改材料、
   * 撤销）也会换文档并清掉结果，但 `caseName` 是视口的本地选择，没人负责
   * 收回。留着它，`expandCaseLoads` 会把一个"上一份文档的工况名"报成
   * "当前结果不在文档的 loadCases / loadCombinations 中"——用户刚让 AI 加了
   * 一个样式，却看到一条像"结果坏了"的警告。
   *
   * 有效名字取三处并集：文档的工况/组合（用户可选的来源）、当前结果的
   * `cases`（静力/组合结果）、时程历史键（时程工况不在 `cases` 里）。
   *
   * @returns {boolean} 是否真的清掉了选择（调用方负责 emit）
   */
  reconcileCaseName() {
    const name = this.caseName
    if (typeof name !== 'string' || name === '') return false
    const document = this.document
    if (document === null || typeof document !== 'object') return false
    const names = new Set()
    const collect = (list) => {
      for (const item of Array.isArray(list) ? list : []) {
        if (item !== null && typeof item === 'object' && typeof item.name === 'string') {
          names.add(item.name)
        }
      }
    }
    collect(document.loadCases)
    collect(document.loadCombinations)
    if (isRecord(this.solution?.cases)) {
      for (const key of Object.keys(this.solution.cases)) names.add(key)
    }
    if (isRecord(this.solution?.combinations)) {
      for (const key of Object.keys(this.solution.combinations)) names.add(key)
    }
    if (names.has(name)) return false
    this.caseName = null
    this.resultStep = 1
    this.clearFrameStress()
    return true
  },

  /**
   * 选中的荷载样式在新文档里是否仍存在；不存在就清空（回落到第一条样式）。
   *
   * 只按**文档**的 `patterns` 校验：荷载显示与结果工况是两条语义。坏文档 /
   * 缺字段不抛，保持原选择。
   *
   * @returns {boolean} 是否真的清掉了选择（调用方负责 emit）
   */
  reconcileLoadDisplayPattern() {
    const selection = this.loadDisplayPatternId
    if (selection === null || selection === 'all') return false
    const document = this.document
    if (document === null || typeof document !== 'object') return false
    const patterns = Array.isArray(document.patterns) ? document.patterns : []
    const exists = patterns.some(
      (pattern) => pattern !== null && typeof pattern === 'object' && Number(pattern.id) === selection,
    )
    if (exists) return false
    this.loadDisplayPatternId = null
    this.persistDisplay()
    return true
  },

  /**
   * 清空框架应力数据 / 错误 / 在飞标记（**不 emit**；调用方随后自己 emit）。
   *
   * 不取消底层 fetch：响应回来时 `ensureFrameStress` 会按
   * workspace/case/solution 三个引用核对，对不上就丢弃。
   */
  clearFrameStress() {
    this.frameStress = null
    this.frameStressError = null
    this.frameStressLoading = false
    frameStressGeneration += 1
  },

  /**
   * 确保当前工况的框架应力已落地。
   *
   * 触发条件：视图是 `frameStress` 且 `frameStress.caseName !== caseName`。
   * 同一 (工作区, 工况) 的并发调用共享一条请求（`frameStressInFlight`）；
   * **失败不抛**——写 `frameStressError` 并 emit，由视口显示一行可读提示。
   *
   * @returns {Promise<boolean>} 是否拿到了有效 payload（视图/工况不满足时 false）
   */
  async ensureFrameStress() {
    if (this.resultView !== 'frameStress') return false
    const caseName = this.caseName
    if (typeof caseName !== 'string' || caseName === '') return false
    // ADR-0075：反应谱与含 RSA 的组合包络不提供应力（含 von Mises），
    // 不去请求一个会被假装成应力云的 payload。
    if (this.activeResponseSpectrum() !== null || this.activeEnvelope() !== null) return false
    if (this.frameStress !== null && this.frameStress.caseName === caseName) return false
    const key = frameStressKey(this.workspaceId, caseName)
    const existing = frameStressInFlight.get(key)
    if (existing !== undefined) return existing
    const workspaceId = this.workspaceId
    const solution = this.solution
    const generation = frameStressGeneration
    /** 响应是否仍对应发起请求时的上下文（工作区/工况/结果/代号四者都不能变）。 */
    const current = () =>
      frameStressGeneration === generation &&
      this.workspaceId === workspaceId &&
      this.caseName === caseName &&
      this.solution === solution
    const request = (async () => {
      this.frameStressLoading = true
      this.frameStressError = null
      this.emit()
      try {
        let response
        try {
          response = await fetch(
            `/api/struct/frame-stress?case=${encodeURIComponent(caseName)}`,
            { headers: { accept: 'application/json' } },
          )
        } catch (error) {
          throw new Error(
            t('struct.auto.ad015d19a8', { p0: error instanceof Error ? error.message : String(error) }),
          )
        }
        let payload = null
        try {
          payload = await response.json()
        } catch {
          payload = null
        }
        if (!current()) return false
        if (!response.ok || payload === null || typeof payload !== 'object' || payload.ok !== true) {
          const message =
            payload !== null && typeof payload === 'object' && payload.error !== null &&
            typeof payload.error === 'object' && typeof payload.error.message === 'string'
              ? payload.error.message
              : `HTTP ${response.status}`
          throw new Error(message)
        }
        if (!Array.isArray(payload.members)) {
          throw new Error(t('struct.auto.1ba681d121'))
        }
        this.frameStress = {
          caseName: typeof payload.caseName === 'string' ? payload.caseName : caseName,
          units: 'Pa',
          members: payload.members,
          skipped: Array.isArray(payload.skipped) ? payload.skipped : [],
          notes: Array.isArray(payload.notes) ? payload.notes : [],
        }
        this.frameStressError = null
        return true
      } catch (error) {
        if (!current()) return false
        this.frameStress = null
        this.frameStressError = error instanceof Error ? error.message : String(error)
        return false
      } finally {
        frameStressInFlight.delete(key)
        if (current()) {
          this.frameStressLoading = false
          this.emit()
        }
      }
    })()
    frameStressInFlight.set(key, request)
    return request
  },

  /**
   * 切换框架应力的分量。非法值直接忽略，同一值不 emit——下拉与脚本可能都调它。
   *
   * 只改显示分量，不重新请求：四个分量来自**同一份** payload。
   *
   * @param {string} value `axial` / `shearV` / `shearW` / `vonMises`
   */
  setFrameStressComponent(value) {
    if (!isFrameStressComponent(value)) return
    if (this.frameStressComponent === value) return
    this.frameStressComponent = value
    this.emit()
  },

  /**
   * 写用户指定倍数。非法值（非有限、≤0）直接忽略，不把坏值写进偏好。
   *
   * 同一值重复设置不 emit：对话框与 URL 参数都可能调它，重复重建没有意义。
   * 注意：这里**不**自动切到 `custom`——模式是独立的用户选择；对话框确认时
   * 会同时写倍数与模式（见 `deformation-scale.js` 的 `onConfirm`）。
   */
  setScale(value) {
    const next = Number(value)
    if (!Number.isFinite(next) || next <= 0) return
    if (this.scale === next) return
    this.scale = next
    this.persistDisplay()
    this.emit()
  },

  /**
   * 切换变形放大模式（自适应 / 用户指定）。非法值直接忽略，同一值不 emit。
   */
  setDeformationScaleMode(mode) {
    if (!isDeformationScaleMode(mode)) return
    if (this.deformationScaleMode === mode) return
    this.deformationScaleMode = mode
    this.persistDisplay()
    this.emit()
  },

  /**
   * 切换三维视图投影（透视 / 轴测）。非法值直接忽略，同一值不 emit。
   *
   * 纯显示偏好：只改看模型的方式，不重建几何、不重新求解。视口订阅 store
   * 变化后把模式落到相机；功能区命令的标题/勾选态也从这里现读。
   *
   * @param {'perspective'|'orthographic'} mode
   * @returns {boolean} 状态是否真的变了（命令据此决定要不要回执）
   */
  setProjection(mode) {
    if (!isProjectionMode(mode)) return false
    if (this.projection === mode) return false
    this.projection = mode
    this.persistDisplay()
    this.emit()
    return true
  },

  setShowUndeformed(value) {
    this.showUndeformed = Boolean(value)
    this.emit()
  },

  /**
   * 切显示模式。非法值直接忽略（不写坏偏好、不让视口去猜）。
   *
   * 同一值重复设置也不 emit：视图菜单与快捷键会都调它，重复重建 10 万
   * 构件的线框没有任何意义。
   */
  setDisplayMode(mode) {
    if (mode !== 'wire' && mode !== 'solid' && mode !== 'hidden') return
    if (this.displayMode === mode) return
    this.displayMode = mode
    this.persistDisplay()
    this.afterVisibilityChange()
  },

  /**
   * `M` 快捷键：点线 ⇄ 实体（不进入「隐藏」——隐藏是显式选择，快捷键不该
   * 把模型变没；当前处于隐藏时按 M 回到点线，保证按键总有可见反馈）。
   */
  toggleDisplayMode() {
    this.setDisplayMode(this.displayMode === 'wire' ? 'solid' : 'wire')
  },

  /** 点显示开关（P313）：非法输入按布尔化处理，同值不 emit。 */
  setShowNodes(value) {
    const next = Boolean(value)
    if (this.showNodes === next) return
    this.showNodes = next
    this.persistDisplay()
    this.afterVisibilityChange()
  },

  /**
   * 局部轴显示开关（P361）：`category` 是 `node|frame|surface|solid` 之一。
   *
   * 四个开关互相独立：打开框架局部轴不影响节点/面/体块。非法类别忽略；
   * 同一值不 emit（视口不会为一次重复点击重建轴批次）。只改显示，不重建
   * 模型、不重新求解。
   *
   * @param {'node'|'frame'|'surface'|'solid'} category
   * @param {unknown} value
   * @returns {boolean} 是否真的改了
   */
  setShowLocalAxes(category, value) {
    if (!isLocalAxisCategory(category)) return false
    const field = LOCAL_AXIS_FIELDS[category]
    const next = Boolean(value)
    if (this[field] === next) return false
    this[field] = next
    this.persistDisplay()
    this.emit()
    return true
  },

  /**
   * 切面的显示模式（线框 / 填充 / 实体 / 隐藏）。非法值直接忽略，同一值不 emit。
   *
   * 与 `setDisplayMode` 同一条纪律：切换面模式**不重建框架、不求解**，
   * 只重画面层（视口按 `surfaceModeChanged` 走仅面的重建路径）。
   */
  setSurfaceDisplayMode(mode) {
    if (!isSurfaceDisplayMode(mode)) return
    if (this.surfaceDisplayMode === mode) return
    this.surfaceDisplayMode = mode
    this.persistDisplay()
    this.afterVisibilityChange()
  },

  /**
   * 切体块显示（`show` / `hidden`）。非法值忽略，同值不 emit。
   *
   * 与 `setDisplayMode` / `setSurfaceDisplayMode` 同一纪律：只改显示，不重建
   * 求解结果、不重新求解；视口按 `solidModeChanged` 只重建模型与结果层。
   */
  setSolidDisplayMode(mode) {
    if (!isSolidDisplayMode(mode)) return
    if (this.solidDisplayMode === mode) return
    this.solidDisplayMode = mode
    this.persistDisplay()
    this.afterVisibilityChange()
  },

  /**
   * 写一组荷载分类开关（P304）。
   *
   * 三个分类是**独立**的：只改传入的键，其余保持原值；同一个值重复写不
   * emit（视图开关与刷新路径都会调它，白重建一次荷载不划算）。
   *
   * @param {{point?:boolean, frame?:boolean, surface?:boolean}} patch
   * @returns {boolean} 是否真的改了（调用方据此决定要不要重画）
   */
  setLoadVisibility(patch) {
    const next = {
      point: typeof patch?.point === 'boolean' ? patch.point : this.showPointLoads,
      frame: typeof patch?.frame === 'boolean' ? patch.frame : this.showFrameLoads,
      surface: typeof patch?.surface === 'boolean' ? patch.surface : this.showSurfaceLoads,
    }
    if (
      next.point === this.showPointLoads &&
      next.frame === this.showFrameLoads &&
      next.surface === this.showSurfaceLoads
    ) {
      return false
    }
    this.showPointLoads = next.point
    this.showFrameLoads = next.frame
    this.showSurfaceLoads = next.surface
    this.persistDisplay()
    this.emit()
    return true
  },

  /** 点荷载开关（`kind: 'nodal'`）。 */
  setShowPointLoads(value) {
    return this.setLoadVisibility({ point: Boolean(value) })
  },

  /** 框架荷载开关（`kind: 'line'`；自重箭头也属于框架层）。 */
  setShowFrameLoads(value) {
    return this.setLoadVisibility({ frame: Boolean(value) })
  },

  /** 面荷载开关（`kind: 'surface'`）。 */
  setShowSurfaceLoads(value) {
    return this.setLoadVisibility({ surface: Boolean(value) })
  },

  /**
   * 荷载箭头总开关的**兼容入口**（设置页仍用它）。
   *
   * P304 起真正的状态是三个分类开关；这里一次写三个，保证"总开关打开 =
   * 三类都画、关掉 = 三类都不画"，不会留下"总开关开着但某一类被别处关掉"
   * 的半开状态。
   */
  setShowLoads(value) {
    const on = Boolean(value)
    return this.setLoadVisibility({ point: on, frame: on, surface: on })
  },

  /**
   * 荷载显示当前应展开的**样式**：选中值优先，无效/未选回落到第一条样式。
   *
   * `'all'` 原样返回（全部样式）；文档没有样式时返回 `null`。这里**不写回**
   * 任何字段：回退是显示层的默认值，不是"用户选了样式"。
   *
   * @returns {number|'all'|null}
   */
  loadDisplayPatternOf() {
    return resolveLoadPatternSelection(this.document, this.loadDisplayPatternId)
  },

  /** 荷载方向过滤（P304）：白名单外的值忽略，同值不 emit。 */
  setLoadDirectionFilter(value) {
    if (!isLoadDirectionFilter(value)) return false
    if (this.loadDirectionFilter === value) return false
    this.loadDirectionFilter = value
    this.persistDisplay()
    this.emit()
    return true
  },

  setShowLabels(value) {
    this.showLabels = Boolean(value)
    this.persistDisplay()
    this.emit()
  },

  setShowSupports(value) {
    this.showSupports = Boolean(value)
    this.persistDisplay()
    this.emit()
  },

  setShowReleases(value) {
    const next = Boolean(value)
    if (this.showReleases === next) return false
    this.showReleases = next
    this.persistDisplay()
    this.emit()
    return true
  },

  setShowGrid(value) {
    this.showGrid = Boolean(value)
    this.persistDisplay()
    this.emit()
  },

  /**
   * 全局「显示轴线」开关（ADR-0070 M1）。
   *
   * 纯视图偏好：默认开、进 localStorage、同值不 emit。逐轴 `visible` 是文档
   * 字段，这里**不碰文档**——关掉全局开关只是不画，重新打开后逐轴状态原样。
   *
   * @param {unknown} value
   * @returns {boolean} 状态是否真的变了
   */
  setShowAxes(value) {
    const next = Boolean(value)
    if (this.showAxes === next) return false
    this.showAxes = next
    this.persistDisplay()
    this.emit()
    return true
  },

  /**
   * 全局「显示参照」开关（DXF / DWG 只读显示层）。
   *
   * 纯视图偏好：默认开、进 localStorage、同值不 emit。逐条显隐是参照清单里
   * 的字段（`references.json`），这里**不碰清单**——关掉只是不画，重新打开
   * 后逐条状态原样。参照不参与拾取 / 派生 / 求解。
   *
   * @param {unknown} value
   * @returns {boolean} 状态是否真的变了
   */
  setShowReferences(value) {
    const next = value !== false
    if ((this.showReferences !== false) === next) return false
    this.showReferences = next
    this.persistDisplay()
    this.emit()
    return true
  },

  /**
   * 对象捕捉总开关（2026-12-05）：关闭后视口回到原来的射线拾取、不画标记。
   *
   * 与显示开关一样是纯视图状态：默认开、进 `localStorage`、同值不 emit。
   *
   * @param {unknown} value
   * @returns {boolean} 状态是否真的变了（命令据此决定要不要回执）
   */
  setSnapEnabled(value) {
    const next = Boolean(value)
    if (this.snapEnabled === next) return false
    this.snapEnabled = next
    this.persistDisplay()
    this.emit()
    return true
  },

  /** 网格吸附开关（默认关；开启后绘制落点按 `snapGridSpacing` 取整）。 */
  setSnapGrid(value) {
    const next = Boolean(value)
    if (this.snapGrid === next) return false
    this.snapGrid = next
    this.persistDisplay()
    this.emit()
    return true
  },

  /**
   * 捕捉半径（CSS px）：交给 `normalizeSnapRadius` clamp 到 5–30。
   *
   * 设置页只给 5 / 10 / 20 三档，但 store/命令入口仍接受任意合法值——旧偏好
   * 或脚本不该因为"不是预设档位"被静默改回默认。
   */
  setSnapRadius(value) {
    const next = normalizeSnapRadius(value)
    if (this.snapRadius === next) return false
    this.snapRadius = next
    this.persistDisplay()
    this.emit()
    return true
  },

  /** 网格间距（米）：只认 0.1 / 1，其它值回落默认 1。 */
  setSnapGridSpacing(value) {
    const next = normalizeSnapGridSpacing(value)
    if (this.snapGridSpacing === next) return false
    this.snapGridSpacing = next
    this.persistDisplay()
    this.emit()
    return true
  },

  /**
   * 逐类型捕捉开关（端点 / 节点 / 中点）。
   *
   * `snapKinds` 存数组（可读、可持久化），顺序固定为 `SNAP_GEOMETRY_KINDS`，
   * 这样设置页/命令按钮不会因为 Set 迭代顺序在刷新后换位。未知类型忽略。
   *
   * @param {string} kind
   * @param {unknown} enabled
   * @returns {boolean} 是否真的变了
   */
  setSnapKind(kind, enabled) {
    if (!SNAP_GEOMETRY_KINDS.includes(kind)) return false
    const current = normalizeSnapKinds(this.snapKinds)
    const nextSet = new Set(current)
    if (enabled === true) nextSet.add(kind)
    else nextSet.delete(kind)
    const next = SNAP_GEOMETRY_KINDS.filter((entry) => nextSet.has(entry))
    if (next.length === current.length && next.every((entry, index) => entry === current[index])) {
      return false
    }
    this.snapKinds = next
    this.persistDisplay()
    this.emit()
    return true
  },

  /** 反转一个类型的捕捉开关（功能区按钮用）。 */
  toggleSnapKind(kind) {
    const current = normalizeSnapKinds(this.snapKinds)
    return this.setSnapKind(kind, !current.includes(kind))
  },

  setShowGravity(value) {
    this.showGravity = Boolean(value)
    this.persistDisplay()
    this.emit()
  },

  /**
   * 切换模型着色方式（P153；纯视图状态）。
   *
   * 非法值直接忽略（不写坏偏好）；同一值不 emit——设置下拉、视图命令与
   * 未来快捷键都会调它，重复重建 10 万构件没有意义。
   */
  setColorMode(mode) {
    if (!isColorMode(mode)) return
    if (this.colorMode === mode) return
    this.colorMode = mode
    this.persistDisplay()
    this.emit()
  },

  /**
   * 旧「按组着色」开关命令的等价委托（P7.3 → P153）。
   *
   * 语义保持不变：开 = 按分组，关 = 默认。非 group 的模式下"关"回到默认
   * 而不是保留原模式——旧命令只有两态，不能猜用户想回到哪种模式。
   */
  setColorByGroup(value) {
    this.setColorMode(Boolean(value) ? 'group' : 'default')
  },

  /** 把当前显示偏好写进 `localStorage`（写失败静默：偏好不是数据）。 */
  persistDisplay() {
    displayPersistence.save({
      displayMode: this.displayMode,
      showNodes: this.showNodes,
      surfaceDisplayMode: this.surfaceDisplayMode,
      solidDisplayMode: this.solidDisplayMode,
      showPointLoads: this.showPointLoads,
      showFrameLoads: this.showFrameLoads,
      showSurfaceLoads: this.showSurfaceLoads,
      loadDirectionFilter: this.loadDirectionFilter,
      showGravity: this.showGravity,
      showLabels: this.showLabels,
      showSupports: this.showSupports,
      showReleases: this.showReleases,
      showGrid: this.showGrid,
      showAxes: this.showAxes,
      showReferences: this.showReferences,
      showNodeLocalAxes: this.showNodeLocalAxes,
      showFrameLocalAxes: this.showFrameLocalAxes,
      showSurfaceLocalAxes: this.showSurfaceLocalAxes,
      showSolidLocalAxes: this.showSolidLocalAxes,
      snapEnabled: this.snapEnabled,
      snapGrid: this.snapGrid,
      snapRadius: this.snapRadius,
      snapGridSpacing: this.snapGridSpacing,
      snapKinds: this.snapKinds,
      colorMode: this.colorMode,
      deformationScaleMode: this.deformationScaleMode,
      scale: this.scale,
      projection: this.projection,
    })
  },

  /**
   * 切换结果视图（纯视图状态，**不求解**）。
   *
   * 切到需要结果的视图（变形 / 内力 / 应力 / 振型）但当前**没有可用结果**时，
   * 不发任何请求，只通过注入的 `resultNotice` 提示去「分析」页点求解——用户
   * 裁决：永远不懒求解。切回 `none`（原始模型）什么都不做：原始模型本来就不
   * 依赖结果。
   *
   * 有结果时照常落地，同样不求解（结果由 `/api/solve` 或工作台广播落地，
   * 视图切换只是"看哪一张图"）。
   *
   * @param {string} view
   * @returns {void}
   */
  setResultView(view) {
    if (!VIEWS.has(view)) return
    // 通用结果云图：没选过 provider 时自动挑第一个已注册的（注册表顺序），
    // 否则用户会点进一个"未选择提供者"的空视图。没有任何 provider 时保持
    // null——视口据此显示可操作提示（去启用对应插件）。
    if (view === 'resultColor' && this.resultColorProviderId === null) {
      const first = listResultColorProviders()[0]
      if (first !== undefined) this.resultColorProviderId = first.id
    }
    this.resultView = view
    // 框架应力按工况现取（读 `/api/struct/frame-stress`）。请求在后台跑，
    // 失败写 `frameStressError`；视图切换本身仍然同步生效（与其它视图一致）。
    if (view === 'frameStress') void this.ensureFrameStress()
    if (resultViewNeedsSolution(view) && !this.hasAvailableResult(view)) {
      try {
        resultNotice(this.resultUnavailableReason(view) ?? t('struct.result.need-solve'))
      } catch (error) {
        // 提示通道是界面增强：它坏了不能影响视图切换本身。
        console.warn('[bio-demo] 结果视图提示失败', error)
      }
    }
    this.emit()
  },

  /**
   * 通用结果云图的基础输入上下文（交给 provider 判定结果是否过期）。
   *
   * `documentGuid` 优先取工作台文档（`/api/struct/state`），退化到本次求解响应
   * 自带的文档摘要；`inputHash` 只用**求解结果**的哈希（钢结果就是按它绑定）。
   * 两者任一缺失时不猜：provider 拿到的是 `null`，按"无法判定"返回 null，
   * 不拿旧值着色。
   *
   * @returns {{documentGuid:string|null, inputHash:string|null, caseName:string|null}}
   */
  resultColorContext() {
    const documentGuid =
      typeof this.document?.guid === 'string' && this.document.guid !== ''
        ? this.document.guid
        : typeof this.solution?.document?.guid === 'string' && this.solution.document.guid !== ''
          ? this.solution.document.guid
          : null
    const inputHash =
      typeof this.solution?.inputHash === 'string' && this.solution.inputHash !== ''
        ? this.solution.inputHash
        : null
    return {
      documentGuid,
      inputHash,
      caseName: typeof this.caseName === 'string' ? this.caseName : null,
    }
  },

  /**
   * 当前 provider 的归一化云图数据；没有 provider / 无结果 / 已过期 → `null`。
   *
   * 只读：不请求、不缓存（provider 自己缓存异步数据）。视口每次 `sync` 问一次。
   *
   * @returns {ReturnType<typeof resolveResultColorPayload>}
   */
  resultColorPayload() {
    const provider = getResultColorProvider(this.resultColorProviderId)
    if (provider === null) return null
    return resolveResultColorPayload(provider, this.resultColorContext())
  },

  /**
   * 选中通用结果云图的 provider。
   *
   * - `null` = 取消选择；若当前正看 `resultColor` 则同时回到原始模型视图
   *   （没有 provider 的云图没有可画的东西）；
   * - 未注册的 id 直接忽略（返回 false）：跨插件调用不信任输入，也不落到
   *   一个"看起来切了、其实没有数据源"的状态。
   *
   * @param {string|null} id
   * @returns {boolean} 是否真的改了状态（没改不 emit，不白重建一帧）
   */
  setResultColorProvider(id) {
    const next = typeof id === 'string' && id !== '' ? id : null
    if (next !== null && getResultColorProvider(next) === null) return false
    if (this.resultColorProviderId === next) return false
    this.resultColorProviderId = next
    if (next === null && this.resultView === 'resultColor') this.resultView = 'none'
    this.emit()
    return true
  },

  /**
   * 「还原视图」（P304，视图页大按钮 / F4）：清掉**所有附加信息**，只留原始结构。
   *
   * 清什么：
   *  - 结果视图 → `none`（变形 / 内力图 / 云图 / 振型 / 屈曲 / 时程一起离场）；
   *  - 荷载显示 → 点 / 框架 / 面三个开关全关（自重箭头也关）；
   *  - 附加叠加 → 信息标签 / 原始构形关、变形着色回 `|u|`、框架应力分量回默认；
   *  - 视口过滤 → 隐藏构件集合清空（回到"整栋结构都可见"）；
   *  - 步/阶 → 第 1 步 / 第 1 阶。
   *
   * **不清什么**：求解结果本身（`solution` 及派生的 `modal` / `buckling`）是
   * 模型数据，不是"附加显示"；选择（`selection` /
   * `selectedMembers`）也不动——"还原视图"只还原画面，不改变"我选了谁"。
   * 相机不动（见 `viewportCommands.resetView`，F4 也不 fit）。
   *
   * 一次 emit：逐项调用 setter 会触发多次重画（10 万构件场景下是秒级 × N）。
   *
   * @param {{fitCamera?: boolean}|undefined} [options]
   *   `fitCamera: true` 时额外请求视口把相机 fit all（解锁删结果、求解收尾
   *   这类**程序触发**的还原没有视口实例，见 `viewResetRevision`）；手动
   *   「还原视图」命令不传这个选项，相机保持不动。
   * @returns {boolean} 是否真的改了状态（没改就不 emit，不白重建一帧）
   */
  resetViewExtras(options) {
    const fitCamera = options !== null && typeof options === 'object' && options.fitCamera === true
    const changed = clearViewExtrasState(this)
    if (fitCamera) requestViewCameraFit(this)
    if (!changed && !fitCamera) return false
    this.persistDisplay()
    this.emit()
    return true
  },

  /**
   * 当前是否有这个视图可用的结果。
   *
   * 「可用」按视口真正会画的判据：
   *  - `none` 永远可用（原始模型不需要结果）；
   *  - 变形：当前工况的模态/屈曲、时程帧或静力位移任一可用；
   *  - 内力 / 应力等：当前工况有静力类结果（或组合）。
   *
   * @param {string} [view] 默认当前视图
   * @returns {boolean}
   */
  hasAvailableResult(view = this.resultView) {
    if (view === 'none') return true
    if (view === 'resultColor') {
      // 有 provider 且它**当前**给得出与本次求解匹配的数据才算可用；过期 /
      // 未验算 / 没有 provider 都算不可用（提示通道据此指路，不画假云图）。
      return this.resultColorPayload() !== null
    }
    const responseSpectrum = this.activeResponseSpectrum()
    const envelope = this.activeEnvelope()
    if (view === 'frameStress') {
      // 框架应力只来自静力类 `cases` / combinations；模态 / 屈曲 / 时程没有
      // 端力，不能算"可用"。
      // 反应谱 / 组合包络按 ADR-0075 不提供应力（含 von Mises）。
      if (responseSpectrum !== null || envelope !== null) return false
      return this.solution !== null && this.activeCase() !== null
    }
    if (view === 'deformation') {
      // 模态/屈曲、时程、静力（含非线性）都在同一个变形视图里按当前工况选择。
      if (this.solution === null) return false
      // 独立反应谱工况没有带符号变形（ADR-0075）：不画缩放变形。
      if (responseSpectrum !== null) return false
      const modeKind = this.activeModeKind()
      if (modeKind !== null) {
        // `modeCount > 0` 只说明有频率/因子；`modesOmitted` 时没有可画振型，
        // 必须按同一份可用性判据（与结果步下拉 / 视口共用）判定。
        return modeSourceAvailability(this.activeModeData(), modeKind) === null
      }
      if (envelope !== null) {
        // 组合包络的变形用 governing 支（逐分量取最不利）。
        return isRecord(envelope.governing) && envelope.governing.displacements !== undefined
      }
      return this.activeCase() !== null || this.timeHistoryFrames() !== null
    }
    // 反应谱 / 组合包络不提供应力（ADR-0075 §3/§4）。
    if (view === 'stress' && (responseSpectrum !== null || envelope !== null)) return false
    return this.solution !== null && this.activeCase() !== null
  },

  /**
   * 视图不可用的**具体原因**（只对 ADR-0075 的反应谱 / 组合包络给出；
   * 其它情况返回 `null`，由调用方退回通用的「先求解」提示）。
   *
   * @param {string} [view]
   * @returns {string|null}
   */
  resultUnavailableReason(view = this.resultView) {
    if (view === 'deformation') {
      const modeKind = this.activeModeKind()
      if (modeKind !== null) {
        const reason = modeSourceAvailability(this.activeModeData(), modeKind)
        if (reason !== null) return reason
      }
    }
    const responseSpectrum = this.activeResponseSpectrum()
    const envelope = this.activeEnvelope()
    if (responseSpectrum !== null) {
      if (view === 'deformation') return t('struct.result.reason.response-spectrum-no-deformation')
      if (view === 'stress' || view === 'frameStress') {
        return t('struct.result.reason.response-spectrum-no-stress')
      }
      if (isForceView(view)) return t('struct.viewport.spectrum.no-force-diagram')
    }
    if (envelope !== null && (view === 'stress' || view === 'frameStress')) {
      return t('struct.result.reason.envelope-no-stress')
    }
    return null
  },

  /**
   * 落地当前工况的模态显示槽（来自 `cases[name].modal`）。
   *
   * 畸形输入收敛成 `null`（= 没有模态数据），而不是把坏对象留在 store 里让
   * 视口逐字段猜。阶次在数据换代后可能越界：这里同步回退到第 1 阶，但**不
   * emit**——调用方随后本来就会 emit 一次，避免同一份数据触发两轮重建。
   *
   * @param {unknown} modal
   */
  setModal(modal) {
    this.modal = normalizeModal(modal)
    const count = modeCount(this.modal)
    if (count > 0 && this.modeOrder > count) this.modeOrder = 1
  },

  /**
   * 落地当前工况的屈曲显示槽（来自 `cases[name].buckling`，含因子与模态）。
   *
   * @param {unknown} buckling
   */
  setBuckling(buckling) {
    this.buckling = normalizeBuckling(buckling)
    const count = modeCount(this.buckling)
    if (count > 0 && this.modeOrder > count) this.modeOrder = 1
  },

  /**
   * 当前工况的原始结果条目（`cases[name]`；组合不属于 cases，返回 `null`）。
   */
  caseOutcomeOf(name = this.caseName) {
    if (!isRecord(this.solution?.cases)) return null
    if (typeof name !== 'string' || name === '') return null
    const entry = this.solution.cases[name]
    return isRecord(entry) ? entry : null
  },

  /**
   * 当前工况/组合的**组合结果**（`solution.combinations[name]`；不是组合时 `null`）。
   */
  combinationOutcomeOf(name = this.caseName) {
    if (!isRecord(this.solution?.combinations)) return null
    if (typeof name !== 'string' || name === '') return null
    const entry = this.solution.combinations[name]
    return isRecord(entry) ? entry : null
  },

  /**
   * 当前工况的**反应谱结果**（`cases[name].responseSpectrum`；不是反应谱时 `null`）。
   */
  activeResponseSpectrum() {
    return responseSpectrumOfOutcome(this.caseOutcomeOf())
  },

  /**
   * 当前组合的**包络结果**（`combinations[name].kind === 'envelope'`；否则 `null`）。
   */
  activeEnvelope() {
    return envelopeOfOutcome(this.combinationOutcomeOf())
  },

  /**
   * 当前结果由哪一种模态源提供：`'modal'` / `'buckling'` / `null`。
   *
   * 只看当前工况的 `cases[name].kind`；模态/屈曲/静力都来自同一个判别联合。
   * 模态与屈曲共用变形视图，视口只按这个来源决定画哪种图。
   *
   * @returns {'modal'|'buckling'|null}
   */
  activeModeKind() {
    const entry = this.caseOutcomeOf()
    if (entry?.kind === 'modal') return 'modal'
    if (entry?.kind === 'buckling') return 'buckling'
    return null
  },

  /**
   * 当前工况的非线性逐荷载步结果（没有时 `null`）。
   *
   * 只读当前工况 `cases[name]` 的 `stepHistory`；切换工况不能沿用上一条路径。
   */
  activeNonlinearSteps() {
    const entry = this.caseOutcomeOf()
    if (entry === null || entry.kind !== 'nonlinear') return null
    return isRecord(entry.stepHistory) ? entry.stepHistory : null
  },

  /** 当前模态源的归一化结果（没有时 `null`）。 */
  activeModeData() {
    const kind = this.activeModeKind()
    if (kind === 'modal') return this.modal
    if (kind === 'buckling') return this.buckling
    return null
  },

  /**
   * 按当前工况同步显示槽 `modal` / `buckling`（它们只是派生视图状态）。
   */
  syncCaseModeResults() {
    const entry = this.caseOutcomeOf()
    this.setModal(entry?.kind === 'modal' ? entry.modal : null)
    this.setBuckling(entry?.kind === 'buckling' ? entry.buckling : null)
  },

  /**
   * 切换振型阶次。**非法值直接忽略**，同一值重复设置不 emit（与显示模式
   * 同一取舍：下拉与脚本可能都调它，重复重建振型图没有意义）。
   *
   * 越界（`modeOrder > 阶次数`）回退到第 1 阶：模态结果换了一份、阶次变少时，
   * 用户需要看到一个**确定存在**的振型，而不是空画布。
   *
   * @param {number} order 1 起的整数
   */
  setModeOrder(order) {
    if (!Number.isInteger(order) || order < 1) return
    const count = modeCount(this.activeModeData())
    const next = count > 0 && order > count ? 1 : order
    if (this.modeOrder === next) return
    this.modeOrder = next
    this.emit()
  },

  /**
   * 切换变形着色模式（合位移 / Ux / Uy / Uz）。
   *
   * 非法值直接忽略（不写坏状态、不让视口去猜）；同一值重复设置不 emit——
   * 设置下拉与未来的快捷键会都调它，重复重建变形图没有意义。
   */
  setDeformationContour(mode) {
    if (!isContourMode(mode)) return
    if (this.deformationContour === mode) return
    this.deformationContour = mode
    this.emit()
  },

  /**
   * 当前**实际生效**的变形放大倍数。
   *
   * 自适应（默认）公式：
   *
   *   `clamp(0.08 × 包围盒对角线 / 最大结点位移 |u|, 1, 1000)`
   *
   * 取包围盒对角线的 **8%** 作为"看得清的变形幅度"：与振型归一化的目标
   * 幅度（`extent × 0.12`）同一量级，但略小——变形图还要同时显示原构形。
   * 下限 1 表示**不把真实位移再缩小**（自适应只放大、不缩小）；上限 1000
   * 防止最大位移接近 0 时算出天文数字把模型放大到相机裁剪面外。
   *
   * 没有几何 / 没有结果 / 最大位移为 0 或非有限值 → 1（真实位移）：
   * 宁可显示"没放大"，也不编造一个倍数。
   *
   * 用户指定模式直接返回 `scale`（坏值回落 1）。
   *
   * @returns {number}
   */
  effectiveDeformationScale() {
    if (this.deformationScaleMode !== 'custom') {
      const diagonal = boundingDiagonal(this.geometry)
      const max = this.maxDisplacement()
      // `maxDisplacement` 按 mm 报，公式按 SI 米算；换算只在这里做一次。
      const maxMetres = max === null ? Number.NaN : max.millimetres / 1000
      if (!(diagonal > 0) || !Number.isFinite(maxMetres) || !(maxMetres > 0)) return 1
      const raw = (0.08 * diagonal) / maxMetres
      return Math.min(1000, Math.max(1, raw))
    }
    const custom = Number(this.scale)
    return Number.isFinite(custom) && custom > 0 ? custom : 1
  },

  setInactiveMembers(ids) {
    this.inactiveMemberIds = Array.isArray(ids) ? [...ids] : []
    this.emit()
  },

  /**
   * 记录最近一次隐藏/隔离的实际对象（`Shift+H` 恢复目标）。
   *
   * 只写视图历史、不 emit：隐藏集合本身的写入已经由调用方走 `setHidden*`
   * 触发渲染/广播；这两个字段不参与绘制。
   */
  recordLastHidden({ members = [], nodes = [], axes = [] } = {}) {
    const memberIds = normalizeMemberIds(members)
    const nodeIds = normalizeMemberIds(nodes)
    const axisIds = normalizeMemberIds(axes)
    if (
      sameMemberIds(this.lastHiddenMemberIds, memberIds) &&
      sameMemberIds(this.lastHiddenJointIds, nodeIds) &&
      sameMemberIds(this.lastHiddenAxisIds, axisIds)
    ) {
      return
    }
    this.lastHiddenMemberIds = memberIds
    this.lastHiddenJointIds = nodeIds
    this.lastHiddenAxisIds = axisIds
    // 功能区「显示上次隐藏」的 enabled 读这份历史；不 emit 会停在禁用态。
    this.emit()
  },

  /** 清掉上次隐藏记录（显示全部 / 恢复后）。 */
  clearLastHidden() {
    if (
      this.lastHiddenMemberIds.size === 0 &&
      this.lastHiddenJointIds.size === 0 &&
      this.lastHiddenAxisIds.size === 0
    ) {
      return
    }
    this.lastHiddenMemberIds = new Set()
    this.lastHiddenJointIds = new Set()
    this.lastHiddenAxisIds = new Set()
    this.emit()
  },

  /** 上次隐藏记录的只读引用（命令与视口快捷键共用）。 */
  lastHiddenSnapshot() {
    return {
      members: this.lastHiddenMemberIds,
      nodes: this.lastHiddenJointIds,
      axes: this.lastHiddenAxisIds,
    }
  },

  /**
   * 写隐藏集合（「隐藏选中 / 显示上次隐藏」的唯一写入口）。
   *
   * 接受任意可迭代的 id（命令传 `hideMembers()` / `showMembers()` 算出的新
   * 集合，刷新几何传 `pruneHiddenMembers()` 的结果），由 `normalizeMemberIds`
   * 收敛为 `Set<number>`。**同一个集合不 emit**：命令与快捷键会重复写同一个
   * 状态，重复重建 10 万构件的线框没有意义。
   *
   * @param {unknown} ids
   * @returns {boolean} 是否真的变了（变了才 emit）
   */
  setHiddenMembers(ids) {
    const next = normalizeMemberIds(ids)
    if (sameMemberIds(this.hiddenMemberIds, next)) return false
    this.hiddenMemberIds = next
    this.afterVisibilityChange()
    return true
  },

  /**
   * 写瞬时隐藏节点集合（joint id），与 `setHiddenMembers` 同一层、同一口径。
   *
   * 传入完整新集合；坏 id 由 `normalizeMemberIds` 丢弃。隐藏后节点从选择集
   * 里移除，视口、框选、模型树/命令的选择都按同一可见性口径过滤。
   *
   * @param {unknown} ids
   * @returns {boolean} 是否真的变了（变了才 emit）
   */
  setHiddenJoints(ids) {
    const next = normalizeMemberIds(ids)
    if (sameMemberIds(this.hiddenJointIds, next)) return false
    this.hiddenJointIds = next
    this.afterVisibilityChange()
    return true
  },

  /**
   * 视图隐藏轴线集合（「隐藏选中 / 显示上次隐藏 / 显示全部」的写入口）。
   *
   * 与 `setHiddenMembers` 同一层、同一口径：瞬态视图状态，不进文档 / undo /
   * localStorage。视图隐藏的轴线不画、也不可拾取；逐轴 `visible` 仍由 PATCH
   * 写文档（那是另一条语义：跨刷新 / 跨设备保留的文档状态）。
   *
   * @param {unknown} ids 轴线 id 集合（坏值由 `normalizeMemberIds` 丢弃）
   * @returns {boolean} 集合是否真的变了
   */
  setHiddenAxes(ids) {
    const next = normalizeMemberIds(ids)
    if (sameMemberIds(this.hiddenAxisIds, next)) return false
    this.hiddenAxisIds = next
    this.afterVisibilityChange()
    return true
  },

  /**
   * 当前**不可见**的构件 id（显式隐藏 ∪ 整类显示模式隐藏）。
   *
   * 点选 / 框选 / 模型树 / 命令选择都读这一份；不要各自按模式再算一遍。
   */
  hiddenMembersForView() {
    return combinedHiddenMemberIds(this.hiddenMemberIds, {
      document: this.document,
      geometry: this.geometry,
      displayMode: this.displayMode,
      surfaceDisplayMode: this.surfaceDisplayMode,
      solidDisplayMode: this.solidDisplayMode,
    })
  },

  /** 视口可见性快照（跨包广播 / 选择过滤用）。 */
  visibilitySnapshot() {
    return {
      hiddenMembers: [...this.hiddenMembersForView()],
      hiddenNodes: [...normalizeMemberIds(this.hiddenJointIds)],
      // 视图隐藏的轴线（不含逐轴 `visible=false`：那是文档字段，工作台可读文档）。
      hiddenAxes: [...normalizeMemberIds(this.hiddenAxisIds)],
      showAxes: this.showAxes !== false,
      showNodes: this.showNodes !== false,
      displayMode: this.displayMode,
      surfaceDisplayMode: this.surfaceDisplayMode,
      solidDisplayMode: this.solidDisplayMode,
    }
  },

  /**
   * 把已经不可见的对象**移出选择**（P339 用户裁决：隐藏后取消已选）。
   *
   * 只改选择集合，不 emit / 不广播（调用方 `afterVisibilityChange` 统一做一次，
   * 避免隐藏一次触发两条选择事件）。v7 连接也是 `members` 的一员，隐藏后同样
   * 移出 `selectedLink`；支座 / 编组不是可隐藏对象，保持原样。
   *
   * @returns {boolean} 选择是否真的被裁剪
   */
  pruneSelectionForVisibility() {
    const hidden = this.hiddenMembersForView()
    const hiddenNodes = normalizeMemberIds(this.hiddenJointIds)
    const members = this.selectedMembers.filter((id) => !hidden.has(id))
    const nodes =
      this.showNodes === false
        ? []
        : this.selectedNodes.filter((id) => !hiddenNodes.has(id))
    // 轴线：视图隐藏集合 ∪ 文档逐轴 visible=false 都不可选；快照没到时不裁。
    const hiddenAxes = normalizeMemberIds(this.hiddenAxisIds)
    const visibleAxes = new Set()
    if (Array.isArray(this.axesGeometry)) {
      for (const geometry of this.axesGeometry) {
        if (geometry !== null && typeof geometry === 'object' && geometry.visible !== false) {
          visibleAxes.add(geometry.id)
        }
      }
    }
    const previousAxes = Array.isArray(this.selectedAxisIds) ? this.selectedAxisIds : []
    const axes = Array.isArray(this.axesGeometry)
      ? previousAxes.filter((id) => visibleAxes.has(id) && !hiddenAxes.has(id))
      : previousAxes
    const previousLink = this.selectedLink
    const link =
      previousLink !== null && previousLink !== undefined && !hidden.has(previousLink)
        ? previousLink
        : null
    if (
      sameIdList(this.selectedMembers, members) &&
      sameIdList(this.selectedNodes, nodes) &&
      sameIdList(previousAxes, axes) &&
      previousLink === link
    ) {
      return false
    }
    this.selectedMembers = members
    this.selectedNodes = nodes
    this.selectedAxisIds = axes
    this.selectedLink = link
    const primaryMember = members.at(-1)
    const primaryNode = nodes.at(-1)
    const primaryAxis = axes.at(-1)
    if (primaryMember !== undefined) {
      this.selection = primaryMember
      this.selectionRef = { kind: 'member', id: primaryMember }
    } else if (primaryNode !== undefined) {
      this.selection = primaryNode
      this.selectionRef = { kind: 'node', id: primaryNode }
    } else if (primaryAxis !== undefined) {
      this.selection = null
      this.selectionRef = { kind: 'axis', id: primaryAxis }
    } else if (link !== null) {
      this.selection = null
      this.selectionRef = { kind: 'link', id: link }
    } else if (
      this.selectionRef?.kind === 'member' ||
      this.selectionRef?.kind === 'node' ||
      this.selectionRef?.kind === 'axis' ||
      this.selectionRef?.kind === 'link'
    ) {
      this.selection = null
      this.selectionRef = null
    }
    return true
  },

  /**
   * 可见性变化后的统一收尾：裁剪选择 → emit → 广播可见性 → 选择真的变了再
   * 广播一次选择。
   *
   * "先裁剪再广播"保证工作台/树/表收到可见性时，选择集合已经不含隐藏对象，
   * 不会出现"树里先看到选中、下一帧又消失"的闪动。
   */
  afterVisibilityChange() {
    const pruned = this.pruneSelectionForVisibility()
    this.emit()
    broadcastVisibilityChanged(this.visibilitySnapshot())
    if (pruned) broadcastSelectionChanged()
  },

  setStatus(text) {
    this.status = text
  },

  /**
   * 当前工况/组合的静力类结果（模态/屈曲/时程/反应谱没有平铺位移，返回 `null`）。
   *
   * 组合包络（`kind === 'envelope'`）返回 `governing`（逐分量取最不利的一支），
   * 用于变形 / 内力图；min / max 的完整包络由 `activeEnvelope()` 提供。
   * 独立反应谱工况没有带符号变形，返回 `null`（不把正幅值伪装成协调变形）。
   */
  activeCase() {
    if (!this.solution) return null
    const entry = this.caseOutcomeOf()
    if (entry !== null && isStaticLikeOutcome(entry)) return entry
    const combination = this.combinationOutcomeOf()
    if (combination === null) return null
    if (combination.kind === 'envelope') {
      return isRecord(combination.governing) ? combination.governing : null
    }
    return combination
  },

  /**
   * 当前工况类型（`linear-static` / `time-history` / `modal` …）。
   *
   * 来源是**文档**（`document.loadCases`），不是求解响应：响应里没有工况声明，
   * 只有结果。没有文档 / 找不到该工况时返回 `null`。
   *
   * @param {string} [name] 默认当前工况
   * @returns {string | null}
   */
  caseTypeOf(name = this.caseName) {
    if (typeof name !== 'string' || name === '') return null
    const cases = this.document?.loadCases
    if (Array.isArray(cases)) {
      for (const loadCase of cases) {
        if (isRecord(loadCase) && loadCase.name === name) {
          // 文档条目缺 `type`（旧文档 / 手写夹具）时不要提前返回 null：继续按
          // 结果条目的 kind 回退，否则类型判断与结果本身脱节。
          if (typeof loadCase.type === 'string' && loadCase.type !== '') return loadCase.type
        }
      }
    }
    // 文档还没到/找不到时，按当前结果条目的 `kind` 映射（同一份每工况结果）；
    // 组合没有 kind，按未知（终态）处理。
    const kind = this.caseOutcomeOf(name)?.kind
    if (kind === 'modal') return 'modal'
    if (kind === 'buckling') return 'buckling'
    if (kind === 'time-history') return 'time-history'
    if (kind === 'response-spectrum') return 'response-spectrum'
    if (kind === 'nonlinear') return 'nonlinear-static'
    if (kind === 'p-delta') return 'p-delta'
    if (kind === 'arc-length') return 'arc-length'
    if (kind === 'static') return 'linear-static'
    // 独立组合：含 RSA 的 linear-add 组合是包络结果（ADR-0075）。
    if (this.combinationOutcomeOf(name)?.kind === 'envelope') return 'envelope'
    return null
  },

  /** 当前工况的时程历史（没有时 `null`）。 */
  activeTimeHistory() {
    const entry = this.caseOutcomeOf()
    if (entry === null || entry.kind !== 'time-history') return null
    return isRecord(entry.timeHistory) ? entry.timeHistory : null
  },

  /** 当前时程历史里可画的位移帧（没有 / 被截断时 `null`）。 */
  timeHistoryFrames() {
    return timeHistoryFramesOf(this.activeTimeHistory())
  },

  /** 步 / 阶次下拉的可用性（选项数、禁用原因、单步限制说明）。 */
  stepAvailability() {
    return stepAvailabilityOf({
      caseType: this.caseTypeOf(),
      timeHistory: this.activeTimeHistory(),
      modal: this.modal,
      buckling: this.buckling,
      nonlinearSteps: this.activeNonlinearSteps(),
      responseSpectrum: this.activeResponseSpectrum(),
    })
  },

  /**
   * 切结果步（时程帧号；静力/非线性只有 1）。
   *
   * 非法值、越界、没有可选项都直接忽略（与 `setModeOrder` 同一取舍：
   * 下拉与脚本可能都调它，写一个不存在的帧只会画出空画布）。
   *
   * @param {number} value 1 起的整数
   */
  setResultStep(value) {
    if (!Number.isInteger(value) || value < 1) return
    const availability = this.stepAvailability()
    if (availability.kind !== 'time' && availability.kind !== 'nonlinear') return
    const count = availability.count
    if (count <= 0) return
    const next = Math.min(value, count)
    if (this.resultStep === next) return
    this.resultStep = next
    this.emit()
  },

  /**
   * 当前要画的位移向量：
   *  - 时程工况 → 第 `resultStep` 帧；
   *  - 静力 / 非线性 → `cases[工况]` 的位移（非线性是末态）；
   *  - 没有结果 → `null`。
   *
   * 视口只认这一个入口：变形图、自动放大倍数、着色范围都从这里取，
   * 避免「下拉换了帧、放大倍数还按上一帧算」的两套口径。
   *
   * @returns {readonly number[] | null}
   */
  activeDisplacements() {
    const availability = this.stepAvailability()
    if (availability.kind === 'time') {
      const frames = this.timeHistoryFrames()
      if (frames === null) return null
      const index = Math.min(Math.max(this.resultStep, 1), frames.length) - 1
      return frames[index] ?? null
    }
    if (availability.kind === 'nonlinear') {
      const steps = this.activeNonlinearSteps()?.steps
      if (!Array.isArray(steps) || steps.length === 0) return null
      const index = Math.min(Math.max(this.resultStep, 1), steps.length) - 1
      return steps[index]?.displacements ?? null
    }
    return this.activeCase()?.displacements ?? null
  },

  /** 当前工况的最大结点位移（毫米）与其结点。 */
  maxDisplacement() {
    const displacements = this.activeDisplacements()
    const geometry = this.geometry
    if (!displacements || !geometry) return null
    const dofs = this.solution?.dofs ?? 6
    let max = 0
    let nodeId = null
    for (const node of geometry.nodes) {
      const offset = nodeOrderIndex(node) * dofs
      const magnitude = Math.hypot(
        displacements[offset] ?? 0,
        displacements[offset + 1] ?? 0,
        displacements[offset + 2] ?? 0,
      )
      if (magnitude > max) {
        max = magnitude
        nodeId = node.id
      }
    }
    return { millimetres: max * 1000, nodeId }
  },
}

/* ──────────────── 求解结果 / 施工阶段：跨包窗口事件 ──────────────── */

/**
 * 宿主完成一次求解后广播的结果（`/api/solve` 的响应体）。
 *
 * 为什么需要它：功能区「分析 → 求解」（以及 F5）的入口在
 * `bio-plugin-struct-workbench`，而视口的位移/反力来自 `/api/solve`。两个
 * 客户端插件互不依赖，宿主 `app.js` 在同一条链上（它同时持有桥接与视口），
 * 由它把响应原样广播过来，**避免为了刷新视口再求解一次**。
 *
 * 载荷与 `/api/solve` 同形状（`cases` / `dofs` / `provenance` / `elapsedMs`），
 * 这里**不重新解释**字段，只做"能不能安全落地"的检查。
 */
export const SOLVED_EVENT = 'bio:struct-solved'

/**
 * 宿主按需算出一条组合后广播的结果（`detail = { name, result }`）。
 *
 * 求解响应/快照只带工况；组合结果不在其中。宿主在用户选中某条组合时取回
 * 单条结果，再用该事件把它合并进视口的结果镜像。
 */
export const COMBINATION_RESULT_EVENT = 'bio:struct-combination-result'

/**
 * 工作台切换施工阶段后广播的未激活构件集合。
 *
 * 见 `bio-plugin-struct-workbench/client/store.js` 的同名常量：当前阶段是工作台
 * 的视图状态，视口需要它才能把后续阶段构件画成半透明幽灵；阶段语义（前 k
 * 阶段并集）只在工作台侧算一次，这里只接收构件 id。
 */
export const STAGE_INACTIVE_EVENT = 'bio:struct-stage-inactive-members'

/**
 * 工作台请求视口切换工况/组合（`detail = { caseName }`）。
 *
 * 为什么由工作台发、由视口 store 接收：工况选择器在**功能区**，它属于
 * `bio-plugin-struct-workbench`；而位移/内力/应力的「当前工况」在视口 store。
 * 两个客户端插件互不依赖（换 profile 可能只装一个），窗口事件是该仓库已有的
 * 跨包通道。
 */
export const SET_CASE_EVENT = 'bio:struct-set-case'

/**
 * 视口确认工况已切换（`detail = { caseName }`）。
 *
 * 工作台据此同步下拉按钮的当前值。之所以不直接复用 set-case 的载荷：
 * 视口可能拒绝/规整请求（例如名字不是字符串），**确认事件只由真正落地后
 * 的那次 setCase 发出**，两个方向不会互相回声。
 */
export const CASE_CHANGED_EVENT = 'bio:struct-case-changed'

/** 普通对象（数组/null 不算）。 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 视口选择变化广播（`detail = { members, nodes, primary }`）。
 *
 * 为什么需要跨包通道：属性面板 / 模型树 / 构件表在
 * `bio-plugin-struct-workbench`，而选择发生在结构视口；两个客户端插件互不
 * 依赖（换 profile 可能只装一个）。窗口事件是本仓库既有的跨包约定
 * （见 `SOLVED_EVENT` / `SET_CASE_EVENT`），这里沿用，不新增共享模块。
 *
 * 载荷只放**规范化的正整数 id 数组**：接收方据此重放选择，不需要知道
 * 视口内部状态。没有 `window`（Node 测试）时静默返回 false。
 *
 * @param {Window|undefined|null} targetWindow
 * @returns {boolean} 是否真的广播了
 */
export function broadcastSelectionChanged(targetWindow = globalThis.window) {
  if (targetWindow === null || targetWindow === undefined) return false
  if (typeof targetWindow.dispatchEvent !== 'function') return false
  if (typeof CustomEvent !== 'function') return false
  try {
    targetWindow.dispatchEvent(
      new CustomEvent(SELECTION_CHANGED_EVENT, {
        detail: {
          members: [...store.selectedMembers],
          nodes: [...store.selectedNodes],
          // 连接一条：接收方（工作台 store）据此把主选中设成 link。
          // 构件与结点（含孤立节点，其 id 就是 joint id）仍是主集合；
          // 支座没有独立选择（ADR-0057），不再广播 supports。
          links: store.selectedLink === null ? [] : [store.selectedLink],
          // 轴线选择（ADR-0070 M1）：与构件/结点互斥；接收方不认识的字段忽略。
          // 广播轴线时 members / nodes / links 都是空数组，工作台据此清掉自己的
          // 构件选择——"同一时刻只有一个主选中"在跨包边界同样成立。
          axes: Array.isArray(store.selectedAxisIds) ? [...store.selectedAxisIds] : [],
          primary: store.selectionRef === null ? null : { ...store.selectionRef },
        },
      }),
    )
    return true
  } catch (error) {
    // 广播失败不影响本地选择：属性面板最多晚一拍（下一次选择会再发）。
    console.warn('[bio-demo] 选择广播失败', error)
    return false
  }
}

/**
 * 视口可见性变化广播（P339，`detail = visibilitySnapshot()`）。
 *
 * 工作台（模型树 / 表格 / 命令）与视口是两个互不依赖的客户端插件；隐藏集合
 * 与整类显示模式只存在于视口 store，但"隐藏对象不可选中 / 隐藏后取消已选"
 * 必须在工作台侧也成立。载荷只放规范化后的 id 数组与布尔，不传 set/模式对象：
 * 接收方不需要知道视口内部实现。
 */
export const VISIBILITY_CHANGED_EVENT = 'bio:struct-visibility-changed'

/** 广播一次可见性快照；没有 window（Node 测试）时静默返回 false。 */
export function broadcastVisibilityChanged(
  snapshot = store.visibilitySnapshot(),
  targetWindow = globalThis.window,
) {
  if (targetWindow === null || targetWindow === undefined) return false
  if (typeof targetWindow.dispatchEvent !== 'function') return false
  if (typeof CustomEvent !== 'function') return false
  try {
    targetWindow.dispatchEvent(new CustomEvent(VISIBILITY_CHANGED_EVENT, { detail: snapshot }))
    return true
  } catch (error) {
    console.warn('[bio-demo] 可见性广播失败', error)
    return false
  }
}

/**
 * 视口确认选择变化（`detail = { members, nodes, primary }`）。
 *
 * 接收方是 `bio-plugin-struct-workbench` 的 store（属性/树/表据此显示
 * "已选 N 个"）。同一条事件也由树/表反向使用：它们调用 `store.select()`
 * 后，宿主不需要再广播一次（字段已在 store 里）。
 */
export const SELECTION_CHANGED_EVENT = 'bio:struct-selection-changed'

/**
 * 工作台 → 视口：请求在视口里选中某个对象（`detail = { kind, id }`）。
 *
 * 这是 `bio:struct-selection-changed` 的**反向通道**。树里点「梁 #2」原本只改
 * 工作台 store，视口的 `store.selection` 仍是空的，于是画布右键「删除构件」
 * 报"没有选中构件"——用户看到的是"树里选中了却删不掉"。
 *
 * 为什么补反向事件、而不是让视口去读工作台 store：两个客户端插件互不依赖
 * （换 profile 可能只装一个），视口插件没有可靠途径拿到对方实例；窗口事件
 * 是本仓库既有的跨包约定（同 `bio:struct-link-delete`）。反向事件落地后
 * 视口会再发一次 `bio:struct-selection-changed`，工作台按同一份快照重放
 * 选择——两个方向各自只有一条写入口，不会形成回环（`setViewportSelection`
 * 不再反向请求）。
 */
export const SELECT_REQUEST_EVENT = 'bio:struct-select-request'

/** 只有这些 kind 是视口能表示的选择；其它（截面/材料/工况…）不是几何选择。 */
const VIEWPORT_KINDS = new Set(['member', 'node', 'link'])

/**
 * 应用工作台发来的"选中某个对象"请求。
 *
 * 畸形载荷（缺 kind/id、id 非法）一律忽略并返回 false：跨包边界不信任输入，
 * 也不回退成"清空选择"——那会让树里点一下材料把画布已有选中抹掉。
 *
 * @param {{kind?: unknown, id?: unknown} | null | undefined} detail
 * @returns {boolean} 是否真的落地
 */
export function applySelectRequest(detail) {
  if (detail === null || typeof detail !== 'object') return false
  const kind = typeof detail.kind === 'string' ? detail.kind : undefined

  // 集合形态优先（工作台点「截面」要一次选中使用它的全部构件）。
  // `members`/`nodes` 同时给时按 replace 一次落地；主选中 = `id`（若给且
  // 在集合里，排到最后）否则 = 最后一个。
  if (Array.isArray(detail.members) || Array.isArray(detail.nodes)) {
    // P339：模型树/表格可能持有隐藏前的 id；视口只接受当前可见对象。
    const hidden = store.hiddenMembersForView()
    const members = normalizeSelectionIds(detail.members).filter((id) => !hidden.has(id))
    const hiddenNodes = normalizeMemberIds(store.hiddenJointIds)
    const nodes =
      store.showNodes === false
        ? []
        : normalizeSelectionIds(detail.nodes).filter((id) => !hiddenNodes.has(id))
    const id = Number(detail.id)
    const ordered =
      // 只选结点时不要把构件重排（主选中是结点，构件顺序没有意义，重排还会
      // 让表格/画布看到与请求不同的成员顺序）。
      kind !== 'node' && Number.isInteger(id) && members.includes(id)
        ? [...members.filter((memberId) => memberId !== id), id]
        : members
    store.selectMany({ members: ordered, nodes }, { mode: 'replace' })
    detail.handled = true
    return true
  }

  if (kind === undefined || !VIEWPORT_KINDS.has(kind)) return false
  const id = Number(detail.id)
  if (!Number.isInteger(id) || id <= 0) return false
  if (kind === 'link') {
    store.selectLink(id)
    detail.handled = true
    return true
  }
  // 隐藏/整类隐藏的判定与视口点选/框选共用内核同一份口径。
  if (
    isSelectionHidden(
      { kind, id },
      {
        hiddenMembers: store.hiddenMembersForView(),
        hiddenNodes: store.hiddenJointIds,
        showNodes: store.showNodes !== false,
      },
    )
  ) {
    return false
  }
  store.selectMany(
    kind === 'node' ? { members: [], nodes: [id] } : { members: [id], nodes: [] },
    { mode: 'replace' },
  )
  detail.handled = true
  return true
}

/**
 * 把一次 `/api/solve` 响应落到视口状态。
 *
 * 载荷的 `cases` 是 ADR-0074 的每工况判别联合（对象，不是数组），
 * `combinations` 独立。旧顶层 modal/buckling/timeHistories 字段已经删除，
 * 读到缺 `cases` 对象的响应直接拒绝。
 *
 * @param {unknown} payload
 * @returns {boolean} 是否真的应用了
 */
export function applySolutionPayload(payload) {
  if (!isRecord(payload) || !isRecord(payload.cases)) return false
  const previousCase = store.caseName
  store.solution = payload
  // 新结果 = 旧工况的框架应力不再有效（端点力、构件映射都可能变了）。
  store.clearFrameStress()
  store.resultStep = 1
  // 结果候选 = cases 的全部工况 + 独立的 combinations。缺省工况按文档顺序挑，
  // 不从求解器返回顺序或某个"静力 cases"子集猜。
  const cases = payload.cases
  const combinations = isRecord(payload.combinations) ? payload.combinations : {}
  const resultNames = [...Object.keys(cases), ...Object.keys(combinations)].filter(
    (name, index, list) =>
      typeof name === 'string' && name !== '' && list.indexOf(name) === index,
  )
  if (
    resultNames.length > 0 &&
    (store.caseName === null || !resultNames.includes(store.caseName))
  ) {
    const requested =
      isRecord(payload) && typeof payload.caseName === 'string' && payload.caseName !== ''
        ? payload.caseName
        : null
    const documentOrder = Array.isArray(store.document?.loadCases)
      ? store.document.loadCases
          .map((item) => (isRecord(item) && typeof item.name === 'string' ? item.name : undefined))
          .filter((name) => name !== undefined)
      : []
    const preferred = documentOrder.find((name) => resultNames.includes(name))
    store.caseName =
      requested !== null && resultNames.includes(requested)
        ? requested
        : (preferred ?? resultNames[0])
  }
  // 工况名被这里改了（全部求解后的默认回退）就必须通知工作台的选择器：
  // 否则画布已画恒载、下拉还停在求解器返回的第一条（屈曲参考），两边口径分叉。
  if (store.caseName !== previousCase && typeof store.caseName === 'string') {
    broadcastCaseChanged(store.caseName)
  }
  // 当前工况选定后，modal/buckling 派生显示槽才是该工况的结果。
  store.syncCaseModeResults()
  const elapsed = typeof payload.elapsedMs === 'number' && Number.isFinite(payload.elapsedMs)
    ? Math.round(payload.elapsedMs)
    : undefined
  // 与功能区「求解」命令的文案一致：状态栏只报耗时。
  store.setStatus(t('struct.auto.9cc75386aa', { p0: elapsed === undefined ? '—' : String(elapsed) }))
  store.emit()
  // 重新求解时用户可能就停在「框架应力」视图：新结果已清掉旧 payload，
  // 这里立刻按（回退后的）当前工况重新取一次，否则画布会一直显示空态。
  if (store.resultView === 'frameStress' && store.activeCase() !== null) {
    void store.ensureFrameStress()
  }
  return true
}

/**
 * 把按需取回的一条组合结果合并进当前视口结果（不改文档、不重新求解）。
 *
 * 只做为安全形状检查：缺 name/result 的事件忽略；结果键使用
 * `defineProperty`，组合名来自用户文档，不能让 `__proto__` 改到原型。
 * 当前选中该组合时 emit，视口的变形/内力图层会随 `caseName` 重建。
 *
 * @param {unknown} detail `bio:struct-combination-result` 的 detail
 * @returns {boolean} 是否合并
 */
export function applyCombinationResult(detail) {
  if (!isRecord(detail)) return false
  const name = detail.name
  const result = detail.result
  if (typeof name !== 'string' || name === '' || !isRecord(result)) return false
  if (!isRecord(store.solution)) return false
  const previous = isRecord(store.solution.combinations) ? store.solution.combinations : {}
  const combinations = {}
  for (const [key, value] of Object.entries(previous)) {
    Object.defineProperty(combinations, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    })
  }
  Object.defineProperty(combinations, name, {
    value: result,
    enumerable: true,
    configurable: true,
    writable: true,
  })
  store.solution = { ...store.solution, combinations }
  store.emit()
  return true
}

/**
 * 把 `/api/struct/state` 里的**已恢复结果**（`snapshot.run`）落回视口 store。
 *
 * 快照的 `run.result` 与 `/api/solve` 是同一份每工况判别联合（ADR-0074）；
 * 这里只把它放进与求解响应相同的顶层容器，再走同一套落地逻辑。旧快照的
 * 顶层 modal/buckling/timeHistories 不再兼容。
 *
 * 只在 `solution === null`（打开项目）时调用；求解响应/刷新两条通道后到者
 * 不能覆盖新结果（`refreshDocument` 的调用点负责判空）。
 *
 * @param {unknown} run `StructSnapshot.run`（SerializedAnalysisRun）
 * @returns {boolean} 是否应用
 */
export function applySnapshotRun(run) {
  if (!isRecord(run) || !isRecord(run.result)) return false
  const result = run.result
  if (!isRecord(result.cases)) return false
  const hasCases = Object.keys(result.cases).length > 0
  const hasCombinations =
    isRecord(result.combinations) && Object.keys(result.combinations).length > 0
  // 没有任何可显示结果（只有 not-run 状态表）时不要造一个空 solution：
  // 那会让界面从“尚未求解”变成“有结果但没有任何工况”。
  if (!hasCases && !hasCombinations) return false
  return applySolutionPayload({
    cases: result.cases,
    ...(isRecord(result.combinations) ? { combinations: result.combinations } : {}),
    ...(typeof run.caseName === 'string' && run.caseName !== ''
      ? { caseName: run.caseName }
      : {}),
    ...(isRecord(result.statuses) ? { statuses: result.statuses } : {}),
    ...(isRecord(result.problems) ? { problems: result.problems } : {}),
    ...(isRecord(result.provenance) ? { provenance: result.provenance } : {}),
    ...(typeof run.solverId === 'string' ? { solverId: run.solverId } : {}),
    ...(typeof run.inputHash === 'string' ? { inputHash: run.inputHash } : {}),
    ...(typeof run.elapsedMs === 'number' ? { elapsedMs: run.elapsedMs } : {}),
    ...(typeof run.dofs === 'number' ? { dofs: run.dofs } : {}),
  })
}

/**
 * 事件名：工作台在「解锁模型」确认删除结果、服务端清空成功后广播。
 *
 * 为什么视口要单独处理：解锁删结果**没有改文档**，几何仍然有效，所以不能
 * 走 `bio:document-replaced`（那会 `openWorkspace` 重拉 `/api/state` 并重新
 * 求解）。这里只需把本地的结果镜像清空、切回原始模型并重绘一次。
 */
export const RESULTS_CLEARED_EVENT = 'bio:struct-results-cleared'

/**
 * 应用「结果已清空」：把视口从"有结果"退回"尚未求解"。
 *
 * 这是解锁的**完整清理**（P360），不是只清结果数字：
 *
 *  - `solution`：整份每工况结果；`modal` / `buckling` 派生显示槽；
 *    时程帧在工况结果里，一并丢失；
 *  - `caseName`：当前工况；留着会让结果下拉显示一个已经不存在的工况；
 *  - `frameStress`：框架应力 payload（旧工况的分量贴到新模型上比不画更危险）；
 *  - `resultView` → `'none'` 并清掉荷载 / 标签 / 原始构形 / 隐藏 / 振型阶次等
 *    **附加显示**（与「还原视图」同一口径，见 `clearViewExtrasState`）；
 *  - `viewResetRevision` +1：视口据此把相机 fit all，回到原始结构；
 *  - `status`：状态栏如实回到「尚未求解」。
 *
 * **不重拉 `/api/state`、不重新求解**：解锁删的是结果，不是几何；多一次请求只会
 * 把画布闪一下。`emit()` 会触发 `viewport.js` 的 `sync()` 重建结果图层与色标。
 *
 * 畸形 / 无载荷也照样清空：事件本身的语义就是"现在没有结果了"，此时保留旧
 * 数字比清空更危险。
 *
 * @param {unknown} [detail] 工作台载荷 `{ cleared?: number }`（诊断用，不参与判定）
 * @returns {boolean} 总是 true（调用方按"已清空"继续）
 */
export function applyResultsCleared(detail) {
  const cleared = isRecord(detail) && typeof detail.cleared === 'number' ? detail.cleared : 0
  // 先按「还原视图」清附加显示（荷载 / 标签 / 隐藏 / 云图入口…），再清结果
  // 镜像。顺序不影响最终状态，但把"画面回到原始结构"写成与命令同一条路径，
  // 日后加一种附加显示不会只漏掉解锁这一处。
  clearViewExtrasState(store)
  requestViewCameraFit(store)
  store.solution = null
  store.modal = null
  store.buckling = null
  store.caseName = null
  // 模态阶次 / 时程步回到第 1：下一份结果到来时不该沿用上一份的选择。
  store.modeOrder = 1
  store.resultStep = 1
  store.clearFrameStress()
  store.resultView = 'none'
  // 通用结果云图的选择也清掉：provider 的数据以 inputHash 绑定，结果没了
  // 就只剩一个贴不上任何数的旧入口。
  store.resultColorProviderId = null
  // 附加显示已经改了（荷载开关等），偏好要一起落盘：否则刷新后开关会按旧值
  // 回来，而结果已经不存在了。
  store.persistDisplay()
  store.setStatus(cleared > 0 ? t('struct.auto.2130e97784', { p0: cleared }) : t('struct.auto.9c8fa95921'))
  store.emit()
  return true
}

/**
 * 应用工作台广播的施工阶段未激活构件集合。
 *
 * 非数组 / 非数字条目一律丢弃（不回退成"全部激活"以外的猜测）；空集合 =
 * 全部激活（一次成型或回到"全部阶段"）。
 *
 * @param {{inactiveMemberIds?: unknown}|null|undefined} detail
 * @returns {number} 实际接收的构件数（供测试与诊断）
 */
export function applyStageInactiveMembers(detail) {
  const raw = isRecord(detail) && Array.isArray(detail.inactiveMemberIds)
    ? detail.inactiveMemberIds
    : []
  const ids = raw.filter((id) => typeof id === 'number' && Number.isFinite(id))
  store.setInactiveMembers(ids)
  return ids.length
}

/**
 * 广播「工况已切换」。
 *
 * `targetWindow` 可注入（测试用）；浏览器里缺省用 `globalThis.window`。
 * 没有 window（Node 测试/服务端渲染）时**静默跳过**：状态已经写进 store，
 * 只是没有别的插件可通知。广播失败也不抛——切换本身已经生效。
 *
 * @param {string} caseName
 * @param {{dispatchEvent?: Function}|undefined} [targetWindow]
 * @returns {boolean} 是否真的派发了
 */
export function broadcastCaseChanged(caseName, targetWindow = globalThis.window) {
  if (
    targetWindow === null ||
    targetWindow === undefined ||
    typeof targetWindow.dispatchEvent !== 'function'
  ) {
    return false
  }
  try {
    const detail = { caseName }
    const event =
      typeof CustomEvent === 'function'
        ? new CustomEvent(CASE_CHANGED_EVENT, { detail })
        : new Event(CASE_CHANGED_EVENT)
    if (typeof CustomEvent !== 'function') event.detail = detail
    targetWindow.dispatchEvent(event)
    return true
  } catch (error) {
    console.warn('[bio-demo] 广播工况切换失败', error)
    return false
  }
}

/**
 * 应用工作台发来的「切换到某工况」请求。
 *
 * 名字必须是**非空字符串**：空串会让视口回到"没有当前工况"，`activeCase()`
 * 永远 null，界面看着像"求解没结果"。畸形载荷不回退、不猜测，直接忽略。
 *
 * 即使 `store.solution` 为空也照常切换：切工况不是求解，没有结果时视口应当
 * 显示「暂无结果」，而不是报错或忽略用户的选择。
 *
 * @param {{caseName?: unknown}|null|undefined} detail
 * @param {{dispatchEvent?: Function}|undefined} [targetWindow]
 * @returns {boolean} 是否真的切换了
 */
export function applySetCaseRequest(detail, targetWindow = globalThis.window) {
  if (detail === null || typeof detail !== 'object') return false
  const caseName = detail.caseName
  if (typeof caseName !== 'string' || caseName.trim() === '') return false
  store.setCase(caseName)
  broadcastCaseChanged(caseName, targetWindow)
  return true
}

/* ──────────────── 工作台整份替换文档 → 视口重拉 ──────────────── */

/**
 * 事件名：宿主在"生成成功 / 撤销成功"后广播（见 `public/struct-workbench-bridge.js`）。
 *
 * 为什么视口需要它：3D 几何来自 `/api/state`，与工作台面板的 SSE 是两条通道。
 * 生成后服务端已经把工作台文档换成新模型（树/表立刻变），但视口不会自己知道，
 * 于是出现"树 105 构件、画布还是旧门式刚架"。这条事件是**事件驱动**的通知，
 * **不新增轮询**：生成/撤销各只发生一次。
 */
export const DOCUMENT_REPLACED_EVENT = 'bio:document-replaced'

/**
 * 事件名：工作台属性面板**改完模型几何**（例如支座局部轴）后广播。
 *
 * 与 {@link DOCUMENT_REPLACED_EVENT} 的区别：文档没有被整份替换，不需要重开
 * 工作区/重新求解；只需要重拉 `/api/state` 的几何让画布跟上（编辑不自动重算）。
 */
export const GEOMETRY_CHANGED_EVENT = 'bio:struct-geometry-changed'

/**
 * 事件名：宿主把文档交给工作台之后广播（`struct-workspace-open.js` 的
 * `onWorkbenchOpened` → `app.js` 派发）。
 *
 * 为什么视口需要它：首屏的几何与宿主 open **并行**，视口自己的
 * `/api/struct/state` 可能在 `POST /api/struct/open` 之前就发出去了——那时
 * 快照还是"尚未打开文档"。这条事件保证视口在文档真正打开后重读一次，
 * 与树/表看到同一份文档；它**只读快照**，不发 `/api/solve`。
 *
 * 时间点选在宿主重读快照（`source.reload()`）之前，两次
 * `/api/struct/state` 因此落在服务端同一个 25ms 在飞去重窗口内。
 */
export const WORKBENCH_OPENED_EVENT = 'bio:struct-workbench-opened'

/**
 * 串行重载链：两次替换事件挨得很近时，后一次不能与前一次并发抢同一份状态。
 *
 * 这里只负责"排队"，不负责去重——去重由 `workspaceId` 是否变化决定（见下）。
 */
let reloadChain = Promise.resolve()

/**
 * 文档被整份替换后，重新打开当前工作区：重拉 `/api/state` + 文档快照。
 *
 * 为什么是 `openWorkspace` 而不是只 `refreshDocument()`：`refreshDocument()`
 * 只读工作台快照（树/表的文档），**不重拉几何**；画布需要的正是 `/api/state`
 * 的节点/构件。这里**不求解**（打开工作区不自动求解），结果由用户到「分析」
 * 页显式求解；旧结果在 `loadWorkspace` 里随工作区一起清掉，不会把上一份
 * 模型的位移画到新几何上。
 *
 * `force: true` 是必要的：文档换了但工作区 id 没变，`openWorkspace` 的
 * "同一工作区已打开"去重会直接返回，那样画布就停在旧几何上。
 *
 * @returns {Promise<boolean>} 是否真的重载了（工作区在这期间被切走时为 false）
 */
export function reloadAfterDocumentReplaced() {
  const workspaceId = store.workspaceId
  if (typeof workspaceId !== 'string' || workspaceId === '') return Promise.resolve(false)
  const run = reloadChain.then(async () => {
    // 排队期间用户可能已经切走工作区：此时不能再把视口拉回旧工作区。
    if (store.workspaceId !== workspaceId) return false
    await store.openWorkspace(workspaceId, { force: true })
    return true
  })
  reloadChain = run.then(
    () => {},
    () => {},
  )
  return run
}

// 浏览器里才挂监听：Node 测试（`node --test`）直接 import 本模块时没有 window。
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  // 模型锁镜像：工作台把会话级锁状态广播过来，视口只照做，不反过来写。
  installLockMirror(store)

  window.addEventListener(DOCUMENT_REPLACED_EVENT, () => {
    reloadAfterDocumentReplaced().catch((error) => {
      console.error('[bio-demo] 文档替换后刷新视口失败', error)
    })
  })

  // 工作台的属性面板改完支座局部轴（或其它"只改文档、不换文档"的几何字段）后
  // 广播：**只重拉 `/api/state`**，不重新求解。否则树里已是新轴、画布上的
  // 三轴箭头要等下次打开工作区才出现。
  window.addEventListener(GEOMETRY_CHANGED_EVENT, () => {
    // 合并窗口：这次广播与命令自己的显式刷新通常只隔几毫秒，只读一次
    // `/api/state`、只重建一次模型（P358）。
    store.scheduleGeometryRefresh().catch((error) => {
      console.error('[bio-demo] 几何变化后刷新视口失败', error)
    })
  })

  // 功能区「求解」/F5 在宿主侧完成求解后广播结果：**直接落地**，不再求解一次
  // （`/api/solve` 已经算完；视口只负责把同一份响应画出来）。
  // 工作台树/表 → 视口：反向同步选择（见 `SELECT_REQUEST_EVENT` 的注释）。
  window.addEventListener(SELECT_REQUEST_EVENT, (event) => {
    applySelectRequest(event?.detail)
  })

  // 宿主把文档交给工作台后：重读**只读快照**（截面/荷载），不重拉几何、不求解。
  // 首屏并行时视口可能先于 open 发出了自己的快照请求；这一条把结果收敛到
  // 与树/表同一份文档。与宿主随后的 source.reload 落在同一个去重窗口内。
  window.addEventListener(WORKBENCH_OPENED_EVENT, () => {
    store.refreshDocument().catch((error) => {
      console.error('[bio-demo] 工作台打开后重读文档失败', error)
    })
  })

  window.addEventListener(SOLVED_EVENT, (event) => {
    if (!applySolutionPayload(event?.detail)) {
      console.warn('[bio-demo] 忽略畸形的求解结果广播（缺 cases 数组）', event?.detail)
      return
    }
    // 求解响应只带位移/反力，文档侧的截面/荷载仍以快照为准；重读一次是为了
    // 让"求解过程中恰好改过文档"的情况不会把旧文档配给新结果。
    store.refreshDocument().catch((error) => {
      console.error('[bio-demo] 求解后重读工作台文档失败', error)
    })
  })

  // 组合按需结果：宿主取回单条组合后合并进当前结果镜像（不重读整份快照）。
  window.addEventListener(COMBINATION_RESULT_EVENT, (event) => {
    if (!applyCombinationResult(event?.detail)) {
      console.warn('[bio-demo] 忽略畸形的按需组合结果广播', event?.detail)
    }
  })

  // 施工阶段切换：工作台把"未激活构件 id"广播过来，视口画半透明幽灵。
  window.addEventListener(STAGE_INACTIVE_EVENT, (event) => {
    applyStageInactiveMembers(event?.detail)
  })

  // 解锁模型确认删除结果后：只清本地结果镜像、切回原始模型并重绘。
  // **不重拉 /api/state、不重新求解**——几何没有变，结果才是被删掉的那一层。
  window.addEventListener(RESULTS_CLEARED_EVENT, (event) => {
    applyResultsCleared(event?.detail)
  })

  // 功能区「工况/组合」下拉切换：落进 store 后广播确认，工作台据此同步按钮文字。
  // 视口的所有结果图层（变形/内力/应力云图/荷载箭头）都在 store 订阅里按
  // `caseName` 变化重建，见 `viewport.js` 的 `sync()`。
  window.addEventListener(SET_CASE_EVENT, (event) => {
    if (!applySetCaseRequest(event?.detail)) {
      console.warn('[bio-demo] 忽略畸形的工况切换请求（缺非空 caseName）', event?.detail)
    }
  })
}
