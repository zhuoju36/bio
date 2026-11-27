/**
 * 提案卡的纯逻辑：把"模型想调用的一次变更"折成卡片上要显示的行。
 *
 * 不碰 DOM、不与模型对话，所以可以在 Node 里直接测；面板只负责把这些行画出来。
 * 一条提案的信息来源有两个：
 *
 *  1. 工具桥的 `preview(name, args)`（可选）：由工具自己说"哪个构件、哪个字段、
 *     旧值→新值、影响是什么"。这是最准的，因为它和真正执行用的是同一份状态；
 *  2. 没有 preview 时的兜底：从 `arguments` 里推"构件"和"改哪些字段"，
 *     旧值标成未知——**不猜**。猜出来的旧值比不显示更危险。
 *
 * 影响面的文案固定写"inputHash 变化 · 现有结果将标记过期"：按 ADR-0017，
 * 结果按 `inputHash` 绑定，任何改模型的调用都必然使旧结果过期；这不是估算。
 */

/** 参数里表示"目标构件"的键；它们不当作要改的字段。 */
const TARGET_KEYS = new Set([
  'memberId',
  'memberIds',
  'member_id',
  'member_ids',
  'member',
  'members',
  'elementId',
  'elementIds',
  'element_id',
  'element_ids',
  'id',
  'ids',
  'target',
  'targets',
])

/** 影响面 → 中文短标签（工具列表与提案卡共用）。 */
export const IMPACT_LABELS = {
  read: '只读',
  reversible: '变更',
  irreversible: '不可撤销',
}

/** 是否是普通对象。 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 值 → 一行可读文本；对象/数组折成 JSON，不抛错。 */
export function formatValue(value) {
  if (value === undefined) return '—'
  if (value === null) return 'null'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/**
 * 从参数里认出"这次动的是哪个构件"。
 *
 * @returns 可显示的目标（如 `构件 #2`），认不出时返回 `null`——面板据此隐藏该行，
 *          而不是编一个"模型"出来。
 */
export function describeTarget(args) {
  if (!isRecord(args)) return null

  const single = args['memberId'] ?? args['member_id'] ?? args['elementId'] ?? args['element_id']
  if (typeof single === 'number' && Number.isFinite(single)) return `构件 #${single}`
  if (typeof single === 'string' && single.trim() !== '') return single

  const many = args['memberIds'] ?? args['member_ids'] ?? args['elementIds'] ?? args['element_ids']
  if (Array.isArray(many) && many.length > 0) {
    const shown = many.slice(0, 5).map((id) => (typeof id === 'number' ? `#${id}` : String(id)))
    const suffix = many.length > shown.length ? ` 等 ${many.length} 个` : ''
    return `构件 ${shown.join('、')}${suffix}`
  }

  if (typeof args['target'] === 'string' && args['target'].trim() !== '') return args['target']
  return null
}

/** 从参数推"要改哪些字段"；旧值未知，只列新值。 */
export function inferChanges(args) {
  if (!isRecord(args)) return []
  return Object.entries(args)
    .filter(([key]) => !TARGET_KEYS.has(key))
    .map(([field, to]) => ({ field, to: formatValue(to) }))
}

/** 归一化工具桥给的 `changes`；畸形项丢掉，不让面板因为一条坏数据白屏。 */
export function normalizeChanges(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((change) => isRecord(change))
    .map((change) => ({
      ...(typeof change.target === 'string' && change.target !== '' ? { target: change.target } : {}),
      field: typeof change.field === 'string' && change.field !== '' ? change.field : '字段',
      ...(change.from === undefined ? {} : { from: formatValue(change.from) }),
      ...(change.to === undefined ? {} : { to: formatValue(change.to) }),
    }))
}

/**
 * 缺省的影响说明（工具没给 preview 时使用）。
 *
 * 可逆编辑改的是内存文档，按 ADR-0017 必然让现有结果的 inputHash 过期；
 * 不可逆操作（保存 / 打开 / 导出 / 删除）则是**写盘或整份替换**——它不一定让
 * 现有结果"过期"（保存/导出根本不动结果），所以不能复用可逆编辑那句话，
 * 否则用户会看到一条与操作不符的影响说明。
 */
export function impactText(impact) {
  if (impact === 'irreversible') return '不可撤销 · 会写盘 / 覆盖文件'
  return 'inputHash 变化 · 现有结果将标记过期'
}

/**
 * 提案 → 卡片行。
 *
 * 行的顺序：构件 → 字段（旧值→新值）→ 影响。卡片只有约三行高，所以
 * 字段多的时候由面板滚动，而不是把按钮挤出屏幕。
 *
 * @returns `{ title, count, rows, warning }`
 */
export function summarizeProposal(proposal) {
  const source = isRecord(proposal) ? proposal : {}
  const target =
    typeof source.target === 'string' && source.target !== ''
      ? source.target
      : describeTarget(source.arguments)
  const changes = normalizeChanges(source.changes)
  const inferred = changes.length === 0 ? inferChanges(source.arguments) : []

  const rows = []
  if (target !== null) rows.push({ label: '构件', value: target })

  if (changes.length > 0) {
    for (const change of changes) {
      const value =
        change.from === undefined
          ? change.to ?? '—'
          : `${change.from} → ${change.to ?? '（删除）'}`
      rows.push({ label: change.field, value })
    }
  } else if (inferred.length > 0) {
    for (const item of inferred) rows.push({ label: item.field, value: `→ ${item.to}` })
  }
  // 没有参数**不补一行占位**：无参工具（撤销 / 重做）本来就该只显示影响面，
  // "（这次调用没有参数）"会让用户以为模型漏了参数却仍可应用（P7.5 的根因之一）。
  // 真正缺必填参数的调用在 agent 端就被拦下，不会走到提案卡。

  rows.push({
    label: '影响',
    value:
      typeof source.impactText === 'string' && source.impactText !== ''
        ? source.impactText
        : impactText(source.impact),
  })

  const count = changes.length > 0 ? changes.length : Math.max(inferred.length, 1)
  return {
    title: '待确认变更',
    count,
    rows,
    warning:
      typeof source.warning === 'string' && source.warning !== '' ? source.warning : null,
  }
}
