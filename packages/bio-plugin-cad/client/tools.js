/**
 * 绘制工具的状态机。
 *
 * 全是纯逻辑（不碰 DOM），因此每个工具的点序、预览、结束条件都能单元测试。
 * 视口只负责"把点击喂进来、把结果画出去"。
 *
 * 工具与 AutoCAD 的点序一致：
 *
 * | 工具 | 点序 |
 * |---|---|
 * | 点 | 1 点 |
 * | 线段 | 起点 → 终点 |
 * | 圆 | 圆心 → 半径点 |
 * | 圆弧 | 起点 → 弧上一点 → 终点（三点弧） |
 * | 矩形 | 对角两点 |
 * | 多段线 | 连续点，回车/双击结束 |
 * | 打断 | 第一断点 → 第二断点（两点在同一图元上 = 删掉中间那段） |
 *
 * 打断是**命令型工具**：它不产出图元，而是把收集到的点交给编辑器的
 * `breakAt` / `breakBetween`。因此它在 `click` 的结果里返回 `points`
 * 而不是 `entities`——视口据此分流。
 */
import {
  ANNOTATION_STEPS,
  buildAngularDimension,
  buildLeader,
  buildLinearDimension,
  buildText,
} from './annotate.js'
import { arcFromThreePoints, distance, rectangleCorners } from './geometry.js'
import { t } from './i18n.js'

/** 工具定义。 */
export const TOOLS = {
  select: { id: 'select', get label() { return t("cad.commands.select") }, get hint() { return t("cad.tools.click-to-select-an-entity") } },
  point: { id: 'point', get label() { return t("cad.commands.point") }, get hint() { return t("cad.commands.specify-point") }, get steps() { return [t("cad.commands.specify-point")] } },
  line: { id: 'line', get label() { return t("cad.commands.line") }, get hint() { return t("cad.commands.specify-start-and-end-points") }, get steps() { return [t("cad.tools.specify-start-point"), t("cad.tools.specify-next-point")] } },
  circle: {
    id: 'circle',
    get label() { return t("cad.commands.circle") },
    get hint() { return t("cad.tools.specify-circle-center-and-radius-supports-d-diam") },
    get steps() { return [t("cad.tools.specify-center"), t("cad.tools.specify-the-radius-or-diameter-d-of-the-circle")] },
  },
  arc: {
    id: 'arc',
    get label() { return t("cad.commands.arc") },
    get hint() { return t("cad.commands.starting-point-point-on-arc-end-point") },
    get steps() { return [t("cad.tools.specify-start-point"), t("cad.tools.specify-a-point-on-the-arc-give-up-u"), t("cad.tools.specify-end-point-give-up-u")] },
  },
  rectangle: {
    id: 'rectangle',
    get label() { return t("cad.commands.rectangle") },
    get hint() { return t("cad.tools.specify-two-diagonal-points-supports-d-size") },
    get steps() { return [t("cad.tools.specify-first-corner"), t("cad.tools.specify-diagonal-point-or-dimension-d")] },
  },
  polyline: {
    id: 'polyline',
    get label() { return t("cad.commands.polyline") },
    get hint() { return t("cad.tools.click-continuously-c-close-u-give-up-press-enter") },
    get steps() { return [t("cad.tools.specify-start-point"), t("cad.tools.specify-next-point-or-close-c-give-up-u")] },
  },
  blockInsert: {
    id: 'blockInsert',
    get label() { return t("cad.commands.insert-block") },
    get hint() { return t("cad.commands.specify-block-insertion-point") },
    get steps() { return [t("cad.commands.specify-block-insertion-point")] },
    /** 命令型工具：点交给「插入块」命令，由它落真实 INSERT */
    command: true,
  },
  break: {
    id: 'break',
    get label() { return t("cad.commands.break") },
    get hint() { return t("cad.tools.first-breakpoint-second-breakpoint-same-point-on") },
    get steps() { return [t("cad.tools.specify-first-break-point"), t("cad.tools.specify-second-break-point")] },
    /** 命令型工具：不产出图元，点交给编辑器处理 */
    command: true,
  },
  trim: {
    id: 'trim',
    get label() { return t("cad.commands.trim") },
    get hint() { return t("cad.tools.click-on-the-section-you-want-to-delete-border-s") },
    get steps() { return [t("cad.commands.click-on-the-paragraph-you-want-to-delete")] },
    /** 指针型工具：点一次执行一次，不收集点序列，也不产出图元 */
    pointer: true,
  },
  extend: {
    id: 'extend',
    get label() { return t("cad.commands.extend") },
    get hint() { return t("cad.tools.point-close-to-the-end-you-want-to-extend-border") },
    get steps() { return [t("cad.tools.click-on-the-end-you-want-to-extend")] },
    pointer: true,
  },
  fillet: {
    id: 'fillet',
    get label() { return t("cad.commands.fillet") },
    get hint() { return t("cad.tools.click-two-lines-in-sequence-radius-comes-from-se") },
    get steps() { return [t("cad.tools.click-the-first-line"), t("cad.tools.click-the-second-line")] },
    pointer: true,
  },
  chamfer: {
    id: 'chamfer',
    get label() { return t("cad.commands.chamfer") },
    get hint() { return t("cad.commands.click-two-lines-in-turn-the-distance-comes-from") },
    get steps() { return [t("cad.tools.click-the-first-line"), t("cad.tools.click-the-second-line")] },
    pointer: true,
  },
  arrayPolar: {
    id: 'arrayPolar',
    get label() { return t("cad.commands.polar-array") },
    get hint() { return t("cad.commands.point-the-center-of-the-circle-the-number-and-op") },
    command: true,
  },
  array: {
    id: 'array',
    get label() { return t("cad.commands.array") },
    get hint() { return t("cad.commands.select-object-select-rectangle-ring-enter-parame") },
    command: true,
  },
  erase: {
    id: 'erase',
    get label() { return t("cad.commands.delete") },
    get hint() { return t("cad.commands.select-objects-to-delete-enter-to-confirm-esc-to") },
    command: true,
  },
  explode: {
    id: 'explode',
    get label() { return t("cad.commands.explode") },
    get hint() { return t("cad.commands.select-the-polyline-block-to-insert-and-explode") },
    command: true,
  },
  move: {
    id: 'move',
    get label() { return t("cad.commands.move") },
    get hint() { return t("cad.tools.point-base-point-point-target-point-select-the-o") },
    get steps() { return [t("cad.tools.specify-base-point"), t("cad.tools.specify-target-point")] },
    command: true,
  },
  copy: {
    id: 'copy',
    get label() { return t("cad.commands.copy") },
    get hint() { return t("cad.tools.point-base-point-point-target-point-select-the-o") },
    get steps() { return [t("cad.tools.specify-base-point"), t("cad.tools.specify-target-point")] },
    command: true,
  },
  mirror: {
    id: 'mirror',
    get label() { return t("cad.commands.mirror") },
    get hint() { return t("cad.tools.point-two-points-of-the-mirror-axis-select-the-o") },
    get steps() { return [t("cad.tools.specify-first-point-of-mirror-axis"), t("cad.tools.specify-second-point-of-mirror-axis")] },
    command: true,
  },
  rotate: {
    id: 'rotate',
    get label() { return t("cad.commands.rotate") },
    get hint() { return t("cad.tools.point-base-point-point-direction-angle-direction") },
    get steps() { return [t("cad.tools.specify-base-point"), t("cad.tools.specify-direction-point")] },
    command: true,
  },
  scale: {
    id: 'scale',
    get label() { return t("cad.commands.scale") },
    get hint() { return t("cad.commands.point-base-point-scale-comes-from-settings") },
    get steps() { return [t("cad.tools.specify-base-point")] },
    command: true,
  },
  divide: {
    id: 'divide',
    get label() { return t("cad.commands.divide") },
    get hint() { return t("cad.tools.click-the-entity-and-place-equal-points-accordin") },
    get steps() { return [t("cad.tools.click-the-entity-to-divide")] },
    pointer: true,
  },
  measure: {
    id: 'measure',
    get label() { return t("cad.commands.measure") },
    get hint() { return t("cad.tools.point-entities-and-place-equal-points-according") },
    get steps() { return [t("cad.tools.click-the-entity-to-divide")] },
    pointer: true,
  },
  offset: {
    id: 'offset',
    get label() { return t("cad.commands.offset") },
    get hint() { return t("cad.tools.specify-the-offset-distance-or-by-t-then-select") },
    get steps() { return [t("cad.tools.specify-offset-distance-or-by-t"), t("cad.tools.select-objects-to-offset"), t("cad.tools.specify-the-offset-side-point")] },
    pointer: true,
  },

  // ── 注释（P314）：标注 / 文字 / 引线 ───────────────────────
  text: {
    id: 'text',
    get label() { return t("cad.commands.single-line-text") },
    get hint() { return t("cad.tools.point-the-insertion-point-enter-the-character-he") },
    annotation: true,
    /** 点在位后要等文字输入，不立即产出图元。 */
    awaitsText: true,
    steps: ANNOTATION_STEPS.text,
  },
  dimLinear: {
    id: 'dimLinear',
    get label() { return t("cad.commands.linear-dimension") },
    get hint() { return t("cad.tools.origin-of-two-extension-lines-dimension-line-pos") },
    annotation: true,
    steps: ANNOTATION_STEPS.dimLinear,
  },
  dimAligned: {
    id: 'dimAligned',
    get label() { return t("cad.commands.aligned-dimension") },
    get hint() { return t("cad.tools.origin-of-two-extension-lines-dimension-line-pos-2") },
    annotation: true,
    steps: ANNOTATION_STEPS.dimAligned,
  },
  dimRadius: {
    id: 'dimRadius',
    get label() { return t("cad.commands.radius-dimension") },
    get hint() { return t("cad.commands.click-a-circle-or-arc") },
    pointer: true,
    steps: ANNOTATION_STEPS.dimRadius,
  },
  dimDiameter: {
    id: 'dimDiameter',
    get label() { return t("cad.commands.diameter-dimension") },
    get hint() { return t("cad.commands.click-a-circle-or-arc") },
    pointer: true,
    steps: ANNOTATION_STEPS.dimDiameter,
  },
  dimAngular: {
    id: 'dimAngular',
    get label() { return t("cad.commands.angular-dimension") },
    get hint() { return t("cad.tools.vertex-direction-point-of-the-first-edge-directi") },
    annotation: true,
    steps: ANNOTATION_STEPS.dimAngular,
  },
  leader: {
    id: 'leader',
    get label() { return t("cad.commands.leader-2") },
    get hint() { return t("cad.tools.starting-point-turning-point-text-position-chara") },
    annotation: true,
    awaitsText: true,
    steps: ANNOTATION_STEPS.leader,
  },
}

/** @returns 该工具需要几个点；多段线返回 Infinity。 */
export function requiredPoints(toolId) {
  switch (toolId) {
    case 'point':
    case 'blockInsert':
      return 1
    case 'line':
    case 'circle':
    case 'rectangle':
    case 'break':
    case 'move':
    case 'copy':
    case 'mirror':
    case 'rotate':
      return 2
    case 'scale':
    case 'arrayPolar':
      return 1
    case 'arc':
      return 3
    case 'text':
      return 1
    case 'dimLinear':
    case 'dimAligned':
    case 'dimAngular':
      return 3
    case 'leader':
      return 3
    case 'polyline':
      return Infinity
    default:
      return 0
  }
}

/** 由已收集的点构造图元。 */
function buildEntities(toolId, points, options = {}) {
  if (toolId === 'point') {
    return [{ kind: 'point', points: [points[0][0], points[0][1]] }]
  }
  if (toolId === 'line') {
    const [[x1, y1], [x2, y2]] = points
    return [{ kind: 'line', points: [x1, y1, x2, y2] }]
  }
  if (toolId === 'circle') {
    const [[cx, cy], [px, py]] = points
    const r = distance(cx, cy, px, py)
    return r < 1e-9 ? [] : [{ kind: 'circle', points: [cx, cy, r] }]
  }
  if (toolId === 'arc') {
    // 点序：起点 → 弧上一点 → 终点
    const [[sx, sy], [tx, ty], [ex, ey]] = points
    const arc = arcFromThreePoints(sx, sy, ex, ey, tx, ty)
    if (arc === null) return []
    return [{ kind: 'arc', points: [arc.cx, arc.cy, arc.r, arc.startAngle, arc.endAngle] }]
  }
  if (toolId === 'rectangle') {
    const [[x1, y1], [x2, y2]] = points
    if (Math.abs(x2 - x1) < 1e-9 || Math.abs(y2 - y1) < 1e-9) return []
    const corners = rectangleCorners(x1, y1, x2, y2)
    // 矩形落成四条线段：与"炸开"的语义一致，也不引入新的图元类型
    return corners.map((corner, index) => {
      const next = corners[(index + 1) % 4]
      return { kind: 'line', points: [corner[0], corner[1], next[0], next[1]] }
    })
  }
  if (toolId === 'dimLinear') {
    if (points.length < 3) return []
    const [[x1, y1], [x2, y2], [lx, ly]] = points
    return buildLinearDimension({
      p1: [x1, y1],
      p2: [x2, y2],
      linePoint: [lx, ly],
      aligned: false,
      style: options.dimStyle,
    })
  }
  if (toolId === 'dimAligned') {
    if (points.length < 3) return []
    const [[x1, y1], [x2, y2], [lx, ly]] = points
    return buildLinearDimension({
      p1: [x1, y1],
      p2: [x2, y2],
      linePoint: [lx, ly],
      aligned: true,
      style: options.dimStyle,
    })
  }
  if (toolId === 'dimAngular') {
    if (points.length < 3) return []
    const [[vx, vy], [ax, ay], [bx, by]] = points
    return buildAngularDimension({
      vertex: [vx, vy],
      legA: [ax, ay],
      legB: [bx, by],
      textStyle: options.textStyle,
      textHeight: options.textHeight,
    })
  }
  if (toolId === 'polyline') {
    if (points.length < 2) return []
    return [{ kind: 'polyline', points: points.flat() }]
  }
  return []
}

/**
 * 创建一个绘制会话。
 *
 * @param toolId 工具 id
 * @param layer 新图元所属图层
 */
export function createToolSession(toolId, layer, options = {}) {
  /** 已收集的点。 */
  let points = []
  /** 圆工具当前输入模式：`'radius'` 或 `'diameter'`。 */
  let circleMode = 'radius'
  /** 矩形工具当前输入模式：`'corner'` 或 `'dimensions'`。 */
  let rectMode = 'corner'
  /** 矩形 `[D]` 尺寸模式下分两步输入时的暂存长度。 */
  let rectLength = null
  /** 标注工具「点选单条线段」模式（初始无点时 Enter 切换）。 */
  let segmentPick = false
  /** 新建标注/文字要落的样式（当前样式；视口在 setTool 时给定）。 */
  const styles = {
    dimStyle: typeof options.dimStyle === 'string' ? options.dimStyle : undefined,
    textStyle: typeof options.textStyle === 'string' ? options.textStyle : undefined,
    textHeight: Number.isFinite(options.textHeight) ? options.textHeight : undefined,
  }

  function resetModes() {
    circleMode = 'radius'
    rectMode = 'corner'
    rectLength = null
    segmentPick = false
  }

  return {
    toolId,
    layer,

    get pending() {
      return points.map((point) => [...point])
    },

    /** 是否已开始（有了第一个点）。 */
    get started() {
      return points.length > 0
    },

    /** 子选项/模式状态（circle: radius/diameter；rectangle: corner/dimensions）。 */
    get mode() {
      if (toolId === 'circle') return circleMode
      if (toolId === 'rectangle') return rectMode
      return null
    },

    /** 是否处于「点选单条线段」模式（仅 dimLinear / dimAligned 初始无点时）。 */
    get segmentPick() {
      return segmentPick
    },

    get rectLength() {
      return rectLength
    },

    /**
     * 进入「点选单条线段」模式（初始提示处按 Enter）。
     * 只有尚未落点时可用；返回是否切换成功。
     */
    beginSegmentPick() {
      if (toolId !== 'dimLinear' && toolId !== 'dimAligned') return false
      if (points.length !== 0 || segmentPick) return false
      segmentPick = true
      return true
    },

    /** 切回「手动指定两点」模式。 */
    endSegmentPick() {
      const wasPicking = segmentPick
      segmentPick = false
      return wasPicking
    },

    /** Enter 切换：线段点选 ↔ 手动指定两点；返回切换后的状态，不适用时 null。 */
    toggleSegmentPick() {
      if (toolId !== 'dimLinear' && toolId !== 'dimAligned') return null
      if (points.length !== 0) return null
      segmentPick = !segmentPick
      return segmentPick
    },

    /**
     * 点选一条线段：把它的两个端点直接作为尺寸界线原点 p1/p2，
     * 之后继续走既有的「指定尺寸线位置」一步。
     */
    pickSegment(segmentPoints) {
      if (!segmentPick || points.length !== 0) return { handled: false }
      if (!Array.isArray(segmentPoints) || segmentPoints.length !== 2) return { handled: false }
      const [[x1, y1], [x2, y2]] = segmentPoints
      if (![x1, y1, x2, y2].every(Number.isFinite)) return { handled: false }
      if (Math.hypot(x2 - x1, y2 - y1) < 1e-9) {
        return { handled: false, message: t("cad.tools.the-line-is-not-long-enough-to-serve-as-an-exten") }
      }
      points = [
        [x1, y1],
        [x2, y2],
      ]
      segmentPick = false
      return { handled: true }
    },

    /** 当前步骤允许的 AutoCAD 子选项标准键。 */
    toolOptions() {
      if (toolId === 'polyline') {
        if (points.length >= 2) return ['c', 'u']
        if (points.length === 1) return ['u']
        return []
      }
      if (toolId === 'circle' && points.length === 1) {
        return circleMode === 'diameter' ? ['r'] : ['d']
      }
      if (toolId === 'rectangle' && points.length === 1 && rectMode === 'corner') {
        return ['d']
      }
      if (['arc', 'dimLinear', 'dimAligned', 'dimAngular', 'leader'].includes(toolId) && points.length >= 1) {
        return ['u']
      }
      return []
    },

    /** 切换/执行子选项（C 闭合、U 放弃上一点、D 直径/尺寸、R 半径）。 */
    setOption(option) {
      if (option === 'u') {
        const undone = this.undoVertex()
        return {
          handled: undone.undone,
          message: undone.undone ? t("cad.tools.undid-the-previous-point") : t("cad.tools.no-point-to-undo"),
        }
      }
      if (option === 'c' && toolId === 'polyline') {
        const result = this.close()
        return { handled: true, result, message: result.reason }
      }
      if (toolId === 'circle' && points.length === 1) {
        if (option === 'd') {
          circleMode = 'diameter'
          return { handled: true, message: t("cad.tools.switched-to-diameter-input") }
        }
        if (option === 'r') {
          circleMode = 'radius'
          return { handled: true, message: t("cad.tools.switched-to-radius-input") }
        }
      }
      if (toolId === 'rectangle' && points.length === 1 && option === 'd') {
        rectMode = 'dimensions'
        rectLength = null
        return { handled: true, message: t("cad.tools.rectangle-size-mode-enter-length-width-or-enter") }
      }
      return { handled: false }
    },

    /** 放弃最后一个待定点（[U]）。 */
    undoVertex() {
      if (points.length === 0) return { undone: false }
      points.pop()
      rectMode = 'corner'
      rectLength = null
      if (points.length === 0) circleMode = 'radius'
      return { undone: true }
    },

    /** 闭合多段线（[C]）：至少需要 2 个点。 */
    close() {
      if (toolId !== 'polyline') return { done: false, entities: [], reason: t("cad.tools.the-current-tool-does-not-support-closing") }
      if (points.length < 2) {
        return { done: false, entities: [], reason: t("cad.tools.at-least-2-points-are-required-to-close-a-polyli") }
      }
      const first = points[0]
      const last = points[points.length - 1]
      if (Math.hypot(last[0] - first[0], last[1] - first[1]) > 1e-9) {
        points.push([first[0], first[1]])
      }
      const entities = buildEntities(toolId, points, styles)
      points = []
      resetModes()
      return {
        done: true,
        entities: entities.map((entity) => ({ ...entity, layer })),
      }
    },

    /** 矩形尺寸模式下一次输入 `长,宽` 成图。 */
    commitPair(width, height) {
      if (toolId !== 'rectangle' || rectMode !== 'dimensions' || points.length !== 1) {
        return null
      }
      if (!Number.isFinite(width) || !Number.isFinite(height) || Math.abs(width) < 1e-9 || Math.abs(height) < 1e-9) {
        return { done: false, entities: [], discardedReason: t("cad.tools.the-length-and-width-of-the-rectangle-size-must") }
      }
      const [x1, y1] = points[0]
      const entities = buildEntities('rectangle', [[x1, y1], [x1 + width, y1 + height]], styles)
      points = []
      resetModes()
      return {
        done: true,
        entities: entities.map((entity) => ({ ...entity, layer })),
      }
    },

    /** 数值标量完成圆半径/直径或矩形尺寸（长/宽）。 */
    commitScalar(value, scalarOptions = {}) {
      if (!Number.isFinite(value) || value <= 0) {
        return { done: false, entities: [], discardedReason: t("cad.tools.please-enter-a-value-greater-than-0") }
      }
      if (toolId === 'circle' && points.length === 1) {
        const [cx, cy] = points[0]
        const radius = circleMode === 'diameter' ? value / 2 : value
        points = []
        resetModes()
        return {
          done: true,
          entities: [{ kind: 'circle', layer, points: [cx, cy, radius] }],
        }
      }
      if (toolId === 'rectangle' && rectMode === 'dimensions' && points.length === 1) {
        if (rectLength === null) {
          rectLength = value
          return { done: false, entities: [] }
        }
        const [x1, y1] = points[0]
        const cursor = scalarOptions.cursor
        const sx = Array.isArray(cursor) && cursor.length >= 2 && cursor[0] < x1 ? -1 : 1
        const sy = Array.isArray(cursor) && cursor.length >= 2 && cursor[1] < y1 ? -1 : 1
        const len = rectLength
        points = []
        resetModes()
        const entities = buildEntities('rectangle', [[x1, y1], [x1 + sx * len, y1 + sy * value]], styles)
        return {
          done: true,
          entities: entities.map((entity) => ({ ...entity, layer })),
        }
      }
      return null
    },

    /**
     * 喂一个点（已做过捕捉解析）。
     *
     * @returns `{ done, entities, discardedReason? }`
     */
    click(x, y) {
      // 线段点选模式下不会用点坐标推进（视口会把命中的线段交给 pickSegment）。
      if (segmentPick) return { done: false, entities: [] }
      if (toolId === 'circle' && points.length === 1 && circleMode === 'diameter') {
        const [cx, cy] = points[0]
        const r = distance(cx, cy, x, y) / 2
        points = []
        resetModes()
        if (r < 1e-9) {
          return { done: true, entities: [], discardedReason: t("cad.tools.these-points-do-not-form-a-valid-graph") }
        }
        return { done: true, entities: [{ kind: 'circle', layer, points: [cx, cy, r] }] }
      }
      if (toolId === 'rectangle' && rectMode === 'dimensions' && points.length === 1) {
        // 回退点击对角点时按常规矩形对角落图
        rectMode = 'corner'
        rectLength = null
      }

      points.push([x, y])

      if (toolId === 'polyline') {
        return { done: false, entities: [] }
      }

      // 文字/引线：点完最后的定位点后停在"等文字"状态，由视口在命令栏收到
      // 文字后再落图元；这里不伪造一个空文字图元。
      if (TOOLS[toolId]?.awaitsText) {
        const need = requiredPoints(toolId) || 1
        if (points.length < need) return { done: false, entities: [] }
        const collected = points
        points = []
        resetModes()
        return {
          done: true,
          entities: [],
          awaitingText: true,
          anchor: collected,
        }
      }

      // 命令型工具：不构造图元，把点原样交回，由调用方执行编辑命令
      if (TOOLS[toolId]?.command) {
        const need = requiredPoints(toolId) || 1
        if (points.length < need) return { done: false, entities: [] }
        const collected = points
        points = []
        resetModes()
        return { done: true, entities: [], points: collected }
      }

      const need = requiredPoints(toolId)
      if (points.length < need) return { done: false, entities: [] }

      const entities = buildEntities(toolId, points, styles)
      const discarded = entities.length === 0
      points = []
      resetModes()
      return {
        done: true,
        entities: entities.map((entity) => ({ ...entity, layer })),
        ...(discarded ? { discardedReason: t("cad.tools.these-points-do-not-form-a-valid-graph") } : {}),
      }
    },

    /** 结束当前绘制（多段线用）。 */
    finish() {
      if (toolId === 'break') {
        // 只点了一个断点就回车：单点打断，不删材料
        const collected = points
        points = []
        resetModes()
        if (collected.length === 0) return { done: true, entities: [] }
        return { done: true, entities: [], points: [collected[0]] }
      }
      if (TOOLS[toolId]?.command) {
        points = []
        resetModes()
        return { done: true, entities: [] }
      }
      if (toolId !== 'polyline') {
        resetModes()
        return { done: true, entities: [] }
      }
      const entities = buildEntities(toolId, points, styles)
      const count = points.length
      points = []
      resetModes()
      return {
        done: true,
        entities: entities.map((entity) => ({ ...entity, layer })),
        ...(count < 2 ? { discardedReason: t("cad.tools.a-polyline-must-have-at-least-two-points") } : {}),
      }
    },

    /** 取消当前绘制，回到"未开始"。 */
    cancel() {
      points = []
      resetModes()
    },

    /**
     * 预览：把"已有点 + 光标位置"渲染成临时图形。
     *
     * @returns `{ kind, points }[]`，与图元同构，便于复用绘制代码
     */
    preview(cursorX, cursorY) {
      if (points.length === 0) return []
      const withCursor = [...points, [cursorX, cursorY]]

      // 注释预览：点够时直接画"落下来的样子"（虚线），少点时先画橡皮筋。
      if (toolId === 'text') {
        return [{ kind: 'polyline', points: withCursor.flat() }]
      }
      if (toolId === 'dimLinear' || toolId === 'dimAligned') {
        if (withCursor.length < 3) return [{ kind: 'polyline', points: withCursor.flat() }]
        const [[x1, y1], [x2, y2], [lx, ly]] = withCursor
        // 预览也带当前样式：落下来的样子与预览一致（字高/箭头/精度）。
        return buildLinearDimension({
          p1: [x1, y1],
          p2: [x2, y2],
          linePoint: [lx, ly],
          aligned: toolId === 'dimAligned',
          style: styles.dimStyle,
        })
      }
      if (toolId === 'dimAngular') {
        if (withCursor.length < 3) return [{ kind: 'polyline', points: withCursor.flat() }]
        const [[vx, vy], [ax, ay], [bx, by]] = withCursor
        return buildAngularDimension({
      vertex: [vx, vy],
      legA: [ax, ay],
      legB: [bx, by],
      textStyle: options.textStyle,
      textHeight: options.textHeight,
    })
      }
      if (toolId === 'leader') {
        if (withCursor.length < 3) return [{ kind: 'polyline', points: withCursor.flat() }]
        return buildLeader({
          points: withCursor.slice(0, 3),
          label: '',
          textStyle: styles.textStyle,
          textHeight: styles.textHeight,
        })
      }
      if (TOOLS[toolId]?.command || toolId === 'polyline' || toolId === 'line') {
        return [{ kind: 'polyline', points: withCursor.flat() }]
      }
      if (toolId === 'point') {
        return [{ kind: 'polyline', points: withCursor.flat() }]
      }
      if (toolId === 'circle') {
        const [[cx, cy], [px, py]] = withCursor
        const r = distance(cx, cy, px, py) / (circleMode === 'diameter' ? 2 : 1)
        return r < 1e-9 ? [] : [{ kind: 'circle', points: [cx, cy, r] }]
      }
      if (toolId === 'rectangle') {
        const [[x1, y1], [x2, y2]] = withCursor
        const corners = rectangleCorners(x1, y1, x2, y2)
        const preview = []
        for (let index = 0; index < 4; index++) {
          const from = corners[index]
          const to = corners[(index + 1) % 4]
          preview.push({ kind: 'polyline', points: [from[0], from[1], to[0], to[1]] })
        }
        return preview
      }
      if (toolId === 'arc') {
        if (withCursor.length < 3) {
          return [{ kind: 'polyline', points: withCursor.flat() }]
        }
        const [[sx, sy], [tx, ty], [ex, ey]] = withCursor
        const arc = arcFromThreePoints(sx, sy, ex, ey, tx, ty)
        return arc === null
          ? []
          : [{ kind: 'arc', points: [arc.cx, arc.cy, arc.r, arc.startAngle, arc.endAngle] }]
      }
      return []
    },
  }
}
