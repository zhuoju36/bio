/**
 * 命令注册表：**一处**定义命令的显示、交互模型与执行入口。
 *
 * 新增一个命令 = 加一个条目（+ 必要时 editor 加方法），ribbon 自动出现；
 * 执行统一走 `run(ctx, payload)` 并返回 `Result`，面板只负责显示文案。
 *
 * `kind` 的四种交互模型：
 *
 * | kind | 交互 | 例子 |
 * |---|---|---|
 * | `select` | 默认工具 | 选择 |
 * | `session` | 收集点 → 构造图元 | 线、圆、多段线 |
 * | `points` | 收集点 → 执行命令 | 打断、移动、镜像 |
 * | `pointer` | 点一次立即作用 | 修剪、延伸、等分 |
 * | `immediate` | 点按钮立即执行 | 阵列、撤销、批量操作 |
 * | `toggle` | 开关 | 捕捉 |
 */
/** ribbon 分组的顺序。 */
export const RIBBON_GROUPS = [
  { id: 'draw', label: '绘制' },
  { id: 'snap', label: '捕捉' },
  { id: 'edit', label: '编辑' },
  { id: 'transform', label: '变换' },
  { id: 'divide', label: '等分' },
  { id: 'batch', label: '批量' },
  { id: 'view', label: '视图' },
  { id: 'file', label: '文件' },
]

/** 成功改动。 */
export const ok = (message, extra = {}) => ({ changed: true, message, ...extra })
/** 没有改动，带原因。 */
export const noChange = (reason) => ({ changed: false, reason })
/** 没有改动，但需要给用户一句提示（例如"已选第一条线"）。 */
export const hint = (message) => ({ changed: false, hint: message })

/** 结果 → 状态栏文案。 */
export function resultText(result) {
  if (result.changed) return result.message ?? '已完成'
  return result.reason ?? result.hint ?? '未执行'
}

/** 命中测试的屏幕容差（8 像素换算到世界坐标）。 */
const hitTolerance = (ctx) => 8 / ctx.scale

/** 修剪 / 延伸的边界：有选中用选中，否则用全部可见图元（排除目标）。 */
function boundaryEntities(ctx, targetId) {
  const pool =
    ctx.editor.selection.size > 0
      ? ctx.editor.entities.filter((entity) => ctx.editor.selection.has(entity.id))
      : ctx.editor.visibleEntities()
  return pool.filter((entity) => entity.id !== targetId)
}

/** 批量运算的范围：选中是目标，其余可见图元是边界。 */
function batchScope(ctx) {
  if (ctx.editor.selection.size === 0) return null
  return {
    targets: ctx.editor.entities.filter((entity) => ctx.editor.selection.has(entity.id)),
    boundaries: ctx.editor.visibleEntities().filter((entity) => !ctx.editor.selection.has(entity.id)),
  }
}

/** 场景的失效键：图纸版本 + 隐藏图层。 */
const sceneKey = (ctx) =>
  `${ctx.editor.version}:${[...ctx.editor.hiddenLayers].sort().join(',')}`

export const COMMANDS = {
  // ── 绘制（会话型：点序在 tools.js） ─────────────────────────
  'tool:point': { label: '点', hint: '指定点位置', icon: 'point', group: 'draw', kind: 'session' },
  'tool:line': { label: '线段', hint: '指定起点与终点', icon: 'line', group: 'draw', kind: 'session' },
  'tool:circle': { label: '圆', hint: '指定圆心与半径', icon: 'circle', group: 'draw', kind: 'session' },
  'tool:arc': { label: '圆弧', hint: '起点 → 弧上一点 → 终点', icon: 'arc', group: 'draw', kind: 'session' },
  'tool:rectangle': {
    label: '矩形',
    hint: '指定对角两点',
    icon: 'rectangle',
    group: 'draw',
    kind: 'session',
  },
  'tool:polyline': {
    label: '多段线',
    hint: '连续点击，回车结束',
    icon: 'polyline',
    group: 'draw',
    kind: 'session',
  },

  // ── 捕捉开关 ───────────────────────────────────────────────
  'cmd:osnap': {
    label: '对象捕捉',
    hint: 'F3：打开/关闭全部捕捉',
    icon: 'osnap',
    group: 'snap',
    kind: 'toggle',
    get: (ctx) => ctx.snapEnabled,
    set: (ctx, value) => {
      ctx.snapEnabled = value
    },
  },
  'snap:endpoint': {
    label: '端点',
    hint: '捕捉线段端点、顶点',
    icon: 'snapEndpoint',
    group: 'snap',
    kind: 'toggle',
    get: (ctx) => ctx.snapOptions.endpoint,
    set: (ctx, value) => {
      ctx.snapOptions.endpoint = value
    },
  },
  'snap:midpoint': {
    label: '中点',
    hint: '捕捉线段与多段线中点',
    icon: 'snapMidpoint',
    group: 'snap',
    kind: 'toggle',
    get: (ctx) => ctx.snapOptions.midpoint,
    set: (ctx, value) => {
      ctx.snapOptions.midpoint = value
    },
  },
  'snap:intersection': {
    label: '交点',
    hint: '捕捉两图元的交点',
    icon: 'snapIntersection',
    group: 'snap',
    kind: 'toggle',
    get: (ctx) => ctx.snapOptions.intersection,
    set: (ctx, value) => {
      ctx.snapOptions.intersection = value
    },
  },
  'snap:center': {
    label: '圆心',
    hint: '捕捉圆/弧的圆心',
    icon: 'snapCenter',
    group: 'snap',
    kind: 'toggle',
    get: (ctx) => ctx.snapOptions.center,
    set: (ctx, value) => {
      ctx.snapOptions.center = value
    },
  },
  'snap:quadrant': {
    label: '象限点',
    hint: '捕捉圆/弧的 0/90/180/270°',
    icon: 'snapQuadrant',
    group: 'snap',
    kind: 'toggle',
    get: (ctx) => ctx.snapOptions.quadrant,
    set: (ctx, value) => {
      ctx.snapOptions.quadrant = value
    },
  },
  'snap:perpendicular': {
    label: '垂足',
    hint: '从上一个点作垂线（需先有一个点）',
    icon: 'snapPerpendicular',
    group: 'snap',
    kind: 'toggle',
    get: (ctx) => ctx.snapOptions.perpendicular,
    set: (ctx, value) => {
      ctx.snapOptions.perpendicular = value
    },
  },
  'snap:tangent': {
    label: '切点',
    hint: '从上一个点作切线（圆外一点）',
    icon: 'snapTangent',
    group: 'snap',
    kind: 'toggle',
    get: (ctx) => ctx.snapOptions.tangent,
    set: (ctx, value) => {
      ctx.snapOptions.tangent = value
    },
  },
  'snap:nearest': {
    label: '最近点',
    hint: '捕捉图元上离光标最近的点（默认关）',
    icon: 'snapNearest',
    group: 'snap',
    kind: 'toggle',
    get: (ctx) => ctx.snapOptions.nearest,
    set: (ctx, value) => {
      ctx.snapOptions.nearest = value
    },
  },
  'cmd:ortho': {
    label: '正交',
    hint: 'F8：从上一个点起只走水平/垂直',
    icon: 'ortho',
    group: 'snap',
    kind: 'toggle',
    get: (ctx) => ctx.orthoEnabled,
    set: (ctx, value) => {
      ctx.orthoEnabled = value
    },
  },

  // ── 编辑 ───────────────────────────────────────────────────
  'tool:select': { label: '选择', hint: '点击或框选图元', icon: 'select', group: 'edit', kind: 'select' },
  'tool:break': {
    label: '打断',
    hint: '两点打断：同一点只断不删',
    icon: 'break',
    group: 'edit',
    kind: 'points',
    points: 2,
    run(ctx, points) {
      const [[ax, ay], [bx, by]] = points
      const tolerance = hitTolerance(ctx)
      const first = ctx.editor.hitTest(ax, ay, tolerance)
      const second = ctx.editor.hitTest(bx, by, tolerance)
      if (first === null && second === null) return noChange('断点没有落在图元上')
      if (first !== null && first === second) {
        const result = ctx.editor.breakBetween(first, ax, ay, bx, by)
        return result.changed
          ? ok(result.pieces > 0 ? `已打断，保留 ${result.pieces} 段` : '已删除两点之间的整段')
          : noChange(result.reason)
      }
      let pieces = 0
      let reason = null
      for (const [x, y, id] of [
        [ax, ay, first],
        [bx, by, second],
      ]) {
        if (id === null) continue
        const result = ctx.editor.breakAt(id, x, y)
        pieces += result.pieces
        reason = reason ?? result.reason ?? null
      }
      return pieces > 0 ? ok(`已打断，保留 ${pieces} 段`) : noChange(reason ?? '此位置无法打断')
    },
  },
  'tool:trim': {
    label: '修剪',
    hint: '点击要删掉的那一段',
    icon: 'trim',
    group: 'edit',
    kind: 'pointer',
    run(ctx, world) {
      const id = ctx.editor.hitTest(world.x, world.y, hitTolerance(ctx))
      if (id === null) return noChange('没点到图元')
      const result = ctx.editor.trim(id, world.x, world.y, boundaryEntities(ctx, id))
      return result.changed ? ok(`已修剪，保留 ${result.pieces} 段`) : noChange(result.reason)
    },
  },
  'tool:extend': {
    label: '延伸',
    hint: '点靠近要延长的那一端',
    icon: 'extend',
    group: 'edit',
    kind: 'pointer',
    run(ctx, world) {
      const id = ctx.editor.hitTest(world.x, world.y, hitTolerance(ctx))
      if (id === null) return noChange('没点到图元')
      const result = ctx.editor.extend(id, world.x, world.y, boundaryEntities(ctx, id))
      return result.changed ? ok('已延伸到最近的边界') : noChange(result.reason)
    },
  },
  'tool:fillet': {
    label: '圆角',
    hint: '依次点两条线（半径来自设置）',
    icon: 'fillet',
    group: 'edit',
    kind: 'pointer',
    run(ctx, world) {
      const id = ctx.editor.hitTest(world.x, world.y, hitTolerance(ctx))
      if (id === null) return noChange('请点击一条线')
      if (ctx.pending.id === null) {
        ctx.pending.id = id
        return hint('已选第一条线，再点第二条')
      }
      if (ctx.pending.id === id) return noChange('不能选同一条线')
      const first = ctx.pending.id
      ctx.pending.id = null
      const result = ctx.editor.fillet(first, id, ctx.params.filletRadius)
      return result.changed ? ok(`已圆角（R=${ctx.params.filletRadius}）`) : noChange(result.reason)
    },
  },
  'tool:chamfer': {
    label: '倒角',
    hint: '依次点两条线（距离来自设置）',
    icon: 'chamfer',
    group: 'edit',
    kind: 'pointer',
    run(ctx, world) {
      const id = ctx.editor.hitTest(world.x, world.y, hitTolerance(ctx))
      if (id === null) return noChange('请点击一条线')
      if (ctx.pending.id === null) {
        ctx.pending.id = id
        return hint('已选第一条线，再点第二条')
      }
      if (ctx.pending.id === id) return noChange('不能选同一条线')
      const first = ctx.pending.id
      ctx.pending.id = null
      const result = ctx.editor.chamfer(first, id, ctx.params.chamferDistance)
      return result.changed ? ok(`已倒角（${ctx.params.chamferDistance}）`) : noChange(result.reason)
    },
  },
  'cmd:delete': {
    label: '删除',
    hint: '删除选中（Delete）',
    icon: 'delete',
    group: 'edit',
    kind: 'immediate',
    run(ctx) {
      const count = ctx.editor.deleteSelected()
      return count > 0 ? ok(`已删除 ${count} 个图元`) : noChange('没有选中图元')
    },
  },
  'cmd:explode': {
    label: '炸开',
    hint: '把选中多段线炸成线段',
    icon: 'explode',
    group: 'edit',
    kind: 'immediate',
    run(ctx) {
      const targets = ctx.editor.entities.filter(
        (entity) => ctx.editor.selection.has(entity.id) && entity.kind === 'polyline',
      )
      let total = 0
      for (const entity of targets) total += ctx.editor.explode(entity.id)
      return total > 0 ? ok(`已炸开 ${total} 段`) : noChange('请先选中多段线')
    },
  },
  'cmd:undo': {
    label: '撤销',
    hint: '撤销（Ctrl+Z）',
    icon: 'undo',
    group: 'edit',
    kind: 'immediate',
    run(ctx) {
      return ctx.editor.undo() ? ok('已撤销') : noChange('没有可撤销的操作')
    },
  },
  'cmd:redo': {
    label: '重做',
    hint: '重做（Ctrl+Shift+Z）',
    icon: 'redo',
    group: 'edit',
    kind: 'immediate',
    run(ctx) {
      return ctx.editor.redo() ? ok('已重做') : noChange('没有可重做的操作')
    },
  },

  // ── 变换 ───────────────────────────────────────────────────
  'tool:move': {
    label: '移动',
    hint: '基点 → 目标点（先选中）',
    icon: 'move',
    group: 'transform',
    kind: 'points',
    points: 2,
    run(ctx, points) {
      if (ctx.editor.selection.size === 0) return noChange('请先选中对象')
      const [[ax, ay], [bx, by]] = points
      const moved = ctx.editor.moveSelected(bx - ax, by - ay)
      return moved > 0 ? ok(`已移动 ${moved} 个图元`) : noChange('没有可移动的图元')
    },
  },
  'tool:copy': {
    label: '复制',
    hint: '基点 → 目标点（先选中）',
    icon: 'copy',
    group: 'transform',
    kind: 'points',
    points: 2,
    run(ctx, points) {
      if (ctx.editor.selection.size === 0) return noChange('请先选中对象')
      const [[ax, ay], [bx, by]] = points
      const ids = ctx.editor.copySelected(bx - ax, by - ay)
      return ids.length > 0 ? ok(`已复制 ${ids.length} 个图元`) : noChange('没有可复制的图元')
    },
  },
  'tool:mirror': {
    label: '镜像',
    hint: '点镜像轴的两点（先选中）',
    icon: 'mirror',
    group: 'transform',
    kind: 'points',
    points: 2,
    run(ctx, points) {
      if (ctx.editor.selection.size === 0) return noChange('请先选中对象')
      const [[ax, ay], [bx, by]] = points
      const ids = ctx.editor.mirrorSelected(ax, ay, bx, by)
      return ids.length > 0 ? ok(`已镜像 ${ids.length} 个图元`) : noChange('镜像轴太短，无法镜像')
    },
  },
  'tool:rotate': {
    label: '旋转',
    hint: '点基点 → 点方向（先选中）',
    icon: 'rotate',
    group: 'transform',
    kind: 'points',
    points: 2,
    run(ctx, points) {
      if (ctx.editor.selection.size === 0) return noChange('请先选中对象')
      const [[ax, ay], [bx, by]] = points
      const angle = Math.atan2(by - ay, bx - ax)
      const rotated = ctx.editor.rotateSelected(ax, ay, angle)
      return rotated > 0
        ? ok(`已旋转 ${rotated} 个图元（${((angle * 180) / Math.PI).toFixed(1)}°）`)
        : noChange('没有可旋转的图元')
    },
  },
  'tool:scale': {
    label: '缩放',
    hint: '点基点（比例来自设置）',
    icon: 'scale',
    group: 'transform',
    kind: 'points',
    points: 1,
    run(ctx, points) {
      if (ctx.editor.selection.size === 0) return noChange('请先选中对象')
      const [[ax, ay]] = points
      const scaled = ctx.editor.scaleSelected(ax, ay, ctx.params.scaleFactor)
      return scaled > 0
        ? ok(`已缩放 ${scaled} 个图元（×${ctx.params.scaleFactor}）`)
        : noChange('没有可缩放的图元（比例需为正且不等于 1）')
    },
  },
  'tool:arrayPolar': {
    label: '环形阵列',
    hint: '点圆心（数量与张角来自设置）',
    icon: 'arrayPolar',
    group: 'transform',
    kind: 'points',
    points: 1,
    run(ctx, points) {
      if (ctx.editor.selection.size === 0) return noChange('请先选中要阵列的对象')
      const [[cx, cy]] = points
      const ids = ctx.editor.arrayPolarSelected(
        cx,
        cy,
        ctx.params.polarCount,
        ctx.params.polarAngle,
      )
      return ids.length > 0
        ? ok(`已环形阵列 ${ctx.params.polarCount} 个（${ctx.params.polarAngle}°）`)
        : noChange('环形阵列参数没有产生副本（数量需 ≥ 2、张角非 0）')
    },
  },
  'cmd:array': {
    label: '阵列',
    hint: '按设置的行列与间距阵列（先选中）',
    icon: 'array',
    group: 'transform',
    kind: 'immediate',
    run(ctx) {
      if (ctx.editor.selection.size === 0) return noChange('请先选中要阵列的对象')
      const ids = ctx.editor.arraySelected(
        ctx.params.arrayRows,
        ctx.params.arrayCols,
        ctx.params.arrayStepX,
        ctx.params.arrayStepY,
      )
      return ids.length > 0
        ? ok(`已阵列 ${ctx.params.arrayRows}×${ctx.params.arrayCols}，生成 ${ids.length} 个副本`)
        : noChange('阵列参数没有产生副本（行列都是 1）')
    },
  },

  // ── 等分 ───────────────────────────────────────────────────
  'tool:divide': {
    label: '定数等分',
    hint: '按设置段数放等分点',
    icon: 'divide',
    group: 'divide',
    kind: 'pointer',
    run(ctx, world) {
      const id = ctx.editor.hitTest(world.x, world.y, hitTolerance(ctx))
      if (id === null) return noChange('请点击要等分的图元')
      const ids = ctx.editor.divideEntity(id, ctx.params.divideSegments)
      return ids.length > 0 ? ok(`已放置 ${ids.length} 个等分点`) : noChange('这个位置没有可等分的长度')
    },
  },
  'tool:measure': {
    label: '定距等分',
    hint: '按设置距离放等分点',
    icon: 'measure',
    group: 'divide',
    kind: 'pointer',
    run(ctx, world) {
      const id = ctx.editor.hitTest(world.x, world.y, hitTolerance(ctx))
      if (id === null) return noChange('请点击要等分的图元')
      const ids = ctx.editor.measureEntity(id, ctx.params.measureDistance)
      return ids.length > 0 ? ok(`已放置 ${ids.length} 个定距点`) : noChange('这个位置没有可等分的长度')
    },
  },

  // ── 批量（走场景会话，失败回退无状态通道） ─────────────────
  'cmd:breakIntersections': {
    label: '交点打断',
    hint: '在全部交点处打断（先选中则只处理选中）',
    icon: 'intersectBreak',
    group: 'batch',
    kind: 'immediate',
    async run(ctx) {
      const scope =
        ctx.editor.selection.size > 0
          ? ctx.editor.entities.filter((entity) => ctx.editor.selection.has(entity.id))
          : ctx.editor.visibleEntities()
      if (scope.length < 2) return noChange('至少需要两个图元')
      const entities = scope.map(ctx.toGeometryEntity)

      const apply = (result) => {
        if (result.intersections === 0) return noChange(`已扫描 ${scope.length} 个图元，没有交点`)
        const pieces = result.splits.reduce((sum, split) => sum + split.pieces.length, 0)
        const replaced = ctx.editor.applyReplacements(result.splits, '交点打断')
        return replaced === 0
          ? noChange(`${result.intersections} 个交点，但没有图元可打断`)
          : ok(`${result.intersections} 个交点 · 打断 ${replaced} 个图元成 ${pieces} 段`)
      }

      try {
        const handle = await ctx.ensureScene(entities)
        const response = await fetch('/api/draft/scene/break', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ handle }),
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const result = ctx.decodeBreak(await response.arrayBuffer())
        const outcome = apply(result)
        ctx.resyncScene(result)
        return outcome
      } catch {
        // 宿主不支持场景时回退无状态通道
        try {
          const handleless = await ctx.postJson('/api/draft/break-at-intersections', { entities })
          return apply(handleless)
        } catch (failure) {
          return noChange(`批量求交不可用：${failure.message}`)
        }
      }
    },
  },
  'cmd:batchTrim': {
    label: '批量修剪',
    hint: '剪掉选中图元两端伸出边界的部分',
    icon: 'batchTrim',
    group: 'batch',
    kind: 'immediate',
    async run(ctx) {
      return batchEdit(ctx, 'trim')
    },
  },
  'cmd:batchExtend': {
    label: '批量延伸',
    hint: '把选中图元的两端延伸到最近的边界',
    icon: 'batchExtend',
    group: 'batch',
    kind: 'immediate',
    async run(ctx) {
      return batchEdit(ctx, 'extend')
    },
  },

  // ── 视图 / 文件 ────────────────────────────────────────────
  'cmd:grid': {
    label: '栅格',
    hint: 'F7：显示/隐藏栅格',
    icon: 'grid',
    group: 'view',
    kind: 'toggle',
    get: (ctx) => ctx.gridEnabled,
    set: (ctx, value) => {
      ctx.gridEnabled = value
    },
  },
  'cmd:fit': {
    label: '适应窗口',
    hint: '缩放到全图',
    icon: 'fit',
    group: 'view',
    kind: 'immediate',
    run(ctx) {
      ctx.fit()
      return ok('已适应窗口')
    },
  },
  'cmd:export': {
    label: '导出',
    hint: '存回 DXF（经服务端）',
    icon: 'export',
    group: 'file',
    kind: 'immediate',
    async run(ctx) {
      return ctx.exportDxf()
    },
  },
}

/** 批量修剪 / 延伸：目标与边界都由选中决定。 */
async function batchEdit(ctx, kind) {
  const label = kind === 'trim' ? '批量修剪' : '批量延伸'
  const scope = batchScope(ctx)
  if (scope === null) {
    return noChange(`请先选中要${kind === 'trim' ? '修剪' : '延伸'}的图元（其余可见图元作为边界）`)
  }
  if (scope.boundaries.length === 0) return noChange('选中之外没有可作边界的图元')

  const apply = (result) => {
    const pieces = result.splits.reduce((sum, split) => sum + split.pieces.length, 0)
    const replaced = ctx.editor.applyReplacements(result.splits, label)
    if (replaced === 0) {
      return noChange(`${label}没有可处理的图元（跳过 ${result.skipped} 个：交点不足 / 无边界 / 闭合）`)
    }
    return kind === 'trim' ? ok(`${label} ${replaced} 个图元，保留 ${pieces} 段`) : ok(`${label} ${replaced} 个图元`)
  }

  try {
    const handle = await ctx.ensureScene(ctx.editor.visibleEntities().map(ctx.toGeometryEntity))
    const response = await fetch(
      kind === 'trim' ? '/api/draft/scene/trim' : '/api/draft/scene/extend',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          handle,
          targets: scope.targets.map((entity) => entity.id),
          boundaries: scope.boundaries.map((entity) => entity.id),
        }),
      },
    )
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const result = ctx.decodeSplits(await response.arrayBuffer())
    const outcome = apply(result)
    ctx.resyncScene(result)
    return outcome
  } catch {
    try {
      const result = await ctx.postJson(kind === 'trim' ? '/api/draft/trim' : '/api/draft/extend', {
        targets: scope.targets.map(ctx.toGeometryEntity),
        boundaries: scope.boundaries.map(ctx.toGeometryEntity),
      })
      return apply(result)
    } catch (failure) {
      return noChange(`${label}不可用：${failure.message}`)
    }
  }
}

/** 由注册表派生 ribbon 的标签页与分组。 */
export function buildRibbonTabs() {
  return [
    {
      id: 'home',
      label: '开始',
      groups: RIBBON_GROUPS.map((group) => ({
        id: group.id,
        label: group.label,
        buttons: Object.entries(COMMANDS)
          .filter(([, entry]) => entry.group === group.id)
          .map(([id, entry]) => ({
            id,
            label: entry.label,
            icon: entry.icon,
            hint: entry.hint,
            ...(entry.kind === 'toggle' ? { toggle: true } : {}),
          })),
      })).filter((group) => group.buttons.length > 0),
    },
  ]
}

/** 注册表里 `points` 型命令需要几个点（供工具会话查询）。 */
export function requiredPointsOf(commandId) {
  return COMMANDS[commandId]?.points ?? 0
}

/** 会话型工具的 kind 判定：只有 session / points 才需要点序会话。 */
export function needsPointSession(commandId) {
  const kind = COMMANDS[commandId]?.kind
  return kind === 'session' || kind === 'points'
}

