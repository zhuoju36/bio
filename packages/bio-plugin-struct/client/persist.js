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
import { isLoadDirectionFilter } from './loads.js'
import { isColorMode } from './model-color.js'
import { DEFAULT_POINTER_PROFILE, isPointerProfile } from './pointer-profile.js'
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
  showGrid: true,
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
  /** 鼠标交互习惯：Rhino（左键框选、右键拖旋转）为默认。 */
  pointerProfile: DEFAULT_POINTER_PROFILE,
  /**
   * 变形放大模式：`auto` 自适应（默认，按包围盒与最大位移算）/
   * `custom` 用户指定倍数。旧 localStorage 没有这个字段时按 auto 处理。
   */
  deformationScaleMode: 'auto',
  /** 用户指定倍数。默认 1 = 真实位移（自适应模式下不参与计算）。 */
  scale: 1,
  /**
   * 荷载页预览工况（P308）：只决定"画哪条工况的荷载符号"。
   *
   * 与结果页的 `caseName` 是**两个独立选择**，所以它只存在显示偏好里
   * （localStorage、不进文档、不参与求解）；`null` = 尚未选过，显示时回落到
   * `caseName` / 文档第一条工况。
   */
  previewCaseName: null,
})

const BOOLEAN_KEYS = [
  'showNodes',
  'showGravity',
  'showLabels',
  'showSupports',
  'showGrid',
  // P361：四类对象的局部轴开关（各自独立；旧偏好没有这些字段时默认关）。
  'showNodeLocalAxes',
  'showFrameLocalAxes',
  'showSurfaceLocalAxes',
  'showSolidLocalAxes',
]

/** 荷载显示的三个独立开关（P304）；旧偏好只有总开关 `showLoads`。 */
const LOAD_TOGGLE_KEYS = ['showPointLoads', 'showFrameLoads', 'showSurfaceLoads']

/**
 * 任意输入 → 合法的显示偏好（不抛异常）。
 *
 * 只认已知字段与已知模式：旧版本多出来的字段忽略，坏类型回落默认值。
 *
 * 旧偏好迁移：P7.3 的布尔 `colorByGroup === true` 等价于 `colorMode === 'group'`。
 * 写回只写 `colorMode`（单一真相源），不再保留布尔字段。
 *
 * P308 的荷载预览工况同理：旧偏好没有 `previewCaseName`（荷载页与结果页共用
 * `caseName`），读到历史/手改的 `caseName` 时迁移成独立的 `previewCaseName`；
 * 否则升级后用户上次看的荷载工况会悄悄退回第一条。
 *
 * @param {unknown} raw `JSON.parse` 的结果或任意对象
 * @returns {{displayMode:'wire'|'solid'|'hidden', showNodes:boolean,
 *            surfaceDisplayMode:'wire'|'filled'|'hidden',
 *            solidDisplayMode:'show'|'hidden',
 *            showPointLoads:boolean, showFrameLoads:boolean, showSurfaceLoads:boolean,
 *            loadDirectionFilter:'all'|'gravity'|'global'|'local',
 *            showGravity:boolean,
 *            showLabels:boolean, showSupports:boolean, showGrid:boolean,
 *            showNodeLocalAxes:boolean, showFrameLocalAxes:boolean,
 *            showSurfaceLocalAxes:boolean, showSolidLocalAxes:boolean,
 *            colorMode:'default'|'material'|'section'|'type'|'group',
 *            pointerProfile:'rhino'|'sap',
 *            deformationScaleMode:'auto'|'custom', scale:number,
 *            previewCaseName:string|null}}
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
  // 坏 profile（旧版本没这个字段 / 手改成未知值）回落 rhino，而不是让视口
  // 自己去猜"左键到底该框选还是旋转"。
  if (isPointerProfile(source.pointerProfile)) settings.pointerProfile = source.pointerProfile
  // 放大偏好：旧版本只有 `scale`（没有模式）时按 auto；坏值回落默认。
  if (source.deformationScaleMode === 'auto' || source.deformationScaleMode === 'custom') {
    settings.deformationScaleMode = source.deformationScaleMode
  }
  if (typeof source.scale === 'number' && Number.isFinite(source.scale) && source.scale > 0) {
    settings.scale = source.scale
  }
  // 荷载预览工况：新字段优先；旧偏好没有独立字段时把共用 `caseName` 迁过来。
  // 空串/非字符串都当"没选过"，写回时只保留 `previewCaseName`。
  const previewCase = source.previewCaseName ?? source.caseName
  if (typeof previewCase === 'string' && previewCase.trim() !== '') {
    settings.previewCaseName = previewCase
  }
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
