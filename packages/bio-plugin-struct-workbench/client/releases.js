/**
 * 端部释放的**界面侧**读写规则（纯函数，不碰文档 store、不碰 DOM）。
 *
 * 与 `bio-struct-analysis` 的 `releases.ts` 是同一个契约的另一侧：
 *
 *  - 文档校验 / 派生 / 求解器用服务端那份（`parseReleaseEnd` /
 *    `releaseMechanismIssues`）；
 *  - 属性面板与模型树用这份：把 `member.releases` 规范化成复选框状态、
 *    把勾选结果折回补丁值。
 *
 * 两份不能"各写一套语义"：分量集合、固定顺序与机构分量由 TS 契约定义，
 * 这里逐项镜像；`properties-releases.test.js` 与 `struct-edit.test.ts` 分别从
 * 两端钉住（界面禁用 + 服务端拒绝）。
 *
 * 为什么单独一个模块：属性面板（编辑）与模型树（"铰"标记）都要读同一份
 * 规范化结果，放 `properties.js` 会让模型树为了一个纯函数依赖整个属性面板。
 */

/**
 * 端部释放的 6 个分量，顺序与文档 / 派生 IR / 内核局部自由度一致（ADR-0021 SAP2000 `(u, v, w)`）：
 * `[du, dv, dw, ru, rv, rw]`。
 */
export const RELEASE_DOFS = ['du', 'dv', 'dw', 'ru', 'rv', 'rw']

/**
 * 两端**同时**释放会构成机构的分量：平动（刚体平移）与扭转（绕杆轴刚体转动）。
 *
 * 两端同时释放弯曲 `rv` / `rw` 是标准两端铰接，允许——这条规则与
 * `bio-struct-analysis` 的 `RELEASE_MECHANISM_DOFS` 是同一份口径，界面只把它
 * 前置成"对端复选框禁用"，服务端仍会再校验一次。
 */
export const RELEASE_MECHANISM_DOFS = ['du', 'dv', 'dw', 'ru']

/** 允许端部释放的构件种类（与 `FRAME_MEMBER_KINDS` 同一份清单）。 */
/** 只有框架（`frame`）有端部释放入口；面 / 体块没有"构件端部"语义。 */
const FRAME_MEMBER_KINDS = new Set(['frame'])

/** 是否 frame 类构件（板 / 墙 / 基础没有端部释放入口）。 */
export function isFrameMemberKind(kind) {
  return typeof kind === 'string' && FRAME_MEMBER_KINDS.has(kind)
}

/**
 * 读构件文档里的两端释放并**规范化**。
 *
 * 坏数据不抛：未知分量 / 非数组 / 重复项一律忽略并去重，输出按
 * {@link RELEASE_DOFS} 的固定顺序。面板是只读打开坏文档时的最后一道界面，
 * 不能因为 `releases` 写坏了整块属性面板白屏。
 *
 * @param {{releases?: unknown}} member
 * @returns {{ i: string[], j: string[] }}
 */
export function memberReleaseDofs(member) {
  const ends = { i: [], j: [] }
  const raw = member?.releases
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return ends
  for (const end of ['i', 'j']) {
    const list = raw[end]
    if (!Array.isArray(list)) continue
    const seen = new Set()
    for (const dof of list) {
      if (typeof dof === 'string' && RELEASE_DOFS.includes(dof)) seen.add(dof)
    }
    ends[end] = RELEASE_DOFS.filter((dof) => seen.has(dof))
  }
  return ends
}

/**
 * 构件是否带任意端部释放（模型树"铰"标记用）。
 *
 * 不做完整规范化、也不分配数组：模型树对 10 万构件逐个调用，每根都建
 * `{i:[],j:[]}` 只是给 GC 添活。判据与 {@link memberReleaseDofs} 一致：
 * 只认 6 个已知分量，空数组 / 未知分量 / 坏值都不算。
 */
export function hasMemberReleases(member) {
  const raw = member?.releases
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return false
  const hasKnown = (list) =>
    Array.isArray(list) && list.some((dof) => typeof dof === 'string' && RELEASE_DOFS.includes(dof))
  return hasKnown(raw.i) || hasKnown(raw.j)
}

/**
 * 规范化后的两端释放 → 文档补丁值。
 *
 * 两端都空返回 `null`（显式清空 = 删除字段），**不**返回 `{ i: [], j: [] }`：
 * 空数组与缺字段物理等价，但 `inputHash` 按原样哈希数组，会得到不同哈希。
 *
 * @param {{ i: readonly string[], j: readonly string[] }} ends
 * @returns {{ i?: string[], j?: string[] } | null}
 */
export function releaseDocumentValue(ends) {
  const value = {}
  if (ends.i.length > 0) value.i = [...ends.i]
  if (ends.j.length > 0) value.j = [...ends.j]
  return value.i === undefined && value.j === undefined ? null : value
}
