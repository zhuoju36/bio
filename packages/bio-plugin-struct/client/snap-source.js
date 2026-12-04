/**
 * 结构专业的**对象捕捉候选源**（纯逻辑，不 import three / DOM）。
 *
 * 为什么单独一层：`bio-viewport/src/snap.ts` 已经提供跨专业的捕捉内核
 * （候选契约、屏幕最近命中、类型优先级、半径 clamp、网格取整），但内核
 * 不知道"结构文档里的节点 / 构件是哪来的"。本模块只做两件专业层的事：
 *
 *  1. 把 `document.joints` / `document.members` / 派生 `geometry.nodes` 翻译成
 *     内核认识的 `SnapCandidate`（世界坐标 + 类型 + 稳定 id）；
 *  2. 复核命中的**来源**（`ref`）给视口用：点选要落到节点、连接对话框要显示
 *     "端点 1：节点 #12"，内核只回传 kind / point / label，反查来源属于专业层。
 *
 * ## 候选类型与优先级
 *
 *  - `node`：节点（joint / 派生 node），`id` 就是 joint id；
 *  - `endpoint`：构件 i / j 端，`label` 是**构件 id**（用户据此确认吸的是哪根
 *    构件），`id` 是端点所属 **joint id**（点选时据此落到节点）；
 *  - `midpoint`：框架构件中点（面构件的"中点"没有工程含义，不生成）；
 *  - `grid`：工作平面网格点，由 {@link gridSnapCandidate} 用内核
 *    `snapPointToGrid` 取整（XZ / YZ 平面在平面局部坐标里取整，见下）。
 *
 * `intersection`（构件交点）**暂未实现**：内核已经支持该类型，但结构候选源
 * 只拿到构件端点，没有通用的"世界线段求交 → 世界点"契约；先留 TODO，不生成
 * 假候选（用户裁决：不要伪造）。
 *
 * ## 为什么端点优先于节点
 *
 * 内核 `SNAP_KIND_PRIORITY` 的优先级是"端点 > 交点 > 节点 > … > 中点 > 网格"。
 * 节点与构件端点通常重合，用户看到"端点"标记就会预期点选落到端点所属的节点；
 * 因此 `endpoint` 候选的 `id` 特意写成 joint id，`snapPointerAction()` 据此
 * 直接把选择落到节点——**既遵守内核优先级，又不改变"点节点选节点"的语义**。
 *
 * ## 投影为什么由调用方注入
 *
 * 内核的契约要求 `project(point)` 必须与视口拾取/渲染共用同一条换算。本模块
 * 接受两种 `view`：投影函数，或 world→clip 的 4×4 矩阵（`THREE.Matrix4` /
 * `{elements}` / 16 元数组）。矩阵路径不分配 Vector3，指针在 3000+ 候选的
 * 热路径上也不会产生垃圾。
 */

import {
  createSnapSettings,
  isSnapKind,
  pickSnapCandidate,
  snapKindLabel,
  snapPointToGrid,
} from '@building-in-one/bio-viewport'

/** 结构专业**会生成候选**的几何捕捉类型；顺序即设置页展示顺序。 */
export const SNAP_GEOMETRY_KINDS = Object.freeze(['endpoint', 'node', 'midpoint'])

/** 默认开启的几何类型（网格由独立开关控制，见 `snapSettingsFromPrefs`）。 */
export const SNAP_DEFAULT_KINDS = SNAP_GEOMETRY_KINDS

/** 网格间距候选（米）：建筑几何 0.1 m / 1 m 两档够用（与 CAD3D 同值）。 */
export const SNAP_GRID_SPACINGS = Object.freeze([0.1, 1])

/** 默认网格间距（米）。 */
export const SNAP_DEFAULT_GRID_SPACING = 1

/** 捕捉半径预设（CSS px）：设置页"三档"，内核仍允许 5–30 的任意值。 */
export const SNAP_RADIUS_PRESETS = Object.freeze([5, 10, 20])

/** 投影矩阵的最小元素个数（4×4 列主序）。 */
const MATRIX_ELEMENTS = 16

/** 三维浮点容差：退化构件 / 零向量判定。 */
const EPSILON = 1e-9

const EMPTY_LIST = Object.freeze([])

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 正整数 id（joint / member 都是文档持久 id）；其余返回 null。 */
function positiveId(value) {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : null
}

/**
 * 三维点归一化：只接受数组形态（`[x, y, z, …]`），非法返回 `null`。
 *
 * 为什么接受长度 > 3：文档/派生几何里偶有 4 元齐次写法；多出来的分量与
 * 捕捉无关，忽略比整条候选丢弃安全。
 */
function normalizePoint(value) {
  if (!Array.isArray(value) || value.length < 3) return null
  const x = value[0]
  const y = value[1]
  const z = value[2]
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return null
  return [x, y, z]
}

function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function lengthOf(vector) {
  return Math.hypot(vector[0], vector[1], vector[2])
}

/**
 * 合并"文档节点 + 派生结点"成一份 `{id, coords}` 列表（按 id 去重）。
 *
 * 为什么文档优先：构件端点是按 `member.joints` → `document.joints` 解析的，
 * 端点候选与节点候选用同一份坐标才能保证两者在屏幕上重合、优先级裁决有意
 * 义。派生结点只补文档里没有的 id（旧格式 / 刚建还没刷新文档的边界）。
 *
 * @param {{
 *   document?: object|null,
 *   nodes?: readonly unknown[]|null,
 * }} [source]
 * @returns {{id:number, coords:number[]}[]}
 */
export function collectSnapNodes({ document, nodes } = {}) {
  const collected = []
  const seen = new Set()
  const push = (entry) => {
    if (entry === null || typeof entry !== 'object') return
    const id = positiveId(entry.id)
    if (id === null || seen.has(id)) return
    const coords = normalizePoint(entry.coords)
    if (coords === null) return
    seen.add(id)
    collected.push({ id, coords })
  }
  const joints = Array.isArray(document?.joints) ? document.joints : EMPTY_LIST
  for (const joint of joints) push(joint)
  const derived = Array.isArray(nodes) ? nodes : EMPTY_LIST
  for (const node of derived) push(node)
  return collected
}

/** 平面基归一化：origin / u / v 都合法且 u、v 非零才可用。 */
function normalizePlane(plane) {
  if (plane === null || typeof plane !== 'object') return null
  const origin = normalizePoint(plane.origin)
  const u = normalizePoint(plane.u)
  const v = normalizePoint(plane.v)
  if (origin === null || u === null || v === null) return null
  if (!(lengthOf(u) > EPSILON) || !(lengthOf(v) > EPSILON)) return null
  return { origin, u, v }
}

/**
 * 构件端点解析：返回 i / j（面构件的 j 端按 v6 锚点口径取 `joints[2]`）。
 *
 * 与 `draw.js` 的 `collectSnapCandidates` 同一口径——两处若各写一套，绘制
 * 吸附与点选吸附会在"面构件第 3 个角点"这种边界上吸到不同的点。
 */
function memberEndsOf(member, byId) {
  const joints = Array.isArray(member?.joints) ? member.joints : EMPTY_LIST
  const ids = []
  for (const joint of joints) {
    const id = positiveId(joint)
    if (id !== null) ids.push(id)
  }
  if (ids.length < 2) return null
  const lastIndex = member.kind === 'surface' ? Math.min(2, ids.length - 1) : ids.length - 1
  return {
    i: { jointId: ids[0], point: byId.get(ids[0]) ?? null },
    j: { jointId: ids[lastIndex], point: byId.get(ids[lastIndex]) ?? null },
    lastIndex,
  }
}

/**
 * 生成结构专业的几何捕捉候选（节点 / 构件端点 / 框架中点）。
 *
 * 入参就是需求给出的最小契约：`nodes: [{id, coords}]`（节点的坐标来源，
 * 通常由 {@link collectSnapNodes} 从文档 + 派生几何合并而来）、
 * `members: [{id, joints:[i,j]}]`（构件端点引用 joint id）。
 *
 * 输出元素是内核的 `SnapCandidate`，额外带 `ref`（来源描述）：
 *  - `{kind:'node', jointId}`；
 *  - `{kind:'endpoint', memberId, end, jointId}`；
 *  - `{kind:'midpoint', memberId}`。
 *
 * 非法数据逐条跳过、不抛异常：pointermove 热路径上一条坏文档不应让视口崩。
 *
 * @param {{nodes?: readonly unknown[]|null, members?: readonly unknown[]|null}} [input]
 * @returns {object[]} `SnapCandidate & {ref: object}` 列表
 */
export function buildSnapCandidates({ nodes, members } = {}) {
  const candidates = []
  const byId = new Map()
  const nodeList = Array.isArray(nodes) ? nodes : EMPTY_LIST

  for (const node of nodeList) {
    if (node === null || typeof node !== 'object') continue
    const id = positiveId(node.id)
    if (id === null || byId.has(id)) continue
    const point = normalizePoint(node.coords)
    if (point === null) continue
    byId.set(id, point)
    candidates.push({
      kind: 'node',
      point,
      id: String(id),
      ref: { kind: 'node', jointId: id },
    })
  }

  const memberList = Array.isArray(members) ? members : EMPTY_LIST
  for (const member of memberList) {
    if (member === null || typeof member !== 'object') continue
    const memberId = positiveId(member.id)
    if (memberId === null) continue
    const ends = memberEndsOf(member, byId)
    if (ends === null) continue

    if (ends.i.point !== null) {
      candidates.push({
        kind: 'endpoint',
        point: [ends.i.point[0], ends.i.point[1], ends.i.point[2]],
        // id = 端点所属 joint：点选命中端点时直接落到节点（见文件头）。
        id: String(ends.i.jointId),
        // label = 构件 id：标记文字显示「端点 12」，用户能确认吸的是哪根构件。
        label: String(memberId),
        ref: { kind: 'endpoint', memberId, end: 'i', jointId: ends.i.jointId },
      })
    }
    if (ends.j.point !== null && ends.lastIndex !== 0 && ends.j.jointId !== ends.i.jointId) {
      candidates.push({
        kind: 'endpoint',
        point: [ends.j.point[0], ends.j.point[1], ends.j.point[2]],
        id: String(ends.j.jointId),
        label: String(memberId),
        ref: { kind: 'endpoint', memberId, end: 'j', jointId: ends.j.jointId },
      })
    }

    // 中点只对框架构件生成：面构件的"中点"是角点平均，没有工程语义。
    if (member.kind !== 'surface' && ends.i.point !== null && ends.j.point !== null) {
      const delta = subtract(ends.j.point, ends.i.point)
      if (lengthOf(delta) > EPSILON) {
        candidates.push({
          kind: 'midpoint',
          point: [
            (ends.i.point[0] + ends.j.point[0]) / 2,
            (ends.i.point[1] + ends.j.point[1]) / 2,
            (ends.i.point[2] + ends.j.point[2]) / 2,
          ],
          id: String(memberId),
          ref: { kind: 'midpoint', memberId },
        })
      }
    }
    // TODO(交点)：拿到"世界线段求交 → 世界点"的通用契约后，在这里追加
    // `kind:'intersection'` 候选；内核已支持该类型。当前不生成假候选。
  }

  return candidates
}

/**
 * 网格候选：把光标在工作平面上的落点按 `spacing` 取整。
 *
 * 为什么在**平面局部坐标**里取整：内核 `snapPointToGrid` 的契约是"只把 X / Y
 * 取整、Z 不变"，在 XY 平面上正好；但 XZ / YZ 立面需要沿平面 u/v 取整，
 * 直接把世界 X/Y 取整会得到平面外的点。这里用 `snapPointToGrid([a,b,0])`
 * 只借用内核的取整/浮点清洗，再映射回世界，保证三种工作平面同一口径。
 *
 * 没有 `plane` 时退回内核的世界 X/Y 取整（单测与旧调用点可用）。
 *
 * @param {{plane?: object|null, point?: readonly number[]|null, spacing?: number}} [input]
 * @returns {object|null} `SnapCandidate & {ref:{kind:'grid'}}`；非法输入 null
 */
export function gridSnapCandidate({ plane, point, spacing } = {}) {
  const world = normalizePoint(point)
  if (world === null) return null
  if (!isFiniteNumber(spacing) || spacing <= 0) return null
  const base = normalizePlane(plane)
  if (base === null) {
    const snapped = snapPointToGrid(world, spacing)
    return snapped === null
      ? null
      : { kind: 'grid', point: snapped, ref: { kind: 'grid' } }
  }
  const offset = subtract(world, base.origin)
  const a = dot(offset, base.u)
  const b = dot(offset, base.v)
  const local = snapPointToGrid([a, b, 0], spacing)
  if (local === null) return null
  const snapped = [
    base.origin[0] + local[0] * base.u[0] + local[1] * base.v[0],
    base.origin[1] + local[0] * base.u[1] + local[1] * base.v[1],
    base.origin[2] + local[0] * base.u[2] + local[1] * base.v[2],
  ]
  return { kind: 'grid', point: snapped, ref: { kind: 'grid' } }
}

/** 从 `view` 里取 16 元列主序矩阵；不是矩阵返回 null。 */
function matrixElementsOf(view) {
  if (Array.isArray(view) && view.length >= MATRIX_ELEMENTS) return view
  if (view !== null && typeof view === 'object') {
    const elements = view.elements
    if (Array.isArray(elements) && elements.length >= MATRIX_ELEMENTS) return elements
    if (ArrayBuffer.isView(elements) && elements.length >= MATRIX_ELEMENTS) return elements
  }
  return null
}

/**
 * 世界点 → 画布 CSS 像素的投影（与视口同一条换算）。
 *
 * @param {((point:number[], size?:object) => unknown)|object|null} view
 *   投影函数，或 world→clip 的 4×4 矩阵
 * @param {{width:number, height:number}|null} [fallbackSize]
 * @returns {((point:number[], size?:object) => number[]|null)|null}
 */
export function createSnapProjector(view, fallbackSize = null) {
  if (typeof view === 'function') {
    return (point, size) => {
      try {
        return view(point, size ?? fallbackSize ?? undefined) ?? null
      } catch {
        // 注入的投影函数抛错只意味着"这个点不可见"，不能让一次 pointermove 崩。
        return null
      }
    }
  }
  const elements = matrixElementsOf(view)
  if (elements === null) return null
  return (point, size) => {
    const width = size?.width ?? fallbackSize?.width
    const height = size?.height ?? fallbackSize?.height
    if (!isFiniteNumber(width) || !isFiniteNumber(height) || width <= 0 || height <= 0) {
      return null
    }
    if (!Array.isArray(point) || point.length < 3) return null
    const x = point[0]
    const y = point[1]
    const z = point[2]
    if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) return null
    const w = elements[3] * x + elements[7] * y + elements[11] * z + elements[15]
    // w <= 0 是相机背后（透视除法会翻到屏幕另一侧），必须剔除。
    if (!(w > EPSILON)) return null
    const nx = (elements[0] * x + elements[4] * y + elements[8] * z + elements[12]) / w
    const ny = (elements[1] * x + elements[5] * y + elements[9] * z + elements[13]) / w
    if (!isFiniteNumber(nx) || !isFiniteNumber(ny)) return null
    return [((nx + 1) / 2) * width, ((1 - ny) / 2) * height]
  }
}

/** 指针归一化：坐标必须有限；宽高缺失时用 `size` 补。 */
function normalizePointer(pointer, size) {
  if (pointer === null || typeof pointer !== 'object') return null
  const x = pointer.x
  const y = pointer.y
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return null
  const width = isFiniteNumber(pointer.width) && pointer.width > 0 ? pointer.width : size?.width
  const height = isFiniteNumber(pointer.height) && pointer.height > 0 ? pointer.height : size?.height
  const normalized = { x, y }
  if (isFiniteNumber(width) && isFiniteNumber(height) && width > 0 && height > 0) {
    normalized.width = width
    normalized.height = height
  }
  return normalized
}

/** 按 kind + id + label + 坐标反查命中候选（内核只回传投影后的副本）。 */
function findHitCandidate(candidates, hit) {
  for (const candidate of candidates) {
    if (candidate === null || typeof candidate !== 'object') continue
    if (candidate.kind !== hit.kind) continue
    const id = typeof candidate.id === 'string' && candidate.id.length > 0 ? candidate.id : undefined
    if (id !== hit.id) continue
    const label =
      typeof candidate.label === 'string' && candidate.label.length > 0
        ? candidate.label
        : snapKindLabel(candidate.kind)
    if (label !== hit.label) continue
    const point = candidate.point
    if (!Array.isArray(point)) continue
    if (
      point[0] !== hit.point[0] ||
      point[1] !== hit.point[1] ||
      point[2] !== hit.point[2]
    ) {
      continue
    }
    return candidate
  }
  return null
}

/**
 * 组装一份完整的候选列表（几何候选 + 可选的网格候选）。
 *
 * 网格候选依赖光标落点，**不能**和几何候选一起缓存；调用方可以只传几何候选
 * 给 {@link pickStructSnap}，也可以在这里一次拼好（测试 / 单次查询用）。
 *
 * @param {{
 *   nodes?: readonly unknown[]|null,
 *   members?: readonly unknown[]|null,
 *   settings?: object|null,
 *   grid?: {plane?: object|null, point?: readonly number[]|null, spacing?: number}|null,
 * }} [input]
 * @returns {object[]}
 */
export function snapCandidatesAt({ nodes, members, settings, grid } = {}) {
  const candidates = buildSnapCandidates({ nodes, members })
  const activeSettings = settings ?? createSnapSettings()
  if (activeSettings.enabled === false || grid === null || grid === undefined) return candidates
  const candidate = gridSnapCandidate(grid)
  // 类型过滤交给内核（它按 settings.kinds 过滤）；这里生成后再让它筛，避免
  // 两处各维护一份"哪些类型该出现"的规则。
  if (candidate !== null) candidates.push(candidate)
  return candidates
}

/**
 * 内核最近命中 + 专业层来源反查。
 *
 * @param {{
 *   candidates?: readonly object[]|null,   // 已缓存的候选；省略时用 nodes/members 现建
 *   nodes?: readonly unknown[]|null,
 *   members?: readonly unknown[]|null,
 *   view?: Function|object|null,           // 投影函数或 world→clip 矩阵
 *   pointer?: {x:number, y:number, width?:number, height?:number}|null,
 *   size?: {width:number, height:number}|null,
 *   settings?: object|null,
 * }} [input]
 * @returns {(object & {snapped:true, ref:object|null})|null}
 */
export function pickStructSnap({
  candidates,
  nodes,
  members,
  view,
  pointer,
  size,
  settings,
} = {}) {
  const project = createSnapProjector(view, size)
  if (project === null) return null
  const normalizedPointer = normalizePointer(pointer, size)
  if (normalizedPointer === null) return null
  const list = Array.isArray(candidates)
    ? candidates
    : buildSnapCandidates({ nodes, members })
  if (list.length === 0) return null
  const hit = pickSnapCandidate(list, project, normalizedPointer, settings)
  if (hit === null) return null
  const candidate = findHitCandidate(list, hit)
  return {
    ...hit,
    snapped: true,
    ref:
      candidate !== null && candidate.ref !== undefined && candidate.ref !== null
        ? candidate.ref
        : null,
  }
}

/**
 * 标记文字：「类型 构件 id」。候选没带 label 时只显示类型（如「节点」「中点」）。
 *
 * @param {{kind:string, label?:string}|null|undefined} hit
 * @returns {string}
 */
export function snapLabelText(hit) {
  if (hit === null || hit === undefined || typeof hit !== 'object') return ''
  const kindLabel = snapKindLabel(hit.kind)
  const label = typeof hit.label === 'string' ? hit.label.trim() : ''
  return label === '' || label === kindLabel ? kindLabel : `${kindLabel} ${label}`
}

/**
 * 「捕捉命中时短路射线拾取」的**决策函数**（纯函数，单测可钉）。
 *
 * 只有命中节点 / 构件端点时才短路，且都要能解析出 joint id：
 *  - 节点：`id` 就是 joint id；
 *  - 端点：候选的 `id` / `ref.jointId` 都是端点所属 joint id（见文件头）。
 *
 * 中点 / 网格 / 工作平面落点返回 `{type:'pick'}`：中点落在构件上，原射线
 * 拾取本来就能选中构件，替用户改变选择语义没有收益。
 *
 * @param {object|null|undefined} hit
 * @returns {{type:'select-node', id:number}|{type:'pick'}}
 */
export function snapPointerAction(hit) {
  if (hit === null || hit === undefined || typeof hit !== 'object') return { type: 'pick' }
  // `snapped:false` 是视口的工作平面兜底点，不是捕捉命中。
  if (hit.snapped === false) return { type: 'pick' }
  if (hit.kind !== 'node' && hit.kind !== 'endpoint') return { type: 'pick' }
  const refJointId = positiveId(hit.ref?.jointId)
  const id = refJointId ?? positiveId(hit.id)
  if (id === null) return { type: 'pick' }
  return { type: 'select-node', id }
}

/**
 * 显示偏好 → 内核 `SnapSettings`（唯一一份换算）。
 *
 * `kinds` 是逐类型开关（空数组 = 几何类型全关，只剩网格）；`grid` 是独立
 * 开关，开启时加进内核类型集合。半径交给 `createSnapSettings` clamp（5–30，
 * 非法回默认 10），所以调用方可以放心把 localStorage 里的旧值直接传进来。
 *
 * @param {{
 *   enabled?: unknown, grid?: unknown, radiusPx?: unknown,
 *   kinds?: readonly unknown[]|null,
 * }} [prefs]
 * @returns {import('@building-in-one/bio-viewport').SnapSettings}
 */
export function snapSettingsFromPrefs(prefs = {}) {
  const source = prefs !== null && typeof prefs === 'object' ? prefs : {}
  const kinds = new Set()
  const list = Array.isArray(source.kinds) ? source.kinds : SNAP_DEFAULT_KINDS
  for (const kind of list) {
    if (isSnapKind(kind)) kinds.add(kind)
  }
  if (source.grid === true && !kinds.has('grid')) kinds.add('grid')
  return createSnapSettings({
    enabled: source.enabled !== false,
    kinds,
    radiusPx: source.radiusPx,
  })
}
