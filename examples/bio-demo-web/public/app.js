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
import {
  createShell,
  listDialogs,
  closeDialog,
  loadClientPlugins,
  openDialog,
} from '/vendor/bio-ui/index.js'

import { modelSettings, createPluginSettingsSections } from './settings-sections.js'
import { registerRibbonSkeleton } from './ribbon-skeleton.js'
import { STRUCT_EVENT_NAMES, createHttpStructWorkbenchSource } from './struct-workbench-bridge.js'
import { createWorkspaceOpener, selectStatusText } from './struct-workspace-open.js'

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
  // 非模态对话框（平台能力，见 packages/bio-ui/src/dialog.ts）。
  //
  // 为什么走 facade 而不是让插件 `import '@zhuoju36/bio-ui'`：客户端插件是
  // 服务端原样下发的浏览器模块（`/plugins/<id>/*.js`），只 import 相对路径，
  // 不参与本仓的 TS 工程/打包；它们的**唯一**契约就是这个 api 对象。
  // 所以在 facade 上转发三个函数，插件用 `api.openDialog({...})` 即可，
  // 而 `ClientPluginApi` 接口本身不加新方法（对话框是平台机制，不是插件契约）。
  openDialog,
  closeDialog,
  listDialogs,
  // 功能区命令（平台外壳顶部的整宽 Ribbon）。
  //
  // 与 openDialog 同样的口径：客户端插件不 import bio-ui，唯一契约是这个
  // facade；`ClientPluginApi` 因此也不新增方法（否则会出现"类型上有、运行时
  // 没有"的假契约）。骨架占位命令就在 ribbon-skeleton.js 里用这个方法注册。
  registerRibbonCommand: (command) => shell.registerRibbonCommand(command),
}

// 骨架占位命令：**只为演示"功能区里将来有什么"**，全部是禁用态（planned）。
//
// 放在插件装配之前：它不依赖 profile/后端，先把架子画出来；真实命令由各插件
// 通过同一个 `api.registerRibbonCommand` 陆续补上。接真实命令时删除
// ribbon-skeleton.js 里对应的占位（或整个文件）。
registerRibbonSkeleton(api)

// 应用级设置（平台约定与插件配置两类的后者由 /api/settings 驱动）
shell.registerSettingsSection(modelSettings)
createPluginSettingsSections()
  .load()
  .then((sections) => {
    for (const section of sections) shell.registerSettingsSection(section)
  })
  .catch((error) => shell.notify(`读取插件设置失败：${error.message}`, 'error'))

/**
 * 首屏要打开的工作区 id。
 *
 * 与结构插件自己的选择规则**必须一致**（`?workspace=` 命中则用之，否则列表
 * 第一项）：宿主先打开一份、插件随后又打开另一份，等于让工作台在启动时
 * 连换两次文档，结果也会被清掉。
 *
 * 读不到工作区列表时返回 `null`：视口 / 插件仍会自己尝试加载，只是工作台
 * 面板会显示"未打开文档"的原因——不在这里抛错阻塞整个应用装配。
 *
 * @returns {Promise<string | null>}
 */
async function resolveInitialWorkspace() {
  try {
    const response = await fetch('/api/workspaces')
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const payload = await response.json()
    const workspaces = Array.isArray(payload?.workspaces) ? payload.workspaces : []
    if (workspaces.length === 0) return null
    const requested = params.get('workspace')
    const target = workspaces.find((item) => item?.id === requested) ?? workspaces[0]
    return typeof target?.id === 'string' ? target.id : null
  } catch (error) {
    shell.notify(`读取工作区列表失败：${error.message}`, 'error')
    return null
  }
}

/**
 * 结构工作台的**持久横幅**（宿主自有 DOM，不依赖任何插件面板）。
 *
 * 打开失败 / 只能编辑这两类状态不能只靠 toast：toast 几秒就消失，而用户需要
 * 在整段编辑时间里看到"为什么算不了"。文案由 `struct-workspace-open.js` 给。
 *
 * @returns {(text: string | null) => void}
 */
function createWorkbenchBanner() {
  let node = null
  return (text) => {
    if (text === null || text === undefined || text === '') {
      if (node !== null) {
        node.remove()
        node = null
      }
      return
    }
    if (node === null) {
      node = document.createElement('div')
      node.id = 'bio-workbench-banner'
      // 与"客户端插件加载失败"横幅错开：那条在顶部，这条在状态栏上方。
      node.style.cssText =
        'position:fixed;left:50%;bottom:48px;transform:translateX(-50%);z-index:40;' +
        'padding:8px 14px;border-radius:4px;background:#2e2415;border:1px solid #e0a23c;' +
        'color:#ffe6b8;font:12px system-ui,sans-serif;max-width:70vw'
      document.body.append(node)
    }
    node.textContent = text
  }
}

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
  let opener = null
  if (profile.capabilities?.structAnalysis === true) {
    const structWorkbench = createHttpStructWorkbenchSource()
    // facade 的契约是「插件只依赖这些」；structWorkbench 是宿主对它的显式扩展。
    api.structWorkbench = structWorkbench

    // ── Ctrl+Z：撤销"用生成结果替换当前模型"这一步 ──────────────────
    //
    // 生成对话框承诺了 Ctrl+Z。工作台 `open()` 是换文档（命令栈从零开始），
    // 所以撤销由服务端以**文档级单步撤销**实现（边界见 src/struct-undo.ts）：
    // 撤销成功后桥接层会广播 `bio:document-replaced`，视口与面板一起回退。
    //
    // 只在焦点不在输入控件时接管：生成对话框里的 Ctrl+Z 必须留给输入框
    // （用户想撤的是刚改的跨度，不是整份模型）。
    window.addEventListener('keydown', (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      if (typeof event.key !== 'string' || event.key.toLowerCase() !== 'z') return
      const target = event.target
      if (target instanceof HTMLElement) {
        const tag = target.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return
        }
      }
      if (typeof structWorkbench.undo !== 'function') return
      event.preventDefault()
      structWorkbench.undo().then(
        (result) => {
          if (result?.ok === true) {
            const count = typeof result.members === 'number' ? `（${result.members} 个构件）` : ''
            api.notify(`已撤销：回到生成前的模型${count}`, 'info')
          } else if (typeof result?.error?.message === 'string' && result.error.message !== '') {
            // "没有可撤销的操作"等也要让用户看见：不响应与失败是两件事。
            api.notify(result.error.message, 'info')
          }
        },
        (error) => api.notify(`撤销失败：${error.message}`, 'error'),
      )
    })

    // 结构 profile 下**状态栏由工作台状态主导**（见 selectStatusText 的注释）。
    // 插件仍可以通过 api.setStatus 反馈过程（"正在求解…"），但不能盖掉"只能编辑"。
    let workbenchStatusText = ''
    let pluginStatusText = ''
    const publishStatus = () => {
      const text = selectStatusText(pluginStatusText, workbenchStatusText)
      if (text !== '') shell.setStatus(text)
    }
    api.setStatus = (text) => {
      pluginStatusText = typeof text === 'string' ? text : ''
      publishStatus()
    }

    // 打开工作区的顺序与时序全部在这个模块里（含失败/只读状态的处理）。
    opener = createWorkspaceOpener({
      source: structWorkbench,
      notify: api.notify,
      // 不直接写外壳：先记成"工作台状态"，再由 publishStatus 决定谁占状态栏。
      setStatus: (text) => {
        workbenchStatusText = typeof text === 'string' ? text : ''
        publishStatus()
      },
      showBanner: createWorkbenchBanner(),
    })
    // 状态栏跟着工作台快照走：派生指纹 / 求解耗时 / 提示数 / 只能编辑。
    // 两条事件都覆盖：document-changed 负责"换了/改了文档"，result-changed 负责
    // "算完了"——只订阅一条会让状态栏停在上一次求解上。
    //
    // 功能区命令的 enabled()/disabledReason() 也依赖这两类状态（例如"删除荷载"
    // 要求选中对象、"结果表"要求已有结果）。平台在这里统一 refresh()，插件只管
    // 提供判定函数——插件不需要、也拿不到 shell.ribbon。
    structWorkbench.on(STRUCT_EVENT_NAMES.documentChanged, () => {
      opener.reportStatus()
      shell.ribbon.refresh()
    })
    structWorkbench.on(STRUCT_EVENT_NAMES.resultChanged, () => {
      opener.reportStatus()
      shell.ribbon.refresh()
    })

    try {
      await structWorkbench.ready()
    } catch (error) {
      // 数据源仍挂在那里：面板会显示读取失败的原因，而不是假装没有数据。
      shell.notify(`结构工作台首屏快照读取失败：${error.message}`, 'error')
    }

    // 首屏：**先**由宿主把默认工作区交给工作台，**再**装载客户端插件。
    //
    // 顺序不能反：插件的 openWorkspace 会立刻求解，而工作台 open() 是"换文档"，
    // 会清掉上一次结果。宿主后开就会把刚算出的数字洗掉，界面退到"尚未求解"。
    // 默认工作区的解析与插件一致（?workspace= 优先，其次列表第一项）。
    const initialWorkspaceId = await resolveInitialWorkspace()
    if (initialWorkspaceId !== null) await opener.open(initialWorkspaceId)

    // 工作区切换也由宿主先开文档：把所有插件的处理器都包在这个打开动作之后。
    // （插件的 openWorkspace → /api/solve 因此永远落在 open 之后。）
    const registerWorkspaceHandler = api.onWorkspaceChange
    api.onWorkspaceChange = (handler) =>
      registerWorkspaceHandler((workspace) => {
        opener.open(workspace.id).then(
          () => {
            try {
              handler(workspace)
            } catch (error) {
              console.error('[bio] 工作区切换处理器失败', error)
            }
          },
          () => handler(workspace),
        )
      })
  }

  const result = await loadClientPlugins(api, profile.clientModules ?? [])

  if (opener !== null) {
    // 工作台状态比"能力清单"更该占着状态栏：它每秒都可能变（求解/提示/只能编辑），
    // 而能力在启动后就是常量。
    opener.reportStatus()
  } else {
    const on = Object.entries(profile.capabilities)
      .filter(([, enabled]) => enabled)
      .map(([key]) => key)
    shell.setStatus(
      `profile ${profile.profile.id} · 客户端插件 ${result.loaded.length} · 能力 ${on.join(' + ') || '无'}`,
    )
  }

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
