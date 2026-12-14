import type { DraftEntity } from '@building-in-one/bio-draft'

/**
 * 把图纸图元拆成**直线段**（原始图纸单位，未换算、未抬标高）。
 *
 * 这是 P6.1 修掉的一个缺陷：早先 `extract.ts` 的 `endpoints()` 对多段线只取
 * **首末点**，于是一条 L 形多段线被当成一根斜梁。真实图纸里多段线非常常见
 * （L 形轴线、折线轮廓），首末点连成的线既不是任何一段、也没有对应图元，
 * 用户看不出来它错在哪。
 *
 * 因此"图元 → 线段"只有这一份实现：旧的图层提取（`extractMembers`）与新的
 * DXF 导入计划（`planDxfImport`）都调用它，避免两处对多段线给出不同几何。
 *
 * P6.2 起同时给出**真实 Z**（`entityLineSegments3d`）：图元带 `points3d` 时
 * 用它的 z，没有时 z = 0（二维图纸）。二维版本（`entityLineSegments`）保留给
 * 只关心平面几何的旧调用方（`extractMembers`），它只是三维结果的 xy 投影。
 *
 * 语义：
 *
 * | kind | 结果 |
 * |---|---|
 * | `line` | 1 段（`points` 需要 4 个数） |
 * | `polyline` | **逐段**：n 个顶点 → n−1 段（顶点不足 2 个 → 空数组） |
 * | `polyline3d` | **逐段**：顶点只有 `points3d`（真实 Z） |
 * | `arc` / `circle` / `ellipse` / `spline` / 其它 | `null`——不是直线，调用方自己决定怎么处理 |
 *
 * **闭合多段线**在 DXF 里两种表达：重复首顶点（本函数天然产生闭合段，因为
 * 相邻顶点 (末,首) 就是最后一段）或 `closed` 标志。P6.2 起契约会透出
 * `closed`（见 `DraftEntity.closed`）：本函数**不**替调用方补最后一段——
 * "闭合段算不算一段构件"是导入规则的判断（闭合轮廓要成面，不是补一根梁）。
 */
export interface FlatSegment {
  /** 起点（图纸单位）。 */
  readonly from: readonly [number, number]
  /** 终点（图纸单位）。 */
  readonly to: readonly [number, number]
}

/** 三维直线段（图纸单位，含真实 Z）。 */
export interface FlatSegment3 {
  readonly from: readonly [number, number, number]
  readonly to: readonly [number, number, number]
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
 * 扁平 `points3d` 的第 `index` 个三维点；长度不足或非有限数时返回 `undefined`。
 *
 * z 缺省按 0：二维图纸里 draft-io 不写 `points3d`，而"没有真实 Z"与"z=0"
 * 在导入语义上是同一件事（标高由规则的 `zOffset` 提供）。
 */
function point3dAt(
  points3d: readonly number[],
  index: number,
): readonly [number, number, number] | undefined {
  const x = points3d[index * 3]
  const y = points3d[index * 3 + 1]
  const z = points3d[index * 3 + 2]
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return undefined
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return undefined
  return [x, y, z]
}

/**
 * 直线类图元 → **三维**线段清单（含真实 Z）。
 *
 * @returns `null` 表示"这不是直线类图元"（调用方另行处理）；
 *          空数组表示"是直线类图元，但坐标不足，拆不出任何段"。
 */
export function entityLineSegments3d(entity: DraftEntity): readonly FlatSegment3[] | null {
  const points = entity.points
  const points3d = entity.points3d

  if (entity.kind === 'line') {
    const from2 = pointAt(points, 0)
    const to2 = pointAt(points, 2)
    if (from2 === undefined || to2 === undefined) return []
    // `points3d` 是扁平 6 分量（起点 xyz + 终点 xyz）；缺它时按 z = 0。
    const rawZ0 = points3d !== undefined && points3d.length >= 3 ? points3d[2] : 0
    const rawZ1 = points3d !== undefined && points3d.length >= 6 ? points3d[5] : 0
    const z0 = typeof rawZ0 === 'number' && Number.isFinite(rawZ0) ? rawZ0 : 0
    const z1 = typeof rawZ1 === 'number' && Number.isFinite(rawZ1) ? rawZ1 : 0
    return [
      {
        from: [from2[0], from2[1], z0] as const,
        to: [to2[0], to2[1], z1] as const,
      },
    ]
  }

  if (entity.kind === 'polyline' || entity.kind === 'polyline3d') {
    // 顶点来源随 kind 不同：`polyline3d` 只有 points3d（真三维），
    // `polyline` 两者都可能有（2D 版优先 points、z 取 points3d）。
    const vertices: (readonly [number, number, number])[] = []
    if (points3d !== undefined && points3d.length >= 6) {
      const count = Math.floor(points3d.length / 3)
      for (let index = 0; index < count; index += 1) {
        const point = point3dAt(points3d, index)
        if (point === undefined) break
        vertices.push(point)
      }
    } else {
      for (let index = 0; index + 1 < points.length; index += 2) {
        const point = pointAt(points, index)
        if (point === undefined) break
        vertices.push([point[0], point[1], 0])
      }
    }
    const segments: FlatSegment3[] = []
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

/**
 * 直线类图元 → **二维**线段清单（`entityLineSegments3d` 的 xy 投影）。
 *
 * 保留它是因为 `extractMembers`（P6.1 的图层提取）只关心平面几何，
 * 而两条路径必须对"多段线怎么拆段"给出同一答案——只有一份拆段实现，
 * 二维版只是投影，不是另一份逻辑。
 */
export function entityLineSegments(entity: DraftEntity): readonly FlatSegment[] | null {
  const segments = entityLineSegments3d(entity)
  if (segments === null) return null
  return segments.map((segment) => ({
    from: [segment.from[0], segment.from[1]] as const,
    to: [segment.to[0], segment.to[1]] as const,
  }))
}

/**
 * 闭合轮廓的顶点（图纸单位，含真实 Z）；不闭合 / 不是轮廓类图元时 `null`。
 *
 * 面导入（P6.2）的**唯一**轮廓来源：
 *
 * | kind | 顶点来源 | 闭合判据 |
 * |---|---|---|
 * | `polyline` | `points3d`（z） / `points`（xy） | `closed === true` 或首尾重合 |
 * | `polyline3d` | `points3d` | 同上 |
 * | 其它 | — | `null`（`face3d` / `hatch` 各有自己的几何字段） |
 *
 * 为什么闭合判据是"`closed` 或首尾重合"两条而不是只用 `closed`：P6.1 之前的
 * 真实图纸大量用"重复首顶点"表达闭合（DXF 里两种写法都常见），只认 `closed`
 * 会让一整批旧图纸的轮廓都导不进来，而用户完全看不出为什么。
 *
 * 末尾重复的首顶点**会去掉**：面契约（`DocumentMember.corners`）首尾不重复，
 * 留着它会让三角化看到一条零长度边。
 */
export function entityPolygonVertices(
  entity: DraftEntity,
): readonly (readonly [number, number, number])[] | null {
  if (entity.kind !== 'polyline' && entity.kind !== 'polyline3d') return null
  const points = entity.points
  const points3d = entity.points3d
  const vertices: (readonly [number, number, number])[] = []
  if (points3d !== undefined && points3d.length >= 6) {
    const count = Math.floor(points3d.length / 3)
    for (let index = 0; index < count; index += 1) {
      const point = point3dAt(points3d, index)
      if (point === undefined) break
      vertices.push(point)
    }
  } else {
    for (let index = 0; index + 1 < points.length; index += 2) {
      const point = pointAt(points, index)
      if (point === undefined) break
      vertices.push([point[0], point[1], 0])
    }
  }
  if (vertices.length === 0) return []
  const first = vertices[0]!
  const last = vertices[vertices.length - 1]!
  const repeatsFirst =
    first[0] === last[0] && first[1] === last[1] && first[2] === last[2]
  const closed = entity.closed === true || repeatsFirst
  if (!closed) return null
  // 只在"末点就是首点"时去掉末点：`closed: true` 且顶点不重复的轮廓是另一种
  // 合法写法（DXF 的 LWPOLYLINE 标志位就是这么表达的），末点不是重复点。
  if (!repeatsFirst) return vertices
  const deduped = vertices.slice(0, -1)
  // 连续重复首点（有些导出器会写两次）：只保留一份。
  while (deduped.length >= 2) {
    const head = deduped[0]!
    const tail = deduped[deduped.length - 1]!
    if (head[0] === tail[0] && head[1] === tail[1] && head[2] === tail[2]) deduped.pop()
    else break
  }
  return deduped
}
