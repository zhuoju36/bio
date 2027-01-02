/**
 * 荷载相关命令：荷载页「定义」组的「荷载样式…」，以及「卸载」组的删除。
 *
 * | id | tab | 行为 |
 * |---|---|---|
 * | `struct.load.style` | load | 打开「荷载样式」对话框（旧右栏荷载面板移除后，这里是唯一定义入口） |
 * | `struct.load.remove` | load | 删除**选中的**那条荷载（独立「卸载」组）；没有选中就提示去哪选 |
 *
 * 「编辑荷载…」的 Ribbon 按钮（原 `struct.load.edit` 与独占的 `load-edit`「编辑」组）
 * 已按需求从荷载页移除；既有荷载选择器逻辑仍保留在 `editExisting` 供控制器调用。
 *
 * 工况/组合的「定义」入口只有 `index.js` 的 `struct.define.case` /
 * `struct.define.combination` 两条；这里曾注册过 `struct.load.case` /
 * `struct.load.combination`，与定义页重复，已删除（每个对话框恰好一个入口）。
 * 组合的自动生成入口已移入「定义荷载组合」对话框（`combination-dialog.js`），
 * 不再占用荷载页 Ribbon 的「定义」组。
 *
 * 它们的 group / order 与本文件的样式共用 `load-definition`（组名「定义」），
 * 组秩按组内最小 order（10）计，因此排在整个荷载页最前。
 *
 * ## 为什么荷载样式留在这个文件（而不是挪去 index.js）
 *
 * 样式对话框的控制器与删除荷载共用这里的 `notify` / 刷新链路；把它挪到
 * index.js 会让同一个 `struct.load.*` 命令族分居两处、
 * 注入的 `dialogs` 替身也要跟着拆。**单一来源**优先，只把 tab/group 改成
 * 定义页即可。
 *
 * ## 为什么开着对话框而不是"滚到右栏分组"
 *
 * 右栏的「分析」段已经把样式做成可编辑的列表，但它的分组标题不是可定位的
 * 锚点；"滚过去 + flash"只能告诉用户"东西在那边"。样式对话框
 * （`load-editor-dialog.js` 的 `openPatternDialog`）本来就是**新建/编辑的完整
 * 入口**，直接打开既少一步，也不会出现"滚过去了但用户还是得自己找 + 新建
 * 按钮"的半成品体验。
 *
 * ## 删除荷载为什么要求先选中
 *
 * 一条荷载按 `(patternId, loadIndex)` 寻址，没有 id、也没有稳定的顺序键。
 * Ribbon 命令拿不到"表格里鼠标停在哪一行"，所以只认 store 里的显式选中
 * （`{ kind: 'load', patternId, loadIndex }`，底栏荷载表点击写入）。
 * 没有选中就**什么都不删**，并提示到底栏荷载表里选一条——这比"猜第一条"
 * 安全得多（猜错会静默改小结果）。
 *
 */

import { t } from './i18n.js'
import { guardDialogEntry } from './lock-rules.js'
import { guardModelEdit } from './model-lock.js'

import {
  openLoadPickerDialog,
  openPatternDialog,
} from './load-editor-dialog.js'
import { requireConfirm } from './dialog-confirm.js'

/** 荷载页：只保留施加/卸载。 */
const LOAD_TAB = 'load'

/** 24×24 Inline SVG（与骨架同形：占位删掉后按钮外观不跳变）。 */
const svg = (body) =>
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  `stroke-linejoin="round" aria-hidden="true">${body}</svg>`

const ICONS = {
  load: svg('<path d="M12 3v14M7 12l5 5 5-5M4 21h16"/>'),
  unload: svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>'),
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 从 store 的选中状态里取一条荷载。
 *
 * 只认 `kind === 'load'`；`patternId` 缺省时接受 `id`（表格把 patternId 写进
 * `id` 是既有约定）。`loadIndex` 必须是非负整数：`-1` 会让服务端删掉最后一条，
 * 这种"差一位"的静默错误最难查。
 *
 * @param {object} store
 * @returns {{ patternId: number, loadIndex: number } | undefined}
 */
export function selectedLoadOf(store) {
  const state = store?.state
  // 优先读专门的荷载选中（底栏荷载表行点击写入）。
  const loadSelection = state?.loadSelection
  if (loadSelection !== null && loadSelection !== undefined && loadSelection.kind === 'load') {
    const fromLoad = normalizeLoadSelection(loadSelection)
    if (fromLoad !== undefined) return fromLoad
  }
  // 兼容"宿主/测试直接把荷载塞进通用 selection"的形态。
  const selection = state?.selection
  if (selection === null || typeof selection !== 'object') return undefined
  if (selection.kind !== 'load') return undefined
  return normalizeLoadSelection(selection)
}

/** 把 `{patternId?, id?, loadIndex?}` 规范成删除请求参数；坏值返回 undefined。 */
function normalizeLoadSelection(selection) {
  const patternId = finiteNumber(selection.patternId) ?? finiteNumber(selection.id)
  const loadIndex = finiteNumber(selection.loadIndex)
  if (patternId === undefined) return undefined
  if (loadIndex === undefined || !Number.isInteger(loadIndex) || loadIndex < 0) return undefined
  return { patternId, loadIndex }
}

/**
 * 造荷载相关命令（荷载页定义组：荷载样式；荷载页卸载组：删除）。
 *
 * @param {{
 *   api: object,
 *   source: object,
 *   store: object,
 *   dialogs?: { openPatternDialog?: Function, openLoadPickerDialog?: Function },
 * }} options
 * @returns {{ commands: object[], removeSelected: () => Promise<boolean>, selectedLoadOf: Function, editExisting: Function }}
 */
export function createLoadCommands({
  api,
  source,
  store,
  dialogs,
} = {}) {
  if (store === null || typeof store !== 'object') {
    throw new Error('createLoadCommands 需要结构工作台 store（读文档与选中状态）')
  }
  const dialogFns = {
    openPatternDialog: dialogs?.openPatternDialog ?? openPatternDialog,
    openLoadPickerDialog: dialogs?.openLoadPickerDialog ?? openLoadPickerDialog,
  }
  const notify = (message, kind = 'info') => {
    try {
      api?.notify?.(message, kind)
    } catch (error) {
      console.error('[bio-workbench-client] 提示条写入失败', error)
    }
  }

  const refreshPanels = () => {
    try {
      store.refresh?.()
    } catch (error) {
      console.error('[bio-workbench-client] 刷新面板失败', error)
    }
  }

  const reloadSource = async () => {
    if (typeof source?.reload === 'function') {
      try {
        await source.reload()
      } catch (error) {
        // 写已成功；面板还会由事件再刷新一次。不把"重读失败"说成"写失败"。
        console.warn('[bio-workbench-client] 写操作后重读快照失败', error)
      }
    }
  }

  /** 打开一个编辑对话框；失败说清"哪个窗口、为什么"。 */
  const openEditor = (openFn) => {
    if (!guardDialogEntry(store?.state, 'dialog-save', notify)) return false
    try {
      openFn(api, {
        source,
        store,
        onSaved: refreshPanels,
      })
      return true
    } catch (error) {
      notify(t('workbench.load.dialog-failed', { message: messageOf(error) }), 'error')
      return false
    }
  }

  /** 删除选中的荷载。 */
  async function removeSelected() {
    if (!guardModelEdit(store?.state, 'tree-delete', notify)) return false
    const selected = selectedLoadOf(store)
    if (selected === undefined) {
      notify(t('workbench.load.delete-no-selection'), 'info')
      return false
    }
    if (source === null || typeof source !== 'object' || typeof source.saveLoad !== 'function') {
      notify(t('workbench.load.delete-no-api'), 'error')
      return false
    }
    // P155：确认统一走宿主消息对话框；拿不到能力时**不删**并报错。
    if (
      !(await requireConfirm(
        api,
        undefined,
        t('workbench.load.delete-confirm', {
          pattern: String(selected.patternId),
          index: String(selected.loadIndex + 1),
        }),
        { title: t('workbench.confirm.delete-load-title'), detail: t('workbench.confirm.undo-detail'), confirmLabel: t('workbench.confirm.delete-label'), tone: 'danger' },
      ))
    ) {
      return false
    }

    let result
    try {
      result = await source.saveLoad({
        action: 'remove',
        patternId: selected.patternId,
        loadIndex: selected.loadIndex,
      })
    } catch (error) {
      result = { ok: false, error: { message: messageOf(error) } }
    }
    if (result === null || typeof result !== 'object' || result.ok !== true) {
      notify(result?.error?.message ?? t('workbench.load.delete-failed'), 'error')
      return false
    }
    await reloadSource()
    refreshPanels()
    try {
      api?.setStatus?.(t('workbench.loads.load-deleted'))
    } catch (error) {
      console.error('[bio-workbench-client] 状态栏写入失败', error)
    }
    return true
  }

  /**
   * 逐条编辑既有荷载。
   *
   * 选择器只负责"选哪一条"；真正的编辑仍复用施加对话框（`initial` 路径）。
   * 选中后写 `store.selectLoad`，因此「删除荷载」等依赖 `loadSelection` 的命令
   * 也重新有了入口。
   */
  function editExisting() {
    if (!guardDialogEntry(store?.state, 'dialog-save', notify)) return false
    if (source === null || typeof source !== 'object' || typeof source.document !== 'function') {
      notify(t('workbench.load.edit-no-api'), 'error')
      return false
    }
    try {
      dialogFns.openLoadPickerDialog(api, {
        source,
        store,
        onChanged: refreshPanels,
        onSelect: (selection) => {
          store?.selectLoad?.({
            kind: 'load',
            patternId: selection.patternId,
            loadIndex: selection.loadIndex,
          })
        },
      })
      return true
    } catch (error) {
      notify(t('workbench.load.edit-dialog-failed', { message: messageOf(error) }), 'error')
      return false
    }
  }

  const commands = [
    {
      id: 'struct.load.style',
      title: () => t('workbench.load.style'),
      tab: 'load',
      // 与 `struct.define.case` / `struct.define.combination` 同组（index.js 注册）：
      // 用户找"定义"时不该在荷载页的三个组里分头找。组秩按本组最小 order 计。
      group: 'load-definition',
      groupLabel: () => t('workbench.group.load-definition'),
      order: 10,
      icon: ICONS.load,
      run() {
        openEditor(dialogFns.openPatternDialog)
      },
    },
    {
      id: 'struct.load.remove',
      title: () => t('workbench.load.remove'),
      tab: LOAD_TAB,
      // 独立「卸载」组：删除作用于**任意类型**的已选荷载，归进节点 / 框架 / 面
      // 任何一组都会暗示"只删这一种"。排在三个施加组之后，
      // 因为它是"最后一步"，与施加动作分开。
      group: 'unload',
      groupLabel: () => t('workbench.group.unload'),
      // 50：排在三个施加组（20 / 30 / 40）之后；组秩按组内最小 order 计。
      order: 50,
      icon: ICONS.unload,
      run() {
        void removeSelected()
      },
    },
  ]

  return { commands, removeSelected, selectedLoadOf, editExisting }
}
