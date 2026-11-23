/**
 * 应用宿主 —— 只有装配，没有内容。
 *
 * 前端不再 import 任何面板：面板由**插件的客户端模块**自己注册。
 * 应用只做四件事：
 *
 *  1. 创建外壳；
 *  2. 问服务端「这个 profile 装了哪些插件、它们的客户端模块在哪」；
 *  3. 动态 import 并调用每个模块的 `apply(api)`；
 *  4. 注册应用级设置（其余设置由插件自己注册）。
 *
 * 这是 ADR-0015 的落地：**换 profile 换掉的不只是接口，还有界面**。
 */
import { createShell, loadClientPlugins } from '/vendor/bio-ui/index.js'

import { modelSettings, createPluginSettingsSections } from './settings-sections.js'
import { createHttpStructWorkbenchSource } from './struct-workbench-bridge.js'

const params = new URLSearchParams(location.search)

const shell = createShell({
  root: document.getElementById('root'),
  title: 'bio',
  subtitle: 'Building-in-One',
})

/**
 * 提供给客户端插件的 facade：插件只依赖这些，不依赖应用内部模块。
 *
 * 外壳契约见 `packages/bio-ui/src/types.ts`：
 * 面板用 `<plugin-id>.<name>` 作为 id 挂进 left/main/right/bottom/ai 槽位；
 * 宿主面板声明 `regions`，别的插件用 `registerRegionContribution` 往里挂。
 */
const api = {
  shell,
  registerPanel: (panel) => shell.registerPanel(panel),
  registerRegionContribution: (contribution) => shell.registerRegionContribution(contribution),
  registerSettingsSection: (section) => shell.registerSettingsSection(section),
  setWorkspaces: (workspaces) => shell.setWorkspaces(workspaces),
  onWorkspaceChange: (handler) => shell.onWorkspaceChange(handler),
  // 槽位开关：底栏/左栏/右栏也可由插件按 profile 收放（ai 条常驻，可显式关掉）
  setSlotVisible: (slotId, visible) => shell.setSlotVisible(slotId, visible),
  notify: (message, kind) => shell.notify(message, kind),
  setStatus: (text) => shell.setStatus(text),
  params,
}

// 应用级设置（平台约定与插件配置两类的后者由 /api/settings 驱动）
shell.registerSettingsSection(modelSettings)
createPluginSettingsSections()
  .load()
  .then((sections) => {
    for (const section of sections) shell.registerSettingsSection(section)
  })
  .catch((error) => shell.notify(`读取插件设置失败：${error.message}`, 'error'))

/** 读取 profile 并加载客户端插件。 */
async function assemble() {
  const response = await fetch('/api/profile')
  if (!response.ok) throw new Error(`读取 profile 失败（HTTP ${response.status}）`)
  const profile = await response.json()

  const subtitle = document.querySelector('.bio-rail-subtitle')
  if (subtitle) subtitle.textContent = `Building-in-One · ${profile.profile.name}`
  document.title = `bio · ${profile.profile.name}`

  // 结构工作台的数据源：**应用宿主负责桥接**（ADR-0017 §十：编排服务不含 UI）。
  //
  // 客户端插件按 structWorkbench → structAnalysis → globalThis 找源；这里明确用
  // 第一条（专为浏览器扩展预留的槽位），不挂全局变量，也不复用服务面方法名。
  // 首屏快照读完再装载面板：否则面板会先画一帧"尚未载入"再闪一下。
  if (profile.capabilities?.structAnalysis === true) {
    const structWorkbench = createHttpStructWorkbenchSource()
    // facade 的契约是「插件只依赖这些」；structWorkbench 是宿主对它的显式扩展。
    api.structWorkbench = structWorkbench
    try {
      await structWorkbench.ready()
    } catch (error) {
      // 数据源仍挂在那里：面板会显示读取失败的原因，而不是假装没有数据。
      shell.notify(`结构工作台首屏快照读取失败：${error.message}`, 'error')
    }
  }

  const result = await loadClientPlugins(api, profile.clientModules ?? [])

  const on = Object.entries(profile.capabilities)
    .filter(([, enabled]) => enabled)
    .map(([key]) => key)
  shell.setStatus(
    `profile ${profile.profile.id} · 客户端插件 ${result.loaded.length} · 能力 ${on.join(' + ') || '无'}`,
  )

  // 加载失败要如实报告：一个插件炸了不该让整个应用白屏，
  // 但也不能悄悄少一块界面。
  for (const failure of result.failed) {
    shell.notify(`客户端插件 ${failure.id} 加载失败：${failure.reason}`, 'error')
    console.error('[bio] 客户端插件加载失败', failure)
  }
  // 失败信息也要持久留在界面上：toast 会消失，而"少了半块界面"不该消失
  if (result.failed.length > 0) {
    const banner = document.createElement('div')
    banner.style.cssText =
      'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:50;' +
      'padding:8px 14px;border-radius:4px;background:#3a1d1d;border:1px solid #ff6b6b;' +
      'color:#ffd7d7;font:12px system-ui,sans-serif;max-width:70vw'
    banner.textContent =
      `${result.failed.length} 个客户端插件加载失败：` +
      result.failed.map((item) => `${item.id}（${item.reason}）`).join('；')
    document.body.append(banner)
  }
  for (const item of profile.failed ?? []) {
    shell.notify(`插件装配失败 ${item.id}：${item.reason}`, 'error')
  }
  for (const item of profile.degraded ?? []) {
    shell.notify(`插件降级 ${item.id}：缺 ${item.missing.join(', ')}`)
  }

  return { profile, result }
}

/** 同步 URL 里的演示参数（面板切换、设置定位）。 */
function applyUrlParams() {
  const TAB_ALIASES = {
    members: 'bio-plugin-struct.members',
    draft: 'draft-viewport',
    layers: 'draft-layers',
    results: 'struct-workbench.results',
    viewport: 'bio-plugin-struct.viewport',
    tree: 'struct-workbench.model-tree',
    properties: 'struct-workbench.properties',
    loads: 'struct-workbench.loads',
    tables: 'struct-workbench.tables',
    ai: 'bio-plugin-ai.assistant',
  }
  const tab = params.get('tab')
  if (tab !== null) {
    const panelId = TAB_ALIASES[tab] ?? tab
    try {
      shell.openPanel(panelId)
    } catch {
      shell.notify(`当前 profile 没有面板 ${panelId}`, 'error')
    }
  }
  const settingsParam = params.get('settings')
  if (settingsParam !== null) {
    shell.openSettings(settingsParam === '1' ? undefined : settingsParam)
  }
}

assemble()
  .then(() => applyUrlParams())
  .catch((error) => {
    shell.notify(`启动失败：${error.message}`, 'error')
    shell.setStatus(`启动失败：${error.message}`)
  })

globalThis.bioDemo = { shell }
