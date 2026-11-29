/**
 * 隐藏 / 隔离（P200）：**纯补丁生成 + 状态文案**，不 import three、不碰 DOM。
 *
 * 为什么不新增“隐藏”文档字段：`GeoStyle.visible` 已经存在，且 `effectiveGeoStyle`
 * 把它与图层可见性合成 ByLayer 语义（图层隐藏优先，对象只能进一步关闭）。
 * 隐藏/隔离只需要写 `style.visible`，服务端 `updateBatch` 会写成**一条 undo**，
 * 视口的 `buildDrawData` 跳过不可见对象，拾取与框选也不会命中——一条数据
 * 通路覆盖显示、拾取、撤销三件事，不引入第二份“hidden”真相。
 *
 * 边界：
 *  - 只改**对象级** `style.visible`，绝不改图层 `visible`——图层是用户手工
 *    维护的结构，隔离只是临时观察手段，不能把图层设置一起改掉；
 *  - 「显示全部」只把对象级 `style.visible:false` 恢复为 `true`，不动图层；
 *  - 补丁按**文档顺序**生成并去重：`updateBatch` 一条 undo 内顺序稳定，
 *    验收日志也更容易读。
 */

import { isArchDocument } from './geo-model.js'

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 对象是否被**对象级**样式隐藏（图层隐藏不算，隔离/显示全部都不碰图层）。 */
export function isObjectLevelHidden(object) {
  return isRecord(object?.style) && object.style.visible === false
}

/** 对象 id 列表 → 去重后的有效 id 集合。 */
function idSetOf(ids) {
  const set = new Set()
  if (!Array.isArray(ids)) return set
  for (const id of ids) {
    if (typeof id === 'string' && id !== '') set.add(id)
  }
  return set
}

/**
 * 生成可见性补丁：把 `ids` 里的对象设成 `visible`（true/false）。
 *
 * 只包含**真的会变化**的对象：已经可见的再 `visible:true` 只会白白多写一条
 * 补丁、多占一条 undo 的内容（虽然仍是一条 undo，但日志里全是噪声）。
 *
 * @param {object} document
 * @param {readonly string[]} ids
 * @param {boolean} visible
 * @returns {Array<{id:string, patch:{style:{visible:boolean}}}>}
 */
export function buildVisibilityPatches(document, ids, visible) {
  if (!isArchDocument(document)) return []
  const wanted = idSetOf(ids)
  const target = visible !== false
  const patches = []
  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    if (!wanted.has(object.id)) continue
    const hidden = isObjectLevelHidden(object)
    if (hidden !== target) continue
    patches.push({ id: object.id, patch: { style: { visible: target } } })
  }
  return patches
}

/** 隐藏补丁：`visible:false`。 */
export function hidePatches(document, ids) {
  return buildVisibilityPatches(document, ids, false)
}

/** 显示选中补丁：`visible:true`（只对对象级隐藏的对象生成）。 */
export function showSelectedPatches(document, ids) {
  return buildVisibilityPatches(document, ids, true)
}

/**
 * 显示全部补丁：文档里所有对象级隐藏的对象 → `visible:true`。
 *
 * 图层隐藏不在此列：用户手动隐藏的图层不能因为点一次「显示全部」就暴露出来。
 */
export function showAllPatches(document) {
  if (!isArchDocument(document)) return []
  return buildVisibilityPatches(
    document,
    document.objects.map((object) => object?.id),
    true,
  )
}

/**
 * 隔离补丁：选中对象保持/恢复可见，其它对象全部对象级隐藏。
 *
 * - 未选中的对象：`visible:false`（已经隐藏的不重复补丁）；
 * - 选中的对象：如果此前被对象级隐藏，补一条 `visible:true`——隔离的含义是
 *   “只看选中”，不能因为对象之前被隐藏就让隔离失败；
 * - 图层可见性一律不动。
 *
 * @param {object} document
 * @param {readonly string[]} ids 选中对象 id
 * @returns {Array<{id:string, patch:{style:{visible:boolean}}}>}
 */
export function isolatePatches(document, ids) {
  if (!isArchDocument(document)) return []
  const selected = idSetOf(ids)
  const patches = []
  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    const hidden = isObjectLevelHidden(object)
    if (selected.has(object.id)) {
      if (hidden) patches.push({ id: object.id, patch: { style: { visible: true } } })
      continue
    }
    if (!hidden) patches.push({ id: object.id, patch: { style: { visible: false } } })
  }
  return patches
}

/** 对象级隐藏的对象 id（文档顺序）；状态栏/面板计数与「显示选中」用。 */
export function hiddenObjectIds(document) {
  if (!isArchDocument(document)) return []
  const ids = []
  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    if (isObjectLevelHidden(object)) ids.push(object.id)
  }
  return ids
}

/** 对象级隐藏对象数。 */
export function hiddenObjectCount(document) {
  return hiddenObjectIds(document).length
}

/**
 * 状态栏/面板文案：「隐藏：3 个」/「隔离：2 个（其余隐藏 5 个）」/「可见：全部」。
 *
 * `isolate` 是命令层维护的临时状态 `{active:boolean, count:number}`：
 * 隔离本身没有新的文档字段，只有“用户刚做过隔离”这件事需要被记住，
 * 否则状态栏无法区分“手隐藏了几个”和“隔离造成的隐藏”。
 *
 * @param {object} document
 * @param {{active?:boolean, count?:number}|null} [isolate]
 */
export function formatVisibilityState(document, isolate) {
  const hidden = hiddenObjectCount(document)
  const count = Number.isInteger(isolate?.count) && isolate.count >= 0 ? isolate.count : null
  if (isolate?.active === true && count !== null) {
    return `隔离：${count} 个（隐藏 ${hidden}）`
  }
  if (hidden === 0) return '可见：全部'
  return `隐藏：${hidden} 个`
}

/** 状态栏 title：把“隐藏了几个 / 是否隔离”说全，并提示命令入口。 */
export function formatVisibilityDetail(document, isolate) {
  const hidden = hiddenObjectCount(document)
  const isolated =
    isolate?.active === true && Number.isInteger(isolate.count)
      ? `已隔离 ${isolate.count} 个对象`
      : '未隔离'
  return `对象级隐藏 ${hidden} 个；${isolated}（命令「隐藏 / 显示全部 / 隔离 / 显示选中」）`
}

/** 隔离状态规范化：只接受 `{active:boolean, count:>=0}`，其它一律 null。 */
export function normalizeIsolateState(value) {
  if (!isRecord(value)) return null
  if (value.active !== true) return null
  if (!Number.isInteger(value.count) || value.count < 0) return null
  return { active: true, count: value.count }
}

/**
 * 隐藏/隔离的**客户端状态机**（P200）：隔离标记 + 最近隐藏集合 + 变化通知。
 *
 * 为什么需要这个状态：文档里只有对象级 `style.visible`，看不出“这些隐藏是
 * 隔离造成的”还是用户手动隐藏的；`show-selected` 也需要记住上一次隐藏了
 * 哪些对象（隐藏对象不可选中）。状态栏、面板、命令与验收钩子共用这一份。
 *
 * @param {{isolate?:{active:boolean,count:number}|null, lastHiddenIds?:string[]}} [options]
 */
export function createVisibilityState(options = {}) {
  let isolate = normalizeIsolateState(options.isolate)
  let lastHiddenIds = Array.isArray(options.lastHiddenIds)
    ? options.lastHiddenIds.filter((id) => typeof id === 'string' && id !== '')
    : []
  const listeners = new Set()

  function snapshot() {
    return {
      isolate: isolate === null ? null : { ...isolate },
      lastHiddenIds: [...lastHiddenIds],
    }
  }

  function emit() {
    const value = snapshot()
    for (const listener of listeners) {
      try {
        listener(value)
      } catch (error) {
        console.warn('[bio-plugin-cad3d] 隐藏/隔离状态订阅者失败', error)
      }
    }
  }

  function same(nextIsolate, nextLastHidden) {
    const isolateSame =
      (isolate === null && nextIsolate === null) ||
      (isolate !== null &&
        nextIsolate !== null &&
        isolate.active === nextIsolate.active &&
        isolate.count === nextIsolate.count)
    if (!isolateSame) return false
    if (lastHiddenIds.length !== nextLastHidden.length) return false
    return lastHiddenIds.every((id, index) => id === nextLastHidden[index])
  }

  /** 整体替换；值不变不通知。 */
  function set(next) {
    const nextIsolate = normalizeIsolateState(next?.isolate)
    const nextLastHidden = Array.isArray(next?.lastHiddenIds)
      ? next.lastHiddenIds.filter((id) => typeof id === 'string' && id !== '')
      : []
    if (!same(nextIsolate, nextLastHidden)) {
      isolate = nextIsolate
      lastHiddenIds = nextLastHidden
      emit()
    }
    return snapshot()
  }

  function setLastHiddenIds(ids) {
    return set({ isolate, lastHiddenIds: ids })
  }

  function setIsolate(value) {
    return set({ isolate: value, lastHiddenIds })
  }

  function reset() {
    return set({ isolate: null, lastHiddenIds: [] })
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return {
    get: snapshot,
    set,
    setLastHiddenIds,
    setIsolate,
    reset,
    subscribe,
    text: (document) => formatVisibilityState(document, isolate),
    detail: (document) => formatVisibilityDetail(document, isolate),
  }
}
