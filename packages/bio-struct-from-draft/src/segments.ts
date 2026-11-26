import type { DraftEntity } from '@zhuoju36/bio-draft'

/**
 * 把图纸图元拆成**直线段**（二维，原始图纸单位，未换算、未抬标高）。
 *
 * 这是 P6.1 修掉的一个缺陷：早先 `extract.ts` 的 `endpoints()` 对多段线只取
 * **首末点**，于是一条 L 形多段线被当成一根斜梁。真实图纸里多段线非常常见
 * （L 形轴线、折线轮廓），首末点连成的线既不是任何一段、也没有对应图元，
 * 用户看不出来它错在哪。
 *
 * 因此"图元 → 线段"只有这一份实现：旧的图层提取（`extractMembers`）与新的
 * DXF 导入计划（`planDxfImport`）都调用它，避免两处对多段线给出不同几何。
 *
 * 语义：
 *
 * | kind | 结果 |
 * |---|---|
 * | `line` | 1 段（`points` 需要 4 个数） |
 * | `polyline` | **逐段**：n 个顶点 → n−1 段（顶点不足 2 个 → 空数组） |
 * | `arc` / `circle` / 其它 | `null`——不是直线，调用方自己决定怎么处理 |
 *
 * **闭合多段线**在 DXF 里两种表达：重复首顶点（本函数天然产生闭合段，因为
 * 相邻顶点 (末,首) 就是最后一段）或用 `closed` 标志（bio-draft 契约当前不透出，
 * 见 ADR-0031 §偏差）。这里只依赖顶点序列，不做额外猜测。
 */
export interface FlatSegment {
  /** 起点（图纸单位）。 */
  readonly from: readonly [number, number]
  /** 终点（图纸单位）。 */
  readonly to: readonly [number, number]
}

/** 取两个二维点；坐标不足或不是有限数时返回 `undefined`。 */
function pointAt(points: readonly number[], index: number): readonly [number, number] | undefined {
  const x = points[index]
  const y = points[index + 1]
  if (typeof x !== 'number' || typeof y !== 'number') return undefined
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined
  return [x, y]
}

/**
 * 直线类图元 → 线段清单。
 *
 * @returns `null` 表示"这不是直线类图元"（调用方另行处理）；
 *          空数组表示"是直线类图元，但坐标不足，拆不出任何段"。
 */
export function entityLineSegments(entity: DraftEntity): readonly FlatSegment[] | null {
  const points = entity.points
  if (entity.kind === 'line') {
    const from = pointAt(points, 0)
    const to = pointAt(points, 2)
    if (from === undefined || to === undefined) return []
    return [{ from, to }]
  }

  if (entity.kind === 'polyline') {
    // 顶点按 `[x0, y0, x1, y1, …]` 排列；末尾不足一对的分量直接忽略（损坏文件
    // 只影响最后一个顶点，不应该让整条多段线消失）。
    const vertices: (readonly [number, number])[] = []
    for (let index = 0; index + 1 < points.length; index += 2) {
      const point = pointAt(points, index)
      if (point === undefined) break
      vertices.push(point)
    }
    const segments: FlatSegment[] = []
    for (let index = 0; index + 1 < vertices.length; index += 1) {
      const from = vertices[index]
      const to = vertices[index + 1]
      if (from === undefined || to === undefined) continue
      segments.push({ from, to })
    }
    return segments
  }

  return null
}
