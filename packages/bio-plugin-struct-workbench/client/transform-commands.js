/**
 * 三维变换（P7.9）与复制类命令的功能区入口：**移动…** / **旋转…** /
 * **复制…** / **阵列…** / **镜像复制…**（P7.11）。
 *
 * 从 `index.js` 拆出来是为可测：命令契约（id / tab / enabled / disabledReason /
 * run 实际打开的对话框）要能在不起完整客户端插件的情况下断言——"空选禁用"
 * "锁定拦截"这两类决策点最容易在重构里悄悄失效。
 *
 * ## 放在「建模」页的「变换」组
 *
 * 变换是**改几何**：与轴网生成、编组同属建模动作，且都读"当前选择"。放在
 * 建模页用户不用先切页；命令只出现在选中构件 / 节点 / 连接之后（空选时禁用
 * 并说明原因，不打开一个不知道怎么用的窗口）。
 *
 * ## 两层拦截
 *
 * `enabled()` 让按钮灰掉并给出原因（只读宿主 / 空选 / 锁定 / 求解中）；
 * `run()` 仍走 `guardModelEdit` 再挡一次——按钮状态是渲染时的快照，另一个窗口
 * 可能刚锁定模型。两层读的是同一份 store 状态。
 */

import { t } from './i18n.js'
import { blockedNotice, canEditModel, guardModelEdit } from './model-lock.js'
import { documentNodesOf } from './nodes.js'
import { openArrayDialog } from './array-dialog.js'
import { openCloneDialog } from './clone-dialog.js'
import { openMirrorDialog } from './mirror-dialog.js'
import { openTransformDialog } from './transform-dialog.js'
import { idListKey } from './selection-key.js'

/** 「移动…」图标：十字箭头。 */
const MOVE_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3v18M3 12h18"/><path d="M12 3l-2.5 2.5M12 3l2.5 2.5M12 21l-2.5-2.5M12 21l2.5-2.5"/>' +
  '<path d="M3 12l2.5-2.5M3 12l2.5 2.5M21 12l-2.5-2.5M21 12l-2.5 2.5"/></svg>'

/** 「复制…」图标：两张叠起来的纸（副本语义，与移动 / 旋转一眼可分）。 */
const COPY_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="8" y="8" width="12" height="12" rx="1.5"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/></svg>'

/** 「阵列…」图标：网格点阵（重复排布语义）。 */
const ARRAY_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="4" y="4" width="4" height="4"/><rect x="10" y="4" width="4" height="4"/>' +
  '<rect x="16" y="4" width="4" height="4"/><rect x="4" y="10" width="4" height="4"/>' +
  '<rect x="10" y="10" width="4" height="4"/><rect x="16" y="10" width="4" height="4"/>' +
  '<rect x="4" y="16" width="4" height="4"/><rect x="10" y="16" width="4" height="4"/>' +
  '<rect x="16" y="16" width="4" height="4"/></svg>'

/** 「镜像复制…」图标：一条轴线 + 两侧对称的三角（镜像 = 反射副本）。 */
const MIRROR_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3v18" stroke-dasharray="2 2"/><path d="M9 6L3 12l6 6V6z"/><path d="M15 6l6 6-6 6V6z"/></svg>'

/** 「旋转…」图标：带箭头的圆弧（与移动图标形状不同，不只靠文字区分）。 */
const ROTATE_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v4h-4"/><circle cx="12" cy="12" r="1.4"/></svg>'

/** 变换命令的动作名：与其它对话框保存同一口径（锁定 / 求解文案一致）。 */
const EDIT_ACTION = 'dialog-save'

/**
 * 注册「移动…」「旋转…」两条命令。
 *
 * @param {{ api: object, source: object, store: object }} options
 * @returns {{ commands: object[], dispose: () => void }}
 */
export function createTransformCommands({ api, source, store }) {
  const notify = (message, kind) => api.notify?.(message, kind)

  /**
   * 多选 id 去重：Set O(1)（旧 `ids.includes` 在数万 id 下是 O(N²)），
   * 保持首次出现顺序、Number() 后正整数校验。
   *
   * 结果按数组对象身份缓存：功能区一次刷新会对 5 条变换命令各问一遍
   * enabled/disabledReason，同一份选择集合不必反复扫 15 万 id。真实 store
   * 每次选择变更都会换掉 selectionSet 数组对象（store.js），数组被替换即重算。
   */
  const dedupePositiveIds = (values, extraId) => {
    const ids = []
    const seen = new Set()
    for (const candidate of Array.isArray(values) ? values : []) {
      const id = Number(candidate)
      if (Number.isInteger(id) && id > 0 && !seen.has(id)) {
        seen.add(id)
        ids.push(id)
      }
    }
    if (extraId !== undefined && !seen.has(extraId)) ids.push(extraId)
    return ids
  }
  let memberIdCache = { source: undefined, length: -1, ids: [] }
  const selectedMemberIds = () => {
    const members = store.state.selectionSet?.members
    if (
      Array.isArray(members) &&
      members === memberIdCache.source &&
      members.length === memberIdCache.length
    ) {
      return memberIdCache.ids
    }
    const ids = dedupePositiveIds(members)
    if (Array.isArray(members)) {
      memberIdCache = { source: members, length: members.length, ids }
    }
    return ids
  }
  let nodeIdCache = { source: undefined, length: -1, kind: undefined, primaryId: undefined, ids: [] }
  const selectedNodeIds = () => {
    const nodes = store.state.selectionSet?.nodes
    const primary = store.state.selection
    const kind = primary?.kind
    const primaryId = primary?.id
    if (
      Array.isArray(nodes) &&
      nodes === nodeIdCache.source &&
      nodes.length === nodeIdCache.length &&
      kind === nodeIdCache.kind &&
      primaryId === nodeIdCache.primaryId
    ) {
      return nodeIdCache.ids
    }
    let extraId
    if (kind === 'node') {
      const id = Number(primaryId)
      if (Number.isInteger(id) && id > 0) extraId = id
    }
    const ids = dedupePositiveIds(nodes, extraId)
    nodeIdCache = {
      source: Array.isArray(nodes) ? nodes : undefined,
      length: Array.isArray(nodes) ? nodes.length : -1,
      kind,
      primaryId,
      ids,
    }
    return ids
  }
  const selectedLinkIds = () => {
    if (store.state.selection?.kind !== 'link') return []
    const id = Number(store.state.selection.id)
    return Number.isInteger(id) && id > 0 ? [id] : []
  }
  /** 当前选择是否至少有一个可变换对象（构件 / 派生结点 / 连接）。 */
  const hasSelection = () => {
    if (selectedMemberIds().length > 0) return true
    if (selectedLinkIds().length > 0) return true
    // 结点 id 是派生顺序号：文档里读不到对应坐标时不算"选中了节点"
    // （否则会打开一个对空集合的变换面板）。
    const ids = new Set(selectedNodeIds())
    if (ids.size === 0) return false
    return documentNodesOf(store.state.document).nodes.some((node) => ids.has(node.id))
  }
  const canTransform = () => typeof source?.transform === 'function' && hasSelection()
  /** 复制：只认构件 / 连接（节点不是文档实体，复制节点没有意义）。 */
  const hasCopySelection = () => selectedMemberIds().length > 0 || selectedLinkIds().length > 0
  const canCopy = () => typeof source?.clone === 'function' && hasCopySelection()
  /** 阵列：只阵列构件（连接没有长度 / 方向的工程含义）。 */
  const canArray = () => typeof source?.array === 'function' && selectedMemberIds().length > 0
  /** 镜像复制：与复制同一粒度（构件 / 连接；节点不是文档实体）。 */
  const canMirror = () => typeof source?.mirror === 'function' && hasCopySelection()

  const disabledReason = () => {
    if (typeof source?.transform !== 'function') return t('workbench.transform.unavailable')
    if (hasSelection()) {
      if (store.state.locked === true) return blockedNotice(EDIT_ACTION)
      return t('workbench.transform.solving-disabled')
    }
    return t('workbench.transform.blocked-empty')
  }
  const allowed = () => canTransform() && canEditModel(store.state, EDIT_ACTION)
  const copyAllowed = () => canCopy() && canEditModel(store.state, EDIT_ACTION)
  const arrayAllowed = () => canArray() && canEditModel(store.state, EDIT_ACTION)
  const mirrorAllowed = () => canMirror() && canEditModel(store.state, EDIT_ACTION)

  const copyDisabledReason = () => {
    if (typeof source?.clone !== 'function') return t('workbench.clone.unavailable')
    if (hasCopySelection()) {
      if (store.state.locked === true) return blockedNotice(EDIT_ACTION)
      return t('workbench.transform.solving-disabled')
    }
    return t('workbench.clone.blocked-empty')
  }
  const arrayDisabledReason = () => {
    if (typeof source?.array !== 'function') return t('workbench.array.unavailable')
    if (selectedMemberIds().length > 0) {
      if (store.state.locked === true) return blockedNotice(EDIT_ACTION)
      return t('workbench.transform.solving-disabled')
    }
    return t('workbench.array.blocked-empty')
  }
  const mirrorDisabledReason = () => {
    if (typeof source?.mirror !== 'function') return t('workbench.mirror.unavailable')
    if (hasCopySelection()) {
      if (store.state.locked === true) return blockedNotice(EDIT_ACTION)
      return t('workbench.transform.solving-disabled')
    }
    return t('workbench.mirror.blocked-empty')
  }

  const open = (initial) => {
    if (!guardModelEdit(store.state, EDIT_ACTION, notify)) return
    try {
      openTransformDialog(api, { source, store, initial })
    } catch (error) {
      notify(
        t('workbench.transform.dialog-failed', {
          message: error instanceof Error ? error.message : String(error),
        }),
        'error',
      )
    }
  }

  const openClone = () => {
    if (!guardModelEdit(store.state, EDIT_ACTION, notify)) return
    try {
      openCloneDialog(api, { source, store })
    } catch (error) {
      notify(
        t('workbench.clone.dialog-failed', {
          message: error instanceof Error ? error.message : String(error),
        }),
        'error',
      )
    }
  }

  const openArray = () => {
    if (!guardModelEdit(store.state, EDIT_ACTION, notify)) return
    try {
      openArrayDialog(api, { source, store })
    } catch (error) {
      notify(
        t('workbench.array.dialog-failed', {
          message: error instanceof Error ? error.message : String(error),
        }),
        'error',
      )
    }
  }

  const openMirror = () => {
    if (!guardModelEdit(store.state, EDIT_ACTION, notify)) return
    try {
      openMirrorDialog(api, { source, store })
    } catch (error) {
      notify(
        t('workbench.mirror.dialog-failed', {
          message: error instanceof Error ? error.message : String(error),
        }),
        'error',
      )
    }
  }

  const commands = [
    {
      id: 'struct.model.transform.translate',
      title: () => t('workbench.transform.move'),
      tab: 'define',
      group: 'transform',
      groupLabel: () => t('workbench.transform.group'),
      order: 50,
      // P313：变换组改小按钮（用户指定），与编组一致。
      size: 'small',
      icon: MOVE_ICON,
      enabled: allowed,
      disabledReason,
      run() {
        open('translate')
      },
    },
    {
      id: 'struct.model.transform.rotate',
      title: () => t('workbench.transform.rotate'),
      tab: 'define',
      group: 'transform',
      groupLabel: () => t('workbench.transform.group'),
      order: 51,
      size: 'small',
      icon: ROTATE_ICON,
      enabled: allowed,
      disabledReason,
      run() {
        open('rotate')
      },
    },
    {
      id: 'struct.model.transform.copy',
      title: () => t('workbench.clone.title-command'),
      tab: 'define',
      group: 'transform',
      groupLabel: () => t('workbench.transform.group'),
      order: 52,
      size: 'small',
      icon: COPY_ICON,
      enabled: copyAllowed,
      disabledReason: copyDisabledReason,
      run() {
        openClone()
      },
    },
    {
      id: 'struct.model.transform.array',
      title: () => t('workbench.array.title-command'),
      tab: 'define',
      group: 'transform',
      groupLabel: () => t('workbench.transform.group'),
      order: 53,
      size: 'small',
      icon: ARRAY_ICON,
      enabled: arrayAllowed,
      disabledReason: arrayDisabledReason,
      run() {
        openArray()
      },
    },
    {
      id: 'struct.model.transform.mirror',
      title: () => t('workbench.mirror.title-command'),
      tab: 'define',
      group: 'transform',
      groupLabel: () => t('workbench.transform.group'),
      order: 54,
      size: 'small',
      icon: MIRROR_ICON,
      enabled: mirrorAllowed,
      disabledReason: mirrorDisabledReason,
      run() {
        openMirror()
      },
    },
  ]

  /**
   * 选择变化 → 重算按钮 enabled。
   *
   * 宿主的 `ribbon.refresh()` 只在 `struct/document-changed` / `result-changed`
   * 时被调用（见 demo `app.js`），**选择**只是工作台 store 的内部状态。不补这条
   * 订阅，"先在画布选中构件、按钮还是灰的"——用户会以为功能没实现。这里只在
   * 选择签名真的变化时 refresh，避免每次面板通知都重算整条功能区。
   */
  const selectionSignature = () => {
    const selection = store.state.selection
    const primary = selection === null || selection === undefined ? '' : `${selection.kind}:${selection.id}`
    const members = idListKey(store.state.selectionSet?.members)
    const nodes = idListKey(store.state.selectionSet?.nodes)
    return `${primary}|${members}|${nodes}|${store.state.locked === true}|${store.state.solving === true}|${String(store.state.analysisStatus?.phase ?? '')}`
  }
  let lastSignature = selectionSignature()
  const unsubscribe = store.subscribe?.(() => {
    const next = selectionSignature()
    if (next === lastSignature) return
    lastSignature = next
    ;(api?.shell?.ribbon?.refresh ?? api?.refreshRibbon)?.()
  })

  return {
    commands,
    dispose() {
      if (typeof unsubscribe === 'function') unsubscribe()
    },
  }
}
