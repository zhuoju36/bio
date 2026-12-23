/**
 * 「设置 → 界面 → 3D 视图」背景分区的契约测试（不启浏览器）。
 *
 * 用最小 UI 原语替身渲染整个分区，断言的是“用户在控件上做的事 → 偏好被写成
 * 什么、界面怎么跟”：
 *  - `default` 保留各视图默认，切到 `custom` 立刻落一个合法自定义色；
 *  - 选预设/改取色器/输入合法颜色都走共享的偏好写入（会广播）；
 *  - “恢复默认”写回 `default`，但不丢本次会话的自定义色；
 *  - 外部写入（别的设置页/窗口）能经订阅同步回模式、色板和颜色输入；
 *  - 卸载后不再接收广播。
 *
 * 非法 hex 的拦截在 `bio-ui` 的 ColorInput 原语里（见
 * `packages/bio-ui/src/primitives.test.ts`）；这里额外钉住设置分区**没有**
 * 把 `onInput`（原始草稿）接到写入路径上。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  VIEWPORT_BACKGROUND_STORAGE_KEY,
  readViewportBackgroundPreference,
  writeViewportBackgroundPreference,
} from '@building-in-one/bio-viewport'
import { DEFAULT_CUSTOM_BACKGROUND, VIEWPORT_BACKGROUND_PRESETS } from '../background-presets.js'
import { t } from '../i18n.js'
import { viewportMessages } from '../messages.js'
import { VIEWPORT_SETTINGS_SECTION_ID, viewportBackgroundSettings } from '../settings.js'

/** `Map` 版 localStorage 替身；测试结束恢复原来的（通常 undefined）。 */
function installStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  const previous = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size
    },
  }
  return {
    map,
    restore() {
      if (previous === undefined) delete globalThis.localStorage
      else globalThis.localStorage = previous
    },
  }
}

/** 最小 UI 原语替身；只实现设置分区实际调用的方法。 */
function createUi() {
  const selects = []
  const palettes = []
  const colorInputs = []
  const buttons = []
  const rows = []
  const cards = []
  const ui = {
    Select(props) {
      const element = {}
      const handle = {
        element,
        value: props.value,
        props,
        updateCount: 0,
        update(patch) {
          handle.updateCount += 1
          if (patch !== null && typeof patch === 'object' && 'value' in patch) {
            handle.value = patch.value
            element.value = patch.value
          }
        },
        destroy() {},
      }
      selects.push(handle)
      return handle
    },
    ColorPalette(props) {
      const handle = {
        element: {},
        value: props.value,
        props,
        destroy() {},
        update(patch) {
          if (patch !== null && typeof patch === 'object' && 'value' in patch) {
            handle.value = patch.value
            handle.props = { ...handle.props, ...patch }
          }
        },
        select(color) {
          handle.value = color
          props.onSelect?.(color)
        },
      }
      palettes.push(handle)
      return handle
    },
    ColorInput(props) {
      const handle = {
        element: {},
        value: props.value,
        props,
        destroy() {},
        update(patch) {
          if (patch !== null && typeof patch === 'object' && 'value' in patch) {
            handle.value = patch.value
            handle.props = { ...handle.props, ...patch }
          }
        },
        emit(color) {
          handle.value = color
          props.onChange?.(color)
        },
      }
      colorInputs.push(handle)
      return handle
    },
    Button(props) {
      const element = {}
      const handle = {
        element,
        disabled: props.disabled === true,
        title: props.title,
        props,
        updateCount: 0,
        update(patch) {
          handle.updateCount += 1
          if (patch !== null && typeof patch === 'object') {
            if ('disabled' in patch) {
              handle.disabled = patch.disabled === true
              element.disabled = handle.disabled
            }
            if ('title' in patch) handle.title = patch.title
          }
        },
        destroy() {},
        click() {
          if (handle.disabled) return
          props.onClick?.()
        },
      }
      buttons.push(handle)
      return handle
    },
    FormRow(props) {
      const handle = {
        element: { hidden: false },
        props,
        destroy() {},
      }
      rows.push(handle)
      return handle
    },
    Card(props) {
      const handle = {
        element: {},
        body: {},
        props,
        destroy() {},
      }
      cards.push(handle)
      return handle
    },
  }
  return { ui, selects, palettes, colorInputs, buttons, rows, cards }
}

function mount() {
  const container = { appended: [], append(element) { this.appended.push(element) } }
  const created = createUi()
  const dispose = viewportBackgroundSettings.render(container, { ui: created.ui })
  return { ...created, container, dispose }
}

/** 当前写入存储的原始值。 */
function stored(storage) {
  return storage.map.get(VIEWPORT_BACKGROUND_STORAGE_KEY)
}

test('词条：中文是源，英文逐条有对应且没有空串', () => {
  const zh = viewportMessages['zh-CN']
  const en = viewportMessages['en-US']
  assert.ok(Object.keys(zh).length > 0)
  for (const [key, value] of Object.entries(zh)) {
    assert.ok(value.length > 0, `中文词条为空：${key}`)
    assert.equal(typeof en[key], 'string', `缺少英文词条：${key}`)
    assert.ok(en[key].length > 0, `英文词条为空：${key}`)
  }
})

test('分区元数据：id/分组/顺序/词条，标题随 i18n 取', () => {
  assert.equal(viewportBackgroundSettings.id, VIEWPORT_SETTINGS_SECTION_ID)
  assert.equal(viewportBackgroundSettings.id, 'bio.viewport')
  assert.equal(viewportBackgroundSettings.group, 'interface')
  assert.equal(viewportBackgroundSettings.order, 30)
  assert.equal(viewportBackgroundSettings.title, t('viewport.settings.title'))
  assert.notEqual(t('viewport.settings.title'), 'viewport.settings.title')
  assert.notEqual(t('viewport.settings.background.mode.default'), 'viewport.settings.background.mode.default')
  // 预设 id 与背景色数据文件一一对应，文案都已在 catalog 里。
  for (const preset of VIEWPORT_BACKGROUND_PRESETS) {
    assert.notEqual(
      t(`viewport.settings.background.preset.${preset.id}`),
      `viewport.settings.background.preset.${preset.id}`,
    )
  }
})

test('首次渲染 default：模式为 default，自定义控件收起，恢复默认禁用', () => {
  const storage = installStorage()
  let mounted
  try {
    mounted = mount()
    assert.equal(mounted.selects[0].value, 'default')
    assert.equal(mounted.palettes[0].value, DEFAULT_CUSTOM_BACKGROUND)
    assert.equal(mounted.colorInputs[0].value, DEFAULT_CUSTOM_BACKGROUND)
    assert.equal(mounted.rows[1].element.hidden, true, '预设行应隐藏')
    assert.equal(mounted.rows[2].element.hidden, true, '颜色输入行应隐藏')
    assert.equal(mounted.buttons[0].disabled, true)
    assert.equal(mounted.cards[0].props.children.length, 3)
    assert.equal(mounted.container.appended[0], mounted.cards[0].element)
    // 只监听合法的 onChange，不把原始草稿接到写入路径。
    assert.equal(mounted.colorInputs[0].props.onInput, undefined)
    assert.equal(stored(storage), undefined, '渲染本身不写偏好')
  } finally {
    mounted?.dispose()
    storage.restore()
  }
})

test('存储里已有自定义色：首次渲染即为 custom 并展开控件（大写也会规范）', () => {
  const storage = installStorage({ [VIEWPORT_BACKGROUND_STORAGE_KEY]: '#ABCDEF' })
  let mounted
  try {
    mounted = mount()
    assert.equal(mounted.selects[0].value, 'custom')
    assert.equal(mounted.palettes[0].value, '#abcdef')
    assert.equal(mounted.colorInputs[0].value, '#abcdef')
    assert.equal(mounted.rows[1].element.hidden, false)
    assert.equal(mounted.rows[2].element.hidden, false)
    assert.equal(mounted.buttons[0].disabled, false)
    assert.equal(stored(storage), '#ABCDEF', '渲染不应改写已存值（核心读取时规范化）')
  } finally {
    mounted?.dispose()
    storage.restore()
  }
})

test('切到 custom：立即写入初始自定义色并展开控件', () => {
  const storage = installStorage()
  let mounted
  try {
    mounted = mount()
    mounted.selects[0].props.onChange('custom')
    assert.equal(stored(storage), DEFAULT_CUSTOM_BACKGROUND)
    assert.equal(readViewportBackgroundPreference(), DEFAULT_CUSTOM_BACKGROUND)
    assert.equal(mounted.selects[0].value, 'custom')
    assert.equal(mounted.palettes[0].value, DEFAULT_CUSTOM_BACKGROUND)
    assert.equal(mounted.buttons[0].disabled, false)
    assert.equal(mounted.rows[1].element.hidden, false)
    assert.equal(mounted.rows[2].element.hidden, false)
  } finally {
    mounted?.dispose()
    storage.restore()
  }
})

test('预设色块 / 颜色输入：写入规范化颜色并保持 custom', () => {
  const storage = installStorage()
  let mounted
  try {
    mounted = mount()
    mounted.selects[0].props.onChange('custom')

    const preset = VIEWPORT_BACKGROUND_PRESETS[3]
    mounted.palettes[0].select(preset.color)
    assert.equal(stored(storage), preset.color)
    assert.equal(mounted.selects[0].value, 'custom')
    assert.equal(mounted.colorInputs[0].value, preset.color)

    // 大写输入也按存储口径落成小写。
    mounted.colorInputs[0].emit('#ABCDEF')
    assert.equal(stored(storage), '#abcdef')
    assert.equal(readViewportBackgroundPreference(), '#abcdef')
    assert.equal(mounted.palettes[0].value, '#abcdef')
  } finally {
    mounted?.dispose()
    storage.restore()
  }
})

test('恢复默认：写回 default 并收起控件；切回 custom 仍记得上次自定义色', () => {
  const storage = installStorage()
  let mounted
  try {
    mounted = mount()
    mounted.selects[0].props.onChange('custom')
    mounted.palettes[0].select('#0a1b2c')
    assert.equal(stored(storage), '#0a1b2c')

    mounted.buttons[0].click()
    assert.equal(stored(storage), 'default')
    assert.equal(mounted.selects[0].value, 'default')
    assert.equal(mounted.buttons[0].disabled, true)
    assert.equal(mounted.rows[1].element.hidden, true)
    assert.equal(mounted.rows[2].element.hidden, true)
    // 不丢上次自定义色：切回 custom 时沿用它，而不是回到第一项预设。
    assert.equal(mounted.palettes[0].value, '#0a1b2c')
    assert.equal(mounted.colorInputs[0].value, '#0a1b2c')

    mounted.selects[0].props.onChange('custom')
    assert.equal(stored(storage), '#0a1b2c')
    assert.equal(mounted.selects[0].value, 'custom')
  } finally {
    mounted?.dispose()
    storage.restore()
  }
})

test('分区兜底：上游误传非法值不写偏好，也不会回退成 default', () => {
  const storage = installStorage()
  let mounted
  try {
    mounted = mount()
    mounted.selects[0].props.onChange('custom')
    mounted.palettes[0].select('#0a1b2c')
    const before = stored(storage)
    assert.equal(before, '#0a1b2c')

    mounted.colorInputs[0].emit('not-a-color')
    assert.equal(stored(storage), before, '非法值不能写进存储')
    assert.equal(readViewportBackgroundPreference(), before)
    assert.equal(mounted.selects[0].value, 'custom', '仍保持自定义模式')
  } finally {
    mounted?.dispose()
    storage.restore()
  }
})

test('外部写入（广播）会同步模式、色板与颜色输入', () => {
  const storage = installStorage()
  let mounted
  try {
    mounted = mount()
    writeViewportBackgroundPreference('#123456')
    assert.equal(mounted.selects[0].value, 'custom')
    assert.equal(mounted.palettes[0].value, '#123456')
    assert.equal(mounted.colorInputs[0].value, '#123456')
    assert.equal(mounted.rows[1].element.hidden, false)
    assert.equal(mounted.buttons[0].disabled, false)

    writeViewportBackgroundPreference('default')
    assert.equal(mounted.selects[0].value, 'default')
    assert.equal(mounted.rows[1].element.hidden, true)
    assert.equal(mounted.rows[2].element.hidden, true)
    assert.equal(mounted.buttons[0].disabled, true)
  } finally {
    mounted?.dispose()
    storage.restore()
  }
})

test('卸载后退订：后续广播不再更新已销毁分区的控件', () => {
  const storage = installStorage()
  let mounted
  try {
    mounted = mount()
    mounted.dispose()
    const before = mounted.selects[0].updateCount
    const buttonBefore = mounted.buttons[0].updateCount
    writeViewportBackgroundPreference('#654321')
    assert.equal(mounted.selects[0].updateCount, before, '退订后不应再收到广播')
    assert.equal(mounted.buttons[0].updateCount, buttonBefore, '退订后按钮也不再被更新')
  } finally {
    storage.restore()
  }
})
