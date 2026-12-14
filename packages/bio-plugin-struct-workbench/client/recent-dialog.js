/**
 * 「文件 → 最近打开」对话框（M3）。
 *
 * 数据来自宿主 `api.fileIO.recent`（localStorage 列表 + 服务端
 * `/api/file-io/check-paths` 失效校验）。这里只负责 UI 与四个动作：
 * 打开、移除单条、清除失效、清空全部。**没有**"自动检测一遍后偷偷删掉"：
 * 失效条目在用户点「清除失效」之前始终可见、可移除。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'

export const RECENT_DIALOG_ID = 'struct-workbench.file-recent'

const RECENT_STYLES = `
.bio-recent-root {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 420px;
  max-height: 340px;
  overflow: auto;
}
.bio-recent-note {
  margin: 0;
  color: var(--bio-muted);
  font-size: 12px;
}
.bio-recent-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.bio-recent-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid var(--bio-border);
  border-radius: var(--bio-radius-md);
}
.bio-recent-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.bio-recent-open {
  flex: 1 1 auto;
  min-width: 0;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  background: transparent;
  border: none;
  color: inherit;
  cursor: pointer;
}
.bio-recent-open:disabled {
  cursor: default;
}
.bio-recent-path {
  font-size: 11px;
  color: var(--bio-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 240px;
}
.bio-recent-badge {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  color: var(--bio-error-text);
  border: 1px solid var(--bio-error);
}
`

/**
 * @param {{
 *   api: any,
 *   recent: {
 *     list: () => any[],
 *     check?: (paths: string[]) => Promise<{results: any[]}>,
 *     remove: (path: string) => any,
 *     clear: () => any,
 *   },
 *   openEntry: (entry: any) => Promise<unknown> | unknown,
 * }} options
 */
export function openRecentDialog({ api, recent, openEntry }) {
  if (!canOpenDialog(api)) {
    throw new Error(t('workbench.recent.no-dialog'))
  }
  if (typeof api.injectStylesOnce === 'function') {
    api.injectStylesOnce('bio-plugin-struct-workbench.recent', RECENT_STYLES)
  }
  let closed = false
  const handle = openWorkbenchDialog(api, {
    id: RECENT_DIALOG_ID,
    title: t('workbench.recent.title'),
    size: 'compact',
    modal: true,
    initialFocus: 'first-field',
    onClose: () => {
      closed = true
    },
  })
  const doc = handle.body?.ownerDocument ?? globalThis.document
  let entries = []
  let invalid = new Set()
  let checkNote = ''
  let generation = 0

  const root = doc.createElement('div')
  root.className = 'bio-recent-root'
  root.dataset.role = 'file-recent-root'
  const note = doc.createElement('p')
  note.className = 'bio-recent-note'
  note.dataset.role = 'file-recent-note'
  const list = doc.createElement('div')
  list.className = 'bio-recent-list'
  list.dataset.role = 'file-recent-list'
  root.append(note, list)
  handle.body.append(root)

  const button = (label, action) => {
    const element = doc.createElement('button')
    element.type = 'button'
    element.textContent = label
    element.dataset.action = action
    return element
  }
  const clearInvalidButton = button(t('workbench.recent.clear-invalid'), 'clear-invalid')
  const clearAllButton = button(t('workbench.recent.clear-all'), 'clear-all')
  const closeButton = button(t('workbench.recent.close'), 'close')
  closeButton.classList.add('is-primary')
  handle.footer.append(clearInvalidButton, clearAllButton, closeButton)

  const rowOf = (entry) => {
    const row = doc.createElement('div')
    row.className = 'bio-recent-row'
    row.dataset.role = 'file-recent-row'
    row.dataset.path = entry.path
    const invalidEntry = invalid.has(entry.path)
    const labelWrap = doc.createElement('div')
    labelWrap.className = 'bio-recent-main'
    const openButton = button(entry.name || entry.path, 'open')
    openButton.className = 'bio-recent-open'
    openButton.dataset.path = entry.path
    openButton.title = entry.path
    openButton.disabled = invalidEntry
    const pathText = doc.createElement('div')
    pathText.className = 'bio-recent-path'
    pathText.textContent = entry.path
    labelWrap.append(openButton, pathText)
    row.append(labelWrap)
    if (invalidEntry) {
      const badge = doc.createElement('span')
      badge.className = 'bio-recent-badge'
      badge.dataset.role = 'file-recent-invalid'
      badge.textContent = t('workbench.recent.invalid')
      row.append(badge)
    }
    const remove = button(t('workbench.recent.remove'), 'remove')
    remove.dataset.path = entry.path
    row.append(remove)
    openButton.addEventListener('click', () => {
      if (invalidEntry) return
      handle.close()
      void Promise.resolve(openEntry(entry)).catch((error) => {
        api?.notify?.(
          t('workbench.recent.open-failed', {
            message: error instanceof Error ? error.message : String(error),
          }),
          'error',
        )
      })
    })
    remove.addEventListener('click', () => {
      recent.remove(entry.path)
      invalid.delete(entry.path)
      entries = entries.filter((item) => item.path !== entry.path)
      render()
    })
    return row
  }

  function render() {
    if (closed) return
    list.textContent = ''
    if (checkNote !== '') {
      note.textContent = checkNote
    } else if (entries.length === 0) {
      note.textContent = t('workbench.recent.empty')
    } else {
      note.textContent = t('workbench.recent.hint', { count: entries.length })
    }
    for (const entry of entries) list.append(rowOf(entry))
    clearInvalidButton.disabled = invalid.size === 0
    clearInvalidButton.textContent = t('workbench.recent.clear-invalid-count', {
      count: invalid.size,
    })
    clearAllButton.disabled = entries.length === 0
  }

  async function refresh({ check }) {
    const token = ++generation
    entries = Array.isArray(recent.list()) ? recent.list() : []
    invalid = new Set()
    checkNote = ''
    if (check && entries.length > 0 && typeof recent.check === 'function') {
      try {
        const payload = await recent.check(entries.map((entry) => entry.path))
        if (closed || token !== generation) return
        const results = Array.isArray(payload?.results) ? payload.results : []
        const valid = new Set(
          results
            .filter((result) => result?.valid === true && typeof result.path === 'string')
            .map((result) => result.path),
        )
        invalid = new Set(
          entries
            .map((entry) => entry.path)
            .filter((path) => typeof path === 'string' && !valid.has(path)),
        )
      } catch (error) {
        if (closed || token !== generation) return
        // 校验失败时**不**把所有路径标成失效：只提示校验未完成。
        checkNote = t('workbench.recent.check-failed', {
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }
    render()
  }

  clearInvalidButton.addEventListener('click', () => {
    for (const path of [...invalid]) recent.remove(path)
    invalid = new Set()
    void refresh({ check: false })
  })
  clearAllButton.addEventListener('click', () => {
    recent.clear()
    invalid = new Set()
    void refresh({ check: false })
  })
  closeButton.addEventListener('click', () => handle.close())
  handle.setOnSubmit?.(() => {
    handle.close()
  })

  void refresh({ check: true })
  return handle
}
