/**
 * 外壳样式的**全局滚动条**断言。
 *
 * 这条测试不渲染 DOM（`SHELL_STYLES` 是纯字符串），只钉住用户验收项：
 * "左栏模型树与底栏表格的滚动条是深色细条"——在深色主题下不能再出现浏览器
 * 默认的亮灰/白条。样式一旦被删掉或被改成新色值，这里必须失败。
 *
 * 同时检查滚动条规则**只使用现有 CSS 变量**：需求明确"不引入新色值"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PRIMITIVES_STYLES } from './primitives-styles.ts'
import { SHELL_STYLES } from './styles.ts'
import { tokensCss } from './tokens.ts'

/** 取包含关键字的样式段落（从"滚动条"小节到字符串末尾）。 */
const scrollbarSection = SHELL_STYLES.slice(SHELL_STYLES.indexOf('── 滚动条'))

test('全局滚动条：WebKit 伪元素存在，宽/高 8px、圆角走 radius-sm、滑块用 --bio-line', () => {
  assert.notEqual(SHELL_STYLES.indexOf('── 滚动条'), -1, 'styles.ts 里必须保留滚动条小节')
  assert.match(scrollbarSection, /::-webkit-scrollbar\s*\{[^}]*width:\s*8px/)
  assert.match(scrollbarSection, /::-webkit-scrollbar\s*\{[^}]*height:\s*8px/)
  assert.match(scrollbarSection, /::-webkit-scrollbar-track\s*\{[^}]*background:\s*transparent/)
  assert.match(
    scrollbarSection,
    /::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*var\(--bio-line\)/,
  )
  assert.match(
    scrollbarSection,
    /::-webkit-scrollbar-thumb\s*\{[^}]*border-radius:\s*var\(--bio-radius-sm\)/,
  )
  assert.match(
    scrollbarSection,
    /::-webkit-scrollbar-thumb:hover\s*\{[^}]*background:\s*var\(--bio-muted\)/,
  )
})

test('全局滚动条：Firefox / 标准属性覆盖 root 与全部后代（scrollbar-width 不继承）', () => {
  // scrollbar-color 继承，但 scrollbar-width 不继承：只写 .bio-root 会让
  // 子容器（左栏模型树/底栏表格）仍是默认宽度，因此必须带 .bio-root *。
  assert.match(
    scrollbarSection,
    /\.bio-root\s*,\s*\.bio-root\s*\*\s*\{[^}]*scrollbar-width:\s*thin/,
  )
  assert.match(
    scrollbarSection,
    /\.bio-root\s*,\s*\.bio-root\s*\*\s*\{[^}]*scrollbar-color:\s*var\(--bio-line\)\s+transparent/,
  )
})

test('全局滚动条：.bio-scroll-x 也显式覆盖（横向滚动条同样是细条）', () => {
  assert.match(scrollbarSection, /\.bio-scroll-x\s*\{[^}]*scrollbar-width:\s*thin/)
  assert.match(
    scrollbarSection,
    /\.bio-scroll-x\s*\{[^}]*scrollbar-color:\s*var\(--bio-line\)\s+transparent/,
  )
  assert.match(scrollbarSection, /\.bio-scroll-x::-webkit-scrollbar\s*\{[^}]*height:\s*8px/)
  assert.match(
    scrollbarSection,
    /\.bio-scroll-x::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*var\(--bio-line\)/,
  )
})

test('全局滚动条：只用现有 CSS 变量，不引入新色值', () => {
  // 去掉注释后再找 hex，避免注释里的说明文字造成误报。
  const withoutComments = scrollbarSection.replace(/\/\*[\s\S]*?\*\//g, '')
  assert.doesNotMatch(withoutComments, /#[0-9a-fA-F]{3,8}/, '滚动条样式不允许写死颜色')
  assert.doesNotMatch(withoutComments, /rgba?\(/, '滚动条样式不允许写死 rgb()')
  // 轨道可透明、也可与面板同色；这里选择透明（露出 --bio-panel）。
  assert.match(withoutComments, /background:\s*transparent/)
})

/**
 * 设置页的视觉契约（尺寸/布局），不渲染 DOM：样式是字符串，正则钉住
 * 用户验收里最容易回退的几项——面板尺寸、固定 header/footer、分组导航、
 * label 置顶与 focus ring。
 */
const settingsSection = SHELL_STYLES.slice(SHELL_STYLES.indexOf('.bio-settings-panel'))

test('设置面板：桌面 1080/560–760，header 44、footer 44、内容区独立滚动', () => {
  assert.match(settingsSection, /\.bio-settings-panel\s*\{[^}]*width:\s*min\(1080px,\s*92vw\)/)
  assert.match(settingsSection, /\.bio-settings-panel\s*\{[^}]*min-height:\s*560px/)
  assert.match(
    settingsSection,
    /\.bio-settings-panel\s*\{[^}]*max-height:\s*min\(760px,\s*88vh\)/,
  )
  assert.match(settingsSection, /\.bio-settings-header\s*\{[^}]*height:\s*44px/)
  assert.match(settingsSection, /\.bio-settings-header h2\s*\{[^}]*font-size:\s*var\(--bio-font-md\)/)
  assert.match(settingsSection, /\.bio-settings-footer\s*\{[^}]*height:\s*44px/)
  assert.match(settingsSection, /\.bio-settings-done\s*\{[^}]*height:\s*var\(--bio-control-sm\)/)
  assert.match(settingsSection, /\.bio-settings-body\s*\{[^}]*overflow-y:\s*auto/)
})

test('设置导航：208 宽、28px 项、初始 3px 强调条、可独立滚动', () => {
  assert.match(settingsSection, /\.bio-settings-nav\s*\{[^}]*width:\s*208px/)
  assert.match(settingsSection, /\.bio-settings-nav\s*\{[^}]*overflow-y:\s*auto/)
  assert.match(settingsSection, /\.bio-settings-nav-item\s*\{[^}]*height:\s*28px/)
  assert.match(
    settingsSection,
    /\.bio-settings-nav-item\.is-active::before\s*\{[^}]*width:\s*3px/,
  )
})

test('设置表单与原语紧凑口径：28px 控件、32px 行高、粘性表头仅限 thead', () => {
  // P1b 后字段控件由原语渲染：栅格仍在外壳样式里，全局原语契约保留在
  // PRIMITIVES_STYLES；设置页内部按 Option B 收口到统一紧凑对话框刻度。
  assert.match(settingsSection, /\.bio-config-fields\s*\{[^}]*grid-template-columns:\s*repeat\(2/)
  assert.match(settingsSection, /\.bio-config-fields > \.bio-config-field\.is-full\s*\{[^}]*grid-column:\s*1 \/ -1/)
  assert.match(
    settingsSection,
    /\.bio-settings \.bio-ui-input-control,\s*\.bio-settings \.bio-ui-select\s*\{[^}]*height:\s*var\(--bio-control-ui\)/,
  )
  assert.match(SHELL_STYLES, /--bio-control-ui:\s*28px/, '设置页输入/下拉高 28px 来自 --bio-control-ui')
  assert.match(settingsSection, /\.bio-settings \.bio-ui-form-row\s*\{[^}]*min-height:\s*32px/)
  assert.match(settingsSection, /\.bio-settings \.bio-ui-card--pad-md\s*\{[^}]*padding:\s*var\(--bio-space-3\)\s+var\(--bio-space-4\)/)
  assert.match(SHELL_STYLES, /\.bio-table thead th\s*\{[^}]*position:\s*sticky/)
  assert.match(
    PRIMITIVES_STYLES,
    /\.bio-ui-field\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column/,
    'Field 纵向布局：label 在控件上方',
  )
  assert.match(PRIMITIVES_STYLES, /\.bio-ui-input-control\s*\{[^}]*height:\s*var\(--bio-control-lg\)/)
  assert.match(tokensCss(), /--bio-control-lg:\s*32px/, '输入高 32px 来自 token')
  assert.match(
    PRIMITIVES_STYLES,
    /\.bio-ui-input-control:focus-visible\s*\{[^}]*box-shadow:\s*0 0 0 2px/,
    '输入焦点环 2px',
  )
})

test('设置页按钮：display:inline-flex 不能吞掉 hidden 状态', () => {
  // 「版本与更新」会根据平台/更新阶段隐藏“下载/退出安装”按钮；.bio-ui-btn
  // 自身是 inline-flex，必须让 [hidden] 明确回到 display:none。
  assert.match(
    settingsSection,
    /\.bio-settings \.bio-ui-btn\[hidden\]\s*\{[^}]*display:\s*none/,
  )
})

// ── 右侧栏固定高度（P7.12） ────────────────────────────────────

const stackSection = SHELL_STYLES.slice(
  SHELL_STYLES.indexOf('── 堆叠槽位'),
  SHELL_STYLES.indexOf('── 区域（组合点）'),
)

test('右栏分段：非最后一段高度来自显式变量（默认 220）、下限 80px', () => {
  assert.notEqual(stackSection, '')
  assert.match(
    stackSection,
    /\.bio-stack-section\.is-sized\s*\{[^}]*height:\s*var\(--bio-stack-section-h,\s*220px\)/,
  )
  assert.match(stackSection, /\.bio-stack-section\.is-sized\s*\{[^}]*min-height:\s*80px/)
})

test('右栏分段：最后一段 flex 吃剩余高度、保底 120px；折叠退回 28px 标题行', () => {
  assert.match(stackSection, /\.bio-stack-section\.is-grow\s*\{[^}]*flex:\s*1 1 auto/)
  assert.match(stackSection, /\.bio-stack-section\.is-grow\s*\{[^}]*min-height:\s*120px/)
  assert.match(stackSection, /\.bio-stack-section\.is-collapsed\s*\{[^}]*height:\s*auto/)
  // 折叠规则必须在 fixed/grow 之后：否则固定高度压过“只剩标题行”
  assert.ok(
    stackSection.indexOf('.bio-stack-section.is-collapsed') >
      stackSection.indexOf('.bio-stack-section.is-sized'),
    '折叠规则要写在固定高度之后',
  )
})

test('右栏分段：body 独立滚动、不再用 240px 内容封顶；stack body 整体可滚动兜底', () => {
  assert.match(stackSection, /\.bio-slot\.is-stack > \.bio-slot-body\s*\{[^}]*overflow-y:\s*auto/)
  assert.match(stackSection, /\.bio-stack-section-body\s*\{[^}]*overflow:\s*auto/)
  assert.match(stackSection, /\.bio-stack-section-body\s*\{[^}]*max-height:\s*none/)
  assert.doesNotMatch(stackSection, /max-height:\s*240px/, '内容封顶 240px 是跳动来源，必须去掉')
})

test('右栏分段：5px 横向分隔条，row-resize 光标', () => {
  assert.match(stackSection, /\.bio-stack-splitter\s*\{[^}]*flex:\s*0 0 5px/)
  assert.match(stackSection, /\.bio-stack-splitter\s*\{[^}]*height:\s*5px/)
  assert.match(stackSection, /\.bio-stack-splitter\s*\{[^}]*cursor:\s*row-resize/)
})

// ── 提示语义色（P160） ─────────────────────────────────────────

const toastSection = SHELL_STYLES.slice(
  SHELL_STYLES.indexOf('── 提示'),
  SHELL_STYLES.indexOf('── 表格'),
)

test('平台提示：info 绿 / warn 黄 / error 红，颜色只取 token', () => {
  assert.match(toastSection, /\.bio-toast-info\s*\{[^}]*border-color:\s*var\(--bio-ok\)/)
  assert.match(toastSection, /\.bio-toast-info\s*\{[^}]*color:\s*var\(--bio-ok\)/)
  assert.match(toastSection, /\.bio-toast-warn\s*\{[^}]*border-color:\s*var\(--bio-warn\)/)
  assert.match(toastSection, /\.bio-toast-warn\s*\{[^}]*color:\s*var\(--bio-warn\)/)
  assert.match(toastSection, /\.bio-toast-error\s*\{[^}]*border-color:\s*var\(--bio-error\)/)
  assert.match(toastSection, /\.bio-toast-error\s*\{[^}]*color:\s*var\(--bio-error-text\)/)
  const withoutComments = toastSection.replace(/\/\*[\s\S]*?\*\//g, '')
  assert.doesNotMatch(withoutComments, /#[0-9a-fA-F]{3,8}/, '提示样式不允许写死颜色')
})

test('画布短回声：tone 用 data-tone 选择器，同样只取 token', () => {
  for (const [tone, color] of [
    ['info', '--bio-ok'],
    ['warn', '--bio-warn'],
    ['error', '--bio-error-text'],
  ]) {
    assert.match(
      toastSection,
      new RegExp(`\\.bio-vtoast\\[data-tone='${tone}'\\]\\s*\\{[^}]*color:\\s*var\\(${color}\\)`),
      `${tone} 的颜色必须来自 ${color}`,
    )
  }
  assert.match(toastSection, /\.bio-vtoast\s*\{[^}]*background:\s*var\(--bio-toast-bg\)/)
})
