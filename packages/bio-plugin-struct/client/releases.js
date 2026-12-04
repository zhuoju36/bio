/**
 * 框架端部**释放标记**的纯逻辑（不 import three、不碰 DOM）。
 *
 * ## 需求
 *
 * 用户原话：「框架视图增加“释放”开关，打开则在框架有释放的端部显示释放标记，
 * 可以用绿色箭头表示，不论释放什么自由度都用同一种标记即可。」所以这里不区分
 * `releases.i / releases.j` 里具体释放了哪些自由度——只要该端数组非空就产出一个
 * 标记。具体箭头的三维几何在 `scene.js` 的 {@link buildReleaseMarker}，本模块
 * 只回答「哪些端部要有标记、标记点在哪儿、箭头朝向」。
 *
 * ## 箭头朝向
 *
 * 标记沿构件轴线、从端部**朝外**指：i 端指向 `j → i` 的反方向（即远离构件），
 * j 端指向 `i → j`。这样从任一端看都是一支"从这个端头伸出去"的绿箭头，不会
 * 和支座箭头（指向被约束的一侧）混淆。
 *
 * ## 只画框架
 *
 * `releases` 只对 `kind: 'frame'` 有意义（文档校验器负责拒绝其它种类上的
 * releases）；面 / 体块 / 连接即使带着畸形字段也不画，避免把无效数据伪装成
 * 有效标记。坐标一律从 `document.joints` 取（v7 唯一几何来源），读不到就跳过。
 */
import { mul, normalize, sub } from './geometry.js'
import { memberEndPointsOf } from './joints.js'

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
