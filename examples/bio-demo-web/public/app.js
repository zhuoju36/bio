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
  Button,
  Card,
  Checkbox,
  ColorInput,
  ColorPalette,
  ColorSwatch,
  CommandDock,
  EmptyState,
  Field,
  FormGrid,
  FormRow,
  DialogListPane,
  IconButton,
  NumberInput,
  PropertyInspector,
  SearchBox,
  Section,
  Select,
  Spacer,
  StatusChip,
  Switch,
  Table,
  TextInput,
  Toolbar,
  Tree,
  attachTooltip,
  createCommandService,
  createMenu,
  createPopover,
  createPluginServices,
  createShell,
  createClientToolRegistry,
  injectStylesOnce,
  isThemePreference,
  listDialogs,
  closeDialog,
  loadClientPlugins,
  openDialog,
  openDialogShell,
  confirmDialog,
  promptDialog,
  alertDialog,
} from '/vendor/bio-ui/index.js'

import { getLocale, subscribeLocale, t } from '@building-in-one/bio-i18n'
// M0（ADR-0064 §3）：主三维视口与外部插件（日照 M1）之间的唯一桥。浏览器经
// 页面 importmap 解析为 `/vendor/bio-viewport/index.js`，与 CAD3D 用的是**同一份**
// 内核构建产物——不能出现两个 `createViewportService` 实例。
import { createViewportService } from '@building-in-one/bio-viewport'

import {
  modelSettings,
  createPluginManagerSection,
  createPluginMarketSection,
  createPluginSettingsSections,
  createPythonSandboxSection,
  createSuiteManagerSection,
  createUpdatesSection,
} from './settings-sections.js'
import { localizeConfigText } from './settings-config-text.js'
import { createWorkspaceRootsSection } from './workspace-roots.js'
import {
  STRUCT_EVENT_NAMES,
  cancelSolveRequest,
  createHttpStructWorkbenchSource,
  documentChangeEffects,
  runSolveStream,
} from './struct-workbench-bridge.js'
import {
  createWorkspaceOpener,
  readLastWorkspace,
  rememberLastWorkspace,
  clearLastWorkspace,
  resolveStartupWorkspace,
  selectStatusText,
} from './struct-workspace-open.js'
import { NEW_PROJECT_ICON, openNewProjectDialog } from './new-project.js'
import {
  createCapabilitiesCache,
  createFileSaver,
  formatCapabilitiesHint,
  normalizeCapabilities,
  readSourceAsBase64,
  requiresPathPrompt,
  sourceDisplayName,
  toSourcePayload,
} from './file-io-client.js'
import {
  addRecentFile,
  clearRecentFiles,
  readRecentFiles,
  removeRecentFile,
} from './recent-files.js'
import {
  FILE_DROPPED_EVENT,
  dropSourceForFile,
  firstDroppedFile,
  hasFileDrag,
} from './file-drop.js'
import './host-messages.js'

/** 列表拼接分隔符随语言走（中文用全角分号，英文用半角分号 + 空格）。 */
function listSeparator() {
  return String(getLocale()).toLowerCase().startsWith('en') ? '; ' : '；'
}

const params = new URLSearchParams(location.search)

/**
 * 验收钩子（**仅演示应用**，P155）。
 *
 * `confirm` / `alert` 在工作台里有真实入口（插件开关、专业切换失败），
 * `prompt` 的入口依赖数据源的 `generateCombinations()`——演示源没有这条能力，
 * 所以验收脚本无法从界面走到输入对话框。这里把**同一份实现**挂到 window 上，
 * 让 p155 能用真实对话框截图（视觉复核要求"三种消息对话框都要留图"），
 * 而不是伪造一个 DOM。框架层不依赖这个钩子。
 */
globalThis.__bioMessages = {
  confirm: confirmDialog,
  prompt: promptDialog,
  alert: alertDialog,
}

const shell = createShell({
  root: document.getElementById('root'),
  title: 'BiO',
  subtitle: 'Building-in-One',
  // 右栏四个定义/结果窗口（属性 / 分析 / 结果 / 工作区）做成**标签页**：
  // 同屏堆叠会把画布挤窄，而且"改参数 → 求解 → 看结果"在窄屏下互相遮挡。
  // 切换标签保留槽位滚动位置（外壳负责），选择与面板内状态由各面板的 store/
  // ui 保持；窄屏仍可折叠整列（F11 / 状态栏开关）。
  slotLayout: { right: 'tabs' },
})

/* ── 免责声明与法律声明入口（P224；P264 移除常驻条）─────────────
 *
 * 为什么放在**应用宿主**而不是 `bio-ui` 机制层：免责声明是产品/法务口径
 * （哪些场景不能签字、AI 数据会发给谁），外壳只提供样式 token 与对话框
 * 机制；把法务文案写进 UI 机制层会让换宿主的第三方也继承这套声明。
 *
 * 入口只有**状态栏的「法律声明」**：P264 之前状态栏上方还有一条常驻条，
 * 与状态栏入口重复、又长期占用一行高度（收起状态还需写 localStorage），
 * 已整体移除；法律声明对话框、免责声明内容与版本号保持不变。
 */

/** 对话框 id：与 `openDialog` 的"同 id 只开一个"契约一致。 */
const LEGAL_NOTICE_DIALOG_ID = 'bio.legal-notice'
/**
 * 版本号：与根 `package.json` 的 `version` 同步。
 *
 * 为什么不从运行时取：客户端模块是服务端原样下发的浏览器模块，没有构建期
 * 注入点，`/api/profile` 也不带版本；这里不编造构建时间，只显示可核对的版本。
 */
const LEGAL_NOTICE_VERSION = '0.1.0'

/** 法律声明的一节：标题 + 若干段。用类而不是内联样式，样式归 bio-ui。 */
function appendLegalSection(doc, body, heading, paragraphs) {
  const section = doc.createElement('section')
  section.className = 'bio-legal-section'
  const title = doc.createElement('h3')
  title.className = 'bio-legal-heading'
  title.textContent = heading
  section.append(title)
  for (const paragraph of paragraphs) {
    const node = doc.createElement('p')
    node.className = 'bio-legal-text'
    node.textContent = paragraph
    section.append(node)
  }
  body.append(section)
}

/**
 * 打开法律声明对话框（`role=dialog` + `data-role="legal-notice"`）。
 *
 * 用平台 `openDialog`（非原生 alert）是为了拿到统一的 Esc 关闭、焦点陷阱、
 * 深色主题与位置记忆；`modal` 只是**打开期间**拦交互，关闭后焦点回到入口。
 *
 * @param {HTMLElement | null} [trigger] 打开它的按钮：关闭后把焦点还回去。
 */
function openLegalNotice(trigger = null) {
  let handle
  try {
    handle = openDialog({
      id: LEGAL_NOTICE_DIALOG_ID,
      title: t('host.legal.title'),
      description: t('host.legal.description'),
      width: 620,
      height: 560,
      modal: true,
      initialFocus: 'primary',
      onClose: () => {
        // 关闭后回到打开它的按钮：键盘用户不会"丢了焦点"。
        if (trigger !== null && trigger.isConnected) trigger.focus()
      },
    })
  } catch (error) {
    shell.notify(t('host.legal.open-failed', { message: error.message }), 'error')
    return
  }
  // 稳定钩子：验收与样式都按角色定位，不依赖对话框 id。
  handle.root.dataset.role = 'legal-notice'
  // 同一 id 重复打开时 openDialog 只把已有窗口提到最上层；正文/页脚已经建好，
  // 再 append 一遍会叠出两个关闭按钮。
  if (handle.footer.childNodes.length > 0) return
  const doc = handle.root.ownerDocument ?? document
  handle.body.classList.add('bio-legal-dialog')

  appendLegalSection(doc, handle.body, t('host.legal.warranty.heading'), [
    t('host.legal.warranty.p1'),
    t('host.legal.warranty.p2'),
  ])
  appendLegalSection(doc, handle.body, t('host.legal.review.heading'), [
    t('host.legal.review.p1'),
  ])
  appendLegalSection(doc, handle.body, t('host.legal.engineer.heading'), [
    t('host.legal.engineer.p1'),
  ])
  appendLegalSection(doc, handle.body, t('host.legal.ai.heading'), [
    t('host.legal.ai.p1'),
    t('host.legal.ai.p2'),
  ])
  appendLegalSection(doc, handle.body, t('host.legal.data.heading'), [
    t('host.legal.data.p1'),
    t('host.legal.data.p2'),
  ])

  const meta = doc.createElement('p')
  meta.className = 'bio-legal-meta'
  meta.dataset.role = 'legal-version'
  meta.textContent = t('host.legal.version', { version: LEGAL_NOTICE_VERSION })
  handle.body.append(meta)

  const closeButton = doc.createElement('button')
  closeButton.type = 'button'
  closeButton.className = 'bio-legal-close is-primary'
  closeButton.dataset.role = 'legal-close'
  closeButton.textContent = t('host.legal.close')
  closeButton.addEventListener('click', () => handle.close())
  handle.footer.append(closeButton)
  // 正文是 openDialog 返回后才填的：首帧焦点会落在窗口本身，填完再聚焦到关闭按钮。
  handle.focusInitial()
}

// 放在状态项区（不是 leading），避免挤掉模型锁这类"状态即入口"的项；
// 这也是法律声明的**唯一入口**（P264 移除了状态栏上方的常驻条）。
shell.registerStatusItem({
  id: 'bio.legal.notice',
  commandId: 'bio.legal.notice',
  text: () => t('host.legal.status'),
  title: () => t('host.legal.status-title'),
  order: 900,
  // 外壳的 onClick 不带事件对象：按稳定钩子取回按钮，关闭后把焦点还给它。
  onClick: () => openLegalNotice(document.querySelector('[data-command="bio.legal.notice"]')),
})

/**
 * 提供给客户端插件的 facade：插件只依赖这些，不依赖应用内部模块。
 *
 * 外壳契约见 `packages/bio-ui/src/types.ts`：
 * 面板用 `<plugin-id>.<name>` 作为 id 挂进 left/main/right/bottom/ai 槽位；
 * 宿主面板声明 `regions`，别的插件用 `registerRegionContribution` 往里挂。
 */
/**
 * 客户端工具注册表：插件声明"能对用户眼前状态做什么"的唯一入口。
 *
 * 应用级单例（不是每个插件一份）：AI 助手要调用 CAD 的工具，
 * 两者之间没有依赖图，只有这个 facade。服务端工具走 `/api/tools`，
 * AI 侧再合并两张表。
 */
const clientTools = createClientToolRegistry({
  warn: (message) => console.warn(`[bio-demo] ${message}`),
})

/**
 * 命令运行时（P342）。
 *
 * 宿主在装配客户端插件**之前**建立服务：`bio-plugin-command` 订阅 provider
 * 列表并负责 dock 标签，专业插件（cad）向同一服务注册 provider。顺序无关，
 * 因此插件 apply 顺序变化不会导致标签晚出现或重复注册。
 *
 * 历史持久化/容量、注册表、解析、补全、会话都由 `@building-in-one/bio-command`
 * 提供；这里只建实例，不写命令语义。
 */
const commandService = createCommandService()
// 调试/验收钩子：与 `window.__draftViewportApi` 同一约定，不给插件 API 增加私有入口。
window.__bioCommands = commandService

/**
 * 视口服务（M0，ADR-0064 §3）：**宿主级单例**。
 *
 * 为什么在宿主建而不是让 CAD3D 自己建：消费者（M1 的日照插件）可能比
 * `bio-plugin-cad3d` 先 apply；服务负责"先注册后 attach"的排队，宿主只负责
 * 建实例并挂到 facade。CAD3D 在 `createViewportHost()` 成功后 `attachHost()`。
 *
 * 旧宿主（没有这个字段）里插件必须按 `api.viewport !== undefined` 降级，
 * 所以它是 facade 上的**可选**字段（见 `ClientPluginApi.viewport`）。
 */
const viewportService = createViewportService()
// 验收钩子：与 `window.__bioCommands` 同一约定（M1 的真机验收要直接读快照）。
window.__bioViewport = viewportService

/**
 * 跨插件只读服务注册表（M0，ADR-0065 §2）：**宿主级单例**。
 *
 * 插件之间没有依赖注入图，只有这个 facade。场地插件在这里发布
 * `site.context.v1`，日照/指标插件订阅同一份快照，彼此不 import 实现。
 * 服务 id 必须带命名空间与主版本（`<plugin>.<name>.v<major>`），同 id 重复
 * 发布抛错、撤销幂等；旧宿主的 facade 可以没有 `services`，插件按可选处理。
 */
const pluginServices = createPluginServices()
// 验收钩子：与 `window.__bioViewport` 同一约定，真机验收直接读服务表。
window.__bioServices = pluginServices

/**
 * `api.fileIO` 的样式（经 `injectStylesOnce` 注入一次；全部走 `--bio-*` token）。
 *
 * 不写内联样式：设计 token 检查把 style 赋值视为违规；路径对话框
 * 与隐藏文件框都用类名。
 */
const FILE_IO_STYLES = `
.bio-file-io-input {
  position: fixed;
  left: -9999px;
  top: 0;
  width: 1px;
  height: 1px;
  opacity: 0;
}
.bio-file-io-path {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 420px;
}
.bio-file-io-path-hint {
  margin: 0;
  color: var(--bio-text-dim);
  font-size: 12px;
  line-height: 1.5;
}
.bio-file-io-path-label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}
.bio-file-io-path-input {
  padding: 6px 8px;
  border: 1px solid var(--bio-border);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-input);
  color: var(--bio-text);
  font: inherit;
}
.bio-file-io-save-name {
  margin: 0;
  color: var(--bio-text);
  font-size: 12px;
  font-weight: 600;
}
.bio-file-io-download {
  display: none;
}
`

/**
 * 宿主文件 IO 服务（M0）：统一「打开 / 导入」的来源选择。
 *
 * 契约见 `docs/file-io-contract.md` 与 `public/file-io-client.js`。这里只补
 * DOM / 宿主对话框两件事：
 *
 *  1. `<input type=file>` 上传（返回 `{kind:'upload', name, bytes}`）；
 *  2. `allowPath` 且服务端 `localFiles===true` 时，路径来源：
 *     - 桌面壳若注入 `window.__BIO_HOST__.fileDialog.open`，直接用原生对话框；
 *     - 否则弹一个本机路径输入框（提示允许根），并保留「上传文件」退路。
 *
 * `capabilities()` 缓存 `GET /api/file-io`（`{refresh:true}` 强刷）；W 部署
 * `localFiles=false` 时路径入口根本不出现。
 */
function createFileIOApi() {
  // 样式注入是幂等的：多个操作同时打开也不会重复插入。
  try {
    injectStylesOnce('bio-file-io', FILE_IO_STYLES)
  } catch {
    // 没有 DOM（SSR / 单测）时忽略：pick 本来就会返回明确错误。
  }
  const capabilitiesCache = createCapabilitiesCache()
  const capabilities = (options) => capabilitiesCache.load(options)

  /** 接受 `.dxf,.dwg` / `['.3dm']` / undefined 三种写法。 */
  const normalizeAccept = (accept) => {
    if (typeof accept === 'string') return accept.trim()
    if (Array.isArray(accept)) return accept.filter((item) => typeof item === 'string').join(',')
    return ''
  }

  /** 隐藏 `<input type=file>` 选一个文件；取消返回 `null`。 */
  const pickUpload = ({ accept, title }) =>
    new Promise((resolve, reject) => {
      const doc = globalThis.document
      if (doc === null || doc === undefined || typeof doc.createElement !== 'function') {
        reject(new Error(t('host.file.no-document')))
        return
      }
      const input = doc.createElement('input')
      input.type = 'file'
      input.className = 'bio-file-io-input'
      input.dataset.role = 'file-io'
      const acceptText = normalizeAccept(accept)
      if (acceptText !== '') input.accept = acceptText
      if (typeof title === 'string' && title !== '') input.title = title
      // 隐藏而不是 display:none 的可见占位：验收脚本可以 setInputFiles，
      // 用户看到的是系统文件选择框。
      let settled = false
      const cleanup = () => {
        try {
          input.remove?.()
        } catch {
          // 摘不下来不影响结果。
        }
      }
      const finish = (value) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(value)
      }
      const fail = (error) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }
      input.addEventListener('change', () => {
        const file = input.files?.[0] ?? null
        if (file === null) {
          finish(null)
          return
        }
        const read = async () => {
          try {
            const bytes = new Uint8Array(await file.arrayBuffer())
            finish({ kind: 'upload', name: file.name, bytes })
          } catch (error) {
            fail(error instanceof Error ? error : new Error(String(error)))
          }
        }
        void read()
      })
      // Chrome 的 file input 有 `cancel` 事件；没有它的浏览器只能等 change。
      input.addEventListener('cancel', () => finish(null))
      doc.body.append(input)
      if (typeof input.click !== 'function') {
        fail(new Error(t('host.file.no-picker')))
        return
      }
      input.click()
    })

  /**
   * 本机路径对话框（无原生壳时的回落）：路径输入 + 「上传文件」退路。
   */
  const pickPath = ({ capabilities: caps, accept, title }) =>
    new Promise((resolve) => {
      const doc = globalThis.document
      const handle = openDialog({
        id: 'bio.file-io.pick-path',
        title: title === '' ? t('host.file.pick-path-title') : title,
        size: 'compact',
        modal: true,
        initialFocus: 'first-field',
      })
      let settled = false
      const finish = (value) => {
        if (settled) return
        settled = true
        handle.close()
        resolve(value)
      }
      const root = doc.createElement('div')
      root.className = 'bio-file-io-path'
      const hint = doc.createElement('p')
      hint.className = 'bio-file-io-path-hint'
      hint.dataset.role = 'file-io-hint'
      hint.textContent = formatCapabilitiesHint(caps)
      const label = doc.createElement('label')
      label.className = 'bio-file-io-path-label'
      const labelText = doc.createElement('span')
      labelText.textContent = t('host.file.local-path-label')
      const input = doc.createElement('input')
      input.type = 'text'
      input.className = 'bio-file-io-path-input'
      input.dataset.role = 'file-io-path'
      input.placeholder =
        caps.roots.length > 0 ? `${caps.roots[0]}/...` : t('host.file.path-placeholder')
      label.append(labelText, input)
      root.append(hint, label)
      handle.body.append(root)

      const cancelButton = doc.createElement('button')
      cancelButton.type = 'button'
      cancelButton.textContent = t('host.file.cancel')
      cancelButton.dataset.action = 'cancel'
      const uploadButton = doc.createElement('button')
      uploadButton.type = 'button'
      uploadButton.textContent = t('host.file.upload')
      uploadButton.dataset.action = 'upload'
      const confirmButton = doc.createElement('button')
      confirmButton.type = 'button'
      confirmButton.className = 'is-primary'
      confirmButton.textContent = t('host.file.open')
      confirmButton.dataset.action = 'confirm'
      handle.footer.append(cancelButton, uploadButton, confirmButton)

      const submit = () => {
        const value = input.value.trim()
        if (value === '') {
          handle.setError(t('host.file.path-required'))
          input.focus()
          return
        }
        finish({ kind: 'path', path: value })
      }
      cancelButton.addEventListener('click', () => finish(null))
      confirmButton.addEventListener('click', submit)
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          submit()
        }
      })
      uploadButton.addEventListener('click', () => {
        void pickUpload({ accept, title })
          .then((picked) => {
            // 取消上传 = 留在路径对话框，不把整次选择当成取消。
            if (picked !== null) finish(picked)
          })
          .catch((error) => {
            handle.setError(error instanceof Error ? error.message : String(error))
          })
      })
      handle.setOnSubmit(submit)
      handle.focusInitial()
      input.focus()
    })

  /** 桌面壳可选的原生文件对话框（`window.__BIO_HOST__.fileDialog.open`）。 */
  const pickWithHostDialog = async ({ accept, title, allowPath }) => {
    const open = globalThis.__BIO_HOST__?.fileDialog?.open
    if (typeof open !== 'function') return undefined
    const result = await open({
      accept: normalizeAccept(accept),
      title: typeof title === 'string' ? title : '',
      allowPath: allowPath === true,
      allowUpload: true,
    })
    if (result === null || result === undefined) return null
    if (result.kind === 'path' && typeof result.path === 'string' && result.path.trim() !== '') {
      const source = { kind: 'path', path: result.path.trim() }
      if (typeof result.name === 'string' && result.name.trim() !== '') source.name = result.name.trim()
      return source
    }
    if (result.kind === 'upload') {
      if (typeof result.bytesBase64 === 'string' && result.bytesBase64 !== '') {
        return {
          kind: 'upload',
          name: typeof result.name === 'string' && result.name !== '' ? result.name : 'upload.bin',
          bytesBase64: result.bytesBase64,
        }
      }
      if (result.bytes instanceof Uint8Array) {
        return {
          kind: 'upload',
          name: typeof result.name === 'string' && result.name !== '' ? result.name : 'upload.bin',
          bytes: result.bytes,
        }
      }
    }
    return null
  }

  /**
   * 选一个文件来源。
   *
   * @param {{ accept?: string | string[], title?: string, allowPath?: boolean }} [options]
   * @returns {Promise<{kind:'upload',name:string,bytes:Uint8Array}|{kind:'path',path:string,name?:string}|null>}
   *   取消返回 `null`。
   */
  const pickSource = async (options = {}) => {
    const opts = options !== null && typeof options === 'object' ? options : {}
    const title =
      typeof opts.title === 'string' && opts.title !== '' ? opts.title : t('host.file.pick-title')
    let caps = normalizeCapabilities(undefined)
    try {
      caps = await capabilities()
    } catch {
      // 读不到能力（旧服务端 / 网络抖动）：退回上传，不假装路径可用。
      caps = normalizeCapabilities(undefined)
    }
    if (requiresPathPrompt(caps, opts.allowPath === true)) {
      let hostPicked
      try {
        hostPicked = await pickWithHostDialog({
          accept: opts.accept,
          title,
          allowPath: true,
        })
      } catch {
        hostPicked = undefined
      }
      if (hostPicked !== undefined) {
        return hostPicked
      }
      return pickPath({ capabilities: caps, accept: opts.accept, title })
    }
    return pickUpload({ accept: opts.accept, title })
  }

  /**
   * M3：`BIO_SERVER_FILES=1` 时，把选中的本机文件所在目录自动登记为工作区根。
   * 服务端会把已登记的工作区根并入文件 IO 允许根，因此随后的路径来源校验能通过；
   * 登记失败（例如目录是主目录 / 文件系统根）不伪造成功，交给原来的读取校验报错。
   */
  const pick = async (options = {}) => {
    const picked = await pickSource(options)
    if (picked !== null && picked.kind === 'path') {
      await promoteWorkspaceRootForPath(picked.path)
    }
    return picked
  }

  /* ── M1：保存目标（下载 / 本机路径） ── */

  /**
   * 触发一次浏览器下载（Blob + `<a download>`）。
   *
   * 与服务端 `sink=download` 对称：下载分支由客户端写，路径分支由服务端写。
   */
  const downloadBytes = ({ name, bytes, mime } = {}) => {
    const doc = globalThis.document
    if (doc === null || doc === undefined || typeof doc.createElement !== 'function') {
      throw new Error(t('host.file.no-download-document'))
    }
    const BlobCtor = globalThis.Blob
    if (typeof BlobCtor !== 'function') throw new Error(t('host.file.no-blob'))
    const urlApi = globalThis.URL
    if (
      urlApi === null ||
      urlApi === undefined ||
      (typeof urlApi !== 'object' && typeof urlApi !== 'function') ||
      typeof urlApi.createObjectURL !== 'function'
    ) {
      throw new Error(t('host.file.no-object-url'))
    }
    const blob = new BlobCtor([bytes], {
      type: typeof mime === 'string' && mime !== '' ? mime : 'application/octet-stream',
    })
    const href = urlApi.createObjectURL(blob)
    const anchor = doc.createElement('a')
    anchor.href = href
    anchor.download = typeof name === 'string' && name !== '' ? name : 'export.bin'
    anchor.className = 'bio-file-io-download'
    const revoke = () => {
      try {
        urlApi.revokeObjectURL?.(href)
      } catch {
        // 泄漏一个 blob URL 不影响已触发的下载。
      }
    }
    try {
      doc.body.append(anchor)
      anchor.click()
    } finally {
      try {
        anchor.remove?.()
      } catch {
        // 摘不掉不影响已触发的下载。
      }
      if (typeof globalThis.setTimeout === 'function') globalThis.setTimeout(revoke, 1000)
      else revoke()
    }
  }

  /**
   * 「保存到本机路径 / 下载」二选一对话框（M1，无原生壳时的回落）。
   *
   * 服务端导出端点的 `sink` 必须在**请求前**决定，所以这里只选目标、不写盘：
   * 选路径返回 `{kind:'path',path}`，选下载返回 `{kind:'download'}`，取消 `null`。
   */
  const pickSaveTarget = ({ suggestedName, mime, capabilities: caps }) =>
    new Promise((resolve) => {
      const doc = globalThis.document
      const handle = openDialog({
        id: 'bio.file-io.save-path',
        title: t('host.file.save-title'),
        size: 'compact',
        modal: true,
        initialFocus: 'first-field',
      })
      let settled = false
      const finish = (value) => {
        if (settled) return
        settled = true
        handle.close()
        resolve(value)
      }
      const root = doc.createElement('div')
      root.className = 'bio-file-io-path'
      const nameLine = doc.createElement('p')
      nameLine.className = 'bio-file-io-save-name'
      nameLine.textContent =
        typeof mime === 'string' && mime !== ''
          ? t('host.file.name-line-mime', { name: suggestedName, mime })
          : t('host.file.name-line', { name: suggestedName })
      const hint = doc.createElement('p')
      hint.className = 'bio-file-io-path-hint'
      hint.dataset.role = 'file-io-save-hint'
      hint.textContent = formatCapabilitiesHint(caps)
      const label = doc.createElement('label')
      label.className = 'bio-file-io-path-label'
      const labelText = doc.createElement('span')
      labelText.textContent = t('host.file.save-label')
      const input = doc.createElement('input')
      input.type = 'text'
      input.className = 'bio-file-io-path-input'
      input.dataset.role = 'file-io-save-path'
      input.placeholder =
        caps.roots.length > 0
          ? `${caps.roots[0]}/${suggestedName}`
          : t('host.file.save-placeholder', { name: suggestedName })
      label.append(labelText, input)
      root.append(nameLine, hint, label)
      handle.body.append(root)

      const cancelButton = doc.createElement('button')
      cancelButton.type = 'button'
      cancelButton.textContent = t('host.file.cancel')
      cancelButton.dataset.action = 'cancel'
      const downloadButton = doc.createElement('button')
      downloadButton.type = 'button'
      downloadButton.textContent = t('host.file.download')
      downloadButton.dataset.action = 'download'
      const confirmButton = doc.createElement('button')
      confirmButton.type = 'button'
      confirmButton.className = 'is-primary'
      confirmButton.textContent = t('host.file.save-to-path')
      confirmButton.dataset.action = 'confirm'
      handle.footer.append(cancelButton, downloadButton, confirmButton)

      const submit = () => {
        const value = input.value.trim()
        if (value === '') {
          handle.setError(t('host.file.save-path-required'))
          input.focus()
          return
        }
        finish({ kind: 'path', path: value })
      }
      cancelButton.addEventListener('click', () => finish(null))
      downloadButton.addEventListener('click', () => finish({ kind: 'download' }))
      confirmButton.addEventListener('click', submit)
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          submit()
        }
      })
      handle.setOnSubmit(submit)
      handle.focusInitial()
      input.focus()
    })

  /**
   * 原生壳的保存对话框（`window.__BIO_HOST__.fileDialog.save`）。
   *
   * 壳不存在时返回 `undefined`，由 `createFileSaver` 继续走宿主路径输入框。
   * 壳的实现契约：`save({suggestedName, mime}) → {path} | null`（null = 取消）。
   */
  const saveWithHostDialog = async ({ suggestedName, mime }) => {
    const saveFn = globalThis.__BIO_HOST__?.fileDialog?.save
    if (typeof saveFn !== 'function') return undefined
    return saveFn({ suggestedName, mime })
  }

  const fileSaver = createFileSaver({
    capabilities: () => capabilities(),
    download: downloadBytes,
    hostDialog: saveWithHostDialog,
    pathPrompt: pickSaveTarget,
  })

  /**
   * 最近打开（M3）：localStorage 持久化 + 服务端失效校验。
   *
   * 存储不可用（隐私模式 / 配额）时读回空表、写入静默失败；这是可选能力，
   * 不能让一个记不住的列表挡住打开文件。
   */
  const recentFiles = {
    list: () => readRecentFiles(),
    add: (entry) => addRecentFile(undefined, entry),
    remove: (key) => removeRecentFile(undefined, key),
    clear: () => clearRecentFiles(undefined),
    check: async (paths) => {
      const list = Array.isArray(paths)
        ? paths.filter((item) => typeof item === 'string' && item.trim() !== '')
        : []
      if (list.length === 0) return { ok: true, results: [] }
      const response = await fetch('/api/file-io/check-paths', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paths: list }),
      })
      let payload
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (!response.ok || payload?.ok !== true) {
        throw new Error(
          payload?.error?.message ?? t('host.file.check-failed', { status: response.status }),
        )
      }
      return payload
    },
  }

  /**
   * 选择本机目录（M3「工作区目录」入口）。
   *
   * 桌面壳原生目录框优先；无壳时退回一个只填路径的宿主对话框（与设置页
   * 的工作区根目录输入同口径，服务端仍然会校验目录存在 / 可写 / 不重复）。
   *
   * @returns {Promise<{path:string} | null>} 取消返回 `null`
   */
  const pickDirectoryPath = ({ title, capabilities: caps }) =>
    new Promise((resolve) => {
      const doc = globalThis.document
      const handle = openDialog({
        id: 'bio.file-io.pick-directory',
        title: title === '' ? t('host.file.dir-title') : title,
        size: 'compact',
        modal: true,
        initialFocus: 'first-field',
      })
      let settled = false
      const finish = (value) => {
        if (settled) return
        settled = true
        handle.close()
        resolve(value)
      }
      const root = doc.createElement('div')
      root.className = 'bio-file-io-path'
      const hint = doc.createElement('p')
      hint.className = 'bio-file-io-path-hint'
      hint.dataset.role = 'file-io-dir-hint'
      hint.textContent = formatCapabilitiesHint(caps)
      const label = doc.createElement('label')
      label.className = 'bio-file-io-path-label'
      const labelText = doc.createElement('span')
      labelText.textContent = t('host.file.dir-label')
      const input = doc.createElement('input')
      input.type = 'text'
      input.className = 'bio-file-io-path-input'
      input.dataset.role = 'file-io-directory-path'
      input.placeholder = caps.roots.length > 0 ? `${caps.roots[0]}/projects` : '/workspace/projects'
      label.append(labelText, input)
      root.append(hint, label)
      handle.body.append(root)

      const cancelButton = doc.createElement('button')
      cancelButton.type = 'button'
      cancelButton.textContent = t('host.file.cancel')
      cancelButton.dataset.action = 'cancel'
      const confirmButton = doc.createElement('button')
      confirmButton.type = 'button'
      confirmButton.className = 'is-primary'
      confirmButton.textContent = t('host.file.choose')
      confirmButton.dataset.action = 'confirm'
      handle.footer.append(cancelButton, confirmButton)
      const submit = () => {
        const value = input.value.trim()
        if (value === '') {
          handle.setError(t('host.file.dir-required'))
          input.focus()
          return
        }
        finish({ path: value })
      }
      cancelButton.addEventListener('click', () => finish(null))
      confirmButton.addEventListener('click', submit)
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          submit()
        }
      })
      handle.setOnSubmit(submit)
      handle.focusInitial()
      input.focus()
    })

  const openDirectory = async (options = {}) => {
    const title =
      typeof options.title === 'string' && options.title !== ''
        ? options.title
        : t('host.file.dir-title')
    let caps = normalizeCapabilities(undefined)
    try {
      caps = await capabilities()
    } catch {
      // 能力读不到不阻止目录入口：最终写回 / 注册仍由服务端校验。
    }
    const hostOpen = globalThis.__BIO_HOST__?.fileDialog?.openDirectory
    if (typeof hostOpen === 'function') {
      const result = await hostOpen({ title })
      if (result === null || result === undefined) return null
      const path =
        typeof result === 'string'
          ? result
          : typeof result.path === 'string'
            ? result.path
            : ''
      return path.trim() === '' ? null : { path: path.trim() }
    }
    return pickDirectoryPath({ title, capabilities: caps })
  }

  return {
    capabilities,
    pick,
    // M1：保存目标。路径分支只回 path（客户端不写盘），下载分支由宿主写 Blob。
    save: async (request) => {
      const target = await fileSaver.save(request)
      if (target !== null && target !== undefined && target.kind === 'path') {
        await promoteWorkspaceRootForPath(target.path)
      }
      return target
    },
    readSourceAsBase64,
    toSourcePayload,
    formatCapabilitiesHint,
    sourceDisplayName,
    // M3：最近打开（路径列表 + 失效校验）。
    recent: recentFiles,
    // M3：工作区目录（原生目录框 / 宿主路径输入）。
    openDirectory,
  }
}

const fileIO = createFileIOApi()
// 验收钩子：与 `window.__bioServices` 同一约定（真机验收直接读能力/选来源）。
window.__bioFileIO = fileIO

/**
 * 拖放打开（M3）：整个窗口是拖放目标。
 *
 * 来源转换（路径 / 上传字节）在 `file-drop.js`，这里只做 DOM 与事件分发：
 * 宿主不 import 任何插件，拖放后广播 `bio:file-dropped`，由当前工作台
 * 决定自己能不能打开（`detail.handled = true`）。没人处理时明确提示，
 * 不假装文件已经打开。
 */
const FILE_DROP_STYLES = `
.bio-file-drop-overlay {
  position: fixed;
  inset: 0;
  z-index: 9000;
  display: none;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  background: color-mix(in srgb, var(--bio-bg) 76%, transparent);
}
.bio-file-drop-overlay.is-visible { display: flex; }
.bio-file-drop-card {
  padding: 18px 26px;
  border: 1px dashed var(--bio-accent);
  border-radius: var(--bio-radius-md);
  background: var(--bio-surface);
  color: var(--bio-text);
  font-size: 14px;
}
`

/**
 * M3：把本机文件所在目录自动提升为工作区根（仅 `BIO_SERVER_FILES=1` 的演示模式）。
 *
 * 工作区根登记成功后，服务端会把根并入文件 IO 允许根（见
 * `syncFileIoRoots`）；因此「打开 / 保存到任意路径」在演示模式里可以直接用，
 * 目录还会出现在文件面板 / 工作区列表里。生产 Web 默认关闭该模式，路径仍只
 * 认 `BIO_LOCAL_FILE_ROOTS`。
 */
async function promoteWorkspaceRootForPath(path) {
  if (typeof path !== 'string' || path.trim() === '') return
  const clean = path.trim().replace(/[\\/]+$/u, '')
  if (!(clean.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(clean))) return
  let caps
  try {
    caps = await fileIO.capabilities()
  } catch {
    return
  }
  if (caps.serverFiles !== true) return
  const index = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
  if (index <= 0) return
  const parent = clean.slice(0, index)
  const normalizedPath = clean.replace(/\\/gu, '/').replace(/\/+$/u, '')
  const normalizedParent = parent.replace(/\\/gu, '/').replace(/\/+$/u, '')
  const name =
    normalizedParent.split('/').filter((part) => part !== '').pop() ?? 'workspace'
  try {
    const listing = await fetch('/api/workspace/roots', {
      headers: { accept: 'application/json' },
      cache: 'no-store',
    })
    const payload = await listing.json().catch(() => null)
    if (!listing.ok || payload === null || payload.ok !== true) return
    const roots = Array.isArray(payload.roots) ? payload.roots : []
    const already = roots.some((root) => {
      if (typeof root?.path !== 'string') return false
      const rootPath = root.path.replace(/\\/gu, '/').replace(/\/+$/u, '')
      return (
        normalizedPath === rootPath || normalizedPath.startsWith(`${rootPath}/`)
      )
    })
    if (already) return
    const response = await fetch('/api/workspace/roots', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ action: 'add', name, path: parent }),
    })
    if (!response.ok) return
    // 根集合变了：刷新能力缓存，后续的根提示与 localFiles 判断与服务器一致。
    try {
      await fileIO.capabilities({ refresh: true })
    } catch {
      // 刷新失败不否定已经成功的根登记；服务端下一次读文件仍按新根校验。
    }
  } catch {
    // 自动提升是演示模式的便利能力；失败时仍由打开 / 保存的原始错误说明原因。
  }
}

function installFileDropOpen() {
  const doc = globalThis.document
  if (doc === null || doc === undefined || typeof doc.createElement !== 'function') return
  try {
    injectStylesOnce('bio-file-drop', FILE_DROP_STYLES)
  } catch {
    // 样式注入失败不影响拖放本身。
  }
  let overlay = null
  let depth = 0
  const overlayElement = () => {
    if (overlay !== null && overlay.isConnected === true) return overlay
    overlay = doc.createElement('div')
    overlay.className = 'bio-file-drop-overlay'
    overlay.dataset.role = 'file-drop-overlay'
    const card = doc.createElement('div')
    card.className = 'bio-file-drop-card'
    card.textContent = t('host.drop.overlay')
    overlay.append(card)
    doc.body.append(overlay)
    return overlay
  }
  const show = () => {
    overlayElement().classList.add('is-visible')
  }
  const hide = () => {
    depth = 0
    overlay?.classList.remove('is-visible')
  }

  window.addEventListener('dragenter', (event) => {
    if (!hasFileDrag(event)) return
    event.preventDefault()
    depth += 1
    show()
  })
  window.addEventListener('dragover', (event) => {
    if (!hasFileDrag(event)) return
    event.preventDefault()
    try {
      if (event.dataTransfer !== null && event.dataTransfer !== undefined) {
        event.dataTransfer.dropEffect = 'copy'
      }
    } catch {
      // 某些沙箱环境 dropEffect 只读。
    }
  })
  window.addEventListener('dragleave', (event) => {
    if (!hasFileDrag(event)) return
    depth = Math.max(0, depth - 1)
    if (depth === 0) hide()
  })
  // 捕获阶段收起全局遮罩：即便子面板（如 AI 面板拖入无 OS MIME 的 .webp）在冒泡阶段
  // stopPropagation 接管了 drop，也不会把全屏遮罩永久卡在视口上（ADR-0083 P2-10）。
  window.addEventListener(
    'drop',
    () => {
      hide()
    },
    true,
  )
  window.addEventListener('drop', (event) => {
    const file = firstDroppedFile(event)
    if (file === null) return
    event.preventDefault()
    hide()
    void (async () => {
      let capabilities = { localFiles: false }
      try {
        capabilities = await fileIO.capabilities()
      } catch {
        // 能力读不到就按 Web 部署处理：只走上传递。
      }
      let source
      try {
        source = await dropSourceForFile(file, {
          localFiles: capabilities.localFiles === true,
          pathForFile: globalThis.__BIO_HOST__?.fileDialog?.pathForFile,
        })
      } catch (error) {
        shell.notify(
          t('host.drop.read-failed', {
            message: error instanceof Error ? error.message : String(error),
          }),
          'error',
        )
        return
      }
      if (source.kind === 'path') {
        await promoteWorkspaceRootForPath(source.path)
      }
      const detail = {
        source,
        name: typeof file.name === 'string' ? file.name : '',
        handled: false,
      }
      try {
        window.dispatchEvent(new CustomEvent(FILE_DROPPED_EVENT, { detail }))
      } catch (error) {
        shell.notify(
          t('host.drop.dispatch-failed', {
            message: error instanceof Error ? error.message : String(error),
          }),
          'error',
        )
        return
      }
      if (detail.handled !== true) {
        shell.notify(
          t('host.drop.unsupported', { name: detail.name || t('host.drop.unnamed') }),
          'info',
        )
      }
    })()
  })
}

installFileDropOpen()

const api = {
  shell,
  tools: clientTools,
  commands: commandService,
  // M0：统一文件 IO 边界（`GET /api/file-io` + 上传 / 本机路径双模）。
  // M1：`save({name,bytes,mime,allowPath})` 选保存目标（下载 / 本机路径）。
  // 旧宿主没有这个字段：插件必须按 `typeof api.fileIO?.pick === 'function'`
  // 判断并退回自己的 `<input type=file>`，不能假设它一定存在。
  fileIO,
  // M0：主三维视口服务（可选契约）。没有 CAD3D 的 profile 里它存在但没有
  // 宿主附着——插件应读 `api.viewport.attached`，而不是假设视口一定在。
  viewport: viewportService,
  // M0（ADR-0065 §2）：跨插件只读服务注册表（可选契约）。旧宿主没有它时，
  // 插件必须 notify 可读降级而不是假装服务已发布。
  services: pluginServices,
  // 统一的 `<style>` 注入（P0）。客户端插件是服务端原样下发的浏览器模块，
  // 不能 import bio-ui；注入器因此经由 facade 暴露，插件只管传稳定 id + CSS，
  // 由 bio-ui 保证同一文档只插一次、卸载语义一致。
  injectStylesOnce: (id, css, options) => injectStylesOnce(id, css, options),
  // 设计系统原语（P1a）经 facade 下发：客户端插件是服务端原样下发的浏览器模块，
  // 不能 import `/vendor/bio-ui`，`api.ui` 因此是它们使用原语的**唯一**通道。
  // 没有这个字段的旧宿主里，工作台面板退回自己的 DOM（见 properties.js）。
  //
  // 为什么用同一个对象而不是逐个转发：原语集合就是 `UiPrimitives`（见接口定义），
  // 插件按名取用；新增原语时这里自动跟随，不会出现"宿主转发了、插件没跟上"。
  // 原语 + 统一消息对话框：插件用 `api.ui.confirm/prompt/alert`，不再落
  // 浏览器原生弹窗（P155）。原生弹窗是浏览器 chrome，跟随不了深色主题，
  // 按钮顺序还随系统变。
  ui: {
    Button,
    IconButton,
    Field,
    TextInput,
    ColorInput,
    Select,
    Checkbox,
    Switch,
    Card,
    Section,
    StatusChip,
    FormRow,
    FormGrid,
    DialogListPane,
    Toolbar,
    Spacer,
    NumberInput,
    SearchBox,
    ColorSwatch,
    ColorPalette,
    EmptyState,
    Tree,
    Table,
    CommandDock,
    PropertyInspector,
    Tooltip: attachTooltip,
    Menu: createMenu,
    Popover: createPopover,
    confirm: confirmDialog,
    prompt: promptDialog,
    alert: alertDialog,
    // P318：短提示统一到外壳的 .bio-toast 宿主。插件用 `api.ui.toast` 时
    // 位置/队列/时长/语义色与平台 `notify` 完全一致；返回 true 表示已承接，
    // 旧宿主/无外壳时插件仍可退回自己的提示通道。
    toast: (message, kind) => {
      shell.notify(message, kind)
      return true
    },
  },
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
  // 为什么走 facade 而不是让插件 `import '@building-in-one/bio-ui'`：客户端插件是
  // 服务端原样下发的浏览器模块（`/plugins/<id>/*.js`），只 import 相对路径，
  // 不参与本仓的 TS 工程/打包；它们的**唯一**契约就是这个 api 对象。
  // 所以在 facade 上转发三个函数，插件用 `api.openDialog({...})` 即可，
  // 而 `ClientPluginApi` 接口本身不加新方法（对话框是平台机制，不是插件契约）。
  openDialog,
  // P318：统一对话框壳（标题/说明/正文/页脚/错误条/尺寸/关闭/焦点）。
  // 与 openDialog 同一口径：插件唯一的对话框契约在这个 facade 上。
  openDialogShell,
  closeDialog,
  listDialogs,
  // 功能区（平台外壳顶部的整宽 Ribbon）。
  //
  // 与 openDialog 同样的口径：客户端插件不 import bio-ui，唯一契约是这个
  // facade；`ClientPluginApi` 因此也不新增方法（否则会出现"类型上有、运行时
  // 没有"的假契约）。
  //
  //  - `registerRibbonTab`：专业插件增加自己的页签（CAD 的「开始」）；
  //  - `registerRibbonCommand`：往页签里加按钮；
  //  - `registerStatusItem`：状态栏常驻状态项（P7.14：求解状态 / 模型锁）；
  //  - `refreshRibbon`：插件状态变化后让外壳重算按钮的 enabled/checked。
  // 底部共享 dock（P235）：命令（CAD）与 AI 各注册一个标签，共用一条底栏。
  // 旧宿主没有这个方法时，插件分别退回视口命令行 / 38px AI 条。
  registerDockTab: (tab) => shell.registerDockTab(tab),
  registerRibbonTab: (tab) => shell.registerRibbonTab(tab),
  registerRibbonCommand: (command) => shell.registerRibbonCommand(command),
  registerStatusItem: (item) => shell.registerStatusItem(item),
  refreshRibbon: () => shell.ribbon.refresh(),
}

/**
 * 当前 profile：在 `assemble()` 拿到 `/api/profile` 后补到 facade 上。
 *
 * 为什么要给插件看 profile：同一份客户端模块会装进所有 profile，插件需要
 * 自己判断"这套界面是不是当前专业"。CAD 用它决定是否注册 AutoCAD 页签
 * （struct profile 的主面板是结构工作台，CAD 视口不是主工作区）。
 *
 * 先声明成 `null`，装配前访问到的插件会得到明确的"还不知道"而不是 undefined。
 */
api.profile = null

// 骨架占位命令（`ribbon-skeleton.js`）**不再无条件注册**：结构工作台已经
// 把建模/定义/荷载…的真实命令注册到同一批 tab，骨架只剩"未实现功能"的
// 占位条目；cad-only 下更不该出现任何结构命令。保留文件供后续按需启用
// （启用时必须按 profile 判断，例如 profile.capabilities.struct）。
/** 24×24 齿轮图标：与 `ribbon-skeleton.js` 同一套画法（`currentColor` 跟随按钮态）。 */
const SETTINGS_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  'stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3' +
  'M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/></svg>'

/**
 * 「设置」从左侧 ⚙ 迁到 Ribbon「文件」页最后的独立「系统」组。
 *
 * 为什么由宿主注册而不是插件：设置抽屉是平台外壳的能力（`shell.openSettings`），
 * 不属于任何专业插件；放在「文件」页最后与 Office / SAP2000 的"文件 → 选项"
 * 位置一致，也比左栏一个小图标更容易被用户找到。
 *
 * `group: 'system'` 是稳定 id（切语言不变），`groupLabel` 才负责显示。
 * 系统组里只有「设置」是大按钮，放在最前面（order 80）；「切换套件」和
 * 「主题」都是小按钮，排在它后面，由列优先布局放进第二列。
 */
api.registerRibbonCommand({
  id: 'bio.file.settings',
  title: () => t('settings.title'),
  tab: 'file',
  group: 'system',
  groupLabel: () => t('host.ribbon.group-system'),
  order: 80,
  size: 'large',
  icon: SETTINGS_ICON,
  run: () => shell.openSettings(),
})

/** 24×24 太阳/月亮图标：主题下拉的图标，颜色跟随按钮态。 */
const THEME_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  'stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="4"/>' +
  '<path d="M12 2v2M12 20v2M2 12h2M20 12h2' +
  'M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/></svg>'

/**
 * 「主题」：文件 → 系统里的下拉入口（与「设置」同一组，小按钮，第二列）。
 *
 * 设置页里也有同一个下拉（`bio.theme` 分区，外壳自带）；这里再给一个
 * 免开设置的一步入口，因为"白天/晚上"是高频切换。选中值显示在按钮文字上：
 * 下拉命令的 `title` 只是没有选中时的兜底，实际显示的是 `options` 里匹配
 * `selected()` 的 label，所以切换后要 `shell.ribbon.refresh()` 重算。
 */
api.registerRibbonCommand({
  id: 'bio.file.theme',
  kind: 'dropdown',
  title: () => t('settings.theme'),
  tab: 'file',
  group: 'system',
  groupLabel: () => t('host.ribbon.group-system'),
  order: 101,
  size: 'small',
  icon: THEME_ICON,
  options: () => [
    { value: 'dark', label: t('settings.theme.dark') },
    { value: 'light', label: t('settings.theme.light') },
    { value: 'system', label: t('settings.theme.system') },
  ],
  selected: () => shell.theme.preference,
  select: (value) => {
    if (!isThemePreference(value)) return
    const name =
      value === 'dark'
        ? t('settings.theme.dark')
        : value === 'light'
          ? t('settings.theme.light')
          : t('settings.theme.system')
    shell.theme.set(value)
    shell.ribbon.refresh()
    shell.notify(t('theme.changed', { name }))
  },
})

/**
 * 「新建」：在「打开」之前（order 5）的大按钮。
 *
 * 放在宿主而不是工作台插件：创建项目是文件系统 + 工作区列表操作，工作台插件
 * 的所有权里没有这些端点；对话框与目录浏览由 `new-project.js` 提供（纯逻辑
 * 有 Node 测试，DOM 层由真机验收覆盖）。
 */
api.registerRibbonCommand({
  id: 'bio.file.new-project',
  title: () => t('host.ribbon.new-project'),
  tab: 'file',
  group: 'file',
  groupLabel: () => t('host.ribbon.group-file'),
  order: 5,
  size: 'large',
  icon: NEW_PROJECT_ICON,
  run: () => openNewProjectDialog({ api, shell }),
})

// 应用级设置（平台约定与插件配置两类的后者由 /api/settings 驱动）
shell.registerSettingsSection(modelSettings)
// 工作区根目录：多根命名空间是宿主能力（文件管理器 / 新建项目 / 左栏列表共用）。
shell.registerSettingsSection(
  createWorkspaceRootsSection({ injectStylesOnce: api.injectStylesOnce }),
)
// 插件管理：宿主级能力（看清单 + 启用/禁用），与按插件 schema 派生的
// 「插件配置」分区是两件事——配置改参数，管理改**装不装**；三个入口
// 单独归入左侧「插件管理」组。组内市场先于「专业套件」「插件管理」展示
// （order 80）：先发现/安装，再启用/禁用。
shell.registerSettingsSection(createPluginMarketSection())
shell.registerSettingsSection(createSuiteManagerSection())
shell.registerSettingsSection(createPluginManagerSection())

// 版本与更新（Phase 1）：只在检测到新版本时在状态栏显示轻量入口，无更新时不占状态栏。
let updateBadgeHandle = null
const syncUpdateBadge = (data) => {
  const available = data?.hasUpdate === true && typeof data?.latestVersion === 'string'
  if (available) {
    if (updateBadgeHandle !== null) {
      updateBadgeHandle()
      updateBadgeHandle = null
    }
    const latest = data.latestVersion
    updateBadgeHandle = shell.registerStatusItem({
      id: 'bio.system.update-badge',
      commandId: 'bio.system.updates',
      text: () => t('host.update.available', { latest }),
      title: () => t('host.update.title', { latest }),
      order: 890,
      onClick: () => shell.openSettings('bio.system.updates'),
    })
  } else if (updateBadgeHandle !== null) {
    updateBadgeHandle()
    updateBadgeHandle = null
  }
}

shell.registerSettingsSection(createPythonSandboxSection())
shell.registerSettingsSection(createUpdatesSection({ onStatusChange: syncUpdateBadge }))
const hostDesktopUpdater = globalThis.__BIO_HOST__?.desktopUpdater
if (hostDesktopUpdater !== undefined && typeof hostDesktopUpdater.getState === 'function') {
  // 桌面端由主进程 desktopUpdater 接管版本检查与状态栏角标，不再请求 /api/system/update（npm）（ADR-0083 P1-1）。
  hostDesktopUpdater.onState?.((data) => {
    if (data) syncUpdateBadge(data)
  })
  hostDesktopUpdater
    .getState()
    .then((data) => {
      if (data) syncUpdateBadge(data)
    })
    .catch(() => {
      // 忽略首次读取失败，不影响工作台启动。
    })
} else {
  fetch('/api/system/update')
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      if (data) syncUpdateBadge(data)
    })
    .catch(() => {
      // 离线或禁用检查时静默忽略，不影响工作台主流程。
    })
}
createPluginSettingsSections()
  .load()
  .then((sections) => {
    for (const section of sections) shell.registerSettingsSection(section)
  })
  .catch((error) =>
    shell.notify(t('host.notify.settings-load-failed', { message: error.message }), 'error'),
  )

/**
 * 首屏工作区的决定（含"上次成功打开的工作区"恢复）。
 *
 * 决策本体在 `struct-workspace-open.js` 的 {@link resolveStartupWorkspace}
 * （纯逻辑 + 注入 fetch，单测覆盖）。这里只做 host 的脏活：
 *  - 读工作区列表（URL 失效 id 的兜底与无记录时的默认项）；
 *  - 恢复成功时把 id 写进 `params`：**结构插件只从 `?workspace=` 选工作区**，
 *    不同步它，插件会自己去打开列表第一项，画布与工作台就此错开；
 *  - 失败时把可读原因告诉用户（记录已由决策本体清掉）。
 *
 * 读不到工作区列表时仍返回 `{ workspaceId: null }`：视口 / 插件会自己尝试
 * 加载，工作台面板显示"未打开文档"的原因——不抛错阻塞整个应用装配。
 *
 * @param {any} profile `/api/profile` 响应体（判定是否装配了结构工作台）
 * @returns {Promise<{
 *   source: 'url' | 'stored' | 'first' | 'none',
 *   workspaceId: string | null,
 *   prefetched: Promise<unknown> | null,
 *   fallbackId: string | null,
 *   failure: { workspaceId: string, reason: string } | null,
 * }>}
 */
async function resolveInitialWorkspace(profile) {
  try {
    const response = await fetch('/api/workspaces')
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const payload = await response.json()
    const workspaces = Array.isArray(payload?.workspaces) ? payload.workspaces : []
    const decision = await resolveStartupWorkspace({
      urlWorkspace: params.get('workspace'),
      storedId: readLastWorkspace(),
      profile,
      workspaces,
    })
    if (decision.source === 'stored' && decision.workspaceId !== null) {
      // 与插件同一份选择：它只读 URL 的 `?workspace=`。
      params.set('workspace', decision.workspaceId)
    }
    if (decision.failure !== null) {
      shell.notify(
        t('host.workspace.previous-failed', {
          workspaceId: decision.failure.workspaceId,
          reason: decision.failure.reason,
        }),
        'error',
      )
    }
    return decision
  } catch (error) {
    shell.notify(t('host.workspace.list-load-failed', { message: error.message }), 'error')
    return {
      source: 'none',
      workspaceId: null,
      prefetched: null,
      fallbackId: null,
      failure: null,
    }
  }
}

/** 结构工作台的当前工作区 id（求解桥接要用它给 `/api/solve` 定位）。 */
const currentWorkspace = { id: null }

/**
 * 结构工作台当前文档是否有**未保存修改**（`● 未保存` 标记的镜像）。
 *
 * 切换专业会关闭项目，所以这是客户端二次确认的依据。只有结构 profile 有
 * 这套判定（见下面的 `setUnsaved`）；其它 profile 保持 false——CAD 的编辑
 * 状态在 CAD 插件自己的命令栈里，本任务不改它的契约。
 */
let documentDirty = false

/**
 * 工作台「求解」/ F5 的**宿主桥接**：`POST /api/solve`。
 *
 * 为什么由宿主提供而不是客户端插件自己 fetch：
 *
 *  - `/api/solve` 是**演示宿主的端点**（服务端另一侧；插件只认 `source.run`）；
 *  - 求解结果必须同时到达**两处**：工作台面板（优先把响应直接登记进本地
 *    快照，旧宿主才回退 `source.reload()`）和 3D 视口（它的位移/反力来自
 *    同一响应）。视口插件与工作台插件互不依赖，所以这里把响应原样广播成
 *    `bio:struct-solved`，视口 store 直接落地——**不再为刷新视口求解第二次**。
 *
 * 失败时抛出的 Error 带**服务端原文**（422 的 `error` 是"构件 #7 的截面不存在"
 * 这类可操作原因）；调用方（分析命令）原样显示，不改写。
 */
/**
 * 求解落地前的本地跟踪（宿主可选能力）。
 *
 * 浏览器里 `source.beginSolveTracking` 会暂时抑制 SSE `result-changed` 触发的
 * 整份快照重读；求解响应本身带回完整结果，直接登记即可。旧数据源没有这组
 * 方法时返回 false，仍走原来的 `source.reload()`。
 */
function beginLocalSolveTracking(source) {
  if (source === null || typeof source !== 'object') return false
  if (typeof source.beginSolveTracking !== 'function') return false
  try {
    source.beginSolveTracking()
    return true
  } catch (error) {
    console.warn('[bio] 启动本地求解跟踪失败', error)
    return false
  }
}

function endLocalSolveTracking(source) {
  if (source === null || typeof source !== 'object') return
  if (typeof source.endSolveTracking !== 'function') return
  try {
    source.endSolveTracking()
  } catch (error) {
    console.warn('[bio] 结束本地求解跟踪失败', error)
  }
}

/**
 * 把求解响应登记进工作台快照；不能登记时回退到整份快照重读。
 *
 * 成功登记返回 true（调用方不再 `reload()`）。返回 false 表示旧宿主 / 响应
 * 缺字段 / 快照不可用，此时才走旧的网络重读路径。
 */
async function applyLocalSolveResultOrReload(source, payload) {
  if (source !== null && typeof source === 'object' && typeof source.acceptSolveResult === 'function') {
    try {
      if (source.acceptSolveResult(payload) === true) return true
    } catch (error) {
      console.warn('[bio] 本地登记求解结果失败，回退整份快照重读', error)
    }
  }
  if (source !== null && typeof source === 'object' && typeof source.reload === 'function') {
    try {
      await source.reload()
    } catch (error) {
      // 求解已经成功；快照重读失败不改变求解结论。
      console.error('[bio] 求解后重读工作台快照失败', error)
    }
  }
  return false
}

async function runWorkbenchSolveInner(options = {}) {
  // 「选择工况求解…」走批量 caseNames（空数组也原样发送，让服务端显式拒绝，
  // 不能退化成"全部"）；「运行选中工况」/ 工况树右键「运行此工况」走单条
  // caseName（前置由服务端编排层自动纳入，ADR-0024 §2）。空字符串 / 非字符串
  // caseName 一律按"全部工况"处理。
  const caseName =
    options !== null && typeof options === 'object' && typeof options.caseName === 'string'
      ? options.caseName
      : undefined
  const caseNames =
    options !== null && typeof options === 'object' && Array.isArray(options.caseNames)
      ? options.caseNames
      : undefined
  let response
  try {
    response = await fetch('/api/solve', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      // 不传 workspace 时服务端用工作台当前文档；传了也只是把工作区归属写回会话。
      body: JSON.stringify({
        ...(currentWorkspace.id === null ? {} : { workspace: currentWorkspace.id }),
        ...(caseName === undefined || caseName === '' ? {} : { caseName }),
        ...(caseNames === undefined ? {} : { caseNames }),
      }),
    })
  } catch (error) {
    throw new Error(
      t('host.solve.request-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
    )
  }
  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  if (!response.ok) {
    const message =
      typeof payload?.error === 'string' && payload.error !== ''
        ? payload.error
        : t('host.solve.http-failed', { status: response.status })
    throw new Error(message)
  }
  if (
    payload === null ||
    typeof payload !== 'object' ||
    payload.cases === null ||
    typeof payload.cases !== 'object' ||
    Array.isArray(payload.cases)
  ) {
    throw new Error(t('host.solve.missing-cases'))
  }
  // 先给视口、再刷新面板：两条通道都拿到**同一份**响应，不会出现"面板算完了、
  // 画布还在上一版"。
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent('bio:struct-solved', { detail: payload }))
  }
  return payload
}

/** 旧的非流式求解入口：统一包一层本地结果落地与求解跟踪。 */
async function runWorkbenchSolve(source, options = {}) {
  const tracked = beginLocalSolveTracking(source)
  try {
    const payload = await runWorkbenchSolveInner(options)
    await applyLocalSolveResultOrReload(source, payload)
    return payload
  } finally {
    if (tracked) endLocalSolveTracking(source)
  }
}

/**
 * 求解流桥接（P93/P9）：`POST /api/solve/stream` → NDJSON。
 *
 * 与 `runWorkbenchSolve` **同一份请求体 / 同一份结果落地**，区别只是日志：
 * 服务端边算边写 `{type:'log'}`，这里通过 `options.onLog` 逐条交给求解模态。
 * `options.onStart` 收到首行的 `solveId`（取消按钮据此调用
 * `source.cancelSolve`）。
 *
 * 失败时抛出的 Error 保留服务端原文与 `code`：
 *  - `stream-unsupported`：宿主还没有这个端点（调用方可回退旧 `run`）；
 *  - `solve-cancelled`：用户在对话框点了取消（不是失败）。
 */
async function runWorkbenchSolveStreamInner(options = {}) {
  const caseName =
    options !== null && typeof options === 'object' && typeof options.caseName === 'string'
      ? options.caseName
      : undefined
  const caseNames =
    options !== null && typeof options === 'object' && Array.isArray(options.caseNames)
      ? options.caseNames
      : undefined
  const onLog =
    options !== null && typeof options === 'object' && typeof options.onLog === 'function'
      ? options.onLog
      : undefined
  const onStart =
    options !== null && typeof options === 'object' && typeof options.onStart === 'function'
      ? options.onStart
      : undefined
  let payload
  try {
    payload = await runSolveStream({
      url: '/api/solve/stream',
      body: {
        ...(currentWorkspace.id === null ? {} : { workspace: currentWorkspace.id }),
        ...(caseName === undefined || caseName === '' ? {} : { caseName }),
        ...(caseNames === undefined ? {} : { caseNames }),
      },
      ...(onLog === undefined ? {} : { onLog }),
      ...(onStart === undefined ? {} : { onStart }),
      ...(options !== null && typeof options === 'object' && options.signal !== undefined
        ? { signal: options.signal }
        : {}),
    })
  } catch (error) {
    if (error instanceof Error) throw error
    throw new Error(String(error))
  }
  if (
    payload === null ||
    typeof payload !== 'object' ||
    payload.cases === null ||
    typeof payload.cases !== 'object' ||
    Array.isArray(payload.cases)
  ) {
    throw new Error(t('host.solve.stream-missing-cases'))
  }
  // 视口事件先发；工作台快照由外层包装直接登记（旧宿主回退整份重读）。
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent('bio:struct-solved', { detail: payload }))
  }
  return payload
}

/** 流式求解入口：与旧入口同一套本地结果落地；日志由 `options.onLog` 持续送出。 */
async function runWorkbenchSolveStream(source, options = {}) {
  const tracked = beginLocalSolveTracking(source)
  try {
    const payload = await runWorkbenchSolveStreamInner(options)
    await applyLocalSolveResultOrReload(source, payload)
    return payload
  } finally {
    if (tracked) endLocalSolveTracking(source)
  }
}

/**
 * 逐阶段求解桥接（P?）：`POST /api/solve/staged`。
 *
 * 阶段求解不能走 `/api/solve/stream`：后者按单工况/工况集合推进，遇到
 * staged-construction 工况会显式拒绝（阶段间状态与安装构形必须由内核一次
 * 推进）。本函数与普通求解走同一套结果落地：先派发 `bio:struct-solved` 给
 * 视口，再重读工作台快照；返回体里同时带 `stages`（阶段名）与默认 `caseName`
 * （最后一个阶段），供结果页的工况选择/默认展示。
 */
async function runWorkbenchSolveStagedInner() {
  let response
  try {
    response = await fetch('/api/solve/staged', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        ...(currentWorkspace.id === null ? {} : { workspace: currentWorkspace.id }),
      }),
    })
  } catch (error) {
    throw new Error(
      t('host.solve.staged-request-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
    )
  }
  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  if (!response.ok) {
    const message =
      typeof payload?.error === 'string' && payload.error !== ''
        ? payload.error
        : typeof payload?.error?.message === 'string' && payload.error.message !== ''
          ? payload.error.message
          : t('host.solve.staged-http-failed', { status: response.status })
    throw new Error(message)
  }
  if (
    payload === null ||
    typeof payload !== 'object' ||
    payload.cases === null ||
    typeof payload.cases !== 'object' ||
    Array.isArray(payload.cases)
  ) {
    throw new Error(t('host.solve.staged-missing-cases'))
  }
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent('bio:struct-solved', { detail: payload }))
  }
  return payload
}

/** 逐阶段求解入口：阶段结果也由求解响应直接登记，避免再拉整份快照。 */
async function runWorkbenchSolveStaged(source) {
  const tracked = beginLocalSolveTracking(source)
  try {
    const payload = await runWorkbenchSolveStagedInner()
    await applyLocalSolveResultOrReload(source, payload)
    return payload
  } finally {
    if (tracked) endLocalSolveTracking(source)
  }
}

/**
 * 把求解桥接挂到工作台数据源上（客户端插件按 `source.run` / `source.runStream` 找入口）。
 *
 * 只在数据源**没有**同名方法时挂：别的宿主/后续桥接版本若已提供，以它为准。
 */
function attachSolveBridge(structWorkbench) {
  let attached = false
  if (typeof structWorkbench.run !== 'function') {
    Object.defineProperty(structWorkbench, 'run', {
      enumerable: true,
      configurable: true,
      writable: false,
      value: (options) => runWorkbenchSolve(structWorkbench, options),
    })
    attached = true
  }
  if (typeof structWorkbench.runStream !== 'function') {
    Object.defineProperty(structWorkbench, 'runStream', {
      enumerable: true,
      configurable: true,
      writable: false,
      value: (options) => runWorkbenchSolveStream(structWorkbench, options),
    })
    attached = true
  }
  // 取消（P9）：服务端按 solveId terminate worker。单独挂一个方法而不是塞进
  // runStream 的返回值，是因为取消可能发生在 runStream 的 Promise 还没结算时。
  if (typeof structWorkbench.cancelSolve !== 'function') {
    Object.defineProperty(structWorkbench, 'cancelSolve', {
      enumerable: true,
      configurable: true,
      writable: false,
      value: (solveId) => cancelSolveRequest({ solveId }),
    })
    attached = true
  }
  if (typeof structWorkbench.runStaged !== 'function') {
    Object.defineProperty(structWorkbench, 'runStaged', {
      enumerable: true,
      configurable: true,
      writable: false,
      value: () => runWorkbenchSolveStaged(structWorkbench),
    })
    attached = true
  }
  return attached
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
      injectStylesOnce(
        'bio-demo-web.workbench-banner',
        '#bio-workbench-banner{position:fixed;left:50%;bottom:52px;transform:translateX(-50%);z-index:40;' +
          'display:flex;align-items:center;gap:var(--bio-space-2);padding:var(--bio-space-2) var(--bio-space-3);' +
          'border-radius:var(--bio-radius-md);background:var(--bio-panel);border:1px solid var(--bio-warn);' +
          'color:var(--bio-warn);box-shadow:var(--bio-shadow-strong);font:12px system-ui,sans-serif;max-width:70vw}' +
          '#bio-workbench-banner .bio-banner-dismiss{border:0;background:transparent;color:inherit;' +
          'cursor:pointer;font-size:14px;line-height:1;padding:0 var(--bio-space-1)}',
      )
      node = document.createElement('div')
      node.id = 'bio-workbench-banner'
      node.setAttribute('role', 'status')
      const textNode = document.createElement('span')
      const dismiss = document.createElement('button')
      dismiss.type = 'button'
      dismiss.className = 'bio-banner-dismiss'
      dismiss.textContent = '×'
      dismiss.setAttribute('aria-label', t('host.banner.close'))
      dismiss.addEventListener('click', () => {
        node?.remove()
        node = null
      })
      node.append(textNode, dismiss)
      node._textNode = textNode
      document.body.append(node)
    }
    node._textNode.textContent = text
  }
}

/**
 * F5 → 求解。
 *
 * 用「点击功能区那条命令」而不是在宿主里重写一遍求解逻辑：命令自己管 busy
 * 重入、状态栏文案与错误显示；按钮被禁用（求解中 / 同 id 占位还没删）时
 * 点击本来就不会执行，正是"求解中忽略"的落点。
 *
 * 模块从 `/plugins/<id>/` 取：客户端插件目录由宿主静态下发，`shortcuts.js`
 * 与插件入口同一个目录，不新增打包步骤。绑定失败要**说出来**（没有 F5 是
 * 可感知的能力缺失）。
 */
async function bindF5SolveShortcut() {
  let shortcuts
  try {
    shortcuts = await import('/plugins/bio-plugin-struct-workbench/shortcuts.js')
  } catch (error) {
    shell.notify(t('host.shortcut.f5-bind-failed', { message: error.message }), 'error')
    return false
  }
  const { bindSolveShortcut, isCommandDisabled, SOLVE_COMMAND_ID } = shortcuts
  if (typeof bindSolveShortcut !== 'function' || typeof SOLVE_COMMAND_ID !== 'string') {
    shell.notify(t('host.shortcut.f5-bad-export'), 'error')
    return false
  }
  bindSolveShortcut({
    target: window,
    run: () => {
      const button = document.querySelector(`[data-command="${SOLVE_COMMAND_ID}"]`)
      if (button === null) {
        shell.notify(t('host.shortcut.no-solve-command'), 'error')
        return
      }
      // 按钮 click() 会走功能区自己的可用性判定（禁用时不执行命令）。
      button.click()
    },
    // 求解中按钮的 aria-disabled 就是界面真相：此时 F5 被忽略（但页面不刷新）。
    isRunning: () => isCommandDisabled(document, SOLVE_COMMAND_ID),
  })
  return true
}

/**
 * Ctrl+S / Ctrl+Shift+S / Ctrl+O → 文件页命令。
 *
 * 与 F5 同一个原则：快捷键**点击功能区那条命令**，不在这里重写保存/打开逻辑
 * （命令自己管 busy、状态栏与错误文案）。三个键位与 F5、Ctrl+Z 互斥，两组
 * 监听器各管各的键（见 `shortcuts.js` 文件头）。
 *
 * 绑定失败要**说出来**：没有保存快捷键是可感知的能力缺失，不能静默。
 */
async function bindFileShortcutKeys() {
  let shortcuts
  try {
    shortcuts = await import('/plugins/bio-plugin-struct-workbench/shortcuts.js')
  } catch (error) {
    shell.notify(t('host.shortcut.file-bind-failed', { message: error.message }), 'error')
    return false
  }
  const { bindFileShortcuts, FILE_COMMAND_IDS } = shortcuts
  if (typeof bindFileShortcuts !== 'function' || FILE_COMMAND_IDS === undefined) {
    shell.notify(t('host.shortcut.file-bad-export'), 'error')
    return false
  }
  try {
    bindFileShortcuts({
      target: window,
      runCommand: (commandId) => {
        const button = document.querySelector(`[data-command="${commandId}"]`)
        if (button === null) {
          shell.notify(t('host.shortcut.no-command', { commandId }), 'error')
          return
        }
        // 按钮 click() 会走功能区自己的可用性判定；命令内部再兜 try/catch。
        button.click()
      },
    })
  } catch (error) {
    shell.notify(t('host.shortcut.file-bind-failed', { message: error.message }), 'error')
    return false
  }
  return true
}

/* ── 切换专业（受控 profile 切换，方案 A）────────────────────────── */

/**
 * 24×24 双向箭头：表达"换一套专业环境"，与设置齿轮同一套描边风格。
 */
const PROFILE_SWITCH_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  'stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 8h13M14 5l3 3-3 3M20 16H7M10 13l-3 3 3 3"/></svg>'

/** 切换中的界面状态：命令禁用 + 文案「正在切换…」，防连点。 */
const profileSwitchState = { switching: false }

/**
 * 「切换专业」对话框：列出全部 profile（名称 + 当前标记）。
 *
 * 为什么用对话框而不是下拉：一次切换会重载整页，需要先把后果（关闭项目、
 * 丢失未保存修改、新 profile 的装配内容）说清楚；下拉的"选了就生效"在
 * 这种不可逆操作上太轻。
 *
 * @param {{ api: object, shell: object, profile: object }} options
 */
function openProfileSwitchDialog({ api, shell, profile }) {
  if (profileSwitchState.switching) return
  let handle
  try {
    handle = api.openDialog({
      id: 'bio.profile.switch',
      title: t('host.profile.title'),
      // 720（wide 档）：5 个专业（含 BIM）排得下一行；620 时第 5 个会换行。
      width: 720,
      // 不写死高度：专业数会随套件增加（BIM 是第 5 个），固定 278 会把第二行
      // 裁掉一半——用户只看到图标、看不到"BIM 查看"文字。高度交给内容。
      modal: true,
    })
  } catch (error) {
    api.notify(t('host.profile.open-failed', { message: error.message }), 'error')
    return
  }
  const body = handle.body
  const doc = body.ownerDocument ?? document
  body.textContent = ''
  body.style.cssText =
    'flex:1 1 auto;min-height:0;display:flex;flex-direction:column;gap:10px;' +
    'padding:14px;overflow:auto'
  const el = (tag, text, css = '') => {
    const node = doc.createElement(tag)
    if (text !== undefined) node.textContent = text
    if (css !== '') node.style.cssText = css
    return node
  }

  body.append(
    el(
      'div',
      t('host.profile.description'),
      'font:12px/1.6 system-ui,sans-serif;color:var(--bio-muted)',
    ),
  )

  const list = el(
    'div',
    undefined,
    'display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px',
  )
  list.className = 'bio-profile-switch-list'
  body.append(list)

  const status = el(
    'div',
    undefined,
    'min-height:18px;font:12px/1.5 system-ui,sans-serif;color:var(--bio-muted)',
  )
  status.className = 'bio-profile-switch-status'
  status.setAttribute('role', 'status')
  body.append(status)

  const rows = Array.isArray(profile.availableProfiles) ? profile.availableProfiles : []
  const currentId = profile.profile?.id
  const buttons = []

  const setBusy = (busy) => {
    for (const button of buttons) {
      // 当前专业本来就不可点；切换中所有行都锁住，避免连点/并发切换。
      button.disabled = busy || button.dataset.profileId === currentId
    }
  }

  async function performProfileSwitch(profileId) {
    if (profileSwitchState.switching) return
    // 二次确认只针对"真的可能丢东西"的情况：状态栏的 `● 未保存` 同源标记。
    if (documentDirty) {
      // P155：统一消息对话框（模态、深色主题、红色主操作），不再用浏览器原生 confirm。
      const confirmed = await confirmDialog({
        title: t('host.profile.title'),
        message: t('host.profile.unsaved-confirm'),
        detail: t('host.profile.confirm-detail'),
        confirmLabel: t('host.profile.confirm-ok'),
        cancelLabel: t('host.profile.confirm-cancel'),
        tone: 'danger',
      })
      if (!confirmed) {
        status.textContent = t('host.profile.cancelled')
        return
      }
    }
    profileSwitchState.switching = true
    setBusy(true)
    status.textContent = t('host.profile.switching')
    shell.ribbon.refresh()
    let response
    try {
      response = await fetch('/api/profile/switch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // 客户端已经做过未保存确认；服务端的 confirm 是同一事实的显式表达
        // （服务端不知道浏览器里的未保存标记，只以 confirm 为准）。
        body: JSON.stringify({ profileId, confirm: true }),
      })
    } catch (error) {
      const message = t('host.profile.request-failed', {
        message: error instanceof Error ? error.message : String(error),
      })
      status.textContent = message
      profileSwitchState.switching = false
      setBusy(false)
      shell.ribbon.refresh()
      // P155：切换失败会让界面停在"看起来切换了、其实没有"的中间态，
      // 只写状态行容易被忽略；用统一消息对话框把原因与下一步说清楚。
      await alertDialog({
        title: t('host.profile.failed-title'),
        message,
        detail: t('host.profile.failed-detail'),
      })
      return
    }
    let payload = null
    try {
      payload = await response.json()
    } catch {
      payload = null
    }
    if (!response.ok) {
      const fromError =
        typeof payload?.error?.message === 'string' && payload.error.message !== ''
          ? payload.error.message
          : typeof payload?.error === 'string' && payload.error !== ''
            ? payload.error
            : ''
      const message =
        fromError === '' ? t('host.profile.http-failed', { status: response.status }) : fromError
      // 服务端 message 是可操作原文（例如"正在切换/需要确认/装配失败原因"），
      // 原样显示，不在客户端改写成笼统的"切换失败"。
      status.textContent = message
      profileSwitchState.switching = false
      setBusy(false)
      shell.ribbon.refresh()
      // P155：同上——失败要阻断，交给统一消息对话框。
      await alertDialog({
        title: t('host.profile.failed-title'),
        message,
        detail: t('host.profile.failed-detail-simple'),
      })
      return
    }

    status.textContent = t('host.profile.success')
    // **整页重载到根路径**：保留旧 `?workspace=` 会让新 profile 下可能 404
    // （cad-only 没有结构夹具）。旧界面/旧插件实例由浏览器整页卸载丢弃，
    // 这正是产品行为（不做原地热切换）。
    window.location.replace('/')
  }

  /*
   * P302：四个专业做成 Ribbon 风格的大按钮，**同一行并排**。
   *
   * 视觉语义按用户要求反转：当前按钮用强调色实心（亮），未选中用控件底色
   * （暗）。颜色全部走 `--bio-*` token，浅色主题下自动变成"浅底/深强调"，
   * 不再出现旧实现写死的深色块。图标是内联 SVG（`currentColor` 跟随按钮态），
   * 与功能区大按钮同一套"图标在上、文字在下"的排法。
   */
  const PROFILE_GLYPHS = {
    'cad-only':
      '<path d="M4 5h16v14H4z"/><path d="M8 9h8M8 13h5"/><path d="M16 11l2 2-2 2"/>',
    modeling:
      '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
    'arch-scheme':
      '<path d="M4 21V8l8-5 8 5v13"/><path d="M9 21v-7h6v7"/><path d="M8 11h2M14 11h2"/>',
    struct:
      '<path d="M4 4h16v16H4z"/><path d="M4 10h16M10 4v16M16 4v16M4 16h16"/>',
    // BIM：三层叠板 + 竖线，表达"建筑信息模型"（不是几何建模的立方体）。
    bim:
      '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 12l9 5 9-5"/><path d="M3 16l9 5 9-5"/>',
  }
  const glyphFor = (id) =>
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.5" stroke-linecap="round" ' +
    'stroke-linejoin="round" aria-hidden="true">' +
    (PROFILE_GLYPHS[id] ?? PROFILE_GLYPHS.modeling) +
    '</svg>'

  for (const item of rows) {
    const current = item.id === currentId
    const displayName = localizeConfigText(item.name)
    const row = el(
      'button',
      undefined,
      'display:flex;flex-direction:column;align-items:center;justify-content:center;' +
        'gap:8px;height:84px;min-width:0;padding:8px 6px;box-sizing:border-box;' +
        'border:1px solid ' +
        (current ? 'var(--bio-accent)' : 'var(--bio-line)') +
        ';border-radius:var(--bio-radius-md);background:' +
        (current ? 'var(--bio-accent)' : 'var(--bio-control-bg)') +
        ';color:' +
        (current ? 'var(--bio-on-accent)' : 'var(--bio-text-dim)') +
        ';font:13px/1.2 system-ui,sans-serif;text-align:center;cursor:' +
        (current ? 'default' : 'pointer'),
    )
    row.type = 'button'
    row.className = current
      ? 'bio-profile-switch-row is-current'
      : 'bio-profile-switch-row'
    row.dataset.profileId = item.id
    row.title = current
      ? t('host.profile.current')
      : t('host.profile.switch-to', { name: displayName })
    row.disabled = current
    row.setAttribute('aria-pressed', current ? 'true' : 'false')
    if (current) row.setAttribute('aria-current', 'true')
    const icon = el('span', undefined, 'display:flex;align-items:center;justify-content:center')
    icon.innerHTML = glyphFor(item.id)
    const label = el(
      'span',
      displayName,
      'max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' +
        (current ? 'font-weight:600' : ''),
    )
    row.append(icon, label)
    row.addEventListener('click', () => {
      if (current) return
      void performProfileSwitch(item.id)
    })
    buttons.push(row)
    list.append(row)
  }

  const footer = el('div', undefined, 'display:flex;justify-content:flex-end')
  const cancel = el(
    'button',
    t('host.profile.cancel'),
    'height:26px;padding:0 14px;font:12px system-ui,sans-serif',
  )
  cancel.type = 'button'
  cancel.className = 'bio-profile-switch-cancel'
  cancel.addEventListener('click', () => handle.close())
  footer.append(cancel)
  handle.footer.append(footer)
}

/**
 * 注册「文件 → 系统 → 切换套件」（仅当可用 profile 多于一个）。
 *
 * 系统组里设置是唯一的大按钮；切换套件和主题用小按钮、放在第二列。
 *
 * 为什么由宿主注册而不是插件：切换是**装配层**的能力（ADR-0012），不属于
 * 任何专业插件；cad-only 下也要有入口，而那时没有任何专业插件被装进来。
 */
function registerProfileSwitchCommand({ api, shell, profile }) {
  api.registerRibbonCommand({
    id: 'bio.profile.switch',
    title: () =>
      profileSwitchState.switching ? t('host.profile.switching') : t('host.profile.command-title'),
    tab: 'file',
    group: 'system',
    groupLabel: () => t('host.profile.group-system'),
    order: 90,
    size: 'small',
    icon: PROFILE_SWITCH_ICON,
    enabled: () => !profileSwitchState.switching,
    disabledReason: () => t('host.profile.command-disabled'),
    run: () => openProfileSwitchDialog({ api, shell, profile }),
  })
}

/** 读取 profile 并加载客户端插件。 */
async function assemble() {
  const response = await fetch('/api/profile')
  if (!response.ok) {
    throw new Error(t('host.profile.read-failed', { status: response.status }))
  }
  const profile = await response.json()

  // 插件装配前把 profile 挂到 facade：CAD 用它决定是否注册自己的功能区页签。
  api.profile = profile

  // AI 槽是外壳**常驻**的 38px 输入条（见 bio-ui 的 slotVisible 注释），不会因为
  // 没有 AI 插件自动消失。只有 ai 能力为 false 时才显式隐藏（例如插件 override
  // 把 AI 禁用了）：否则界面会留一个点了没反应的输入框（看起来像 AI 插件坏了）。
  if (profile.capabilities?.ai !== true) shell.setSlotVisible('ai', false)

  const profileName = localizeConfigText(profile.profile.name)
  const subtitle = document.querySelector('.bio-rail-subtitle')
  if (subtitle) subtitle.textContent = `Building-in-One · ${profileName}`
  document.title = `BiO · ${profileName}`

  // 切换专业的入口：只要服务端给出多于一个 profile 就注册。放在能力分支之外
  // ——cad-only 下没有结构工作台，但同样需要切回结构的入口。
  if (Array.isArray(profile.availableProfiles) && profile.availableProfiles.length > 1) {
    registerProfileSwitchCommand({ api, shell, profile })
  }

  // 结构工作台的数据源：**应用宿主负责桥接**（ADR-0017 §十：编排服务不含 UI）。
  //
  // 客户端插件按 structWorkbench → structAnalysis → globalThis 找源；这里明确用
  // 第一条（专为浏览器扩展预留的槽位），不挂全局变量，也不复用服务面方法名。
  // 首屏快照读完再装载面板：否则面板会先画一帧"尚未载入"再闪一下。
  let opener = null
  /**
   * 结构工作台的持久横幅；首屏恢复失败也要用它（"上次工作区已失效"必须一直
   * 留在用户眼前，toast 几秒就没了）。没有结构工作台时保持空函数。
   */
  let showWorkbenchBanner = () => {}
  /**
   * 把服务端首屏/刷新后的锁态补发给跨包镜像（P104）。
   *
   * 工作台 store 从快照同步锁时**静默**（不发 `bio:struct-lock-changed`，避免
   * 把"读快照"当成"锁动作"再回写服务端）。但视口只监听那条窗口事件，所以由
   * 宿主在插件 apply 完成后补发一次；没有这个函数，刷新页面后界面说"已锁定"、
   * 画布却以为可以编辑。
   */
  let broadcastInitialLock = () => {}
  /** 结构 profile 下与宿主 open 并行的插件装载 promise；其它 profile 为 null。 */
  let pluginsLoaded = null
  /**
   * 首屏 `/api/state` 预取：`{ workspaceId, promise }`；宿主 open 与视口共用
   * **同一次请求**。只服务第一次装载：宿主与视口各取一次后释放；切到别的
   * 工作区也立即释放（切回来必须重新读，不能拿旧几何）。
   */
  let initialGeometry = null
  const initialGeometryConsumers = new Set()
  /**
   * 取首屏预取；`consumer` 用来判断两个消费者是否都拿到了。
   *
   * 为什么不在插件装载完成时就清空：插件 apply 只是**排队**了
   * `loadWorkspaces().then(openWorkspace)`，真正的取用发生在一次网络之后；
   * 过早清空会让视口退化成自己再发一次 `/api/state`（预取就白做了）。
   *
   * @param {string} workspaceId
   * @param {'host'|'viewport'} consumer
   * @returns {Promise<unknown> | null}
   */
  const takeInitialGeometry = (workspaceId, consumer) => {
    if (initialGeometry === null || initialGeometry.workspaceId !== workspaceId) return null
    const pending = initialGeometry.promise
    initialGeometryConsumers.add(consumer)
    // 两个消费者都拿到后释放：几何对象可能几 MB，不留一整个会话。
    if (initialGeometryConsumers.has('host') && initialGeometryConsumers.has('viewport')) {
      initialGeometry = null
    }
    return pending
  }
  if (profile.capabilities?.structAnalysis === true) {
    const structWorkbench = createHttpStructWorkbenchSource()
    // facade 的契约是「插件只依赖这些」；structWorkbench 是宿主对它的显式扩展。
    api.structWorkbench = structWorkbench
    // 「分析 → 求解」/ F5 的入口：客户端插件按 `source.run` 找它（见 analysis-commands）。
    attachSolveBridge(structWorkbench)

    /**
     * 模型锁的**界面镜像**：插件是权威状态，宿主只读事件。
     *
     * 用途只有两处：状态栏一句持久提示；Ctrl+Z 在锁定时不调 `undo()`。
     * 状态由工作台插件维护，宿主不反过来写。
     */
    let modelLocked = false
    window.addEventListener('bio:struct-lock-changed', (event) => {
      modelLocked = event?.detail?.locked === true
      publishStatus()
    })

    /**
     * 从数据源快照校准宿主镜像（P104）。
     *
     * 首屏、刷新、切工作区、AI/脚本改锁后都会走到这里：`source.locked` 是
     * `/api/struct/state.locked` 的只读镜像。变化时广播一次
     * `bio:struct-lock-changed`，视口据此维护自己的锁镜像。
     *
     * 为什么宿主来广播、而不是 store.refresh 自己发：快照同步是**校准**，
     * store 里若发事件，语义上等于"发生了一次锁切换"，容易被误当成动作回声。
     * 视口的跨包镜像由宿主统一补一次，职责清楚（与 `bio:struct-workbench-opened`
     * 同一分工）。
     *
     * @param {{force?: boolean}} [options] `force`：值没变也补发（插件刚 apply
     *   完、可能错过首屏那次广播时用）。
     */
    const syncLockMirror = (options = {}) => {
      const locked = structWorkbench.locked === true
      const changed = locked !== modelLocked
      modelLocked = locked
      if (!changed && options.force !== true) return
      try {
        if (typeof CustomEvent === 'function') {
          window.dispatchEvent(
            new CustomEvent('bio:struct-lock-changed', { detail: { locked } }),
          )
        }
      } catch (error) {
        // 广播失败不影响状态栏：宿主自己的镜像已经更新。
        console.warn('[bio-demo] 广播模型锁镜像失败', error)
      }
      publishStatus()
    }
    broadcastInitialLock = () => {
      // 插件 apply 后才补发：视口必须已经装上镜像监听器。
      syncLockMirror({ force: structWorkbench.locked === true })
    }

    // ── Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z：撤销 / 重做 ──────────────────
    //
    // 历史是**服务端权威**的（快照式双栈，见 src/struct-undo.ts）：宿主只发
    // 一次 POST /api/struct/undo|redo，成功后桥接层 `reload()` 快照并广播
    // `bio:document-replaced`，面板、视口、结果状态一起回到那一步。
    //
    // 快捷键矩阵（与常见编辑器一致）：
    //  - Ctrl+Z / Cmd+Z：撤销；
    //  - Ctrl+Y / Cmd+Y：重做；
    //  - Ctrl+Shift+Z / Cmd+Shift+Z：重做（mac / Linux 习惯）。
    //
    // 只在焦点不在输入控件时接管：对话框里的 Ctrl+Z 必须留给输入框
    // （用户想撤的是刚改的跨度，不是整份模型）。
    const isEditableTarget = (target) => {
      if (!(target instanceof HTMLElement)) return false
      const tag = target.tagName
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
    }
    /**
     * 执行一次历史命令（快捷键与功能区走同一条路径，避免两套提示文案）。
     *
     * 锁定期间不发请求：锁是客户端会话态，服务端不知道；给一句可读原因
     * （含解锁路径），与服务端 `model-locked` 拒绝的文案同一口径。
     */
    const runHistory = (direction) => {
      const method = direction === 'undo' ? 'undo' : 'redo'
      if (typeof structWorkbench[method] !== 'function') return
      if (modelLocked) {
        api.notify(t('status.modelLocked'), 'info')
        return
      }
      structWorkbench[method]().then(
        (result) => {
          if (result?.ok === true) {
            const fallback = direction === 'undo' ? t('status.undo') : t('status.redo')
            const label =
              typeof result.label === 'string' && result.label.trim() !== ''
                ? result.label.trim()
                : fallback
            api.notify(
              direction === 'undo'
                ? t('status.undo.done', { label })
                : t('status.redo.done', { label }),
              'info',
            )
          } else if (typeof result?.error?.message === 'string' && result.error.message !== '') {
            // "没有可撤销的操作" / 锁定等也要让用户看见：不响应与失败是两件事。
            api.notify(result.error.message, 'info')
          }
        },
        (error) =>
          api.notify(
            t(direction === 'undo' ? 'status.undoFailed' : 'status.redoFailed', {
              message: error instanceof Error ? error.message : String(error),
            }),
            'error',
          ),
      )
    }
    window.addEventListener('keydown', (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      if (typeof event.key !== 'string') return
      const key = event.key.toLowerCase()
      const isUndo = key === 'z' && !event.shiftKey
      const isRedo = (key === 'z' && event.shiftKey) || (key === 'y' && !event.shiftKey)
      if (!isUndo && !isRedo) return
      if (isEditableTarget(event.target)) return
      event.preventDefault()
      runHistory(isUndo ? 'undo' : 'redo')
    })

    // ── 状态栏：工作台摘要 + 「● 未保存」 ────────────────────────────
    //
    // 结构 profile 下**状态栏由工作台状态主导**（见 selectStatusText 的注释），
    // 但刚发生的命令结果（"已保存 xxx"/"导出失败：…"）比摘要更具体，给它一个
    // 短优先窗口；"只能编辑"永远优先——那是挡住求解入口的事实，不能被盖掉。
    //
    // 「● 未保存」是**最小版**，判定用两条互补信号（都不猜内容差异的全部）：
    //
    //  1. `struct/document-changed` 的 `invalidated` 非空 = 派生依赖图被改到
    //     （改构件/荷载/支座/截面 → `member:5` / `result` …）；求解内部走的
    //     `open()` 与宿主重读快照发的是空数组，不会被误标成"编辑"；
    //  2. 空数组时再看**轻量签名**（guid/名称/nextId/各集合条数）：新增材料、
    //     截面、工况这类"只改文档、不改派生"的操作，工作台的失效面同样是空的
    //     （已实测），但 nextId/集合条数会变。
    //
    // 两个信号都没变 → 不动标记。宿主打开/切换工作区、文件命令打开/导入/
    // 另存为成功后 → 清除并重置签名（"刚打开一份文档"不是未保存修改）；
    // 保存成功后由文件命令广播 bio:document-saved 清除。
    //
    // **不做关窗拦截**：浏览器不允许页面自定义关窗确认，只做可见标记。
    // 已知局限（如实写在验收清单里）：只改了个别数值、而该值不参与派生、
    // 也不改集合条数的极少数编辑（例如未被引用的材料参数、组合系数）不会
    // 点亮标记——要做到"任何修改"必须由服务端提供变更序号/命令栈摘要，
    // 客户端拿现有快照无法可靠判断。
    let unsaved = false
    const UNSAVED_TEXT = () => t('host.status.unsaved')
    let workbenchStatusText = ''
    let pluginStatusText = ''
    let pluginStatusAt = 0
    let pluginStatusTimer = null
    let lastPublishedStatus = ''
    /**
     * 视口/命令写的"求解 N ms"摘要不是**命令反馈**，而是与工作台状态重复的
     * 一份子集：工作台状态同样带耗时，还多出提示数与派生指纹。若让它占用
     * 6 秒优先窗口，状态栏会长期只剩耗时、丢掉提示数（审计条目 ① 要求
     * "耗时 + 提示数"）。所以求解摘要一律让位给工作台状态；工作台状态
     * 不存在（没装工作台）时才显示它。
     */
    // 中文与英文状态都要识别：插件文案随 locale 变，摘要判定不能只认中文。
    const SOLVE_SUMMARY = /^(?:(?:逐阶段)?求解 .* ms|(?:Staged solve|Solved in) .* ms)$/
    const isEditOnlyStatus = (status) =>
      status.startsWith(t('status.editOnly')) || status.startsWith('Edit only')
    const publishStatus = () => {
      const solveSummary = SOLVE_SUMMARY.test(pluginStatusText)
      const commandFresh =
        pluginStatusText !== '' && !solveSummary && Date.now() - pluginStatusAt < 6000
      const text =
        commandFresh && !isEditOnlyStatus(workbenchStatusText)
          ? pluginStatusText
          : selectStatusText(pluginStatusText, workbenchStatusText)
      const marked = unsaved ? `${UNSAVED_TEXT()}${text === '' ? '' : ` · ${text}`}` : text
      // 锁定**不写**状态栏文字：锁状态由状态栏最左侧的按钮本身表达（文案在
      // 「锁定/解锁」之间切换、锁定时变红）。用户裁决：有这个按钮就不需要
      // 对应的文字状态说明；这里只保留「● 未保存」与求解/操作回执。
      if (marked !== '' || lastPublishedStatus !== '') {
        shell.setStatus(marked)
        lastPublishedStatus = marked
      }
    }
    api.setStatus = (text) => {
      pluginStatusText = typeof text === 'string' ? text : ''
      pluginStatusAt = Date.now()
      if (pluginStatusTimer !== null) {
        clearTimeout(pluginStatusTimer)
        pluginStatusTimer = null
      }
      if (pluginStatusText !== '' && !SOLVE_SUMMARY.test(pluginStatusText)) {
        pluginStatusTimer = setTimeout(() => {
          pluginStatusTimer = null
          publishStatus()
        }, 6050)
      }
      publishStatus()
    }
    /** 只在值变化时重写状态栏：每条 document-changed 都重写会闪。 */
    const setUnsaved = (value) => {
      const next = value === true
      // 切换专业的确认依据：与状态栏「● 未保存」同源，不再单独猜一遍内容差异。
      documentDirty = next
      if (next === unsaved) return
      unsaved = next
      publishStatus()
    }
    /**
     * 文档的轻量签名：只读 O(1) 个标量/长度，不序列化整份文档。
     *
     * 覆盖"增删实体 / 改文档名 / 换 guid"；值修改靠事件里的 `invalidated`。
     * 读不到文档返回 `undefined`（不猜，也不把"不知道"当成"没变"）。
     */
    const documentSignature = () => {
      try {
        const document = structWorkbench.document()
        if (document === null || document === undefined) return undefined
        const count = (value) => (Array.isArray(value) ? value.length : -1)
        // ADR-0057：支座是节点属性，没有 supports 数组。这里数"带支座的节点数"
        // 让"改支座"也进入文档签名（否则保存状态会误判为干净）。
        const supportCount = (joints) =>
          Array.isArray(joints) ? joints.reduce((total, joint) => total + (joint && joint.support ? 1 : 0), 0) : -1
        return [
          String(document.guid ?? ''),
          typeof document.name === 'string' ? document.name : '',
          Number.isInteger(document.nextId) ? document.nextId : -1,
          count(document.members),
          count(document.frameSections),
          count(document.surfaceSections),
          count(document.materials),
          count(document.groups),
          supportCount(document.joints),
          count(document.links),
          count(document.patterns),
          count(document.loadCases),
          count(document.loadCombinations),
          count(document.documentStages),
          // M2：轴线是一等文档集合（ADR-0070），但既不改派生、也不进其它计数——
          // 不数它的话「加一条轴线」这类编辑不会点亮「● 未保存」。
          count(document.axes),
        ].join('|')
      } catch {
        return undefined
      }
    }
    /** 已保存/已打开的文档签名基线；`undefined` = 还没有基线（下一事件建基线）。 */
    let cleanSignature
    /**
     * "文档刚刚变成干净状态"：清标记并重建基线。
     *
     * 打开/保存后必须重建：否则随后到达的打开事件（SSE + 宿主 reload）会与
     * 旧基线比较，把"换了文档"误标成"未保存修改"。
     */
    const markClean = () => {
      cleanSignature = documentSignature()
      setUnsaved(false)
    }
    // 文件命令的"保存/打开成功"事件（file-commands.js 广播）。
    // 为什么用窗口事件：与 bio:document-replaced 同一约定，不扩大 ClientPluginApi。
    window.addEventListener('bio:document-saved', () => markClean())
    window.addEventListener('bio:document-opened', () => markClean())
    // 生成/撤销是**整份替换**：内容确实变了、且不在磁盘上。SSE 正常时上面的
    // 签名比较已经标过，这条只作事件通道异常时的保险。
    window.addEventListener('bio:document-replaced', () => setUnsaved(true))

    // 打开工作区的顺序与时序全部在这个模块里（含失败/只读状态的处理）。
    showWorkbenchBanner = createWorkbenchBanner()
    opener = createWorkspaceOpener({
      source: structWorkbench,
      notify: api.notify,
      // 不直接写外壳：先记成"工作台状态"，再由 publishStatus 决定谁占状态栏。
      setStatus: (text) => {
        workbenchStatusText = typeof text === 'string' ? text : ''
        publishStatus()
      },
      showBanner: showWorkbenchBanner,
      // 文档已交给工作台（在树快照重读之前）：通知视口重读同一份文档的只读
      // 快照。宿主不直接 import 插件模块，走窗口事件（与 `bio:struct-solved`
      // 同一约定）。**只读**，不会触发求解。
      onWorkbenchOpened: () => {
        if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
          window.dispatchEvent(new CustomEvent('bio:struct-workbench-opened'))
        }
      },
      // 首屏预取（见下方 `initialGeometry`）：宿主读 projectDocument 不再发
      // 第二个 /api/state；预取还没就绪/换了工作区时返回 null，走正常请求。
      prefetchedState: (workspaceId) => takeInitialGeometry(workspaceId, 'host'),
    })
    // 状态栏跟着工作台快照走：派生指纹 / 求解耗时 / 提示数 / 只能编辑。
    // 两条事件都覆盖：document-changed 负责"换了/改了文档"，result-changed 负责
    // "算完了"——只订阅一条会让状态栏停在上一次求解上。
    //
    // 功能区命令的 enabled()/disabledReason() 也依赖这两类状态（例如"删除荷载"
    // 要求选中对象、"结果表"要求已有结果）。平台在这里统一 refresh()，插件只管
    // 提供判定函数——插件不需要、也拿不到 shell.ribbon。
    structWorkbench.on(STRUCT_EVENT_NAMES.documentChanged, (payload) => {
      // 快照已装好：先校准锁镜像（刷新页面 / 切工作区后服务端锁态由这里回到界面），
      // 再算未保存标记与状态栏。
      syncLockMirror()
      const signature = documentSignature()
      if (signature !== undefined) {
        // 第一次拿到文档时只建基线：载入不是修改。
        const changed = cleanSignature !== undefined && signature !== cleanSignature
        const effects = documentChangeEffects(payload, changed)
        if (effects.dirty) {
          setUnsaved(true)
          // 文档真的变了 → 视口绘制数据（节点/构件/支座/荷载/连接）可能已变，通知
          // 它重拉 `/api/state`。不能只靠各编辑命令自己广播：移动/旋转/复制/阵列/
          // 镜像/跨内集中力打断等入口漏一条，画布就停在旧几何上（用户已报告）。
          // 但也不能无条件刷新：求解后的**上锁**也会发 document-changed（锁是会话
          // 状态、几何没变）；服务端批量写只改荷载 / 工况 / 组合时还会标
          // `geometryChanged:false`。这两种都只需刷新文档快照，不该重拉 3.5 MB 的
          // `/api/state` 并把结果视图打回原始构架。
          if (effects.needsGeometryRefresh) {
            try {
              window.dispatchEvent(new CustomEvent('bio:struct-geometry-changed'))
            } catch {
              // 自定义事件不可用（极旧宿主）时不影响文档事件本身的处理。
            }
          }
        }
        // 事件之后基线跟着走：同一份文档的后续事件靠它判断"这次到底变没变"。
        // 注意不能顺手把标记清掉——编辑后签名会变，但下一次 reload 不该清除。
        cleanSignature = signature
      }
      opener.reportStatus()
      // **延后一拍**再刷新功能区：同一事件还有工作台插件的订阅者，它在
      // `store.refresh()` 里更新 `state.history` 等判定字段；宿主的回调注册得
      // 更早、先执行，此时直接 refresh 会让 enabled() 读到上一帧状态（撤销 /
      // 重做按钮亮不亮要等下一次事件才对）。微任务在所有同步订阅者之后运行。
      queueMicrotask(() => shell.ribbon.refresh())
    })
    structWorkbench.on(STRUCT_EVENT_NAMES.resultChanged, () => {
      opener.reportStatus()
      queueMicrotask(() => shell.ribbon.refresh())
    })
    // 语言切换后状态栏文字也要重算：`describeWorkbenchStatus()` 用的是 `t()`，
    // 但状态文本是打开/求解时写进去的一次性字符串，不重算就停在旧语言。
    subscribeLocale(() => {
      opener.reportStatus()
      shell.ribbon.refresh()
    })

    try {
      await structWorkbench.ready()
    } catch (error) {
      // 数据源仍挂在那里：面板会显示读取失败的原因，而不是假装没有数据。
      shell.notify(t('host.workspace.snapshot-load-failed', { message: error.message }), 'error')
    }

    // 首屏：宿主打开默认工作区与**装载客户端插件**并行。
    //
    // 为什么现在可以并行：打开工作区不再自动求解（用户裁决），插件的
    // `openWorkspace()` 只是只读 `/api/state` 画几何；画布不必再等宿主把文档
    // 交给工作台、再重读一遍树快照。墙钟上于是是"画布几何先到、树随后"，
    // 而不是旧的"树先出来、3D 后来、再等一次求解"。
    //
    // 仍有一条硬约束不变：**工作区切换的插件处理器**必须落在宿主 open 之后
    // （见下面的 `onWorkspaceChange` 包装）——切换时工作台 `open()` 是换文档，
    // 处理器先跑会把新工作区读成旧文档。
    const initialDecision = await resolveInitialWorkspace(profile)
    const initialWorkspaceId = initialDecision.workspaceId
    if (initialWorkspaceId !== null) currentWorkspace.id = initialWorkspaceId

    /**
     * 首屏几何**预取**：与宿主 open 同时发出 `/api/state`。
     *
     * 为什么要宿主来发：客户端插件模块（含 three）装载要几秒，等插件 `apply()`
     * 再发 `/api/state`，几何请求会落到树快照之后——"并行加载"就只剩代码结构
     * 上的并行。宿主先发、插件装载后复用同一个 promise，请求在 open 一开始就
     * 并发；服务端 25ms 在飞去重窗口因此只构建一次。
     *
     * 宿主 open 与视口（插件首屏）**共用同一个 promise**：只发一次请求。
     * 只服务首屏，两个消费者各取一次后释放；切换工作区仍由插件的
     * `openWorkspace` 自己读（那时宿主 open 已先把文档换成新工作区）。
     */
    if (initialWorkspaceId !== null) {
      // 恢复上次工作区时，探针已经读过同一个 `/api/state`：直接复用它的响应，
      // 不再发第二次请求。其它来源（URL / 默认第一项）照旧在这里预取。
      const promise =
        initialDecision.prefetched ??
        fetch(`/api/state?workspace=${encodeURIComponent(initialWorkspaceId)}`)
          .then((response) => (response.ok ? response.json() : null))
          // 预取失败不是打开失败：两个消费者都会回落到自己 fetch。
          .catch(() => null)
      initialGeometry = { workspaceId: initialWorkspaceId, promise }
      // facade 的契约是「插件只依赖这些」；这个键与 structWorkbench 同一性质：
      // 宿主对 api 的显式扩展，插件用 `typeof` 判断，没有就自己读。
      api.structInitialGeometry = (workspaceId) => takeInitialGeometry(workspaceId, 'viewport')
    }

    const registerWorkspaceHandler = api.onWorkspaceChange
    /**
     * 首屏正在进行的那次宿主 open（没有初始工作区时为 null）。
     *
     * 首屏并行时，插件的首屏 `loadWorkspaces → selectWorkspace` 可能触发
     * `onWorkspaceChange`（当 `?workspace=` 不是列表第一项）。那时宿主已经
     * 在为同一个工作区 open：复用同一个 promise，不再发第二次
     * `/api/state` + `/api/struct/open`。
     */
    let initialOpen = null
    api.onWorkspaceChange = (handler) =>
      registerWorkspaceHandler((workspace) => {
        currentWorkspace.id = workspace.id
        // 换到别的工作区后首屏预取作废：不能拿旧工作区的几何去开新文档。
        if (workspace.id !== initialWorkspaceId) initialGeometry = null
        const opening =
          initialOpen !== null && workspace.id === initialWorkspaceId
            ? initialOpen
            : opener.open(workspace.id)
        opening.then(
          (result) => {
            // 成功打开才记录：记录的含义是"上次成功打开的工作区"，失败不写。
            if (result?.opened === true) rememberLastWorkspace(workspace.id)
            // 切换工作区 = 换文档：旧文档的"未保存"不再适用（旧内容也回不去了）。
            markClean()
            try {
              handler(workspace)
            } catch (error) {
              console.error('[bio] 工作区切换处理器失败', error)
            }
          },
          () => {
            markClean()
            try {
              handler(workspace)
            } catch (error) {
              console.error('[bio] 工作区切换处理器失败', error)
            }
          },
        )
      })

    initialOpen = initialWorkspaceId === null ? null : opener.open(initialWorkspaceId)
    // 与宿主 open 同时开始：插件的首屏 openWorkspace（只读几何）与树的打开
    // 互不阻塞。`selectWorkspace` 触发的重复打开由 store 的"同一工作区已打开"
    // 抑制与上面的 initialOpen 复用挡掉。
    //
    // 这里**不**再把插件之间拆成并发链：实测（loadavg 22、space-truss）拆链会
    // 把工作台插件推迟——树就绪 9.4–13.0 s → 15.2–18.3 s，画布只快 0–1 s；
    // 顺序装载树 8.1–9.7 s、画布 14.3–15.6 s。并行只放在"宿主 open ↔ 插件
    // 装载"这一层，收益确定且不伤树。
    pluginsLoaded = loadClientPlugins(api, profile.clientModules ?? [])

    if (initialOpen !== null) {
      const initialResult = await initialOpen
      // 打开一份文档不是"未保存修改"：首屏/切换期间产生的 document-changed
      // （SSE 的打开事件 + 宿主 reload）在这里统一清掉。
      markClean()
      // 首屏 open 完成后就不再复用这个 promise：否则用户以后从别的专业/工作区
      // 切回"首屏工作区"时，onWorkspaceChange 会拿到一个**早已 resolve** 的
      // promise，宿主不再真正 open，文档停在上一个工作区。复用只对首屏并发
      // 那一次有意义（见上面 initialOpen 的注释）。
      initialOpen = null
      if (initialResult?.opened === true) {
        // 首屏成功打开（URL / 上次记录 / 默认第一项）同样计入"上次工作区"。
        // 恢复失败后的回退不记（见下面 failure 分支）：否则刚清掉的记录又被
        // 默认值写回去，用户会以为恢复"成功"了。
        if (initialDecision.failure === null) rememberLastWorkspace(initialWorkspaceId)
      } else if (initialDecision.source === 'stored') {
        // 探针能读、但工作台打开失败（文档内容坏了等）：记录同样不可信，清掉。
        clearLastWorkspace()
        const reason =
          initialResult?.readError ?? initialResult?.openError ?? t('host.startup.workspace-unknown')
        shell.notify(
          t('host.startup.workspace-failed', {
            workspaceId: initialWorkspaceId,
            reason,
          }),
          'error',
        )
        showWorkbenchBanner(
          t('host.startup.workspace-banner', {
            workspaceId: initialWorkspaceId,
            reason,
          }),
        )
      }
    }
    if (initialDecision.failure !== null) {
      // 探针阶段就失败（工作区不存在 / 文档缺）：记录已清，界面回退到默认项。
      // 持久横幅给出可读原因——这正是"请打开工作区"的落点。
      const { workspaceId, reason } = initialDecision.failure
      const fallback = initialDecision.workspaceId
      const separator = String(getLocale()).toLowerCase().startsWith('en') ? ' ' : ''
      showWorkbenchBanner(
        t('host.startup.workspace-banner-failure', { workspaceId, reason }) +
          separator +
          (fallback === null
            ? t('host.startup.workspace-banner-no-fallback')
            : t('host.startup.workspace-banner-fallback', { fallback })),
      )
    }
  }

  // 结构 profile：插件装载与宿主 open 并行，这里只是在收尾（不额外等待宿主，
  // 面板自己会从快照刷新）。其它 profile：现在才装载（没有可并行的东西）。
  const result = await (pluginsLoaded ?? loadClientPlugins(api, profile.clientModules ?? []))

  // 插件 apply 完成：把首屏锁态补发给视口镜像（见 broadcastInitialLock）。
  // 放在这里而不是首屏 document-changed 里，是因为那时视口插件可能还没装配。
  broadcastInitialLock()

  if (opener !== null) {
    // F5 绑在插件装配之后：按钮已经注册出来，`isRunning` 才能读到它的状态。
    await bindF5SolveShortcut()
    // 文件快捷键同理：Ctrl+S / Ctrl+Shift+S / Ctrl+O 都要点得到已注册的按钮。
    await bindFileShortcutKeys()
    // 工作台状态比"能力清单"更该占着状态栏：它每秒都可能变（求解/提示/只能编辑），
    // 而能力在启动后就是常量。
    opener.reportStatus()
  }

  // 加载失败要如实报告：一个插件炸了不该让整个应用白屏，
  // 但也不能悄悄少一块界面。
  for (const failure of result.failed) {
    shell.notify(
      t('host.plugin.client-load-failed', { id: failure.id, reason: failure.reason }),
      'error',
    )
    console.error('[bio] 客户端插件加载失败', failure)
  }
  // 失败信息也要持久留在界面上：toast 会消失，而"少了半块界面"不该消失
  if (result.failed.length > 0) {
    const banner = document.createElement('div')
    banner.style.cssText =
      'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:50;' +
      'padding:var(--bio-space-2) var(--bio-space-3);border-radius:var(--bio-radius-md);background:var(--bio-panel);border:1px solid var(--bio-error);' +
      'color:var(--bio-error-text);box-shadow:var(--bio-shadow-strong);font:12px system-ui,sans-serif;max-width:70vw'
    banner.textContent =
      t('host.plugin.load-banner', {
        count: result.failed.length,
        items: result.failed
          .map((item) =>
            t('host.plugin.load-item', { id: item.id, reason: item.reason }),
          )
          .join(listSeparator()),
      })
    document.body.append(banner)
  }
  for (const item of profile.failed ?? []) {
    shell.notify(
      t('host.plugin.assemble-failed', { id: item.id, reason: item.reason }),
      'error',
    )
  }
  for (const item of profile.degraded ?? []) {
    shell.notify(
      t('host.plugin.degraded', { id: item.id, missing: item.missing.join(', ') }),
    )
  }

  return { profile, result }
}

/** 同步 URL 里的演示参数（面板切换、设置定位）。 */
function applyUrlParams() {
  const TAB_ALIASES = {
    draft: 'draft-viewport',
    layers: 'draft-layers',
    results: 'struct-workbench.results',
    viewport: 'bio-plugin-struct.viewport',
    tree: 'struct-workbench.model-tree',
    'case-tree': 'struct-workbench.case-tree',
    properties: 'struct-workbench.properties',
    tables: 'struct-workbench.tables',
    ai: 'bio-plugin-ai.assistant',
  }
  const tab = params.get('tab')
  if (tab !== null) {
    const panelId = TAB_ALIASES[tab] ?? tab
    try {
      shell.openPanel(panelId)
    } catch {
      // 旧别名 members / loads 指向已移除的面板，删除别名后 `tab` 会原样传给
      // `openPanel`。这类**不带点的短名**只可能来自旧分享链接，静默退回默认
      // 布局，不弹「没有面板」；真正的面板 id 带 `<plugin-id>.` 前缀，打错仍要报。
      if (tab.includes('.')) {
        shell.notify(t('host.panel.missing', { panelId }), 'error')
      }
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
    const message = t('host.startup.failed', { message: error.message })
    shell.notify(message, 'error')
    shell.setStatus(message)
  })

globalThis.bioDemo = { shell }
