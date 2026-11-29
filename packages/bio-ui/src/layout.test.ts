import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_SLOT_SIZES,
  DEFAULT_STACK_SECTION_HEIGHT,
  DEFAULT_STACK_SECTION_HEIGHTS,
  LAYOUT_STORAGE_KEY,
  SLOT_SIZE_LIMITS,
  STACK_SECTION_SIZE_LIMITS,
  clampSlotSize,
  clampStackSectionHeight,
  createMemoryLayoutStore,
  createShellLayout,
  defaultStackSectionHeight,
  parseLayoutState,
} from './layout.ts'

test('布局：默认尺寸（左 280 项目浏览器 / 右 312 / 底 148），默认全部展开', () => {
  const layout = createShellLayout()
  assert.equal(layout.state.left, 280)
  assert.equal(layout.state.right, 312)
  assert.equal(layout.state.bottom, 148)
  assert.deepEqual(layout.state.collapsed, { left: false, right: false, bottom: false })
})

test('布局：拖拽范围夹取（左 240–360 / 右 260–460 / 底 90–360）', () => {
  assert.equal(clampSlotSize('left', 10), SLOT_SIZE_LIMITS.left.min)
  assert.equal(clampSlotSize('left', 9999), SLOT_SIZE_LIMITS.left.max)
  assert.equal(clampSlotSize('right', 1), SLOT_SIZE_LIMITS.right.min)
  assert.equal(clampSlotSize('right', 5000), SLOT_SIZE_LIMITS.right.max)
  assert.equal(clampSlotSize('bottom', 5), SLOT_SIZE_LIMITS.bottom.min)
  assert.equal(clampSlotSize('bottom', 1000), SLOT_SIZE_LIMITS.bottom.max)
  // 非有限值退回默认值，而不是 NaN 宽度把布局撑坏
  assert.equal(clampSlotSize('left', Number.NaN), DEFAULT_SLOT_SIZES.left)
  assert.equal(clampSlotSize('right', Number.POSITIVE_INFINITY), DEFAULT_SLOT_SIZES.right)
})

test('布局：setSize 夹取并取整，setSize(NaN) 忽略原值', () => {
  const layout = createShellLayout()
  layout.setSize('left', 300.4)
  assert.equal(layout.state.left, 300)
  layout.setSize('left', 100)
  assert.equal(layout.state.left, SLOT_SIZE_LIMITS.left.min)
  layout.setSize('left', Number.NaN)
  assert.equal(layout.state.left, SLOT_SIZE_LIMITS.left.min, '非有限值不该改变状态')
})

test('布局：宽度/高度持久化到带版本前缀的 key，新建实例能恢复', () => {
  const store = createMemoryLayoutStore()
  const keys: string[] = []
  const tracking = {
    get: (key: string) => {
      keys.push(key)
      return store.get(key)
    },
    set: (key: string, value: string) => {
      keys.push(key)
      store.set(key, value)
    },
  }

  const first = createShellLayout({ store: tracking })
  first.setSize('left', 320)
  first.setSize('right', 400)
  first.setSize('bottom', 240)

  assert.ok(keys.includes(LAYOUT_STORAGE_KEY))
  assert.match(LAYOUT_STORAGE_KEY, /^bio-ui\./)
  assert.match(LAYOUT_STORAGE_KEY, /v\d+$/)

  const second = createShellLayout({ store: tracking })
  assert.equal(second.state.left, 320)
  assert.equal(second.state.right, 400)
  assert.equal(second.state.bottom, 240)
})

test('布局：折叠状态也持久化，toggle 返回新状态', () => {
  const store = createMemoryLayoutStore()
  const first = createShellLayout({ store })
  assert.equal(first.toggle('left'), true)
  assert.equal(first.toggle('bottom'), true)
  assert.equal(first.state.collapsed.left, true)
  assert.equal(first.state.collapsed.bottom, true)

  const second = createShellLayout({ store })
  assert.equal(second.state.collapsed.left, true)
  assert.equal(second.state.collapsed.bottom, true)
  assert.equal(second.state.collapsed.right, false)
})

test('布局：持久化值损坏时退回默认布局并告警，不抛错', () => {
  const warnings: string[] = []
  const broken = parseLayoutState('{不是 JSON', (message) => warnings.push(message))
  assert.deepEqual(broken, {
    left: 280,
    right: 312,
    bottom: 148,
    collapsed: { left: false, right: false, bottom: false },
    collapsedSections: {},
    stackHeights: {},
    dialogs: {},
    ribbon: { tab: '', collapsed: false },
  })
  assert.equal(warnings.length, 1)

  const store = createMemoryLayoutStore()
  store.set(LAYOUT_STORAGE_KEY, 'null')
  const layout = createShellLayout({ store, warn: (message) => warnings.push(message) })
  assert.equal(layout.state.left, DEFAULT_SLOT_SIZES.left)
  assert.ok(warnings.length >= 2)
})

test('布局：读到的尺寸越界/非数字时按默认值或夹取处理', () => {
  const warnings: string[] = []
  const state = parseLayoutState(
    JSON.stringify({
      left: -50,
      right: 'wide',
      bottom: 999,
      collapsed: { left: 'yes', right: true, bottom: null },
    }),
    (message) => warnings.push(message),
  )

  assert.equal(state.left, SLOT_SIZE_LIMITS.left.min, '越界值应夹取而不是丢弃')
  assert.equal(state.right, DEFAULT_SLOT_SIZES.right, '非数字应退回默认')
  assert.equal(state.bottom, SLOT_SIZE_LIMITS.bottom.max)
  assert.equal(state.collapsed.left, false)
  assert.equal(state.collapsed.right, true)
  assert.equal(state.collapsed.bottom, false)
  assert.ok(warnings.length >= 3, `应逐项报告畸形字段，实际：${warnings.join(' | ')}`)
})

test('布局：subscribe 收到变更并可注销；相同值不重复通知', () => {
  const layout = createShellLayout()
  const seen: number[] = []
  const off = layout.subscribe((state) => seen.push(state.left))

  layout.setSize('left', 260)
  layout.setSize('left', 260)
  layout.setCollapsed('left', false)
  off()
  layout.setSize('left', 300)

  assert.deepEqual(seen, [260])
})

test('布局：存储 set 抛错时仍更新内存状态（隐私模式不崩）', () => {
  const warnings: string[] = []
  const store = {
    get: () => null,
    set: () => {
      throw new Error('QuotaExceededError')
    },
  }
  const layout = createShellLayout({ store, warn: (message) => warnings.push(message) })
  layout.setSize('right', 380)
  assert.equal(layout.state.right, 380)
  assert.ok(warnings.some((message) => message.includes('无法持久化')))
})

// ── 堆叠槽位的分区折叠 ────────────────────────────────────────

test('布局：分区折叠状态与尺寸/槽位折叠存在同一个 storage 对象里', () => {
  const store = createMemoryLayoutStore()
  const first = createShellLayout({ store })

  first.setSectionCollapsed('properties', true)
  first.setSectionCollapsed('results', true)

  const raw = store.get(LAYOUT_STORAGE_KEY)
  assert.ok(raw !== null)
  const persisted = JSON.parse(raw) as {
    left: number
    collapsed: Record<string, boolean>
    collapsedSections: Record<string, boolean>
  }
  // 同一个 key、同一个 JSON 对象：不新开 storage key，刷新不会读到两份彼此打架的布局
  assert.equal(persisted.collapsedSections['properties'], true)
  assert.equal(persisted.collapsedSections['results'], true)
  assert.equal('properties' in persisted.collapsed, false, '分区折叠不混进槽位折叠')

  const second = createShellLayout({ store })
  assert.equal(second.state.collapsedSections['properties'], true)
  assert.equal(second.state.collapsedSections['results'], true)
  assert.equal(second.state.collapsedSections['analysis'], undefined, '没折叠过的分区不该出现')

  // 展开后从持久化值里删掉，而不是留一个 false（值越小越不容易被误读）
  second.toggleSection('properties')
  assert.equal(second.toggleSection('results'), false)
  assert.equal(second.state.collapsedSections['properties'], undefined)
  const third = createShellLayout({ store })
  assert.deepEqual(third.state.collapsedSections, {})
})

test('布局：collapsedSections 畸形输入逐项告警并继续，不抛错', () => {
  const warnings: string[] = []
  const state = parseLayoutState(
    JSON.stringify({
      collapsedSections: { properties: true, analysis: 'yes', '': true, results: 1 },
    }),
    (message) => warnings.push(message),
  )

  assert.equal(state.collapsedSections['properties'], true)
  assert.equal(state.collapsedSections['analysis'], undefined)
  assert.equal(state.collapsedSections[''], undefined)
  assert.equal(state.collapsedSections['results'], undefined)
  assert.ok(warnings.length >= 3, `应逐项报告畸形分区，实际：${warnings.join(' | ')}`)

  // 整体不是对象/是数组：当作没存过，而不是让应用起不来
  const arrayValue = parseLayoutState(
    JSON.stringify({ collapsedSections: ['properties'] }),
    () => {},
  )
  assert.deepEqual(arrayValue.collapsedSections, {})
})

test('布局：分区 key 为空时忽略并告警', () => {
  const warnings: string[] = []
  const layout = createShellLayout({ warn: (message) => warnings.push(message) })
  layout.setSectionCollapsed('', true)
  assert.deepEqual(layout.state.collapsedSections, {})
  assert.ok(warnings.some((message) => message.includes('分区 key 不能为空')))
})

// ── 对话框几何 ────────────────────────────────────────────────

test('布局：对话框几何与槽位尺寸存在同一个 storage 对象里，刷新后恢复', () => {
  const store = createMemoryLayoutStore()
  const first = createShellLayout({ store })
  first.setSize('left', 300)
  first.setDialogGeometry('struct.section-define', { left: 120, top: 80, width: 760, height: 520 })
  first.setDialogGeometry('struct.material-define', { left: -40, top: 0, width: 640, height: 480 })

  const raw = store.get(LAYOUT_STORAGE_KEY)
  assert.ok(raw !== null)
  const persisted = JSON.parse(raw) as {
    left: number
    dialogs: Record<string, { left: number; top: number; width: number; height: number }>
  }
  assert.equal(persisted.left, 300, '槽位尺寸不能被对话框几何挤掉')
  assert.deepEqual(persisted.dialogs['struct.section-define'], {
    left: 120,
    top: 80,
    width: 760,
    height: 520,
  })

  const second = createShellLayout({ store })
  assert.equal(second.state.dialogs['struct.section-define']?.width, 760)
  assert.equal(second.state.dialogs['struct.material-define']?.left, -40, '负坐标也要记住')
})

test('布局：畸形对话框几何逐项告警跳过，其它窗口照常恢复', () => {
  const warnings: string[] = []
  const state = parseLayoutState(
    JSON.stringify({
      dialogs: {
        ok: { left: 10, top: 20, width: 640, height: 480 },
        negativeSize: { left: 0, top: 0, width: -1, height: 480 },
        nan: { left: NaN, top: 0, width: 640, height: 480 },
        missing: { left: 0, top: 0 },
        notObject: 'big',
        '': { left: 0, top: 0, width: 640, height: 480 },
      },
    }),
    (message) => warnings.push(message),
  )

  assert.deepEqual(state.dialogs['ok'], { left: 10, top: 20, width: 640, height: 480 })
  assert.equal(state.dialogs['negativeSize'], undefined)
  assert.equal(state.dialogs['missing'], undefined)
  assert.equal(state.dialogs['notObject'], undefined)
  assert.equal(state.dialogs[''], undefined)
  assert.ok(warnings.length >= 5, `应逐项报告畸形对话框，实际：${warnings.join(' | ')}`)

  // dialogs 整体不是对象：当作没存过
  const arrayValue = parseLayoutState(JSON.stringify({ dialogs: ['x'] }), () => {})
  assert.deepEqual(arrayValue.dialogs, {})
})

test('布局：setDialogGeometry 忽略空 id / 非有限值 / 非正宽高，不抛错', () => {
  const warnings: string[] = []
  const layout = createShellLayout({ warn: (message) => warnings.push(message) })
  layout.setDialogGeometry('', { left: 0, top: 0, width: 640, height: 480 })
  layout.setDialogGeometry('bad', { left: Number.NaN, top: 0, width: 640, height: 480 })
  layout.setDialogGeometry('bad', { left: 0, top: 0, width: 0, height: 480 })
  assert.deepEqual(layout.state.dialogs, {})
  assert.ok(warnings.length >= 3, `应逐条告警，实际：${warnings.join(' | ')}`)

  layout.setDialogGeometry('fine', { left: 0.4, top: 9.6, width: 300.5, height: 200.4 })
  assert.deepEqual(layout.state.dialogs['fine'], { left: 0, top: 10, width: 301, height: 200 })
})

// ── 功能区（Ribbon）状态 ──────────────────────────────────────

test('布局：功能区选项卡/折叠写进同一个持久化对象，刷新后恢复', () => {
  const store = createMemoryLayoutStore()
  const first = createShellLayout({ store })

  first.setRibbonState({ tab: 'load', collapsed: true })

  const raw = store.get(LAYOUT_STORAGE_KEY)
  assert.ok(raw !== null)
  const persisted = JSON.parse(raw) as {
    left: number
    ribbon: { tab: string; collapsed: boolean }
  }
  // 同一个 key：功能区状态不能另开一个 storage key（两份状态会互相覆盖）
  assert.equal(persisted.left, 280, '栏宽不能被功能区状态挤掉')
  assert.deepEqual(persisted.ribbon, { tab: 'load', collapsed: true })

  const second = createShellLayout({ store })
  assert.deepEqual(second.state.ribbon, { tab: 'load', collapsed: true })
})

test('布局：功能区状态畸形时逐项告警并按默认/旧值处理', () => {
  const warnings: string[] = []
  const parsed = parseLayoutState(
    JSON.stringify({
      ribbon: { tab: 42, collapsed: 'yes' },
      left: 300,
    }),
    (message) => warnings.push(message),
  )
  assert.deepEqual(parsed.ribbon, { tab: '', collapsed: false })
  assert.equal(parsed.left, 300, '坏的功能区字段不能连累其它布局字段')
  assert.ok(warnings.length >= 2, `应逐项报告，实际：${warnings.join(' | ')}`)

  // ribbon 整体不是对象：当作没存过
  const arrayValue = parseLayoutState(JSON.stringify({ ribbon: ['load'] }), () => {})
  assert.deepEqual(arrayValue.ribbon, { tab: '', collapsed: false })

  // 运行时写入坏值：保留旧值而不是把状态写成半截对象
  const layout = createShellLayout({ warn: (message) => warnings.push(message) })
  layout.setRibbonState({ tab: 'view', collapsed: false })
  layout.setRibbonState({ tab: 7 as unknown as string, collapsed: 'no' as unknown as boolean })
  assert.deepEqual(layout.state.ribbon, { tab: 'view', collapsed: false })
  assert.ok(warnings.length >= 3, `应逐条告警，实际：${warnings.join(' | ')}`)
})

test('布局：功能区相同状态不重复通知', () => {
  const layout = createShellLayout()
  const seen: { tab: string; collapsed: boolean }[] = []
  layout.subscribe((state) => seen.push({ tab: state.ribbon.tab, collapsed: state.ribbon.collapsed }))

  layout.setRibbonState({ tab: 'model', collapsed: false })
  layout.setRibbonState({ tab: 'model', collapsed: false })
  layout.setRibbonState({ tab: 'model', collapsed: true })

  assert.deepEqual(seen, [
    { tab: 'model', collapsed: false },
    { tab: 'model', collapsed: true },
  ])
})

// ── 堆叠分区高度（P7.12 右侧栏固定高度） ──────────────────────

test('布局：分区高度默认值与设计一致（属性 260 / 分析 220），未登记分区用通用默认', () => {
  assert.equal(defaultStackSectionHeight('properties'), 260)
  assert.equal(defaultStackSectionHeight('analysis'), 220)
  assert.equal(defaultStackSectionHeight('results'), DEFAULT_STACK_SECTION_HEIGHT)
  assert.equal(defaultStackSectionHeight('plug.some-panel'), DEFAULT_STACK_SECTION_HEIGHT)
  assert.deepEqual(DEFAULT_STACK_SECTION_HEIGHTS, { properties: 260, analysis: 220 })
  // 默认状态不预填：只有用户真正拖过的分区才进持久化值
  assert.deepEqual(createShellLayout().state.stackHeights, {})
})

test('布局：分区高度夹到 80–4000 并取整（4000 只是持久化护栏）', () => {
  assert.deepEqual(STACK_SECTION_SIZE_LIMITS, { min: 80, max: 4000 })
  assert.equal(clampStackSectionHeight(10), STACK_SECTION_SIZE_LIMITS.min)
  assert.equal(clampStackSectionHeight(9999), STACK_SECTION_SIZE_LIMITS.max)
  assert.equal(clampStackSectionHeight(260.4), 260)
  assert.equal(clampStackSectionHeight(260.6), 261)
  assert.equal(clampStackSectionHeight(Number.NaN), DEFAULT_STACK_SECTION_HEIGHT)
  assert.equal(clampStackSectionHeight(Number.POSITIVE_INFINITY), DEFAULT_STACK_SECTION_HEIGHT)
})

test('布局：setSectionHeight 夹取/取整并通知订阅，相同值不重复通知', () => {
  const layout = createShellLayout()
  const seen: Array<number | undefined> = []
  layout.subscribe((state) => seen.push(state.stackHeights['properties']))

  layout.setSectionHeight('properties', 300.4)
  layout.setSectionHeight('properties', 300.4)
  assert.equal(layout.state.stackHeights['properties'], 300)

  layout.setSectionHeight('properties', 10)
  assert.equal(layout.state.stackHeights['properties'], STACK_SECTION_SIZE_LIMITS.min)
  assert.deepEqual(seen, [300, 80])
})

test('布局：setSectionHeight 对空 key / 非有限值告警并忽略，不抛错', () => {
  const warnings: string[] = []
  const layout = createShellLayout({ warn: (message) => warnings.push(message) })

  layout.setSectionHeight('', 300)
  layout.setSectionHeight('properties', Number.NaN)
  layout.setSectionHeight('analysis', Number.POSITIVE_INFINITY)

  assert.deepEqual(layout.state.stackHeights, {})
  assert.ok(warnings.length >= 3, `应逐条告警，实际：${warnings.join(' | ')}`)
})

test('布局：分区高度与折叠状态存在同一个 storage 对象里，刷新后恢复', () => {
  const store = createMemoryLayoutStore()
  const first = createShellLayout({ store })
  first.setSize('right', 400)
  first.setSectionHeight('properties', 320)
  first.setSectionHeight('analysis', 180)

  const raw = store.get(LAYOUT_STORAGE_KEY)
  assert.ok(raw !== null)
  const persisted = JSON.parse(raw) as {
    right: number
    collapsedSections: Record<string, boolean>
    stackHeights: Record<string, number>
  }
  // 同一个 key：高度不能挤掉栏宽/折叠状态，也不新开 storage key
  assert.equal(persisted.right, 400)
  assert.equal(persisted.collapsedSections['properties'], undefined)
  assert.deepEqual(persisted.stackHeights, { properties: 320, analysis: 180 })

  const second = createShellLayout({ store })
  assert.equal(second.state.stackHeights['properties'], 320)
  assert.equal(second.state.stackHeights['analysis'], 180)
})

test('布局：stackHeights 解析——越界值夹取、坏值逐项告警跳过、默认 {}', () => {
  const warnings: string[] = []
  const state = parseLayoutState(
    JSON.stringify({
      left: 300,
      stackHeights: {
        properties: 5000,
        analysis: 10,
        results: 'tall',
        '': 260,
        missing: null,
        'plug.x': 260.7,
      },
    }),
    (message) => warnings.push(message),
  )

  assert.equal(state.stackHeights['properties'], STACK_SECTION_SIZE_LIMITS.max, '越界值应夹取')
  assert.equal(state.stackHeights['analysis'], STACK_SECTION_SIZE_LIMITS.min)
  assert.equal(state.stackHeights['results'], undefined, '非数字应告警跳过')
  assert.equal(state.stackHeights[''], undefined, '空 key 应告警跳过')
  assert.equal(state.stackHeights['missing'], undefined, 'null 应告警跳过')
  assert.equal(state.stackHeights['plug.x'], 261, '合法值应取整')
  assert.equal(state.left, 300, '坏分区高度不能连累其它布局字段')
  assert.ok(warnings.length >= 3, `应逐项报告畸形分区高度，实际：${warnings.join(' | ')}`)

  // 整个字段不是对象：当作没存过，而不是让应用起不来
  const arrayValue = parseLayoutState(JSON.stringify({ stackHeights: ['260'] }), () => {})
  assert.deepEqual(arrayValue.stackHeights, {})
  const missing = parseLayoutState('{}', () => {})
  assert.deepEqual(missing.stackHeights, {})
})
