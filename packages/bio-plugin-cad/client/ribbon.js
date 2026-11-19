/**
 * AutoCAD 风格的 ribbon。
 *
 * 结构（与 AutoCAD 一致的视觉组织）：
 *
 * ```
 * ┌──────────────────────────────────────────────────────────┐
 * │ 开始   绘图   修改                                        │  ← 标签页
 * ├──────────────────────────────────────────────────────────┤
 * │ ┌─────────┐ ┌──────────┐ ┌────────┐                      │
 * │ │[点][线] │ │[端点][中点]│ │[删除]  │                      │  ← 分组内容
 * │ │[圆][弧] │ │          │ │[炸开]  │                      │
 * │ │ 绘制    │ │ 捕捉      │ │ 编辑   │                      │  ← 分组标题（在底部）
 * │ └─────────┘ └──────────┘ └────────┘                      │
 * └──────────────────────────────────────────────────────────┘
 * ```
 *
 * 分组标题**在底部居中**是 AutoCAD 的显著特征，也是这里刻意保留的视觉记号。
 */

/** 一个 ribbon 按钮。 */
export class RibbonButton {
  /**
   * @param {object} spec
   * @param {string} spec.id 命令 id
   * @param {string} spec.label 显示文字
   * @param {string} [spec.hint] 悬停提示
   * @param {boolean} [spec.toggle] 是否是可切换状态（如捕捉开关）
   */
  constructor(spec) {
    this.spec = spec
    this.element = document.createElement('button')
    this.element.type = 'button'
    this.element.className = 'bio-ribbon-button'
    this.element.dataset['command'] = spec.id
    this.element.textContent = spec.label
    if (spec.hint) this.element.title = spec.hint
  }

  setActive(active) {
    this.element.classList.toggle('is-active', active)
  }

  setEnabled(enabled) {
    this.element.disabled = !enabled
  }
}

/**
 * 创建一个 ribbon。
 *
 * @param {object} options
 * @param {readonly {id:string,label:string,groups:readonly {id:string,label:string,buttons:readonly object[]}[]}[]} options.tabs
 * @param {(command: string) => void} options.onCommand
 * @returns 句柄：`setActiveTab` / `setToggle` / `setEnabled` / `dispose`
 */
export function createRibbon(options) {
  const root = document.createElement('div')
  root.className = 'bio-ribbon'

  const tabBar = document.createElement('div')
  tabBar.className = 'bio-ribbon-tabs'
  const body = document.createElement('div')
  body.className = 'bio-ribbon-body'
  root.append(tabBar, body)

  /** 命令 id → 按钮实例（跨标签页共用状态）。 */
  const buttons = new Map()
  const tabButtons = new Map()
  let activeTab = options.tabs[0]?.id ?? ''

  const renderBody = () => {
    body.textContent = ''
    const tab = options.tabs.find((candidate) => candidate.id === activeTab)
    if (tab === undefined) return
    for (const group of tab.groups) {
      const groupEl = document.createElement('div')
      groupEl.className = 'bio-ribbon-group'
      const row = document.createElement('div')
      row.className = 'bio-ribbon-group-row'
      for (const spec of group.buttons) {
        const button = new RibbonButton(spec)
        button.element.addEventListener('click', () => options.onCommand(spec.id))
        buttons.set(spec.id, button)
        row.append(button.element)
      }
      const label = document.createElement('div')
      label.className = 'bio-ribbon-group-label'
      label.textContent = group.label
      groupEl.append(row, label)
      body.append(groupEl)
    }
    for (const [id, button] of tabButtons) {
      button.classList.toggle('is-active', id === activeTab)
    }
  }

  for (const tab of options.tabs) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'bio-ribbon-tab'
    button.textContent = tab.label
    button.dataset['tab'] = tab.id
    button.addEventListener('click', () => {
      activeTab = tab.id
      renderBody()
    })
    tabButtons.set(tab.id, button)
    tabBar.append(button)
  }

  renderBody()

  return {
    element: root,
    /** 切换标签页。 */
    setActiveTab(id) {
      if (!options.tabs.some((tab) => tab.id === id)) return
      activeTab = id
      renderBody()
    },
    /** 设置一个可切换按钮的激活状态。 */
    setToggle(command, active) {
      buttons.get(command)?.setActive(active)
    },
    /** 设置按钮可用性（例如「炸开」要求选中多段线）。 */
    setEnabled(command, enabled) {
      buttons.get(command)?.setEnabled(enabled)
    },
    /** 当前标签页的按钮（测试用）。 */
    commandIds() {
      return [...buttons.keys()]
    },
    dispose() {
      root.remove()
    },
  }
}

/**
 * ribbon 的样式。
 *
 * 以字符串内联注入，与外壳的做法一致——插件不该强迫宿主引入 CSS 管线。
 */
export const RIBBON_STYLES = `
.bio-ribbon {
  --bio-ribbon-bg: #171e26;
  --bio-ribbon-line: #26313d;
  background: var(--bio-ribbon-bg);
  border-bottom: 1px solid var(--bio-ribbon-line);
  font: 12px -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  color: #d8e2ec;
  flex: none;
}

.bio-ribbon-tabs {
  display: flex;
  gap: 2px;
  padding: 0 8px;
  border-bottom: 1px solid var(--bio-ribbon-line);
  background: #131a22;
}

.bio-ribbon-tab {
  padding: 6px 14px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: #7d8b9a;
  font: inherit;
  cursor: pointer;
}

.bio-ribbon-tab:hover {
  color: #d8e2ec;
}

.bio-ribbon-tab.is-active {
  color: #4cc2ff;
  border-bottom-color: #4cc2ff;
}

.bio-ribbon-body {
  display: flex;
  gap: 10px;
  padding: 8px 10px;
  overflow-x: auto;
}

.bio-ribbon-group {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 6px;
  padding: 0 10px;
  border-right: 1px solid var(--bio-ribbon-line);
  min-width: 0;
}

.bio-ribbon-group:last-child {
  border-right: none;
}

.bio-ribbon-group-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-content: flex-start;
}

/* 分组标题在底部居中 —— AutoCAD 的显著特征 */
.bio-ribbon-group-label {
  text-align: center;
  font-size: 10px;
  color: #5f6b78;
  letter-spacing: 0.05em;
}

.bio-ribbon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 52px;
  padding: 8px 10px;
  border: 1px solid var(--bio-ribbon-line);
  border-radius: 4px;
  background: #0d1218;
  color: #c8d4e0;
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
}

.bio-ribbon-button:hover:not(:disabled) {
  border-color: #1d4a63;
  background: #14283a;
}

.bio-ribbon-button.is-active {
  background: #1d4a63;
  border-color: #4cc2ff;
  color: #ffffff;
}

.bio-ribbon-button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
`
