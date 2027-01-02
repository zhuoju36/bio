/**
 * UI-kit 预览页的装配逻辑（P1a）。
 *
 * 页面**只演示原语**：没有 profile、没有 /api 请求、没有业务插件。
 * 每个区块都直接调用 `@building-in-one/bio-ui` 的组件函数，因此这里看到的
 * 变体/状态/交互就是 P1b 迁移时会拿到的行为，而不是另写一份演示 HTML。
 *
 * 三条约定：
 *
 *  1. **页面不写色值/内联样式**：颜色与尺寸来自 `tokensCss()` 注入的
 *     `--bio-*`；需要布局时加 `.bio-ui-kit-*` 类（样式在 ui-kit.html 的
 *     <style> 里）。
 *  2. **事件日志是交互证据**：按钮点击、输入、切换都会写一行日志，
 *     真机验收脚本通过日志条数/内容断言"控件真的可交互"。
 *  3. **页面自身不依赖 Node**：这是纯静态页，`/vendor/bio-ui/index.js`
 *     由演示服务端（或验收脚本的小静态服务）下发。
 */
import {
  Button,
  Card,
  Checkbox,
  DialogListPane,
  Field,
  FormGrid,
  FormRow,
  IconButton,
  PRIMITIVES_STYLES,
  Section,
  Select,
  Spacer,
  StatusChip,
  Switch,
  TextInput,
  Toolbar,
  injectStylesOnce,
  installListboxSelects,
  tokensCss,
} from '/vendor/bio-ui/index.js'

/* ── 页面骨架与日志 ───────────────────────────────────────── */

const root = document.getElementById('kit-root')
// 原语预览页不创建外壳；同样安装 ListboxSelect，避免演示与真实对话框出现
// "一个原生弹层、一个自绘弹层"的差异。
installListboxSelects(document)
const logBody = document.createElement('div')
logBody.className = 'bio-ui-kit-log'
logBody.setAttribute('role', 'log')
logBody.setAttribute('aria-live', 'polite')

let logCount = 0

/** 写一行交互日志（最多保留 9 行；页面滚动区自己处理溢出）。 */
function record(text) {
  logCount += 1
  const line = document.createElement('div')
  line.className = 'bio-ui-kit-log-line'
  line.textContent = `${String(logCount).padStart(2, '0')} · ${text}`
  logBody.prepend(line)
  while (logBody.childNodes.length > 9) logBody.lastChild.remove()
  const empty = logBody.querySelector('.bio-ui-kit-log-empty')
  if (empty !== null) empty.remove()
}

function make(tag, className, text) {
  const node = document.createElement(tag)
  if (className !== undefined && className !== '') node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function block(id, title, description) {
  const section = make('section', 'bio-ui-kit-block')
  section.id = id
  const head = make('div', 'bio-ui-kit-block-head')
  head.append(make('h2', 'bio-ui-kit-block-title', title))
  if (description !== undefined) head.append(make('p', 'bio-ui-kit-block-desc', description))
  section.append(head)
  const body = make('div', 'bio-ui-kit-grid')
  section.append(body)
  root.append(section)
  return body
}

function panel(parent, title, note) {
  const card = make('div', 'bio-ui-kit-panel')
  card.append(make('h3', 'bio-ui-kit-panel-title', title))
  parent.append(card)
  if (note !== undefined) card.append(make('p', 'bio-ui-kit-panel-note', note))
  return card
}

function row(parent) {
  const line = make('div', 'bio-ui-kit-row')
  parent.append(line)
  return line
}

function stack(parent) {
  const box = make('div', 'bio-ui-kit-stack')
  parent.append(box)
  return box
}

function mount(parent, handle) {
  parent.append(handle.element)
  return handle
}

/* ── token 注入（单一来源） ───────────────────────────────── */

injectStylesOnce('bio-ui.tokens', tokensCss())
injectStylesOnce('bio-ui.primitives', PRIMITIVES_STYLES)

// 页头状态：提醒打开页面的人"这里可以点"。
const headerStatus = document.getElementById('kit-header-status')
mount(
  headerStatus,
  StatusChip({ text: 'P1a · 全部可交互', tone: 'ok', icon: '●' }),
)

/* ── 1. 按钮 ──────────────────────────────────────────────── */

const buttonsBlock = block(
  'buttons',
  '按钮 Button / IconButton',
  '4 个变体 × 3 档尺寸；disabled/loading 不触发 onClick；focus-visible 使用 --bio-focus-ring。',
)

const variants = panel(buttonsBlock, '变体')
const variantRow = row(variants)
for (const variant of ['primary', 'secondary', 'ghost', 'danger']) {
  const button = mount(
    variantRow,
    Button({
      label: variant,
      variant,
      onClick: () => record(`点击按钮：${variant}`),
    }),
  )
  button.element.dataset['kitVariant'] = variant
}

const sizes = panel(buttonsBlock, '尺寸（primary）')
const sizeRow = row(sizes)
for (const size of ['sm', 'md', 'lg']) {
  mount(
    sizeRow,
    Button({
      label: `尺寸 ${size}`,
      variant: 'primary',
      size,
      onClick: () => record(`点击尺寸：${size}`),
    }),
  )
}

const states = panel(buttonsBlock, '状态')
const stateRow = row(states)
stateRow.append(make('span', 'bio-ui-kit-state-label', 'disabled'))
mount(stateRow, Button({ label: '禁用', disabled: true }))
const interactiveLoading = mount(
  stateRow,
  Button({
    label: '模拟加载 1.2s',
    variant: 'primary',
    onClick: () => {
      interactiveLoading.update({ loading: true })
      record('加载开始：按钮不可点')
      window.setTimeout(() => {
        interactiveLoading.update({ loading: false })
        record('加载结束：按钮恢复')
      }, 1200)
    },
  }),
)
const loadingRow = row(states)
loadingRow.append(make('span', 'bio-ui-kit-state-label', 'loading'))
mount(loadingRow, Button({ label: '求解中…', variant: 'primary', loading: true }))
mount(loadingRow, Button({ label: '保存中…', loading: true }))

const iconRow = row(states)
iconRow.append(make('span', 'bio-ui-kit-state-label', 'icon'))
mount(
  iconRow,
  Button({
    label: '新建项目',
    icon: '＋',
    variant: 'primary',
    onClick: () => record('点击：新建项目'),
  }),
)
for (const [icon, ariaLabel] of [
  ['⚙', '打开设置'],
  ['↻', '刷新'],
  ['✕', '关闭'],
]) {
  mount(
    iconRow,
    IconButton({
      icon,
      ariaLabel,
      onClick: () => record(`点击图标按钮：${ariaLabel}`),
    }),
  )
}

const focusPanel = panel(
  buttonsBlock,
  'focus / hover',
  '截图脚本会把焦点放在主按钮上（focus-visible 环），并把鼠标悬停在次按钮上。',
)
const focusRow = row(focusPanel)
const focusTarget = mount(
  focusRow,
  Button({
    label: '焦点目标（Tab 到此）',
    variant: 'primary',
    onClick: () => record('点击：焦点目标'),
  }),
)
focusTarget.element.id = 'kit-focus-target'
const hoverTarget = mount(
  focusRow,
  Button({
    label: '悬停目标',
    variant: 'secondary',
    onClick: () => record('点击：悬停目标'),
  }),
)
hoverTarget.element.id = 'kit-hover-target'

/* ── 2. 字段与输入 ────────────────────────────────────────── */

const fieldsBlock = block(
  'fields',
  '字段与输入 Field / TextInput / Select / Checkbox / Switch',
  'Field 负责 label for 与 hint/error 的 aria-describedby；控件本身只关心值、校验态与禁用态。',
)

const textPanel = panel(fieldsBlock, '文本 + hint + required')
const textStack = stack(textPanel)
const nameInput = TextInput({
  placeholder: '例如：门式刚架',
  onInput: (value) => record(`文本输入：${value.length} 个字符`),
  onChange: (value) => record(`文本提交：${value === '' ? '(空)' : value}`),
})
mount(
  textStack,
  Field({
    label: '项目名称',
    hint: '显示在标题栏与状态栏；不会写进模型。',
    required: true,
    control: nameInput.element,
  }),
)
const readonlyInput = TextInput({ value: '只读示例', disabled: true })
mount(
  textStack,
  Field({
    label: '只读字段',
    hint: 'disabled 时不可聚焦，也不会触发 onInput。',
    control: readonlyInput.element,
  }),
)

const secretPanel = panel(fieldsBlock, '密码 + 可见切换')
const secretStack = stack(secretPanel)
const secretInput = TextInput({
  type: 'password',
  value: 'sk-demo-123456',
  reveal: true,
  placeholder: '输入密钥',
  onInput: () => record('密钥输入（值不记录）'),
})
mount(
  secretStack,
  Field({
    label: 'API 密钥',
    hint: '“显示/隐藏”只切换本机输入框类型，明文不会离开页面。',
    control: secretInput.element,
  }),
)

const numberPanel = panel(fieldsBlock, '数字 + 错误态（invalid）')
const numberStack = stack(numberPanel)
let spansInvalid = true
const spansInput = TextInput({
  type: 'number',
  value: '0',
  invalid: true,
  onInput: (value) => record(`跨数输入：${value}`),
})
const spansField = mount(
  numberStack,
  Field({
    label: '跨数',
    hint: '1–20 的整数',
    error: '必须是 1–20 的整数',
    required: true,
    control: spansInput.element,
  }),
)
mount(
  row(numberStack),
  Button({
    label: '切换校验态',
    size: 'sm',
    variant: 'ghost',
    onClick: () => {
      spansInvalid = !spansInvalid
      spansField.update({ error: spansInvalid ? '必须是 1–20 的整数' : null })
      spansInput.update({ invalid: spansInvalid })
      record(`校验态切换：${spansInvalid ? '错误' : '正常'}`)
    },
  }),
)

const selectPanel = panel(fieldsBlock, '下拉 Select')
const selectStack = stack(selectPanel)
const materialChip = mount(
  row(selectStack),
  StatusChip({ text: '未选择材料', tone: 'muted' }),
)
const materialSelect = Select({
  placeholder: '请选择材料',
  options: [
    { value: 'c30', label: 'C30 混凝土' },
    { value: 'c40', label: 'C40 混凝土' },
    { value: 'q355', label: 'Q355 钢' },
    { value: 'q235', label: 'Q235 钢（示例禁用）', disabled: true },
  ],
  onChange: (value) => {
    materialChip.update({
      text: value === '' ? '未选择材料' : `已选 ${value.toUpperCase()}`,
      tone: value === '' ? 'muted' : 'info',
    })
    record(`选择材料：${value === '' ? '(清空)' : value}`)
  },
})
mount(
  selectStack,
  Field({
    label: '默认材料',
    hint: '新构件默认使用该材料；已有构件不受影响。',
    control: materialSelect.element,
  }),
)

const togglePanel = panel(fieldsBlock, '复选框 Checkbox + 开关 Switch')
const toggleStack = stack(togglePanel)
const includeCheckbox = Checkbox({
  label: '参与分析',
  checked: true,
  onChange: (checked) => {
    record(`参与分析：${checked ? '是' : '否'}`)
  },
})
mount(
  toggleStack,
  Field({
    label: '求解范围',
    hint: '取消勾选后该构件仍留在模型里，但不进入分析。',
    control: includeCheckbox.element,
  }),
)
const gridSwitch = Switch({
  label: '显示网格',
  checked: false,
  onChange: (checked) => record(`网格线：${checked ? '开' : '关'}`),
})
mount(
  toggleStack,
  Field({
    label: '视口显示',
    hint: '开关用 role=switch + aria-checked，键盘 Space 可切换。',
    control: gridSwitch.element,
  }),
)

/* ── 3. 卡片 / 状态 / 命令区 ──────────────────────────────── */

const cardsBlock = block(
  'cards',
  '卡片 / 状态 / 命令区 Card / Section / StatusChip / FormRow / Toolbar',
  '容器类原语只负责结构与留白；状态色由 tone 决定，不改变结构。',
)

const cardPanel = panel(cardsBlock, 'Card（标题/描述/操作/正文）')
const card = mount(
  cardPanel,
  Card({
    title: '材料 C30',
    description: '弹性模量 30 GPa · 泊松比 0.2 · 容重 25 kN/m³',
    actions: [
      Button({ label: '编辑', size: 'sm', onClick: () => record('卡片操作：编辑') }).element,
      IconButton({
        icon: '⋮',
        ariaLabel: '更多材料操作',
        size: 'sm',
        onClick: () => record('卡片操作：更多'),
      }).element,
    ],
  }),
)
mount(
  card.body,
  Button({
    label: '应用到选中构件',
    variant: 'primary',
    size: 'sm',
    onClick: () => record('卡片正文操作：应用'),
  }),
)

const sectionPanel = panel(cardsBlock, 'Section + FormRow（设置页口径）')
const unitSelect = Select({
  options: [
    { value: 'kn-m', label: 'kN · m' },
    { value: 'n-mm', label: 'N · mm' },
  ],
  value: 'kn-m',
  onChange: (value) => record(`单位制：${value}`),
})
const section = mount(
  sectionPanel,
  Section({
    title: '模型与单位',
    description: '文档层一律 SI；只有输入框做工程单位换算。',
  }),
)
mount(
  section.body,
  FormRow({
    label: '默认单位',
    hint: '影响属性面板与结果表的显示。',
    control: unitSelect.element,
  }),
)
mount(
  section.body,
  FormRow({
    label: '求解完成后自动打开结果',
    control: Switch({
      checked: true,
      ariaLabel: '求解完成后自动打开结果',
      onChange: (checked) => record(`自动打开结果：${checked ? '开' : '关'}`),
    }).element,
  }),
)

const chipPanel = panel(cardsBlock, 'StatusChip（5 种 tone）')
const chipStack = stack(chipPanel)
const chipRow = row(chipStack)
const chips = {
  ok: mount(chipRow, StatusChip({ text: '已求解', tone: 'ok', icon: '✓' })),
  warn: mount(chipRow, StatusChip({ text: '过期', tone: 'warn', icon: '!' })),
  error: mount(chipRow, StatusChip({ text: '失败', tone: 'error', icon: '✕' })),
  info: mount(chipRow, StatusChip({ text: '计算中 42%', tone: 'info' })),
  muted: mount(chipRow, StatusChip({ text: '未配置', tone: 'muted' })),
}
const chipCycle = ['ok', 'warn', 'error', 'info', 'muted']
let chipIndex = 0
mount(
  row(chipStack),
  Button({
    label: '循环切换第一个 chip 的 tone',
    size: 'sm',
    variant: 'ghost',
    onClick: () => {
      chipIndex = (chipIndex + 1) % chipCycle.length
      const tone = chipCycle[chipIndex]
      chips.ok.update({ tone, text: `tone: ${tone}` })
      record(`chip tone → ${tone}`)
    },
  }),
)

const toolbarPanel = panel(cardsBlock, 'Toolbar + Spacer')
const toolbarStack = stack(toolbarPanel)
const toolbar = mount(
  toolbarStack,
  Toolbar({
    ariaLabel: '表格命令区',
    children: [
      Button({ label: '新建', size: 'sm', onClick: () => record('工具栏：新建') }).element,
      Button({ label: '删除', size: 'sm', variant: 'danger', onClick: () => record('工具栏：删除') }).element,
      Spacer().element,
      StatusChip({ text: '3 行已选', tone: 'info' }).element,
      IconButton({
        icon: '⤓',
        ariaLabel: '导出选中行',
        size: 'sm',
        onClick: () => record('工具栏：导出'),
      }).element,
    ],
  }),
)
toolbar.update({ align: 'start' })

/* ── 4. 深色组合示例 ──────────────────────────────────────── */

const composedBody = block(
  'composed',
  '深色组合示例',
  '把 Card / FormRow / Field / StatusChip / Toolbar 拼成一个真实的设置面板：颜色全部来自 token，没有一处页面私有色值。',
)
// block() 默认是两列栅格；组合示例要通栏，所以覆盖成单列（--wide 在样式表里
// 定义在基础栅格之后，后写覆盖前写）。
composedBody.classList.add('bio-ui-kit-grid--wide')
const composedPanel = panel(composedBody, '求解设置 · 组合')

const solveSection = mount(
  composedPanel,
  Section({
    title: '求解设置',
    description: '这些值只属于本次会话，不会写回文档；P1b 再把它们接到真实配置。',
  }),
)

const caseSelect = Select({
  options: [
    { value: 'dl', label: '恒载' },
    { value: 'll', label: '活载' },
    { value: 'wl', label: '风载' },
  ],
  value: 'dl',
  onChange: (value) => record(`工况：${value}`),
})
mount(
  solveSection.body,
  FormRow({
    label: '当前工况',
    hint: '显示在表格与结果筛选器里。',
    control: caseSelect.element,
  }),
)

const meshDebug = Switch({
  label: '查看网格',
  checked: false,
  onChange: (checked) => record(`查看网格：${checked ? '开' : '关'}`),
})
mount(
  solveSection.body,
  FormRow({
    label: '查看网格',
    hint: '仅在结果视图生效。',
    control: meshDebug.element,
  }),
)

const toleranceInput = TextInput({
  type: 'number',
  value: '1e-6',
  onInput: (value) => record(`收敛容差：${value}`),
})
mount(
  solveSection.body,
  Field({
    label: '收敛容差',
    hint: '力残差范数低于该值时判定收敛。',
    control: toleranceInput.element,
  }),
)

const composedStatus = mount(
  row(solveSection.body),
  StatusChip({ text: '配置已就绪', tone: 'ok', icon: '✓' }),
)
mount(
  row(solveSection.body),
  Toolbar({
    ariaLabel: '求解命令',
    children: [
      Button({
        label: '开始求解',
        variant: 'primary',
        icon: '▶',
        onClick: () => {
          composedStatus.update({ text: '求解中…', tone: 'info' })
          record('组合示例：开始求解')
        },
      }).element,
      Button({
        label: '检查模型',
        onClick: () => record('组合示例：检查模型'),
      }).element,
      Button({
        label: '重置',
        variant: 'ghost',
        onClick: () => {
          composedStatus.update({ text: '配置已就绪', tone: 'ok', icon: '✓' })
          record('组合示例：重置')
        },
      }).element,
      Spacer().element,
      StatusChip({ text: '求解器：FEM-RS', tone: 'muted' }).element,
      IconButton({
        icon: '⚙',
        ariaLabel: '求解器设置',
        onClick: () => record('组合示例：求解器设置'),
      }).element,
    ],
  }),
)

/* ── 5. 对话框列表 / 表单网格 ─────────────────────────────── */

const dialogPatternsBody = block(
  'dialog-patterns',
  '对话框列表 / 表单网格 DialogListPane / FormGrid',
  '列表标题行固定、条目独立滚动；FormGrid 的标签列宽由调用方传入，compact 只收紧行高与控件高。',
)

const dialogListPanel = panel(dialogPatternsBody, 'DialogListPane（标题行固定）')
const dialogListDemo = make('div', 'bio-ui-kit-dialog-list-demo')
dialogListPanel.append(dialogListDemo)
const demoListItems = [
  ['恒载工况', '恒载', true],
  ['风载工况', '静力', false],
  ['地震工况', '反应谱', false],
  ['模态工况', '模态', false],
  ['屈曲工况', '屈曲', false],
  ['时程工况', '时程', false],
].map(([name, type, active]) => {
  const item = make('button', active ? 'is-active' : '')
  item.type = 'button'
  item.append(make('span', '', name), make('span', 'bio-dialog-list-item-type', type))
  return item
})
const demoDialogList = DialogListPane({
  title: `工况（${demoListItems.length}）`,
  actions: [
    Button({
      label: '＋ 新建',
      size: 'sm',
      variant: 'secondary',
      onClick: () => record('对话框列表：新建工况'),
    }).element,
  ],
  children: demoListItems,
  emptyText: '还没有工况',
  emptyClassName: 'case-list-empty',
})
dialogListDemo.append(demoDialogList.element)

const formGridPanel = panel(dialogPatternsBody, 'FormGrid（2 列 · compact）')
const gridSection = mount(
  formGridPanel,
  Section({ title: '模态参数', density: 'compact' }),
)
const demoGrid = FormGrid({
  columns: 2,
  density: 'compact',
  labelWidth: 88,
  children: [
    FormRow({
      label: '模态阶数',
      control: TextInput({
        type: 'number',
        value: '6',
        onChange: (value) => record(`模态阶数：${value}`),
      }).element,
    }).element,
    FormRow({
      label: '质量源',
      control: Select({
        options: [
          { value: '', label: '默认（材料密度）' },
          { value: 'dead', label: '恒载' },
        ],
        value: '',
        onChange: (value) => record(`质量源：${value === '' ? '默认' : value}`),
      }).element,
    }).element,
    FormRow({
      label: '频率上限',
      control: TextInput({
        value: '100',
        onChange: (value) => record(`频率上限：${value}`),
      }).element,
    }).element,
  ],
})
mount(gridSection.body, demoGrid)

/* ── 6. 事件日志 ──────────────────────────────────────────── */

const eventsBody = block(
  'events',
  '事件日志',
  '每次真实交互都会在这里留一行，用于人工检查与真机验收断言。',
)
const eventsPanel = panel(eventsBody, '最近 9 条')
eventsPanel.append(logBody)
const empty = make('div', 'bio-ui-kit-log-line bio-ui-kit-log-empty', '（还没有交互；点按钮、输入文字或切换开关试试）')
logBody.append(empty)

record('页面就绪：token 与原语样式注入完成')

// 供验收脚本读取的只读状态（不参与视觉）。
window.__BIO_UI_KIT__ = {
  logCount: () => logCount,
  tokenVariables: () => {
    const style = getComputedStyle(document.body)
    return {
      bg: style.getPropertyValue('--bio-bg').trim(),
      accent: style.getPropertyValue('--bio-accent').trim(),
      controlMd: style.getPropertyValue('--bio-control-md').trim(),
    }
  },
}
console.debug('[ui-kit] ready', window.__BIO_UI_KIT__.tokenVariables())
