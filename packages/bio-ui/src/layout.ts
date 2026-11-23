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
  left: { min: 180, max: 420 },
  right: { min: 260, max: 460 },
  bottom: { min: 90, max: 360 },
} as const satisfies Record<ResizableSlotId, { min: number; max: number }>

/** 默认尺寸（px）：与设计稿 248 / 312 / 148 一致。 */
export const DEFAULT_SLOT_SIZES = {
  left: 248,
  right: 312,
  bottom: 148,
} as const satisfies Record<ResizableSlotId, number>

/**
 * 布局状态快照（不可变，变更时整体替换）。
 *
 * `collapsedSections` 是**堆叠槽位里的分区**（右栏默认：属性/分析/结果）的折叠状态。
 * 只记录折叠为 `true` 的键——键是分区 key（分组名，或未分组面板的面板 id），
 * 展开时直接删掉，持久化值因此只有用户真正折起来的几项。
 */
export interface SlotLayoutState {
  readonly left: number
  readonly right: number
  readonly bottom: number
  readonly collapsed: Readonly<Record<ResizableSlotId, boolean>>
  readonly collapsedSections: Readonly<Record<string, boolean>>
  /**
   * 对话框位置/尺寸记忆：`id → 几何`。
   *
   * 与槽位尺寸存在**同一个** storage 对象里（同一个 key），因为两者都是
   * "窗口怎么摆"的状态；分成两个 key 时，清掉其中一个会让界面回到半默认态。
   * 没开过（或从没拖过）的 id 不出现——值越小越不容易被误读。
   */
  readonly dialogs: Readonly<Record<string, DialogGeometry>>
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
   * 记住某个对话框的位置/尺寸。
   *
   * 与 `setSize` 一样**畸形输入不抛错**：`id` 为空、几何含非有限值、
   * 宽高非正时告警并忽略，而不是让拖动把整个布局写坏。
   */
  setDialogGeometry(id: string, geometry: DialogGeometry): void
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
    dialogs: {},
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
    warn(`[bio-ui] 布局持久化值不是合法 JSON，已忽略：${raw.slice(0, 120)}`)
    return defaultLayoutState()
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    warn('[bio-ui] 布局持久化值不是对象，已忽略')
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
      warn(`[bio-ui] 布局字段 ${slot} 不是有限数字，已用默认值 ${DEFAULT_SLOT_SIZES[slot]}`)
      return DEFAULT_SLOT_SIZES[slot]
    }
    return clampSlotSize(slot, value)
  }

  const readCollapsed = (slot: ResizableSlotId): boolean => {
    const value = collapsedRecord[slot]
    if (value === undefined) return false
    if (typeof value !== 'boolean') {
      warn(`[bio-ui] 折叠字段 ${slot} 不是布尔值，已按展开处理`)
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
      warn('[bio-ui] 分区折叠字段 collapsedSections 不是对象，已忽略')
      return {}
    }
    const result: Record<string, boolean> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (key.trim() === '') {
        warn('[bio-ui] 分区折叠字段含空分区名，已忽略')
        continue
      }
      if (typeof entry !== 'boolean') {
        warn(`[bio-ui] 分区 ${key} 的折叠状态不是布尔值，已按展开处理`)
        continue
      }
      if (entry) result[key] = true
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
      warn('[bio-ui] 对话框几何字段 dialogs 不是对象，已忽略')
      return {}
    }
    const result: Record<string, DialogGeometry> = {}
    for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
      if (id.trim() === '') {
        warn('[bio-ui] 对话框几何含空 id，已忽略')
        continue
      }
      const geometry = readDialogGeometry(entry)
      if (geometry === null) {
        warn(
          `[bio-ui] 对话框 ${id} 的几何无效（需要有限的 left/top 与正的 width/height），已忽略`,
        )
        continue
      }
      result[id] = geometry
    }
    return result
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
    dialogs: readDialogs(),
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
      warn(`[bio-ui] 布局无法持久化（${String(error)}），本次变更只在当前会话有效`)
    }
  }

  const commit = (next: SlotLayoutState): void => {
    current = next
    persist()
    for (const listener of [...listeners]) {
      try {
        listener(current)
      } catch (error) {
        console.error('[bio-ui] 布局监听器失败', error)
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
        warn(`[bio-ui] 忽略非有限的 ${slot} 尺寸：${String(size)}`)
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
        warn('[bio-ui] 分区 key 不能为空，忽略折叠变更')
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

    setDialogGeometry(id, geometry) {
      if (typeof id !== 'string' || id.trim() === '') {
        warn('[bio-ui] 对话框 id 不能为空，忽略几何变更')
        return
      }
      const normalized = readDialogGeometry(geometry)
      if (normalized === null) {
        warn(
          `[bio-ui] 对话框 ${id} 的几何无效（需要有限的 left/top 与正的 width/height），忽略`,
        )
        return
      }
      const previous = current.dialogs[id]
      if (
        previous !== undefined &&
        previous.left === normalized.left &&
        previous.top === normalized.top &&
        previous.width === normalized.width &&
        previous.height === normalized.height
      ) {
        return
      }
      commit({ ...current, dialogs: { ...current.dialogs, [id]: normalized } })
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
    warn(`[bio-ui] 布局读取失败（${String(error)}），使用默认布局`)
    return null
  }
}
