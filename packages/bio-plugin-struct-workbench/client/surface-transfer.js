/**
 * 面荷载导荷设置（ADR-0077）的**客户端解释**：荷载编辑器、属性面板与模型树
 * 共用一份，避免三处各自猜"旧文档没有 transfer 时默认是什么"。
 *
 * 文档层与派生层是权威：这里只做展示 / 表单初值所需的解析，不重新实现几何
 * 分配。规则与 `bio-struct-analysis` 的校验、`bio-struct-model` 的
 * `resolveSurfaceTransfer` 保持一致：
 *  - 没有 `transfer`：只导荷虚面（behavior='none'）→ 到框架 + auto，其余 → 到壳；
 *  - 显式 `transfer`：到壳 / 到框架 / 到角点；到框架缺 distribution 时派生按 auto；
 *  - 到壳或到角点带 distribution、未知枚举、只导荷面选到壳都是无效组合。
 */

import { t } from './i18n.js'

export const SURFACE_TRANSFER_TARGETS = Object.freeze(['shell', 'frames', 'joints'])
export const SURFACE_TRANSFER_DISTRIBUTIONS = Object.freeze(['one-way', 'two-way', 'auto'])

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 只导荷虚面：不派生单元，也没有壳 / 板 / 膜可施加荷载。 */
export function isSurfaceLoadOnlyMember(member) {
  return member?.kind === 'surface' && member?.surface?.behavior === 'none'
}

/**
 * 一条面荷载的**有效**导荷设置。
 *
 * `legacy: true` 表示文档里没有 `transfer`，`target` / `distribution` 是按
 * 面行为推导出的旧文档默认值；界面据此提示"这是旧文档默认"，保存时若不改动
 * 就不写显式字段。`malformed` 表示原字段无法解释（未知枚举 / 非法组合），
 * 调用方应提示用户重新选择，而不是静默当成默认值丢掉。
 */
export function resolveSurfaceTransfer(load, member) {
  const loadOnly = isSurfaceLoadOnlyMember(member)
  const fallback = loadOnly
    ? { target: 'frames', distribution: 'auto' }
    : { target: 'shell', distribution: undefined }
  const raw = load?.transfer
  if (raw === undefined) {
    return {
      ...fallback,
      legacy: true,
      explicit: false,
      originalHadDistribution: false,
      malformed: false,
    }
  }
  if (!isRecord(raw)) {
    return {
      ...fallback,
      legacy: false,
      explicit: true,
      originalHadDistribution: false,
      malformed: true,
    }
  }
  const target = raw.target
  if (!SURFACE_TRANSFER_TARGETS.includes(target)) {
    return {
      ...fallback,
      legacy: false,
      explicit: true,
      originalHadDistribution: false,
      malformed: true,
    }
  }
  const rawDistribution = raw.distribution
  if (target === 'frames') {
    if (rawDistribution === undefined) {
      return {
        target,
        distribution: 'auto',
        legacy: false,
        explicit: true,
        originalHadDistribution: false,
        malformed: false,
      }
    }
    if (!SURFACE_TRANSFER_DISTRIBUTIONS.includes(rawDistribution)) {
      return {
        target,
        distribution: 'auto',
        legacy: false,
        explicit: true,
        originalHadDistribution: false,
        malformed: true,
      }
    }
    return {
      target,
      distribution: rawDistribution,
      legacy: false,
      explicit: true,
      originalHadDistribution: true,
      malformed: false,
    }
  }
  // 到壳 / 到角点不接受 distribution：旧文档里若真有，保留"哪里错了"的诊断，
  // 不静默丢掉（保存时由编辑器提示重新选择）。
  return {
    target,
    distribution: undefined,
    legacy: false,
    explicit: true,
    originalHadDistribution: false,
    malformed: rawDistribution !== undefined,
  }
}

/** 导荷目标的显示名（不依赖具体荷载，供下拉选项 / 摘要复用）。 */
export function surfaceTransferTargetLabel(target) {
  if (target === 'shell') return t('workbench.loads.transfer.target-shell')
  if (target === 'frames') return t('workbench.loads.transfer.target-frames')
  if (target === 'joints') return t('workbench.loads.transfer.target-joints')
  return String(target ?? '—')
}

/** 分布方式的显示名；`auto` 明确标注"旧文档兼容"，避免被当成新写入选项。 */
export function surfaceTransferDistributionLabel(distribution) {
  if (distribution === 'one-way') return t('workbench.loads.transfer.distribution-one-way')
  if (distribution === 'two-way') return t('workbench.loads.transfer.distribution-two-way')
  if (distribution === 'auto') return t('workbench.loads.transfer.distribution-auto')
  return String(distribution ?? '—')
}

/** 一条面荷载的导荷可读文本：`到框架 · 单向` / `到壳` / `到角点`。 */
export function surfaceTransferText(load, member) {
  const resolved = resolveSurfaceTransfer(load, member)
  const target = surfaceTransferTargetLabel(resolved.target)
  if (resolved.target === 'frames' && resolved.distribution !== undefined) {
    return `${target} · ${surfaceTransferDistributionLabel(resolved.distribution)}`
  }
  return target
}

/**
 * 一个荷载样式里面荷载的导荷摘要，供模型树样式行展示。
 *
 * 没有面荷载返回空串（调用方不显示导荷段）。多个同类合并计数；带分布的
 * 到框架荷载按分布拆开，旧文档默认值也如实计入（不因为没写 transfer 就漏掉）。
 */
export function patternSurfaceTransferSummary(pattern, document) {
  const loads = Array.isArray(pattern?.loads) ? pattern.loads : []
  // 先看有没有面荷载：没有就直接返回，避免为只有线 / 节点荷载的样式
  // 在 10 万构件模型上扫描整张构件表（模型树每次重绘都会调用这里）。
  const surfaceLoads = loads.filter((load) => load?.kind === 'surface')
  if (surfaceLoads.length === 0) return ''
  const members = new Map()
  const needed = new Set()
  for (const load of surfaceLoads) {
    if (typeof load?.member === 'number') needed.add(load.member)
  }
  for (const member of Array.isArray(document?.members) ? document.members : []) {
    if (needed.has(member?.id)) members.set(member.id, member)
  }
  /** target → distribution → count */
  const counts = new Map()
  let malformed = 0
  for (const load of surfaceLoads) {
    const resolved = resolveSurfaceTransfer(load, members.get(load.member))
    if (resolved.malformed) malformed += 1
    const byDistribution = counts.get(resolved.target) ?? new Map()
    const key = resolved.distribution ?? ''
    byDistribution.set(key, (byDistribution.get(key) ?? 0) + 1)
    counts.set(resolved.target, byDistribution)
  }
  const targetOrder = ['shell', 'frames', 'joints']
  const parts = []
  for (const target of targetOrder) {
    const byDistribution = counts.get(target)
    if (byDistribution === undefined) continue
    let total = 0
    for (const count of byDistribution.values()) total += count
    if (target !== 'frames') {
      parts.push(
        t('workbench.loads.transfer.summary-target', {
          target: surfaceTransferTargetLabel(target),
          count: String(total),
        }),
      )
      continue
    }
    const distributionParts = []
    for (const distribution of SURFACE_TRANSFER_DISTRIBUTIONS) {
      const count = byDistribution.get(distribution)
      if (count === undefined) continue
      distributionParts.push(
        t('workbench.loads.transfer.summary-distribution', {
          label: surfaceTransferDistributionLabel(distribution),
          count: String(count),
        }),
      )
    }
    parts.push(
      t('workbench.loads.transfer.summary-frames', {
        target: surfaceTransferTargetLabel(target),
        count: String(total),
        distributions: distributionParts.join(t('workbench.loads.transfer.summary-separator')),
      }),
    )
  }
  if (malformed > 0) {
    parts.push(
      t('workbench.loads.transfer.summary-malformed', { count: String(malformed) }),
    )
  }
  return t('workbench.loads.transfer.summary', {
    parts: parts.join(t('workbench.loads.transfer.summary-separator')),
  })
}
