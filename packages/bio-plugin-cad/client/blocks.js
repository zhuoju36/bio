/**
 * 块实例（INSERT）的显示几何（纯逻辑）。
 *
 * 块定义存在 `blocks[]` 里，插入是 `kind: 'insert'` 的图元。渲染/命中/框选
 * 需要看到"展开后的几何"，但**不能**把展开结果写回图元——那是把显示当数据
 * （保存时会重复、再打开会翻倍）。因此本模块按需展开：
 *
 *   p' = R(rotation) · S(scale) · p + insertPoint
 *
 * 块定义内部的图元坐标已经是**相对插入基点**的（创建块时平移过），所以这里
 * 不再减基点。
 *
 * 已知近似（如实写在契约里）：
 *  - 非等比缩放下，圆/弧半径取 |sx|、|sy| 的算术平均（DXF 的 ELLIPSE
 *    才支持真正的非等比圆，本插件的 2D 编辑器不引入新图元）；
 *  - 嵌套块按同一规则递归展开，深度上限 4（防止自引用/超深块把界面卡死）。
 */

/** 嵌套展开深度上限。 */
const MAX_DEPTH = 4

/** 查块定义；不存在返回 null（悬空引用不伪造几何）。 */
export function findBlock(blocks, name) {
  if (!Array.isArray(blocks) || typeof name !== 'string') return null
  return blocks.find((block) => block.name === name) ?? null
}

/** 非等比缩放下的等效半径。 */
function scaledRadius(radius, sx, sy) {
  return Math.abs(radius) * ((Math.abs(sx) + Math.abs(sy)) / 2)
}

/** 把一个局部点按插入变换映射到世界坐标。 */
function place(point, insert) {
  const [x, y] = point
  const scale = insert.scale ?? [1, 1, 1]
  const sx = Number.isFinite(scale[0]) ? scale[0] : 1
  const sy = Number.isFinite(scale[1]) ? scale[1] : 1
  const rotation = Number.isFinite(insert.rotation) ? insert.rotation : 0
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  const scaledX = x * sx
  const scaledY = y * sy
  const origin = insert.points ?? [0, 0]
  return [
    origin[0] + scaledX * cos - scaledY * sin,
    origin[1] + scaledX * sin + scaledY * cos,
  ]
}

/** 展开一个图元的显示几何；不认识的 kind 返回 `[]`。 */
function expandEntity(entity, insert, blocks, depth) {
  const p = entity.points ?? []
  switch (entity.kind) {
    case 'line': {
      if (p.length < 4) return []
      const a = place([p[0], p[1]], insert)
      const b = place([p[2], p[3]], insert)
      return [{ kind: 'line', layer: entity.layer, points: [a[0], a[1], b[0], b[1]] }]
    }
    case 'polyline': {
      if (p.length < 4) return []
      const points = []
      for (let index = 0; index + 1 < p.length; index += 2) {
        const mapped = place([p[index], p[index + 1]], insert)
        points.push(mapped[0], mapped[1])
      }
      return [{ kind: 'polyline', layer: entity.layer, points }]
    }
    case 'circle': {
      if (p.length < 3) return []
      const center = place([p[0], p[1]], insert)
      const scale = insert.scale ?? [1, 1, 1]
      return [
        {
          kind: 'circle',
          layer: entity.layer,
          points: [center[0], center[1], scaledRadius(p[2], scale[0], scale[1])],
        },
      ]
    }
    case 'arc': {
      if (p.length < 5) return []
      const center = place([p[0], p[1]], insert)
      const scale = insert.scale ?? [1, 1, 1]
      const rotation = Number.isFinite(insert.rotation) ? insert.rotation : 0
      return [
        {
          kind: 'arc',
          layer: entity.layer,
          points: [
            center[0],
            center[1],
            scaledRadius(p[2], scale[0], scale[1]),
            p[3] + rotation,
            p[4] + rotation,
          ],
        },
      ]
    }
    case 'point': {
      if (p.length < 2) return []
      const point = place([p[0], p[1]], insert)
      return [{ kind: 'point', layer: entity.layer, points: point }]
    }
    case 'text': {
      if (p.length < 2) return []
      const point = place([p[0], p[1]], insert)
      return [{ kind: 'text', layer: entity.layer, points: point, text: entity.text ?? '' }]
    }
    case 'insert': {
      // 嵌套块：把外层变换叠到内层插入上（旋转/比例先不做矩阵合成，
      // 只按"内层插入点也随外层变换"处理；超出 2D 编辑器的使用深度）。
      if (depth >= MAX_DEPTH) return []
      const nested = findBlock(blocks, entity.blockName)
      if (nested === null) return []
      const origin = place(entity.points ?? [0, 0], insert)
      const composed = {
        kind: 'insert',
        layer: entity.layer,
        blockName: entity.blockName,
        points: origin,
        scale: entity.scale ?? [1, 1, 1],
        rotation: entity.rotation ?? 0,
      }
      return expandInsert(composed, blocks, depth + 1)
    }
    default:
      return []
  }
}

/**
 * 展开一个 INSERT 图元的显示几何（块不存在时返回 `[]`，不伪造）。
 *
 * @returns `{kind:'line'|'polyline'|'circle'|'arc'|'point'|'text', layer, points, text?}[]`
 */
export function expandInsert(insert, blocks, depth = 0) {
  if (insert?.kind !== 'insert') return []
  const block = findBlock(blocks, insert.blockName)
  if (block === null) return []
  const pieces = []
  for (const entity of block.entities ?? []) {
    pieces.push(...expandEntity(entity, insert, blocks, depth))
  }
  return pieces
}

/**
 * 把块定义里的图元整体平移，使其相对插入基点（创建块时用）。
 *
 * @param {object[]} entities 选中图元（带 id 的编辑器图元也行，多余字段会被保留）
 * @param {[number, number]} base 插入基点
 */
export function entitiesRelativeTo(entities, base) {
  return entities.map((entity) => {
    const p = entity.points ?? []
    // 圆/弧的前两个分量是圆心，其余是半径/角度——不能当成坐标对平移。
    if (entity.kind === 'circle' || entity.kind === 'arc') {
      return { ...entity, points: [p[0] - base[0], p[1] - base[1], ...p.slice(2)] }
    }
    const points = p.map((value, index) => value - (index % 2 === 0 ? base[0] : base[1]))
    return { ...entity, points }
  })
}
