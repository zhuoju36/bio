/**
 * 宿主「文件 → 新建」：选一个文件夹、给项目命名，在磁盘上建一个**真正的
 * 工作区项目**（目录 + `project.json`），随后刷新左栏工作区并自动打开它。
 *
 * ## 为什么由宿主实现
 *
 * 「新建项目」是文件系统操作 + 工作区列表刷新，不属于任何一个专业插件；
 * 目录浏览端点 `/api/workspace/files` 与项目创建端点 `/api/workspace/create`
 * 都是宿主服务端能力。插件只认识自己的数据源，拿不到这些。
 *
 * ## 这个文件是可测的纯逻辑 + 一层很薄的 DOM
 *
 * 目录导航、项目名校验、路径拼接、创建流程（创建 → 刷新列表 → 登记并打开）
 * 都抽成独立函数，`node --test` 直接跑；只有 `openNewProjectDialog` 需要 DOM，
 * 真机验收覆盖。这样"创建成功但没打开""列表没刷新"这类时序错误可以在 Node
 * 测试里钉住，而不用等浏览器。
 *
 * ## 失败语义
 *
 *  - 客户端先按服务端同一套规则校验项目名，行内报错，**不发请求**；
 *  - 服务端仍是权威（同名、父目录不存在、越界都由它回答），message 原样显示；
 *  - 创建成功后若工作区列表刷新失败：项目**已经写盘**，不能谎称失败，也不能
 *    让它打不开——用创建响应里的 id 补进列表、照常选中，并明确提示"列表刷新
 *    失败、可刷新页面"。这是唯一允许的降级路径，且必须可见。
 */

import { registerCatalog, t } from '@building-in-one/bio-i18n'

import { loadRootsSnapshot, pickRootId } from './workspace-roots.js'

/** 新建相关词条（宿主自己的命名空间，避免与插件 catalog 冲突）。 */
export const FILE_ACTIONS_MESSAGES = {
  'zh-CN': {
    'file.new-project': '新建',
    'file.new-project-title': '新建项目',
    'file.group.file': '文件',
    'file.system': '系统',
    'file.dialog.location': '位置',
    'file.dialog.root': '根目录',
    'file.dialog.root-select-label': '工作区根目录',
    'file.dialog.roots-load-failed': '读取工作区根目录失败：{message}',
    'file.dialog.no-roots': '还没有工作区根目录；请先在「设置 → 工作区根目录」里添加一个。',
    'file.dialog.up': '上一级',
    'file.dialog.loading': '正在读取目录…',
    'file.dialog.empty': '这个文件夹里没有子文件夹',
    'file.dialog.truncated': '目录项过多，只显示前 500 项',
    'file.dialog.name': '项目名',
    'file.dialog.name-placeholder': '例如：测试项目',
    'file.dialog.preview-line': '将创建：{path}',
    'file.dialog.cancel': '取消',
    'file.dialog.create': '创建',
    'file.dialog.creating': '正在创建…',
    'file.dialog.name-required': '项目名不能为空。',
    'file.dialog.name-too-long': '项目名最多 80 个字符。',
    'file.dialog.name-illegal': '项目名不能包含 / \\ : * ? " < > | 这些字符。',
    'file.dialog.name-control': '项目名不能包含控制字符。',
    'file.dialog.name-hidden': '项目名不能以 . 开头（隐藏目录不会出现在工作区列表里）。',
    'file.dialog.name-reserved': '项目名不能是 node_modules（该目录不参与工作区发现）。',
    'file.dialog.created': '已创建项目 {name}',
    'file.dialog.list-failed': '项目已创建，但工作区列表刷新失败：{message}；可刷新页面后打开。',
    'file.dialog.no-facade': '当前宿主没有对话框能力，无法新建项目。',
    'file.dialog.no-fetch': '当前环境没有 fetch，无法新建项目。',
    'file.dialog.list-load-failed': '读取目录失败：{message}',
    'file.dialog.bad-create-response': '创建项目的响应缺少 id/name/path，请检查服务端版本。',
    'file.dialog.bad-list-response': '响应不是 { ok: true, entries }',
    'file.dialog.shell-register-failed':
      '项目已创建（{path}），但界面登记失败：{message}；请刷新页面。',
    'file.error.unreadable': '<无法显示的错误>',
  },
  'en-US': {
    'file.new-project': 'New',
    'file.new-project-title': 'New project', // needs-review
    'file.group.file': 'File', // needs-review
    'file.system': 'System', // needs-review
    'file.dialog.location': 'Location', // needs-review
    'file.dialog.root': 'Root', // needs-review
    'file.dialog.root-select-label': 'Workspace root', // needs-review
    'file.dialog.roots-load-failed': 'Reading workspace roots failed: {message}', // needs-review
    'file.dialog.no-roots': 'No workspace roots yet; add one in Settings → Workspace roots first.', // needs-review
    'file.dialog.up': 'Up', // needs-review
    'file.dialog.loading': 'Reading the folder…', // needs-review
    'file.dialog.empty': 'No subfolders in this folder', // needs-review
    'file.dialog.truncated': 'Too many entries; showing the first 500', // needs-review
    'file.dialog.name': 'Project name', // needs-review
    'file.dialog.name-placeholder': 'e.g. Test project', // needs-review
    'file.dialog.preview-line': 'Will create: {path}',
    'file.dialog.cancel': 'Cancel', // needs-review
    'file.dialog.create': 'Create', // needs-review
    'file.dialog.creating': 'Creating…', // needs-review
    'file.dialog.name-required': 'Project name is required.', // needs-review
    'file.dialog.name-too-long': 'Project name is limited to 80 characters.', // needs-review
    'file.dialog.name-illegal': 'Project name must not contain / \\ : * ? " < > |.', // needs-review
    'file.dialog.name-control': 'Project name must not contain control characters.', // needs-review
    'file.dialog.name-hidden': 'Project name must not start with . (hidden folders are not listed as workspaces).', // needs-review
    'file.dialog.name-reserved': 'Project name must not be node_modules (that folder is skipped by workspace discovery).', // needs-review
    'file.dialog.created': 'Created project {name}', // needs-review
    'file.dialog.list-failed': 'Project created, but refreshing the workspace list failed: {message}; refresh the page to open it.', // needs-review
    'file.dialog.no-facade': 'This host has no dialog support; cannot create a project.', // needs-review
    'file.dialog.no-fetch': 'This environment has no fetch; cannot create a project.', // needs-review
    'file.dialog.list-load-failed': 'Reading the folder failed: {message}', // needs-review
    'file.dialog.bad-create-response': 'The create-project response lacks id/name/path; check the server version.', // needs-review
    'file.dialog.bad-list-response': 'The response is not { ok: true, entries }',
    'file.dialog.shell-register-failed':
      'Project created ({path}), but registering it in the interface failed: {message}; refresh the page.',
    'file.error.unreadable': '<error could not be displayed>',
  },
}

registerCatalog('demo-file-actions', FILE_ACTIONS_MESSAGES)

/** 端点表（与 `examples/bio-demo-web/server.ts` 的工作区路由一一对应）。 */
export const NEW_PROJECT_ENDPOINTS = {
  files: '/api/workspace/files',
  create: '/api/workspace/create',
  workspaces: '/api/workspaces',
  roots: '/api/workspace/roots',
}

/** 项目名最大长度（与 `src/workspace-projects.ts` 同值）。 */
export const PROJECT_NAME_MAX_LENGTH = 80

/** 新建对话框的稳定 id（平台按 id 保证单实例 + 记忆位置）。 */
export const NEW_PROJECT_DIALOG_ID = 'bio.file.new-project-dialog'

/** 24×24「新建文件夹」图标（与 Ribbon 其它命令同一套画法）。 */
export const NEW_PROJECT_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  'stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 7h6l2 2h10v10H3zM3 7v12"/>' +
  '<path d="M12 12.5v5M9.5 15h5"/></svg>'

/** 项目名里不允许出现的字符（与服务端同一张表）。 */
const ILLEGAL_NAME_CHARS = /[\\/:*?"<>|]/u

/** 控制字符（含空字节）。 */
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/u

/** 不参与发现、也不允许用作项目名的目录。 */
const SKIPPED_DIRECTORY_NAMES = new Set(['node_modules'])

/** 任意异常 → 一行可读文本。 @param {unknown} error @returns {string} */
export function messageOf(error) {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return t('file.error.unreadable')
  }
}

/**
 * 服务端错误体 `{ error: { code, message } }` / `{ error: "…" }` → 原文。
 * @param {unknown} payload
 * @param {number} status
 * @returns {string}
 */
export function serverMessageOf(payload, status) {
  const error = payload !== null && typeof payload === 'object' ? payload.error : undefined
  if (typeof error === 'string' && error.trim() !== '') return error
  if (error !== null && typeof error === 'object') {
    const message = error.message
    if (typeof message === 'string' && message.trim() !== '') return message
  }
  return `HTTP ${String(status)}`
}

/**
 * 规范化对话框里的当前目录（相对 POSIX，根目录是空串）。
 *
 * 只做导航用的宽松规范化：去掉首尾 `/`、把 `..` 丢弃（服务端仍会拒绝真正
 * 越界的路径）。这里不承担安全职责——目录浏览端点自己用 realpath 判定。
 */
/**
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeDirectoryPath(raw) {
  if (typeof raw !== 'string') return ''
  const segments = raw
    .replace(/\\/gu, '/')
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '' && segment !== '.' && segment !== '..')
  if (segments.length === 0) return ''
  if (segments.some((segment) => segment.startsWith('.') || SKIPPED_DIRECTORY_NAMES.has(segment))) {
    // 隐藏目录/系统目录不参与发现，导航也不该把它们当成可选位置。
    return ''
  }
  return segments.join('/')
}

/**
 * 当前目录的父目录（根目录的父目录仍是根目录）。
 * @param {unknown} path
 * @returns {string}
 */
export function parentPathOf(path) {
  const normalized = normalizeDirectoryPath(path)
  if (normalized === '') return ''
  const segments = normalized.split('/')
  segments.pop()
  return segments.join('/')
}

/**
 * 父目录 + 子目录名 → 新的当前目录。
 * @param {unknown} parent
 * @param {unknown} name
 * @returns {string}
 */
export function childPathOf(parent, name) {
  const base = normalizeDirectoryPath(parent)
  const child = typeof name === 'string' ? name.trim() : ''
  if (child === '') return base
  return base === '' ? child : `${base}/${child}`
}

/**
 * 面包屑：[根目录, 第一级, 第二级, …]，每项带可点击的 path。
 * @param {unknown} path
 * @returns {{ label: string, path: string }[]}
 */
export function breadcrumbsOf(path) {
  const normalized = normalizeDirectoryPath(path)
  const crumbs = [{ label: t('file.dialog.root'), path: '' }]
  if (normalized === '') return crumbs
  let prefix = ''
  for (const segment of normalized.split('/')) {
    prefix = prefix === '' ? segment : `${prefix}/${segment}`
    crumbs.push({ label: segment, path: prefix })
  }
  return crumbs
}

/**
 * 目录项 → 可选子目录名（只保留普通目录，跳过隐藏目录与 `node_modules`）。
 *
 * 端点返回的 `entries` 是运行时数据：逐项校验形状，畸形条目跳过，不让一条
 * 坏数据把整个列表弄崩。
 */
/**
 * @param {unknown} entries
 * @returns {string[]}
 */
export function directoryNamesOf(entries) {
  if (!Array.isArray(entries)) return []
  const names = []
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue
    const name = entry.name
    if (typeof name !== 'string' || name === '') continue
    if (entry.kind !== 'dir') continue
    if (name.startsWith('.') || SKIPPED_DIRECTORY_NAMES.has(name)) continue
    names.push(name)
  }
  names.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
  return names
}

/**
 * 按服务端同一套规则校验项目名。
 *
 * @returns `{ ok: true, name }` 或 `{ ok: false, message }`（message 可直接显示）。
 */
/**
 * @param {unknown} raw
 * @returns {{ ok: true, name: string } | { ok: false, message: string }}
 */
export function validateProjectName(raw) {
  if (typeof raw !== 'string') return { ok: false, message: t('file.dialog.name-required') }
  const name = raw.trim()
  if (name === '') return { ok: false, message: t('file.dialog.name-required') }
  if ([...name].length > PROJECT_NAME_MAX_LENGTH) {
    return { ok: false, message: t('file.dialog.name-too-long') }
  }
  if (ILLEGAL_NAME_CHARS.test(name)) return { ok: false, message: t('file.dialog.name-illegal') }
  if (CONTROL_CHARS.test(name)) return { ok: false, message: t('file.dialog.name-control') }
  if (name.startsWith('.')) return { ok: false, message: t('file.dialog.name-hidden') }
  if (SKIPPED_DIRECTORY_NAMES.has(name)) {
    return { ok: false, message: t('file.dialog.name-reserved') }
  }
  return { ok: true, name }
}

/**
 * 目标路径预览（`根名/父目录/项目名`；根名与父目录都可缺省）。
 *
 * 根名是**显示名**而不是路径：用户要确认的是"建在哪个根里"，不是再读一遍
 * 绝对路径（根选择器已有 tooltip 显示完整路径）。
 *
 * @param {unknown} parent
 * @param {unknown} name
 * @param {unknown} [rootName]
 * @returns {string}
 */
export function projectPathPreview(parent, name, rootName) {
  const base = normalizeDirectoryPath(parent)
  const trimmed = typeof name === 'string' ? name.trim() : ''
  const relative =
    trimmed === '' ? (base === '' ? '…' : `${base}/…`) : base === '' ? trimmed : `${base}/${trimmed}`
  return typeof rootName === 'string' && rootName !== '' ? `${rootName}/${relative}` : relative
}

/**
 * `GET /api/workspace/files?path=`：列目录（只要名字，文件由调用方过滤）。
 * @param {{ fetchImpl?: typeof fetch, path?: string, rootId?: string }} [options]
 * @returns {Promise<{ ok: true, root: string, path: string, entries: string[], truncated: boolean } | { ok: false, status?: number, message: string }>}
 */
export async function fetchProjectDirectories({
  fetchImpl = globalThis.fetch,
  path = '',
  rootId,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, message: t('file.dialog.no-fetch') }
  }
  // 根 id 缺省时不带 `root` 参数：服务端按 default 根处理（旧客户端兼容）。
  const params = new URLSearchParams()
  if (typeof rootId === 'string' && rootId !== '') params.set('root', rootId)
  params.set('path', normalizeDirectoryPath(path))
  const target = `${NEW_PROJECT_ENDPOINTS.files}?${params.toString()}`
  let response
  try {
    response = await fetchImpl(target, { headers: { accept: 'application/json' } })
  } catch (error) {
    return { ok: false, message: t('file.dialog.list-load-failed', { message: messageOf(error) }) }
  }
  let payload
  try {
    payload = await response.json()
  } catch {
    payload = undefined
  }
  if (response.ok !== true) {
    return {
      ok: false,
      status: response.status,
      message: serverMessageOf(payload, response.status),
    }
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload) || payload.ok !== true) {
    return {
      ok: false,
      status: response.status,
      message: t('file.dialog.list-load-failed', {
        message: t('file.dialog.bad-list-response'),
      }),
    }
  }
  return {
    ok: true,
    root: typeof payload.root === 'string' ? payload.root : '',
    path: typeof payload.path === 'string' ? normalizeDirectoryPath(payload.path) : normalizeDirectoryPath(path),
    entries: directoryNamesOf(payload.entries),
    truncated: payload.truncated === true,
  }
}

/**
 * `POST /api/workspace/create`。成功返回 `{ ok, id, name, path }`。
 * @param {{ fetchImpl?: typeof fetch, parent?: string, name?: string, rootId?: string }} [options]
 * @returns {Promise<{ ok: true, id: string, name: string, path: string } | { ok: false, status?: number, message: string }>}
 */
export async function createProjectRequest({
  fetchImpl = globalThis.fetch,
  parent = '',
  name,
  rootId,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, message: t('file.dialog.no-fetch') }
  }
  const validation = validateProjectName(name)
  if (!validation.ok) return { ok: false, message: validation.message }

  let response
  try {
    response = await fetchImpl(NEW_PROJECT_ENDPOINTS.create, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        parent: normalizeDirectoryPath(parent),
        name: validation.name,
        ...(typeof rootId === 'string' && rootId !== '' ? { root: rootId } : {}),
      }),
    })
  } catch (error) {
    return { ok: false, message: messageOf(error) }
  }
  let payload
  try {
    payload = await response.json()
  } catch {
    payload = undefined
  }
  if (response.ok !== true) {
    return {
      ok: false,
      status: response.status,
      message: serverMessageOf(payload, response.status),
    }
  }
  if (
    payload === null ||
    typeof payload !== 'object' ||
    typeof payload.id !== 'string' ||
    payload.id === '' ||
    typeof payload.name !== 'string' ||
    typeof payload.path !== 'string'
  ) {
    return { ok: false, status: response.status, message: t('file.dialog.bad-create-response') }
  }
  return { ok: true, id: payload.id, name: payload.name, path: payload.path }
}

/**
 * `GET /api/workspaces`：刷新左栏列表。
 * @param {{ fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<{ ok: true, workspaces: any[] } | { ok: false, status?: number, message: string }>}
 */
export async function loadWorkspaces({ fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, message: t('file.dialog.no-fetch') }
  }
  let response
  try {
    response = await fetchImpl(NEW_PROJECT_ENDPOINTS.workspaces, {
      headers: { accept: 'application/json' },
    })
  } catch (error) {
    return { ok: false, message: messageOf(error) }
  }
  let payload
  try {
    payload = await response.json()
  } catch {
    payload = undefined
  }
  if (response.ok !== true) {
    return { ok: false, status: response.status, message: serverMessageOf(payload, response.status) }
  }
  const workspaces = Array.isArray(payload?.workspaces) ? payload.workspaces : []
  return { ok: true, workspaces }
}

/**
 * 创建成功后的**登记并打开**：刷新列表 → 确保新项目在列表里 → 选中它。
 *
 * @returns `{ ok: true, id, name, path, listFailed }` 或 `{ ok: false, message }`
 */
/**
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   parent?: string,
 *   name?: string,
 *   rootId?: string,
 *   shell?: { setWorkspaces?: (workspaces: any[]) => void, selectWorkspace?: (id: string) => void },
 *   notify?: (message: string, kind?: string) => void,
 *   setStatus?: (text: string) => void,
 * }} [options]
 * @returns {Promise<
 *   | { ok: true, id: string, name: string, path: string, listFailed: boolean, listMessage?: string }
 *   | { ok: false, status?: number, message: string }
 * >}
 */
export async function createProjectFlow({
  fetchImpl = globalThis.fetch,
  parent = '',
  name,
  rootId,
  shell,
  notify,
  setStatus,
} = {}) {
  const created = await createProjectRequest({ fetchImpl, parent, name, ...(rootId === undefined ? {} : { rootId }) })
  if (!created.ok) return created

  const listed = await loadWorkspaces({ fetchImpl })
  let workspaces = listed.ok ? listed.workspaces : []
  // 列表是权威（夹具 + 磁盘项目）；但刚创建的项目必须能被选中，否则会出现
  // "创建成功却打不开"。列表里没有它（刷新失败或扫描口径差异）时补一条，
  // 并用一条可见提示说明。
  if (!workspaces.some((workspace) => workspace?.id === created.id)) {
    workspaces = [...workspaces, { id: created.id, name: created.name, description: created.path }]
  }
  try {
    shell?.setWorkspaces?.(workspaces)
    shell?.selectWorkspace?.(created.id)
  } catch (error) {
    // 已经写盘了：这里失败只能如实报告，不能回滚一个成功的项目。
    return {
      ok: false,
      message: t('file.dialog.shell-register-failed', {
        path: created.path,
        message: messageOf(error),
      }),
    }
  }
  try {
    if (listed.ok) notify?.(t('file.dialog.created', { name: created.name }), 'info')
    else {
      notify?.(t('file.dialog.list-failed', { message: listed.message }), 'error')
    }
    setStatus?.(t('file.dialog.created', { name: created.name }))
  } catch {
    // 提示写入失败不影响已经完成的创建/打开。
  }
  return { ...created, listFailed: !listed.ok, ...(listed.ok ? {} : { listMessage: listed.message }) }
}

/** 统一的对话框元素构造（不依赖全局 document）。 */
function elementOf(doc, tag, text, styles = '') {
  const element = doc.createElement(tag)
  if (text !== undefined) element.textContent = text
  if (styles !== '') element.style.cssText = styles
  return element
}

/**
 * 打开「新建项目」对话框。
 *
 * @param {{
 *   api: object,
 *   shell?: object,
 *   fetchImpl?: typeof fetch,
 * }} [options]
 * @returns {Promise<void>}
 */
export async function openNewProjectDialog({ api, shell, fetchImpl } = {}) {
  // 只有"没传"才退回全局 fetch：显式传 null/非函数表示"这个环境没有 fetch"，
  // 直接报错而不是偷偷用全局实现（测试与宿主替身都依赖这个区分）。
  const fetchFn = fetchImpl === undefined ? globalThis.fetch : fetchImpl
  if (typeof fetchFn !== 'function') {
    api?.notify?.(t('file.dialog.no-fetch'), 'error')
    return
  }
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
    api?.notify?.(t('file.dialog.no-facade'), 'error')
    return
  }

  let handle
  try {
    handle = api.openDialog({
      id: NEW_PROJECT_DIALOG_ID,
      title: t('file.new-project-title'),
      width: 640,
      height: 520,
      modal: true,
    })
  } catch (error) {
    api?.notify?.(t('file.dialog.no-facade'), 'error')
    return
  }
  if (handle === undefined || handle === null) {
    api?.notify?.(t('file.dialog.no-facade'), 'error')
    return
  }

  const body = handle.body
  const doc = body.ownerDocument ?? globalThis.document
  body.textContent = ''
  // 平台的 `.bio-dialog-body` 是横向 flex（给"左列表 + 右表单"用的）。本对话框
  // 是单列表单，显式改成纵向，否则位置行/目录列表/项目名会挤成并排的两列。
  body.style.cssText =
    'flex:1 1 auto;min-height:0;display:flex;flex-direction:column;overflow:hidden;padding:12px'

  let currentPath = ''
  let entries = []
  let busy = false
  let loadToken = 0
  /** 可选根（来自 `/api/workspace/roots`）与当前选择。 */
  let roots = []
  let rootId = null
  let rootName = ''

  // ── 根目录选择：项目建在哪个根里 ──────────────────────────────
  const rootRow = elementOf(
    doc,
    'div',
    undefined,
    'display:flex;align-items:center;gap:6px;margin:0 0 8px;font:12px system-ui,sans-serif;color:#9fb3c6',
  )
  rootRow.className = 'bio-file-new-root-row'
  const rootLabelEl = elementOf(doc, 'label', t('file.dialog.root'), 'flex:0 0 auto')
  const rootSelect = elementOf(
    doc,
    'select',
    undefined,
    'flex:1 1 auto;min-width:0;height:26px;padding:0 6px;font:12px system-ui,sans-serif',
  )
  rootSelect.className = 'bio-file-new-root'
  rootSelect.dataset['role'] = 'new-project-root'
  rootSelect.setAttribute('aria-label', t('file.dialog.root-select-label'))
  rootRow.append(rootLabelEl, rootSelect)

  // ── 位置行：面包屑 + 上一级 ──────────────────────────────────
  const locationRow = elementOf(
    doc,
    'div',
    undefined,
    'display:flex;align-items:center;gap:6px;margin:0 0 8px;font:12px system-ui,sans-serif;color:#9fb3c6',
  )
  locationRow.className = 'bio-file-new-location'
  const locationLabel = elementOf(doc, 'span', t('file.dialog.location'))
  const crumbs = elementOf(doc, 'div', undefined, 'display:flex;flex-wrap:wrap;gap:4px;flex:1 1 auto')
  crumbs.className = 'bio-file-new-crumbs'
  const upButton = elementOf(
    doc,
    'button',
    t('file.dialog.up'),
    'height:24px;padding:0 8px;font:12px system-ui,sans-serif',
  )
  upButton.type = 'button'
  upButton.className = 'bio-file-new-up'
  locationRow.append(locationLabel, crumbs, upButton)

  // ── 目录列表 ────────────────────────────────────────────────
  const list = elementOf(
    doc,
    'div',
    undefined,
    'flex:1 1 auto;min-height:180px;max-height:260px;overflow:auto;border:1px solid #2a3644;' +
      'border-radius:var(--bio-radius-md);background:#0f151c;padding:4px;margin:0 0 8px',
  )
  list.className = 'bio-file-new-dirs'

  // ── 项目名 ──────────────────────────────────────────────────
  const nameRow = elementOf(
    doc,
    'div',
    undefined,
    'display:flex;align-items:center;gap:8px;margin:0 0 6px',
  )
  const nameLabel = elementOf(doc, 'label', t('file.dialog.name'), 'flex:0 0 auto;font:12px system-ui,sans-serif;color:#9fb3c6')
  const nameInput = elementOf(
    doc,
    'input',
    undefined,
    'flex:1 1 auto;height:26px;padding:0 8px;font:12px system-ui,sans-serif',
  )
  nameInput.type = 'text'
  nameInput.className = 'bio-file-new-name'
  nameInput.placeholder = t('file.dialog.name-placeholder')
  nameInput.maxLength = PROJECT_NAME_MAX_LENGTH
  nameRow.append(nameLabel, nameInput)

  const previewLine = elementOf(
    doc,
    'div',
    undefined,
    'font:12px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace;color:#7f95aa;margin:0 0 6px;' +
      'word-break:break-all',
  )
  previewLine.className = 'bio-file-new-preview'

  const errorLine = elementOf(
    doc,
    'div',
    undefined,
    'display:none;font:12px/1.5 system-ui,sans-serif;color:#ff8a8a;margin:0 0 6px;white-space:pre-wrap',
  )
  errorLine.className = 'bio-file-new-error'
  errorLine.setAttribute('role', 'alert')

  const actions = elementOf(doc, 'div', undefined, 'display:flex;justify-content:flex-end;gap:8px')
  const cancelButton = elementOf(
    doc,
    'button',
    t('file.dialog.cancel'),
    'height:26px;padding:0 12px;font:12px system-ui,sans-serif',
  )
  cancelButton.type = 'button'
  cancelButton.className = 'bio-file-new-cancel'
  const createButton = elementOf(
    doc,
    'button',
    t('file.dialog.create'),
    'height:26px;padding:0 14px;font:12px system-ui,sans-serif;font-weight:600',
  )
  createButton.type = 'button'
  createButton.className = 'bio-file-new-create'
  actions.append(cancelButton, createButton)

  body.append(rootRow, locationRow, list, nameRow, previewLine, errorLine)
  handle.footer.append(actions)

  const setError = (message) => {
    if (typeof message === 'string' && message !== '') {
      errorLine.textContent = message
      errorLine.style.display = ''
    } else {
      errorLine.textContent = ''
      errorLine.style.display = 'none'
    }
  }
  const updatePreview = () => {
    previewLine.textContent = t('file.dialog.preview-line', {
      path: projectPathPreview(currentPath, nameInput.value, rootName),
    })
  }
  const renderRootSelect = () => {
    rootSelect.textContent = ''
    for (const root of roots) {
      const option = elementOf(doc, 'option', root.name)
      option.value = root.id
      option.title = root.path
      option.label = `${root.name} — ${root.path}`
      rootSelect.append(option)
    }
    if (rootId !== null) rootSelect.value = rootId
    // 只有一个根时选择器没有可切换项，但仍显示当前根名（用户要确认建在哪）。
    rootSelect.disabled = roots.length <= 1
  }
  const renderCrumbs = () => {
    crumbs.textContent = ''
    for (const crumb of breadcrumbsOf(currentPath)) {
      const button = elementOf(
        doc,
        'button',
        crumb.label,
        'height:22px;padding:0 6px;font:12px system-ui,sans-serif;color:#8fc7ff',
      )
      button.type = 'button'
      button.addEventListener('click', () => {
        void loadPath(crumb.path)
      })
      crumbs.append(button)
    }
    upButton.disabled = currentPath === ''
  }
  const renderList = () => {
    list.textContent = ''
    if (entries.length === 0) {
      list.append(
        elementOf(
          doc,
          'div',
          t('file.dialog.empty'),
          'padding:10px;font:12px system-ui,sans-serif;color:#6f8399',
        ),
      )
      return
    }
    for (const name of entries) {
      const button = elementOf(
        doc,
        'button',
        `📁 ${name}`,
        'display:block;width:100%;text-align:left;height:26px;padding:0 8px;border:0;' +
          'background:transparent;color:#d8e2ec;font:12px system-ui,sans-serif;cursor:pointer',
      )
      button.type = 'button'
      button.className = 'bio-file-new-dir'
      button.addEventListener('click', () => {
        void loadPath(childPathOf(currentPath, name))
      })
      list.append(button)
    }
  }

  const loadPath = async (nextPath) => {
    const token = (loadToken += 1)
    currentPath = normalizeDirectoryPath(nextPath)
    renderCrumbs()
    updatePreview()
    list.textContent = ''
    list.append(
      elementOf(
        doc,
        'div',
        t('file.dialog.loading'),
        'padding:10px;font:12px system-ui,sans-serif;color:#6f8399',
      ),
    )
    const result = await fetchProjectDirectories({
      fetchImpl: fetchFn,
      path: currentPath,
      ...(rootId === null ? {} : { rootId }),
    })
    // 快速连点：只认最后一次请求的响应，避免列表被前一次的慢响应覆盖。
    if (token !== loadToken) return
    if (!result.ok) {
      entries = []
      renderList()
      setError(result.message)
      return
    }
    currentPath = result.path
    entries = result.entries
    setError('')
    renderCrumbs()
    updatePreview()
    renderList()
    if (result.truncated) {
      list.append(
        elementOf(
          doc,
          'div',
          t('file.dialog.truncated'),
          'padding:6px 8px;font:11px system-ui,sans-serif;color:#ffb454',
        ),
      )
    }
  }

  upButton.addEventListener('click', () => {
    void loadPath(parentPathOf(currentPath))
  })
  nameInput.addEventListener('input', () => {
    setError('')
    updatePreview()
  })
  nameInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void create()
    }
  })
  cancelButton.addEventListener('click', () => handle.close())
  createButton.addEventListener('click', () => {
    void create()
  })

  async function create() {
    if (busy) return
    const validation = validateProjectName(nameInput.value)
    if (!validation.ok) {
      setError(validation.message)
      nameInput.focus?.()
      return
    }
    busy = true
    createButton.disabled = true
    cancelButton.disabled = true
    const original = createButton.textContent
    createButton.textContent = t('file.dialog.creating')
    setError('')
    let result
    try {
      result = await createProjectFlow({
        fetchImpl: fetchFn,
        parent: currentPath,
        name: validation.name,
        ...(rootId === null ? {} : { rootId }),
        shell,
        notify: (message, kind) => api.notify?.(message, kind),
        setStatus: (text) => api.setStatus?.(text),
      })
    } catch (error) {
      result = { ok: false, message: messageOf(error) }
    }
    busy = false
    createButton.disabled = false
    cancelButton.disabled = false
    createButton.textContent = original
    if (!result.ok) {
      setError(result.message)
      return
    }
    handle.close()
  }

  nameInput.focus?.()

  // 先读根列表：项目必须建在某个根里，没有根时明确告诉用户去哪加，
  // 而不是让他在一个空目录树里点"创建"然后拿到 400。
  const rootChoices = await loadRootsSnapshot({ fetchImpl: fetchFn })
  if (!rootChoices.ok) {
    roots = []
    rootId = null
    rootName = ''
    renderRootSelect()
    updatePreview()
    setError(rootChoices.message)
    createButton.disabled = true
    list.textContent = ''
    list.append(
      elementOf(
        doc,
        'div',
        rootChoices.message,
        'padding:10px;font:12px system-ui,sans-serif;color:#ff8a8a;white-space:pre-wrap',
      ),
    )
    return
  }
  roots = rootChoices.snapshot.roots
  const initialRootId = pickRootId(roots, rootChoices.snapshot.defaultRootId)
  if (initialRootId === null) {
    renderRootSelect()
    updatePreview()
    setError(t('file.dialog.no-roots'))
    createButton.disabled = true
    list.textContent = ''
    list.append(
      elementOf(
        doc,
        'div',
        t('file.dialog.no-roots'),
        'padding:10px;font:12px system-ui,sans-serif;color:#ff8a8a',
      ),
    )
    return
  }
  rootId = initialRootId
  rootName = roots.find((root) => root.id === initialRootId)?.name ?? ''
  renderRootSelect()
  updatePreview()

  rootSelect.addEventListener('change', () => {
    const nextId = rootSelect.value
    const next = roots.find((root) => root.id === nextId)
    if (next === undefined) return
    // 切根 = 换一棵目录树：路径回到根、旧条目作废，再列新根。
    rootId = next.id
    rootName = next.name
    currentPath = ''
    entries = []
    loadToken += 1
    renderRootSelect()
    renderCrumbs()
    updatePreview()
    void loadPath('')
  })

  await loadPath('')
}
