/**
 * 设置页「工作区根目录」的纯逻辑契约测试。
 *
 * DOM 由真机验收覆盖；这里钉住决策点：响应解析、输入校验（与不发请求的边界）、
 * 请求体构造、移除确认文案必须写明"不删文件"、服务端错误原样透出。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale } from '@building-in-one/bio-i18n'

import {
  ROOT_NAME_MAX_LENGTH,
  WORKSPACE_ROOTS_ENDPOINT,
  WORKSPACE_ROOTS_SECTION_ID,
  buildRootsRequest,
  createWorkspaceRootsSection,
  loadRootsSnapshot,
  removeConfirmText,
  rootStatusText,
  rootsFromPayload,
  rootsRequest,
  snapshotFromPayload,
  validateRootId,
  validateRootName,
  validateRootPath,
} from '../public/workspace-roots.js'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/* ───────────────────────────── 响应解析 ───────────────────────────── */

test('snapshotFromPayload：解析根 / 默认根 / warning / 配置路径，畸形条目跳过', () => {
  const snapshot = snapshotFromPayload({
    ok: true,
    roots: [
      {
        id: 'default',
        name: '项目',
        path: '/tmp/a',
        isDefault: true,
        exists: true,
        writable: true,
        projectCount: 2,
      },
      { id: 'work', name: '', path: '/tmp/b', exists: false, writable: false, error: '目录不存在' },
      { id: 'work', name: '重复', path: '/tmp/c' },
      { id: '', name: 'x', path: '/tmp/d' },
      { id: 'bad', name: 'x', path: '' },
      null,
      'nope',
    ],
    warnings: ['嵌套根', 42, ''],
    configPath: '/tmp/data/workspace-roots.json',
  })
  assert.deepEqual(snapshot.roots.map((root) => root.id), ['default', 'work'])
  assert.equal(snapshot.roots[1]?.name, 'work', '空名字退回 id')
  assert.equal(snapshot.roots[1]?.error, '目录不存在')
  assert.equal(snapshot.defaultRootId, 'default')
  assert.deepEqual(snapshot.warnings, ['嵌套根'])
  assert.equal(snapshot.configPath, '/tmp/data/workspace-roots.json')

  const empty = snapshotFromPayload(null)
  assert.deepEqual(empty.roots, [])
  assert.deepEqual(empty.warnings, [])
  assert.equal(empty.defaultRootId, undefined)
  assert.deepEqual(rootsFromPayload({ roots: 'nope' }), [])
})

test('snapshotFromPayload：没有 defaultRootId 时按 isDefault 兜底', () => {
  const snapshot = snapshotFromPayload({
    roots: [{ id: 'only', name: '唯一', path: '/tmp/a', isDefault: true }],
  })
  assert.equal(snapshot.defaultRootId, 'only')
})

/* ───────────────────────────── 输入校验 ───────────────────────────── */

test('名称校验：空 / 超长 / 控制字符被拒；首尾空白去掉', () => {
  assert.deepEqual(validateRootName('  工作盘  '), { ok: true, name: '工作盘' })
  assert.equal(validateRootName('').ok, false)
  assert.equal(validateRootName(undefined).ok, false)
  assert.equal(validateRootName('a'.repeat(ROOT_NAME_MAX_LENGTH + 1)).ok, false)
  assert.equal(validateRootName('a\u0001b').ok, false)
})

test('id 校验：空 = 自动生成；合法 slug 透出；非法 / 保留字被拒', () => {
  assert.deepEqual(validateRootId(''), { ok: true, id: undefined })
  assert.deepEqual(validateRootId(undefined), { ok: true, id: undefined })
  assert.deepEqual(validateRootId('work-2'), { ok: true, id: 'work-2' })
  assert.equal(validateRootId('Work').ok, false)
  assert.equal(validateRootId('2work').ok, false)
  assert.equal(validateRootId('fs').ok, false)
  assert.equal(validateRootId('a'.repeat(33)).ok, false)
})

test('路径校验：空 / 相对路径 / 控制字符被拒；绝对路径去掉首尾空白', () => {
  assert.deepEqual(validateRootPath('  /tmp/bio-projects  '), { ok: true, path: '/tmp/bio-projects' })
  assert.equal(validateRootPath('').ok, false)
  assert.equal(validateRootPath('relative/dir').ok, false)
  assert.equal(validateRootPath('/tmp/\u0001bad').ok, false)
  assert.equal(validateRootPath(42).ok, false)
  // Windows 用户的盘符 / UNC 路径也是绝对路径（权威校验在服务器）。
  assert.deepEqual(validateRootPath('C:\\work\\bio'), { ok: true, path: 'C:\\work\\bio' })
  assert.deepEqual(validateRootPath('D:/work'), { ok: true, path: 'D:/work' })
  assert.deepEqual(validateRootPath('\\\\server\\share\\bio'), { ok: true, path: '\\\\server\\share\\bio' })
  assert.equal(validateRootPath('C:relative').ok, false)
})

/* ───────────────────────────── 请求体构造 ───────────────────────────── */

test('buildRootsRequest：add / update / remove 三种请求体；非法输入不发请求', () => {
  assert.deepEqual(buildRootsRequest('add', { name: '第二根', path: '/tmp/second' }), {
    ok: true,
    request: { action: 'add', name: '第二根', path: '/tmp/second' },
  })
  assert.deepEqual(
    buildRootsRequest('add', { id: 'second', name: '第二根', path: '/tmp/second' }),
    {
      ok: true,
      request: { action: 'add', id: 'second', name: '第二根', path: '/tmp/second' },
    },
  )
  assert.equal(buildRootsRequest('add', { name: '', path: '/tmp/second' }).ok, false)
  assert.equal(buildRootsRequest('add', { name: 'x', path: 'rel' }).ok, false)
  assert.equal(buildRootsRequest('add', { name: 'x', path: '/tmp/x', id: 'BAD' }).ok, false)

  assert.deepEqual(buildRootsRequest('update', { id: 'second', name: '改名' }), {
    ok: true,
    request: { action: 'update', id: 'second', name: '改名' },
  })
  assert.deepEqual(buildRootsRequest('update', { id: 'second', path: '/tmp/moved' }), {
    ok: true,
    request: { action: 'update', id: 'second', path: '/tmp/moved' },
  })
  assert.equal(
    buildRootsRequest('update', { id: 'second', name: '', path: '' }).ok,
    false,
    '没有任何要改的字段应拒绝',
  )
  assert.equal(buildRootsRequest('update', { name: 'x' }).ok, false)

  assert.deepEqual(buildRootsRequest('remove', { id: 'second' }), {
    ok: true,
    request: { action: 'remove', id: 'second' },
  })
  assert.equal(buildRootsRequest('remove', {}).ok, false)
  assert.equal(buildRootsRequest('nuke', {}).ok, false)
})

/* ───────────────────────────── 文案 / 状态 ───────────────────────────── */

test('移除确认文案必须写明"只取消显示、不删除任何文件"，并带根名与路径', () => {
  const text = removeConfirmText({ name: '第二根', path: '/tmp/second' })
  assert.match(text, /只取消显示/u)
  assert.match(text, /不删除任何文件/u)
  assert.match(text, /第二根/u)
  assert.match(text, /\/tmp\/second/u)
})

test('rootStatusText：存在 / 可写 / 项目数；缺失与只读如实说', () => {
  assert.equal(
    rootStatusText({ exists: true, writable: true, projectCount: 3 }),
    '存在 · 可写 · 3 个项目',
  )
  assert.match(rootStatusText({ exists: false, writable: false, projectCount: 0 }), /目录不存在/u)
  assert.match(rootStatusText({ exists: true, writable: false, projectCount: 1 }), /只读/u)
})

test('设置分区：稳定 id / 排序 / 标题来自 i18n catalog', () => {
  const section = createWorkspaceRootsSection()
  assert.equal(section.id, WORKSPACE_ROOTS_SECTION_ID)
  assert.equal(section.order, 30)
  assert.equal(section.title, '工作区根目录')
  assert.match(section.description, /不会移动或删除/u)
  assert.equal(typeof section.render, 'function')
})

/* ───────────────────────────── HTTP ───────────────────────────── */

test('loadRootsSnapshot：GET 根列表；失败用服务端原文；网络异常可读', async () => {
  const calls: string[] = []
  const fetchOk = async (url: string | URL | Request): Promise<Response> => {
    calls.push(String(url))
    return jsonResponse({
      ok: true,
      roots: [{ id: 'default', name: '项目', path: '/tmp/a', isDefault: true }],
      defaultRootId: 'default',
      warnings: [],
      configPath: '/tmp/data/workspace-roots.json',
    })
  }
  const ok = await loadRootsSnapshot({ fetchImpl: fetchOk as typeof fetch })
  if (!ok.ok) assert.fail(`应成功，实际：${ok.message}`)
  assert.equal(calls[0], WORKSPACE_ROOTS_ENDPOINT)
  assert.equal(ok.snapshot.roots[0]?.id, 'default')

  const failed = await loadRootsSnapshot({
    fetchImpl: (async () =>
      jsonResponse(
        { error: { code: 'workspace-roots-write-failed', message: '读配置失败：权限不足' } },
        500,
      )) as typeof fetch,
  })
  assert.equal(failed.ok, false)
  if (failed.ok) assert.fail('应失败')
  assert.equal(failed.status, 500)
  assert.equal(failed.message, '读配置失败：权限不足')

  const offline = await loadRootsSnapshot({
    fetchImpl: (async () => {
      throw new Error('ECONNREFUSED')
    }) as typeof fetch,
  })
  if (offline.ok) assert.fail('应失败')
  assert.match(offline.message, /ECONNREFUSED/u)

  const noFetch = await loadRootsSnapshot({ fetchImpl: null as unknown as typeof fetch })
  assert.equal(noFetch.ok, false)
})

test('rootsRequest：POST 请求体正确；成功返回新快照；409 原样显示阻止原因', async () => {
  const calls: { url: string; options: RequestInit }[] = []
  const fetchOk = async (url: string | URL | Request, options: RequestInit = {}) => {
    calls.push({ url: String(url), options })
    return jsonResponse({
      ok: true,
      roots: [
        { id: 'default', name: '项目', path: '/tmp/a', isDefault: true },
        { id: 'second', name: '第二根', path: '/tmp/second' },
      ],
      defaultRootId: 'default',
      warnings: [],
      configPath: '/tmp/data/workspace-roots.json',
    })
  }
  const added = await rootsRequest({
    fetchImpl: fetchOk as typeof fetch,
    action: 'add',
    fields: { name: '第二根', path: '/tmp/second' },
  })
  if (!added.ok) assert.fail(`添加应成功，实际：${added.message}`)
  assert.equal(added.snapshot.roots.length, 2)
  assert.equal(calls[0]?.url, WORKSPACE_ROOTS_ENDPOINT)
  assert.equal(calls[0]?.options.method, 'POST')
  assert.deepEqual(JSON.parse(String(calls[0]?.options.body)), {
    action: 'add',
    name: '第二根',
    path: '/tmp/second',
  })

  // 客户端校验失败：一次请求都不发。
  const invalid = await rootsRequest({
    fetchImpl: fetchOk as typeof fetch,
    action: 'add',
    fields: { name: '', path: '/tmp/second' },
  })
  assert.equal(invalid.ok, false)
  assert.equal(calls.length, 1)

  const inUse = await rootsRequest({
    fetchImpl: (async () =>
      jsonResponse(
        {
          error: {
            code: 'workspace-root-in-use',
            message: '当前打开的项目「second:第二根项目」属于根「第二根」；请先保存……',
          },
        },
        409,
      )) as typeof fetch,
    action: 'remove',
    fields: { id: 'second' },
  })
  if (inUse.ok) assert.fail('应被阻止')
  assert.equal(inUse.status, 409)
  assert.match(inUse.message, /当前打开的项目/u)
})

test('工作区根文案：英文 locale 下标题/状态/校验/移除确认都用英文，切回中文恢复', () => {
  setLocale('en-US')
  try {
    assert.equal(createWorkspaceRootsSection().title, 'Workspace roots')
    assert.equal(
      rootStatusText({ exists: true, writable: true, projectCount: 3 }),
      'Exists · Writable · 3 projects',
    )
    const missingName = validateRootName('')
    assert.equal(missingName.ok, false)
    if (!missingName.ok) assert.match(missingName.message, /Name is required/u)
    const relativePath = validateRootPath('relative')
    assert.equal(relativePath.ok, false)
    if (!relativePath.ok) assert.match(relativePath.message, /Path must be absolute/u)
    const confirm = removeConfirmText({ name: 'Second', path: '/tmp/second' })
    assert.match(confirm, /Only the display entry is removed; no file is deleted/u)
    assert.match(confirm, /Remove root "Second" \(\/tmp\/second\)\?/u)
  } finally {
    setLocale('zh-CN')
  }
  assert.equal(createWorkspaceRootsSection().title, '工作区根目录')
  const missingNameZh = validateRootName('')
  assert.equal(missingNameZh.ok, false)
  if (!missingNameZh.ok) assert.match(missingNameZh.message, /名称不能为空/u)
})
