/**
 * 命令注册表：**一处**定义命令的显示、交互模型、所属页签与执行入口。
 *
 * 新增一个命令 = 加一个条目（+ 必要时 editor/视口加方法），功能区自动出现；
 * 执行统一走 `run(ctx, payload)` 并返回 `Result`，面板只负责显示文案。
 *
 * P314 按 AutoCAD 重组了页签与分组：
 *
 * | 页签 | 分组 | 内容 |
 * |---|---|---|
 * | 开始 | 绘图 · 修改 · 图层 · 块 · 组 · 特性 · 剪贴板 · 视图 | 绘图与编辑 |
 * | 注释 | 标注 · 文字 · 引线 | 全部标注（尺寸/文字/引线） |
 * | 布局 | 布局 · 视口 · 空间 | 布局与视口的增删查改、模型/布局切换 |
 * | 文件 | 图纸 · 外部参照 | 打开/保存/另存为、外部参照 |
 *
 * 捕捉与正交从功能区移到**状态栏**（AutoCAD 的 F3/F8 位置）：开关不是命令，
 * 放在状态栏才能一眼看到当前状态。注册表里仍保留这些条目（右键菜单、
 * 命令栏、AI 工具都走同一条路），只是不再渲染成功能区按钮（`hidden`）。
 *
 * `kind` 的六种交互模型：
 *
 * | kind | 交互 | 例子 |
 * |---|---|---|
 * | `select` | 默认工具 | 选择 |
 * | `session` | 收集点 → 构造图元 | 线、圆、多段线、标注 |
 * | `points` | 收集点 → 执行命令 | 打断、移动、镜像 |
 * | `pointer` | 点一次立即作用 | 修剪、延伸、等分 |
 * | `immediate` | 点按钮立即执行 | 阵列、撤销、批量操作 |
 * | `toggle` | 开关 | 捕捉、正交、栅格 |
 *
 * `unavailable` 表示**后端能力不足**的命令：功能区置灰并给出原因，
 * 命令栏调用返回同一句原因——不伪造能力（draft-rs 没有 BLOCK/INSERT 表）。
 */
import { buildDiameterDimension, buildRadiusDimension } from './annotate.js'

/** 页签定义（顺序即功能区顺序；`file` 是平台文件页，插件只往里加按钮）。 */
export const RIBBON_TABS = [
  {
    id: 'home',
    label: '开始',
    order: 10,
    groups: [
      { id: 'draw', label: '绘图' },
      { id: 'modify', label: '修改' },
      { id: 'property', label: '特性' },
      { id: 'clipboard', label: '剪贴板' },
      { id: 'view', label: '视图' },
    ],
  },
  {
    id: 'manage',
    label: '管理',
    order: 15,
    groups: [
      { id: 'layer', label: '图层' },
      { id: 'group', label: '编组' },
      { id: 'block', label: '块' },
      { id: 'xref', label: '外部参照' },
    ],
  },
  {
    id: 'layout',
    label: '布局',
    order: 18,
    groups: [
      { id: 'layout', label: '布局' },
      { id: 'viewport', label: '视口' },
      { id: 'space', label: '空间' },
    ],
  },
  {
    id: 'annotate',
    label: '注释',
    order: 19,
    groups: [
      { id: 'dim', label: '标注' },
      { id: 'text', label: '文字' },
      { id: 'leader', label: '引线' },
    ],
  },
  {
    id: 'file',
    label: '文件',
    order: 5,
    groups: [
      { id: 'file', label: '文件' },
      { id: 'io', label: '导入/导出' },
    ],
  },
]

/** 扁平分组清单（测试/旧消费者按 id 查 label；含所属页签）。 */
export const RIBBON_GROUPS = RIBBON_TABS.flatMap((tab) =>
  tab.groups.map((group) => ({ ...group, tab: tab.id })),
)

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

/** 删除选中图元（`cmd:delete` 与 Verb-Noun `tool:erase` 共用）。 */
function deleteSelection(ctx) {
  const count = ctx.editor.deleteSelected()
  return count > 0 ? ok(`已删除 ${count} 个图元`) : noChange('没有选中图元')
}

/**
 * 炸开选中多段线 / 块插入（`cmd:explode` 与 Verb-Noun `tool:explode` 共用）。
 *
 * 块插入展开由视口注入的 `explodeBlockSelection` 完成。
 */
function explodeSelection(ctx) {
  const targets = ctx.editor.entities.filter(
    (entity) => ctx.editor.selection.has(entity.id) && entity.kind === 'polyline',
  )
  let total = 0
  for (const entity of targets) total += ctx.editor.explode(entity.id)
  const blockResult = ctx.api?.explodeBlockSelection?.()
  if (blockResult?.ok === true) {
    return ok(`${total > 0 ? `已炸开 ${total} 段；` : ''}${blockResult.message}`)
  }
  if (total > 0) return ok(`已炸开 ${total} 段`)
  return noChange(blockResult?.message ?? '请先选中多段线或块插入')
}

/** 按当前参数阵列选中图元（旧 `cmd:array` 与 `tool:array` 回退共用）。 */
function arraySelectionByParams(ctx) {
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
  'tool:point': { label: '点', hint: '指定点位置', icon: 'point', tab: 'home', group: 'draw', kind: 'session' },
  'tool:line': { label: '线段', hint: '指定起点与终点', icon: 'line', tab: 'home', group: 'draw', kind: 'session' },
  'tool:circle': { label: '圆', hint: '指定圆心与半径', icon: 'circle', tab: 'home', group: 'draw', kind: 'session' },
  'tool:arc': { label: '圆弧', hint: '起点 → 弧上一点 → 终点', icon: 'arc', tab: 'home', group: 'draw', kind: 'session' },
  'tool:rectangle': {
    label: '矩形',
    hint: '指定对角两点',
    icon: 'rectangle',
    tab: 'home',
    group: 'draw',
    kind: 'session',
  },
  'tool:polyline': {
    label: '多段线',
    hint: '连续点击，回车结束',
    icon: 'polyline',
    tab: 'home',
    group: 'draw',
    kind: 'session',
  },

  // ── 编辑 / 修改（AutoCAD 的「修改」组） ─────────────────────
  'tool:select': { label: '选择', hint: '点击或框选图元', icon: 'select', tab: 'home', group: 'modify', kind: 'select' },
  'tool:break': {
    label: '打断',
    hint: '两点打断：同一点只断不删',
    icon: 'break',
    tab: 'home',
    group: 'modify',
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
    tab: 'home',
    group: 'modify',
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
    tab: 'home',
    group: 'modify',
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
    tab: 'home',
    group: 'modify',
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
    tab: 'home',
    group: 'modify',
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
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    run: deleteSelection,
  },
  'cmd:explode': {
    label: '炸开',
    icon: 'explode',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    hint: '把选中多段线炸成线段 / 把块插入炸成普通图元',
    run: explodeSelection,
  },
  'cmd:undo': {
    label: '撤销',
    hint: '撤销（Ctrl+Z）',
    icon: 'undo',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    run(ctx) {
      return ctx.editor.undo() ? ok('已撤销') : noChange('没有可撤销的操作')
    },
  },
  'cmd:redo': {
    label: '重做',
    hint: '重做（Ctrl+Shift+Z）',
    icon: 'redo',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    run(ctx) {
      return ctx.editor.redo() ? ok('已重做') : noChange('没有可重做的操作')
    },
  },

  // ── 变换（仍在「修改」组：AutoCAD 的移动/复制/旋转都在这里） ──
  'tool:move': {
    label: '移动',
    hint: '基点 → 目标点（先选中）',
    icon: 'move',
    tab: 'home',
    group: 'modify',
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
    tab: 'home',
    group: 'modify',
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
    tab: 'home',
    group: 'modify',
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
    tab: 'home',
    group: 'modify',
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
    tab: 'home',
    group: 'modify',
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
    tab: 'home',
    group: 'modify',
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
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    run: arraySelectionByParams,
  },
  // 命令行 Verb-Noun 入口走引导会话；功能区/右键/Delete 仍用上面的 cmd:*。
  'tool:erase': {
    label: '删除',
    hint: '选择要删除的对象（Enter 确认，Esc 取消）',
    icon: 'delete',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    hidden: true,
    run: deleteSelection,
  },
  'tool:explode': {
    label: '炸开',
    hint: '选择多段线/块插入并炸开（Enter 确认，Esc 取消）',
    icon: 'explode',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    hidden: true,
    run: explodeSelection,
  },
  'tool:array': {
    label: '阵列',
    hint: '选择对象 → 选择矩形/环形 → 逐项输入参数',
    icon: 'array',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    hidden: true,
    run: arraySelectionByParams,
  },
  'tool:divide': {
    label: '定数等分',
    hint: '按设置段数放等分点',
    icon: 'divide',
    tab: 'home',
    group: 'modify',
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
    tab: 'home',
    group: 'modify',
    kind: 'pointer',
    run(ctx, world) {
      const id = ctx.editor.hitTest(world.x, world.y, hitTolerance(ctx))
      if (id === null) return noChange('请点击要等分的图元')
      const ids = ctx.editor.measureEntity(id, ctx.params.measureDistance)
      return ids.length > 0 ? ok(`已放置 ${ids.length} 个定距点`) : noChange('这个位置没有可等分的长度')
    },
  },
  'tool:offset': {
    label: '偏移',
    hint: '生成平行线或同心圆/弧（指定距离或 [T] 通过点）',
    icon: 'offset',
    tab: 'home',
    group: 'modify',
    kind: 'pointer',
    run(ctx, world) {
      const id = ctx.editor.hitTest(world.x, world.y, hitTolerance(ctx))
      if (id === null) return noChange('请点击要偏移的图元')
      const created = ctx.editor.offsetEntity(id, ctx.offsetDistance ?? 200, world)
      return created !== null ? ok(`已偏移（距离 ${ctx.offsetDistance ?? 200}）`) : noChange('该图元不支持此距离的偏移')
    },
  },

  // ── 批量（走场景会话，失败回退无状态通道） ─────────────────
  'cmd:breakIntersections': {
    label: '交点打断',
    hint: '在全部交点处打断（先选中则只处理选中）',
    icon: 'intersectBreak',
    tab: 'home',
    group: 'modify',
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
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    async run(ctx) {
      return batchEdit(ctx, 'trim')
    },
  },
  'cmd:batchExtend': {
    label: '批量延伸',
    hint: '把选中图元的两端延伸到最近的边界',
    icon: 'batchExtend',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    async run(ctx) {
      return batchEdit(ctx, 'extend')
    },
  },

  // ── 图层 ───────────────────────────────────────────────────
  'cmd:layerManager': {
    label: '图层管理器',
    hint: '打开左栏图层面板（可见性/当前层/新建）',
    icon: 'layers',
    tab: 'manage',
    group: 'layer',
    kind: 'immediate',
    run(ctx) {
      const opened = ctx.ui?.openPanel?.('bio-plugin-cad.layers')
      return opened === false
        ? noChange('当前宿主没有面板切换能力；图层在左栏「图层」面板')
        : ok('已打开图层面板')
    },
  },
  'cmd:layerNew': {
    label: '新建图层',
    hint: '输入名称创建图层并设为当前层',
    icon: 'layerNew',
    tab: 'manage',
    group: 'layer',
    kind: 'immediate',
    async run(ctx) {
      if (typeof ctx.ui?.prompt !== 'function') return noChange('当前宿主没有输入对话框，无法新建图层')
      const name = await ctx.ui.prompt({ title: '新建图层', label: '图层名' })
      if (name === null) return noChange('已取消')
      const result = ctx.api?.createLayer?.(name)
      if (result?.ok !== true) return noChange(result?.message ?? '新建图层失败')
      ctx.flashStatus(result.message ?? `已新建图层「${name}」`)
      return ok(result.message ?? `已新建图层「${name}」`)
    },
  },
  'cmd:layerCurrent': {
    label: '当前图层',
    hint: '切换新图元所在的图层',
    icon: 'layerCurrent',
    tab: 'manage',
    group: 'layer',
    kind: 'immediate',
    async run(ctx) {
      if (typeof ctx.ui?.prompt !== 'function') {
        return noChange('当前宿主没有输入对话框；可在左栏图层名上点击切换当前层')
      }
      const name = await ctx.ui.prompt({ title: '当前图层', label: '图层名' })
      if (name === null) return noChange('已取消')
      const result = ctx.api?.setCurrentLayer?.(name)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '切换当前图层失败')
    },
  },
  'cmd:layerAssign': {
    label: '更改图层',
    hint: '把选中图元移到当前图层',
    icon: 'layerAssign',
    tab: 'manage',
    group: 'layer',
    kind: 'immediate',
    run(ctx) {
      const layer = ctx.api?.layers?.()?.currentLayer
      if (typeof layer !== 'string' || layer === '') return noChange('没有当前图层')
      const result = ctx.api?.setSelectedLayer?.(layer)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '更改图层失败')
    },
  },
  'cmd:layerVisibility': {
    label: '显示/隐藏',
    hint: '切换选中图元所在图层的可见性（未选中则全部显示）',
    icon: 'layerVisibility',
    tab: 'manage',
    group: 'layer',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.toggleSelectedLayers?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '切换图层可见性失败')
    },
  },

  // ── 块（DXF BLOCK / INSERT；真实定义与插入） ───────────────
  'cmd:blockCreate': {
    label: '创建块',
    hint: '把选中图元定义成块，并用一个块插入替换选中集',
    icon: 'blockCreate',
    tab: 'manage',
    group: 'block',
    kind: 'immediate',
    async run(ctx) {
      if (ctx.editor.selection.size === 0) return noChange('请先选中要定义成块的图元')
      let name = null
      if (typeof ctx.ui?.prompt === 'function') {
        name = await ctx.ui.prompt({
          title: '创建块',
          label: '块名',
          value: `块${(ctx.api?.blocks?.() ?? []).length + 1}`,
        })
        if (name === null) return noChange('已取消')
      }
      const result = ctx.api?.createBlock?.(name)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '创建块失败')
    },
  },
  'cmd:blockInsert': {
    label: '插入块',
    hint: '先点插入点，再选块名（块定义来自本图）',
    icon: 'blockInsert',
    tab: 'manage',
    group: 'block',
    kind: 'immediate',
    run(ctx) {
      const available = ctx.api?.blocks?.() ?? []
      if (available.length === 0) {
        return noChange('还没有块定义：先选中图元用「创建块」')
      }
      ctx.startTool?.('blockInsert')
      return ok('点击插入点…')
    },
  },
  // 点序命令：点一次插入点后，弹块名选择并落一个真实 INSERT。
  'tool:blockInsert': {
    label: '插入块',
    hint: '指定块插入点',
    icon: 'blockInsert',
    tab: 'manage',
    group: 'block',
    // 点序实现：功能区按钮走 `cmd:blockInsert`，这条只由它启动，不再重复出现。
    hidden: true,
    kind: 'points',
    points: 1,
    async run(ctx, points) {
      const available = ctx.api?.blocks?.() ?? []
      if (available.length === 0) return noChange('还没有块定义：先选中图元用「创建块」')
      const [x, y] = points?.[0] ?? []
      if (!Number.isFinite(x) || !Number.isFinite(y)) return noChange('没有有效的插入点')
      let name = available[0].name
      if (typeof ctx.ui?.prompt === 'function') {
        const value = await ctx.ui.prompt({
          title: '插入块',
          label: '块名',
          message: `已有：${available.map((block) => block.name).join('、')}`,
          value: name,
        })
        if (value === null) return noChange('已取消')
        name = value
      }
      const result = ctx.api?.insertBlock?.(name, x, y)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '插入块失败')
    },
  },
  'cmd:blockManager': {
    label: '块管理器',
    hint: '列出块定义与插入次数：插入/重命名/删除/重建/清理匿名块',
    icon: 'blockManager',
    tab: 'manage',
    group: 'block',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openBlockManager?.() === false
        ? noChange('当前宿主没有对话框能力')
        : ok('已打开块管理器')
    },
  },
  // 2D-B：大图按 top-level 打开后，块定义不在文档里。这里只负责打开
  // 块管理器的「未加载的块」区域；真正的加载按钮在对话框里（一次撤销）。
  'cmd:loadBlocks': {
    label: '加载缺失块',
    hint: '按需加载未展开的块定义（top-level / none 打开后可用）',
    icon: 'blockManager',
    tab: 'manage',
    group: 'block',
    kind: 'immediate',
    run(ctx) {
      const missing = ctx.api?.missingBlocks?.() ?? []
      if (missing.length === 0) {
        return noChange('没有未加载的块：当前图纸的块定义都在文档里')
      }
      const opened = ctx.ui?.openBlockManager?.('missing')
      if (opened === false) return noChange('当前宿主没有对话框能力')
      const names = missing.slice(0, 5).map((row) => row.name).join('、')
      return ok(
        `有 ${missing.length} 个块未加载（${names}${missing.length > 5 ? '…' : ''}）：` +
          '在块管理器里加载单个或全部',
      )
    },
  },
  'cmd:blockEdit': {
    label: '编辑块',
    hint: '隔离编辑选中插入的块定义；保存后全部插入联动更新',
    icon: 'blockEdit',
    tab: 'manage',
    group: 'block',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.editSelectedBlock?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '进入块编辑失败')
    },
  },
  // 块编辑条上的两个动作；命令栏也可直接输入 `cmd:blockEditSave` / `cmd:blockEditCancel`。
  'cmd:blockEditSave': {
    label: '保存块编辑',
    hint: '把当前块定义保存，并联动刷新全部插入（一次撤销）',
    icon: 'blockEditSave',
    tab: 'manage',
    group: 'block',
    hidden: true,
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.saveBlockEdit?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '保存块编辑失败')
    },
  },
  'cmd:blockEditCancel': {
    label: '取消块编辑',
    hint: '放弃本次块编辑（文档不变）',
    icon: 'blockEditCancel',
    tab: 'manage',
    group: 'block',
    hidden: true,
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.cancelBlockEdit?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '取消块编辑失败')
    },
  },

  // ── 编组（当前会话的选择集） ───────────────────────────────
  'cmd:groupCreate': {
    label: '创建编组',
    hint: '把选中图元设为一个编组',
    icon: 'groupCreate',
    tab: 'manage',
    group: 'group',
    kind: 'immediate',
    async run(ctx) {
      if (ctx.editor.selection.size === 0) return noChange('请先选中要编组的图元')
      let name = null
      if (typeof ctx.ui?.prompt === 'function') {
        name = await ctx.ui.prompt({
          title: '创建编组',
          label: '编组名',
          value: `编组${(ctx.api?.groups?.() ?? []).length + 1}`,
        })
        if (name === null) return noChange('已取消')
      }
      const result = ctx.api?.createGroup?.(name)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '创建编组失败')
    },
  },
  'cmd:groupSelect': {
    label: '选择编组',
    hint: '按名称选择整个编组',
    icon: 'groupSelect',
    tab: 'manage',
    group: 'group',
    kind: 'immediate',
    async run(ctx) {
      const groups = ctx.api?.groups?.() ?? []
      if (groups.length === 0) return noChange('还没有编组；先选中图元再创建编组')
      let name = groups[0].name
      if (typeof ctx.ui?.prompt === 'function') {
        const value = await ctx.ui.prompt({
          title: '选择编组',
          label: '编组名',
          message: `已有：${groups.map((group) => group.name).join('、')}`,
          value: name,
        })
        if (value === null) return noChange('已取消')
        name = value
      }
      const result = ctx.api?.selectGroup?.(name)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '选择编组失败')
    },
  },
  'cmd:groupUngroup': {
    label: '解除编组',
    hint: '删除编组（图元不变）',
    icon: 'groupUngroup',
    tab: 'manage',
    group: 'group',
    kind: 'immediate',
    async run(ctx) {
      const groups = ctx.api?.groups?.() ?? []
      if (groups.length === 0) return noChange('还没有编组')
      let name = groups[0].name
      if (typeof ctx.ui?.prompt === 'function') {
        const value = await ctx.ui.prompt({
          title: '解除编组',
          label: '编组名',
          message: `已有：${groups.map((group) => group.name).join('、')}`,
          value: name,
        })
        if (value === null) return noChange('已取消')
        name = value
      }
      const result = ctx.api?.ungroup?.(name)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '解除编组失败')
    },
  },
  'cmd:groupManager': {
    label: '编组管理器',
    hint: '列出编组并选择/解除',
    icon: 'groupManager',
    tab: 'manage',
    group: 'group',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openGroupManager?.() === false
        ? noChange('当前宿主没有对话框能力')
        : ok('已打开编组管理器')
    },
  },

  // ── 特性 ───────────────────────────────────────────────────
  'cmd:properties': {
    label: '特性面板',
    hint: '打开右栏图元属性',
    icon: 'properties',
    tab: 'home',
    group: 'property',
    kind: 'immediate',
    run(ctx) {
      const opened = ctx.ui?.openPanel?.('bio-plugin-cad.properties')
      return opened === false
        ? noChange('当前宿主没有面板切换能力；属性在右栏「图元属性」面板')
        : ok('已打开特性面板')
    },
  },
  'cmd:matchProperties': {
    label: '特性匹配',
    hint: '把第一个选中图元的图层复制给其余选中',
    icon: 'matchProperties',
    tab: 'home',
    group: 'property',
    kind: 'immediate',
    run(ctx) {
      const selected = ctx.editor.selectedEntities()
      if (selected.length < 2) return noChange('请至少选中两个图元（第一个是源）')
      const layer = selected[0]?.layer
      if (typeof layer !== 'string') return noChange('源图元没有图层')
      const result = ctx.api?.setSelectedLayer?.(layer)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '特性匹配失败')
    },
  },

  // ── 剪贴板（当前会话的内存剪贴板） ─────────────────────────
  'cmd:clipboardCopy': {
    label: '复制',
    hint: '复制选中图元（Ctrl+C）',
    icon: 'copy',
    tab: 'home',
    group: 'clipboard',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.clipboardCopy?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '没有可复制的图元')
    },
  },
  'cmd:clipboardCut': {
    label: '剪切',
    hint: '剪切选中图元（Ctrl+X）',
    icon: 'clone',
    tab: 'home',
    group: 'clipboard',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.clipboardCut?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '没有可剪切的图元')
    },
  },
  'cmd:clipboardPaste': {
    label: '粘贴',
    hint: '以偏移粘贴剪贴板内容（Ctrl+V）',
    icon: 'paste',
    tab: 'home',
    group: 'clipboard',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.clipboardPaste?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '剪贴板为空')
    },
  },

  // ── 视图 ───────────────────────────────────────────────────
  'cmd:grid': {
    label: '栅格',
    hint: 'F7：显示/隐藏栅格',
    icon: 'grid',
    tab: 'home',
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
    tab: 'home',
    group: 'view',
    kind: 'immediate',
    run(ctx) {
      ctx.fit()
      return ok('已适应窗口')
    },
  },

  // ── 注释：标注 / 文字 / 引线 ───────────────────────────────
  'tool:dimLinear': {
    label: '线性标注',
    hint: '两条尺寸界线原点 → 尺寸线位置',
    icon: 'dimLinear',
    tab: 'annotate',
    group: 'dim',
    kind: 'session',
  },
  'tool:dimAligned': {
    label: '对齐标注',
    hint: '两条尺寸界线原点 → 尺寸线位置（平行于两点连线）',
    icon: 'dimAligned',
    tab: 'annotate',
    group: 'dim',
    kind: 'session',
  },
  'tool:dimRadius': {
    label: '半径标注',
    hint: '点击圆或圆弧',
    icon: 'dimRadius',
    tab: 'annotate',
    group: 'dim',
    kind: 'pointer',
    run(ctx, world) {
      const entity = entityUnder(ctx, world)
      if (entity === null) return noChange('没点到圆或圆弧')
      if (entity.kind !== 'circle' && entity.kind !== 'arc') {
        return noChange('半径标注只支持圆/圆弧；请点击圆或圆弧')
      }
      const [cx, cy, radius] = entity.points
      const styles = ctx.api?.currentStyles?.() ?? {}
      const entities = buildRadiusDimension({
        center: [cx, cy],
        radius,
        point: [world.x, world.y],
        layer: annotationLayerOf(ctx),
        textStyle: styles.textStyle,
        textHeight: styles.textHeight,
      })
      const ids = ctx.editor.addEntities(entities, '半径标注')
      return ids.length > 0 ? ok(`已标注半径 R${Math.round(radius)}`) : noChange('无法生成半径标注')
    },
  },
  'tool:dimDiameter': {
    label: '直径标注',
    hint: '点击圆或圆弧',
    icon: 'dimDiameter',
    tab: 'annotate',
    group: 'dim',
    kind: 'pointer',
    run(ctx, world) {
      const entity = entityUnder(ctx, world)
      if (entity === null) return noChange('没点到圆或圆弧')
      if (entity.kind !== 'circle' && entity.kind !== 'arc') {
        return noChange('直径标注只支持圆/圆弧；请点击圆或圆弧')
      }
      const [cx, cy, radius] = entity.points
      const styles = ctx.api?.currentStyles?.() ?? {}
      const entities = buildDiameterDimension({
        center: [cx, cy],
        radius,
        point: [world.x, world.y],
        layer: annotationLayerOf(ctx),
        textStyle: styles.textStyle,
        textHeight: styles.textHeight,
      })
      const ids = ctx.editor.addEntities(entities, '直径标注')
      return ids.length > 0 ? ok(`已标注直径 Ø${Math.round(radius * 2)}`) : noChange('无法生成直径标注')
    },
  },
  'tool:dimAngular': {
    label: '角度标注',
    hint: '顶点 → 两条边的方向点',
    icon: 'dimAngular',
    tab: 'annotate',
    group: 'dim',
    kind: 'session',
  },
  'cmd:dimStyleManager': {
    label: '标注样式',
    hint: '打开标注样式管理器（新建/重命名/删除/参数/设为当前）',
    icon: 'dimStyle',
    tab: 'annotate',
    group: 'dim',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openDimStyleManager?.() === false
        ? noChange('当前宿主没有对话框能力')
        : ok('已打开标注样式管理器')
    },
  },
  'cmd:dimStyleCurrent': {
    label: '当前标注样式',
    hint: '下拉选择当前标注样式（选中即生效，不弹阻塞对话框）',
    icon: 'dimStyleCurrent',
    tab: 'annotate',
    group: 'dim',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openDimStyleCurrent?.() === false
        ? noChange('当前宿主没有弹出层能力')
        : ok('已打开当前标注样式下拉')
    },
  },
  'cmd:textStyleManager': {
    label: '文字样式',
    hint: '打开文字样式管理器（字体/高度/宽高比/倾斜）',
    icon: 'textStyle',
    tab: 'annotate',
    group: 'text',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openTextStyleManager?.() === false
        ? noChange('当前宿主没有对话框能力')
        : ok('已打开文字样式管理器')
    },
  },
  'cmd:textStyleCurrent': {
    label: '当前文字样式',
    hint: '下拉选择当前文字样式（新文字使用它）',
    icon: 'textStyleCurrent',
    tab: 'annotate',
    group: 'text',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openTextStyleCurrent?.() === false
        ? noChange('当前宿主没有弹出层能力')
        : ok('已打开当前文字样式下拉')
    },
  },
  'tool:text': {
    label: '单行文字',
    hint: '点插入点 → 输入文字 → 回车',
    icon: 'text',
    tab: 'annotate',
    group: 'text',
    kind: 'session',
  },
  'tool:leader': {
    label: '引线标注',
    hint: '起点 → 转折点 → 文字位置 → 输入文字',
    icon: 'leader',
    tab: 'annotate',
    group: 'leader',
    kind: 'session',
  },

  // ── 布局 / 视口 / 空间 ─────────────────────────────────────
  'cmd:layoutNew': {
    label: '新建布局',
    hint: '创建布局页并切换过去',
    icon: 'layoutNew',
    tab: 'layout',
    group: 'layout',
    kind: 'immediate',
    async run(ctx) {
      let name = null
      if (typeof ctx.ui?.prompt === 'function') {
        name = await ctx.ui.prompt({ title: '新建布局', label: '布局名' })
        if (name === null) return noChange('已取消')
      }
      const result = ctx.api?.createLayout?.(name)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '新建布局失败')
    },
  },
  'cmd:layoutRename': {
    label: '重命名布局',
    hint: '重命名当前布局',
    icon: 'layoutRename',
    tab: 'layout',
    group: 'layout',
    kind: 'immediate',
    async run(ctx) {
      const state = ctx.api?.layoutState?.()
      if (state?.layout === null || state?.layout === undefined) return noChange('当前不在布局空间')
      if (typeof ctx.ui?.prompt !== 'function') return noChange('当前宿主没有输入对话框')
      const value = await ctx.ui.prompt({
        title: '重命名布局',
        label: '布局名',
        value: state.layout.name,
      })
      if (value === null) return noChange('已取消')
      const result = ctx.api?.renameLayout?.(state.layout.id, value)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '重命名失败')
    },
  },
  'cmd:layoutDelete': {
    label: '删除布局',
    hint: '删除当前布局（不可撤销）',
    icon: 'layoutDelete',
    tab: 'layout',
    group: 'layout',
    kind: 'immediate',
    run(ctx) {
      const state = ctx.api?.layoutState?.()
      if (state?.layout === null || state?.layout === undefined) return noChange('当前不在布局空间')
      const result = ctx.api?.deleteLayout?.(state.layout.id)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '删除布局失败')
    },
  },
  'cmd:layoutManager': {
    label: '布局管理器',
    hint: '布局与视口的增删查改',
    icon: 'layoutManager',
    tab: 'layout',
    group: 'layout',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openLayoutManager?.() === false
        ? noChange('当前宿主没有对话框能力')
        : ok('已打开布局管理器')
    },
  },
  'cmd:layoutExport': {
    label: '导出布局',
    hint: '把布局与视口真实写入 DXF 并下载',
    icon: 'export',
    tab: 'layout',
    group: 'layout',
    kind: 'immediate',
    async run(ctx) {
      const result = await ctx.api?.exportLayout?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '导出布局失败')
    },
  },
  'cmd:viewportNew': {
    label: '新建视口',
    hint: '在当前布局新建一个视口',
    icon: 'viewportNew',
    tab: 'layout',
    group: 'viewport',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.createViewport?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '新建视口失败')
    },
  },
  'cmd:viewportDelete': {
    label: '删除视口',
    hint: '删除选中的视口',
    icon: 'viewportDelete',
    tab: 'layout',
    group: 'viewport',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.deleteViewport?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '删除视口失败')
    },
  },
  'cmd:viewportScale': {
    label: '视口比例',
    hint: '设置选中视口的比例（1:100 或 0.01）',
    icon: 'viewportScale',
    tab: 'layout',
    group: 'viewport',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.ui?.promptViewportScale?.()
      return result === false
        ? noChange('当前宿主没有输入对话框')
        : ok('已打开视口比例设置')
    },
  },
  'cmd:viewportFit': {
    label: '视口适应',
    hint: '按模型范围重新计算选中视口的比例与中心',
    icon: 'viewportFit',
    tab: 'layout',
    group: 'viewport',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.fitViewport?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '视口适应失败')
    },
  },
  'cmd:spaceModel': {
    label: '模型空间',
    hint: '切换到模型空间编辑几何',
    icon: 'spaceModel',
    tab: 'layout',
    group: 'space',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.setSpace?.('model')
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '切换空间失败')
    },
  },
  'cmd:spaceLayout': {
    label: '布局空间',
    hint: '切换到当前布局页（只读模型几何）',
    icon: 'spaceLayout',
    tab: 'layout',
    group: 'space',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.toggleSpace?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '切换空间失败')
    },
  },
  'cmd:spaceToggle': {
    label: '空间切换',
    hint: '在模型空间与布局空间之间切换',
    icon: 'spaceToggle',
    tab: 'layout',
    group: 'space',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.toggleSpace?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '切换空间失败')
    },
  },

  // ── 文件 / 外部参照 ────────────────────────────────────────
  'cmd:fileOpen': {
    label: '打开',
    hint: '从图纸目录打开 DXF/DWG（替换当前图纸；DWG 只读）',
    icon: 'open',
    tab: 'file',
    group: 'file',
    kind: 'immediate',
    size: 'small',
    run(ctx) {
      return ctx.ui?.openFileOpen?.() === false
        ? noChange('当前宿主没有对话框能力')
        : ok('已打开「打开图纸」窗口')
    },
  },
  'cmd:fileSave': {
    label: '保存',
    hint: '保存到当前文件（Ctrl+S）',
    icon: 'save',
    tab: 'file',
    group: 'file',
    kind: 'immediate',
    size: 'small',
    async run(ctx) {
      const result = await ctx.api?.saveFile?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '保存失败')
    },
  },
  'cmd:fileSaveAs': {
    label: '另存为',
    hint: '保存为新文件并返回真实路径',
    icon: 'saveAs',
    tab: 'file',
    group: 'file',
    kind: 'immediate',
    size: 'small',
    run(ctx) {
      return ctx.ui?.openSaveAs?.() === false
        ? noChange('当前宿主没有对话框能力')
        : ok('已打开「另存为」窗口')
    },
  },
  'cmd:export': {
    label: '导出 DXF',
    hint: '下载当前图纸为 DXF 文件',
    icon: 'export',
    tab: 'file',
    group: 'io',
    kind: 'immediate',
    size: 'small',
    async run(ctx) {
      return ctx.exportDxf()
    },
  },
  'cmd:xrefAttach': {
    label: '附着参照',
    hint: '把一张 DXF/DWG 作为外部参照读入（DWG 只读）',
    icon: 'xrefAttach',
    tab: 'manage',
    group: 'xref',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openXrefAttach?.() === false
        ? noChange('当前宿主没有对话框能力')
        : ok('已打开「附着外部参照」窗口')
    },
  },
  'cmd:xrefManage': {
    label: '参照管理',
    hint: '重载/卸载/绑定/移除外部参照',
    icon: 'xrefManage',
    tab: 'manage',
    group: 'xref',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openXrefManager?.() === false
        ? noChange('当前宿主没有对话框能力')
        : ok('已打开外部参照管理器')
    },
  },
  'cmd:xrefReload': {
    label: '重载参照',
    hint: '重新读取全部外部参照文件',
    icon: 'xrefReload',
    tab: 'manage',
    group: 'xref',
    kind: 'immediate',
    async run(ctx) {
      const result = await ctx.api?.reloadAllXrefs?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '重载参照失败')
    },
  },
  'cmd:xrefUnload': {
    label: '卸载参照',
    hint: '隐藏全部外部参照（不删文件）',
    icon: 'xrefUnload',
    tab: 'manage',
    group: 'xref',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.setAllXrefsVisible?.(false)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? '卸载参照失败')
    },
  },

  // ── 捕捉 / 正交（状态栏开关；保留注册表供右键菜单、命令栏、AI 工具） ──
  'cmd:osnap': {
    label: '对象捕捉',
    hint: 'F3：打开/关闭全部捕捉',
    icon: 'osnap',
    tab: 'home',
    group: 'snap',
    kind: 'toggle',
    hidden: true,
    get: (ctx) => ctx.snapEnabled,
    set: (ctx, value) => {
      ctx.snapEnabled = value
    },
  },
  'snap:endpoint': {
    label: '端点',
    hint: '捕捉线段端点、顶点',
    icon: 'snapEndpoint',
    tab: 'home',
    group: 'snap',
    kind: 'toggle',
    hidden: true,
    get: (ctx) => ctx.snapOptions.endpoint,
    set: (ctx, value) => {
      ctx.snapOptions.endpoint = value
    },
  },
  'snap:midpoint': {
    label: '中点',
    hint: '捕捉线段与多段线中点',
    icon: 'snapMidpoint',
    tab: 'home',
    group: 'snap',
    kind: 'toggle',
    hidden: true,
    get: (ctx) => ctx.snapOptions.midpoint,
    set: (ctx, value) => {
      ctx.snapOptions.midpoint = value
    },
  },
  'snap:intersection': {
    label: '交点',
    hint: '捕捉两图元的交点',
    icon: 'snapIntersection',
    tab: 'home',
    group: 'snap',
    kind: 'toggle',
    hidden: true,
    get: (ctx) => ctx.snapOptions.intersection,
    set: (ctx, value) => {
      ctx.snapOptions.intersection = value
    },
  },
  'snap:center': {
    label: '圆心',
    hint: '捕捉圆/弧的圆心',
    icon: 'snapCenter',
    tab: 'home',
    group: 'snap',
    kind: 'toggle',
    hidden: true,
    get: (ctx) => ctx.snapOptions.center,
    set: (ctx, value) => {
      ctx.snapOptions.center = value
    },
  },
  'snap:quadrant': {
    label: '象限点',
    hint: '捕捉圆/弧的 0/90/180/270°',
    icon: 'snapQuadrant',
    tab: 'home',
    group: 'snap',
    kind: 'toggle',
    hidden: true,
    get: (ctx) => ctx.snapOptions.quadrant,
    set: (ctx, value) => {
      ctx.snapOptions.quadrant = value
    },
  },
  'snap:perpendicular': {
    label: '垂足',
    hint: '从上一个点作垂线（需先有一个点）',
    icon: 'snapPerpendicular',
    tab: 'home',
    group: 'snap',
    kind: 'toggle',
    hidden: true,
    get: (ctx) => ctx.snapOptions.perpendicular,
    set: (ctx, value) => {
      ctx.snapOptions.perpendicular = value
    },
  },
  'snap:tangent': {
    label: '切点',
    hint: '从上一个点作切线（圆外一点）',
    icon: 'snapTangent',
    tab: 'home',
    group: 'snap',
    kind: 'toggle',
    hidden: true,
    get: (ctx) => ctx.snapOptions.tangent,
    set: (ctx, value) => {
      ctx.snapOptions.tangent = value
    },
  },
  'snap:nearest': {
    label: '最近点',
    hint: '捕捉图元上离光标最近的点（默认关）',
    icon: 'snapNearest',
    tab: 'home',
    group: 'snap',
    kind: 'toggle',
    hidden: true,
    get: (ctx) => ctx.snapOptions.nearest,
    set: (ctx, value) => {
      ctx.snapOptions.nearest = value
    },
  },
  'cmd:ortho': {
    label: '正交',
    hint: 'F8：从上一个点起只走水平/垂直',
    icon: 'ortho',
    tab: 'home',
    group: 'snap',
    kind: 'toggle',
    hidden: true,
    get: (ctx) => ctx.orthoEnabled,
    set: (ctx, value) => {
      ctx.orthoEnabled = value
    },
  },
}

/** 图元命中（返回实体而不是 id；标注命令要看 kind）。 */
function entityUnder(ctx, world) {
  const id = ctx.editor.hitTest(world.x, world.y, hitTolerance(ctx))
  if (id === null) return null
  return ctx.editor.entities.find((entity) => entity.id === id) ?? null
}

/** 标注图层：优先用「标注」层，没有就退回当前层（不偷偷新建层）。 */
function annotationLayerOf(ctx) {
  return ctx.api?.layers?.()?.layers?.some((layer) => layer.name === '标注')
    ? '标注'
    : ctx.editor.inkLayer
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

/**
 * 由注册表派生功能区页签与分组。
 *
 * 返回数组顺序 = 页签顺序；每个按钮带 `id`（原命令 id）。`hidden` 条目
 * （捕捉/正交）不出现在按钮里，但仍然在注册表里。
 */
export function buildRibbonTabs() {
  const tabs = [...RIBBON_TABS].sort((left, right) => left.order - right.order)
  return tabs.map((tab) => ({
    id: tab.id,
    label: tab.label,
    order: tab.order,
    groups: tab.groups
      .map((group) => ({
        id: group.id,
        label: group.label,
        buttons: Object.entries(COMMANDS)
          .filter(([, entry]) => entry.tab === tab.id && entry.group === group.id)
          .filter(([, entry]) => entry.hidden !== true)
          .map(([id, entry]) => ({
            id,
            label: entry.label,
            icon: entry.icon,
            hint: entry.hint,
            ...(entry.kind === 'toggle' ? { toggle: true } : {}),
            ...(entry.unavailable !== undefined ? { unavailable: entry.unavailable } : {}),
          })),
      }))
      .filter((group) => group.buttons.length > 0),
  }))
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

// 标注构造器在这里 re-export：命令层与 AI 工具层共用同一份几何，
// 避免"界面标注"与"AI 标注"各写一套导致结果不同。
export {
  ANNOTATION_LAYER,
  buildAngularDimension,
  buildDiameterDimension,
  buildLeader,
  buildLinearDimension,
  buildRadiusDimension,
  buildText,
  formatMeasurement,
} from './annotate.js'
