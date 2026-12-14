/**
 * 设置分区「显示」的**回执**契约（P7.13）。
 *
 * 设置里的显示开关（网格 / 原始构形 / 荷载 / 标签 / 支座 / 端部释放 / 自重）、显示模式
 * 与 P153 的「着色方式」下拉都只是视图偏好：改完立刻生效、没有下一步，所以
 * 必须在画布顶部的短回声里回执一句，而不是悄无声息或落到右下角通知。
 *
 * 这里用最小 UI 原语替身（`Card` / `Checkbox` / `FormRow` / `Select`）渲染整个
 * 分区，然后真的触发控件的 `onChange`——断言的是"用户点一下会发生什么"，不是
 * 某个 helper 被调用。词条走 `t()`，测试不重复写中文，避免与 catalog 漂移。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { installInfoNotice } from './info.js'
import { displaySettings } from './settings.js'
import { store } from './store.js'
import { getLocale, setLocale, t } from './i18n.js'

/** 最小 UI 原语：只实现 settings.js 用到的方法，句柄可被测试触发。 */
function createUi() {
  const checkboxes = []
  const selects = []
  const ui = {
    Select({ options, value, onChange }) {
      const element = { options, value }
      const handle = {
        element,
        update(next) {
          if (next !== null && typeof next === 'object' && 'value' in next) element.value = next.value
        },
        destroy() {},
        choose(next) {
          element.value = next
          onChange(next)
        },
      }
      selects.push(handle)
      return handle
    },
    Checkbox({ checked, onChange }) {
      const element = { checked: checked === true }
      const handle = {
        element,
        update(next) {
          if (next !== null && typeof next === 'object' && 'checked' in next) {
            element.checked = next.checked === true
          }
        },
        destroy() {},
        toggle(next) {
          element.checked = next === true
          onChange(next === true)
        },
      }
      checkboxes.push(handle)
      return handle
    },
    FormRow({ label, hint, control }) {
      return { element: { label, hint, control }, destroy() {} }
    },
    Card({ children }) {
      return { element: { children }, destroy() {} }
    },
  }
  return { ui, checkboxes, selects }
}

function mount() {
  const container = { children: [], append(element) { this.children.push(element) } }
  const created = createUi()
  const dispose = displaySettings.render(container, { ui: created.ui })
  return { ...created, container, dispose }
}

/** 每个用例从已知状态开始；出口注入的替身也在这里重置。 */
function prepare() {
  installInfoNotice(null)
  store.setDisplayMode('wire')
  store.setSurfaceDisplayMode('wire')
  store.setShowGrid(true)
  store.setShowUndeformed(false)
  store.setShowLoads(false)
  store.setShowLabels(false)
  store.setShowSupports(false)
  store.setShowReleases(false)
  store.setShowGravity(false)
  store.setColorMode('default')
}

/** 当前收到的回执。 */
function capture() {
  const shown = []
  installInfoNotice((message) => shown.push(message))
  return shown
}

/** 勾选顺序与 settings.js 的 `toggles` 数组一致。 */
const TOGGLE_INDEX = Object.freeze({
  grid: 0,
  undeformed: 1,
  loads: 2,
  labels: 3,
  supports: 4,
  releases: 5,
  gravity: 6,
})

/**
 * 下拉顺序与 settings.js 的 render 顺序一致：
 * 显示模式 / 面显示 / 单位 / 着色方式 / 结果视图。
 *
 * 「鼠标习惯」下拉已移除（P358：结构视口统一为 CAD3D 的单套映射，
 * 不再有 Rhino/SAP 两套 profile），因此索引整体前移一位。
 */
const SELECT_INDEX = Object.freeze({
  displayMode: 0,
  surfaceMode: 1,
  unitSystem: 2,
  colorMode: 3,
  resultView: 4,
})

test('显示开关：勾选/取消都回执一句（名词取词条，不是硬编码英文）', () => {
  prepare()
  const shown = capture()
  const view = mount()
  try {
    const supports = view.checkboxes[TOGGLE_INDEX.supports]
    supports.toggle(true)
    assert.equal(store.showSupports, true)
    assert.deepEqual(shown, [t('struct.view.toggle.shown', { label: t('struct.view.noun.supports') })])
    assert.equal(shown[0], '已显示支座')

    supports.toggle(false)
    assert.equal(store.showSupports, false)
    assert.equal(shown[1], '已隐藏支座')

    const loads = view.checkboxes[TOGGLE_INDEX.loads]
    loads.toggle(true)
    assert.equal(shown[2], '已显示荷载')
    loads.toggle(false)
    assert.equal(shown[3], '已隐藏荷载')

    const labels = view.checkboxes[TOGGLE_INDEX.labels]
    labels.toggle(true)
    assert.equal(shown[4], '已显示标签')

    const grid = view.checkboxes[TOGGLE_INDEX.grid]
    grid.toggle(false)
    assert.equal(shown[5], '已隐藏网格')

    const releases = view.checkboxes[TOGGLE_INDEX.releases]
    releases.toggle(true)
    assert.equal(store.showReleases, true)
    assert.equal(shown[6], '已显示端部释放标记')
    releases.toggle(false)
    assert.equal(store.showReleases, false)
    assert.equal(shown[7], '已隐藏端部释放标记')

    const gravity = view.checkboxes[TOGGLE_INDEX.gravity]
    gravity.toggle(true)
    assert.equal(shown[8], '已显示自重')

    const undeformed = view.checkboxes[TOGGLE_INDEX.undeformed]
    undeformed.toggle(true)
    assert.equal(shown[9], '已显示原始')
    assert.equal(shown.length, 10, '每次开关只回执一条（不重复、不叠加）')
  } finally {
    view.dispose()
    installInfoNotice(null)
  }
})

test('着色方式：下拉切换回执并写回 store；非法值不播报、外部变更同步 select', () => {
  prepare()
  const shown = capture()
  const view = mount()
  try {
    const colorMode = view.selects[SELECT_INDEX.colorMode]
    assert.equal(colorMode.element.value, 'default')

    colorMode.choose('material')
    assert.equal(store.colorMode, 'material')
    assert.deepEqual(shown, [
      t('struct.view.colorMode.toast', { mode: t('struct.view.colorMode.material') }),
    ])

    colorMode.choose('rainbow')
    assert.equal(store.colorMode, 'material', '非法值被 store 白名单挡住')
    assert.equal(shown.length, 1, '没有真的切换就不回执')

    // 设置分区订阅 store：其它入口（视图命令 / 快捷键）切模式后下拉同步。
    store.setColorMode('group')
    assert.equal(colorMode.element.value, 'group')
  } finally {
    view.dispose()
    installInfoNotice(null)
  }
})

test('显示模式：设置下拉切换后回执"已切换到实体显示"并写回 store', () => {
  prepare()
  const shown = capture()
  const view = mount()
  try {
    // 第一个 Select 是显示模式（之后是面显示 / 单位 / 着色方式 / 结果视图）；
    // 顺序与 render 一致。
    const mode = view.selects[0]
    mode.choose('solid')
    assert.equal(store.displayMode, 'solid')
    assert.deepEqual(shown, ['已切换到实体显示'])

    mode.choose('wire')
    assert.equal(store.displayMode, 'wire')
    assert.equal(shown[1], '已切换到点线显示')
  } finally {
    view.dispose()
    installInfoNotice(null)
  }
})

test('面显示：设置下拉五态切换回执、写回 store；非法值不播报、外部变更同步 select', () => {
  prepare()
  const shown = capture()
  const view = mount()
  try {
    const surface = view.selects[SELECT_INDEX.surfaceMode]
    assert.equal(surface.element.value, 'wire', '默认线框（与 Ribbon 一致）')
    assert.deepEqual(
      surface.element.options.map((option) => option.value),
      ['wire', 'translucent', 'filled', 'solid', 'hidden'],
      '五态顺序：线框 / 半透 / 填充 / 实体 / 隐藏',
    )

    surface.choose('translucent')
    assert.equal(store.surfaceDisplayMode, 'translucent')
    assert.equal(store.displayMode, 'wire', '面模式不碰框架模式')
    assert.deepEqual(shown, [
      t('struct.view.surfaceMode.toast', { mode: t('struct.surface.translucent') }),
    ])

    surface.choose('filled')
    assert.equal(store.surfaceDisplayMode, 'filled')
    assert.equal(shown[1], t('struct.view.surfaceMode.toast', { mode: t('struct.surface.filled') }))

    surface.choose('solid')
    assert.equal(store.surfaceDisplayMode, 'solid')
    assert.equal(shown[2], t('struct.view.surfaceMode.toast', { mode: t('struct.surface.solid') }))

    surface.choose('solidish') // 不在白名单：必须被 store 挡住
    assert.equal(store.surfaceDisplayMode, 'solid')
    assert.equal(shown.length, 3, '没有真的切换就不回执')

    surface.choose('hidden')
    assert.equal(store.surfaceDisplayMode, 'hidden')
    assert.equal(
      shown[3],
      t('struct.view.surfaceMode.toast', { mode: t('struct.surface.hidden') }),
    )

    // 视图页命令 / 旧偏好加载等外部入口改状态后，设置下拉跟着同步。
    store.setSurfaceDisplayMode('wire')
    assert.equal(surface.element.value, 'wire')
  } finally {
    view.dispose()
    installInfoNotice(null)
  }
})

test('i18n：英文界面下显示开关回执是英文（不是回退中文）', () => {
  prepare()
  const shown = capture()
  const previous = getLocale()
  setLocale('en-US')
  const view = mount()
  try {
    view.checkboxes[TOGGLE_INDEX.supports].toggle(true)
    assert.equal(shown[0], 'Showing supports')
    view.checkboxes[TOGGLE_INDEX.supports].toggle(false)
    assert.equal(shown[1], 'Hiding supports')
  } finally {
    view.dispose()
    setLocale(previous)
    installInfoNotice(null)
  }
})

test('卸载后不再订阅 store：之后改显示偏好不会再触发控件同步', () => {
  prepare()
  const shown = capture()
  const view = mount()
  const supports = view.checkboxes[TOGGLE_INDEX.supports]
  view.dispose()

  // 外部（例如视图页命令）改状态：设置分区已经卸载，不应再被同步，也不该回执。
  store.setShowSupports(true)
  assert.equal(supports.element.checked, false, '卸载后旧控件不应再被更新')
  assert.deepEqual(shown, [], '回执只由用户操作触发，store 变化本身不弹提示')
  installInfoNotice(null)
})

test('i18n：displaySettings 标题、选项与开关在 en-US 下切到英文', () => {
  prepare()
  const previous = getLocale()
  setLocale('en-US')
  try {
    assert.equal(displaySettings.title, 'Display')
    const view = mount()
    try {
      const modeSelect = view.selects[SELECT_INDEX.displayMode]
      assert.match(modeSelect.element.options[0].label, /Wireframe/)
      const unitSelect = view.selects[SELECT_INDEX.unitSystem]
      assert.match(unitSelect.element.options[0].label, /force/)
    } finally {
      view.dispose()
    }
  } finally {
    setLocale(previous)
    installInfoNotice(null)
  }
})
