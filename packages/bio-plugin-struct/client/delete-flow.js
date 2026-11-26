/**
 * 删除构件 / 板墙：**引用清单 → 确认 → 逐根删除**的纯逻辑。
 *
 * ## 为什么单独一个模块
 *
 * 真实的删除入口在 `viewport.js` 的挂载闭包里（DOM、fetch、相机都在那里），
 * Node 测试拿不到。但下面这几条都是决策点，必须逐条钉住：
 *
 *  - 没有引用 → **不弹确认框**，直接删（用户不该为一次无副作用的操作多点一次）；
 *  - 有引用 → 先给清单、用户确认后才写；**取消时一个字节都不写**（连"无引用
 *    的那几根"也不能先删）；
 *  - 批量 → **只弹一个汇总框**，而不是每根弹一次；
 *  - 确认后逐根调 `remove`（服务端 HTTP 只有单根删除入口）；调用方给所有请求
 *    带同一个 `historyGroup`，服务端把整批合并成**一步**历史；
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
  /** 部分成功（失败项带原因，已成功的保留）。 */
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
 * 删除流程：读引用 → 需要时确认 → 逐根删除。
 *
 * @param {{
 *   ids: readonly unknown[],
 *   readReferences: (id: number) => Promise<{ok?: boolean, member?: object, references?: object}>,
 *   confirm: (plan: ReturnType<typeof buildDeletePlan>) => Promise<boolean>,
 *   remove: (id: number, options: {cascade: boolean}) => Promise<{ok: boolean, cascaded?: object|null, message?: string}>,
 * }} options
 * @returns {Promise<{
 *   status: string,
 *   plan: ReturnType<typeof buildDeletePlan> | null,
 *   removed: {id: number, cascaded: object|null}[],
 *   failed: {id: number, stage: 'references'|'remove', message: string}[],
 * }>}
 */
export async function deleteMembersFlow({ ids, readReferences, confirm, remove }) {
  const wanted = normalizeDeleteIds(ids)
  if (wanted.length === 0) {
    return { status: DELETE_FLOW_STATUS.empty, plan: null, removed: [], failed: [] }
  }

  const entries = []
  const readFailures = []
  for (const id of wanted) {
    try {
      const payload = await readReferences(id)
      if (payload !== null && typeof payload === 'object' && payload.ok === false) {
        readFailures.push({ id, stage: 'references', message: textOf(payload.message) })
        continue
      }
      // `GET /api/struct/member-references` 把清单平铺在顶层；兼容旧一层
      // `references` 包裹只是防御，不改变流程的决策。
      entries.push({
        member: payload?.member ?? { id },
        references: payload?.references ?? payload ?? {},
      })
    } catch (error) {
      readFailures.push({
        id,
        stage: 'references',
        message: error instanceof Error ? error.message : textOf(error),
      })
    }
  }
  // 读不到引用就不知道会级联删掉什么：整体不做任何写入，避免"猜着删"。
  if (readFailures.length > 0) {
    return {
      status: DELETE_FLOW_STATUS.blocked,
      plan: null,
      removed: [],
      failed: readFailures,
    }
  }

  const plan = buildDeletePlan(entries)
  if (plan.needed) {
    const approved = await confirm(plan)
    if (approved !== true) {
      return { status: DELETE_FLOW_STATUS.cancelled, plan, removed: [], failed: [] }
    }
  }

  const removed = []
  const failed = []
  for (const entry of entries) {
    const entryTotal = referenceTotal(entry.references)
    try {
      const result = await remove(entry.member.id, { cascade: entryTotal > 0 })
      if (result !== null && typeof result === 'object' && result.ok === true) {
        removed.push({ id: entry.member.id, cascaded: result.cascaded ?? null })
      } else {
        failed.push({
          id: entry.member.id,
          stage: 'remove',
          message: textOf(result?.message),
        })
      }
    } catch (error) {
      failed.push({
        id: entry.member.id,
        stage: 'remove',
        message: error instanceof Error ? error.message : textOf(error),
      })
    }
  }
  return {
    status: failed.length > 0 ? DELETE_FLOW_STATUS.partial : DELETE_FLOW_STATUS.done,
    plan,
    removed,
    failed,
  }
}
