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
import { ANNOTATION_LAYER, buildDiameterDimension, buildRadiusDimension } from './annotate.js'
import { t } from './i18n.js'

/** 页签定义（顺序即功能区顺序；`file` 是平台文件页，插件只往里加按钮）。 */
export const RIBBON_TABS = [
  {
    id: 'home',
    get label() { return t("cad.commands.home") },
    order: 10,
    groups: [
      { id: 'draw', get label() { return t("cad.commands.draw") } },
      { id: 'modify', get label() { return t("cad.commands.modify") } },
      { id: 'property', get label() { return t("cad.commands.properties") } },
      { id: 'clipboard', get label() { return t("cad.commands.clipboard") } },
      { id: 'view', get label() { return t("cad.commands.view") } },
    ],
  },
  {
    id: 'manage',
    get label() { return t("cad.commands.manage") },
    order: 15,
    groups: [
      { id: 'layer', get label() { return t("cad.commands.layer") } },
      { id: 'group', get label() { return t("cad.commands.group") } },
      { id: 'block', get label() { return t("cad.commands.blocks") } },
      { id: 'xref', get label() { return t("cad.commands.xref") } },
    ],
  },
  {
    id: 'layout',
    get label() { return t("cad.commands.layout") },
    order: 18,
    groups: [
      { id: 'layout', get label() { return t("cad.commands.layout") } },
      { id: 'viewport', get label() { return t("cad.commands.viewport") } },
      { id: 'space', get label() { return t("cad.commands.space") } },
    ],
  },
  {
    id: 'annotate',
    get label() { return t("cad.commands.annotate") },
    order: 19,
    groups: [
      { id: 'dim', get label() { return t("cad.commands.dimension") } },
      { id: 'text', get label() { return t("cad.commands.text") } },
      { id: 'leader', get label() { return t("cad.commands.leader") } },
    ],
  },
  {
    id: 'file',
    get label() { return t("cad.commands.file") },
    order: 5,
    groups: [
      { id: 'file', get label() { return t("cad.commands.file") } },
      { id: 'io', get label() { return t("cad.commands.import-export") } },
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
  if (result.changed) return result.message ?? t("cad.commands.completed")
  return result.reason ?? result.hint ?? t("cad.commands.not-executed")
}

/** 删除选中图元（`cmd:delete` 与 Verb-Noun `tool:erase` 共用）。 */
function deleteSelection(ctx) {
  const count = ctx.editor.deleteSelected()
  return count > 0 ? ok(t("cad.commands.p0-entities-deleted", { p0: String(count) })) : noChange(t("cad.commands.no-entity-selected"))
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
    return ok(`${total > 0 ? t("cad.commands.the-p0-segment-has-been-exploded", { p0: String(total) }) : ''}${blockResult.message}`)
  }
  if (total > 0) return ok(t("cad.commands.exploded-segment-p0", { p0: String(total) }))
  return noChange(blockResult?.message ?? t("cad.commands.select-a-polyline-or-block-insert-first"))
}

/** 按当前参数阵列选中图元（旧 `cmd:array` 与 `tool:array` 回退共用）。 */
function arraySelectionByParams(ctx) {
  if (ctx.editor.selection.size === 0) return noChange(t("cad.commands.select-objects-to-array-first"))
  const ids = ctx.editor.arraySelected(
    ctx.params.arrayRows,
    ctx.params.arrayCols,
    ctx.params.arrayStepX,
    ctx.params.arrayStepY,
  )
  return ids.length > 0
    ? ok(t("cad.commands.arrayed-p0-p1-generating-p2-copies", { p0: String(ctx.params.arrayRows), p1: String(ctx.params.arrayCols), p2: String(ids.length) }))
    : noChange(t("cad.commands.array-parameters-are-not-copied-the-rows-and-col"))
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
  'tool:point': { get label() { return t("cad.commands.point") }, get hint() { return t("cad.commands.specify-point") }, icon: 'point', tab: 'home', group: 'draw', kind: 'session' },
  'tool:line': { get label() { return t("cad.commands.line") }, get hint() { return t("cad.commands.specify-start-and-end-points") }, icon: 'line', tab: 'home', group: 'draw', kind: 'session' },
  'tool:circle': { get label() { return t("cad.commands.circle") }, get hint() { return t("cad.commands.specify-center-and-radius") }, icon: 'circle', tab: 'home', group: 'draw', kind: 'session' },
  'tool:arc': { get label() { return t("cad.commands.arc") }, get hint() { return t("cad.commands.starting-point-point-on-arc-end-point") }, icon: 'arc', tab: 'home', group: 'draw', kind: 'session' },
  'tool:rectangle': {
    get label() { return t("cad.commands.rectangle") },
    get hint() { return t("cad.commands.specify-opposite-corners") },
    icon: 'rectangle',
    tab: 'home',
    group: 'draw',
    kind: 'session',
  },
  'tool:polyline': {
    get label() { return t("cad.commands.polyline") },
    get hint() { return t("cad.commands.click-continuously-and-press-enter-to-end") },
    icon: 'polyline',
    tab: 'home',
    group: 'draw',
    kind: 'session',
  },

  // ── 编辑 / 修改（AutoCAD 的「修改」组） ─────────────────────
  'tool:select': { get label() { return t("cad.commands.select") }, get hint() { return t("cad.commands.click-or-window-select-entities") }, icon: 'select', tab: 'home', group: 'modify', kind: 'select' },
  'tool:break': {
    get label() { return t("cad.commands.break") },
    get hint() { return t("cad.commands.two-point-interruption-only-interrupt-the-same-p") },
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
      if (first === null && second === null) return noChange(t("cad.commands.the-breakpoint-does-not-fall-on-the-entity"))
      if (first !== null && first === second) {
        const result = ctx.editor.breakBetween(first, ax, ay, bx, by)
        return result.changed
          ? ok(result.pieces > 0 ? t("cad.commands.interrupted-segment-p0-retained", { p0: String(result.pieces) }) : t("cad.commands.the-entire-segment-between-two-points-has-been-d"))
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
      return pieces > 0 ? ok(t("cad.commands.interrupted-segment-p0-retained", { p0: String(pieces) })) : noChange(reason ?? t("cad.commands.cannot-break-here"))
    },
  },
  'tool:trim': {
    get label() { return t("cad.commands.trim") },
    get hint() { return t("cad.commands.click-on-the-paragraph-you-want-to-delete") },
    icon: 'trim',
    tab: 'home',
    group: 'modify',
    kind: 'pointer',
    run(ctx, world) {
      const id = ctx.editor.hitTest(world.x, world.y, hitTolerance(ctx))
      if (id === null) return noChange(t("cad.commands.no-entity-clicked"))
      const result = ctx.editor.trim(id, world.x, world.y, boundaryEntities(ctx, id))
      return result.changed ? ok(t("cad.commands.trimmed-retaining-segment-p0", { p0: String(result.pieces) })) : noChange(result.reason)
    },
  },
  'tool:extend': {
    get label() { return t("cad.commands.extend") },
    get hint() { return t("cad.commands.click-close-to-the-end-to-be-extended") },
    icon: 'extend',
    tab: 'home',
    group: 'modify',
    kind: 'pointer',
    run(ctx, world) {
      const id = ctx.editor.hitTest(world.x, world.y, hitTolerance(ctx))
      if (id === null) return noChange(t("cad.commands.no-entity-clicked"))
      const result = ctx.editor.extend(id, world.x, world.y, boundaryEntities(ctx, id))
      return result.changed ? ok(t("cad.commands.extended-to-nearest-boundary")) : noChange(result.reason)
    },
  },
  'tool:fillet': {
    get label() { return t("cad.commands.fillet") },
    get hint() { return t("cad.commands.click-two-lines-in-turn-the-radius-comes-from-th") },
    icon: 'fillet',
    tab: 'home',
    group: 'modify',
    kind: 'pointer',
    run(ctx, world) {
      const id = ctx.editor.hitTest(world.x, world.y, hitTolerance(ctx))
      if (id === null) return noChange(t("cad.commands.click-a-line"))
      if (ctx.pending.id === null) {
        ctx.pending.id = id
        return hint(t("cad.commands.the-first-line-is-selected-then-click-on-the-sec"))
      }
      if (ctx.pending.id === id) return noChange(t("cad.commands.cannot-select-the-same-line-twice"))
      const first = ctx.pending.id
      ctx.pending.id = null
      const result = ctx.editor.fillet(first, id, ctx.params.filletRadius)
      return result.changed ? ok(t("cad.commands.corners-rounded-r-p0", { p0: String(ctx.params.filletRadius) })) : noChange(result.reason)
    },
  },
  'tool:chamfer': {
    get label() { return t("cad.commands.chamfer") },
    get hint() { return t("cad.commands.click-two-lines-in-turn-the-distance-comes-from") },
    icon: 'chamfer',
    tab: 'home',
    group: 'modify',
    kind: 'pointer',
    run(ctx, world) {
      const id = ctx.editor.hitTest(world.x, world.y, hitTolerance(ctx))
      if (id === null) return noChange(t("cad.commands.click-a-line"))
      if (ctx.pending.id === null) {
        ctx.pending.id = id
        return hint(t("cad.commands.the-first-line-is-selected-then-click-on-the-sec"))
      }
      if (ctx.pending.id === id) return noChange(t("cad.commands.cannot-select-the-same-line-twice"))
      const first = ctx.pending.id
      ctx.pending.id = null
      const result = ctx.editor.chamfer(first, id, ctx.params.chamferDistance)
      return result.changed ? ok(t("cad.commands.beveled-p0", { p0: String(ctx.params.chamferDistance) })) : noChange(result.reason)
    },
  },
  'cmd:delete': {
    get label() { return t("cad.commands.delete") },
    get hint() { return t("cad.commands.delete-2") },
    icon: 'delete',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    run: deleteSelection,
  },
  'cmd:explode': {
    get label() { return t("cad.commands.explode") },
    icon: 'explode',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    get hint() { return t("cad.commands.explode-the-selected-polyline-into-lines-insert") },
    run: explodeSelection,
  },
  'cmd:undo': {
    get label() { return t("cad.commands.undo") },
    get hint() { return t("cad.commands.undo-ctrl-z") },
    icon: 'undo',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    run(ctx) {
      return ctx.editor.undo() ? ok(t("cad.commands.undone")) : noChange(t("cad.commands.nothing-to-undo"))
    },
  },
  'cmd:redo': {
    get label() { return t("cad.commands.redo") },
    get hint() { return t("cad.commands.redo-ctrl-shift-z") },
    icon: 'redo',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    run(ctx) {
      return ctx.editor.redo() ? ok(t("cad.commands.redone")) : noChange(t("cad.commands.nothing-to-redo"))
    },
  },

  // ── 变换（仍在「修改」组：AutoCAD 的移动/复制/旋转都在这里） ──
  'tool:move': {
    get label() { return t("cad.commands.move") },
    get hint() { return t("cad.commands.base-point-target-point-selected-first") },
    icon: 'move',
    tab: 'home',
    group: 'modify',
    kind: 'points',
    points: 2,
    run(ctx, points) {
      if (ctx.editor.selection.size === 0) return noChange(t("cad.commands.select-an-object-first"))
      const [[ax, ay], [bx, by]] = points
      const moved = ctx.editor.moveSelected(bx - ax, by - ay)
      return moved > 0 ? ok(t("cad.commands.p0-entities-moved", { p0: String(moved) })) : noChange(t("cad.commands.no-movable-entities"))
    },
  },
  'tool:copy': {
    get label() { return t("cad.commands.copy") },
    get hint() { return t("cad.commands.base-point-target-point-selected-first") },
    icon: 'copy',
    tab: 'home',
    group: 'modify',
    kind: 'points',
    points: 2,
    run(ctx, points) {
      if (ctx.editor.selection.size === 0) return noChange(t("cad.commands.select-an-object-first"))
      const [[ax, ay], [bx, by]] = points
      const ids = ctx.editor.copySelected(bx - ax, by - ay)
      return ids.length > 0 ? ok(t("cad.commands.p0-entities-copied", { p0: String(ids.length) })) : noChange(t("cad.commands.no-entities-to-copy"))
    },
  },
  'tool:mirror': {
    get label() { return t("cad.commands.mirror") },
    get hint() { return t("cad.commands.point-two-points-of-the-mirror-axis-select-first") },
    icon: 'mirror',
    tab: 'home',
    group: 'modify',
    kind: 'points',
    points: 2,
    run(ctx, points) {
      if (ctx.editor.selection.size === 0) return noChange(t("cad.commands.select-an-object-first"))
      const [[ax, ay], [bx, by]] = points
      const ids = ctx.editor.mirrorSelected(ax, ay, bx, by)
      return ids.length > 0 ? ok(t("cad.commands.p0-entities-mirrored", { p0: String(ids.length) })) : noChange(t("cad.commands.mirror-axis-is-too-short-to-mirror"))
    },
  },
  'tool:rotate': {
    get label() { return t("cad.commands.rotate") },
    get hint() { return t("cad.commands.point-base-point-point-direction-selected-first") },
    icon: 'rotate',
    tab: 'home',
    group: 'modify',
    kind: 'points',
    points: 2,
    run(ctx, points) {
      if (ctx.editor.selection.size === 0) return noChange(t("cad.commands.select-an-object-first"))
      const [[ax, ay], [bx, by]] = points
      const angle = Math.atan2(by - ay, bx - ax)
      const rotated = ctx.editor.rotateSelected(ax, ay, angle)
      return rotated > 0
        ? ok(t("cad.commands.p0-entities-rotated-p1", { p0: String(rotated), p1: String(((angle * 180) / Math.PI).toFixed(1)) }))
        : noChange(t("cad.commands.no-entities-to-rotate"))
    },
  },
  'tool:scale': {
    get label() { return t("cad.commands.scale") },
    get hint() { return t("cad.commands.point-base-point-scale-comes-from-settings") },
    icon: 'scale',
    tab: 'home',
    group: 'modify',
    kind: 'points',
    points: 1,
    run(ctx, points) {
      if (ctx.editor.selection.size === 0) return noChange(t("cad.commands.select-an-object-first"))
      const [[ax, ay]] = points
      const scaled = ctx.editor.scaleSelected(ax, ay, ctx.params.scaleFactor)
      return scaled > 0
        ? ok(t("cad.commands.p0-entities-scaled-p1", { p0: String(scaled), p1: String(ctx.params.scaleFactor) }))
        : noChange(t("cad.commands.no-scalable-entities-scale-must-be-positive-and"))
    },
  },
  'tool:arrayPolar': {
    get label() { return t("cad.commands.polar-array") },
    get hint() { return t("cad.commands.point-the-center-of-the-circle-the-number-and-op") },
    icon: 'arrayPolar',
    tab: 'home',
    group: 'modify',
    kind: 'points',
    points: 1,
    run(ctx, points) {
      if (ctx.editor.selection.size === 0) return noChange(t("cad.commands.select-objects-to-array-first"))
      const [[cx, cy]] = points
      const ids = ctx.editor.arrayPolarSelected(
        cx,
        cy,
        ctx.params.polarCount,
        ctx.params.polarAngle,
      )
      return ids.length > 0
        ? ok(t("cad.commands.there-are-p0-circular-arrays-p1", { p0: String(ctx.params.polarCount), p1: String(ctx.params.polarAngle) }))
        : noChange(t("cad.commands.there-is-no-copy-of-the-circular-array-parameter"))
    },
  },
  'cmd:array': {
    get label() { return t("cad.commands.array") },
    get hint() { return t("cad.commands.array-according-to-the-set-rows-columns-and-spac") },
    icon: 'array',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    run: arraySelectionByParams,
  },
  // 命令行 Verb-Noun 入口走引导会话；功能区/右键/Delete 仍用上面的 cmd:*。
  'tool:erase': {
    get label() { return t("cad.commands.delete") },
    get hint() { return t("cad.commands.select-objects-to-delete-enter-to-confirm-esc-to") },
    icon: 'delete',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    hidden: true,
    run: deleteSelection,
  },
  'tool:explode': {
    get label() { return t("cad.commands.explode") },
    get hint() { return t("cad.commands.select-the-polyline-block-to-insert-and-explode") },
    icon: 'explode',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    hidden: true,
    run: explodeSelection,
  },
  'tool:array': {
    get label() { return t("cad.commands.array") },
    get hint() { return t("cad.commands.select-object-select-rectangle-ring-enter-parame") },
    icon: 'array',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    hidden: true,
    run: arraySelectionByParams,
  },
  'tool:divide': {
    get label() { return t("cad.commands.divide") },
    get hint() { return t("cad.commands.place-equal-points-according-to-the-set-number-o") },
    icon: 'divide',
    tab: 'home',
    group: 'modify',
    kind: 'pointer',
    run(ctx, world) {
      const id = ctx.editor.hitTest(world.x, world.y, hitTolerance(ctx))
      if (id === null) return noChange(t("cad.commands.please-click-on-the-entity-you-want-to-divide-eq"))
      const ids = ctx.editor.divideEntity(id, ctx.params.divideSegments)
      return ids.length > 0 ? ok(t("cad.commands.p0-aliquots-have-been-placed", { p0: String(ids.length) })) : noChange(t("cad.commands.there-is-no-divisible-length-at-this-position"))
    },
  },
  'tool:measure': {
    get label() { return t("cad.commands.measure") },
    get hint() { return t("cad.commands.place-equal-points-at-set-distances") },
    icon: 'measure',
    tab: 'home',
    group: 'modify',
    kind: 'pointer',
    run(ctx, world) {
      const id = ctx.editor.hitTest(world.x, world.y, hitTolerance(ctx))
      if (id === null) return noChange(t("cad.commands.please-click-on-the-entity-you-want-to-divide-eq"))
      const ids = ctx.editor.measureEntity(id, ctx.params.measureDistance)
      return ids.length > 0 ? ok(t("cad.commands.p0-distance-points-placed", { p0: String(ids.length) })) : noChange(t("cad.commands.there-is-no-divisible-length-at-this-position"))
    },
  },
  'tool:offset': {
    get label() { return t("cad.commands.offset") },
    get hint() { return t("cad.commands.generate-parallel-lines-or-concentric-circles-ar") },
    icon: 'offset',
    tab: 'home',
    group: 'modify',
    kind: 'pointer',
    run(ctx, world) {
      const id = ctx.editor.hitTest(world.x, world.y, hitTolerance(ctx))
      if (id === null) return noChange(t("cad.commands.please-click-on-the-entity-you-want-to-offset"))
      const created = ctx.editor.offsetEntity(id, ctx.offsetDistance ?? 200, world)
      return created !== null ? ok(t("cad.commands.offset-distance-p0", { p0: String(ctx.offsetDistance ?? 200) })) : noChange(t("cad.commands.this-entity-does-not-support-offset-by-this-dist"))
    },
  },

  // ── 批量（走场景会话，失败回退无状态通道） ─────────────────
  'cmd:breakIntersections': {
    get label() { return t("cad.commands.break-at-intersections") },
    get hint() { return t("cad.commands.break-at-all-intersections-selected-first-only-t") },
    icon: 'intersectBreak',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    async run(ctx) {
      const scope =
        ctx.editor.selection.size > 0
          ? ctx.editor.entities.filter((entity) => ctx.editor.selection.has(entity.id))
          : ctx.editor.visibleEntities()
      if (scope.length < 2) return noChange(t("cad.commands.at-least-two-entities-are-required"))
      const entities = scope.map(ctx.toGeometryEntity)

      const apply = (result) => {
        if (result.intersections === 0) return noChange(t("cad.commands.p0-entities-scanned-no-intersections", { p0: String(scope.length) }))
        const pieces = result.splits.reduce((sum, split) => sum + split.pieces.length, 0)
        const replaced = ctx.editor.applyReplacements(result.splits, t("cad.commands.break-at-intersections"))
        return replaced === 0
          ? noChange(t("cad.commands.p0-intersection-points-but-no-entities-to-interr", { p0: String(result.intersections) }))
          : ok(t("cad.commands.p0-intersection-points-break-p1-entities-into-p2", { p0: String(result.intersections), p1: String(replaced), p2: String(pieces) }))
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
          return noChange(t("cad.commands.batch-request-is-not-available-p0", { p0: String(failure.message) }))
        }
      }
    },
  },
  'cmd:batchTrim': {
    get label() { return t("cad.commands.batch-trim") },
    get hint() { return t("cad.commands.cut-off-the-portion-of-the-selected-entity-that") },
    icon: 'batchTrim',
    tab: 'home',
    group: 'modify',
    kind: 'immediate',
    async run(ctx) {
      return batchEdit(ctx, 'trim')
    },
  },
  'cmd:batchExtend': {
    get label() { return t("cad.commands.batch-extend") },
    get hint() { return t("cad.commands.extend-the-ends-of-the-selected-entity-to-the-ne") },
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
    get label() { return t("cad.commands.layer-manager") },
    get hint() { return t("cad.commands.open-the-left-column-layers-panel-visibility-cur") },
    icon: 'layers',
    tab: 'manage',
    group: 'layer',
    kind: 'immediate',
    run(ctx) {
      const opened = ctx.ui?.openPanel?.('bio-plugin-cad.layers')
      return opened === false
        ? noChange(t("cad.commands.the-current-host-does-not-have-the-ability-to-sw"))
        : ok(t("cad.commands.layers-panel-opened"))
    },
  },
  'cmd:layerNew': {
    get label() { return t("cad.commands.new-layer") },
    get hint() { return t("cad.commands.enter-a-name-to-create-a-layer-and-set-it-as-the") },
    icon: 'layerNew',
    tab: 'manage',
    group: 'layer',
    kind: 'immediate',
    async run(ctx) {
      if (typeof ctx.ui?.prompt !== 'function') return noChange(t("cad.commands.the-current-host-does-not-have-an-input-dialog-b"))
      const name = await ctx.ui.prompt({ title: t("cad.commands.new-layer"), get label() { return t("cad.commands.layer-name") } })
      if (name === null) return noChange(t("cad.commands.cancelled"))
      const result = ctx.api?.createLayer?.(name)
      if (result?.ok !== true) return noChange(result?.message ?? t("cad.commands.failed-to-create-layer"))
      ctx.flashStatus(result.message ?? t("cad.commands.new-layer-p0-has-been-created", { p0: String(name) }))
      return ok(result.message ?? t("cad.commands.new-layer-p0-has-been-created", { p0: String(name) }))
    },
  },
  'cmd:layerCurrent': {
    get label() { return t("cad.commands.current-layer") },
    get hint() { return t("cad.commands.switch-the-layer-where-the-new-entity-is-located") },
    icon: 'layerCurrent',
    tab: 'manage',
    group: 'layer',
    kind: 'immediate',
    async run(ctx) {
      if (typeof ctx.ui?.prompt !== 'function') {
        return noChange(t("cad.commands.the-current-host-does-not-have-an-input-dialog-b-2"))
      }
      const name = await ctx.ui.prompt({ title: t("cad.commands.current-layer"), get label() { return t("cad.commands.layer-name") } })
      if (name === null) return noChange(t("cad.commands.cancelled"))
      const result = ctx.api?.setCurrentLayer?.(name)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-switch-current-layer"))
    },
  },
  'cmd:layerAssign': {
    get label() { return t("cad.commands.change-layer") },
    get hint() { return t("cad.commands.move-selected-entities-to-the-current-layer") },
    icon: 'layerAssign',
    tab: 'manage',
    group: 'layer',
    kind: 'immediate',
    run(ctx) {
      const layer = ctx.api?.layers?.()?.currentLayer
      if (typeof layer !== 'string' || layer === '') return noChange(t("cad.commands.no-current-layer"))
      const result = ctx.api?.setSelectedLayer?.(layer)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-change-layer"))
    },
  },
  'cmd:layerVisibility': {
    get label() { return t("cad.commands.show-hide") },
    get hint() { return t("cad.commands.toggle-the-visibility-of-the-layer-where-the-sel") },
    icon: 'layerVisibility',
    tab: 'manage',
    group: 'layer',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.toggleSelectedLayers?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-switch-layer-visibility"))
    },
  },

  // ── 块（DXF BLOCK / INSERT；真实定义与插入） ───────────────
  'cmd:blockCreate': {
    get label() { return t("cad.commands.create-block") },
    get hint() { return t("cad.commands.define-the-selected-entities-into-blocks-and-ins") },
    icon: 'blockCreate',
    tab: 'manage',
    group: 'block',
    kind: 'immediate',
    async run(ctx) {
      if (ctx.editor.selection.size === 0) return noChange(t("cad.commands.please-select-the-entities-you-want-to-define-as"))
      let name = null
      if (typeof ctx.ui?.prompt === 'function') {
        name = await ctx.ui.prompt({
          title: t("cad.commands.create-block"),
          get label() { return t("cad.commands.block-name") },
          value: t("cad.commands.blockp0", { p0: String((ctx.api?.blocks?.() ?? []).length + 1) }),
        })
        if (name === null) return noChange(t("cad.commands.cancelled"))
      }
      const result = ctx.api?.createBlock?.(name)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-create-block"))
    },
  },
  'cmd:blockInsert': {
    get label() { return t("cad.commands.insert-block") },
    get hint() { return t("cad.commands.first-click-the-insertion-point-and-then-select") },
    icon: 'blockInsert',
    tab: 'manage',
    group: 'block',
    kind: 'immediate',
    run(ctx) {
      const available = ctx.api?.blocks?.() ?? []
      if (available.length === 0) {
        return noChange(t("cad.commands.there-is-no-block-definition-yet-first-select-th"))
      }
      ctx.startTool?.('blockInsert')
      return ok(t("cad.commands.click-on-the-insertion-point"))
    },
  },
  // 点序命令：点一次插入点后，弹块名选择并落一个真实 INSERT。
  'tool:blockInsert': {
    get label() { return t("cad.commands.insert-block") },
    get hint() { return t("cad.commands.specify-block-insertion-point") },
    icon: 'blockInsert',
    tab: 'manage',
    group: 'block',
    // 点序实现：功能区按钮走 `cmd:blockInsert`，这条只由它启动，不再重复出现。
    hidden: true,
    kind: 'points',
    points: 1,
    async run(ctx, points) {
      const available = ctx.api?.blocks?.() ?? []
      if (available.length === 0) return noChange(t("cad.commands.there-is-no-block-definition-yet-first-select-th"))
      const [x, y] = points?.[0] ?? []
      if (!Number.isFinite(x) || !Number.isFinite(y)) return noChange(t("cad.commands.no-valid-insertion-point"))
      let name = available[0].name
      if (typeof ctx.ui?.prompt === 'function') {
        const value = await ctx.ui.prompt({
          title: t("cad.commands.insert-block"),
          get label() { return t("cad.commands.block-name") },
          message: t("cad.commands.already-have-p0", { p0: String(available.map((block) => block.name).join(t('cad.list.separator'))) }),
          value: name,
        })
        if (value === null) return noChange(t("cad.commands.cancelled"))
        name = value
      }
      const result = ctx.api?.insertBlock?.(name, x, y)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-insert-block"))
    },
  },
  'cmd:blockManager': {
    get label() { return t("cad.commands.block-manager") },
    get hint() { return t("cad.commands.list-block-definitions-and-insertion-times-inser") },
    icon: 'blockManager',
    tab: 'manage',
    group: 'block',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openBlockManager?.() === false
        ? noChange(t("cad.commands.the-current-host-does-not-have-dialog-capabiliti"))
        : ok(t("cad.commands.block-manager-opened"))
    },
  },
  // 2D-B：大图按 top-level 打开后，块定义不在文档里。这里只负责打开
  // 块管理器的「未加载的块」区域；真正的加载按钮在对话框里（一次撤销）。
  'cmd:loadBlocks': {
    get label() { return t("cad.commands.load-missing-blocks") },
    get hint() { return t("cad.commands.load-unexpanded-block-definitions-on-demand-avai") },
    icon: 'blockManager',
    tab: 'manage',
    group: 'block',
    kind: 'immediate',
    run(ctx) {
      const missing = ctx.api?.missingBlocks?.() ?? []
      if (missing.length === 0) {
        return noChange(t("cad.commands.no-unloaded-blocks-the-block-definitions-of-the"))
      }
      const opened = ctx.ui?.openBlockManager?.('missing')
      if (opened === false) return noChange(t("cad.commands.the-current-host-does-not-have-dialog-capabiliti"))
      const names = missing.slice(0, 5).map((row) => row.name).join(t('cad.list.separator'))
      return ok(
        t("cad.commands.there-are-p0-chunks-not-loaded-p1p2", { p0: String(missing.length), p1: String(names), p2: String(missing.length > 5 ? '…' : '') }) +
          t("cad.commands.load-single-or-all-in-block-manager"),
      )
    },
  },
  'cmd:blockEdit': {
    get label() { return t("cad.commands.edit-block") },
    get hint() { return t("cad.commands.isolate-edit-the-selected-inserted-block-definit") },
    icon: 'blockEdit',
    tab: 'manage',
    group: 'block',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.editSelectedBlock?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-enter-block-edit"))
    },
  },
  // 块编辑条上的两个动作；命令栏也可直接输入 `cmd:blockEditSave` / `cmd:blockEditCancel`。
  'cmd:blockEditSave': {
    get label() { return t("cad.commands.save-block-edit") },
    get hint() { return t("cad.commands.save-the-current-block-definition-and-refresh-al") },
    icon: 'blockEditSave',
    tab: 'manage',
    group: 'block',
    hidden: true,
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.saveBlockEdit?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-save-block-edit"))
    },
  },
  'cmd:blockEditCancel': {
    get label() { return t("cad.commands.cancel-block-edit") },
    get hint() { return t("cad.commands.abandon-this-block-edit-the-document-remains-unc") },
    icon: 'blockEditCancel',
    tab: 'manage',
    group: 'block',
    hidden: true,
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.cancelBlockEdit?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.cancel-block-edit-failed"))
    },
  },

  // ── 编组（当前会话的选择集） ───────────────────────────────
  'cmd:groupCreate': {
    get label() { return t("cad.commands.create-group") },
    get hint() { return t("cad.commands.set-selected-entities-to-a-group") },
    icon: 'groupCreate',
    tab: 'manage',
    group: 'group',
    kind: 'immediate',
    async run(ctx) {
      if (ctx.editor.selection.size === 0) return noChange(t("cad.commands.please-select-the-entities-to-be-grouped-first"))
      let name = null
      if (typeof ctx.ui?.prompt === 'function') {
        name = await ctx.ui.prompt({
          title: t("cad.commands.create-group"),
          get label() { return t("cad.commands.group-name") },
          value: t("cad.commands.groupp0", { p0: String((ctx.api?.groups?.() ?? []).length + 1) }),
        })
        if (name === null) return noChange(t("cad.commands.cancelled"))
      }
      const result = ctx.api?.createGroup?.(name)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-create-group"))
    },
  },
  'cmd:groupSelect': {
    get label() { return t("cad.commands.select-group") },
    get hint() { return t("cad.commands.select-entire-group-by-name") },
    icon: 'groupSelect',
    tab: 'manage',
    group: 'group',
    kind: 'immediate',
    async run(ctx) {
      const groups = ctx.api?.groups?.() ?? []
      if (groups.length === 0) return noChange(t("cad.commands.there-is-no-group-yet-select-the-entities-first"))
      let name = groups[0].name
      if (typeof ctx.ui?.prompt === 'function') {
        const value = await ctx.ui.prompt({
          title: t("cad.commands.select-group"),
          get label() { return t("cad.commands.group-name") },
          message: t("cad.commands.already-have-p0", { p0: String(groups.map((group) => group.name).join(t('cad.list.separator'))) }),
          value: name,
        })
        if (value === null) return noChange(t("cad.commands.cancelled"))
        name = value
      }
      const result = ctx.api?.selectGroup?.(name)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-select-group"))
    },
  },
  'cmd:groupUngroup': {
    get label() { return t("cad.commands.ungroup") },
    get hint() { return t("cad.commands.delete-the-group-the-entities-remain-unchanged") },
    icon: 'groupUngroup',
    tab: 'manage',
    group: 'group',
    kind: 'immediate',
    async run(ctx) {
      const groups = ctx.api?.groups?.() ?? []
      if (groups.length === 0) return noChange(t("cad.commands.not-grouped-yet"))
      let name = groups[0].name
      if (typeof ctx.ui?.prompt === 'function') {
        const value = await ctx.ui.prompt({
          title: t("cad.commands.ungroup"),
          get label() { return t("cad.commands.group-name") },
          message: t("cad.commands.already-have-p0", { p0: String(groups.map((group) => group.name).join(t('cad.list.separator'))) }),
          value: name,
        })
        if (value === null) return noChange(t("cad.commands.cancelled"))
        name = value
      }
      const result = ctx.api?.ungroup?.(name)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-ungroup"))
    },
  },
  'cmd:groupManager': {
    get label() { return t("cad.commands.group-manager") },
    get hint() { return t("cad.commands.list-groups-and-select-dismiss") },
    icon: 'groupManager',
    tab: 'manage',
    group: 'group',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openGroupManager?.() === false
        ? noChange(t("cad.commands.the-current-host-does-not-have-dialog-capabiliti"))
        : ok(t("cad.commands.group-manager-opened"))
    },
  },

  // ── 特性 ───────────────────────────────────────────────────
  'cmd:properties': {
    get label() { return t("cad.commands.properties-panel") },
    get hint() { return t("cad.commands.open-entity-properties-in-the-right-panel") },
    icon: 'properties',
    tab: 'home',
    group: 'property',
    kind: 'immediate',
    run(ctx) {
      const opened = ctx.ui?.openPanel?.('bio-plugin-cad.properties')
      return opened === false
        ? noChange(t("cad.commands.the-current-host-does-not-have-the-ability-to-sw-2"))
        : ok(t("cad.commands.properties-panel-opened"))
    },
  },
  'cmd:matchProperties': {
    get label() { return t("cad.commands.match-properties") },
    get hint() { return t("cad.commands.copy-the-layer-of-the-first-selected-entity-to-t") },
    icon: 'matchProperties',
    tab: 'home',
    group: 'property',
    kind: 'immediate',
    run(ctx) {
      const selected = ctx.editor.selectedEntities()
      if (selected.length < 2) return noChange(t("cad.commands.please-select-at-least-two-entities-the-first-on"))
      const layer = selected[0]?.layer
      if (typeof layer !== 'string') return noChange(t("cad.commands.the-source-entity-has-no-layer"))
      const result = ctx.api?.setSelectedLayer?.(layer)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.match-properties-failed"))
    },
  },

  // ── 剪贴板（当前会话的内存剪贴板） ─────────────────────────
  'cmd:clipboardCopy': {
    get label() { return t("cad.commands.copy") },
    get hint() { return t("cad.commands.copy-selected-entities-ctrl-c") },
    icon: 'copy',
    tab: 'home',
    group: 'clipboard',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.clipboardCopy?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.no-entities-to-copy"))
    },
  },
  'cmd:clipboardCut': {
    get label() { return t("cad.commands.cut") },
    get hint() { return t("cad.commands.cut-selected-entities-ctrl-x") },
    icon: 'clone',
    tab: 'home',
    group: 'clipboard',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.clipboardCut?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.no-entities-to-cut"))
    },
  },
  'cmd:clipboardPaste': {
    get label() { return t("cad.commands.paste") },
    get hint() { return t("cad.commands.paste-clipboard-contents-with-offset-ctrl-v") },
    icon: 'paste',
    tab: 'home',
    group: 'clipboard',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.clipboardPaste?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.clipboard-is-empty"))
    },
  },

  // ── 视图 ───────────────────────────────────────────────────
  'cmd:grid': {
    get label() { return t("cad.commands.grid") },
    get hint() { return t("cad.commands.f7-show-hide-grid") },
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
    get label() { return t("cad.commands.zoom-extents") },
    get hint() { return t("cad.commands.zoom-extents-2") },
    icon: 'fit',
    tab: 'home',
    group: 'view',
    kind: 'immediate',
    run(ctx) {
      ctx.fit()
      return ok(t("cad.commands.zoomed-to-extents"))
    },
  },

  // ── 注释：标注 / 文字 / 引线 ───────────────────────────────
  'tool:dimLinear': {
    get label() { return t("cad.commands.linear-dimension") },
    get hint() { return t("cad.commands.origin-of-two-extension-lines-dimension-line-pos") },
    icon: 'dimLinear',
    tab: 'annotate',
    group: 'dim',
    kind: 'session',
  },
  'tool:dimAligned': {
    get label() { return t("cad.commands.aligned-dimension") },
    get hint() { return t("cad.commands.origin-of-two-extension-lines-dimension-line-pos-2") },
    icon: 'dimAligned',
    tab: 'annotate',
    group: 'dim',
    kind: 'session',
  },
  'tool:dimRadius': {
    get label() { return t("cad.commands.radius-dimension") },
    get hint() { return t("cad.commands.click-a-circle-or-arc") },
    icon: 'dimRadius',
    tab: 'annotate',
    group: 'dim',
    kind: 'pointer',
    run(ctx, world) {
      const entity = entityUnder(ctx, world)
      if (entity === null) return noChange(t("cad.commands.no-circle-or-arc-clicked"))
      if (entity.kind !== 'circle' && entity.kind !== 'arc') {
        return noChange(t("cad.commands.radius-annotation-only-supports-circles-arcs-ple"))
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
      const ids = ctx.editor.addEntities(entities, t("cad.commands.radius-dimension"))
      return ids.length > 0 ? ok(t("cad.commands.labeled-radius-rp0", { p0: String(Math.round(radius)) })) : noChange(t("cad.commands.unable-to-generate-radius-dimension"))
    },
  },
  'tool:dimDiameter': {
    get label() { return t("cad.commands.diameter-dimension") },
    get hint() { return t("cad.commands.click-a-circle-or-arc") },
    icon: 'dimDiameter',
    tab: 'annotate',
    group: 'dim',
    kind: 'pointer',
    run(ctx, world) {
      const entity = entityUnder(ctx, world)
      if (entity === null) return noChange(t("cad.commands.no-circle-or-arc-clicked"))
      if (entity.kind !== 'circle' && entity.kind !== 'arc') {
        return noChange(t("cad.commands.diameter-marking-only-supports-circles-arcs-plea"))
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
      const ids = ctx.editor.addEntities(entities, t("cad.commands.diameter-dimension"))
      return ids.length > 0 ? ok(t("cad.commands.marked-diameter-p0", { p0: String(Math.round(radius * 2)) })) : noChange(t("cad.commands.unable-to-generate-diameter-dimension"))
    },
  },
  'tool:dimAngular': {
    get label() { return t("cad.commands.angular-dimension") },
    get hint() { return t("cad.commands.vertex-direction-point-of-two-sides") },
    icon: 'dimAngular',
    tab: 'annotate',
    group: 'dim',
    kind: 'session',
  },
  'cmd:dimStyleManager': {
    get label() { return t("cad.commands.dimension-style") },
    get hint() { return t("cad.commands.open-the-dimension-style-manager-new-rename-dele") },
    icon: 'dimStyle',
    tab: 'annotate',
    group: 'dim',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openDimStyleManager?.() === false
        ? noChange(t("cad.commands.the-current-host-does-not-have-dialog-capabiliti"))
        : ok(t("cad.commands.dimension-style-manager-is-open"))
    },
  },
  'cmd:dimStyleCurrent': {
    get label() { return t("cad.commands.current-dimension-style") },
    get hint() { return t("cad.commands.pull-down-to-select-the-current-annotation-style") },
    icon: 'dimStyleCurrent',
    tab: 'annotate',
    group: 'dim',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openDimStyleCurrent?.() === false
        ? noChange(t("cad.commands.the-current-host-does-not-have-the-ability-to-po"))
        : ok(t("cad.commands.the-current-dimension-style-drop-down-is-opened"))
    },
  },
  'cmd:textStyleManager': {
    get label() { return t("cad.commands.text-style") },
    get hint() { return t("cad.commands.open-the-text-style-manager-font-height-aspect-r") },
    icon: 'textStyle',
    tab: 'annotate',
    group: 'text',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openTextStyleManager?.() === false
        ? noChange(t("cad.commands.the-current-host-does-not-have-dialog-capabiliti"))
        : ok(t("cad.commands.text-style-manager-opened"))
    },
  },
  'cmd:textStyleCurrent': {
    get label() { return t("cad.commands.current-text-style") },
    get hint() { return t("cad.commands.pull-down-to-select-the-current-text-style-new-t") },
    icon: 'textStyleCurrent',
    tab: 'annotate',
    group: 'text',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openTextStyleCurrent?.() === false
        ? noChange(t("cad.commands.the-current-host-does-not-have-the-ability-to-po"))
        : ok(t("cad.commands.the-current-text-style-drop-down-is-opened"))
    },
  },
  'tool:text': {
    get label() { return t("cad.commands.single-line-text") },
    get hint() { return t("cad.commands.click-the-insertion-point-enter-text-press-enter") },
    icon: 'text',
    tab: 'annotate',
    group: 'text',
    kind: 'session',
  },
  'tool:leader': {
    get label() { return t("cad.commands.leader-2") },
    get hint() { return t("cad.commands.starting-point-turning-point-text-position-input") },
    icon: 'leader',
    tab: 'annotate',
    group: 'leader',
    kind: 'session',
  },

  // ── 布局 / 视口 / 空间 ─────────────────────────────────────
  'cmd:layoutNew': {
    get label() { return t("cad.commands.new-layout") },
    get hint() { return t("cad.commands.create-a-layout-page-and-switch-to-it") },
    icon: 'layoutNew',
    tab: 'layout',
    group: 'layout',
    kind: 'immediate',
    async run(ctx) {
      let name = null
      if (typeof ctx.ui?.prompt === 'function') {
        name = await ctx.ui.prompt({ title: t("cad.commands.new-layout"), get label() { return t("cad.commands.layout-name") } })
        if (name === null) return noChange(t("cad.commands.cancelled"))
      }
      const result = ctx.api?.createLayout?.(name)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.new-layout-failed"))
    },
  },
  'cmd:layoutRename': {
    get label() { return t("cad.commands.rename-layout") },
    get hint() { return t("cad.commands.rename-current-layout") },
    icon: 'layoutRename',
    tab: 'layout',
    group: 'layout',
    kind: 'immediate',
    async run(ctx) {
      const state = ctx.api?.layoutState?.()
      if (state?.layout === null || state?.layout === undefined) return noChange(t("cad.commands.not-in-layout-space"))
      if (typeof ctx.ui?.prompt !== 'function') return noChange(t("cad.commands.there-is-no-input-dialog-box-in-the-current-host"))
      const value = await ctx.ui.prompt({
        title: t("cad.commands.rename-layout"),
        get label() { return t("cad.commands.layout-name") },
        value: state.layout.name,
      })
      if (value === null) return noChange(t("cad.commands.cancelled"))
      const result = ctx.api?.renameLayout?.(state.layout.id, value)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.rename-failed"))
    },
  },
  'cmd:layoutDelete': {
    get label() { return t("cad.commands.delete-layout") },
    get hint() { return t("cad.commands.delete-the-current-layout-irreversible") },
    icon: 'layoutDelete',
    tab: 'layout',
    group: 'layout',
    kind: 'immediate',
    run(ctx) {
      const state = ctx.api?.layoutState?.()
      if (state?.layout === null || state?.layout === undefined) return noChange(t("cad.commands.not-in-layout-space"))
      const result = ctx.api?.deleteLayout?.(state.layout.id)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-delete-layout"))
    },
  },
  'cmd:layoutManager': {
    get label() { return t("cad.commands.layout-manager") },
    get hint() { return t("cad.commands.addition-deletion-review-and-modification-of-lay") },
    icon: 'layoutManager',
    tab: 'layout',
    group: 'layout',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openLayoutManager?.() === false
        ? noChange(t("cad.commands.the-current-host-does-not-have-dialog-capabiliti"))
        : ok(t("cad.commands.layout-manager-opened"))
    },
  },
  'cmd:layoutExport': {
    get label() { return t("cad.commands.export-layout") },
    get hint() { return t("cad.commands.write-the-layout-and-viewport-into-dxf-and-downl") },
    icon: 'export',
    tab: 'layout',
    group: 'layout',
    kind: 'immediate',
    async run(ctx) {
      const result = await ctx.api?.exportLayout?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-export-layout"))
    },
  },
  'cmd:viewportNew': {
    get label() { return t("cad.commands.new-viewport") },
    get hint() { return t("cad.commands.create-a-new-viewport-in-the-current-layout") },
    icon: 'viewportNew',
    tab: 'layout',
    group: 'viewport',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.createViewport?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-create-new-viewport"))
    },
  },
  'cmd:viewportDelete': {
    get label() { return t("cad.commands.delete-viewport") },
    get hint() { return t("cad.commands.delete-selected-viewports") },
    icon: 'viewportDelete',
    tab: 'layout',
    group: 'viewport',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.deleteViewport?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-delete-viewport"))
    },
  },
  'cmd:viewportScale': {
    get label() { return t("cad.commands.viewport-scale") },
    get hint() { return t("cad.commands.set-the-scale-of-the-selected-viewport-1-100-or") },
    icon: 'viewportScale',
    tab: 'layout',
    group: 'viewport',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.ui?.promptViewportScale?.()
      return result === false
        ? noChange(t("cad.commands.there-is-no-input-dialog-box-in-the-current-host"))
        : ok(t("cad.commands.viewport-scale-setting-turned-on"))
    },
  },
  'cmd:viewportFit': {
    get label() { return t("cad.commands.zoom-viewport") },
    get hint() { return t("cad.commands.recalculate-the-scale-and-center-of-the-selected") },
    icon: 'viewportFit',
    tab: 'layout',
    group: 'viewport',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.fitViewport?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-zoom-viewport"))
    },
  },
  'cmd:spaceModel': {
    get label() { return t("cad.commands.model-space") },
    get hint() { return t("cad.commands.switch-to-model-space-to-edit-geometry") },
    icon: 'spaceModel',
    tab: 'layout',
    group: 'space',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.setSpace?.('model')
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-switch-space"))
    },
  },
  'cmd:spaceLayout': {
    get label() { return t("cad.commands.layout-space") },
    get hint() { return t("cad.commands.switch-to-the-current-layout-page-read-only-mode") },
    icon: 'spaceLayout',
    tab: 'layout',
    group: 'space',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.toggleSpace?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-switch-space"))
    },
  },
  'cmd:spaceToggle': {
    get label() { return t("cad.commands.switch-space") },
    get hint() { return t("cad.commands.switch-between-model-space-and-layout-space") },
    icon: 'spaceToggle',
    tab: 'layout',
    group: 'space',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.toggleSpace?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-switch-space"))
    },
  },

  // ── 文件 / 外部参照 ────────────────────────────────────────
  'cmd:fileOpen': {
    get label() { return t("cad.commands.open") },
    get hint() { return t("cad.commands.open-dxf-dwg-from-drawing-catalog-replaces-curre") },
    icon: 'open',
    tab: 'file',
    group: 'file',
    kind: 'immediate',
    size: 'small',
    run(ctx) {
      return ctx.ui?.openFileOpen?.() === false
        ? noChange(t("cad.commands.the-current-host-does-not-have-dialog-capabiliti"))
        : ok(t("cad.commands.the-open-drawing-window-is-open"))
    },
  },
  'cmd:fileSave': {
    get label() { return t("cad.commands.save") },
    get hint() { return t("cad.commands.save-to-current-file-ctrl-s") },
    icon: 'save',
    tab: 'file',
    group: 'file',
    kind: 'immediate',
    size: 'small',
    async run(ctx) {
      const result = await ctx.api?.saveFile?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.save-failed"))
    },
  },
  'cmd:fileSaveAs': {
    get label() { return t("cad.commands.save-as") },
    get hint() { return t("cad.commands.save-as-new-file-and-return-real-path") },
    icon: 'saveAs',
    tab: 'file',
    group: 'file',
    kind: 'immediate',
    size: 'small',
    run(ctx) {
      return ctx.ui?.openSaveAs?.() === false
        ? noChange(t("cad.commands.the-current-host-does-not-have-dialog-capabiliti"))
        : ok(t("cad.commands.save-as-window-opened"))
    },
  },
  'cmd:export': {
    get label() { return t("cad.commands.export-dxf") },
    get hint() { return t("cad.commands.download-the-current-drawing-as-a-dxf-file") },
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
    get label() { return t("cad.commands.attach-xref") },
    get hint() { return t("cad.commands.read-a-dxf-dwg-as-an-external-reference-dwg-read") },
    icon: 'xrefAttach',
    tab: 'manage',
    group: 'xref',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openXrefAttach?.() === false
        ? noChange(t("cad.commands.the-current-host-does-not-have-dialog-capabiliti"))
        : ok(t("cad.commands.the-attach-external-reference-window-is-open"))
    },
  },
  'cmd:xrefManage': {
    get label() { return t("cad.commands.xref-manager") },
    get hint() { return t("cad.commands.reload-unload-bind-remove-external-references") },
    icon: 'xrefManage',
    tab: 'manage',
    group: 'xref',
    kind: 'immediate',
    run(ctx) {
      return ctx.ui?.openXrefManager?.() === false
        ? noChange(t("cad.commands.the-current-host-does-not-have-dialog-capabiliti"))
        : ok(t("cad.commands.xref-manager-opened"))
    },
  },
  'cmd:xrefReload': {
    get label() { return t("cad.commands.reload-xref") },
    get hint() { return t("cad.commands.reread-all-external-reference-files") },
    icon: 'xrefReload',
    tab: 'manage',
    group: 'xref',
    kind: 'immediate',
    async run(ctx) {
      const result = await ctx.api?.reloadAllXrefs?.()
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-reload-xref"))
    },
  },
  'cmd:xrefUnload': {
    get label() { return t("cad.commands.unload-xref") },
    get hint() { return t("cad.commands.hide-all-external-references-do-not-delete-files") },
    icon: 'xrefUnload',
    tab: 'manage',
    group: 'xref',
    kind: 'immediate',
    run(ctx) {
      const result = ctx.api?.setAllXrefsVisible?.(false)
      return result?.ok === true ? ok(result.message) : noChange(result?.message ?? t("cad.commands.failed-to-unload-xref"))
    },
  },

  // ── 捕捉 / 正交（状态栏开关；保留注册表供右键菜单、命令栏、AI 工具） ──
  'cmd:osnap': {
    get label() { return t("cad.commands.object-snap") },
    get hint() { return t("cad.commands.f3-turn-on-off-all-capture") },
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
    get label() { return t("cad.commands.endpoint") },
    get hint() { return t("cad.commands.capture-line-endpoints-and-vertices") },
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
    get label() { return t("cad.commands.midpoint") },
    get hint() { return t("cad.commands.snap-to-line-and-polyline-midpoints") },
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
    get label() { return t("cad.commands.intersection") },
    get hint() { return t("cad.commands.snap-to-the-intersection-of-two-entities") },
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
    get label() { return t("cad.commands.center") },
    get hint() { return t("cad.commands.snap-to-the-center-of-a-circle-arc") },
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
    get label() { return t("cad.commands.quadrant") },
    get hint() { return t("cad.commands.capture-0-90-180-270-of-circle-arc") },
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
    get label() { return t("cad.commands.perpendicular") },
    get hint() { return t("cad.commands.draw-a-perpendicular-line-from-the-previous-poin") },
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
    get label() { return t("cad.commands.tangent") },
    get hint() { return t("cad.commands.draw-a-tangent-line-from-the-previous-point-a-po") },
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
    get label() { return t("cad.commands.nearest") },
    get hint() { return t("cad.commands.capture-the-point-on-the-entity-closest-to-the-c") },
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
    get label() { return t("cad.commands.ortho") },
    get hint() { return t("cad.commands.f8-only-move-horizontally-vertically-from-the-pr") },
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
  return ctx.api?.layers?.()?.layers?.some((layer) => layer.name === ANNOTATION_LAYER)
    ? ANNOTATION_LAYER
    : ctx.editor.inkLayer
}

/** 批量修剪 / 延伸：目标与边界都由选中决定。 */
async function batchEdit(ctx, kind) {
  const label = kind === 'trim' ? t("cad.commands.batch-trim") : t("cad.commands.batch-extend")
  const scope = batchScope(ctx)
  if (scope === null) {
    return noChange(t("cad.commands.please-select-the-entity-you-want-to-p0-first-th", { p0: String(kind === 'trim' ? t("cad.commands.trim") : t("cad.commands.extend")) }))
  }
  if (scope.boundaries.length === 0) return noChange(t("cad.commands.there-are-no-entities-outside-the-selection-that"))

  const apply = (result) => {
    const pieces = result.splits.reduce((sum, split) => sum + split.pieces.length, 0)
    const replaced = ctx.editor.applyReplacements(result.splits, label)
    if (replaced === 0) {
      return noChange(t("cad.commands.p0-has-no-entities-to-process-p1-skipped-insuffi", { p0: String(label), p1: String(result.skipped) }))
    }
    return kind === 'trim' ? ok(t("cad.commands.p0-p1-entities-retain-p2-segments", { p0: String(label), p1: String(replaced), p2: String(pieces) })) : ok(t("cad.commands.p0-p1-entities", { p0: String(label), p1: String(replaced) }))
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
      return noChange(t("cad.commands.p0-is-not-available-p1", { p0: String(label), p1: String(failure.message) }))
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
