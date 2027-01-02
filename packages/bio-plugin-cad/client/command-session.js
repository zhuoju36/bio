/**
 * 二维修改工具的 AutoCAD 引导式交互会话（ADR-0068 M2）。
 *
 * 纯状态机（不碰 DOM / Canvas）：
 *  - Verb-Noun 先命令后选集（MOVE/COPY/MIRROR/ROTATE/SCALE/ARRAY_POLAR）；
 *  - 行内直接数值与子选项：[R] 圆角半径、[D] 倒角距离、[C] 复制旋转/缩放、
 *    角度直输、比例因子直输、SCALE 参考长度、等分分段/间距、OFFSET 距离与
 *    [T] 通过点连续偏移；
 *  - 生成当前步骤提示词、允许子选项（toolOptions）与可点击 chips 描述。
 */
import { offsetDistanceToPoint } from './geometry/offset.js'
import { TOOLS } from './tools.js'
import { t } from './i18n.js'

export const VERB_NOUN_TOOLS = new Set([
  'move',
  'copy',
  'mirror',
  'rotate',
  'scale',
  'arrayPolar',
  'array',
  'erase',
  'explode',
])

export const GUIDED_MODIFY_TOOLS = new Set([
  ...VERB_NOUN_TOOLS,
  'fillet',
  'chamfer',
  'divide',
  'measure',
  'offset',
])

const OPTION_CHIP_META = {
  c: { label: t("cad.session.close-c"), value: 'c', title: t("cad.session.close-the-beginning-and-end-and-end-c") },
  u: { label: t("cad.session.undo-u"), value: 'u', title: t("cad.session.abandon-the-previous-point-u") },
  d: { label: t("cad.session.diameter-d"), value: 'd', title: t("cad.session.enter-d-by-diameter-size") },
  r: { label: t("cad.session.radius-r"), value: 'r', title: t("cad.session.enter-r-by-radius") },
  t: { label: t("cad.session.through-t"), value: 't', title: t("cad.session.specify-passing-point-t") },
}

/**
 * 为工具选项键生成可点击提示 chip 列表。
 *
 * @param {string} toolId
 * @param {string[]} toolOptions
 * @param {object} [context]
 * @returns {Array<{ label: string, value?: string, action?: string, title?: string, active?: boolean }>}
 */
export function buildPromptChips(toolId, toolOptions = [], context = {}) {
  const chips = []
  for (const key of toolOptions) {
    if (toolId === 'rectangle' && key === 'd') {
      chips.push({ label: t("cad.session.dimensions-d"), value: 'd', title: t("cad.session.enter-the-length-and-width-of-the-rectangle-d") })
      continue
    }
    if ((toolId === 'rotate' || toolId === 'scale') && key === 'c') {
      chips.push({
        label: t("cad.session.copy-c"),
        value: 'c',
        title: t("cad.session.keep-the-original-object-and-make-a-copy-c"),
        active: context.copyMode === true,
      })
      continue
    }
    if (toolId === 'scale' && key === 'r') {
      chips.push({
        label: t("cad.session.reference-r"),
        value: 'r',
        title: t("cad.session.calculate-ratio-from-reference-length-to-new-len"),
      })
      continue
    }
    if (toolId === 'chamfer' && key === 'd') {
      chips.push({ label: t("cad.session.distance-d"), value: 'd', title: t("cad.session.modify-chamfer-distance-d") })
      continue
    }
    if (toolId === 'array' && (key === 'r' || key === 'p')) {
      chips.push({
        label: key === 'r' ? t("cad.session.rectangle-r") : t("cad.session.polar-p"),
        value: key,
        title: key === 'r' ? t("cad.session.rectangular-array-number-of-rows-and-spacing") : t("cad.session.ring-array-center-number-total-opening-angle"),
        active: context.arrayType === (key === 'r' ? 'rectangular' : 'polar'),
      })
      continue
    }
    const meta = OPTION_CHIP_META[key]
    if (meta !== undefined) {
      chips.push({
        ...meta,
        ...(key === 't' && context.throughMode === true ? { active: true } : {}),
      })
    }
  }
  if (context.canFinish === true) {
    chips.push({ label: t("cad.session.finish"), action: 'finish', title: t("cad.session.confirm-complete-enter") })
  }
  if (context.active === true) {
    chips.push({ label: t("cad.session.cancel"), action: 'cancel', title: t("cad.session.cancel-command-esc") })
  }
  return chips
}

function duplicateAndSelect(editor) {
  if (!editor || typeof editor.copySelected !== 'function') return []
  return editor.copySelected(0, 0)
}

/**
 * 创建 M2 引导式修改命令会话。
 *
 * @param {string} toolId
 * @param {object} context
 * @param {object} context.editor
 * @param {object} context.params
 * @param {number} [context.offsetDistance=200]
 * @param {function} [context.onOffsetDistance]
 * @param {number} [context.hitTolerance=8]
 */
export function createModifySession(toolId, context) {
  const { editor, params } = context
  const hitTolerance = () =>
    typeof context.hitTolerance === 'function'
      ? context.hitTolerance()
      : (context.hitTolerance ?? 8)

  let offsetDistance = Number.isFinite(context.offsetDistance) && context.offsetDistance > 0
    ? context.offsetDistance
    : 200
  let throughMode = false
  let copyMode = false
  let referenceLength = null
  let arrayType = null
  let stage = initialStage()
  const collectedPoints = []
  let firstLineId = null
  let targetId = null
  let done = false

  function selectedCount() {
    return editor?.selection?.size ?? 0
  }

  function initialStage() {
    if (toolId === 'erase' || toolId === 'explode') {
      return selectedCount() > 0 ? 'apply' : 'select'
    }
    if (VERB_NOUN_TOOLS.has(toolId)) {
      return selectedCount() > 0 ? firstActiveStage() : 'select'
    }
    if (toolId === 'fillet' || toolId === 'chamfer') return 'pickFirst'
    if (toolId === 'divide' || toolId === 'measure') return 'pickEntity'
    if (toolId === 'offset') return 'awaitDistance'
    return 'done'
  }

  function firstActiveStage() {
    if (toolId === 'move' || toolId === 'copy' || toolId === 'rotate' || toolId === 'scale') {
      return 'basePoint'
    }
    if (toolId === 'mirror') return 'axis1'
    if (toolId === 'arrayPolar') return 'center'
    if (toolId === 'array') return 'arrayType'
    return 'done'
  }

  function validPositiveInteger(value) {
    return Number.isInteger(value) && value >= 1
  }

  function validPositiveNumber(value) {
    return Number.isFinite(value) && value > 0
  }

  function validPolarAngle(value) {
    return Number.isFinite(value) && value !== 0 && Math.abs(value) <= 360
  }

  function applyErase() {
    if (selectedCount() === 0) {
      return finishMessage(t("cad.session.no-object-has-been-selected-please-click-or-sele"), false)
    }
    const removed = editor.deleteSelected()
    return removed > 0
      ? finishMessage(t("cad.commands.p0-entities-deleted", { p0: String(removed) }))
      : finishMessage(t("cad.session.there-are-no-entities-to-delete"), false)
  }

  function applyExplode() {
    if (selectedCount() === 0) {
      return finishMessage(t("cad.session.no-object-has-been-selected-please-click-or-sele"), false)
    }
    const targets = editor.entities.filter(
      (entity) => editor.selection.has(entity.id) && entity.kind === 'polyline',
    )
    let total = 0
    for (const entity of targets) total += editor.explode(entity.id)
    // 块插入展开由 viewport 注入（纯状态机不碰块定义/DOM）。
    const blockResult =
      typeof context.explodeBlocks === 'function' ? context.explodeBlocks() : null
    if (blockResult?.ok === true) {
      return finishMessage(
        `${total > 0 ? t("cad.commands.the-p0-segment-has-been-exploded", { p0: String(total) }) : ''}${blockResult.message}`,
      )
    }
    if (total > 0) return finishMessage(t("cad.commands.exploded-segment-p0", { p0: String(total) }))
    return finishMessage(blockResult?.message ?? t("cad.session.no-polyline-or-block-inserts-to-explode"), false)
  }

  function applyArrayRect() {
    if (selectedCount() === 0) return finishMessage(t("cad.session.no-object-selected"), false)
    const rows = params.arrayRows
    const cols = params.arrayCols
    if (!validPositiveInteger(rows) || !validPositiveInteger(cols)) {
      return continueMessage(t("cad.session.the-number-of-rows-and-columns-must-be-an-intege"))
    }
    if (rows === 1 && cols === 1) {
      return continueMessage(t("cad.session.the-number-of-rows-and-columns-cannot-be-1-at-th"))
    }
    if (!validPositiveNumber(params.arrayStepX) || !validPositiveNumber(params.arrayStepY)) {
      return continueMessage(t("cad.session.column-and-row-spacing-must-be-greater-than-0"))
    }
    const ids = editor.arraySelected(rows, cols, params.arrayStepX, params.arrayStepY)
    return ids.length > 0
      ? finishMessage(t("cad.session.created-rectangular-array-p0-p1-generating-p2-co", { p0: String(rows), p1: String(cols), p2: String(ids.length) }))
      : finishMessage(t("cad.session.array-parameter-is-not-copied"), false)
  }

  function finishMessage(message, changed = true, extra = {}) {
    return {
      done: true,
      changed,
      message,
      ...extra,
    }
  }

  function continueMessage(message, extra = {}) {
    return {
      done: false,
      changed: false,
      message,
      ...extra,
    }
  }

  function applyTransformTwoPoints(p1, p2) {
    if (selectedCount() === 0) return finishMessage(t("cad.session.no-object-selected"), false)
    if (toolId === 'move') {
      const moved = editor.moveSelected(p2[0] - p1[0], p2[1] - p1[1])
      return moved > 0
        ? finishMessage(t("cad.commands.p0-entities-moved", { p0: String(moved) }))
        : finishMessage(t("cad.commands.no-movable-entities"), false)
    }
    if (toolId === 'copy') {
      const ids = editor.copySelected(p2[0] - p1[0], p2[1] - p1[1])
      return ids.length > 0
        ? finishMessage(t("cad.commands.p0-entities-copied", { p0: String(ids.length) }))
        : finishMessage(t("cad.commands.no-entities-to-copy"), false)
    }
    if (toolId === 'mirror') {
      const ids = editor.mirrorSelected(p1[0], p1[1], p2[0], p2[1])
      return ids.length > 0
        ? finishMessage(t("cad.commands.p0-entities-mirrored", { p0: String(ids.length) }))
        : finishMessage(t("cad.commands.mirror-axis-is-too-short-to-mirror"), false)
    }
    if (toolId === 'rotate') {
      const angle = Math.atan2(p2[1] - p1[1], p2[0] - p1[0])
      return applyRotateAngle(p1[0], p1[1], angle)
    }
    return finishMessage(t("cad.session.unknown-command-phase"), false)
  }

  function applyRotateAngle(cx, cy, angleRad) {
    if (selectedCount() === 0) return finishMessage(t("cad.session.no-object-selected"), false)
    const before = [...editor.selection]
    if (copyMode) duplicateAndSelect(editor, before, t("cad.session.copy-and-rotate"))
    const rotated = editor.rotateSelected(cx, cy, angleRad)
    return rotated > 0
      ? finishMessage(t("cad.session.p0rotated-p1-entities-p2", { p0: String(copyMode ? t("cad.commands.copy") : ''), p1: String(rotated), p2: String(((angleRad * 180) / Math.PI).toFixed(1)) }))
      : finishMessage(t("cad.session.the-rotation-angle-is-0-or-there-are-no-entities"), false)
  }

  function applyScaleFactor(cx, cy, factor) {
    if (selectedCount() === 0) return finishMessage(t("cad.session.no-object-selected"), false)
    if (!Number.isFinite(factor) || factor <= 0) {
      return continueMessage(t("cad.session.scale-factor-must-be-greater-than-0"))
    }
    params.scaleFactor = factor
    const before = [...editor.selection]
    if (copyMode) duplicateAndSelect(editor, before, t("cad.session.copy-and-scale"))
    const scaled = editor.scaleSelected(cx, cy, factor)
    return scaled > 0
      ? finishMessage(t("cad.session.p0scaled-p1-entities-p2", { p0: String(copyMode ? t("cad.commands.copy") : ''), p1: String(scaled), p2: String(factor) }))
      : finishMessage(t("cad.session.no-scalable-entities-scale-cannot-equal-1"), false)
  }

  function applyArrayPolar(cx, cy, count) {
    if (selectedCount() === 0) return finishMessage(t("cad.session.no-object-selected"), false)
    const n = Math.round(count)
    if (!Number.isFinite(n) || n < 2) {
      return continueMessage(t("cad.session.the-number-of-items-must-be-an-integer-greater-t"))
    }
    params.polarCount = n
    const ids = editor.arrayPolarSelected(cx, cy, n, params.polarAngle)
    return ids.length > 0
      ? finishMessage(t("cad.commands.there-are-p0-circular-arrays-p1", { p0: String(n), p1: String(params.polarAngle) }))
      : finishMessage(t("cad.session.circular-array-parameters-are-not-copied"), false)
  }

  function applyDivide(id, segments) {
    const n = Math.round(segments)
    if (!Number.isFinite(n) || n < 2) {
      return continueMessage(t("cad.session.the-number-of-equal-segments-must-be-an-integer"))
    }
    params.divideSegments = n
    const ids = editor.divideEntity(id, n)
    return ids.length > 0
      ? finishMessage(t("cad.commands.p0-aliquots-have-been-placed", { p0: String(ids.length) }))
      : finishMessage(t("cad.session.this-entity-does-not-support-fixed-number-equal"), false)
  }

  function applyMeasure(id, dist) {
    if (!Number.isFinite(dist) || dist <= 0) {
      return continueMessage(t("cad.session.the-distance-length-must-be-greater-than-0"))
    }
    params.measureDistance = dist
    const ids = editor.measureEntity(id, dist)
    return ids.length > 0
      ? finishMessage(t("cad.commands.p0-distance-points-placed", { p0: String(ids.length) }))
      : finishMessage(t("cad.session.this-entity-does-not-support-regular-intervals-o"), false)
  }

  return {
    toolId,
    get stage() {
      return stage
    },
    get awaitingSelection() {
      return stage === 'select'
    },
    get pending() {
      return collectedPoints.map((p) => [...p])
    },
    get started() {
      return collectedPoints.length > 0 || stage !== initialStage()
    },
    get copyMode() {
      return copyMode
    },
    get throughMode() {
      return throughMode
    },
    get done() {
      return done
    },

    toolOptions() {
      if (stage === 'select') return []
      if (toolId === 'array' && stage === 'arrayType') return ['r', 'p']
      if (toolId === 'rotate' && stage === 'angle') {
        return ['c']
      }
      if (toolId === 'scale' && stage === 'factor') return ['c', 'r']
      if (toolId === 'fillet' && (stage === 'pickFirst' || stage === 'pickSecond')) return ['r']
      if (toolId === 'chamfer' && (stage === 'pickFirst' || stage === 'pickSecond')) return ['d']
      if (toolId === 'offset' && stage === 'awaitDistance') return ['t']
      return []
    },

    acceptsNumber() {
      return (
        (toolId === 'rotate' && stage === 'angle') ||
        (toolId === 'scale' && stage === 'factor') ||
        (toolId === 'scale' && (stage === 'referenceLength' || stage === 'newLength')) ||
        (toolId === 'arrayPolar' && stage === 'count') ||
        (toolId === 'array' &&
          (stage === 'arrayRows' ||
            stage === 'arrayCols' ||
            stage === 'arrayColStep' ||
            stage === 'arrayRowStep' ||
            stage === 'arrayCount' ||
            stage === 'arrayAngle')) ||
        (toolId === 'fillet' && stage === 'awaitRadius') ||
        (toolId === 'chamfer' && stage === 'awaitDistance') ||
        (toolId === 'divide' && (stage === 'pickEntity' || stage === 'awaitSegments')) ||
        (toolId === 'measure' && (stage === 'pickEntity' || stage === 'awaitDistance')) ||
        (toolId === 'offset' && stage === 'awaitDistance')
      )
    },

    prompt() {
      const label = TOOLS[toolId]?.label ?? toolId
      const options = this.toolOptions()
      const canFinish =
        stage === 'select' ||
        stage === 'factor' ||
        stage === 'count' ||
        stage === 'arrayType' ||
        stage === 'arrayRows' ||
        stage === 'arrayCols' ||
        stage === 'arrayColStep' ||
        stage === 'arrayRowStep' ||
        stage === 'arrayCount' ||
        stage === 'arrayAngle' ||
        stage === 'awaitSegments' ||
        stage === 'awaitDistance' ||
        stage === 'awaitRadius' ||
        (toolId === 'offset' && (stage === 'pickEntity' || stage === 'pickSide'))
      let text = `${label}`
      if (stage === 'select') {
        text = t("cad.session.p0-select-objects-p1-have-been-selected-click-ad", { p0: String(label), p1: String(selectedCount()) })
      } else if (stage === 'apply') {
        text = toolId === 'erase'
          ? t("cad.session.delete-p0-selected-objects-will-be-deleted", { p0: String(selectedCount()) })
          : t("cad.session.explode-insert-the-polylines-blocks-selected-for", { p0: String(selectedCount()) })
      } else if (stage === 'arrayType') {
        text = t("cad.session.array-select-array-type-rectangular-r-circular-p", { p0: String(arrayType === 'polar' ? t("cad.session.polar") : t("cad.commands.rectangle")) })
      } else if (stage === 'arrayRows') {
        text = t("cad.session.rectangular-array-input-row-number-current-p0", { p0: String(params.arrayRows) })
      } else if (stage === 'arrayCols') {
        text = t("cad.session.rectangular-array-input-number-of-columns-curren", { p0: String(params.arrayCols) })
      } else if (stage === 'arrayColStep') {
        text = t("cad.session.rectangular-array-enter-column-spacing-current-p", { p0: String(params.arrayStepX) })
      } else if (stage === 'arrayRowStep') {
        text = t("cad.session.rectangular-array-input-line-spacing-current-p0", { p0: String(params.arrayStepY) })
      } else if (stage === 'arrayCenter') {
        text = t("cad.session.circular-array-specify-center-point")
      } else if (stage === 'arrayCount') {
        text = t("cad.session.circular-array-input-number-of-items-current-p0", { p0: String(params.polarCount) })
      } else if (stage === 'arrayAngle') {
        text = t("cad.session.circular-array-input-total-opening-angle-current", { p0: String(params.polarAngle) })
      } else if (stage === 'basePoint') {
        text = t("cad.session.p0-specify-the-base-point", { p0: String(label) })
      } else if (stage === 'secondPoint') {
        text = t("cad.session.p0-specify-the-target-point-or-dx-dy-direct-dist", { p0: String(label) })
      } else if (stage === 'axis1') {
        text = t("cad.session.mirror-specify-the-first-point-of-the-mirror-axi")
      } else if (stage === 'axis2') {
        text = t("cad.session.mirror-specify-the-second-point-of-the-mirror-ax")
      } else if (stage === 'angle') {
        text = t("cad.session.rotation-specify-rotation-angle-degrees-or-copy", { p0: String(copyMode ? t("cad.session.copy-mode-on") : '') })
      } else if (stage === 'factor') {
        text = t("cad.session.scale-specify-scale-factor-or-copy-reference-cur", { p0: String(params.scaleFactor), p1: String(copyMode ? t("cad.session.copy-mode-on") : '') })
      } else if (stage === 'referenceLength') {
        text = t("cad.session.scale-specify-reference-length-greater-than-0")
      } else if (stage === 'newLength') {
        text = t("cad.session.scale-specify-new-length-reference-length-p0-gre", { p0: String(referenceLength) })
      } else if (stage === 'center') {
        text = t("cad.session.circular-array-specify-center-point")
      } else if (stage === 'count') {
        text = t("cad.session.circular-array-enter-the-number-of-items-current", { p0: String(params.polarCount) })
      } else if (stage === 'pickFirst') {
        text = toolId === 'fillet'
          ? t("cad.session.fillet-select-first-line-or-radius-r-r-p0", { p0: String(params.filletRadius) })
          : t("cad.session.bevel-select-first-line-or-distance-d-d-p0", { p0: String(params.chamferDistance) })
      } else if (stage === 'pickSecond') {
        text = toolId === 'fillet'
          ? t("cad.session.fillet-select-second-line-or-radius-r-r-p0", { p0: String(params.filletRadius) })
          : t("cad.session.bevel-select-second-line-or-distance-d-d-p0", { p0: String(params.chamferDistance) })
      } else if (stage === 'awaitRadius') {
        text = t("cad.session.fillet-enter-new-corner-radius-current-p0", { p0: String(params.filletRadius) })
      } else if (stage === 'awaitDistance' && toolId === 'chamfer') {
        text = t("cad.session.chamfer-enter-new-chamfer-distance-current-p0", { p0: String(params.chamferDistance) })
      } else if (stage === 'pickEntity' && toolId === 'divide') {
        text = t("cad.session.fixed-number-equal-division-select-the-object-to", { p0: String(params.divideSegments) })
      } else if (stage === 'awaitSegments') {
        text = t("cad.session.fixed-number-equal-division-enter-the-number-of", { p0: String(params.divideSegments) })
      } else if (stage === 'pickEntity' && toolId === 'measure') {
        text = t("cad.session.divide-at-regular-intervals-select-the-objects-t", { p0: String(params.measureDistance) })
      } else if (stage === 'awaitDistance' && toolId === 'measure') {
        text = t("cad.session.divide-at-regular-intervals-specify-the-length-o", { p0: String(params.measureDistance) })
      } else if (stage === 'awaitDistance' && toolId === 'offset') {
        text = t("cad.session.offset-specify-offset-distance-or-by-t-current-p", { p0: String(offsetDistance) })
      } else if (stage === 'pickEntity' && toolId === 'offset') {
        text = throughMode ? t("cad.session.offset-select-objects-to-offset-via-point-mode") : t("cad.session.offset-select-the-object-to-offset-distance-p0", { p0: String(offsetDistance) })
      } else if (stage === 'pickSide' && toolId === 'offset') {
        text = throughMode ? t("cad.session.offset-specify-through-point") : t("cad.session.offset-specify-a-point-on-one-side-of-the-offset", { p0: String(offsetDistance) })
      }
      return {
        text,
        active: !done,
        tool: toolId,
        step: stage,
        toolOptions: options,
        acceptsNumber: this.acceptsNumber(),
        chips: buildPromptChips(toolId, options, {
          active: !done,
          canFinish,
          copyMode,
          throughMode,
          arrayType,
        }),
      }
    },

    setOption(option) {
      if (toolId === 'array' && stage === 'arrayType') {
        if (option === 'r') {
          arrayType = 'rectangular'
          stage = 'arrayRows'
          return continueMessage(t("cad.session.rectangular-array-please-enter-the-number-of-row", { p0: String(params.arrayRows) }))
        }
        if (option === 'p') {
          arrayType = 'polar'
          stage = 'arrayCenter'
          return continueMessage(t("cad.session.circular-array-please-specify-the-center-point"))
        }
      }
      if ((toolId === 'rotate' && stage === 'angle') || (toolId === 'scale' && stage === 'factor')) {
        if (option === 'c') {
          copyMode = !copyMode
          return continueMessage(copyMode ? t("cad.session.copy-mode-on-2") : t("cad.session.copy-mode-off"))
        }
      }
      if (toolId === 'scale' && stage === 'factor' && option === 'r') {
        stage = 'referenceLength'
        return continueMessage(t("cad.session.scale-please-enter-a-reference-length-greater-th"))
      }
      if (toolId === 'fillet' && option === 'r' && (stage === 'pickFirst' || stage === 'pickSecond')) {
        stage = 'awaitRadius'
        return continueMessage(t("cad.session.please-enter-the-fillet-radius-p0", { p0: String(params.filletRadius) }))
      }
      if (toolId === 'chamfer' && option === 'd' && (stage === 'pickFirst' || stage === 'pickSecond')) {
        stage = 'awaitDistance'
        return continueMessage(t("cad.session.please-enter-the-chamfer-distance-p0", { p0: String(params.chamferDistance) }))
      }
      if (toolId === 'offset' && stage === 'awaitDistance' && option === 't') {
        throughMode = true
        stage = 'pickEntity'
        return continueMessage(t("cad.session.switched-to-offset-by-point-please-select-the-ob"))
      }
      return continueMessage(t("cad.session.this-option-is-not-supported-for-the-current-ste"))
    },

    commitScalar(value) {
      if (toolId === 'rotate' && stage === 'angle') {
        done = true
        return applyRotateAngle(collectedPoints[0][0], collectedPoints[0][1], (value * Math.PI) / 180)
      }
      if (toolId === 'scale' && stage === 'factor') {
        const res = applyScaleFactor(collectedPoints[0][0], collectedPoints[0][1], value)
        if (res.done) done = true
        return res
      }
      if (toolId === 'scale' && stage === 'referenceLength') {
        if (!validPositiveNumber(value)) {
          return continueMessage(t("cad.session.reference-length-must-be-greater-than-0"))
        }
        referenceLength = value
        stage = 'newLength'
        return continueMessage(t("cad.session.reference-length-has-been-set-to-p0-please-enter", { p0: String(value) }))
      }
      if (toolId === 'scale' && stage === 'newLength') {
        if (!validPositiveNumber(value)) {
          return continueMessage(t("cad.session.new-length-must-be-greater-than-0"))
        }
        if (!validPositiveNumber(referenceLength)) {
          stage = 'referenceLength'
          return continueMessage(t("cad.session.the-reference-length-is-invalid-please-re-enter"))
        }
        const factor = value / referenceLength
        const res = applyScaleFactor(collectedPoints[0][0], collectedPoints[0][1], factor)
        if (res.done) done = true
        return res
      }
      if (toolId === 'arrayPolar' && stage === 'count') {
        const res = applyArrayPolar(collectedPoints[0][0], collectedPoints[0][1], value)
        if (res.done) done = true
        return res
      }
      if (toolId === 'array') {
        if (stage === 'arrayRows') {
          if (!validPositiveInteger(value)) {
            return continueMessage(t("cad.session.the-number-of-rows-must-be-an-integer-greater-th"))
          }
          params.arrayRows = value
          stage = 'arrayCols'
          return continueMessage(t("cad.session.number-of-rows-set-to-p0-please-enter-number-of", { p0: String(value), p1: String(params.arrayCols) }))
        }
        if (stage === 'arrayCols') {
          if (!validPositiveInteger(value)) {
            return continueMessage(t("cad.session.the-number-of-columns-must-be-an-integer-greater"))
          }
          if (params.arrayRows === 1 && value === 1) {
            return continueMessage(t("cad.session.the-number-of-rows-and-columns-cannot-be-1-at-th"))
          }
          params.arrayCols = value
          stage = 'arrayColStep'
          return continueMessage(t("cad.session.number-of-columns-set-to-p0-please-enter-column", { p0: String(value), p1: String(params.arrayStepX) }))
        }
        if (stage === 'arrayColStep') {
          if (!validPositiveNumber(value)) {
            return continueMessage(t("cad.session.column-spacing-must-be-greater-than-0"))
          }
          params.arrayStepX = value
          stage = 'arrayRowStep'
          return continueMessage(t("cad.session.column-spacing-is-set-to-p0-please-enter-row-spa", { p0: String(value), p1: String(params.arrayStepY) }))
        }
        if (stage === 'arrayRowStep') {
          if (!validPositiveNumber(value)) {
            return continueMessage(t("cad.session.line-spacing-must-be-greater-than-0"))
          }
          params.arrayStepY = value
          const res = applyArrayRect()
          if (res.done) done = true
          return res
        }
        if (stage === 'arrayCount') {
          if (!Number.isInteger(value) || value < 2) {
            return continueMessage(t("cad.session.the-number-of-items-must-be-an-integer-greater-t-2"))
          }
          params.polarCount = value
          stage = 'arrayAngle'
          return continueMessage(t("cad.session.the-number-of-items-has-been-set-to-p0-please-en", { p0: String(value), p1: String(params.polarAngle) }))
        }
        if (stage === 'arrayAngle') {
          if (!validPolarAngle(value)) {
            return continueMessage(t("cad.session.the-total-opening-angle-must-be-a-non-zero-value"))
          }
          params.polarAngle = value
          const center = collectedPoints[0]
          const res = applyArrayPolar(center[0], center[1], params.polarCount)
          if (res.done) done = true
          return res
        }
      }
      if (toolId === 'fillet' && stage === 'awaitRadius') {
        if (!Number.isFinite(value) || value < 0) {
          return continueMessage(t("cad.session.corner-radius-must-be-non-negative"))
        }
        params.filletRadius = value
        stage = firstLineId === null ? 'pickFirst' : 'pickSecond'
        return continueMessage(t("cad.session.corner-radius-set-to-p0", { p0: String(value) }))
      }
      if (toolId === 'chamfer' && stage === 'awaitDistance') {
        if (!Number.isFinite(value) || value < 0) {
          return continueMessage(t("cad.session.the-chamfer-distance-must-be-non-negative"))
        }
        params.chamferDistance = value
        stage = firstLineId === null ? 'pickFirst' : 'pickSecond'
        return continueMessage(t("cad.session.the-chamfer-distance-has-been-set-to-p0", { p0: String(value) }))
      }
      if (toolId === 'divide') {
        if (stage === 'pickEntity') {
          const n = Math.round(value)
          if (!Number.isFinite(n) || n < 2) return continueMessage(t("cad.session.the-number-of-segments-must-be-2"))
          params.divideSegments = n
          return continueMessage(t("cad.session.the-number-of-segments-has-been-set-to-p0-please", { p0: String(n) }))
        }
        if (stage === 'awaitSegments') {
          const res = applyDivide(targetId, value)
          if (res.done) done = true
          return res
        }
      }
      if (toolId === 'measure') {
        if (stage === 'pickEntity') {
          if (!Number.isFinite(value) || value <= 0) return continueMessage(t("cad.session.the-distance-length-must-be-0"))
          params.measureDistance = value
          return continueMessage(t("cad.session.gap-length-is-set-to-p0-please-select-object", { p0: String(value) }))
        }
        if (stage === 'awaitDistance') {
          const res = applyMeasure(targetId, value)
          if (res.done) done = true
          return res
        }
      }
      if (toolId === 'offset' && stage === 'awaitDistance') {
        if (!Number.isFinite(value) || value <= 0) {
          return continueMessage(t("cad.session.offset-distance-must-be-greater-than-0"))
        }
        offsetDistance = value
        throughMode = false
        context.onOffsetDistance?.(value)
        stage = 'pickEntity'
        return continueMessage(t("cad.session.offset-distance-set-to-p0-please-select-objects", { p0: String(value) }))
      }
      return null
    },

    clickPoint(x, y) {
      if (stage === 'select') {
        const hit = editor.hitTest(x, y, hitTolerance())
        if (hit !== null) {
          if (editor.selection.has(hit)) editor.removeSelection([hit])
          else editor.select(hit, true)
          return continueMessage(t("cad.session.p0-objects-selected-enter-to-confirm-to-continue", { p0: String(selectedCount()) }))
        }
        return continueMessage(t("cad.session.the-entity-is-not-clicked-you-can-select-it-with"))
      }

      if (stage === 'basePoint') {
        collectedPoints.push([x, y])
        if (toolId === 'move' || toolId === 'copy') stage = 'secondPoint'
        else if (toolId === 'rotate') stage = 'angle'
        else if (toolId === 'scale') stage = 'factor'
        return continueMessage()
      }
      if (stage === 'secondPoint') {
        done = true
        return applyTransformTwoPoints(collectedPoints[0], [x, y])
      }
      if (stage === 'axis1') {
        collectedPoints.push([x, y])
        stage = 'axis2'
        return continueMessage()
      }
      if (stage === 'axis2') {
        done = true
        return applyTransformTwoPoints(collectedPoints[0], [x, y])
      }
      if (stage === 'angle') {
        done = true
        return applyTransformTwoPoints(collectedPoints[0], [x, y])
      }
      if (stage === 'factor') {
        // 缩放支持第 2 点或回车确认默认比例因子
        done = true
        return applyScaleFactor(collectedPoints[0][0], collectedPoints[0][1], params.scaleFactor)
      }
      if (stage === 'center') {
        collectedPoints.push([x, y])
        stage = 'count'
        return continueMessage()
      }
      if (stage === 'arrayCenter') {
        collectedPoints.push([x, y])
        stage = 'arrayCount'
        return continueMessage(t("cad.session.center-specified-please-enter-the-number-of-item", { p0: String(params.polarCount) }))
      }
      if (stage === 'count') {
        done = true
        return applyArrayPolar(collectedPoints[0][0], collectedPoints[0][1], params.polarCount)
      }

      if (toolId === 'fillet' || toolId === 'chamfer') {
        const id = editor.hitTest(x, y, hitTolerance())
        if (id === null) return continueMessage(t("cad.session.click-a-line"))
        if (stage === 'pickFirst') {
          firstLineId = id
          stage = 'pickSecond'
          return continueMessage(t("cad.session.the-first-line-has-been-selected-please-select-t"))
        }
        if (stage === 'pickSecond') {
          if (firstLineId === id) return continueMessage(t("cad.commands.cannot-select-the-same-line-twice"))
          const first = firstLineId
          firstLineId = null
          stage = 'pickFirst'
          done = true
          if (toolId === 'fillet') {
            const res = editor.fillet(first, id, params.filletRadius)
            return finishMessage(
              res.changed ? t("cad.commands.corners-rounded-r-p0", { p0: String(params.filletRadius) }) : res.reason,
              res.changed,
            )
          }
          const res = editor.chamfer(first, id, params.chamferDistance)
          return finishMessage(
            res.changed ? t("cad.commands.beveled-p0", { p0: String(params.chamferDistance) }) : res.reason,
            res.changed,
          )
        }
      }

      if (toolId === 'divide' && stage === 'pickEntity') {
        const id = editor.hitTest(x, y, hitTolerance())
        if (id === null) return continueMessage(t("cad.session.please-click-on-the-entity-you-want-to-determine"))
        targetId = id
        stage = 'awaitSegments'
        return continueMessage(t("cad.session.please-enter-the-number-of-equal-segments-curren", { p0: String(params.divideSegments) }))
      }

      if (toolId === 'measure' && stage === 'pickEntity') {
        const id = editor.hitTest(x, y, hitTolerance())
        if (id === null) return continueMessage(t("cad.session.please-click-on-the-entity-you-want-to-divide-in"))
        targetId = id
        stage = 'awaitDistance'
        return continueMessage(t("cad.session.please-enter-the-distance-length-current-p0", { p0: String(params.measureDistance) }))
      }

      if (toolId === 'offset') {
        if (stage === 'pickEntity') {
          const id = editor.hitTest(x, y, hitTolerance())
          if (id === null) return continueMessage(t("cad.commands.please-click-on-the-entity-you-want-to-offset"))
          targetId = id
          stage = 'pickSide'
          return continueMessage(throughMode ? t("cad.session.specify-through-point") : t("cad.session.click-the-side-to-offset"))
        }
        if (stage === 'pickSide') {
          const source = editor.entities.find((entity) => entity.id === targetId)
          if (source === undefined) {
            stage = 'pickEntity'
            targetId = null
            return continueMessage(t("cad.session.the-original-image-entity-does-not-exist-please"))
          }
          const dist = throughMode
            ? offsetDistanceToPoint(source, { x, y })
            : offsetDistance
          const createdId = dist !== null && dist > 0
            ? editor.offsetEntity(targetId, dist, { x, y })
            : null
          const finishedId = createdId
          stage = 'pickEntity'
          targetId = null
          if (finishedId === null) {
            return continueMessage(t("cad.session.this-entity-does-not-support-offset-in-this-dist"))
          }
          return {
            done: false,
            changed: true,
            message: throughMode
              ? t("cad.session.pressed-through-point-offset-distance-p0", { p0: String(dist.toFixed(1)) })
              : t("cad.session.offset-distance-p0-continue-to-select-entities-o", { p0: String(dist) }),
          }
        }
      }

      return continueMessage(t("cad.session.please-complete-the-input-according-to-the-curre"))
    },

    finish() {
      if (stage === 'select') {
        if (selectedCount() === 0) {
          return continueMessage(t("cad.session.no-object-has-been-selected-please-click-or-sele"))
        }
        if (toolId === 'erase' || toolId === 'explode') {
          const res = toolId === 'erase' ? applyErase() : applyExplode()
          if (res.done) done = true
          return res
        }
        stage = firstActiveStage()
        return continueMessage(t("cad.session.p0-objects-selected", { p0: String(selectedCount()) }))
      }
      if (stage === 'apply' && (toolId === 'erase' || toolId === 'explode')) {
        const res = toolId === 'erase' ? applyErase() : applyExplode()
        if (res.done) done = true
        return res
      }
      if (toolId === 'array') {
        if (stage === 'arrayType') {
          arrayType = 'rectangular'
          stage = 'arrayRows'
          return continueMessage(t("cad.session.using-a-rectangular-array-please-enter-the-numbe", { p0: String(params.arrayRows) }))
        }
        if (stage === 'arrayRows') {
          if (!validPositiveInteger(params.arrayRows)) {
            return continueMessage(t("cad.session.the-number-of-rows-must-be-an-integer-greater-th"))
          }
          stage = 'arrayCols'
          return continueMessage(t("cad.session.the-number-of-rows-remains-p0-please-enter-the-n", { p0: String(params.arrayRows), p1: String(params.arrayCols) }))
        }
        if (stage === 'arrayCols') {
          if (!validPositiveInteger(params.arrayCols)) {
            return continueMessage(t("cad.session.the-number-of-columns-must-be-an-integer-greater"))
          }
          if (params.arrayRows === 1 && params.arrayCols === 1) {
            return continueMessage(t("cad.session.the-number-of-rows-and-columns-cannot-be-1-at-th"))
          }
          stage = 'arrayColStep'
          return continueMessage(t("cad.session.the-number-of-columns-remains-p0-please-enter-th", { p0: String(params.arrayCols), p1: String(params.arrayStepX) }))
        }
        if (stage === 'arrayColStep') {
          if (!validPositiveNumber(params.arrayStepX)) {
            return continueMessage(t("cad.session.column-spacing-must-be-greater-than-0"))
          }
          stage = 'arrayRowStep'
          return continueMessage(t("cad.session.column-spacing-remains-p0-please-enter-row-spaci", { p0: String(params.arrayStepX), p1: String(params.arrayStepY) }))
        }
        if (stage === 'arrayRowStep') {
          if (!validPositiveNumber(params.arrayStepY)) {
            return continueMessage(t("cad.session.line-spacing-must-be-greater-than-0"))
          }
          const res = applyArrayRect()
          if (res.done) done = true
          return res
        }
        if (stage === 'arrayCenter') {
          return continueMessage(t("cad.session.please-specify-the-center-point-of-the-circular"))
        }
        if (stage === 'arrayCount') {
          if (!Number.isInteger(params.polarCount) || params.polarCount < 2) {
            return continueMessage(t("cad.session.the-number-of-items-must-be-an-integer-greater-t-2"))
          }
          stage = 'arrayAngle'
          return continueMessage(t("cad.session.the-number-of-items-remains-p0-please-enter-the", { p0: String(params.polarCount), p1: String(params.polarAngle) }))
        }
        if (stage === 'arrayAngle') {
          if (!validPolarAngle(params.polarAngle)) {
            return continueMessage(t("cad.session.the-total-opening-angle-must-be-a-non-zero-value"))
          }
          const center = collectedPoints[0]
          const res = applyArrayPolar(center[0], center[1], params.polarCount)
          if (res.done) done = true
          return res
        }
      }
      if (toolId === 'scale' && stage === 'factor') {
        done = true
        return applyScaleFactor(collectedPoints[0][0], collectedPoints[0][1], params.scaleFactor)
      }
      if (toolId === 'scale' && stage === 'referenceLength') {
        return continueMessage(t("cad.session.please-enter-a-reference-length-greater-than-0"))
      }
      if (toolId === 'scale' && stage === 'newLength') {
        return continueMessage(t("cad.session.please-enter-a-new-length-greater-than-0"))
      }
      if (toolId === 'arrayPolar' && stage === 'count') {
        done = true
        return applyArrayPolar(collectedPoints[0][0], collectedPoints[0][1], params.polarCount)
      }
      if (toolId === 'divide' && stage === 'awaitSegments') {
        done = true
        return applyDivide(targetId, params.divideSegments)
      }
      if (toolId === 'measure' && stage === 'awaitDistance') {
        done = true
        return applyMeasure(targetId, params.measureDistance)
      }
      if (toolId === 'offset' && stage === 'awaitDistance') {
        stage = 'pickEntity'
        return continueMessage(t("cad.session.using-offset-distance-p0-select-the-object-to-of", { p0: String(offsetDistance) }))
      }
      if (toolId === 'offset' && (stage === 'pickEntity' || stage === 'pickSide')) {
        done = true
        return finishMessage(t("cad.session.offset-ended"), false)
      }
      if ((toolId === 'fillet' && stage === 'awaitRadius') || (toolId === 'chamfer' && stage === 'awaitDistance')) {
        stage = firstLineId === null ? 'pickFirst' : 'pickSecond'
        return continueMessage(t("cad.session.inherit-current-parameters-please-select-object"))
      }
      return finishMessage(t("cad.session.current-operation-cancelled"), false)
    },

    preview(cursorX, cursorY) {
      if (collectedPoints.length === 0) return []
      if (stage === 'secondPoint' || stage === 'axis2' || stage === 'angle') {
        const [bx, by] = collectedPoints[0]
        return [{ kind: 'polyline', points: [bx, by, cursorX, cursorY] }]
      }
      return []
    },
  }
}
