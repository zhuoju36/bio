/**
 * 输入框下方脚注行的当前项目权限入口（ADR-0084，参考 DSH 的 composer 权限选择器）。
 *
 * 用假的权限 manager 与宿主共享菜单工厂验证：入口只在宿主提供菜单能力时
 * 出现；菜单展示 L0/L1/L2 与说明；选择后立即保存并同步按钮/菜单；夹具与
 * 保存失败都如实禁用或报错，不假装成功。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createAssistantPanel } from '../panel.js'
import {
  createStubDocument,
  findByClass,
  findByTag,
  flush,
} from './dom-stub.js'

function createMemoryStorage() {
  const values = new Map()
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
  }
}

function createFakePermission(initial = {}) {
  const state = {
    loaded: true,
    projectId: 'p1',
    kind: 'project',
    level: 'edit',
    canSetLevel: true,
    persisted: true,
    saving: false,
    error: undefined,
    ...initial,
  }
  const listeners = new Set()
  const saveCalls = []
  let failMessage = null
  const notify = () => {
    for (const listener of [...listeners]) listener({ ...state })
  }
  return {
    state,
    saveCalls,
    snapshot: () => ({ ...state }),
    getLevel: () => state.level,
    subscribe(handler) {
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
    listenerCount: () => listeners.size,
    setFail(message) {
      failMessage = message
    },
    async setLevel(level) {
      saveCalls.push(level)
      state.saving = true
      state.error = undefined
      notify()
      await Promise.resolve()
      if (failMessage !== null) {
        const message = failMessage
        state.saving = false
        state.error = message
        notify()
        throw new Error(message)
      }
      state.saving = false
      state.level = level
      notify()
      return { ...state }
    },
  }
}

function createFakeMenuFactory(document) {
  const created = []
  const createMenu = (options) => {
    const element = document.createElement('div')
    element.setAttribute('aria-label', options.ariaLabel)
    const menu = {
      options,
      items: options.items,
      isOpen: false,
      element,
      destroyed: false,
      setItems(items) {
        this.items = items
      },
      open() {
        this.isOpen = true
      },
      close() {
        if (!this.isOpen) return
        this.isOpen = false
        options.onClose?.()
      },
      toggle() {
        if (this.isOpen) this.close()
        else this.open()
      },
      destroy() {
        this.destroyed = true
      },
    }
    created.push(menu)
    return menu
  }
  return { createMenu, created }
}

function mountWithPermission(initial = {}) {
  const document = createStubDocument()
  const container = document.createElement('div')
  const permission = createFakePermission(initial)
  const menuFactory = createFakeMenuFactory(document)
  const panel = createAssistantPanel({
    readStatus: async () => null,
    fetch: () => Promise.reject(new Error('离线（测试不联网）')),
    storage: createMemoryStorage(),
    getWorkspace: () => ({ id: 'p1', name: '项目一' }),
    permission,
    createMenu: menuFactory.createMenu,
  })
  const unmount = panel.mount(container, {
    workspaceId: null,
    flash: () => {},
    region: () => {
      throw new Error('AI 面板没有声明区域')
    },
    setData: () => {},
  })
  return {
    container,
    document,
    permission,
    menu: menuFactory.created[0],
    unmount,
  }
}

function permissionButton(container) {
  return findByClass(container, 'bio-ai-permission-btn')[0]
}

function permissionLabel(button) {
  return findByClass(button, 'bio-ai-permission-label')[0]
}

function levelItems(menu) {
  return menu.items.slice(1)
}

test('脚注行：权限入口显示当前级别，菜单包含 L0/L1/L2 与说明', () => {
  const context = mountWithPermission()
  const button = permissionButton(context.container)
  assert.ok(button, '应创建脚注行权限入口')
  assert.equal(button.disabled, false)
  assert.equal(button.getAttribute('aria-haspopup'), 'menu')
  assert.equal(button.getAttribute('aria-expanded'), 'false')
  assert.equal(button.dataset['level'], 'edit')
  assert.equal(permissionLabel(button).textContent, '安全编辑')
  assert.match(button.title, /项目权限：L1 安全编辑（默认）/)
  assert.match(button.title, /项目：项目一/)

  const menu = context.menu
  assert.ok(menu, '应使用宿主共享菜单原语')
  assert.equal(menu.options.placement, 'top')
  assert.equal(menu.options.ariaLabel, '选择当前项目的 AI 权限')
  assert.equal(menu.items[0].type, 'header')
  assert.match(menu.items[0].label, /当前项目：项目一/)
  const options = levelItems(menu)
  assert.deepEqual(
    options.map((item) => item.label),
    ['L0 只读', 'L1 安全编辑（默认）', 'L2 项目受控'],
  )
  for (const option of options) {
    assert.equal(option.type, 'checkbox')
    assert.ok(option.description.length > 0, '每一级都要有说明')
    assert.ok(option.icon !== undefined, '每一级都要有图标位')
  }
  assert.deepEqual(options.map((item) => item.checked), [false, true, false])
  assert.equal(options[1].shortcut, '✓')

  button.dispatch('click')
  assert.equal(menu.isOpen, true)
  assert.equal(button.getAttribute('aria-expanded'), 'true')
  button.dispatch('click')
  assert.equal(menu.isOpen, false)
  assert.equal(button.getAttribute('aria-expanded'), 'false')

  context.unmount()
  assert.equal(menu.destroyed, true)
  assert.equal(context.permission.listenerCount(), 0)
})

test('脚注行：权限入口位于斜杠命令说明行首', () => {
  const context = mountWithPermission()
  const button = permissionButton(context.container)
  const form = findByTag(context.container, 'form')[0]
  const foot = findByClass(context.container, 'bio-ai-input-foot')[0]
  const legal = findByClass(foot, 'bio-ai-legal-note')[0]
  assert.ok(button)
  assert.ok(form)
  assert.ok(foot)
  assert.ok(legal)
  assert.equal(findByClass(form, 'bio-ai-permission-btn').length, 0, '权限入口不应留在输入行')
  assert.equal(button.parentNode, foot, '权限入口必须位于脚注行')
  assert.equal(legal.parentNode, foot, '斜杠命令说明必须与权限入口同排')
  const elements = foot.childNodes.filter((node) => node.nodeType === 1)
  assert.equal(elements[0], button, '权限入口必须放在脚注行行首')
  assert.ok(elements.indexOf(button) < elements.indexOf(legal), '权限入口应在斜杠命令说明之前')
  assert.match(legal.textContent, /^\/显示斜杠命令/)
  context.unmount()
})

test('脚注行：选择 L2 立即保存并刷新按钮与菜单', async () => {
  const context = mountWithPermission()
  const button = permissionButton(context.container)
  button.dispatch('click')
  const menu = context.menu
  const l2 = levelItems(menu).find((item) => item.label === 'L2 项目受控')
  assert.ok(l2)
  l2.onSelect()
  assert.deepEqual(context.permission.saveCalls, ['project'], '选择后立即保存')
  await flush()
  assert.equal(permissionLabel(button).textContent, '项目受控')
  assert.equal(button.dataset['level'], 'project')
  assert.equal(button.disabled, false)
  assert.match(button.title, /L2 项目受控/)
  assert.equal(menu.isOpen, false)
  assert.equal(button.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(
    levelItems(menu).map((item) => item.checked),
    [false, false, true],
  )
  context.unmount()
})

test('脚注行：夹具项目禁用入口并显示原因', () => {
  const context = mountWithPermission({
    kind: 'fixture',
    canSetLevel: false,
    reason: '当前工作区是演示夹具，不是磁盘项目；不支持 L2，AI 保持默认 L1。',
  })
  const button = permissionButton(context.container)
  assert.equal(button.disabled, true)
  assert.match(button.title, /演示夹具/)
  assert.equal(permissionLabel(button).textContent, '安全编辑')
  button.dispatch('click')
  assert.equal(context.menu.isOpen, false, '禁用的入口不应能打开菜单')
  assert.ok(
    levelItems(context.menu).every((item) => item.disabled === true),
    '夹具项目的级别项都应禁用',
  )
  context.unmount()
})

test('脚注行：保存失败保留旧级别并显示错误', async () => {
  const context = mountWithPermission()
  context.permission.setFail('当前环境无法访问宿主')
  const button = permissionButton(context.container)
  button.dispatch('click')
  const l2 = levelItems(context.menu).find((item) => item.label === 'L2 项目受控')
  assert.ok(l2)
  l2.onSelect()
  await flush()
  await flush()
  assert.equal(permissionLabel(button).textContent, '安全编辑')
  assert.equal(button.dataset['level'], 'edit')
  assert.match(button.title, /当前环境无法访问宿主/)
  const notices = findByClass(context.container, 'bio-ai-notice')
  assert.ok(
    notices.some((notice) => /保存 AI 项目权限失败/.test(notice.textContent)),
    '保存失败应进入对话提示',
  )
  assert.ok(
    notices.some((notice) => notice.className.split(/\s+/).includes('is-error')),
    '保存失败提示要带错误样式',
  )
  context.unmount()
})
