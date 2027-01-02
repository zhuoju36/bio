import { t } from './i18n.js'
/**
 * 荷载显示**按样式（pattern）展开**的纯逻辑（不 import three、不碰 DOM）。
 *
 * ## 为什么从「工况」换成「样式」
 *
 * 用户原话（2026-12）：「显示荷载改为显示样式的荷载，不显示工况荷载，把选择
 * 工况的下拉菜单改掉」。工况是"哪些样式按什么系数组合"，它属于**结果/分析**
 * 口径；画布要看的是"这条荷载样式里到底有哪些荷载行"。所以荷载层不再展开
 * 工况/组合，也不乘任何引用系数：一条样式 → 它自己的 `loads[]`，系数恒为 1。
 *
 * ## 选择语义（与工作台的逐字契约）
 *
 * - `number`：显示该样式下的全部荷载行；
 * - `'all'`：显示文档里**全部样式**的荷载行；
 * - `null`：还没收到工作台事件 —— 按用户要求**默认第一个样式**。
 *
 * 工作台派发 `bio:struct-load-display-pattern`，`detail = { patternId }`：
 * - `patternId: number` → 选中的样式；
 * - `patternId: null` → **全部样式**（这是与工作台约定的 null 语义，不是关闭；
 *   "关闭"仍由三个分类开关各自表达）。
 *
 * 为什么不复用 `expandCaseLoads`：那个函数保留给**结果层**（内力图的跨间
 * 线荷载 / 自重系数），那里工况与组合系数仍然有物理意义；两条语义不能混。
 *
 * ## 畸形输入
 *
 * 文档 / 样式 / 荷载行都可能来自宿主或 AI，坏条目一律跳过或返回可显示的
 * `error`，不抛异常。`entries` 里保留 `patternId / patternName`，界面要能说清
 * "这条荷载属于哪个样式"。
 */

/** 跨插件事件名（**逐字契约**，不得改名）。 */
export const LOAD_DISPLAY_PATTERN_EVENT = 'bio:struct-load-display-pattern'

/** 选择全部样式时的哨兵值（与 `null` = 未收到事件、默认第一个样式区分开）。 */
export const LOAD_PATTERN_ALL = 'all'

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function positiveId(value) {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : null
}

/** 样式自带的种类名（用于下拉标签）；未知/缺失回落到 `''`。 */
export function loadPatternKindOf(pattern) {
  return typeof pattern?.kind === 'string' ? pattern.kind : ''
}

/**
 * 文档里合法的荷载样式（按文档顺序、id 去重）。
 *
 * 坏条目（非对象 / id 不是正整数）跳过：没有稳定 id 的样式无法被选择，
 * 画出来也点不到。荷载行只保留对象条目，坐标 / 数值合法性由具体绘制层兜底。
 *
 * @param {object|null|undefined} document
 * @returns {{id:number, name:string, kind:string, loads:object[], selfWeightMultiplier:number}[]}
 */
export function loadPatternsOf(document) {
  const patterns = []
  const seen = new Set()
  for (const raw of asArray(document?.patterns)) {
    if (raw === null || typeof raw !== 'object') continue
    const id = positiveId(raw.id)
    if (id === null || seen.has(id)) continue
    seen.add(id)
    patterns.push({
      id,
      name: typeof raw.name === 'string' ? raw.name : '',
      kind: loadPatternKindOf(raw),
      loads: asArray(raw.loads).filter((load) => load !== null && typeof load === 'object'),
      selfWeightMultiplier:
        typeof raw.selfWeightMultiplier === 'number' &&
        Number.isFinite(raw.selfWeightMultiplier) &&
        raw.selfWeightMultiplier > 0
          ? raw.selfWeightMultiplier
          : 0,
    })
  }
  return patterns
}

/**
 * 事件 `detail` → 选择值。
 *
 * 返回 `undefined` 表示**忽略这个事件**（不是对象 / 没有 `patternId` / 值非法）；
 * 这是和"合法的 null（全部样式）"区分开的关键。字符串数字也接受（宿主
 * 从 `<select>` 读出来常见字符串），但 `''` / `'x'` / `0` / 负数一律忽略。
 *
 * @param {unknown} detail `event.detail`
 * @returns {number|'all'|undefined}
 */
export function loadPatternSelectionFromEvent(detail) {
  if (detail === null || typeof detail !== 'object') return undefined
  if (!('patternId' in detail)) return undefined
  const raw = detail.patternId
  if (raw === null) return LOAD_PATTERN_ALL
  const id = positiveId(raw)
  return id === null ? undefined : id
}

/**
 * 归一化选择值：持久化 / store 里只允许 `number | 'all' | null`。
 *
 * @param {unknown} value
 * @returns {number|'all'|null}
 */
export function normalizeLoadPatternSelection(value) {
  if (value === LOAD_PATTERN_ALL) return LOAD_PATTERN_ALL
  const id = positiveId(value)
  return id === null ? null : id
}

/**
 * 把选择值解析成**实际可展开**的值：无效 id / `null` → 文档第一条样式。
 *
 * 注意 `'all'` 原样返回：它表示"全部样式"，不是"没有选择"。
 *
 * @param {object|null|undefined} document
 * @param {number|'all'|null|undefined} selection
 * @returns {number|'all'|null} 没有样式时为 null
 */
export function resolveLoadPatternSelection(document, selection) {
  const patterns = loadPatternsOf(document)
  if (selection === LOAD_PATTERN_ALL) return LOAD_PATTERN_ALL
  const id = positiveId(selection)
  if (id !== null && patterns.some((pattern) => pattern.id === id)) return id
  // 没收到事件 / 选中的样式被删掉了：回落到第一条（用户要求"默认第一个样式"）。
  return patterns.length > 0 ? patterns[0].id : null
}

/**
 * 展开荷载样式为可绘制的 `{ load, factor }` 列表。
 *
 * `factor` 恒为 1：样式不是工况，没有引用系数可乘。`selfWeightMultiplier`
 * 取所选样式之和（自重仍是体积力，由绘制层换算成箭头）。
 *
 * @param {object|null|undefined} document v7 文档
 * @param {number|'all'|null|undefined} selection
 * @returns {{
 *   kind:'pattern'|'all'|null,
 *   patternId:number|'all'|null,
 *   patternName:string,
 *   entries:{load:object, factor:number, patternId:number|null, patternName:string}[],
 *   selfWeightMultiplier:number,
 *   error:string|null,
 *   code:'document-missing'|'no-pattern'|'missing-pattern'|null
 * }}
 */
export function expandPatternLoads(document, selection) {
  const empty = {
    kind: null,
    patternId: null,
    patternName: '',
    entries: [],
    selfWeightMultiplier: 0,
    error: null,
    code: null,
  }
  if (document === null || typeof document !== 'object') {
    return {
      ...empty,
      error: t('struct.auto.ba4610400b'),
      code: 'document-missing',
    }
  }
  const patterns = loadPatternsOf(document)
  if (patterns.length === 0) {
    return {
      ...empty,
      error: t('struct.auto.5514b7a06a'),
      code: 'no-pattern',
    }
  }
  // 显式选了一个已不存在的样式：说清"选中的样式不在文档里"，不要静默改成第一条。
  const explicit = positiveId(selection)
  if (explicit !== null && !patterns.some((pattern) => pattern.id === explicit)) {
    return {
      ...empty,
      error: t('struct.auto.c6551f3679', { p0: explicit, p1: patterns
        .map((pattern) => (pattern.name === '' ? `#${pattern.id}` : pattern.name))
        .join(' / ') }),
      code: 'missing-pattern',
    }
  }
  const resolved = resolveLoadPatternSelection(document, selection)
  const selected =
    resolved === LOAD_PATTERN_ALL ? patterns : patterns.filter((pattern) => pattern.id === resolved)
  const entries = []
  let selfWeightMultiplier = 0
  for (const pattern of selected) {
    selfWeightMultiplier += pattern.selfWeightMultiplier
    for (const load of pattern.loads) {
      entries.push({ load, factor: 1, patternId: pattern.id, patternName: pattern.name })
    }
  }
  return {
    kind: resolved === LOAD_PATTERN_ALL ? 'all' : 'pattern',
    patternId: resolved,
    patternName:
      resolved === LOAD_PATTERN_ALL
        ? ''
        : (selected[0]?.name ?? ''),
    entries,
    selfWeightMultiplier,
    error: null,
    code: null,
  }
}

/**
 * 下拉候选项：`{ value: string, label }`（bio-ui 的 dropdown 用字符串 value）。
 *
 * 只列**文档里的样式**，不列工况 / 组合（用户要求把工况下拉改掉）。标签直接
 * 用样式名；没有名字时写 `#id`，避免出现一个点不到的空白项。
 *
 * @param {object|null|undefined} document
 * @returns {{value:string, label:string}[]}
 */
export function loadPatternChoices(document) {
  return loadPatternsOf(document).map((pattern) => ({
    value: String(pattern.id),
    label: pattern.name.trim() === '' ? `#${pattern.id}` : pattern.name,
  }))
}
