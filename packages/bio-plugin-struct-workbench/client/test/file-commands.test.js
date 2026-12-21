/**
 * 「文件」页命令的单元测试（`node --test`，替身 client / 对话框 / 写盘）。
 *
 * 钉住的决策点：
 *
 *  1. 9 条命令的 id / tab / 分组 / order 与任务表一致；
 *  2. 打开：成功刷新面板并清「未保存」（窗口事件）；`analysisBlocked` 时把
 *     **issues 的 code/message** 显示出来并说"求解已禁用"；400 原样显示服务端文案；
 *  3. 保存：picker 可用时直接写盘；不可用时**明确提示"已改为下载"**；取消不算失败；
 *     409 的服务端 message 原样显示；
 *  4. 另存为：先校验，`ok=false` 时弹确认；复制文档换新 guid；写盘后让工作台打开副本；
 *  5. 导出：多工况弹下拉选择并带 `?case=`；模型 CSV 用下载；CSV 的 BOM 不被客户端改动；
 *  6. 库导入：材料库/截面库选择复用定义对话框的 `openLibrary` 入口；
 *  7. 畸形输入（坏 Content-Disposition、坏 issues、坏 cases）不抛异常。
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { setLocale, translate } from '../i18n.js'

/** 取按钮标题：R2 起标题是函数（切语言时 refresh 重新求值）。 */
const titleOf = (command) => (typeof command.title === 'function' ? command.title() : command.title)

import {
  caseNamesOf,
  copyDocumentWithNewGuid,
  createFileClient,
  createFileCommands,
  defaultDocumentFileName,
  DOCUMENT_MIME,
  downloadFile,
  encodeIfcGuid,
  fileNameFromContentDisposition,
  formatIssues,
  issueLines,
  messageOf,
  newDocumentGuid,
  pickJsonFile,
  readDocumentGuid,
  serverMessageFromBody,
  serverMessageOf,
  writeTextFile,
} from '../file-commands.js'
import plugin from '../index.js'
import { click, collectElements, createStubDocument } from './dom-stub.js'

/* ────────────────────────────── HTTP 替身 ────────────────────────────── */

/**
 * 一个 fetch Response 的最小子集：`ok/status/headers.get/json/text/arrayBuffer`。
 *
 * `text()` 特意模拟浏览器的 UTF-8 解码：**吃掉前导 BOM**（Encoding 标准）。
 * 这正是 CSV 必须走 `arrayBuffer()` 原始字节的原因——如果实现退回 `text()`，
 * 下面 BOM 的断言会失败。
 */
function makeResponse(payload, { status = 200, headers = {}, bytes } = {}) {
  const lower = Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  )
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload)
  const body = bytes ?? new TextEncoder().encode(raw)
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => lower[String(name).toLowerCase()] ?? null },
    json: async () => payload,
    text: async () => (raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw),
    arrayBuffer: async () => body,
  }
}

/** 按 URL 路由的 fetch 替身；未配置的 URL 直接抛（测试要发现漏配）。 */
function createFetch(routes) {
  const calls = []
  const fetch = async (url, options = {}) => {
    calls.push({ url, options })
    const route = routes[url]
    if (route === undefined) throw new Error(`测试没有配置请求：${url}`)
    return typeof route === 'function' ? route(url, options) : route
  }
  return { fetch, calls }
}

function tick() {
  return new Promise((resolve) => setImmediate(resolve))
}

/* ────────────────────────────── api / store 替身 ────────────────────────────── */

function createApi({ openDialog, fileIO } = {}) {
  const notifications = []
  const statuses = []
  return {
    notifications,
    statuses,
    api: {
      notify(message, kind = 'info') {
        notifications.push({ message, kind })
      },
      setStatus(text) {
        statuses.push(text)
      },
      ...(openDialog === undefined ? {} : { openDialog }),
      ...(fileIO === undefined ? {} : { fileIO }),
    },
  }
}

function createStore() {
  let refreshes = 0
  return {
    state: { document: null },
    get refreshes() {
      return refreshes
    },
    refresh() {
      refreshes += 1
    },
  }
}

/** 数据源替身：只关心 reload 是否被调用（打开/另存为后刷新面板）。 */
function createSource() {
  const calls = []
  return {
    calls,
    async reload() {
      calls.push('reload')
    },
  }
}

/* ────────────────────────────── 命令 client 替身 ────────────────────────────── */

const DEFAULT_DOCUMENT_TEXT = JSON.stringify(
  { formatVersion: 3, guid: 'GUID_OLD_1234567890abc', name: '门式刚架', members: [] },
  null,
  2,
)

function createClient(overrides = {}) {
  const calls = {
    open: [],
    openSource: [],
    validate: [],
    results: [],
    exportDxf: [],
    cases: 0,
    model: 0,
    workspaceSave: 0,
  }
  const client = {
    // 缺省：当前不是磁盘项目 → 命令走既有的 picker/下载回落（既有用例的前提）。
    async saveWorkspaceProject() {
      calls.workspaceSave += 1
      return { ok: true, saved: false, reason: 'not-workspace-project' }
    },
    async getDocument() {
      return { ok: true, text: DEFAULT_DOCUMENT_TEXT, fileName: '门式刚架.bio.json' }
    },
    async openDocument(text) {
      calls.open.push(text)
      return { ok: true, issues: [], analysisBlocked: false }
    },
    async openDocumentSource(source) {
      calls.openSource.push(source)
      return { ok: true, issues: [], analysisBlocked: false }
    },
    async validateDocument(text) {
      calls.validate.push(text)
      return { ok: true, valid: true, issues: [] }
    },
    async readCaseNames() {
      calls.cases += 1
      return { ok: true, names: ['恒载'] }
    },
    async exportResults(caseName) {
      calls.results.push(caseName)
      // 与服务端一致：CSV 是带 BOM 的原始字节（显式编码，证明命令层不重新编码）。
      return {
        ok: true,
        bytes: new TextEncoder().encode('\uFEFF# 位移'),
        fileName: 'm-results.csv',
      }
    },
    async exportModel() {
      calls.model += 1
      return {
        ok: true,
        bytes: new TextEncoder().encode('\uFEFF# 模型'),
        fileName: 'm.csv',
      }
    },
    async exportDxf(payload) {
      calls.exportDxf.push(payload)
      return {
        ok: true,
        filename: 'm.dxf',
        bytesBase64: globalThis.btoa('DXF!'),
        stats: { entities: 3, skipped: 1, byLayer: { FRAME: 3 } },
        layers: [{ name: 'FRAME', entities: 3, elevationM: 0 }],
        skipped: [{ code: 'solid-face-not-exported', count: 1, ids: [4], kind: 'solid', reason: '体块面' }],
        notes: [],
      }
    },
    ...overrides,
  }
  return { calls, client }
}

function createPicker({ text = DEFAULT_DOCUMENT_TEXT } = {}) {
  const picks = []
  return {
    picks,
    async pickFile() {
      picks.push('pick')
      return { name: '门式刚架.bio.json', text }
    },
  }
}

function createSaver(result = { mode: 'picker', pickerAvailable: true }) {
  const calls = []
  return {
    calls,
    async writeFile(options) {
      calls.push(options)
      return result
    },
  }
}

function createDownloader() {
  const calls = []
  return {
    calls,
    downloadFile(options) {
      calls.push(options)
    },
  }
}

/* ────────────────────────────── 套件工厂 ────────────────────────────── */

function buildHarness({
  apiHarness: providedApiHarness,
  client,
  pickFile,
  writeFile,
  downloadFile,
  makeGuid,
  source,
  store,
  dialogs,
  saveTarget,
} = {}) {
  const apiHarness = providedApiHarness ?? createApi()
  const clientHarness = client ?? createClient()
  const picker = pickFile ?? createPicker()
  const saver = writeFile ?? createSaver()
  const downloader = downloadFile ?? createDownloader()
  const controller = createFileCommands({
    api: apiHarness.api,
    source: source === undefined ? createSource() : source,
    store: store ?? createStore(),
    client: clientHarness.client,
    pickFile: (picker && typeof picker === 'function' ? picker : picker.pickFile).bind(picker),
    writeFile: (saver && typeof saver === 'function' ? saver : saver.writeFile).bind(saver),
    downloadFile: (downloader && typeof downloader === 'function'
      ? downloader
      : downloader.downloadFile
    ).bind(downloader),
    ...(makeGuid === undefined ? {} : { makeGuid }),
    ...(dialogs === undefined ? {} : { dialogs }),
    ...(saveTarget === undefined ? {} : { saveTarget }),
  })
  return { controller, apiHarness, clientHarness, saver, downloader, picker }
}

/* ────────────────────────────── 注册 ────────────────────────────── */

test('文件命令：12 条的 id / tab / 分组 / order 与任务表一致', () => {
  const { controller } = buildHarness()
  const expected = [
    ['struct.file.open', 'file', 10, 'workbench.file.open', 'small', 'workbench.group.file'],
    ['struct.file.save', 'file', 20, 'workbench.file.save', 'small', 'workbench.group.file'],
    ['struct.file.save-as', 'file', 30, 'workbench.file.saveAs', 'small', 'workbench.group.file'],
    ['struct.file.recent', 'file', 35, 'workbench.file.recent', 'small', 'workbench.group.file'],
    ['struct.file.import', 'import', 40, 'workbench.file.import', 'small', 'workbench.group.import'],
    ['struct.file.import-dxf', 'import', 45, 'workbench.file.importDxf', 'small', 'workbench.group.import'],
    ['struct.file.import-s2k', 'import', 47, 'workbench.file.importS2k', 'small', 'workbench.group.import'],
    ['struct.file.import-library', 'import', 50, 'workbench.file.importLibrary', 'small', 'workbench.group.import'],
    ['struct.file.export-results', 'export', 60, 'workbench.file.exportResults', 'small', 'workbench.group.export'],
    ['struct.file.export-dxf', 'export', 65, 'workbench.file.exportDxf', 'small', 'workbench.group.export'],
    ['struct.file.export-s2k', 'export', 67, 'workbench.file.exportS2k', 'small', 'workbench.group.export'],
    ['struct.file.export-model', 'export', 70, 'workbench.file.exportModel', 'small', 'workbench.group.export'],
  ]
  assert.equal(controller.commands.length, expected.length)
  const byId = new Map(controller.commands.map((command) => [command.id, command]))
  assert.equal(byId.size, expected.length)
  for (const [id, group, order, titleKey, size, groupLabelKey] of expected) {
    const command = byId.get(id)
    assert.ok(command !== undefined, `缺少命令 ${id}`)
    assert.equal(command.tab, 'file')
    assert.equal(command.group, group)
    // 组名从词条读，测试不硬编码语言。
    assert.equal(command.groupLabel(), translate('zh-CN', groupLabelKey))
    assert.equal(command.order, order)
    assert.equal(titleOf(command), translate('zh-CN', titleKey))
    assert.equal(command.size, size)
    assert.equal(typeof command.run, 'function')
    assert.equal(typeof command.icon, 'string')
    assert.match(command.icon, /^<svg /)
  }

  // 导入 / 导出是一对：导入箭头向下，导出箭头向上，不能共用同一张下载图标。
  const importDxf = byId.get('struct.file.import-dxf')
  const exportDxf = byId.get('struct.file.export-dxf')
  assert.match(importDxf.icon, /M12 3v12M7 10l5 5 5-5/u)
  assert.match(exportDxf.icon, /M12 15V3M7 8l5-5 5 5/u)
  assert.notEqual(importDxf.icon, exportDxf.icon)
})

test('插件装配：apply 把文件页 12 条命令注册进功能区（tab=file）', () => {
  const commands = new Map()
  const notifications = []
  const api = {
    registerPanel: () => () => {},
    registerRegionContribution: () => () => {},
    registerSettingsSection: () => () => {},
    registerRibbonCommand(command) {
      if (commands.has(command.id)) throw new Error(`重复 id：${command.id}`)
      commands.set(command.id, command)
      return () => commands.delete(command.id)
    },
    notify(message, kind = 'info') {
      notifications.push({ message, kind })
    },
    setStatus() {},
    setWorkspaces() {},
    onWorkspaceChange: () => () => {},
    openDialog() {
      throw new Error('本用例不打开对话框')
    },
    // 数据源只够 store.connect 走完（面板不挂 DOM，事件订阅可选）。
    structWorkbench: { document: () => ({ guid: 'G', members: [] }) },
  }
  const dispose = plugin.apply(api)
  assert.equal(typeof dispose, 'function')
  for (const id of [
    'struct.file.open',
    'struct.file.save',
    'struct.file.save-as',
    'struct.file.recent',
    'struct.file.import',
    'struct.file.import-dxf',
    'struct.file.import-s2k',
    'struct.file.import-library',
    'struct.file.export-results',
    'struct.file.export-dxf',
    'struct.file.export-s2k',
    'struct.file.export-model',
  ]) {
    assert.ok(commands.has(id), `插件装配后缺少 ${id}`)
    assert.equal(commands.get(id).tab, 'file')
    assert.equal(typeof commands.get(id).run, 'function')
  }
  dispose()
})

/* ────────────────────────────── 打开 ────────────────────────────── */

test('打开：成功时按文件文本打开、刷新数据源与面板', async () => {
  const store = createStore()
  const source = createSource()
  const { controller, apiHarness, clientHarness } = buildHarness({ store, source })
  assert.equal(await controller.open(), true)
  assert.deepEqual(clientHarness.calls.open, [DEFAULT_DOCUMENT_TEXT])
  assert.deepEqual(source.calls, ['reload'])
  assert.equal(store.refreshes, 1)
  assert.deepEqual(apiHarness.notifications, [
    { message: '已打开 门式刚架.bio.json', kind: 'info' },
  ])
  assert.match(apiHarness.statuses.at(-1), /^已打开 门式刚架\.bio\.json$/)
})

test('打开：analysisBlocked 为真时显示 issues（code/message）并提示"求解已禁用"', async () => {
  const client = createClient({
    async openDocument() {
      return {
        ok: true,
        analysisBlocked: true,
        issues: [
          { code: 'section-missing', message: '构件 #7 的截面不存在' },
          { code: 'material-missing', message: '构件 #7 的材料不存在' },
        ],
      }
    },
  })
  const { controller, apiHarness } = buildHarness({ client })
  assert.equal(await controller.open(), true)
  const last = apiHarness.notifications.at(-1)
  assert.equal(last.kind, 'error')
  assert.match(last.message, /section-missing: 构件 #7 的截面不存在/)
  assert.match(last.message, /material-missing: 构件 #7 的材料不存在/)
  assert.match(last.message, /求解已禁用/)
  assert.match(apiHarness.statuses.at(-1), /求解已禁用/)
  assert.match(apiHarness.statuses.at(-1), /2 条问题/)
})

test('打开：400 原样显示服务端 message（并附上 issues）', async () => {
  const message = 'format-version-unsupported: 不支持的文档格式版本 9（当前支持 1–3）'
  const client = createClient({
    async openDocument() {
      return {
        ok: false,
        status: 400,
        message,
        issues: [{ code: 'format-version-unsupported', message: '版本 9 太新' }],
      }
    },
  })
  const { controller, apiHarness } = buildHarness({ client })
  assert.equal(await controller.open(), false)
  const last = apiHarness.notifications.at(-1)
  assert.equal(last.kind, 'error')
  assert.equal(last.message, `${message}；format-version-unsupported: 版本 9 太新`)
  assert.equal(apiHarness.statuses.at(-1), `打开失败：${message}`)
})

test('打开：用户取消文件选择时不发请求、不报错', async () => {
  const { controller, apiHarness, clientHarness } = buildHarness({
    pickFile: async () => undefined,
  })
  assert.equal(await controller.open(), false)
  assert.deepEqual(clientHarness.calls.open, [])
  assert.deepEqual(apiHarness.notifications, [{ message: '已取消打开', kind: 'info' }])
})

test('打开：选择文件抛错时原样显示异常消息', async () => {
  const { controller, apiHarness } = buildHarness({
    pickFile: async () => {
      throw new Error('读取文件内容失败：NotReadableError')
    },
  })
  assert.equal(await controller.open(), false)
  assert.deepEqual(apiHarness.notifications, [
    { message: '读取文件内容失败：NotReadableError', kind: 'error' },
  ])
})

test('打开（M0）：api.fileIO 上传来源解码成文本，仍走 {document} 旧形态', async () => {
  const fileIO = {
    async pick(options) {
      assert.deepEqual(options.accept, '.json,application/json')
      assert.equal(options.allowPath, true)
      return {
        kind: 'upload',
        name: '门式刚架.bio.json',
        bytes: new TextEncoder().encode(DEFAULT_DOCUMENT_TEXT),
      }
    },
  }
  const apiHarness = createApi({ fileIO })
  const { controller, clientHarness, picker } = buildHarness({ apiHarness })
  assert.equal(await controller.open(), true)
  assert.deepEqual(clientHarness.calls.open, [DEFAULT_DOCUMENT_TEXT])
  assert.deepEqual(clientHarness.calls.openSource, [])
  assert.deepEqual(picker.picks, [], '有 fileIO 时不再调用旧 picker')
})

test('打开（M0）：api.fileIO 路径来源走 {source}，客户端不读文件', async () => {
  const fileIO = {
    async pick() {
      return { kind: 'path', name: '项目.bio.json', path: '/allowed/project.bio.json' }
    },
  }
  const apiHarness = createApi({ fileIO })
  const { controller, clientHarness } = buildHarness({ apiHarness })
  assert.equal(await controller.open(), true)
  assert.deepEqual(clientHarness.calls.open, [])
  assert.deepEqual(clientHarness.calls.openSource, [
    { kind: 'path', path: '/allowed/project.bio.json', name: '项目.bio.json' },
  ])
})

test('打开（M0）：api.fileIO.pick 返回 null = 用户取消，不发请求', async () => {
  const apiHarness = createApi({ fileIO: { async pick() { return null } } })
  const { controller, clientHarness, apiHarness: harness } = buildHarness({ apiHarness })
  assert.equal(await controller.open(), false)
  assert.deepEqual(clientHarness.calls.open, [])
  assert.deepEqual(clientHarness.calls.openSource, [])
  assert.deepEqual(harness.notifications, [{ message: '已取消打开', kind: 'info' }])
})

/* ────────────────────────────── 保存 ────────────────────────────── */

test('保存：picker 可用时直接写盘并提示"已保存到磁盘"', async () => {
  const saver = createSaver({ mode: 'picker', pickerAvailable: true })
  const downloader = createDownloader()
  const { controller, apiHarness } = buildHarness({ writeFile: saver, downloadFile: downloader })
  assert.equal(await controller.save(), true)
  assert.equal(saver.calls.length, 1)
  assert.equal(saver.calls[0].fileName, '门式刚架.bio.json')
  assert.equal(saver.calls[0].mime, DOCUMENT_MIME)
  assert.equal(saver.calls[0].text, DEFAULT_DOCUMENT_TEXT)
  assert.equal(downloader.calls.length, 0, '直接写盘成功时不该再下载')
  assert.deepEqual(apiHarness.notifications, [
    { message: '已保存到磁盘：门式刚架.bio.json', kind: 'info' },
  ])
})

test('保存：showSaveFilePicker 不可用时明确提示"已改为下载"', async () => {
  const saver = createSaver({ mode: 'download', pickerAvailable: false })
  const { controller, apiHarness } = buildHarness({ writeFile: saver })
  assert.equal(await controller.save(), true)
  const last = apiHarness.notifications.at(-1)
  assert.match(last.message, /showSaveFilePicker 不可用/)
  assert.match(last.message, /已改为下载/)
  assert.match(last.message, /门式刚架\.bio\.json/)
  assert.match(apiHarness.statuses.at(-1), /已改为下载/)
})

test('保存：直接写盘失败（非取消）回落下载并带上原因', async () => {
  const saver = createSaver({
    mode: 'download',
    pickerAvailable: true,
    reason: 'NotAllowedError: 需要用户手势',
  })
  const { controller, apiHarness } = buildHarness({ writeFile: saver })
  assert.equal(await controller.save(), true)
  const last = apiHarness.notifications.at(-1)
  assert.match(last.message, /直接写盘失败/)
  assert.match(last.message, /NotAllowedError: 需要用户手势/)
  assert.match(last.message, /已改为下载/)
})

test('保存：用户在原生对话框取消时不写盘、不下载、不算失败', async () => {
  const saver = createSaver({ mode: 'cancelled', pickerAvailable: true })
  const downloader = createDownloader()
  const { controller, apiHarness } = buildHarness({ writeFile: saver, downloadFile: downloader })
  assert.equal(await controller.save(), false)
  assert.equal(downloader.calls.length, 0)
  assert.equal(apiHarness.notifications.at(-1).kind, 'info')
  assert.match(apiHarness.notifications.at(-1).message, /已取消保存/)
})

test('保存：没有文档时 409 的服务端 message 原样显示', async () => {
  const message = '还没有打开文档，无法下载：请先打开一个工作区，或调用 POST /api/struct/document/open。'
  const client = createClient({
    async getDocument() {
      return { ok: false, status: 409, message }
    },
  })
  const saver = createSaver()
  const { controller, apiHarness } = buildHarness({ client, writeFile: saver })
  assert.equal(await controller.save(), false)
  assert.deepEqual(apiHarness.notifications, [{ message, kind: 'error' }])
  assert.equal(apiHarness.statuses.at(-1), `保存失败：${message}`)
  assert.equal(saver.calls.length, 0)
})

test('保存：磁盘项目 saved:true → 不取文档/不下载，状态「已保存到项目目录」', async () => {
  let getDocumentCalls = 0
  const client = createClient({
    async getDocument() {
      getDocumentCalls += 1
      return { ok: true, text: DEFAULT_DOCUMENT_TEXT, fileName: '门式刚架.bio.json' }
    },
    async saveWorkspaceProject() {
      return { ok: true, saved: true, path: '测试项目/project.json' }
    },
  })
  const saver = createSaver()
  const downloader = createDownloader()
  const { controller, apiHarness } = buildHarness({
    client,
    writeFile: saver,
    downloadFile: downloader,
  })
  assert.equal(await controller.save(), true)
  assert.equal(getDocumentCalls, 0, '已写回项目目录就不该再取 document.json')
  assert.equal(saver.calls.length, 0, '不该走浏览器写盘')
  assert.equal(downloader.calls.length, 0, '不该下载')
  assert.deepEqual(apiHarness.notifications, [
    { message: '已保存到项目目录：测试项目/project.json', kind: 'info' },
  ])
  assert.equal(apiHarness.statuses.at(-1), '已保存到项目目录')
})

test('保存：workspace/save 返回 saved:false → 回落既有 picker/下载路径', async () => {
  let savedCalls = 0
  const client = createClient({
    async saveWorkspaceProject() {
      savedCalls += 1
      return { ok: true, saved: false, reason: 'not-workspace-project' }
    },
  })
  const saver = createSaver({ mode: 'picker', pickerAvailable: true })
  const { controller, apiHarness } = buildHarness({ client, writeFile: saver })
  assert.equal(await controller.save(), true)
  assert.equal(savedCalls, 1, '先问一次 workspace/save')
  assert.equal(saver.calls.length, 1, '不是磁盘项目才走既有写盘')
  assert.equal(saver.calls[0].text, DEFAULT_DOCUMENT_TEXT)
  assert.match(apiHarness.notifications.at(-1).message, /已保存到磁盘/u)
})

test('保存：workspace/save 500 → 服务端 message 原样显示，不回落下载', async () => {
  const message = '保存到项目目录失败（测试项目/project.json）：EACCES: permission denied'
  const client = createClient({
    async saveWorkspaceProject() {
      return { ok: false, status: 500, message }
    },
  })
  const saver = createSaver()
  const downloader = createDownloader()
  const { controller, apiHarness } = buildHarness({ client, writeFile: saver, downloadFile: downloader })
  assert.equal(await controller.save(), false)
  assert.deepEqual(apiHarness.notifications, [{ message, kind: 'error' }])
  assert.equal(apiHarness.statuses.at(-1), `保存失败：${message}`)
  assert.equal(saver.calls.length, 0, '写盘失败不能静默改下载')
  assert.equal(downloader.calls.length, 0)
})

test('createFileClient.saveWorkspaceProject：saved:true 带 path；saved:false 带 reason', async () => {
  const saved = createFetch({
    '/api/workspace/save': makeResponse({ saved: true, path: '测试项目/project.json' }),
  })
  const client = createFileClient({ fetch: saved.fetch })
  assert.deepEqual(await client.saveWorkspaceProject(), {
    ok: true,
    saved: true,
    path: '测试项目/project.json',
  })
  assert.equal(saved.calls[0].options.method, 'POST')

  const skipped = createFetch({
    '/api/workspace/save': makeResponse({ saved: false, reason: 'not-workspace-project' }),
  })
  assert.deepEqual(await createFileClient({ fetch: skipped.fetch }).saveWorkspaceProject(), {
    ok: true,
    saved: false,
    reason: 'not-workspace-project',
  })
})

test('createFileClient.saveWorkspaceProject：500 取服务端 error.message；坏响应不猜成功', async () => {
  const failed = createFetch({
    '/api/workspace/save': makeResponse(
      { error: { code: 'workspace-project-save-failed', message: '磁盘已满' } },
      { status: 500 },
    ),
  })
  const failure = await createFileClient({ fetch: failed.fetch }).saveWorkspaceProject()
  assert.equal(failure.ok, false)
  assert.equal(failure.status, 500)
  assert.equal(failure.message, '磁盘已满')

  // 200 但不是 JSON 对象：不能猜成"不是磁盘项目"（那会静默走下载），明确报错。
  const malformed = createFetch({ '/api/workspace/save': makeResponse(null) })
  const bad = await createFileClient({ fetch: malformed.fetch }).saveWorkspaceProject()
  assert.equal(bad.ok, false)
  assert.match(bad.message, /响应格式不正确/u)

  // 200 + `{}`（缺 saved）按"不是磁盘项目"回落：端点旧版本/代理剥字段时下载
  // 一份是安全行为，但绝不能报成"已保存到项目目录"。
  const missing = createFetch({ '/api/workspace/save': makeResponse({}) })
  assert.deepEqual(await createFileClient({ fetch: missing.fetch }).saveWorkspaceProject(), {
    ok: true,
    saved: false,
    reason: '',
  })
})

/* ────────────────────────────── 另存为 ────────────────────────────── */

function createDialogHarness() {
  const doc = createStubDocument()
  const handles = []
  const openDialog = (options) => {
    const handle = {
      options,
      body: doc.createElement('div'),
      root: doc.createElement('div'),
      footer: doc.createElement('div'),
      close() {
        handle.closed = true
      },
    }
    handles.push(handle)
    return handle
  }
  return { doc, handles, openDialog }
}

function findByClass(root, className) {
  return collectElements(root, (element) => element.className.includes(className))[0]
}

test('另存为：先校验 → 校验通过则复制文档、换新 guid、写盘并让工作台打开副本', async () => {
  const dialog = createDialogHarness()
  const apiHarness = createApi({ openDialog: dialog.openDialog })
  const { controller, clientHarness, saver } = buildHarness({
    apiHarness,
    makeGuid: () => 'GUID_NEW_1234567890abc',
  })
  assert.equal(await controller.saveAs(), true)
  assert.equal(clientHarness.calls.validate.length, 1, '落盘前必须 POST /validate')
  assert.equal(clientHarness.calls.validate[0], DEFAULT_DOCUMENT_TEXT)
  assert.equal(saver.calls.length, 1)
  const written = JSON.parse(saver.calls[0].text)
  assert.equal(written.guid, 'GUID_NEW_1234567890abc', '另存为必须换新 guid')
  assert.equal(written.name, '门式刚架')
  assert.deepEqual(written.members, [])
  assert.equal(clientHarness.calls.open.length, 1, '写盘后让工作台切到副本')
  assert.equal(JSON.parse(clientHarness.calls.open[0]).guid, 'GUID_NEW_1234567890abc')
  assert.match(apiHarness.statuses.at(-1), /已另存为/)
  assert.ok(apiHarness.notifications.some((item) => /已另存为新文档/.test(item.message)))
})

test('另存为：校验 ok=false 时列出 issues 并等用户确认「仍然保存」', async () => {
  const dialog = createDialogHarness()
  const apiHarness = createApi({ openDialog: dialog.openDialog })
  const client = createClient({
    async validateDocument() {
      return {
        ok: true,
        valid: false,
        issues: [
          { code: 'member-orphan', message: '构件 #9 引用了不存在的截面' },
          { code: 'spring-bad', message: '支座弹簧刚度为负' },
        ],
      }
    },
  })
  const saver = createSaver({ mode: 'picker', pickerAvailable: true })
  const { controller, clientHarness } = buildHarness({
    apiHarness,
    client,
    writeFile: saver,
    makeGuid: () => 'GUID_NEW_1234567890abc',
  })
  const pending = controller.saveAs()
  await tick()
  assert.equal(dialog.handles.length, 1)
  assert.equal(dialog.handles[0].options.modal, false)
  const bodyText = dialog.handles[0].body.textContent
  assert.match(bodyText, /member-orphan: 构件 #9 引用了不存在的截面/)
  assert.match(bodyText, /spring-bad: 支座弹簧刚度为负/)
  assert.match(bodyText, /仍然保存/)

  click(findByClass(dialog.handles[0].body, 'bio-file-save-as-confirm'))
  assert.equal(await pending, true)
  assert.equal(saver.calls.length, 1)
  assert.equal(JSON.parse(saver.calls[0].text).guid, 'GUID_NEW_1234567890abc')
  assert.equal(clientHarness.calls.open.length, 1)
  assert.equal(dialog.handles[0].closed, true)
})

test('另存为：用户在校验确认框里取消 → 不写盘、不换 guid', async () => {
  const dialog = createDialogHarness()
  const apiHarness = createApi({ openDialog: dialog.openDialog })
  const client = createClient({
    async validateDocument() {
      return { ok: true, valid: false, issues: [{ code: 'x', message: '坏' }] }
    },
  })
  const saver = createSaver()
  const { controller, clientHarness } = buildHarness({
    apiHarness,
    client,
    writeFile: saver,
  })
  const pending = controller.saveAs()
  await tick()
  click(findByClass(dialog.handles[0].body, 'bio-file-save-as-cancel'))
  assert.equal(await pending, false)
  assert.equal(saver.calls.length, 0)
  assert.equal(clientHarness.calls.open.length, 0)
  assert.match(apiHarness.statuses.at(-1), /已取消另存为/)
})

test('另存为：校验请求本身失败（400）时原样显示服务端 message', async () => {
  const message = 'document 字段是字符串，但不是合法 JSON；请检查文件是否被截断或选了非 JSON 文件。'
  const client = createClient({
    async validateDocument() {
      return { ok: false, status: 400, message, issues: [] }
    },
  })
  const saver = createSaver()
  const { controller, apiHarness } = buildHarness({ client, writeFile: saver })
  assert.equal(await controller.saveAs(), false)
  assert.deepEqual(apiHarness.notifications, [{ message, kind: 'error' }])
  assert.equal(saver.calls.length, 0)
})

test('另存为：写盘后副本打不开时说明"文件已保存、工作台未切换"', async () => {
  const client = createClient({
    async openDocument() {
      return { ok: false, status: 400, message: '文档打不开', issues: [] }
    },
  })
  const saver = createSaver({ mode: 'picker', pickerAvailable: true })
  const { controller, apiHarness } = buildHarness({ client, writeFile: saver })
  assert.equal(await controller.saveAs(), true)
  const error = apiHarness.notifications.find((item) => item.kind === 'error')
  assert.ok(error !== undefined)
  assert.match(error.message, /文件已保存/)
  assert.match(error.message, /文档打不开/)
  assert.match(apiHarness.statuses.at(-1), /工作台未切换/)
})

/* ────────────────────────────── 导入 ────────────────────────────── */

test('导入：先明确"导入会替换当前文档（本轮无合并）"，再走打开流程', async () => {
  const { controller, apiHarness, clientHarness } = buildHarness()
  assert.equal(await controller.importDocument(), true)
  assert.match(apiHarness.notifications[0].message, /导入会替换当前文档（本轮无合并）/)
  assert.equal(clientHarness.calls.open.length, 1)
})

test('库导入：选中截面库时调 openSectionDialog({ openLibrary: true })', async () => {
  const dialog = createDialogHarness()
  const apiHarness = createApi({ openDialog: dialog.openDialog })
  const sectionCalls = []
  const materialCalls = []
  const { controller } = buildHarness({
    apiHarness,
    dialogs: {
      openSectionDialog(api, options) {
        sectionCalls.push(options)
      },
      openMaterialDialog(api, options) {
        materialCalls.push(options)
      },
    },
  })
  const pending = controller.importLibrary()
  await tick()
  assert.equal(dialog.handles.length, 1)
  assert.match(dialog.handles[0].body.textContent, /材料库/)
  assert.match(dialog.handles[0].body.textContent, /截面库/)
  click(findByClass(dialog.handles[0].body, 'bio-file-library-section'))
  assert.equal(await pending, true)
  assert.equal(sectionCalls.length, 1)
  assert.equal(sectionCalls[0].openLibrary, true)
  assert.equal(materialCalls.length, 0)
  assert.match(apiHarness.statuses.at(-1), /已打开截面库导入/)
})

test('库导入：取消时不打开任何对话框', async () => {
  const dialog = createDialogHarness()
  const apiHarness = createApi({ openDialog: dialog.openDialog })
  const calls = []
  const { controller } = buildHarness({
    apiHarness,
    dialogs: {
      openSectionDialog() {
        calls.push('section')
      },
      openMaterialDialog() {
        calls.push('material')
      },
    },
  })
  const pending = controller.importLibrary()
  await tick()
  click(findByClass(dialog.handles[0].body, 'bio-file-library-cancel'))
  assert.equal(await pending, false)
  assert.deepEqual(calls, [])
  assert.match(apiHarness.statuses.at(-1), /已取消库导入/)
})

/* ────────────────────────────── 导出 ────────────────────────────── */

test('导出结果：多工况先弹非模态下拉选择，再带 ?case= 下载', async () => {
  const dialog = createDialogHarness()
  const apiHarness = createApi({ openDialog: dialog.openDialog })
  const client = createClient({
    async readCaseNames() {
      return { ok: true, names: ['恒载', '活载'] }
    },
  })
  const downloader = createDownloader()
  const { controller, clientHarness } = buildHarness({
    apiHarness,
    client,
    downloadFile: downloader,
  })
  const pending = controller.exportResults()
  await tick()
  assert.equal(dialog.handles.length, 1)
  assert.equal(dialog.handles[0].options.modal, false)
  const select = collectElements(
    dialog.handles[0].body,
    (element) => element.tagName === 'SELECT',
  )[0]
  assert.ok(select !== undefined)
  assert.equal(select.value, '恒载')
  select.value = '活载'
  click(findByClass(dialog.handles[0].body, 'bio-file-export-confirm'))
  assert.equal(await pending, true)
  assert.deepEqual(clientHarness.calls.results, ['活载'])
  assert.equal(downloader.calls.length, 1)
  const bytes = downloader.calls[0].bytes
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'CSV 的 BOM 必须原样保留')
  assert.equal(downloader.calls[0].mime, 'text/csv;charset=utf-8')
})

test('导出结果：单工况不弹框，直接带工况名导出', async () => {
  const { controller, clientHarness, downloader } = buildHarness()
  assert.equal(await controller.exportResults(), true)
  assert.deepEqual(clientHarness.calls.results, ['恒载'])
  assert.equal(downloader.calls[0].fileName, 'm-results.csv')
})

test('导出结果：没有结果时原样显示服务端 409 message', async () => {
  const message = '还没有可导出的结果：请先在演示页求解一次（或调用 POST /api/solve），再导出结果表。'
  const client = createClient({
    async readCaseNames() {
      return { ok: true, names: [] }
    },
    async exportResults() {
      return { ok: false, status: 409, message }
    },
  })
  const downloader = createDownloader()
  const { controller, apiHarness } = buildHarness({ client, downloadFile: downloader })
  assert.equal(await controller.exportResults(), false)
  assert.deepEqual(apiHarness.notifications, [{ message, kind: 'error' }])
  assert.equal(apiHarness.statuses.at(-1), `导出结果失败：${message}`)
  assert.equal(downloader.calls.length, 0)
})

test('导出模型：下载 model.csv，服务端 409 message 原样显示', async () => {
  const { controller, downloader } = buildHarness()
  assert.equal(await controller.exportModel(), true)
  assert.equal(downloader.calls.length, 1)
  assert.equal(downloader.calls[0].fileName, 'm.csv')

  const message = '还没有打开文档，无法导出模型表：请先打开一个工作区。'
  const client = createClient({
    async exportModel() {
      return { ok: false, status: 409, message }
    },
  })
  const failing = buildHarness({ client })
  assert.equal(await failing.controller.exportModel(), false)
  assert.deepEqual(failing.apiHarness.notifications, [{ message, kind: 'error' }])
})

test('导出结果：下载本身抛错时给出"下载失败"而不是假装导出成功', async () => {
  const { controller, apiHarness } = buildHarness({
    downloadFile() {
      throw new Error('当前环境没有 URL.createObjectURL，无法触发下载。')
    },
  })
  assert.equal(await controller.exportResults(), false)
  const last = apiHarness.notifications.at(-1)
  assert.equal(last.kind, 'error')
  assert.match(last.message, /下载失败/)
  assert.match(last.message, /createObjectURL/)
})

/* ────────────────────────────── 纯函数 ────────────────────────────── */

test('fileNameFromContentDisposition：优先 filename*（中文按 RFC 5987 解码）', () => {
  assert.equal(
    fileNameFromContentDisposition(
      'attachment; filename="model.bio.json"; filename*=UTF-8\'\'%E9%97%A8%E5%BC%8F%E5%88%9A%E6%9E%B6.bio.json',
    ),
    '门式刚架.bio.json',
  )
  assert.equal(
    fileNameFromContentDisposition('attachment; filename="a model.csv"'),
    'a model.csv',
  )
  // 非法百分号：不能抛，退回 ASCII 兜底名。
  assert.equal(
    fileNameFromContentDisposition('attachment; filename="model.csv"; filename*=UTF-8\'\'%E0%A4%A'),
    'model.csv',
  )
  assert.equal(fileNameFromContentDisposition(undefined), undefined)
  assert.equal(fileNameFromContentDisposition(''), undefined)
  assert.equal(fileNameFromContentDisposition('inline'), undefined)
})

test('formatIssues / issueLines：畸形条目跳过、条数封顶', () => {
  assert.deepEqual(issueLines([null, 'plain', { code: 'a', message: '甲' }, {}], 5), [
    'plain',
    'a: 甲',
  ])
  assert.equal(
    formatIssues([{ code: 'a', message: '甲' }, { code: 'b', message: '乙' }], 1),
    'a: 甲；另有 1 条',
  )
  assert.equal(formatIssues(undefined), '')
  assert.equal(formatIssues([]), '')
})

test('caseNamesOf：只列可导出的静力类 cases + combinations，畸形形状返回空', () => {
  assert.deepEqual(
    caseNamesOf({
      run: {
        result: {
          cases: {
            恒载: { kind: 'static' },
            活载: { kind: 'static' },
            模态: { kind: 'modal', modal: {} },
          },
          combinations: { 基本组合: {} },
        },
      },
    }),
    ['恒载', '活载', '基本组合'],
  )
  assert.deepEqual(caseNamesOf({ run: null }), [])
  assert.deepEqual(caseNamesOf({ run: { result: { cases: [] } } }), [])
  assert.deepEqual(caseNamesOf(null), [])
})

test('defaultDocumentFileName / readDocumentGuid：中文名 + guid 安全读取', () => {
  assert.equal(defaultDocumentFileName('{"name":"门式刚架"}'), '门式刚架.bio.json')
  assert.equal(defaultDocumentFileName('not json'), 'model.bio.json')
  assert.equal(readDocumentGuid('{"guid":"ABC"}'), 'ABC')
  assert.equal(readDocumentGuid('{"guid":42}'), undefined)
  assert.equal(readDocumentGuid('坏文本'), undefined)
})

test('copyDocumentWithNewGuid：换根 guid、保留内容；非对象输入抛可读错误', () => {
  const copy = copyDocumentWithNewGuid('{"guid":"旧","name":"模型","members":[1]}', '新')
  assert.equal(copy.guid, '新')
  assert.equal(copy.name, '模型')
  assert.deepEqual(copy.members, [1])
  assert.throws(() => copyDocumentWithNewGuid('[1,2]', '新'), /不是对象/)
  assert.throws(() => copyDocumentWithNewGuid('坏 JSON', '新'), /不是合法 JSON/)
})

test('newDocumentGuid / encodeIfcGuid：22 位 IFC GlobalId，同 UUID 稳定', () => {
  const guid = newDocumentGuid()
  assert.equal(guid.length, 22)
  assert.match(guid, /^[0-9A-Za-z_$]{22}$/)
  assert.notEqual(newDocumentGuid(), newDocumentGuid())
  assert.equal(
    encodeIfcGuid('00000000-0000-4000-8000-000000000001'),
    encodeIfcGuid('00000000000040008000000000000001'),
  )
  assert.throws(() => encodeIfcGuid('not-a-uuid'), /非法的 UUID/)
})

test('serverMessageOf：对象/字符串错误体都取服务端原文，都没有才退回 HTTP 状态', () => {
  assert.equal(serverMessageOf({ error: { code: 'x', message: '先打开文档' } }, 409), '先打开文档')
  assert.equal(serverMessageOf({ error: '先打开文档' }, 409), '先打开文档')
  assert.equal(serverMessageOf({}, 500), 'HTTP 500')
  assert.equal(serverMessageFromBody('{"error":{"message":"坏了"}}', 422), '坏了')
  assert.equal(serverMessageFromBody('不是 JSON', 502), 'HTTP 502')
  assert.equal(messageOf(new Error('x')), 'x')
})

/* ────────────────────────────── HTTP 客户端 ────────────────────────────── */

test('createFileClient.getDocument：解析 filename* 中文名与服务端错误', async () => {
  const ok = makeResponse('{"members":[]}', {
    headers: {
      'content-disposition':
        'attachment; filename="model.bio.json"; filename*=UTF-8\'\'%E9%97%A8%E5%BC%8F%E5%88%9A%E6%9E%B6.bio.json',
    },
  })
  const { fetch } = createFetch({ '/api/struct/document.json': ok })
  const client = createFileClient({ fetch })
  const read = await client.getDocument()
  assert.equal(read.ok, true)
  assert.equal(read.fileName, '门式刚架.bio.json')
  assert.equal(read.text, '{"members":[]}')

  const missing = makeResponse(
    { error: { code: 'document-missing', message: '还没有打开文档，无法下载', field: 'document' } },
    { status: 409 },
  )
  const failing = createFileClient({
    fetch: createFetch({ '/api/struct/document.json': missing }).fetch,
  })
  assert.deepEqual(await failing.getDocument(), {
    ok: false,
    status: 409,
    message: '还没有打开文档，无法下载',
  })
})

test('createFileClient.openDocument：body 是 { document: 文本 }，200 的 analysisBlocked 缺省按禁止', async () => {
  const routed = createFetch({
    '/api/struct/document/open': makeResponse({ ok: true, issues: [], analysisBlocked: undefined }),
  })
  const client = createFileClient({ fetch: routed.fetch })
  const opened = await client.openDocument('{"members":[]}')
  assert.equal(opened.ok, true)
  assert.equal(opened.analysisBlocked, true, '决策字段缺失必须 fail-closed')
  assert.deepEqual(routed.calls[0].options.method, 'POST')
  assert.deepEqual(JSON.parse(routed.calls[0].options.body), { document: '{"members":[]}' })
})

test('createFileClient.openDocument：400 保留 message 与 issues', async () => {
  const routed = createFetch({
    '/api/struct/document/open': makeResponse(
      {
        error: { code: 'document-malformed', message: '文档缺少 members', field: 'document' },
        issues: [{ code: 'document-malformed', message: '文档缺少 members' }],
      },
      { status: 400 },
    ),
  })
  const client = createFileClient({ fetch: routed.fetch })
  const opened = await client.openDocument('{}')
  assert.equal(opened.ok, false)
  assert.equal(opened.message, '文档缺少 members')
  assert.deepEqual(opened.issues, [{ code: 'document-malformed', message: '文档缺少 members' }])
})

test('createFileClient.validateDocument：ok=false 表示文档有问题，请求本身仍是成功的', async () => {
  const routed = createFetch({
    '/api/struct/document/validate': makeResponse({
      ok: false,
      issues: [{ code: 'section-missing', message: '构件 #7 的截面不存在' }],
    }),
  })
  const client = createFileClient({ fetch: routed.fetch })
  const validation = await client.validateDocument('{"members":[]}')
  assert.equal(validation.ok, true)
  assert.equal(validation.valid, false)
  assert.equal(validation.issues.length, 1)
})

test('createFileClient.readCaseNames：从 state 快照读工况名', async () => {
  const routed = createFetch({
    '/api/struct/state': makeResponse({
      run: { result: { cases: { 恒载: { kind: 'static' }, 活载: { kind: 'static' } }, combinations: {} } },
    }),
  })
  const client = createFileClient({ fetch: routed.fetch })
  assert.deepEqual(await client.readCaseNames(), { ok: true, names: ['恒载', '活载'] })
})

test('createFileClient.exportResults：case 走 query 编码，原始字节（含 BOM）原样返回', async () => {
  const routed = createFetch({
    '/api/struct/export/results.csv?case=%E6%81%92%E8%BD%BD': makeResponse('\uFEFF# 表', {
      headers: { 'content-disposition': 'attachment; filename="m-results-恒载.csv"' },
    }),
  })
  const client = createFileClient({ fetch: routed.fetch })
  const exported = await client.exportResults('恒载')
  assert.equal(exported.ok, true)
  // Response.text() 会把 BOM 吃掉；CSV 必须走原始字节，BOM（EF BB BF）要在。
  assert.deepEqual([...exported.bytes.slice(0, 3)], [0xef, 0xbb, 0xbf])
  // 非 RFC 5987 的原样中文名：正则能取出来（服务端实际总会给 ASCII 兜底）。
  assert.equal(exported.fileName, 'm-results-恒载.csv')
})

test('createFileClient.exportModel：409 取 JSON 错误体里的原文', async () => {
  const routed = createFetch({
    '/api/struct/export/model.csv': makeResponse(
      { error: { code: 'document-missing', message: '还没有打开文档，无法导出模型表', field: 'document' } },
      { status: 409 },
    ),
  })
  const client = createFileClient({ fetch: routed.fetch })
  const exported = await client.exportModel()
  assert.deepEqual(exported, {
    ok: false,
    status: 409,
    message: '还没有打开文档，无法导出模型表',
  })
})

test('createFileClient.exportDxf：POST 选项原样发出，成功带回 base64；失败取服务端原文', async () => {
  const routed = createFetch({
    '/api/struct/export-dxf': makeResponse({
      ok: true,
      filename: 'm.dxf',
      bytesBase64: 'RFhG',
      stats: { entities: 1, skipped: 0, byLayer: { FRAME: 1 } },
      layers: [],
      skipped: [],
    }),
  })
  const client = createFileClient({ fetch: routed.fetch })
  const exported = await client.exportDxf({
    scope: 'selection',
    memberIds: [2, 1],
    units: 'mm',
    layerMode: 'group',
    includeLinks: true,
  })
  assert.equal(exported.ok, true)
  assert.equal(exported.filename, 'm.dxf')
  assert.equal(exported.bytesBase64, 'RFhG')
  assert.deepEqual(JSON.parse(routed.calls[0].options.body), {
    scope: 'selection',
    memberIds: [2, 1],
    units: 'mm',
    layerMode: 'group',
    includeLinks: true,
  })
  assert.equal(routed.calls[0].options.method, 'POST')

  const failure = createFetch({
    '/api/struct/export-dxf': makeResponse(
      {
        ok: false,
        error: { code: 'dxf-nothing-to-export', message: '没有可写出的几何', field: 'document' },
        skipped: [{ code: 'surface-joints-unsupported', reason: '面 #3 的 joints 不是 3 或 4 个' }],
      },
      { status: 422 },
    ),
  })
  const failed = await createFileClient({ fetch: failure.fetch }).exportDxf({})
  assert.deepEqual(failed, {
    ok: false,
    status: 422,
    message: '没有可写出的几何',
    issues: [],
    skipped: [{ code: 'surface-joints-unsupported', reason: '面 #3 的 joints 不是 3 或 4 个' }],
  })
})

/* ────────────────────────────── 写盘 / 下载 / 选文件 ────────────────────────────── */

test('writeTextFile：picker 可用时直接写盘，绝不下载', async () => {
  const written = []
  const downloads = []
  const result = await writeTextFile({
    fileName: 'a.bio.json',
    text: '{}',
    mime: DOCUMENT_MIME,
    picker: async (options) => {
      assert.equal(options.suggestedName, 'a.bio.json')
      return {
        async createWritable() {
          return {
            async write(text) {
              written.push(text)
            },
            async close() {
              written.push('closed')
            },
          }
        },
      }
    },
    download: (options) => downloads.push(options),
    env: {},
  })
  assert.deepEqual(result, { mode: 'picker', pickerAvailable: true })
  assert.deepEqual(written, ['{}', 'closed'])
  assert.equal(downloads.length, 0)
})

test('writeTextFile：picker 不存在 → 下载并标记 pickerAvailable=false', async () => {
  const downloads = []
  const result = await writeTextFile({
    fileName: 'a.csv',
    text: 'x',
    mime: 'text/csv',
    picker: undefined,
    download: (options) => downloads.push(options),
    env: {},
  })
  assert.equal(result.mode, 'download')
  assert.equal(result.pickerAvailable, false)
  assert.equal(downloads.length, 1)
})

test('writeTextFile：用户取消（AbortError）不下载；其它错误回落下载并带原因', async () => {
  const downloads = []
  const cancelled = await writeTextFile({
    fileName: 'a.csv',
    text: 'x',
    picker: async () => {
      const error = new Error('The user aborted a request.')
      error.name = 'AbortError'
      throw error
    },
    download: (options) => downloads.push(options),
    env: {},
  })
  assert.equal(cancelled.mode, 'cancelled')
  assert.equal(downloads.length, 0)

  const fallback = await writeTextFile({
    fileName: 'a.csv',
    text: 'x',
    picker: async () => {
      throw new Error('NotAllowedError')
    },
    download: (options) => downloads.push(options),
    env: {},
  })
  assert.equal(fallback.mode, 'download')
  assert.equal(fallback.reason, 'NotAllowedError')
  assert.equal(downloads.length, 1)
})

test('writeTextFile：自动化环境没有保存对话框 → 跳过 picker 直接下载', async () => {
  const downloads = []
  let pickerCalls = 0
  const picker = async () => {
    pickerCalls += 1
    throw new Error('不该被调用')
  }
  const result = await writeTextFile({
    fileName: 'a.bio.json',
    text: '{}',
    picker,
    download: (options) => downloads.push(options),
    env: { navigator: { webdriver: true } },
  })
  assert.equal(pickerCalls, 0)
  assert.equal(result.mode, 'download')
  assert.equal(result.pickerAvailable, true)
  assert.equal(result.skipped, 'no-dialog')
  assert.equal(downloads.length, 1)
})

test('downloadFile：createObjectURL + <a download> + 延迟 revoke', () => {
  const clicks = []
  const revoked = []
  const appended = []
  const timers = []
  const documentRef = {
    body: {
      append(node) {
        appended.push(node)
      },
    },
    createElement(tag) {
      const element = {
        tagName: tag.toUpperCase(),
        style: {},
        href: '',
        download: '',
        click() {
          clicks.push({ href: element.href, download: element.download })
        },
        remove() {
          element.removed = true
        },
      }
      return element
    },
  }
  const urlApi = {
    createObjectURL(blob) {
      return `blob:${blob.parts[0].slice(0, 3)}`
    },
    revokeObjectURL(href) {
      revoked.push(href)
    },
  }
  class FakeBlob {
    constructor(parts, options) {
      this.parts = parts
      this.options = options
    }
  }
  downloadFile({
    fileName: '门式刚架.bio.json',
    text: 'abcdef',
    mime: DOCUMENT_MIME,
    documentRef,
    urlApi,
    BlobCtor: FakeBlob,
    setTimeoutFn: (fn) => timers.push(fn),
  })
  assert.deepEqual(clicks, [{ href: 'blob:abc', download: '门式刚架.bio.json' }])
  assert.equal(appended.length, 1)
  assert.equal(revoked.length, 0, 'revoke 必须延后，否则会取消尚未开始的下载')
  for (const fn of timers) fn()
  assert.deepEqual(revoked, ['blob:abc'])
})

test('downloadFile：没有 document / URL / Blob 时抛出可操作错误', () => {
  assert.throws(
    () => downloadFile({ fileName: 'x', text: '', documentRef: undefined }),
    /没有 document/,
  )
  assert.throws(
    () =>
      // 传一个**真的没有** createObjectURL 的对象；不要用 `urlApi: undefined`
      //（那会触发默认参数 globalThis.URL，在浏览器里是存在的）。
      downloadFile({
        fileName: 'x',
        text: '',
        documentRef: { createElement: () => ({}) },
        urlApi: {},
      }),
    /createObjectURL/,
  )
})

test('downloadFile：URL 是函数（构造函数）时也必须被接受', () => {
  // 浏览器里 `typeof URL === 'function'`。旧实现只认 `typeof === 'object'`，
  // 于是保存/导出全部报「当前环境没有 URL.createObjectURL」——实测踩过。
  const created = []
  const documentRef = {
    createElement: () => ({ style: {}, click() {}, remove() {} }),
    body: { append() {}, removeChild() {} },
  }
  const classList = () => ({})
  function FakeURL() {}
  FakeURL.createObjectURL = (blob) => {
    created.push(blob)
    return 'blob:fake'
  }
  FakeURL.revokeObjectURL = () => {}
  downloadFile({
    fileName: 'x.json',
    text: '{}',
    documentRef,
    urlApi: FakeURL,
    BlobCtor: globalThis.Blob,
    setTimeoutFn: () => {},
  })
  assert.equal(created.length, 1, '应当真的创建了一个 blob URL')
})

test('pickJsonFile：accept 过滤 .json，读出文本；取消返回 undefined', async () => {
  function createFakeDocument() {
    const created = []
    const doc = {
      created,
      body: { append() {} },
      createElement(tag) {
        const element = {
          tagName: tag.toUpperCase(),
          style: {},
          listeners: new Map(),
          addEventListener(type, handler) {
            element.listeners.set(type, handler)
          },
          dispatch(type) {
            const handler = element.listeners.get(type)
            if (handler !== undefined) handler({ type })
          },
          click() {
            element.clicked = true
          },
          remove() {
            element.removed = true
          },
        }
        created.push(element)
        return element
      },
    }
    return doc
  }

  const doc = createFakeDocument()
  const pending = pickJsonFile({ documentRef: doc })
  const input = doc.created[0]
  assert.equal(input.accept, '.json,application/json')
  assert.equal(input.type, 'file')
  assert.equal(input.clicked, true)
  input.files = [{ name: 'a.bio.json', text: async () => '{"members":[]}' }]
  input.dispatch('change')
  assert.deepEqual(await pending, { name: 'a.bio.json', text: '{"members":[]}' })
  assert.equal(input.removed, true)

  const cancelledDoc = createFakeDocument()
  const cancelled = pickJsonFile({ documentRef: cancelledDoc })
  cancelledDoc.created[0].dispatch('cancel')
  assert.equal(await cancelled, undefined)
})

test('pickJsonFile：没有 document 时抛出可操作错误', async () => {
  await assert.rejects(() => pickJsonFile({ documentRef: undefined }), /没有 document/)
})


/* ─────────────────────────── 语言切换（R2） ─────────────────────────── */

test('i18n：英文下文件页命令标题是 Open / Save / Save as，切回中文恢复', () => {
  const { controller } = buildHarness()
  const byId = new Map(controller.commands.map((command) => [command.id, command]))
  const open = byId.get('struct.file.open')
  const saveAs = byId.get('struct.file.save-as')

  setLocale('en-US')
  try {
    assert.equal(titleOf(open), 'Open')
    assert.equal(titleOf(saveAs), 'Save as')
  } finally {
    setLocale('zh-CN')
  }
  assert.equal(titleOf(open), '打开')
  assert.equal(titleOf(saveAs), '另存为')
})

/* ────────────────────────────── 导出 DXF（P6.4） ────────────────────────────── */

test('导出 DXF：对话框默认值 → 服务端 payload → 下载 bytes（base64 解码）', async () => {
  const doc = createStubDocument()
  let handle = null
  const apiHarness = createApi({
    openDialog(options) {
      // 与平台 DialogHandle 同形：P155 起动作按钮进 footer。
      const root = doc.createElement('div')
      const body = doc.createElement('div')
      const footer = doc.createElement('footer')
      root.append(body, footer)
      handle = {
        body,
        footer,
        root,
        close() {
          options.onClose?.()
        },
      }
      return handle
    },
  })
  const clientHarness = createClient()
  const downloader = createDownloader()
  const { controller, apiHarness: api } = buildHarness({
    apiHarness,
    client: clientHarness,
    downloadFile: downloader,
  })
  assert.ok(handle === null)
  const pending = controller.exportDxf()
  assert.ok(handle !== null, '导出命令应打开对话框')

  const confirm = collectElements(
    handle.root,
    (element) => element.dataset?.dxfExportAction === 'dxf-export-confirm',
  )[0]
  assert.ok(confirm !== undefined, '对话框应有「导出 DXF」按钮')
  click(confirm)
  for (let index = 0; index < 12; index += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  const ok = await pending
  assert.equal(ok, true)

  // 默认表单：全部 / m / kind / 含连接、不含支座、不含结点。
  assert.deepEqual(clientHarness.calls.exportDxf, [
    {
      scope: 'all',
      units: 'm',
      layerMode: 'kind',
      includeLinks: true,
      includeSupports: false,
      includeNodes: false,
    },
  ])
  assert.equal(downloader.calls.length, 1)
  const download = downloader.calls[0]
  assert.equal(download.fileName, 'm.dxf')
  assert.equal(download.mime, 'application/dxf')
  assert.equal(download.bytes.byteLength, 4)
  assert.equal(new TextDecoder().decode(download.bytes), 'DXF!')
  assert.match(api.notifications.at(-1).message, /已导出 m\.dxf/)
  assert.match(api.notifications.at(-1).message, /3 个图元/)
  assert.match(api.notifications.at(-1).message, /跳过 1 项/)
})

test('导出 DXF：没有对话框能力 → 明确提示，不假装导出', async () => {
  const { controller, apiHarness } = buildHarness()
  // createApi() 默认没有 openDialog。
  const ok = await controller.exportDxf()
  assert.equal(ok, false)
  assert.match(apiHarness.notifications.at(-1).message, /没有对话框能力/)
})

/* ─────────────────────────── M1：导出目标（sink） ─────────────────────────── */

test('createFileClient.exportResults：sink=path 走 query，解析 {ok:true,savedPath}', async () => {
  const url =
    '/api/struct/export/results.csv?case=%E6%81%92%E8%BD%BD&sink=path&path=%2Ftmp%2Fout%2Fm-results-%E6%81%92%E8%BD%BD.csv'
  const routed = createFetch({
    [url]: makeResponse(
      { ok: true, savedPath: '/tmp/out/m-results-恒载.csv', bytes: 42, filename: 'm-results-恒载.csv' },
      { headers: { 'content-type': 'application/json; charset=utf-8' } },
    ),
  })
  const client = createFileClient({ fetch: routed.fetch })
  const exported = await client.exportResults('恒载', {
    kind: 'path',
    path: '/tmp/out/m-results-恒载.csv',
  })
  assert.deepEqual(exported, {
    ok: true,
    saved: true,
    savedPath: '/tmp/out/m-results-恒载.csv',
    bytes: 42,
    fileName: 'm-results-恒载.csv',
  })
  assert.equal(routed.calls[0].options.headers.accept, 'application/json')
})

test('createFileClient.exportModel：sink=path 走 query；JSON 缺 savedPath 按失败', async () => {
  const routed = createFetch({
    '/api/struct/export/model.csv?sink=path&path=%2Ftmp%2Fout%2Fm.csv': makeResponse(
      { ok: true, bytes: 3 },
      { headers: { 'content-type': 'application/json' } },
    ),
  })
  const client = createFileClient({ fetch: routed.fetch })
  const exported = await client.exportModel({ kind: 'path', path: '/tmp/out/m.csv' })
  assert.equal(exported.ok, false)
  assert.equal(exported.status, 200)
  assert.match(exported.message, /savedPath/u)
})

test('文件命令 exportModel：先问保存目标，选路径把 sink 交给端点并提示已保存到 <path>', async () => {
  const sinks = []
  const clientHarness = {
    client: {
      ...createClient().client,
      async exportModel(sink) {
        sinks.push(sink)
        return {
          ok: true,
          saved: true,
          savedPath: '/tmp/roots/out/model.csv',
          bytes: 3,
          fileName: 'model.csv',
        }
      },
    },
  }
  const targets = []
  const harness = buildHarness({
    client: clientHarness,
    saveTarget: async (options) => {
      targets.push(options)
      return { kind: 'path', path: '/tmp/roots/out/model.csv' }
    },
  })
  assert.equal(await harness.controller.exportModel(), true)
  assert.deepEqual(targets, [{ name: 'model.csv', mime: 'text/csv;charset=utf-8' }])
  assert.deepEqual(sinks, [{ kind: 'path', path: '/tmp/roots/out/model.csv' }])
  assert.equal(harness.downloader.calls.length, 0, '路径模式不下载')
  assert.deepEqual(harness.apiHarness.notifications.at(-1), {
    message: '已保存到 /tmp/roots/out/model.csv',
    kind: 'info',
  })
})

test('文件命令 exportModel：取消保存目标 → 不导出、不下载', async () => {
  const client = createClient()
  const harness = buildHarness({
    client,
    saveTarget: async () => null,
  })
  assert.equal(await harness.controller.exportModel(), false)
  assert.equal(client.calls.model, 0, '取消后零请求')
  assert.equal(harness.downloader.calls.length, 0)
  assert.equal(harness.apiHarness.notifications.at(-1).kind, 'info')
})

test('文件命令 exportResults：选路径后 case 与 sink 一起交给端点，成功提示已保存', async () => {
  const received = []
  const client = {
    ...createClient().client,
    async exportResults(caseName, sink) {
      received.push({ caseName, sink })
      return {
        ok: true,
        saved: true,
        savedPath: '/tmp/roots/out/results.csv',
        bytes: 1,
        fileName: 'results.csv',
      }
    },
  }
  const harness = buildHarness({
    client: { client },
    saveTarget: async () => ({ kind: 'path', path: '/tmp/roots/out/results.csv' }),
  })
  assert.equal(await harness.controller.exportResults(), true)
  assert.deepEqual(received, [
    { caseName: '恒载', sink: { kind: 'path', path: '/tmp/roots/out/results.csv' } },
  ])
  assert.equal(harness.downloader.calls.length, 0)
  assert.match(harness.apiHarness.notifications.at(-1).message, /已保存到 \/tmp\/roots\/out\/results\.csv/u)
})

test('文件命令 exportModel：旧宿主（没有 api.fileIO）→ 默认下载，不传 sink', async () => {
  const sinks = []
  const client = {
    ...createClient().client,
    async exportModel(sink) {
      sinks.push(sink)
      return { ok: true, bytes: new TextEncoder().encode('\uFEFFa'), fileName: 'm.csv' }
    },
  }
  const harness = buildHarness({ client: { client } })
  assert.equal(await harness.controller.exportModel(), true)
  assert.deepEqual(sinks, [undefined])
  assert.equal(harness.downloader.calls.length, 1, '旧宿主保持下载行为')
})

test('文件命令 exportModel：新宿主 api.fileIO.save 走 path/download 两态', async () => {
  const fileIO = {
    calls: [],
    async save(options) {
      this.calls.push(options)
      return { kind: 'download', name: options.name, wrote: false }
    },
  }
  const sinks = []
  const client = {
    ...createClient().client,
    async exportModel(sink) {
      sinks.push(sink)
      return { ok: true, bytes: new TextEncoder().encode('\uFEFFa'), fileName: 'm.csv' }
    },
  }
  const apiHarness = createApi({ fileIO })
  const harness = buildHarness({ apiHarness, client: { client } })
  assert.equal(await harness.controller.exportModel(), true)
  assert.deepEqual(fileIO.calls, [
    { name: 'model.csv', mime: 'text/csv;charset=utf-8', allowPath: true },
  ])
  assert.deepEqual(sinks, [undefined], 'download 目标不传 sink')
  assert.equal(harness.downloader.calls.length, 1)
})

/* ─────────────────── M2：按文档身份保存 / 另存为目标两态 ─────────────────── */

test('保存（M2）：file 身份 → 直接 POST document/save（无 sink），提示写入的路径', async () => {
  const saveCalls = []
  const client = createClient({
    async readDocumentIdentity() {
      return { ok: true, identity: { kind: 'file', path: '/tmp/file-io/a.bio.json', name: 'a.bio.json' } }
    },
    async saveDocument(sink) {
      saveCalls.push(sink)
      return {
        ok: true,
        savedPath: '/tmp/file-io/a.bio.json',
        bytes: 12,
        identity: { kind: 'file', path: '/tmp/file-io/a.bio.json' },
      }
    },
  })
  const { controller, apiHarness, clientHarness } = buildHarness({ client })
  assert.equal(await controller.save(), true)
  assert.deepEqual(saveCalls, [undefined], '无 sink = 写回原路径，不再让用户选位置')
  assert.equal(clientHarness.calls.workspaceSave, 0, 'file 身份不走项目保存')
  assert.equal(
    apiHarness.notifications.some((row) => row.message.includes('/tmp/file-io/a.bio.json')),
    true,
    'toast 必须说出写到了哪个文件',
  )
  assert.match(apiHarness.statuses.at(-1), /已保存/u)
})

test('保存（M2）：没有身份 → 提示先打开 / 另存为，不请求任何写端点', async () => {
  const client = createClient({
    async readDocumentIdentity() {
      return { ok: true, identity: null }
    },
  })
  const { controller, apiHarness, clientHarness } = buildHarness({ client })
  assert.equal(await controller.save(), false)
  assert.equal(clientHarness.calls.workspaceSave, 0)
  assert.equal(clientHarness.calls.cases, 0)
  assert.match(apiHarness.notifications.at(-1).message, /保存目标|另存为/u)
})

test('另存为（M2）：选本机路径 → 服务端 save-as（换新 guid）后从该路径打开副本', async () => {
  const saveAsCalls = []
  const client = createClient({
    async saveDocumentAs(options) {
      saveAsCalls.push(options)
      return {
        ok: true,
        savedPath: '/tmp/file-io/copy.bio.json',
        bytes: 12,
        newGuid: 'NEW_GUID_1234567890abc',
        filename: 'copy.bio.json',
      }
    },
  })
  const { controller, apiHarness, clientHarness } = buildHarness({
    client,
    saveTarget: async () => ({ kind: 'path', path: '/tmp/file-io/copy.bio.json' }),
  })
  const savedOk = await controller.saveAs()
  assert.equal(savedOk, true, JSON.stringify(apiHarness.notifications))
  assert.deepEqual(saveAsCalls, [
    { sink: { kind: 'path', path: '/tmp/file-io/copy.bio.json' }, allowIssues: false },
  ])
  assert.deepEqual(clientHarness.calls.openSource, [{ kind: 'path', path: '/tmp/file-io/copy.bio.json' }])
  assert.equal(clientHarness.calls.open.length, 0, '路径态由服务端写盘，不再客户端复制文本')
  assert.equal(
    apiHarness.notifications.some((row) => row.message.includes('copy.bio.json')),
    true,
  )
})

test('另存为（M2）：选下载 → save-as(download) + 下载副本，再打开副本', async () => {
  const downloader = createDownloader()
  const copyBytes = new TextEncoder().encode(
    JSON.stringify({ formatVersion: 8, guid: 'NEW_GUID', name: '门式刚架' }),
  )
  const client = createClient({
    async saveDocumentAs(options) {
      assert.deepEqual(options, { sink: { kind: 'download' }, allowIssues: false })
      return {
        ok: true,
        bytes: copyBytes.length,
        bytesBase64: globalThis.btoa(String.fromCharCode(...copyBytes)),
        filename: '门式刚架.bio.json',
        newGuid: 'NEW_GUID',
      }
    },
  })
  const { controller, apiHarness, clientHarness } = buildHarness({
    client,
    downloadFile: downloader.downloadFile.bind(downloader),
    saveTarget: async () => ({ kind: 'download' }),
  })
  const downloadOk = await controller.saveAs()
  assert.equal(downloadOk, true, JSON.stringify(apiHarness.notifications))
  assert.equal(downloader.calls.length, 1, '下载态必须真的触发下载')
  assert.equal(clientHarness.calls.open.length, 1, '下载后打开副本，后续编辑对得上')
  assert.equal(clientHarness.calls.openSource.length, 0)
  assert.ok(apiHarness.notifications.some((row) => row.message.includes('已下载副本')))
})
