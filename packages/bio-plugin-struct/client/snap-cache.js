/**
 * 捕捉候选的**缓存**（纯数据结构，不依赖 DOM / three）。
 *
 * ## 为什么需要
 *
 * `snapAtCursor()` 每次 `pointermove` 都要求一份候选列表：2250 构件的模型
 * 约 3000+ 个节点/端点候选（再加每根构件一个中点），每个候选项都要分配对象。
 * 鼠标划过 20 次就是几万次分配——这些数据在"文档/派生几何没变"时**根本
 * 没有变化**。
 *
 * 缓存键是两个**引用**（`nodes` / `document`）：store 在文档或派生几何变化时
 * 整份替换对象，引用一变缓存就失效。不用长度/内容哈希：那既要遍历一遍
 * （等于没省），又会在"长度相同但内容不同"时静默命中旧数据。
 *
 * ## 收集函数由调用方注入
 *
 * 本模块不 import 任何专业/内核模块：视口把 `buildSnapCandidates` 包成
 * `collect(source)` 注入。这样缓存的生命周期与"候选长什么样"解耦，单测也
 * 不需要构造真实文档。
 *
 * @param {{
 *   collect: (source: object) => readonly object[], // 必填：真实收集函数
 * }} options
 * @returns {{
 *   get: (source?: object) => readonly object[],
 *   invalidate: () => void,
 *   readonly buildCount: number,
 *   readonly invalidations: number,
 *   readonly cached: boolean,
 * }}
 */

/** `nodes` / `document` 都按引用比较；其余字段不参与缓存键。 */
function sameSourceKey(left, right) {
  if (left === null || right === null) return false
  return left.nodes === right.nodes && left.document === right.document
}

export function createSnapCandidateCache({ collect } = {}) {
  if (typeof collect !== 'function') {
    throw new TypeError('createSnapCandidateCache 需要 collect(source)：候选收集函数')
  }
  const collector = collect
  let candidates = null
  let key = null
  let buildCount = 0
  let invalidations = 0

  return {
    get(source = {}) {
      const nextKey = {
        nodes: source?.nodes ?? null,
        document: source?.document ?? null,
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
