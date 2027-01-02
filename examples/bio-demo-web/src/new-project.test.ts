/**
 * 宿主「文件 → 新建项目」的纯逻辑契约测试。
 *
 * 对话框的 DOM 由真机验收覆盖；这里钉住的是**决策点**：
 *  - 项目名校验与服务端同一套规则（非法名不发请求）；
 *  - 目录列表过滤（只显示普通目录、跳过隐藏/node_modules、畸形条目不崩）；
 *  - 路径拼接/面包屑/预览；
 *  - 创建成功后必须"刷新列表 → 登记 → 选中新项目"；列表刷新失败时项目仍
 *    能打开（不能出现"创建了但打不开"）。
 *
 * `fetch` 用真实 `Response` 对象（Node 有），不 mock 响应形状——否则"夹具与
 * 真实 Response 不一致"这类错误测不出来。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale } from '@building-in-one/bio-i18n'

import {
  NEW_PROJECT_ENDPOINTS,
  breadcrumbsOf,
  childPathOf,
  createProjectFlow,
  createProjectRequest,
  directoryNamesOf,
  fetchProjectDirectories,
  normalizeDirectoryPath,
  openNewProjectDialog,
  parentPathOf,
  projectPathPreview,
  validateProjectName,
} from '../public/new-project.js'

/* ────────────────────────────── 假 HTTP ────────────────────────────── */

type Route = Response | ((target: URL, options: RequestInit) => Response | Promise<Response>)

interface FetchCall {
  readonly url: string
  readonly search: string
  readonly options: RequestInit
}

/** 按 URL pathname 路由的 fetch 替身；返回真实 `Response`。 */
function routedFetch(routes: Record<string, Route>): {
  fetch: typeof fetch
  calls: FetchCall[]
} {
  const calls: FetchCall[] = []
  const fetchImpl = async (
    url: string | URL | Request,
    options: RequestInit = {},
  ): Promise<Response> => {
    const target = new URL(String(url), 'http://localhost')
    calls.push({ url: target.pathname, search: target.search, options })
    const route = routes[target.pathname]
    if (route === undefined) throw new Error(`测试没有配置请求：${target.pathname}`)
    return typeof route === 'function' ? route(target, options) : route
  }
  return { fetch: fetchImpl as typeof fetch, calls }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface WorkspaceItem {
  readonly id: string
  readonly name: string
  readonly description: string
}

interface FakeShellCalls {
  readonly setWorkspaces: WorkspaceItem[][]
  readonly selectWorkspace: string[]
}

/** 一个只记录调用的外壳替身。 */
function fakeShell(): {
  calls: FakeShellCalls
  setWorkspaces(workspaces: WorkspaceItem[]): void
  selectWorkspace(id: string): void
} {
  const calls: FakeShellCalls = { setWorkspaces: [], selectWorkspace: [] }
  return {
    calls,
    setWorkspaces(workspaces) {
      calls.setWorkspaces.push(workspaces)
    },
    selectWorkspace(id) {
      calls.selectWorkspace.push(id)
    },
  }
}

/* ───────────────────────────── 名称校验 ───────────────────────────── */

test('名称校验：空 / 超长 / 非法字符 / 隐藏名 / node_modules 都在客户端被拒绝', () => {
  assert.deepEqual(validateProjectName('  测试项目  '), { ok: true, name: '测试项目' })

  const invalidNames: readonly (readonly [string, RegExp])[] = [
    ['', /不能为空/u],
    ['   ', /不能为空/u],
    ['a'.repeat(81), /最多 80/u],
    ['a/b', /不能包含/u],
    ['a\\b', /不能包含/u],
    ['a:b', /不能包含/u],
    ['a?b', /不能包含/u],
    ['a\u0001b', /控制字符/u],
    ['.hidden', /不能以 \. 开头/u],
    ['node_modules', /node_modules/u],
  ]
  for (const [name, pattern] of invalidNames) {
    const result = validateProjectName(name)
    assert.equal(result.ok, false, `${JSON.stringify(name)} 应被拒绝`)
    assert.match(result.message, pattern)
  }
  assert.equal(validateProjectName(null).ok, false)
})

test('新建项目文案：英文 locale 下校验/加载错误用英文，切回中文恢复', async () => {
  setLocale('en-US')
  try {
    const missing = validateProjectName('')
    assert.equal(missing.ok, false)
    if (!missing.ok) assert.match(missing.message, /Project name is required/u)
    const illegal = validateProjectName('a/b')
    assert.equal(illegal.ok, false)
    if (!illegal.ok) assert.match(illegal.message, /must not contain/u)
    const routed = routedFetch({
      [NEW_PROJECT_ENDPOINTS.files]: () => jsonResponse({ ok: false }),
    })
    const listed = await fetchProjectDirectories({
      fetchImpl: routed.fetch,
      rootId: '',
      path: '',
    })
    assert.equal(listed.ok, false)
    if (!listed.ok) {
      assert.match(listed.message, /Reading the folder failed/u)
      assert.match(listed.message, /response is not \{ ok: true, entries \}/u)
    }
  } finally {
    setLocale('zh-CN')
  }
  const missingZh = validateProjectName('')
  assert.equal(missingZh.ok, false)
  if (!missingZh.ok) assert.match(missingZh.message, /项目名不能为空/u)
})

/* ───────────────────────────── 目录列表 ───────────────────────────── */

test('目录列表：只保留普通目录，跳过隐藏目录/node_modules，畸形条目跳过', () => {
  const names = directoryNamesOf([
    { name: 'B组', kind: 'dir' },
    { name: 'A组', kind: 'dir' },
    { name: 'file.txt', kind: 'file' },
    { name: '.git', kind: 'dir' },
    { name: 'node_modules', kind: 'dir' },
    { name: 'link', kind: 'other' },
    { name: '', kind: 'dir' },
    { name: 42, kind: 'dir' },
    null,
    'not-an-object',
  ])
  assert.deepEqual(names, ['A组', 'B组'])
  assert.deepEqual(directoryNamesOf(undefined), [])
})

test('路径：规范化 / 上一级 / 子目录 / 面包屑 / 预览', () => {
  assert.equal(normalizeDirectoryPath('/A组/B组/'), 'A组/B组')
  assert.equal(normalizeDirectoryPath('A组//B组'), 'A组/B组')
  assert.equal(normalizeDirectoryPath('..'), '')
  assert.equal(normalizeDirectoryPath('A组/../B组'), 'A组/B组')
  assert.equal(normalizeDirectoryPath('.git'), '')

  assert.equal(parentPathOf('A组/B组'), 'A组')
  assert.equal(parentPathOf('A组'), '')
  assert.equal(parentPathOf(''), '')
  assert.equal(childPathOf('A组', 'B组'), 'A组/B组')
  assert.equal(childPathOf('', 'B组'), 'B组')

  assert.deepEqual(breadcrumbsOf('A组/B组'), [
    { label: '根目录', path: '' },
    { label: 'A组', path: 'A组' },
    { label: 'B组', path: 'A组/B组' },
  ])
  assert.deepEqual(breadcrumbsOf(''), [{ label: '根目录', path: '' }])

  assert.equal(projectPathPreview('', '测试项目'), '测试项目')
  assert.equal(projectPathPreview('A组', '测试项目'), 'A组/测试项目')
  assert.equal(projectPathPreview('A组', ''), 'A组/…')
})

/* ───────────────────────────── 目录请求 ───────────────────────────── */

test('fetchProjectDirectories：query 编码中文路径，过滤文件，截断标记透出', async () => {
  const routed = routedFetch({
    [NEW_PROJECT_ENDPOINTS.files]: () =>
      jsonResponse({
        ok: true,
        root: '/tmp/ws',
        path: '测试组',
        entries: [
          { name: '子目录', kind: 'dir' },
          { name: 'readme.txt', kind: 'file' },
          { name: '.hidden', kind: 'dir' },
        ],
        truncated: true,
      }),
  })
  const result = await fetchProjectDirectories({ fetchImpl: routed.fetch, path: '测试组' })
  assert.ok(result.ok)
  assert.equal(result.path, '测试组')
  assert.deepEqual(result.entries, ['子目录'])
  assert.equal(result.truncated, true)
  assert.equal(routed.calls[0]?.search, `?path=${encodeURIComponent('测试组')}`)
})

test('fetchProjectDirectories：404/500 用服务端原文，网络异常折成可读消息', async () => {
  const routed = routedFetch({
    [NEW_PROJECT_ENDPOINTS.files]: () =>
      jsonResponse({ ok: false, error: { code: 'workspace-not-directory', message: '不是目录：x' } }, 404),
  })
  const failed = await fetchProjectDirectories({ fetchImpl: routed.fetch, path: 'x' })
  assert.ok(!failed.ok)
  assert.equal(failed.message, '不是目录：x')

  const offline = await fetchProjectDirectories({
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED')
    },
    path: '',
  })
  assert.ok(!offline.ok)
  assert.match(offline.message, /读取目录失败：ECONNREFUSED/u)
})

/* ───────────────────────────── 创建请求 ───────────────────────────── */

test('createProjectRequest：POST parent+name，成功返回 id/name/path；非法名不发请求', async () => {
  const routed = routedFetch({
    [NEW_PROJECT_ENDPOINTS.create]: () =>
      jsonResponse({ id: 'fs:A组/测试项目', name: '测试项目', path: 'A组/测试项目' }),
  })
  const result = await createProjectRequest({
    fetchImpl: routed.fetch,
    parent: 'A组',
    name: '测试项目',
  })
  assert.deepEqual(result, {
    ok: true,
    id: 'fs:A组/测试项目',
    name: '测试项目',
    path: 'A组/测试项目',
  })
  assert.equal(routed.calls.length, 1)
  assert.equal(routed.calls[0]?.options.method, 'POST')
  assert.deepEqual(JSON.parse(String(routed.calls[0]?.options.body)), {
    parent: 'A组',
    name: '测试项目',
  })

  const invalid = await createProjectRequest({ fetchImpl: routed.fetch, parent: '', name: 'a/b' })
  assert.ok(!invalid.ok)
  assert.match(invalid.message, /不能包含/u)
  assert.equal(routed.calls.length, 1, '客户端校验失败不应发请求')
})

test('createProjectRequest：400 原样显示服务端 message（同名/父目录不存在/越界）', async () => {
  const routed = routedFetch({
    [NEW_PROJECT_ENDPOINTS.create]: () =>
      jsonResponse(
        {
          error: {
            code: 'workspace-project-exists',
            message: '目录已存在：测试项目；请换一个项目名，或进入该目录打开已有项目。',
          },
        },
        400,
      ),
  })
  const result = await createProjectRequest({ fetchImpl: routed.fetch, parent: '', name: '测试项目' })
  assert.ok(!result.ok)
  assert.equal(result.status, 400)
  assert.match(result.message, /目录已存在/u)
})

/* ───────────────────────────── 创建流程 ───────────────────────────── */

test('创建流程：创建 → 刷新列表 → setWorkspaces → selectWorkspace（自动打开）', async () => {
  const routed = routedFetch({
    [NEW_PROJECT_ENDPOINTS.create]: () =>
      jsonResponse({ id: 'fs:测试项目', name: '测试项目', path: '测试项目' }),
    [NEW_PROJECT_ENDPOINTS.workspaces]: () =>
      jsonResponse({
        workspaces: [
          { id: 'portal-frame', name: '门式刚架', description: '夹具' },
          { id: 'fs:测试项目', name: '测试项目', description: '测试项目' },
        ],
      }),
  })
  const shell = fakeShell()
  const notifications: { message: string; kind: string | undefined }[] = []
  const statuses: string[] = []
  const result = await createProjectFlow({
    fetchImpl: routed.fetch,
    parent: '',
    name: '测试项目',
    shell,
    notify: (message: string, kind?: string) => notifications.push({ message, kind }),
    setStatus: (text: string) => statuses.push(text),
  })

  assert.ok(result.ok)
  assert.equal(result.id, 'fs:测试项目')
  assert.equal(shell.calls.setWorkspaces.length, 1)
  assert.deepEqual(
    shell.calls.setWorkspaces[0]?.map((workspace) => workspace.id),
    ['portal-frame', 'fs:测试项目'],
  )
  assert.deepEqual(shell.calls.selectWorkspace, ['fs:测试项目'])
  assert.deepEqual(notifications, [{ message: '已创建项目 测试项目', kind: 'info' }])
  assert.equal(statuses.at(-1), '已创建项目 测试项目')
  assert.equal(routed.calls.map((call) => call.url).join(','), [
    NEW_PROJECT_ENDPOINTS.create,
    NEW_PROJECT_ENDPOINTS.workspaces,
  ].join(','), '顺序必须是先创建、再刷新列表、最后登记')
})

test('创建流程：列表刷新失败时项目仍补进列表并选中（不能"创建了但打不开"）', async () => {
  const routed = routedFetch({
    [NEW_PROJECT_ENDPOINTS.create]: () =>
      jsonResponse({ id: 'fs:测试项目', name: '测试项目', path: '测试项目' }),
    [NEW_PROJECT_ENDPOINTS.workspaces]: () =>
      jsonResponse({ error: { code: 'boom', message: '列表服务不可用' } }, 500),
  })
  const shell = fakeShell()
  const notifications: { message: string; kind: string | undefined }[] = []
  const result = await createProjectFlow({
    fetchImpl: routed.fetch,
    parent: '',
    name: '测试项目',
    shell,
    notify: (message: string, kind?: string) => notifications.push({ message, kind }),
  })
  assert.ok(result.ok)
  assert.equal(result.listFailed, true)
  assert.deepEqual(
    shell.calls.setWorkspaces[0]?.map((workspace) => workspace.id),
    ['fs:测试项目'],
  )
  assert.deepEqual(shell.calls.selectWorkspace, ['fs:测试项目'])
  const lastNotice = notifications.at(-1)
  assert.ok(lastNotice !== undefined)
  assert.equal(lastNotice.kind, 'error')
  assert.match(lastNotice.message, /列表刷新失败/u)
})

test('创建流程：创建失败不碰外壳（不刷新、不切换工作区）', async () => {
  const routed = routedFetch({
    [NEW_PROJECT_ENDPOINTS.create]: () =>
      jsonResponse(
        { error: { code: 'workspace-project-exists', message: '目录已存在：测试项目' } },
        400,
      ),
  })
  const shell = fakeShell()
  const result = await createProjectFlow({
    fetchImpl: routed.fetch,
    parent: '',
    name: '测试项目',
    shell,
  })
  assert.ok(!result.ok)
  assert.match(result.message, /目录已存在/u)
  assert.deepEqual(shell.calls.setWorkspaces, [])
  assert.deepEqual(shell.calls.selectWorkspace, [])
})

/* ───────────────────────────── 对话入口 ───────────────────────────── */

test('对话框：宿主没有 openDialog 时给可读错误，不抛异常', async () => {
  const notifications: { message: string; kind: string | undefined }[] = []
  await openNewProjectDialog({
    api: {
      notify: (message: string, kind?: string) => notifications.push({ message, kind }),
    },
  })
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0]?.kind, 'error')
  assert.match(notifications[0]?.message ?? '', /对话框/u)
})

test('对话框：缺少 fetch 时给可读错误，不抛异常', async () => {
  const notifications: { message: string; kind: string | undefined }[] = []
  await openNewProjectDialog({
    // 显式注入非函数：函数内会把它当"没有 fetch"，而不是退回全局 fetch。
    fetchImpl: null as unknown as typeof fetch,
    api: {
      openDialog: () => {
        throw new Error('不应该走到这里')
      },
      notify: (message: string, kind?: string) => notifications.push({ message, kind }),
    },
  })
  assert.equal(notifications.length, 1)
  assert.match(notifications[0]?.message ?? '', /fetch/u)
})

/* ───────────────────────── 根目录（多根命名空间） ───────────────────────── */

test('路径预览：带根名时显示 根名/相对路径/项目名', () => {
  assert.equal(projectPathPreview('', '测试项目', '项目'), '项目/测试项目')
  assert.equal(projectPathPreview('A组', '测试项目', '第二根'), '第二根/A组/测试项目')
  assert.equal(projectPathPreview('A组', '', '第二根'), '第二根/A组/…')
  assert.equal(projectPathPreview('', '测试项目'), '测试项目', '不传根名保持旧行为')
})

test('目录请求：带 rootId 时 query 里同时给 root 与 path，中文仍编码', async () => {
  const routed = routedFetch({
    [NEW_PROJECT_ENDPOINTS.files]: () =>
      jsonResponse({ ok: true, root: '/tmp/second', path: '测试组', entries: [], truncated: false }),
  })
  const result = await fetchProjectDirectories({
    fetchImpl: routed.fetch,
    path: '测试组',
    rootId: 'work-2',
  })
  assert.ok(result.ok)
  const search = routed.calls[0]?.search ?? ''
  const params = new URLSearchParams(search)
  assert.equal(params.get('root'), 'work-2')
  assert.equal(params.get('path'), '测试组')
})

test('创建请求：带 rootId 时请求体含 root；返回的根前缀 id 原样透出', async () => {
  const routed = routedFetch({
    [NEW_PROJECT_ENDPOINTS.create]: () =>
      jsonResponse({ id: 'work-2:测试项目', name: '测试项目', path: '测试项目', rootId: 'work-2' }),
  })
  const result = await createProjectRequest({
    fetchImpl: routed.fetch,
    parent: '',
    name: '测试项目',
    rootId: 'work-2',
  })
  assert.deepEqual(result, {
    ok: true,
    id: 'work-2:测试项目',
    name: '测试项目',
    path: '测试项目',
  })
  assert.deepEqual(JSON.parse(String(routed.calls[0]?.options.body)), {
    parent: '',
    name: '测试项目',
    root: 'work-2',
  })
})

test('创建流程：rootId 透传到创建请求；selectWorkspace 用的是带根前缀的 id', async () => {
  const routed = routedFetch({
    [NEW_PROJECT_ENDPOINTS.create]: () =>
      jsonResponse({ id: 'work-2:第二根项目', name: '第二根项目', path: '第二根项目', rootId: 'work-2' }),
    [NEW_PROJECT_ENDPOINTS.workspaces]: () =>
      jsonResponse({
        workspaces: [{ id: 'work-2:第二根项目', name: '第二根项目', description: '第二根项目' }],
      }),
  })
  const shell = fakeShell()
  const result = await createProjectFlow({
    fetchImpl: routed.fetch,
    parent: '',
    name: '第二根项目',
    rootId: 'work-2',
    shell,
  })
  assert.ok(result.ok)
  assert.equal(result.id, 'work-2:第二根项目')
  assert.deepEqual(shell.calls.selectWorkspace, ['work-2:第二根项目'])
  assert.deepEqual(JSON.parse(String(routed.calls[0]?.options.body)), {
    parent: '',
    name: '第二根项目',
    root: 'work-2',
  })
})
