/**
 * 显示偏好的持久化（本地 `localStorage`，取不到就退化为内存）。
 *
 * 为什么单独一层：`displayMode` / 荷载 / 标签 / 支座 / 网格是**本地界面
 * 偏好**，既不能进文档（会让"打开同一份文档"因别人的显示习惯而变），
 * 也不该散落在各处手写 `JSON.parse`。这里沿用仓库里既有的做法
 * （`bio-ui/src/layout.ts` 的 `createLocalStorageLayoutStore`）：
 *
 *  - 访问 `localStorage` 本身可能抛（隐私模式 / 沙箱），所以先 try 一次；
 *  - 读到的 JSON 可能是旧版本 / 手改坏的，**逐字段校验**，坏字段回落默认值，
 *    绝不因为一条偏好损坏就让视口起不来；
 *  - 写失败（配额满 / 被禁用）只返回 `false`，不抛。
 *
 * 默认值本身就是契约的一部分（用户裁决：默认"点线"、不显示荷载与信息
 * 标签、不显示支座；网格保留），所以集中写在这里而不是各调用点。
 */
/** 结构化模型着色方式的白名单来自纯函数模块，避免设置 / store 各写一份。 */
import { isProjectionMode, snapRadius } from '@building-in-one/bio-viewport'

import { isLoadDirectionFilter } from './loads.js'
import { isColorMode } from './model-color.js'
import {
  SNAP_DEFAULT_GRID_SPACING,
  SNAP_DEFAULT_KINDS,
  SNAP_GEOMETRY_KINDS,
  SNAP_GRID_SPACINGS,
} from './snap-source.js'
import { DEFAULT_SOLID_DISPLAY_MODE, isSolidDisplayMode } from './solid-display.js'
import { DEFAULT_SURFACE_DISPLAY_MODE, isSurfaceDisplayMode } from './surface-display.js'

/** 偏好键带版本号：字段语义变了就换键，旧值自然失效。 */
export const DISPLAY_STORAGE_KEY = 'bio-plugin-struct.display.v1'

/** 默认显示偏好（用户裁决：默认点和线，不显示荷载/标签/支座，保留网格）。 */
export const DEFAULT_DISPLAY_SETTINGS = Object.freeze({
  displayMode: 'wire',
  /**
   * 点显示开关（P313）：默认显示结点。与框架显示模式独立；本地偏好。
   */
  showNodes: true,
  /**
   * 面的独立显示模式（P157）：`wire` 线框（默认，保持原外观）/
   * `filled` 填充 / `hidden` 隐藏。与 `displayMode` 互不影响。
   */
  surfaceDisplayMode: DEFAULT_SURFACE_DISPLAY_MODE,
  /**
   * 体块的独立显示开关（P315）：`show`（默认）/ `hidden`。
   * 与框架 / 面显示互不影响；隐藏时体块本身与它的结果一起不画。
   */
  solidDisplayMode: DEFAULT_SOLID_DISPLAY_MODE,
  /**
   * 荷载显示（P304）：点荷载 / 框架荷载 / 面荷载**三个独立开关**。
   * 视图页不再有「显示荷载」总开关，荷载页「显示荷载」组分别控制。
   * 默认全关（用户裁决：打开工作区不画荷载符号）。
   */
  showPointLoads: false,
  showFrameLoads: false,
  showSurfaceLoads: false,
  /**
   * 荷载方向过滤（P304）：`all` = 当前荷载方向（不过滤）/ `gravity` /
   * `global` / `local`。与三个分类开关一起进 localStorage，刷新不丢。
   */
  loadDirectionFilter: 'all',
  showGravity: false,
  showLabels: false,
  showSupports: false,
  /** 框架端部释放标记（需求 8）：默认关，按开关显示绿色圆锥。 */
  showReleases: false,
  showGrid: true,
  /**
   * 全局「显示轴线」开关（ADR-0070 M1）：默认开。本地显示偏好，不进文档、
   * 不进 undo；逐轴 `visible` 才是文档字段。隐藏的轴线不画也不可拾取。
   */
  showAxes: true,
  /**
   * 全局「显示参照」开关：默认开。参照是只读显示层，本地偏好不进文档；
   * 逐条显隐在项目参照清单里（`references.json`），两者取与。
   */
  showReferences: true,
  /**
   * 局部坐标轴显示（P361）：节点 / 框架 / 面 / 体块四个**独立**开关，
   * 默认全关。与显示模式 / 面/体块显示同一层（本地偏好，不进文档、不参与
   * 求解）；刷新后保持。
   */
  showNodeLocalAxes: false,
  showFrameLocalAxes: false,
  showSurfaceLocalAxes: false,
  showSolidLocalAxes: false,
  /**
   * 非结果视图的着色方式（P153）：`default` 用原默认色；结果视图永远用自己
   * 的色阶，这个偏好只在 `resultView === 'none'` 生效。颜色是**显示偏好**，
   * 与显示模式同一层；文档里的组颜色才进文档。
   */
  colorMode: 'default',
  /**
   * 对象捕捉（2026-12-05 用户需求「参照三维建模专业做捕捉」）：
   *  - `snapEnabled`：总开关，默认开（捕捉是点选/点画的基本手感）；
   *  - `snapGrid`：网格吸附，默认关（与 CAD3D 一致：网格会把自由取点吸到格点）；
   *  - `snapRadius`：屏幕像素半径，默认 10（内核 clamp 5–30）；
   *  - `snapGridSpacing`：网格间距（米），0.1 / 1 两档，默认 1；
   *  - `snapKinds`：逐类型开关，默认全部几何类型（端点 / 交点 / 节点 / 象限 /
   *    圆心 / 中点，ADR-0070 M2）；旧偏好里没有的新类型不会自动打开。
   */
  snapEnabled: true,
  snapGrid: false,
  snapRadius: 10,
  snapGridSpacing: SNAP_DEFAULT_GRID_SPACING,
  snapKinds: Object.freeze([...SNAP_DEFAULT_KINDS]),
  /**
   * 变形放大模式：`auto` 自适应（默认，按包围盒与最大位移算）/
   * `custom` 用户指定倍数。旧 localStorage 没有这个字段时按 auto 处理。
   */
  deformationScaleMode: 'auto',
  /** 用户指定倍数。默认 1 = 真实位移（自适应模式下不参与计算）。 */
  scale: 1,
  /**
   * 三维视图投影：`perspective` 透视（默认）/ `orthographic` 轴测
   * （正交 / 平行投影）。本地显示偏好，不进文档、不参与求解。
   */
  projection: 'perspective',
})

const BOOLEAN_KEYS = [
  'showNodes',
  'showGravity',
  'showLabels',
  'showSupports',
  'showReleases',
  'showGrid',
  // ADR-0070 M1：全局「显示轴线」开关。
  'showAxes',
  // 参照（DXF / DWG 只读显示层）：全局显示开关。
  'showReferences',
  // P361：四类对象的局部轴开关（各自独立；旧偏好没有这些字段时默认关）。
  'showNodeLocalAxes',
  'showFrameLocalAxes',
  'showSurfaceLocalAxes',
  'showSolidLocalAxes',
  // 对象捕捉（2026-12-05）：总开关默认开、网格吸附默认关。
  'snapEnabled',
  'snapGrid',
]

/** 荷载显示的三个独立开关（P304）；旧偏好只有总开关 `showLoads`。 */
const LOAD_TOGGLE_KEYS = ['showPointLoads', 'showFrameLoads', 'showSurfaceLoads']

/** 结构捕捉源真正会生成候选的几何类型；逐类型开关只认这几个。 */
const SNAP_GEOMETRY_KIND_SET = new Set(SNAP_GEOMETRY_KINDS)

/** 网格间距白名单（0.1 / 1 m）；其它值（含旧偏好坏值）回落默认 1 m。 */
const SNAP_GRID_SPACING_SET = new Set(SNAP_GRID_SPACINGS)

/**
 * 逐类型开关归一化：只保留结构源能生成的类型、去重、保持默认顺序。
 *
 * 非数组（旧偏好 / 手改坏值）回落默认集合；**空数组是合法配置**（几何类型
 * 全关、只剩网格），不能当成"没设置"。
 *
 * @param {unknown} value
 * @returns {string[]}
 */
export function normalizeSnapKinds(value) {
  if (!Array.isArray(value)) return [...SNAP_GEOMETRY_KINDS]
  const kinds = []
  for (const kind of value) {
    if (typeof kind !== 'string' || !SNAP_GEOMETRY_KIND_SET.has(kind)) continue
    if (!kinds.includes(kind)) kinds.push(kind)
  }
  return kinds
}

/**
 * 捕捉半径归一化：交给内核 `snapRadius`（clamp 5–30、非法回 10）。
 *
 * 不在设置层另写一套 min/max：状态栏、视口、设置页必须显示同一个值。
 *
 * @param {unknown} value
 * @returns {number}
 */
export function normalizeSnapRadius(value) {
  return snapRadius(typeof value === 'number' ? value : Number(value))
}

/**
 * 网格间距归一化：只认 0.1 / 1 m 两档，其它值回落默认 1 m。
 *
 * @param {unknown} value
 * @returns {number}
 */
export function normalizeSnapGridSpacing(value) {
  const numeric = Number(value)
  return SNAP_GRID_SPACING_SET.has(numeric) ? numeric : SNAP_DEFAULT_GRID_SPACING
}

/**
 * 任意输入 → 合法的显示偏好（不抛异常）。
 *
 * 只认已知字段与已知模式：旧版本多出来的字段忽略，坏类型回落默认值。
 *
 * 旧偏好迁移：P7.3 的布尔 `colorByGroup === true` 等价于 `colorMode === 'group'`。
 * 写回只写 `colorMode`（单一真相源），不再保留布尔字段。
 *
 * 荷载显示（需求 5）改为按**荷载样式**：选择值是会话态（需求要求「没有收到
 * 工作台事件时默认第一个样式」），不写进 localStorage——旧偏好的
 * `previewCaseName` 也无法映射成样式 id，直接忽略。
 *
 * @param {unknown} raw `JSON.parse` 的结果或任意对象
 * @returns {{displayMode:'wire'|'solid'|'hidden', showNodes:boolean,
 *            surfaceDisplayMode:'wire'|'translucent'|'filled'|'solid'|'hidden',
 *            solidDisplayMode:'show'|'hidden',
 *            showPointLoads:boolean, showFrameLoads:boolean, showSurfaceLoads:boolean,
 *            loadDirectionFilter:'all'|'gravity'|'global'|'local',
 *            showGravity:boolean,
 *            showLabels:boolean, showSupports:boolean, showReleases:boolean,
 *            showGrid:boolean, showAxes:boolean,
 *            showNodeLocalAxes:boolean, showFrameLocalAxes:boolean,
 *            showSurfaceLocalAxes:boolean, showSolidLocalAxes:boolean,
 *            snapEnabled:boolean, snapGrid:boolean, snapRadius:number,
 *            snapGridSpacing:number, snapKinds:string[],
 *            colorMode:'default'|'material'|'section'|'type'|'group',
 *            deformationScaleMode:'auto'|'custom', scale:number,
 *            projection:'perspective'|'orthographic'}}
 */
export function normalizeDisplaySettings(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const settings = { ...DEFAULT_DISPLAY_SETTINGS }
  if (
    source.displayMode === 'wire' ||
    source.displayMode === 'solid' ||
    source.displayMode === 'hidden'
  ) {
    settings.displayMode = source.displayMode
  }
  // 面显示模式：旧偏好没有这个字段（P157 之前）时按默认 `wire`，保持原外观；
  // 未知值也回落 wire——坏偏好不能把面"变没"或"变实"。
  if (isSurfaceDisplayMode(source.surfaceDisplayMode)) {
    settings.surfaceDisplayMode = source.surfaceDisplayMode
  }
  if (isSolidDisplayMode(source.solidDisplayMode)) {
    settings.solidDisplayMode = source.solidDisplayMode
  }
  for (const key of BOOLEAN_KEYS) {
    if (typeof source[key] === 'boolean') settings[key] = source[key]
  }
  // 荷载显示（P304）：新偏好写三个独立开关；**旧偏好只有总开关** `showLoads`，
  // 读到时把它迁移成"三个都跟着总开关"，不丢用户上次的显示意图。
  const hasLoadToggles = LOAD_TOGGLE_KEYS.some((key) => typeof source[key] === 'boolean')
  for (const key of LOAD_TOGGLE_KEYS) {
    if (typeof source[key] === 'boolean') settings[key] = source[key]
  }
  if (!hasLoadToggles && typeof source.showLoads === 'boolean') {
    for (const key of LOAD_TOGGLE_KEYS) settings[key] = source.showLoads
  }
  if (isLoadDirectionFilter(source.loadDirectionFilter)) {
    settings.loadDirectionFilter = source.loadDirectionFilter
  }
  // 新字段优先；旧布尔字段只在"没有新的合法 colorMode"时迁移，避免双来源。
  if (isColorMode(source.colorMode)) {
    settings.colorMode = source.colorMode
  } else if (source.colorByGroup === true) {
    settings.colorMode = 'group'
  }
  // 放大偏好：旧版本只有 `scale`（没有模式）时按 auto；坏值回落默认。
  if (source.deformationScaleMode === 'auto' || source.deformationScaleMode === 'custom') {
    settings.deformationScaleMode = source.deformationScaleMode
  }
  if (typeof source.scale === 'number' && Number.isFinite(source.scale) && source.scale > 0) {
    settings.scale = source.scale
  }
  // 投影（透视 / 轴测）：只认两个稳定 id；未知值（旧偏好 / 手改坏值）回落
  // 默认透视，绝不因为一条坏偏好让视口用上不存在的相机。
  if (isProjectionMode(source.projection)) {
    settings.projection = source.projection
  }
  // 对象捕捉（2026-12-05）：布尔项已由 BOOLEAN_KEYS 处理；半径 / 间距 / 类型
  // 各自归一化，坏偏好不会让 pointermove 里出现 NaN 半径或未知类型。
  settings.snapRadius = normalizeSnapRadius(source.snapRadius)
  settings.snapGridSpacing = normalizeSnapGridSpacing(source.snapGridSpacing)
  settings.snapKinds = normalizeSnapKinds(source.snapKinds)
  return settings
}

/**
 * 基于一个 `Storage` 形状的对象（`getItem` / `setItem`）建读写器。
 *
 * @param {Pick<Storage, 'getItem'|'setItem'>|null|undefined} storage
 *   测试里传 `Map` 包装；浏览器里传 `localStorage`
 * @returns {{load: () => ReturnType<typeof normalizeDisplaySettings>,
 *            save: (settings: unknown) => boolean}}
 */
export function createDisplayPersistence(storage) {
  const usable = storage !== null && storage !== undefined && typeof storage.getItem === 'function'
  return {
    load() {
      if (!usable) return normalizeDisplaySettings(null)
      let text = null
      try {
        text = storage.getItem(DISPLAY_STORAGE_KEY)
      } catch {
        // 隐私模式：读不到就当没存过（默认值仍然可用）。
        return normalizeDisplaySettings(null)
      }
      if (typeof text !== 'string' || text.length === 0) return normalizeDisplaySettings(null)
      let raw = null
      try {
        raw = JSON.parse(text)
      } catch {
        // 手改坏的 JSON：回到默认值，不抛。
        return normalizeDisplaySettings(null)
      }
      return normalizeDisplaySettings(raw)
    },
    save(settings) {
      if (!usable || typeof storage.setItem !== 'function') return false
      try {
        storage.setItem(DISPLAY_STORAGE_KEY, JSON.stringify(normalizeDisplaySettings(settings)))
        return true
      } catch {
        // 配额满 / 禁用：偏好丢失不是致命错误，界面照常工作。
        return false
      }
    },
  }
}

/** 取浏览器 `localStorage`；不存在或被禁用时返回 `null`（调用方退化为默认值）。 */
export function defaultStorage() {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/**
 * 默认持久化实例：`localStorage` 可用就用它，否则是一个永远"存不进去"
 * 的替身——读默认值、写返回 false，接口始终存在（Node 测试也走这条）。
 */
export function createDefaultDisplayPersistence() {
  return createDisplayPersistence(defaultStorage())
}
