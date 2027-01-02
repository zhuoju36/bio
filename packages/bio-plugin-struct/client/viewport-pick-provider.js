/**
 * 结构视口的 **PickProvider 适配层**（Phase 5）。
 *
 * 结构的选择单位是**构件**（对象级，`{ kind:'member', id }`）；点结点只是
 * "选上面连着的构件"的入口。这些结构语义以前散在 `viewport.js` 的
 * `pickAt` / `pickWire` / `memberAtNode` 里，现在收进一个纯 JS 模块：
 *
 *  - `createStructPickProvider({ getObjects, isSelectable })`
 *      `pickables()` 返回当前可拾取的 three 对象（实体网格 / 填充面），
 *      `resolve(hit)` 把 `userData.memberId` 解析成结构选中项并过可选性闸门；
 *  - `filterPickableObjects()`：可见性 + 闸门的唯一实现；
 *  - `resolveMemberAtNode()`：结点 → 构件的结构语义（连多根时取射线最近）；
 *  - `memberSelectionOf()`：正整数 id → `{kind:'member', id}`。
 *
 * 不 import three：对象只按 `userData` / `visible` / `parent` 的鸭子类型读取，
 * 因此 Node 单测用普通对象即可覆盖。
 */

/** 结构拾取 provider 的稳定 id（诊断/验收按它断言）。 */
export const STRUCT_PICK_PROVIDER_ID = 'struct-pick'

/**
 * 把构件 id 归一成结构选中项；非正整数返回 null（结点/连接等不是构件）。
 *
 * @param {unknown} id
 * @returns {{kind: 'member', id: number} | null}
 */
export function memberSelectionOf(id) {
  if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return null
  return { kind: 'member', id }
}

/**
 * 过滤可拾取对象：对象/父级可见，且（若有构件 id）过可选性闸门。
 *
 * 与旧 `pickAt` 的 `visiblePickables` 同一口径：没有 `memberId` 的对象保留
 * （交给 `resolve` 返回 null，内核继续看下一个命中）。
 *
 * @param {readonly unknown[]} objects
 * @param {(id: number) => boolean} [isSelectable]
 * @returns {unknown[]}
 */
export function filterPickableObjects(objects, isSelectable) {
  const visible = []
  for (const object of objects ?? []) {
    if (object === null || typeof object !== 'object') continue
    if (object.visible === false) continue
    if (object.parent !== null && object.parent !== undefined && object.parent.visible !== true) {
      continue
    }
    const memberId = object.userData?.memberId
    if (Number.isFinite(memberId) && typeof isSelectable === 'function') {
      if (!isSelectable(memberId)) continue
    }
    visible.push(object)
  }
  return visible
}

/**
 * 材质是否会遮挡背后的内容。
 *
 * 只看"光学上不透明"：半透面（`transparent: true` / `opacity < 1`）与
 * 不可见材质都不算遮挡。面网格在结构视口里是单材质，这里仍按数组兼容，
 * 只要有一个不透明子材质就按不透明处理（宁可保守地挡住，也不让面抢走背后
 * 不可见节点的吸附）。
 */
function isOpaqueMaterial(material) {
  if (material === null || typeof material !== 'object') return false
  if (material.visible === false) return false
  if (material.transparent === true) return false
  if (typeof material.opacity === 'number' && material.opacity < 0.999) return false
  return true
}

/**
 * 是否是**不透明遮挡物**对象（结构面网格或体块网格，且材质会挡视线）。
 *
 * 线框轮廓批次是 `LineSegments`（`userData.wire='plates'`，没有
 * `userData.plate`），半透面 `userData.translucent=true` 且材质透明，二者都
 * 不算遮挡；隐藏对象（自身或父级不可见）也不算。
 *
 * @param {unknown} object
 * @returns {boolean}
 */
export function isOpaqueSurfaceObject(object) {
  if (object === null || typeof object !== 'object') return false
  if (object.visible === false) return false
  if (object.parent !== null && object.parent !== undefined && object.parent.visible !== true) {
    return false
  }
  // 体块（solid）是闭合体积网格，不是 `plate`，但它同样会挡住背后的构件。
  if (object.userData?.plate !== true && object.userData?.solidBody !== true) return false
  const material = object.material
  if (Array.isArray(material)) return material.some(isOpaqueMaterial)
  return isOpaqueMaterial(material)
}

/**
 * 从当前面对象里挑出真正会遮挡的面网格（顺序保持不变）。
 *
 * @param {readonly unknown[]|null|undefined} objects
 * @returns {unknown[]}
 */
export function filterOpaqueSurfaceObjects(objects) {
  return (objects ?? []).filter(isOpaqueSurfaceObject)
}

/**
 * 两个候选命中取射线距离更近者；同距时保留第一个。
 *
 * 结构拾取用它让"框架线 / 轮廓 / 实体"与"填充面"按真实深度竞争：传入的
 * 对象都带 `{ id, distance }`，缺字段按无穷远处理。第一个参数是框架侧，
 * 所以等距时保持原有的框架优先。
 *
 * @param {{id:number, distance?:number}|null|undefined} first
 * @param {{id:number, distance?:number}|null|undefined} second
 * @returns {{id:number, distance?:number}|null}
 */
export function chooseNearestMemberHit(first, second) {
  if (first === null || first === undefined) return second ?? null
  if (second === null || second === undefined) return first
  const firstDistance = Number.isFinite(first.distance) ? first.distance : Number.POSITIVE_INFINITY
  const secondDistance = Number.isFinite(second.distance)
    ? second.distance
    : Number.POSITIVE_INFINITY
  return secondDistance < firstDistance ? second : first
}

/**
 * 结点 → 连在它上面的构件。
 *
 * 一个节点连多根构件时选**射线离它最近**的那根：用户点的是节点，想要的是
 * 鼠标下方、从节点伸出去的那根，而不是碰巧穿过节点的别的线。
 *
 * @param {object} options
 * @param {unknown} options.nodeId
 * @param {readonly unknown[]} options.members 当前几何的构件数组
 * @param {(member: object) => boolean} options.isFrameMember 排除板/墙等面构件
 * @param {(id: number) => boolean} options.isSelectable 统一可选性闸门
 * @param {(from: number[], to: number[]) => number} options.rayDistanceSqToSegment
 *   射线到线段距离平方（由内核 `Picker` 提供；越小越近）
 * @returns {number | null} 构件 id
 */
export function resolveMemberAtNode({
  nodeId,
  members,
  isFrameMember,
  isSelectable,
  rayDistanceSqToSegment,
}) {
  const wanted = Number(nodeId)
  if (!Number.isInteger(wanted) || wanted <= 0) return null
  if (typeof isFrameMember !== 'function' || typeof isSelectable !== 'function') {
    return null
  }
  const incident = (members ?? []).filter(
    (member) =>
      member !== null &&
      typeof member === 'object' &&
      isFrameMember(member) &&
      isSelectable(member.id) &&
      Array.isArray(member.nodeIds) &&
      member.nodeIds.includes(wanted),
  )
  if (incident.length === 0) return null
  if (incident.length === 1) return incident[0].id
  if (typeof rayDistanceSqToSegment !== 'function') return incident[0].id
  let best = null
  let bestDistance = Infinity
  for (const member of incident) {
    if (!Array.isArray(member.from) || !Array.isArray(member.to)) continue
    const distanceSq = rayDistanceSqToSegment(member.from, member.to)
    if (distanceSq < bestDistance) {
      bestDistance = distanceSq
      best = member.id
    }
  }
  return best
}

/**
 * @typedef {object} StructPickProviderOptions
 * @property {string} [id]
 * @property {() => readonly unknown[]} getObjects 当前可拾取对象（每次实时读）
 * @property {(id: number) => boolean} [isSelectable] 统一可选性闸门
 * @property {(object: unknown) => unknown} [resolveMemberId] 默认读 `userData.memberId`
 */

/**
 * 创建结构拾取 provider。
 *
 * @param {StructPickProviderOptions} options
 */
export function createStructPickProvider(options) {
  const {
    id = STRUCT_PICK_PROVIDER_ID,
    getObjects,
    isSelectable = () => true,
    resolveMemberId = (object) => object?.userData?.memberId,
  } = options
  if (typeof getObjects !== 'function') {
    throw new TypeError('createStructPickProvider 需要 getObjects。')
  }

  let pickablesCalls = 0
  let resolveCalls = 0
  let resolveMisses = 0

  return {
    id,
    /** 内核每次拾取都会调用：实时读当前批次，缓存引用会命中已释放对象。 */
    pickables() {
      pickablesCalls += 1
      return filterPickableObjects(getObjects(), isSelectable)
    },
    /** 内核命中 → 结构对象级选中；非构件/隐藏/未激活返回 null 继续下一个命中。 */
    resolve(hit) {
      resolveCalls += 1
      const memberId = resolveMemberId(hit?.object)
      const selection = memberSelectionOf(memberId)
      if (selection === null || !isSelectable(selection.id)) {
        resolveMisses += 1
        return null
      }
      return selection
    },
    /** 只读诊断。 */
    stats() {
      return { id, pickablesCalls, resolveCalls, resolveMisses }
    },
  }
}
