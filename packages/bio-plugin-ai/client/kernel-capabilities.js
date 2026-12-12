/**
 * 内核能力表 → AI 动态上下文的一段话。
 *
 * ## 为什么需要
 *
 * 工具目录是**静态**的 281 个工具，不按后端能力过滤；而 `geo` 后端没有
 * native-only 的十项能力（边圆角/边混接/面反修剪/曲面混接/曲面匹配/曲面网格/
 * 反修剪/修剪历史/曲面控制网）。模型看到 `cad.fillet_polysurface_edges` 会正常
 * 调用，拿到 503 `solid-kernel-unavailable` 才回退——每轮浪费 token 与步骤。
 *
 * 把"当前后端不可用哪些能力、对应哪些工具"写进动态上下文，模型就能一次做对；
 * 数据来源是 `GET /api/solid/status` 的 `{ backend, features }`（与 UI 同一份
 * 能力表，不另造真值）。
 *
 * ## 口径
 *
 * - 能力表**不可用或畸形**时返回空串：宁可不写，也不编造后端能力。
 * - 只报"当前后端不可用"的项；齐备时只说一句"齐备"，不灌长列表。
 * - 工具名按调用方给的实际工具表过滤：工具不存在时不提，避免让模型去找
 *   一个没装配的工具。
 */

/** 能力项 → 中文标签 + 依赖它的客户端工具（真实名）。 */
export const KERNEL_CAPABILITY_TOOLS = Object.freeze({
  surfaceControlNet: { label: '曲面控制网', tools: [] },
  trimHistory: { label: '修剪历史', tools: [] },
  untrim: { label: '反修剪', tools: ['cad.untrim_surface', 'cad.untrim_surface_face'] },
  surfaceBlend: {
    label: '曲面混接',
    tools: ['cad.blend_polysurface_edges', 'cad.blend_polysurface_surfaces'],
  },
  surfaceFillet: { label: '曲面圆角', tools: [] },
  surfaceMatch: { label: '曲面匹配', tools: ['cad.match_surface'] },
  surfaceNetwork: { label: '曲面网格', tools: ['cad.network_surface'] },
  brepFillet: { label: '边圆角', tools: ['cad.fillet_polysurface_edges'] },
  brepBlend: {
    label: '边混接',
    tools: ['cad.blend_polysurface_edges', 'cad.blend_polysurface_surfaces'],
  },
  brepUntrim: { label: '面反修剪', tools: ['cad.untrim_surface_face'] },
})

const BACKEND_LABELS = Object.freeze({
  wasm: 'wasm（OCCT 编译到浏览器）',
  native: 'native（OCCT 原生 sidecar）',
  geom: 'geom（净室实现，不是 OCCT）',
})

/**
 * 归一化 `GET /api/solid/status` 里与能力相关的字段。
 *
 * 只认契约字段；坏项丢弃而不是伪造 true。响应不是对象 / `ok !== true` 时返回
 * null，让调用方按"没有能力表"处理。
 *
 * @param {unknown} payload
 * @returns {{backend:string, features:readonly {feature:string, available:boolean, nativeOnly:boolean}[]}|null}
 */
export function normalizeKernelStatus(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null
  if (payload.ok !== true) return null
  const backend = typeof payload.backend === 'string' ? payload.backend.trim() : ''
  const raw = Array.isArray(payload.features) ? payload.features : []
  const features = []
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    if (typeof entry.feature !== 'string' || entry.feature.trim() === '') continue
    features.push({
      feature: entry.feature.trim(),
      available: entry.available === true,
      nativeOnly: entry.nativeOnly === true,
    })
  }
  return { backend, features }
}

/**
 * 生成动态上下文里的一段话（1–3 行）。没有可用信息时返回空串。
 *
 * @param {unknown} payload `GET /api/solid/status` 的原始响应
 * @param {{toolNames?: readonly string[]}} [options] 当前实际可调用的工具名
 * @returns {string}
 */
export function describeKernelStatus(payload, options = {}) {
  const status = normalizeKernelStatus(payload)
  if (status === null) return ''
  const backendLabel = BACKEND_LABELS[status.backend] ?? (status.backend === '' ? '未知' : status.backend)
  const availableNames = new Set(
    Array.isArray(options.toolNames)
      ? options.toolNames.filter((name) => typeof name === 'string' && name !== '')
      : [],
  )
  const hasToolFilter = availableNames.size > 0

  const missing = []
  for (const entry of status.features) {
    if (entry.available) continue
    const mapping = KERNEL_CAPABILITY_TOOLS[entry.feature]
    if (mapping === undefined) continue
    const tools = hasToolFilter
      ? mapping.tools.filter((tool) => availableNames.has(tool))
      : mapping.tools
    missing.push({ label: mapping.label, tools })
  }

  const lines = [`几何后端：${backendLabel}`]
  if (missing.length === 0) {
    lines.push('当前后端的几何能力齐备（没有需要换后端的能力项）。')
    return lines.join('\n')
  }
  const described = missing.map((entry) =>
    entry.tools.length === 0 ? entry.label : `${entry.label}（${entry.tools.join(' / ')}）`,
  )
  lines.push(`当前后端**不可用**的几何能力：${described.join('、')}。`)
  lines.push(
    '这些能力对应的调用会返回 503 solid-kernel-unavailable，不要重试或换参数硬试；' +
      '需要时告诉用户「该能力需要 native 后端」并给出替代做法（例如先 weld/repair，或改用可用的建模命令）。',
  )
  return lines.join('\n')
}
