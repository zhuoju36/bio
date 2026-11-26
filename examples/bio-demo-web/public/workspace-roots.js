/**
 * 应用级设置「工作区根目录」：列出 / 添加 / 改名 / 移除根。
 *
 * ## 为什么是应用级设置
 *
 * 根目录是**宿主**的文件系统概念（磁盘项目发现、文件管理器、新建项目都按它
 * 工作），不属于任何专业插件；插件的所有权里没有"用户的盘位"。所以它和
 * "模型与单位"一样作为应用级设置分区注册，由 `/api/workspace/roots` 驱动。
 *
 * ## 服务端是权威
 *
 * 这一层只做三件事：收集输入 → 发请求 → 原样显示服务端结果。路径存在性、
 * 是否目录、是否可写、重复 canonical 路径、默认根保护、当前项目是否占用，
 * 全部由服务端判定；客户端校验只负责"少发一次注定失败的请求"。
 *
 * ## 移除的语义必须写清楚
 *
 * 移除根**只取消显示**，不移动、不删除文件。确认块里逐字写明这一点；
 * 如果当前打开的项目属于该根，服务端会 409 阻止并给出可操作原因（先保存、
 * 切到别的项目再移除），这里把原因原样显示在状态行。
 *
 * ## 纯函数与 DOM 分开
 *
 * 输入校验、响应解析、请求体构造、确认文案都是纯函数（`node --test` 直接跑）；
 * `createWorkspaceRootsSection()` 只负责把状态画成 DOM。
 */

import { registerCatalog, subscribeLocale, t } from '@zhuoju36/bio-i18n'

/** 根目录端点（GET 读快照 / POST add·update·remove）。 */
export const WORKSPACE_ROOTS_ENDPOINT = '/api/workspace/roots'

/** 根显示名最大长度（与服务端 `ROOT_NAME_MAX_LENGTH` 同值）。 */
export const ROOT_NAME_MAX_LENGTH = 60

/** 根 id 形状（与服务端同一张表）。 */
export const ROOT_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/u

/** 保留 id：与旧 `fs:` 前缀冲突。 */
const RESERVED_ROOT_IDS = new Set(['fs'])

/** 控制字符（含空字节）。 */
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/u

/** 设置分区的稳定 id。 */
export const WORKSPACE_ROOTS_SECTION_ID = 'bio.workspace-roots'

/** 工作区根目录的词条（命名空间 `roots`）。 */
export const WORKSPACE_ROOTS_MESSAGES = {
  'zh-CN': {
    'roots.title': '工作区根目录',
    'roots.description':
      '磁盘项目的根命名空间：文件管理器、新建项目与左栏项目列表都按这些根工作。' +
      '添加 / 改名 / 移除只影响显示，不会移动或删除任何文件。',
    'roots.loading': '正在读取根目录…',
    'roots.load-failed': '读取工作区根目录失败：{message}',
    'roots.no-fetch': '当前环境没有 fetch，无法保存工作区根目录。',
    'roots.config': '配置文件：{path}',
    'roots.empty': '还没有配置根目录。',
    'roots.default-badge': '默认',
    'roots.exists': '存在',
    'roots.missing': '目录不存在',
    'roots.writable': '可写',
    'roots.readonly': '只读',
    'roots.projects': '{count} 个项目',
    'roots.rename': '改名',
    'roots.remove': '移除',
    'roots.save': '保存',
    'roots.cancel': '取消',
    'roots.confirm-remove': '确定移除',
    'roots.add-title': '添加根目录',
    'roots.name-label': '名称',
    'roots.name-placeholder': '例如：工作盘',
    'roots.path-label': '路径（绝对路径）',
    'roots.path-placeholder': '/home/用户名/bio-projects',
    'roots.id-label': 'id（可选）',
    'roots.id-placeholder': '自动生成',
    'roots.add': '添加',
    'roots.adding': '添加中…',
    'roots.saving': '保存中…',
    'roots.added': '已添加根「{name}」',
    'roots.renamed': '已改名',
    'roots.removed': '已移除根「{name}」；文件仍在磁盘上。',
    'roots.remove-confirm':
      '只取消显示，不删除任何文件。确定移除根「{name}」（{path}）？',
    'roots.default-protected': '默认根承载旧版 fs: 工作区 id，不能移除；可改名或改路径。',
    'roots.warning': '注意：{message}',
    'roots.name-required': '名称不能为空。',
    'roots.name-too-long': '名称最多 60 个字符。',
    'roots.name-control': '名称不能包含控制字符。',
    'roots.id-invalid':
      'id 只能是小写字母开头的字母 / 数字 / -（最多 32 个字符），且不能是保留字 fs。',
    'roots.path-required': '路径不能为空。',
    'roots.path-absolute': '路径必须是绝对路径（以 / 开头）。',
    'roots.path-control': '路径不能包含控制字符。',
    'roots.error.bad-action': '未知操作：action 只能是 add / update / remove。',
    'roots.error.bad-response': '服务端返回的根目录列表不完整。',
  },
  'en-US': {
    // needs-review: 机翻，等译者复核
    'roots.title': 'Workspace roots',
    'roots.description':
      'Root namespaces for disk projects: the file manager, new-project dialog and the project list all work per root. Adding, renaming or removing a root only changes what is shown; no file is moved or deleted.',
    'roots.loading': 'Reading workspace roots…',
    'roots.load-failed': 'Failed to read workspace roots: {message}',
    'roots.no-fetch': 'This environment has no fetch; workspace roots cannot be saved.',
    'roots.config': 'Config file: {path}',
    'roots.empty': 'No roots configured yet.',
    'roots.default-badge': 'Default',
    'roots.exists': 'Exists',
    'roots.missing': 'Folder missing',
    'roots.writable': 'Writable',
    'roots.readonly': 'Read-only',
    'roots.projects': '{count} projects',
    'roots.rename': 'Rename',
    'roots.remove': 'Remove',
    'roots.save': 'Save',
    'roots.cancel': 'Cancel',
    'roots.confirm-remove': 'Remove',
    'roots.add-title': 'Add a root',
    'roots.name-label': 'Name',
    'roots.name-placeholder': 'e.g. Work drive',
    'roots.path-label': 'Path (absolute)',
    'roots.path-placeholder': '/home/user/bio-projects',
    'roots.id-label': 'id (optional)',
    'roots.id-placeholder': 'generated automatically',
    'roots.add': 'Add',
    'roots.adding': 'Adding…',
    'roots.saving': 'Saving…',
    'roots.added': 'Added root "{name}"',
    'roots.renamed': 'Renamed',
    'roots.removed': 'Removed root "{name}"; the files are still on disk.',
    'roots.remove-confirm':
      'Only the display entry is removed; no file is deleted. Remove root "{name}" ({path})?',
    'roots.default-protected':
      'The default root anchors legacy fs: workspace ids, so it cannot be removed; rename it or change its path instead.',
    'roots.warning': 'Note: {message}',
    'roots.name-required': 'Name is required.',
    'roots.name-too-long': 'Name is limited to 60 characters.',
    'roots.name-control': 'Name must not contain control characters.',
    'roots.id-invalid':
      'id must start with a lowercase letter and contain only letters, digits and - (max 32 characters); fs is reserved.',
    'roots.path-required': 'Path is required.',
    'roots.path-absolute': 'Path must be absolute (start with /).',
    'roots.path-control': 'Path must not contain control characters.',
    'roots.error.bad-action': 'Unknown action: use add / update / remove.',
    'roots.error.bad-response': 'The workspace-roots response is incomplete.',
  },
}

registerCatalog('demo-workspace-roots', WORKSPACE_ROOTS_MESSAGES)

/**
 * @typedef {{ id: string, name: string, path: string, isDefault: boolean, exists: boolean, writable: boolean, projectCount: number, error?: string }} RootStatus
 * @typedef {{ roots: RootStatus[], defaultRootId: string | undefined, warnings: string[], configPath: string }} RootsSnapshot
 * @typedef {{ ok: true, snapshot: RootsSnapshot } | { ok: false, status?: number, message: string }} RootsResult
 * @typedef {{ name?: unknown, path?: unknown, id?: unknown }} RootsFields
 */

/**
 * 任意异常 → 一行可读文本。
 * @param {unknown} error
 * @returns {string}
 */
export function messageOf(error) {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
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
 * `GET /api/workspace/roots` 响应 → 设置页快照。
 *
 * 逐项校验形状；`defaultRootId` 不猜（服务端给什么就是什么，缺省用 `isDefault`
 * 推出的 id 兜底）。
 */
/**
 * @param {unknown} payload
 * @returns {RootsSnapshot}
 */
export function snapshotFromPayload(payload) {
  const body = payload !== null && typeof payload === 'object' ? payload : {}
  const rawRoots = Array.isArray(body.roots) ? body.roots : []
  const roots = []
  const seen = new Set()
  for (const item of rawRoots) {
    if (item === null || typeof item !== 'object') continue
    const id = item.id
    const name = item.name
    const path = item.path
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue
    if (typeof name !== 'string' || typeof path !== 'string' || path === '') continue
    seen.add(id)
    roots.push({
      id,
      name: name === '' ? id : name,
      path,
      isDefault: item.isDefault === true,
      exists: item.exists !== false,
      writable: item.writable === true,
      projectCount:
        typeof item.projectCount === 'number' && Number.isFinite(item.projectCount)
          ? item.projectCount
          : 0,
      ...(typeof item.error === 'string' && item.error !== '' ? { error: item.error } : {}),
    })
  }
  const defaultFromRoot = roots.find((root) => root.isDefault === true)?.id
  const defaultRootId =
    typeof body.defaultRootId === 'string' && body.defaultRootId !== ''
      ? body.defaultRootId
      : defaultFromRoot
  return {
    roots,
    defaultRootId,
    warnings: Array.isArray(body.warnings)
      ? body.warnings.filter((warning) => typeof warning === 'string' && warning !== '')
      : [],
    configPath: typeof body.configPath === 'string' ? body.configPath : '',
  }
}

/**
 * 根列表（设置页只需要这一半时用）。
 * @param {unknown} payload
 * @returns {RootStatus[]}
 */
export function rootsFromPayload(payload) {
  return snapshotFromPayload(payload).roots
}

/**
 * 选当前根：保留原选择（根还在时），否则 default，最后第一个。
 *
 * 设置页 / 新建项目对话框共用：两处的"默认选哪个根"必须是同一条规则，
 * 否则设置里看到的当前根与新建时预选的根会不一致。
 *
 * @param {readonly { id: string, isDefault?: boolean }[]} roots
 * @param {unknown} preferred
 * @returns {string | null}
 */
export function pickRootId(roots, preferred) {
  const list = Array.isArray(roots)
    ? roots.filter(
        (root) => root !== null && typeof root === 'object' && typeof root.id === 'string',
      )
    : []
  if (list.length === 0) return null
  if (typeof preferred === 'string' && list.some((root) => root.id === preferred)) return preferred
  const fallback = list.find((root) => root.isDefault === true) ?? list[0]
  return typeof fallback?.id === 'string' ? fallback.id : null
}

/**
 * 名称校验（与服务端同一规则；不合法时不发请求）。
 * @param {unknown} raw
 * @returns {{ ok: true, name: string } | { ok: false, message: string }}
 */
export function validateRootName(raw) {
  if (typeof raw !== 'string') return { ok: false, message: t('roots.name-required') }
  const name = raw.trim()
  if (name === '') return { ok: false, message: t('roots.name-required') }
  if ([...name].length > ROOT_NAME_MAX_LENGTH) {
    return { ok: false, message: t('roots.name-too-long') }
  }
  if (CONTROL_CHARS.test(name)) return { ok: false, message: t('roots.name-control') }
  return { ok: true, name }
}

/**
 * 根 id 校验（空 = 自动生成，返回 `undefined`）。
 * @param {unknown} raw
 * @returns {{ ok: true, id: string | undefined } | { ok: false, message: string }}
 */
export function validateRootId(raw) {
  if (raw === undefined || raw === null) return { ok: true, id: undefined }
  if (typeof raw !== 'string') return { ok: false, message: t('roots.id-invalid') }
  const id = raw.trim()
  if (id === '') return { ok: true, id: undefined }
  if (!ROOT_ID_PATTERN.test(id) || RESERVED_ROOT_IDS.has(id)) {
    return { ok: false, message: t('roots.id-invalid') }
  }
  return { ok: true, id }
}

/**
 * 路径输入校验（只做客户端能确定的部分：绝对路径 / 控制字符）。
 * @param {unknown} raw
 * @returns {{ ok: true, path: string } | { ok: false, message: string }}
 */
export function validateRootPath(raw) {
  if (typeof raw !== 'string') return { ok: false, message: t('roots.path-required') }
  const path = raw.trim()
  if (path === '') return { ok: false, message: t('roots.path-required') }
  if (CONTROL_CHARS.test(path)) return { ok: false, message: t('roots.path-control') }
  if (!path.startsWith('/')) return { ok: false, message: t('roots.path-absolute') }
  return { ok: true, path }
}

/**
 * 构造 POST 请求体。
 *
 * @param {unknown} action
 * @param {RootsFields} [fields]
 * @returns {{ ok: true, request: object } | { ok: false, message: string }}
 */
export function buildRootsRequest(action, fields = {}) {
  if (action === 'add') {
    const name = validateRootName(fields.name)
    if (!name.ok) return name
    const path = validateRootPath(fields.path)
    if (!path.ok) return path
    const id = validateRootId(fields.id)
    if (!id.ok) return id
    return {
      ok: true,
      request: {
        action: 'add',
        name: name.name,
        path: path.path,
        ...(id.id === undefined ? {} : { id: id.id }),
      },
    }
  }
  if (action === 'update') {
    if (typeof fields.id !== 'string' || fields.id === '') {
      return { ok: false, message: t('roots.error.bad-action') }
    }
    const request = { action: 'update', id: fields.id }
    let touched = false
    if (fields.name !== undefined && fields.name !== '') {
      const name = validateRootName(fields.name)
      if (!name.ok) return name
      request.name = name.name
      touched = true
    }
    if (fields.path !== undefined && fields.path !== '') {
      const path = validateRootPath(fields.path)
      if (!path.ok) return path
      request.path = path.path
      touched = true
    }
    if (!touched) return { ok: false, message: t('roots.error.bad-action') }
    return { ok: true, request }
  }
  if (action === 'remove') {
    if (typeof fields.id !== 'string' || fields.id === '') {
      return { ok: false, message: t('roots.error.bad-action') }
    }
    return { ok: true, request: { action: 'remove', id: fields.id } }
  }
  return { ok: false, message: t('roots.error.bad-action') }
}

/**
 * `GET /api/workspace/roots`（设置页打开 / 操作后刷新）。
 * @param {{ fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<RootsResult>}
 */
export async function loadRootsSnapshot({ fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') return { ok: false, message: t('roots.no-fetch') }
  let response
  try {
    response = await fetchImpl(WORKSPACE_ROOTS_ENDPOINT, {
      method: 'GET',
      headers: { accept: 'application/json' },
      cache: 'no-store',
    })
  } catch (error) {
    return { ok: false, message: t('roots.load-failed', { message: messageOf(error) }) }
  }
  let payload
  try {
    payload = await response.json()
  } catch {
    payload = undefined
  }
  if (!response.ok) {
    return { ok: false, status: response.status, message: serverMessageOf(payload, response.status) }
  }
  if (payload === null || typeof payload !== 'object' || payload.ok !== true) {
    return { ok: false, status: response.status, message: t('roots.error.bad-response') }
  }
  return { ok: true, snapshot: snapshotFromPayload(payload) }
}

/**
 * `POST /api/workspace/roots`：add / update / remove，成功返回新快照。
 * @param {{ fetchImpl?: typeof fetch, action?: unknown, fields?: RootsFields }} [options]
 * @returns {Promise<RootsResult>}
 */
export async function rootsRequest({
  fetchImpl = globalThis.fetch,
  action,
  fields = {},
} = {}) {
  if (typeof fetchImpl !== 'function') return { ok: false, message: t('roots.no-fetch') }
  const built = buildRootsRequest(action, fields)
  if (!built.ok) return built
  let response
  try {
    response = await fetchImpl(WORKSPACE_ROOTS_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(built.request),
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
  if (!response.ok) {
    return { ok: false, status: response.status, message: serverMessageOf(payload, response.status) }
  }
  if (payload === null || typeof payload !== 'object' || payload.ok !== true) {
    return { ok: false, status: response.status, message: t('roots.error.bad-response') }
  }
  return { ok: true, snapshot: snapshotFromPayload(payload) }
}

/**
 * 一行状态摘要：存在 / 可写 / 项目数。
 * @param {{ exists?: boolean, writable?: boolean, projectCount?: number } | null | undefined} root
 * @returns {string}
 */
export function rootStatusText(root) {
  const exists = root?.exists === true ? t('roots.exists') : t('roots.missing')
  const writable = root?.writable === true ? t('roots.writable') : t('roots.readonly')
  const count = Number.isFinite(root?.projectCount) ? String(root.projectCount) : '0'
  return `${exists} · ${writable} · ${t('roots.projects', { count })}`
}

/**
 * 移除确认块文案：**必须**写明只取消显示、不删文件。
 * @param {{ name?: string, path?: string } | null | undefined} root
 * @returns {string}
 */
export function removeConfirmText(root) {
  return t('roots.remove-confirm', {
    name: typeof root?.name === 'string' ? root.name : '',
    path: typeof root?.path === 'string' ? root.path : '',
  })
}

/* ───────────────────────────── DOM ───────────────────────────── */

const ROOTS_STYLES = `
.bio-roots {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font: 12px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
  color: var(--bio-text, #d7e2ec);
}
.bio-roots-note {
  margin: 0;
  color: var(--bio-muted, #8296a8);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  word-break: break-all;
}
.bio-roots-warning {
  margin: 0;
  padding: 4px 8px;
  border-left: 2px solid var(--bio-warn, #ffb454);
  color: var(--bio-warn, #ffb454);
  white-space: pre-wrap;
}
.bio-roots-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.bio-roots-row {
  border: 1px solid #2a3644;
  border-radius: 4px;
  padding: 6px 8px;
  background: #0f151c;
}
.bio-roots-row.is-missing {
  border-color: #7a3b3b;
}
.bio-roots-row-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 22px;
}
.bio-roots-name {
  font-weight: 600;
}
.bio-roots-badge {
  flex: none;
  padding: 0 5px;
  border-radius: 8px;
  background: #1b2836;
  color: #9fb3c6;
  font-size: 10.5px;
  line-height: 16px;
  white-space: nowrap;
}
.bio-roots-badge.is-default {
  background: #17384a;
  color: #7fd0ff;
}
.bio-roots-badge.is-missing {
  background: #3a1f1f;
  color: #ff9d9d;
}
.bio-roots-spacer {
  flex: 1 1 auto;
}
.bio-roots-actions {
  flex: none;
  display: flex;
  gap: 6px;
}
.bio-roots-actions button,
.bio-roots-add button {
  height: 22px;
  padding: 0 9px;
  border: 1px solid #2f6b8a;
  border-radius: 3px;
  background: #17384a;
  color: var(--bio-text, #d7e2ec);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.bio-roots-actions button:hover:not(:disabled),
.bio-roots-add button:hover:not(:disabled) {
  background: #1e4a62;
}
.bio-roots-actions button:disabled,
.bio-roots-add button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.bio-roots-path {
  margin-top: 2px;
  color: var(--bio-muted, #8296a8);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bio-roots-error-detail {
  margin-top: 2px;
  color: #ff9d9d;
  white-space: pre-wrap;
  word-break: break-word;
}
.bio-roots-inline {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
  flex-wrap: wrap;
}
.bio-roots-inline input {
  height: 24px;
  padding: 0 7px;
  min-width: 0;
  flex: 1 1 160px;
  border: 1px solid #2a3644;
  border-radius: 3px;
  background: #0b1117;
  color: var(--bio-text, #d7e2ec);
  font: inherit;
}
.bio-roots-confirm {
  margin-top: 6px;
  padding: 6px 8px;
  border: 1px solid #6b3a3a;
  border-radius: 4px;
  background: #1c1113;
  color: #ffc9c9;
  white-space: pre-wrap;
}
.bio-roots-add {
  border-top: 1px solid var(--bio-line, #22303d);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.bio-roots-add-title {
  font-weight: 600;
}
.bio-roots-field {
  display: flex;
  align-items: center;
  gap: 6px;
}
.bio-roots-field label {
  flex: 0 0 96px;
  color: var(--bio-muted, #8296a8);
}
.bio-roots-field input {
  flex: 1 1 auto;
  min-width: 0;
  height: 24px;
  padding: 0 7px;
  border: 1px solid #2a3644;
  border-radius: 3px;
  background: #0b1117;
  color: var(--bio-text, #d7e2ec);
  font: inherit;
}
.bio-roots-status {
  margin: 0;
  min-height: 16px;
  white-space: pre-wrap;
  word-break: break-word;
}
.bio-roots-status.is-ok {
  color: #7fd0a0;
}
.bio-roots-status.is-error {
  color: #ff9d9d;
}
`

/** 建一个元素；文本一律 `textContent`（根名/路径不会被当成 HTML）。 */
function el(doc, tag, className, text) {
  const element = doc.createElement(tag)
  if (className !== undefined) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

/**
 * 「工作区根目录」设置分区。
 *
 * `title` / `description` 是 getter：外壳每次渲染设置页都会重新读，切语言后
 * 分区标题也跟着变。
 */
export function createWorkspaceRootsSection() {
  return {
    id: WORKSPACE_ROOTS_SECTION_ID,
    get title() {
      return t('roots.title')
    },
    get description() {
      return t('roots.description')
    },
    order: 30,
    render(container) {
      const doc = container.ownerDocument ?? globalThis.document
      const style = doc.createElement('style')
      style.textContent = ROOTS_STYLES

      const root = el(doc, 'div', 'bio-roots')
      root.setAttribute('data-role', 'workspace-roots')
      const status = el(doc, 'p', 'bio-roots-status')
      status.dataset['role'] = 'roots-status'
      root.append(status)
      container.append(style, root)

      /** 最近一次服务端快照。 */
      let snapshot = { roots: [], defaultRootId: undefined, warnings: [], configPath: '' }
      /** 正在改名的根 id（null = 没有）。 */
      let renamingId = null
      let renameValue = ''
      /** 正在确认移除的根 id。 */
      let pendingRemoveId = null
      /** 添加表单草稿（重绘时保留用户输入）。 */
      const draft = { name: '', path: '', id: '' }
      let busy = false
      let loadToken = 0

      const setStatus = (text, kind = '') => {
        status.textContent = typeof text === 'string' ? text : ''
        status.className = `bio-roots-status${kind === '' ? '' : ` is-${kind}`}`
      }

      const currentRoot = (id) => snapshot.roots.find((item) => item.id === id)

      const request = (action, fields) =>
        rootsRequest({ action, fields })

      const applySnapshot = (next) => {
        snapshot = next
      }

      const renderRootRow = (item) => {
        const row = el(doc, 'li', `bio-roots-row${item.exists ? '' : ' is-missing'}`)
        row.dataset['rootId'] = item.id
        row.dataset['role'] = 'roots-row'

        const head = el(doc, 'div', 'bio-roots-row-head')
        const name = el(doc, 'span', 'bio-roots-name', item.name)
        name.dataset['role'] = 'roots-row-name'
        head.append(name)
        if (item.isDefault) {
          const badge = el(doc, 'span', 'bio-roots-badge is-default', t('roots.default-badge'))
          badge.dataset['role'] = 'roots-default-badge'
          head.append(badge)
        }
        if (!item.exists) {
          head.append(el(doc, 'span', 'bio-roots-badge is-missing', t('roots.missing')))
        }
        head.append(el(doc, 'span', 'bio-roots-spacer'))
        const statusBadges = el(doc, 'span', 'bio-roots-badge', rootStatusText(item))
        statusBadges.dataset['role'] = 'roots-row-status'
        head.append(statusBadges)

        const actions = el(doc, 'span', 'bio-roots-actions')
        const renameButton = el(doc, 'button', undefined, t('roots.rename'))
        renameButton.type = 'button'
        renameButton.dataset['action'] = 'rename-root'
        renameButton.addEventListener('click', () => {
          renamingId = item.id
          renameValue = item.name
          pendingRemoveId = null
          render()
        })
        const removeButton = el(doc, 'button', undefined, t('roots.remove'))
        removeButton.type = 'button'
        removeButton.dataset['action'] = 'remove-root'
        removeButton.disabled = item.isDefault || busy
        if (item.isDefault) removeButton.title = t('roots.default-protected')
        removeButton.addEventListener('click', () => {
          pendingRemoveId = item.id
          renamingId = null
          render()
        })
        actions.append(renameButton, removeButton)
        head.append(actions)
        row.append(head)

        const pathLine = el(doc, 'div', 'bio-roots-path', item.path)
        pathLine.title = item.path
        pathLine.dataset['role'] = 'roots-row-path'
        row.append(pathLine)

        if (item.error !== undefined) {
          row.append(el(doc, 'div', 'bio-roots-error-detail', item.error))
        }

        if (renamingId === item.id) {
          const inline = el(doc, 'div', 'bio-roots-inline')
          const input = el(doc, 'input')
          input.type = 'text'
          input.value = renameValue
          input.maxLength = ROOT_NAME_MAX_LENGTH
          input.dataset['role'] = 'roots-rename-input'
          input.addEventListener('input', () => {
            renameValue = input.value
          })
          const save = el(doc, 'button', undefined, t('roots.save'))
          save.type = 'button'
          save.dataset['action'] = 'rename-save'
          save.disabled = busy
          save.addEventListener('click', () => {
            void submitRename(item)
          })
          const cancel = el(doc, 'button', undefined, t('roots.cancel'))
          cancel.type = 'button'
          cancel.dataset['action'] = 'rename-cancel'
          cancel.addEventListener('click', () => {
            renamingId = null
            render()
          })
          inline.append(input, save, cancel)
          row.append(inline)
        }

        if (pendingRemoveId === item.id) {
          const confirm = el(doc, 'div', 'bio-roots-confirm', removeConfirmText(item))
          confirm.dataset['role'] = 'roots-remove-confirm'
          const inline = el(doc, 'div', 'bio-roots-inline')
          const confirmButton = el(doc, 'button', undefined, t('roots.confirm-remove'))
          confirmButton.type = 'button'
          confirmButton.dataset['action'] = 'remove-confirm'
          confirmButton.disabled = busy
          confirmButton.addEventListener('click', () => {
            void submitRemove(item)
          })
          const cancel = el(doc, 'button', undefined, t('roots.cancel'))
          cancel.type = 'button'
          cancel.dataset['action'] = 'remove-cancel'
          cancel.addEventListener('click', () => {
            pendingRemoveId = null
            render()
          })
          inline.append(confirmButton, cancel)
          row.append(confirm, inline)
        }

        return row
      }

      const renderAddForm = () => {
        const form = el(doc, 'div', 'bio-roots-add')
        form.dataset['role'] = 'roots-add'
        form.append(el(doc, 'div', 'bio-roots-add-title', t('roots.add-title')))

        const field = (labelText, input, placeholder, role) => {
          const row = el(doc, 'div', 'bio-roots-field')
          const label = el(doc, 'label', undefined, labelText)
          input.type = 'text'
          input.placeholder = placeholder
          input.dataset['role'] = role
          row.append(label, input)
          return row
        }
        const nameInput = el(doc, 'input')
        nameInput.value = draft.name
        nameInput.maxLength = ROOT_NAME_MAX_LENGTH
        nameInput.addEventListener('input', () => {
          draft.name = nameInput.value
        })
        const pathInput = el(doc, 'input')
        pathInput.value = draft.path
        pathInput.addEventListener('input', () => {
          draft.path = pathInput.value
        })
        const idInput = el(doc, 'input')
        idInput.value = draft.id
        idInput.addEventListener('input', () => {
          draft.id = idInput.value
        })

        form.append(
          field(t('roots.name-label'), nameInput, t('roots.name-placeholder'), 'roots-add-name'),
          field(
            t('roots.path-label'),
            pathInput,
            t('roots.path-placeholder'),
            'roots-add-path',
          ),
          field(t('roots.id-label'), idInput, t('roots.id-placeholder'), 'roots-add-id'),
        )

        const addButton = el(doc, 'button', undefined, busy ? t('roots.adding') : t('roots.add'))
        addButton.type = 'button'
        addButton.dataset['action'] = 'add-root'
        addButton.disabled = busy
        addButton.addEventListener('click', () => {
          void submitAdd()
        })
        form.append(addButton)
        return form
      }

      function render() {
        // 只重画内容，不重画 status 元素本身（避免丢掉 is-error/is-ok 类之外
        // 的滚动位置；内容高度很小，直接重建即可）。
        root.textContent = ''
        root.append(status)
        if (snapshot.configPath !== '') {
          const note = el(doc, 'p', 'bio-roots-note', t('roots.config', { path: snapshot.configPath }))
          note.dataset['role'] = 'roots-config-path'
          root.append(note)
        }
        for (const warning of snapshot.warnings) {
          const item = el(doc, 'p', 'bio-roots-warning', t('roots.warning', { message: warning }))
          item.dataset['role'] = 'roots-warning'
          root.append(item)
        }
        const list = el(doc, 'ul', 'bio-roots-list')
        list.dataset['role'] = 'roots-list'
        if (snapshot.roots.length === 0) {
          list.append(el(doc, 'li', 'bio-roots-note', t('roots.empty')))
        }
        for (const item of snapshot.roots) list.append(renderRootRow(item))
        root.append(list, renderAddForm())
      }

      async function submitAdd() {
        if (busy) return
        busy = true
        setStatus(t('roots.adding'))
        render()
        const result = await request('add', { ...draft })
        busy = false
        if (!result.ok) {
          setStatus(result.message, 'error')
          render()
          return
        }
        const addedName = draft.name.trim()
        applySnapshot(result.snapshot)
        draft.name = ''
        draft.path = ''
        draft.id = ''
        setStatus(t('roots.added', { name: addedName }), 'ok')
        render()
      }

      async function submitRename(item) {
        if (busy) return
        const validation = validateRootName(renameValue)
        if (!validation.ok) {
          setStatus(validation.message, 'error')
          render()
          return
        }
        busy = true
        setStatus(t('roots.saving'))
        render()
        const result = await request('update', { id: item.id, name: validation.name })
        busy = false
        if (!result.ok) {
          setStatus(result.message, 'error')
          render()
          return
        }
        applySnapshot(result.snapshot)
        renamingId = null
        setStatus(t('roots.renamed'), 'ok')
        render()
      }

      async function submitRemove(item) {
        if (busy) return
        busy = true
        setStatus(t('roots.saving'))
        render()
        const result = await request('remove', { id: item.id })
        busy = false
        if (!result.ok) {
          // 当前打开的项目属于该根时服务端会 409：原样显示它的可操作原因，
          // 确认块保留，用户可以先去保存 / 切换项目再回来。
          setStatus(result.message, 'error')
          render()
          return
        }
        applySnapshot(result.snapshot)
        pendingRemoveId = null
        setStatus(t('roots.removed', { name: item.name }), 'ok')
        render()
      }

      async function load() {
        const token = (loadToken += 1)
        setStatus(t('roots.loading'))
        render()
        const result = await loadRootsSnapshot()
        if (token !== loadToken) return
        if (!result.ok) {
          setStatus(result.message, 'error')
          render()
          return
        }
        applySnapshot(result.snapshot)
        setStatus('')
        render()
      }

      const unsubscribe = subscribeLocale(() => render())
      void load()

      return () => {
        loadToken += 1
        unsubscribe()
        style.remove()
        root.remove()
      }
    },
  }
}
