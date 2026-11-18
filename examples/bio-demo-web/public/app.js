/**
 * 应用装配。
 *
 * 这里是**应用**，不是平台：它决定加载哪些插件面板、注册到哪个槽位。
 * 外壳（`@zhuoju36/bio-ui`）只提供槽位与机制。
 */
import { createShell } from '/vendor/bio-ui/index.js'

import { store } from './store.js'
import { membersPanel } from './panels/members.js'
import { resultsPanel } from './panels/results.js'
import { displaySettings, modelSettings } from './panels/settings.js'
import { viewportPanel } from './panels/viewport.js'

const shell = createShell({
  root: document.getElementById('root'),
  title: 'bio',
  subtitle: 'Building-in-One · 结构算例',
  onWorkspaceChange: (workspace) => {
    store.openWorkspace(workspace.id).catch((error) => {
      shell.notify(`打开工作区失败：${error.message}`, 'error')
    })
  },
})

// ── 插件面板 ──────────────────────────────────────────────────
shell.registerPanel(viewportPanel)
shell.registerPanel(resultsPanel)
shell.registerPanel(membersPanel)

// ── 设置分区 ──────────────────────────────────────────────────
shell.registerSettingsSection(displaySettings)
shell.registerSettingsSection(modelSettings)

// ── 状态栏随数据更新 ──────────────────────────────────────────
store.subscribe((state) => shell.setStatus(state.status || '就绪'))

// ── 启动 ──────────────────────────────────────────────────────
const params = new URLSearchParams(location.search)
const requestedWorkspace = params.get('workspace')
const requestedScale = params.get('scale')
if (requestedScale) store.setScale(requestedScale)

store
  .loadWorkspaces()
  .then((workspaces) => {
    if (workspaces.length === 0) {
      shell.notify('没有可用的工作区', 'error')
      return
    }
    shell.setWorkspaces(workspaces)
    const target = workspaces.find((w) => w.id === requestedWorkspace) ?? workspaces[0]
    shell.selectWorkspace(target.id)
    return store.openWorkspace(target.id).then(() => {
      // 便于分享/截图：?tab=members 打开指定面板，?settings=1 打开设置抽屉
      const tab = params.get('tab')
      if (tab === 'members') shell.openPanel('struct-members')
      if (params.get('settings') === '1') shell.openSettings()
    })
  })
  .catch((error) => {
    shell.notify(`启动失败：${error.message}`, 'error')
    shell.setStatus(`启动失败：${error.message}`)
  })

// 便于在控制台排查
globalThis.bioDemo = { shell, store }
