/**
 * 「荷载」选项卡的命令（`struct.load.*`）。
 *
 * | id | 行为 |
 * |---|---|
 * | `struct.load.style` | 打开「荷载样式」对话框（右栏「分析」段同一份编辑器） |
 * | `struct.load.case` | 打开「荷载工况」对话框 |
 * | `struct.load.combination` | 打开「荷载组合」对话框 |
 * | `struct.load.remove` | 删除**选中的**那条荷载；没有选中就提示去哪选 |
 * | `struct.load.generate-combinations` | 选生成器 → 调 `source.generateCombinations(id)` → 报生成了几条 |
 *
 * ## 为什么优先开对话框而不是"滚到右栏分组"
 *
 * 右栏的「分析」段已经把样式/工况/组合做成可编辑的列表，但它的分组标题不是
 * 可定位的锚点；"滚过去 + flash"只能告诉用户"东西在那边"。这三个对话框
 * （`load-editor-dialog.js` 的 `openPatternDialog` / `openCaseDialog` /
 * `openCombinationDialog`）本来就是**新建/编辑的完整入口**，直接打开既少一步，
 * 也不会出现"滚过去了但用户还是得自己找 + 新建 按钮"的半成品体验。
 *
 * ## 删除荷载为什么要求先选中
 *
 * 一条荷载按 `(patternId, loadIndex)` 寻址，没有 id、也没有稳定的顺序键。
 * Ribbon 命令拿不到"表格里鼠标停在哪一行"，所以只认 store 里的显式选中
 * （`{ kind: 'load', patternId, loadIndex }`，表格/右栏以后可以写入）。
 * 没有选中就**什么都不删**，并提示到右栏或荷载表里选一条——这比"猜第一条"
 * 安全得多（猜错会静默改小结果）。
 *
 * ## 生成组合为什么不写死生成器
 *
 * 生成器清单归数据源（`source.combinationGenerators()`，服务端注册表）。宿主
 * 没桥接清单时退回 `prompt` 让用户填 id，而不是前端写死 `gb50068-auto`：
 * 写死会让"只装了另一本规范"或"改了 id"的 profile 静默生成错误组合。
 */

import { t } from './i18n.js'
import { guardModelEdit } from './model-lock.js'

import {
  openCaseDialog,
  openCombinationDialog,
  openPatternDialog,
} from './load-editor-dialog.js'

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
  groups: svg('<path d="M4 20h16M4 15h16M4 10h16M4 5h16"/>'),
  settings: svg(
    '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3' +
      'M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
  ),
  unload: svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>'),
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
  // 优先读专门的荷载选中（右栏条目 / 荷载表行点击写入）。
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
 * 造「荷载」页命令。
 *
 * @param {{
 *   api: object,
 *   source: object,
 *   store: object,
 *   dialogs?: { openPatternDialog?: Function, openCaseDialog?: Function, openCombinationDialog?: Function },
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
    openCaseDialog: dialogs?.openCaseDialog ?? openCaseDialog,
    openCombinationDialog: dialogs?.openCombinationDialog ?? openCombinationDialog,
  }
  const promptFn =
    typeof promptOption === 'function'
      ? promptOption
      : typeof globalThis.prompt === 'function'
        ? (message, initial) => globalThis.prompt(message, initial)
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
    if (typeof api?.openDialog !== 'function') return undefined
    return new Promise((resolve) => {
      let settled = false
      const finish = (value) => {
        if (settled) return
        settled = true
        resolve(value)
      }
      let handle
      try {
        handle = api.openDialog({
          id: GENERATE_COMBINATIONS_DIALOG_ID,
          title: t('workbench.load.generate-title'),
          width: 460,
          height: 220,
          modal: false,
          onClose: () => finish(undefined),
        })
      } catch (error) {
        notify(t('workbench.load.generate-dialog-failed', { message: messageOf(error) }), 'error')
        finish(undefined)
        return
      }
      const doc =
        handle?.body?.ownerDocument ??
        (typeof globalThis === 'object' ? globalThis.document : undefined)
      if (doc === undefined) {
        finish(undefined)
        return
      }
      const body = handle.body
      const label = doc.createElement('label')
      label.textContent = t('workbench.load.generator-label')
      label.style.cssText = 'display:block;margin:0 0 6px;font:12px system-ui,sans-serif;color:#9fb3c6'
      const select = doc.createElement('select')
      select.className = 'bio-generate-combinations-generator'
      select.style.cssText = 'width:100%;height:26px;margin-bottom:8px'
      for (const generator of generators) {
        const option = doc.createElement('option')
        option.value = generator.id
        option.textContent = generator.label
        select.append(option)
      }
      select.value = generators[0].id
      const note = doc.createElement('p')
      note.style.cssText = 'margin:0 0 10px;color:#7d8b9a;font:11px/1.5 system-ui,sans-serif'
      note.textContent = t('workbench.load.generate-note', { count: generators.length })
      const actions = doc.createElement('div')
      actions.style.cssText = 'display:flex;justify-content:flex-end;gap:8px'
      const cancel = doc.createElement('button')
      cancel.type = 'button'
      cancel.textContent = t('dialog.cancel')
      const confirm = doc.createElement('button')
      confirm.type = 'button'
      confirm.className = 'bio-generate-combinations-confirm is-primary'
      confirm.textContent = t('workbench.dialog.generate')
      confirm.style.cssText =
        'height:26px;padding:0 14px;border:1px solid #1d4a63;border-radius:4px;' +
        'background:#17384a;color:#d8e2ec;font:12px system-ui,sans-serif;cursor:pointer'
      cancel.addEventListener('click', () => {
        handle.close?.()
        finish(undefined)
      })
      confirm.addEventListener('click', () => {
        const value = select.value
        handle.close?.()
        finish(typeof value === 'string' && value !== '' ? value : undefined)
      })
      actions.append(cancel, confirm)
      body.append(label, select, note, actions)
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
        const answer = promptFn(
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
    if (typeof globalThis.confirm === 'function') {
      const text = t('workbench.load.delete-confirm', {
        pattern: String(selected.patternId),
        index: String(selected.loadIndex + 1),
      })
      if (globalThis.confirm(text) !== true) return false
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

  const commands = [
    {
      id: 'struct.load.style',
      title: () => t('workbench.load.style'),
      tab: DEFINE_TAB,
      group: 'load-style',
      groupLabel: () => t('workbench.group.load-style'),
      // 32：「分组」占位（30/31）之后、「工况与组合」（40/41/42）之前。
      order: 32,
      icon: ICONS.load,
      run() {
        openEditor(dialogFns.openPatternDialog)
      },
    },
    {
      id: 'struct.load.case',
      title: () => t('workbench.load.case'),
      tab: LOAD_TAB,
      group: 'load-definition',
      groupLabel: () => t('workbench.group.load-definition'),
      order: 11,
      icon: ICONS.load,
      run() {
        openEditor(dialogFns.openCaseDialog)
      },
    },
    {
      id: 'struct.load.combination',
      title: () => t('workbench.load.combination'),
      tab: LOAD_TAB,
      group: 'load-definition',
      groupLabel: () => t('workbench.group.load-definition'),
      order: 12,
      icon: ICONS.groups,
      run() {
        openEditor(dialogFns.openCombinationDialog)
      },
    },
    {
      id: 'struct.load.generate-combinations',
      title: () => t('workbench.load.generate'),
      tab: DEFINE_TAB,
      group: 'cases-combos',
      groupLabel: () => t('workbench.group.cases-combos'),
      // 42：紧跟在「工况…」（40）/「组合…」（41）之后，与它们同组。
      order: 42,
      size: 'small',
      icon: ICONS.settings,
      run() {
        void generate()
      },
    },
    {
      id: 'struct.load.remove',
      title: () => t('workbench.load.remove'),
      tab: LOAD_TAB,
      group: 'apply',
      groupLabel: () => t('workbench.group.apply'),
      order: 21,
      icon: ICONS.unload,
      run() {
        void removeSelected()
      },
    },
  ]

  return { commands, generate, removeSelected, selectedLoadOf }
}
