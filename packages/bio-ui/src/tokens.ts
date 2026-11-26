/**
 * 设计 token 的**单一来源**（P0）。
 *
 * 为什么要有这个文件：P0 之前所有颜色/尺寸都直接写在 `styles.ts` 与各插件的
 * 样式字符串里，同一个色值出现十几次；改一次主题要全仓搜索，且没人能回答
 * "设计稿里的 12.5px 到底对应哪个变量"。这里把**值**集中到一张表，
 * `styles.ts` 只负责引用 `var(--bio-*)`。
 *
 * 三条硬约束（P0 验收项）：
 *
 *  1. **不破坏既有 `--bio-*` 名称与取值**：`bg/panel/line/...` 15 个色值逐字
 *     不变，向下的插件样式（AI / files / workbench / CAD）继续生效；
 *  2. **只增不改**：新增 hover/active/focus-ring/overlay/disabled、间距、
 *     字号、控件高、圆角、动效，全部是新变量；没有改任何一个旧值；
 *  3. **禁止重复写值**：`tokensCss()` 用这张表生成 `.bio-root` 的变量声明，
 *     `styles.ts` 的规则里只允许出现 `var(--bio-*)` 与从不进 token 的
 *     结构性数值（宽高、z-index、grid 列数等）。
 *
 * 单位约定：
 *
 *  - 颜色值原样是 CSS 颜色字符串（hex / rgba）；`designTokens()` 返回的是
 *    **CSS 值**，不是数值——调用方直接拼进 `style`/CSS；
 *  - 间距、字号、控件高、圆角、动效都带单位（`px` / `ms`），因为 CSS 里
 *    `calc(var(--bio-space-2) * 2)` 与 `var(--bio-space-2) + 2px` 都依赖它。
 */

/** 语义色 token 的短名（完整变量名是 `--bio-${kebabCase(name)}`）。 */
export const COLOR_TOKEN_NAMES = [
  // ── 既有色板（P95 及以前，值必须逐字保持不变） ──────────────
  'bg',
  'panel',
  'line',
  'text',
  'muted',
  'accent',
  'accentDim',
  'warn',
  'error',
  'ok',
  'row',
  'rowAlt',
  'sel',
  'field',
  'bar',
  // ── 交互/层叠语义（P0 新增） ────────────────────────────────
  /** 悬停态底色：列表行、导航项、按钮。 */
  'hover',
  /** 按下/当前项底色；与 `sel` 同值，语义分开便于以后单独调。 */
  'active',
  /** 焦点环（主）：实心按钮、输入框 `:focus-visible`。 */
  'focusRing',
  /** 焦点环（弱）：输入框 `:focus` 的 2px 外圈。 */
  'focusRingSoft',
  /** 模态遮罩（设置抽屉）。 */
  'overlay',
  /** 禁用前景色；现有控件仍用 opacity 表达禁用，P1 原语再统一。 */
  'disabled',
  // ── 由既有样式抽出的派生色（P0 前散落在 `styles.ts`，值不变） ──
  /** 强调色描边（accent 与 accentDim 之间的一档）。 */
  'accentBorder',
  /** 强调色上的前景（实心按钮文字、勾选标记）。 */
  'onAccent',
  /** 强调色文字（激活标签、chip）。 */
  'accentText',
  /** 强调色文字（更亮一档，深色底上的激活项）。 */
  'accentTextStrong',
  /** 设置页头部/导航/底栏的表面色。 */
  'surface',
  /** 设置页卡片底色。 */
  'card',
  /** 输入/下拉控件的常态底。 */
  'controlBg',
  /** 次要文字（chip、说明）。 */
  'textDim',
  /** 错误提示文字（比 error 亮，保证暗底可读）。 */
  'errorText',
  /** 警告描边（配置覆盖标记）。 */
  'warnBorder',
  /** 描边悬停（比 line 亮一档）。 */
  'lineHover',
  /** 表格行分隔线（比 line 暗一档）。 */
  'tableLine',
  /** Toast 底色。 */
  'toastBg',
  /** 表格行悬停底色。 */
  'rowHover',
  /** 面板标题行悬停底色。 */
  'panelHover',
  /** chip 底色。 */
  'chipBg',
  /** 状态栏底色（比 bar 更深）。 */
  'statusBg',
  /** 常规投影。 */
  'shadow',
  /** 强投影（对话框/设置面板）。 */
  'shadowStrong',
] as const

/** 语义色 token 名。 */
export type ColorTokenName = (typeof COLOR_TOKEN_NAMES)[number]

/** 间距 token 名（`--bio-space-0` … `--bio-space-8`）。 */
export const SPACE_TOKEN_NAMES = ['0', '1', '2', '3', '4', '5', '6', '7', '8'] as const

/** 间距 token 名。 */
export type SpaceTokenName = (typeof SPACE_TOKEN_NAMES)[number]

/** 字号 token 名。 */
export const FONT_TOKEN_NAMES = ['xs', 'sm', 'md', 'lg', 'xl', 'xxl'] as const

/** 字号 token 名。 */
export type FontTokenName = (typeof FONT_TOKEN_NAMES)[number]

/** 控件高 token 名。 */
export const CONTROL_TOKEN_NAMES = ['sm', 'md', 'lg'] as const

/** 控件高 token 名。 */
export type ControlTokenName = (typeof CONTROL_TOKEN_NAMES)[number]

/** 圆角 token 名。 */
export const RADIUS_TOKEN_NAMES = ['sm', 'md', 'lg'] as const

/** 圆角 token 名。 */
export type RadiusTokenName = (typeof RADIUS_TOKEN_NAMES)[number]

/** 动效时长 token 名。 */
export const DURATION_TOKEN_NAMES = ['fast', 'base'] as const

/** 动效时长 token 名。 */
export type DurationTokenName = (typeof DURATION_TOKEN_NAMES)[number]

/**
 * 色值表。
 *
 * 前 15 个是 P0 之前就存在的 `--bio-*`，**值不允许改**：插件的样式字符串和
 * 用户已经看惯的深色主题都依赖它们。
 */
const COLORS: Readonly<Record<ColorTokenName, string>> = Object.freeze({
  bg: '#10151c',
  panel: '#161d26',
  line: '#26313d',
  text: '#d8e2ec',
  muted: '#7d8b9a',
  accent: '#4cc2ff',
  accentDim: '#1d4a63',
  warn: '#ffb454',
  error: '#ff6b6b',
  ok: '#5dd39e',
  row: '#141b23',
  rowAlt: '#121820',
  sel: '#17384a',
  field: '#0d1218',
  bar: '#0f1620',

  hover: '#121922',
  active: '#17384a',
  focusRing: 'rgba(76, 194, 255, 0.35)',
  focusRingSoft: 'rgba(76, 194, 255, 0.28)',
  overlay: 'rgba(8, 11, 15, 0.62)',
  disabled: '#4a5663',

  accentBorder: '#2a6a8c',
  onAccent: '#0b1117',
  accentText: '#bfe6ff',
  accentTextStrong: '#dff3ff',
  surface: '#131a22',
  card: '#111821',
  controlBg: '#121922',
  textDim: '#a9b8c6',
  errorText: '#ffd7d7',
  warnBorder: '#4a3a1c',
  lineHover: '#3a4b5c',
  tableLine: '#1b232d',
  toastBg: '#1a222c',
  rowHover: '#18222d',
  panelHover: '#141c25',
  chipBg: '#131c26',
  statusBg: '#0c1117',
  shadow: 'rgba(0, 0, 0, 0.35)',
  shadowStrong: 'rgba(0, 0, 0, 0.5)',
})

/**
 * 间距表。
 *
 * `0` 是 0，`1..7` 是任务书给的 4/8/12/16/24/32/40，`8` 补一档 48 用于
 * 大分区间距。没有把 4px 命名为 `space-0`：0 代表"没有间距"是通行的
 * 4/8 点栅格约定（Tailwind / Material 都如此），也避免 `gap: 0` 与
 * `gap: 4px` 抢同一个名字。
 */
const SPACE: Readonly<Record<SpaceTokenName, string>> = Object.freeze({
  '0': '0px',
  '1': '4px',
  '2': '8px',
  '3': '12px',
  '4': '16px',
  '5': '24px',
  '6': '32px',
  '7': '40px',
  '8': '48px',
})

/**
 * 字号表。
 *
 * 任务书给的是 11/12/12.5/14/16/20；前五个落在 xs…xl，20px 单独叫 `xxl`。
 * 12.5 是设计稿正文（`styles.ts` 的 `.bio-root` 就是 12.5px），保留小数。
 */
const FONT: Readonly<Record<FontTokenName, string>> = Object.freeze({
  xs: '11px',
  sm: '12px',
  md: '12.5px',
  lg: '14px',
  xl: '16px',
  xxl: '20px',
})

/** 控件高：小按钮 26 / 常规 30 / 输入与主按钮 32。 */
const CONTROL: Readonly<Record<ControlTokenName, string>> = Object.freeze({
  sm: '26px',
  md: '30px',
  lg: '32px',
})

/** 圆角：4 / 6 / 8。 */
const RADIUS: Readonly<Record<RadiusTokenName, string>> = Object.freeze({
  sm: '4px',
  md: '6px',
  lg: '8px',
})

/** 动效：快 120ms / 常规 180ms。 */
const DURATION: Readonly<Record<DurationTokenName, string>> = Object.freeze({
  fast: '120ms',
  base: '180ms',
})

/** `designTokens()` 的返回结构：按族分组，键名与 CSS 变量后缀一致。 */
export interface DesignTokens {
  readonly colors: Readonly<Record<ColorTokenName, string>>
  readonly space: Readonly<Record<SpaceTokenName, string>>
  readonly font: Readonly<Record<FontTokenName, string>>
  readonly control: Readonly<Record<ControlTokenName, string>>
  readonly radius: Readonly<Record<RadiusTokenName, string>>
  readonly duration: Readonly<Record<DurationTokenName, string>>
}

/**
 * 返回结构化 token（纯函数、无 DOM）。
 *
 * 测试用：不需要解析 CSS 字符串就能断言"某个 token 存在且等于某值"；
 * 后续 P1 原语也可以用 `designTokens().space['3']` 直接生成内联尺寸，
 * 而不是在组件里写魔法数字。
 *
 * 返回值已冻结：token 是常量，调用方不应改。对象本身每次新建（浅层），
 * 这样即使有人误改外层属性也不会污染模块级常量。
 */
export function designTokens(): DesignTokens {
  return {
    colors: COLORS,
    space: SPACE,
    font: FONT,
    control: CONTROL,
    radius: RADIUS,
    duration: DURATION,
  }
}

/** 把 `accentDim` / `rowAlt` 这类 camelCase 后缀转成 CSS 的 kebab-case。 */
function kebabCase(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
}

/** 生成一段 `--bio-*: <value>;` 声明（不含缩进与换行）。 */
function declarations(
  prefix: string,
  entries: Readonly<Record<string, string>>,
): string[] {
  return Object.entries(entries).map(
    ([name, value]) => `  --bio-${prefix}${kebabCase(name)}: ${value};`,
  )
}

/**
 * 生成 `.bio-root` 的 token 声明块。
 *
 * 只输出变量声明，不输出任何使用变量的规则——那些属于 `styles.ts`。
 * 选择器可覆盖：P0 只在 `.bio-root` 上挂；测试或未来多主题宿主可以把
 * 同一套 token 挂到别的根节点上，而值仍来自这一张表。
 */
export function tokensCss(selector = '.bio-root'): string {
  const lines: string[] = [`${selector} {`, '  /* colors (legacy palette) */']
  lines.push(...declarations('', COLORS))
  lines.push('  /* spacing (4/8 grid; 0 = none) */')
  lines.push(...declarations('space-', SPACE))
  lines.push('  /* font sizes */')
  lines.push(...declarations('font-', FONT))
  lines.push('  /* control heights */')
  lines.push(...declarations('control-', CONTROL))
  lines.push('  /* radii */')
  lines.push(...declarations('radius-', RADIUS))
  lines.push('  /* durations */')
  lines.push(...declarations('dur-', DURATION))
  lines.push('}')
  return lines.join('\n')
}
