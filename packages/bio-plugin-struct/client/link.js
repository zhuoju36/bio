/**
 * 连接单元（Link）的**纯函数**：刚度校验、请求体、端点文案、派生 warning 过滤。
 *
 * 视口只负责把这里的结果变成 DOM / HTTP；字段规则、错误文案与"会不会奇异"
 * 的判断都在本模块，因此可以在 Node 里逐条钉住（与 `draw.js` / `workplane.js`
 * 同一分层）。
 *
 * ## 单位与轴向
 *
 * 文档层是 SI：`stiffness` 是**全局坐标** 6 个对角刚度
 * `[k1(UX), k2(UY), k3(UZ), k4(RX), k5(RY), k6(RZ)]`，前三个 N/m、后三个
 * N·m/rad，`0 = 该分量不连接`。单位符号不是单词，界面/英文词条都不翻译。
 *
 * ## 为什么"全 0 / 负值 / 非有限"在客户端也要拦
 *
 * 服务端（`POST /api/struct/links`）会拒绝这三种输入并给字段级原因；客户端
 * 再拦一次不是为了取代服务端，而是为了**在对话框里原地标红**、不把用户已经
 * 填好的另外 5 个分量发出去再等一次往返。服务端仍是权威（返回值原样显示）。
 *
 * ## 悬空端点：只读服务端，不再重算
 *
 * `link-dangling-endpoint` 是**派生期** warning，唯一权威是
 * `bio-struct-model/src/derive.ts`。这里曾经按同一规则重算过一遍（端点只被
 * 这条 Link 引用、没有非 Link 单元、也没有支座），但两份实现必然漂移：变截面
 * 构件在桩号处会派生中间结点，客户端看不到那些结点，Link 端点恰落在桩号上时
 * 会**多报**。现在服务端把派生 warning 放进 `/api/struct/state.warnings`
 * （按文档缓存），并由 `store.js` 在每次读快照后
 * {@link installDerivedWarnings} 装进来；{@link danglingEndpointWarnings}
 * 只按 `code` + `linkId` 过滤，**完全不看文档几何**。
 *
 * 保留旧函数名与签名：视口插件（`viewport.js`）在保存后调用
 * `danglingEndpointWarnings(store.document, link)` 弹提示条，本任务不改视口
 * （另一个代理正在改拾取/吸附）。参数 `document` 现在**不再使用**——它只是
 * 保持调用点兼容；判定数据一律来自服务端。
 */

import { DRAW_NODE_TOLERANCE, normalizePoint } from './draw.js'
import { t } from './i18n.js'

/** 6 个刚度分量的轴名与单位。顺序与 `DocumentLink.stiffness` 逐位一致。 */
export const LINK_AXES = Object.freeze([
  { key: 'k1', axis: 'UX', kind: 'translation', unit: 'N/m' },
  { key: 'k2', axis: 'UY', kind: 'translation', unit: 'N/m' },
  { key: 'k3', axis: 'UZ', kind: 'translation', unit: 'N/m' },
  { key: 'k4', axis: 'RX', kind: 'rotation', unit: 'N·m/rad' },
  { key: 'k5', axis: 'RY', kind: 'rotation', unit: 'N·m/rad' },
  { key: 'k6', axis: 'RZ', kind: 'rotation', unit: 'N·m/rad' },
])

/** 刚度分量个数（对话框与服务端契约同值）。 */
export const LINK_STIFFNESS_COUNT = LINK_AXES.length

/**
 * 跨包窗口事件：工作台（模型树 / 属性面板）请求打开连接的刚度对话框。
 *
 * `detail = { link, handled:boolean }`；视口接住后把 `handled` 置 true。
 * 用窗口事件而不是跨包 import：两个客户端插件可以单独装配（换 profile），
 * 与 `bio:struct-set-case` / `bio:struct-selection-changed` 同一约定。
 */
export const LINK_EDIT_EVENT = 'bio:struct-link-edit'

/** 跨包窗口事件：工作台请求删除一条连接。`detail = { id, handled }`。 */
export const LINK_DELETE_EVENT = 'bio:struct-link-delete'

/** 坐标 → 结点合并键。派生用同一容差把重合端点并成一个结点。 */
export function linkNodeKey(point, tolerance = DRAW_NODE_TOLERANCE) {
  const normalized = normalizePoint(point)
  if (normalized === undefined) return undefined
  if (!(typeof tolerance === 'number' && Number.isFinite(tolerance) && tolerance > 0)) {
    return undefined
  }
  return normalized.map((value) => Math.round(value / tolerance)).join(',')
}

/** 两端是否落在同一个结点（坐标按容差量化后相同）。畸形输入返回 false。 */
export function isSelfConnection(positions) {
  if (!Array.isArray(positions) || positions.length !== 2) return false
  const first = linkNodeKey(positions[0])
  const second = linkNodeKey(positions[1])
  return first !== undefined && second !== undefined && first === second
}

/** 坐标的三位小数显示：`(6.000, 0.000, 4.000)`（与任务示例一致）。 */
export function formatLinkPoint(point) {
  const normalized = normalizePoint(point)
  if (normalized === undefined) return '—'
  return `(${normalized.map((value) => value.toFixed(3)).join(', ')})`
}

/**
 * 吸附引用的可读名称（不含坐标）。
 *
 * `ref` 来自 `draw.js` 的吸附结果；没有 ref（历史数据 / 编辑模式）时按
 * 坐标显示"自由点"，不猜它属于哪个节点。
 */
export function endpointTargetText(ref) {
  if (ref === null || typeof ref !== 'object') return t('struct.link.endpoint.free')
  if (ref.kind === 'node') {
    return Number.isInteger(ref.id) && ref.id > 0
      ? t('struct.link.endpoint.node', { id: ref.id })
      : t('struct.link.endpoint.free')
  }
  if (ref.kind === 'joint') {
    return Number.isInteger(ref.jointId) && ref.jointId > 0
      ? t('struct.link.endpoint.node', { id: ref.jointId })
      : t('struct.link.endpoint.free')
  }
  if (ref.kind === 'endpoint') {
    const end = ref.end === 'j' ? 'j' : 'i'
    return Number.isInteger(ref.memberId) && ref.memberId > 0
      ? t('struct.link.endpoint.member', { id: ref.memberId, end })
      : t('struct.link.endpoint.free')
  }
  if (ref.kind === 'grid') return t('struct.link.endpoint.grid')
  return t('struct.link.endpoint.free')
}

/** 对话框里一行端点：`端点 1：节点 #12 (6.000, 0.000, 4.000)`。 */
export function endpointLine(index, ref, point) {
  return t('struct.link.endpoint', {
    index,
    target: endpointTargetText(ref),
    point: formatLinkPoint(point),
  })
}

/** 一个刚度分量的紧凑写法：`1e6`、`0.5`、`1000`（与任务示例 `k3=1e6` 同形）。 */
export function formatStiffnessNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (value === 0) return '0'
  const magnitude = Math.abs(value)
  if (magnitude >= 1e4 || magnitude < 1e-3) {
    // `toExponential()` 给 `1e+6`；用户读的是 `1e6`，去掉正号与补零。
    return value
      .toExponential()
      .replace('e+', 'e')
      .replace('e-0', 'e-')
  }
  return String(value)
}

/** 刚度摘要：只列非零分量，例如 `k3=1e6 N/m`（全 0 时返回"不连接"）。 */
export function stiffnessSummary(stiffness) {
  if (!Array.isArray(stiffness)) return t('struct.link.summary.none')
  const parts = []
  for (const [index, spec] of LINK_AXES.entries()) {
    const value = stiffness[index]
    if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) continue
    parts.push(`${spec.key}=${formatStiffnessNumber(value)} ${spec.unit}`)
  }
  return parts.length === 0 ? t('struct.link.summary.none') : parts.join(' · ')
}

/**
 * 6 个输入 → 刚度数组。
 *
 * 接受字符串（DOM 输入框的 `.value`）与数字；空串按 0（输入框默认值）。
 * **一次返回全部问题**（不是第一条）：用户改一次就能保存，而不是逐个试。
 *
 * @param {readonly unknown[]} rawValues
 * @returns {{ok: true, stiffness: number[]} | {ok: false, issues: {field:string,message:string}[]}}
 */
export function stiffnessFromInputs(rawValues) {
  if (!Array.isArray(rawValues) || rawValues.length !== LINK_STIFFNESS_COUNT) {
    return {
      ok: false,
      issues: [{ field: 'stiffness', message: t('struct.link.error.count') }],
    }
  }
  const issues = []
  const stiffness = []
  for (const [index, spec] of LINK_AXES.entries()) {
    const raw = rawValues[index]
    let value
    if (typeof raw === 'number') {
      value = raw
    } else if (typeof raw === 'string') {
      const trimmed = raw.trim()
      value = trimmed === '' ? 0 : Number(trimmed)
    } else {
      value = Number.NaN
    }
    if (!Number.isFinite(value)) {
      issues.push({
        field: `stiffness[${index}]`,
        message: t('struct.link.error.nonfinite', {
          axis: spec.axis,
          value: raw === undefined ? 'undefined' : String(raw),
        }),
      })
      continue
    }
    if (value < 0) {
      issues.push({
        field: `stiffness[${index}]`,
        message: t('struct.link.error.negative', {
          axis: spec.axis,
          value: formatStiffnessNumber(value),
        }),
      })
      continue
    }
    stiffness.push(value)
  }
  if (issues.length > 0) return { ok: false, issues }
  if (stiffness.every((value) => value === 0)) {
    return {
      ok: false,
      issues: [{ field: 'stiffness', message: t('struct.link.error.allZero') }],
    }
  }
  return { ok: true, stiffness }
}

/** 已有 Link → 输入框初值（编辑模式预填；非有限值原样给空串，让用户重填）。 */
export function stiffnessFromLink(link) {
  const stiffness = Array.isArray(link?.stiffness) ? link.stiffness : []
  return LINK_AXES.map((_spec, index) => {
    const value = stiffness[index]
    return typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
  })
}

/** 端点坐标数组（缺/畸形返回 undefined；不替调用方补点）。 */
export function linkPositions(link) {
  const positions = link?.positions
  if (!Array.isArray(positions) || positions.length !== 2) return undefined
  const first = normalizePoint(positions[0])
  const second = normalizePoint(positions[1])
  if (first === undefined || second === undefined) return undefined
  return [first, second]
}

/**
 * 新建请求体：`{ action:'create', link:{ name?, joints:[i,j], stiffness } }`。
 *
 * v7 的连接与构件同构：两端是 **joint id**（持久身份），不再收坐标。
 * 客户端先 `POST /api/struct/joints` 把点画端点落成结点，再把 id 传进来。
 *
 * 空名称**省略**（服务端把空串当非法名称；省略才是"可选"的正确表达）。
 */
export function createLinkPayload({ name, jointIds, stiffness } = {}) {
  if (!Array.isArray(jointIds) || jointIds.length !== 2) {
    throw new Error(t('struct.link.error.positions'))
  }
  const joints = jointIds.map((id) => Number(id))
  if (!joints.every((id) => Number.isInteger(id) && id > 0)) {
    throw new Error(t('struct.link.error.positions'))
  }
  const trimmed = typeof name === 'string' ? name.trim() : ''
  return {
    action: 'create',
    link: {
      ...(trimmed === '' ? {} : { name: trimmed }),
      joints,
      stiffness: stiffness.map((value) => value),
    },
  }
}

/**
 * 更新请求体：`{ action:'update', id, patch:{ name, stiffness } }`。
 *
 * 名称显式给 `null`（服务端语义：清除）而不是空串——空串会被当成"非法名称"
 * 整条 patch 被拒。端点坐标不在编辑对话框里改，所以 patch 不带 positions。
 */
export function updateLinkPayload(id, { name, stiffness } = {}) {
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error(t('struct.link.error.idInvalid'))
  }
  const trimmed = typeof name === 'string' ? name.trim() : ''
  return {
    action: 'update',
    id,
    patch: {
      name: trimmed === '' ? null : trimmed,
      stiffness: stiffness.map((value) => value),
    },
  }
}

/* ───────────────────────── 派生 warning（服务端单一口径） ───────────────────────── */

/**
 * 最近一次 `/api/struct/state` 快照里的派生 warning 清单。
 *
 * `undefined` = 还没读到 / 快照里没有这个字段（旧宿主）。**不是空数组**：
 * "不知道"不能被提示条当成"没有悬空端点"。
 */
let derivedWarnings

/**
 * 装填服务端派生 warning（`store.js` 每次读完 `/api/struct/state` 调用）。
 *
 * 为什么是模块内状态而不是参数：视口（本任务禁改）在保存后调用
 * `danglingEndpointWarnings(store.document, link)`，只传文档与 Link。数据源
 * 由 store 这个**网络层**注入，link.js 自己不 fetch、也不碰文档几何。
 *
 * @param {unknown} warnings 快照的 `warnings` 字段（任意形状都不抛）
 */
export function installDerivedWarnings(warnings) {
  derivedWarnings = Array.isArray(warnings) ? warnings : undefined
}

/**
 * 当前快照里属于某条 Link 的派生 warning（供保存后的提示条）。
 *
 * 只看服务端给出的 `code` + `linkId`，**不看** `document` 参数——保留它只是
 * 为了兼容 `viewport.js` 的既有调用点（`danglingEndpointWarnings(store.document, link)`）。
 * 旧实现按文档几何重算，正是本任务要消除的副本。
 *
 * @returns {{code:string, message:string, linkId?:number, end?:'i'|'j'}[]}
 *   空数组 = 没有属于这条 Link 的 warning（或清单读不到）。
 */
/**
 * 当前快照里全部 `link-dangling-endpoint`（删除板/墙后的连通性检查用）。
 *
 * 返回副本而不是内部数组：调用方只读，不该能改到 store 装进来的那份清单。
 */
export function currentDanglingWarnings() {
  if (!Array.isArray(derivedWarnings)) return []
  return derivedWarnings.filter(
    (warning) =>
      warning?.code === 'link-dangling-endpoint' && typeof warning.message === 'string',
  )
}

export function danglingEndpointWarnings(_document, link) {
  if (!Array.isArray(derivedWarnings)) return []
  const id = Number.isInteger(link?.id) && link.id > 0 ? link.id : undefined
  if (id === undefined) return []
  return derivedWarnings.filter(
    (warning) =>
      warning?.code === 'link-dangling-endpoint' &&
      warning.linkId === id &&
      typeof warning.message === 'string',
  )
}


/* ─────────────────────── 连接的三维弹簧标记（P313）───────────────────────
 *
 * 连接（半刚性节点 / 隔震垫 / 垫块）在画布上原来只有一条直线，与框架构件
 * 看不出区别。P313 用户裁决：在连接线**中间**加一段弹簧，与框架区分。
 *
 * 弹簧做成纯函数返回折线点，视口只负责加点；几何决策（多长、几圈、幅度、
 * 正交基）留在这里，Node 测试可以逐项钉住，不需要 three / WebGL。
 */

/** 弹簧默认圈数：太多会糊成一团，太少不像弹簧。 */
export const LINK_SPRING_COILS = 4
/** 弹簧段的取样段数（每圈至少 8 段，曲线才圆滑）。 */
const LINK_SPRING_SEGMENTS = 32

function finitePoint(point) {
  return (
    Array.isArray(point) &&
    point.length >= 3 &&
    point.slice(0, 3).every((value) => typeof value === 'number' && Number.isFinite(value))
  )
}

/**
 * 连接线中段的三维弹簧折线。
 *
 * 直线段保留两端锚点，弹簧只占中间一段（默认约 42% 长度、上限 1.2 m）：
 * 用户仍能看清连接连的是哪两个点。弹簧的轴向半径按连接长度缩放并夹在
 * [30mm, 180mm]，短连接不至于缩成一个点、长连接也不会甩出模型。
 *
 * @param {number[]} from 端点 1（米）
 * @param {number[]} to 端点 2（米）
 * @param {{coils?:number, segments?:number, amplitude?:number}} [options]
 * @returns {number[][]} 折线点（至少两个点；坏输入返回 `[]`）
 */
export function linkSpringPolyline(from, to, options = {}) {
  if (!finitePoint(from) || !finitePoint(to)) return []
  const a = from.slice(0, 3)
  const b = to.slice(0, 3)
  const delta = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const length = Math.hypot(delta[0], delta[1], delta[2])
  if (!(length > 1e-6)) return []
  const dir = delta.map((value) => value / length)
  // 任选一个与轴不平行的参考轴，再叉乘得到正交基（与 support-symbols 同法）。
  const reference =
    Math.abs(dir[0]) <= Math.abs(dir[1]) && Math.abs(dir[0]) <= Math.abs(dir[2])
      ? [1, 0, 0]
      : Math.abs(dir[1]) <= Math.abs(dir[2])
        ? [0, 1, 0]
        : [0, 0, 1]
  const e1 = [
    dir[1] * reference[2] - dir[2] * reference[1],
    dir[2] * reference[0] - dir[0] * reference[2],
    dir[0] * reference[1] - dir[1] * reference[0],
  ]
  const e1Length = Math.hypot(e1[0], e1[1], e1[2])
  if (!(e1Length > 1e-9)) return []
  const u = e1.map((value) => value / e1Length)
  const v = [
    dir[1] * u[2] - dir[2] * u[1],
    dir[2] * u[0] - dir[0] * u[2],
    dir[0] * u[1] - dir[1] * u[0],
  ]
  const springLength = Math.min(length * 0.42, Math.max(0.12, length * 0.22), 1.2)
  const amplitude =
    typeof options.amplitude === 'number' && Number.isFinite(options.amplitude) && options.amplitude > 0
      ? options.amplitude
      : Math.min(0.18, Math.max(0.03, length * 0.06))
  const coils =
    Number.isFinite(options.coils) && options.coils > 0 ? options.coils : LINK_SPRING_COILS
  const segments =
    Number.isFinite(options.segments) && options.segments >= 8
      ? Math.floor(options.segments)
      : LINK_SPRING_SEGMENTS
  const startDistance = (length - springLength) / 2
  const start = a.map((value, index) => value + dir[index] * startDistance)
  const points = [a.slice(), start.slice()]
  for (let index = 1; index <= segments; index += 1) {
    const t = index / segments
    const angle = t * coils * Math.PI * 2
    const along = t * springLength
    const offset = Math.cos(angle) * amplitude
    const offsetV = Math.sin(angle) * amplitude
    points.push([
      start[0] + dir[0] * along + u[0] * offset + v[0] * offsetV,
      start[1] + dir[1] * along + u[1] * offset + v[1] * offsetV,
      start[2] + dir[2] * along + u[2] * offset + v[2] * offsetV,
    ])
  }
  points.push(b.slice())
  return points
}
