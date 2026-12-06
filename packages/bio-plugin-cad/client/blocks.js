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

/**
 * 把一个局部点按插入变换映射到世界坐标。
 *
 * 导出是为了让块属性的显示几何与块内几何共用同一份变换：属性文本的位置
 * 必须随插入的平移/旋转/比例走，否则旋转 90° 的插入会看到文字留在原方向。
 */
export function insertLocalPoint(insert, x, y) {
  const scale = insert.scale ?? [1, 1, 1]
  const sx = Number.isFinite(scale[0]) ? scale[0] : 1
  const sy = Number.isFinite(scale[1]) ? scale[1] : 1
  const rotation = Number.isFinite(insert.rotation) ? insert.rotation : 0
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  const scaledX = x * sx
  const scaledY = y * sy
  const origin = Array.isArray(insert.points) ? insert.points : [0, 0]
  return [
    (origin[0] ?? 0) + scaledX * cos - scaledY * sin,
    (origin[1] ?? 0) + scaledX * sin + scaledY * cos,
  ]
}

/** 内联的局部点映射（与 `insertLocalPoint` 同一份数学）。 */
function place(point, insert) {
  return insertLocalPoint(insert, point[0], point[1])
}

/**
 * 块属性（ATTRIB）的只读显示几何。
 *
 * 为什么位置是合成的：扁平的 DXF/DWG 读写契约里，`insert.attributes` 只带
 * `tag` / `value`（见 `bio-draft` 的 `DraftAttribute`），后端没有保留 ATTRIB
 * 自己的插入点。因此这里按**插入变换**给第 i 条属性一个稳定的局部位置
 * `(0, -(i+1) · 10)`，再走 `insertLocalPoint`——旋转/缩放/平移都跟着插入走。
 * 它是显示近似，不写回文档，也不参与炸开（`expandInsert` 默认不含属性）。
 *
 * @returns {{kind:'text', layer:string, points:number[], text:string,
 *   rotation:number, attribute:true, tag:string}[]}
 */
export function attributePieces(insert) {
  if (insert === null || typeof insert !== 'object') return []
  const attributes = Array.isArray(insert.attributes) ? insert.attributes : []
  const pieces = []
  let row = 0
  for (const attribute of attributes) {
    if (attribute === null || typeof attribute !== 'object') continue
    const tag = typeof attribute.tag === 'string' ? attribute.tag : ''
    const value = typeof attribute.value === 'string' ? attribute.value : ''
    if (tag === '' && value === '') continue
    const [x, y] = insertLocalPoint(insert, 0, -10 * (row + 1))
    pieces.push({
      kind: 'text',
      layer: typeof insert.layer === 'string' ? insert.layer : '0',
      points: [x, y],
      text: tag === '' ? value : `${tag}=${value}`,
      rotation: Number.isFinite(insert.rotation) ? insert.rotation : 0,
      // 属性行按 10 个图纸单位一行排；不给字高会落到 300 的缺省值，
      // 既遮住块图形，也把拾取/包围盒撑到不可思议的大。显示近似值即可。
      textHeight: 10,
      attribute: true,
      tag,
    })
    row += 1
  }
  return pieces
}

/** 展开一个图元的显示几何；不认识的 kind 返回 `[]`。 */
function expandEntity(entity, insert, blocks, depth, options) {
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
      const piece = {
        kind: 'text',
        layer: entity.layer,
        points: point,
        text: entity.text ?? '',
        // 块内文字的对齐 / 字高 / 样式要带出去：只留 text 会让块里的居中
        // 文字全部按左基线画，字号也回落到 300 的缺省值。
        ...(Number.isFinite(entity.rotation) ? { rotation: entity.rotation } : {}),
        ...(typeof entity.style === 'string' ? { style: entity.style } : {}),
        ...(Number.isFinite(entity.textHeight) && entity.textHeight > 0
          ? { textHeight: entity.textHeight * Math.abs(insert.scale?.[1] ?? 1) }
          : {}),
        ...(Number.isFinite(entity.widthFactor) ? { widthFactor: entity.widthFactor } : {}),
        ...(Number.isFinite(entity.oblique) ? { oblique: entity.oblique } : {}),
        ...(Number.isInteger(entity.halign) ? { halign: entity.halign } : {}),
        ...(Number.isInteger(entity.valign) ? { valign: entity.valign } : {}),
      }
      if (Number.isFinite(insert.rotation) && insert.rotation !== 0) {
        piece.rotation = (piece.rotation ?? 0) + insert.rotation
      }
      if (Array.isArray(entity.alignmentPoint) && entity.alignmentPoint.length >= 2) {
        const alignment = place([entity.alignmentPoint[0], entity.alignmentPoint[1]], insert)
        piece.alignmentPoint = [
          alignment[0],
          alignment[1],
          Number.isFinite(entity.alignmentPoint[2]) ? entity.alignmentPoint[2] : 0,
        ]
      }
      return [piece]
    }
    case 'mtext': {
      if (p.length < 2) return []
      const point = place([p[0], p[1]], insert)
      return [
        {
          kind: 'mtext',
          layer: entity.layer,
          points: point,
          text: entity.text ?? '',
          ...(Number.isFinite(entity.rotation) ? { rotation: entity.rotation } : {}),
          ...(typeof entity.style === 'string' ? { style: entity.style } : {}),
          ...(Number.isFinite(entity.textHeight) && entity.textHeight > 0
            ? { textHeight: entity.textHeight * Math.abs(insert.scale?.[1] ?? 1) }
            : {}),
          ...(Number.isFinite(entity.width) && entity.width > 0
            ? { width: entity.width * Math.abs(insert.scale?.[0] ?? 1) }
            : {}),
          ...(Number.isInteger(entity.attachment) ? { attachment: entity.attachment } : {}),
          ...(Number.isFinite(entity.lineSpacing) ? { lineSpacing: entity.lineSpacing } : {}),
          ...(Number.isFinite(entity.widthFactor) ? { widthFactor: entity.widthFactor } : {}),
          ...(Number.isFinite(entity.oblique) ? { oblique: entity.oblique } : {}),
          ...(Number.isInteger(entity.direction) ? { direction: entity.direction } : {}),
          ...(Number.isFinite(insert.rotation) && insert.rotation !== 0
            ? { rotation: (entity.rotation ?? 0) + insert.rotation }
            : {}),
        },
      ]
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
        ...(Array.isArray(entity.attributes) ? { attributes: entity.attributes } : {}),
      }
      return expandInsert(composed, blocks, depth + 1, options)
    }
    default:
      return []
  }
}

/**
 * 展开一个 INSERT 图元的显示几何（块不存在时返回 `[]`，不伪造）。
 *
 * `options.includeAttributes = true` 时把该插入的 ATTRIB 显示文本追加到末尾
 * （只用于画布显示；炸开/保存仍走默认的纯几何口径）。
 *
 * @returns `{kind:'line'|'polyline'|'circle'|'arc'|'point'|'text', layer, points, text?}[]`
 */
export function expandInsert(insert, blocks, depth = 0, options = {}) {
  if (insert?.kind !== 'insert') return []
  const block = findBlock(blocks, insert.blockName)
  if (block === null) return []
  const pieces = []
  for (const entity of block.entities ?? []) {
    pieces.push(...expandEntity(entity, insert, blocks, depth, options))
  }
  if (options.includeAttributes === true) pieces.push(...attributePieces(insert))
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
