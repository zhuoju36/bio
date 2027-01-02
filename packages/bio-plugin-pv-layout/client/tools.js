/**
 * 光伏布置的客户端 AI 工具（ADR-0108 M0）。
 *
 * 工具与面板共用同一个项目会话：读工具返回当前有效项目 / 摘要，写工具先让
 * 服务端 `bio-pv-core` 校验并派生，成功后面板与场景立即刷新；校验失败时项目
 * 保持上一个有效状态，工具带问题清单返回。工具不写盘，也不自己计算几何。
 */
import { projectFileName } from './project-state.js'

export const PV_TOOL_NAMES = Object.freeze({
  getProject: 'pv.get_project',
  exportProject: 'pv.export_project',
  importProject: 'pv.import_project',
  updateRoof: 'pv.update_roof',
  updateArrayBlock: 'pv.update_array',
})

const PARAMS = {
  empty: {},
  projectJson: {
    projectJson: {
      type: 'string',
      required: true,
      description: '完整光伏项目 JSON 文本（PvProject；formatVersion=1）',
    },
  },
  roof: {
    widthM: { type: 'number', required: true, description: '屋面宽度（m，> 0）' },
    heightM: { type: 'number', required: true, description: '屋面进深（m，> 0）' },
  },
  array: {
    columns: { type: 'number', required: true, description: '列数（整数 1–1000）' },
    rows: { type: 'number', required: true, description: '行数（整数 1–1000）' },
    orientation: {
      type: 'string',
      enum: ['portrait', 'landscape'],
      description: '组件排布：portrait 纵向 / landscape 横向；缺省保持当前值',
    },
    columnGapMm: { type: 'number', description: '列间距（mm，≥ 0）；缺省保持当前值' },
    rowGapMm: { type: 'number', description: '行间距（mm，≥ 0）；缺省保持当前值' },
  },
}

function ok(value) {
  return { ok: true, value }
}

function fail(error, issues) {
  return issues === undefined ? { ok: false, error } : { ok: false, error, issues }
}

function sessionIssues(session) {
  const issues = session.getState?.()?.issues
  return Array.isArray(issues) ? issues : []
}

function sessionError(session) {
  const error = session.getState?.()?.error
  return typeof error === 'string' && error.trim() !== '' ? error : null
}

function failed(session, fallback) {
  const error = sessionError(session)
  const issues = sessionIssues(session)
  if (error !== null) {
    return fail(error, issues.length > 0 ? issues : undefined)
  }
  const message = issues[0]?.message ?? fallback
  return fail(message, issues.length > 0 ? issues : undefined)
}

function summaryOf(session) {
  return session.getSummary?.() ?? null
}

function projectResult(session) {
  const project = session.getProject?.() ?? null
  if (project === null) return fail('当前没有有效的光伏项目；先新建或导入项目。')
  return ok({ project, summary: summaryOf(session) })
}

/**
 * @param {{ session: ReturnType<import('./project-state.js').createPvProjectSession> }} options
 */
export function createPvClientTools(options) {
  const session = options?.session
  if (session === null || typeof session !== 'object') {
    throw new TypeError('createPvClientTools 需要 pv 项目会话。')
  }

  const define = ({ name, title, description, parameters, impact, execute }) => ({
    name,
    namespace: 'pv',
    title,
    description,
    parameters,
    impact,
    handler: execute,
  })

  return [
    define({
      name: PV_TOOL_NAMES.getProject,
      title: '读取光伏项目',
      description:
        '读取当前有效的光伏项目（PvProject，formatVersion=1）与布置摘要：屋面 / 平面 / 阵列数量、组件数、' +
        '直流容量 kWp 与组件面积 m²。单位口径：项目几何 mm、阵列坐标位于所属屋面平面；阵列块只存参数，' +
        '组件实例由 `bio-pv-core` 派生。修改前先读它；M0 不包含气象、遮挡或发电量结果。',
      parameters: PARAMS.empty,
      impact: 'read',
      execute: () => projectResult(session),
    }),
    define({
      name: PV_TOOL_NAMES.exportProject,
      title: '导出光伏项目 JSON',
      description:
        '把当前有效光伏项目导出为可保存 / 分享的 JSON 文本（不写盘，不下载）。M0 项目文件用 ' +
        '`.pv.json` 约定；工具只返回文本，用户要落盘请用界面「保存…」或项目文件工具。',
      parameters: PARAMS.empty,
      impact: 'read',
      execute: () => {
        const text = session.serializeProject?.()
        if (typeof text !== 'string') return fail('当前没有可导出的有效光伏项目。')
        return ok({
          fileName: projectFileName(session.getProject?.()),
          projectJson: text,
        })
      },
    }),
    define({
      name: PV_TOOL_NAMES.importProject,
      title: '导入光伏项目 JSON',
      description:
        '用完整 PvProject JSON 文本替换当前项目（相当于打开项目，但不写盘）。先校验格式与几何约束；' +
        '失败时保留上一个有效项目。只接受 formatVersion=1；修改前应先用 `pv.get_project` 或导出工具留存旧值。',
      parameters: PARAMS.projectJson,
      impact: 'reversible',
      execute: async (args) => {
        if (typeof args.projectJson !== 'string' || args.projectJson.trim() === '') {
          return fail('projectJson 必须是非空字符串。')
        }
        const result = await session.openText(args.projectJson)
        if (result?.ok !== true) return failed(session, '项目 JSON 校验失败，已保留上一个有效项目。')
        return projectResult(session)
      },
    }),
    define({
      name: PV_TOOL_NAMES.updateRoof,
      title: '调整屋面矩形尺寸',
      description:
        '把当前项目第一块屋面平面的轮廓重设为以局部原点为左下角的矩形（宽 widthM、进深 heightM，单位 m）。' +
        '不自动改阵列；如果现有组件越出新的屋面，操作被拒绝并保留旧项目。阵列越界时先改阵列参数。',
      parameters: PARAMS.roof,
      impact: 'reversible',
      execute: async (args) => {
        const widthM = args.widthM
        const heightM = args.heightM
        if (
          typeof widthM !== 'number' ||
          typeof heightM !== 'number' ||
          !Number.isFinite(widthM) ||
          !Number.isFinite(heightM) ||
          widthM <= 0 ||
          heightM <= 0
        ) {
          return fail('widthM / heightM 必须是大于 0 的有限数。')
        }
        const result = await session.setRoofSizeMm(widthM * 1000, heightM * 1000)
        if (result?.ok !== true) return failed(session, '屋面尺寸未通过校验，已保留上一个有效项目。')
        return projectResult(session)
      },
    }),
    define({
      name: PV_TOOL_NAMES.updateArrayBlock,
      title: '调整组件阵列块',
      description:
        '只改当前项目第一组阵列块：columns / rows 必填，orientation、columnGapMm、rowGapMm 可省略并保持原值。' +
        '不修改屋面、组件规格、引用 id 或阵列起点；组件越出屋面或落入孔洞时操作被拒绝并保留旧项目。',
      parameters: PARAMS.array,
      impact: 'reversible',
      execute: async (args) => {
        const columns = args.columns
        const rows = args.rows
        if (
          typeof columns !== 'number' ||
          !Number.isInteger(columns) ||
          columns < 1 ||
          columns > 1000 ||
          typeof rows !== 'number' ||
          !Number.isInteger(rows) ||
          rows < 1 ||
          rows > 1000
        ) {
          return fail('columns / rows 必须是 1–1000 的整数。')
        }
        if (
          args.orientation !== undefined &&
          args.orientation !== 'portrait' &&
          args.orientation !== 'landscape'
        ) {
          return fail('orientation 只能是 portrait / landscape。')
        }
        for (const key of ['columnGapMm', 'rowGapMm']) {
          if (args[key] !== undefined && (typeof args[key] !== 'number' || !Number.isFinite(args[key]) || args[key] < 0)) {
            return fail(`${key} 必须是大于等于 0 的有限数。`)
          }
        }
        const patch = { columns, rows }
        for (const key of ['orientation', 'columnGapMm', 'rowGapMm']) {
          if (args[key] !== undefined) patch[key] = args[key]
        }
        const result = await session.setArrayBlock(patch)
        if (result?.ok !== true) return failed(session, '阵列参数未通过校验，已保留上一个有效项目。')
        return projectResult(session)
      },
    }),
  ]
}
