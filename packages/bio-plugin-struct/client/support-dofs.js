/**
 * 支座**六自由度编辑**的纯逻辑：预设 ↔ 掩码、可读摘要、对话框草稿校验。
 *
 * 视口（`viewport.js`）依赖 three / 浏览器 API，Node 测试 import 不了；而
 * "勾选预设后复选框中哪几个被勾上""手改后预设是否切成自定义""保存时发的
 * payload 是什么"恰恰是本次验收项。因此把决策点留在这里，视口只负责读写 DOM。
 *
 * ## 为什么自定义预设没有默认掩码
 *
 * 文档层旧规则是"预设 → 掩码唯一映射"（`support-mask-preset-mismatch`）；
 * `custom` 是唯一例外：它的掩码就是用户意图。所以 `supportPresetMask('custom')`
 * 返回 `undefined`，调用方必须从复选框读出掩码。
 */
import { t } from './i18n.js'

/** 六个自由度的短名（与图例、3D 符号一致；不翻译）。 */
export const SUPPORT_DOF_NAMES = Object.freeze(['UX', 'UY', 'UZ', 'RX', 'RY', 'RZ'])

/** 复选框标签（与既有界面一致：uX / θX）。 */
export const SUPPORT_DOF_LABELS = Object.freeze(['uX', 'uY', 'uZ', 'θX', 'θY', 'θZ'])

/** 预设 → 默认掩码；`custom` 没有默认值（必须显式勾选）。 */
export const SUPPORT_PRESET_MASKS = Object.freeze({
  fixed: 0b111111,
  pinned: 0b111,
  roller: 0b100,
  'one-way': 0b100,
  spring: 0,
})

/** 预设下拉的显示顺序（快捷预设在前，自定义在最后）。 */
export const SUPPORT_PRESET_OPTIONS = Object.freeze([
  'fixed',
  'pinned',
  'roller',
  'spring',
  'one-way',
  'custom',
])

/** 预设 → 掩码；`custom` / 未知预设返回 `undefined`。 */
export function supportPresetMask(preset) {
  return Object.hasOwn(SUPPORT_PRESET_MASKS, preset) ? SUPPORT_PRESET_MASKS[preset] : undefined
}

/** 六个自由度名 → 掩码（位序 = 数组顺序）。 */
export function supportMaskOfDofs(dofs) {
  const list = Array.isArray(dofs) ? dofs : []
  let mask = 0
  for (const [index, name] of SUPPORT_DOF_NAMES.entries()) {
    if (list.includes(name)) mask |= 1 << index
  }
  return mask
}

/** 掩码 → 被固定的自由度名（坏掩码按 0，永不返回 NaN 项）。 */
export function supportDofsOfMask(mask) {
  const value = Number.isInteger(mask) && mask >= 0 && mask <= 0b111111 ? mask : 0
  return SUPPORT_DOF_NAMES.filter((_name, index) => ((value >> index) & 1) === 1)
}

/** 六个刚度输入（字符串或数字）→ 6 个非负数；空串按 0。 */
export function supportSpringsFromInputs(values) {
  return Array.from({ length: 6 }, (_unused, index) => {
    const raw = Array.isArray(values) ? values[index] : undefined
    if (raw === undefined || raw === null || raw === '') return 0
    const value = typeof raw === 'number' ? raw : Number(raw)
    return Number.isFinite(value) && value >= 0 ? value : 0
  })
}

/** 有正刚度的自由度名（摘要与图例用）。 */
export function supportSpringDofs(springs) {
  const values = supportSpringsFromInputs(springs)
  return SUPPORT_DOF_NAMES.filter((_name, index) => (values[index] ?? 0) > 0)
}

/**
 * 实时摘要：`固定：UX UZ RX · 自由：UY RY RZ · 弹簧：UZ`。
 *
 * `fixed` 缺省按 0（摘要不猜）；`springs` 只有正刚度才出现在最后一段，
 * 避免每个支座都挂一条"弹簧：无"的噪音。
 */
export function formatSupportDofSummary({ fixed, springs } = {}) {
  const fixedNames = supportDofsOfMask(fixed)
  const fixedSet = new Set(fixedNames)
  const freeNames = SUPPORT_DOF_NAMES.filter((name) => !fixedSet.has(name))
  const springNames = supportSpringDofs(springs)
  const none = t('struct.viewport.support.summary-none')
  const parts = [
    t('struct.viewport.support.summary-fixed', {
      dofs: fixedNames.length === 0 ? none : fixedNames.join(' '),
    }),
    t('struct.viewport.support.summary-free', {
      dofs: freeNames.length === 0 ? none : freeNames.join(' '),
    }),
  ]
  if (springNames.length > 0) {
    parts.push(t('struct.viewport.support.summary-spring', { dofs: springNames.join(' ') }))
  }
  return parts.join(' · ')
}

/**
 * 校验对话框草稿（**前置提示**，服务端仍是权威）。
 *
 * 返回 `{ ok: true, payload }` 或 `{ ok: false, code, message }`：
 *  - `custom` 掩码 0 且无正弹簧 → `support-custom-empty`；
 *  - `spring` 预设无正弹簧 → `support-springs-missing`；
 *  - 刚度非法（NaN / 负数）→ `support-springs-invalid`。
 *
 * payload 是 `PATCH /api/struct/joints/:id` 的 body：`{ support: { preset, fixed,
 * springs? } }`。支座是结点属性（ADR-0057），请求体里**没有支座 id / joint**——
 * 寻址用 URL 里的 joint id。`fixed` 总是显式给出，`springs` 只在有正刚度时出现。
 *
 * @param {{joint:number}} anchor 目标结点（调用方据此拼 URL）
 * @param {{preset:string, fixed:number, springs?:readonly number[]}} draft
 */
export function buildSupportCreatePayload(anchor, draft) {
  const preset = typeof draft?.preset === 'string' ? draft.preset : ''
  const fixed = Number.isInteger(draft?.fixed) && draft.fixed >= 0 && draft.fixed <= 0b111111
    ? draft.fixed
    : 0
  const rawSprings = Array.isArray(draft?.springs) ? draft.springs : []
  for (const raw of rawSprings) {
    if (raw === undefined || raw === null || raw === '') continue
    const value = typeof raw === 'number' ? raw : Number(raw)
    if (!Number.isFinite(value) || value < 0) {
      return {
        ok: false,
        code: 'support-springs-invalid',
        message: t('struct.viewport.support.error.spring-invalid'),
      }
    }
  }
  const springs = supportSpringsFromInputs(rawSprings)
  const hasSpring = springs.some((stiffness) => stiffness > 0)

  if (preset === 'custom' && fixed === 0 && !hasSpring) {
    return {
      ok: false,
      code: 'support-custom-empty',
      message: t('struct.viewport.support.error.custom-empty'),
    }
  }
  if (preset === 'spring' && !hasSpring) {
    return {
      ok: false,
      code: 'support-springs-missing',
      message: t('struct.viewport.support.error.spring-required'),
    }
  }

  // 新端点 `PATCH /api/struct/joints/:id` 的请求体：`{ support: { preset, fixed?, springs? } }`。
  // `anchor` 只用于调用方拼 URL / 提示文案，不再进入请求体。
  const support = { preset, fixed }
  if (hasSpring) support.springs = springs
  return { ok: true, payload: { support } }
}

/** 六个自由度名里的第 `index` 个（越界返回 `undefined`，不抛）。 */
export function supportDofName(index) {
  return SUPPORT_DOF_NAMES[index]
}
