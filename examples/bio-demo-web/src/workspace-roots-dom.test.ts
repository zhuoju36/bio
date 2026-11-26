/**
 * 设置页「工作区根目录」的关键 DOM 行为（Node 单测）。
 *
 * 纯逻辑（校验/请求体/解析）在 `workspace-roots-ui.test.ts`；这里补 DOM 状态机：
 * 列出根 → 添加 → 改名 → 两步移除（确认文案必须写明不删文件），并确认
 * 每次操作都真的发了 POST、根卡片用 StatusChip/Button 原语。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createWorkspaceRootsSection,
} from '../public/workspace-roots.js'
import { createSettingsTestUi, TestElement } from './settings-test-ui.js'

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

function all(node: TestElement): TestElement[] {
  const result: TestElement[] = []
  const visit = (current: TestElement): void => {
    result.push(current)
    for (const child of current.children) visit(child as TestElement)
  }
  visit(node)
  return result
}

const data = (element: TestElement, key: string): string | undefined =>
  (element.dataset as Record<string, string | undefined>)[key]

const byRole = (node: TestElement, role: string): TestElement[] =>
  all(node).filter((element) => data(element, 'role') === role)

const rowByName = (node: TestElement, name: string): TestElement | undefined =>
  all(node).find(
    (element) => data(element, 'role') === 'roots-row' && element.textContent.includes(name),
  )

const waitFor = async (run: () => boolean, label: string): Promise<void> => {
  const started = Date.now()
  while (Date.now() - started < 5000) {
    if (run()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`等待超时：${label}`)
}

test('根目录：列出 / 添加 / 改名 / 两步移除，POST 请求体正确', async () => {
  const { doc, ui } = createSettingsTestUi()
  const globals = globalThis as unknown as { document: unknown }
  const originalDocument = globals.document
  globals.document = doc
  const originalFetch = globalThis.fetch

  /** 服务端权威快照；POST 后按请求改它，GET 返回当前值。 */
  let roots = [
    {
      id: 'default',
      name: '项目',
      path: '/tmp/p98-default',
      isDefault: true,
      exists: true,
      writable: true,
      projectCount: 0,
    },
  ]
  const posts: { action: string; name?: string; path?: string; id?: string }[] = []
  const snapshot = () => ({
    ok: true,
    roots,
    defaultRootId: 'default',
    warnings: [],
    configPath: '/tmp/p98-data/workspace-roots.json',
  })
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url !== '/api/workspace/roots') throw new Error(`未预期的请求：${url}`)
    if ((init?.method ?? 'GET') === 'GET') return json(snapshot())
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      action: string
      name?: string
      path?: string
      id?: string
    }
    posts.push(body)
    if (body.action === 'add') {
      roots = [
        ...roots,
        {
          id: 'root-2',
          name: body.name ?? '',
          path: body.path ?? '',
          isDefault: false,
          exists: true,
          writable: true,
          projectCount: 0,
        },
      ]
    } else if (body.action === 'update') {
      roots = roots.map((root) =>
        root.id === body.id ? { ...root, name: body.name ?? root.name } : root,
      )
    } else if (body.action === 'remove') {
      roots = roots.filter((root) => root.id !== body.id)
    }
    return json(snapshot())
  }) as typeof fetch

  try {
    const section = createWorkspaceRootsSection()
    const container = doc.createElement('div')
    const unmount = section.render(container as never, { ui } as never)
    await waitFor(() => byRole(container, 'roots-row').length === 1, '首屏根列表')
    const defaultRow = byRole(container, 'roots-row')[0]
    assert.ok(defaultRow)
    assert.match(defaultRow.textContent, /默认/u)
    assert.match(defaultRow.textContent, /\/tmp\/p98-default/u)
    assert.equal(
      all(defaultRow).filter((element) => element.classList.contains('bio-ui-chip')).length >= 3,
      true,
      '存在/可写/项目数用 StatusChip',
    )
    assert.equal(
      all(defaultRow).some((element) => element.classList.contains('bio-ui-btn')),
      true,
      '改名/移除用 Button 原语',
    )

    // 添加：输入草稿 → 点主按钮 → 服务端返回新快照
    const nameInput = all(container).find((element) => data(element, 'role') === 'roots-add-name')
    const pathInput = all(container).find((element) => data(element, 'role') === 'roots-add-path')
    assert.ok(nameInput && pathInput)
    nameInput.value = '第二根'
    nameInput.dispatch('input')
    pathInput.value = '/tmp/p98-added'
    pathInput.dispatch('input')
    const addButton = all(container).find((element) => data(element, 'action') === 'add-root')
    assert.ok(addButton)
    addButton.dispatch('click')
    await waitFor(() => byRole(container, 'roots-row').length === 2, '添加后两个根')
    assert.deepEqual(posts[0], { action: 'add', name: '第二根', path: '/tmp/p98-added' })
    assert.ok(rowByName(container, '第二根'), '新根卡片出现')

    // 改名：行内输入 + 保存
    const addedRow = rowByName(container, '第二根')
    assert.ok(addedRow)
    const renameButton = all(addedRow).find((element) => data(element, 'action') === 'rename-root')
    assert.ok(renameButton)
    renameButton.dispatch('click')
    const renameHost = byRole(container, 'roots-rename-input')[0]
    assert.ok(renameHost)
    const renameInput = all(renameHost).find((element) => element.tagName === 'INPUT')
    assert.ok(renameInput, '改名输入框在 TextInput 容器内')
    renameInput.value = '第二根改名'
    renameInput.dispatch('input')
    const saveButton = all(container).find((element) => data(element, 'action') === 'rename-save')
    assert.ok(saveButton)
    saveButton.dispatch('click')
    await waitFor(() => rowByName(container, '第二根改名') !== undefined, '改名后卡片更新')
    assert.deepEqual(posts[1], { action: 'update', id: 'root-2', name: '第二根改名' })

    // 移除：先出确认块，文案写明不删文件；确认后才发 remove
    const renamedRow = rowByName(container, '第二根改名')
    assert.ok(renamedRow)
    const removeButton = all(renamedRow).find((element) => data(element, 'action') === 'remove-root')
    assert.ok(removeButton)
    removeButton.dispatch('click')
    const confirm = byRole(container, 'roots-remove-confirm')[0]
    assert.ok(confirm, '两步移除应先出确认块')
    assert.match(confirm.textContent, /只取消显示/u)
    assert.match(confirm.textContent, /不删除任何文件/u)
    assert.equal(posts.length, 2, '确认前不发 remove 请求')
    const confirmButton = all(container).find((element) => data(element, 'action') === 'remove-confirm')
    assert.ok(confirmButton)
    confirmButton.dispatch('click')
    await waitFor(() => byRole(container, 'roots-row').length === 1, '确认后只剩默认根')
    assert.deepEqual(posts[2], { action: 'remove', id: 'root-2' })

    unmount()
    assert.equal(container.children.length, 0, '卸载后 DOM 清空')
  } finally {
    globalThis.fetch = originalFetch
    globals.document = originalDocument
  }
})
