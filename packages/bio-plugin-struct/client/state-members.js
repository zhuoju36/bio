/**
 * `/api/state` 构件行的**坐标补水**（不 import three、不碰 DOM）。
 *
 * ## 为什么需要这一步
 *
 * 构件端点的坐标已经随 `nodes[].coords` 下发过一次；每行再带一份 `from`/`to`
 * 是纯重复载荷（`huge` 基准 102 480 构件实测：`/api/state` JSON 36.9 MB →
 * 33.1 MB，gzip 2.98 MB → 2.38 MB）。服务端因此不再在构件行里输出坐标，
 * 只给两端结点 id（`nodeIds`），客户端在几何入口一次遍历把坐标补回去。
 *
 * 下游（视口 / 拾取 / 吸附 / 着色）已有几十处 `member.from` / `member.to`
 * 用法，补在入口意味着那些代码**一行都不用改**，也就不会出现"改了 30 处、
 * 漏了 3 处"的隐蔽缺陷。
 *
 * ## 为什么就地写回
 *
 * 10 万行克隆一份构件表要多分配一整份对象图，而视口里 `createGeometryMemberIndex`
 * 等缓存按 `store.geometry` 的**对象身份**失效——整份替换会让这些缓存全部重建。
 * 这里只写 `from` / `to` 两个字段，几何对象与行对象身份都不变。
 *
 * `from` / `to` 直接引用 `nodes[].coords`（只读共享）：坐标在客户端只被读取，
 * 复制 20 万个三元数组是纯浪费。
 *
 * ## 坏数据不猜
 *
 * 与服务端原实现（`nodes[0]?.coords ?? []`）同口径：缺结点 / 缺 `nodeIds` /
 * 坐标不是有限三元组时给**空数组**，让下游"这一根不画"，而不是把 `NaN`
 * 或半截坐标当成真实端点。重复结点 id 取**最后一个**（服务端的
 * `indexNodeById` 用 `Map.set` 顺序覆盖，两者必须一致）。
 */

/** 坐标是否是可用于画图的三维点（与 `geometry.js` / `deformation.js` 同口径）。 */
function isVec3(value) {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Number.isFinite(value[2])
  )
}

/**
 * 用 `geometry.nodes` 把 `geometry.members[].from/to` 补回。
 *
 * @param {{ nodes?: unknown, members?: unknown } | null | undefined} geometry
 *   `/api/state` 的响应体（就地修改）。
 * @returns {typeof geometry} 同一个几何对象（方便链式调用；坏输入原样返回）
 */
export function hydrateStateMembers(geometry) {
  if (geometry === null || typeof geometry !== 'object') return geometry
  const members = geometry.members
  if (!Array.isArray(members)) return geometry

  // 结点 id → 坐标：只建一次表，避免每行线性扫 nodes。
  const coordsById = new Map()
  const nodes = geometry.nodes
  if (Array.isArray(nodes)) {
    for (const node of nodes) {
      if (node === null || typeof node !== 'object') continue
      const id = node.id
      // 非有限 id 不可能被 nodeIds 命中，写进表只会让 Map 的 SameValueZero
      // 把 NaN 当同一个键（与服务端按数字查表的语义不一致）。
      if (!Number.isFinite(id)) continue
      // 服务端 `indexNodeById` 是顺序 `set`：重复 id 由后者覆盖。
      coordsById.set(id, node.coords)
    }
  }

  const coordsOf = (id) => {
    if (id === undefined) return []
    const coords = coordsById.get(id)
    return isVec3(coords) ? coords : []
  }

  for (const member of members) {
    if (member === null || typeof member !== 'object') continue
    const nodeIds = member.nodeIds
    if (!Array.isArray(nodeIds)) {
      // 没有结点 id 就没有权威坐标：清空而不是保留可能来自旧响应的值。
      member.from = []
      member.to = []
      continue
    }
    member.from = coordsOf(nodeIds[0])
    member.to = coordsOf(nodeIds[1])
  }
  return geometry
}
