/**
 * 荷载相关命令：荷载页「定义」组的「荷载样式…」「生成组合」，以及「卸载」组的删除。
 *
 * | id | tab | 行为 |
 * |---|---|---|
 * | `struct.load.style` | load | 打开「荷载样式」对话框（旧右栏荷载面板移除后，这里是唯一定义入口） |
 * | `struct.load.generate-combinations` | load | 选生成器 → 调 `source.generateCombinations(id)` → 报生成了几条 |
 * | `struct.load.edit` | load | 打开既有荷载选择器；选中后进入荷载编辑器（写 `loadSelection`） |
 * | `struct.load.remove` | load | 删除**选中的**那条荷载（独立「卸载」组）；没有选中就提示去哪选 |
 *
 * 工况/组合的「定义」入口只有 `index.js` 的 `struct.define.case` /
 * `struct.define.combination` 两条；这里曾注册过 `struct.load.case` /
 * `struct.load.combination`，与定义页重复，已删除（每个对话框恰好一个入口）。
 * 它们的 group / order 与本文件的两条共用 `load-definition`（组名「定义」），
 * 组秩按组内最小 order（10）计，因此排在整个荷载页最前。
 *
 * ## 为什么荷载样式留在这个文件（而不是挪去 index.js）
 *
 * 样式对话框的控制器与生成组合共用这里的 `guardModelEdit` / `notify` /
 * 刷新链路；把它挪到 index.js 会让同一个 `struct.load.*` 命令族分居两处、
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
 * ## 生成组合为什么不写死生成器
 *
 * 生成器清单归数据源（`source.combinationGenerators()`，服务端注册表）。宿主
 * 没桥接清单时退回 `prompt` 让用户填 id，而不是前端写死 `gb50068-auto`：
 * 写死会让"只装了另一本规范"或"改了 id"的 profile 静默生成错误组合。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'
import { guardModelEdit } from './model-lock.js'

import {
  createDialogKit,
  openLoadPickerDialog,
  openPatternDialog,
} from './load-editor-dialog.js'
import { requireConfirm } from './dialog-confirm.js'

/** 定义页：荷载样式与生成组合归到这里（与材料/截面/工况/组合同一页）。 */
const DEFINE_TAB = 'define'

/** 荷载页：只保留施加/卸载。 */
const LOAD_TAB = 'load'

/** 生成组合对话框的稳定 id（平台按 id 保证单实例 + 记忆位置）。 */
export const GENERATE_COMBINATIONS_DIALOG_ID = 'struct-workbench.generate-combinations'

/** 24×24 Inline SVG（与骨架同形：占位删掉后按钮外观不跳变）。 */
const svg = (body) =>
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  `stroke-linejoin="round" aria-hidden="true">${body}</svg>`

const ICONS = {
  load: svg('<path d="M12 3v14M7 12l5 5 5-5M4 21h16"/>'),
  settings: svg(
    '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3' +
      'M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
  ),
  unload: svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>'),
  edit: svg('<path d="M4 20h4l11-11-4-4L4 16v4z"/><path d="M13 5l4 4"/>'),
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 规范化生成器清单。
 *
 * 数据源可能给 `[{ id, label }]`、`["id"]`、`{ generators: [...] }` 或
 * `{ list: [...] }`（桥接层版本不同）。**无法识别返回 `undefined`**（不是空数组）
 * ——前者是"宿主没提供清单"，后者是"提供了但没有生成器"，两者的下一步不同。
 *
 * @param {unknown} value
 * @returns {{ id: string, label: string }[] | undefined}
 */
export function normalizeGenerators(value) {
  const list = Array.isArray(value)
    ? value
    : Array.isArray(value?.generators)
      ? value.generators
      : Array.isArray(value?.list)
        ? value.list
        : undefined
  if (list === undefined) return undefined
  const generators = []
  for (const item of list) {
    if (typeof item === 'string' && item !== '') {
      generators.push({ id: item, label: item })
      continue
    }
    if (item === null || typeof item !== 'object') continue
    if (typeof item.id !== 'string' || item.id === '') continue
    generators.push({
      id: item.id,
      label: typeof item.label === 'string' && item.label !== '' ? item.label : item.id,
    })
  }
  return generators.length === 0 ? undefined : generators
}

/**
 * 读数据源上的生成器清单（可选能力）。
 *
 * 返回 `undefined` = 宿主没提供/读失败；调用方据此退回 prompt 或报错。
 * 读失败不抛给命令调用方：清单缺失是装配状态，不是用户操作失败。
 */
export async function readCombinationGenerators(source) {
  if (source === null || typeof source !== 'object') return undefined
  for (const name of ['combinationGenerators', 'generators', 'listCombinationGenerators']) {
    const value = source[name]
    if (typeof value !== 'function') continue
    try {
      return normalizeGenerators(await value.call(source))
    } catch (error) {
      console.warn(`[bio-workbench-client] 读取组合生成器清单失败（${name}）`, error)
      return undefined
    }
  }
  return undefined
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
 * 造荷载相关命令（定义页：样式/生成组合；荷载页：删除）。
 *
 * @param {{
 *   api: object,
 *   source: object,
 *   store: object,
 *   dialogs?: { openPatternDialog?: Function, openLoadPickerDialog?: Function },
 *   prompt?: (message: string, initial?: string) => unknown,
 * }} options
 * @returns {{ commands: object[], generate: (generatorId?: string) => Promise<boolean> }}
 */
export function createLoadCommands({
  api,
  source,
  store,
  dialogs,
  prompt: promptOption,
} = {}) {
  if (store === null || typeof store !== 'object') {
    throw new Error('createLoadCommands 需要结构工作台 store（读文档与选中状态）')
  }
  const dialogFns = {
    openPatternDialog: dialogs?.openPatternDialog ?? openPatternDialog,
    openLoadPickerDialog: dialogs?.openLoadPickerDialog ?? openLoadPickerDialog,
  }
  // P155：输入框统一走平台消息对话框（api.ui.prompt），不再退回浏览器原生 prompt。
  const promptFn =
    typeof promptOption === 'function'
      ? promptOption
      : typeof api?.ui?.prompt === 'function'
        ? async (message, initial) =>
            api.ui.prompt({
              title: t('workbench.load.generate-prompt-title'),
              label: t('workbench.load.generate-prompt-label'),
              message,
              value: initial,
            })
        : undefined

  let generating = false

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
        // 写已成功；面板还会由事件再刷新一次。不把"重读失败"说成"生成失败"。
        console.warn('[bio-workbench-client] 写操作后重读快照失败', error)
      }
    }
  }

  /** 打开一个编辑对话框；失败说清"哪个窗口、为什么"。 */
  const openEditor = (openFn) => {
    if (!guardModelEdit(store?.state, 'dialog-save', notify)) return false
    try {
      openFn(api, {
        source,
        onSaved: refreshPanels,
      })
      return true
    } catch (error) {
      notify(t('workbench.load.dialog-failed', { message: messageOf(error) }), 'error')
      return false
    }
  }

  /** 用对话框让用户选生成器；返回 `undefined` 表示取消/宿主没有对话框。 */
  function askGeneratorInDialog(generators) {
    if (!canOpenDialog(api)) return undefined
    return new Promise((resolve) => {
      let settled = false
      const finish = (value) => {
        if (settled) return
        settled = true
        resolve(value)
      }
      let handle
      try {
        // P155：与其它对话框同一套外壳（compact 档 + 页脚按钮 + ✕/Esc）。
        handle = openWorkbenchDialog(api, {
          id: GENERATE_COMBINATIONS_DIALOG_ID,
          title: t('workbench.load.generate-title'),
          size: 'compact',
          height: 240,
          modal: false,
          onClose: () => finish(undefined),
        })
      } catch (error) {
        notify(t('workbench.load.generate-dialog-failed', { message: messageOf(error) }), 'error')
        finish(undefined)
        return
      }
      const doc = handle?.body?.ownerDocument ?? globalThis.document
      if (handle === null || handle === undefined || doc === null || doc === undefined) {
        finish(undefined)
        return
      }
      const kit = createDialogKit(api, doc)
      const label = doc.createElement('label')
      label.className = 'bio-form-inline-title'
      label.textContent = t('workbench.load.generator-label')
      const select = kit.select({
        className: 'bio-generate-combinations-generator',
        options: generators.map((generator) => ({
          value: generator.id,
          label: generator.label,
        })),
        value: generators[0].id,
      })
      const note = kit.note(
        'bio-generate-combinations-note',
        t('workbench.load.generate-note', { count: generators.length }),
      )
      const content = kit.element('div', 'bio-dialog-form bio-dialog-form--padded')
      content.append(label, select.element, note)
      handle.body.append(content)

      const actions = kit.element('div', 'bio-dialog-footer-actions')
      const cancel = kit.button({
        label: t('dialog.cancel'),
        className: 'bio-generate-combinations-cancel',
        size: 'sm',
        variant: 'secondary',
        onClick: () => {
          handle.close?.()
          finish(undefined)
        },
      })
      const confirm = kit.button({
        label: t('workbench.dialog.generate'),
        className: 'bio-generate-combinations-confirm',
        size: 'sm',
        variant: 'primary',
        onClick: () => {
          const value = select.value
          handle.close?.()
          finish(typeof value === 'string' && value !== '' ? value : undefined)
        },
      })
      actions.append(cancel.element, confirm.element)
      handle.footer.append(actions)
      handle.setOnSubmit?.(() => {
        const value = select.value
        handle.close?.()
        finish(typeof value === 'string' && value !== '' ? value : undefined)
      })
      handle.focusInitial?.()
    })
  }

  /** 生成组合（`generatorId` 缺省时先问用户）。 */
  async function generate(generatorId) {
    if (!guardModelEdit(store?.state, 'generate', notify)) return false
    if (generating) return false
    if (source === null || typeof source !== 'object' || typeof source.generateCombinations !== 'function') {
      notify(
        t('workbench.load.generate-no-entry'),
        'error',
      )
      return false
    }

    let chosen = generatorId
    if (typeof chosen !== 'string' || chosen === '') {
      const generators = await readCombinationGenerators(source)
      if (generators !== undefined) {
        chosen = await askGeneratorInDialog(generators)
      } else if (promptFn !== undefined) {
        const answer = await promptFn(
          t('workbench.load.generate-no-list'),
          'gb50068-auto',
        )
        chosen = typeof answer === 'string' ? answer.trim() : undefined
      } else {
        notify(
          t('workbench.load.generate-no-input'),
          'error',
        )
        return false
      }
    }
    if (typeof chosen !== 'string' || chosen === '') return false

    generating = true
    try {
      const result = await source.generateCombinations(chosen)
      if (result !== null && typeof result === 'object' && result.ok === false) {
        notify(result?.error?.message ?? t('workbench.load.generate-failed'), 'error')
        return false
      }
      const added = Array.isArray(result?.added) ? result.added.length : 0
      const skipped = Array.isArray(result?.skipped) ? result.skipped.length : undefined
      const message = t('workbench.load.generated', {
        added: String(added),
        skipped:
          skipped === undefined || skipped === 0
            ? ''
            : t('workbench.load.generated-skipped', { count: skipped }),
      })
      notify(message, 'info')
      try {
        api?.setStatus?.(message + t('workbench.undo-suffix'))
      } catch (error) {
        console.error('[bio-workbench-client] 状态栏写入失败', error)
      }
      await reloadSource()
      refreshPanels()
      return true
    } catch (error) {
      // 服务端原因（"没有恒载工况，无法判定分项系数"）原样显示。
      notify(messageOf(error), 'error')
      return false
    } finally {
      generating = false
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
        { title: '删除荷载', detail: '可以用撤销恢复。', confirmLabel: '删除', tone: 'danger' },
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
    if (!guardModelEdit(store?.state, 'dialog-save', notify)) return false
    if (source === null || typeof source !== 'object' || typeof source.document !== 'function') {
      notify(t('workbench.load.edit-no-api'), 'error')
      return false
    }
    try {
      dialogFns.openLoadPickerDialog(api, {
        source,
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
      id: 'struct.load.generate-combinations',
      title: () => t('workbench.load.generate'),
      tab: 'load',
      // 生成组合也是"定义组合"的一种入口，放在同一「定义」组末尾。
      group: 'load-definition',
      groupLabel: () => t('workbench.group.load-definition'),
      order: 13,
      size: 'small',
      icon: ICONS.settings,
      run() {
        void generate()
      },
    },
    {
      id: 'struct.load.edit',
      title: () => t('workbench.load.edit'),
      tab: LOAD_TAB,
      // 一个独立「编辑」组：逐条改既有荷载不属于"定义样式"，也不是"卸载"。
      // 45 排在三个施加组（20 / 30 / 40）之后、卸载（50）之前。
      group: 'load-edit',
      groupLabel: () => t('workbench.group.load-edit'),
      order: 45,
      size: 'small',
      icon: ICONS.edit,
      run() {
        editExisting()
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

  return { commands, generate, removeSelected, selectedLoadOf, editExisting }
}
