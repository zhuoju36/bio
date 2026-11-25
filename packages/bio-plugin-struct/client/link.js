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

