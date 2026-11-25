/**
 * 右栏「工作区」面板：**只读**展示当前工作区目录下的文件与文件夹。
 *
 * 数据只来自 `GET /api/workspace/files`（见 `examples/bio-demo-web/server.ts`
 * 与 `src/workspace-files.ts`）。面板能做的事只有两件：刷新、展开/收起目录。
 * 没有新建/重命名/删除/上传/下载，没有右键菜单，行上也没有拖拽——这不是
 * "暂时没做"，是本插件的边界。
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
  rootStatus,
  truncatedText,
} from './logic.js'

/** 面板 id（`<plugin-id>.<name>`）。 */
export const WORKSPACE_FILES_PANEL_ID = 'bio-plugin-files.workspace'

/** 只读列目录端点。 */
export const WORKSPACE_FILES_ENDPOINT = '/api/workspace/files'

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
.bio-files-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.bio-files-title {
  font-weight: 600;
  letter-spacing: 0.2px;
}
.bio-files-spacer {
  flex: 1 1 auto;
}
.bio-files-refresh,
.bio-files-retry {
  flex: none;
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
.bio-files-refresh:hover,
.bio-files-retry:hover {
  background: #1e4a62;
}
.bio-files-refresh:focus-visible,
.bio-files-retry:focus-visible {
  outline: none;
  box-shadow: 0 0 0 1px var(--bio-accent, #4cc2ff);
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
  background: #16202b;
}
.bio-files-entry.is-dir:focus-visible {
  outline: none;
  background: #1a2834;
  box-shadow: inset 0 0 0 1px #2f6b8a;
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
  color: #ffb4b4;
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

/** 中止异常不是错误：刷新/卸载会主动 abort，不能把它画成失败态。 */
function isAbortError(error) {
  return error !== null && typeof error === 'object' && error.name === 'AbortError'
}

/**
 * 造一个文件管理器面板。
 *
 * `title` 是 getter：外壳切语言后会重新读面板标题。
 */
export function createWorkspaceFilesPanel() {
  return {
    id: WORKSPACE_FILES_PANEL_ID,
    get title() {
      return t('files.panel.title')
    },
    slot: 'right',
    group: 'files',
    order: 40,
    icon: 'F',
    mount(container) {
      const doc = container.ownerDocument ?? globalThis.document

      const style = doc.createElement('style')
      style.textContent = STYLES

      const rootEl = el(doc, 'div', 'bio-files')
      const head = el(doc, 'div', 'bio-files-head')
      const titleRow = el(doc, 'div', 'bio-files-title-row')
      const titleEl = el(doc, 'span', 'bio-files-title')
      const spacer = el(doc, 'span', 'bio-files-spacer')
      const refreshButton = el(doc, 'button', 'bio-files-refresh')
      refreshButton.type = 'button'
      const rootPathEl = el(doc, 'div', 'bio-files-root')
      const listEl = el(doc, 'div', 'bio-files-list')
      listEl.setAttribute('role', 'tree')
      const footer = el(doc, 'div', 'bio-files-footer')

      titleRow.append(titleEl, spacer, refreshButton)
      head.append(titleRow, rootPathEl)
      rootEl.append(head, listEl, footer)
      container.append(style, rootEl)

      /**
       * 面板状态。
       *
       * `children` 只存**已加载**的子目录；展开集合里有、children 里没有的，
       * 要么在 pending，要么在 errors——三种状态都不会画成"空文件夹"。
       */
      const state = {
        root: '',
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
          const query = path === '' ? '' : `?path=${encodeURIComponent(path)}`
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
        void loadRoot()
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
        footer.textContent = t('files.readonly')
        listEl.setAttribute('aria-label', t('files.list-label'))
        const knownRoot = typeof state.root === 'string' && state.root !== ''
        rootPathEl.textContent = knownRoot ? ellipsizePath(state.root, 56) : t('files.loading')
        rootPathEl.title = knownRoot ? state.root : ''
      }

      function renderList() {
        listEl.textContent = ''
        const status = rootStatus({ listing: state.listing, error: state.error })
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
          return
        }

        const rows = buildRows({
          entries: state.listing.entries,
          children: state.children,
          expanded: state.expanded,
          pending: state.pending,
          errors: state.errors,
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
      const unsubscribeLocale = subscribeLocale(() => render())
      render()
      void loadRoot()

      return () => {
        // 先让 generation 失效，再 abort：两个动作都做完，迟到的 finally
        // 才会同时满足"token 过期"，不会把 loading/错误写回已卸载的面板。
        generation += 1
        abortInflight()
        unsubscribeLocale()
        style.remove()
        rootEl.remove()
      }
    },
  }
}
