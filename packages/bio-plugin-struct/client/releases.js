/**
 * 框架端部**释放标记**的纯逻辑（不 import three、不碰 DOM）。
 *
 * ## 需求
 *
 * 用户原话：「框架视图增加“释放”开关，打开则在框架有释放的端部显示释放标记，
 * 可以用绿色箭头表示，不论释放什么自由度都用同一种标记即可。」所以这里不区分
 * `releases.i / releases.j` 里具体释放了哪些自由度——只要该端数组非空就产出一个
 * 标记。具体圆锥的三维几何在 `scene.js` 的 {@link buildReleaseMarker}，本模块
 * 只回答「哪些端部要有标记、标记点在哪儿、朝外参考方向」。
 *
 * ## 圆锥朝向
 *
 * 标记是一个**绿色圆锥**，圆锥尖端与框架杆端重合。用户最新裁决：圆锥绕尖端
 * 翻转 180°，让圆锥底落在框架线内（锥体朝构件内部）；本模块记录的 direction
 * 仍是「端部朝外」的参考方向（i 端为 `j → i` 的反方向、j 端为 `i → j`），
 * `releaseConeSpec` 和渲染层再把它翻向杆内。
 *
 * ## 只画框架
 *
 * `releases` 只对 `kind: 'frame'` 有意义（文档校验器负责拒绝其它种类上的
 * releases）；面 / 体块 / 连接即使带着畸形字段也不画，避免把无效数据伪装成
 * 有效标记。坐标一律从 `document.joints` 取（v7 唯一几何来源），读不到就跳过。
 */
import { isVec3, mul, normalize, sub } from './geometry.js'
import { memberEndPointsOf } from './joints.js'

/** 圆锥沿用旧箭头头部的长细比；只去掉圆柱杆，不改变标记的视觉尺寸口径。 */
const RELEASE_CONE_HEIGHT_RATIO = 0.42
const RELEASE_CONE_RADIUS_RATIO = 0.045
const RELEASE_CONE_RADIUS_FACTOR = 2.3

/**
 * 释放圆锥的纯几何：**尖端 = 杆端**，底面在朝向构件内部 `height` 处。
 *
 * `releaseMarkerRecords` 的 `point` 就是框架端点。旧实现把它当箭头起点、箭头
 * 尖端再向外偏一个 unit；用户要求"只留圆锥，且圆锥尖端与框架杆端重合"，所以
 * 这里把尖端钉回 `point`。随后用户又要求圆锥绕尖端翻转 180°、圆锥底在框架线
 * 内，因此记录里的朝外参考方向取反后作为锥体方向。
 *
 * @param {{point?: unknown, direction?: unknown, memberId?: unknown, end?: unknown}} record
 * @param {number} unit
 * @returns {{tip:number[], baseCenter:number[], direction:number[], height:number, radius:number}|null}
 */
export function releaseConeSpec(record, unit = 0.2) {
  if (record === null || typeof record !== 'object') return null
  if (!isVec3(record.point) || !isVec3(record.direction)) return null
  const outward = normalize(record.direction, [Number.NaN, Number.NaN, Number.NaN])
  if (!outward.every((component) => Number.isFinite(component))) return null
  // 绕尖端翻转 180°：锥体从尖端伸向杆内。把 -0 归一成 0，保持深比较干净。
  const direction = mul(outward, -1).map((component) => (component === 0 ? 0 : component))
  const length = Number.isFinite(unit) && unit > 0 ? unit : 0.2
  const height = Math.min(length * RELEASE_CONE_HEIGHT_RATIO, length)
  const radius = Math.max(length * RELEASE_CONE_RADIUS_RATIO, 0.012) * RELEASE_CONE_RADIUS_FACTOR
  const tip = [record.point[0], record.point[1], record.point[2]]
  return {
    tip,
    baseCenter: [
      tip[0] + direction[0] * height,
      tip[1] + direction[1] * height,
      tip[2] + direction[2] * height,
    ],
    direction,
    height,
    radius,
  }
}

/**
 * 跨插件事件名（**逐字契约**，不得改名）。
 *
 * 工作台的「释放」按钮派发它：`detail = { visible: boolean }`。工作台与视口
 * 是两个客户端插件（换 profile 可能只装一个），所以用窗口事件而不是直接
 * import；事件名与 `bio-plugin-struct-workbench/client` 里同名常量的字面量
 * 必须完全一致。
 */
export const RELEASE_VISIBILITY_EVENT = 'bio:struct-show-releases'

/** 一个端部是否**有释放**：该端的自由度数组非空即算（不区分具体自由度）。 */
export function hasReleaseAt(releases, end) {
  if (releases === null || typeof releases !== 'object') return false
  const dofs = releases[end]
  return Array.isArray(dofs) && dofs.length > 0
}

/**
 * 事件 `detail` → 显示开关。
 *
 * 契约只认布尔 `visible`：缺字段 / 字符串 `'true'` / 数字一律返回 `undefined`
 * （调用方忽略，不把"事件格式坏了"当成"关掉"）。用 `undefined` 而不是
 * `null` 是为了和"合法的 false"区分开。
 *
 * @param {unknown} detail `event.detail`
 * @returns {boolean|undefined}
 */
export function releaseVisibilityFromEvent(detail) {
  if (detail === null || typeof detail !== 'object') return undefined
  if (!('visible' in detail)) return undefined
  return typeof detail.visible === 'boolean' ? detail.visible : undefined
}

/**
 * 文档里所有需要放出标记的框架端部。
 *
 * 返回顺序 = `document.members` 顺序、每根先 i 后 j，便于测试稳定断言。
 * 每条记录只带**几何**（点 / 单位方向），不带 three 对象：
 *
 * ```
 * { memberId, end: 'i'|'j', jointId, point: [x,y,z], direction: [dx,dy,dz] }
 * ```
 *
 * @param {object|null|undefined} document v7 文档
 * @returns {{memberId:number, end:'i'|'j', jointId:number, point:number[], direction:number[]}[]}
 */
export function releaseMarkerRecords(document) {
  const records = []
  const members = Array.isArray(document?.members) ? document.members : []
  for (const member of members) {
    if (member === null || typeof member !== 'object') continue
    if (member.kind !== 'frame') continue
    if (member.releases === null || typeof member.releases !== 'object') continue
    const hasI = hasReleaseAt(member.releases, 'i')
    const hasJ = hasReleaseAt(member.releases, 'j')
    if (!hasI && !hasJ) continue
    const ends = memberEndPointsOf(document, member)
    if (ends === undefined) continue
    const memberId = Number(member.id)
    if (!Number.isInteger(memberId) || memberId <= 0) continue
    const joints = Array.isArray(member.joints) ? member.joints : []
    const iJoint = Number(joints[0])
    const jJoint = Number(joints[joints.length - 1])
    // 构件轴向（i → j）。端点重合时 `normalize` 会给兜底方向 [0,0,1]；但那样
    // 的构件本身几何无效，标记没有意义，直接跳过两端。
    const axis = normalize(sub(ends.j, ends.i), [Number.NaN, Number.NaN, Number.NaN])
    if (!axis.every((component) => Number.isFinite(component))) continue
    if (hasI) {
      records.push({
        memberId,
        end: 'i',
        jointId: Number.isInteger(iJoint) ? iJoint : 0,
        point: [...ends.i],
        // 朝外 = 轴向取反；把 -0 归一成 0，避免 JSON / 深比较里出现无意义差异。
        direction: mul(axis, -1).map((component) => (component === 0 ? 0 : component)),
      })
    }
    if (hasJ) {
      records.push({
        memberId,
        end: 'j',
        jointId: Number.isInteger(jJoint) ? jJoint : 0,
        point: [...ends.j],
        direction: [...axis],
      })
    }
  }
  return records
}
