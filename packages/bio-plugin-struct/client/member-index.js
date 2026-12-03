/**
 * 视口「构件 id → 构件」的**惰性索引**（纯函数，不 import three、不碰 DOM）。
 *
 * 为什么单独一层：10 万构件的几何表上，`members.find((m) => m.id === id)`
 * 是 O(构件数)；框选 1000 根分散构件时，`selectedNodeDescriptors()` 每根
 * 要查好几次，实测约 2.4 秒。把索引按 `store.geometry` 的**对象身份**缓存，
 * 同一份几何上的所有查询都退化成一次 Map 命中。
 *
 * 行为口径与原来的 `.find` 逐位一致：
 *  - 同 id 保留**第一个**（`find` 也是先到先得）；
 *  - 跳过非有限 id（`find` 用 `===`，`NaN` 永远不相等；而 Map 的
 *    SameValueZero 会把 `NaN` 当同一个键，所以必须在建表时排除）；
 *  - 几何为 `null` / `undefined` 时返回 `undefined`，且**不把它当作
 *    "空 Map"**：否则下一次换成真实几何时 `source` 恰好相等就会误命中。
 */

/**
 * 一次遍历建立 id 索引。
 *
 * @param {unknown} members 几何里的 `members`（可能是 `undefined` / 非数组）
 * @returns {Map<number, object>}
 */
export function indexMembersById(members) {
  const byId = new Map()
  if (!Array.isArray(members)) return byId
  for (const member of members) {
    if (member === null || typeof member !== 'object') continue
    const id = member.id
    if (!Number.isFinite(id)) continue
    // 同 id 只留第一个：与 `.find` 的先到先得一致。
    if (byId.has(id)) continue
    byId.set(id, member)
  }
  return byId
}

/**
 * 按几何对象身份失效的惰性索引。
 *
 * `getGeometry` 每次查询都会调用（读当前 `store.geometry`），只有它返回的
 * 对象与上次建表时的**不是同一个对象**才重建。每次重建只遍历一次
 * `members`，因此连续查询同一帧/同一份几何时是稳定的 O(1)。
 *
 * 返回的是**可直接调用的函数** `geometryMemberById(id)`（不是 `{ get }` 对象）：
 * 视口里五处调用都是 `geometryMemberById(memberId)` 的写法，工厂与调用口径
 * 必须一致（P0 合并后这里曾返回对象，浏览器里抛
 * `TypeError: geometryMemberById is not a function`，选择高亮直接失效）。
 *
 * @param {() => { members?: unknown } | null | undefined} getGeometry
 * @returns {(id: unknown) => object | undefined}
 */
export function createGeometryMemberIndex(getGeometry) {
  // `source` 只在真正建过表后才有效；用 `built` 区分"还没建"与"几何恰好
  // 是 undefined"（后者不能与空 Map 等价，否则会误命中）。
  let source
  let byId = new Map()
  let built = false

  const get = (id) => {
    const geometry = getGeometry()
    if (geometry === null || geometry === undefined) return undefined
    if (!built || geometry !== source) {
      source = geometry
      byId = indexMembersById(geometry.members)
      built = true
    }
    return byId.get(id)
  }

  return get
}
