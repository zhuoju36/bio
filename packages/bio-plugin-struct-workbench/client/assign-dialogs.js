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
 *  - **支座**（局部轴 / 约束）与**面厚度**没有批量端点：逐个支座 / 截面定义
 *    发既有请求，共用一个 `historyGroup`（服务端把它合并成一步撤销）；客户端
 *    先校验，服务端拒绝时原文显示、不关窗。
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

import { t } from './i18n.js'
import { SURFACE_BEHAVIOR_LABELS } from './labels.js'
import { createDialogKit } from './load-editor-dialog.js'
import { blockedNotice, canEditModel } from './model-lock.js'
import { localOffsetToGlobal, memberLocalFrame } from './offsets-local.js'
import {
  GLOBAL_AXES,
  MEMBER_SEGMENTS_MAX,
  MEMBER_SEGMENTS_MIN,
  RELEASE_DOFS,
  RELEASE_MECHANISM_DOFS,
  SURFACE_BEHAVIOR_OPTIONS,
  buildMemberOrientation,
  buildMemberReleasesEdit,
  buildSupportAxes,
  buildSupportDofsEdit,
  buildSurfaceThicknessEdit,
  formatSupportAxesRows,
  isFrameMemberKind,
  isValidSupportAxes,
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
  submitSupportAxes,
  submitSupportPatch,
  supportAxesAlphaText,
  supportAxesDirectionTexts,
  supportAxesFromAlpha,
  supportAxesFromDirection,
  supportAxesClose,
} from './properties.js'
import { SUPPORT_DOF_NAMES, SUPPORT_PRESET_MASKS } from './support-display.js'

/** 对话框稳定 id：平台按 id 保证单实例 + 记忆位置。 */
export const ASSIGN_DIALOG_IDS = Object.freeze({
  releases: 'struct.assign.member-releases',
  orientation: 'struct.assign.member-orientation',
  segments: 'struct.assign.member-segments',
  frameSection: 'struct.assign.frame-section',
  surfaceSection: 'struct.assign.surface-section',
  material: 'struct.assign.material',
  surfaceBehavior: 'struct.assign.surface-behavior',
  surfaceThickness: 'struct.assign.surface-thickness',
  supportAxes: 'struct.assign.support-axes',
  supportConstraints: 'struct.assign.support-constraints',
  linkStiffness: 'struct.assign.link-stiffness',
})

/** 批量构件编辑端点（一次事务 = 一步撤销；见 `membersBatchPatchRequest`）。 */
export const MEMBER_BATCH_ENDPOINT = '/api/struct/members/batch-update'

/** 连接编辑端点（与视口点画同一个；patch 只认 name / positions / stiffness）。 */
export const LINK_ENDPOINT = '/api/struct/links'

/** 端部释放快选：两端铰接 = i/j 都释放 ry + rz（标准铰，不构成机构）。 */
const TWO_END_HINGE = Object.freeze({ i: ['ry', 'rz'], j: ['ry', 'rz'] })

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function finiteId(value) {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : undefined
}

/** 界面输入 → 有限数；空 / 非数字返回 undefined（不把空值当 0）。 */
function parseDisplayNumber(text) {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  if (trimmed === '') return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : undefined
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
async function postJson(view, url, body) {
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
      method: 'POST',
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
 * 只有两端都释放同名平动 / 扭转（ux/uy/uz/rx）才是机构；ry/rz 是标准铰。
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
export function orientationUpdates(members, draft) {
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
      return { ok: false, message: t('workbench.properties.orientation.invalid-offset', { end, axis: 'x' }) }
    }
    if (components.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
      return { ok: false, message: t('workbench.properties.orientation.invalid-offset', { end, axis: 'x' }) }
    }
  }
  const zero = (components) => components.every((value) => Math.abs(value) <= 1e-12)
  const updates = []
  for (const member of list) {
    const id = finiteId(member?.id)
    if (id === undefined) continue
    const frame = memberLocalFrame({ ...member, beta })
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
 * 约束对话框的预设 → 请求 patch。
 *
 * 勾回某预设的默认掩码时**保留预设**（不无意义地切成 custom）；否则显式
 * `custom`。空组合（无固定位、无弹簧）在客户端先拒。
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

/** 已选节点解析到支座：结点 id → 派生结点 → supportIds → 文档支座。 */
export function supportsOfNodes(document, nodeIds, nodes) {
  const wanted = new Set((Array.isArray(nodeIds) ? nodeIds : []).map(finiteId).filter(Boolean))
  const supportIds = new Set()
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!wanted.has(finiteId(node?.id))) continue
    for (const supportId of Array.isArray(node.supportIds) ? node.supportIds : []) {
      const id = finiteId(supportId)
      if (id !== undefined) supportIds.add(id)
    }
  }
  const supports = Array.isArray(document?.supports) ? document.supports : []
  return supports.filter((support) => supportIds.has(finiteId(support?.id)))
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
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
    api?.notify?.(t('workbench.assign.dialog-unavailable'), 'error')
    return undefined
  }
  let settled = false
  let resolveDone
  const done = new Promise((resolve) => {
    resolveDone = resolve
  })
  let handle
  try {
    handle = api.openDialog({
      id: spec.id,
      title: spec.title,
      size: spec.size ?? 'standard',
      onClose: () => {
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
  const root = kit.element('div', 'assign-dialog-root')
  handle.body.append(root)
  handle.setDescription?.(spec.description)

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
  root.append(errorLine, statusLine)

  const fields = spec.render({
    api,
    kit,
    doc,
    root,
    setError,
    setStatus,
  })

  handle.focusInitial?.()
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
    onClick: () => {
      void submit()
    },
  })
  confirm.element.dataset.action = 'assign-confirm'
  handle.footer.append(cancel.element, confirm.element, statusLine)

  async function submit() {
    if (submitting || settled) return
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
      confirm.setDisabled(false)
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
    id: ASSIGN_DIALOG_IDS.orientation,
    title: t('workbench.assign.orientation.title'),
    description: lead('框架', ids.length, t('workbench.assign.orientation.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      const beta = kit.number({
        value: first?.betaText ?? '0',
        className: 'assign-orientation-beta',
      })
      inputs.beta = beta.native
      root.append(
        kit.field({
          label: t('workbench.assign.orientation.beta'),
          control: beta,
          unit: '°',
          row: true,
        }).element,
      )
      for (const end of ['i', 'j']) {
        const row = kit.element('div', 'assign-orientation-offsets')
        row.append(
          kit.element('span', 'assign-orientation-end', t(`workbench.assign.orientation.end.${end}`)),
        )
        for (const [index, axis] of ['x', 'y', 'z'].entries()) {
          const input = kit.number({
            value: first?.localInputs?.[end]?.[index] ?? '0',
            className: `assign-orientation-${end}-${axis}`,
          })
          inputs[end][index] = input.native
          row.append(
            kit.field({ label: axis, control: input, row: true, className: 'assign-orientation-axis' })
              .element,
          )
        }
        row.append(kit.element('span', 'assign-orientation-unit', 'mm'))
        root.append(row)
        const line = kit.element('p', 'assign-orientation-preview')
        line.dataset.role = `assign-orientation-global-${end}`
        preview[end] = line
        root.append(line)
      }
      root.append(kit.note('assign-orientation-hint', t('workbench.assign.orientation.hint')))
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
            const updates = orientationUpdates(members, draft)
            if (updates.ok !== true) return { ok: false, message: updates.message }
            const patch = updates.updates[0]?.member ?? {}
            result = await submitMemberOrientation(view, ids[0], patch)
          } else {
            const updates = orientationUpdates(members, draft)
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
    id: ASSIGN_DIALOG_IDS.segments,
    title: t('workbench.assign.segments.title'),
    description: lead('框架', ids.length, t('workbench.assign.segments.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      const input = kit.number({
        value: String(typeof current === 'number' ? current : MEMBER_SEGMENTS_MIN),
        className: 'assign-segments-input',
      })
      root.append(
        kit.field({
          label: t('workbench.assign.segments.value'),
          control: input,
          row: true,
        }).element,
      )
      root.append(
        kit.note(
          'assign-segments-hint',
          t('workbench.assign.segments.hint', {
            min: MEMBER_SEGMENTS_MIN,
            max: MEMBER_SEGMENTS_MAX,
          }),
        ),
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
      ? Array.isArray(document?.surfaceSections)
        ? document.surfaceSections
        : []
      : Array.isArray(document?.frameSections)
        ? document.frameSections
        : []
  return collection.map((section) => ({
    value: String(section.id),
    label: t('workbench.assign.section-option', {
      id: String(section.id),
      name: String(section.name ?? ''),
      dimensions: kind === 'surface' ? '' : sectionDimensions(section),
    }),
  }))
}

/** 材料下拉选项。 */
export function materialOptionsOf(document) {
  const materials = Array.isArray(document?.materials) ? document.materials : []
  return materials.map((material) => ({
    value: String(material.id),
    label: `#${String(material.id)} ${String(material.name ?? '')}`,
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
  const common = new Set(members.map((member) => finiteId(member.sectionId)))
  const initial = common.size === 1 ? String([...common][0]) : choices[0]?.value
  return openAssignDialog(api, {
    id: spec.dialogId,
    title: t(`workbench.assign.${spec.kind === 'surface' ? 'surfaceSection' : 'frameSection'}.title`),
    description: lead(
      spec.kind === 'surface' ? '面' : '框架',
      ids.length,
      t('workbench.assign.section.action'),
    ),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      if (choices.length === 0) {
        root.append(
          kit.note(
            'assign-section-empty',
            t('workbench.assign.section.none', {
              kind: spec.kind === 'surface' ? t('workbench.assign.kind.surface-section') : t('workbench.assign.kind.frame-section'),
            }),
          ),
        )
      }
      const select = kit.select({
        options: choices,
        value: initial,
        className: 'assign-section-select',
      })
      root.append(
        kit.field({
          label: t('workbench.assign.section.value'),
          control: select,
          row: true,
        }).element,
      )
      root.append(kit.note('assign-section-hint', t('workbench.assign.section.hint')))
      return {
        validate() {
          const id = finiteId(select.value)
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

/** 材料对话框：框架 / 面 / 体块共用（`options.kindLabel` 只影响文案）。 */
export async function openMaterialAssignDialog(api, options = {}) {
  const view = options.view
  const members = Array.isArray(options.members) ? options.members : []
  if (members.length === 0) {
    api?.notify?.(t('workbench.assign.empty-selection'), 'info')
    return undefined
  }
  const ids = members.map((member) => finiteId(member.id)).filter((id) => id !== undefined)
  const document = options.document ?? view?.document
  const choices = materialOptionsOf(document)
  const common = new Set(members.map((member) => finiteId(member.materialId)))
  const initial = common.size === 1 ? String([...common][0]) : choices[0]?.value
  const kindLabel = typeof options.kindLabel === 'string' ? options.kindLabel : '构件'
  return openAssignDialog(api, {
    id: ASSIGN_DIALOG_IDS.material,
    title: t('workbench.assign.material.title'),
    description: lead(kindLabel, ids.length, t('workbench.assign.material.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      if (choices.length === 0) {
        root.append(kit.note('assign-material-empty', t('workbench.assign.material.none')))
      }
      const select = kit.select({
        options: choices,
        value: initial,
        className: 'assign-material-select',
      })
      root.append(
        kit.field({
          label: t('workbench.assign.material.value'),
          control: select,
          row: true,
        }).element,
      )
      root.append(kit.note('assign-material-hint', t('workbench.assign.material.hint')))
      return {
        validate() {
          const id = finiteId(select.value)
          if (id === undefined) {
            return { ok: false, message: t('workbench.assign.material.invalid') }
          }
          return { ok: true, value: id }
        },
        async submit(materialId) {
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          const result = await submitMemberBatch(view, ids, { materialId })
          if (result.ok !== true) return result
          api.notify?.(
            t('workbench.assign.material.done', { count: ids.length, id: materialId }),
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

/** 面行为：shell / plate / membrane / 只导荷（none）；三角面拒绝 none。 */
export async function openSurfaceBehaviorAssignDialog(api, options = {}) {
  const view = options.view
  const members = Array.isArray(options.members) ? options.members : []
  if (members.length === 0) {
    api?.notify?.(t('workbench.assign.empty-selection'), 'info')
    return undefined
  }
  const ids = members.map((member) => finiteId(member.id)).filter((id) => id !== undefined)
  const triangle = members.some((member) => Array.isArray(member?.corners) && member.corners.length === 3)
  const optionsList = triangle
    ? SURFACE_BEHAVIOR_OPTIONS.filter((behavior) => behavior !== 'none')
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
      })
      root.append(
        kit.field({
          label: t('workbench.assign.surfaceBehavior.value'),
          control: select,
          row: true,
        }).element,
      )
      root.append(
        kit.note('assign-surface-behavior-hint', t('workbench.properties.surfaceBehavior.hint')),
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
          if (triangle && behavior === 'none') {
            return { ok: false, message: t('workbench.assign.surfaceBehavior.triangle-none') }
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
      })
      root.append(
        kit.field({
          label: t('workbench.assign.thickness.value'),
          control: input,
          unit: 'mm',
          row: true,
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
  const wanted = finiteId(id)
  if (wanted === undefined) return undefined
  const collections = [document?.surfaceSections, document?.frameSections]
  for (const collection of collections) {
    if (!Array.isArray(collection)) continue
    const found = collection.find((section) => finiteId(section?.id) === wanted)
    if (found !== undefined) return found
  }
  return undefined
}

/* ─────────────────────────── 支座：局部轴 / 约束 ─────────────────────────── */

/** 支座局部轴：方向 XYZ（全局分量）或 α（绕全局 Z，度）；清除 = 跟随全局。 */
export async function openSupportAxesAssignDialog(api, options = {}) {
  const view = options.view
  const supports = Array.isArray(options.supports) ? options.supports : []
  if (supports.length === 0) {
    api?.notify?.(t('workbench.assign.support.none'), 'info')
    return undefined
  }
  const ids = supports.map((support) => finiteId(support.id)).filter((id) => id !== undefined)
  const first = buildSupportAxes(supports[0])
  const direction = [null, null, null]
  let alpha = null
  let clearCheckbox = null
  const preview = [null, null, null]
  let draft = isValidSupportAxes(first.axes) ? first.axes : GLOBAL_AXES
  let draftValid = true

  const syncAlpha = () => {
    if (alpha !== null) alpha.value = supportAxesAlphaText(draft)
  }
  const syncDirection = () => {
    const texts = supportAxesDirectionTexts(draft)
    for (const [index, element] of direction.entries()) {
      if (element !== null) element.value = texts[index]
    }
  }
  const updatePreview = () => {
    const rows = formatSupportAxesRows(draft)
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
    const axes = supportAxesFromDirection(values)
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
    const axes = supportAxesFromAlpha(value)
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
    id: ASSIGN_DIALOG_IDS.supportAxes,
    title: t('workbench.assign.supportAxes.title'),
    description: lead('节点支座', ids.length, t('workbench.assign.supportAxes.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      const directionRow = kit.element('div', 'assign-axes-direction')
      directionRow.append(
        kit.element('span', 'assign-axes-label', t('workbench.properties.axes.direction-label')),
      )
      for (const [index, axis] of ['x', 'y', 'z'].entries()) {
        const input = kit.number({
          value: first.directionTexts[index],
          className: `assign-axes-direction-${axis}`,
        })
        direction[index] = input.native
        directionRow.append(input.element)
      }
      root.append(directionRow)
      const alphaInput = kit.number({ value: first.alphaText, className: 'assign-axes-alpha' })
      alpha = alphaInput.native
      root.append(
        kit.field({ label: 'α', control: alphaInput, unit: '°', row: true }).element,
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
        label: t('workbench.assign.supportAxes.clear'),
        className: 'assign-axes-clear',
      })
      root.append(clearCheckbox.element)
      root.append(kit.note('assign-axes-hint', t('workbench.properties.axes.linear-only')))

      direction[0]?.addEventListener('input', onDirection)
      direction[1]?.addEventListener('input', onDirection)
      direction[2]?.addEventListener('input', onDirection)
      alpha?.addEventListener('input', onAlpha)
      updatePreview()

      return {
        validate() {
          if (clearCheckbox?.checked === true) return { ok: true, value: { axes: null } }
          if (!draftValid) {
            return { ok: false, message: t('workbench.properties.axes.invalid-draft') }
          }
          return { ok: true, value: { axes: draft } }
        },
        async submit(value) {
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          const group = ids.length > 1 ? newHistoryGroup() : undefined
          for (const id of ids) {
            const result = await submitSupportAxes(view, id, value, {
              ...(group === undefined ? {} : { historyGroup: group }),
              historyLabel: t('workbench.assign.supportAxes.history', { count: ids.length }),
            })
            if (result.ok !== true) return result
          }
          api.notify?.(
            t('workbench.assign.supportAxes.done', { count: ids.length }),
            'info',
          )
          options.onChanged?.()
          return { ok: true, payload: {} }
        },
      }
    },
  })
}

/** 支座约束：固定 / 铰接 / 滚动 / 自定义（6 自由度勾选）。 */
export async function openSupportConstraintsAssignDialog(api, options = {}) {
  const view = options.view
  const supports = Array.isArray(options.supports) ? options.supports : []
  if (supports.length === 0) {
    api?.notify?.(t('workbench.assign.support.none'), 'info')
    return undefined
  }
  const ids = supports.map((support) => finiteId(support.id)).filter((id) => id !== undefined)
  const edits = supports.map((support) => buildSupportDofsEdit(support))
  const first = edits[0]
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

  return openAssignDialog(api, {
    id: ASSIGN_DIALOG_IDS.supportConstraints,
    title: t('workbench.assign.supportConstraints.title'),
    description: lead('节点支座', ids.length, t('workbench.assign.supportConstraints.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      const preset = kit.select({
        options: presets.map((entry) => ({ value: entry.value, label: t(entry.labelKey) })),
        value: 'custom',
        className: 'assign-support-preset',
      })
      root.append(
        kit.field({
          label: t('workbench.assign.supportConstraints.preset'),
          control: preset,
          row: true,
        }).element,
      )
      const grid = kit.element('div', 'assign-support-dofs')
      for (const [index, name] of SUPPORT_DOF_NAMES.entries()) {
        const box = kit.checkbox({
          label: name,
          checked: ((first.mask >> index) & 1) === 1,
          className: `assign-support-dof-${name}`,
        })
        boxes.set(name, box)
        grid.append(box.element)
      }
      root.append(grid)
      root.append(
        kit.note(
          'assign-support-springs',
          first.springSummary === ''
            ? t('workbench.properties.support.dofs-hint')
            : `${t('workbench.properties.support.dofs-hint')}\n${first.springSummary}`,
        ),
      )
      preset.native.addEventListener('change', () => {
        const chosen = presets.find((entry) => entry.value === preset.value)
        if (chosen?.mask !== undefined) setMask(chosen.mask)
      })
      if (first.presetDefault !== undefined) setMask(first.mask)
      return {
        validate() {
          const patchResult = supportConstraintPatch({
            mask: maskOfState(),
            preset: preset.value,
            presetDefault: undefined,
            springDofs: first.springDofs,
          })
          if (patchResult.ok !== true) return { ok: false, message: patchResult.message }
          // 选了预设就按预设写（即使勾选被手动改过）；custom 才写显式掩码。
          const chosen = presets.find((entry) => entry.value === preset.value)
          if (chosen !== undefined && chosen.value !== 'custom' && chosen.mask !== undefined) {
            return { ok: true, value: { preset: chosen.value } }
          }
          return { ok: true, value: patchResult.patch }
        },
        async submit(patch) {
          if (!canEditModel(view, 'dialog-save')) {
            return { ok: false, message: blockedNotice('dialog-save') }
          }
          const group = ids.length > 1 ? newHistoryGroup() : undefined
          for (const id of ids) {
            const result = await submitSupportPatch(view, id, patch, {
              ...(group === undefined ? {} : { historyGroup: group }),
              historyLabel: t('workbench.assign.supportConstraints.history', { count: ids.length }),
            })
            if (result.ok !== true) return result
          }
          api.notify?.(
            t('workbench.assign.supportConstraints.done', { count: ids.length }),
            'info',
          )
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
    id: ASSIGN_DIALOG_IDS.linkStiffness,
    title: t('workbench.assign.link.title'),
    description: lead('连接', 1, t('workbench.assign.link.action')),
    confirmLabel: t('workbench.assign.apply'),
    render: ({ kit, root }) => {
      root.append(kit.note('assign-link-hint', t('workbench.assign.link.hint')))
      for (const [index, spec] of specs.entries()) {
        const value = stiffness[index]
        const input = kit.number({
          value: typeof value === 'number' && Number.isFinite(value) ? String(value) : '0',
          className: `assign-link-${spec.key}`,
        })
        inputs.push(input)
        root.append(
          kit.field({
            label: `${spec.key} · ${spec.axis}`,
            control: input,
            unit: spec.unit,
            row: true,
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
  const vertices = members.map((member) => (Array.isArray(member?.vertices) ? member.vertices.length : 0))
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
  return supportAxesClose(current, next)
}

/** 固定掩码预设（测试 / 命令摘要用）。 */
export const SUPPORT_PRESET_OPTIONS = Object.freeze([
  { value: 'fixed', mask: SUPPORT_PRESET_MASKS.fixed },
  { value: 'pinned', mask: SUPPORT_PRESET_MASKS.pinned },
  { value: 'roller', mask: SUPPORT_PRESET_MASKS.roller },
])
