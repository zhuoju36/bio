/**
 * 三栏 + 底栏的尺寸状态：默认值、拖拽范围、折叠状态与持久化。
 *
 * 之所以单独一层而不是直接写在 `shell.ts` 里：
 *
 *  1. 尺寸/折叠是**纯状态机**，可以用内存替身测持久化与边界，不需要浏览器；
 *  2. 外壳只负责把状态映射到 CSS 变量与 `is-hidden` 类，映射错了是 DOM 问题，
 *     状态错了是逻辑问题——分开才能定位。
 *
 * 持久化的 key 带版本前缀（`bio-ui.layout.v1`）：布局字段将来会变，
 * 版本前缀让"旧值读不动"时可以直接忽略，而不是解析出一堆 NaN。
 */

import { t } from './i18n.ts'

/** 可以拖拽尺寸、可以折叠的槽位。 */
export type ResizableSlotId = 'left' | 'right' | 'bottom'

/** 持久化 key（带版本前缀）。 */
export const LAYOUT_STORAGE_KEY = 'bio-ui.layout.v1'

/**
 * 对话框的位置/尺寸（CSS px）。
 *
 * `left`/`top` 允许为负：用户可以把窗口拖到只露出标题栏（非模态窗口要能
 * 让出画布）。`width`/`height` 必须为正，解析时夹到 {@link DIALOG_MIN_SIZE}。
 */
export interface DialogGeometry {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
  /**
   * 高度是否"由内容决定"。
   *
   * 对话框高度改成 auto 后，拖动/关闭时仍要把几何写进同一个 layout key；
   * 如果只存一个 height，下次打开会把"上次渲染偶然得到的高度"当成用户
   * 手动拖出的固定高度，窗口再也不会随内容伸缩。这个标记让下次打开继续
   * 走 auto；只有**用户显式给过高度**（或旧版本遗留的固定尺寸）才在打开时
   * 钉住 height。
   */
  readonly autoHeight?: boolean
}

/**
 * 对话框最小尺寸（px）。
 *
 * 比这个更小的"窗口"既放不下左右两栏的表单，也没法再拖回来；
 * 用户在窄视口里拖到极限时，宁可让窗口占满视口，也不记一个 80px 的宽度。
 */
export const DIALOG_MIN_SIZE = { width: 200, height: 160 } as const

/** 拖拽范围（px）。 */
export const SLOT_SIZE_LIMITS = {
  left: { min: 240, max: 360 },
  right: { min: 260, max: 460 },
  bottom: { min: 90, max: 360 },
} as const satisfies Record<ResizableSlotId, { min: number; max: number }>

/** 默认尺寸（px）：左栏按 P227 项目浏览器取 280，右/底沿用设计稿 312 / 148。 */
export const DEFAULT_SLOT_SIZES = {
  left: 280,
  right: 312,
  bottom: 148,
} as const satisfies Record<ResizableSlotId, number>

/**
 * 堆叠槽位里**非最后一段**的高度范围（px）。
 *
 * 与栏宽一样，尺寸来自鼠标坐标与持久化值，必须夹取：
 *
 *  - 下限 80：再矮就只剩标题行，拖拽手感像“拖没了”；
 *  - 上限 4000：**只是持久化护栏**，避免一个越界值让整条右栏永远只在滚动。
 *    拖拽/键盘的真实上限由**其它段当前实际高度 + 分隔条**决定（见 `shell.ts`
 *    的 `clampSectionHeightForSlot`），所以不能写死成“单段再高没有意义”的
 *    800：其它段折叠后，一段可以合理拉到整条右栏的高度。
 */
export const STACK_SECTION_SIZE_LIMITS = { min: 80, max: 4000 } as const

/**
 * 分段默认高度（px），按**分区 key** 查：属性表单行多，给得比分析高。
 *
 * key 的口径与 `collapsedSections` 完全一致：分组名（`properties` /
 * `analysis`），或未分组面板的面板 id。没有列出的 key 用
 * {@link DEFAULT_STACK_SECTION_HEIGHT}——外壳不该硬编码插件清单。
 */
export const DEFAULT_STACK_SECTION_HEIGHTS: Readonly<Record<string, number>> = {
  properties: 260,
  analysis: 220,
}

/** 未登记分区的默认高度（px）。与“分析”一致：普通面板按一屏 6–8 行估。 */
export const DEFAULT_STACK_SECTION_HEIGHT = 220

/**
 * 最后一段（`is-grow`）**展开时**的最小高度（px）。
 *
 * 拖动相邻分隔条时，外壳给下方 grow 段保留这个高度：窗口再矮也不会把最后
 * 一段压成 0（那等于内容消失且没有任何滚动补偿）。固定段总高超过可用高度时，
 * 由 stack body 整体滚动兜底（见 `styles.ts` 的 `.bio-slot.is-stack`）。
 *
 * 例外：grow 段**折叠**时只剩标题行（约 28px），此时不再扣这个保底——
 * 否则“其它面板都折叠”仍被扣 120，目标段永远拉不到底（见 `shell.ts` 的
 * `clampSectionHeightForSlot`）。
 */
export const STACK_GROW_MIN_HEIGHT = 120

/** 一个分区 key 的默认高度（px）；未知 key 用通用默认值。 */
export function defaultStackSectionHeight(key: string): number {
  return DEFAULT_STACK_SECTION_HEIGHTS[key] ?? DEFAULT_STACK_SECTION_HEIGHT
}

/**
 * 夹到分区高度的合法区间。
 *
 * 非有限值退回通用默认值（与 {@link clampSlotSize} 同口径）：尺寸来自鼠标
 * 坐标与用户配置，畸形输入不该让界面炸掉。调用方（`setSectionHeight` /
 * 解析持久化值）会先拒绝非数字，这里只是兜底。
 */
export function clampStackSectionHeight(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_STACK_SECTION_HEIGHT
  }
  return Math.min(
    STACK_SECTION_SIZE_LIMITS.max,
    Math.max(STACK_SECTION_SIZE_LIMITS.min, Math.round(value)),
  )
}

/**
 * 功能区（Ribbon）的持久化状态。
 *
 * `tab` 是**选项卡 id**（`model` / `define` / …，见 `ribbon.ts` 的
 * `PLATFORM_RIBBON_TABS`）。空串表示"还没选过"，
 * 由功能区自己退回 `defaultTab` 或第一个选项卡——布局层不该硬编码选项卡清单，
 * 否则插件新增选项卡就得改布局解析。
 *
 * 与槽位尺寸存在**同一个** storage 对象里：它们都是"窗口怎么摆"的状态，
 * 分成两个 key 时，清掉其中一个会让界面回到半默认态。
 */
export interface RibbonLayoutState {
  readonly tab: string
  readonly collapsed: boolean
}

/**
 * 布局状态快照（不可变，变更时整体替换）。
 *
 * `collapsedSections` 是**堆叠槽位里的分区**（右栏默认：属性/分析/结果）的折叠状态。
 * 只记录折叠为 `true` 的键——键是分区 key（分组名，或未分组面板的面板 id），
 * 展开时直接删掉，持久化值因此只有用户真正折起来的几项。
 *
 * `stackHeights` 是同一批分区的**显式高度**（px）。语义与折叠相反：只记录
 * 用户拖拽过的值；没记录的 key 由外壳按 `DEFAULT_STACK_SECTION_HEIGHTS` 取值。
 * 高度不随内容变化——这是“右栏不跳动”的根：段高度由状态决定，内容多了只在
 * 段 body 里滚动。最后一段（`is-grow`）不吃显式高度，它拿剩余空间。
 */
export interface SlotLayoutState {
  readonly left: number
  readonly right: number
  readonly bottom: number
  readonly collapsed: Readonly<Record<ResizableSlotId, boolean>>
  readonly collapsedSections: Readonly<Record<string, boolean>>
  /** 堆叠分区显式高度：分区 key → px。默认 `{}`（未拖过）。 */
  readonly stackHeights: Readonly<Record<string, number>>
  /**
   * 对话框位置/尺寸记忆：`id → 几何`。
   *
   * 与槽位尺寸存在**同一个** storage 对象里（同一个 key），因为两者都是
   * "窗口怎么摆"的状态；分成两个 key 时，清掉其中一个会让界面回到半默认态。
   * 没开过（或从没拖过）的 id 不出现——值越小越不容易被误读。
   */
  readonly dialogs: Readonly<Record<string, DialogGeometry>>
  /** 功能区选项卡/折叠状态。 */
  readonly ribbon: RibbonLayoutState
}

/**
 * 持久化替身。
 *
 * 只依赖 `get`/`set` 两个方法：浏览器里是 `localStorage` 的包装，
 * 测试里是 `Map`。外壳不直接碰 `localStorage`——Node 里没有它，
 * 而且直接碰会让"持久化失败（隐私模式/配额）"变成启动崩溃。
 */
export interface ShellLayoutStore {
  get(key: string): string | null
  set(key: string, value: string): void
}

/** {@link createShellLayout} 的选项。 */
export interface ShellLayoutOptions {
  /** 持久化替身；缺省为内存替身（刷新即丢，但不会抛错）。 */
  readonly store?: ShellLayoutStore
  /** 持久化 key；默认 {@link LAYOUT_STORAGE_KEY}。 */
  readonly key?: string
  /** 告警回调（默认 `console.warn`）。 */
  readonly warn?: (message: string) => void
}

/** 布局变更监听。 */
export type LayoutListener = (state: SlotLayoutState) => void

/** 布局状态机。 */
export interface ShellLayout {
  /** 当前状态快照。 */
  readonly state: SlotLayoutState
  /** 实际使用的持久化 key。 */
  readonly storageKey: string
  /** 设置宽度/高度（会夹到合法区间，非有限值忽略）。 */
  setSize(slot: ResizableSlotId, size: number): void
  /** 设置折叠状态。 */
  setCollapsed(slot: ResizableSlotId, collapsed: boolean): void
  /** 翻转折叠状态，返回新状态。 */
  toggle(slot: ResizableSlotId): boolean
  /**
   * 设置堆叠槽位里某个分区的折叠状态。
   *
   * `section` 是分区 key（分组名或未分组面板 id）；空名忽略并告警，
   * 因为分区 key 来自插件，畸形值不该让界面炸掉。
   */
  setSectionCollapsed(section: string, collapsed: boolean): void
  /** 翻转分区折叠状态，返回新状态。 */
  toggleSection(section: string): boolean
  /**
   * 设置堆叠分区的高度（px）。
   *
   * 只允许非最后一段调用：最后一段是 `is-grow`，高度由剩余空间决定。
   * 与其它写入一样**畸形输入不抛错**：空 key、非有限值告警并忽略；合法值
   * 夹到 {@link STACK_SECTION_SIZE_LIMITS} 并取整。相同值不重复通知。
   */
  setSectionHeight(section: string, height: number): void
  /**
   * 记住某个对话框的位置/尺寸。
   *
   * 与 `setSize` 一样**畸形输入不抛错**：`id` 为空、几何含非有限值、
   * 宽高非正时告警并忽略，而不是让拖动把整个布局写坏。
   */
  setDialogGeometry(id: string, geometry: DialogGeometry): void
  /**
   * 设置功能区选项卡/折叠状态。
   *
   * 与槽位尺寸、对话框几何写进**同一个**持久化对象：功能区是布局的一行，
   * 刷新后应当和栏宽一起恢复，而不是回到默认选项卡。
   * 畸形输入（不是对象、`tab` 不是字符串、`collapsed` 不是布尔）逐项告警并
   * 保留旧值，不抛错——布局状态来自存储，坏值不该让界面起不来。
   */
  setRibbonState(state: RibbonLayoutState): void
  /** 订阅变更，返回注销函数。 */
  subscribe(listener: LayoutListener): () => void
}

/** 新建状态快照。 */
export function defaultLayoutState(): SlotLayoutState {
  return {
    left: DEFAULT_SLOT_SIZES.left,
    right: DEFAULT_SLOT_SIZES.right,
    bottom: DEFAULT_SLOT_SIZES.bottom,
    collapsed: { left: false, right: false, bottom: false },
    collapsedSections: {},
    stackHeights: {},
    dialogs: {},
    ribbon: { tab: '', collapsed: false },
  }
}

/**
 * 夹到合法区间。
 *
 * 非有限值（`NaN` / `Infinity`）返回默认值而不是抛错：
 * 尺寸来自鼠标坐标与用户配置，畸形输入不该让界面炸掉。
 */
export function clampSlotSize(slot: ResizableSlotId, value: number): number {
  const limits = SLOT_SIZE_LIMITS[slot]
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_SLOT_SIZES[slot]
  return Math.min(limits.max, Math.max(limits.min, Math.round(value)))
}

/**
 * 读取一个对话框几何。
 *
 * 与其它 `parse*` 一样对畸形输入**返回 `null` 而不是抛错**：调用方告警后
 * 忽略这一项，其它对话框和布局字段照常恢复。`left`/`top` 允许为负（窗口
 * 可以贴边/部分出界），`width`/`height` 必须有限且为正，否则这一项不可信。
 */
function readDialogGeometry(value: unknown): DialogGeometry | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const left = record['left']
  const top = record['top']
  const width = record['width']
  const height = record['height']
  if (!isFiniteNumber(left) || !isFiniteNumber(top)) return null
  if (!isFiniteNumber(width) || !isFiniteNumber(height)) return null
  if (width <= 0 || height <= 0) return null
  return {
    left: Math.round(left),
    top: Math.round(top),
    width: Math.max(DIALOG_MIN_SIZE.width, Math.round(width)),
    height: Math.max(DIALOG_MIN_SIZE.height, Math.round(height)),
    ...(record['autoHeight'] === true ? { autoHeight: true } : {}),
  }
}

/** `typeof number` + 有限性检查；`NaN`/`Infinity` 都不算数。 */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 解析持久化值。
 *
 * 契约跟 `validate*` 一样：**畸形输入报问题并继续**——读到坏值就退回默认布局，
 * 而不是让整个应用起不来（用户会以为"清缓存才能用"）。
 */
export function parseLayoutState(
  raw: string | null,
  warn: (message: string) => void = (message) => console.warn(message),
): SlotLayoutState {
  if (raw === null || raw === '') return defaultLayoutState()

  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    warn(t('bio-ui.layout.1', { p0: String(raw.slice(0, 120)) }))
    return defaultLayoutState()
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    warn(t('bio-ui.layout.2'))
    return defaultLayoutState()
  }

  const record = parsed as Record<string, unknown>
  const collapsedValue = record['collapsed']
  const collapsedRecord =
    typeof collapsedValue === 'object' && collapsedValue !== null && !Array.isArray(collapsedValue)
      ? (collapsedValue as Record<string, unknown>)
      : {}

  const readSize = (slot: ResizableSlotId): number => {
    const value = record[slot]
    if (value === undefined) return DEFAULT_SLOT_SIZES[slot]
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      warn(t('bio-ui.layout.3', { p0: String(slot), p1: String(DEFAULT_SLOT_SIZES[slot]) }))
      return DEFAULT_SLOT_SIZES[slot]
    }
    return clampSlotSize(slot, value)
  }

  const readCollapsed = (slot: ResizableSlotId): boolean => {
    const value = collapsedRecord[slot]
    if (value === undefined) return false
    if (typeof value !== 'boolean') {
      warn(t('bio-ui.layout.4', { p0: String(slot) }))
      return false
    }
    return value
  }

  /**
   * 分区折叠状态：只保留 `true`。
   *
   * 与其它字段一样**畸形输入报问题并继续**：值不是对象就当没存过；
   * 单个分区值不是布尔就跳过该项，不影响其它分区和其它布局字段。
   */
  const readCollapsedSections = (): Record<string, boolean> => {
    const value = record['collapsedSections']
    if (value === undefined) return {}
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      warn(t('bio-ui.layout.5'))
      return {}
    }
    const result: Record<string, boolean> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (key.trim() === '') {
        warn(t('bio-ui.layout.6'))
        continue
      }
      if (typeof entry !== 'boolean') {
        warn(t('bio-ui.layout.7', { p0: String(key) }))
        continue
      }
      if (entry) result[key] = true
    }
    return result
  }

  /**
   * 分区高度：与折叠状态同一个 storage 对象、同一套 key 口径。
   *
   * 只保留用户真正拖过的 key。坏项逐条告警跳过（“坏值告警忽略”）：单个
   * 分区的坏高度不该连累其它分区，更不该让整个布局退回默认——用户会以为
   * “清了缓存才能用”。合法值照样夹到合法区间并取整。
   */
  const readStackHeights = (): Record<string, number> => {
    const value = record['stackHeights']
    if (value === undefined) return {}
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      warn(t('bio-ui.layout.24'))
      return {}
    }
    const result: Record<string, number> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (key.trim() === '') {
        warn(t('bio-ui.layout.25'))
        continue
      }
      if (!isFiniteNumber(entry)) {
        warn(t('bio-ui.layout.26', { p0: String(key) }))
        continue
      }
      result[key] = clampStackSectionHeight(entry)
    }
    return result
  }

  /**
   * 对话框位置/尺寸：与槽位尺寸同一次提交、同一个持久化对象。
   *
   * 只记录"用户摆过"的窗口；解析时坏项逐条告警跳过，不影响其它窗口。
   */
  const readDialogs = (): Record<string, DialogGeometry> => {
    const value = record['dialogs']
    if (value === undefined) return {}
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      warn(t('bio-ui.layout.8'))
      return {}
    }
    const result: Record<string, DialogGeometry> = {}
    for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
      if (id.trim() === '') {
        warn(t('bio-ui.layout.9'))
        continue
      }
      const geometry = readDialogGeometry(entry)
      if (geometry === null) {
        warn(
          t('bio-ui.layout.10', { p0: String(id) }),
        )
        continue
      }
      result[id] = geometry
    }
    return result
  }

  /**
   * 功能区状态：与槽位尺寸同一次提交、同一个持久化对象。
   *
   * 坏值逐项告警后回退到默认（空选项卡 → 由功能区自己选第一个），
   * 而不是让整个布局解析失败——用户最多丢一次折叠状态，不该丢所有栏宽。
   */
  const readRibbon = (): RibbonLayoutState => {
    const fallback: RibbonLayoutState = { tab: '', collapsed: false }
    const value = record['ribbon']
    if (value === undefined) return fallback
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      warn(t('bio-ui.layout.11'))
      return fallback
    }
    const ribbonRecord = value as Record<string, unknown>
    const tabValue = ribbonRecord['tab']
    let tab = ''
    if (tabValue !== undefined) {
      if (typeof tabValue === 'string') tab = tabValue
      else warn(t('bio-ui.layout.12'))
    }
    const collapsedValue = ribbonRecord['collapsed']
    let collapsed = false
    if (collapsedValue !== undefined) {
      if (typeof collapsedValue === 'boolean') collapsed = collapsedValue
      else warn(t('bio-ui.layout.13'))
    }
    return { tab, collapsed }
  }

  return {
    left: readSize('left'),
    right: readSize('right'),
    bottom: readSize('bottom'),
    collapsed: {
      left: readCollapsed('left'),
      right: readCollapsed('right'),
      bottom: readCollapsed('bottom'),
    },
    collapsedSections: readCollapsedSections(),
    stackHeights: readStackHeights(),
    dialogs: readDialogs(),
    ribbon: readRibbon(),
  }
}

/**
 * `localStorage` 包装。
 *
 * 浏览器隐私模式/被禁用时访问 `localStorage` 本身就可能抛错，所以这里
 * **取不到就退化成内存替身**：外壳永远有一个可用的 store，不因持久化不可用
 * 而启动失败（代价只是刷新后回到默认布局，会通过 layout 的 warn 报告）。
 */
export function createLocalStorageLayoutStore(): ShellLayoutStore {
  let storage: Storage | undefined
  try {
    storage = globalThis.localStorage as Storage | undefined
  } catch {
    storage = undefined
  }
  if (storage === undefined) return createMemoryLayoutStore()

  const target = storage
  return {
    get: (key) => {
      try {
        return target.getItem(key)
      } catch {
        return null
      }
    },
    set: (key, value) => {
      // 配额/隐私模式下的抛错交给 createShellLayout 统一告警，不在这里吞掉
      target.setItem(key, value)
    },
  }
}

/** 内存替身：没有 localStorage（或它抛错）时的兜底，保证持久化接口始终可用。 */
export function createMemoryLayoutStore(): ShellLayoutStore {
  const values = new Map<string, string>()
  return {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value)
    },
  }
}

/**
 * 创建布局状态机。
 *
 * 变更顺序固定为「夹取 → 写回存储 → 通知监听者」：监听者读到的 `state`
 * 一定已经落盘，不会出现"界面动了但刷新丢掉"的错位。
 */
export function createShellLayout(options: ShellLayoutOptions = {}): ShellLayout {
  const store = options.store ?? createMemoryLayoutStore()
  const key = options.key ?? LAYOUT_STORAGE_KEY
  const warn = options.warn ?? ((message: string) => console.warn(message))
  const listeners = new Set<LayoutListener>()

  let current = parseLayoutState(safeGet(store, key, warn), warn)

  const persist = (): void => {
    try {
      store.set(key, JSON.stringify(current))
    } catch (error) {
      // 隐私模式 / 配额满：界面仍要能用，只是刷新后回到默认布局
      warn(t('bio-ui.layout.14', { p0: String(String(error)) }))
    }
  }

  const commit = (next: SlotLayoutState): void => {
    current = next
    persist()
    for (const listener of [...listeners]) {
      try {
        listener(current)
      } catch (error) {
        console.error(t('bio-ui.layout.15'), error)
      }
    }
  }

  return {
    get state() {
      return current
    },

    storageKey: key,

    setSize(slot, size) {
      if (typeof size !== 'number' || !Number.isFinite(size)) {
        warn(t('bio-ui.layout.16', { p0: String(slot), p1: String(String(size)) }))
        return
      }
      const nextSize = clampSlotSize(slot, size)
      if (current[slot] === nextSize) return
      commit({ ...current, [slot]: nextSize })
    },

    setCollapsed(slot, collapsed) {
      if (current.collapsed[slot] === collapsed) return
      commit({ ...current, collapsed: { ...current.collapsed, [slot]: collapsed } })
    },

    toggle(slot) {
      const next = !current.collapsed[slot]
      this.setCollapsed(slot, next)
      return next
    },

    setSectionCollapsed(section, collapsed) {
      if (typeof section !== 'string' || section.trim() === '') {
        warn(t('bio-ui.layout.17'))
        return
      }
      const wasCollapsed = current.collapsedSections[section] === true
      if (wasCollapsed === collapsed) return
      const next: Record<string, boolean> = { ...current.collapsedSections }
      if (collapsed) next[section] = true
      else delete next[section]
      commit({ ...current, collapsedSections: next })
    },

    toggleSection(section) {
      const next = current.collapsedSections[section] !== true
      this.setSectionCollapsed(section, next)
      return next
    },

    setSectionHeight(section, height) {
      if (typeof section !== 'string' || section.trim() === '') {
        warn(t('bio-ui.layout.27'))
        return
      }
      if (typeof height !== 'number' || !Number.isFinite(height)) {
        warn(t('bio-ui.layout.28', { p0: String(section), p1: String(String(height)) }))
        return
      }
      const nextHeight = clampStackSectionHeight(height)
      if (current.stackHeights[section] === nextHeight) return
      commit({ ...current, stackHeights: { ...current.stackHeights, [section]: nextHeight } })
    },

    setDialogGeometry(id, geometry) {
      if (typeof id !== 'string' || id.trim() === '') {
        warn(t('bio-ui.layout.18'))
        return
      }
      const normalized = readDialogGeometry(geometry)
      if (normalized === null) {
        warn(
          t('bio-ui.layout.19', { p0: String(id) }),
        )
        return
      }
      const previous = current.dialogs[id]
      if (
        previous !== undefined &&
        previous.left === normalized.left &&
        previous.top === normalized.top &&
        previous.width === normalized.width &&
        previous.height === normalized.height &&
        (previous.autoHeight === true) === (normalized.autoHeight === true)
      ) {
        return
      }
      commit({ ...current, dialogs: { ...current.dialogs, [id]: normalized } })
    },

    setRibbonState(state) {
      // 参数来自浏览器/JS 调用，保留运行时检查：坏值不该把持久化写出半截对象
      const raw: unknown = state
      if (typeof raw !== 'object' || raw === null) {
        warn(t('bio-ui.layout.20'))
        return
      }
      const record = raw as Record<string, unknown>
      const tabValue = record['tab']
      const collapsedValue = record['collapsed']
      const tab = typeof tabValue === 'string' ? tabValue : current.ribbon.tab
      const collapsed =
        typeof collapsedValue === 'boolean' ? collapsedValue : current.ribbon.collapsed
      if (tabValue !== undefined && typeof tabValue !== 'string') {
        warn(t('bio-ui.layout.21'))
      }
      if (collapsedValue !== undefined && typeof collapsedValue !== 'boolean') {
        warn(t('bio-ui.layout.22'))
      }
      if (tab === current.ribbon.tab && collapsed === current.ribbon.collapsed) return
      commit({ ...current, ribbon: { tab, collapsed } })
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/** 读存储；存储本身抛错时按"没有值"处理。 */
function safeGet(
  store: ShellLayoutStore,
  key: string,
  warn: (message: string) => void,
): string | null {
  try {
    return store.get(key)
  } catch (error) {
    warn(t('bio-ui.layout.23', { p0: String(String(error)) }))
    return null
  }
}
