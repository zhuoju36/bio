/**
 * P349：对象页签（节点 / 框架 / 面 / 体块 / 连接）的**指定命令**。
 *
 * 这些命令原来集中在「指定」（assign）页的五组里。P349 把「指定」页拆成五个
 * 对象页签：每组命令保持自己的稳定 id、组标题、可用性、选择过滤、run 与图标，
 * 只改 `tab` 与同页内 `order`（面 30–33，体块 40–41，连接 50）。
 *
 * P14：框架 / 面的「指定截面」并入「指定」组并排第一、放大（见 `groupFor`
 * 与 `add`）；「截面」组只剩框架 / 面截面定义。
 *
 * ## 为什么单独一个模块
 *
 * 与 `transform-commands.js` 同一理由：命令契约（id / tab / group / enabled /
 * disabledReason / run 打开哪个对话框）要能在 Node 里直接断言，不需要起完整
 * 客户端插件。`index.js` 只把它注册到功能区。
 *
 * ## 命令默认作用于**当前选择**
 *
 * 每条命令读 `store.state.selectionSet`（画布框选 / Shift 追加 / 树/表选择
 * 都写同一份），按对象种类过滤；选择里没有该类型 → disabled，并且
 * `disabledReason` 写"先选择框架构件"这类可操作原因（不是"当前不可用"）。
 *
 * ## 锁定 / 求解中
 *
 * 锁定期间设置类对话框仍可打开查看，保存 / 应用按钮在对话框里禁用；只有直接
 * 写文档的即时动作（反转节点顺序）继续在入口禁用。求解中则仍在入口等待文档
 * 冻结结束（`guardDialogEntry`），避免在求解窗口打开会立即改文档的窗口。
 */

import { t } from './i18n.js'
import { ASSIGN_ICONS } from './assign-icons.js'
import { ASSIGN_GROUP_ORDER } from './object-tab-order.js'
import {
  openFrameSectionAssignDialog,
  openFrameTaperAssignDialog,
  openLinkStiffnessAssignDialog,
  openSolidSectionAssignDialog,
  openCableSectionAssignDialog,
  openCablePrestrainAssignDialog,
  openMemberOrientationAssignDialog,
  openMemberReleasesAssignDialog,
  openMemberSegmentsAssignDialog,
  openJointCsysAssignDialog,
  openJointMassAssignDialog,
  openJointSpringAssignDialog,
  openJointSupportAssignDialog,
  openNodeCoordinatesAssignDialog,
  openSolidAnalysisHint,
  openSurfaceBehaviorAssignDialog,
  openSurfaceSectionAssignDialog,
  openSurfaceThicknessAssignDialog,
  submitMemberReverse,
  jointsOfNodes,
} from './assign-dialogs.js'
import { guardDialogEntry } from './lock-rules.js'
import { blockedNotice, blockedSolvingNotice, guardModelEdit } from './model-lock.js'
import { documentNodesOf, membersById } from './nodes.js'
import { idListKey } from './selection-key.js'

/**
 * 对象页签 id（P349）：与 `bio-ui` 的 `PLATFORM_RIBBON_TABS` 一一对应。
 *
 * 用复数 `frames` / `surfaces` / `solids` / `links` 是为了不与 CAD 插件的
 * `surface` / `solid` 页签 id 冲突（同一个 shell 可能同时装配两套插件）。
 */
export const OBJECT_TABS = Object.freeze({
  nodes: 'nodes',
  frames: 'frames',
  surfaces: 'surfaces',
  solids: 'solids',
  links: 'links',
})

/**
 * 组顺序：节点 → 框架 → 面 → 体块 → 连接（按对象由点到体）。
 *
 * 每个组现在独占一个页签，`order` 只用于命令在页签内的先后；组 id（`assign.*`）
 * 保持稳定，避免切语言/改布局时把命令拆错组。
 *
 * 框架 / 面页签另有**页签内分组**（`section` / `draw` / `assign` / `view`）：
 * 用户需求 3 要求顺序固定为 截面 → 绘制 → 指定 → 视图，由
 * `object-tab-order.js` 的数值保证（见 {@link groupFor}）。
 */
const GROUPS = Object.freeze({
  nodes: { id: 'assign.nodes', tab: OBJECT_TABS.nodes, order: 10 },
  frames: { id: 'assign.frames', tab: OBJECT_TABS.frames, order: ASSIGN_GROUP_ORDER },
  surfaces: { id: 'assign.surfaces', tab: OBJECT_TABS.surfaces, order: ASSIGN_GROUP_ORDER },
  solids: { id: 'assign.solids', tab: OBJECT_TABS.solids, order: 40 },
  links: { id: 'assign.links', tab: OBJECT_TABS.links, order: 50 },
})

function groupLabelOf(group) {
  return () => t(`workbench.assign.group.${group}`)
}

/**
 * 对象页签内的分组。
 *
 * P14 用户裁决：框架 / 面页签的「指定截面」从「截面」（定义）组移入「指定」
 * 组，作为该组**第一个按钮并放大**（主操作是给选中构件指定截面，定义入口
 * 不该和它抢首位）。「截面」组此后只剩框架 / 面截面定义。
 *
 * `order` 直接用 spec 的页签内槽位：框架是 30–35、面是 30–33（都从
 * {@link ASSIGN_GROUP_ORDER} 起算）。指定截面的 30 比同组其它命令都小，排第一。
 *
 * 为什么从 20 提到 30（用户需求 3）：「绘制」组（`bio-plugin-struct` 的
 * 构件 / 三角形面 / 四边形面）占 20，旧值 20 与它撞车，`orderedGroups()`
 * 会退化成按组 id 字母序（assign < draw）。现在 截面 10 < 绘制 20 <
 * 指定 30；视图按钮组已移到视图页签，对象页签不再保留 40 槽位。
 */
function groupFor(spec) {
  if (spec.groupKey === 'nodes') {
    return { id: spec.group.id, tab: spec.group.tab, label: groupLabelOf(spec.groupKey), order: spec.order }
  }
  return {
    id: 'assign',
    tab: spec.group.tab,
    label: () => t('workbench.group.assign'),
    order: spec.order,
  }
}

/** 写文档的动作名：与其它对话框保存同一口径（锁定 / 求解文案一致）。 */
const EDIT_ACTION = 'dialog-save'

function positiveIds(values) {
  const ids = []
  // 去重用 Set：大选集（数万~十几万 id）下 `includes` 是 O(N²)。
  // 顺序仍是首次出现顺序，校验口径与旧实现一致（Number() 后可正整数）。
  const seen = new Set()
  for (const candidate of Array.isArray(values) ? values : []) {
    const id = Number(candidate)
    if (Number.isInteger(id) && id > 0 && !seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
  }
  return ids
}

/**
 * 选择快照按**选择对象身份**缓存。
 *
 * 功能区一次刷新会依次问十几条指定命令的 `enabled()` / `disabledReason()`，
 * 每条都调 `assignSelectionOf(store)`；全选 15 万对象时每次都从头去重 /
 * 建索引就是十几遍全量扫描。真实 store 每次选择变更都会换掉 `selectionSet`
 * 对象（`setViewportSelection` / `applyViewportVisibility` / `select`），所以
 * 用 `selectionSet` 作为 WeakMap 键、再核对 document / 构件 / 结点数组与
 * 主选中，就能在同一选择上复用同一份快照，选择一变自动重建。
 */
const assignSelectionCache = new WeakMap()

/**
 * 从 store 读命令用的选择快照。
 *
 * 主选中（`selection`）与多选集合（`selectionSet`）可能只有一个存在：点树行
 * 写主选中，视口框选写集合。两条都收，去重后按文档顺序过滤。
 */
export function assignSelectionOf(store) {
  const state = store?.state ?? {}
  const document = state.document
  const selection = state.selection
  const selectionSet = state.selectionSet
  const selectionSetIsObject = selectionSet !== null && typeof selectionSet === 'object'
  const memberSource = selectionSetIsObject ? selectionSet.members : undefined
  const nodeSource = selectionSetIsObject ? selectionSet.nodes : undefined
  const cached = selectionSetIsObject ? assignSelectionCache.get(selectionSet) : undefined
  if (
    cached !== undefined &&
    cached.document === document &&
    cached.selectionKind === selection?.kind &&
    cached.selectionId === selection?.id &&
    cached.memberSource === memberSource &&
    cached.nodeSource === nodeSource &&
    cached.memberLength === (Array.isArray(memberSource) ? memberSource.length : -1) &&
    cached.nodeLength === (Array.isArray(nodeSource) ? nodeSource.length : -1)
  ) {
    return cached.snapshot
  }
  const memberIds = positiveIds(memberSource)
  const nodeIds = positiveIds(nodeSource)
  const memberIdSet = new Set(memberIds)
  const nodeIdSet = new Set(nodeIds)
  const primaryId = Number(selection?.id)
  if (Number.isInteger(primaryId) && primaryId > 0) {
    if (selection?.kind === 'member' && !memberIdSet.has(primaryId)) {
      memberIdSet.add(primaryId)
      memberIds.push(primaryId)
    }
    if (selection?.kind === 'node' && !nodeIdSet.has(primaryId)) {
      nodeIdSet.add(primaryId)
      nodeIds.push(primaryId)
    }
  }
  const members = Array.isArray(document?.members) ? document.members : []
  // v7 把 Link 并入 `members`（`kind: 'link'`）；编辑端点仍按同一 id 工作。
  const selectedLink =
    selection?.kind === 'link' ? membersById(document).get(Number(selection.id)) : undefined
  const link = selectedLink?.kind === 'link' ? selectedLink : undefined
  /**
   * 结点列表按需计算，**按文档身份缓存**：构件 / 连接命令与 ribbon 的每次
   * refresh 都会问节点列表；v7 直接取 `document.joints`（`documentNodesOf` 只
   * 补反向引用），同一份文档只建一次索引。
   */
  const nodesOf = () => documentNodesOf(document).nodes
  /** 每个种类组合只过滤一次文档（同一份选择快照内复用）。 */
  const membersOfKindsCache = new Map()
  let selectedNodesCache
  let selectedNodesReady = false
  let jointsCache
  let jointsReady = false
  const snapshot = {
    document,
    memberIds,
    nodeIds,
    membersOfKinds(kinds) {
      const rawKinds = kinds ?? []
      const key = Array.isArray(rawKinds)
        ? `a:${rawKinds.join('\u0000')}`
        : `s:${String(rawKinds)}`
      const cachedResult = membersOfKindsCache.get(key)
      if (cachedResult !== undefined) return cachedResult
      const kindSet = Array.isArray(rawKinds) ? new Set(rawKinds) : undefined
      const result = members.filter((member) => {
        if (!memberIdSet.has(Number(member?.id))) return false
        return kindSet === undefined
          ? rawKinds.includes?.(member?.kind) === true
          : kindSet.has(member?.kind)
      })
      membersOfKindsCache.set(key, result)
      return result
    },
    /**
     * 已选结点（文档实体）。支座 / 局部坐标系都是结点属性（ADR-0057）：
     * 命令作用于结点本身，自由结点也能被指定支座 / 局部系。
     */
    joints() {
      if (!jointsReady) {
        jointsCache = jointsOfNodes(document, nodeIds)
        jointsReady = true
      }
      return jointsCache
    },
    /** 已选且**能解析到当前派生结点**的节点；用于"一次只能改一个坐标"的判定。 */
    selectedNodes() {
      if (!selectedNodesReady) {
        selectedNodesCache = nodesOf().filter((node) => nodeIdSet.has(node.id))
        selectedNodesReady = true
      }
      return selectedNodesCache
    },
    get nodes() {
      return nodesOf()
    },
    link,
  }
  if (selectionSetIsObject) {
    assignSelectionCache.set(selectionSet, {
      document,
      selectionKind: selection?.kind,
      selectionId: selection?.id,
      memberSource,
      nodeSource,
      memberLength: Array.isArray(memberSource) ? memberSource.length : -1,
      nodeLength: Array.isArray(nodeSource) ? nodeSource.length : -1,
      snapshot,
    })
  }
  return snapshot
}

/**
 * 命令的禁用原因（`undefined` = 可执行）。
 *
 * 顺序：**空选优先**（"先选对象"比"模型锁定"更能告诉用户下一步做什么），
 * 其次求解中。`enabled()` 与 `disabledReason()` 读同一份判断，避免按钮可用
 * 但点下去被另一条规则拦住。设置类对话框传 `allowLocked:true`；直接写文档
 * 的即时动作不传，锁定仍会禁用入口。
 */
export function assignDisabledReason(store, kind, options = {}) {
  const state = store?.state ?? {}
  const selection = assignSelectionOf(store)
  const solving = state.solving === true || state.analysisStatus?.phase === 'solving'
  if (kind === 'frame') {
    if (selection.membersOfKinds(['frame']).length === 0) {
      return t('workbench.assign.disabled.frame')
    }
  } else if (kind === 'frame-cable') {
    if (selection.membersOfKinds(['frame', 'cable']).length === 0) {
      return t('workbench.assign.disabled.frame-cable')
    }
  } else if (kind === 'surface') {
    if (selection.membersOfKinds(['surface']).length === 0) {
      return t('workbench.assign.disabled.surface')
    }
  } else if (kind === 'solid') {
    if (selection.membersOfKinds(['solid']).length === 0) {
      return t('workbench.assign.disabled.solid')
    }
  } else if (kind === 'cable') {
    if (selection.membersOfKinds(['cable']).length === 0) {
      return t('workbench.assign.disabled.cable')
    }
  } else if (kind === 'node') {
    // 支座 / 局部系是结点属性：选中结点即可指定，不再要求"结点已有支座"。
    if (selection.nodeIds.length === 0) return t('workbench.assign.disabled.node')
  } else if (kind === 'node-coordinate') {
    // 绝对坐标只对**一个**节点有确定语义：多选时同一个新坐标会把多个节点叠到
    // 一起，因此命令直接禁用，而不是打开对话框再逐节点尝试。
    if (selection.nodeIds.length === 0) return t('workbench.assign.disabled.node-coordinate')
    if (selection.nodeIds.length > 1) {
      return t('workbench.assign.disabled.node-coordinate-single', {
        count: String(selection.nodeIds.length),
      })
    }
    if (selection.selectedNodes().length !== 1) {
      return t('workbench.assign.disabled.node-coordinate-missing')
    }
  } else if (kind === 'link') {
    if (selection.link === undefined) return t('workbench.assign.disabled.link')
  }
  if (solving) return blockedSolvingNotice(EDIT_ACTION)
  // 设置 / 指定类对话框允许在锁定态打开查看；只有会立即写文档的即时动作
  // （例如反转节点顺序）才继续在入口按锁定禁用。调用方用 allowLocked 区分。
  if (options.allowLocked !== true && state.locked === true) return blockedNotice(EDIT_ACTION)
  return undefined
}

function enabledFor(store, kind, options) {
  return () => assignDisabledReason(store, kind, options) === undefined
}

function disabledReasonFor(store, kind, options) {
  return () => assignDisabledReason(store, kind, options) ?? ''
}

/**
 * 注册「指定」页的全部命令。
 *
 * @param {{ api: object, source: object, store: object }} options
 * @returns {{ commands: object[], dispose: () => void }}
 */
export function createAssignCommands({ api, source, store }) {
  const notify = (message, kind) => api?.notify?.(message, kind)
  const onChanged = () => {
    // 写文档的唯一入口在服务端 `edit()`（撤销 / 事件 / 与求解互斥都在那一侧）；
    // 成功后重拉状态，面板、树、结果失效标记随之更新。
    if (typeof store?.refresh === 'function') store.refresh()
    else source?.reload?.()
  }

  /** 统一的 `run`：再判一次锁，然后把快照交给对话框。 */
  const run = (kind, open) => (context) => {
    if (!guardDialogEntry(store?.state, EDIT_ACTION, notify)) return
    const selection = assignSelectionOf(store)
    // 对话框打开的是快照数据，但"锁 / 求解中"必须实时读 store：用户可能在
    // 窗口开着时解锁并继续提交；写动作的可用性不能被打开那一刻的旧布尔值钉住。
    const snapshot = store?.state ?? {}
    const view =
      store === null || store === undefined
        ? snapshot
        : {
            ...snapshot,
            get locked() {
              return store.state?.locked === true
            },
            get solving() {
              return store.state?.solving === true
            },
            get analysisStatus() {
              return store.state?.analysisStatus
            },
          }
    const options = { view, store, document: selection.document, onChanged }
    if (kind === 'frame') {
      open({ ...options, members: selection.membersOfKinds(['frame']) })
      return
    }
    if (kind === 'surface') {
      open({ ...options, members: selection.membersOfKinds(['surface']) })
      return
    }
    if (kind === 'solid') {
      open({ ...options, members: selection.membersOfKinds(['solid']) })
      return
    }
    if (kind === 'cable') {
      open({ ...options, members: selection.membersOfKinds(['cable']) })
      return
    }
    if (kind === 'node') {
      open({ ...options, joints: selection.joints(), nodes: selection.nodes })
      return
    }
    if (kind === 'node-coordinate') {
      open({ ...options, node: selection.selectedNodes()[0] })
      return
    }
    if (kind === 'link') {
      open({ ...options, link: selection.link })
      return
    }
    context?.notify?.(t('workbench.assign.unknown-kind'), 'info')
  }

  /**
   * 即时动作（不开对话框）：反转选中对象的节点顺序。
   *
   * 选区只取本命令关心的构件种类，忽略同时选中的其它对象；一次请求 = 服务端
   * 一条命令 / 一步撤销。`reverseBusy` 在前一个请求未返回时拒绝第二次点击，
   * 避免连续两次反转把模型又转回去。
   */
  let reverseBusy = false
  const reverseSelected = async (kinds, disabledKind, doneKey) => {
    if (reverseBusy) return
    if (!guardModelEdit(store?.state, EDIT_ACTION, notify)) return
    const selection = assignSelectionOf(store)
    const ids = selection.membersOfKinds(kinds).map((member) => Number(member.id))
    if (ids.length === 0) {
      notify(assignDisabledReason(store, disabledKind) ?? t('workbench.assign.empty-selection'), 'info')
      return
    }
    reverseBusy = true
    try {
      const result = await submitMemberReverse({ api }, ids)
      if (result.ok !== true) {
        const message =
          typeof result.error?.message === 'string' && result.error.message !== ''
            ? result.error.message
            : t('workbench.assign.failed')
        notify(t('workbench.assign.reverse.failed', { message }), 'error')
        return
      }
      notify(t(doneKey, { count: ids.length }), 'info')
      onChanged()
    } catch (error) {
      notify(
        t('workbench.assign.reverse.failed', {
          message: error instanceof Error ? error.message : String(error),
        }),
        'error',
      )
    } finally {
      reverseBusy = false
    }
  }

  const commands = []
  const add = (spec) => {
    // P14：只有「指定截面」是大按钮（它是指定组的第一个动作，给选中构件
    // 指定截面是最常用的批量操作）；其余命令保持 small——命令名较长
    // （端部释放/面截面/节点约束…），small 让它们在页签内排得下（P137）。
    const isSection = spec.id.endsWith('-section')
    commands.push({
      id: spec.id,
      title: () => t(spec.titleKey),
      // P349：每组独占一个对象页签；P14 组按「指定」+「截面」（仅定义）收口。
      tab: groupFor(spec).tab,
      group: groupFor(spec).id,
      groupLabel: groupFor(spec).label,
      order: groupFor(spec).order,
      size: isSection ? 'large' : 'small',
      icon: spec.icon,
      enabled: spec.enabled ?? enabledFor(store, spec.kind, { allowLocked: true }),
      disabledReason: spec.disabledReason ?? disabledReasonFor(store, spec.kind, { allowLocked: true }),
      run: spec.run ?? run(spec.kind, spec.open),
    })
  }

  /* ── 节点 ─────────────────────────────────────────────────────── */
  add({
    id: 'struct.assign.node-axes',
    titleKey: 'workbench.assign.command.node-axes',
    group: GROUPS.nodes,
    groupKey: 'nodes',
    order: 10,
    icon: ASSIGN_ICONS.nodeAxes,
    kind: 'node',
    open: (options) => openJointCsysAssignDialog(api, options),
  })
  add({
    id: 'struct.assign.node-constraints',
    titleKey: 'workbench.assign.command.node-constraints',
    group: GROUPS.nodes,
    groupKey: 'nodes',
    order: 11,
    icon: ASSIGN_ICONS.nodeConstraints,
    kind: 'node',
    open: (options) => openJointSupportAssignDialog(api, options),
  })
  add({
    // 与「支座」相邻：两者都是结点上的约束；弹簧拆出来是用户裁决（ADR-0057
    // 把 `springs` 定义为独立约束方式，不再塞进支座预设）。
    id: 'struct.assign.joint-spring',
    titleKey: 'workbench.assign.command.joint-spring',
    group: GROUPS.nodes,
    groupKey: 'nodes',
    order: 12,
    icon: ASSIGN_ICONS.jointSpring,
    kind: 'node',
    open: (options) => openJointSpringAssignDialog(api, options),
  })
  add({
    // 与弹簧 / 支座并列：附加质量也是结点属性（设备、水箱），不属于质量源。
    id: 'struct.assign.joint-mass',
    titleKey: 'workbench.assign.command.joint-mass',
    group: GROUPS.nodes,
    groupKey: 'nodes',
    order: 13,
    icon: ASSIGN_ICONS.jointMass,
    kind: 'node',
    open: (options) => openJointMassAssignDialog(api, options),
  })
  add({
    id: 'struct.assign.node-coordinates',
    titleKey: 'workbench.assign.command.node-coordinates',
    group: GROUPS.nodes,
    groupKey: 'nodes',
    order: 14,
    icon: ASSIGN_ICONS.nodeCoordinates,
    kind: 'node-coordinate',
    open: (options) => openNodeCoordinatesAssignDialog(api, options),
  })

  /* ── 框架 ─────────────────────────────────────────────────────── */
  add({
    id: 'struct.assign.frame-section',
    titleKey: 'workbench.assign.command.frame-section',
    group: GROUPS.frames,
    groupKey: 'frames',
    order: 30,
    icon: ASSIGN_ICONS.frameSection,
    kind: 'frame',
    open: (options) => openFrameSectionAssignDialog(api, options),
  })
  add({
    // P4-A 索：与框架同在「框架与索」页签，「指定」组。
    id: 'struct.assign.cable-section',
    titleKey: 'workbench.assign.command.cable-section',
    group: GROUPS.frames,
    groupKey: 'frames',
    order: 31,
    icon: ASSIGN_ICONS.frameSection,
    kind: 'cable',
    open: (options) => openCableSectionAssignDialog(api, options),
  })
  add({
    id: 'struct.assign.cable-prestrain',
    titleKey: 'workbench.assign.command.cable-prestrain',
    group: GROUPS.frames,
    groupKey: 'frames',
    order: 31.5,
    icon: ASSIGN_ICONS.releases,
    kind: 'cable',
    open: (options) => openCablePrestrainAssignDialog(api, options),
  })
  add({
    id: 'struct.assign.frame-releases',
    titleKey: 'workbench.assign.command.releases',
    group: GROUPS.frames,
    groupKey: 'frames',
    order: 32,
    icon: ASSIGN_ICONS.releases,
    kind: 'frame',
    open: (options) => openMemberReleasesAssignDialog(api, options),
  })
  add({
    id: 'struct.assign.frame-orientation',
    titleKey: 'workbench.assign.command.orientation',
    group: GROUPS.frames,
    groupKey: 'frames',
    order: 33,
    icon: ASSIGN_ICONS.orientation,
    kind: 'frame',
    open: (options) => openMemberOrientationAssignDialog(api, options),
  })
  add({
    id: 'struct.assign.frame-segments',
    titleKey: 'workbench.assign.command.segments',
    group: GROUPS.frames,
    groupKey: 'frames',
    order: 34,
    icon: ASSIGN_ICONS.segments,
    kind: 'frame',
    open: (options) => openMemberSegmentsAssignDialog(api, options),
  })
  add({
    id: 'struct.assign.frame-taper',
    titleKey: 'workbench.assign.command.taper',
    group: GROUPS.frames,
    groupKey: 'frames',
    order: 35,
    icon: ASSIGN_ICONS.variableSection,
    kind: 'frame',
    open: (options) => openFrameTaperAssignDialog(api, options),
  })
  add({
    // 反转框架 / 索的 i↔j：不开对话框的一步编辑（改变局部坐标轴方向）。
    id: 'struct.assign.frame-reverse-connection',
    titleKey: 'workbench.assign.command.reverse-connection',
    group: GROUPS.frames,
    groupKey: 'frames',
    order: 36,
    icon: ASSIGN_ICONS.reverseConnection,
    enabled: enabledFor(store, 'frame-cable'),
    disabledReason: disabledReasonFor(store, 'frame-cable'),
    run: () =>
      reverseSelected(['frame', 'cable'], 'frame-cable', 'workbench.assign.reverse.connection.done'),
  })

  /* ── 面 ───────────────────────────────────────────────────────── */
  add({
    id: 'struct.assign.surface-section',
    titleKey: 'workbench.assign.command.surface-section',
    group: GROUPS.surfaces,
    groupKey: 'surfaces',
    order: 30,
    icon: ASSIGN_ICONS.surfaceSection,
    kind: 'surface',
    open: (options) => openSurfaceSectionAssignDialog(api, options),
  })
  add({
    id: 'struct.assign.surface-thickness',
    titleKey: 'workbench.assign.command.thickness',
    group: GROUPS.surfaces,
    groupKey: 'surfaces',
    order: 31,
    icon: ASSIGN_ICONS.thickness,
    kind: 'surface',
    open: (options) => openSurfaceThicknessAssignDialog(api, options),
  })
  add({
    id: 'struct.assign.surface-behavior',
    titleKey: 'workbench.assign.command.surface-behavior',
    group: GROUPS.surfaces,
    groupKey: 'surfaces',
    order: 32,
    icon: ASSIGN_ICONS.surfaceBehavior,
    kind: 'surface',
    open: (options) => openSurfaceBehaviorAssignDialog(api, options),
  })
  add({
    // 反转面角点绕序：局部 w 法向与 u 方向随之翻转，v 仍按朝上规则。
    id: 'struct.assign.surface-reverse-axes',
    titleKey: 'workbench.assign.command.reverse-surface-axes',
    group: GROUPS.surfaces,
    groupKey: 'surfaces',
    order: 33,
    icon: ASSIGN_ICONS.reverseSurfaceAxes,
    enabled: enabledFor(store, 'surface'),
    disabledReason: disabledReasonFor(store, 'surface'),
    run: () => reverseSelected(['surface'], 'surface', 'workbench.assign.reverse.surface.done'),
  })
  /* ── 体块 ─────────────────────────────────────────────────────── */
  add({
    // v8：体块也引用 SolidSection（只有 materialId），所以「指定体块截面」
    // 取代了 v7 的「体块材料」——构件不再有 materialId。
    id: 'struct.assign.solid-section',
    titleKey: 'workbench.assign.command.solid-section',
    group: GROUPS.solids,
    groupKey: 'solids',
    order: 40,
    icon: ASSIGN_ICONS.frameSection,
    kind: 'solid',
    open: (options) => openSolidSectionAssignDialog(api, options),
  })
  add({
    id: 'struct.assign.solid-analysis-hint',
    titleKey: 'workbench.assign.command.solid-hint',
    group: GROUPS.solids,
    groupKey: 'solids',
    order: 41,
    icon: ASSIGN_ICONS.solidHint,
    kind: 'solid',
    open: (options) => {
      void openSolidAnalysisHint(api, options)
    },
  })

  /* ── 连接 ─────────────────────────────────────────────────────── */
  add({
    id: 'struct.assign.link-stiffness',
    titleKey: 'workbench.assign.command.link-stiffness',
    group: GROUPS.links,
    groupKey: 'links',
    order: 50,
    icon: ASSIGN_ICONS.linkStiffness,
    kind: 'link',
    open: (options) => openLinkStiffnessAssignDialog(api, options),
  })

  /**
   * 选择 / 锁定变化 → 重算按钮 enabled。
   *
   * 宿主的 `ribbon.refresh()` 只在文档 / 结果事件时调用；选择只是工作台
   * store 的内部状态。不补这条订阅，"先在画布选中构件、按钮还是灰的"——
   * 与「变换」命令同一条理由（见 transform-commands.js）。
   */
  const selectionSignature = () => {
    const state = store?.state ?? {}
    const selection = state.selection
    const primary =
      selection === null || selection === undefined ? '' : `${selection.kind}:${selection.id}`
    const members = idListKey(state.selectionSet?.members)
    const nodes = idListKey(state.selectionSet?.nodes)
    return `${primary}|${members}|${nodes}|${state.locked === true}|${state.solving === true}`
  }
  let lastSignature = selectionSignature()
  const unsubscribe =
    typeof store?.subscribe === 'function'
      ? store.subscribe(() => {
          const next = selectionSignature()
          if (next === lastSignature) return
          lastSignature = next
          ;(api?.shell?.ribbon?.refresh ?? api?.refreshRibbon)?.()
        })
      : undefined

  return {
    commands,
    dispose: () => {
      if (typeof unsubscribe === 'function') unsubscribe()
    },
  }
}
