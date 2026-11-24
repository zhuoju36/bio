/**
 * 面板 id / 区域贡献 id 的命名空间规则。
 *
 * 面板已经不只是"画在某个槽位里的东西"了：宿主面板可以声明区域（region），
 * 别的插件往区域里挂贡献。这是**跨插件**的耦合点——没有命名空间时，
 * 两个插件用同一个 id 只能靠"谁先加载"决定谁生效，排查时看不到冲突源头。
 * 强制 `<plugin-id>.<name>` 后，冲突在注册那一刻就能指到具体插件。
 *
 * ## 兼容策略（本任务只改 `bio-ui`，不能改插件包）
 *
 * 现存面板 id 是 `struct-workbench-model-tree` 这种**不带点**的形式。
 * 这里的策略是：
 *
 *  - 不带点的 id → 自动加 {@link LEGACY_PREFIX} 前缀并 `console.warn`，
 *    **不抛错**，老插件照常加载；
 *  - 已经有点但格式坏（`.x` / `x.` / `a..b` / 含空白）→ 抛错，
 *    因为这已经不是"没来得及迁移"，而是写错了。
 *
 * 等既有插件都改成带点 id 后，删掉 `LEGACY_PREFIX` 兜底分支即可收紧为硬校验。
 * 搜索 `LEGACY_PREFIX` 可以找到所有需要跟着改的地方。
 */

import { t } from './i18n.ts'

/** 未迁移 id 的兜底前缀。 */
export const LEGACY_PREFIX = 'legacy.'

/** 一段 id 的合法形态：非空、不含点、不含空白。 */
const ID_SEGMENT = /^[^\s.]+$/

/** id 是否已经是 `<plugin-id>.<name>`（至少两段、每段非空）。 */
export function isNamespacedId(id: string): boolean {
  // 参数来自插件（JS 侧可能传非字符串），所以保留运行时检查
  if (typeof id !== 'string') return false
  const segments = id.split('.')
  return segments.length >= 2 && segments.every((segment) => ID_SEGMENT.test(segment))
}

/** {@link normalizeNamespacedId} 的选项。 */
export interface NormalizeIdOptions {
  /** 用于错误/告警文案，例如「面板 id」「区域贡献 id」。 */
  readonly kind?: string
  /** 告警回调；默认 `console.warn`（测试注入以便断言）。 */
  readonly warn?: (message: string) => void
}

/**
 * 把插件给的 id 规范成带命名空间的形式。
 *
 * @returns 合法 id，或加上 `legacy.` 前缀后的兼容 id。
 * @throws id 为空、带空白，或"有点但格式坏"时抛出**可操作**的错误
 *         （说明要求的形式与具体哪里不对）。
 */
export function normalizeNamespacedId(raw: string, options: NormalizeIdOptions = {}): string {
  const kind = options.kind ?? 'id'
  const warn = options.warn ?? ((message: string) => console.warn(message))

  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error(t('bio-ui.namespace.1', { p0: String(kind) }))
  }
  if (raw !== raw.trim() || /\s/.test(raw)) {
    throw new Error(t('bio-ui.namespace.2', { p0: String(kind), p1: String(JSON.stringify(raw)) }))
  }
  if (isNamespacedId(raw)) return raw

  // 只有"完全没有点"才是没迁移；有点但格式坏是写错了，不能悄悄兜底
  if (!raw.includes('.')) {
    const migrated = `${LEGACY_PREFIX}${raw}`
    warn(
      t('bio-ui.namespace.3', { p0: String(kind), p1: String(raw), p2: String(migrated) }) +
        t('bio-ui.namespace.4'),
    )
    return migrated
  }

  throw new Error(
    t('bio-ui.namespace.5', { p0: String(kind), p1: String(raw) }) +
      t('bio-ui.namespace.6'),
  )
}
