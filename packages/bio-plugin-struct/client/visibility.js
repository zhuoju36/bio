/**
 * 「隐藏选中 / 显示上次隐藏」的**瞬态隐藏集合**（纯函数，无 DOM、无 three、无 i18n）。
 *
 * ## 为什么单独一个模块
 *
 * 隐藏是**视图状态**，不是文档状态：不进文档、不进撤销、不持久化，刷新页面
 * 即消失；但它有三条实现路径（功能区命令、视口快捷键、几何刷新时清理被删
 * 构件）都改同一个集合。三条路各写一份"加入/移除/清空"必然漂移（例如一处
 * 去掉负数 id、另一处没有），所以集合运算集中在这里，命令与视口只做 IO。
 *
 * 模块本身不 import 任何东西：`node --test` 直接测；`store.js` 用它做
 * "删除构件后清理隐藏集合"，`viewport.js` / `view-commands.js` 用它算
 * "该隐藏/该显示哪些 id"。
 *
 * ## 口径
 *
 *  - id 必须是**正整数**（构件 id 与文档同一约定，见 ADR-0017）：负数/小数/
 *    NaN/字符串 `'3'` 一律忽略。字符串 `'3'` 也**不**转数字——那会让
 *    "id 集合"里混进两种类型，`Set.has(3)` 与 `Set.has('3')` 结果不同。
 *  - 所有函数都返回**新集合**，不改入参：调用方据此用引用比较决定 emit。
 *  - 畸形入参（`null`、数组里混坏值、非可迭代）一律当空集合处理，**不抛**：
 *    隐藏集合是界面状态，不能因为一个坏 id 让画布整块不画。
 */

/**
 * 把任意可迭代的 id 收敛成 `Set<number>`（只保留正整数）。
 *
 * @param {unknown} values Set / 数组 / 任意可迭代；`null` / 非可迭代当空集合
 * @returns {Set<number>}
 */
export function normalizeMemberIds(values) {
  const result = new Set()
  if (values === null || values === undefined) return result
  if (typeof values !== 'object' || !(Symbol.iterator in values)) return result
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) continue
    result.add(value)
  }
  return result
}

/** id 是否在隐藏集合里（坏 id 恒为 false）。 */
export function isMemberHidden(hidden, id) {
  if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return false
  return hidden instanceof Set ? hidden.has(id) : normalizeMemberIds(hidden).has(id)
}

/**
 * 加入隐藏：`hidden ∪ ids`，返回新集合。
 *
 * 重复隐藏是幂等的（`3` 已经在集合里时结果不变）——命令的 enable/disable
 * 与 HUD 计数都依赖这一点，不能"隐藏两次就数出两个"。
 *
 * @param {unknown} hidden 当前隐藏集合
 * @param {unknown} ids 要加入的 id
 * @returns {Set<number>}
 */
export function hideMembers(hidden, ids) {
  const next = normalizeMemberIds(hidden)
  for (const id of normalizeMemberIds(ids)) next.add(id)
  return next
}

/**
 * 移除隐藏：`hidden − ids`，返回新集合。
 *
 * @param {unknown} hidden 当前隐藏集合
 * @param {unknown} ids 要移除的 id（不在集合里的 id 忽略）
 * @returns {Set<number>}
 */
export function showMembers(hidden, ids) {
  const next = normalizeMemberIds(hidden)
  for (const id of normalizeMemberIds(ids)) next.delete(id)
  return next
}

/**
 * 按**当前几何**清理隐藏集合：只保留仍然存在的构件 id。
 *
 * 构件被删除后它的 id 不会复用（文档层 `nextId` 只增不减），所以"留着"不会
 * 误隐藏新构件；但留着会让 HUD 报一个不存在的隐藏构件、`显示全部` 按钮
 * 一直可点，所以编辑后必须清掉。
 *
 * `members` 接受派生 IR 的 `{ id }` 行（`/api/state` 的 `members`）；畸形行
 * 跳过，不抛。
 *
 * @param {unknown} hidden 当前隐藏集合
 * @param {unknown} members 当前模型的构件行
 * @returns {Set<number>}
 */
export function pruneHiddenMembers(hidden, members) {
  const current = normalizeMemberIds(hidden)
  if (current.size === 0) return current
  const alive = new Set()
  if (Array.isArray(members)) {
    for (const member of members) {
      if (member === null || typeof member !== 'object') continue
      const id = member.id
      if (typeof id === 'number' && Number.isInteger(id) && id > 0) alive.add(id)
    }
  }
  const next = new Set()
  for (const id of current) {
    if (alive.has(id)) next.add(id)
  }
  return next
}

/**
 * 选中集合里**还没被隐藏**的构件 id（`隐藏选中` 的实际作用对象）。
 *
 * 顺序沿用选中顺序、已去重；返回数组而不是集合，因为调用方要报"隐藏了
 * 几个"并交给 store 写入。
 *
 * @param {unknown} selected 选中的构件 id（`store.selectedMembers`）
 * @param {unknown} hidden 当前隐藏集合
 * @returns {number[]}
 */
export function pendingHide(selected, hidden) {
  const current = normalizeMemberIds(hidden)
  const result = []
  const seen = new Set()
  for (const id of normalizeMemberIds(selected)) {
    if (current.has(id) || seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}

/**
 * 给定集合里**已被隐藏**的构件 id（隐藏/隔离历史恢复用；也兼容旧“显示选中”输入）。
 *
 * @param {unknown} selected 选中的构件 id
 * @param {unknown} hidden 当前隐藏集合
 * @returns {number[]}
 */
export function pendingShow(selected, hidden) {
  const current = normalizeMemberIds(hidden)
  const result = []
  const seen = new Set()
  for (const id of normalizeMemberIds(selected)) {
    if (!current.has(id) || seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}

/**
 * 隐藏集合的稳定签名（视口 `sync()` 用它判断"隐藏变了没有"）。
 *
 * 排序后拼串：集合的插入顺序不影响签名，否则"先隐藏 A 再隐藏 B"与
 * "先 B 再 A"会被当成两次变化、各重建一遍模型。
 *
 * @param {unknown} hidden
 * @returns {string} 例 `'2,5'`；空集合为 `''`
 */
export function hiddenKey(hidden) {
  return [...normalizeMemberIds(hidden)].sort((a, b) => a - b).join(',')
}

/**
 * 两个 id 集合是否等价（store 用它决定要不要 emit）。
 *
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
export function sameMemberIds(a, b) {
  const left = normalizeMemberIds(a)
  const right = normalizeMemberIds(b)
  if (left.size !== right.size) return false
  for (const id of left) {
    if (!right.has(id)) return false
  }
  return true
}
