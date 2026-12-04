/**
 * 「建模」页的**对象捕捉小按钮组**（2026-12-05 用户需求：参照三维建模专业
 * 做捕捉以便选取）。
 *
 * 为什么按钮放在「建模」页而不是重新开一个设置对话框：捕捉是**建模时随时
 * 会改的手感**（画构件时突然要临时关掉网格），SAP2000 / Rhino 都把 osnap
 * 放在绘图工具的常驻位置。完整说明放设置页（`settings.js` 的「对象捕捉」），
 * 这里只给紧凑的开关与半径下拉——两处写同一批 store 字段，不出现两份状态。
 *
 * ## 与「绘制」组的分工
 *
 * `struct.model.member` / `surface-*` / `node` / `link` 是**进入绘制态**的
 * 命令；本组只控制"吸附行为"，不进入任何模式。绘制态下改捕捉开关会立即
 * 作用到下一次 pointermove（视口每次现读 store，没有缓存会话态）。
 *
 * ## 检查态
 *
 * 与「显示荷载」组同一约定：`checked()` 表达当前开关，`run` 只翻转它；
 * 标题永远是工具名（「捕捉」「网格」…），不把 on/off 写进标题——按钮宽度
 * 恒定，切语言/状态不跳位。
 */

import { t } from './i18n.js'
import { SNAP_GEOMETRY_KINDS, SNAP_RADIUS_PRESETS } from './snap-source.js'

/** 捕捉组挂在「建模」页签。 */
export const SNAP_COMMAND_TAB = 'model'

/** 组 id（稳定，不翻译；组标题按语言现取）。 */
export const SNAP_COMMAND_GROUP = 'snap'

/** 24×24 Inline SVG（与建模/视图组同一套 `currentColor` 描边画法）。 */
const svg = (body) =>
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  `stroke-linejoin="round" aria-hidden="true">${body}</svg>`

const ICONS = {
  // 准星：捕捉的通用记号。
  snap: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/>'),
  grid: svg('<path d="M3 3h18v18H3z"/><path d="M9 3v18M15 3v18M3 9h18M3 15h18"/>'),
  endpoint: svg('<path d="M4 20L20 4"/><rect x="2" y="18" width="4" height="4"/>'
    + '<rect x="18" y="2" width="4" height="4"/>'),
  node: svg('<circle cx="12" cy="12" r="3"/><path d="M12 3v6M12 15v6M3 12h6M15 12h6"/>'),
  midpoint: svg('<path d="M3 12h18"/><path d="M9 9l3 3-3 3M15 9l-3 3 3 3"/>'),
  radius: svg('<circle cx="12" cy="12" r="8"/><path d="M12 12l5-5"/><path d="M12 4v2M20 12h-2"/>'),
}

/** 逐类型开关的静态描述（标题/名词都是词条 key，渲染时现取）。 */
const KIND_COMMANDS = Object.freeze([
  {
    kind: 'endpoint',
    id: 'struct.model.snap-endpoint',
    order: 72,
    labelKey: 'struct.model.snap.endpoint',
    nounKey: 'struct.view.noun.snapEndpoint',
    icon: ICONS.endpoint,
  },
  {
    kind: 'node',
    id: 'struct.model.snap-node',
    order: 73,
    labelKey: 'struct.model.snap.node',
    nounKey: 'struct.view.noun.snapNode',
    icon: ICONS.node,
  },
  {
    kind: 'midpoint',
    id: 'struct.model.snap-midpoint',
    order: 74,
    labelKey: 'struct.model.snap.midpoint',
    nounKey: 'struct.view.noun.snapMidpoint',
    icon: ICONS.midpoint,
  },
])

/**
 * 半径下拉的候选项：三档预设 + 当前值（若当前值不在预设里）。
 *
 * 为什么带当前值：旧偏好可能存着 15 / 30（内核允许 5–30 的任意值），下拉
 * 若不包含当前值，按钮会显示空白，用户以为设置丢了。
 *
 * @param {number} current
 * @returns {{value:string, label:string}[]}
 */
function radiusChoices(current) {
  const values = SNAP_RADIUS_PRESETS.includes(current)
    ? [...SNAP_RADIUS_PRESETS]
    : [...SNAP_RADIUS_PRESETS, current].sort((left, right) => left - right)
  return values.map((radius) => ({ value: String(radius), label: `${radius} px` }))
}

/**
 * 生成「建模 → 捕捉」组的命令（1 个总开关 + 1 个网格开关 + 3 个类型开关 +
 * 1 个半径下拉）。
 *
 * @param {{
 *   store: object,
 *   report?: (message: string) => void,
 *   api?: {shell?: {ribbon?: {refresh?: () => void}}},
 * }} options
 * @returns {object[]} bio-ui 的 `RibbonCommand` 数组
 */
export function createSnapCommands({ store, report = () => {}, api } = {}) {
  if (store === null || typeof store !== 'object') {
    throw new Error('createSnapCommands 需要结构数据层 store（读写捕捉偏好）')
  }

  const say = (message) => {
    report(message)
    return message
  }

  /** 功能区是可选平台能力：没有它只是勾选态不刷新，不影响 store / 视口。 */
  const refreshRibbon = () => {
    try {
      api?.shell?.ribbon?.refresh?.()
    } catch (error) {
      console.warn('[bio-plugin-struct] 刷新功能区失败', error)
    }
  }

  const groupLabel = () => t('struct.group.snap')
  const base = (id, order, icon) => ({
    id,
    tab: SNAP_COMMAND_TAB,
    group: SNAP_COMMAND_GROUP,
    groupLabel,
    order,
    size: 'small',
    icon,
  })

  /** 当前逐类型开关集合（store 是真相源；坏值按"全部开启"防御）。 */
  const activeKinds = () =>
    Array.isArray(store.snapKinds) ? store.snapKinds : [...SNAP_GEOMETRY_KINDS]

  const enabledCommand = {
    ...base('struct.model.snap', 70, ICONS.snap),
    title: () => t('struct.model.snap'),
    checked: () => store.snapEnabled === true,
    run() {
      const next = store.snapEnabled !== true
      if (typeof store.setSnapEnabled === 'function') store.setSnapEnabled(next)
      refreshRibbon()
      // 回执读 store 的生效值：旧 store 替身没有 setter 时，不能对用户谎称
      // "已开启"。
      if (store.snapEnabled === true) {
        return say(t('struct.model.snap.enabled', { radius: String(store.snapRadius) }))
      }
      return say(t('struct.model.snap.disabled'))
    },
  }

  const gridCommand = {
    ...base('struct.model.snap-grid', 71, ICONS.grid),
    title: () => t('struct.model.snap.grid'),
    checked: () => store.snapGrid === true,
    run() {
      const next = store.snapGrid !== true
      if (typeof store.setSnapGrid === 'function') store.setSnapGrid(next)
      refreshRibbon()
      const shown = store.snapGrid === true
      return say(
        t(shown ? 'struct.view.toggle.shown' : 'struct.view.toggle.hidden', {
          label: t('struct.view.noun.snapGrid'),
        }),
      )
    },
  }

  const kindCommands = KIND_COMMANDS.map((entry) => ({
    ...base(entry.id, entry.order, entry.icon),
    title: () => t(entry.labelKey),
    checked: () => activeKinds().includes(entry.kind),
    run() {
      if (typeof store.toggleSnapKind === 'function') store.toggleSnapKind(entry.kind)
      refreshRibbon()
      const shown = activeKinds().includes(entry.kind)
      return say(
        t(shown ? 'struct.view.toggle.shown' : 'struct.view.toggle.hidden', {
          label: t(entry.nounKey),
        }),
      )
    },
  }))

  const radiusCommand = {
    ...base('struct.model.snap-radius', 75, ICONS.radius),
    kind: 'dropdown',
    // 标题显示当前半径（tooltip 由 bio-ui 拼成「半径：10 px（当前：10 px）」，
    // 这里刻意写全，因为小按钮没有其它地方显示数值）。
    title: () => t('struct.model.snap.radius', { radius: String(store.snapRadius) }),
    options: () => radiusChoices(store.snapRadius),
    selected: () => String(store.snapRadius),
    select(value) {
      const radius = Number(value)
      if (!Number.isInteger(radius)) return undefined
      if (typeof store.setSnapRadius !== 'function') return undefined
      if (store.setSnapRadius(radius) === false) return undefined
      refreshRibbon()
      return say(t('struct.model.snap.radiusChanged', { radius: String(store.snapRadius) }))
    },
  }

  return [enabledCommand, gridCommand, ...kindCommands, radiusCommand]
}
