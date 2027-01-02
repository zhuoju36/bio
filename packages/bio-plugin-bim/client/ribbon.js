/**
 * BIM 功能区：「开始」页签的**文件组 + 链接组** + 「查看」页签的碰撞/显示/选择命令。
 *
 * ## 命令放在哪
 *
 * | 页签 | 分组 | 命令 |
 * |---|---|---|
 * | 开始 | 文件 | 新建、打开、保存、另存为 |
 * | 开始 | 链接 | 导入 IFC、卸载 IFC、对齐… |
 * | 查看 | 碰撞 | 碰撞检查…（选两个链接 + clearance）、清除结果 |
 * | 查看 | 显示 | 楼层过滤、剖切…、关闭剖切、按属性着色…、隔离选中、隐藏选中、显示全部、缩放到选择、缩放到全部、截图 |
 * | 查看 | 选择 | 全选、反选、取消选择（候选集 = 当前可见构件） |
 *
 * 「对齐…」是 M2 的每链接坐标对齐：同一个对话框里选链接 + 填平移/旋转/缩放，
 * 变换只写入项目文档（不改 IFC 文件）。它属于链接组而不是显示组：改的是
 * 项目里"这条链接放在哪"的事实，不是临时显示状态。
 *
 * 文件组是**项目文档**（`bim-project`）的操作，不是宿主的"新建/保存文档"：
 * 项目文档只存链接与视图状态。它放在平台「开始」页签而不是「查看」：
 * 文件操作是工作流入口，2D CAD 也把文件命令放在开始页；「查看」只承载
 * 查看/显示类动作。开始页用两个组区分项目文档（文件：新建、打开、保存、
 * 另存为）与 IFC 链接管理（链接：导入 IFC、卸载 IFC、对齐…）。启用条件
 * 与任务契约一致：新建/打开/导入恒可用，保存/另存为需要"至少一个链接或
 * 已打开项目"，卸载需要"有链接"。
 *
 * 全部是**查看/显示**动作，刻意不注册建模/荷载/分析类命令——ADR-0058 §4
 * 定死了只读边界，给一个灰色占位按钮也会让用户以为以后能在这里建模。
 *
 * ## 宿主默认文件命令
 *
 * BIM profile 还装了宿主层面的文件能力（「新建」等，由 `app.js` 注册）。
 * 本插件是只读查看器，这些命令在这里没有意义，必须从「开始 → 文件」组里
 * 消失，给 BIM 自己的项目文件组让位。bio-ui 的 `Ribbon` 只有
 * `registerCommand`（返回**自己**的注销函数），
 * **没有**按 profile 隐藏别人的命令/提供命令可见性过滤的 API（见
 * `packages/bio-ui/src/ribbon.ts` 的 `Ribbon` 接口）；而本任务的边界是
 * 只改 `packages/bio-plugin-bim/**`，不能动 bio-ui / examples。
 * 因此这里用宿主本来就给插件的样式注入器 `api.injectStylesOnce`，按
 * **稳定的命令 id** 把宿主文件命令在「开始」页签里隐藏：
 *
 *  - 按 id 而不是按文字/语言：切语言后仍然命中；
 *  - 按「开始」页签作用域：只影响这一个页签，别的页签/快捷键注册不受牵连；
 *  - 不删除命令对象：宿主自己的快捷键/其它入口仍然工作，我们只负责
 *    "BIM 的开始页文件组只显示 BIM 的项目命令"这个界面事实。
 *
 * 这比在 DOM 里删节点稳（ribbon 每次 `renderAll()` 会重建按钮，删了还会回来），
 * 也比拦截 `registerRibbonCommand` 干净（那会把宿主注册顺序变成隐式契约）。
 */

import { t } from './i18n.js'
import {
  clashCheckDialog,
  confirmAction,
  linkTransformDialog,
  pickFileWithHost,
  propertyColorDialog,
  promptFields,
  promptPath,
  sectionDialog,
  unloadLinkDialog,
} from './bim-dialogs.js'
import { CLASH_PANEL_ID } from './clash-panel.js'
import { BIM_DISCIPLINES, DEFAULT_PROJECT_NAME } from './project-store.js'
import { disciplineLabel, projectFilterText } from '@building-in-one/bio-bim-view'
import { saveViewportScreenshot } from '@building-in-one/bio-viewport'
import { formatSectionCut } from './section-cut.js'
import { selectionText } from './selection-messages.js'

export const BIM_RIBBON_TAB_ID = 'bim'

/** 宿主平台页签 id：标题就是「开始」。BIM 文件组与宿主文件命令都在这里。 */
export const BIM_FILE_TAB_ID = 'file'

/** 页签描述（注册用的稳定对象）。 */
export const BIM_RIBBON_TAB = Object.freeze({
  id: BIM_RIBBON_TAB_ID,
  title: t("bim.view"),
  order: 12,
  empty: {
    title: t("bim.no-view-commands"),
    hint: t("bim.clash-display-and-selection-commands-are"),
  },
})

/** 文件组 id / 标题（测试与验收按它断言组归属）。 */
export const BIM_FILE_GROUP = Object.freeze({ id: 'file', label: t("bim.file") })

/** 链接组 id / 标题（导入 IFC / 卸载 IFC / 对齐…，与文件组分开）。 */
export const BIM_LINK_GROUP = Object.freeze({ id: 'link', label: t("bim.links") })

/** 碰撞组 id / 标题（M3：碰撞检查 + 清除结果）。 */
export const BIM_CLASH_GROUP = Object.freeze({ id: 'clash', label: t("bim.clash") })

/**
 * 宿主注册的文件命令 id（BIM profile 下要从「开始 → 文件」组隐藏）。
 *
 * 列出已知的多个命名变体而不是用 `^bio.file.` 前缀：前缀会连
 * `bio.file.settings`（设置）一起隐藏，而设置是宿主级系统命令，应该保留。
 */
export const HOST_FILE_COMMAND_IDS = Object.freeze([
  'bio.file.new-project',
  'bio.file.newProject',
  'bio.file.new',
  'bio.file.open',
  'bio.file.open-project',
  'bio.file.save',
  'bio.file.save-as',
  'bio.file.saveAs',
  'bio.file.import',
  'bio.file.export',
  'host.file.new',
  'host.file.open',
  'host.file.save',
  'host.file.save-as',
  'host.file.import',
  'host.file.export',
])

const ICON_NEW =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M5 4h9l5 5v11H5z"/><path d="M14 4v5h5"/><path d="M12 11v6M9 14h6"/></svg>'
const ICON_OPEN =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 7h6l2 2h10v10H3z"/><path d="M3 7V5h6l2 2"/></svg>'
const ICON_SAVE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 4h12l4 4v12H4z"/><path d="M8 4v6h8V4"/><path d="M8 20v-6h8v6"/></svg>'
const ICON_SAVE_AS =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 4h10l3 3v6"/><path d="M8 4v5h7V4"/><path d="M4 20h8"/><path d="M16 20l3-3M19 20l-3-3"/></svg>'
const ICON_IMPORT =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3v10"/><path d="M8 9l4 4 4-4"/><path d="M4 18h16"/></svg>'
const ICON_UNLOAD =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/></svg>'
// 坐标对齐：十字靶心 + 四角定位线，语义是"把这份模型摆到统一坐标"。
const ICON_ALIGN =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="3"/><path d="M12 3v5M12 16v5M3 12h5M16 12h5"/>' +
  '<path d="M5 5l2 2M19 5l-2 2M5 19l2-2M19 19l-2-2"/></svg>'
// 碰撞：两个立方体相撞 + 星形冲击点，语义是"两个专业在这里撞上了"。
const ICON_CLASH =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 14l5-7 5 7z"/><path d="M11 10l5-7 5 7z"/>' +
  '<path d="M12 17l1.2 2.8L16 21l-2.8 1.2L12 25l-1.2-2.8L8 21l2.8-1.2z" ' +
  'transform="translate(0 -2)"/></svg>'
const ICON_FLOOR =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 12l9 5 9-5"/><path d="M3 16l9 5 9-5"/></svg>'
// 剖切：一个体块被剖切面横切（切口线 + 保留侧），语义是"沿一个平面切开模型"。
const ICON_SECTION =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 6l8-3 8 3v12l-8 3-8-3z"/><path d="M4 12l16-4"/>' +
  '<path d="M9.5 9.5l5-1.2" stroke-dasharray="2 2"/></svg>'
// 关闭剖切：同一体块 + 斜杠，表示撤掉剖切。
const ICON_SECTION_OFF =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 6l8-3 8 3v12l-8 3-8-3z"/><path d="M4 12l16-4"/>' +
  '<path d="M4 20L20 4"/></svg>'
// 按属性着色：调色盘 + 三枚颜色点，强调"按取值映射颜色"。
const ICON_COLOR =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3a9 9 0 100 18h1.5a2 2 0 001.4-3.4 1.6 1.6 0 011.2-2.7H17a4 4 0 004-4c0-4.4-4-7.9-9-7.9z"/>' +
  '<circle cx="7.5" cy="11" r="1"/><circle cx="11" cy="7.5" r="1"/><circle cx="15.5" cy="9" r="1"/></svg>'
const ICON_ISOLATE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="4"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>'
const ICON_HIDE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 12s3.4-5.5 9-5.5S21 12 21 12s-3.4 5.5-9 5.5S3 12 3 12z"/>' +
  '<circle cx="12" cy="12" r="2.4"/><path d="M4 4l16 16"/></svg>'
const ICON_ALL =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/>' +
  '<rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/></svg>'
const ICON_ZOOM_SELECTION =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>' +
  '<circle cx="12" cy="11" r="3"/><path d="M14.2 13.2L17 16"/></svg>'
const ICON_ZOOM =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><path d="M9 9h6v6H9z"/></svg>'
const ICON_SCREENSHOT =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.2"/></svg>'
// 选择组图标：全选（虚线框 + 勾）、反选（双向箭头）、取消（框 + 斜杠）。
const ICON_SELECT_ALL =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4" stroke-dasharray="2 2"/>' +
  '<path d="M8 12.5l3 3 5.5-6"/></svg>'
const ICON_INVERT =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 8h13l-3-3M20 16H7l3 3"/></svg>'
const ICON_SELECT_NONE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M6 18L18 6"/></svg>'

/**
 * 「开始」页签里隐藏宿主文件命令的 CSS。
 *
 * 单独导出是为了让"隐藏了哪些命令"可单测（不用起浏览器）；选择器只作用于
 * `data-tab="file"` 的页签面板，`!important` 是为了压过宿主按钮的 display
 * 兜底（按钮本身没有内联 display，这里是防御性写法，不影响其它页签）。
 *
 * @param {readonly string[]} ids 要隐藏的命令 id
 * @returns {string} 可直接交给 `api.injectStylesOnce` 的 CSS 文本
 */
export function hostFileCommandHideStyles(ids = HOST_FILE_COMMAND_IDS) {
  const list = Array.isArray(ids) ? ids : []
  return list
    .filter((id) => typeof id === 'string' && id !== '')
    .map((id) =>
      `.bio-shell-ribbon-panel[data-tab="${BIM_FILE_TAB_ID}"] [data-command="${id}"]` +
      '{display:none !important}',
    )
    .join('\n')
}

/**
 * 把宿主文件命令从「开始 → 文件」组隐藏（见文件头注释）。
 *
 * @returns {() => void} 注销样式注入
 */
function hideHostFileCommands(api) {
  if (typeof api?.injectStylesOnce !== 'function') return () => {}
  try {
    return api.injectStylesOnce('bio-plugin-bim.ribbon-host-file', hostFileCommandHideStyles())
  } catch (error) {
    console.warn('[bio-plugin-bim] 隐藏宿主文件命令失败', error)
    return () => {}
  }
}

/** 项目文档文件对话框的默认占位路径（服务端路径；浏览器拿不到原生选择器）。 */
const DEFAULT_PROJECT_PLACEHOLDER = t("bim.tmp-project-biobim-json")

/**
 * 缺失链接的重链提示：询问新路径；取消返回 null（跳过该链接）。
 *
 * @returns {(context: {link: object, probe: object}) => Promise<string|null>}
 */
function reconnectPrompt(api) {
  return async (context) => {
    const link = context?.link ?? {}
    return promptPath(api, {
      id: 'bio-bim-reconnect',
      title: t("bim.relink-ifc"),
      label: t("bim.new-ifc-file-path"),
      value: typeof link.path === 'string' ? link.path : '',
      placeholder: '/path/to/model.ifc',
      confirmLabel: t("bim.relink"),
      message:
        t("bim.the-file-for-link-0-does-not-exist-1", { 0: link.displayName ?? link.id, 1: link.path ?? t('bim.unknown-path') }) +
        t("bim.enter-a-new-file-path-or-cancel-to-skip-this"),
      hint: t("bim.only-the-link-path-in-the-project-is-updated-no"),
    })
  }
}

/** 宿主是否提供统一文件选择（`api.fileIO.pick`）；旧宿主没有，要回退手输路径。 */
function hasHostFilePicker(api) {
  const fileIO = api?.fileIO
  return fileIO !== null && typeof fileIO === 'object' && typeof fileIO.pick === 'function'
}

/** 专业下拉选项（导入 IFC 对话框）。 */
function disciplineOptions() {
  return BIM_DISCIPLINES.map((value) => ({ value, label: disciplineLabel(value) }))
}

/**
 * 生成命令描述符。
 *
 * @param {object} options
 * @param {ReturnType<import('./project-store.js').createProjectStore>} options.store
 * @param {{ openDialog?: Function, openDialogShell?: Function,
 *           ui?: { prompt?: Function, confirm?: Function }, notify?: Function }} options.api
 */
export function createBimRibbonCommands({ store, api }) {
  const state = () => store.getState()
  const hasLinks = () => state().links.length > 0
  const hasSelection = () => (state().selection?.entries?.length ?? 0) > 0
  const hasVisible = () => store.getVisibleElements().length > 0
  const canSave = () =>
    hasLinks() || state().projectPath !== null || state().hasOpenedProject === true
  const busy = () => state().status === 'opening' || state().importing === true
  const selectedHidden = () => {
    const selection = state().selection
    if (selection?.primaryLinkId === null || selection?.primaryLinkId === undefined) return false
    const link = state().links.find((item) => item.id === selection.primaryLinkId)
    return link?.hiddenElements?.has?.(selection.primaryElementId) === true
  }
  const disabledOpen = () => t("bim.no-project-or-link-is-available")
  const disabledSelection = () => selectionText('selection.ribbon.noSelection')
  const disabledVisible = () => selectionText('selection.ribbon.noVisible')

  /** 保存：有路径直接保存，没有就转「另存为」。 */
  async function saveOrSaveAs() {
    if (state().projectPath !== null) {
      await store.saveProject()
      return
    }
    await saveAs()
  }

  async function saveAs() {
    const fileIO = api?.fileIO
    // 新宿主统一走 api.fileIO.save：
    //  - 桌面壳（localFiles=true）弹系统保存对话框，选中的路径回写服务器项目文档；
    //  - Web 部署（localFiles=false）直接下载项目文档（浏览器写不到服务器路径）。
    // 只有旧宿主（没有 api.fileIO.save）才回退到服务器路径输入框。
    if (fileIO !== null && typeof fileIO === 'object' && typeof fileIO.save === 'function') {
      const currentPath = state().projectPath
      const baseName =
        typeof currentPath === 'string' && currentPath.trim() !== ''
          ? (currentPath.trim().split(/[\\/]/u).pop() ?? '')
          : ''
      const cleanName =
        typeof state().name === 'string' ? state().name.trim().replace(/[\\/:*?"<>|]/gu, '_') : ''
      const suggested =
        baseName !== ''
          ? baseName
          : cleanName !== '' && cleanName !== DEFAULT_PROJECT_NAME
            ? `${cleanName}.biobim.json`
            : t("bim.project-biobim-json")
      const bytes = new TextEncoder().encode(`${JSON.stringify(store.toDoc(), null, 2)}\n`)
      let target
      try {
        target = await fileIO.save({
          name: suggested,
          bytes,
          mime: 'application/json',
          allowPath: true,
        })
      } catch (error) {
        api?.notify?.(
          t("bim.save-as-failed-0", { 0: error instanceof Error ? error.message : String(error) }),
          'error',
        )
        return
      }
      if (target === null || target === undefined) return
      if (target.kind === 'path' && typeof target.path === 'string' && target.path.trim() !== '') {
        let path = target.path.trim()
        // 部分系统保存对话框（如 Linux GTK）不会自动补扩展名：缺 .json 时自动补齐 .biobim.json（ADR-0083 P2-6）。
        if (!/\.json$/i.test(path)) {
          path = `${path}.biobim.json`
        }
        await store.saveProject(path)
        return
      }
      if (target.kind === 'download') {
        store.markDownloaded?.()
        api?.notify?.(
          t("bim.the-project-file-was-downloaded-it-has-no"),
          'info',
        )
        return
      }
      return
    }
    const path = await promptPath(api, {
      id: 'bio-bim-project-save-as',
      title: t("bim.save-bim-project-as"),
      label: t("bim.project-file-path"),
      value: state().projectPath ?? '',
      placeholder: DEFAULT_PROJECT_PLACEHOLDER,
      confirmLabel: t("bim.save"),
      hint: t("bim.the-project-file-stores-only-links-and-view"),
      validate: (value) => (/\.json$/i.test(value) ? null : t("bim.project-file-names-must-end-in-json-recommended")),
    })
    if (path === null) return
    await store.saveProject(path)
  }

  return [
    // ── 文件组（项目文档） ─────────────────────────────────────
    {
      id: 'bim.project-new',
      tab: BIM_FILE_TAB_ID,
      group: BIM_FILE_GROUP.id,
      groupLabel: BIM_FILE_GROUP.label,
      title: t("bim.new"),
      order: 1,
      size: 'large',
      icon: ICON_NEW,
      hint: t("bim.new-bim-project-clears-links-selection-and-view"),
      enabled: () => true,
      run: async () => {
        if (state().dirty) {
          const confirmed = await confirmAction(api, {
            id: 'bio-bim-project-new-confirm',
            title: t("bim.new-bim-project"),
            message: t("bim.the-current-project-has-unsaved-changes"),
            confirmLabel: t("bim.new"),
          })
          if (!confirmed) return
        }
        store.newProject()
      },
    },
    {
      id: 'bim.project-open',
      tab: BIM_FILE_TAB_ID,
      group: BIM_FILE_GROUP.id,
      groupLabel: BIM_FILE_GROUP.label,
      title: t("bim.open"),
      order: 2,
      size: 'small',
      icon: ICON_OPEN,
      hint: t("bim.open-a-biobim-json-project-file-links-can-be"),
      enabled: () => !busy(),
      disabledReason: () => (busy() ? t("bim.opening-or-importing-please-wait") : ''),
      run: async () => {
        const reconnect = reconnectPrompt(api)
        if (!hasHostFilePicker(api)) {
          // 旧宿主没有 api.fileIO：退回手动输入本机路径（原行为）。
          const path = await promptPath(api, {
            id: 'bio-bim-project-open',
            title: t("bim.open-bim-project"),
            label: t("bim.project-file-path"),
            placeholder: DEFAULT_PROJECT_PLACEHOLDER,
            confirmLabel: t("bim.open"),
            hint: t("bim.enter-a-local-biobim-json-path-on-the-host"),
          })
          if (path === null) return
          await store.openProject(path, { reconnect })
          return
        }
        // M4：新宿主与结构工作台的「打开」同一入口（桌面原生对话框 / 浏览器上传）。
        const picked = await pickFileWithHost(api, {
          accept: '.json,application/json',
          title: t("bim.open-bim-project"),
        })
        if (picked === null || picked === undefined) return
        if (picked.kind === 'upload') {
          await store.openProjectSource(picked.source, { name: picked.name, reconnect })
          return
        }
        await store.openProject(picked.path, { reconnect })
      },
    },
    {
      id: 'bim.project-save',
      tab: BIM_FILE_TAB_ID,
      group: BIM_FILE_GROUP.id,
      groupLabel: BIM_FILE_GROUP.label,
      title: t("bim.save"),
      order: 3,
      size: 'small',
      icon: ICON_SAVE,
      hint: t("bim.save-the-project-file-links-and-view-state-if"),
      enabled: () => canSave() && !busy(),
      disabledReason: () => (canSave() ? t("bim.opening-or-importing-please-wait") : t("bim.import-an-ifc-file-or-open-a-project-first")),
      run: () => saveOrSaveAs(),
    },
    {
      id: 'bim.project-save-as',
      tab: BIM_FILE_TAB_ID,
      group: BIM_FILE_GROUP.id,
      groupLabel: BIM_FILE_GROUP.label,
      title: t("bim.save-as"),
      order: 4,
      size: 'small',
      icon: ICON_SAVE_AS,
      hint: t("bim.save-the-project-file-to-a-new-path-save-writes"),
      enabled: () => canSave() && !busy(),
      disabledReason: () => (canSave() ? t("bim.opening-or-importing-please-wait") : t("bim.import-an-ifc-file-or-open-a-project-first")),
      run: () => saveAs(),
    },
    // ── 链接组（IFC 链接管理，与文件组分开） ───────────────────
    {
      id: 'bim.import',
      tab: BIM_FILE_TAB_ID,
      group: BIM_LINK_GROUP.id,
      groupLabel: BIM_LINK_GROUP.label,
      title: t("bim.import-ifc"),
      order: 5,
      size: 'small',
      icon: ICON_IMPORT,
      hint: t("bim.choose-an-ifc-file-to-import-as-a-link"),
      enabled: () => !busy(),
      disabledReason: () => (busy() ? t("bim.importing-please-wait") : ''),
      run: async () => {
        if (hasHostFilePicker(api)) {
          // 先选文件（系统文件管理器 / 浏览器上传），再填链接的显示信息；
          // 与旧流程相比少一个手输路径字段。取消任何一步都不改动项目。
          const picked = await pickFileWithHost(api, { accept: '.ifc', title: t("bim.import-ifc") })
          if (picked === null || picked === undefined) return
          const values = await promptFields(api, {
            id: 'bio-bim-import-ifc',
            title: t("bim.import-ifc"),
            description: t("bim.append-0-to-the-current-project-as-a-link-the", { 0: picked.name }),
            hint: t("bim.leave-the-display-name-blank-to-use-the-file"),
            fields: [
              { key: 'displayName', label: t("bim.display-name"), placeholder: t("bim.e-g-architecture"), required: false },
              {
                key: 'discipline',
                label: t("bim.discipline"),
                value: 'other',
                options: disciplineOptions(),
                required: false,
              },
            ],
            confirmLabel: t("bim.import"),
          })
          if (values === null) return
          const meta = {
            ...(values.displayName === '' ? {} : { displayName: values.displayName }),
            discipline: values.discipline,
          }
          if (picked.kind === 'upload') {
            await store.importLinkSource(picked.source, meta)
            return
          }
          await store.importLink(picked.path, meta)
          return
        }
        // 旧宿主没有 api.fileIO：保留原来的路径输入流程。
        const values = await promptFields(api, {
          id: 'bio-bim-import-ifc',
          title: t("bim.import-ifc"),
          description: t("bim.append-an-ifc-file-to-the-current-project-as-a"),
          hint: t("bim.the-path-is-an-absolute-local-path-on-the-host"),
          fields: [
            {
              key: 'path',
              label: t("bim.ifc-path"),
              placeholder: '/path/to/model.ifc',
              value: '',
            },
            { key: 'displayName', label: t("bim.display-name"), placeholder: t("bim.e-g-architecture"), required: false },
            {
              key: 'discipline',
              label: t("bim.discipline"),
              value: 'other',
              options: disciplineOptions(),
              required: false,
            },
          ],
          confirmLabel: t("bim.import"),
          validate: (input) => (/\.ifc$/i.test(input.path) ? null : t("bim.enter-a-ifc-file-path")),
        })
        if (values === null) return
        await store.importLink(values.path, {
          ...(values.displayName === '' ? {} : { displayName: values.displayName }),
          discipline: values.discipline,
        })
      },
    },
    {
      id: 'bim.unload',
      tab: BIM_FILE_TAB_ID,
      group: BIM_LINK_GROUP.id,
      groupLabel: BIM_LINK_GROUP.label,
      title: t("bim.unload-ifc"),
      order: 6,
      size: 'small',
      icon: ICON_UNLOAD,
      hint: t("bim.remove-a-link-from-the-project-closes-the"),
      enabled: () => hasLinks() && !busy(),
      disabledReason: () => (hasLinks() ? t("bim.opening-or-importing-please-wait") : t("bim.the-current-project-has-no-ifc-links")),
      run: async () => {
        const links = store.getLinks()
        await unloadLinkDialog(api, {
          links,
          // 删除失败保留列表并显示原因（任务契约）：返回 {ok:false,message}。
          onRemove: async (linkId) => {
            const ok = await store.unloadLink(linkId)
            return ok ? { ok: true } : { ok: false, message: t("bim.unload-failed-links-and-viewport-are-unchanged") }
          },
        })
      },
    },
    {
      id: 'bim.link-align',
      tab: BIM_FILE_TAB_ID,
      group: BIM_LINK_GROUP.id,
      groupLabel: BIM_LINK_GROUP.label,
      title: t("bim.align"),
      order: 7,
      size: 'small',
      icon: ICON_ALIGN,
      hint: t("bim.set-a-link-s-translation-rotation-about-z-and"),
      enabled: hasLinks,
      disabledReason: disabledOpen,
      run: async () => {
        const current = state()
        const links = store.getLinks()
        const primaryLinkId = current.selection?.primaryLinkId ?? null
        const result = await linkTransformDialog(api, {
          links,
          selectedId: primaryLinkId ?? links[0]?.id,
          transformOf: (linkId) => store.getLinkTransform(linkId),
        })
        if (result === null) return
        const name = links.find((link) => link.id === result.linkId)?.displayName ?? result.linkId
        if (result.action === 'reset') {
          if (store.resetLinkTransform(result.linkId)) {
            api?.notify?.(t("bim.reset-the-coordinate-alignment-of-0", { 0: name }), 'info')
          }
          return
        }
        if (!store.setLinkTransform(result.linkId, result.transform)) return
        const { translate, rotateZ, scale } = result.transform
        api?.notify?.(
          t("bim.aligned-0-translation-1-m-rotation-2-scale-3", { 0: name, 1: translate.join(', '), 2: rotateZ, 3: scale }),
          'info',
        )
      },
    },
    // ── 碰撞组（M3） ─────────────────────────────────────────
    //
    // 碰撞检查是"两个链接之间"的动作，所以只有在至少两条链接时才可用；
    // 结果列表在底部栏「碰撞结果」标签页，点一条会跨链接选中两个构件并定位。
    {
      id: 'bim.clash-check',
      tab: BIM_RIBBON_TAB_ID,
      group: BIM_CLASH_GROUP.id,
      groupLabel: BIM_CLASH_GROUP.label,
      title: t("bim.clash-check"),
      order: 50,
      size: 'small',
      icon: ICON_CLASH,
      hint: t("bim.choose-two-links-and-a-clearance-threshold-to"),
      enabled: () => hasLinks() && state().links.length >= 2 && state().clashStatus !== 'running',
      disabledReason: () => {
        if (state().clashStatus === 'running') return t("bim.computing-clashes-please-wait")
        if (state().links.length < 2) return t("bim.import-at-least-two-ifc-links-to-run-a-clash")
        return t("bim.no-link-is-available")
      },
      run: async () => {
        await clashCheckDialog(api, {
          links: store.getLinks(),
          selectedId: state().selection?.primaryLinkId ?? null,
          onRun: async (input) => {
            const clashes = await store.runClashCheck(input)
            if (clashes === null) {
              const error = state().clashError
              return {
                ok: false,
                message: error?.message ?? t("bim.the-clash-check-did-not-finish-check-the-links"),
              }
            }
            // 结果算完后切到「碰撞结果」标签（旧宿主没有 dock 时打开 bottom 面板）。
            api?.shell?.openPanel?.(CLASH_PANEL_ID)
            return { ok: true, count: clashes.length }
          },
        })
      },
    },
    {
      id: 'bim.clash-clear',
      tab: BIM_RIBBON_TAB_ID,
      group: BIM_CLASH_GROUP.id,
      groupLabel: BIM_CLASH_GROUP.label,
      title: t("bim.clear-results"),
      order: 51,
      size: 'small',
      icon: ICON_SELECT_NONE,
      hint: t("bim.clear-the-current-project-s-clash-results-view"),
      enabled: () => state().clashes.length > 0 && state().clashStatus !== 'running',
      disabledReason: () => (
        state().clashes.length > 0 ? t("bim.computing-clashes-please-wait") : t("bim.no-clash-results")
      ),
      run: () => {
        if (store.clearClashes()) api?.notify?.(t("bim.clash-results-cleared"), 'info')
      },
    },
    // ── 显示组 ───────────────────────────────────────────────
    {
      id: 'bim.storey-filter',
      kind: 'dropdown',
      tab: BIM_RIBBON_TAB_ID,
      group: 'view',
      groupLabel: t("bim.display"),
      title: t("bim.storey-filter"),
      order: 10,
      size: 'small',
      icon: ICON_FLOOR,
      hint: t("bim.show-only-one-storey-of-one-link-choose-all"),
      enabled: () => hasLinks(),
      disabledReason: disabledOpen,
      options: () => {
        const options = [{ value: 'all', label: t("bim.all-storeys") }]
        for (const link of state().links) {
          for (const storey of link.index?.storeys ?? []) {
            const count = link.index?.storeyCounts?.get(storey.id) ?? 0
            options.push({
              value: `${link.id}::${storey.id}`,
              label: t("bim.0-1-2-elements", { 0: link.displayName, 1: storey.name, 2: count }),
            })
          }
        }
        return options
      },
      selected: () => {
        for (const link of state().links) {
          if (link.soloStoreyId !== null) return `${link.id}::${link.soloStoreyId}`
        }
        return 'all'
      },
      select: (value) => {
        if (value === 'all' || typeof value !== 'string') {
          for (const link of state().links) store.setSoloStorey(link.id, null)
          return
        }
        const index = value.indexOf('::')
        if (index <= 0) return
        const linkId = value.slice(0, index)
        const storeyId = value.slice(index + 2)
        for (const link of state().links) {
          store.setSoloStorey(link.id, link.id === linkId ? storeyId : null)
        }
      },
    },
    // ── 剖切（M2） ───────────────────────────────────────────
    //
    // 剖切是显示状态（按项目 store 现有 view 惯例随项目持久化）；同一时间只有
    // 一个剖切面，作用于全部链接的所有模型材质。关闭保留方向/偏移/翻转。
    {
      id: 'bim.section-cut',
      tab: BIM_RIBBON_TAB_ID,
      group: 'view',
      groupLabel: t("bim.display"),
      title: t("bim.section-cut"),
      order: 15,
      size: 'small',
      icon: ICON_SECTION,
      hint: t("bim.clip-all-ifc-links-with-a-horizontal-y-axis"),
      checked: () => state().section?.enabled === true,
      enabled: hasLinks,
      disabledReason: disabledOpen,
      run: async () => {
        const result = await sectionDialog(api, { state: store.getSection() })
        if (result === null) return
        if (!store.setSection(result.section)) return
        if (result.action === 'off') {
          api?.notify?.(t("bim.section-cut-disabled-offset-direction-and-flip"), 'info')
          return
        }
        api?.notify?.(`${formatSectionCut(store.getSection())}。`, 'info')
      },
    },
    {
      id: 'bim.section-off',
      tab: BIM_RIBBON_TAB_ID,
      group: 'view',
      groupLabel: t("bim.display"),
      title: t("bim.disable-section-cut"),
      order: 16,
      size: 'small',
      icon: ICON_SECTION_OFF,
      hint: t("bim.disable-the-section-cut-and-clear-clipping"),
      enabled: () => state().section?.enabled === true,
      disabledReason: () => t("bim.no-section-cut-is-active"),
      run: () => {
        if (!store.setSection({ enabled: false })) return
        api?.notify?.(t("bim.section-cut-disabled-offset-direction-and-flip"), 'info')
      },
    },
    {
      id: 'bim.color-by-property',
      tab: BIM_RIBBON_TAB_ID,
      group: 'view',
      groupLabel: t("bim.display"),
      title: t("bim.color-by-property"),
      order: 17,
      size: 'small',
      icon: ICON_COLOR,
      hint: t("bim.choose-a-property-set-and-property-name-to"),
      enabled: () => hasLinks(),
      disabledReason: disabledOpen,
      run: async () => {
        const links = store.getLinks()
        const current = state()
        const primaryLinkId = current.selection?.primaryLinkId ?? null
        const result = await propertyColorDialog(api, {
          links,
          selectedId: primaryLinkId ?? links[0]?.id,
          ruleOf: (linkId) => store.getPropertyColorRule(linkId),
          catalogOf: (linkId) => store.loadPropertyCatalog(linkId),
        })
        if (result === null) return
        const name = links.find((link) => link.id === result.linkId)?.displayName ?? result.linkId
        if (result.action === 'clear') {
          if (store.clearPropertyColor(result.linkId)) {
            api?.notify?.(t("bim.restored-coloring-by-ifc-type-for-0", { 0: name }), 'info')
          }
          return
        }
        const outcome = await store.applyPropertyColor(result.linkId, {
          propertySet: result.propertySet,
          propertyName: result.propertyName,
        })
        if (outcome?.ok === true) {
          const counts = outcome.counts
          api?.notify?.(
            t("bim.0-is-colored-by-1-2", { 0: name, 1: result.propertySet, 2: result.propertyName }) +
              t("bim.0-with-values-1-missing", { 0: counts.value, 1: counts.missing }) +
              t("bim.0-empty-1-with-conflicting-values", { 0: counts.empty, 1: counts.conflict }),
            'info',
          )
        }
      },
    },
    {
      id: 'bim.isolate',
      tab: BIM_RIBBON_TAB_ID,
      group: 'view',
      groupLabel: t("bim.display"),
      title: t("bim.isolate-selected"),
      order: 20,
      size: 'small',
      icon: ICON_ISOLATE,
      hint: t("bim.show-only-this-element-of-the-selected-element"),
      enabled: hasSelection,
      disabledReason: disabledSelection,
      run: () => {
        store.isolateSelected()
      },
    },
    // ── 选择组：全选 / 反选 / 取消选择 ─────────────────────────
    //
    // 独立成组（而不是塞进「显示」）：全选/反选是**选择集**操作，与楼层过滤/
    // 隐藏/隔离是两类动作。候选集始终是跨链接的当前可见构件，隐藏的楼层/
    // 隔离外的构件不会被全选偷偷加进来。
    {
      id: 'bim.select-all',
      tab: BIM_RIBBON_TAB_ID,
      group: 'selection',
      groupLabel: selectionText('selection.ribbon.group'),
      title: selectionText('selection.ribbon.selectAll'),
      order: 21,
      size: 'small',
      icon: ICON_SELECT_ALL,
      hint: selectionText('selection.ribbon.selectAllHint'),
      enabled: hasVisible,
      disabledReason: disabledVisible,
      run: () => {
        const count = store.selectAllVisible()
        if (count === 0) {
          api?.notify?.(selectionText('selection.ribbon.noVisible'), 'warn')
          return
        }
        api?.notify?.(selectionText('selection.ribbon.selected', { count }), 'info')
      },
    },
    {
      id: 'bim.invert-selection',
      tab: BIM_RIBBON_TAB_ID,
      group: 'selection',
      groupLabel: selectionText('selection.ribbon.group'),
      title: selectionText('selection.ribbon.invert'),
      order: 22,
      size: 'small',
      icon: ICON_INVERT,
      hint: selectionText('selection.ribbon.invertHint'),
      enabled: hasVisible,
      disabledReason: disabledVisible,
      run: () => {
        if (!hasVisible()) {
          api?.notify?.(selectionText('selection.ribbon.noVisible'), 'warn')
          return
        }
        const count = store.invertVisibleSelection()
        api?.notify?.(selectionText('selection.ribbon.inverted', { count }), 'info')
      },
    },
    {
      id: 'bim.clear-selection',
      tab: BIM_RIBBON_TAB_ID,
      group: 'selection',
      groupLabel: selectionText('selection.ribbon.group'),
      title: selectionText('selection.ribbon.clear'),
      order: 23,
      size: 'small',
      icon: ICON_SELECT_NONE,
      hint: selectionText('selection.ribbon.clearHint'),
      enabled: hasSelection,
      disabledReason: disabledSelection,
      run: () => {
        store.clearSelection()
      },
    },
    {
      id: 'bim.hide-selected',
      tab: BIM_RIBBON_TAB_ID,
      group: 'view',
      groupLabel: t("bim.display"),
      title: t("bim.hide-selected"),
      order: 25,
      size: 'small',
      icon: ICON_HIDE,
      hint: t("bim.hide-selected-elements-from-display-within"),
      enabled: () => hasSelection() && !selectedHidden(),
      disabledReason: () => (hasSelection() ? t("bim.selected-elements-are-hidden-use-show-all-to") : disabledSelection()),
      run: () => {
        store.hideSelected()
      },
    },
    {
      id: 'bim.show-all',
      tab: BIM_RIBBON_TAB_ID,
      group: 'view',
      groupLabel: t("bim.display"),
      title: t("bim.show-all"),
      order: 30,
      size: 'small',
      icon: ICON_ALL,
      hint: t("bim.clear-isolation-storey-filters-and-storey"),
      enabled: () => hasLinks(),
      disabledReason: disabledOpen,
      run: () => {
        store.showAll()
      },
    },
    {
      id: 'bim.zoom-selection',
      tab: BIM_RIBBON_TAB_ID,
      group: 'view',
      groupLabel: t("bim.display"),
      title: t("bim.zoom-to-selection"),
      order: 35,
      size: 'small',
      icon: ICON_ZOOM_SELECTION,
      hint: t("bim.move-the-camera-to-the-selected-elements"),
      enabled: hasSelection,
      disabledReason: disabledSelection,
      run: () => {
        store.fitSelected()
      },
    },
    {
      id: 'bim.zoom-all',
      tab: BIM_RIBBON_TAB_ID,
      group: 'view',
      groupLabel: t("bim.display"),
      title: t("bim.zoom-to-all"),
      order: 40,
      size: 'small',
      icon: ICON_ZOOM,
      hint: t("bim.move-the-camera-to-the-bounding-box-of-all"),
      enabled: () => hasLinks(),
      disabledReason: disabledOpen,
      run: () => {
        store.fitAll()
      },
    },
    {
      id: 'bim.screenshot',
      tab: BIM_RIBBON_TAB_ID,
      group: 'view',
      groupLabel: t("bim.display"),
      title: t("bim.screenshot"),
      order: 45,
      size: 'small',
      icon: ICON_SCREENSHOT,
      hint: t("bim.save-the-current-3d-view-as-png-with-current"),
      enabled: hasLinks,
      disabledReason: disabledOpen,
      run: async () => {
        const root = store.getViewportRoot?.() ?? null
        if (root === null) {
          api?.notify?.(t("bim.screenshot-failed-the-3d-viewport-is-not-mounted"), 'warn')
          return
        }
        try {
          const result = await saveViewportScreenshot(root, { filenamePrefix: 'bim' })
          api?.notify?.(
            result.includedOverlays === false
              ? t("bim.screenshot-saved-3d-view-only-overlays-degraded", { 0: result.filename })
              : t("bim.screenshot-saved-0", { 0: result.filename }),
            result.includedOverlays === false ? 'warn' : 'info',
          )
        } catch (error) {
          api?.notify?.(
            t("bim.screenshot-failed-0", { 0: error instanceof Error ? error.message : String(error) }),
            'error',
          )
        }
      },
    },
  ]
}

/**
 * 注册页签 + 命令，返回一个统一注销函数。
 *
 * 老宿主没有功能区时**显式提示**而不是静默：面板仍然可用（左栏/功能区缺失
 * 时导入只能依赖 API），但用户应该知道按钮去哪了。
 */
export function registerBimRibbon(api, store) {
  const registerTab =
    typeof api?.shell?.registerRibbonTab === 'function'
      ? api.shell.registerRibbonTab.bind(api.shell)
      : typeof api?.registerRibbonTab === 'function'
        ? api.registerRibbonTab.bind(api)
        : undefined
  const registerCommand =
    typeof api?.shell?.registerRibbonCommand === 'function'
      ? api.shell.registerRibbonCommand.bind(api.shell)
      : typeof api?.registerRibbonCommand === 'function'
        ? api.registerRibbonCommand.bind(api)
        : undefined
  if (typeof registerTab !== 'function' || typeof registerCommand !== 'function') {
    api?.notify?.(
      t("bim.this-host-has-no-ribbon-api-registerribbontab"),
      'warn',
    )
    return () => {}
  }
  // 先隐藏宿主的文件命令，再挂页签/命令：避免首帧闪一下"新建"再消失。
  const disposers = [hideHostFileCommands(api), registerTab(BIM_RIBBON_TAB)]
  for (const command of createBimRibbonCommands({ store, api })) {
    disposers.push(registerCommand(command))
  }
  return () => {
    for (const dispose of disposers) dispose()
  }
}

/** 页签按钮的 tooltip 文案（诊断/测试用）。 */
export function ribbonStatusText(store) {
  const state = store.getState()
  if (state.projectPath === null && state.links.length === 0) return t("bim.no-project-open-0", { 0: DEFAULT_PROJECT_NAME })
  return projectFilterText(state.links)
}
