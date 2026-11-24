/**
 * 连接单元（Link）的**纯函数**：刚度校验、请求体、端点文案、悬空端点检查。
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
 * ## 悬空端点为什么在客户端重算
 *
 * `link-dangling-endpoint` 是**派生期** warning，`POST /api/struct/links` 的
 * 成功响应只带文档校验问题（不含派生结果），`/api/struct/state` 也只暴露
 * 派生指纹与构件→单元映射。当前客户端拿不到派生 warning 列表，而任务要求
 * 创建后立刻把"这个端点会让矩阵奇异"告诉用户。这里按 `derive.ts` 的判定
 * 重算一遍：端点只被这条 Link 引用、没有非 Link 单元、也没有支座。
 *
 * 已知边界（如实说明，不假装完全一致）：变截面构件在桩号处会派生中间结点，
 * 本函数看不到那些中间结点——Link 端点若恰好落在变截面桩号上会被**多报**
 * 一条悬空警告。警告只提示"可能奇异"，不阻止保存；要彻底消除这条边界，
 * 需要服务端把派生 warning 随编辑响应返回（examples 端点不在本任务所有权内，
 * 已在交付报告里提出）。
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
  if (ref.kind === 'isolated') return t('struct.link.endpoint.isolated')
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
 * 新建请求体：`{ action:'create', link:{ name?, positions, stiffness } }`。
 *
 * 空名称**省略**（服务端把空串当非法名称；省略才是"可选"的正确表达）。
 */
export function createLinkPayload({ name, positions, stiffness } = {}) {
  const points = linkPositions({ positions })
  if (points === undefined) {
    throw new Error(t('struct.link.error.positions'))
  }
  const trimmed = typeof name === 'string' ? name.trim() : ''
  return {
    action: 'create',
    link: {
      ...(trimmed === '' ? {} : { name: trimmed }),
      positions: points,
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

/** 有构件端点的结点键集合（非 Link 单元提供的刚度）。 */
function memberNodeKeys(member) {
  const keys = []
  if (member === null || typeof member !== 'object') return keys
  // 板 / 墙的派生结点来自显式 `corners`（`points` 只是对角锚点，不落结点）。
  const corners = Array.isArray(member.corners) ? member.corners : []
  if (corners.length > 0) {
    for (const corner of corners) {
      const key = linkNodeKey(corner)
      if (key !== undefined) keys.push(key)
    }
    return keys
  }
  const points = Array.isArray(member.points) ? member.points : []
  if (points.length === 0) return keys
  const first = linkNodeKey(points[0])
  if (first !== undefined) keys.push(first)
  if (points.length > 1) {
    const last = linkNodeKey(points[points.length - 1])
    if (last !== undefined) keys.push(last)
  }
  return keys
}

/** 支座锚点对应的结点键（支座只能锚在构件端点上）。 */
function supportedNodeKeys(document) {
  const keys = new Set()
  const members = Array.isArray(document?.members) ? document.members : []
  const byId = new Map()
  for (const member of members) {
    if (member !== null && typeof member === 'object' && Number.isInteger(member.id)) {
      byId.set(member.id, member)
    }
  }
  for (const support of Array.isArray(document?.supports) ? document.supports : []) {
    if (support === null || typeof support !== 'object') continue
    const target = support.target
    if (target === null || typeof target !== 'object') continue
    const member = byId.get(target.member)
    if (member === undefined) continue
    const points = Array.isArray(member.points) ? member.points : []
    const point = target.end === 'i' ? points[0] : points[points.length - 1]
    const key = linkNodeKey(point)
    if (key !== undefined) keys.add(key)
  }
  return keys
}

/**
 * 按 `derive.ts` 的判定重算悬空端点。
 *
 * @returns {{code:string, end:'i'|'j', point:number[], message:string}[]}
 *   空数组 = 这条 Link 的端点都有别的刚度来源（或两端同结点，交给自连接说明）。
 */
export function danglingEndpointWarnings(document, link) {
  const positions = linkPositions(link)
  if (positions === undefined) return []
  const [first, second] = positions
  const firstKey = linkNodeKey(first)
  const secondKey = linkNodeKey(second)
  if (firstKey === undefined || secondKey === undefined) return []
  // 同结点自连接：刚度贡献为零由对话框的提示表达，不重复报"悬空"。
  if (firstKey === secondKey) return []

  const memberKeys = new Set()
  for (const member of Array.isArray(document?.members) ? document.members : []) {
    for (const key of memberNodeKeys(member)) memberKeys.add(key)
  }
  const supportKeys = supportedNodeKeys(document)

  // 其它 Link 的端点也算"引用"：两条 Link 共用同一个端点时，该结点不会被
  // 当作只被一条连接引用（派生按 `new Set(element.nodes)` 计引用数）。
  const otherLinkRefs = new Map()
  for (const candidate of Array.isArray(document?.links) ? document.links : []) {
    if (candidate === null || typeof candidate !== 'object') continue
    if (link !== null && typeof link === 'object' && candidate.id === link.id) continue
    const otherPositions = linkPositions(candidate)
    if (otherPositions === undefined) continue
    const keys = new Set(
      [linkNodeKey(otherPositions[0]), linkNodeKey(otherPositions[1])].filter(
        (key) => key !== undefined,
      ),
    )
    for (const key of keys) otherLinkRefs.set(key, (otherLinkRefs.get(key) ?? 0) + 1)
  }

  const warnings = []
  for (const [end, key, point] of [
    ['i', firstKey, first],
    ['j', secondKey, second],
  ]) {
    if (memberKeys.has(key) || supportKeys.has(key)) continue
    if ((otherLinkRefs.get(key) ?? 0) > 0) continue
    warnings.push({
      code: 'link-dangling-endpoint',
      end,
      point,
      message: t('struct.link.dangling', {
        linkId: Number.isInteger(link?.id) ? link.id : '?',
        end,
        point: formatLinkPoint(point),
      }),
    })
  }
  return warnings
}
