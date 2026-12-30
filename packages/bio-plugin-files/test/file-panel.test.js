/**
 * 文件面板的显示/隐藏隐藏项交互测试。
 *
 * 用 `./dom-stub.js` 的最小 DOM 替身与内存 fetch 替身，不启浏览器、不联网。
 * 覆盖：按钮默认状态、dot 目录/文件过滤、展开态与子目录缓存保留、切换不
 * 触发新的目录请求、locale 切换后 aria-label/title 更新、头部子节点顺序
 * （标题行 → 工作区路径行 → 工作区下拉选择行）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createWorkspaceFilesPanel } from '../client/file-panel.js'
import { getLocale, setLocale } from '../client/i18n.js'
import { click, collectElements, createStubDocument, findByClass, findByData } from './dom-stub.js'

const ROOT_ENTRIES = [
  { name: '.git', kind: 'dir', size: 0, mtimeMs: 1 },
  { name: '.env', kind: 'file', size: 3, mtimeMs: 2 },
  { name: 'src', kind: 'dir', size: 0, mtimeMs: 3 },
  { name: 'README.md', kind: 'file', size: 9, mtimeMs: 4 },
]

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload
    },
  }
}

/**
 * 内存 fetch：根列表固定一个 default 根；目录内容按 path 查表。
 * `requests` 记录完整 URL，用来断言切换隐藏项不会重新拉目录。
 */
function createFetchStub(rootEntries, childrenByPath, rootTruncated) {
  const requests = []
  async function fetchStub(url) {
    const text = String(url)
    requests.push(text)
    const parsed = new URL(text, 'http://stub.local')
    if (parsed.pathname === '/api/workspace/roots') {
      return jsonResponse({
        ok: true,
        roots: [
          {
            id: 'default',
            name: '项目',
            path: '/tmp/ws',
            isDefault: true,
            exists: true,
            writable: true,
            projectCount: 1,
          },
        ],
      })
    }
    if (parsed.pathname === '/api/workspace/files') {
      const path = parsed.searchParams.get('path') ?? ''
      if (path === '') {
        return jsonResponse({
          ok: true,
          root: '/tmp/ws',
          entries: rootEntries,
          truncated: rootTruncated === true,
        })
      }
      const child = childrenByPath[path]
      if (child !== undefined) {
        return jsonResponse({
          ok: true,
          root: '/tmp/ws',
          entries: child.entries,
          truncated: child.truncated === true,
        })
      }
      return jsonResponse(
        { ok: false, error: { code: 'workspace-root-unknown', message: `no ${path}` } },
        404,
      )
    }
    throw new Error(`unexpected fetch ${text}`)
  }
  return { fetch: fetchStub, requests }
}

/** 让挂载后的根列表与在飞请求走完。 */
async function settle() {
  for (let index = 0; index < 4; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

async function withPanel(
  { rootEntries = ROOT_ENTRIES, childrenByPath = {}, rootTruncated = false, shell } = {},
  run,
) {
  const doc = createStubDocument()
  const container = doc.createElement('div')
  const { fetch, requests } = createFetchStub(rootEntries, childrenByPath, rootTruncated)
  const originalFetch = globalThis.fetch
  globalThis.fetch = fetch
  const panel = createWorkspaceFilesPanel({
    injectStylesOnce: () => () => {},
    ...(shell !== undefined ? { shell } : {}),
  })
  const unmount = panel.mount(container)
  await settle()
  try {
    await run({ container, requests })
  } finally {
    unmount()
    globalThis.fetch = originalFetch
  }
}

function entryPaths(container) {
  return collectElements(
    container,
    (element) =>
      String(element.className)
        .split(/\s+/)
        .filter(Boolean)
        .includes('bio-files-entry'),
  ).map((element) => element.dataset.path)
}

function toggleButton(container) {
  return findByData(container, 'role', 'files-toggle-hidden')[0]
}

function entryElement(container, path) {
  return collectElements(container, (element) => element.dataset.path === path)[0]
}

function noteTexts(container) {
  return findByClass(container, 'bio-files-note').map((element) => element.textContent)
}

function requestedPathCount(requests, path) {
  return requests.filter((url) => {
    const parsed = new URL(url, 'http://stub.local')
    return (
      parsed.pathname === '/api/workspace/files' && parsed.searchParams.get('path') === path
    )
  }).length
}

test('隐藏项按钮：标题行右侧图标按钮，默认隐藏 dot 目录和 dot 文件，切换只改视图', async () => {
  await withPanel({}, async ({ container, requests }) => {
    const button = toggleButton(container)
    assert.ok(button, '应有 data-role=files-toggle-hidden 的按钮')
    assert.equal(button.tagName, 'BUTTON')
    assert.equal(button.type, 'button')
    assert.equal(button.textContent, '', '按钮只用图标，不显示文字')
    assert.equal(button.getAttribute('aria-pressed'), 'false')
    assert.equal(button.getAttribute('aria-label'), '显示隐藏项')
    assert.equal(button.title, '显示隐藏项')

    const titleRow = findByClass(container, 'bio-files-title-row')[0]
    const spacer = findByClass(titleRow, 'bio-files-spacer')[0]
    assert.ok(titleRow.children.includes(button), '按钮位于标题行')
    assert.ok(
      titleRow.children.indexOf(button) > titleRow.children.indexOf(spacer),
      '按钮位于标题行右侧',
    )
    const refresh = findByClass(container, 'bio-files-refresh')[0]
    assert.equal(refresh.textContent, '刷新', '刷新按钮保持文字')

    let svg = button.children.find((child) => child.tagName === 'SVG')
    assert.ok(svg, '按钮内应使用内联 SVG 图标')
    assert.equal(svg.getAttribute('data-icon'), 'eye-off')
    assert.deepEqual(entryPaths(container), ['src', 'README.md'], '默认隐藏 .git 与 .env')

    const requestCount = requests.length
    click(button)
    assert.equal(button.getAttribute('aria-pressed'), 'true')
    assert.equal(button.getAttribute('aria-label'), '隐藏隐藏项')
    assert.equal(button.title, '隐藏隐藏项')
    svg = button.children.find((child) => child.tagName === 'SVG')
    assert.equal(svg.getAttribute('data-icon'), 'eye')
    assert.deepEqual(
      entryPaths(container),
      ['.git', 'src', '.env', 'README.md'],
      '显示后 dot 目录和 dot 文件都出现',
    )
    assert.equal(requests.length, requestCount, '切换隐藏项不重新请求目录')

    click(button)
    assert.equal(button.getAttribute('aria-pressed'), 'false')
    assert.equal(button.getAttribute('aria-label'), '显示隐藏项')
    assert.equal(button.title, '显示隐藏项')
    assert.deepEqual(entryPaths(container), ['src', 'README.md'])
  })
})

test('切换隐藏项保留展开状态与子目录缓存：隐藏再显示不重复请求', async () => {
  const rootEntries = [
    { name: '.config', kind: 'dir', size: 0, mtimeMs: 5 },
    { name: 'src', kind: 'dir', size: 0, mtimeMs: 3 },
    { name: 'README.md', kind: 'file', size: 9, mtimeMs: 4 },
  ]
  const childrenByPath = {
    '.config': {
      entries: [{ name: 'settings.json', kind: 'file', size: 1, mtimeMs: 6 }],
      truncated: false,
    },
    src: {
      entries: [
        { name: '.cache', kind: 'file', size: 2, mtimeMs: 7 },
        { name: 'app.js', kind: 'file', size: 8, mtimeMs: 8 },
      ],
      truncated: false,
    },
  }
  await withPanel({ rootEntries, childrenByPath }, async ({ container, requests }) => {
    const button = toggleButton(container)

    click(entryElement(container, 'src'))
    await settle()
    assert.deepEqual(entryPaths(container), ['src', 'src/app.js', 'README.md'])

    click(button)
    assert.deepEqual(
      entryPaths(container),
      ['.config', 'src', 'src/.cache', 'src/app.js', 'README.md'],
    )

    click(entryElement(container, '.config'))
    await settle()
    assert.ok(entryPaths(container).includes('.config/settings.json'))
    assert.equal(entryElement(container, '.config').getAttribute('aria-expanded'), 'true')
    assert.equal(requestedPathCount(requests, '.config'), 1)

    click(button)
    assert.deepEqual(
      entryPaths(container),
      ['src', 'src/app.js', 'README.md'],
      '隐藏后 dot 目录、其子项和隐藏子文件都不再渲染',
    )
    assert.equal(entryElement(container, 'src').getAttribute('aria-expanded'), 'true')

    click(button)
    assert.deepEqual(
      entryPaths(container),
      ['.config', '.config/settings.json', 'src', 'src/.cache', 'src/app.js', 'README.md'],
    )
    assert.equal(entryElement(container, '.config').getAttribute('aria-expanded'), 'true')
    assert.ok(entryPaths(container).includes('.config/settings.json'))
    assert.equal(
      requestedPathCount(requests, '.config'),
      1,
      '隐藏再显示使用缓存，不重新请求 .config',
    )
    assert.equal(requestedPathCount(requests, 'src'), 1, 'src 的展开缓存同样保留')
  })
})

test('locale 切换后隐藏项按钮的 aria-label / title 跟随更新', async () => {
  const originalLocale = getLocale()
  try {
    await withPanel({}, async ({ container }) => {
      const button = toggleButton(container)
      setLocale('en-US')
      assert.equal(button.getAttribute('aria-label'), 'Show hidden items')
      assert.equal(button.title, 'Show hidden items')
      click(button)
      assert.equal(button.getAttribute('aria-label'), 'Hide hidden items')
      assert.equal(button.title, 'Hide hidden items')
      setLocale('zh-CN')
      assert.equal(button.getAttribute('aria-label'), '隐藏隐藏项')
      assert.equal(button.title, '隐藏隐藏项')
    })
  } finally {
    setLocale(originalLocale)
  }
})

test('根目录只含隐藏项时：默认显示空目录，截断提示仍保留', async () => {
  const rootEntries = [
    { name: '.a', kind: 'file', size: 1, mtimeMs: 1 },
    { name: '.b', kind: 'file', size: 1, mtimeMs: 2 },
  ]
  await withPanel({ rootEntries, rootTruncated: true }, async ({ container }) => {
    assert.deepEqual(entryPaths(container), [])
    assert.deepEqual(noteTexts(container), ['空目录', '仅显示前 500 项'])

    click(toggleButton(container))
    assert.deepEqual(entryPaths(container), ['.a', '.b'])
    assert.deepEqual(noteTexts(container), ['仅显示前 500 项'])
  })
})

test('头部 DOM 顺序：路径行在下拉选择行正上方，选择器挂在 projectRow 内', async () => {
  const mountedContainers = []
  let detached = false
  const shell = {
    mountWorkspaceSelect(container) {
      mountedContainers.push(container)
      const select = container.ownerDocument.createElement('select')
      select.className = 'bio-workspace-select'
      container.append(select)
      return () => {
        detached = true
        select.remove()
      }
    },
  }

  await withPanel({ shell }, async ({ container }) => {
    const head = findByClass(container, 'bio-files-head')[0]
    const titleRow = findByClass(container, 'bio-files-title-row')[0]
    const rootPathEl = findByClass(container, 'bio-files-root')[0]
    const projectRow = findByClass(container, 'bio-files-project-row')[0]
    assert.ok(head && titleRow && rootPathEl && projectRow, '头部各行均应存在')

    assert.deepEqual(head.children, [titleRow, rootPathEl, projectRow])
    const rootIndex = head.children.indexOf(rootPathEl)
    const projectIndex = head.children.indexOf(projectRow)
    assert.ok(rootIndex < projectIndex, '路径行索引小于工作区选择器行索引')
    assert.equal(projectIndex, rootIndex + 1, '选择器行紧接在路径行正下方')
    assert.equal(head.children[head.children.length - 1], projectRow, '选择器行是头部最后一个子节点')

    assert.equal(rootPathEl.title, '/tmp/ws', '路径行 title 为当前工作区绝对路径')
    assert.ok(rootPathEl.textContent.includes('/tmp/ws'), '路径行文案包含工作区路径')

    assert.deepEqual(mountedContainers, [projectRow], 'mountWorkspaceSelect 挂在 projectRow 上')
    assert.equal(projectRow.children.length, 1)
    const select = findByClass(projectRow, 'bio-workspace-select')[0]
    assert.ok(select, 'projectRow 内存在 .bio-workspace-select')
    assert.equal(select.parentNode, projectRow)
    assert.equal(select, projectRow.children[0])
  })

  assert.equal(detached, true, '卸载时调用外壳返回的 detach 归还选择器')
})

test('头部 DOM 顺序：宿主没有 mountWorkspaceSelect 时不报错且保持标题/路径/选择器行顺序', async () => {
  const hostCases = [
    ['未提供 shell', undefined],
    ['shell 无 mountWorkspaceSelect', {}],
    ['shell 为 null', null],
  ]
  for (const [label, shell] of hostCases) {
    await withPanel({ shell }, async ({ container }) => {
      const head = findByClass(container, 'bio-files-head')[0]
      const rootPathEl = findByClass(container, 'bio-files-root')[0]
      const projectRow = findByClass(container, 'bio-files-project-row')[0]
      assert.ok(head && rootPathEl && projectRow, `${label}：头部各节点均正常创建`)

      const rootIndex = head.children.indexOf(rootPathEl)
      const projectIndex = head.children.indexOf(projectRow)
      assert.ok(rootIndex >= 0 && projectIndex >= 0, `${label}：路径行与选择器行都在头部内`)
      assert.ok(rootIndex < projectIndex, `${label}：路径行索引小于选择器行索引`)
      assert.equal(projectIndex, rootIndex + 1, `${label}：选择器行紧接在路径行正下方`)
      assert.deepEqual(
        head.children.map((child) => child.className),
        ['bio-files-title-row', 'bio-files-root', 'bio-files-project-row'],
        `${label}：头部子节点顺序为 标题行 → 路径行 → 选择器行`,
      )

      assert.equal(findByClass(container, 'bio-workspace-select').length, 0, `${label}：不注入选择器`)
      assert.equal(projectRow.children.length, 0, `${label}：projectRow 为空容器`)
      assert.equal(rootPathEl.title, '/tmp/ws', `${label}：路径行仍正常显示工作区路径`)
    })
  }
})
