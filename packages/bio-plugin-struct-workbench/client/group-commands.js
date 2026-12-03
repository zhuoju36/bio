/**
 * 通用编组（ADR-0035）的功能区命令：新建 / 重命名 / 删除 / 加入 / 移出。
 *
 * 从 `index.js` 拆出来是为可测：命令契约（id / tab / enabled / disabledReason /
 * run 的实际请求参数）要能在不起完整客户端插件的情况下断言，否则只能靠真机
 * 验收——锁定态禁用、无选中禁用这类决策点最容易在重构里悄悄失效。
 */

import {
  openAssignGroupDialog,
  openCreateGroupDialog,
  openDeleteGroupDialog,
  openGroupColorDialog,
  openRenameGroupDialog,
  openUnassignGroupDialog,
} from './group-dialog.js'
import { openGroupBatchAssignDialog } from './group-batch-dialog.js'
import { documentNodesOf } from './nodes.js'
import { t } from './i18n.js'
import { blockedNotice, canEditModel, guardModelEdit } from './model-lock.js'

/**
 * 通用编组（ADR-0035）的功能区命令：新建 / 重命名 / 删除 / 加入 / 移出。
 *
 * ## 命令放在「建模」页的「编组」组
 *
 * 编组服务于"管理与选择"：建完组马上要用它过滤构件表、框选/隐藏组内构件。
 * 放在建模页（而不是定义页）与"选中构件"这个前置条件一致——五个命令都读
 * 当前选择，用户不用先切页。
 *
 * ## enabled 与 run 双层判断
 *
 * `enabled()` 让按钮灰掉并说明原因（锁定 / 没有选中 / 没有编组可选）；
 * `run()` 仍走 `guardModelEdit` 再挡一次——按钮状态是渲染时的快照，另一个
 * 窗口可能刚锁定模型。两层读的是同一份 store 状态。
 *
 * ## 只认 explicit 组
 *
 * 这里**不列** resolved（特化分组）：它们没有显式成员，浏览器也拿不到特化
 * 注册表（ADR-0033）。组列表来自当前文档 `groups[].membership === 'explicit'`。
 */
export function createGroupCommands({ api, source, store }) {
  const icon =
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
    'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M4 5h7v6H4zM13 13h7v6h-7z"/><path d="M11 8h4v5"/></svg>'
  const notify = (message, kind) => api.notify?.(message, kind)
  /** 编组编辑是文档编辑：与其它编辑命令同一动作名（锁定/求解文案一致）。 */
  const editAction = 'dialog-save'

  const canSave = () =>
    source !== undefined && typeof source.saveGroup === 'function'
  const documentGroups = () => {
    const groups = store.state.document?.groups
    return Array.isArray(groups)
      ? groups.filter(
          (group) => group !== null && typeof group === 'object' && group.membership === 'explicit',
        )
      : []
  }
  const selectedGroup = () => {
    const selection = store.state.selection
    if (selection?.kind === 'group') {
      return documentGroups().find((group) => Number(group.id) === Number(selection.id))
    }
    const filter = store.state.groupFilter
    if (filter !== null && typeof filter === 'object') {
      return documentGroups().find((group) => Number(group.id) === Number(filter.id))
    }
    return undefined
  }
  const selectedMemberIds = () => {
    const members = store.state.selectionSet?.members
    return Array.isArray(members)
      ? [...new Set(members.filter((id) => Number.isInteger(id) && id > 0))]
      : []
  }
  /**
   * 当前选中的连接（单条；视口选择一次只能有一条连接）。
   *
   * 连接行与视口连接选择都落到 `store.state.selection.kind = 'link'`，所以命令
   * 不需要区分"从树点"还是"从画布点"。
   */
  const selectedLinkIds = () => {
    if (store.state.selection?.kind !== 'link') return []
    const id = Number(store.state.selection.id)
    return Number.isInteger(id) && id > 0 ? [id] : []
  }
  /**
   * 当前选中的结点 → 坐标（**编辑端点**仍按坐标收节点成员）。
   *
   * v7 的节点成员在文档里是 `group.jointIds`（joint id 是持久身份）；但本阶段
   * 编组编辑端点仍收 v6 的 `nodeRefs` 坐标，所以提交前把 joint id 换成坐标。
   * 显示侧的成员计数读 `jointIds`（见属性面板 / 模型树），不再走这条换算。
   */
  const selectedNodeRefs = () => {
    const ids = new Set()
    const nodes = store.state.selectionSet?.nodes
    if (Array.isArray(nodes)) {
      for (const id of nodes) {
        if (Number.isInteger(id) && id > 0) ids.add(id)
      }
    }
    const primary = store.state.selection
    if (primary?.kind === 'node') {
      const id = Number(primary.id)
      if (Number.isInteger(id) && id > 0) ids.add(id)
    }
    if (ids.size === 0) return []
    const derived = documentNodesOf(store.state.document).nodes
    const byId = new Map(derived.map((node) => [node.id, node.point]))
    return [...ids]
      .map((id) => byId.get(id))
      .filter((point) => Array.isArray(point))
      .map((point) => [point[0], point[1], point[2]])
  }
  const selectedObjectCount = () =>
    selectedMemberIds().length + selectedLinkIds().length + selectedNodeRefs().length
  const referenceCountsOf = (groupId) =>
    store.groupReferenceCounts?.(groupId) ?? { members: 0, links: 0, nodes: 0 }
  const totalCountOf = (groupId) => {
    const counts = referenceCountsOf(groupId)
    return counts.members + counts.links + counts.nodes
  }
  const groupsContainingSelection = () => {
    const members = new Set(selectedMemberIds())
    const links = new Set(selectedLinkIds())
    const nodeKeys = new Set(
      selectedNodeRefs().map((point) => point.map((value) => Math.round(value / 1e-6)).join(',')),
    )
    return documentGroups()
      .filter((group) => {
        if (store.groupMembers?.(group.id)?.some((memberId) => members.has(memberId)) === true) {
          return true
        }
        if (store.groupLinks?.(group.id)?.some((linkId) => links.has(linkId)) === true) return true
        const refs = store.groupNodeRefs?.(group.id) ?? []
        return refs.some((point) =>
          nodeKeys.has(point.map((value) => Math.round(value / 1e-6)).join(',')),
        )
      })
      .map((group) => ({
        ...group,
        memberCount: totalCountOf(group.id),
      }))
  }
  const disabledReason = () => {
    if (!canSave()) return t('workbench.group.save-unavailable')
    if (store.state.locked === true) return blockedNotice(editAction)
    return t('workbench.group.solving-disabled')
  }
  const allowed = () => canSave() && canEditModel(store.state, editAction)
  const suggestGroupName = () => {
    const used = new Set(documentGroups().map((group) => String(group.name ?? '')))
    // 从 1 起找第一个没被占用的「编组 N」：删掉「编组 2」后再建，用户得到的
    // 仍是 2（不会被一个"计数 + 1"带成 4，那看起来像丢了两组）。
    for (let index = 1; index <= used.size + 1; index += 1) {
      const candidate = t('workbench.group.default-name', { index })
      if (!used.has(candidate)) return candidate
    }
    return t('workbench.group.default-name', { index: used.size + 1 })
  }
  /**
   * 组编辑成功后：刷新工作台快照，并通知视口重拉文档 / 几何。
   *
   * 为什么需要后者：视口的文档来自 `/api/state.projectDocument`，它只在
   * "文档被替换 / 几何变化"时重读；编组颜色与成员关系在**视口**里影响
   * 按组着色与阶段幽灵，不通知的话用户会看到"颜色改了、画布没变"。
   * 事件名与 `properties.js` 的 `GEOMETRY_CHANGED_EVENT` 同一个（视口插件
   * 已经在监听），这里不新造通道。
   */
  const refreshAfterSave = () => {
    store.refresh()
    try {
      const target = typeof globalThis === 'object' ? globalThis.window : undefined
      if (target !== null && target !== undefined && typeof CustomEvent === 'function') {
        target.dispatchEvent(new CustomEvent('bio:struct-geometry-changed'))
      }
    } catch {
      // 没有窗口（Node 测试）/ 无 CustomEvent：只刷新工作台快照。
    }
  }

  const commands = [
    {
      id: 'struct.group.create',
      title: () => t('workbench.group.command-create'),
      tab: 'define',
      group: 'groups',
      groupLabel: () => t('workbench.group.groups'),
      order: 60,
      // P313：编组组改小按钮（用户指定）。
      size: 'small',
      icon,
      enabled: allowed,
      disabledReason,
      run() {
        if (!guardModelEdit(store.state, editAction, notify)) return
        try {
          openCreateGroupDialog(api, {
            source,
            memberIds: selectedMemberIds(),
            linkIds: selectedLinkIds(),
            nodeRefs: selectedNodeRefs(),
            initialName: suggestGroupName(),
            onSaved: refreshAfterSave,
          })
        } catch (error) {
          notify(
            t('workbench.group.dialog-open-failed', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          )
        }
      },
    },
    {
      id: 'struct.group.rename',
      title: () => t('workbench.group.command-rename'),
      tab: 'define',
      group: 'groups',
      groupLabel: () => t('workbench.group.groups'),
      order: 61,
      size: 'small',
      icon,
      enabled: () => allowed() && selectedGroup() !== undefined,
      disabledReason: () => {
        if (!canSave() || store.state.locked === true) return disabledReason()
        return selectedGroup() === undefined
          ? t('workbench.group.select-first')
          : t('workbench.group.solving-disabled')
      },
      run() {
        if (!guardModelEdit(store.state, editAction, notify)) return
        const group = selectedGroup()
        if (group === undefined) {
          notify(t('workbench.group.select-first'), 'info')
          return
        }
        openRenameGroupDialog(api, { source, group, onSaved: refreshAfterSave })
      },
    },
    {
      id: 'struct.group.delete',
      title: () => t('workbench.group.command-delete'),
      tab: 'define',
      group: 'groups',
      groupLabel: () => t('workbench.group.groups'),
      order: 62,
      size: 'small',
      icon,
      enabled: () => allowed() && selectedGroup() !== undefined,
      disabledReason: () => {
        if (!canSave() || store.state.locked === true) return disabledReason()
        return selectedGroup() === undefined
          ? t('workbench.group.select-first')
          : t('workbench.group.solving-disabled')
      },
      run() {
        if (!guardModelEdit(store.state, editAction, notify)) return
        const group = selectedGroup()
        if (group === undefined) {
          notify(t('workbench.group.select-first'), 'info')
          return
        }
        openDeleteGroupDialog(api, {
          source,
          group,
          memberCount: totalCountOf(group.id),
          onSaved: refreshAfterSave,
        })
      },
    },
    {
      id: 'struct.group.assign',
      title: () => t('workbench.group.command-assign'),
      tab: 'define',
      group: 'groups',
      groupLabel: () => t('workbench.group.groups'),
      order: 63,
      size: 'small',
      icon,
      enabled: () => allowed() && selectedObjectCount() > 0 && documentGroups().length > 0,
      disabledReason: () => {
        if (!canSave() || store.state.locked === true) return disabledReason()
        if (selectedObjectCount() === 0) return t('workbench.group.select-objects-first')
        return documentGroups().length === 0
          ? t('workbench.group.no-groups')
          : t('workbench.group.solving-disabled')
      },
      run() {
        if (!guardModelEdit(store.state, editAction, notify)) return
        openAssignGroupDialog(api, {
          source,
          groups: documentGroups().map((group) => ({
            ...group,
            memberCount: totalCountOf(group.id),
          })),
          memberIds: selectedMemberIds(),
          linkIds: selectedLinkIds(),
          nodeRefs: selectedNodeRefs(),
          onSaved: refreshAfterSave,
        })
      },
    },
    {
      id: 'struct.group.color',
      title: () => t('workbench.group.command-color'),
      tab: 'define',
      group: 'groups',
      groupLabel: () => t('workbench.group.groups'),
      order: 64,
      size: 'small',
      icon,
      enabled: () => allowed() && selectedGroup() !== undefined,
      disabledReason: () => {
        if (!canSave() || store.state.locked === true) return disabledReason()
        return selectedGroup() === undefined
          ? t('workbench.group.select-first')
          : t('workbench.group.solving-disabled')
      },
      run() {
        if (!guardModelEdit(store.state, editAction, notify)) return
        const group = selectedGroup()
        if (group === undefined) {
          notify(t('workbench.group.select-first'), 'info')
          return
        }
        openGroupColorDialog(api, {
          source,
          group,
          color: group.attributes?.color,
          onSaved: refreshAfterSave,
        })
      },
    },
    {
      id: 'struct.group.batch-assign',
      title: () => t('workbench.group.command-batch-assign'),
      tab: 'define',
      group: 'groups',
      groupLabel: () => t('workbench.group.groups'),
      order: 65,
      size: 'small',
      icon,
      enabled: () => allowed() && documentGroups().length > 0,
      disabledReason: () => {
        if (!canSave() || store.state.locked === true) return disabledReason()
        return documentGroups().length === 0
          ? t('workbench.group.no-groups')
          : t('workbench.group.solving-disabled')
      },
      run() {
        if (!guardModelEdit(store.state, editAction, notify)) return
        const groups = documentGroups().map((group) => ({
          ...group,
          memberCount: totalCountOf(group.id),
        }))
        void openGroupBatchAssignDialog(api, {
          source,
          document: store.state.document,
          groups,
          group: selectedGroup(),
          onSaved: refreshAfterSave,
        })
      },
    },
    {
      id: 'struct.group.unassign',
      title: () => t('workbench.group.command-unassign'),
      tab: 'define',
      group: 'groups',
      groupLabel: () => t('workbench.group.groups'),
      order: 66,
      size: 'small',
      icon,
      enabled: () => allowed() && groupsContainingSelection().length > 0,
      disabledReason: () => {
        if (!canSave() || store.state.locked === true) return disabledReason()
        if (selectedObjectCount() === 0) return t('workbench.group.select-objects-first')
        return t('workbench.group.no-member-groups')
      },
      run() {
        if (!guardModelEdit(store.state, editAction, notify)) return
        openUnassignGroupDialog(api, {
          source,
          groups: groupsContainingSelection(),
          memberIds: selectedMemberIds(),
          linkIds: selectedLinkIds(),
          nodeRefs: selectedNodeRefs(),
          onSaved: refreshAfterSave,
        })
      },
    },
  ]

  /*
   * 选择 / 编组 / 锁 变化后刷新功能区。
   *
   * `enabled()` 只在功能区**渲染/刷新时**求值；点编组行只改 store，不会自动
   * 重画功能区——不订阅的话「重命名/删除」会一直停留在"未选中"的灰态，用户
   * 只能切页或等别的事件刷新。只在这些字段真变时刷新，避免每次 emit（含结果
   * 进度、提示条）都重画整条功能区。
   */
  const signatureOf = () => {
    const state = store.state ?? {}
    const groups = documentGroups()
      .map((group) => `${String(group.id)}:${String(group.name ?? '')}`)
      .join(',')
    const selected =
      state.selection === null || typeof state.selection !== 'object'
        ? ''
        : `${String(state.selection.kind)}:${String(state.selection.id)}`
    const members = Array.isArray(state.selectionSet?.members)
      ? state.selectionSet.members.join(',')
      : ''
    const filter =
      state.groupFilter === null || typeof state.groupFilter !== 'object'
        ? ''
        : String(state.groupFilter.id)
    return JSON.stringify([groups, selected, members, filter, state.locked === true])
  }
  let lastSignature = signatureOf()
  const detach =
    typeof store.subscribe === 'function'
      ? store.subscribe(() => {
          const next = signatureOf()
          if (next === lastSignature) return
          lastSignature = next
          api?.shell?.ribbon?.refresh?.()
        })
      : () => {}

  return { commands, dispose: () => detach() }
}

