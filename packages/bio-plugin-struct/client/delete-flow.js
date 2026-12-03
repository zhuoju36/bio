/**
 * 删除构件 / 板墙：**批量引用清单 → 一次批量删除**的纯逻辑。
 *
 * ## 为什么单独一个模块
 *
 * 真实的删除入口在 `viewport.js` 的挂载闭包里（DOM、fetch、相机都在那里），
 * Node 测试拿不到。但下面这几条都是决策点，必须逐条钉住：
 *
 *  - **两个界面入口（Delete 键、右键菜单「删除」）都静默级联**：不弹确认框；
 *    用户已明确表达删除意图，引用在同一事务里 `cascade: true` 级联删除
 *    （2026-12 用户裁决：右键菜单不再保留确认框）；
 *  - `skipConfirm` 仍是流程选项：目前两个入口都传 `true`；传 `false` 时才走
 *    "先给清单、用户确认后才写"的旧分支，取消时一个字节都不写（连"无引用
 *    的那几根"也不能先删）；
 *  - 批量 → **只发一次**读引用 + **一次**删除请求，而不是每根一次；
 *  - 读引用**一次批量查**（`GET /api/struct/member-references?ids=…`），
 *    删除**一次批量写**（`POST /api/struct/members/batch-remove`）：
 *    服务端一条 `store.transaction` = 一步撤销，也只会发一次
 *    `document-changed` → 视口只重建一次。逐根 POST 在 1000 根时是
 *    1000 次重建（P358 问题 3 的根因）；
 *  - 批量删除失败 → 服务端整批回滚、**整批零写入**；这里把每一根都记为失败
 *    （不是"删了前几根"），界面据此显示"整批回滚"；
 *  - 读引用失败 → **整体不动**：不知道会级联删掉什么时，宁可让用户重试。
 *
 * 这个模块不碰 DOM、不发请求：`readReferences` / `confirm` / `remove` 都由调用方
 * 注入，测试用替身即可验证"调了几次、带什么参数"。
 */

import { t } from './i18n.js'

/** 一次删除流程的结果状态。 */
export const DELETE_FLOW_STATUS = Object.freeze({
  /** 没有合法 id 可删（调用方应提示"没有选中对象"）。 */
  empty: 'empty',
  /** 用户在确认框里取消：没有发出任何写请求。 */
  cancelled: 'cancelled',
  /** 读引用清单就失败了：为免误删，整体不做任何写入。 */
  blocked: 'blocked',
  /** 全部删除成功。 */
  done: 'done',
  /**
   * 批量删除被服务端整批拒绝：事务已回滚，**一根都没删**。
   *
   * 与 `partial` 不同：批量端点要么整批成功、要么整批零写入，不存在中间态。
   */
  failed: 'failed',
  /** 部分成功（只可能出现在旧的逐根路径；保留以兼容调用方分支）。 */
  partial: 'partial',
})

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function positiveId(value) {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : null
}

function textOf(value) {
  if (value === null || value === undefined) return '?'
  try {
    return String(value)
  } catch {
    return '?'
  }
}

/** 归一化删除目标：正整数、去重、保持原顺序。 */
export function normalizeDeleteIds(ids) {
  const result = []
  const seen = new Set()
  for (const item of asArray(ids)) {
    const id = positiveId(item)
    if (id === null || seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}

/**
 * 引用总数：按三类数组的条数重新求和，**不信**服务端单独给的 `total`。
 *
 * 两处数字如果漂移，界面会显示"会一并删除 2 处"而实际删了 3 处；求和是唯一
 * 由清单本身决定的算法，服务端的 `total` 只用于它的拒绝消息。
 */
export function referenceTotal(references) {
  if (references === null || typeof references !== 'object') return 0
  return (
    asArray(references.patternLoads).length +
    asArray(references.timeSeriesLoads).length +
    asArray(references.supports).length
  )
}

/** 荷载条目种类 → 词条 key；未知种类退回"种类为 X 的荷载"（畸形文档不抛异常）。 */
const LOAD_KIND_KEYS = Object.freeze({
  nodal: 'struct.load.kind.nodal',
  line: 'struct.load.kind.line',
  surface: 'struct.load.kind.surface',
  temperature: 'struct.load.kind.temperature',
})

function loadKindLabel(kind) {
  const key = typeof kind === 'string' ? LOAD_KIND_KEYS[kind] : undefined
  return key === undefined
    ? t('struct.load.kind.unknown', { kind: textOf(kind) })
    : t(key)
}

/**
 * 引用明细的可读行（不带构件前缀）：
 *
 * ```
 * 荷载：恒载样式 · 结点荷载（j 端）
 * 荷载：时程荷载（工况 地震，第 1 条，自由度 0）
 * 支座：构件 #2 的 i 端
 * ```
 *
 * @param {object|null|undefined} references `GET /api/struct/member-references` 的 references
 * @param {number} memberId 被删构件 id（支座行的"构件 #N"）
 * @returns {string[]}
 */
export function referenceLines(references, memberId) {
  if (references === null || typeof references !== 'object') return []
  const lines = []
  for (const entry of asArray(references.patternLoads)) {
    const rawEnd = entry?.end
    const end =
      rawEnd === 'i' || rawEnd === 'j'
        ? t('struct.viewport.delete-ref-end-suffix', { end: rawEnd })
        : ''
    lines.push(
      t('struct.viewport.delete-ref-pattern-load', {
        pattern: textOf(entry?.patternName),
        kind: loadKindLabel(entry?.kind),
        end,
      }),
    )
  }
  for (const entry of asArray(references.timeSeriesLoads)) {
    const index = Number(entry?.loadIndex)
    lines.push(
      t('struct.viewport.delete-ref-time-series', {
        case: textOf(entry?.caseName),
        index: Number.isInteger(index) && index >= 0 ? index + 1 : '?',
        dof: textOf(entry?.dof),
      }),
    )
  }
  const member = positiveId(memberId)
  for (const entry of asArray(references.supports)) {
    lines.push(
      t('struct.viewport.delete-ref-support', {
        member: member === null ? '?' : member,
        end: textOf(entry?.end),
      }),
    )
  }
  return lines
}

/** 构件显示标签：`#2（B1）`；没有名字时只给 `#2`。 */
export function memberDisplayLabel(member) {
  const id = positiveId(member?.id)
  if (id === null) return '?'
  const name = typeof member?.name === 'string' ? member.name.trim() : ''
  return name === '' ? `#${id}` : `#${id}（${name}）`
}

/** "构件" / "板/墙"——只影响文案，删除走的仍是同一条端点。 */
export function deleteKindLabel(shell = false) {
  return t(shell ? 'struct.viewport.delete-kind.surface' : 'struct.viewport.delete-kind.member')
}

/**
 * 把每根构件的引用清单汇总成**一个**删除计划。
 *
 * @param {{member: object, references: object}[]} entries
 * @returns {{
 *   needed: boolean,
 *   affected: {id: number, member: object, total: number, lines: string[]}[],
 *   unreferenced: {id: number, member: object}[],
 *   totalReferences: number,
 * }}
 */
export function buildDeletePlan(entries) {
  const affected = []
  const unreferenced = []
  let totalReferences = 0
  for (const entry of asArray(entries)) {
    const member = entry?.member !== null && typeof entry?.member === 'object' ? entry.member : {}
    const id =
      positiveId(member.id) ?? positiveId(entry?.references?.memberId) ?? positiveId(entry?.id)
    if (id === null) continue
    const references = entry?.references ?? {}
    const total = referenceTotal(references)
    if (total === 0) {
      unreferenced.push({ id, member })
      continue
    }
    totalReferences += total
    affected.push({ id, member, total, lines: referenceLines(references, id) })
  }
  return { needed: affected.length > 0, affected, unreferenced, totalReferences }
}

/** 确认框标题：单根写明构件与引用数，批量写"N 个构件 / 总引用数"。 */
export function deletePlanTitle(plan, { shell = false } = {}) {
  const kind = deleteKindLabel(shell)
  if (plan.affected.length === 1) {
    const only = plan.affected[0]
    return t('struct.viewport.delete-confirm-title-one', {
      kind,
      label: memberDisplayLabel(only.member),
      count: only.total,
    })
  }
  return t('struct.viewport.delete-confirm-title-many', {
    kind,
    members: plan.affected.length,
    count: plan.totalReferences,
  })
}

/** 明细行；批量时每行加"构件 #N："前缀，用户能看出哪根被删了什么。 */
export function deletePlanLines(plan) {
  const multiple = plan.affected.length > 1
  const lines = []
  for (const entry of plan.affected) {
    const prefix = multiple ? `${memberDisplayLabel(entry.member)}：` : ''
    for (const line of entry.lines) lines.push(prefix + line)
  }
  return lines
}

/** 附带说明：批里还有无引用构件时，说明它们也会被直接删除（取消则都不动）。 */
export function deletePlanNote(plan, { shell = false } = {}) {
  if (plan.unreferenced.length === 0) return ''
  return t('struct.viewport.delete-confirm-note-unreferenced', {
    count: plan.unreferenced.length,
    kind: deleteKindLabel(shell),
  })
}

/**
 * 整批级联引用的条数。
 *
 * 服务端返回的 `cascaded` 是**整批汇总**（同一次请求里每根构件都带同一份，
 * 见 {@link deleteMembersFlow} 的返回值）；逐根相加会把 N 根构件的级联数
 * 乘成 N 倍。界面只需要一个总数，取第一份即可。
 *
 * @param {readonly {cascaded?: object|null}[]} removed
 * @returns {number}
 */
export function removedCascadedTotal(removed) {
  if (!Array.isArray(removed) || removed.length === 0) return 0
  const cascaded = removed[0]?.cascaded
  if (cascaded === null || typeof cascaded !== 'object') return 0
  const count = (value) => (Array.isArray(value) ? value.length : 0)
  return (
    count(cascaded.supports) + count(cascaded.patternLoads) + count(cascaded.timeSeriesLoads)
  )
}

/**
 * 删除流程：**一次批量读引用 → 需要时确认 → 一次批量删除**。
 *
 * @param {{
 *   ids: readonly unknown[],
 *   readReferences: (ids: readonly number[]) => Promise<{
 *     ok?: boolean,
 *     entries?: readonly {member?: object, references?: object, [key: string]: unknown}[],
 *     issues?: readonly object[],
 *     message?: string,
 *   }>,
 *   confirm: (plan: ReturnType<typeof buildDeletePlan>) => Promise<boolean>,
 *   remove: (ids: readonly number[], options: {cascade: boolean}) => Promise<{
 *     ok: boolean,
 *     cascaded?: object|null,
 *     message?: string,
 *   }>,
 *   skipConfirm?: boolean,
 * }} options
 *   `skipConfirm: true` 是**两个界面删除入口**（Delete 键、右键菜单「删除」）
 *   的路径：不弹确认框、直接带 `cascade: true` 批量删除（引用在同一事务里
 *   级联删除，撤销仍是一步）。只有显式传 `false` 才走确认分支。
 * @returns {Promise<{
 *   status: string,
 *   plan: ReturnType<typeof buildDeletePlan> | null,
 *   removed: {id: number, cascaded: object|null}[],
 *   failed: {id: number, stage: 'references'|'remove', message: string}[],
 * }>}
 */
export async function deleteMembersFlow({
  ids,
  readReferences,
  confirm,
  remove,
  skipConfirm = false,
}) {
  const wanted = normalizeDeleteIds(ids)
  if (wanted.length === 0) {
    return { status: DELETE_FLOW_STATUS.empty, plan: null, removed: [], failed: [] }
  }

  // ── 一次批量读引用 ──────────────────────────────────────────
  //
  // 读不到引用就不知道会级联删掉什么：整体不做任何写入，避免"猜着删"。
  let payload
  try {
    payload = await readReferences(wanted)
  } catch (error) {
    return {
      status: DELETE_FLOW_STATUS.blocked,
      plan: null,
      removed: [],
      failed: wanted.map((id) => ({
        id,
        stage: 'references',
        message: error instanceof Error ? error.message : textOf(error),
      })),
    }
  }
  if (payload !== null && typeof payload === 'object' && payload.ok === false) {
    const message = textOf(payload.message ?? issueTextOf(payload))
    return {
      status: DELETE_FLOW_STATUS.blocked,
      plan: null,
      removed: [],
      failed: wanted.map((id) => ({ id, stage: 'references', message })),
    }
  }

  // 服务端可能把清单平铺在顶层（单条形态）或包在 `entries`（批量形态）里；
  // 两种都接受，但**必须覆盖请求里的每一个 id**——少一条就整体不动，不能拿
  // 不完整的清单去确认"会删掉什么"。
  const rawEntries = Array.isArray(payload?.entries) ? payload.entries : []
  const entries = []
  const missing = []
  const byId = new Map()
  for (const candidate of rawEntries) {
    if (candidate === null || typeof candidate !== 'object') continue
    const id = positiveId(candidate.member?.id) ?? positiveId(candidate.memberId)
    if (id === null) continue
    byId.set(id, {
      member: candidate.member ?? { id },
      references: candidate.references ?? candidate,
    })
  }
  for (const id of wanted) {
    const entry = byId.get(id)
    if (entry === undefined) {
      missing.push(id)
      continue
    }
    entries.push(entry)
  }
  if (missing.length > 0) {
    return {
      status: DELETE_FLOW_STATUS.blocked,
      plan: null,
      removed: [],
      failed: missing.map((id) => ({
        id,
        stage: 'references',
        message: `引用清单里缺少构件 #${id}（服务端返回不完整），为避免误删，本次不做任何写入。`,
      })),
    }
  }

  const plan = buildDeletePlan(entries)
  // Delete 键（skipConfirm）不弹确认框：有引用也直接删，引用在同一事务里
  // 级联——用户已经用"按 Delete"表达了删除意图，再弹一次框只会挡住批量操作。
  if (plan.needed && skipConfirm !== true) {
    const approved = await confirm(plan)
    if (approved !== true) {
      return { status: DELETE_FLOW_STATUS.cancelled, plan, removed: [], failed: [] }
    }
  }

  // ── 一次批量删除（服务端一条事务：整批成功 / 整批回滚）──────────
  let result
  try {
    result = await remove(
      entries.map((entry) => positiveId(entry.member?.id) ?? 0),
      // 跳过确认 = 强制级联：不能把"已确认删除"退化成服务端引用守卫的 400。
      { cascade: skipConfirm === true || plan.needed },
    )
  } catch (error) {
    result = { ok: false, message: error instanceof Error ? error.message : textOf(error) }
  }
  if (result === null || typeof result !== 'object' || result.ok !== true) {
    const message = textOf(result?.message ?? issueTextOf(result))
    return {
      status: DELETE_FLOW_STATUS.failed,
      plan,
      removed: [],
      failed: entries.map((entry) => ({
        id: positiveId(entry.member?.id) ?? 0,
        stage: 'remove',
        message,
      })),
    }
  }

  // 成功：`cascaded` 是整批汇总（界面只显示总条数，不需要逐根明细）。
  const cascaded = result.cascaded ?? null
  return {
    status: DELETE_FLOW_STATUS.done,
    plan,
    removed: entries.map((entry) => ({
      id: positiveId(entry.member?.id) ?? 0,
      cascaded,
    })),
    failed: [],
  }
}

/** 服务端 400 响应里的 issues → 一行可操作消息（与视口 `issueTextOf` 同口径）。 */
function issueTextOf(payload) {
  const issues = Array.isArray(payload?.issues) ? payload.issues : []
  const lines = issues
    .map((candidate) =>
      candidate !== null && typeof candidate === 'object' ? textOf(candidate.message) : '',
    )
    .filter((line) => line !== '' && line !== '?')
  return lines.length > 0 ? lines.join('\n') : '服务端返回了不可读的失败响应'
}
