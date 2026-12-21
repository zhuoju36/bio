/**
 * 视图页签「框架与索」组的「释放」开关（需求 8 的工作台侧）契约测试。
 *
 * 钉住的是**跨插件契约与按钮语义**：
 *  - 事件名逐字是 `bio:struct-show-releases`、`detail = { visible: boolean }`；
 *  - 按钮按下态由 `checked()` 表达（不写进标题，避免宽度跳动）；
 *  - 持久化：刷新后按 localStorage 恢复；视口侧的显示偏好优先（只读镜像）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  RELEASES_COMMAND_GROUP,
  RELEASES_COMMAND_ID,
  RELEASES_COMMAND_TAB,
  RELEASES_STORAGE_KEY,
  SHOW_RELEASES_EVENT,
  STRUCT_DISPLAY_STORAGE_KEY,
  createReleaseDisplayCommand,
  dispatchShowReleases,
  readShowReleases,
  writeShowReleases,
} from '../release-display.js'

/** 最小 Storage 替身（与 localStorage 同形）。 */
function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null
    },
    setItem(key, value) {
      map.set(key, String(value))
    },
  }
}

/** 只记录 dispatchEvent 的 window 替身。 */
function memoryWindow() {
  const events = []
  return {
    events,
    dispatchEvent(event) {
      events.push(event)
      return true
    },
  }
}

test('事件名逐字契约：bio:struct-show-releases，detail = { visible }', () => {
  assert.equal(SHOW_RELEASES_EVENT, 'bio:struct-show-releases')
  const win = memoryWindow()
  assert.equal(dispatchShowReleases(win, true), true)
  assert.equal(win.events.length, 1)
  assert.equal(win.events[0].type, 'bio:struct-show-releases')
  assert.deepEqual(win.events[0].detail, { visible: true })

  assert.equal(dispatchShowReleases(win, false), true)
  assert.deepEqual(win.events[1].detail, { visible: false })

  // 没有窗口（Node / 服务端渲染）时静默跳过，不抛
  assert.equal(dispatchShowReleases(null, true), false)
})

test('持久化：默认关；本模块键往返；视口显示偏好优先（只读镜像）', () => {
  const storage = memoryStorage()
  assert.equal(readShowReleases(storage), false, '与视口默认值一致：默认不画释放标记')

  assert.equal(writeShowReleases(storage, true), true)
  assert.equal(storage.map.get(RELEASES_STORAGE_KEY), 'true')
  assert.equal(readShowReleases(storage), true)
  writeShowReleases(storage, false)
  assert.equal(readShowReleases(storage), false)

  // 视口侧设置页也能改开关：它写自己的显示偏好。刷新后 Ribbon 必须跟着它，
  // 否则按钮显示"关"、画布却在画释放标记。
  const structStorage = memoryStorage({
    [STRUCT_DISPLAY_STORAGE_KEY]: JSON.stringify({ showReleases: true, showNodes: true }),
  })
  assert.equal(readShowReleases(structStorage), true)

  // 坏 JSON 不是"关闭"：继续看本模块自己的键
  const broken = memoryStorage({
    [STRUCT_DISPLAY_STORAGE_KEY]: '{not json',
    [RELEASES_STORAGE_KEY]: 'true',
  })
  assert.equal(readShowReleases(broken), true)

  // localStorage 被禁用（getItem/setItem 抛）时回落默认，不抛
  const throwing = {
    getItem() {
      throw new Error('SecurityError')
    },
    setItem() {
      throw new Error('QuotaExceededError')
    },
  }
  assert.equal(readShowReleases(throwing), false)
  assert.equal(writeShowReleases(throwing, true), false)
})

test('命令描述：视图页签「框架与索」组、勾选槽表达按下态、order 排在显示按钮之后', () => {
  const storage = memoryStorage()
  const win = memoryWindow()
  const notices = []
  const handle = createReleaseDisplayCommand({
    storage,
    targetWindow: win,
    notify: (message, kind) => notices.push({ message, kind }),
  })
  const { command } = handle

  assert.equal(command.id, RELEASES_COMMAND_ID)
  assert.equal(command.tab, RELEASES_COMMAND_TAB)
  assert.equal(command.tab, 'view')
  assert.equal(command.group, RELEASES_COMMAND_GROUP)
  assert.equal(command.group, 'frames')
  assert.equal(command.groupLabel(), '框架与索', '与视图页签「框架与索」组一致')
  assert.equal(command.order, 54, '框架显示 50–52 / 局部轴 53 之后')
  assert.equal(command.size, 'small')
  // 标题是函数（切语言后 refresh 重算），且不携带 ✓
  assert.equal(typeof command.title, 'function')
  assert.equal(command.title().includes('✓'), false)

  // 默认关
  assert.equal(command.checked(), false)
  assert.equal(handle.visible, false)

  command.run()
  assert.equal(command.checked(), true, '打开后按钮进入按下态')
  assert.equal(storage.map.get(RELEASES_STORAGE_KEY), 'true')
  assert.deepEqual(
    win.events.map((event) => event.detail),
    [{ visible: true }],
  )
  assert.deepEqual(notices, [{ message: '释放标记：显示', kind: 'info' }])

  command.run()
  assert.equal(command.checked(), false)
  assert.deepEqual(
    win.events.map((event) => event.detail),
    [{ visible: true }, { visible: false }],
  )

  // 相同值不重复派发（避免每次 refresh 重建视口释放层）
  assert.equal(handle.setVisible(false), false)
  assert.equal(win.events.length, 2)
})

test('刷新后恢复按下态：sync() 补发当前（持久化的）意图', () => {
  const storage = memoryStorage({ [RELEASES_STORAGE_KEY]: 'true' })
  const win = memoryWindow()
  const handle = createReleaseDisplayCommand({ storage, targetWindow: win })
  assert.equal(handle.command.checked(), true, '刷新后按钮保持按下态')

  assert.equal(handle.sync(), true)
  assert.deepEqual(win.events[0].detail, { visible: true })
})
