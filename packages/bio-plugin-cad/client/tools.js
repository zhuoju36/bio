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

/** 工具定义。 */
export const TOOLS = {
  select: { id: 'select', label: '选择', hint: '点击选择图元' },
  point: { id: 'point', label: '点', hint: '指定点位置', steps: ['指定点位置'] },
  line: { id: 'line', label: '线段', hint: '指定起点与终点', steps: ['指定起点', '指定下一点'] },
  circle: {
    id: 'circle',
    label: '圆',
    hint: '指定圆心与半径（支持 [D] 直径）',
    steps: ['指定圆心', '指定圆的半径或 [直径(D)]'],
  },
  arc: {
    id: 'arc',
    label: '圆弧',
    hint: '起点 → 弧上一点 → 终点',
    steps: ['指定起点', '指定弧上一点 [放弃(U)]', '指定终点 [放弃(U)]'],
  },
  rectangle: {
    id: 'rectangle',
    label: '矩形',
    hint: '指定对角两点（支持 [D] 尺寸）',
    steps: ['指定第一个角点', '指定对角点或 [尺寸(D)]'],
  },
  polyline: {
    id: 'polyline',
    label: '多段线',
    hint: '连续点击，[C] 闭合 / [U] 放弃 / 回车结束',
    steps: ['指定起点', '指定下一点或 [闭合(C)/放弃(U)]'],
  },
  blockInsert: {
    id: 'blockInsert',
    label: '插入块',
    hint: '指定块插入点',
    steps: ['指定块插入点'],
    /** 命令型工具：点交给「插入块」命令，由它落真实 INSERT */
    command: true,
  },
  break: {
    id: 'break',
    label: '打断',
    hint: '第一断点 → 第二断点（同一点 = 只断不删）',
    steps: ['指定第一断点', '指定第二断点'],
    /** 命令型工具：不产出图元，点交给编辑器处理 */
    command: true,
  },
  trim: {
    id: 'trim',
    label: '修剪',
    hint: '点击要删掉的那一段（边界 = 选中；未选中 = 全部可见）',
    steps: ['点击要删掉的那一段'],
    /** 指针型工具：点一次执行一次，不收集点序列，也不产出图元 */
    pointer: true,
  },
  extend: {
    id: 'extend',
    label: '延伸',
    hint: '点靠近要延长的那一端（边界 = 选中；未选中 = 全部可见）',
    steps: ['点击要延长的那一端'],
    pointer: true,
  },
  fillet: {
    id: 'fillet',
    label: '圆角',
    hint: '依次点两条线（半径来自设置；0 = 只收角）',
    steps: ['点击第一条线', '点击第二条线'],
    pointer: true,
  },
  chamfer: {
    id: 'chamfer',
    label: '倒角',
    hint: '依次点两条线（距离来自设置）',
    steps: ['点击第一条线', '点击第二条线'],
    pointer: true,
  },
  arrayPolar: {
    id: 'arrayPolar',
    label: '环形阵列',
    hint: '点圆心（数量与张角来自设置）',
    command: true,
  },
  array: {
    id: 'array',
    label: '阵列',
    hint: '选择对象 → 选择矩形/环形 → 逐项输入参数',
    command: true,
  },
  erase: {
    id: 'erase',
    label: '删除',
    hint: '选择要删除的对象（Enter 确认，Esc 取消）',
    command: true,
  },
  explode: {
    id: 'explode',
    label: '炸开',
    hint: '选择多段线/块插入并炸开（Enter 确认，Esc 取消）',
    command: true,
  },
  move: {
    id: 'move',
    label: '移动',
    hint: '点基点 → 点目标点（先选中对象）',
    steps: ['指定基点', '指定目标点'],
    command: true,
  },
  copy: {
    id: 'copy',
    label: '复制',
    hint: '点基点 → 点目标点（先选中对象）',
    steps: ['指定基点', '指定目标点'],
    command: true,
  },
  mirror: {
    id: 'mirror',
    label: '镜像',
    hint: '点镜像轴的两点（先选中对象）',
    steps: ['指定镜像轴第一点', '指定镜像轴第二点'],
    command: true,
  },
  rotate: {
    id: 'rotate',
    label: '旋转',
    hint: '点基点 → 点方向（角度 = 从基点指向该点的方向角）',
    steps: ['指定基点', '指定方向点'],
    command: true,
  },
  scale: {
    id: 'scale',
    label: '缩放',
    hint: '点基点（比例来自设置）',
    steps: ['指定基点'],
    command: true,
  },
  divide: {
    id: 'divide',
    label: '定数等分',
    hint: '点图元，按设置段数放置等分点',
    steps: ['点击要等分的图元'],
    pointer: true,
  },
  measure: {
    id: 'measure',
    label: '定距等分',
    hint: '点图元，按设置距离放置等分点',
    steps: ['点击要等分的图元'],
    pointer: true,
  },
  offset: {
    id: 'offset',
    label: '偏移',
    hint: '指定偏移距离或 [通过(T)]，再选图元并点偏移方向',
    steps: ['指定偏移距离或 [通过(T)]', '选择要偏移的对象', '指定偏移一侧的点'],
    pointer: true,
  },

  // ── 注释（P314）：标注 / 文字 / 引线 ───────────────────────
  text: {
    id: 'text',
    label: '单行文字',
    hint: '点插入点 → 输入字高与旋转角（Enter 默认）→ 输入文字内容',
    annotation: true,
    /** 点在位后要等文字输入，不立即产出图元。 */
    awaitsText: true,
    steps: ANNOTATION_STEPS.text,
  },
  dimLinear: {
    id: 'dimLinear',
    label: '线性标注',
    hint: '两条尺寸界线原点 → 尺寸线位置（Enter 点选单条线段）',
    annotation: true,
    steps: ANNOTATION_STEPS.dimLinear,
  },
  dimAligned: {
    id: 'dimAligned',
    label: '对齐标注',
    hint: '两条尺寸界线原点 → 尺寸线位置（Enter 点选单条线段，尺寸线平行于两点连线）',
    annotation: true,
    steps: ANNOTATION_STEPS.dimAligned,
  },
  dimRadius: {
    id: 'dimRadius',
    label: '半径标注',
    hint: '点击圆或圆弧',
    pointer: true,
    steps: ANNOTATION_STEPS.dimRadius,
  },
  dimDiameter: {
    id: 'dimDiameter',
    label: '直径标注',
    hint: '点击圆或圆弧',
    pointer: true,
    steps: ANNOTATION_STEPS.dimDiameter,
  },
  dimAngular: {
    id: 'dimAngular',
    label: '角度标注',
    hint: '顶点 → 第一条边的方向点 → 第二条边的方向点',
    annotation: true,
    steps: ANNOTATION_STEPS.dimAngular,
  },
  leader: {
    id: 'leader',
    label: '引线标注',
    hint: '起点 → 转折点 → 文字位置 → 字高/旋转角 → 文字内容',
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
        return { handled: false, message: '线段长度不足，无法作为尺寸界线' }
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
          message: undone.undone ? '已放弃上一点' : '没有可放弃的点',
        }
      }
      if (option === 'c' && toolId === 'polyline') {
        const result = this.close()
        return { handled: true, result, message: result.reason }
      }
      if (toolId === 'circle' && points.length === 1) {
        if (option === 'd') {
          circleMode = 'diameter'
          return { handled: true, message: '已切换为直径输入' }
        }
        if (option === 'r') {
          circleMode = 'radius'
          return { handled: true, message: '已切换为半径输入' }
        }
      }
      if (toolId === 'rectangle' && points.length === 1 && option === 'd') {
        rectMode = 'dimensions'
        rectLength = null
        return { handled: true, message: '矩形尺寸模式：输入 长度,宽度 或分步输入长度与宽度' }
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
      if (toolId !== 'polyline') return { done: false, entities: [], reason: '当前工具不支持闭合' }
      if (points.length < 2) {
        return { done: false, entities: [], reason: '闭合多段线至少需要 2 个点' }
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
        return { done: false, entities: [], discardedReason: '矩形尺寸的长宽必须是非 0 数字' }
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
        return { done: false, entities: [], discardedReason: '请输入大于 0 的数值' }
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
          return { done: true, entities: [], discardedReason: '这些点构不成有效图形' }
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
        ...(discarded ? { discardedReason: '这些点构不成有效图形' } : {}),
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
        ...(count < 2 ? { discardedReason: '多段线至少要两个点' } : {}),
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
