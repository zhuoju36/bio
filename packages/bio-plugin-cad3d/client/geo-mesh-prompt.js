/**
 * 网格命令的 Rhino 式命令行逐步提示会话（P297）。
 *
 * 背景：P246/P248/P250/P288 的网格命令已经有「选择 → 预览 → apply/cancel」，
 * 但参数入口仍是**非模态对话框**（布尔/减面/重网格/四边重网格/导出）或一次
 * 只带一个选项的命令行（`mesh.weld angle 30`）。与 P289 的曲面命令一样，用户
 * 已经习惯「命令启动 → 命令行逐步问 → Enter 默认 / Backspace 回退 / Esc 零写入」。
 *
 * 本模块把剩余网格命令的主入口改成同构的命令行状态机：
 *
 *   命令启动（选择交给 awaitSelection；预选直接通过）
 *     → 参数步骤（每步有默认值，Enter 接受并前进；键入数值/选项名同步刷新预览）
 *     → 确认（预览已经在内核算过；Enter 应用 = 一条 undo，Esc 取消 = 零写入）
 *
 * 设计要点（与 `geo-surface-prompt.js` 同一套口径）：
 *  - **只做状态机与纯解析**：dock 提示、视口预览、内核请求、文档写入全部通过
 *    注入接口；可在 Node 里直接断言步骤、默认值、零写入取消；
 *  - 预览走注入的 `previewEdit/previewBoolean/previewRepair`（内核临时结果 →
 *    读回 → 不写文档）；输入中预览由 dock 的 `onInput` 逐字符触发；
 *  - 失败的预览只写提示行注记，不阻止用户改参数重试；应用失败同样留在会话；
 *  - 选择是**非模态**的：会话期间改选/撤销会按新选择重新复核并刷新预览；
 *  - 导入/导出没有内核预览：导入是「格式 → 文件选择」，导出是「格式 → 文件名
 *    → 下载」；浏览器不能按本地路径读文件，`path` 只对导出（下载名）有意义，
 *    导入会明确拒绝并指向文件选择。
 */

import { formatNumber } from './geo-model.js'

/** 本会话覆盖的网格命令。 */
export const MESH_PROMPT_KINDS = Object.freeze([
  'boolean',
  'simplify',
  'remesh',
  'quadremesh',
  'repair',
  'weld',
  'unweld',
  'fillHoles',
  'import',
  'export',
])

/** 命令 → 中文名（提示行/通知共用一份口径）。 */
export const MESH_PROMPT_LABELS = Object.freeze({
  boolean: '网格布尔',
  simplify: '网格减面',
  remesh: '网格重网格',
  quadremesh: '四边重网格',
  repair: '网格修复',
  weld: '网格焊接',
  unweld: '网格拆分',
  fillHoles: '网格补洞',
  import: '导入网格',
  export: '导出网格',
})

/** 取消/退出命令行的键入别名（与选择/绘制/曲面会话一致）。 */
const CANCEL_TOKENS = Object.freeze(['x', 'esc', 'cancel', '取消', '退出'])
/** 重选（只用于「选择非法」状态）。 */
const RESELECT_TOKENS = Object.freeze(['select', 'sel', '选择', '重选', '重新选择'])

/** 与内核/HTTP 同口径的范围常量（客户端先拦，零请求）。 */
export const MESH_SIMPLIFY_PERCENT_MIN = 5
export const MESH_SIMPLIFY_PERCENT_MAX = 95
export const MESH_FILL_MAX_EDGES = 4096
export const MESH_ANGLE_MAX = 180

/** 布尔运算别名：值 + 中文/英文短名。 */
const BOOLEAN_ALIASES = Object.freeze({
  union: 'union',
  u: 'union',
  并集: 'union',
  difference: 'difference',
  d: 'difference',
  差集: 'difference',
  intersection: 'intersection',
  i: 'intersection',
  交集: 'intersection',
})

/** 是/否别名（KeepInput、布尔/焊接开关共用）。 */
const YES_TOKENS = Object.freeze(['yes', 'y', 'on', 'true', '1', '是', '保留', '开'])
const NO_TOKENS = Object.freeze(['no', 'n', 'off', 'false', '0', '否', '不保留', '关'])

/** 拆分模式别名。 */
const UNWELD_MODE_ALIASES = Object.freeze({
  angle: 'angle',
  a: 'angle',
  按角: 'angle',
  edges: 'edges',
  edge: 'edges',
  e: 'edges',
  按边: 'edges',
})

/** 交换格式别名。 */
const FORMAT_ALIASES = Object.freeze({
  auto: 'auto',
  自动: 'auto',
  obj: 'obj',
  stl: 'stl',
  ply: 'ply',
})

/** `1` 而不是 `1.000`；`2.5` 保留小数。 */
function formatScalar(value) {
  if (!Number.isFinite(value)) return '—'
  return String(Number(value.toFixed(6)))
}

/** 每个数字去掉无意义尾零后的展示（米/度共用）。 */
function formatMeasure(value, unit) {
  if (!Number.isFinite(value)) return '—'
  return `${Number(value.toFixed(4))} ${unit}`
}

/**
 * 解析数字，接受 `50`、`50%`、`0.25m`、`30°`、`30 度`。
 *
 * @returns {{ok:true, value:number} | {ok:false, message:string}}
 */
export function parseMeshPromptNumber(text) {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (raw === '') return { ok: false, message: '需要一个数字。' }
  const stripped = raw
    .replace(/[°度]\s*$/, '')
    .replace(/\s*(m|米)\s*$/i, '')
    .replace(/%\s*$/, '')
    .trim()
  const value = Number(stripped)
  if (!Number.isFinite(value)) return { ok: false, message: `「${raw}」不是有效数字。` }
  return { ok: true, value }
}

/** 百分比（5–95）；`0.5` 是比例不是百分比，明确拒绝而不是猜。 */
export function parseMeshSimplifyPercent(text) {
  const parsed = parseMeshPromptNumber(text)
  if (!parsed.ok) return parsed
  if (parsed.value < MESH_SIMPLIFY_PERCENT_MIN || parsed.value > MESH_SIMPLIFY_PERCENT_MAX) {
    return {
      ok: false,
      message:
        `减面百分比必须在 ${MESH_SIMPLIFY_PERCENT_MIN}–${MESH_SIMPLIFY_PERCENT_MAX} 之间` +
        `（当前 ${formatScalar(parsed.value)}）；50 表示三角数减半。`,
    }
  }
  return parsed
}

/** 目标边长（m，> 0）；空白在 allowAuto 时表示「自动」。 */
export function parseMeshPromptLength(text, allowAuto) {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (raw === '') {
    return allowAuto === true
      ? { ok: true, value: undefined }
      : { ok: false, message: '目标边长不能为空（单位 m，> 0）。' }
  }
  const parsed = parseMeshPromptNumber(raw)
  if (!parsed.ok) return parsed
  if (!(parsed.value > 0)) {
    return {
      ok: false,
      message: `目标边长必须大于 0（当前 ${formatScalar(parsed.value)}）。`,
    }
  }
  return parsed
}

/** 角度（0, 180]；焊接 180 = 合并全部重合点。 */
export function parseMeshPromptAngle(text) {
  const parsed = parseMeshPromptNumber(text)
  if (!parsed.ok) return parsed
  if (!(parsed.value > 0) || parsed.value > MESH_ANGLE_MAX) {
    return {
      ok: false,
      message: `角度必须在 (0, ${MESH_ANGLE_MAX}] 度之间（当前 ${formatScalar(parsed.value)}）。`,
    }
  }
  return parsed
}

/** 目标面数提示（正整数或留空）。 */
export function parseMeshPromptQuadCount(text) {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (raw === '') return { ok: true, value: undefined }
  const parsed = parseMeshPromptNumber(raw)
  if (!parsed.ok) return parsed
  if (!Number.isInteger(parsed.value) || parsed.value < 1) {
    return { ok: false, message: `目标面数提示必须是 ≥1 的整数（当前 ${formatScalar(parsed.value)}）。` }
  }
  return { ok: true, value: parsed.value }
}

/** 最大边界环边数（3–4096 整数）。 */
export function parseMeshPromptMaxEdges(text) {
  const parsed = parseMeshPromptNumber(text)
  if (!parsed.ok) return parsed
  if (!Number.isInteger(parsed.value) || parsed.value < 3 || parsed.value > MESH_FILL_MAX_EDGES) {
    return {
      ok: false,
      message: `最大边数必须是 3–${MESH_FILL_MAX_EDGES} 的整数（当前 ${formatScalar(parsed.value)}）。`,
    }
  }
  return parsed
}

/** 迭代次数（1–100 整数）。 */
export function parseMeshPromptIterations(text) {
  const parsed = parseMeshPromptNumber(text)
  if (!parsed.ok) return parsed
  if (!Number.isInteger(parsed.value) || parsed.value < 1 || parsed.value > 100) {
    return { ok: false, message: `迭代次数必须是 1–100 的整数（当前 ${formatScalar(parsed.value)}）。` }
  }
  return parsed
}

/** 布尔运算文本 → 内核 op；不认识返回 undefined。 */
export function parseMeshPromptBooleanOp(text) {
  const raw = typeof text === 'string' ? text.trim().toLowerCase() : ''
  return BOOLEAN_ALIASES[raw]
}

/** 是/否文本 → 布尔；不认识返回 undefined。 */
export function parseMeshPromptYesNo(text) {
  const raw = typeof text === 'string' ? text.trim().toLowerCase() : ''
  if (YES_TOKENS.includes(raw)) return true
  if (NO_TOKENS.includes(raw)) return false
  return undefined
}

/** 拆分模式文本 → angle/edges；不认识返回 undefined。 */
export function parseMeshPromptUnweldMode(text) {
  const raw = typeof text === 'string' ? text.trim().toLowerCase() : ''
  return UNWELD_MODE_ALIASES[raw]
}

/** 交换格式文本 → obj/stl/ply/auto；不认识返回 undefined。 */
export function parseMeshPromptFormat(text) {
  const raw = typeof text === 'string' ? text.trim().toLowerCase() : ''
  return FORMAT_ALIASES[raw]
}

/**
 * 导出下载名 → 安全文件名。
 *
 * 浏览器只认文件名（下载目录由用户/浏览器决定），所以路径里的目录部分被
 * 丢掉；返回 `{ok:true, name, strippedDir}`。空名/非法字符由调用方兜底。
 */
export function normalizeMeshExportName(text) {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (raw === '') return { ok: true, name: '' }
  const base = raw.split(/[\\/]/).pop() ?? ''
  const name = base.replace(/[\u0000-\u001f<>:"|?*]/g, '').trim()
  if (name === '') {
    return { ok: false, message: `下载文件名「${raw}」不合法；请给一个文件名（例如 wall.obj）。` }
  }
  return { ok: true, name, strippedDir: base !== raw }
}

/** 网格对象 id 列表 → 简短选择摘要。 */
function idsSummary(ids) {
  const list = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id !== '') : []
  return list.length === 0 ? '未选择' : list.join(' + ')
}

/**
 * 步骤表（顺序即 Rhino 的提问顺序）。
 *
 * `repair` 没有参数步骤（三个开关在提示行里随时可点/可键入），启动即到确认；
 * `unweld` 的「角度」步骤只在按角模式出现（按边模式用当前选中的边）。
 */
export function meshPromptSteps(kind, values) {
  switch (kind) {
    case 'boolean':
      return [
        {
          id: 'op',
          kind: 'choice',
          label: '布尔运算',
          hint: 'union / difference / intersection',
          choices: [
            { value: 'union', label: '并集 union' },
            { value: 'difference', label: '差集 difference（a − b）' },
            { value: 'intersection', label: '交集 intersection' },
          ],
        },
        {
          id: 'keepInput',
          kind: 'choice',
          label: '保留输入',
          hint: 'yes / no（No = 结果替换两个输入）',
          choices: [
            { value: 'yes', label: '保留输入 Yes' },
            { value: 'no', label: '删除输入 No' },
          ],
        },
      ]
    case 'simplify':
      return [
        {
          id: 'percent',
          kind: 'number',
          label: `减面百分比（${MESH_SIMPLIFY_PERCENT_MIN}–${MESH_SIMPLIFY_PERCENT_MAX}）`,
          hint: '50 表示三角数减半',
        },
      ]
    case 'remesh':
      return [
        {
          id: 'targetEdgeLength',
          kind: 'number',
          label: '目标边长（m，留空=平均边长）',
          hint: '正数；留空交给内核按当前平均边长自动',
          allowBlank: true,
        },
      ]
    case 'quadremesh':
      return [
        {
          id: 'targetEdgeLength',
          kind: 'number',
          label: '目标边长（m，必填）',
          hint: '正数；四边重网格的规划主参数',
        },
        {
          id: 'targetQuadCount',
          kind: 'number',
          label: '目标面数提示（可留空）',
          hint: '只用于对照，不承诺面数',
          allowBlank: true,
        },
      ]
    case 'repair':
      return []
    case 'weld':
      return [
        {
          id: 'angleDeg',
          kind: 'number',
          label: '焊接角度（0–180°）',
          hint: '180 = 合并全部重合点；越小越保留硬边',
        },
      ]
    case 'unweld': {
      const modeStep = {
        id: 'mode',
        kind: 'choice',
        label: '拆分方式',
        hint: 'angle（按二面角）/ edges（按选中边）',
        choices: [
          { value: 'angle', label: '按角 angle' },
          { value: 'edges', label: '按边 edges' },
        ],
      }
      if (values?.mode === 'edges') return [modeStep]
      return [
        modeStep,
        {
          id: 'angleDeg',
          kind: 'number',
          label: '二面角阈值（0–180°）',
          hint: '大于该角度的边被拆开',
        },
      ]
    }
    case 'fillHoles':
      return [
        {
          id: 'maxBoundaryEdges',
          kind: 'number',
          label: `最大边界环边数（3–${MESH_FILL_MAX_EDGES}）`,
          hint: '超过上限的洞保持原样并计数',
        },
      ]
    case 'import':
      return [
        {
          id: 'format',
          kind: 'choice',
          label: '文件格式',
          hint: 'auto 按扩展名；也可指定 obj / stl / ply',
          choices: [
            { value: 'auto', label: '按扩展名 auto' },
            { value: 'obj', label: 'OBJ' },
            { value: 'stl', label: 'STL' },
            { value: 'ply', label: 'PLY' },
          ],
        },
        { id: 'file', kind: 'file', label: '选择网格文件', hint: 'Enter 打开文件选择框' },
      ]
    case 'export':
      return [
        {
          id: 'format',
          kind: 'choice',
          label: '导出格式',
          hint: 'obj / stl / ply',
          choices: [
            { value: 'obj', label: 'OBJ' },
            { value: 'stl', label: 'STL' },
            { value: 'ply', label: 'PLY' },
          ],
        },
        {
          id: 'downloadName',
          kind: 'text',
          label: '下载文件名（可留空=内核默认）',
          hint: '只取文件名；下载目录由浏览器决定',
          allowBlank: true,
        },
      ]
    default:
      return []
  }
}

/** 各 kind 的默认值。 */
export function createMeshPromptValues(kind, context = {}) {
  switch (kind) {
    case 'boolean':
      return { op: 'union', keepInput: true }
    case 'simplify':
      return { percent: 50 }
    case 'remesh':
      return {
        targetEdgeLength: Number.isFinite(context.averageEdgeLength)
          ? context.averageEdgeLength
          : undefined,
        iterations: 5,
        preserveBoundary: true,
        projectToSurface: true,
      }
    case 'quadremesh':
      return {
        targetEdgeLength: Number.isFinite(context.suggestedEdgeLength)
          ? context.suggestedEdgeLength
          : Number.isFinite(context.averageEdgeLength)
            ? context.averageEdgeLength
            : undefined,
        targetQuadCount: undefined,
      }
    case 'repair':
      return { weld: true, removeDegenerate: true, unifyNormals: true }
    case 'weld':
      return { angleDeg: 180 }
    case 'unweld':
      return {
        mode: context.hasSelectedEdges === true ? 'edges' : 'angle',
        angleDeg: 30,
      }
    case 'fillHoles':
      return { maxBoundaryEdges: 64 }
    case 'import':
      return { format: 'auto' }
    case 'export':
      return { format: 'obj', downloadName: '' }
    default:
      return {}
  }
}

/** `cmd` 是否像一个可执行命令：是则让 dock 结束本会话去跑命令（Rhino 习惯）。 */
function isCommandLike(text, isCommandToken) {
  if (typeof isCommandToken !== 'function') return false
  try {
    return isCommandToken(text) === true
  } catch {
    return false
  }
}

/** 视口/body 聚焦时也能收键；输入框聚焦时跳过（交给 dock 的输入编辑）。 */
function isEditableTarget(target) {
  if (target === null || typeof target !== 'object') return false
  const tag = typeof target.tagName === 'string' ? target.tagName.toLowerCase() : ''
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true
  return target.isContentEditable === true
}

/** 参数值 → 预览摘要里的短文本。 */
function formatValuesSummary(kind, values) {
  switch (kind) {
    case 'boolean':
      return (
        `${values.op === 'difference' ? '差集' : values.op === 'intersection' ? '交集' : '并集'}；` +
        `保留输入 ${values.keepInput === false ? '否（应用时删除两个输入）' : '是（应用时保留两个输入）'}`
      )
    case 'simplify':
      return `百分比 ${formatScalar(values.percent)}%`
    case 'remesh': {
      const length = Number.isFinite(values.targetEdgeLength)
        ? formatMeasure(values.targetEdgeLength, 'm')
        : '自动'
      return `目标边长 ${length}；迭代 ${formatScalar(values.iterations)}${values.preserveBoundary === false ? '' : '；保持边界'}${values.projectToSurface === false ? '' : '；投影回曲面'}`
    }
    case 'quadremesh': {
      const length = Number.isFinite(values.targetEdgeLength)
        ? formatMeasure(values.targetEdgeLength, 'm')
        : '未设置'
      const hint = Number.isFinite(values.targetQuadCount)
        ? `；目标面数提示 ${values.targetQuadCount}`
        : ''
      return `目标边长 ${length}${hint}`
    }
    case 'repair':
      return (
        `${values.weld === false ? 'Weld 关' : 'Weld 开'} / ` +
        `${values.removeDegenerate === false ? 'RemoveDegenerate 关' : 'RemoveDegenerate 开'} / ` +
        `${values.unifyNormals === false ? 'UnifyNormals 关' : 'UnifyNormals 开'}`
      )
    case 'weld':
      return `角度 ${formatMeasure(values.angleDeg, '°')}`
    case 'unweld':
      return values.mode === 'edges'
        ? '按选中边拆分'
        : `按角拆分（阈值 ${formatMeasure(values.angleDeg, '°')}）`
    case 'fillHoles':
      return `最大边数 ${formatScalar(values.maxBoundaryEdges)}`
    case 'import':
      return `格式 ${values.format === 'auto' ? '按扩展名' : String(values.format).toUpperCase()}`
    case 'export':
      return (
        `格式 ${String(values.format).toUpperCase()}` +
        (typeof values.downloadName === 'string' && values.downloadName.trim() !== ''
          ? `；文件名 ${values.downloadName.trim()}`
          : '；文件名 内核默认')
      )
    default:
      return ''
  }
}

/** 预览摘要（内核结果 → 一行用户能读的统计；不伪造缺失字段）。 */
export function formatMeshPromptPreview(kind, result, values) {
  if (result === null || typeof result !== 'object') return '预览不可用'
  if (kind === 'boolean') {
    const stats = result.stats ?? {}
    const before = Array.isArray(stats.beforeTriangles)
      ? stats.beforeTriangles.join(' + ')
      : stats.beforeTriangles
    const after = Number.isFinite(stats.afterTriangles) ? stats.afterTriangles : undefined
    const water =
      stats.watertight === null || typeof stats.watertight !== 'object'
        ? ''
        : stats.watertight.watertight === true
          ? '，水密'
          : `，不水密（边界边 ${stats.watertight.boundaryEdges ?? 0}、非流形边 ${stats.watertight.nonManifoldEdges ?? 0}）`
    return `三角 ${before ?? '?'} → ${after ?? '?'}${water}`
  }
  if (kind === 'simplify') {
    const stats = result.stats ?? {}
    const before = Number.isFinite(result.beforeTriangleCount)
      ? result.beforeTriangleCount
      : undefined
    const after = Number.isFinite(result.triangleCount)
      ? result.triangleCount
      : Number.isFinite(stats.afterTriangles)
        ? stats.afterTriangles
        : undefined
    const target = Number.isFinite(stats.targetTriangles)
      ? `，目标 ${stats.targetTriangles} 三角`
      : ''
    const error = Number.isFinite(stats.resultError)
      ? `，误差 ${formatNumber(stats.resultError * 100, 2)}%`
      : ''
    return `三角 ${before ?? '?'} → ${after ?? '?'}${target}${error}`
  }
  if (kind === 'remesh') {
    const stats = result.stats ?? {}
    const target = Number.isFinite(stats.targetEdgeLength)
      ? formatMeasure(stats.targetEdgeLength, 'm')
      : '自动'
    const before = Number.isFinite(stats.beforeTriangles) ? stats.beforeTriangles : undefined
    const after = Number.isFinite(stats.afterTriangles)
      ? stats.afterTriangles
      : Number.isFinite(result.triangleCount)
        ? result.triangleCount
        : undefined
    const warnings = Array.isArray(stats.warnings) ? stats.warnings : []
    const warningText =
      warnings.length === 0 ? '' : `；警告 1/${warnings.length}：${warnings[0]}`
    return `目标边长 ${target}，三角 ${before ?? '?'} → ${after ?? '?'}${warningText}`
  }
  if (kind === 'quadremesh') {
    const quality = result.quality ?? {}
    const parts = []
    if (Number.isFinite(quality.faceCount)) {
      parts.push(
        `面 ${quality.faceCount}（四边 ${quality.quadCount ?? 0}、三角 ${quality.triangleCount ?? 0}、多边 ${quality.nGonCount ?? 0}）`,
      )
    }
    if (Number.isFinite(quality.quadRatio)) {
      parts.push(`四边覆盖率 ${(quality.quadRatio * 100).toFixed(1)}%`)
    }
    if (Number.isFinite(quality.boundaryEdges)) parts.push(`边界边 ${quality.boundaryEdges}`)
    if (Number.isFinite(quality.volumeError)) {
      parts.push(`体积偏差 ${(quality.volumeError * 100).toFixed(2)}%`)
    }
    if (Number.isFinite(quality.elapsedMs)) parts.push(`耗时 ${Math.round(quality.elapsedMs)} ms`)
    return parts.length === 0 ? '四边网格已生成' : parts.join('，')
  }
  if (kind === 'repair') {
    const stats = result.stats ?? {}
    return (
      `焊接 ${stats.weldedVertices ?? 0} 顶点、去退化 ${stats.removedTriangles ?? 0} 三角、` +
      `翻转 ${stats.flippedTriangles ?? 0} 三角、非流形边 ${stats.nonManifoldEdges ?? 0}`
    )
  }
  if (kind === 'weld') {
    const stats = result.stats ?? {}
    return `焊接 ${stats.weldedVertices ?? 0} 顶点，三角 ${stats.beforeTriangles ?? '?'} → ${stats.afterTriangles ?? result.triangleCount ?? '?'}`
  }
  if (kind === 'unweld') {
    const stats = result.stats ?? {}
    return `拆开 ${stats.unweldedVertices ?? 0} 顶点，三角 ${stats.beforeTriangles ?? '?'} → ${stats.afterTriangles ?? result.triangleCount ?? '?'}`
  }
  if (kind === 'fillHoles') {
    const stats = result.stats ?? {}
    return `补 ${stats.filledHoles ?? 0} 个洞、跳过 ${stats.skippedHoles ?? 0} 个，新增 ${stats.addedTriangles ?? 0} 三角`
  }
  return '完成'
}

/**
 * 创建一条网格命令行会话。
 *
 * @param {object} options
 * @param {() => object} options.getGeoState 几何会话快照
 * @param {(kind:string) => {ok:boolean, objectId?:string, objectIds?:string[], message?:string}} [options.resolveTarget]
 * @param {(kind:string) => object} [options.context] 额外上下文（平均边长/建议边长/已选边）
 * @param {(prompt:object|null) => void} [options.setPrompt]
 * @param {() => void} [options.clearPrompt]
 * @param {(message:string, kind?:string) => void} [options.notify]
 * @param {(kind:string, text:string) => boolean} [options.record]
 * @param {(preview:object|null) => void} [options.setPreview] 视口预览
 * @param {(objectId:string, op:string, request:object) => Promise<object>} [options.previewEdit]
 * @param {(a:string, b:string, op:string, options:object) => Promise<object>} [options.previewBoolean]
 * @param {(objectId:string, request:object) => Promise<object>} [options.previewRepair]
 * @param {(objectId:string) => Promise<object>} [options.applyEdit]
 * @param {() => Promise<object>} [options.clearEdit]
 * @param {(kind:string) => Promise<object>} [options.pickImportFile]
 * @param {(file:object, format:string) => Promise<object>} [options.importFile]
 * @param {(objectId:string, format:string, name:string) => Promise<object>} [options.exportMesh]
 * @param {(kind:string) => void} [options.refreshRibbon]
 * @param {(listener:(state:object)=>void) => (()=>void)} [options.subscribeGeo]
 * @param {(text:string) => boolean} [options.isCommandToken]
 * @param {(kind:string) => object} [options.reselect]
 * @param {() => void} [options.resetLegacyPreview] 启动前清掉旧的预览提示
 */
export function createGeoMeshPromptSession(options = {}) {
  const getGeoState =
    typeof options.getGeoState === 'function' ? options.getGeoState : () => ({})
  const resolveTarget =
    typeof options.resolveTarget === 'function'
      ? options.resolveTarget
      : () => ({ ok: false, message: '没有可用的目标解析入口。' })
  const getContext =
    typeof options.getContext === 'function' ? options.getContext : () => ({})
  const setDockPrompt =
    typeof options.setPrompt === 'function' ? options.setPrompt : () => {}
  const clearDockPrompt =
    typeof options.clearPrompt === 'function' ? options.clearPrompt : () => {}
  const say = typeof options.notify === 'function' ? options.notify : () => {}
  const recordEvent =
    typeof options.record === 'function' ? options.record : () => false
  const setViewportPreview =
    typeof options.setPreview === 'function' ? options.setPreview : () => null
  const previewEdit =
    typeof options.previewEdit === 'function'
      ? options.previewEdit
      : async () => ({ ok: false, message: '没有可用的预览入口。' })
  const previewBoolean =
    typeof options.previewBoolean === 'function'
      ? options.previewBoolean
      : async () => ({ ok: false, message: '没有可用的布尔预览入口。' })
  const previewRepair =
    typeof options.previewRepair === 'function'
      ? options.previewRepair
      : async () => ({ ok: false, message: '没有可用的修复预览入口。' })
  const applyEdit =
    typeof options.applyEdit === 'function'
      ? options.applyEdit
      : async () => ({ ok: false, message: '没有可用的应用入口。' })
  const clearEdit =
    typeof options.clearEdit === 'function' ? options.clearEdit : async () => ({ ok: true })
  const pickImportFile =
    typeof options.pickImportFile === 'function'
      ? options.pickImportFile
      : async () => null
  const importFile =
    typeof options.importFile === 'function'
      ? options.importFile
      : async () => ({ ok: false, message: '没有可用的导入入口。' })
  const exportMesh =
    typeof options.exportMesh === 'function'
      ? options.exportMesh
      : async () => ({ ok: false, message: '没有可用的导出入口。' })
  const refresh =
    typeof options.refreshRibbon === 'function' ? options.refreshRibbon : () => {}
  const subscribeGeo =
    typeof options.subscribeGeo === 'function' ? options.subscribeGeo : null
  const isCommandToken =
    typeof options.isCommandToken === 'function' ? options.isCommandToken : null
  const reselectInjected =
    typeof options.reselect === 'function' ? options.reselect : () => ({})
  const resetLegacyPreview =
    typeof options.resetLegacyPreview === 'function' ? options.resetLegacyPreview : () => {}

  let active = false
  let kind = null
  let target = null
  let selectionError = ''
  let values = {}
  let provisionalValues = null
  let steps = []
  let stepIndex = 0
  let error = ''
  let committing = false
  let promptText = ''
  let lastSelectionSignature = ''
  let unsubscribeGeo = null
  let listening = false
  let previewRunning = false
  let previewPending = null
  let previewLoopPromise = null
  let previewInfo = null
  let previewError = ''
  let pendingReady = false
  let noChange = false
  let generation = 0

  const label = () => MESH_PROMPT_LABELS[kind] ?? '网格命令'

  const onPreviewKinds = new Set([
    'boolean',
    'simplify',
    'remesh',
    'quadremesh',
    'repair',
    'weld',
    'unweld',
    'fillHoles',
  ])

  function currentStep() {
    return stepIndex < steps.length ? steps[stepIndex] : null
  }

  function atConfirm() {
    return stepIndex >= steps.length
  }

  function recomputeSteps() {
    const next = meshPromptSteps(kind, values)
    steps = next
    if (stepIndex > steps.length) stepIndex = steps.length
  }

  /** 预览用的有效值：输入框里的临时值优先（不写进会话值）。 */
  function previewValues() {
    return provisionalValues === null ? values : { ...values, ...provisionalValues }
  }

  function selectionSignature(state) {
    const ids = Array.isArray(state?.selectedIds)
      ? state.selectedIds
      : typeof state?.selectedId === 'string'
        ? [state.selectedId]
        : []
    const subCount = Array.isArray(state?.controlPointSelectionSet)
      ? state.controlPointSelectionSet.length
      : 0
    return `${String(kind)}|${ids.join(',')}|${subCount}`
  }

  function targetIds() {
    if (target === null) return []
    if (Array.isArray(target.objectIds)) return target.objectIds
    return typeof target.objectId === 'string' ? [target.objectId] : []
  }

  function targetSignature() {
    return targetIds().join(',') || 'none'
  }

  /* ─────────────────────── 目标 / 重选 ─────────────────────── */

  function applyTarget(review) {
    if (review?.ok === true) {
      target = {
        ...(typeof review.objectId === 'string' ? { objectId: review.objectId } : {}),
        ...(Array.isArray(review.objectIds) ? { objectIds: review.objectIds } : {}),
      }
      selectionError = ''
      return true
    }
    target = null
    selectionError =
      typeof review?.message === 'string' && review.message !== ''
        ? review.message
        : '选择不可用。'
    return false
  }

  function revalidateSelection(state) {
    const review = resolveTarget(kind, state)
    if (applyTarget(review) !== true) {
      provisionalValues = null
      pendingReady = false
      noChange = false
      clearPreview()
      void clearEdit()
      render()
      return false
    }
    render()
    requestPreview()
    return true
  }

  /* ─────────────────────── 提示行 ─────────────────────── */

  function choiceOptionsFor(step) {
    const rows = []
    for (const choice of step.choices) {
      let activeChoice = false
      if (step.id === 'op') activeChoice = values.op === choice.value
      else if (step.id === 'keepInput') {
        activeChoice = (values.keepInput !== false) === (choice.value === 'yes')
      } else if (step.id === 'mode') activeChoice = values.mode === choice.value
      else if (step.id === 'format') activeChoice = values.format === choice.value
      rows.push({
        label: choice.label,
        value: choice.value,
        active: activeChoice,
        title: `${step.label}：${choice.label}`,
        run: () => chooseStepValue(step, choice.value),
      })
    }
    return rows
  }

  function stepChips(step) {
    const rows = []
    if (step.kind === 'choice') {
      rows.push(...choiceOptionsFor(step))
      return rows
    }
    if (step.kind === 'number') {
      const candidates =
        step.id === 'percent'
          ? [25, 50, 75, 90]
          : step.id === 'angleDeg'
            ? step.id === 'angleDeg' && kind === 'weld'
              ? [30, 60, 90, 180]
              : [15, 30, 45, 90]
            : step.id === 'maxBoundaryEdges'
              ? [16, 64, 256, 1024]
              : step.id === 'targetEdgeLength'
                ? null
                : null
      if (candidates !== null) {
        for (const value of candidates) {
          rows.push({
            label: step.id === 'percent' ? `${value}%` : step.id === 'angleDeg' ? `${value}°` : String(value),
            value: String(value),
            title: `设为 ${value}`,
            run: () => chooseStepValue(step, String(value)),
          })
        }
      }
      if (step.allowBlank === true) {
        rows.push({
          label: '自动',
          value: '',
          title: '留空（自动）',
          run: () => chooseStepValue(step, ''),
        })
      }
      return rows
    }
    if (step.kind === 'file') {
      rows.push({
        label: '选择文件 Enter',
        value: '',
        title: '打开文件选择框（.obj / .stl / .ply）',
        run: () => void submitEnter(),
      })
    }
    return rows
  }

  function optionChips() {
    const rows = []
    if (kind === 'boolean') {
      rows.push({
        label: `保留输入 ${values.keepInput === false ? '否' : '是'}`,
        value: 'keepInput',
        active: values.keepInput !== false,
        title: '切换 KeepInput（决定应用时是否删掉两个输入）',
        run: () => toggleKeepInput(),
      })
    }
    if (kind === 'remesh') {
      rows.push({
        label: `保持边界 ${values.preserveBoundary === false ? '否' : '是'}`,
        value: 'preserveBoundary',
        active: values.preserveBoundary !== false,
        title: '边界顶点是否只沿边界折线滑动',
        run: () => toggleValue('preserveBoundary'),
      })
      rows.push({
        label: `投影回曲面 ${values.projectToSurface === false ? '否' : '是'}`,
        value: 'projectToSurface',
        active: values.projectToSurface !== false,
        title: '是否把顶点投影回原曲面（减少形状漂移）',
        run: () => toggleValue('projectToSurface'),
      })
      rows.push({
        label: `迭代 ${formatScalar(values.iterations)}`,
        value: 'iterations',
        title: '迭代次数：输入 iterations <1-100>',
        run: () => say('迭代次数：输入 iterations <1–100>。', 'info'),
      })
    }
    if (kind === 'repair') {
      for (const [key, text] of [
        ['weld', 'Weld'],
        ['removeDegenerate', 'RemoveDegenerate'],
        ['unifyNormals', 'UnifyNormals'],
      ]) {
        rows.push({
          label: `${text} ${values[key] === false ? '关' : '开'}`,
          value: key,
          active: values[key] !== false,
          title: `切换 ${text}（每项对应一条真实内核端点）`,
          run: () => toggleValue(key),
        })
      }
    }
    if (kind === 'quadremesh') {
      rows.push({
        label: `目标面数提示 ${Number.isFinite(values.targetQuadCount) ? values.targetQuadCount : '无'}`,
        value: 'targetQuadCount',
        title: '目标面数只用于对照；输入 hint <n> 或直接在当前步骤填',
        run: () =>
          say('目标面数提示：在当前步骤直接填数字，留空表示不提示。', 'info'),
      })
    }
    return rows
  }

  function promptOptions() {
    if (selectionError !== '') {
      return [
        {
          label: '重新选择',
          value: '',
          title: '清空当前选择并重新进入选择阶段（不写文档）',
          run: () => reselect(),
        },
        {
          label: '取消 Esc',
          value: '',
          title: '取消本次命令（不写文档）',
          run: () => cancel(),
        },
      ]
    }
    if (kind === 'import') {
      const step = currentStep()
      const rows = step === null ? [] : stepChips(step)
      rows.push({
        label: '取消 Esc',
        value: '',
        title: '取消导入（不写文档）',
        run: () => cancel(),
      })
      return rows
    }
    const step = currentStep()
    const rows = [...optionChips()]
    if (step !== null) rows.push(...stepChips(step))
    if (atConfirm() && onPreviewKinds.has(kind)) {
      if (pendingReady) {
        rows.push({
          label: '应用 Enter',
          value: '',
          title: '应用预览（一条 undo）',
          run: () => void apply(),
        })
      } else if (noChange) {
        rows.push({
          label: '完成（无变化）',
          value: '',
          title: '几何无变化，直接结束（不写文档）',
          run: () => finishWithoutWrite(),
        })
      }
    }
    rows.push({
      label: '取消 Esc',
      value: '',
      title: '取消本次命令（不写文档）',
      run: () => cancel(),
    })
    return rows
  }

  function render() {
    if (!active) {
      promptText = ''
      return
    }
    if (selectionError !== '') {
      promptText = `${label()}：选择不可用——${selectionError}（点「重新选择」或 Esc 取消）`
    } else if (error !== '') {
      promptText = `${label()}：${error}（原地修改后重试；Esc 取消）`
    } else if (committing) {
      promptText = `${label()}：正在处理…`
    } else {
      const summary = idsSummary(targetIds())
      const valueSummary = formatValuesSummary(kind, previewValues())
      const tail = [summary, valueSummary].filter((part) => part !== '').join('；')
      if (kind === 'import' || kind === 'export') {
        const step = currentStep()
        if (step === null) {
          promptText =
            kind === 'export'
              ? `${label()}：${tail}（Enter 导出并下载，Esc 取消）`
              : `${label()}：${tail}（Enter 选择文件，Esc 取消）`
        } else {
          const hint = stepIndex + 1 >= steps.length ? 'Enter 下一步' : 'Enter 下一步'
          promptText = `${label()}（第 ${stepIndex + 1}/${steps.length} 步）${step.label} <${stepDefault(step)}>` +
            `${tail === '' ? '' : `（${tail}；`}${hint}，Backspace 回退，Esc 取消${tail === '' ? '' : '）'}`
        }
      } else {
        const step = currentStep()
        const previewText = previewError !== '' ? `；预览失败：${previewError}` : ''
        const noChangeText = noChange ? '；几何无变化（无需应用，Enter 结束）' : ''
        if (step === null) {
          promptText =
            `${label()}：确认（${tail}）` +
            `；预览：${previewSummaryText()}${previewText}${noChangeText}` +
            '（Enter 应用，Esc 取消）'
        } else {
          const hint = stepIndex + 1 >= steps.length ? 'Enter 下一步' : 'Enter 下一步'
          promptText =
            `${label()}（第 ${stepIndex + 1}/${steps.length} 步）${step.label} <${stepDefault(step)}>` +
            `（${tail}；${hint}，Backspace 回退，Esc 取消）`
        }
      }
    }
    try {
      setDockPrompt({ text: promptText, options: promptOptions() })
    } catch {
      // dock 未挂载（纯 Node 测试）：状态机照跑。
    }
  }

  /** 当前步骤的默认/已生效值。 */
  function stepDefault(step) {
    if (step.id === 'op') {
      return values.op === 'difference' ? 'difference' : values.op === 'intersection' ? 'intersection' : 'union'
    }
    if (step.id === 'keepInput') return values.keepInput === false ? 'no' : 'yes'
    if (step.id === 'mode') return values.mode === 'edges' ? 'edges' : 'angle'
    if (step.id === 'format') return values.format ?? 'auto'
    if (step.id === 'downloadName') {
      return typeof values.downloadName === 'string' && values.downloadName !== ''
        ? values.downloadName
        : '（内核默认）'
    }
    if (step.id === 'targetEdgeLength') {
      return Number.isFinite(values.targetEdgeLength)
        ? formatScalar(values.targetEdgeLength)
        : kind === 'quadremesh'
          ? '必填'
          : '自动'
    }
    if (step.id === 'targetQuadCount') {
      return Number.isFinite(values.targetQuadCount) ? String(values.targetQuadCount) : '（不提示）'
    }
    if (step.id === 'angleDeg') return String(values.angleDeg)
    if (step.id === 'percent') return String(values.percent)
    if (step.id === 'maxBoundaryEdges') return String(values.maxBoundaryEdges)
    if (step.id === 'file') return '按 Enter 选择'
    return '—'
  }

  function previewSummaryText() {
    if (previewInfo === null) return committing ? '计算中…' : '尚未生成'
    return previewInfo.summary
  }

  function inlineError(message) {
    error = typeof message === 'string' ? message : String(message)
    render()
    return { ok: false, output: error, close: false, executed: false }
  }

  function clearInlineError() {
    error = ''
  }

  /* ─────────────────────── 预览 ─────────────────────── */

  function clearPreview() {
    previewInfo = null
    pendingReady = false
    try {
      setViewportPreview(null)
    } catch {
      // 视口未挂载。
    }
  }

  /** 当前参数 → 预览请求；参数不合法时返回 null（不请求内核）。 */
  function buildRequest(sourceValues) {
    const v = sourceValues
    switch (kind) {
      case 'boolean':
        return {
          op: v.op === 'difference' || v.op === 'intersection' ? v.op : 'union',
          keepInput: v.keepInput !== false,
        }
      case 'simplify': {
        const percent = Number(v.percent)
        if (!Number.isFinite(percent) || percent < MESH_SIMPLIFY_PERCENT_MIN || percent > MESH_SIMPLIFY_PERCENT_MAX) {
          return null
        }
        return { targetRatio: percent / 100 }
      }
      case 'remesh': {
        if (v.targetEdgeLength !== undefined && !(Number(v.targetEdgeLength) > 0)) return null
        const request = {}
        if (Number.isFinite(v.targetEdgeLength)) request.targetEdgeLength = v.targetEdgeLength
        if (Number.isInteger(v.iterations)) request.iterations = v.iterations
        request.preserveBoundary = v.preserveBoundary !== false
        request.projectToSurface = v.projectToSurface !== false
        return request
      }
      case 'quadremesh': {
        if (!(Number(v.targetEdgeLength) > 0)) return null
        const request = { targetEdgeLength: v.targetEdgeLength }
        if (Number.isFinite(v.targetQuadCount)) request.targetQuadCount = v.targetQuadCount
        return request
      }
      case 'repair':
        return {
          weld: v.weld !== false,
          removeDegenerate: v.removeDegenerate !== false,
          unifyNormals: v.unifyNormals !== false,
        }
      case 'weld': {
        if (!(Number(v.angleDeg) > 0) || Number(v.angleDeg) > MESH_ANGLE_MAX) return null
        return { angleDeg: v.angleDeg }
      }
      case 'unweld': {
        if (v.mode === 'edges') {
          const context = getContext(kind) ?? {}
          const edges = Array.isArray(context.edges) ? context.edges : []
          if (edges.length === 0) return null
          return { mode: 'edges', edges }
        }
        if (!(Number(v.angleDeg) > 0) || Number(v.angleDeg) > MESH_ANGLE_MAX) return null
        return { mode: 'angle', angleDeg: v.angleDeg }
      }
      case 'fillHoles': {
        const max = Number(v.maxBoundaryEdges)
        if (!Number.isInteger(max) || max < 3 || max > MESH_FILL_MAX_EDGES) return null
        return { maxBoundaryEdges: max }
      }
      default:
        return null
    }
  }

  function requestPreview() {
    if (!active || committing || selectionError !== '') {
      previewPending = null
      return
    }
    if (!onPreviewKinds.has(kind)) return
    if (target === null) return
    const ids = targetIds()
    if (ids.length === 0) return
    const request = buildRequest(previewValues())
    if (request === null) {
      previewPending = null
      pendingReady = false
      return
    }
    previewPending = { request, ids, generation }
    if (!previewRunning) previewLoopPromise = runPreviewLoop()
  }

  async function runPreviewLoop() {
    previewRunning = true
    try {
      while (previewPending !== null) {
        const job = previewPending
        previewPending = null
        let result
        try {
          if (kind === 'boolean') {
            result = await previewBoolean(job.ids[0], job.ids[1], job.request.op, {
              keepInput: job.request.keepInput,
            })
          } else if (kind === 'repair') {
            result = await previewRepair(job.ids[0], job.request)
          } else {
            const op = kind === 'fillHoles' ? 'fillHoles' : kind === 'simplify' ? 'simplify' : kind === 'remesh' ? 'remesh' : kind === 'quadremesh' ? 'quadremesh' : kind
            result = await previewEdit(job.ids[0], op, job.request)
          }
        } catch (failure) {
          result = {
            ok: false,
            message: failure instanceof Error ? failure.message : String(failure),
          }
        }
        if (!active || job.generation !== generation) continue
        if (result?.ok === true && (result.preview === true || result.changed === true)) {
          previewError = ''
          pendingReady = true
          noChange = false
          const summary = formatMeshPromptPreview(kind, result, values)
          previewInfo = { ok: true, summary, result }
          try {
            if (kind === 'boolean') {
              setViewportPreview({
                kind,
                objectId: job.ids[0],
                op: 'boolean',
                meshes: Array.isArray(result.parts)
                  ? result.parts.map((part) => part.mesh)
                  : [result.mesh].filter(Boolean),
              })
            } else {
              setViewportPreview({
                kind,
                objectId: job.ids[0],
                op: kind === 'fillHoles' ? 'fillHoles' : kind,
                mesh: result.mesh,
              })
            }
          } catch {
            previewInfo = null
          }
        } else if (result?.ok === true && result.changed === false) {
          previewError = ''
          pendingReady = false
          noChange = true
          previewInfo = { ok: true, summary: formatMeshPromptPreview(kind, result, values), noChange: true }
          clearViewportPreviewOnly()
        } else {
          previewError =
            typeof result?.message === 'string' && result.message !== ''
              ? result.message
              : '预览失败。'
          pendingReady = false
          noChange = false
          clearPreview()
        }
      }
    } finally {
      previewRunning = false
      previewLoopPromise = null
      if (active && error === '' && (previewError !== '' || previewInfo !== null)) render()
    }
  }

  function clearViewportPreviewOnly() {
    try {
      setViewportPreview(null)
    } catch {
      // 视口未挂载。
    }
  }

  /* ─────────────────────── 步骤推进 ─────────────────────── */

  /** 解析一个步骤的键入文本并写入 values。 */
  function applyStepValue(step, text) {
    if (step.kind === 'choice') {
      if (step.id === 'op') {
        const op = parseMeshPromptBooleanOp(text)
        if (op === undefined) {
          return { ok: false, message: '布尔运算要输入 union / difference / intersection（或 u / d / i）。' }
        }
        values.op = op
        return { ok: true, output: `布尔运算 = ${op}` }
      }
      if (step.id === 'keepInput') {
        const parsed = parseMeshPromptYesNo(text)
        if (parsed === undefined) {
          return { ok: false, message: '保留输入要输入 yes / no（或 是 / 否、on / off）。' }
        }
        values.keepInput = parsed
        return { ok: true, output: `保留输入 = ${parsed ? '是' : '否'}` }
      }
      if (step.id === 'mode') {
        const mode = parseMeshPromptUnweldMode(text)
        if (mode === undefined) {
          return { ok: false, message: '拆分方式要输入 angle / edges（或 按角 / 按边）。' }
        }
        if (mode === 'edges') {
          const context = getContext(kind) ?? {}
          const edges = Array.isArray(context.edges) ? context.edges : []
          if (edges.length === 0) {
            return {
              ok: false,
              message: '按边拆分需要先在边子对象模式里选中至少一条边；或选 angle 按角度拆分。',
            }
          }
        }
        values.mode = mode
        recomputeSteps()
        return { ok: true, output: `拆分方式 = ${mode === 'edges' ? '按边' : '按角'}` }
      }
      if (step.id === 'format') {
        const format = parseMeshPromptFormat(text)
        if (format === undefined) {
          return { ok: false, message: '格式要输入 obj / stl / ply；导入也可用 auto。' }
        }
        if (kind === 'export' && format === 'auto') {
          return { ok: false, message: '导出必须选 obj / stl / ply（没有「自动」）。' }
        }
        values.format = format
        return { ok: true, output: `格式 = ${format === 'auto' ? '按扩展名' : format.toUpperCase()}` }
      }
      return { ok: false, message: `未知的选择步骤：${String(step.id)}。` }
    }
    if (step.kind === 'number') {
      if (step.id === 'percent') {
        const parsed = parseMeshSimplifyPercent(text)
        if (!parsed.ok) return parsed
        values.percent = parsed.value
        return { ok: true, output: `减面百分比 = ${formatScalar(parsed.value)}%` }
      }
      if (step.id === 'targetEdgeLength') {
        const parsed = parseMeshPromptLength(text, step.allowBlank === true && kind === 'remesh')
        if (!parsed.ok) return parsed
        values.targetEdgeLength = parsed.value
        return {
          ok: true,
          output:
            parsed.value === undefined
              ? '目标边长 = 自动（当前平均边长）'
              : `目标边长 = ${formatMeasure(parsed.value, 'm')}`,
        }
      }
      if (step.id === 'targetQuadCount') {
        const parsed = parseMeshPromptQuadCount(text)
        if (!parsed.ok) return parsed
        values.targetQuadCount = parsed.value
        return {
          ok: true,
          output:
            parsed.value === undefined
              ? '目标面数提示 = 不提示'
              : `目标面数提示 = ${parsed.value}（只作对照）`,
        }
      }
      if (step.id === 'angleDeg') {
        const parsed = parseMeshPromptAngle(text)
        if (!parsed.ok) return parsed
        values.angleDeg = parsed.value
        return { ok: true, output: `角度 = ${formatMeasure(parsed.value, '°')}` }
      }
      if (step.id === 'maxBoundaryEdges') {
        const parsed = parseMeshPromptMaxEdges(text)
        if (!parsed.ok) return parsed
        values.maxBoundaryEdges = parsed.value
        return { ok: true, output: `最大边数 = ${parsed.value}` }
      }
      return { ok: false, message: `未知的数字步骤：${String(step.id)}。` }
    }
    if (step.kind === 'text') {
      if (step.id === 'downloadName') {
        const normalized = normalizeMeshExportName(text)
        if (!normalized.ok) return normalized
        values.downloadName = normalized.name
        return {
          ok: true,
          output:
            normalized.name === ''
              ? '文件名 = 内核默认'
              : `文件名 = ${normalized.name}${normalized.strippedDir ? '（只取文件名）' : ''}`,
        }
      }
      return { ok: false, message: `未知的文本步骤：${String(step.id)}。` }
    }
    if (step.kind === 'file') {
      return { ok: false, message: '按 Enter 打开文件选择框。' }
    }
    return { ok: false, message: `未知的参数步骤：${String(step.id)}。` }
  }

  /** 当前步骤的默认/已生效值文本（Enter 接受默认用）。 */
  function stepInputText(step) {
    if (step.id === 'op') return values.op
    if (step.id === 'keepInput') return values.keepInput === false ? 'no' : 'yes'
    if (step.id === 'mode') return values.mode
    if (step.id === 'format') return values.format ?? 'auto'
    if (step.id === 'downloadName') return values.downloadName ?? ''
    if (step.id === 'targetEdgeLength') {
      return Number.isFinite(values.targetEdgeLength) ? String(values.targetEdgeLength) : ''
    }
    if (step.id === 'targetQuadCount') {
      return Number.isFinite(values.targetQuadCount) ? String(values.targetQuadCount) : ''
    }
    if (step.id === 'angleDeg') return String(values.angleDeg)
    if (step.id === 'percent') return String(values.percent)
    if (step.id === 'maxBoundaryEdges') return String(values.maxBoundaryEdges)
    return ''
  }

  function advance() {
    provisionalValues = null
    clearInlineError()
    if (stepIndex + 1 >= steps.length) {
      stepIndex = steps.length
      render()
      requestPreview()
      refresh()
      return { confirm: true }
    }
    stepIndex += 1
    render()
    requestPreview()
    refresh()
    return { confirm: false }
  }

  function chooseStepValue(step, text) {
    if (!active || committing || selectionError !== '') return { ok: false }
    const applied = applyStepValue(step, text)
    if (applied.ok !== true) return inlineError(applied.message)
    const moved = advance()
    if (error !== '' || selectionError !== '') {
      return { ok: false, output: error !== '' ? error : selectionError, close: false, executed: false }
    }
    if (moved.confirm === true) {
      return {
        ok: true,
        output: `${applied.output}；${atConfirm() ? confirmInstruction() : '请继续。'}`,
        close: false,
        executed: false,
      }
    }
    const next = currentStep()
    return {
      ok: true,
      output: `${applied.output}；${next === null ? confirmInstruction() : `请输入${next.label}。`}`,
      close: false,
      executed: false,
    }
  }

  function confirmInstruction() {
    if (kind === 'import') return 'Enter 选择文件，Esc 取消。'
    if (kind === 'export') return 'Enter 导出并下载，Esc 取消。'
    if (pendingReady) return '预览就绪：Enter 应用（一条 undo），Esc 取消。'
    if (noChange) return '几何无变化：Enter 结束（不写文档），Esc 取消。'
    return '预览计算中：稍候按 Enter 应用，Esc 取消。'
  }

  function submitEnter() {
    if (!active) return null
    if (committing) {
      return { ok: false, output: `${label()}正在处理，请稍候…`, close: false, executed: false }
    }
    if (selectionError !== '') {
      return inlineError(`选择不可用：${selectionError}`)
    }
    const step = currentStep()
    if (step === null) {
      if (kind === 'import') {
        void openFilePicker()
        return { ok: true, output: '打开网格文件选择…', close: false, executed: false }
      }
      if (kind === 'export') {
        void exportAndFinish()
        return { ok: true, output: '导出网格并下载…', close: false, executed: false }
      }
      if (noChange) return finishWithoutWrite()
      if (pendingReady) {
        void apply()
        return {
          ok: true,
          output: `正在应用${label()}…`,
          close: false,
          executed: false,
        }
      }
      // 预览还没跑完或失败：Enter 重新触发一次预览，不静默应用。
      requestPreview()
      if (previewError !== '') return inlineError(previewError)
      return {
        ok: true,
        output: `${label()}：预览计算中…`,
        close: false,
        executed: false,
      }
    }
    if (step.kind === 'file') {
      void openFilePicker()
      return { ok: true, output: '打开网格文件选择…', close: false, executed: false }
    }
    const applied = applyStepValue(step, stepInputText(step))
    if (applied.ok !== true) return inlineError(applied.message)
    const moved = advance()
    if (error !== '' || selectionError !== '') {
      return { ok: false, output: error !== '' ? error : selectionError, close: false, executed: false }
    }
    if (moved.confirm === true) {
      return { ok: true, output: `${applied.output}；${confirmInstruction()}`, close: false, executed: false }
    }
    const next = currentStep()
    return {
      ok: true,
      output: `${applied.output}；${next === null ? confirmInstruction() : `请输入${next.label}。`}`,
      close: false,
      executed: false,
    }
  }

  /* ─────────────────────── 选项切换 ─────────────────────── */

  function toggleValue(key) {
    if (!active || committing || selectionError !== '') return { ok: false }
    values[key] = values[key] === false
    provisionalValues = null
    clearInlineError()
    render()
    requestPreview()
    const name =
      key === 'weld'
        ? 'Weld'
        : key === 'removeDegenerate'
          ? 'RemoveDegenerate'
          : key === 'unifyNormals'
            ? 'UnifyNormals'
            : key === 'preserveBoundary'
              ? '保持边界'
              : key === 'projectToSurface'
                ? '投影回曲面'
                : key
    say(`${name}：${values[key] === false ? '关' : '开'}`, 'info')
    return { ok: true, output: `${name}：${values[key] === false ? '关' : '开'}`, close: false, executed: false }
  }

  function toggleKeepInput() {
    if (!active || committing || selectionError !== '') return { ok: false }
    values.keepInput = values.keepInput === false
    render()
    requestPreview()
    const text = `保留输入：${values.keepInput === false ? '否（应用时删除两个输入）' : '是'}`
    say(text, 'info')
    return { ok: true, output: text, close: false, executed: false }
  }

  /* ─────────────────────── 取消 / 重选 ─────────────────────── */

  function reset() {
    active = false
    kind = null
    target = null
    selectionError = ''
    values = {}
    provisionalValues = null
    steps = []
    stepIndex = 0
    error = ''
    committing = false
    previewPending = null
    previewInfo = null
    previewError = ''
    pendingReady = false
    noChange = false
    generation += 1
    lastSelectionSignature = ''
    listening = false
    try {
      globalThis.removeEventListener?.('keydown', onGlobalKeyDown, true)
    } catch {
      // Node 环境没有全局键盘。
    }
    if (typeof unsubscribeGeo === 'function') unsubscribeGeo()
    unsubscribeGeo = null
    clearPreview()
    void clearEdit()
    try {
      clearDockPrompt()
    } catch {
      // dock 未挂载。
    }
    promptText = ''
  }

  function cancel(cancelOptions = {}) {
    if (!active) return false
    const name = label()
    reset()
    refresh()
    if (cancelOptions?.silent !== true) {
      const output = `已取消${name}（未写入文档）。`
      say(output, 'info')
      recordEvent('hint', output)
    }
    return true
  }

  function reselect() {
    if (!active) {
      return { ok: false, output: '当前没有等待参数的网格命令。', close: false, executed: false }
    }
    const name = label()
    const targetKind = kind
    reset()
    refresh()
    let result
    try {
      result = reselectInjected(targetKind)
    } catch (failure) {
      result = { ok: false, message: failure instanceof Error ? failure.message : String(failure) }
    }
    const failed = result !== null && typeof result === 'object' && result.ok === false
    const output = failed
      ? `重新选择失败：${typeof result.message === 'string' ? result.message : '未知原因'}`
      : `已取消${name}，重新选择网格。`
    if (failed) say(output, 'error')
    else recordEvent('hint', output)
    return { ok: failed !== true, output, close: false, executed: false, active: false }
  }

  /* ─────────────────────── 键盘 ─────────────────────── */

  function onGlobalKeyDown(event) {
    if (!active || event?.defaultPrevented === true) return
    if (isEditableTarget(event?.target)) return
    const key = event?.key
    if (key === 'Escape') {
      event.preventDefault?.()
      event.stopPropagation?.()
      cancel()
      return
    }
    if (key === 'Enter') {
      event.preventDefault?.()
      event.stopPropagation?.()
      submitEnter()
      return
    }
    if (key === 'Backspace') {
      event.preventDefault?.()
      event.stopPropagation?.()
      backspace()
    }
  }

  function listen(on) {
    if (on === true && listening !== true) {
      listening = true
      try {
        globalThis.addEventListener?.('keydown', onGlobalKeyDown, true)
      } catch {
        listening = false
      }
    } else if (on !== true && listening === true) {
      listening = false
      try {
        globalThis.removeEventListener?.('keydown', onGlobalKeyDown, true)
      } catch {
        // 同上。
      }
    }
  }

  function backspace() {
    if (!active || committing || selectionError !== '') return false
    if (steps.length === 0) {
      say(`${label()}：没有可回退的参数步骤；Esc 取消。`, 'warn')
      return true
    }
    if (stepIndex === 0) {
      say(`${label()}：已经是第一步；Esc 取消。`, 'warn')
      return true
    }
    stepIndex -= 1
    provisionalValues = null
    clearInlineError()
    recomputeSteps()
    render()
    requestPreview()
    refresh()
    const step = currentStep()
    say(`${label()}：回到「${step?.label ?? '确认'}」。`, 'info')
    return true
  }

  /* ─────────────────────── 输入 ─────────────────────── */

  /**
   * 命令历史/⌨ 输入。返回 null 表示「这不是本会话的输入」，交回 dock 普通命令解析。
   */
  function submitInput(text) {
    if (!active) return null
    const raw = typeof text === 'string' ? text.trim() : ''
    if (committing) {
      return { ok: false, output: '正在处理网格命令，请稍候…', close: false, executed: false }
    }
    if (raw === '') return submitEnter()
    const lower = raw.toLowerCase()
    if (CANCEL_TOKENS.includes(lower)) {
      cancel()
      return { ok: true, output: `已取消${label()}（未写入文档）。`, close: false, executed: false }
    }
    if (raw === '?' || raw === '？') {
      return { ok: true, output: helpText(), close: false, executed: false }
    }
    if (RESELECT_TOKENS.includes(lower) && selectionError !== '') return reselect()
    // 显式选项：`weld on|off`、`normals on|off`、`iterations 8`、`keep yes` 等。
    const words = lower.split(/\s+/)
    const head = words[0] ?? ''
    const explicitOption = applyTypedOption(head, words, raw)
    if (explicitOption !== null) return explicitOption
    // 输入看起来是已注册命令：静默结束本会话，交回 dock 执行（Rhino 习惯）。
    if (isCommandLike(raw, isCommandToken)) {
      cancel({ silent: true })
      return null
    }
    if (selectionError !== '') return inlineError(selectionError)
    const step = currentStep()
    if (step === null) {
      if (kind === 'import') return inlineError('按 Enter 选择文件，或 Esc 取消。')
      if (kind === 'export') return inlineError('按 Enter 导出，或 Esc 取消；格式用 obj / stl / ply 选项改。')
      return inlineError(
        pendingReady
          ? `预览就绪：Enter 应用 / Esc 取消，或输入选项（${optionNames()}）。`
          : noChange
            ? '几何无变化：Enter 结束 / Esc 取消。'
            : '预览尚未就绪：稍候按 Enter；Esc 取消。',
      )
    }
    if (step.kind === 'file') return inlineError('按 Enter 打开文件选择框；Esc 取消。')
    return chooseStepValue(step, raw)
  }

  function optionNames() {
    if (kind === 'repair') return 'weld / degenerate / normals on|off'
    if (kind === 'boolean') return 'keep yes|no'
    if (kind === 'remesh') return 'iterations <n>、boundary on|off、project on|off'
    return '当前步骤的值'
  }

  /** 选项名（可用动词）→ 直接改值；不是选项返回 null。 */
  function applyTypedOption(head, words, raw) {
    const onOff = parseMeshPromptYesNo(words[1] ?? '')
    if (kind === 'repair') {
      const map = {
        weld: 'weld',
        w: 'weld',
        degenerate: 'removeDegenerate',
        remove_degenerate: 'removeDegenerate',
        degenerates: 'removeDegenerate',
        normals: 'unifyNormals',
        unify: 'unifyNormals',
      }
      const key = map[head]
      if (key !== undefined) {
        if (onOff === undefined) return toggleValue(key)
        if ((values[key] !== false) === onOff) {
          return { ok: true, output: `${head} 已是 ${onOff ? '开' : '关'}。`, close: false, executed: false }
        }
        return toggleValue(key)
      }
    }
    if (kind === 'boolean') {
      if (head === 'keep' || head === 'keepinput' || head === '保留') {
        if (onOff === undefined) return toggleKeepInput()
        values.keepInput = onOff
        render()
        requestPreview()
        return {
          ok: true,
          output: `保留输入：${onOff ? '是' : '否'}`,
          close: false,
          executed: false,
        }
      }
    }
    if (kind === 'remesh') {
      if (['iterations', 'i', 'iter'].includes(head)) {
        const parsed = parseMeshPromptIterations(words[1] ?? '')
        if (!parsed.ok) return inlineError(parsed.message)
        values.iterations = parsed.value
        render()
        requestPreview()
        return {
          ok: true,
          output: `迭代 = ${parsed.value}`,
          close: false,
          executed: false,
        }
      }
      if (['boundary', 'b', '边界'].includes(head) || ['project', 'p', '投影'].includes(head)) {
        if (onOff === undefined) return inlineError(`${head} 需要 on / off。`)
        const key = ['boundary', 'b', '边界'].includes(head) ? 'preserveBoundary' : 'projectToSurface'
        values[key] = onOff
        render()
        requestPreview()
        return {
          ok: true,
          output: `${key === 'preserveBoundary' ? '保持边界' : '投影回曲面'}：${onOff ? '开' : '关'}`,
          close: false,
          executed: false,
        }
      }
    }
    if (kind === 'weld' && ['angle', 'a', '角度'].includes(head)) {
      const parsed = parseMeshPromptAngle(words[1] ?? '')
      if (!parsed.ok) return inlineError(parsed.message)
      values.angleDeg = parsed.value
      render()
      requestPreview()
      return {
        ok: true,
        output: `焊接角度 = ${formatMeasure(parsed.value, '°')}`,
        close: false,
        executed: false,
      }
    }
    if (kind === 'fillHoles' && ['max', 'm', '最大'].includes(head)) {
      const parsed = parseMeshPromptMaxEdges(words[1] ?? '')
      if (!parsed.ok) return inlineError(parsed.message)
      values.maxBoundaryEdges = parsed.value
      render()
      requestPreview()
      return {
        ok: true,
        output: `最大边数 = ${parsed.value}`,
        close: false,
        executed: false,
      }
    }
    if (kind === 'unweld' && ['mode', 'm', '方式'].includes(head)) {
      const mode = parseMeshPromptUnweldMode(words[1] ?? '')
      if (mode === undefined) return inlineError('mode 需要 angle / edges。')
      const applied = applyStepValue({ id: 'mode', kind: 'choice' }, mode)
      if (applied.ok !== true) return inlineError(applied.message)
      recomputeSteps()
      render()
      requestPreview()
      return {
        ok: true,
        output: applied.output,
        close: false,
        executed: false,
      }
    }
    if (kind === 'import' && ['format', 'f', '格式'].includes(head)) {
      const format = parseMeshPromptFormat(words[1] ?? '')
      if (format === undefined) return inlineError('format 需要 auto / obj / stl / ply。')
      values.format = format
      render()
      return {
        ok: true,
        output: `格式 = ${format === 'auto' ? '按扩展名' : format.toUpperCase()}`,
        close: false,
        executed: false,
      }
    }
    if (kind === 'export') {
      if (['format', 'f', '格式'].includes(head)) {
        const format = parseMeshPromptFormat(words[1] ?? '')
        if (format === undefined || format === 'auto') {
          return inlineError('导出格式需要 obj / stl / ply。')
        }
        values.format = format
        render()
        return { ok: true, output: `格式 = ${format.toUpperCase()}`, close: false, executed: false }
      }
      if (['path', 'filename', 'name', '文件名', '路径'].includes(head)) {
        const text = raw.trim().split(/\s+/).slice(1).join(' ')
        const normalized = normalizeMeshExportName(text)
        if (!normalized.ok) return inlineError(normalized.message)
        values.downloadName = normalized.name
        render()
        return {
          ok: true,
          output:
            normalized.name === ''
              ? '文件名 = 内核默认'
              : `文件名 = ${normalized.name}${normalized.strippedDir ? '（只取文件名，下载目录由浏览器决定）' : ''}`,
          close: false,
          executed: false,
        }
      }
    }
    return null
  }

  /** 输入框逐字符回调：只更新预览，不推进步骤。 */
  function inputPreview(text) {
    if (!active || committing || selectionError !== '') return false
    const step = currentStep()
    if (step === null || step.kind !== 'number') return false
    const raw = typeof text === 'string' ? text.trim() : ''
    if (raw === '') {
      provisionalValues = null
      requestPreview()
      return true
    }
    let value
    if (step.id === 'percent') {
      const parsed = parseMeshSimplifyPercent(raw)
      if (!parsed.ok) return false
      value = { percent: parsed.value }
    } else if (step.id === 'targetEdgeLength') {
      const parsed = parseMeshPromptLength(raw, step.allowBlank === true && kind === 'remesh')
      if (!parsed.ok) return false
      value = { targetEdgeLength: parsed.value }
    } else if (step.id === 'targetQuadCount') {
      const parsed = parseMeshPromptQuadCount(raw)
      if (!parsed.ok) return false
      value = { targetQuadCount: parsed.value }
    } else if (step.id === 'angleDeg') {
      const parsed = parseMeshPromptAngle(raw)
      if (!parsed.ok) return false
      value = { angleDeg: parsed.value }
    } else if (step.id === 'maxBoundaryEdges') {
      const parsed = parseMeshPromptMaxEdges(raw)
      if (!parsed.ok) return false
      value = { maxBoundaryEdges: parsed.value }
    } else {
      return false
    }
    provisionalValues = value
    requestPreview()
    return true
  }

  function helpText() {
    const step = currentStep()
    const parts = [`${label()}：Enter 接受默认/下一步，Backspace 回退，Esc 取消`]
    if (step !== null) parts.push(`当前步骤：${step.label}（${step.hint}）`)
    if (kind === 'repair') parts.push('选项：weld / degenerate / normals on|off')
    if (kind === 'boolean') parts.push('选项：keep yes|no（保留输入）')
    if (kind === 'remesh') parts.push('选项：iterations <1-100>、boundary on|off、project on|off')
    if (kind === 'export') parts.push('选项：format obj|stl|ply、path <下载文件名>')
    return parts.join('；') + '。'
  }

  /* ─────────────────────── 应用 / 结束 ─────────────────────── */

  function finishWithoutWrite() {
    const output = `${label()}：几何无变化，未写入文档。`
    say(output, 'info')
    recordEvent('info', output)
    reset()
    refresh()
    return { ok: true, output, close: false, executed: true }
  }

  async function apply() {
    if (!active || committing) return { ok: false, message: '正在处理网格命令。' }
    if (selectionError !== '') {
      inlineError(`选择不可用：${selectionError}`)
      return { ok: false, message: selectionError }
    }
    if (kind === 'import') return openFilePicker()
    if (kind === 'export') return exportAndFinish()
    if (!pendingReady) {
      if (noChange) return finishWithoutWrite()
      const message = previewError !== '' ? previewError : '预览尚未就绪，请稍候。'
      inlineError(message)
      return { ok: false, message }
    }
    const ids = targetIds()
    const applyObjectId = ids[0]
    if (typeof applyObjectId !== 'string' || applyObjectId === '') {
      const message = '没有可应用的网格对象。'
      inlineError(message)
      return { ok: false, message }
    }
    committing = true
    clearInlineError()
    render()
    let result
    try {
      result = await applyEdit(applyObjectId)
    } catch (failure) {
      result = {
        ok: false,
        message: failure instanceof Error ? failure.message : String(failure),
      }
    }
    committing = false
    if (result?.ok !== true) {
      const message =
        typeof result?.message === 'string' && result.message !== ''
          ? result.message
          : `${label()}应用失败。`
      // 应用失败留在会话：用户可以改参数重新预览，或 Esc 退出。
      inlineError(`应用失败：${message}`)
      requestPreview()
      refresh()
      say(message, 'error')
      return { ok: false, message }
    }
    const triangles = Number.isFinite(result.triangleCount)
      ? `，${result.triangleCount} 三角`
      : ''
    const output = `已应用${label()}${triangles}（一条 undo，可用 u 撤销）。`
    say(output, 'info')
    recordEvent('info', output)
    reset()
    refresh()
    return { ok: true, output, ...result }
  }

  /* 导入：文件选择（浏览器唯一可读本地文件的路径）。 */
  async function openFilePicker() {
    if (!active || committing) return { ok: false }
    committing = true
    clearInlineError()
    render()
    let file
    try {
      file = await pickImportFile()
    } catch (failure) {
      file = {
        error: failure instanceof Error ? failure.message : String(failure),
      }
    }
    committing = false
    if (file === null || file === undefined) {
      render()
      say('未选择网格文件（命令仍在等待）。', 'info')
      return { ok: true, output: '未选择文件。', close: false, executed: false }
    }
    if (file.error !== undefined) {
      const message = file.error instanceof Error ? file.error.message : String(file.error)
      return inlineError(`读取文件失败：${message}`)
    }
    const requested = values.format
    if (requested !== undefined && requested !== 'auto') {
      const extension = /\.([a-z0-9]+)$/i.exec(String(file.name ?? ''))
      const actual = extension === null ? '' : extension[1].toLowerCase()
      if (actual !== requested) {
        return inlineError(
          `选择的文件「${String(file.name ?? '')}」不是 ${String(requested).toUpperCase()} 格式；` +
            '请改格式（format）或另选文件。',
        )
      }
    }
    committing = true
    render()
    let result
    try {
      result = await importFile(file, requested)
    } catch (failure) {
      result = {
        ok: false,
        message: failure instanceof Error ? failure.message : String(failure),
      }
    }
    committing = false
    if (result?.ok !== true) {
      const message =
        typeof result?.message === 'string' && result.message !== ''
          ? result.message
          : '导入网格失败。'
      inlineError(`导入失败：${message}`)
      say(message, 'error')
      return { ok: false, message }
    }
    const output = `已导入网格${typeof result.id === 'string' ? ` ${result.id}` : ''}（一条 undo）。`
    say(output, 'info')
    recordEvent('info', output)
    reset()
    refresh()
    return { ok: true, output, ...result }
  }

  /* 导出：内核出字节，下载名可覆盖（目录由浏览器决定）。 */
  async function exportAndFinish() {
    if (!active || committing) return { ok: false }
    if (selectionError !== '') {
      return inlineError(`选择不可用：${selectionError}`)
    }
    const ids = targetIds()
    const objectId = ids[0]
    if (typeof objectId !== 'string' || objectId === '') {
      return inlineError('没有可导出的网格对象。')
    }
    const format = values.format
    if (format !== 'obj' && format !== 'stl' && format !== 'ply') {
      return inlineError('导出格式需要 obj / stl / ply。')
    }
    const requestedName = typeof values.downloadName === 'string' ? values.downloadName.trim() : ''
    const extension = /\.([a-z0-9]+)$/i.exec(requestedName)
    if (extension !== null && extension[1].toLowerCase() !== format) {
      return inlineError(
        `下载文件名扩展名 .${extension[1]} 与导出格式 ${format} 不一致；请改文件名或格式。`,
      )
    }
    committing = true
    clearInlineError()
    render()
    let result
    try {
      result = await exportMesh(objectId, format, values.downloadName ?? '')
    } catch (failure) {
      result = {
        ok: false,
        message: failure instanceof Error ? failure.message : String(failure),
      }
    }
    committing = false
    if (result?.ok !== true) {
      const message =
        typeof result?.message === 'string' && result.message !== ''
          ? result.message
          : '导出网格失败。'
      inlineError(`导出失败：${message}`)
      say(message, 'error')
      return { ok: false, message }
    }
    const output = `已导出网格：${result.filename}（下载目录由浏览器决定）。`
    say(output, 'info')
    recordEvent('info', output)
    reset()
    refresh()
    return { ok: true, output, ...result }
  }

  /* ─────────────────────── 启动 ─────────────────────── */

  function start(nextKind, startOptions = {}) {
    if (!MESH_PROMPT_KINDS.includes(nextKind)) {
      return { ok: false, message: `未知的网格命令：${String(nextKind)}。` }
    }
    const state = getGeoState()
    if (state?.busy === true) {
      return { ok: false, message: '正在执行其它几何操作，请稍候。' }
    }
    if (state?.loaded !== true) {
      const reason =
        typeof state?.lastError === 'string' && state.lastError !== ''
          ? state.lastError
          : '几何文档尚未加载。'
      return { ok: false, message: reason }
    }
    if (active) reset()
    resetLegacyPreview()
    generation += 1
    active = true
    kind = nextKind
    error = ''
    committing = false
    provisionalValues = null
    previewPending = null
    previewInfo = null
    previewError = ''
    pendingReady = false
    noChange = false
    stepIndex = 0
    const context = getContext(nextKind) ?? {}
    values = createMeshPromptValues(nextKind, context)
    if (startOptions.values !== undefined && startOptions.values !== null) {
      for (const [key, value] of Object.entries(startOptions.values)) {
        values[key] = value
      }
    }
    recomputeSteps()
    if (startOptions.skipSteps === true) stepIndex = steps.length
    lastSelectionSignature = selectionSignature(state)
    const review = resolveTarget(nextKind, state)
    applyTarget(review)
    if (target === null) {
      // 选择不合法也把会话开起来：提示行原地写原因并给「重新选择」，
      // 不退回 toast 把用户打回起点（与 P289 曲面提示同一取舍）。
      selectionError =
        selectionError !== '' ? selectionError : '请先选择命令需要的网格对象。'
    }
    listen(true)
    if (subscribeGeo !== null) {
      unsubscribeGeo = subscribeGeo((snapshot) => {
        if (!active || committing) return
        const signature = selectionSignature(snapshot)
        if (signature === lastSelectionSignature) return
        lastSelectionSignature = signature
        revalidateSelection(snapshot)
      })
    }
    render()
    if (selectionError === '') requestPreview()
    recordEvent(
      'echo',
      selectionError !== ''
        ? `${label()}：选择不可用（Esc 取消）`
        : `${label()}：${steps.length === 0 ? '确认' : `第 1/${steps.length} 步 ${steps[0].label}`}（Esc 取消）`,
    )
    refresh()
    return {
      ok: true,
      active: true,
      kind,
      awaitSelection: true,
      prompt: promptText,
      ...(selectionError === '' ? {} : { message: selectionError }),
    }
  }

  /** 会话状态（验收/调试：步骤、默认值、预览是否进视口）。 */
  function state() {
    return {
      active,
      kind,
      label: kind === null ? null : label(),
      stage: active
        ? selectionError !== ''
          ? 'selection-error'
          : committing
            ? 'busy'
            : atConfirm()
              ? 'confirm'
              : 'prompt'
        : 'idle',
      stepIndex,
      stepCount: steps.length,
      step: currentStep()?.id ?? null,
      stepLabel: currentStep()?.label ?? null,
      steps: steps.map((step) => ({ id: step.id, label: step.label })),
      values: { ...values },
      default: currentStep() === null ? null : stepDefault(currentStep()),
      target: { objectId: target?.objectId ?? null, objectIds: targetIds() },
      selectionError,
      prompt: promptText,
      error,
      busy: committing,
      preview:
        previewInfo === null
          ? null
          : {
              ok: previewInfo.ok === true,
              summary: previewInfo.summary,
              noChange: previewInfo.noChange === true,
            },
      previewError,
      pending: pendingReady,
      noChange,
      canBack: stepIndex > 0 || (steps.length > 0 && atConfirm()),
      chips: active
        ? promptOptions().map((chip) => ({
            label: chip.label,
            value: chip.value ?? '',
            active: chip.active === true,
          }))
        : [],
    }
  }

  /** 测试/验收用：等当前预览队列跑完（有界）。 */
  async function flushPreview() {
    for (let guard = 0; guard < 200; guard += 1) {
      if (previewRunning !== true && previewPending === null) return
      if (previewLoopPromise !== null) {
        try {
          await previewLoopPromise
        } catch {
          // 预览失败已经写进提示行注记。
        }
      } else {
        await Promise.resolve()
      }
    }
  }

  return {
    start,
    submitInput,
    inputPreview,
    submitEnter,
    backspace,
    cancel,
    reselect,
    isActive: () => active === true,
    getKind: () => kind,
    state,
    flushPreview,
  }
}
