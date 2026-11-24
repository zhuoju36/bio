/**
 * 点画吸附候选的**缓存**（纯数据结构，不依赖 DOM / three）。
 *
 * ## 为什么需要
 *
 * `snapAtCursor()` 每次 `pointermove` 都调 `collectSnapCandidates(...)`：
 * 2250 构件的模型一次收集约 3000+ 个候选（派生结点 + 文档孤立节点 + 每根
 * 构件两端点），每个候选项都要分配对象。鼠标划过 20 次就是 6 万次分配——
 * 这些数据在"进入绘制态到离开绘制态"之间**根本没有变化**。
 *
 * 缓存键是三个**数组引用**（`nodes` / `isolatedNodes` / `members`）：
 * store 在文档或派生几何变化时整份替换数组，引用一变缓存就失效。不用
 * 长度/内容哈希：那既要遍历一遍（等于没省），又会在"长度相同但内容不同"
 * 时静默命中旧数据。
 *
 * ## 与屏幕索引的分工
 *
 * 本模块只负责"候选列表本身"；候选的屏幕坐标索引由
 * `spatial-index.js` 的 `buildScreenPointIndex` 建立，视口在相机变化时重建。
 * 两者分开是因为失效条件不同：候选只随几何/文档变，屏幕索引还随相机变。
 */
import { collectSnapCandidates } from './draw.js'

/** 三个数组都按引用比较；其余字段（未来新增）不参与缓存键。 */
function sameSourceKey(left, right) {
  if (left === null || right === null) return false
  return (
    left.nodes === right.nodes &&
    left.isolatedNodes === right.isolatedNodes &&
    left.members === right.members
  )
}

/**
 * 建一个候选缓存。
 *
 * @param {{
 *   collect?: (source: object) => readonly object[], // 测试注入；缺省是真实的收集函数
 * }} [options]
 * @returns {{
 *   get: (source?: object) => readonly object[],
 *   invalidate: () => void,
 *   readonly buildCount: number,
 *   readonly invalidations: number,
 *   readonly cached: boolean,
 * }}
 */
export function createSnapCandidateCache({ collect = collectSnapCandidates } = {}) {
  const collector = typeof collect === 'function' ? collect : collectSnapCandidates
  let candidates = null
  let key = null
  let buildCount = 0
  let invalidations = 0

  return {
    get(source = {}) {
      const nextKey = {
        nodes: source?.nodes ?? null,
        isolatedNodes: source?.isolatedNodes ?? null,
        members: source?.members ?? null,
      }
      if (candidates !== null && sameSourceKey(key, nextKey)) return candidates
      candidates = collector(source)
      key = nextKey
      buildCount += 1
      return candidates
    },
    invalidate() {
      // 主动失效用于"几何/文档可能被就地改写"的防御路径；正常情况下引用
      // 变化已经足够触发重建。
      if (candidates !== null) invalidations += 1
      candidates = null
      key = null
    },
    get buildCount() {
      return buildCount
    },
    get invalidations() {
      return invalidations
    },
    get cached() {
      return candidates !== null
    },
  }
}
