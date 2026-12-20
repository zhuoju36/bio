/**
 * 结构选择集的**客户端 AI 工具**（与 `bio.selection.v1` 只读服务互补）。
 *
 * 选择是浏览器里的会话状态，不在服务器文档里；所以读写选择只能走客户端
 * 工具，由当前结构视口的 `store` 落地。工具不复制选择规则：
 *
 *  - `struct.query_selection`：读当前选择集（构件的 `memberIds`、节点的
 *    `jointIds`、连接的 `linkId`、轴线的 `axisIds`），供 AI 后续编辑工具使用；
 *  - `struct.select_objects`：把指定对象设为当前选择（只替换选择，不改文档、
 *    不入 undo）；隐藏 / 不存在 / 类型不符的 id 放进 `ignored`，不静默丢弃。
 *
 * 两个工具都直接读写同一份视口 store；`selectMany` / `selectLink` /
 * `selectAxes` 会广播 `bio:struct-selection-changed`，工作台模型树、属性面板
 * 与 AI 动态上下文随之看到同一份选择。
 */

export const SELECTION_AI_TOOL_NAMES = Object.freeze({
  query: 'struct.query_selection',
  select: 'struct.select_objects',
})

const ID_ARRAY_DESCRIPTION =
  '正整数 id 数组；先用 struct.query_document / struct.get_document 等只读工具拿真实 id。'

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function positiveId(value) {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : null
}

function positiveIds(value) {
  if (!Array.isArray(value)) return []
  const ids = []
  const seen = new Set()
  for (const valueId of value) {
    const id = positiveId(valueId)
    if (id === null || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

function failure(message) {
  return { ok: false, error: message }
}

/** 参数数组：不合法时返回可读错误，不把字符串当数组、不静默转数字。 */
function readIdList(value, label) {
  if (value === undefined) return { ok: true, ids: [] }
  if (!Array.isArray(value)) return { ok: false, error: `${label} 必须是正整数 id 数组。` }
  const ids = []
  const invalid = []
  for (const item of value) {
    const id = positiveId(item)
    if (id === null) invalid.push(item)
    else ids.push(id)
  }
  if (invalid.length > 0) {
    return {
      ok: false,
      error: `${label} 含非正整数 id：${invalid.map((item) => JSON.stringify(item)).join('、')}。`,
    }
  }
  return { ok: true, ids: [...new Set(ids)] }
}

/** 当前选择快照（不改变状态；供查询与写入后的回执共用）。 */
export function readSelectionSnapshot(store) {
  const source = isRecord(store) ? store : {}
  const memberIds = positiveIds(source.selectedMembers)
  const jointIds = positiveIds(source.selectedNodes)
  const linkId = positiveId(source.selectedLink)
  const axisIds = positiveIds(source.selectedAxisIds)
  const total = memberIds.length + jointIds.length + (linkId === null ? 0 : 1) + axisIds.length
  const parts = []
  if (memberIds.length > 0) parts.push(`${memberIds.length} 个构件`)
  if (jointIds.length > 0) parts.push(`${jointIds.length} 个节点`)
  if (linkId !== null) parts.push('1 条连接')
  if (axisIds.length > 0) parts.push(`${axisIds.length} 条轴线`)
  return {
    count: total,
    memberIds,
    jointIds,
    linkId,
    axisIds,
    summary: total === 0 ? '未选中任何对象' : `已选中 ${parts.join('、')}`,
  }
}

function documentOf(store) {
  return isRecord(store) && isRecord(store.document) ? store.document : null
}

function hiddenJointSet(store) {
  if (!isRecord(store)) return new Set()
  const raw = store.hiddenJointIds
  return raw instanceof Set ? raw : new Set(Array.isArray(raw) ? raw : [])
}

function hiddenMemberSet(store) {
  if (isRecord(store) && typeof store.hiddenMembersForView === 'function') {
    try {
      const hidden = store.hiddenMembersForView()
      if (hidden instanceof Set) return hidden
    } catch {
      // 读视图隐藏失败时退回显式隐藏集合；不让工具本身崩掉。
    }
  }
  const raw = isRecord(store) ? store.hiddenMemberIds : undefined
  return raw instanceof Set ? raw : new Set(Array.isArray(raw) ? raw : [])
}

/** 解析并落地一次选择；返回 `{ snapshot, ignored }` 或失败结果。 */
function applySelection(store, args) {
  if (!isRecord(store)) return failure('结构视口尚未挂载：当前宿主没有可用的视口 store。')
  if (args.clear === true) {
    if (typeof store.selectMany !== 'function') return failure('当前视口不支持写入选择集。')
    store.selectMany({ members: [], nodes: [] }, { mode: 'replace' })
    return { snapshot: readSelectionSnapshot(store), ignored: [] }
  }

  const memberList = readIdList(args.memberIds, 'memberIds')
  if (!memberList.ok) return failure(memberList.error)
  const jointList = readIdList(args.jointIds, 'jointIds')
  if (!jointList.ok) return failure(jointList.error)
  const axisList = readIdList(args.axisIds, 'axisIds')
  if (!axisList.ok) return failure(axisList.error)
  let linkId = null
  if (args.linkId !== undefined) {
    linkId = positiveId(args.linkId)
    if (linkId === null) return failure('linkId 必须是正整数连接 id。')
  }

  const hasMembers = memberList.ids.length > 0 || jointList.ids.length > 0
  const hasAxis = axisList.ids.length > 0
  if (linkId !== null && (hasMembers || hasAxis)) {
    return failure('连接与构件 / 节点 / 轴线不能同时选中：连接使用单独的选择通道，请一次只传一类。')
  }
  if (hasAxis && hasMembers) {
    return failure('轴线与构件 / 节点不能同时选中：轴线使用单独的选择通道，请一次只传一类。')
  }
  if (!hasMembers && !hasAxis && linkId === null) {
    return failure('没有给出要选中的对象：至少给 memberIds / jointIds / linkId / axisIds 之一，或用 clear:true 清空。')
  }

  const document = documentOf(store)
  const ignored = []
  if (linkId !== null) {
    if (typeof store.selectLink !== 'function') return failure('当前视口不支持写入连接选择。')
    const member = Array.isArray(document?.members)
      ? document.members.find((candidate) => positiveId(candidate?.id) === linkId)
      : undefined
    if (member === undefined) {
      return failure(`连接 #${linkId} 不存在；请先用 struct.list_joints / struct.get_document 取真实 id。`)
    }
    if (member.kind !== 'link') {
      return failure(`#${linkId} 是 ${String(member.kind ?? '构件')}，不是连接；请改用 memberIds。`)
    }
    if (hiddenMemberSet(store).has(linkId)) {
      return failure(`连接 #${linkId} 当前已隐藏，不能选中；请先显示全部。`)
    }
    store.selectLink(linkId)
    return { snapshot: readSelectionSnapshot(store), ignored }
  }

  if (hasAxis) {
    if (!document) return failure('当前没有打开结构文档，无法校验轴线 id。')
    if (typeof store.selectAxes !== 'function') return failure('当前视口不支持写入轴线选择。')
    const known = new Set()
    for (const axis of Array.isArray(document.axes) ? document.axes : []) {
      const id = positiveId(axis?.id)
      if (id !== null) known.add(id)
    }
    if (known.size === 0) {
      for (const axis of Array.isArray(store.axesGeometry) ? store.axesGeometry : []) {
        const id = positiveId(axis?.id)
        if (id !== null) known.add(id)
      }
    }
    const hidden = store.hiddenAxisIds instanceof Set
      ? store.hiddenAxisIds
      : new Set(Array.isArray(store.hiddenAxisIds) ? store.hiddenAxisIds : [])
    const selected = []
    for (const id of axisList.ids) {
      if (!known.has(id)) ignored.push({ kind: 'axis', id, reason: '轴线不存在' })
      else if (hidden.has(id)) ignored.push({ kind: 'axis', id, reason: '轴线已隐藏' })
      else selected.push(id)
    }
    if (selected.length === 0) return failure('没有可被选中的轴线：请检查 id 是否存在且未隐藏。')
    store.selectAxes(selected)
    return { snapshot: readSelectionSnapshot(store), ignored }
  }

  if (!document) return failure('当前没有打开结构文档，无法校验构件 / 节点 id。')
  if (typeof store.selectMany !== 'function') return failure('当前视口不支持写入构件 / 节点选择。')
  const hidden = hiddenMemberSet(store)
  const memberById = new Map()
  for (const member of Array.isArray(document.members) ? document.members : []) {
    const id = positiveId(member?.id)
    if (id !== null) memberById.set(id, member)
  }
  const jointById = new Map()
  for (const joint of Array.isArray(document.joints) ? document.joints : []) {
    const id = positiveId(joint?.id)
    if (id !== null) jointById.set(id, joint)
  }
  const members = []
  for (const id of memberList.ids) {
    const member = memberById.get(id)
    if (member === undefined) ignored.push({ kind: 'member', id, reason: '构件不存在' })
    else if (member.kind === 'link') ignored.push({ kind: 'member', id, reason: '这是连接，请用 linkId' })
    else if (hidden.has(id)) ignored.push({ kind: 'member', id, reason: '构件已隐藏' })
    else members.push(id)
  }
  const nodes = []
  const showNodes = store.showNodes !== false
  const hiddenNodes = hiddenJointSet(store)
  for (const id of jointList.ids) {
    if (!jointById.has(id)) ignored.push({ kind: 'node', id, reason: '节点不存在' })
    else if (!showNodes) ignored.push({ kind: 'node', id, reason: '节点显示已关闭' })
    else if (hiddenNodes.has(id)) ignored.push({ kind: 'node', id, reason: '节点已隐藏' })
    else nodes.push(id)
  }
  if (members.length === 0 && nodes.length === 0) {
    return failure(
      `没有可被选中的对象：${ignored.map((entry) => `${entry.id}（${entry.reason}）`).join('、')}。`,
    )
  }
  store.selectMany({ members, nodes }, { mode: 'replace' })
  return { snapshot: readSelectionSnapshot(store), ignored }
}

/**
 * 造结构选择集 AI 工具表。
 *
 * @param {{store?: object}} options 当前结构视口 store（注册时捕获）
 */
export function createSelectionAiTools(options = {}) {
  const store = isRecord(options) ? options.store : null

  const define = ({ name, title, description, parameters, impact, handler }) => ({
    name,
    namespace: 'struct',
    title,
    description,
    parameters,
    impact,
    handler,
  })

  return [
    define({
      name: SELECTION_AI_TOOL_NAMES.query,
      title: '读取当前选择集',
      description:
        '读取用户当前在结构视口中选中的对象：返回 `memberIds`（构件）、`jointIds`（节点）、`linkId`（连接）、`axisIds`（轴线）与 `summary`。' +
        '用户说“选中的 / 当前选择”或要对选择集操作时，先调用本工具取真实 id，再传给 `struct.delete_members`、`struct.translate_members`、`struct.update_member` 等编辑工具；不要猜 id。' +
        '只读工具，不改文档。选择集超过 500 个对象时返回 `truncated:true`，不要把它当成全部选择。',
      parameters: {},
      impact: 'read',
      handler: () => {
        if (!isRecord(store)) return failure('结构视口尚未挂载：读不到当前选择集。')
        const snapshot = readSelectionSnapshot(store)
        const all = snapshot.memberIds.length + snapshot.jointIds.length + snapshot.axisIds.length
        if (all <= 500) return snapshot
        return {
          ...snapshot,
          memberIds: snapshot.memberIds.slice(0, 500),
          jointIds: snapshot.jointIds.slice(0, Math.max(0, 500 - snapshot.memberIds.length)),
          axisIds: [],
          truncated: true,
          note: `当前选择集共 ${snapshot.count} 个对象，工具最多列出 500 个 id；不要据此把部分 id 当成完整选择集。`,
        }
      },
    }),
    define({
      name: SELECTION_AI_TOOL_NAMES.select,
      title: '设置当前选择集',
      description:
        '把指定对象设为当前选择（替换现有选择；只改会话选择，不改文档、不入 undo）。' +
        '用 `memberIds` 选构件、`jointIds` 选节点（这两类可同时给），或用 `linkId` 选一条连接、用 `axisIds` 选轴线（后两类必须单独给）；`clear:true` 清空。' +
        '隐藏、不存在或类型不符的 id 会逐项放进 `ignored` 并说明原因，不静默丢弃；至少要有一个可选中对象，否则返回失败且不改当前选择。',
      parameters: {
        memberIds: { type: 'array', items: { type: 'number', integer: true }, description: ID_ARRAY_DESCRIPTION },
        jointIds: { type: 'array', items: { type: 'number', integer: true }, description: ID_ARRAY_DESCRIPTION },
        linkId: { type: 'number', integer: true, description: '一条连接 id（与 memberIds / jointIds 不能同时给）' },
        axisIds: { type: 'array', items: { type: 'number', integer: true }, description: '轴线 id 数组（与构件 / 节点不能同时给）' },
        clear: { type: 'boolean', description: 'true = 清空当前选择；与任何 id 参数同时给时以 clear 为准' },
      },
      impact: 'reversible',
      handler: (args) => {
        const input = isRecord(args) ? args : {}
        const result = applySelection(store, input)
        if (result.ok === false) return result
        return {
          ...result.snapshot,
          ...(result.ignored.length === 0 ? {} : { ignored: result.ignored }),
        }
      },
    }),
  ]
}
