/**
 * 右栏「工作区」面板：**只读**展示当前工作区目录下的文件与文件夹。
 *
 * 数据只来自 `GET /api/workspace/files`（见 `examples/bio-demo-web/server.ts`
 * 与 `src/workspace-files.ts`）。面板能做的事只有三件：刷新、展开/收起目录、
 * 显示/隐藏名称以 "." 开头的隐藏项（仅客户端过滤当前视图）。没有新建/重命名/
 * 删除/上传/下载，没有右键菜单，行上也没有拖拽——这不是"暂时没做"，是本插件
 * 的边界。
 *
 * ## 懒加载与状态
 *
 * 根目录在 `mount` 时请求一次；目录行首次展开才带 `?path=` 请求它的子项。
 * 每棵子树各记"加载中 / 失败 / 空 / 已加载 + truncated"，失败只影响那一行，
 * 不会把整个面板打成错误态。`refresh()` 会中止所有在飞请求并重新列根目录。
 *
 * ## 卸载
 *
 * 面板返回的卸载函数会：让当前 generation 失效、中止所有 AbortController、
 * 退订语言变化、移除 DOM。迟到的响应因此不能把已卸载面板的状态画回来。
 */

import { subscribeLocale, t } from './i18n.js'
import {
  buildRows,
  decorateEntries,
  ellipsizePath,
  entryKindKey,
  errorText,
  formatSize,
  formatTime,
  pickRootId,
  rootLabel,
  rootStatus,
  rootsFromPayload,
  truncatedText,
  visibleEntries,
} from './logic.js'

/** 面板 id（`<plugin-id>.<name>`）。 */
export const WORKSPACE_FILES_PANEL_ID = 'bio-plugin-files.workspace'

/** 只读列目录端点。 */
export const WORKSPACE_FILES_ENDPOINT = '/api/workspace/files'

/** 工作区根目录列表端点（刷新/添加目录时重读；面板不再显示根选择器）。 */
export const WORKSPACE_ROOTS_ENDPOINT = '/api/workspace/roots'

/** 目录路径的最后一段，作为新根的默认名称（两端分隔符都认）。 */
function baseNameOfPath(path) {
  const parts = String(path).split(/[\\/]+/u).filter((part) => part !== '')
  return parts.length === 0 ? 'workspace' : parts[parts.length - 1]
}

const STYLES = `
.bio-files {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--bio-text, #d7e2ec);
  font: 12px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif;
}
.bio-files-head {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px 6px;
  border-bottom: 1px solid var(--bio-line, #22303d);
}
/* P339：项目（工作区）选择行（放在路径行正下方）。选择器本体由外壳注入，
   类名沿用 .bio-workspace-select；这里只负责行距，不复刻外壳的控件样式。 */
.bio-files-project-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.bio-files-project-row:empty {
  display: none;
}
.bio-files-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.bio-files-title {
  font-weight: 600;
  letter-spacing: 0.2px;
  white-space: nowrap;
}
.bio-files-spacer {
  flex: 1 1 auto;
}
.bio-files-refresh,
.bio-files-toggle-hidden,
.bio-files-retry {
  flex: none;
  height: 22px;
  padding: 0 9px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.bio-files-refresh:hover,
.bio-files-toggle-hidden:hover,
.bio-files-retry:hover {
  background: var(--bio-hover);
  border-color: var(--bio-line-hover);
}
.bio-files-refresh:focus-visible,
.bio-files-toggle-hidden:focus-visible,
.bio-files-retry:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}
.bio-files-toggle-hidden {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  padding: 0;
}
.bio-files-toggle-hidden svg {
  display: block;
  width: 14px;
  height: 14px;
}
.bio-files-toggle-hidden[aria-pressed="true"] {
  border-color: var(--bio-accent-border);
  color: var(--bio-accent-text);
}
.bio-files-root {
  overflow: hidden;
  color: var(--bio-muted, #8296a8);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.bio-files-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 4px 0 8px;
}
.bio-files-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 22px;
  padding: 0 10px 0 8px;
  white-space: nowrap;
}
.bio-files-entry.is-dir {
  cursor: pointer;
}
.bio-files-entry.is-dir:hover {
  background: var(--bio-hover);
}
.bio-files-entry.is-dir:focus-visible {
  outline: none;
  background: var(--bio-hover);
  box-shadow: inset 0 0 0 1px var(--bio-accent-border);
}
.bio-files-arrow {
  flex: none;
  width: 12px;
  color: var(--bio-muted, #8296a8);
  text-align: center;
}
.bio-files-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bio-files-meta {
  flex: none;
  margin-left: auto;
  padding-left: 8px;
  color: var(--bio-muted, #8296a8);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.bio-files-note {
  padding: 4px 10px;
  color: var(--bio-muted, #8296a8);
  font-size: 11.5px;
}
.bio-files-note.is-error {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--bio-error-text);
  white-space: normal;
}
.bio-files-error-text {
  flex: 1 1 auto;
  min-width: 0;
}
.bio-files-footer {
  flex: none;
  padding: 5px 10px;
  border-top: 1px solid var(--bio-line, #22303d);
  color: var(--bio-muted, #8296a8);
  font-size: 11px;
}
`

/** 建一个元素；文本一律走 `textContent`，文件名不会被当成 HTML。 */
function el(doc, tag, className, text) {
  const element = doc.createElement(tag)
  if (className !== undefined) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

const SVG_NS = 'http://www.w3.org/2000/svg'

/**
 * 隐藏项开关图标：当前隐藏时画斜线眼睛，当前显示时画眼睛。
 *
 * 图标是静态内联 SVG，不承载任何用户数据；按钮的语义全部放在 aria-label /
 * title / aria-pressed 上，颜色跟随按钮的 `color` 与现有 --bio-* token。
 */
function hiddenToggleIcon(doc, showHidden) {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('data-icon', showHidden ? 'eye' : 'eye-off')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.8')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  const shapes = showHidden
    ? [
        ['path', { d: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z' }],
        ['circle', { cx: '12', cy: '12', r: '3' }],
      ]
    : [
        ['path', { d: 'M4 4l16 16' }],
        ['path', { d: 'M9.9 5.8A10.7 10.7 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17.4 17.4 0 0 1-3 3.8' }],
        ['path', { d: 'M6.2 7.3A17.6 17.6 0 0 0 2.5 12S6 18.5 12 18.5c1.2 0 2.3-.2 3.3-.6' }],
        ['path', { d: 'M9.9 9.9a3 3 0 0 0 4.2 4.2' }],
      ]
  for (const [tag, attributes] of shapes) {
    const shape = doc.createElementNS(SVG_NS, tag)
    for (const [name, value] of Object.entries(attributes)) shape.setAttribute(name, value)
    svg.append(shape)
  }
  return svg
}

/** 中止异常不是错误：刷新/卸载会主动 abort，不能把它画成失败态。 */
function isAbortError(error) {
  return error !== null && typeof error === 'object' && error.name === 'AbortError'
}

/**
 * 造一个文件管理器面板。
 *
 * `title` 是 getter：外壳切语言后会重新读面板标题。
 */
export function createWorkspaceFilesPanel(options = {}) {
  // 工作区是跨 Bundle 共用工具：默认挂右栏；CAD 等需要左栏标签页的 Bundle
  // 由插件装配方指定 slot（见 index.js 的 profile 判断）。
  const slot = options.slot === 'left' ? 'left' : 'right'
  return {
    id: WORKSPACE_FILES_PANEL_ID,
    get title() {
      return t('files.panel.title')
    },
    slot,
    group: slot === 'left' ? undefined : 'files',
    order: options.order ?? 40,
    icon: options.icon ?? 'F',
    mount(container) {
      const doc = container.ownerDocument ?? globalThis.document

      // 样式注入统一走宿主 facade（P0）。宿主没提供时退回面板自己的
      // `<style>`（单独使用面板/旧宿主），卸载时同样移除。
      const inject = typeof options.injectStylesOnce === 'function' ? options.injectStylesOnce : null
      let disposeStyles
      if (inject !== null) {
        const injected = inject('bio-plugin-files.workspace', STYLES, { doc })
        disposeStyles = typeof injected === 'function' ? injected : () => {}
      } else {
        const style = doc.createElement('style')
        style.textContent = STYLES
        disposeStyles = () => style.remove()
        container.append(style)
      }

      const rootEl = el(doc, 'div', 'bio-files')
      const head = el(doc, 'div', 'bio-files-head')
      // P339：项目（工作区）选择放在路径行正下方；外壳把同一个 `<select>` 挂进来。
      // 旧宿主没有 `mountWorkspaceSelect` 时不显示这一行（不是静默失败：
      // 用户仍可从 URL 参数/宿主自己的入口切项目）。
      const projectRow = el(doc, 'div', 'bio-files-project-row')
      let detachProjectSelect = null
      if (options.shell !== null && typeof options.shell === 'object' &&
          typeof options.shell.mountWorkspaceSelect === 'function') {
        try {
          detachProjectSelect = options.shell.mountWorkspaceSelect(projectRow)
        } catch (error) {
          console.warn('[bio-plugin-files] 挂载工作区选择器失败', error)
        }
      }
      const titleRow = el(doc, 'div', 'bio-files-title-row')
      const titleEl = el(doc, 'span', 'bio-files-title')
      // 根选择器已移除：面板只显示当前根路径，刷新/添加目录按钮保留。
      const spacer = el(doc, 'span', 'bio-files-spacer')
      const refreshButton = el(doc, 'button', 'bio-files-refresh')
      refreshButton.type = 'button'
      // M3：目录入口是可选能力（旧宿主 / 测试替身没有 api.fileIO.openDirectory）。
      const openDirectory = typeof options.openDirectory === 'function' ? options.openDirectory : null
      const openDirectoryButton =
        openDirectory === null ? null : el(doc, 'button', 'bio-files-refresh')
      if (openDirectoryButton !== null) {
        openDirectoryButton.type = 'button'
        openDirectoryButton.dataset.role = 'files-open-directory'
      }
      const hiddenToggleButton = el(doc, 'button', 'bio-files-toggle-hidden')
      hiddenToggleButton.type = 'button'
      hiddenToggleButton.dataset.role = 'files-toggle-hidden'
      const rootPathEl = el(doc, 'div', 'bio-files-root')
      const listEl = el(doc, 'div', 'bio-files-list')
      listEl.setAttribute('role', 'tree')
      const footer = el(doc, 'div', 'bio-files-footer')

      titleRow.append(titleEl, spacer)
      if (openDirectoryButton !== null) titleRow.append(openDirectoryButton)
      titleRow.append(hiddenToggleButton, refreshButton)
      head.append(titleRow, rootPathEl, projectRow)
      rootEl.append(head, listEl, footer)
      container.append(rootEl)

      /**
       * 面板状态。
       *
       * `children` 只存**已加载**的子目录；展开集合里有、children 里没有的，
       * 要么在 pending，要么在 errors——三种状态都不会画成"空文件夹"。
       */
      const state = {
        /** 当前根的绝对路径（服务端原始值，显示在头部）。 */
        root: '',
        /** 全部根（来自 `/api/workspace/roots`）。 */
        roots: [],
        /** 当前根 id；null = 还没有任何根（空态）。 */
        rootId: null,
        /** 读取根列表失败的原因（与"列目录失败"分开，可分别重试）。 */
        rootsError: null,
        /** 根列表是否已经请求过：区分"还在读"与"确实一个根都没有"。 */
        rootsLoaded: false,
        /**
         * 是否显示名称以 "." 开头的隐藏项。仅当前面板的内存状态：
         * 默认隐藏，不写 localStorage，也不影响服务端请求。
         */
        showHidden: false,
        listing: null,
        loading: false,
        error: null,
        children: new Map(),
        expanded: new Set(),
        pending: new Set(),
        errors: new Map(),
      }

      /** 每次 refresh/重新列根目录自增；迟到响应靠它失效。 */
      let generation = 0
      const inflight = new Set()

      function abortInflight() {
        for (const controller of inflight) {
          try {
            controller.abort()
          } catch {
            // AbortController.abort() 本身不会抛；这里只为防御宿主实现。
          }
        }
        inflight.clear()
      }

      /**
       * 唯一的 HTTP 入口：GET，只读。
       *
       * 非 2xx 或 `ok !== true` 都折成带 `code` 的 Error，交给 `errorText`
       * 翻译；网络层失败没有 code，会落到"未知错误"而不是被当成空目录。
       */
      async function request(path) {
        const controller = new AbortController()
        inflight.add(controller)
        try {
          // `root` 始终显式带上（服务端缺省是 default 根）：切换根后不会因为
          // 查询参数缺失悄悄浏览回默认根。
          const params = new URLSearchParams()
          if (state.rootId !== null) params.set('root', state.rootId)
          if (path !== '') params.set('path', path)
          const query = params.toString() === '' ? '' : `?${params.toString()}`
          const response = await fetch(`${WORKSPACE_FILES_ENDPOINT}${query}`, {
            method: 'GET',
            headers: { accept: 'application/json' },
            cache: 'no-store',
            signal: controller.signal,
          })
          let payload = null
          try {
            payload = await response.json()
          } catch {
            payload = null
          }
          if (response.ok && payload !== null && payload.ok === true) return payload
          const failure =
            payload !== null && typeof payload === 'object' ? payload.error : undefined
          const message =
            typeof failure?.message === 'string' ? failure.message : `HTTP ${response.status}`
          const error = new Error(message)
          error.code =
            typeof failure?.code === 'string' ? failure.code : 'workspace-read-failed'
          error.status = response.status
          throw error
        } finally {
          inflight.delete(controller)
        }
      }

      /**
       * 读根列表（`/api/workspace/roots`）并确定当前根。
       *
       * 失败与"列目录失败"分开记录：根列表读不到时不能假装"空目录"，
       * 要给可操作原因 + 重试；而根列表读到了但某个根目录不可访问，属于
       * 该根自己的错误（列目录时再报）。
       */
      async function loadRoots({ reload = false } = {}) {
        try {
          const response = await fetch(WORKSPACE_ROOTS_ENDPOINT, {
            method: 'GET',
            headers: { accept: 'application/json' },
            cache: 'no-store',
          })
          let payload = null
          try {
            payload = await response.json()
          } catch {
            payload = null
          }
          if (!response.ok || payload === null || typeof payload !== 'object') {
            const error = new Error(`HTTP ${response.status}`)
            error.code = 'workspace-roots-unreadable'
            throw error
          }
          state.roots = rootsFromPayload(payload)
          state.rootsError = null
          state.rootsLoaded = true
        } catch (error) {
          if (isAbortError(error)) return
          state.roots = []
          state.rootsError = error
          state.rootsLoaded = true
          state.rootId = null
          state.listing = null
          state.error = null
          render()
          return
        }

        const nextRootId = pickRootId(state.roots, state.rootId)
        const changed = nextRootId !== state.rootId
        state.rootId = nextRootId
        // 根没了（被移除）或换了根：已加载的子树全部作废，不能把旧根的文件
        // 画在新根标题下。
        if (changed) {
          state.root = ''
          state.listing = null
          state.error = null
          state.children.clear()
          state.expanded.clear()
          state.pending.clear()
          state.errors.clear()
        }
        render()
        if (state.rootId === null) return
        if (changed || reload || state.listing === null) void loadRoot()
      }

      async function loadRoot() {
        const token = ++generation
        state.loading = true
        state.error = null
        state.listing = null
        state.children.clear()
        state.expanded.clear()
        state.pending.clear()
        state.errors.clear()
        render()
        try {
          const listing = await request('')
          if (token !== generation) return
          if (typeof listing.root === 'string') state.root = listing.root
          state.listing = {
            entries: decorateEntries('', listing.entries),
            truncated: listing.truncated === true,
          }
        } catch (error) {
          if (token !== generation || isAbortError(error)) return
          state.error = error
        } finally {
          if (token === generation) {
            state.loading = false
            render()
          }
        }
      }

      async function loadChildren(path) {
        const token = generation
        state.pending.add(path)
        state.errors.delete(path)
        render()
        try {
          const listing = await request(path)
          if (token !== generation) return
          if (state.root === '' && typeof listing.root === 'string') state.root = listing.root
          state.children.set(path, {
            entries: decorateEntries(path, listing.entries),
            truncated: listing.truncated === true,
          })
        } catch (error) {
          if (token !== generation || isAbortError(error)) return
          state.errors.set(path, error)
        } finally {
          if (token === generation) {
            state.pending.delete(path)
            render()
          }
        }
      }

      /** 展开/收起；首次展开才发请求。 */
      function toggleDirectory(path) {
        if (state.expanded.has(path)) {
          state.expanded.delete(path)
          render()
          return
        }
        state.expanded.add(path)
        // 已经加载过、或首次展开的请求还在飞：不重复发第二次。
        if (state.children.has(path) || state.pending.has(path)) {
          render()
          return
        }
        void loadChildren(path)
      }

      function refresh() {
        abortInflight()
        // 根列表也可能变了（设置里刚增删过）：刷新先重读根，再重列当前根。
        // `reload` 保证根没变时也会重新列目录（否则刷新按钮会变成空操作）。
        void loadRoots({ reload: true })
      }

      /** 一行普通提示（加载中 / 空 / 截断）。 */
      function noteRow(text, depth) {
        const row = el(doc, 'div', 'bio-files-row bio-files-note', text)
        row.style.paddingLeft = `${8 + depth * 14}px`
        return row
      }

      /** 错误行：可读原因 + 「重试」；只影响出错的那一级目录。 */
      function errorRow(error, depth, retry) {
        const row = el(doc, 'div', 'bio-files-row bio-files-note is-error')
        row.style.paddingLeft = `${8 + depth * 14}px`
        row.dataset['errorCode'] = typeof error?.code === 'string' ? error.code : ''
        const message = el(doc, 'span', 'bio-files-error-text', errorText(error, t))
        const retryButton = el(doc, 'button', 'bio-files-retry', t('files.retry'))
        retryButton.type = 'button'
        retryButton.addEventListener('click', (event) => {
          event.stopPropagation()
          retry()
        })
        row.append(message, retryButton)
        return row
      }

      /** 目录/文件行；只有目录可点、可聚焦，文件行没有点击目标。 */
      function entryRow(row) {
        const element = el(doc, 'div', `bio-files-row bio-files-entry is-${row.kind}`)
        element.style.paddingLeft = `${8 + row.depth * 14}px`
        element.dataset['path'] = row.path
        element.dataset['kind'] = row.kind
        element.setAttribute('role', 'treeitem')

        const arrow = el(
          doc,
          'span',
          'bio-files-arrow',
          row.kind === 'dir' ? (row.expanded ? '▾' : '▸') : '',
        )
        arrow.setAttribute('aria-hidden', 'true')

        const name = el(doc, 'span', 'bio-files-name', row.name)
        name.title = row.name

        const meta = el(doc, 'span', 'bio-files-meta')
        if (row.kind === 'file') {
          const size = formatSize(row.size)
          const time = formatTime(row.mtimeMs)
          meta.textContent = `${size} · ${time}`
          meta.title = `${t('files.size-label')}: ${size} · ${t('files.time-label')}: ${time}`
        } else if (row.kind === 'dir') {
          meta.textContent = formatTime(row.mtimeMs)
          meta.title = `${t('files.time-label')}: ${formatTime(row.mtimeMs)}`
        } else {
          const time = formatTime(row.mtimeMs)
          meta.textContent = `${t(entryKindKey(row.kind))} · ${time}`
          meta.title = `${t(entryKindKey(row.kind))} · ${t('files.time-label')}: ${time}`
        }

        element.append(arrow, name, meta)
        if (row.kind === 'dir') {
          element.tabIndex = 0
          element.setAttribute('aria-expanded', String(row.expanded))
          element.title = t(row.expanded ? 'files.collapse' : 'files.expand')
          element.addEventListener('click', () => toggleDirectory(row.path))
          element.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            toggleDirectory(row.path)
          })
        }
        return element
      }

      function renderHeader() {
        titleEl.textContent = t('files.panel.title')
        refreshButton.textContent = t('files.refresh')
        refreshButton.title = t('files.refresh')
        const hiddenLabel = t(state.showHidden ? 'files.hide-hidden' : 'files.show-hidden')
        hiddenToggleButton.title = hiddenLabel
        hiddenToggleButton.setAttribute('aria-label', hiddenLabel)
        hiddenToggleButton.setAttribute('aria-pressed', state.showHidden ? 'true' : 'false')
        hiddenToggleButton.textContent = ''
        hiddenToggleButton.append(hiddenToggleIcon(doc, state.showHidden))
        if (openDirectoryButton !== null) {
          openDirectoryButton.textContent = t('files.open-directory')
          openDirectoryButton.title = t('files.open-directory-title')
        }
        footer.textContent = t('files.readonly')
        listEl.setAttribute('aria-label', t('files.list-label'))

        const currentRoot =
          state.rootId === null
            ? undefined
            : state.roots.find((root) => root.id === state.rootId)
        if (currentRoot !== undefined) {
          rootPathEl.textContent = rootLabel(currentRoot, t)
          rootPathEl.title = currentRoot.path
        } else if (state.rootsError !== null) {
          rootPathEl.textContent = errorText(state.rootsError, t)
          rootPathEl.title = ''
        } else {
          rootPathEl.textContent = t('files.loading')
          rootPathEl.title = ''
        }
      }

      function renderList() {
        listEl.textContent = ''

        // 根列表本身读不到：给可操作错误 + 重试（重试会重新读根再列目录）。
        if (!state.rootsLoaded) {
          listEl.append(noteRow(t('files.loading'), 0))
          return
        }
        if (state.roots.length === 0) {
          if (state.rootsError !== null) {
            listEl.append(errorRow(state.rootsError, 0, () => refresh()))
            return
          }
          // 服务端明确返回"没有根"：空态要告诉用户去哪加，而不是显示"空目录"。
          listEl.append(noteRow(t('files.roots-empty'), 0))
          return
        }

        const status = rootStatus({
          error: state.error,
          listing:
            state.listing === null
              ? null
              : {
                  ...state.listing,
                  entries: visibleEntries(state.listing.entries, state.showHidden),
                },
        })
        if (status.kind === 'error') {
          // 根目录重试等同刷新：先中止任何在飞请求，再重新列根目录。
          listEl.append(errorRow(state.error, 0, () => refresh()))
          return
        }
        if (status.kind === 'loading') {
          listEl.append(noteRow(t('files.loading'), 0))
          return
        }
        if (status.kind === 'empty') {
          listEl.append(noteRow(t('files.empty'), 0))
          // 可见条目为空不等于服务端没有截断：根目录里可能全是隐藏项，
          // 隐藏后仍要让用户知道这里还有未返回的内容。
          if (state.listing.truncated === true) {
            listEl.append(noteRow(truncatedText(true, t), 0))
          }
          return
        }

        const rows = buildRows({
          entries: state.listing.entries,
          children: state.children,
          expanded: state.expanded,
          pending: state.pending,
          errors: state.errors,
          showHidden: state.showHidden,
        })
        for (const row of rows) {
          if (row.type === 'entry') {
            listEl.append(entryRow(row))
          } else if (row.type === 'loading') {
            listEl.append(noteRow(t('files.loading'), row.depth))
          } else if (row.type === 'error') {
            listEl.append(errorRow(row.error, row.depth, () => void loadChildren(row.path)))
          } else if (row.type === 'empty') {
            listEl.append(noteRow(t('files.empty-folder'), row.depth))
          } else if (row.type === 'truncated') {
            listEl.append(noteRow(truncatedText(true, t), row.depth))
          }
        }
        if (state.listing.truncated === true) {
          listEl.append(noteRow(truncatedText(true, t), 0))
        }
      }

      function render() {
        renderHeader()
        renderList()
      }

      refreshButton.addEventListener('click', refresh)
      hiddenToggleButton.addEventListener('click', () => {
        // 只切视图开关：expanded / children / pending / errors 原样保留，
        // 因此隐藏再显示不会丢展开状态或已缓存的子目录。
        state.showHidden = !state.showHidden
        render()
      })
      if (openDirectoryButton !== null && openDirectory !== null) {
        openDirectoryButton.addEventListener('click', () => {
          openDirectoryButton.disabled = true
          void (async () => {
            try {
              const picked = await openDirectory({ title: t('files.open-directory-title') })
              if (picked === null || picked === undefined) return
              const path = typeof picked.path === 'string' ? picked.path.trim() : ''
              if (path === '') return
              const name = baseNameOfPath(path)
              const response = await fetch(WORKSPACE_ROOTS_ENDPOINT, {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify({ action: 'add', name, path }),
              })
              let payload = null
              try {
                payload = await response.json()
              } catch {
                payload = null
              }
              if (!response.ok || payload === null || payload.ok !== true) {
                const message =
                  typeof payload?.error?.message === 'string'
                    ? payload.error.message
                    : `HTTP ${response.status}`
                throw new Error(message)
              }
              options.notify?.(t('files.open-directory-added', { path }), 'info')
              const roots = rootsFromPayload(payload)
              const addedRoot = roots.find(
                (root) => root.path === path || root.path === path.replace(/[\\/]+$/u, ''),
              )
              if (addedRoot !== undefined) state.rootId = addedRoot.id
              await loadRoots({ reload: true })
            } catch (error) {
              options.notify?.(
                t('files.open-directory-failed', {
                  message: error instanceof Error ? error.message : String(error),
                }),
                'error',
              )
            } finally {
              openDirectoryButton.disabled = false
            }
          })()
        })
      }
      const unsubscribeLocale = subscribeLocale(() => render())
      render()
      void loadRoots()

      return () => {
        // 先让 generation 失效，再 abort：两个动作都做完，迟到的 finally
        // 才会同时满足"token 过期"，不会把 loading/错误写回已卸载的面板。
        generation += 1
        abortInflight()
        unsubscribeLocale()
        if (typeof detachProjectSelect === 'function') {
          try {
            detachProjectSelect()
          } catch (error) {
            console.warn('[bio-plugin-files] 归还工作区选择器失败', error)
          }
        }
        disposeStyles()
        rootEl.remove()
      }
    },
  }
}
