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
 * 清除语义（重要）：服务端 `mergeStyle` 只在补丁字段 `!== undefined` 时覆盖，
 * 无法用 `undefined` 删键；因此「取消编组」统一写空串 `group: ''`，本文件与
 * 面板/状态栏都把空串视为“无组”。字段本身会作为墓碑留在文档里（偏差已报告）。
 *
 * 本文件不碰 DOM/three/网络：`groupPatch`/`ungroupPatch` 只生成 `updateBatch`
 * 的补丁，启用规则与禁用原因可在 Node 里直接断言。
 *
 * C1 起三条命令的**可用性**只看 loaded/busy，选择写在 `selection` 元数据里：
 * 无选择时命令进入 `awaitSelection`（Enter 完成 / Esc 取消），预选满足则直接
 * 打开编组对话框或执行。`groupSelectionReason`/`ungroupSelectionReason`/
 * `selectGroupReason` 保留为动作层的最终闸门（也仍是单测里的规则参考）。
 */

import { findObject, isArchDocument } from './geo-model.js'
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
export function groupNamesOf(selection, document) {
  const names = []
  const seen = new Set()
  if (!Array.isArray(selection)) return names
  for (const entry of selection) {
    const object =
      typeof entry === 'string'
        ? isArchDocument(document)
          ? findObject(document, entry)
          : undefined
        : entry
    const name = groupNameOf(object)
    if (name === '' || seen.has(name)) continue
    seen.add(name)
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
  const ids = []
  for (const object of document.objects) {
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
  const groups = new Set()
  for (const id of kept) {
    const name = groupNameOf(findObject(document, id))
    if (name !== '') groups.add(name)
  }
  if (groups.size === 0) return kept
  for (const object of document.objects) {
    if (selected.has(object.id)) continue
    if (!groups.has(groupNameOf(object))) continue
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
  for (const object of document.objects) {
    const name = groupNameOf(object)
    if (name === '' || seen.has(name)) continue
    seen.add(name)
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
  return groupNamesOf(selectedObjects(state)).length === 0
    ? '选中的对象都不在组里。'
    : null
}

/** 选择同组命令为什么不可用；可用时 null。 */
export function selectGroupReason(state) {
  const base = editStateReason(state)
  if (base !== '') return base
  if (selectedObjectIds(state).length === 0) return '先选择组内任一对象。'
  return groupNamesOf(selectedObjects(state)).length === 0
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
