/**
 * 设置分区「显示」的**回执**契约（P7.13）。
 *
 * 设置里的显示开关（网格 / 原始构形 / 荷载 / 标签 / 支座 / 自重 / 按组着色）
 * 与显示模式都只是视图偏好：改完立刻生效、没有下一步，所以必须在画布顶部
 * 的短回声里回执一句，而不是悄无声息或落到右下角通知。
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
  store.setShowGrid(true)
  store.setShowUndeformed(false)
  store.setShowLoads(false)
  store.setShowLabels(false)
  store.setShowSupports(false)
  store.setShowGravity(false)
  store.setColorByGroup(false)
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
  gravity: 5,
  colorByGroup: 6,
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

    const gravity = view.checkboxes[TOGGLE_INDEX.gravity]
    gravity.toggle(true)
    assert.equal(shown[6], '已显示自重')

    const undeformed = view.checkboxes[TOGGLE_INDEX.undeformed]
    undeformed.toggle(true)
    assert.equal(shown[7], '已显示原始构形')
    assert.equal(shown.length, 8, '每次开关只回执一条（不重复、不叠加）')
  } finally {
    view.dispose()
    installInfoNotice(null)
  }
})

test('按组着色：用自己的成句词条（不是"显示/隐藏 按组着色"）', () => {
  prepare()
  const shown = capture()
  const view = mount()
  try {
    const colorByGroup = view.checkboxes[TOGGLE_INDEX.colorByGroup]
    colorByGroup.toggle(true)
    assert.equal(store.colorByGroup, true)
    assert.deepEqual(shown, [t('struct.view.colorByGroup.on')])

    colorByGroup.toggle(false)
    assert.equal(shown[1], t('struct.view.colorByGroup.off'))
    assert.equal(shown.length, 2)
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
    // 第一个 Select 是显示模式（之后是鼠标习惯、结果视图）；顺序与 render 一致。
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
