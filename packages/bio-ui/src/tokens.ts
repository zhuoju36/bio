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
  // ── 三维视口浮层（Phase 4 色条 / 右键菜单） ──────────────────
  /** 竖直色条标题文字。 */
  'viewportLegendTitle',
  /** 竖直色条刻度文字（等宽数字）。 */
  'viewportLegendTick',
  /** 竖直色条脚注文字。 */
  'viewportLegendNote',
  /** 竖直色条描边。 */
  'viewportLegendBorder',
  /** 色条文字在三维画面上的描边阴影（深浅色不同）。 */
  'viewportLegendShadow',
  /** 默认顺序色阶低端（调用方未给 colorAt 时的兜底）。 */
  'viewportLegendRampLow',
  /** 默认顺序色阶中段。 */
  'viewportLegendRampMid',
  /** 默认顺序色阶高端。 */
  'viewportLegendRampHigh',
  /** 画布右键菜单底色。 */
  'viewportMenuBg',
  /** 画布右键菜单描边。 */
  'viewportMenuBorder',
  /** 画布右键菜单投影。 */
  'viewportMenuShadow',
  /** 画布右键菜单可用项文字。 */
  'viewportMenuItem',
  /** 画布右键菜单不可用项文字。 */
  'viewportMenuItemDisabled',
  /** 画布右键菜单悬停底色。 */
  'viewportMenuItemHover',
  // ── 三维视口问题清单（Phase 5：结构视口 .bio-viewport-notices） ──
  /** 问题清单条目文字。 */
  'viewportNoticeText',
  /** 问题清单条目底色。 */
  'viewportNoticeBg',
  /** 问题清单条目描边。 */
  'viewportNoticeBorder',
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

/**
 * 对话框尺寸 token 名。
 *
 * 目前只有内边距：对话框的高度/宽度已由 `dialog.ts` 的档位与内容自适应
 * 决定，唯一需要全局一致的是"四周留白"。单独给它一个 token，而不是让每个
 * 对话框自己写 `--bio-space-3`，是为了让文档、迁移子代理和 `check:styles`
 * 有同一个可引用的名字。
 */
export const DIALOG_TOKEN_NAMES = ['padding'] as const

/** 对话框尺寸 token 名。 */
export type DialogTokenName = (typeof DIALOG_TOKEN_NAMES)[number]

/** 动效时长 token 名。 */
export const DURATION_TOKEN_NAMES = ['fast', 'base'] as const

/** 动效时长 token 名。 */
export type DurationTokenName = (typeof DURATION_TOKEN_NAMES)[number]

/**
 * 深色色值表（默认主题）。
 *
 * 前 15 个是 P0 之前就存在的 `--bio-*`，**值不允许改**：插件的样式字符串和
 * 用户已经看惯的深色主题都依赖它们。主题系统不改任何旧值，只把同一组变量
 * 在浅色主题下换成另一套。
 */
const DARK_COLORS: Readonly<Record<ColorTokenName, string>> = Object.freeze({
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

  // Phase 4：三维视口浮层。深色值逐字沿用 P340 色条/右键菜单，
  // 保证抽入内核后视觉效果不漂移。
  viewportLegendTitle: '#8d9aa7',
  viewportLegendTick: '#d8e2ec',
  viewportLegendNote: '#6f7d8a',
  viewportLegendBorder: '#26313d',
  viewportLegendShadow: '0 1px 2px rgba(0, 0, 0, 0.75)',
  viewportLegendRampLow: '#3a7ca5',
  viewportLegendRampMid: '#4a9e6e',
  viewportLegendRampHigh: '#b35a4a',
  viewportMenuBg: 'rgba(13, 18, 24, 0.97)',
  viewportMenuBorder: '#33414e',
  viewportMenuShadow: 'rgba(0, 0, 0, 0.45)',
  viewportMenuItem: '#c8d6e2',
  viewportMenuItemDisabled: '#7d8b9a',
  viewportMenuItemHover: '#1d2a35',
  // Phase 5：结构视口问题清单（沿用旧内联视觉：暖色警示）。
  viewportNoticeText: '#e6c98f',
  viewportNoticeBg: 'rgba(38, 29, 16, 0.85)',
  viewportNoticeBorder: '#5c4721',
})

/**
 * 浅色色值表。
 *
 * 语义与深色一一对应：同一个 token 在浅色下承担同一职责，不新增"只有浅色
 * 才有"的变量。取舍原则：
 *
 *  - `accent` 同时用作实心按钮底与强调文字：浅色下必须够深，才能配
 *    `onAccent = #ffffff` 达到 4.5:1；强调文字另用更深的 `accentText`；
 *  - `warn` / `error` / `ok` 在浅色面板上要当**文字**用，取深一档而不是
 *    深色主题的高亮值；
 *  - 投影/遮罩降低不透明度：浅色下 50% 的纯黑会糊成一块；
 *  - `field` / `row` / `controlBg` 取白色，`panel` / `surface` 取浅灰，
 *    这样"面板 > 卡片 > 输入框"的层次在浅色下仍然成立。
 */
const LIGHT_COLORS: Readonly<Record<ColorTokenName, string>> = Object.freeze({
  bg: '#eef2f6',
  panel: '#f7f9fb',
  line: '#c8d3dd',
  text: '#1c2733',
  muted: '#5d6f80',
  accent: '#0b6ea8',
  accentDim: '#cfe6f5',
  warn: '#a96400',
  error: '#c7352a',
  ok: '#147a4b',
  row: '#ffffff',
  rowAlt: '#f5f8fa',
  sel: '#d8ebf8',
  field: '#ffffff',
  bar: '#e9eff5',

  hover: '#eef4f9',
  active: '#d8ebf8',
  focusRing: 'rgba(11, 110, 168, 0.35)',
  focusRingSoft: 'rgba(11, 110, 168, 0.22)',
  overlay: 'rgba(18, 28, 38, 0.36)',
  disabled: '#9aa7b4',

  accentBorder: '#8ac2e0',
  onAccent: '#ffffff',
  accentText: '#0b5f8f',
  accentTextStrong: '#084a70',
  surface: '#f2f6fa',
  card: '#ffffff',
  controlBg: '#ffffff',
  textDim: '#405264',
  errorText: '#9e1f17',
  warnBorder: '#e5c18c',
  lineHover: '#95a6b6',
  tableLine: '#e3e9ef',
  toastBg: '#ffffff',
  rowHover: '#eaf2f9',
  panelHover: '#f0f5f9',
  chipBg: '#edf3f8',
  statusBg: '#e6edf4',
  shadow: 'rgba(15, 23, 32, 0.14)',
  shadowStrong: 'rgba(15, 23, 32, 0.26)',

  // Phase 4：三维视口浮层的浅色值。浅色画布上文字要取深一档，
  // 阴影从"黑色描边"改为白色柔光，保证浮层在浅底上仍然可读。
  viewportLegendTitle: '#5d6f80',
  viewportLegendTick: '#1c2733',
  viewportLegendNote: '#5d6f80',
  viewportLegendBorder: '#c8d3dd',
  viewportLegendShadow: '0 1px 2px rgba(255, 255, 255, 0.9)',
  viewportLegendRampLow: '#1f5f8a',
  viewportLegendRampMid: '#2f7d52',
  viewportLegendRampHigh: '#93372c',
  // Phase 5：浅色问题清单（同一语义：暖色警示，但用浅底深字）。
  viewportNoticeText: '#6b4a12',
  viewportNoticeBg: 'rgba(255, 246, 224, 0.96)',
  viewportNoticeBorder: '#d9b46a',
  viewportMenuBg: 'rgba(255, 255, 255, 0.98)',
  viewportMenuBorder: '#c8d3dd',
  viewportMenuShadow: 'rgba(15, 23, 32, 0.18)',
  viewportMenuItem: '#1c2733',
  viewportMenuItemDisabled: '#9aa7b4',
  viewportMenuItemHover: '#eef4f9',
})

/** 已解析的主题名（`system` 在服务层解析成这两个之一）。 */
export const RESOLVED_THEMES = ['dark', 'light'] as const

/** 已解析的主题名。 */
export type ResolvedTheme = (typeof RESOLVED_THEMES)[number]

/** 两套色板：`THEME_COLORS[theme]` 是 `ColorTokenName → CSS 值`。 */
export const THEME_COLORS: Readonly<
  Record<ResolvedTheme, Readonly<Record<ColorTokenName, string>>>
> = Object.freeze({
  dark: DARK_COLORS,
  light: LIGHT_COLORS,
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

/**
 * 圆角：1 / 2 / 2。
 *
 * 工程工具是"密集的矩形界面"，大圆角会让面板看起来像消费级卡片，也会在
 * 相邻控件之间留出视觉缝隙。规则是 **border-radius ≤2px**；只有形状本身
 * 是圆/胶囊的指示元素（状态圆点、复选框/单选圆点、开关滑块、标签/徽标）
 * 才允许 `50%` / `999px`，见 `docs/ui-design-spec.md` §2.3 的例外说明。
 */
const RADIUS: Readonly<Record<RadiusTokenName, string>> = Object.freeze({
  sm: '1px',
  md: '2px',
  lg: '2px',
})

/**
 * 对话框内边距：12px。
 *
 * 与 `space['3']` 同值（测试钉住，避免两处漂移）。header / body /
 * errorStrip / statusStrip / footer 的**水平**内边距统一用它；header/footer
 * 的上下留白用 `--bio-space-2`。统一的是"对齐线"：标题、正文、错误条和
 * 页脚按钮的左边缘必须落在同一条竖线上，否则对话框看起来是拼起来的。
 */
const DIALOG: Readonly<Record<DialogTokenName, string>> = Object.freeze({
  padding: '12px',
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
  readonly dialog: Readonly<Record<DialogTokenName, string>>
  readonly duration: Readonly<Record<DurationTokenName, string>>
}

/**
 * 与主题无关的基础 token（尺寸/字号/圆角/动效）。
 *
 * 主题拆分的"base"一层：它们只有一套，不随深色/浅色变化。颜色在
 * {@link THEME_COLORS} 里另有 dark/light 两套。
 */
export const BASE_TOKENS = Object.freeze({
  space: SPACE,
  font: FONT,
  control: CONTROL,
  radius: RADIUS,
  dialog: DIALOG,
  duration: DURATION,
})

/**
 * 返回结构化 token（纯函数、无 DOM）。
 *
 * 测试用：不需要解析 CSS 字符串就能断言"某个 token 存在且等于某值"；
 * 后续 P1 原语也可以用 `designTokens().space['3']` 直接生成内联尺寸，
 * 而不是在组件里写魔法数字。
 *
 * `theme` 缺省 `dark`：旧调用方（P0 测试、插件里读色值的地方）拿到的仍是
 * 原来的深色值。要读浅色值传 `'light'`。
 *
 * 返回值已冻结：token 是常量，调用方不应改。对象本身每次新建（浅层），
 * 这样即使有人误改外层属性也不会污染模块级常量。
 */
export function designTokens(theme: ResolvedTheme = 'dark'): DesignTokens {
  return {
    colors: THEME_COLORS[theme],
    space: SPACE,
    font: FONT,
    control: CONTROL,
    radius: RADIUS,
    dialog: DIALOG,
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

/** 基础 token 的声明行（不含颜色）。 */
function baseDeclarations(): string[] {
  return [
    '  /* spacing (4/8 grid; 0 = none) */',
    ...declarations('space-', SPACE),
    '  /* font sizes */',
    ...declarations('font-', FONT),
    '  /* control heights */',
    ...declarations('control-', CONTROL),
    '  /* radii */',
    ...declarations('radius-', RADIUS),
    '  /* dialog metrics */',
    ...declarations('dialog-', DIALOG),
    '  /* durations */',
    ...declarations('dur-', DURATION),
  ]
}

/**
 * 生成 `.bio-root` 的 token 声明块（深色，P0 兼容）。
 *
 * 只输出变量声明，不输出任何使用变量的规则——那些属于 `styles.ts`。
 * 选择器可覆盖：P0 只在 `.bio-root` 上挂；测试或未来多主题宿主可以把
 * 同一套 token 挂到别的根节点上，而值仍来自这一张表。
 *
 * 这是**单主题**入口，保持 P0 的 `.bio-root { ... }` 输出不变；主题系统
 * 用 {@link themeCss}，它额外输出 dark/light 两套覆盖与 `color-scheme`。
 */
export function tokensCss(selector = '.bio-root', theme: ResolvedTheme = 'dark'): string {
  const lines: string[] = [
    `${selector} {`,
    `  /* colors (${theme} palette) */`,
  ]
  lines.push(...declarations('', THEME_COLORS[theme]))
  lines.push(...baseDeclarations())
  lines.push('}')
  return lines.join('\n')
}

/** {@link themeCss} 的选项。 */
export interface ThemeCssOptions {
  /** 外壳根节点的选择器（主题服务会把 `data-theme` 写在这个节点上）。 */
  readonly rootSelector?: string
}

/**
 * 生成主题系统的完整 CSS：`:root` 上的全局变量 + 根节点上的覆盖。
 *
 * 为什么变量要同时挂在 `:root` 与 `.bio-root`：
 *
 *  1. 外壳根节点拿到 `data-theme`，`.bio-root[data-theme="light"]` 用更高的
 *     优先级把整套色板换成浅色；
 *  2. 功能区下拉菜单、toast 等**挂在 `<body>` 上**的浮层不是 `.bio-root`
 *     的后代，只能从 `:root` 继承变量。`:root[data-theme="light"]` 保证它们
 *     跟着变色，而不是在浅色界面上留一块深色菜单；
 *  3. 没有主题服务的老宿主（只注入 `tokensCss()` 或旧版本 `SHELL_STYLES`）
 *     仍得到 `.bio-root { 深色 }`，行为不变。
 *
 * `color-scheme` 也在这里声明：原生 select 弹层/日期选择器/滚动条按它取色，
 * CSS 改不到弹层内部，所以必须与 `data-theme` 同步，而不能只有一个固定的
 * `dark`。
 */
export function themeCss(options: ThemeCssOptions = {}): string {
  const root = options.rootSelector ?? '.bio-root'
  const blocks: string[] = []

  blocks.push(
    [
      ':root {',
      '  /* resolved theme (JS 在首屏前写入 data-theme) */',
      '  color-scheme: dark;',
      ...declarations('', DARK_COLORS),
      ...baseDeclarations(),
      '}',
    ].join('\n'),
  )
  blocks.push(
    [
      ':root[data-theme="light"] {',
      '  color-scheme: light;',
      ...declarations('', LIGHT_COLORS),
      '}',
    ].join('\n'),
  )
  blocks.push(
    [
      `${root} {`,
      '  color-scheme: dark;',
      ...declarations('', DARK_COLORS),
      ...baseDeclarations(),
      '}',
    ].join('\n'),
  )
  blocks.push(
    [
      `${root}[data-theme="light"] {`,
      '  color-scheme: light;',
      ...declarations('', LIGHT_COLORS),
      '}',
    ].join('\n'),
  )
  // 三维画布**默认**是深色：视口浮层（色条 / HUD）如果跟着页面浅色主题取
  // "深字 + 白色柔光"，落在深色画布上就是一片糊影（实测颜色条刻度几乎不可
  // 读）。这里把色条相关 token 固定在画布容器上，用深色画板的一套值，并让
  // 子元素直接命中本元素的声明（自定义属性一旦在元素上声明就覆盖继承值，
  // 不受祖先 `data-theme` 影响）。
  //
  // 用户级背景偏好允许自定义浅色画布：视口应用层按背景亮度在根节点上写
  // `data-viewport-background-tone="light|dark"`。下面两张 tone 块把同一组
  // token 换成对应画板，浮层文字在浅底/深底都能读；没有该属性的旧宿主继续
  // 命中 `.bio-viewport` 的深色块，默认行为不变。tone 块必须先于
  // `.bio-viewport` 输出，且 `.bio-viewport[data-...]` 的优先级高于
  // `.bio-viewport`，所以浅色画布不会被后者的深色声明盖回去。
  const canvasOverlayTokens = [
    'viewportLegendTitle',
    'viewportLegendTick',
    'viewportLegendNote',
    'viewportLegendBorder',
    'viewportLegendShadow',
    'viewportLegendRampLow',
    'viewportLegendRampMid',
    'viewportLegendRampHigh',
  ] as const
  const canvasToneBlock = (
    tone: 'dark' | 'light',
    palette: Readonly<Record<ColorTokenName, string>>,
  ): string =>
    [
      `[data-viewport-background-tone="${tone}"],`,
      `.bio-viewport[data-viewport-background-tone="${tone}"] {`,
      `  /* 画布背景为${tone === 'light' ? '浅色' : '深色'}：浮层用对应画板 */`,
      ...canvasOverlayTokens.map(
        (key) => `  --bio-${kebabCase(key)}: ${palette[key]};`,
      ),
      '}',
    ].join('\n')
  blocks.push(canvasToneBlock('dark', DARK_COLORS))
  blocks.push(canvasToneBlock('light', LIGHT_COLORS))
  blocks.push(
    [
      '.bio-viewport {',
      '  /* 画布默认深色：浮层文字/阴影用深色画板，不跟随页面主题 */',
      ...canvasOverlayTokens.map(
        (key) => `  --bio-${kebabCase(key)}: ${DARK_COLORS[key]};`,
      ),
      '}',
    ].join('\n'),
  )
  return blocks.join('\n\n')
}
