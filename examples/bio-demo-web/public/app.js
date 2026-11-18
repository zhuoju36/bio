/**
 * 应用装配。
 *
 * 这里是**应用**，不是平台。它做三件事：
 *
 *  1. 问服务端「这个 profile 装了哪些能力」；
 *  2. 按能力决定挂哪些面板——**不是硬编码注册**；
 *  3. 把设置分区交给外壳（分区来自已装配插件的 Config schema）。
 *
 * 换 `BIO_PROFILE` 就换一套能力与界面（ADR-0012）。
 */
import { createShell } from '/vendor/bio-ui/index.js'

import { store } from './store.js'
import { draftLayersPanel } from './panels/draft-layers.js'
import { draftViewportPanel } from './panels/draft-viewport.js'
import { membersPanel } from './panels/members.js'
import { resultsPanel } from './panels/results.js'
import { createPluginSettingsSections, displaySettings, modelSettings } from './panels/settings.js'
import { viewportPanel } from './panels/viewport.js'

const params = new URLSearchParams(location.search)

const shell = createShell({
  root: document.getElementById('root'),
  title: 'bio',
  subtitle: 'Building-in-One',
  onWorkspaceChange: (workspace) => {
    store.openWorkspace(workspace.id).catch((error) => {
      shell.notify(`打开工作区失败：${error.message}`, 'error')
    })
  },
})

// ── 设置分区（与 profile 无关的部分）──────────────────────────
shell.registerSettingsSection(displaySettings)
shell.registerSettingsSection(modelSettings)

// ── 插件设置（来自已装配插件的 Config schema）──────────────────
createPluginSettingsSections()
  .load()
  .then((sections) => {
    for (const section of sections) shell.registerSettingsSection(section)
  })
  .catch((error) => shell.notify(`读取插件设置失败：${error.message}`, 'error'))

// ── 状态栏跟随数据 ────────────────────────────────────────────
store.subscribe((state) => shell.setStatus(state.status || '就绪'))

/** 读取 profile 并按能力装配面板。 */
async function assembleFromProfile() {
  const response = await fetch('/api/profile')
  if (!response.ok) throw new Error(`读取 profile 失败（HTTP ${response.status}）`)
  const profile = await response.json()

  const title = `${profile.profile.name}`
  document.title = `bio · ${title}`
  const shellTitle = document.querySelector('.bio-rail-subtitle')
  if (shellTitle) {
    shellTitle.textContent = `Building-in-One · ${title}`
  }

  if (profile.capabilities.struct) {
    shell.registerPanel(viewportPanel)
    shell.registerPanel(resultsPanel)
    shell.registerPanel(membersPanel)
  }
  if (profile.capabilities.cad) {
    shell.registerPanel(draftViewportPanel)
    shell.registerPanel(draftLayersPanel)
  }

  const on = Object.entries(profile.capabilities)
    .filter(([, enabled]) => enabled)
    .map(([key]) => key)
  shell.setStatus(
    `profile ${profile.profile.id} · 插件 ${profile.plugins.length} · 能力 ${on.join(' + ') || '无'}`,
  )

  for (const item of profile.failed ?? []) {
    shell.notify(`插件装配失败 ${item.id}：${item.reason}`, 'error')
  }
  for (const item of profile.degraded ?? []) {
    shell.notify(`插件降级 ${item.id}：缺 ${item.missing.join(', ')}`)
  }

  return profile
}

/** 结构能力才需要工作区（门式刚架/悬臂梁是结构算例）。 */
async function loadStructWorkspace() {
  const workspaces = await store.loadWorkspaces()
  if (workspaces.length === 0) {
    shell.notify('没有可用的工作区', 'error')
    return
  }
  shell.setWorkspaces(workspaces)
  const requested = params.get('workspace')
  const target = workspaces.find((item) => item.id === requested) ?? workspaces[0]
  shell.selectWorkspace(target.id)
  await store.openWorkspace(target.id)
}

/** 同步 URL 里的演示参数。 */
function applyUrlParams() {
  const requestedScale = params.get('scale')
  if (requestedScale) store.setScale(requestedScale)

  const TAB_ALIASES = {
    members: 'struct-members',
    draft: 'draft-viewport',
    layers: 'draft-layers',
    results: 'struct-results',
    viewport: 'struct-viewport',
  }
  const tab = params.get('tab')
  if (tab !== null) {
    const panelId = TAB_ALIASES[tab] ?? tab
    try {
      shell.openPanel(panelId)
    } catch (error) {
      shell.notify(`未知面板：${panelId}`, 'error')
    }
  }

  const settingsParam = params.get('settings')
  if (settingsParam !== null) {
    shell.openSettings(settingsParam === '1' ? undefined : settingsParam)
  }

  // ?hide=轴网,梁 预先关闭若干图层
  const hide = params.get('hide')
  if (hide !== null) {
    window.addEventListener(
      'bio:draft-loaded',
      () => {
        const hidden = new Set(hide.split(',').map((s) => s.trim()).filter(Boolean))
        window.__draftViewportApi?.setHiddenLayers(hidden)
      },
      { once: true },
    )
  }

  // ?demo=edit：图纸装载完成后选中一根梁并画一条线
  if (params.get('demo') === 'edit') {
    window.addEventListener(
      'bio:draft-loaded',
      () => {
        const api = window.__draftViewportApi
        if (!api) return
        api.selectByIndex(21)
        api.addLine(-1500, -1200, 12500, -1200)
      },
      { once: true },
    )
  }

  // ?demo=extract：图纸装载完成后自动提取构件
  if (params.get('demo') === 'extract') {
    window.addEventListener(
      'bio:draft-loaded',
      () => window.dispatchEvent(new CustomEvent('bio:auto-extract')),
      { once: true },
    )
  }
}

// ── 启动 ──────────────────────────────────────────────────────
assembleFromProfile()
  .then((profile) => {
    applyUrlParams()
    if (profile.capabilities.struct) return loadStructWorkspace()
    return undefined
  })
  .catch((error) => {
    shell.notify(`启动失败：${error.message}`, 'error')
    shell.setStatus(`启动失败：${error.message}`)
  })

// 便于在控制台排查
globalThis.bioDemo = { shell, store }
