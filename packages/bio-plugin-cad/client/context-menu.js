/**
 * 右键快捷菜单。
 *
 * 条目由纯函数 `contextMenuItems` 决定（可单测），DOM 部分只负责渲染与关闭。
 * 菜单内容跟随上下文：有命令 → 结束/取消；有选择 → 变换与删除；
 * 空闲 → 重复上一个命令、全选、缩放、导出。
 */

/**
 * @param {object} state
 * @param {boolean} state.sessionActive 是否有正在进行的命令
 * @param {boolean} state.hasSelection 是否有选中图元
 * @param {string|null} state.lastCommand 上一个命令 id
 * @param {string} [state.lastCommandLabel] 上一个命令的显示名
 * @returns {Array<{ id?: string, label?: string, command?: string, hint?: string, separator?: boolean }>}
 */
export function contextMenuItems(state) {
  const { sessionActive, hasSelection, lastCommand, lastCommandLabel } = state
  const repeat =
    lastCommand !== null && lastCommand !== undefined
      ? [
          {
            id: 'repeat',
            label: `重复「${lastCommandLabel ?? lastCommand}」`,
            command: lastCommand,
          },
        ]
      : []

  if (sessionActive) {
    return [
      { id: 'finish', label: '结束命令', hint: 'Enter' },
      { id: 'cancel', label: '取消命令', hint: 'Esc' },
      ...(repeat.length > 0 ? [{ separator: true }, ...repeat] : []),
    ]
  }

  if (hasSelection) {
    return [
      { id: 'move', label: '移动', command: 'tool:move' },
      { id: 'copy', label: '复制', command: 'tool:copy' },
      { id: 'mirror', label: '镜像', command: 'tool:mirror' },
      { id: 'rotate', label: '旋转', command: 'tool:rotate' },
      { id: 'scale', label: '缩放', command: 'tool:scale' },
      { separator: true },
      { id: 'array', label: '阵列', command: 'cmd:array' },
      { id: 'arrayPolar', label: '环形阵列', command: 'tool:arrayPolar' },
      { separator: true },
      { id: 'delete', label: '删除', command: 'cmd:delete', hint: 'Delete' },
      { id: 'explode', label: '炸开', command: 'cmd:explode' },
      ...(repeat.length > 0 ? [{ separator: true }, ...repeat] : []),
    ]
  }

  return [
    ...repeat,
    ...(repeat.length > 0 ? [{ separator: true }] : []),
    { id: 'selectAll', label: '全选', hint: 'Ctrl+A' },
    { id: 'fit', label: '缩放到全图', command: 'cmd:fit' },
    { separator: true },
    { id: 'export', label: '导出 DXF', command: 'cmd:export', hint: 'Ctrl+S' },
  ]
}

const MENU_STYLE = {
  position: 'fixed',
  zIndex: '60',
  minWidth: '190px',
  background: '#1b222c',
  border: '1px solid #333d4a',
  borderRadius: 'var(--bio-radius-md)',
  boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)',
  padding: '4px',
  font: '13px system-ui, sans-serif',
  color: '#d8e2ec',
  display: 'none',
}

const BUTTON_STYLE = {
  display: 'block',
  width: '100%',
  padding: '6px 10px',
  background: 'transparent',
  border: '0',
  borderRadius: 'var(--bio-radius-md)',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
}

const SEPARATOR_STYLE = {
  height: '1px',
  margin: '4px 2px',
  background: '#2a3340',
}

/**
 * 创建一个右键菜单（每个视口实例一个）。
 *
 * @param {object} [options]
 * @param {Document} [options.document] 注入用（测试）
 */
export function createContextMenu({ document: doc = globalThis.document } = {}) {
  const element = doc.createElement('div')
  Object.assign(element.style, MENU_STYLE)
  doc.body.append(element)

  let select = null

  const close = () => {
    if (element.style.display === 'none') return
    element.style.display = 'none'
    element.textContent = ''
    select = null
  }

  const open = (clientX, clientY, items, onSelect) => {
    element.textContent = ''
    select = onSelect ?? null
    for (const item of items) {
      if (item.separator) {
        const line = doc.createElement('div')
        Object.assign(line.style, SEPARATOR_STYLE)
        element.append(line)
        continue
      }
      const button = doc.createElement('button')
      button.type = 'button'
      button.textContent = item.hint === undefined ? item.label : `${item.label}  (${item.hint})`
      Object.assign(button.style, BUTTON_STYLE)
      button.addEventListener('click', () => {
        const callback = select
        close()
        callback?.(item)
      })
      element.append(button)
    }
    element.style.display = 'block'
    // 靠近屏幕边缘时往里收，避免菜单被裁掉
    const width = 200
    const height = items.length * 30 + 12
    const maxX = (globalThis.innerWidth ?? 1280) - width - 8
    const maxY = (globalThis.innerHeight ?? 800) - height - 8
    element.style.left = `${Math.max(8, Math.min(clientX, maxX))}px`
    element.style.top = `${Math.max(8, Math.min(clientY, maxY))}px`
  }

  // 点菜单外面关闭；按 Esc 关闭
  const onPointerDown = (event) => {
    if (element.style.display === 'none') return
    if (event.target === element || element.contains?.(event.target)) return
    close()
  }
  const onKeyDown = (event) => {
    if (event.key === 'Escape') close()
  }
  doc.addEventListener('pointerdown', onPointerDown, true)
  doc.addEventListener('keydown', onKeyDown)

  return {
    element,
    open,
    close,
    dispose() {
      doc.removeEventListener('pointerdown', onPointerDown, true)
      doc.removeEventListener('keydown', onKeyDown)
      element.remove()
    },
  }
}
