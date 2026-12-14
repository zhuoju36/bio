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
  c: { label: '闭合(C)', value: 'c', title: '闭合首尾并结束 [C]' },
  u: { label: '放弃(U)', value: 'u', title: '放弃上一个点 [U]' },
  d: { label: '直径(D)', value: 'd', title: '按直径/尺寸输入 [D]' },
  r: { label: '半径(R)', value: 'r', title: '按半径输入 [R]' },
  t: { label: '通过(T)', value: 't', title: '指定通过点 [T]' },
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
      chips.push({ label: '尺寸(D)', value: 'd', title: '输入矩形长,宽 [D]' })
      continue
    }
    if ((toolId === 'rotate' || toolId === 'scale') && key === 'c') {
      chips.push({
        label: '复制(C)',
        value: 'c',
        title: '保留原对象并生成副本 [C]',
        active: context.copyMode === true,
      })
      continue
    }
    if (toolId === 'scale' && key === 'r') {
      chips.push({
        label: '参照(R)',
        value: 'r',
        title: '按参照长度与新长度计算比例 [R]',
      })
      continue
    }
    if (toolId === 'chamfer' && key === 'd') {
      chips.push({ label: '距离(D)', value: 'd', title: '修改倒角距离 [D]' })
      continue
    }
    if (toolId === 'array' && (key === 'r' || key === 'p')) {
      chips.push({
        label: key === 'r' ? '矩形(R)' : '环形(P)',
        value: key,
        title: key === 'r' ? '矩形阵列（行列数与间距）' : '环形阵列（中心/数量/总张角）',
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
    chips.push({ label: '完成', action: 'finish', title: '确认/完成 (Enter)' })
  }
  if (context.active === true) {
    chips.push({ label: '取消', action: 'cancel', title: '取消命令 (Esc)' })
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
      return finishMessage('尚未选中任何对象：请点选或框选后按 Enter', false)
    }
    const removed = editor.deleteSelected()
    return removed > 0
      ? finishMessage(`已删除 ${removed} 个图元`)
      : finishMessage('没有可删除的图元', false)
  }

  function applyExplode() {
    if (selectedCount() === 0) {
      return finishMessage('尚未选中任何对象：请点选或框选后按 Enter', false)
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
        `${total > 0 ? `已炸开 ${total} 段；` : ''}${blockResult.message}`,
      )
    }
    if (total > 0) return finishMessage(`已炸开 ${total} 段`)
    return finishMessage(blockResult?.message ?? '没有可炸开的多段线或块插入', false)
  }

  function applyArrayRect() {
    if (selectedCount() === 0) return finishMessage('没有选中的对象', false)
    const rows = params.arrayRows
    const cols = params.arrayCols
    if (!validPositiveInteger(rows) || !validPositiveInteger(cols)) {
      return continueMessage('行数和列数必须是大于等于 1 的整数')
    }
    if (rows === 1 && cols === 1) {
      return continueMessage('行数和列数不能同时为 1')
    }
    if (!validPositiveNumber(params.arrayStepX) || !validPositiveNumber(params.arrayStepY)) {
      return continueMessage('列间距和行间距必须大于 0')
    }
    const ids = editor.arraySelected(rows, cols, params.arrayStepX, params.arrayStepY)
    return ids.length > 0
      ? finishMessage(`已矩形阵列 ${rows}×${cols}，生成 ${ids.length} 个副本`)
      : finishMessage('阵列参数没有产生副本', false)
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
    if (selectedCount() === 0) return finishMessage('没有选中的对象', false)
    if (toolId === 'move') {
      const moved = editor.moveSelected(p2[0] - p1[0], p2[1] - p1[1])
      return moved > 0
        ? finishMessage(`已移动 ${moved} 个图元`)
        : finishMessage('没有可移动的图元', false)
    }
    if (toolId === 'copy') {
      const ids = editor.copySelected(p2[0] - p1[0], p2[1] - p1[1])
      return ids.length > 0
        ? finishMessage(`已复制 ${ids.length} 个图元`)
        : finishMessage('没有可复制的图元', false)
    }
    if (toolId === 'mirror') {
      const ids = editor.mirrorSelected(p1[0], p1[1], p2[0], p2[1])
      return ids.length > 0
        ? finishMessage(`已镜像 ${ids.length} 个图元`)
        : finishMessage('镜像轴太短，无法镜像', false)
    }
    if (toolId === 'rotate') {
      const angle = Math.atan2(p2[1] - p1[1], p2[0] - p1[0])
      return applyRotateAngle(p1[0], p1[1], angle)
    }
    return finishMessage('未知命令阶段', false)
  }

  function applyRotateAngle(cx, cy, angleRad) {
    if (selectedCount() === 0) return finishMessage('没有选中的对象', false)
    const before = [...editor.selection]
    if (copyMode) duplicateAndSelect(editor, before, '复制旋转')
    const rotated = editor.rotateSelected(cx, cy, angleRad)
    return rotated > 0
      ? finishMessage(`已${copyMode ? '复制' : ''}旋转 ${rotated} 个图元（${((angleRad * 180) / Math.PI).toFixed(1)}°）`)
      : finishMessage('旋转角度为 0 或没有可旋转的图元', false)
  }

  function applyScaleFactor(cx, cy, factor) {
    if (selectedCount() === 0) return finishMessage('没有选中的对象', false)
    if (!Number.isFinite(factor) || factor <= 0) {
      return continueMessage('比例因子必须大于 0')
    }
    params.scaleFactor = factor
    const before = [...editor.selection]
    if (copyMode) duplicateAndSelect(editor, before, '复制缩放')
    const scaled = editor.scaleSelected(cx, cy, factor)
    return scaled > 0
      ? finishMessage(`已${copyMode ? '复制' : ''}缩放 ${scaled} 个图元（×${factor}）`)
      : finishMessage('没有可缩放的图元（比例不能等于 1）', false)
  }

  function applyArrayPolar(cx, cy, count) {
    if (selectedCount() === 0) return finishMessage('没有选中的对象', false)
    const n = Math.round(count)
    if (!Number.isFinite(n) || n < 2) {
      return continueMessage('项目数必须为大于等于 2 的整数')
    }
    params.polarCount = n
    const ids = editor.arrayPolarSelected(cx, cy, n, params.polarAngle)
    return ids.length > 0
      ? finishMessage(`已环形阵列 ${n} 个（${params.polarAngle}°）`)
      : finishMessage('环形阵列参数没有产生副本', false)
  }

  function applyDivide(id, segments) {
    const n = Math.round(segments)
    if (!Number.isFinite(n) || n < 2) {
      return continueMessage('等分段数必须是大于等于 2 的整数')
    }
    params.divideSegments = n
    const ids = editor.divideEntity(id, n)
    return ids.length > 0
      ? finishMessage(`已放置 ${ids.length} 个等分点`)
      : finishMessage('该图元不支持定数等分或长度为 0', false)
  }

  function applyMeasure(id, dist) {
    if (!Number.isFinite(dist) || dist <= 0) {
      return continueMessage('定距长度必须大于 0')
    }
    params.measureDistance = dist
    const ids = editor.measureEntity(id, dist)
    return ids.length > 0
      ? finishMessage(`已放置 ${ids.length} 个定距点`)
      : finishMessage('该图元不支持定距等分或长度不足', false)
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
        text = `${label}：选择对象（已选 ${selectedCount()} 个，点击添加/Shift 切换，框选，Enter 确认，Esc 取消）`
      } else if (stage === 'apply') {
        text = toolId === 'erase'
          ? `删除：将删除选中 ${selectedCount()} 个对象`
          : `炸开：将炸开选中的多段线/块插入（${selectedCount()} 个）`
      } else if (stage === 'arrayType') {
        text = `阵列：选择阵列类型 [矩形(R)/环形(P)] <${arrayType === 'polar' ? '环形' : '矩形'}>`
      } else if (stage === 'arrayRows') {
        text = `矩形阵列：输入行数 <当前 ${params.arrayRows}>`
      } else if (stage === 'arrayCols') {
        text = `矩形阵列：输入列数 <当前 ${params.arrayCols}>`
      } else if (stage === 'arrayColStep') {
        text = `矩形阵列：输入列间距 <当前 ${params.arrayStepX}>`
      } else if (stage === 'arrayRowStep') {
        text = `矩形阵列：输入行间距 <当前 ${params.arrayStepY}>`
      } else if (stage === 'arrayCenter') {
        text = '环形阵列：指定中心点'
      } else if (stage === 'arrayCount') {
        text = `环形阵列：输入项目数 <当前 ${params.polarCount}>`
      } else if (stage === 'arrayAngle') {
        text = `环形阵列：输入总张角（°）<当前 ${params.polarAngle}>`
      } else if (stage === 'basePoint') {
        text = `${label}：指定基点`
      } else if (stage === 'secondPoint') {
        text = `${label}：指定目标点或 @dx,dy / 直接距离`
      } else if (stage === 'axis1') {
        text = '镜像：指定镜像轴第一点'
      } else if (stage === 'axis2') {
        text = '镜像：指定镜像轴第二点'
      } else if (stage === 'angle') {
        text = `旋转：指定旋转角度（度数）或 [复制(C)] / 点方向${copyMode ? ' [已开启复制]' : ''}`
      } else if (stage === 'factor') {
        text = `缩放：指定比例因子或 [复制(C)/参照(R)] <当前 ${params.scaleFactor}>${copyMode ? ' [已开启复制]' : ''}`
      } else if (stage === 'referenceLength') {
        text = '缩放：指定参照长度（大于 0）'
      } else if (stage === 'newLength') {
        text = `缩放：指定新长度（参照长度 ${referenceLength}，大于 0）`
      } else if (stage === 'center') {
        text = '环形阵列：指定中心点'
      } else if (stage === 'count') {
        text = `环形阵列：输入项目数 <当前 ${params.polarCount}> 或回车完成`
      } else if (stage === 'pickFirst') {
        text = toolId === 'fillet'
          ? `圆角：选择第一条线或 [半径(R)] <R=${params.filletRadius}>`
          : `倒角：选择第一条线或 [距离(D)] <D=${params.chamferDistance}>`
      } else if (stage === 'pickSecond') {
        text = toolId === 'fillet'
          ? `圆角：选择第二条线或 [半径(R)] <R=${params.filletRadius}>`
          : `倒角：选择第二条线或 [距离(D)] <D=${params.chamferDistance}>`
      } else if (stage === 'awaitRadius') {
        text = `圆角：输入新的圆角半径 <当前 ${params.filletRadius}>`
      } else if (stage === 'awaitDistance' && toolId === 'chamfer') {
        text = `倒角：输入新的倒角距离 <当前 ${params.chamferDistance}>`
      } else if (stage === 'pickEntity' && toolId === 'divide') {
        text = `定数等分：选择要等分的对象 <分段 ${params.divideSegments}>`
      } else if (stage === 'awaitSegments') {
        text = `定数等分：输入线段数目 <当前 ${params.divideSegments}>`
      } else if (stage === 'pickEntity' && toolId === 'measure') {
        text = `定距等分：选择要定距等分的对象 <距离 ${params.measureDistance}>`
      } else if (stage === 'awaitDistance' && toolId === 'measure') {
        text = `定距等分：指定线段长度 <当前 ${params.measureDistance}>`
      } else if (stage === 'awaitDistance' && toolId === 'offset') {
        text = `偏移：指定偏移距离或 [通过(T)] <当前 ${offsetDistance}>`
      } else if (stage === 'pickEntity' && toolId === 'offset') {
        text = throughMode ? '偏移：选择要偏移的对象（通过点模式）' : `偏移：选择要偏移的对象（距离 ${offsetDistance}）`
      } else if (stage === 'pickSide' && toolId === 'offset') {
        text = throughMode ? '偏移：指定通过点' : `偏移：指定偏移一侧的点（距离 ${offsetDistance}）`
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
          return continueMessage(`矩形阵列：请输入行数 <当前 ${params.arrayRows}>`)
        }
        if (option === 'p') {
          arrayType = 'polar'
          stage = 'arrayCenter'
          return continueMessage('环形阵列：请指定中心点')
        }
      }
      if ((toolId === 'rotate' && stage === 'angle') || (toolId === 'scale' && stage === 'factor')) {
        if (option === 'c') {
          copyMode = !copyMode
          return continueMessage(copyMode ? '已开启复制模式' : '已关闭复制模式')
        }
      }
      if (toolId === 'scale' && stage === 'factor' && option === 'r') {
        stage = 'referenceLength'
        return continueMessage('缩放：请输入参照长度（大于 0）')
      }
      if (toolId === 'fillet' && option === 'r' && (stage === 'pickFirst' || stage === 'pickSecond')) {
        stage = 'awaitRadius'
        return continueMessage(`请输入圆角半径 <${params.filletRadius}>`)
      }
      if (toolId === 'chamfer' && option === 'd' && (stage === 'pickFirst' || stage === 'pickSecond')) {
        stage = 'awaitDistance'
        return continueMessage(`请输入倒角距离 <${params.chamferDistance}>`)
      }
      if (toolId === 'offset' && stage === 'awaitDistance' && option === 't') {
        throughMode = true
        stage = 'pickEntity'
        return continueMessage('已切换为通过点偏移：请选择要偏移的对象')
      }
      return continueMessage('当前步骤不支持该选项')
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
          return continueMessage('参照长度必须大于 0')
        }
        referenceLength = value
        stage = 'newLength'
        return continueMessage(`参照长度已设为 ${value}，请输入新长度（大于 0）`)
      }
      if (toolId === 'scale' && stage === 'newLength') {
        if (!validPositiveNumber(value)) {
          return continueMessage('新长度必须大于 0')
        }
        if (!validPositiveNumber(referenceLength)) {
          stage = 'referenceLength'
          return continueMessage('参照长度无效，请重新输入参照长度（大于 0）')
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
            return continueMessage('行数必须是大于等于 1 的整数')
          }
          params.arrayRows = value
          stage = 'arrayCols'
          return continueMessage(`行数已设为 ${value}，请输入列数 <当前 ${params.arrayCols}>`)
        }
        if (stage === 'arrayCols') {
          if (!validPositiveInteger(value)) {
            return continueMessage('列数必须是大于等于 1 的整数')
          }
          if (params.arrayRows === 1 && value === 1) {
            return continueMessage('行数和列数不能同时为 1')
          }
          params.arrayCols = value
          stage = 'arrayColStep'
          return continueMessage(`列数已设为 ${value}，请输入列间距 <当前 ${params.arrayStepX}>`)
        }
        if (stage === 'arrayColStep') {
          if (!validPositiveNumber(value)) {
            return continueMessage('列间距必须大于 0')
          }
          params.arrayStepX = value
          stage = 'arrayRowStep'
          return continueMessage(`列间距已设为 ${value}，请输入行间距 <当前 ${params.arrayStepY}>`)
        }
        if (stage === 'arrayRowStep') {
          if (!validPositiveNumber(value)) {
            return continueMessage('行间距必须大于 0')
          }
          params.arrayStepY = value
          const res = applyArrayRect()
          if (res.done) done = true
          return res
        }
        if (stage === 'arrayCount') {
          if (!Number.isInteger(value) || value < 2) {
            return continueMessage('项目数必须是大于等于 2 的整数')
          }
          params.polarCount = value
          stage = 'arrayAngle'
          return continueMessage(`项目数已设为 ${value}，请输入总张角 <当前 ${params.polarAngle}>`)
        }
        if (stage === 'arrayAngle') {
          if (!validPolarAngle(value)) {
            return continueMessage('总张角必须是 -360 ~ 360 之间的非零数值')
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
          return continueMessage('圆角半径必须是非负数')
        }
        params.filletRadius = value
        stage = firstLineId === null ? 'pickFirst' : 'pickSecond'
        return continueMessage(`圆角半径已设为 ${value}`)
      }
      if (toolId === 'chamfer' && stage === 'awaitDistance') {
        if (!Number.isFinite(value) || value < 0) {
          return continueMessage('倒角距离必须是非负数')
        }
        params.chamferDistance = value
        stage = firstLineId === null ? 'pickFirst' : 'pickSecond'
        return continueMessage(`倒角距离已设为 ${value}`)
      }
      if (toolId === 'divide') {
        if (stage === 'pickEntity') {
          const n = Math.round(value)
          if (!Number.isFinite(n) || n < 2) return continueMessage('分段数须 ≥ 2')
          params.divideSegments = n
          return continueMessage(`分段数已设为 ${n}，请选择要等分的对象`)
        }
        if (stage === 'awaitSegments') {
          const res = applyDivide(targetId, value)
          if (res.done) done = true
          return res
        }
      }
      if (toolId === 'measure') {
        if (stage === 'pickEntity') {
          if (!Number.isFinite(value) || value <= 0) return continueMessage('定距长度须 > 0')
          params.measureDistance = value
          return continueMessage(`定距长度已设为 ${value}，请选择对象`)
        }
        if (stage === 'awaitDistance') {
          const res = applyMeasure(targetId, value)
          if (res.done) done = true
          return res
        }
      }
      if (toolId === 'offset' && stage === 'awaitDistance') {
        if (!Number.isFinite(value) || value <= 0) {
          return continueMessage('偏移距离必须大于 0')
        }
        offsetDistance = value
        throughMode = false
        context.onOffsetDistance?.(value)
        stage = 'pickEntity'
        return continueMessage(`偏移距离已设为 ${value}，请选择要偏移的对象`)
      }
      return null
    },

    clickPoint(x, y) {
      if (stage === 'select') {
        const hit = editor.hitTest(x, y, hitTolerance())
        if (hit !== null) {
          if (editor.selection.has(hit)) editor.removeSelection([hit])
          else editor.select(hit, true)
          return continueMessage(`已选 ${selectedCount()} 个对象（Enter 确认继续）`)
        }
        return continueMessage('未点中图元（可框选或点中图元后按 Enter）')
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
        return continueMessage(`已指定中心，请输入项目数 <当前 ${params.polarCount}>`)
      }
      if (stage === 'count') {
        done = true
        return applyArrayPolar(collectedPoints[0][0], collectedPoints[0][1], params.polarCount)
      }

      if (toolId === 'fillet' || toolId === 'chamfer') {
        const id = editor.hitTest(x, y, hitTolerance())
        if (id === null) return continueMessage('请点击一条线段')
        if (stage === 'pickFirst') {
          firstLineId = id
          stage = 'pickSecond'
          return continueMessage('已选第一条线，请选第二条线')
        }
        if (stage === 'pickSecond') {
          if (firstLineId === id) return continueMessage('不能选同一条线')
          const first = firstLineId
          firstLineId = null
          stage = 'pickFirst'
          done = true
          if (toolId === 'fillet') {
            const res = editor.fillet(first, id, params.filletRadius)
            return finishMessage(
              res.changed ? `已圆角（R=${params.filletRadius}）` : res.reason,
              res.changed,
            )
          }
          const res = editor.chamfer(first, id, params.chamferDistance)
          return finishMessage(
            res.changed ? `已倒角（${params.chamferDistance}）` : res.reason,
            res.changed,
          )
        }
      }

      if (toolId === 'divide' && stage === 'pickEntity') {
        const id = editor.hitTest(x, y, hitTolerance())
        if (id === null) return continueMessage('请点击要定数等分的图元')
        targetId = id
        stage = 'awaitSegments'
        return continueMessage(`请输入等分段数 <当前 ${params.divideSegments}>`)
      }

      if (toolId === 'measure' && stage === 'pickEntity') {
        const id = editor.hitTest(x, y, hitTolerance())
        if (id === null) return continueMessage('请点击要定距等分的图元')
        targetId = id
        stage = 'awaitDistance'
        return continueMessage(`请输入定距长度 <当前 ${params.measureDistance}>`)
      }

      if (toolId === 'offset') {
        if (stage === 'pickEntity') {
          const id = editor.hitTest(x, y, hitTolerance())
          if (id === null) return continueMessage('请点击要偏移的图元')
          targetId = id
          stage = 'pickSide'
          return continueMessage(throughMode ? '请指定通过点' : '请点击偏移一侧')
        }
        if (stage === 'pickSide') {
          const source = editor.entities.find((entity) => entity.id === targetId)
          if (source === undefined) {
            stage = 'pickEntity'
            targetId = null
            return continueMessage('原图元不存在，请重新选择')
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
            return continueMessage('该图元不支持此距离/方向的偏移，请重选图元')
          }
          return {
            done: false,
            changed: true,
            message: throughMode
              ? `已按通过点偏移（距离 ${dist.toFixed(1)}）`
              : `已偏移（距离 ${dist}），继续选图元或 Enter 结束`,
          }
        }
      }

      return continueMessage('请按当前提示完成输入')
    },

    finish() {
      if (stage === 'select') {
        if (selectedCount() === 0) {
          return continueMessage('尚未选中任何对象：请点选或框选后按 Enter')
        }
        if (toolId === 'erase' || toolId === 'explode') {
          const res = toolId === 'erase' ? applyErase() : applyExplode()
          if (res.done) done = true
          return res
        }
        stage = firstActiveStage()
        return continueMessage(`已选中 ${selectedCount()} 个对象`)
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
          return continueMessage(`使用矩形阵列，请输入行数 <当前 ${params.arrayRows}>`)
        }
        if (stage === 'arrayRows') {
          if (!validPositiveInteger(params.arrayRows)) {
            return continueMessage('行数必须是大于等于 1 的整数')
          }
          stage = 'arrayCols'
          return continueMessage(`行数保持 ${params.arrayRows}，请输入列数 <当前 ${params.arrayCols}>`)
        }
        if (stage === 'arrayCols') {
          if (!validPositiveInteger(params.arrayCols)) {
            return continueMessage('列数必须是大于等于 1 的整数')
          }
          if (params.arrayRows === 1 && params.arrayCols === 1) {
            return continueMessage('行数和列数不能同时为 1')
          }
          stage = 'arrayColStep'
          return continueMessage(`列数保持 ${params.arrayCols}，请输入列间距 <当前 ${params.arrayStepX}>`)
        }
        if (stage === 'arrayColStep') {
          if (!validPositiveNumber(params.arrayStepX)) {
            return continueMessage('列间距必须大于 0')
          }
          stage = 'arrayRowStep'
          return continueMessage(`列间距保持 ${params.arrayStepX}，请输入行间距 <当前 ${params.arrayStepY}>`)
        }
        if (stage === 'arrayRowStep') {
          if (!validPositiveNumber(params.arrayStepY)) {
            return continueMessage('行间距必须大于 0')
          }
          const res = applyArrayRect()
          if (res.done) done = true
          return res
        }
        if (stage === 'arrayCenter') {
          return continueMessage('请指定环形阵列中心点（点击或输入 x,y）')
        }
        if (stage === 'arrayCount') {
          if (!Number.isInteger(params.polarCount) || params.polarCount < 2) {
            return continueMessage('项目数必须是大于等于 2 的整数')
          }
          stage = 'arrayAngle'
          return continueMessage(`项目数保持 ${params.polarCount}，请输入总张角 <当前 ${params.polarAngle}>`)
        }
        if (stage === 'arrayAngle') {
          if (!validPolarAngle(params.polarAngle)) {
            return continueMessage('总张角必须是 -360 ~ 360 之间的非零数值')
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
        return continueMessage('请输入参照长度（大于 0）')
      }
      if (toolId === 'scale' && stage === 'newLength') {
        return continueMessage('请输入新长度（大于 0）')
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
        return continueMessage(`使用偏移距离 ${offsetDistance}，请选择要偏移的对象`)
      }
      if (toolId === 'offset' && (stage === 'pickEntity' || stage === 'pickSide')) {
        done = true
        return finishMessage('已结束偏移', false)
      }
      if ((toolId === 'fillet' && stage === 'awaitRadius') || (toolId === 'chamfer' && stage === 'awaitDistance')) {
        stage = firstLineId === null ? 'pickFirst' : 'pickSecond'
        return continueMessage('沿用当前参数，请选择对象')
      }
      return finishMessage('已取消当前操作', false)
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
