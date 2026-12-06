/**
 * 用户「编组」：纯函数 + 命令描述符（P212）。
 *
 * 与图层的关系：
 *  - 图层（`layerId`）仍是归属/可见/锁定的权威；编组只是**用户命名集合**，
 *    不改变归属、不参与 ByLayer 求值；
 *  - `GeoStyle.group` 在 bio-geo 里已标记废弃（P171 起图层不再用它），但字段
 *    仍在校验/持久化里保留。本批明确借它承载用户组名，从而**不改 bio-geo**；
 *    新代码只通过本文件读写它，不再把它当图层用。
 *
 * R6 起分组有两代数据：
 *  - **文档组**（R5 `document.groups`，权威）：`grp-N` + 名称 + 成员 id，参与
 *    创建/选择/解组/组管理器，写路径走 `/api/geo/groups`（一条 undo）；
 *  - **旧编组**（P212 `style.group` 字符串）：老文档仍能打开、显示、整组选择；
 *    组管理器把它列为「旧编组（兼容）」并可一键迁移成文档组。
 *
 * 映射优先级：对象在文档组里时以文档组成员为准；`style.group` 只作为**没有
 * 文档组归属**的对象的兼容虚拟组，避免同一个对象在 UI 里出现两次。旧字段的
 * 清除写空串墓碑（服务端 `mergeStyle` 无法用 undefined 删键），迁移/解组通过
 * `clearLegacyObjectIds` 与组写在**同一条 undo** 里完成。
 *
 * 本文件不碰 DOM/three/网络：`groupPatch`/`ungroupPatch` 只生成 `updateBatch`
 * 的补丁，启用规则与禁用原因可在 Node 里直接断言。
 *
 * C1 起三条命令的**可用性**只看 loaded/busy，选择写在 `selection` 元数据里：
 * 无选择时命令进入 `awaitSelection`（Enter 完成 / Esc 取消），预选满足则直接
 * 打开编组对话框或执行。`groupSelectionReason`/`ungroupSelectionReason`/
 * `selectGroupReason` 保留为动作层的最终闸门（也仍是单测里的规则参考）。
 */

import { findObject, isArchDocument, isBlockDefinition } from './geo-model.js'
import { editStateReason } from './geo-edit-commands.js'
import { selectedObjectIds, selectedObjects, isEditableObject } from './geo-commands.js'

/** 组名长度上限（与图层名同一口径）。 */
export const GROUP_NAME_MAX_LENGTH = 64

/** 副本组名固定后缀：让副本一眼看出“来自复制”，也避免与原组合并。 */
export const GROUP_COPY_SUFFIX = '（副本）'

/** 第 N 份副本的后缀（N ≥ 2）。 */
function copySuffix(index) {
  return `（副本 ${index}）`
}

const NAME_CONTROL_PATTERN = /[\u0000-\u001f\u007f]/

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 组名是否合法：字符串、去首尾空白后 1–64 字符、不含控制字符。 */
export function isValidGroupName(name) {
  if (typeof name !== 'string') return false
  const trimmed = name.trim()
  if (trimmed === '' || trimmed.length > GROUP_NAME_MAX_LENGTH) return false
  return !NAME_CONTROL_PATTERN.test(trimmed)
}

/** 合法组名的规范化（trim）；非法返回 null。 */
export function normalizeGroupName(name) {
  return isValidGroupName(name) ? name.trim() : null
}

/**
 * 单个对象的组名（去首尾空白）；没有组/字段坏掉返回空串。
 *
 * 空串是「无组」的规范表示：读写两侧都不把空串当作一个真实组名。
 */
export function groupNameOf(object) {
  if (!isRecord(object) || !isRecord(object.style)) return ''
  const group = object.style.group
  return typeof group === 'string' ? group.trim() : ''
}

/**
 * 选中对象的组名（去重、按选择顺序）。
 *
 * `selection` 可以是对象定义数组；也可以传 id 数组并把 `document` 作为第二参
 * （验收/调试读选择时更顺手）。不存在的 id 跳过，不抛异常。
 *
 * @param {Array<object|string>} selection
 * @param {object} [document]
 * @returns {string[]}
 */
/** 文档组列表（缺省空数组；坏字段跳过，不抛异常）。 */
export function documentGroupList(document) {
  if (!isArchDocument(document) || !Array.isArray(document.groups)) return []
  return document.groups.filter(
    (group) =>
      isRecord(group) &&
      typeof group.id === 'string' &&
      typeof group.name === 'string' &&
      Array.isArray(group.objectIds),
  )
}

/** 文档里全部命名选择集（缺省空数组）。 */
export function selectionSetList(document) {
  if (!isArchDocument(document) || !Array.isArray(document.selectionSets)) return []
  return document.selectionSets.filter(
    (set) =>
      isRecord(set) &&
      typeof set.id === 'string' &&
      typeof set.name === 'string' &&
      Array.isArray(set.objectIds),
  )
}

/** 名称比较口径：与图层/块名的“不区分大小写唯一”一致。 */
function nameKey(name) {
  return typeof name === 'string' ? name.trim().toLowerCase() : ''
}

/** 对象所属的文档组（文档顺序；同一对象可在多个组里，R5 允许）。 */
export function documentGroupsOfObject(document, objectId) {
  if (typeof objectId !== 'string' || objectId === '') return []
  return documentGroupList(document).filter((group) => group.objectIds.includes(objectId))
}

/** 对象所属的文档组名（文档顺序）；没有文档组返回空数组。 */
export function documentGroupNamesOfObject(document, objectId) {
  return documentGroupsOfObject(document, objectId).map((group) => group.name)
}

/** 对象是否属于任一文档组（映射优先级用）。 */
export function isInDocumentGroup(document, objectId) {
  return documentGroupsOfObject(document, objectId).length > 0
}

/**
 * 选中对象涉及的组名：**文档组优先**，没有文档组归属时才回退旧 `style.group`。
 *
 * 去重按名称（不区分大小写），顺序：先文档组在文档里的顺序，再旧编组在选中
 * 顺序里首次出现的顺序。旧测试（只有 style.group 的文档）因此逐字段不变。
 */
export function groupNamesOf(selection, document) {
  const names = []
  const seen = new Set()
  if (!Array.isArray(selection)) return names
  const objects = []
  for (const entry of selection) {
    const object =
      typeof entry === 'string'
        ? isArchDocument(document)
          ? findObject(document, entry)
          : undefined
        : entry
    if (isRecord(object)) objects.push(object)
  }
  // 文档组按文档顺序，不按选择顺序：组名列表是“对象所属组”的集合。
  for (const group of documentGroupList(document)) {
    const key = nameKey(group.name)
    if (key === '' || seen.has(key)) continue
    if (!objects.some((object) => group.objectIds.includes(object.id))) continue
    seen.add(key)
    names.push(group.name)
  }
  for (const object of objects) {
    if (isInDocumentGroup(document, object.id)) continue
    const name = groupNameOf(object)
    const key = nameKey(name)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    names.push(name)
  }
  return names
}

/**
 * 选中对象的“共同组名”：全部选中对象都在同一个非空组里时返回组名，
 * 否则（无组 / 混合组）返回 null。
 *
 * 面板与状态栏用它决定要不要显示「组：<name>」这一行。
 */
export function groupOf(selection, document) {
  const names = groupNamesOf(selection, document)
  return names.length === 1 ? names[0] : null
}

/**
 * 组内全部对象 id（文档顺序，含隐藏/锁定成员）。
 *
 *  “组选择不跨隐藏/锁定/过滤器”由调用方在交给会话前过滤，这里刻意返回完整
 *  成员表——编组/取消编组/整组变换都需要知道组里到底有谁。
 *
 * @param {object} document
 * @param {unknown} name
 * @returns {string[]}
 */
export function groupMembers(document, name) {
  const wanted = normalizeGroupName(name)
  if (wanted === null || !isArchDocument(document)) return []
  const key = nameKey(wanted)
  const group = documentGroupList(document).find((candidate) => nameKey(candidate.name) === key)
  if (group !== undefined) return [...group.objectIds]
  const ids = []
  for (const object of document.objects) {
    if (isInDocumentGroup(document, object.id)) continue
    if (groupNameOf(object) === wanted) ids.push(object.id)
  }
  return ids
}

/**
 * 选择扩展：选中对象里任一有组，就把该组全部成员并入选择（追加在末尾）。
 *
 * 单击/框选命中组内任一对象默认选整组；Ctrl/⌘ 点击单独选择成员时**不走**
 * 这里（只切换那一个 id）。
 *
 * 不过滤隐藏/锁定/过滤器：调用方（index 的拾取路径）负责再过一道闸门，
 * 否则纯函数会悄悄改变“组里到底有谁”的语义。
 *
 * @param {object} document
 * @param {string[]} ids
 * @returns {string[]}
 */
export function expandSelectionByGroup(document, ids) {
  if (!isArchDocument(document) || !Array.isArray(ids)) return []
  const kept = []
  const selected = new Set()
  for (const id of ids) {
    if (typeof id !== 'string' || id === '' || selected.has(id)) continue
    if (findObject(document, id) === undefined) continue
    selected.add(id)
    kept.push(id)
  }
  // 文档组：命中任一成员 → 并入整组。按文档组顺序补成员，顺序稳定。
  const expandedGroups = new Set()
  for (const group of documentGroupList(document)) {
    if (expandedGroups.has(group.id)) continue
    if (!group.objectIds.some((member) => selected.has(member))) continue
    expandedGroups.add(group.id)
    for (const member of group.objectIds) {
      if (selected.has(member) || findObject(document, member) === undefined) continue
      selected.add(member)
      kept.push(member)
    }
  }
  // 旧编组：只对“没有文档组归属”的对象生效（映射优先级见文件头）。
  const legacyNames = new Set()
  for (const id of kept) {
    if (isInDocumentGroup(document, id)) continue
    const name = groupNameOf(findObject(document, id))
    if (name !== '') legacyNames.add(name)
  }
  if (legacyNames.size === 0) return kept
  for (const object of document.objects) {
    if (selected.has(object.id)) continue
    if (isInDocumentGroup(document, object.id)) continue
    if (!legacyNames.has(groupNameOf(object))) continue
    selected.add(object.id)
    kept.push(object.id)
  }
  return kept
}

/** 收集 id 对应的现存对象（去重、保持顺序）。 */
function objectsOf(document, ids) {
  if (!isArchDocument(document) || !Array.isArray(ids)) return []
  const objects = []
  const seen = new Set()
  for (const id of ids) {
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue
    const object = findObject(document, id)
    if (object === undefined) continue
    seen.add(id)
    objects.push(object)
  }
  return objects
}

/**
 * 编组补丁：给每个对象写 `style.group = name`，一次 `updateBatch` = 一条 undo。
 *
 * 允许 1 个对象（命令层要求 ≥2）；纯函数只保证“给了就编”，方便测试与脚本。
 *
 * @returns {{ok:true, name:string, ids:string[], patches:object[], count:number}
 *   | {ok:false, message:string}}
 */
export function groupPatch(document, ids, name) {
  const wanted = normalizeGroupName(name)
  if (wanted === null) {
    return { ok: false, message: '组名必须是 1–64 字符、非空且不含控制字符。' }
  }
  if (!isArchDocument(document)) return { ok: false, message: '几何文档尚未加载。' }
  const objects = objectsOf(document, ids)
  if (objects.length === 0) {
    return { ok: false, message: '先选择要编组的几何对象。' }
  }
  const patches = objects.map((object) => ({
    id: object.id,
    patch: { style: { group: wanted } },
  }))
  return {
    ok: true,
    name: wanted,
    ids: objects.map((object) => object.id),
    patches,
    count: patches.length,
  }
}

/**
 * 取消编组补丁：把选中对象里**确实有组**的那些写成 `group: ''`。
 *
 * 空串是服务端可持久化的“无组”墓碑（见文件头）；没有组的对象不发补丁，
 * 避免把一次空操作也写成一条 undo。
 *
 * @returns {{ok:true, ids:string[], patches:object[], count:number, names:string[]}
 *   | {ok:false, message:string}}
 */
export function ungroupPatch(document, ids) {
  if (!isArchDocument(document)) return { ok: false, message: '几何文档尚未加载。' }
  const objects = objectsOf(document, ids).filter((object) => groupNameOf(object) !== '')
  if (objects.length === 0) {
    return { ok: false, message: '选中的对象都不在组里；没有可取消的编组。' }
  }
  const names = []
  const seen = new Set()
  for (const object of objects) {
    const name = groupNameOf(object)
    if (!seen.has(name)) {
      seen.add(name)
      names.push(name)
    }
  }
  const patches = objects.map((object) => ({
    id: object.id,
    patch: { style: { group: '' } },
  }))
  return {
    ok: true,
    ids: objects.map((object) => object.id),
    patches,
    count: patches.length,
    names,
  }
}

/** 文档里已有的组名（文档顺序、去重）。 */
export function groupNamesInDocument(document) {
  if (!isArchDocument(document)) return []
  const names = []
  const seen = new Set()
  for (const group of documentGroupList(document)) {
    const key = nameKey(group.name)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    names.push(group.name)
  }
  for (const object of document.objects) {
    if (isInDocumentGroup(document, object.id)) continue
    const name = groupNameOf(object)
    const key = nameKey(name)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    names.push(name)
  }
  return names
}

/** 新建编组对话框的默认名：第一个未被占用的「组 N」。 */
export function suggestGroupName(document) {
  const used = new Set(groupNamesInDocument(document))
  for (let index = 1; index < 10000; index += 1) {
    const candidate = `组 ${index}`
    if (!used.has(candidate)) return candidate
  }
  return `组 ${Date.now()}`
}

/**
 * 把组名截断到上限内，再由调用方拼后缀；中文名可能刚好卡在 64 字符。
 *
 * 复制后的组名必须仍能通过 `isValidGroupName`，否则副本会带着一个用户无法
 * 再次编组/查找的脏名字。
 */
function clampGroupBase(name, suffix) {
  const limit = GROUP_NAME_MAX_LENGTH - suffix.length
  if (limit <= 0) return name.slice(0, GROUP_NAME_MAX_LENGTH)
  return name.length <= limit ? name : name.slice(0, limit)
}

/**
 * 复制用的组名映射：每个源组名 → 一个不冲突的新组名。
 *
 * 规则：`组A（副本）`；已被占用时依次 `组A（副本 2）`、`（副本 3）`……
 * 冲突按**不区分大小写**判断（与图层/命名视图同一口径，避免列表里两条看起来
 * 一模一样的组）。
 *
 * @param {object} document 目标文档（决定“已占用”的集合）
 * @param {string[]} names 源组名（重复自动忽略）
 * @returns {Map<string,string>}
 */
export function copyGroupNameMap(document, names) {
  const used = new Set(groupNamesInDocument(document).map((name) => name.toLowerCase()))
  const map = new Map()
  for (const raw of Array.isArray(names) ? names : []) {
    const name = typeof raw === 'string' ? raw.trim() : ''
    if (name === '' || map.has(name)) continue
    const base = clampGroupBase(name, GROUP_COPY_SUFFIX)
    let candidate = `${base}${GROUP_COPY_SUFFIX}`
    let index = 2
    while (used.has(candidate.toLowerCase())) {
      const suffix = copySuffix(index)
      candidate = `${clampGroupBase(name, suffix)}${suffix}`
      index += 1
    }
    used.add(candidate.toLowerCase())
    map.set(name, candidate)
  }
  return map
}

/** 单个副本组名（测试/脚本便捷入口）。 */
export function copyGroupName(document, name) {
  const normalized = normalizeGroupName(name)
  if (normalized === null) return null
  return copyGroupNameMap(document, [normalized]).get(normalized) ?? null
}

/**
 * 复制路径统一改名：把创建 spec 里的 `style.group` 换成副本组名。
 *
 * 复制（偏移复制）、镜像复制、阵列复制与剪贴板粘贴最后都落到
 * `createBatch(specs)`；在提交前过这一道，副本就不会悄悄并回原组。
 * 没有 style / 没有组的 spec 原样返回（不制造空 style 对象）。
 *
 * @param {object} document 目标文档
 * @param {object[]} specs 创建规格（可带 `style`）
 * @returns {object[]}
 */
export function renameGroupStylesForCopy(document, specs) {
  if (!Array.isArray(specs) || specs.length === 0) return []
  const names = []
  for (const spec of specs) {
    if (!isRecord(spec) || !isRecord(spec.style)) continue
    const name = typeof spec.style.group === 'string' ? spec.style.group.trim() : ''
    if (name !== '') names.push(name)
  }
  if (names.length === 0) return specs
  const map = copyGroupNameMap(document, names)
  if (map.size === 0) return specs
  return specs.map((spec) => {
    if (!isRecord(spec) || !isRecord(spec.style)) return spec
    const name = typeof spec.style.group === 'string' ? spec.style.group.trim() : ''
    const renamed = map.get(name)
    if (renamed === undefined) return spec
    return { ...spec, style: { ...spec.style, group: renamed } }
  })
}

/* ─────────────────────── 文档组 / 选择集（R6） ─────────────────────── */

/** 文档组行（组管理器）：id/name/count/ids；顺序与 `document.groups` 一致。 */
export function documentGroupRows(document) {
  return documentGroupList(document).map((group) => ({
    id: group.id,
    name: group.name.trim(),
    count: group.objectIds.length,
    ids: [...group.objectIds],
    source: 'document',
  }))
}

/**
 * 旧编组行（`style.group`，兼容视图）。
 *
 * 只列**没有文档组归属**的对象：迁移后旧字段若因某些原因残留，也不会和文档组
 * 在管理器里重复出现。顺序按组名首次出现的文档顺序。
 */
export function legacyGroupRows(document) {
  if (!isArchDocument(document) || !Array.isArray(document.objects)) return []
  const order = []
  const byName = new Map()
  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    if (isInDocumentGroup(document, object.id)) continue
    const name = groupNameOf(object)
    if (name === '') continue
    const key = nameKey(name)
    let row = byName.get(key)
    if (row === undefined) {
      row = { name, ids: [], source: 'legacy' }
      byName.set(key, row)
      order.push(key)
    }
    row.ids.push(object.id)
  }
  return order.map((key) => {
    const row = byName.get(key)
    return { name: row.name, count: row.ids.length, ids: [...row.ids], source: 'legacy' }
  })
}

/** 选择集行（管理器）：id/name/count/ids。 */
export function selectionSetRows(document) {
  return selectionSetList(document).map((set) => ({
    id: set.id,
    name: set.name.trim(),
    count: set.objectIds.length,
    ids: [...set.objectIds],
  }))
}

/** 已有选择集名（文档顺序、去重）。 */
export function selectionSetNamesInDocument(document) {
  const names = []
  const seen = new Set()
  for (const set of selectionSetList(document)) {
    const key = nameKey(set.name)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    names.push(set.name)
  }
  return names
}

/** 新建选择集的默认名：第一个未被占用的「选择集 N」。 */
export function suggestSelectionSetName(document) {
  const used = new Set(
    selectionSetNamesInDocument(document).map((name) => name.trim().toLowerCase()),
  )
  for (let index = 1; index < 10000; index += 1) {
    const candidate = `选择集 ${index}`
    if (!used.has(candidate.toLowerCase())) return candidate
  }
  return `选择集 ${Date.now()}`
}

/** 按名称找选择集（不区分大小写）；不存在返回 undefined。 */
export function findSelectionSet(document, name) {
  const key = nameKey(name)
  if (key === '') return undefined
  return selectionSetList(document).find((set) => nameKey(set.name) === key)
}

/** 选择集成员 id（按存储顺序）；不存在返回空数组。 */
export function selectionSetMembers(document, idOrName) {
  const target =
    typeof idOrName === 'string'
      ? selectionSetList(document).find(
          (set) => set.id === idOrName || nameKey(set.name) === nameKey(idOrName),
        )
      : undefined
  return target === undefined ? [] : [...target.objectIds]
}

/**
 * 把“选中对象 + 组名”翻译成一次组写动作。
 *
 * 同名文档组存在时**并入**（与旧编组对话框的“并入该组”语义一致），否则创建。
 * 成员去重、保持选中顺序；块定义不能入组由服务端校验器判（UI 会先过滤）。
 */
export function groupActionForSelection(document, ids, name) {
  const wanted = normalizeGroupName(name)
  if (wanted === null) {
    return { ok: false, message: '组名必须是 1–64 字符、非空且不含控制字符。' }
  }
  if (!isArchDocument(document)) return { ok: false, message: '几何文档尚未加载。' }
  const members = []
  const seen = new Set()
  for (const id of Array.isArray(ids) ? ids : []) {
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue
    if (findObject(document, id) === undefined) continue
    seen.add(id)
    members.push(id)
  }
  if (members.length === 0) return { ok: false, message: '先选择要编组的几何对象。' }
  const existing = documentGroupList(document).find(
    (group) => nameKey(group.name) === nameKey(wanted),
  )
  if (existing !== undefined) {
    const merged = [...existing.objectIds]
    const have = new Set(merged)
    for (const id of members) {
      if (have.has(id)) continue
      have.add(id)
      merged.push(id)
    }
    return {
      ok: true,
      action: { op: 'update', id: existing.id, name: wanted, objectIds: merged },
      merged: true,
      count: merged.length,
      ids: merged,
      name: wanted,
    }
  }
  return {
    ok: true,
    action: { op: 'create', name: wanted, objectIds: members },
    merged: false,
    count: members.length,
    ids: members,
    name: wanted,
  }
}

/**
 * 解组计划：把选中对象从所有文档组里摘掉（组空了就删），旧编组一起清空。
 *
 * 返回一次 `applyGroups` 的 `actions + clearLegacyObjectIds`，所以**任意组合
 * 的文档组/旧编组解组仍是一条 undo**。
 */
export function ungroupPlan(document, ids) {
  if (!isArchDocument(document)) return { ok: false, message: '几何文档尚未加载。' }
  const selected = new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string'))
  if (selected.size === 0) return { ok: false, message: '先选择要取消编组的对象。' }
  const actions = []
  const names = []
  for (const group of documentGroupList(document)) {
    if (!group.objectIds.some((id) => selected.has(id))) continue
    names.push(group.name)
    const remaining = group.objectIds.filter((id) => !selected.has(id))
    if (remaining.length === 0) actions.push({ op: 'delete', id: group.id })
    else actions.push({ op: 'update', id: group.id, objectIds: remaining })
  }
  const clearLegacyObjectIds = []
  for (const id of selected) {
    if (isInDocumentGroup(document, id)) continue
    if (groupNameOf(findObject(document, id)) === '') continue
    clearLegacyObjectIds.push(id)
  }
  if (actions.length === 0 && clearLegacyObjectIds.length === 0) {
    return { ok: false, message: '选中的对象都不在组里；没有可取消的编组。' }
  }
  return { ok: true, actions, clearLegacyObjectIds, names }
}

/**
 * 迁移计划：把旧 `style.group` 虚拟组一次性落成文档组。
 *
 * 同名文档组存在时并入其成员；旧字段在**同一次提交**里清空。返回 `actions`
 * 与 `clearLegacyObjectIds`，用户一次 Ctrl+Z 就能整体回退。
 */
export function migrateLegacyGroupsPlan(document) {
  const rows = legacyGroupRows(document)
  if (rows.length === 0) {
    return { ok: false, message: '当前文档没有旧编组（style.group）可迁移。' }
  }
  const actions = []
  const clearLegacyObjectIds = []
  for (const row of rows) {
    clearLegacyObjectIds.push(...row.ids)
    const existing = documentGroupList(document).find(
      (group) => nameKey(group.name) === nameKey(row.name),
    )
    if (existing === undefined) {
      actions.push({ op: 'create', name: row.name, objectIds: [...row.ids] })
      continue
    }
    const merged = [...existing.objectIds]
    const have = new Set(merged)
    for (const id of row.ids) {
      if (have.has(id)) continue
      have.add(id)
      merged.push(id)
    }
    actions.push({ op: 'update', id: existing.id, objectIds: merged })
  }
  return { ok: true, actions, clearLegacyObjectIds, names: rows.map((row) => row.name) }
}

/**
 * 保存选择集的动作：同名已有选择集 → **覆盖**成员（命名选择是“当前选择”的
 * 快照，不合并旧成员）；否则创建。
 */
export function selectionSetActionForSelection(document, ids, name) {
  const wanted = normalizeGroupName(name)
  if (wanted === null) {
    return { ok: false, message: '选择集名称必须是 1–64 字符、非空且不含控制字符。' }
  }
  if (!isArchDocument(document)) return { ok: false, message: '几何文档尚未加载。' }
  const members = []
  const seen = new Set()
  for (const id of Array.isArray(ids) ? ids : []) {
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue
    if (findObject(document, id) === undefined) continue
    seen.add(id)
    members.push(id)
  }
  if (members.length === 0) return { ok: false, message: '当前没有可保存的对象选择。' }
  const existing = findSelectionSet(document, wanted)
  if (existing !== undefined) {
    return {
      ok: true,
      action: { op: 'update', id: existing.id, name: wanted, objectIds: members },
      name: wanted,
      count: members.length,
      replaced: true,
    }
  }
  return {
    ok: true,
    action: { op: 'create', name: wanted, objectIds: members },
    name: wanted,
    count: members.length,
    replaced: false,
  }
}

/* ─────────────────────────── 命令启用规则 ─────────────────────────── */

/** 编组命令为什么不可用；可用时 null。 */
export function groupSelectionReason(state) {
  const base = editStateReason(state)
  if (base !== '') return base
  const ids = selectedObjectIds(state)
  if (ids.length < 2) return '先选择至少 2 个几何对象再编组。'
  const objects = selectedObjects(state)
  if (objects.length !== ids.length) return '选中的对象已不存在，请重新选择。'
  for (const object of objects) {
    // R5 文档契约：组/选择集成员必须是模型空间对象，块定义是库对象不能入组。
    if (isBlockDefinition(object)) {
      return `选中的 ${object.id} 是块定义（库对象），不能加入几何组；请选择实例或普通几何。`
    }
    if (!isEditableObject(state, object)) {
      return `选中的 ${object.id} 在锁定图层上，不能编组。`
    }
  }
  return null
}

/** 取消编组命令为什么不可用；可用时 null。 */
export function ungroupSelectionReason(state) {
  const base = editStateReason(state)
  if (base !== '') return base
  if (selectedObjectIds(state).length === 0) return '先选择要取消编组的几何对象。'
  return groupNamesOf(selectedObjects(state), state?.document).length === 0
    ? '选中的对象都不在组里。'
    : null
}

/** 选择同组命令为什么不可用；可用时 null。 */
export function selectGroupReason(state) {
  const base = editStateReason(state)
  if (base !== '') return base
  if (selectedObjectIds(state).length === 0) return '先选择组内任一对象。'
  return groupNamesOf(selectedObjects(state), state?.document).length === 0
    ? '选中的对象都不在组里；先选中一个组成员。'
    : null
}

/* ─────────────────────────── 命令描述符 ─────────────────────────── */

function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const ICONS = {
  group: svg(
    '<rect x="3" y="3" width="18" height="18" rx="3" stroke-dasharray="3 2"/>' +
      '<rect x="6" y="7" width="5" height="5"/><rect x="13" y="12" width="5" height="5"/>',
  ),
  ungroup: svg(
    '<rect x="3" y="3" width="18" height="18" rx="3" stroke-dasharray="3 2"/>' +
      '<path d="M7 8l10 8M17 8L7 16"/>',
  ),
  'select-group': svg(
    '<rect x="3" y="3" width="18" height="18" rx="3" stroke-dasharray="3 2"/>' +
      '<rect x="7" y="7" width="10" height="10" fill="currentColor" fill-opacity="0.2"/>',
  ),
}

/** 命令 id（与既有 `cad3d.edit.*` 并列，不覆盖任何已有命令）。 */
export const GROUP_COMMAND_IDS = Object.freeze({
  group: 'cad3d.edit.group',
  ungroup: 'cad3d.edit.ungroup',
  selectGroup: 'cad3d.edit.select-group',
})

/**
 * 「取消编组 / 选择同组」的选择元数据（C1）：选中的对象必须真的在某个组里。
 *
 * `check` 让“选中一个没编组的对象”在选择阶段就被拒绝并要求重选，而不是按
 * Enter 之后才弹一条错误；动作层的 `ungroupSelectionReason` /
 * `selectGroupReason` 仍是最终闸门（选择在对话框打开后才失效时兜底）。
 */
const GROUP_MEMBERSHIP_CHECK = (state, object) =>
  groupNameOf(object) === ''
    ? `选中的 ${object?.id} 不在任何组里；请重新选择组成员。`
    : null

export const UNGROUP_SELECTION = Object.freeze({
  label: '几何对象',
  min: 1,
  action: '取消编组',
  check: GROUP_MEMBERSHIP_CHECK,
})

export const SELECT_GROUP_SELECTION = Object.freeze({
  label: '几何对象',
  min: 1,
  action: '选择同组',
  check: GROUP_MEMBERSHIP_CHECK,
})

/** 编组命令的选择元数据（C1）：至少 2 个可编辑对象。 */
export const GROUP_SELECTION = Object.freeze({
  label: '几何对象',
  min: 2,
  action: '编组',
})

/**
 * 编组命令表（三条，都是纯描述符）。
 *
 * @param {object} options
 * @param {() => object} options.getState 几何会话快照
 * @param {(message:string, kind?:string)=>void} options.notify
 * @param {() => void} [options.refreshRibbon]
 * @param {{dialog:Function, ungroup:Function, selectGroup:Function}} options.actions
 */
export function createGeoGroupCommands({ getState, notify, refreshRibbon, actions }) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}

  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        report(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '编组操作失败。',
          'error',
        )
      }
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      refresh()
    }
  }

  function command({ id, title, order, icon, action, hint, selection }) {
    return {
      id,
      title,
      tab: 'model',
      group: 'cad3d-edit',
      groupLabel: '编辑',
      order,
      size: 'small',
      icon: ICONS[icon],
      // C1：可用性只看 loaded/busy；选择由 selection 元数据描述，无选择时命令
      // 进入 awaitSelection，预选满足则直接开对话框/执行（与 P242 同口径）。
      enabled: () => editStateReason(getState()) === '',
      disabledReason: () => editStateReason(getState()),
      run: () => run(action),
      ...(hint === undefined ? {} : { hint }),
      ...(selection === undefined ? {} : { selection }),
    }
  }

  return [
    command({
      id: GROUP_COMMAND_IDS.group,
      title: '编组…',
      order: 580,
      icon: 'group',
      action: () => actions.dialog(),
      selection: GROUP_SELECTION,
      hint:
        '把选中的 ≥2 个对象命名为一个组（1–64 字符）；一次批量更新 = 一条 undo，' +
        '选择保留；单击/框选组内任一对象默认选中整组',
    }),
    command({
      id: GROUP_COMMAND_IDS.ungroup,
      title: '取消编组',
      order: 582,
      icon: 'ungroup',
      action: () => actions.ungroup(),
      selection: UNGROUP_SELECTION,
      hint: '清除选中对象的组名；没有组的对象不写入，一条 undo',
    }),
    command({
      id: GROUP_COMMAND_IDS.selectGroup,
      title: '选择同组',
      order: 584,
      icon: 'select-group',
      action: () => actions.selectGroup(),
      selection: SELECT_GROUP_SELECTION,
      hint: '选中对象所在组的全部可见、未锁定、且通过选择过滤器的成员',
    }),
  ]
}


/* ─────────────────────────── 选择集命令（R6） ─────────────────────────── */

/** 选择集命令 id（与块/组命令并列）。 */
export const SELECTION_SET_COMMAND_IDS = Object.freeze({
  save: 'cad3d.edit.selection-set-save',
  restore: 'cad3d.edit.selection-set-restore',
  manager: 'cad3d.edit.selection-set-manager',
})

/**
 * 保存/恢复/管理器三条命令。
 *
 * 保存需要至少 1 个可编辑对象（块定义同样拒绝：选择集成员要能恢复成真实选中
 * 的模型空间对象）；恢复与管理器在任何时候都可用，空列表由动作层给可读提示。
 */
export function createGeoSelectionSetCommands({ getState, notify, refreshRibbon, actions }) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}

  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        report(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '选择集操作失败。',
          'error',
        )
      }
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      refresh()
    }
  }

  function command({ id, title, order, icon, action, hint, selection }) {
    return {
      id,
      title,
      tab: 'model',
      group: 'cad3d-edit',
      groupLabel: '编辑',
      order,
      size: 'small',
      icon: ICONS[icon],
      enabled: () => editStateReason(getState()) === '',
      disabledReason: () => editStateReason(getState()),
      run: () => run(action),
      ...(hint === undefined ? {} : { hint }),
      ...(selection === undefined ? {} : { selection }),
    }
  }

  return [
    command({
      id: SELECTION_SET_COMMAND_IDS.save,
      title: '保存选择集…',
      order: 586,
      icon: 'select-group',
      action: () => actions.save(),
      selection: { label: '几何对象', min: 1, action: '保存选择集' },
      hint: '把当前选择存成命名选择集；同名时覆盖成员，一条 undo',
    }),
    command({
      id: SELECTION_SET_COMMAND_IDS.restore,
      title: '恢复选择集…',
      order: 588,
      icon: 'group',
      action: () => actions.restore(),
      hint: '从命名选择集恢复选择；隐藏/锁定/过滤器排除的成员会说明原因',
    }),
    command({
      id: SELECTION_SET_COMMAND_IDS.manager,
      title: '选择集管理器…',
      order: 590,
      icon: 'ungroup',
      action: () => actions.manager(),
      hint: '在左栏「组 / 选择集」页签重命名/删除/恢复选择集',
    }),
  ]
}
