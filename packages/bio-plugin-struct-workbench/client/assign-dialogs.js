/**
 * 「指定」页的对话框：节点 / 框架 / 连接 / 面 / 体块五组属性指定。
 *
 * ## 一次确认 = 一条命令 = 一步撤销
 *
 * 多选是这批对话框与旧属性面板编辑的**核心差别**。旧行内编辑只服务单根构件，
 * 每格保存就是一次请求；这里用户先看到"已选 N 个…将应用…"，确认后：
 *
 *  - **构件属性**（截面 / 材料 / 端部释放 / 局部轴 / 细分 / 面行为）走
 *    `POST /api/struct/members/batch-update`：服务端 `store.transaction` 把 N 条
 *    `updateMember` 合成一条命令；字段校验复用单条 update 的 `parseMemberUpdate`，
 *    任一构件失败**整批拒绝、零写入**（不是"改了一半再报错"）；
 *  - **单根选中**时仍走属性面板时代就有的 `submitMemberReleases` /
 *    `submitMemberOrientation` / `submitMemberSegments` /
 *    `submitMemberSurfaceBehavior` ——同一套端点与错误文本，不另写一份；
 *  - **节点属性**（局部坐标系 / 支座 / 弹簧）多选时走
 *    `POST /api/struct/joints/batch-update`（一条事务 = 一步撤销）；单节点沿用
 *    既有 `PATCH /api/struct/joints/:id`；
 *  - **面厚度**没有批量端点：逐个截面定义发既有请求，共用一个 `historyGroup`
 *    （服务端把它合并成一步撤销）；客户端先校验，服务端拒绝时原文显示、不关窗。
 *
 * ## 快照
 *
 * 打开对话框时对选择取快照（`ids` + 当前文档引用）。用户按下确认前又点了树 /
 * 画布，不会把新对象偷偷算进这一批：对话框里写死的"已选 N 个"必须与写入的
 * 对象一致。
 *
 * ## 单位
 *
 * 文档层 SI（米 / 弧度）；界面按工程习惯收 mm / 度，换算只发生在写请求前，
 * 复用 `properties.js` 的 `parseAngleInput` / `parseMillimetreInput`。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'
import { SURFACE_BEHAVIOR_LABELS } from './labels.js'
import { createDialogKit } from './load-editor-dialog.js'
import { findSectionById as findSectionByIdV8, sectionLabelOf } from './section-summary.js'
import { dialogLockReason, dialogLocked, watchModelLock } from './lock-rules.js'
import { blockedNotice, canEditModel } from './model-lock.js'
import { localOffsetToGlobal, memberLocalFrame } from './offsets-local.js'
import {
  GLOBAL_AXES,
  MEMBER_SEGMENTS_MAX,
  MEMBER_SEGMENTS_MIN,
  TAPER_DEFAULT_SEGMENTS,
  TAPER_MAX_SEGMENTS,
  TAPER_MIN_SEGMENTS,
  RELEASE_DOFS,
  RELEASE_MECHANISM_DOFS,
  SURFACE_BEHAVIOR_OPTIONS,
  buildMemberOrientation,
  buildMemberReleasesEdit,
  buildJointCsys,
  buildSupportDofsEdit,
  buildSurfaceThicknessEdit,
  formatLocalAxesRows,
  isFrameMemberKind,
  isValidLocalAxes,
  parseAngleInput,
  parseMillimetreInput,
  parseSegmentsInput,
  releaseDocumentValue,
  sectionDimensions,
  submitMemberOrientation,
  submitMemberReleases,
  submitMemberSegments,
  submitMemberSurfaceBehavior,
  submitSectionThickness,
  submitJointBatchUpdates,
  submitJointCsys,
  submitJointMass,
  submitJointSupport,
  localAxesAlphaText,
  localAxesDirectionTexts,
  localAxesFromAlpha,
  localAxesFromDirection,
  localAxesClose,
} from './properties.js'
import {
  SUPPORT_DOF_NAMES,
  SUPPORT_PRESET_MASKS,
  supportDofNamesOfMask,
  supportFixedMaskOf,
  supportSpringDofNamesOf,
} from './support-display.js'

/** 对话框稳定 id：平台按 id 保证单实例 + 记忆位置。 */
export const ASSIGN_DIALOG_IDS = Object.freeze({
  nodeCoordinates: 'struct.assign.node-coordinates',
  taper: 'struct.assign.frame-taper',
  releases: 'struct.assign.member-releases',
  orientation: 'struct.assign.member-orientation',
  segments: 'struct.assign.member-segments',
  frameSection: 'struct.assign.frame-section',
  surfaceSection: 'struct.assign.surface-section',
  solidSection: 'struct.assign.solid-section',
  cableSection: 'struct.assign.cable-section',
  cablePrestrain: 'struct.assign.cable-prestrain',
  surfaceBehavior: 'struct.assign.surface-behavior',
  surfaceThickness: 'struct.assign.surface-thickness',
  jointCsys: 'struct.assign.joint-csys',
  jointSupport: 'struct.assign.joint-support',
  jointSpring: 'struct.assign.joint-spring',
  jointMass: 'struct.assign.joint-mass',
  linkStiffness: 'struct.assign.link-stiffness',
})

/**
 * 行内表单的标签列 / 控件宽（CSS px）。
 *
 * 为什么按「每个对话框」而不是全局一套：标签列按该对话框**最长标签**取整，
 * 控件按内容取宽——同一个 96px 标签列放进「每两桩号细分」会贴边，放进
 * 「截面」又会留下一条明显的空地。数值控件只按内容给宽（尺寸 / 角度 / 刚度
 * 分别取包络），不撑满整列：只有输入框窄到内容宽，单位后缀才会留在它右侧，
 * 而不是被 flex 换行到底下（见 `kit.number` 的注释）。
 */
const ASSIGN_LABEL_WIDTH = 96
/** 「变截面」的最长标签「每两桩号细分」6 字，96 会贴边，取 112。 */
const ASSIGN_LABEL_WIDTH_WIDE = 112
/** 「局部 u 方向」「固定自由度」「i 端偏心」等 5–6 字标签。 */
const ASSIGN_LABEL_WIDTH_LONG = 104
/** 尺寸 / 坐标类：m 或 mm，按 5 位有效数字取包络。 */
// 数字输入统一留出 4 位小数 + spinner 的宽度：80px 时可用宽度约 60px，
// 「0.0001」「12.345」会被截断。
const ASSIGN_NUMBER_WIDTH = 96
/** 计数 / 角度类：整数或百分度，内容更短。 */
const ASSIGN_SHORT_WIDTH = 88
/** 截面下拉：`#id 名称 尺寸` 比材料名长，取更宽的包络。 */
const ASSIGN_SECTION_WIDTH = 280
/** 材料 / 面行为下拉：`#id 名称`。 */
const ASSIGN_SELECT_WIDTH = 220
/** 支座预设下拉：四个 2 字预设名。 */
const ASSIGN_PRESET_WIDTH = 160
/** 刚度分量：可达 10 位有效数字 + 科学计数。 */
const ASSIGN_STIFFNESS_WIDTH = 112

/** 批量构件编辑端点（一次事务 = 一步撤销；见 `membersBatchPatchRequest`）。 */
export const MEMBER_BATCH_ENDPOINT = '/api/struct/members/batch-update'

/** 反转节点顺序端点（面绕序 / 框架与索 i↔j）：一条事务 = 一步撤销。 */
export const MEMBER_REVERSE_ENDPOINT = '/api/struct/members/reverse'

/** 连接编辑端点（与视口点画同一个；patch 只认 name / positions / stiffness）。 */
export const LINK_ENDPOINT = '/api/struct/links'

/** 端部释放快选：两端铰接 = i/j 都释放 rv + rw（标准铰，不构成机构）。 */
const TWO_END_HINGE = Object.freeze({ i: ['rv', 'rw'], j: ['rv', 'rw'] })

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 去掉 i18n 文案里残留的 Markdown 强调标记（`**…**`）。
 *
 * 这些词条同时被文本界面（说明行 / tooltip）使用，纯文本节点不会渲染 Markdown，
 * 直接显示会变成「**覆盖**」这样的字面星号。这里只做展示层清理，不改词条本身。
 */
function plainHint(text) {
  return typeof text === 'string' ? text.replace(/\*\*/g, '') : ''
}

function finiteId(value) {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : undefined
}

/** v8 定义 id：非空字符串（`sec-1` / `mat-1`）。 */
function definitionIdOf(value) {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** 界面输入 → 有限数；空 / 非数字返回 undefined（不把空值当 0）。 */
function parseDisplayNumber(text) {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  if (trimmed === '') return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : undefined
}

/**
 * 把焦点放到正文第一个真实控件，而不是 FormRow 标签后的「?」按钮。
 *
 * 平台 `focusInitial()` 取的是第一个可聚焦元素；行式字段把「?」放在标签里、
 * 位于控件之前，于是焦点落在它上面。此时按 Esc 只会被 tooltip 的键盘处理
 * 接住（关闭浮层），对话框不关，同一次 Esc 还会被全局快捷键当成"清空选择"
 * ——用户下一次打开「指定」命令就发现按钮全灰了。这里显式跳过按钮，聚焦
 * 真正的输入框 / 下拉，Esc 才会回到对话框自己的关闭路径。
 */
function focusFirstControl(root) {
  // 单测的 DOM 替身只有 append/remove 等最小面，不实现 querySelector；
  // 这里静默跳过——真实浏览器一定有，测试不需要焦点。
  if (root === null || root === undefined || typeof root.querySelector !== 'function') return
  const control = root.querySelector('input:not([type="hidden"]), select, textarea')
  if (control === null || typeof control.focus !== 'function') return
  control.focus({ preventScroll: true })
}

/** 从服务端拒绝里取**可读原文**：优先 issues 的 message，其次 error.message。 */
export function failureMessage(result, fallback = t('workbench.assign.failed')) {
  if (result === null || result === undefined) return fallback
  const issues = Array.isArray(result.issues)
    ? result.issues
    : Array.isArray(result.payload?.issues)
      ? result.payload.issues
      : []
  const text = issues
    .map((candidate) => (typeof candidate?.message === 'string' ? candidate.message : ''))
    .filter((line) => line !== '')
    .join('\n')
  if (text !== '') return text
  if (typeof result.error?.message === 'string' && result.error.message !== '') {
    return result.error.message
  }
  // 对话框本地拒绝（锁定 / 非法值）直接给 `{ ok:false, message }`。
  if (typeof result.message === 'string' && result.message !== '') return result.message
  return fallback
}

/** 统一的 JSON POST：不抛异常，把服务端拒绝折成 `{ ok:false, issues, error }`。 */
async function requestJson(view, url, method, body) {
  const fetchImpl = typeof view?.api?.fetch === 'function' ? view.api.fetch : globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      issues: [],
      error: { code: 'fetch-unavailable', message: t('workbench.assign.no-fetch') },
    }
  }
  let response
  try {
    response = await fetchImpl(url, {
      method,
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    })
  } catch (error) {
    return {
      ok: false,
      issues: [],
      error: {
        code: 'network-error',
        message: t('workbench.assign.network-error', { message: messageOf(error) }),
      },
    }
  }
  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  if (!response.ok || payload?.ok === false) {
    const issues = Array.isArray(payload?.issues) ? payload.issues : []
    const message =
      issues
        .map((candidate) => (typeof candidate?.message === 'string' ? candidate.message : ''))
        .filter((line) => line !== '')
        .join('\n') ||
      (typeof payload?.error?.message === 'string' ? payload.error.message : '') ||
      t('workbench.assign.http-error', { status: String(response.status) })
    return {
      ok: false,
      issues,
      error: {
        code: typeof issues[0]?.code === 'string' ? issues[0].code : 'http-error',
        message,
      },
    }
  }
  return { ok: true, payload }
}

/** `POST` 便捷入口（绝大多数编辑端点都是 POST）。 */
async function postJson(view, url, body) {
  return requestJson(view, url, 'POST', body)
}

/**
 * 按坐标找**结点 id**（v7：joint 是一等实体；1 µm 容差与服务端 `nodeKey` 同口径）。
 *
 * 只用于"界面拿到的是坐标、需要换成身份"的旧调用点；新代码应当直接带 joint id。
 * 文档没有 `joints`（旧宿主 / 夹具）时返回 `undefined`，调用方退回坐标簇端点。
 */
export function jointIdAt(document, point) {
  if (!Array.isArray(point) || point.length !== 3) return undefined
  if (point.some((value) => typeof value !== 'number' || !Number.isFinite(value))) return undefined
  const joints = Array.isArray(document?.joints) ? document.joints : []
  const TOLERANCE = 1e-6
  for (const joint of joints) {
    const coords = Array.isArray(joint?.coords) ? joint.coords : []
    if (coords.length !== 3) continue
    if (
      Math.round(coords[0] / TOLERANCE) === Math.round(point[0] / TOLERANCE) &&
      Math.round(coords[1] / TOLERANCE) === Math.round(point[1] / TOLERANCE) &&
      Math.round(coords[2] / TOLERANCE) === Math.round(point[2] / TOLERANCE)
    ) {
      const id = finiteId(joint.id)
      if (id !== undefined) return id
    }
  }
  return undefined
}

/** 生成的批量键：同一次确认里的 N 个请求共用一个（服务端合并成一步撤销）。 */
function newHistoryGroup() {
  const cryptoObject = globalThis.crypto
  if (cryptoObject && typeof cryptoObject.randomUUID === 'function') {
    return cryptoObject.randomUUID()
  }
  return `assign-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * 批量构件补丁（同一条补丁应用到全部选中构件）。
 *
 * @returns {Promise<{ ok: true, payload: object } | { ok: false, issues: object[], error: { message: string } }>}
 */
export async function submitMemberBatch(view, memberIds, member) {
  const ids = (Array.isArray(memberIds) ? memberIds : []).map(finiteId).filter((id) => id !== undefined)
  if (ids.length === 0) {
    return { ok: false, issues: [], error: { code: 'empty', message: t('workbench.assign.empty-selection') } }
  }
  return postJson(view, MEMBER_BATCH_ENDPOINT, { ids, member })
}

/**
 * 批量构件补丁（每根构件不同）。局部轴用它：局部偏心要按各自局部系换算成
 * 全局偏移，无法共用一个补丁。
 */
export async function submitMemberUpdates(view, updates) {
  const list = (Array.isArray(updates) ? updates : []).filter(
    (entry) => finiteId(entry?.id) !== undefined,
  )
  if (list.length === 0) {
    return { ok: false, issues: [], error: { code: 'empty', message: t('workbench.assign.empty-selection') } }
  }
  return postJson(view, MEMBER_BATCH_ENDPOINT, { updates: list })
}

/**
 * 反转一批构件的节点顺序（面角点绕序；框架 / 索交换 i↔j）。
 *
 * 服务端会同时换端框架的端部释放 / 偏心 / 塑性铰并反转变截面桩号，所以
 * 物理端条件与截面分布保持不变，变化的只是局部坐标轴方向。
 */
export async function submitMemberReverse(view, memberIds) {
  const ids = [
    ...new Set(
      (Array.isArray(memberIds) ? memberIds : [])
        .map(finiteId)
        .filter((id) => id !== undefined),
    ),
  ]
  if (ids.length === 0) {
    return { ok: false, issues: [], error: { code: 'empty', message: t('workbench.assign.empty-selection') } }
  }
  return postJson(view, MEMBER_REVERSE_ENDPOINT, { ids })
}

/**
 * 移动一个节点（joint）。
 *
 * v7 起结点是**一等实体**：只走 `PATCH /api/struct/joints/:id`，移动的是这
 * 一个身份，引用它的构件端点 / 支座 / 荷载 / 编组 / 刚性连接自动跟随。
 * **不要**按坐标簇找回来——两个同坐标、不同身份的结点（`splitJoint` 之后）
 * 会被一起移动。旧宿主 `POST /api/struct/nodes` 已删除，没有兼容回退。
 *
 * @param {{ from: number[], delta: number[], jointId?: number }} 参数同旧签名
 */
export async function submitNodeMove(view, from, delta, jointId) {
  if (!Array.isArray(from) || from.length !== 3 || !Array.isArray(delta) || delta.length !== 3) {
    return {
      ok: false,
      issues: [],
      error: { code: 'node-point-invalid', message: t('workbench.assign.nodeCoordinates.invalid') },
    }
  }
  const coords = [from[0] + delta[0], from[1] + delta[1], from[2] + delta[2]]
  const explicit = finiteId(jointId)
  const resolved =
    explicit !== undefined && (view?.document?.joints ?? []).some((joint) => joint?.id === explicit)
      ? explicit
      : jointIdAt(view?.document, from)
  if (resolved === undefined) {
    return {
      ok: false,
      issues: [],
      error: { code: 'joint-not-found', message: t('workbench.assign.nodeCoordinates.missing') },
    }
  }
  return requestJson(view, `/api/struct/joints/${resolved}`, 'PATCH', { coords })
}

/** 连接刚度（6 个分量，全局坐标对角线；0 = 该分量不连接）。 */
export async function submitLinkStiffness(view, linkId, stiffness) {
  const id = finiteId(linkId)
  if (id === undefined) {
    return { ok: false, issues: [], error: { code: 'link-missing', message: t('workbench.assign.link-missing') } }
  }
  return postJson(view, LINK_ENDPOINT, { action: 'update', id, patch: { stiffness } })
}

/* ─────────────────────────── 纯函数（可单测） ─────────────────────────── */

/**
 * 端部释放对话框状态 → 请求里的 `releases`（`null` = 清除）。
 *
 * @param {{i: readonly string[], j: readonly string[]}} state
 * @returns {{i: string[], j: string[]} | null}
 */
export function releasesOfState(state) {
  return releaseDocumentValue({ i: state?.i ?? [], j: state?.j ?? [] })
}

/**
 * 某个释放选择是否构成机构（与校验器 / 服务端同一规则）。
 *
 * 只有两端都释放同名平动 / 扭转（du/dv/dw/ru）才是机构；rv/rw 是标准铰。
 *
 * @returns {string | undefined} 可读原因；不构成机构时 undefined
 */
export function releaseMechanismOf(state) {
  const i = new Set(Array.isArray(state?.i) ? state.i : [])
  const j = new Set(Array.isArray(state?.j) ? state.j : [])
  for (const dof of RELEASE_MECHANISM_DOFS) {
    if (i.has(dof) && j.has(dof)) return t('workbench.assign.releases.mechanism', { dof })
  }
  return undefined
}

/**
 * 局部轴对话框草稿 → 每根构件的 `{ id, member:{ beta, offsets } }`。
 *
 * β 与局部偏心可以同一次保存：按**草稿里的 β** 重算局部系（与属性面板同一
 * 规则），否则用户会看到"β 改了、偏移却按旧转角换算"的错位。
 *
 * @param {readonly object[]} members
 * @param {{ betaRadians: number, local: { i: number[], j: number[] } }} draft
 * @returns {{ ok: true, updates: object[] } | { ok: false, message: string }}
 */
export function orientationUpdates(document, members, draft) {
  const list = Array.isArray(members) ? members : []
  if (list.length === 0) return { ok: false, message: t('workbench.assign.empty-selection') }
  const beta = draft?.betaRadians
  if (typeof beta !== 'number' || !Number.isFinite(beta)) {
    return { ok: false, message: t('workbench.properties.orientation.invalid-beta') }
  }
  const local = draft?.local
  for (const end of ['i', 'j']) {
    const components = local?.[end]
    if (!Array.isArray(components) || components.length !== 3) {
      return { ok: false, message: t('workbench.properties.orientation.invalid-offset', { end, axis: 'u' }) }
    }
    if (components.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
      return { ok: false, message: t('workbench.properties.orientation.invalid-offset', { end, axis: 'u' }) }
    }
  }
  const zero = (components) => components.every((value) => Math.abs(value) <= 1e-12)
  const updates = []
  for (const member of list) {
    const id = finiteId(member?.id)
    if (id === undefined) continue
    const frame = memberLocalFrame(document, { ...member, beta })
    if (frame === undefined) {
      return { ok: false, message: t('workbench.properties.orientation.unavailable') }
    }
    const globalI = localOffsetToGlobal(local.i, frame)
    const globalJ = localOffsetToGlobal(local.j, frame)
    if (globalI === undefined || globalJ === undefined) {
      return { ok: false, message: t('workbench.properties.orientation.unavailable') }
    }
    updates.push({
      id,
      member: {
        beta: Math.abs(beta) <= 1e-12 ? null : beta,
        offsets: zero(local.i) && zero(local.j) ? null : { i: globalI, j: globalJ },
      },
    })
  }
  if (updates.length === 0) return { ok: false, message: t('workbench.assign.empty-selection') }
  return { ok: true, updates }
}

/**
 * 固定掩码与弹簧是否落在同一自由度上——**「支座」/「节点弹簧」两个对话框共用的
 * 唯一冲突判据**（服务端 `support-springs-conflict`、内核 INVALID_MODEL 同口径）。
 *
 * 为什么不各自写一份：一处改了位序 / 自由度名，另一处就会悄悄放行"固定 + 弹簧"
 * 的组合，等到求解才报 INVALID_MODEL。这里只返回冲突的自由度名，文案由两个
 * 对话框各自组织（各自要指向对方入口）。
 *
 * @param {{ mask?: number, springDofs?: readonly string[] }} draft
 * @returns {string[]} 冲突的自由度名（空数组 = 不冲突）
 */
export function supportSpringConflictDofs({ mask, springDofs } = {}) {
  const fixed = Number.isInteger(mask) && mask >= 0 && mask <= 0b111111 ? mask : 0
  const springs = Array.isArray(springDofs) ? springDofs : []
  return SUPPORT_DOF_NAMES.filter(
    (name, index) => ((fixed >> index) & 1) === 1 && springs.includes(name),
  )
}

/**
 * 「支座」对话框的预设 / 掩码 → 请求 patch。
 *
 * 勾回某预设的默认掩码时**保留预设**（不无意义地切成 custom）；否则显式
 * `custom`。空组合（无固定位、无弹簧）在客户端先拒；同一自由度"固定 + 弹簧"
 * 也在这里拒——该结点已有的弹簧自由度由 `springDofs` 传入，提示指向
 * 「节点弹簧」对话框（弹簧不在本对话框编辑）。
 *
 * @param {{ mask: number, preset?: string, presetDefault?: number, springDofs?: readonly string[] }} draft
 * @returns {{ ok: true, patch: object } | { ok: false, message: string }}
 */
export function supportConstraintPatch(draft) {
  const mask = draft?.mask
  if (!Number.isInteger(mask) || mask < 0 || mask > 0b111111) {
    return { ok: false, message: t('workbench.assign.support.invalid-mask') }
  }
  const springDofs = Array.isArray(draft?.springDofs) ? draft.springDofs : []
  const conflicts = supportSpringConflictDofs({ mask, springDofs })
  if (conflicts.length > 0) {
    return {
      ok: false,
      message: t('workbench.assign.support.spring-conflict', { dofs: conflicts.join(' ') }),
    }
  }
  if (mask === 0 && springDofs.length === 0) {
    return { ok: false, message: t('workbench.properties.support.dofs-empty') }
  }
  if (draft?.presetDefault !== undefined && mask === draft.presetDefault) {
    return { ok: true, patch: { fixed: mask } }
  }
  if (mask === SUPPORT_PRESET_MASKS.fixed) return { ok: true, patch: { preset: 'fixed' } }
  if (mask === SUPPORT_PRESET_MASKS.pinned) return { ok: true, patch: { preset: 'pinned' } }
  if (mask === SUPPORT_PRESET_MASKS.roller) return { ok: true, patch: { preset: 'roller' } }
  return { ok: true, patch: { preset: 'custom', fixed: mask } }
}

/**
 * 「支座」对话框写值时把**不属于本对话框**的字段原样带上。
 *
 * ADR-0057：`support` 是一个整体对象，`PATCH joints/:id {support}` 是**替换**
 * 而不是逐字段合并。本对话框只编辑预设 / 固定掩码，若直接写 `{preset}` 会把
 * 已有弹簧、沉降一起删掉——用户只改了个预设，弹簧却没了。所以提交前按结点把
 * 弹簧 / 沉降合并回来。弹簧与掩码的冲突在 `supportConstraintPatch` 已经拦住。
 *
 * @param {object|undefined} current 结点当前 support
 * @param {object|null} patch `supportConstraintPatch` 的 patch；null = 清除
 * @returns {object|null}
 */
export function supportWithConstraint(current, patch) {
  if (patch === null) return null
  const next = { preset: patch?.preset ?? current?.preset }
  if (next.preset === undefined) return null
  if (patch?.fixed !== undefined) next.fixed = patch.fixed
  if (Array.isArray(current?.springs)) next.springs = [...current.springs]
  if (Array.isArray(current?.settlement)) next.settlement = [...current.settlement]
  return next
}

/**
 * 结点当前弹簧 → 6 个输入框初值（数字字符串；缺省 / 非法按 0，不猜单位）。
 *
 * 「节点弹簧」是独立对话框：它只读写 `support.springs`，预设 / 固定掩码的
 * 回显交给「支座」对话框，不在这里重复一套掩码编辑。
 */
export function jointSpringValuesOf(support) {
  const springs = Array.isArray(support?.springs) ? support.springs : []
  const values = SUPPORT_DOF_NAMES.map((_name, index) => {
    const value = springs[index]
    return typeof value === 'number' && Number.isFinite(value) ? String(value) : '0'
  })
  return { values, hasSprings: supportSpringDofNamesOf(support).length > 0 }
}

/**
 * 「节点弹簧」6 个刚度输入 → 6 个有限非负数；空串按 0，任一非法返回 undefined。
 *
 * 与「连接刚度」的 `parseStiffnessInputs` 不同：弹簧**允许全 0**（= 清空弹簧），
 * 所以这里不要求"至少一个非零"；是否清空由调用方决定。
 */
export function parseJointSpringInputs(texts) {
  const list = Array.isArray(texts) ? texts : []
  if (list.length !== 6) return undefined
  const values = []
  for (const text of list) {
    const trimmed = typeof text === 'string' ? text.trim() : ''
    const value = trimmed === '' ? 0 : Number(trimmed)
    if (!Number.isFinite(value) || value < 0) return undefined
    values.push(value)
  }
  return values
}

/**
 * 「节点弹簧」对话框的写值：**只改 `support.springs`**（预设 / 固定掩码不动）。
 *
 * 语义（与用户裁决一致）：
 *  - 已有支座：只替换 `springs`，保留预设 / fixed / settlement；
 *  - 无支座 + 有正刚度：创建 `{ preset:'custom', fixed:0, springs }`——
 *    `custom` 必须显式给 fixed（文档层守卫：custom 没有默认掩码，只加弹簧写 0）；
 *  - 全部清空：删除 `springs`；若预设是 `custom` / `spring` 且有效固定掩码为 0、
 *    又没有非零沉降，则**移除整个 support**（否则留下一个什么都不约束的空支座，
 *    写入时会被 `support-custom-empty` 拒绝、求解也会奇异）；
 *  - 无支座 + 全部清空：无变化（`support: undefined`，调用方跳过该结点）。
 *
 * @param {object|undefined} current 结点当前 support
 * @param {readonly number[]|undefined} springs 6 个刚度（undefined / 全 0 = 清空）
 * @returns {{ support: object|null|undefined }}
 */
export function jointSpringSupportOf(current, springs) {
  const values = Array.isArray(springs) ? springs : []
  const hasSprings = values.some((value) => value > 0)
  if (hasSprings) {
    if (current === undefined || current === null) {
      return { support: { preset: 'custom', fixed: 0, springs: [...values] } }
    }
    // 只带文档 schema 的四个字段：旧文档 / 夹具里可能残留 `id` 等字段，
    // 原样 spread 会把它们写回节点属性（服务端不认识）。
    return {
      support: {
        preset: current.preset,
        ...(current.fixed === undefined ? {} : { fixed: current.fixed }),
        springs: [...values],
        ...(Array.isArray(current.settlement) ? { settlement: [...current.settlement] } : {}),
      },
    }
  }
  if (current === undefined || current === null) return { support: undefined }
  const settlement = Array.isArray(current.settlement) ? current.settlement : []
  const rest = {
    preset: current.preset,
    ...(current.fixed === undefined ? {} : { fixed: current.fixed }),
    ...(settlement.length === 0 ? {} : { settlement: [...settlement] }),
  }
  // 沉降还约束着结点：不能把整个支座删掉。
  if (settlement.some((value) => value !== 0)) return { support: rest }
  const onlySprings = rest.preset === 'custom' || rest.preset === 'spring'
  if (onlySprings && supportFixedMaskOf(rest) === 0) return { support: null }
  return { support: rest }
}

/** 刚度输入文本 → 6 个有限非负分量；任一非法返回 undefined（不猜 0）。 */
export function parseStiffnessInputs(texts) {
  const list = Array.isArray(texts) ? texts : []
  if (list.length !== 6) return undefined
  const values = []
  for (const text of list) {
    const trimmed = typeof text === 'string' ? text.trim() : ''
    if (trimmed === '') return undefined
    const value = Number(trimmed)
    if (!Number.isFinite(value) || value < 0) return undefined
    values.push(value)
  }
  if (values.every((value) => value === 0)) return undefined
  return values
}

/** 节点附加质量的 6 个分量名 / 单位（顺序与 `Joint.mass` / IR 一致）。 */
export const JOINT_MASS_COMPONENT_NAMES = ['mX', 'mY', 'mZ', 'rX', 'rY', 'rZ']
export const JOINT_MASS_COMPONENT_UNITS = ['kg', 'kg', 'kg', 'kg·m²', 'kg·m²', 'kg·m²']

/** 已有 `Joint.mass` → 6 个输入框文本；缺省 / 畸形值按 0。 */
export function jointMassInputTextsOf(mass) {
  const values = Array.isArray(mass) ? mass : []
  return JOINT_MASS_COMPONENT_NAMES.map((_name, index) => {
    const value = values[index]
    return typeof value === 'number' && Number.isFinite(value) ? String(value) : '0'
  })
}

/**
 * 6 个输入框文本 → 6 个有限非负质量 / 惯量；空串按 0，任一非法返回 undefined。
 *
 * 允许全 0（= 清除）：与节点弹簧一样，"清空"是合法的显式操作。
 */
export function parseJointMassInputs(texts) {
  const list = Array.isArray(texts) ? texts : []
  if (list.length !== 6) return undefined
  const values = []
  for (const text of list) {
    const trimmed = typeof text === 'string' ? text.trim() : ''
    const value = trimmed === '' ? 0 : Number(trimmed)
    if (!Number.isFinite(value) || value < 0) return undefined
    values.push(value)
  }
  return values
}

/**
 * 输入值 → 写入值：全 0 清空（null），否则 6 分量数组。
 *
 * 清空用 `null` 而不是省略字段：PATCH 里"省略 = 不改"、"null = 清除"是
 * 两种不同语义，不能混用。
 */
export function jointMassPatchOf(values) {
  if (!Array.isArray(values) || values.length !== 6) return null
  return values.some((value) => value > 0) ? [...values] : null
}

/** 已选构件里按种类筛选（不依赖选择顺序；重复 id 去重）。 */
export function membersOfKinds(document, memberIds, kinds) {
  const wanted = new Set((Array.isArray(memberIds) ? memberIds : []).map(finiteId).filter(Boolean))
  const members = Array.isArray(document?.members) ? document.members : []
  return members.filter(
    (member) =>
      wanted.has(finiteId(member?.id)) &&
      (Array.isArray(kinds) ? kinds : []).includes(member?.kind),
  )
}

/**
 * 已选节点 → 文档结点列表（保持文档顺序）。
 *
 * 支座与局部坐标系都是**结点属性**（ADR-0057）：命令作用于结点本身，没有
 * "支座实体 id"可寻址。自由结点也在返回结果里——给它指定支座 / 局部系正是
 * 这两个命令的用途（旧实现要求"结点已有支座"才能指定，是因为支座曾是独立实体）。
 */
export function jointsOfNodes(document, nodeIds) {
  const wanted = new Set(
    (Array.isArray(nodeIds) ? nodeIds : []).map(finiteId).filter((id) => id !== undefined),
  )
  const joints = Array.isArray(document?.joints) ? document.joints : []
  return joints.filter((joint) => wanted.has(finiteId(joint?.id)))
}

/* ─────────────────────────── 对话框壳 ─────────────────────────── */

/**
 * 通用对话框壳：标题 + 说明（"已选 N 个…"）+ 正文 + 错误/状态 + footer。
 *
 * @param {object} api 客户端插件 facade（必须 `openDialog`）
 * @param {{
 *   id: string, title: string, description: string,
 *   size?: string, confirmLabel: string,
 *   render: (ctx: object) => { validate: () => object, submit: (value: object) => Promise<object> },
 * }} spec
 * @returns {Promise<object | undefined>} 成功 `{ ok: true, ... }`；取消 undefined
 */
async function openAssignDialog(api, spec) {
  if (!canOpenDialog(api)) {
    api?.notify?.(t('workbench.assign.dialog-unavailable'), 'error')
    return undefined
  }
  let settled = false
  let resolveDone
  let stopLockWatch = () => {}
  const done = new Promise((resolve) => {
    resolveDone = resolve
  })
  let handle
  try {
    handle = openWorkbenchDialog(api, {
      id: spec.id,
      title: spec.title,
      size: spec.size ?? 'standard',
      onClose: () => {
        stopLockWatch()
        if (settled) return
        settled = true
        resolveDone(undefined)
      },
    })
  } catch (error) {
    api.notify?.(t('workbench.assign.dialog-failed', { message: messageOf(error) }), 'error')
    return undefined
  }
  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const kit = createDialogKit(api, doc)
  const lockContext = spec.lockContext
  let locked = dialogLocked(lockContext)
  const lockNote = kit.note('assign-lock-note', locked ? dialogLockReason(lockContext) : '')
  lockNote.hidden = !locked
  const root = kit.element('div', 'assign-dialog-root')
  handle.body.append(root)
  // 选择摘要不放标题栏：标题下多一行说明会把标题栏撑高，且"已选 N 个…"是
  // 本次动作的上下文，和底部的取消/确定同属"执行前确认"，放行动栏最左侧
  // 更符合阅读顺序（左读上下文 → 右读动作）。
  const leadLine = kit.element('p', 'assign-dialog-lead', spec.description)

  const errorLine = kit.element('p', 'assign-dialog-error')
  errorLine.hidden = true
  const statusLine = kit.element('p', 'assign-dialog-status')
  statusLine.hidden = true
  const setError = (message) => {
    const text = typeof message === 'string' ? message : ''
    errorLine.textContent = text
    errorLine.hidden = text === ''
    errorLine.setAttribute('role', text === '' ? 'presentation' : 'alert')
  }
  const setStatus = (message) => {
    const text = typeof message === 'string' ? message : ''
    statusLine.textContent = text
    statusLine.hidden = text === ''
  }
  root.append(errorLine, statusLine, lockNote)

  const fields = spec.render({
    api,
    kit,
    doc,
    root,
    setError,
    setStatus,
  })

  handle.focusInitial?.()
  focusFirstControl(root)
  handle.setOnSubmit?.(() => {
    void submit()
  })

  const cancel = kit.button({
    label: t('dialog.cancel'),
    className: 'assign-cancel',
    variant: 'secondary',
    onClick: () => {
      if (settled) return
      settled = true
      handle?.close?.()
      resolveDone(undefined)
    },
  })
  let submitting = false
  const confirm = kit.button({
    label: spec.confirmLabel,
    className: 'assign-confirm is-primary',
    variant: 'primary',
    disabled: locked,
    onClick: () => {
      void submit()
    },
  })
  confirm.element.dataset.action = 'assign-confirm'
  handle.footer.append(leadLine, statusLine, cancel.element, confirm.element)

  if (lockContext !== undefined && lockContext !== null) {
    stopLockWatch = watchModelLock(lockContext, (next) => {
      locked = next
      confirm.setDisabled(locked)
      lockNote.hidden = !locked
      lockNote.textContent = locked ? dialogLockReason(lockContext) : ''
    })
  }

  async function submit() {
    if (submitting || settled) return
    if (locked) {
      setError(dialogLockReason(lockContext))
      return
    }
    setError('')
    setStatus('')
    const checked = fields.validate()
    if (checked?.ok !== true) {
      setError(checked?.message ?? t('workbench.assign.invalid'))
      checked?.focus?.()
      return
    }
    submitting = true
    confirm.setDisabled(true)
    handle.setBusy?.(true, t('workbench.assign.submitting'))
    try {
      const result = await fields.submit(checked.value)
      if (result?.ok === true) {
        settled = true
        handle?.close?.()
        resolveDone(result)
        return
      }
      setError(failureMessage(result))
    } catch (error) {
      setError(t('workbench.assign.failed-with', { message: messageOf(error) }))
    } finally {
      submitting = false
      confirm.setDisabled(locked)
      handle.setBusy?.(false)
    }
  }

  return done
}

/** 统一的"无宿主对话框能力"提示词条在 openAssignDialog 里；这里只导出壳。 */
export { openAssignDialog }

/** 已选数量的一句话（对话框说明行，快照后不变）。 */
function lead(kindLabel, count, action) {
  return t('workbench.assign.lead', { kind: kindLabel, count, action })
}

function countText(count, kindLabel) {
  return t('workbench.assign.selection-count', { count, kind: kindLabel })
}

/* ─────────────────────────── 端部释放 ─────────────────────────── */

/**
 * 端部释放对话框：批量把 i / j 端 6 个自由度的释放状态应用到选中框架。
 *
 * 快选「两端铰接」只设 ry+rz（标准铰）；机构规则在确认前拦一次，服务端仍会
 * 再校验（客户端拦是为了不让用户等一次往返）。
 *
 * @returns {Promise<object | undefined>}
 */
export async function openMemberReleasesAssignDialog(api, options = {}) {
  const view = options.view
  const members = Array.isArray(options.members) ? options.members : []
  if (members.length === 0) {
    api?.notify?.(t('workbench.assign.empty-selection'), 'info')
    return undefined
  }
  const ids = members.map((member) => finiteId(member.id)).filter((id) => id !== undefined)
  const edit = buildMemberReleasesEdit(view, members)
  const boxes = { i: new Map(), j: new Map() }
  return openAssignDialog(api, {
    lockContext: options.store ?? options.view,
    id: ASSIGN_DIALOG_IDS.releases,
    title: t('workbench.assign.releases.title'),
    description: lead('框架', ids.length, t('workbench.assign.releases.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, doc, root }) => {
      const table = doc.createElement('table')
      table.className = 'assign-releases-table'
      const head = doc.createElement('thead')
      const headRow = doc.createElement('tr')
      headRow.append(
        kit.element('th', '', t('workbench.assign.releases.dof')),
        kit.element('th', '', t('workbench.assign.releases.end-i')),
        kit.element('th', '', t('workbench.assign.releases.end-j')),
      )
      head.append(headRow)
      const body = doc.createElement('tbody')
      for (const dof of RELEASE_DOFS) {
        const row = doc.createElement('tr')
        row.append(kit.element('td', '', t(`workbench.properties.releases.dof.${dof}`)))
        for (const end of ['i', 'j']) {
          const cell = edit?.ends?.[end]?.[dof]
          const box = kit.checkbox({
            label: '',
            checked: cell?.checked === true,
            className: `assign-release-${end}-${dof}`,
          })
          box.element.dataset.action = 'assign-release-checkbox'
          box.element.dataset.end = end
          box.element.dataset.dof = dof
          boxes[end].set(dof, box)
          row.append(box.element)
        }
        body.append(row)
      }
      table.append(head, body)
      root.append(table)

      const quick = kit.element('div', 'assign-releases-quick')
      quick.append(
        kit.button({
          label: t('workbench.assign.releases.hinge-both'),
          variant: 'secondary',
          size: 'sm',
          className: 'assign-releases-hinge',
          onClick: () => setState(TWO_END_HINGE),
        }).element,
        kit.button({
          label: t('workbench.assign.releases.clear'),
          variant: 'ghost',
          size: 'sm',
          className: 'assign-releases-clear',
          onClick: () => setState({ i: [], j: [] }),
        }).element,
      )
      root.append(quick)
      root.append(kit.note('assign-releases-hint', t('workbench.assign.releases.hint')))
      if (edit?.locked === true) root.append(kit.note('assign-releases-locked', blockedNotice('dialog-save')))

      function setState(state) {
        for (const end of ['i', 'j']) {
          for (const [dof, box] of boxes[end]) {
            box.setChecked(Array.isArray(state?.[end]) && state[end].includes(dof))
          }
        }
      }

      const readState = () => ({
        i: RELEASE_DOFS.filter((dof) => boxes.i.get(dof)?.checked === true),
        j: RELEASE_DOFS.filter((dof) => boxes.j.get(dof)?.checked === true),
      })

      return {
        validate() {
          const state = readState()
          const mechanism = releaseMechanismOf(state)
          if (mechanism !== undefined) return { ok: false, message: mechanism }
          return { ok: true, value: state }
        },
        async submit(state) {
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          const releases = releasesOfState(state)
          // 单根：沿用属性面板时代的 submitMemberReleases（同一端点、同一错误文本）。
          const result =
            ids.length === 1
              ? await submitMemberReleases(view, ids[0], releases)
              : await submitMemberBatch(view, ids, { releases })
          if (result.ok !== true) return result
          api.notify?.(
            t('workbench.assign.releases.done', {
              count: ids.length,
              value: releases === null ? t('workbench.assign.releases.cleared') : summarizeReleases(releases),
            }),
            'info',
          )
          options.onChanged?.()
          return { ok: true, payload: result.payload }
        },
      }
    },
  })
}

/** 端部释放的紧凑文本（回执用）：`i:ry,rz · j:ry,rz`；没有释放写「两端固接」。 */
export function summarizeReleases(releases) {
  if (releases === null || releases === undefined) return t('workbench.assign.releases.cleared')
  const parts = []
  for (const end of ['i', 'j']) {
    const dofs = Array.isArray(releases[end]) ? releases[end] : []
    if (dofs.length > 0) parts.push(`${end}:${dofs.join(',')}`)
  }
  return parts.length === 0 ? t('workbench.assign.releases.none') : parts.join(' · ')
}

/* ─────────────────────────── 局部轴（β + 偏心） ─────────────────────────── */

/**
 * 局部轴对话框：β（度）+ 两端局部偏心（mm，局部 x/y/z）。
 *
 * 打开时回显**第一根**选中构件的当前值（多选时说明"多个值，将统一改为…"）；
 * 文档只存全局偏移，所以提交前按每根构件自己的局部系换算（`orientationUpdates`），
 * 走 `updates` 形态的批量端点，一次事务。
 */
export async function openMemberOrientationAssignDialog(api, options = {}) {
  const view = options.view
  const members = Array.isArray(options.members) ? options.members : []
  if (members.length === 0) {
    api?.notify?.(t('workbench.assign.empty-selection'), 'info')
    return undefined
  }
  const ids = members.map((member) => finiteId(member.id)).filter((id) => id !== undefined)
  const first = buildMemberOrientation(view, members[0])
  const analysisType = view?.document?.analysisConfig?.type
  const nonlinear = analysisType === 'nonlinear-static' || analysisType === 'arc-length'
  const inputs = { beta: null, i: [null, null, null], j: [null, null, null] }
  const preview = { i: null, j: null }

  return openAssignDialog(api, {
    lockContext: options.store ?? options.view,
    id: ASSIGN_DIALOG_IDS.orientation,
    title: t('workbench.assign.orientation.title'),
    description: lead('框架', ids.length, t('workbench.assign.orientation.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      const beta = kit.number({
        value: first?.betaText ?? '0',
        className: 'assign-orientation-beta',
        width: ASSIGN_NUMBER_WIDTH,
      })
      inputs.beta = beta.native
      root.append(
        kit.field({
          label: t('workbench.assign.orientation.beta'),
          control: beta,
          unit: '°',
          row: true,
          labelWidth: ASSIGN_LABEL_WIDTH_LONG,
          // 「绕构件自身轴转角」是解释，不是校验规则：收进「?」后 β 行只剩
          // 标签 / 输入框 / 单位，行高稳定，也不会把单位挤到下一行。
          help: t('workbench.properties.orientation.beta-hint'),
        }).element,
      )
      for (const end of ['i', 'j']) {
        // 三个局部偏心分量放在同一行：Toolbar 原语自带横向 flex + gap，不另写
        // CSS。每个输入框按内容宽（mm，5 位），单位挂在整行末尾——如果三行
        // 各占一个字段，标签列会把控件推到右边，单位还会单独掉到下一行。
        const offsetInputs = []
        for (const [index, axis] of ['x', 'y', 'z'].entries()) {
          const input = kit.number({
            value: first?.localInputs?.[end]?.[index] ?? '0',
            className: `assign-orientation-${end}-${axis}`,
            width: ASSIGN_NUMBER_WIDTH,
          })
          inputs[end][index] = input.native
          offsetInputs.push(input.element)
        }
        const offsets = kit.toolbar({
          className: 'assign-orientation-offsets',
          children: offsetInputs,
        })
        root.append(
          kit.field({
            label: `${t(`workbench.assign.orientation.end.${end}`)}偏心`,
            control: { element: offsets.element },
            unit: 'mm',
            row: true,
            labelWidth: ASSIGN_LABEL_WIDTH_LONG,
            help: t('workbench.assign.orientation.hint'),
          }).element,
        )
        const line = kit.element('p', 'assign-orientation-preview')
        line.dataset.role = `assign-orientation-global-${end}`
        preview[end] = line
        root.append(line)
      }
      if (members.length > 1) {
        root.append(kit.note('assign-orientation-mixed', t('workbench.assign.orientation.mixed')))
      }
      if (nonlinear) {
        root.append(
          kit.note('assign-orientation-nonlinear', t('workbench.properties.orientation.nonlinear-warning')),
        )
      }

      const readDraft = () => {
        const betaRadians = parseAngleInput(inputs.beta?.value ?? '')
        if (betaRadians === undefined) {
          return { ok: false, message: t('workbench.properties.orientation.invalid-beta') }
        }
        const local = { i: [], j: [] }
        for (const end of ['i', 'j']) {
          for (const [index, axis] of ['x', 'y', 'z'].entries()) {
            const value = parseMillimetreInput(inputs[end][index]?.value ?? '')
            if (value === undefined) {
              return {
                ok: false,
                message: t('workbench.properties.orientation.invalid-offset', { end, axis }),
              }
            }
            local[end].push(value)
          }
        }
        return { ok: true, value: { betaRadians, local } }
      }

      return {
        validate() {
          const draft = readDraft()
          if (draft.ok !== true) return draft
          if (nonlinear) {
            if (draft.value.betaRadians !== 0) {
              return { ok: false, message: t('workbench.properties.orientation.nonlinear-beta') }
            }
            const nonzero = ['i', 'j'].some((end) =>
              draft.value.local[end].some((value) => Math.abs(value) > 1e-12),
            )
            if (nonzero) {
              return { ok: false, message: t('workbench.properties.orientation.nonlinear-offsets') }
            }
          }
          return { ok: true, value: draft.value }
        },
        async submit(draft) {
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          let result
          if (ids.length === 1) {
            const updates = orientationUpdates(view?.document, members, draft)
            if (updates.ok !== true) return { ok: false, message: updates.message }
            const patch = updates.updates[0]?.member ?? {}
            result = await submitMemberOrientation(view, ids[0], patch)
          } else {
            const updates = orientationUpdates(view?.document, members, draft)
            if (updates.ok !== true) return { ok: false, message: updates.message }
            result = await submitMemberUpdates(view, updates.updates)
          }
          if (result.ok !== true) return result
          api.notify?.(
            t('workbench.assign.orientation.done', { count: ids.length }),
            'info',
          )
          options.onChanged?.()
          return { ok: true, payload: result.payload }
        },
      }
    },
  })
}

/* ─────────────────────────── 细分段数 ─────────────────────────── */

/** 细分对话框：1–64；变截面构件不允许叠加细分（服务端也拒，这里先说明）。 */
export async function openMemberSegmentsAssignDialog(api, options = {}) {
  const view = options.view
  const members = Array.isArray(options.members) ? options.members : []
  if (members.length === 0) {
    api?.notify?.(t('workbench.assign.empty-selection'), 'info')
    return undefined
  }
  const ids = members.map((member) => finiteId(member.id)).filter((id) => id !== undefined)
  const tapered = members.filter((member) => member?.taper !== undefined)
  const current = members[0]?.segments
  return openAssignDialog(api, {
    lockContext: options.store ?? options.view,
    id: ASSIGN_DIALOG_IDS.segments,
    title: t('workbench.assign.segments.title'),
    description: lead('框架', ids.length, t('workbench.assign.segments.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      const input = kit.number({
        value: String(typeof current === 'number' ? current : MEMBER_SEGMENTS_MIN),
        className: 'assign-segments-input',
        width: ASSIGN_SHORT_WIDTH,
      })
      root.append(
        kit.field({
          label: t('workbench.assign.segments.value'),
          control: input,
          row: true,
          labelWidth: ASSIGN_LABEL_WIDTH,
          // 「1–64 的整数；1 表示不细分」是取值说明而不是错误：收进「?」，
          // 校验失败仍走 footer 的 error 行就地显示。
          help: t('workbench.assign.segments.hint', {
            min: MEMBER_SEGMENTS_MIN,
            max: MEMBER_SEGMENTS_MAX,
          }),
        }).element,
      )
      if (tapered.length > 0) {
        root.append(kit.note('assign-segments-taper', t('workbench.properties.segments.taper')))
      }
      return {
        validate() {
          if (tapered.length > 0) {
            return { ok: false, message: t('workbench.properties.segments.taper') }
          }
          const value = parseSegmentsInput(input.value)
          if (value === undefined) {
            return {
              ok: false,
              message: t('workbench.assign.segments.invalid', {
                min: MEMBER_SEGMENTS_MIN,
                max: MEMBER_SEGMENTS_MAX,
              }),
            }
          }
          return { ok: true, value }
        },
        async submit(segments) {
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          const result =
            ids.length === 1
              ? await submitMemberSegments(view, ids[0], segments)
              : await submitMemberBatch(view, ids, { segments })
          if (result.ok !== true) return result
          api.notify?.(t('workbench.assign.segments.done', { count: ids.length, value: segments }), 'info')
          options.onChanged?.()
          return { ok: true, payload: result.payload }
        },
      }
    },
  })
}

/* ─────────────────────────── 截面 / 材料 ─────────────────────────── */

/** 截面下拉选项：只列该构件种类可用的集合（框架 / 面，ADR-0045 两个 id 空间）。 */
export function sectionOptionsOf(document, kind) {
  const collection =
    kind === 'surface'
      ? document?.surfaceSections
      : kind === 'solid'
        ? document?.solidSections
        : kind === 'cable'
          ? document?.cableSections
          : document?.frameSections
  const materials = Array.isArray(document?.materials) ? document.materials : []
  return (Array.isArray(collection) ? collection : []).map((section) => ({
    value: String(section.id),
    label: t('workbench.assign.section-option', {
      id: String(section.id),
      name: String(section.name ?? ''),
      dimensions: sectionLabelOf(section, materials),
    }),
  }))
}

/**
 * 截面对话框（框架 / 面共用；按构件种类列对应集合）。
 *
 * @param {{ kind: 'frame' | 'surface', dialogId: string }} spec
 */
async function openSectionAssignDialog(api, options, spec) {
  const view = options.view
  const members = Array.isArray(options.members) ? options.members : []
  if (members.length === 0) {
    api?.notify?.(t('workbench.assign.empty-selection'), 'info')
    return undefined
  }
  const ids = members.map((member) => finiteId(member.id)).filter((id) => id !== undefined)
  const document = options.document ?? view?.document
  const choices = sectionOptionsOf(document, spec.kind)
  const common = new Set(members.map((member) => definitionIdOf(member.sectionId)).filter(Boolean))
  const initial = common.size === 1 ? String([...common][0]) : choices[0]?.value
  const dialogTitle = t(
    `workbench.assign.${
      spec.kind === 'surface'
        ? 'surfaceSection'
        : spec.kind === 'solid'
          ? 'solidSection'
          : spec.kind === 'cable'
            ? 'cableSection'
            : 'frameSection'
    }.title`,
  )
  return openAssignDialog(api, {
    lockContext: options.store ?? options.view,
    id: spec.dialogId,
    title: dialogTitle,
    // `workbench.assign.section.action` 这个 key 在词条表里不存在（历史遗留），
    // 直接把它当参数会原样渲染成 "将workbench.assign.section.action."；标题本身
    // 就是动宾短语（指定框架截面 / 指定面截面），复用它做说明既连贯也不新增词条。
    description: lead(
      spec.kind === 'surface'
        ? '面'
        : spec.kind === 'solid'
          ? '体块'
          : spec.kind === 'cable'
            ? '索'
            : '框架',
      ids.length,
      dialogTitle,
    ),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      if (choices.length === 0) {
        root.append(
          kit.note(
            'assign-section-empty',
            t('workbench.assign.section.none', {
              kind:
                spec.kind === 'surface'
                  ? t('workbench.assign.kind.surface-section')
                  : spec.kind === 'cable'
                    ? t('workbench.assign.kind.cable-section')
                    : spec.kind === 'solid'
                      ? t('workbench.assign.kind.solid-section')
                      : t('workbench.assign.kind.frame-section'),
            }),
          ),
        )
      }
      const select = kit.select({
        options: choices,
        value: initial,
        className: 'assign-section-select',
        width: ASSIGN_SECTION_WIDTH,
      })
      root.append(
        kit.field({
          label: t('workbench.assign.section.value'),
          control: select,
          row: true,
          labelWidth: ASSIGN_LABEL_WIDTH,
          // 「为什么只列出这一类截面」是解释；空清单的提示仍是 note（可操作）。
          help: t('workbench.assign.section.hint'),
        }).element,
      )
      return {
        validate() {
          const id = definitionIdOf(select.value)
          if (id === undefined) {
            return { ok: false, message: t('workbench.assign.section.invalid') }
          }
          return { ok: true, value: id }
        },
        async submit(sectionId) {
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          const result = await submitMemberBatch(view, ids, { sectionId })
          if (result.ok !== true) return result
          api.notify?.(
            t('workbench.assign.section.done', { count: ids.length, id: sectionId }),
            'info',
          )
          options.onChanged?.()
          return { ok: true, payload: result.payload }
        },
      }
    },
  })
}

/** 「框架 → 截面…」。 */
export function openFrameSectionAssignDialog(api, options = {}) {
  return openSectionAssignDialog(api, options, {
    kind: 'frame',
    dialogId: ASSIGN_DIALOG_IDS.frameSection,
  })
}

/** 「面 → 面截面…」。 */
export function openSurfaceSectionAssignDialog(api, options = {}) {
  return openSectionAssignDialog(api, options, {
    kind: 'surface',
    dialogId: ASSIGN_DIALOG_IDS.surfaceSection,
  })
}

/** 「体块 → 体块截面…」（v8 SolidSection 只有 materialId；写入 member.sectionId）。 */
export function openSolidSectionAssignDialog(api, options = {}) {
  return openSectionAssignDialog(api, options, {
    kind: 'solid',
    dialogId: ASSIGN_DIALOG_IDS.solidSection,
  })
}

/** 「索 → 索截面…」（P4-A：CableSection = 材料 + 面积，无 I / J）。 */
export function openCableSectionAssignDialog(api, options = {}) {
  return openSectionAssignDialog(api, options, {
    kind: 'cable',
    dialogId: ASSIGN_DIALOG_IDS.cableSection,
  })
}

/**
 * 「索 → 预应变…」：批量写 `member.prestrain`（无量纲 ε0，负 = 预张）。
 *
 * 空输入 = 清除该字段（回到 0 / 无预应力）；`ε0 ≤ −1` 在服务端与校验器都会被拒绝。
 */
export async function openCablePrestrainAssignDialog(api, options = {}) {
  const view = options.view
  const members = Array.isArray(options.members) ? options.members : []
  if (members.length === 0) {
    api?.notify?.(t('workbench.assign.empty-selection'), 'info')
    return undefined
  }
  const ids = members.map((member) => finiteId(member.id)).filter((id) => id !== undefined)
  const current = members.length === 1 ? members[0]?.prestrain : undefined
  return openAssignDialog(api, {
    lockContext: options.store ?? options.view,
    id: ASSIGN_DIALOG_IDS.cablePrestrain,
    title: t('workbench.assign.cablePrestrain.title'),
    description: lead('索', ids.length, t('workbench.assign.cablePrestrain.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      const input = kit.number({
        value: typeof current === 'number' ? String(current) : '',
        className: 'assign-cable-prestrain',
        width: ASSIGN_SHORT_WIDTH,
      })
      root.append(
        kit.field({
          label: t('workbench.assign.cablePrestrain.value'),
          control: input,
          row: true,
          labelWidth: ASSIGN_LABEL_WIDTH,
          help: t('workbench.assign.cablePrestrain.hint'),
        }).element,
      )
      return {
        validate() {
          const raw = String(input.value ?? '').trim()
          if (raw === '') return { ok: true, value: undefined }
          const value = Number(raw)
          if (!Number.isFinite(value)) {
            return { ok: false, message: t('workbench.assign.cablePrestrain.invalid') }
          }
          if (!(value > -1)) {
            return { ok: false, message: t('workbench.assign.cablePrestrain.range') }
          }
          return { ok: true, value }
        },
        async submit(prestrain) {
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          const result = await submitMemberBatch(view, ids, {
            prestrain: prestrain === undefined ? null : prestrain,
          })
          if (result.ok !== true) return result
          api.notify?.(
            t('workbench.assign.cablePrestrain.done', {
              count: ids.length,
              value: prestrain === undefined ? '0' : String(prestrain),
            }),
            'info',
          )
          options.onChanged?.()
          return { ok: true, payload: result.payload }
        },
      }
    },
  })
}

/* ─────────────────────────── 面行为 / 厚度 ─────────────────────────── */

/** 面行为：shell / plate / membrane / 只导荷（none）；三角面拒绝张拉膜。 */
export async function openSurfaceBehaviorAssignDialog(api, options = {}) {
  const view = options.view
  const members = Array.isArray(options.members) ? options.members : []
  if (members.length === 0) {
    api?.notify?.(t('workbench.assign.empty-selection'), 'info')
    return undefined
  }
  const ids = members.map((member) => finiteId(member.id)).filter((id) => id !== undefined)
  // v7：面的角点个数 = `member.joints` 长度。
  const triangle = members.some((member) => Array.isArray(member?.joints) && member.joints.length === 3)
  const optionsList = triangle
    ? SURFACE_BEHAVIOR_OPTIONS.filter((behavior) => behavior !== 'tension-membrane')
    : SURFACE_BEHAVIOR_OPTIONS
  const common = new Set(
    members.map((member) => {
      const behavior = member?.surface?.behavior
      return typeof behavior === 'string' && SURFACE_BEHAVIOR_OPTIONS.includes(behavior)
        ? behavior
        : 'shell'
    }),
  )
  const initial = common.size === 1 ? [...common][0] : 'shell'
  return openAssignDialog(api, {
    lockContext: options.store ?? options.view,
    id: ASSIGN_DIALOG_IDS.surfaceBehavior,
    title: t('workbench.assign.surfaceBehavior.title'),
    description: lead('面', ids.length, t('workbench.assign.surfaceBehavior.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      const select = kit.select({
        options: optionsList.map((behavior) => ({
          value: behavior,
          label: t(SURFACE_BEHAVIOR_LABELS[behavior]),
        })),
        value: initial,
        className: 'assign-surface-behavior',
        width: ASSIGN_SELECT_WIDTH,
      })
      root.append(
        kit.field({
          label: t('workbench.assign.surfaceBehavior.value'),
          control: select,
          row: true,
          labelWidth: ASSIGN_LABEL_WIDTH,
          // 三种行为派生什么单元、支持哪些分析，是选择依据（长文）；
          // 收进「?」后单选行不会被一段说明撑高。
          help: t('workbench.properties.surfaceBehavior.hint'),
        }).element,
      )
      if (triangle) {
        root.append(
          kit.note(
            'assign-surface-behavior-triangle',
            t('workbench.properties.surfaceBehavior.triangle'),
          ),
        )
      }
      return {
        validate() {
          const behavior = select.value
          if (!SURFACE_BEHAVIOR_OPTIONS.includes(behavior)) {
            return { ok: false, message: t('workbench.properties.surfaceBehavior.invalid') }
          }
          return { ok: true, value: behavior }
        },
        async submit(behavior) {
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          const result =
            ids.length === 1
              ? await submitMemberSurfaceBehavior(view, ids[0], behavior)
              : await submitMemberBatch(view, ids, { surface: { behavior } })
          if (result.ok !== true) return result
          // 服务端写入后可能带回文档校验 error（例如面荷载与只导荷冲突）：
          // ok:true 也要按失败显示，不能让用户以为已经生效。
          const issues = Array.isArray(result.payload?.issues) ? result.payload.issues : []
          const blocking = issues.find(
            (candidate) =>
              typeof candidate?.code === 'string' &&
              candidate.code.startsWith('member-surface') &&
              candidate?.severity === 'error',
          )
          if (blocking !== undefined) {
            return { ok: false, message: String(blocking.message ?? '') }
          }
          api.notify?.(
            t('workbench.assign.surfaceBehavior.done', {
              count: ids.length,
              behavior: t(SURFACE_BEHAVIOR_LABELS[behavior]),
            }),
            'info',
          )
          options.onChanged?.()
          return { ok: true, payload: result.payload }
        },
      }
    },
  })
}

/**
 * 面厚度：按**截面定义**改（同一截面下的面一起变），不是写构件字段。
 *
 * 只有引用"面截面"的面可改；引用框架截面的面如实计入跳过数（不静默忽略）。
 * 多个不同截面定义共用一次 `historyGroup`，服务端合并成一步撤销。
 */
export async function openSurfaceThicknessAssignDialog(api, options = {}) {
  const view = options.view
  const members = Array.isArray(options.members) ? options.members : []
  if (members.length === 0) {
    api?.notify?.(t('workbench.assign.empty-selection'), 'info')
    return undefined
  }
  const document = options.document ?? view?.document
  const surfaces = members.filter((member) => member?.kind === 'surface')
  const edits = []
  for (const member of surfaces) {
    const section = findSectionById(document, member?.sectionId)
    const edit = buildSurfaceThicknessEdit(view, member, section)
    if (edit?.editable === true && edit.sectionId !== undefined) {
      if (!edits.some((candidate) => candidate.sectionId === edit.sectionId)) edits.push(edit)
    }
  }
  const skipped = surfaces.length - edits.length
  const first = edits[0]
  return openAssignDialog(api, {
    lockContext: options.store ?? options.view,
    id: ASSIGN_DIALOG_IDS.surfaceThickness,
    title: t('workbench.assign.thickness.title'),
    description: lead('面', surfaces.length, t('workbench.assign.thickness.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      const input = kit.number({
        value:
          first?.value === undefined
            ? ''
            : String(Number((first.value * 1000).toPrecision(6))),
        className: 'assign-thickness-input',
        width: ASSIGN_NUMBER_WIDTH,
      })
      root.append(
        kit.field({
          label: t('workbench.assign.thickness.value'),
          control: input,
          unit: 'mm',
          row: true,
          labelWidth: ASSIGN_LABEL_WIDTH,
          // 「厚度属于截面定义、改一个截面会带动同截面的面」是解释；覆盖范围
          // 仍是下面的 targets note（它会随选择变化，不能塞进静态 tooltip）。
          help: t('workbench.properties.thickness.hint'),
        }).element,
      )
      root.append(
        kit.note(
          'assign-thickness-targets',
          t('workbench.assign.thickness.targets', {
            sections: edits.length,
            surfaces: surfaces.length - skipped,
            skipped,
          }),
        ),
      )
      if (edits.length === 0) {
        root.append(kit.note('assign-thickness-empty', t('workbench.assign.thickness.none')))
      }
      return {
        validate() {
          if (edits.length === 0) {
            return { ok: false, message: t('workbench.assign.thickness.none') }
          }
          const mm = Number(input.value)
          if (!Number.isFinite(mm) || mm <= 0) {
            return { ok: false, message: t('workbench.properties.thickness.invalid') }
          }
          return { ok: true, value: mm / 1000 }
        },
        async submit(metres) {
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          const group = edits.length > 1 ? newHistoryGroup() : undefined
          for (const edit of edits) {
            const result = await submitSectionThickness(view, edit, metres, {
              ...(group === undefined ? {} : { historyGroup: group }),
              historyLabel: t('workbench.assign.thickness.history', { count: edits.length }),
            })
            if (result.ok !== true) return result
          }
          api.notify?.(
            t('workbench.assign.thickness.done', {
              sections: edits.length,
              value: String(Number((metres * 1000).toPrecision(6))),
            }),
            'info',
          )
          options.onChanged?.()
          return { ok: true, payload: {} }
        },
      }
    },
  })
}

function findSectionById(document, id) {
  return findSectionByIdV8(document, id)
}

/* ─────────────────────────── 节点坐标（P166） ─────────────────────────── */

/** 属性 / 对话框里的坐标文本：去掉浮点尾零，不写科学计数法之外的加工。 */
function coordinateText(value) {
  return typeof value === 'number' && Number.isFinite(value)
    ? String(Number(value.toPrecision(12)))
    : ''
}

/**
 * 修改**一个节点**的绝对坐标（米）。
 *
 * 「节点」是文档里的 joint（v7 一等实体）：写回时按 **joint id** 发
 * `PATCH /api/struct/joints/:id { coords }`，移动的是这一个身份，引用它的
 * 构件端点 / 支座 / 荷载 / 编组 / 刚性连接自动跟随；一步撤销。
 *
 * 只允许单选：绝对坐标对多个节点同时应用没有确定语义（每个节点原坐标不同，
 * 同一个新 X 会把它们叠到一起）。命令层已禁用多选，这里再拒绝一次。
 *
 * @returns {Promise<object | undefined>}
 */
export async function openNodeCoordinatesAssignDialog(api, options = {}) {
  const view = options.view
  const node = options.node
  const point = Array.isArray(node?.point) ? node.point.map((value) => Number(value)) : []
  const nodeId = finiteId(node?.id)
  if (nodeId === undefined || point.length !== 3 || point.some((value) => !Number.isFinite(value))) {
    api?.notify?.(t('workbench.assign.nodeCoordinates.missing'), 'info')
    return undefined
  }
  const origin = [point[0], point[1], point[2]]
  return openAssignDialog(api, {
    lockContext: options.store ?? options.view,
    id: ASSIGN_DIALOG_IDS.nodeCoordinates,
    title: t('workbench.assign.nodeCoordinates.title'),
    description: t('workbench.assign.nodeCoordinates.description', {
      id: String(nodeId),
      x: coordinateText(origin[0]),
      y: coordinateText(origin[1]),
      z: coordinateText(origin[2]),
    }),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      const axes = [
        ['x', 'workbench.assign.nodeCoordinates.axis.x'],
        ['y', 'workbench.assign.nodeCoordinates.axis.y'],
        ['z', 'workbench.assign.nodeCoordinates.axis.z'],
      ]
      const inputs = axes.map(([axis, labelKey], index) => {
        const input = kit.number({
          value: coordinateText(origin[index]),
          className: `assign-node-coordinate-${axis}`,
          width: ASSIGN_NUMBER_WIDTH,
        })
        root.append(
          kit.field({
            label: t(labelKey),
            control: input,
            unit: 'm',
            row: true,
            labelWidth: ASSIGN_LABEL_WIDTH,
            // 三个分量共享同一条说明（单位 / 连带移动 / 撤销语义）；每行都挂
            // 「?」是为了从任意一个分量看都能读到，而不是只在 X 行藏着。
            help: t('workbench.assign.nodeCoordinates.hint'),
          }).element,
        )
        return input
      })
      return {
        validate() {
          const next = inputs.map((input) => parseDisplayNumber(input.value))
          if (next.some((value) => value === undefined)) {
            return { ok: false, message: t('workbench.assign.nodeCoordinates.invalid') }
          }
          // 逐分量严格相等：没有改动时不发请求（零增量在服务端也不占撤销步）。
          const unchanged = next.every((value, index) => value === origin[index])
          return { ok: true, value: { point: next, unchanged } }
        },
        async submit({ point: next, unchanged }) {
          if (unchanged) {
            api.notify?.(t('workbench.assign.nodeCoordinates.unchanged'), 'info')
            return { ok: true, payload: {} }
          }
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          const delta = next.map((value, index) => value - origin[index])
          const result = await submitNodeMove(view, origin, delta, nodeId)
          if (result.ok !== true) return result
          api.notify?.(
            t('workbench.assign.nodeCoordinates.done', {
              id: String(nodeId),
              x: coordinateText(next[0]),
              y: coordinateText(next[1]),
              z: coordinateText(next[2]),
            }),
            'info',
          )
          options.onChanged?.()
          return { ok: true, payload: result.payload }
        },
      }
    },
  })
}

/* ─────────────────────────── 变截面（P166） ─────────────────────────── */

/** 变截面细分份数输入 → 整数；空 / 小数 / 越界 → `undefined`（不夹到边界）。 */
export function parseTaperSegmentsInput(text) {
  if (typeof text !== 'string') return undefined
  const trimmed = text.trim()
  if (!/^[0-9]+$/.test(trimmed)) return undefined
  const value = Number(trimmed)
  if (!Number.isInteger(value)) return undefined
  if (value < TAPER_MIN_SEGMENTS || value > TAPER_MAX_SEGMENTS) return undefined
  return value
}

/** 框架截面下拉（id + 名称；尺寸不在这里重复，属性面板已有）。 */
export function frameSectionOptionsOf(document) {
  const sections = Array.isArray(document?.frameSections) ? document.frameSections : []
  return sections.map((section) => ({
    value: String(section.id),
    label: `#${String(section.id)} ${String(section.name ?? '')}`.trim(),
  }))
}

/** 变截面某个端点（at=0 / at=1）的桩号；缺失时按首末桩号兜底。 */
function taperStationAt(taper, at) {
  const stations = Array.isArray(taper?.stations) ? taper.stations : []
  const exact = stations.find((station) => Number(station?.at) === at)
  if (exact !== undefined) return exact
  return at === 0 ? stations[0] : stations[stations.length - 1]
}

function taperKindText(kind) {
  return kind === 'stepped'
    ? t('workbench.assign.taper.kind.stepped')
    : t('workbench.assign.taper.kind.linear')
}

/**
 * 指定变截面（v1 只支持两端桩号：i 端 at=0、j 端 at=1）。
 *
 * 一次确认把**同一个** taper 补丁写到所有选中框架：服务端
 * `membersBatchUpdateRequest` 用 `store.transaction` 合成一条命令，任一根校验
 * 失败整批拒绝、零写入。清除变截面写 `{ taper:null, taperSegments:null }`，
 * **不删除** `sectionId`——回到常截面时那个引用重新生效，删掉等于擅自改用户
 * 的默认截面。
 *
 * 本期边界：对话框只给两端；文档层仍支持 ≥2 个任意桩号（s2k 导入）。多桩号
 * 构件打开对话框时取 at=0 / at=1 两端作为初值，确认后会被改写成两端桩号。
 *
 * @returns {Promise<object | undefined>}
 */
export async function openFrameTaperAssignDialog(api, options = {}) {
  const view = options.view
  const members = Array.isArray(options.members) ? options.members : []
  if (members.length === 0) {
    api?.notify?.(t('workbench.assign.empty-selection'), 'info')
    return undefined
  }
  const ids = members.map((member) => finiteId(member.id)).filter((id) => id !== undefined)
  const document = options.document ?? view?.document
  const choices = frameSectionOptionsOf(document)
  const first = members[0]
  const existing = first?.taper !== null && typeof first?.taper === 'object' ? first.taper : undefined
  const iStation = taperStationAt(existing, 0)
  const jStation = taperStationAt(existing, 1)
  const choiceValues = new Set(choices.map((choice) => choice.value))
  const pickSection = (station) => {
    const id = definitionIdOf(station?.sectionId)
    if (id !== undefined && choiceValues.has(id)) return id
    const fallback = definitionIdOf(first?.sectionId)
    if (fallback !== undefined && choiceValues.has(fallback)) return fallback
    return choices[0]?.value
  }
  const initialI = pickSection(iStation)
  const initialJ = pickSection(jStation)
  const initialKind = existing?.kind === 'stepped' ? 'stepped' : 'linear'
  const rawSegments = first?.taperSegments
  const initialSegments =
    typeof rawSegments === 'number' &&
    Number.isInteger(rawSegments) &&
    rawSegments >= TAPER_MIN_SEGMENTS &&
    rawSegments <= TAPER_MAX_SEGMENTS
      ? rawSegments
      : TAPER_DEFAULT_SEGMENTS
  const currentText =
    existing === undefined
      ? t('workbench.assign.taper.current-none', {
          id: String(definitionIdOf(first?.sectionId) ?? '—'),
        })
      : t('workbench.assign.taper.current-taper', {
          i: String(definitionIdOf(iStation?.sectionId) ?? '—'),
          j: String(definitionIdOf(jStation?.sectionId) ?? '—'),
          kind: taperKindText(existing.kind),
          segments: String(initialSegments),
        })
  return openAssignDialog(api, {
    lockContext: options.store ?? options.view,
    id: ASSIGN_DIALOG_IDS.taper,
    title: t('workbench.assign.taper.title'),
    description: lead('框架', ids.length, t('workbench.assign.taper.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      if (choices.length === 0) {
        root.append(kit.note('assign-taper-empty', t('workbench.assign.taper.none')))
      }
      const iSelect = kit.select({
        options: choices,
        value: initialI,
        className: 'assign-taper-i',
        width: ASSIGN_SECTION_WIDTH,
      })
      iSelect.element.dataset.role = 'assign-taper-i'
      const jSelect = kit.select({
        options: choices,
        value: initialJ,
        className: 'assign-taper-j',
        width: ASSIGN_SECTION_WIDTH,
      })
      jSelect.element.dataset.role = 'assign-taper-j'
      const kindSelect = kit.select({
        options: [
          { value: 'linear', label: t('workbench.assign.taper.kind.linear') },
          { value: 'stepped', label: t('workbench.assign.taper.kind.stepped') },
        ],
        value: initialKind,
        className: 'assign-taper-kind',
        width: ASSIGN_SELECT_WIDTH,
      })
      const segmentsInput = kit.number({
        value: String(initialSegments),
        className: 'assign-taper-segments',
        width: ASSIGN_SHORT_WIDTH,
      })
      const taperHelp = plainHint(t('workbench.assign.taper.hint'))
      root.append(
        kit.field({
          label: t('workbench.assign.taper.i-section'),
          control: iSelect,
          row: true,
          labelWidth: ASSIGN_LABEL_WIDTH_WIDE,
          help: taperHelp,
        }).element,
        kit.field({
          label: t('workbench.assign.taper.j-section'),
          control: jSelect,
          row: true,
          labelWidth: ASSIGN_LABEL_WIDTH_WIDE,
          help: taperHelp,
        }).element,
        kit.field({
          label: t('workbench.assign.taper.kind'),
          control: kindSelect,
          row: true,
          labelWidth: ASSIGN_LABEL_WIDTH_WIDE,
        }).element,
        kit.field({
          label: t('workbench.assign.taper.segments'),
          control: segmentsInput,
          unit: t('workbench.assign.taper.segments-unit-label'),
          row: true,
          labelWidth: ASSIGN_LABEL_WIDTH_WIDE,
          help: t('workbench.assign.taper.segments-hint', {
            min: TAPER_MIN_SEGMENTS,
            max: TAPER_MAX_SEGMENTS,
            default: TAPER_DEFAULT_SEGMENTS,
          }),
        }).element,
        // 当前值只读回显：它随选择变化，不能塞进静态 tooltip。
        kit.note('assign-taper-current', currentText),
      )
      const clearCheckbox = kit.checkbox({
        label: t('workbench.assign.taper.clear'),
        className: 'assign-taper-clear',
      })
      root.append(clearCheckbox.element)
      const setControlsEnabled = (enabled) => {
        for (const control of [iSelect, jSelect, kindSelect, segmentsInput]) {
          control.setDisabled(!enabled)
        }
      }
      clearCheckbox.native.addEventListener('change', () => {
        setControlsEnabled(clearCheckbox.checked !== true)
      })
      return {
        validate() {
          if (clearCheckbox.checked === true) return { ok: true, value: { clear: true } }
          if (choices.length === 0) {
            return { ok: false, message: t('workbench.assign.taper.none') }
          }
          const i = definitionIdOf(iSelect.value)
          const j = definitionIdOf(jSelect.value)
          if (
            i === undefined ||
            j === undefined ||
            !choices.some((choice) => choice.value === i) ||
            !choices.some((choice) => choice.value === j)
          ) {
            return { ok: false, message: t('workbench.assign.taper.invalid-section') }
          }
          const kind = kindSelect.value === 'stepped' ? 'stepped' : 'linear'
          const segments = parseTaperSegmentsInput(segmentsInput.value)
          if (segments === undefined) {
            return {
              ok: false,
              message: t('workbench.assign.taper.invalid-segments', {
                min: TAPER_MIN_SEGMENTS,
                max: TAPER_MAX_SEGMENTS,
              }),
            }
          }
          return { ok: true, value: { clear: false, i, j, kind, segments } }
        },
        async submit(value) {
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          const patch =
            value.clear === true
              ? { taper: null, taperSegments: null }
              : {
                  taper: {
                    kind: value.kind,
                    stations: [
                      { at: 0, sectionId: value.i },
                      { at: 1, sectionId: value.j },
                    ],
                  },
                  taperSegments: value.segments,
                }
          const result = await submitMemberBatch(view, ids, patch)
          if (result.ok !== true) return result
          // 写入成功但文档校验带回 error（例如与既有 segments 冲突）时按失败显示：
          // 用户必须知道"看起来写进去了，但这份文档算不了"。
          const issues = Array.isArray(result.payload?.issues) ? result.payload.issues : []
          const blocking = issues.filter((candidate) => candidate?.severity === 'error')
          if (blocking.length > 0) {
            return {
              ok: false,
              message: blocking
                .map((candidate) => String(candidate?.message ?? ''))
                .filter((line) => line !== '')
                .join('\n'),
            }
          }
          api.notify?.(
            value.clear === true
              ? t('workbench.assign.taper.cleared', { count: ids.length })
              : t('workbench.assign.taper.done', {
                  count: ids.length,
                  i: String(value.i),
                  j: String(value.j),
                  kind: taperKindText(value.kind),
                  segments: String(value.segments),
                }),
            'info',
          )
          options.onChanged?.()
          return { ok: true, payload: result.payload }
        },
      }
    },
  })
}

/* ─────────────────────── 结点：局部坐标系 / 支座 ─────────────────────── */

/**
 * 结点局部坐标系：方向 XYZ（全局分量）或 α（绕全局 Z，度）；清除 = 跟随全局。
 *
 * 局部系属**结点**（ADR-0057），不是支座：没有支座的结点也能定义它，并且它
 * 同时决定该结点的支座分量 / 节点荷载分量 / 强制位移分量按哪个系解释。
 * 编辑器沿用原支座局部轴编辑器（三行方向余弦 + α 快捷输入），保存为 `{csys}`。
 */
export async function openJointCsysAssignDialog(api, options = {}) {
  const view = options.view
  const joints = Array.isArray(options.joints) ? options.joints : []
  if (joints.length === 0) {
    api?.notify?.(t('workbench.assign.joint.none'), 'info')
    return undefined
  }
  const ids = joints.map((joint) => finiteId(joint.id)).filter((id) => id !== undefined)
  const first = buildJointCsys(joints[0])
  const direction = [null, null, null]
  let alpha = null
  let clearCheckbox = null
  const preview = [null, null, null]
  let draft = isValidLocalAxes(first.axes) ? first.axes : GLOBAL_AXES
  let draftValid = true

  const syncAlpha = () => {
    if (alpha !== null) alpha.value = localAxesAlphaText(draft)
  }
  const syncDirection = () => {
    const texts = localAxesDirectionTexts(draft)
    for (const [index, element] of direction.entries()) {
      if (element !== null) element.value = texts[index]
    }
  }
  const updatePreview = () => {
    const rows = formatLocalAxesRows(draft)
    for (const [index, element] of preview.entries()) {
      if (element !== null) element.textContent = rows === undefined ? '—' : rows[index]
    }
  }
  const onDirection = () => {
    const values = direction.map((element) => parseDisplayNumber(element?.value ?? ''))
    if (values.some((value) => value === undefined)) {
      draftValid = false
      return
    }
    const axes = localAxesFromDirection(values)
    if (axes === undefined) {
      draftValid = false
      return
    }
    draft = axes
    draftValid = true
    syncAlpha()
    updatePreview()
  }
  const onAlpha = () => {
    const value = parseDisplayNumber(alpha?.value ?? '')
    if (value === undefined) {
      draftValid = false
      return
    }
    const axes = localAxesFromAlpha(value)
    if (axes === undefined) {
      draftValid = false
      return
    }
    draft = axes
    draftValid = true
    syncDirection()
    updatePreview()
  }

  return openAssignDialog(api, {
    lockContext: options.store ?? options.view,
    id: ASSIGN_DIALOG_IDS.jointCsys,
    title: t('workbench.assign.jointCsys.title'),
    description: lead('节点', ids.length, t('workbench.assign.jointCsys.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      // 三个方向余弦挤在同一行：Toolbar 原语负责横向排列，输入框按 4 位小数
      // 取 80px；不再用自定义 label 列 + 裸 input 拼行（那样标签与控件不成列）。
      const directionInputs = []
      for (const [index, axis] of ['x', 'y', 'z'].entries()) {
        const input = kit.number({
          value: first.directionTexts[index],
          className: `assign-axes-direction-${axis}`,
          width: ASSIGN_NUMBER_WIDTH,
        })
        direction[index] = input.native
        directionInputs.push(input.element)
      }
      const directionGroup = kit.toolbar({
        className: 'assign-axes-direction',
        children: directionInputs,
      })
      root.append(
        kit.field({
          label: t('workbench.properties.axes.direction-label'),
          control: { element: directionGroup.element },
          row: true,
          labelWidth: ASSIGN_LABEL_WIDTH_LONG,
          // 方向约定 + v1 只支持线性静力，都是"为什么这样填"的解释；
          // 真实错误仍由 validate() 走 footer 就地显示。
          help: `${plainHint(t('workbench.properties.axes.direction-hint'))} ${plainHint(t('workbench.properties.axes.linear-only'))}`,
        }).element,
      )
      const alphaInput = kit.number({
        value: first.alphaText,
        className: 'assign-axes-alpha',
        width: ASSIGN_SHORT_WIDTH,
      })
      alpha = alphaInput.native
      root.append(
        kit.field({
          label: 'α',
          control: alphaInput,
          unit: '°',
          row: true,
          labelWidth: ASSIGN_LABEL_WIDTH_LONG,
          help: plainHint(t('workbench.properties.axes.alpha-hint')),
        }).element,
      )
      const previewBlock = kit.element('div', 'assign-axes-preview')
      previewBlock.append(
        kit.element('p', 'assign-axes-preview-title', t('workbench.properties.axes.generated-hint')),
      )
      for (const [index, axis] of ['x', 'y', 'z'].entries()) {
        const line = kit.element('p', 'assign-axes-preview-line')
        line.dataset.role = `assign-axes-preview-${axis}`
        preview[index] = line
        previewBlock.append(line)
      }
      root.append(previewBlock)
      clearCheckbox = kit.checkbox({
        label: t('workbench.assign.jointCsys.clear'),
        className: 'assign-axes-clear',
      })
      root.append(clearCheckbox.element)

      direction[0]?.addEventListener('input', onDirection)
      direction[1]?.addEventListener('input', onDirection)
      direction[2]?.addEventListener('input', onDirection)
      alpha?.addEventListener('input', onAlpha)
      updatePreview()

      return {
        validate() {
          if (clearCheckbox?.checked === true) return { ok: true, value: { csys: null } }
          if (!draftValid) {
            return { ok: false, message: t('workbench.properties.axes.invalid-draft') }
          }
          return { ok: true, value: { csys: draft } }
        },
        async submit(value) {
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          if (ids.length > 1) {
            const updates = ids.map((id) => ({ id, patch: { csys: value.csys } }))
            const result = await submitJointBatchUpdates(view, updates)
            if (result.ok !== true) return result
          } else if (ids.length === 1) {
            const result = await submitJointCsys(view, ids[0], value.csys, {
              historyLabel: t('workbench.assign.jointCsys.history', { count: ids.length }),
            })
            if (result.ok !== true) return result
          }
          api.notify?.(t('workbench.assign.jointCsys.done', { count: ids.length }), 'info')
          options.onChanged?.()
          return { ok: true, payload: {} }
        },
      }
    },
  })
}

/**
 * 结点支座：固定 / 铰接 / 滚动 / 自定义（6 自由度勾选）；清除 = 自由结点。
 *
 * 目标身份是 **joint id**（ADR-0057）：写 `{support}`，替换/清除该结点的支座
 * 属性；不再有支座实体 id。
 *
 * ## 本对话框**不编辑弹簧**
 *
 * 用户裁决（2026-12-05）：弹簧刚度拆成独立「节点弹簧」命令。这里只改预设 /
 * 固定掩码；已有弹簧只做只读回显（并指向「节点弹簧」）。但写请求是整体替换
 * `{support}`，所以提交前要用 {@link supportWithConstraint} 把弹簧 / 沉降原样
 * 合并回去，否则"只改个预设"会把弹簧一并删掉。
 *
 * 同一自由度"固定 + 弹簧"的冲突仍在这里拒绝（复用 {@link supportConstraintPatch}
 * 的唯一判据），提示指向「节点弹簧」——不能在这里固定它，也不能在那里加弹簧。
 */
export async function openJointSupportAssignDialog(api, options = {}) {
  const view = options.view
  const joints = Array.isArray(options.joints) ? options.joints : []
  if (joints.length === 0) {
    api?.notify?.(t('workbench.assign.joint.none'), 'info')
    return undefined
  }
  const ids = joints.map((joint) => finiteId(joint.id)).filter((id) => id !== undefined)
  const edits = joints.map((joint) => buildSupportDofsEdit(joint.support))
  const first = edits[0]
  // 多选时各结点的弹簧自由度可能不同：只读回显取并集，冲突校验逐结点做。
  const springDofsOfAll = [...new Set(edits.flatMap((edit) => edit.springDofs))]
  const presets = [
    { value: 'fixed', mask: SUPPORT_PRESET_MASKS.fixed, labelKey: 'workbench.assign.support.preset.fixed' },
    { value: 'pinned', mask: SUPPORT_PRESET_MASKS.pinned, labelKey: 'workbench.assign.support.preset.pinned' },
    { value: 'roller', mask: SUPPORT_PRESET_MASKS.roller, labelKey: 'workbench.assign.support.preset.roller' },
    { value: 'custom', mask: undefined, labelKey: 'workbench.assign.support.preset.custom' },
  ]
  const boxes = new Map()

  const maskOfState = () => {
    let mask = 0
    for (const [index, name] of SUPPORT_DOF_NAMES.entries()) {
      if (boxes.get(name)?.checked === true) mask |= 1 << index
    }
    return mask
  }
  const setMask = (mask) => {
    for (const [index, name] of SUPPORT_DOF_NAMES.entries()) {
      boxes.get(name)?.setChecked(((mask >> index) & 1) === 1)
    }
  }
  let clearCheckbox = null

  return openAssignDialog(api, {
    lockContext: options.store ?? options.view,
    id: ASSIGN_DIALOG_IDS.jointSupport,
    title: t('workbench.assign.jointSupport.title'),
    description: lead('节点', ids.length, t('workbench.assign.jointSupport.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      const preset = kit.select({
        options: presets.map((entry) => ({ value: entry.value, label: t(entry.labelKey) })),
        value: 'custom',
        className: 'assign-support-preset',
        width: ASSIGN_PRESET_WIDTH,
      })
      root.append(
        kit.field({
          // `workbench.assign.supportConstraints.preset` 这个 key 不存在（历史拼写），
          // 用词条表里已有的节点支座预设名，避免界面显示原始 key。
          label: t('workbench.assign.jointSupport.preset'),
          control: preset,
          row: true,
          labelWidth: ASSIGN_LABEL_WIDTH_LONG,
        }).element,
      )
      const dofBoxes = []
      for (const [index, name] of SUPPORT_DOF_NAMES.entries()) {
        const box = kit.checkbox({
          label: name,
          checked: ((first.mask >> index) & 1) === 1,
          className: `assign-support-dof-${name}`,
        })
        boxes.set(name, box)
        dofBoxes.push(box.element)
      }
      const dofRow = kit.toolbar({ className: 'assign-support-dofs', children: dofBoxes })
      root.append(
        kit.field({
          label: t('workbench.properties.support.dofs'),
          control: { element: dofRow.element },
          row: true,
          labelWidth: ASSIGN_LABEL_WIDTH_LONG,
          // 「手动组合会切到自定义 / 固定 + 弹簧冲突」是规则说明；弹簧清单与
          // "去哪里编辑弹簧"放在下面的只读 note。
          help: t('workbench.properties.support.dofs-hint'),
        }).element,
      )
      if (springDofsOfAll.length > 0) {
        root.append(
          kit.note(
            'assign-support-springs',
            t('workbench.assign.support.spring-note', { dofs: springDofsOfAll.join(' ') }),
          ),
        )
      }
      clearCheckbox = kit.checkbox({
        label: t('workbench.assign.jointSupport.clear'),
        className: 'assign-support-clear',
      })
      root.append(clearCheckbox.element)
      preset.native.addEventListener('change', () => {
        const chosen = presets.find((entry) => entry.value === preset.value)
        if (chosen?.mask !== undefined) setMask(chosen.mask)
      })
      if (first.presetDefault !== undefined) setMask(first.mask)
      return {
        validate() {
          if (clearCheckbox?.checked === true) return { ok: true, value: { support: null } }
          // 选了非 custom 预设就按预设写（即使勾选被手动改过）；此时真正落库的
          // 掩码是预设掩码，冲突校验必须用它，不能用复选框的当前状态。
          const chosen = presets.find((entry) => entry.value === preset.value)
          const writePreset =
            chosen !== undefined && chosen.value !== 'custom' && chosen.mask !== undefined
          const effectiveMask = writePreset ? chosen.mask : maskOfState()
          let patch
          for (const edit of edits) {
            const patchResult = supportConstraintPatch({
              mask: effectiveMask,
              preset: preset.value,
              presetDefault: undefined,
              springDofs: edit.springDofs,
            })
            if (patchResult.ok !== true) return { ok: false, message: patchResult.message }
            patch = patchResult.patch
          }
          if (writePreset) return { ok: true, value: { support: { preset: chosen.value } } }
          return { ok: true, value: { support: patch } }
        },
        async submit(value) {
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          if (ids.length > 1) {
            const updates = []
            for (const [index, id] of ids.entries()) {
              // 逐结点合并：每个结点自己的弹簧 / 沉降都要保留（多选时可能不同）。
              const support =
                value.support === null
                  ? null
                  : supportWithConstraint(joints[index]?.support, value.support)
              updates.push({ id, patch: { support } })
            }
            const result = await submitJointBatchUpdates(view, updates)
            if (result.ok !== true) return result
          } else if (ids.length === 1) {
            const support =
              value.support === null
                ? null
                : supportWithConstraint(joints[0]?.support, value.support)
            const result = await submitJointSupport(view, ids[0], support, {
              historyLabel: t('workbench.assign.jointSupport.history', { count: ids.length }),
            })
            if (result.ok !== true) return result
          }
          api.notify?.(t('workbench.assign.jointSupport.done', { count: ids.length }), 'info')
          options.onChanged?.()
          return { ok: true, payload: {} }
        },
      }
    },
  })
}

/**
 * 结点弹簧：6 个自由度的**刚度**（平动 N/m、转动 N·m/rad），与「支座」相邻的命令。
 *
 * ## 为什么从支座对话框里拆出来
 *
 * 弹簧与固定掩码是两种独立的约束方式（ADR-0057 的 `JointSupport.springs`），
 * 挤在同一个对话框里会让"我想只加一个 UZ 弹簧"变成"先选预设再勾选框再填刚度"。
 * 用户裁决：支座只改预设 / 掩码，弹簧单独一个命令、一个对话框。
 *
 * ## 写入语义（只碰 springs）
 *
 *  - 已有支座：只替换 `springs`，预设 / fixed / settlement 不动；
 *  - 无支座 + 有正刚度：创建 `{ preset:'custom', fixed:0, springs }`；
 *  - 全部清空：删除 `springs`；若变成"只靠弹簧约束的空自定义支座"则移除整个
 *    support（回到自由结点）；
 *  - 与「支座」同一冲突判据：同一自由度已固定 + 新弹簧 → 拒绝，提示指向
 *    「支座」对话框。
 */
export async function openJointSpringAssignDialog(api, options = {}) {
  const view = options.view
  const joints = Array.isArray(options.joints) ? options.joints : []
  if (joints.length === 0) {
    api?.notify?.(t('workbench.assign.joint.none'), 'info')
    return undefined
  }
  const ids = joints.map((joint) => finiteId(joint.id)).filter((id) => id !== undefined)
  const edits = joints.map((joint) => jointSpringValuesOf(joint.support))
  const first = edits[0]
  // 多选时回显第一行；值不一致就明确说"确认后统一"，不假装都一样。
  const mixed = edits.some((edit) => edit.values.join('|') !== first.values.join('|'))
  const fixedDofs = supportDofNamesOfMask(supportFixedMaskOf(joints[0]?.support))
  const inputs = []

  return openAssignDialog(api, {
    lockContext: options.store ?? options.view,
    id: ASSIGN_DIALOG_IDS.jointSpring,
    title: t('workbench.assign.jointSpring.title'),
    description: lead('节点', ids.length, t('workbench.assign.jointSpring.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      for (const [index, name] of SUPPORT_DOF_NAMES.entries()) {
        const input = kit.number({
          value: first.values[index],
          className: `assign-joint-spring-${name.toLowerCase()}`,
          width: ASSIGN_STIFFNESS_WIDTH,
        })
        inputs.push(input)
        root.append(
          kit.field({
            label: name,
            control: input,
            unit: index < 3 ? 'N/m' : 'N·m/rad',
            row: true,
            labelWidth: ASSIGN_LABEL_WIDTH,
            // 六个分量共用同一条解释（0 = 不设 / 全清空 = 移除空支座），挂在第一行；
            // 每行一个「?」会变成六条重复的悬浮说明。
            ...(index === 0 ? { help: t('workbench.assign.jointSpring.hint') } : {}),
          }).element,
        )
      }
      if (mixed) {
        root.append(kit.note('assign-joint-spring-mixed', t('workbench.assign.jointSpring.mixed')))
      }
      if (fixedDofs.length > 0) {
        root.append(
          kit.note(
            'assign-joint-spring-fixed',
            t('workbench.assign.jointSpring.fixed-note', { dofs: fixedDofs.join(' ') }),
          ),
        )
      }
      return {
        validate() {
          const values = parseJointSpringInputs(inputs.map((input) => input.value))
          if (values === undefined) {
            return { ok: false, message: t('workbench.assign.jointSpring.invalid') }
          }
          const springDofs = SUPPORT_DOF_NAMES.filter((_name, index) => (values[index] ?? 0) > 0)
          // 逐结点判冲突（多选时各结点的固定掩码可能不同）：同一条
          // `supportSpringConflictDofs` 判据，「支座」对话框也用它。
          for (const joint of joints) {
            const conflicts = supportSpringConflictDofs({
              mask: supportFixedMaskOf(joint.support),
              springDofs,
            })
            if (conflicts.length > 0) {
              return {
                ok: false,
                message: t('workbench.assign.jointSpring.conflict', {
                  dofs: conflicts.join(' '),
                }),
              }
            }
          }
          const springs = springDofs.length === 0 ? undefined : values
          return { ok: true, value: { springs } }
        },
        async submit(value) {
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          const plans = joints.map((joint) => jointSpringSupportOf(joint.support, value.springs))
          if (plans.every((plan) => plan.support === undefined)) {
            // 自由结点 + 全 0：本来就没有弹簧，不产生空写请求。
            api.notify?.(t('workbench.assign.jointSpring.noop'), 'info')
            return { ok: true, payload: {} }
          }
          const updates = []
          for (const [index, id] of ids.entries()) {
            const plan = plans[index]
            if (plan.support === undefined) continue
            updates.push({ id, patch: { support: plan.support } })
          }
          if (ids.length > 1) {
            const result = await submitJointBatchUpdates(view, updates)
            if (result.ok !== true) return result
          } else if (ids.length === 1) {
            const update = updates[0]
            if (update !== undefined) {
              const result = await submitJointSupport(view, update.id, update.patch.support, {
                historyLabel: t('workbench.assign.jointSpring.history', { count: ids.length }),
              })
              if (result.ok !== true) return result
            }
          }
          api.notify?.(t('workbench.assign.jointSpring.done', { count: ids.length }), 'info')
          options.onChanged?.()
          return { ok: true, payload: {} }
        },
      }
    },
  })
}

/**
 * 「节点附加质量」对话框：6 分量集中质量（kg / kg·m²），与支座 / 弹簧并列。
 *
 * 独立命令、独立对话框：它只读写 `Joint.mass`，不影响支座 / 弹簧 / 局部系。
 * 多选时回显第一行；值不一致就明确提示"确认后统一"。全 0 = 清除 mass。
 */
export async function openJointMassAssignDialog(api, options = {}) {
  const view = options.view
  const joints = Array.isArray(options.joints) ? options.joints : []
  if (joints.length === 0) {
    api?.notify?.(t('workbench.assign.joint.none'), 'info')
    return undefined
  }
  const ids = joints.map((joint) => finiteId(joint.id)).filter((id) => id !== undefined)
  const edits = joints.map((joint) => jointMassInputTextsOf(joint.mass))
  const first = edits[0]
  const mixed = edits.some((values) => values.join('|') !== first.join('|'))
  const inputs = []

  return openAssignDialog(api, {
    lockContext: options.store ?? options.view,
    id: ASSIGN_DIALOG_IDS.jointMass,
    title: t('workbench.assign.jointMass.title'),
    description: lead(
      t('workbench.assign.kind.node'),
      ids.length,
      t('workbench.assign.jointMass.action'),
    ),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      for (const [index, name] of JOINT_MASS_COMPONENT_NAMES.entries()) {
        const input = kit.number({
          value: first[index],
          className: `assign-joint-mass-${name.toLowerCase()}`,
          width: ASSIGN_STIFFNESS_WIDTH,
        })
        inputs.push(input)
        root.append(
          kit.field({
            label: name,
            control: input,
            unit: JOINT_MASS_COMPONENT_UNITS[index],
            row: true,
            labelWidth: ASSIGN_LABEL_WIDTH,
            ...(index === 0 ? { help: t('workbench.assign.jointMass.hint') } : {}),
          }).element,
        )
      }
      if (mixed) {
        root.append(kit.note('assign-joint-mass-mixed', t('workbench.assign.jointMass.mixed')))
      }
      return {
        validate() {
          const values = parseJointMassInputs(inputs.map((input) => input.value))
          if (values === undefined) {
            return { ok: false, message: t('workbench.assign.jointMass.invalid') }
          }
          return { ok: true, value: { mass: jointMassPatchOf(values) } }
        },
        async submit(value) {
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          const hasAnyExisting = joints.some((joint) => joint.mass !== undefined)
          if (value.mass === null && !hasAnyExisting) {
            api.notify?.(t('workbench.assign.jointMass.noop'), 'info')
            return { ok: true, payload: {} }
          }
          const updates = ids.map((id) => ({ id, patch: { mass: value.mass } }))
          if (ids.length > 1) {
            const result = await submitJointBatchUpdates(view, updates)
            if (result.ok !== true) return result
          } else if (ids.length === 1) {
            const result = await submitJointMass(view, ids[0], value.mass)
            if (result.ok !== true) return result
          }
          api.notify?.(t('workbench.assign.jointMass.done', { count: ids.length }), 'info')
          options.onChanged?.()
          return { ok: true, payload: {} }
        },
      }
    },
  })
}

/* ─────────────────────────── 连接刚度 ─────────────────────────── */

/** 连接刚度：6 个分量（UX/UY/UZ 平动 N/m，RX/RY/RZ 转动 N·m/rad）。 */
export async function openLinkStiffnessAssignDialog(api, options = {}) {
  const view = options.view
  const link = options.link
  if (link === null || typeof link !== 'object' || finiteId(link.id) === undefined) {
    api?.notify?.(t('workbench.assign.link-missing'), 'info')
    return undefined
  }
  const stiffness = Array.isArray(link.stiffness) ? link.stiffness : []
  const specs = [
    { key: 'k1', axis: 'UX', unit: 'N/m' },
    { key: 'k2', axis: 'UY', unit: 'N/m' },
    { key: 'k3', axis: 'UZ', unit: 'N/m' },
    { key: 'k4', axis: 'RX', unit: 'N·m/rad' },
    { key: 'k5', axis: 'RY', unit: 'N·m/rad' },
    { key: 'k6', axis: 'RZ', unit: 'N·m/rad' },
  ]
  const inputs = []
  return openAssignDialog(api, {
    lockContext: options.store ?? options.view,
    id: ASSIGN_DIALOG_IDS.linkStiffness,
    title: t('workbench.assign.link.title'),
    description: lead('连接', 1, t('workbench.assign.link.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      for (const [index, spec] of specs.entries()) {
        const value = stiffness[index]
        const input = kit.number({
          value: typeof value === 'number' && Number.isFinite(value) ? String(value) : '0',
          className: `assign-link-${spec.key}`,
          width: ASSIGN_STIFFNESS_WIDTH,
        })
        inputs.push(input)
        root.append(
          kit.field({
            label: `${spec.key} · ${spec.axis}`,
            control: input,
            unit: spec.unit,
            row: true,
            labelWidth: ASSIGN_LABEL_WIDTH,
            // 6 个分量共用同一条解释（全局坐标 / 0 = 不连接 / 不能全 0），
            // 挂在第一行；每行都放一遍「?」会变成 6 个相同的悬浮说明。
            ...(index === 0 ? { help: t('workbench.assign.link.hint') } : {}),
          }).element,
        )
      }
      return {
        validate() {
          const values = parseStiffnessInputs(inputs.map((input) => input.value))
          if (values === undefined) {
            return { ok: false, message: t('workbench.assign.link.invalid') }
          }
          return { ok: true, value: values }
        },
        async submit(values) {
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          const result = await submitLinkStiffness(view, link.id, values)
          if (result.ok !== true) return result
          api.notify?.(t('workbench.assign.link.done', { id: String(link.id) }), 'info')
          options.onChanged?.()
          return { ok: true, payload: result.payload }
        },
      }
    },
  })
}

/* ─────────────────────────── 体块：只读分析提示 ─────────────────────────── */

/**
 * 体块「单元/分析提示」：**只读**。单元类型由分析路径决定（hex8 / tet4 /
 * hex8-tl / hex8-j2），用户不能在这里指定——所以没有写入口，只有一个说明框。
 *
 * @returns {Promise<void>}
 */
export async function openSolidAnalysisHint(api, options = {}) {
  const members = Array.isArray(options.members) ? options.members : []
  const count = members.length
  // v7：体块顶点个数 = `member.joints` 长度。
  const vertices = members.map((member) => (Array.isArray(member?.joints) ? member.joints.length : 0))
  const hint =
    vertices.length === 0
      ? t('workbench.assign.solid.hint.none')
      : t('workbench.assign.solid.hint.body', {
          count,
          types: [...new Set(vertices.map((value) => (value === 4 ? 'tet4' : value === 8 ? 'hex8' : '?')))].join(' / '),
        })
  const message = `${hint}\n${t('workbench.assign.solid.hint.analysis')}`
  if (api?.ui !== null && typeof api.ui === 'object' && typeof api.ui.alert === 'function') {
    await api.ui.alert({
      title: t('workbench.assign.solid.title'),
      message: t('workbench.assign.solid.headline'),
      detail: message,
      confirmLabel: t('dialog.ok'),
      id: 'struct.assign.solid-hint',
    })
    return
  }
  api?.notify?.(message, 'info')
}

/** 构件在对话框里的种类名（框架 / 面 / 体块），命令文案也用它。 */
export function kindLabelOf(kind) {
  if (kind === 'frame') return t('workbench.assign.kind.frame')
  if (kind === 'surface') return t('workbench.assign.kind.surface')
  if (kind === 'solid') return t('workbench.assign.kind.solid')
  return t('workbench.assign.kind.member')
}

/** 两个轴基是否足够接近（对话框"没有改动"判定）。 */
export function axesUnchanged(current, next) {
  return localAxesClose(current, next)
}

/** 固定掩码预设（测试 / 命令摘要用）。 */
export const SUPPORT_PRESET_OPTIONS = Object.freeze([
  { value: 'fixed', mask: SUPPORT_PRESET_MASKS.fixed },
  { value: 'pinned', mask: SUPPORT_PRESET_MASKS.pinned },
  { value: 'roller', mask: SUPPORT_PRESET_MASKS.roller },
])
