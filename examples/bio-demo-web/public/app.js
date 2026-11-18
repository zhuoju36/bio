/**
 * 应用装配。
 *
 * 这里是**应用**，不是平台：它决定加载哪些插件面板、注册到哪个槽位。
 * 外壳（`@zhuoju36/bio-ui`）只提供槽位与机制。
 */
import { createShell } from '/vendor/bio-ui/index.js'

import { store } from './store.js'
import { draftLayersPanel } from './panels/draft-layers.js'
import { draftViewportPanel } from './panels/draft-viewport.js'
import { membersPanel } from './panels/members.js'
import { resultsPanel } from './panels/results.js'
import { createPluginSettingsSections, displaySettings, modelSettings } from './panels/settings.js'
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
shell.registerPanel(draftViewportPanel)
shell.registerPanel(draftLayersPanel)

// ── 设置分区 ──────────────────────────────────────────────────
shell.registerSettingsSection(displaySettings)
shell.registerSettingsSection(modelSettings)

// 插件配置：分区由后端给的 schema 自动生成，前端不写界面代码
const pluginSettings = createPluginSettingsSections()
pluginSettings
  .load()
  .then((sections) => {
    for (const section of sections) shell.registerSettingsSection(section)
  })
  .catch((error) => {
    shell.notify(`读取插件设置失败：${error.message}`, 'error')
  })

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
      // 便于分享/截图：?tab=<面板id> 打开指定面板（member 为短别名），?settings=1 打开设置
      const tab = params.get('tab')
      const aliases = { members: 'struct-members', draft: 'draft-viewport', layers: 'draft-layers' }
      const panelId = tab ? (aliases[tab] ?? tab) : null
      if (panelId) {
        try {
          shell.openPanel(panelId)
        } catch (error) {
          shell.notify(`未知面板：${panelId}`, 'error')
        }
      }
      // ?settings=1 打开设置；?settings=<分区id> 直接定位到某块
      const settingsParam = params.get('settings')
      if (settingsParam !== null) {
        shell.openSettings(settingsParam === '1' ? undefined : settingsParam)
      }


      // 便于截图/演示：?demo=edit 模拟"选中一个图元 + 画一条线"。
      // 必须等图纸真正装载完成——过早调用会被 editor.load() 覆盖。
      if (params.get('demo') === 'edit') {
        window.addEventListener(
          'bio:draft-loaded',
          () => {
            const api = window.__draftViewportApi
            if (!api) return
            api.selectByIndex(21) // 一根梁
            api.addLine(-1500, -1200, 12500, -1200)
          },
          { once: true },
        )
      }
    })
  })
  .catch((error) => {
    shell.notify(`启动失败：${error.message}`, 'error')
    shell.setStatus(`启动失败：${error.message}`)
  })

// 便于在控制台排查
globalThis.bioDemo = { shell, store }
