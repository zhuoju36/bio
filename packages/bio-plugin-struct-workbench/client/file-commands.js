/**
 * 「文件」选项卡的 11 条真命令：打开 / 保存 / 另存为 / 导入 / 导入 DXF /
 * 导入 SAP2000 / 库导入 / 导出结果 / 导出 DXF / 导出 SAP2000 / 导出模型。
 *
 * | id | 分组 | 行为 |
 * |---|---|---|
 * | `struct.file.open` | 文件 | `<input type=file>` 选文件 → `POST /api/struct/document/open` |
 * | `struct.file.save` | 文件 | `GET /api/struct/document.json` → 直接写盘（不可用则下载） |
 * | `struct.file.save-as` | 文件 | 先 `POST …/validate`；复制文档、换新 guid 后再写盘 |
 * | `struct.file.import` | 导入 | 同 open；文案明确"导入会替换当前文档（本轮无合并）" |
 * | `struct.file.import-dxf` | 导入 | DXF 线 → 框架 / 连接（P6.1，ADR-0031）：预览 → 确认导入，追加构件、一步撤销 |
 * | `struct.file.import-s2k` | 导入 | SAP2000 .s2k → 整份替换当前模型（P7.17，ADR-0053）：预览 → 确认导入，不压撤销点 |
 * | `struct.file.import-library` | 导入 | 打开材料库/截面库导入（复用定义对话框的 openLibrary 入口） |
 * | `struct.file.export-results` | 导出 | 多工况先选工况 → 下载 `results.csv?case=` |
 * | `struct.file.export-dxf` | 导出 | 结构模型 → 二维 DXF（P6.4，ADR-0037）：范围 / 单位 / 图层 / 点，直接下载 |
 * | `struct.file.export-s2k` | 导出 | 结构模型 → SAP2000 `.s2k`（P7.18，ADR-0055）：单位 / 直接下载（只读） |
 * | `struct.file.export-model` | 导出 | 下载 `model.csv` |
 *
 * ## 为什么客户端插件直接 fetch 这些端点
 *
 * 工作台数据源（`store.js` 文件头）只桥接**只读快照 + 两条事件**；文件页是
 * 宿主级能力（文件选择、写盘、下载），不属于工作台编排面。与其在宿主桥接层
 * 再造一组 `source.saveDocument()`（宿主不归本插件所有，也拿不到浏览器原生的
 * 文件选择/写盘能力），不如让命令直接调 HTTP——端点契约由
 * `examples/bio-demo-web/src/document-api.ts` 定义，响应体里的中文 message
 * 本来就是给界面看的一行话。
 *
 * ## 失败文案不做二次创作
 *
 * 服务端的 message 是**可操作**的（"还没有打开文档，无法下载：请先打开一个
 * 工作区"、"有多个工况，请用 ?case= 指定一个"）。这里把它原样交给 `notify`，
 * 只在状态栏加动作前缀（"保存失败："），否则用户拿着"出错了"没法定位。
 *
 * ## 保存的回落策略（这是本文件最重要的决策）
 *
 * 1. `showSaveFilePicker`（File System Access API）可用 → 直接写盘；
 * 2. 它不存在 / 自动化环境里没有可交互的保存对话框 → `<a download>` 下载，
 *    并**明确说"已改为下载"**——绝不假装写盘成功；
 * 3. 用户在原生对话框里按取消（`AbortError`）→ 什么都不做，也不下载。
 *
 * 第 2 条里"自动化环境"用的是 `navigator.webdriver`：无头/自动化浏览器没有
 * 原生保存对话框，调用 picker 只会立刻得到一个 `AbortError`，与"用户主动取消"
 * 无法区分。把两者混为一谈会有两种坏结果：要么自动化里永远存不下来，要么
 * 真人按取消却被下载一份文件。所以先在"没有对话框的环境"整条跳过 picker。
 *
 * ## 另存为 = 新文档
 *
 * 另存为会**复制**当前文档、换一个新的 `guid`（IFC GlobalId，见
 * `bio-core/src/identity.ts`），写完盘后把副本 `POST /document/open` 交给工作台：
 * 后续 Ctrl+S 保存的就是新文档，而不是"保存到旧名字、内容却来自副本"。
 * 校验放在复制之前，用当前文档回答"落盘会不会存下一份坏文档"。
 *
 * ## 未保存标记的两个事件
 *
 * 保存成功后广播 `bio:document-saved`，打开/导入/另存为成功后广播
 * `bio:document-opened`（detail 带 `guid`）。宿主（`app.js`）据此清掉状态栏的
 * `● 未保存`。为什么走窗口事件而不是 facade 新方法：与 `bio:document-replaced`
 * 同一个约定，跨插件/宿主通道不扩大 `ClientPluginApi` 契约（客户端插件只认
 * `api` 上的既有能力）。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { openMaterialDialog, openSectionDialog } from './definitions-dialog.js'
import { openDxfExportDialog, exportSummaryOf } from './dxf-export-dialog.js'
import { openS2kExportDialog, s2kExportSummaryOf } from './s2k-export-dialog.js'
import { openDxfImportDialog } from './dxf-import-dialog.js'
import { openS2kImportDialog } from './s2k-import-dialog.js'
import { openRecentDialog } from './recent-dialog.js'
import { t } from './i18n.js'
import { resolveConfirm } from './dialog-confirm.js'
import { guardDialogEntry } from './lock-rules.js'
import { DOCUMENT_REPLACED_EVENT } from './model-lock.js'
import { isEnvelopeEntry, isResponseSpectrumEntry } from './result-outcomes.js'

/* ─────────────────────────── 常量 ─────────────────────────── */

/** 端点表。与 `examples/bio-demo-web/server.ts` 的文件页路由一一对应。 */
export const FILE_ENDPOINTS = {
  document: '/api/struct/document.json',
  open: '/api/struct/document/open',
  validate: '/api/struct/document/validate',
  resultsCsv: '/api/struct/export/results.csv',
  modelCsv: '/api/struct/export/model.csv',
  state: '/api/struct/state',
  /**
   * DXF 导入（P6.1）：`{ action:'preview'|'apply', file:{name,dataBase64}, rules }`。
   * 预览与应用走同一个端点、同一份规则；服务端在 apply 时重新计算。
   */
  importDxf: '/api/struct/import-dxf',
  /**
   * SAP2000 `.s2k` 导入（P7.17）：`{ action:'preview'|'apply', file:{name,dataBase64} }`。
   * **apply 是整份替换**（不是 append）：成功后工作台文档换新 guid，不压撤销点。
   */
  importS2k: '/api/struct/import-s2k',
  /**
   * DXF 导出（P6.4）：`{ scope, memberIds?, units, layerMode, includeLinks?, ... }`。
   * 只读命令：锁定 / 求解中也能用；返回 base64 字节由客户端触发下载。
   */
  exportDxf: '/api/struct/export-dxf',
  /**
   * SAP2000 `.s2k` 导出（P7.18）：`{ units:'m'|'mm' }` → 文本 + 统计。
   * 只读命令：锁定 / 求解中也能用；返回的 `text` 由客户端编码成 Blob 下载。
   */
  exportS2k: '/api/struct/export-s2k',
  /**
   * 把当前文档写回**磁盘项目**的 `project.json`（宿主端点）。
   *
   * 非磁盘项目返回 200 + `{saved:false}`（不是错误）；命令据此决定是否走
   * 既有的 picker/下载回落。为什么先问它再取文档：磁盘项目里"保存"应当直接
   * 写回项目目录，而不是让用户每次都在浏览器里选一次位置。
   */
  workspaceSave: '/api/workspace/save',

  /**
   * M2：保存 / 另存为（统一文件 IO 的"写"入口）。
   *
   * - `save`：body 可选 `{sink}`；无 sink 时服务端按文档身份写回（文件路径 /
   *   磁盘项目），都没有就 400 `save-target-unknown`；
   * - `save-as`：body 必带 `{sink}`（`path` 写盘 / `download` 回字节）。
   */
  saveDocument: '/api/struct/document/save',
  saveDocumentAs: '/api/struct/document/save-as',
}

/** 文件页的选项卡 id（`bio-ui` 的 `PLATFORM_RIBBON_TABS`）。 */
export const FILE_TAB = 'file'

/**
 * 三个分组**稳定 id**（与任务表的「分组」列一致）。
 *
 * 显示名由 `groupLabel: () => t('workbench.group.*')` 提供：id 是分组键，
 * 切语言不变；标题在渲染/`refresh()` 时现算，不在模块加载时冻结。
 */
export const FILE_GROUP = 'file'
export const IMPORT_GROUP = 'import'
export const EXPORT_GROUP = 'export'

/** 文档下载的 MIME：带 charset，浏览器下载后用 UTF-8 打开。 */
export const DOCUMENT_MIME = 'application/json;charset=utf-8'

/**
 * CSV 下载的 MIME。内容里的 BOM 由服务端写（`export-csv.ts`），客户端不改一个字节。
 *
 * 注意：CSV 必须走 `Response.arrayBuffer()`。`Response.text()` 会按 UTF-8 解码
 * 并**去掉前导 BOM**，下载出来的文件就没有 BOM 了（Excel 在中文 Windows 上
 * 会按 GBK 解码、表头乱码）。这条踩过一次，单测用"text() 吃 BOM"的替身钉住。
 */
export const CSV_MIME = 'text/csv;charset=utf-8'

/** 保存/打开成功的窗口事件（宿主 `app.js` 据此清「● 未保存」）。 */
export const DOCUMENT_SAVED_EVENT = 'bio:document-saved'
export const DOCUMENT_OPENED_EVENT = 'bio:document-opened'

/**
 * 只改了几何、没换文档的事件（与 `bio-plugin-struct/client/store.js` 同名）。
 *
 * DXF 导入是**追加**构件 / 连接，不替换文档：工作台面板走 `reload()` 重读快照，
 * 视口只需要重拉 `/api/state` 的几何。与"生成/撤销"那条
 * `bio:document-replaced` 区分开——后者会让视口重开工作区并重新求解。
 */
export const GEOMETRY_CHANGED_EVENT = 'bio:struct-geometry-changed'

/** 三个非模态对话框的稳定 id（平台按 id 保证单实例 + 记忆位置）。 */
export const FILE_DIALOG_IDS = {
  saveAsConfirm: 'struct-workbench.file-save-as-confirm',
  exportResults: 'struct-workbench.file-export-results',
  importLibrary: 'struct-workbench.file-import-library',
}

/** 写入文件的三种结果（`writeTextFile` 的返回值 mode）。 */
export const SAVE_MODE = {
  picker: 'picker',
  download: 'download',
  cancelled: 'cancelled',
}

/** IFC GlobalId 的 64 字符表（与 `bio-core/src/identity.ts` 同一张表）。 */
const IFC_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$'

/** 22 位 IFC GlobalId 的长度。 */
const IFC_GUID_LENGTH = 22

/* ─────────────────────────── 小工具 ─────────────────────────── */

/** 任意异常 → 可显示的一行文本（`String` 对畸形对象可能抛，一并兜住）。 */
export function messageOf(error) {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return t('workbench.file.unknown-error')
  }
}

/** 安全 JSON 解析：不是 JSON 返回 `undefined`（调用方区分"没解析出来"）。 */
export function parseJsonSafe(text) {
  if (typeof text !== 'string' || text.trim() === '') return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * 从错误响应体里取**服务端原文**。
 *
 * 服务端统一用 `{ error: { code, message, field } }`；兼容旧版的
 * `{ error: "一句话" }`。两样都没有才退回 `HTTP <status>`——这时消息是客户端
 * 编的，不是服务端的，调用方仍会原样显示（至少不会是一句"出错了"）。
 */
export function serverMessageOf(payload, status) {
  const error = payload !== null && typeof payload === 'object' ? payload.error : undefined
  if (typeof error === 'string' && error.trim() !== '') return error
  if (error !== null && typeof error === 'object') {
    const message = error.message
    if (typeof message === 'string' && message.trim() !== '') return message
  }
  return `HTTP ${String(status)}`
}

/** 从**文本**响应体里取服务端错误文案（导出端点失败时响应体是 JSON）。 */
export function serverMessageFromBody(text, status) {
  return serverMessageOf(parseJsonSafe(text), status)
}

/**
 * 标准 base64 → 字节（另存为的「下载」分支：服务端回的是换了新 guid 的副本）。
 *
 * 浏览器 `atob`；非法输入返回 `undefined`（调用方报"响应形状不认识"，
 * 不拿空字节去触发一次 0 字节下载）。
 */
export function bytesFromBase64(text) {
  if (typeof text !== 'string' || text === '') return undefined
  try {
    const binary = atob(text)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    return bytes
  } catch {
    return undefined
  }
}

/**
 * 把一条问题折成 `code: message`。
 *
 * 畸形条目（`null`、缺 code/message、非对象）返回 `undefined` 由调用方跳过：
 * 展示口径宁可少一行，也不能把半截对象拼成"像样的问题"。
 */
export function issueTextOf(issue) {
  if (typeof issue === 'string' && issue.trim() !== '') return issue
  if (issue === null || typeof issue !== 'object' || Array.isArray(issue)) return undefined
  const code = typeof issue.code === 'string' ? issue.code.trim() : ''
  const message = typeof issue.message === 'string' ? issue.message.trim() : ''
  if (code === '' && message === '') return undefined
  if (message === '') return code
  return code === '' ? message : `${code}: ${message}`
}

/**
 * 问题清单 → 逐条可读文本（最多 `limit` 条，其余折成"另有 N 条"）。
 *
 * 服务端返回的 `issues` 是运行时数据（版本可能不一致），这里逐条校验而不是
 * `issues.map(...)`：畸形条目跳过，**不能让一个坏条目把整条提示吞掉**。
 *
 * @param {unknown} issues
 * @param {number} [limit]
 * @returns {string[]} 空数组 = 没有可显示的问题
 */
export function issueLines(issues, limit = 5) {
  if (!Array.isArray(issues) || issues.length === 0) return []
  const lines = []
  for (const issue of issues) {
    const text = issueTextOf(issue)
    if (text !== undefined) lines.push(text)
  }
  if (lines.length === 0) return []
  const shown = lines.slice(0, Math.max(1, limit))
  if (lines.length > shown.length) {
    shown.push(t('workbench.file.more-lines', { count: lines.length - shown.length }))
  }
  return shown
}

/** 问题清单 → 一行可读文本（`；` 分隔）。 */
export function formatIssues(issues, limit = 5) {
  return issueLines(issues, limit).join('；')
}

/** 问题清单里能显示出来的条数（与 `formatIssues` 同一口径）。 */
export function countIssues(issues) {
  if (!Array.isArray(issues)) return 0
  let count = 0
  for (const issue of issues) {
    if (issueTextOf(issue) !== undefined) count += 1
  }
  return count
}

/**
 * `Content-Disposition` → 文件名。
 *
 * 优先 RFC 5987 的 `filename*=UTF-8''…`（服务端把中文名放这里），
 * 退回 ASCII 的 `filename="…"`。`decodeURIComponent` 失败（被截断/非法转义）
 * **不抛异常**，退回 ASCII 兜底：下载文件名退化总比整个保存失败好。
 *
 * @param {string|undefined|null} header
 * @returns {string|undefined}
 */
export function fileNameFromContentDisposition(header) {
  if (typeof header !== 'string' || header.trim() === '') return undefined
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header)
  if (star !== null) {
    const raw = star[1].trim().replace(/^"(.*)"$/u, '$1')
    try {
      const decoded = decodeURIComponent(raw)
      if (decoded.trim() !== '') return decoded
    } catch {
      // 非法百分号转义：继续找 ASCII 兜底名。
    }
  }
  // 不能写成 `filename\s*=` 去误配 `filename*=`：`*` 挡在中间，正则不会命中。
  const plain = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(header)
  if (plain === null) return undefined
  const value = (plain[1] ?? plain[2] ?? '').trim()
  if (value === '') return undefined
  return value.replace(/\\(.)/g, '$1')
}

/**
 * 文件名清洗：非法字符 `/\:*?"<>|` 与 ASCII 控制字符 → `_`。
 *
 * 与服务端 `export-csv.ts` 的 `safeFileName` 同一规则（去掉 Windows 不接受的
 * 结尾点/空格）。这里只在**响应头没给文件名**时用来兜底，规则从简但不能
 * 造出 `文件 .json` 这种下载后被系统截断的名字。
 */
export function safeFileName(name, fallback = 'model') {
  const sanitize = (raw) =>
    String(raw)
      .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
      .trim()
      .replace(/[. ]+$/u, '')
  const primary = sanitize(name)
  if (primary !== '') return primary
  const backup = sanitize(fallback)
  return backup === '' ? 'model' : backup
}

/**
 * 响应头缺文件名时的默认名：文档的 `name` + `.bio.json`。
 *
 * 服务端永远给 `Content-Disposition`；这里只是"响应头被代理剥掉"时的兜底。
 * 解析不了文档就退回 `model.bio.json`——不编造一个看起来像用户文件的名字。
 */
export function defaultDocumentFileName(text, fallback = 'model.bio.json') {
  const document = parseJsonSafe(text)
  const name = document !== null && typeof document === 'object' ? document.name : undefined
  if (typeof name !== 'string' || name.trim() === '') return fallback
  return `${safeFileName(name.trim())}.bio.json`
}

/** 文档 JSON 文本里的 `guid`（没有/形状不对 → `undefined`，不猜）。 */
export function readDocumentGuid(text) {
  const document = parseJsonSafe(text)
  if (document === null || typeof document !== 'object' || Array.isArray(document)) return undefined
  const guid = document.guid
  return typeof guid === 'string' && guid !== '' ? guid : undefined
}

/**
 * 从结果快照里读**可导出 CSV** 的工况/组合名清单。
 *
 * ADR-0074：`run.result.cases` 是每工况判别联合，`combinations` 独立。
 * ADR-0075：反应谱工况（位移 / 端力 / 反力幅值）与含 RSA 的组合包络也是
 * 结果，必须进入导出选择器并标注清楚；模态/屈曲/时程仍不进入。
 *
 * 形状不对一律空数组：调用方据此走"让服务端回答"的路径。
 */
export function caseNamesOf(snapshot) {
  return caseChoicesOf(snapshot).map((choice) => choice.value)
}

/**
 * 导出结果时可选的工况 / 组合（value = 传给服务端的原名，label = 带类型标注）。
 *
 * label 只用于界面选择，**不改** value：服务端按原名查结果。反应谱标
 * 「反应谱（幅值）」、含 RSA 的组合标「组合包络」，避免用户把它们当静力结果。
 *
 * @param {unknown} snapshot
 * @returns {{value: string, label: string}[]}
 */
export function caseChoicesOf(snapshot) {
  const result = snapshot !== null && typeof snapshot === 'object' ? snapshot.run?.result : undefined
  if (result === null || result === undefined || typeof result !== 'object') return []
  const choices = []
  if (result.cases !== null && typeof result.cases === 'object' && !Array.isArray(result.cases)) {
    for (const [name, entry] of Object.entries(result.cases)) {
      if (name === '' || entry === null || typeof entry !== 'object') continue
      if (
        entry.kind === 'static' ||
        entry.kind === 'nonlinear' ||
        entry.kind === 'p-delta' ||
        entry.kind === 'arc-length'
      ) {
        choices.push({ value: name, label: name })
      } else if (isResponseSpectrumEntry(entry)) {
        choices.push({
          value: name,
          label: t('workbench.file.case-option.response-spectrum', { name }),
        })
      }
    }
  }
  if (
    result.combinations !== null &&
    typeof result.combinations === 'object' &&
    !Array.isArray(result.combinations)
  ) {
    for (const [name, combination] of Object.entries(result.combinations)) {
      if (name === '') continue
      choices.push({
        value: name,
        label: isEnvelopeEntry(combination)
          ? t('workbench.file.case-option.envelope', { name })
          : name,
      })
    }
  }
  return choices
}

/* ─────────────────────────── GUID ─────────────────────────── */

/** 把 0..2^length-1 的整数编成 `length` 位 64 进制（高位在前，与 bio-core 一致）。 */
function ifcB64(value, length) {
  let out = ''
  for (let i = length - 1; i >= 0; i--) {
    out += IFC_CHARS[Math.floor(value / 64 ** i) % 64]
  }
  return out
}

/**
 * 16 字节 → IFC GlobalId。
 *
 * 与 `bio-core/src/identity.ts` 的 `encodeIfcGuid` 同一算法：首字节 2 字符，
 * 其后每 3 字节 4 字符，共 22 字符。**为什么在这里复制一份**：客户端插件是
 * 浏览器原样下发的 ES module，不参与 TS 工程、不能 import 工作区包（裸模块
 * 说明符解析不到），只能把这段 20 行的纯函数抄过来。
 */
function encodeGuidBytes(bytes) {
  let out = ifcB64(bytes[0], 2)
  for (let i = 1; i < 16; i += 3) {
    out += ifcB64((bytes[i] << 16) + (bytes[i + 1] << 8) + bytes[i + 2], 4)
  }
  return out
}

/** 标准 UUID（36 或 32 位十六进制）→ IFC GlobalId。 */
export function encodeIfcGuid(uuid) {
  const hex = String(uuid).replace(/-/g, '').toLowerCase()
  if (!/^[0-9a-f]{32}$/.test(hex)) {
    throw new Error(t('workbench.file.invalid-uuid', { uuid: JSON.stringify(uuid) }))
  }
  const bytes = new Uint8Array(16)
  for (let i = 0; i < 16; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return encodeGuidBytes(bytes)
}

/**
 * 生成一个新的文档 guid（22 位 IFC GlobalId）。
 *
 * 优先 `crypto.randomUUID()`；非安全上下文（`http://` 非 localhost）下它不存在，
 * 退回 `crypto.getRandomValues`；再没有才用 `Math.random`。最后这条只用于
 * "另存为副本"的文档标识（不是安全凭据），并保留了 UUID v4 的版本/变体位。
 */
export function newDocumentGuid() {
  const cryptoImpl = globalThis.crypto
  if (cryptoImpl !== null && typeof cryptoImpl === 'object') {
    if (typeof cryptoImpl.randomUUID === 'function') {
      return encodeIfcGuid(cryptoImpl.randomUUID())
    }
    if (typeof cryptoImpl.getRandomValues === 'function') {
      const bytes = new Uint8Array(16)
      cryptoImpl.getRandomValues(bytes)
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      return encodeGuidBytes(bytes)
    }
  }
  const bytes = new Uint8Array(16)
  for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  return encodeGuidBytes(bytes)
}

/**
 * 复制一份文档并换上新的 `guid`（另存为 = 新文档）。
 *
 * `JSON.parse` 已经给出与新对象无共享引用的副本，这里只改根上的 guid。
 * 传入的文本不是对象（数组/标量/坏 JSON）时抛可读错误——保存前的最后一道
 * 自检，比写出一个后续打不开的文件好。
 *
 * @param {string} text 当前文档的 JSON 文本（来自 `GET /document.json`）
 * @param {string} guid 新 guid
 * @returns {Record<string, unknown>}
 */
export function copyDocumentWithNewGuid(text, guid) {
  let document
  try {
    document = JSON.parse(text)
  } catch (error) {
    throw new Error(t('workbench.file.invalid-json', { message: messageOf(error) }))
  }
  if (document === null || typeof document !== 'object' || Array.isArray(document)) {
    throw new Error(t('workbench.file.not-object'))
  }
  document.guid = guid
  return document
}

/* ─────────────────────────── HTTP 客户端 ─────────────────────────── */

/** 读响应头里的 Content-Disposition；`fetch` 的 `Headers` 与测试替身都支持 `get`。 */
function headerOf(response, name) {
  try {
    const headers = response?.headers
    if (headers !== null && typeof headers === 'object' && typeof headers.get === 'function') {
      const value = headers.get(name)
      return typeof value === 'string' ? value : undefined
    }
  } catch {
    // 读头失败不影响正文：文件名会退回默认名。
  }
  return undefined
}

/**
 * 文件页的 HTTP 适配（可注入 `fetch`，Node 测试直接用假响应）。
 *
 * 所有方法**永远 resolve**：网络异常也折成 `{ ok: false, message }`，让命令
 * 层只有一条失败分支；返回里的 `message` 是服务端原文（网络异常是异常原文）。
 */
export function createFileClient({ fetch: fetchImpl, endpoints = FILE_ENDPOINTS } = {}) {
  const url = { ...FILE_ENDPOINTS, ...(endpoints ?? {}) }

  function requireFetch() {
    const fn = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch
    if (typeof fn !== 'function') {
      throw new Error(t('workbench.file.no-fetch'))
    }
    return fn
  }

  async function readText(response) {
    try {
      const text = await response.text()
      return typeof text === 'string' ? text : ''
    } catch {
      return ''
    }
  }

  async function readJson(response) {
    try {
      return await response.json()
    } catch {
      return undefined
    }
  }

  /** 响应体 → 原始字节（CSV 的 BOM 不能被文本解码吃掉）。 */
  async function readBytes(response) {
    try {
      const buffer = await response.arrayBuffer()
      return buffer instanceof ArrayBuffer
        ? new Uint8Array(buffer)
        : buffer instanceof Uint8Array
          ? buffer
          : new Uint8Array(0)
    } catch {
      return new Uint8Array(0)
    }
  }

  /**
   * 路径目标（M1）的服务端响应 → `{ok:true, saved:true, savedPath, bytes}`。
   *
   * 返回 `undefined` = 响应不是 JSON（旧服务端不认识 `sink`，仍回了文件字节），
   * 由调用方按下载处理——**不把旧服务端的 CSV 当成保存成功**。
   */
  async function readSavedExport(response, fallbackFileName) {
    const type = (headerOf(response, 'content-type') ?? '').toLowerCase()
    if (!type.includes('application/json')) return undefined
    const payload = await readJson(response)
    if (payload === null || typeof payload !== 'object' || payload.ok !== true) {
      return {
        ok: false,
        status: response.status,
        message: serverMessageOf(payload, response.status),
      }
    }
    const savedPath = typeof payload.savedPath === 'string' ? payload.savedPath.trim() : ''
    if (savedPath === '') {
      return {
        ok: false,
        status: response.status,
        message: t('workbench.file.saved-path-missing'),
      }
    }
    return {
      ok: true,
      saved: true,
      savedPath,
      bytes: typeof payload.bytes === 'number' ? payload.bytes : 0,
      fileName:
        typeof payload.filename === 'string' && payload.filename !== ''
          ? payload.filename
          : fallbackFileName,
    }
  }

  /** `GET /api/struct/document.json`：当前文档的 JSON 文本 + 下载文件名。 */
  async function getDocument() {
    let response
    try {
      response = await requireFetch()(url.document, { headers: { accept: 'application/json' } })
    } catch (error) {
      return { ok: false, message: messageOf(error) }
    }
    const text = await readText(response)
    if (response.ok !== true) {
      return { ok: false, status: response.status, message: serverMessageFromBody(text, response.status) }
    }
    const fileName =
      fileNameFromContentDisposition(headerOf(response, 'content-disposition')) ??
      defaultDocumentFileName(text)
    return { ok: true, text, fileName }
  }

  /**
   * `POST /api/struct/document/open`：把文件文本直接放进 `document` 字段。
   *
   * 服务端接受"JSON 文本"这种形态（`parseDocumentField`），所以客户端**不先
   * 自己 JSON.parse**：被截断的文件由服务端回答"document 字段是字符串，但不是
   * 合法 JSON"，这正是要原样显示给用户的那句话。
   */
  /**
   * `POST /api/struct/document/open` 的响应判定（两条载荷形态共用）。
   *
   * 200 但形状不认识 = 失败：不把"没读懂响应"当成"打开成功"（决策不能猜）。
   */
  function parseOpenResponse(response) {
    return readJson(response).then((payload) => {
      const issues = Array.isArray(payload?.issues) ? payload.issues : []
      if (response.ok !== true) {
        return {
          ok: false,
          status: response.status,
          message: serverMessageOf(payload, response.status),
          issues,
        }
      }
      if (payload === null || typeof payload !== 'object' || payload.ok !== true) {
        return {
          ok: false,
          status: response.status,
          message: t('workbench.file.open-missing-ok'),
          issues,
        }
      }
      return {
        ok: true,
        // analysisBlocked 是决策字段：只有明确的 false 才允许分析（fail-closed，
        // 与 store.js / struct-workbench-bridge.js 同一口径）。
        analysisBlocked: payload.analysisBlocked !== false,
        issues,
      }
    })
  }

  async function openDocument(documentText) {
    let response
    try {
      response = await requireFetch()(url.open, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ document: documentText }),
      })
    } catch (error) {
      return { ok: false, message: messageOf(error), issues: [] }
    }
    return parseOpenResponse(response)
  }

  /**
   * `POST /api/struct/document/open` 的 `{ source }` 形态（M0）。
   *
   * 路径来源由**服务端**读文件，再走与 `{document}` 完全相同的
   * parse → validate → open；客户端只传 `{kind:'path', path}`，不碰文件内容。
   * 上传来源仍走 `{document}`（文本），保持旧契约不变。
   */
  async function openDocumentSource(source) {
    let response
    try {
      response = await requireFetch()(url.open, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ source }),
      })
    } catch (error) {
      return { ok: false, message: messageOf(error), issues: [] }
    }
    return parseOpenResponse(response)
  }

  /** `POST /api/struct/document/validate`：只校验，不替换文档。 */
  async function validateDocument(documentText) {
    let response
    try {
      response = await requireFetch()(url.validate, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ document: documentText }),
      })
    } catch (error) {
      return { ok: false, message: messageOf(error), issues: [] }
    }
    const payload = await readJson(response)
    const issues = Array.isArray(payload?.issues) ? payload.issues : []
    if (response.ok !== true) {
      return { ok: false, status: response.status, message: serverMessageOf(payload, response.status), issues }
    }
    if (payload === null || typeof payload !== 'object' || typeof payload.ok !== 'boolean') {
      return {
        ok: false,
        status: response.status,
        message: t('workbench.file.validate-missing-ok'),
        issues,
      }
    }
    return {
      ok: true,
      valid: payload.ok === true,
      issues,
    }
  }

  /** `GET /api/struct/state`：取工况 / 组合选项（含类型标注，导出结果时选工况）。 */
  async function readCaseChoices() {
    let response
    try {
      response = await requireFetch()(url.state, { headers: { accept: 'application/json' } })
    } catch (error) {
      return { ok: false, message: messageOf(error) }
    }
    const payload = await readJson(response)
    if (response.ok !== true) {
      return {
        ok: false,
        status: response.status,
        message: serverMessageOf(payload, response.status),
      }
    }
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      return { ok: false, message: t('workbench.file.not-json', { url: url.state }) }
    }
    const choices = caseChoicesOf(payload)
    return {
      ok: true,
      names: choices.map((choice) => choice.value),
      choices,
    }
  }

  /** 兼容旧接口：只返回工况 / 组合名（值来自同一份选择清单）。 */
  async function readCaseNames() {
    const result = await readCaseChoices()
    if (result.ok !== true) return result
    return { ok: true, names: result.names }
  }

  /** `GET /api/struct/export/results.csv?case=`（M1：可带 `sink=path&path=`）。 */
  async function exportResults(caseName, sink) {
    const base = url.resultsCsv
    const search = new URLSearchParams()
    if (typeof caseName === 'string' && caseName !== '') search.set('case', caseName)
    if (sink !== null && typeof sink === 'object' && sink.kind === 'path') {
      // GET 没有请求体：目标只能走 query（服务端 `resolveFileSinkQuery`）。
      search.set('sink', 'path')
      search.set('path', String(sink.path))
    }
    const query = search.toString()
    const target = query === '' ? base : `${base}?${query}`
    let response
    try {
      response = await requireFetch()(target, {
        headers: { accept: sink?.kind === 'path' ? 'application/json' : 'text/csv' },
      })
    } catch (error) {
      return { ok: false, message: messageOf(error) }
    }
    if (response.ok !== true) {
      const text = await readText(response)
      return { ok: false, status: response.status, message: serverMessageFromBody(text, response.status) }
    }
    const fallback =
      typeof caseName === 'string' && caseName !== ''
        ? `results-${safeFileName(caseName, 'case')}.csv`
        : 'results.csv'
    // 路径目标：服务端回 `{ok:true,savedPath,bytes}`，不写字节；否则仍是 CSV 字节。
    if (sink !== null && typeof sink === 'object' && sink.kind === 'path') {
      const saved = await readSavedExport(response, fallback)
      if (saved !== undefined) return saved
    }
    // 必须拿**原始字节**：`Response.text()` 会按 UTF-8 解码并去掉前导 BOM，
    // 而 BOM 是 Excel 在中文 Windows 上按 UTF-8 打开 CSV 的唯一标记
    // （见 export-csv.ts 文件头）。文本通道会把 BOM 吃掉，下载下来的表就乱码。
    const bytes = await readBytes(response)
    return {
      ok: true,
      bytes,
      fileName: fileNameFromContentDisposition(headerOf(response, 'content-disposition')) ?? fallback,
    }
  }

  /** `GET /api/struct/export/model.csv`（M1：可带 `sink=path&path=`）。 */
  async function exportModel(sink) {
    const base = url.modelCsv
    let target = base
    if (sink !== null && typeof sink === 'object' && sink.kind === 'path') {
      target = `${base}?sink=path&path=${encodeURIComponent(String(sink.path))}`
    }
    let response
    try {
      response = await requireFetch()(target, {
        headers: { accept: sink?.kind === 'path' ? 'application/json' : 'text/csv' },
      })
    } catch (error) {
      return { ok: false, message: messageOf(error) }
    }
    if (response.ok !== true) {
      const text = await readText(response)
      return { ok: false, status: response.status, message: serverMessageFromBody(text, response.status) }
    }
    if (sink !== null && typeof sink === 'object' && sink.kind === 'path') {
      const saved = await readSavedExport(response, 'model.csv')
      if (saved !== undefined) return saved
    }
    const bytes = await readBytes(response)
    return {
      ok: true,
      bytes,
      fileName: fileNameFromContentDisposition(headerOf(response, 'content-disposition')) ?? 'model.csv',
    }
  }

  /**
   * `POST /api/workspace/save`：把工作台当前文档写回当前磁盘项目。
   *
   * 返回形状三态（与端点契约一致）：
   *  - `{ ok: true, saved: true, path }`：已写回，命令层直接报"已保存到项目目录"；
   *  - `{ ok: true, saved: false, reason }`：当前不是磁盘项目，命令层走原有回落；
   *  - `{ ok: false, message }`：请求/写盘失败，原样显示服务端 message。
   *
   * 永远 resolve（与其它方法同一条约定），调用层只有一条失败分支。
   */
  async function saveWorkspaceProject() {
    let response
    try {
      response = await requireFetch()(url.workspaceSave, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: '{}',
      })
    } catch (error) {
      return { ok: false, message: messageOf(error) }
    }
    const payload = await readJson(response)
    if (response.ok !== true) {
      return {
        ok: false,
        status: response.status,
        message: serverMessageOf(payload, response.status),
      }
    }
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      return { ok: false, message: t('workbench.file.workspace-save-bad-response') }
    }
    if (payload.saved === true) {
      return {
        ok: true,
        saved: true,
        path: typeof payload.path === 'string' ? payload.path : '',
      }
    }
    // saved 缺失也按"不是磁盘项目"处理：端点旧版本不认识这个请求时，回落是
    // 安全行为（下载一份），绝不能说成"已保存到项目目录"。
    return {
      ok: true,
      saved: false,
      reason: typeof payload.reason === 'string' ? payload.reason : '',
    }
  }

  /**
   * `GET /api/struct/state` 的 `documentIdentity`（M2）。
   *
   * 保存命令据此选分支：`file` 写回原路径、`workspace` 走既有项目保存流程、
   * `null` 提示先打开 / 另存为。旧服务端没有这个字段时同样返回 `null`——
   * 把"不知道"当成"有目标"会把外部文档误写进某个项目。
   */
  async function readDocumentIdentity() {
    let response
    try {
      response = await requireFetch()(url.state, { headers: { accept: 'application/json' } })
    } catch (error) {
      return { ok: false, message: messageOf(error) }
    }
    const payload = await readJson(response)
    if (response.ok !== true) {
      return {
        ok: false,
        status: response.status,
        message: serverMessageOf(payload, response.status),
      }
    }
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      return { ok: false, message: t('workbench.file.not-json', { url: url.state }) }
    }
    // 字段**缺失**（旧服务端）与字段为 null（新服务端、确实没有身份）必须区分：
    // 前者要回落到既有项目保存流程，后者才提示"先打开/另存为"。
    const hasIdentityField = Object.prototype.hasOwnProperty.call(payload, 'documentIdentity')
    if (!hasIdentityField) return { ok: true, identity: null, legacy: true }
    const raw = payload.documentIdentity
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: true, identity: null }
    }
    if (raw.kind === 'file') {
      const path = typeof raw.path === 'string' ? raw.path.trim() : ''
      if (path === '') return { ok: true, identity: null }
      return {
        ok: true,
        identity: {
          kind: 'file',
          path,
          name: typeof raw.name === 'string' && raw.name !== '' ? raw.name : path,
        },
      }
    }
    if (raw.kind === 'workspace') {
      const workspaceId = typeof raw.workspaceId === 'string' ? raw.workspaceId : ''
      if (workspaceId === '') return { ok: true, identity: null }
      return { ok: true, identity: { kind: 'workspace', workspaceId } }
    }
    return { ok: true, identity: null }
  }

  /** 保存端点响应 → 统一结果（`ok:false` 时 message 是服务端原文）。 */
  function parseSaveResponse(response, payload) {
    const issues = Array.isArray(payload?.issues) ? payload.issues : []
    if (response.ok !== true) {
      return {
        ok: false,
        status: response.status,
        message: serverMessageOf(payload, response.status),
        issues,
      }
    }
    if (payload === null || typeof payload !== 'object' || payload.ok !== true) {
      return { ok: false, status: response.status, message: t('workbench.file.save-missing-ok'), issues }
    }
    return {
      ok: true,
      savedPath: typeof payload.savedPath === 'string' ? payload.savedPath : '',
      bytes: typeof payload.bytes === 'number' ? payload.bytes : 0,
      identity:
        payload.identity !== null && typeof payload.identity === 'object' ? payload.identity : null,
      ...(typeof payload.bytesBase64 === 'string' ? { bytesBase64: payload.bytesBase64 } : {}),
      ...(typeof payload.filename === 'string' ? { filename: payload.filename } : {}),
      ...(typeof payload.newGuid === 'string' ? { newGuid: payload.newGuid } : {}),
      ...(typeof payload.warning === 'string' ? { warning: payload.warning } : {}),
      ...(payload.overwrote === true ? { overwrote: true } : {}),
      ...(issues.length === 0 ? {} : { issues }),
    }
  }

  /**
   * `POST /api/struct/document/save`（M2）：写回原路径 / 磁盘项目。
   *
   * 不传 `sink` = 让服务端按文档身份决定目标；带 `{kind:'path'}` 时写到指定
   * 路径并把身份切过去（保存目标由用户在保存对话框里选）。
   */
  async function saveDocument(sink) {
    let response
    try {
      response = await requireFetch()(url.saveDocument, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(sink === undefined ? {} : { sink }),
      })
    } catch (error) {
      return { ok: false, message: messageOf(error), issues: [] }
    }
    return parseSaveResponse(response, await readJson(response))
  }

  /**
   * `POST /api/struct/document/save-as`（M2）：复制换新 guid，写盘或回字节下载。
   *
   * @param {{ sink: { kind: 'path', path: string } | { kind: 'download' }, allowIssues?: boolean }} options
   */
  async function saveDocumentAs(options = {}) {
    const sink = options !== null && typeof options === 'object' ? options.sink : undefined
    if (sink === null || typeof sink !== 'object') {
      return { ok: false, message: t('workbench.file.save-as-sink-missing'), issues: [] }
    }
    let response
    try {
      response = await requireFetch()(url.saveDocumentAs, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          sink,
          ...(options.allowIssues === true ? { allowIssues: true } : {}),
        }),
      })
    } catch (error) {
      return { ok: false, message: messageOf(error), issues: [] }
    }
    return parseSaveResponse(response, await readJson(response))
  }

  /**
   * `POST /api/struct/import-dxf`：DXF 导入的预览 / 应用。
   *
   * 服务端在 `apply` 时**重新计算**计划（不信任客户端预览的计数），所以这里
   * 只把"用户看到的规则"原样发过去；返回的报告就是服务端算出的那一份。
   */
  async function importDxf(payload) {
    let response
    try {
      response = await requireFetch()(url.importDxf, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload ?? {}),
      })
    } catch (error) {
      return { ok: false, message: messageOf(error), issues: [] }
    }
    const body = await readJson(response)
    const issues = Array.isArray(body?.issues) ? body.issues : []
    if (response.ok !== true) {
      return {
        ok: false,
        status: response.status,
        message: serverMessageOf(body, response.status),
        issues,
        // 空模型 / 无几何可导出时服务端把 skipped 原因一并带回；原样交给对话框，
        // 用户才能看到"到底哪些几何写不了"，而不是只有一句"导出失败"。
        skipped: Array.isArray(body?.skipped) ? body.skipped : [],
      }
    }
    if (body === null || typeof body !== 'object' || body.ok !== true) {
      // 200 但形状不认识：不把"没读懂响应"当成"导入成功"（决策不能猜）。
      return {
        ok: false,
        status: response.status,
        message: t('workbench.file.open-missing-ok'),
        issues,
      }
    }
    return {
      ok: true,
      action: body.action,
      report: body.report,
      ...(body.applied === undefined ? {} : { applied: body.applied }),
      issues,
    }
  }

  /**
   * `POST /api/struct/import-s2k`：SAP2000 导入的预览 / 应用。
   *
   * 与 DXF 导入同一条约定：apply 时服务端**重新解析并映射**（不信任客户端
   * 预览的计数），返回的报告就是会被写入的那一份。差别只在写入语义：
   * apply 整份替换文档，返回 `applied` 与 `session`（撤销语义说明）。
   */
  async function importS2k(payload) {
    let response
    try {
      response = await requireFetch()(url.importS2k, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload ?? {}),
      })
    } catch (error) {
      return { ok: false, message: messageOf(error), issues: [] }
    }
    const body = await readJson(response)
    const issues = Array.isArray(body?.issues) ? body.issues : []
    if (response.ok !== true) {
      return {
        ok: false,
        status: response.status,
        message: serverMessageOf(body, response.status),
        issues,
      }
    }
    if (body === null || typeof body !== 'object' || body.ok !== true) {
      return {
        ok: false,
        status: response.status,
        message: t('workbench.file.open-missing-ok'),
        issues,
      }
    }
    return {
      ok: true,
      action: body.action,
      report: body.report,
      ...(body.applied === undefined ? {} : { applied: body.applied }),
      ...(body.session === undefined ? {} : { session: body.session }),
      issues,
    }
  }

  /**
   * `POST /api/struct/export-dxf`：结构模型 → DXF 字节（base64）。
   *
   * 返回形状与导入同一条约定：失败永远是 `{ok:false,message,issues}`，调用层
   * 只有一条失败分支；成功把服务端的统计 / 图层 / skipped 原样带出。
   */
  async function exportDxf(payload) {
    let response
    try {
      response = await requireFetch()(url.exportDxf, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload ?? {}),
      })
    } catch (error) {
      return { ok: false, message: messageOf(error), issues: [] }
    }
    const body = await readJson(response)
    const issues = Array.isArray(body?.issues) ? body.issues : []
    if (response.ok !== true) {
      return {
        ok: false,
        status: response.status,
        message: serverMessageOf(body, response.status),
        issues,
        // 空模型 / 无几何可导出时服务端把 skipped 原因一并带回；原样交给对话框，
        // 用户才能看到"到底哪些几何写不了"，而不是只有一句"导出失败"。
        skipped: Array.isArray(body?.skipped) ? body.skipped : [],
      }
    }
    if (body === null || typeof body !== 'object' || body.ok !== true) {
      // 200 但形状不认识：不把"没读懂响应"当成"导出成功"（决策不能猜）。
      return {
        ok: false,
        status: response.status,
        message: t('workbench.dxfExport.bad-response'),
        issues,
      }
    }
    return { ...body, ok: true, issues }
  }

  /**
   * `POST /api/struct/export-s2k`：结构模型 → SAP2000 `.s2k` 文本。
   *
   * 与 DXF 导出同一条约定：失败永远是 `{ok:false,message,issues,skipped}`，
   * 成功把服务端的 text / filename / stats / skipped 原样带出（文本由对话框编码下载）。
   */
  async function exportS2k(payload) {
    let response
    try {
      response = await requireFetch()(url.exportS2k, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload ?? {}),
      })
    } catch (error) {
      return { ok: false, message: messageOf(error), issues: [] }
    }
    const body = await readJson(response)
    const issues = Array.isArray(body?.issues) ? body.issues : []
    if (response.ok !== true) {
      return {
        ok: false,
        status: response.status,
        message: serverMessageOf(body, response.status),
        issues,
        skipped: Array.isArray(body?.skipped) ? body.skipped : [],
      }
    }
    if (body === null || typeof body !== 'object' || body.ok !== true) {
      // 200 但形状不认识：不把"没读懂响应"当成"导出成功"（决策不能猜）。
      return {
        ok: false,
        status: response.status,
        message: t('workbench.s2kExport.bad-response'),
        issues,
      }
    }
    return { ...body, ok: true, issues }
  }

  return {
    getDocument,
    openDocument,
    openDocumentSource,
    validateDocument,
    readCaseNames,
    readCaseChoices,
    exportResults,
    exportModel,
    exportDxf,
    exportS2k,
    saveWorkspaceProject,
    // M2：文档身份 + 保存 / 另存为（文件路径 / 磁盘项目 / 下载三态）。
    readDocumentIdentity,
    saveDocument,
    saveDocumentAs,
    importDxf,
    importS2k,
  }
}

/* ─────────────────────────── 选文件 / 写盘 / 下载 ─────────────────────────── */

/**
 * 用 `<input type=file>` 选一个 JSON 文件并读成文本。
 *
 * 返回 `undefined` = 用户取消。`accept=".json,application/json"` 只是过滤器，
 * 不是校验：内容层的判断永远交给服务端的 `/document/open`（版本门 + 文档校验）。
 */
export async function pickJsonFile({ documentRef = globalThis.document } = {}) {
  if (documentRef === null || typeof documentRef !== 'object' || typeof documentRef.createElement !== 'function') {
    throw new Error(t('workbench.file.no-document'))
  }
  return new Promise((resolve, reject) => {
    const input = documentRef.createElement('input')
    input.type = 'file'
    input.accept = '.json,application/json'
    input.style.cssText = 'display:none'
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      try {
        input.remove?.()
      } catch {
        // 摘不下来不影响结果；input 是隐藏的，留在 DOM 里也看不见。
      }
      resolve(value)
    }
    const fail = (error) => {
      if (settled) return
      settled = true
      try {
        input.remove?.()
      } catch {
        // 同上。
      }
      reject(error)
    }
    input.addEventListener('change', () => {
      const files = input.files
      const file = files !== null && typeof files === 'object' ? files[0] : undefined
      if (file === undefined || file === null) {
        finish(undefined)
        return
      }
      let text
      try {
        text = file.text()
      } catch (error) {
        fail(new Error(t('workbench.file.read-text-failed', { message: messageOf(error) })))
        return
      }
      Promise.resolve(text).then(
        (value) => {
          if (typeof value !== 'string') {
            fail(new Error(t('workbench.file.read-text-empty')))
            return
          }
          finish({
      name:
        typeof file.name === 'string' && file.name !== ''
          ? file.name
          : t('workbench.file.unnamed-json'),
      text: value,
    })
        },
        (error) =>
      fail(new Error(t('workbench.file.read-text-failed', { message: messageOf(error) }))),
      )
    })
    // Chrome 的 file input 有 `cancel` 事件；没有它的浏览器只能等 change。
    input.addEventListener('cancel', () => finish(undefined))
    const parent = documentRef.body
    if (parent !== null && typeof parent === 'object' && typeof parent.append === 'function') {
      parent.append(input)
    }
    if (typeof input.click !== 'function') {
      fail(new Error(t('workbench.file.picker-unavailable')))
      return
    }
    input.click()
  })
}

/** 保存对话框的扩展名过滤器（picker 的 `types[].accept` 要求以 `.` 开头）。 */
function pickerAcceptTypes(fileName, mime) {
  const lower = String(fileName).toLowerCase()
  const extension = lower.endsWith('.csv') ? '.csv' : lower.endsWith('.json') ? '.json' : ''
  const base = String(mime).split(';')[0].trim()
  return [{ description: t('workbench.file.description'), accept: extension === '' ? { [base]: [] } : { [base]: [extension] } }]
}

/** `AbortError` = 用户关掉了原生保存对话框（不是失败，也不是"写完了"）。 */
function isAbortError(error) {
  return error !== null && typeof error === 'object' && error.name === 'AbortError'
}

/**
 * 触发一次浏览器下载（`<a download>`）。
 *
 * 这是 File System Access API 的回落路径，也是两个 CSV 导出的唯一落盘方式。
 *
 * **传 `bytes` 而不是 `text`** 时内容按原始字节写进 Blob：CSV 的 BOM 必须
 * 保留（`Response.text()` 会吃掉它），JSON 走 `text` 即可。
 *
 * `URL.revokeObjectURL` 放在 `setTimeout` 之后：立刻 revoke 在部分浏览器里会
 * 取消尚未开始的下载。
 */
export function downloadFile({
  fileName,
  text,
  bytes,
  mime = 'text/plain;charset=utf-8',
  documentRef = globalThis.document,
  urlApi = globalThis.URL,
  BlobCtor = globalThis.Blob,
  setTimeoutFn = globalThis.setTimeout,
} = {}) {
  if (
    documentRef === null ||
    typeof documentRef !== 'object' ||
    typeof documentRef.createElement !== 'function'
  ) {
    throw new Error(t('workbench.file.no-document-download'))
  }
  // `URL` 是**函数**（构造函数），不是对象：只判 `typeof === 'object'` 会把浏览器里
  // 这个对象当成"不存在"，保存/导出全部报「当前环境没有 URL.createObjectURL」。
  // 实测踩过（Playwright 点「文件→保存」直接失败），所以这里接受 object 或 function。
  if (
    urlApi === null ||
    (typeof urlApi !== 'object' && typeof urlApi !== 'function') ||
    typeof urlApi.createObjectURL !== 'function'
  ) {
    throw new Error(t('workbench.file.no-create-object-url'))
  }
  if (typeof BlobCtor !== 'function') {
    throw new Error(t('workbench.file.no-blob'))
  }
  // 有 bytes 就用 bytes：CSV 的 BOM 与换行必须一个字节不改地写进文件。
  const parts = bytes !== undefined && bytes !== null ? [bytes] : [typeof text === 'string' ? text : '']
  const blob = new BlobCtor(parts, { type: mime })
  const href = urlApi.createObjectURL(blob)
  const anchor = documentRef.createElement('a')
  anchor.href = href
  anchor.download = fileName
  anchor.style.cssText = 'display:none'
  const parent = documentRef.body
  if (parent !== null && typeof parent === 'object' && typeof parent.append === 'function') {
    parent.append(anchor)
  }
  anchor.click()
  try {
    anchor.remove?.()
  } catch {
    // 摘不掉也不影响：隐藏元素，浏览器下载已经由 click 触发。
  }
  const revoke = () => {
    try {
      urlApi.revokeObjectURL?.(href)
    } catch {
      // revoke 失败只泄漏一个 blob URL，不影响已触发的下载。
    }
  }
  if (typeof setTimeoutFn === 'function') setTimeoutFn(revoke, 1000)
  else revoke()
}

/** 自动化/无头浏览器没有可交互的保存对话框（见文件头的"回落策略"）。 */
function hasInteractiveSaveDialog(env) {
  const nav = env !== null && typeof env === 'object' ? env.navigator : undefined
  return nav === null || typeof nav !== 'object' ? true : nav.webdriver !== true
}

/**
 * 把文本写到磁盘：优先 `showSaveFilePicker`，否则下载。
 *
 * 返回值里 `mode` 三态（`SAVE_MODE`）；下载时附带**为什么**没走直接写盘
 * （`pickerAvailable` / `skipped` / `reason`），命令层据此给出可操作提示。
 *
 * @param {{
 *   fileName: string,
 *   text: string,
 *   mime?: string,
 *   picker?: Function,
 *   download?: Function,
 *   env?: object,
 * }} options
 * @returns {Promise<{ mode: string, pickerAvailable: boolean, skipped?: string, reason?: string }>}
 */
export async function writeTextFile({
  fileName,
  text,
  mime = DOCUMENT_MIME,
  picker,
  download,
  env = globalThis,
} = {}) {
  const pickerFn =
    typeof picker === 'function'
      ? picker
      : env !== null && typeof env === 'object' && typeof env.showSaveFilePicker === 'function'
        ? env.showSaveFilePicker.bind(env)
        : undefined
  const downloadFn = typeof download === 'function' ? download : downloadFile
  const pickerAvailable = typeof pickerFn === 'function'

  if (pickerAvailable && hasInteractiveSaveDialog(env)) {
    try {
      const handle = await pickerFn({
        suggestedName: fileName,
        types: pickerAcceptTypes(fileName, mime),
      })
      const writable = await handle.createWritable()
      await writable.write(text)
      await writable.close()
      return { mode: SAVE_MODE.picker, pickerAvailable: true }
    } catch (error) {
      if (isAbortError(error)) {
        // 用户主动取消：不写、不下载。这正是"取消"的语义。
        return { mode: SAVE_MODE.cancelled, pickerAvailable: true }
      }
      // 写盘失败（权限/策略/句柄已失效）：退回下载，并把原因带出去。
      downloadFn({ fileName, text, mime })
      return { mode: SAVE_MODE.download, pickerAvailable: true, reason: messageOf(error) }
    }
  }

  downloadFn({ fileName, text, mime })
  return {
    mode: SAVE_MODE.download,
    pickerAvailable,
    ...(pickerAvailable ? { skipped: 'no-dialog' } : {}),
  }
}

/* ─────────────────────────── 对话框 ─────────────────────────── */

/** dialog body 的所属文档：优先用 handle 给的（平台注入的 root 在正确文档里）。 */
function dialogDocument(handle) {
  const fromHandle = handle?.body?.ownerDocument
  if (fromHandle !== null && typeof fromHandle === 'object') return fromHandle
  return globalThis.document
}

/** 一个带边框/间距的说明段落（对话框里的固定样式，不引 CSS 文件）。 */
function noteParagraph(doc, text) {
  const note = doc.createElement('p')
  note.style.cssText = 'margin:0 0 10px;color:#9fb3c6;font:12px/1.6 system-ui,sans-serif'
  note.textContent = text
  return note
}

/** 一行按钮容器。 */
function actionRow(doc) {
  const row = doc.createElement('div')
  row.style.cssText = 'display:flex;justify-content:flex-end;gap:8px'
  return row
}

/** 一个对话框按钮。 */
function dialogButton(doc, label, { primary = false, className = '' } = {}) {
  const button = doc.createElement('button')
  button.type = 'button'
  button.textContent = label
  if (className !== '') button.className = className
  if (primary) button.className = `${button.className} is-primary`.trim()
  button.style.cssText =
    'height:26px;padding:0 14px;border:1px solid #1d4a63;border-radius:var(--bio-radius-md);' +
    (primary ? 'background:#17384a;color:#d8e2ec;' : 'background:#111a22;color:#c7d5e2;') +
    'font:12px system-ui,sans-serif;cursor:pointer'
  return button
}

/**
 * 打开一个非模态对话框；宿主没有对话框能力时返回 `undefined`。
 *
 * 与 `load-commands.js` 的 `askGeneratorInDialog` 同一写法：Promise 的
 * `finish` 幂等，取消/关闭/确认三条路径只会 settle 一次。
 */
function openDialogOrUndefined(api, options) {
  if (!canOpenDialog(api)) return undefined
  try {
    return openWorkbenchDialog(api, options)
  } catch (error) {
    return { error }
  }
}

/** 通用的"关闭对话框并结算一次"包装。 */
function createSettle(handle) {
  let settled = false
  return {
    finish(resolve, value) {
      if (settled) return
      settled = true
      try {
        handle?.close?.()
      } catch {
        // 关窗失败不影响结果。
      }
      resolve(value)
    },
    get done() {
      return settled
    },
  }
}

/**
 * 「另存为」的确认框：列出问题（code/message）并让用户点"仍然保存"。
 *
 * 宿主没有对话框时退回 `window.confirm`（同步），再没有就**不保存**并说明原因：
 * 一个会把坏文档静默落盘的"保存"比拒绝更糟。
 */
async function confirmSaveAsInDialog(api, { issues, note, confirmLabel }) {
  const lines = issueLines(issues, 10)
  const handle = openDialogOrUndefined(api, {
    id: FILE_DIALOG_IDS.saveAsConfirm,
    title: t('workbench.file.save-as-blocked-title'),
    width: 520,
    height: 320,
    modal: false,
  })
  if (handle === undefined) {
    // P155：不再退回浏览器原生 confirm（浏览器 chrome、跟随不了主题、
    // 还会阻塞渲染线程）。没有对话框能力就**不保存**并说明原因：
    // 一个会把坏文档静默落盘的"保存"比拒绝更糟。
    api?.notify?.(t('workbench.file.no-facade'), 'error')
    return false
  }
  if (handle.error !== undefined) {
    api?.notify?.(t('workbench.file.command-failed', { message: messageOf(handle.error) }), 'error')
    return false
  }
  return new Promise((resolve) => {
    const settle = createSettle(handle)
    const doc = dialogDocument(handle)
    if (doc === undefined) {
      settle.finish(resolve, false)
      return
    }
    const body = handle.body
    body.append(noteParagraph(doc, note))
    if (lines.length > 0) {
      const list = doc.createElement('ol')
      list.style.cssText =
        'margin:0 0 10px 18px;padding:0;color:#c7d5e2;font:12px/1.6 system-ui,sans-serif;max-height:150px;overflow:auto'
      for (const line of lines) {
        const item = doc.createElement('li')
        item.textContent = line
        list.append(item)
      }
      body.append(list)
    }
    const actions = actionRow(doc)
    const cancel = dialogButton(doc, t('dialog.cancel'), { className: 'bio-file-save-as-cancel' })
    const confirm = dialogButton(doc, confirmLabel, {
      primary: true,
      className: 'bio-file-save-as-confirm',
    })
    cancel.addEventListener('click', () => settle.finish(resolve, false))
    confirm.addEventListener('click', () => settle.finish(resolve, true))
    actions.append(cancel, confirm)
    body.append(actions)
  })
}

/**
 * 多工况时选一个工况（非模态下拉框）。
 *
 * 返回 `undefined` = 取消或宿主没有对话框能力。调用方**不替用户猜第一个**：
 * 导出的数字要进计算书，工况选错是静默的错。
 */
async function chooseCaseInDialog(api, choices) {
  const options = Array.isArray(choices)
    ? choices.map((choice) =>
        typeof choice === 'string'
          ? { value: choice, label: choice }
          : { value: String(choice?.value ?? ''), label: String(choice?.label ?? choice?.value ?? '') },
      )
    : []
  const names = options.map((option) => option.value)
  const handle = openDialogOrUndefined(api, {
    id: FILE_DIALOG_IDS.exportResults,
    title: t('workbench.file.export-title'),
    width: 460,
    height: 220,
    modal: false,
  })
  if (handle === undefined) {
    api?.notify?.(
      t('workbench.file.export-no-facade'),
      'error',
    )
    return undefined
  }
  if (handle.error !== undefined) {
    api?.notify?.(t('workbench.file.command-failed', { message: messageOf(handle.error) }), 'error')
    return undefined
  }
  return new Promise((resolve) => {
    const settle = createSettle(handle)
    const doc = dialogDocument(handle)
    if (doc === undefined) {
      settle.finish(resolve, undefined)
      return
    }
    const body = handle.body
    const label = doc.createElement('label')
    label.textContent = t('workbench.file.case-label')
    label.style.cssText = 'display:block;margin:0 0 6px;font:12px system-ui,sans-serif;color:#9fb3c6'
    const select = doc.createElement('select')
    select.className = 'bio-file-export-case'
    select.style.cssText = 'width:100%;height:26px;margin-bottom:8px'
    for (const choice of options) {
      const optionElement = doc.createElement('option')
      optionElement.value = choice.value
      optionElement.textContent = choice.label
      select.append(optionElement)
    }
    select.value = names[0]
    body.append(
      label,
      select,
      noteParagraph(doc, t('workbench.file.export-note', { count: names.length })),
    )
    const actions = actionRow(doc)
    const cancel = dialogButton(doc, t('dialog.cancel'), { className: 'bio-file-export-cancel' })
    const confirm = dialogButton(doc, t('workbench.file.export-confirm'), {
      primary: true,
      className: 'bio-file-export-confirm',
    })
    cancel.addEventListener('click', () => settle.finish(resolve, undefined))
    confirm.addEventListener('click', () => {
      const value = select.value
      settle.finish(resolve, typeof value === 'string' && value !== '' ? value : undefined)
    })
    actions.append(cancel, confirm)
    body.append(actions)
  })
}

/**
 * 库导入入口选择：材料库还是截面库。
 *
 * 返回 `'material' | 'section' | undefined`。复用定义对话框的 `openLibrary`
 * 入口（导入规则、重名、`origin.library` 都写在那边，见 `library-commands.js`）。
 */
async function chooseLibraryInDialog(api) {
  const handle = openDialogOrUndefined(api, {
    id: FILE_DIALOG_IDS.importLibrary,
    title: t('workbench.file.library-title'),
    width: 420,
    height: 180,
    modal: false,
  })
  if (handle === undefined) {
    api?.notify?.(t('workbench.file.library-no-facade'), 'error')
    return undefined
  }
  if (handle.error !== undefined) {
    api?.notify?.(t('workbench.file.command-failed', { message: messageOf(handle.error) }), 'error')
    return undefined
  }
  return new Promise((resolve) => {
    const settle = createSettle(handle)
    const doc = dialogDocument(handle)
    if (doc === undefined) {
      settle.finish(resolve, undefined)
      return
    }
    const body = handle.body
    body.append(noteParagraph(doc, t('workbench.file.library-note')))
    const actions = actionRow(doc)
    const cancel = dialogButton(doc, t('dialog.cancel'), { className: 'bio-file-library-cancel' })
    const material = dialogButton(doc, t('workbench.file.library-material'), {
      className: 'bio-file-library-material',
    })
    const section = dialogButton(doc, t('workbench.file.library-section'), {
      primary: true,
      className: 'bio-file-library-section',
    })
    cancel.addEventListener('click', () => settle.finish(resolve, undefined))
    material.addEventListener('click', () => settle.finish(resolve, 'material'))
    section.addEventListener('click', () => settle.finish(resolve, 'section'))
    actions.append(cancel, material, section)
    body.append(actions)
  })
}

/* ─────────────────────────── 图标 ─────────────────────────── */

/** 24×24 Inline SVG（与骨架占位同一套画法，`currentColor` 跟随按钮态）。 */
const svg = (body) =>
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  `stroke-linejoin="round" aria-hidden="true">${body}</svg>`

const ICONS = {
  open: svg('<path d="M3 7h6l2 2h10v10H3zM3 7v12"/>'),
  save: svg('<path d="M5 3h11l3 3v15H5zM8 3v6h8V3M8 21v-7h8v7"/>'),
  saveAs: svg('<path d="M5 3h10l3 3v8M5 3v18h8M8 3v6h7M8 21v-6h5"/><path d="M17 14l4 4-5 5h-4v-4z"/>'),
  import: svg('<path d="M12 3v12M7 10l5 5 5-5M4 21h16"/>'),
  library: svg('<path d="M5 4h4v16H5zM11 4h4v16h-4zM17 5l3 14"/>'),
  results: svg('<path d="M4 4h16v16H4zM8 16v-4M12 16V8M16 16v-6"/>'),
  model: svg('<path d="M4 5h16v14H4zM4 10h16M4 15h16M10 5v14"/>'),
  exportDxf: svg('<path d="M12 15V3M7 8l5-5 5 5M4 21h16"/>'),
}

/* ─────────────────────────── 命令 ─────────────────────────── */

/**
 * 造 7 条文件页命令。
 *
 * 返回 `{ commands, open, save, saveAs, importDocument, importLibrary, exportResults, exportModel }`：
 * `commands` 交给功能区注册，其余方法让测试/宿主直接调用（与 `load-commands.js`
 * 同一个形状）。每个方法**永远 resolve**，失败已在方法内 `notify` + `setStatus`。
 *
 * @param {{
 *   api: object,
 *   source?: object,
 *   store?: object,
 *   client?: ReturnType<typeof createFileClient>,
 *   pickFile?: () => Promise<{ name: string, text: string } | undefined>,
 *   writeFile?: typeof writeTextFile,
 *   downloadFile?: typeof downloadFile,
 *   makeGuid?: () => string,
 *   saveTarget?: (options: { name: string, mime?: string }) => Promise<
 *     { kind: 'path', path: string } | { kind: 'download' } | null
 *   >,
 *   dialogs?: { openMaterialDialog?: Function, openSectionDialog?: Function },
 * }} options
 */
export function createFileCommands({
  api,
  source,
  store,
  client,
  pickFile = pickJsonFile,
  writeFile = writeTextFile,
  downloadFile: downloadImpl = downloadFile,
  makeGuid = newDocumentGuid,
  saveTarget: saveTargetImpl,
  dialogs,
} = {}) {
  const fileClient = client ?? createFileClient({})
  /** 下载函数（缺省 `downloadFile`；测试注入替身）。 */
  const downloadFileFn = downloadImpl
  const openMaterial = dialogs?.openMaterialDialog ?? openMaterialDialog
  const openSection = dialogs?.openSectionDialog ?? openSectionDialog

  /**
   * 选择导出目标（M1）：`api.fileIO.save` 存在时问"本机路径 / 下载"。
   *
   * - 旧宿主没有 `api.fileIO.save`（M0 及更早）→ 直接下载，行为与之前一致；
   * - 新宿主在 `localFiles=false` 时 `save` 也直接返回 download；
   * - 返回 `null` = 用户取消（不导出、不下载）。
   */
  /** 宿主是否有"选保存目标"的能力（旧宿主没有 → 保持同步下载路径）。 */
  function hasSaveTarget() {
    if (typeof saveTargetImpl === 'function') return true
    const fileIO = api?.fileIO
    return fileIO !== null && typeof fileIO === 'object' && typeof fileIO.save === 'function'
  }

  const chooseSaveTarget =
    typeof saveTargetImpl === 'function'
      ? saveTargetImpl
      : async ({ name, mime }) => {
          const fileIO = api?.fileIO
          if (
            fileIO === null ||
            typeof fileIO !== 'object' ||
            typeof fileIO.save !== 'function'
          ) {
            return { kind: 'download' }
          }
          const target = await fileIO.save({ name, mime, allowPath: true })
          if (target === null || target === undefined) return null
          if (
            target.kind === 'path' &&
            typeof target.path === 'string' &&
            target.path.trim() !== ''
          ) {
            return { kind: 'path', path: target.path.trim() }
          }
          return { kind: 'download' }
        }

  function notify(message, kind = 'info') {
    try {
      api?.notify?.(message, kind)
    } catch (error) {
      console.warn('[bio-workbench-client] 文件命令提示写入失败', error)
    }
  }

  function setStatus(text) {
    try {
      api?.setStatus?.(text)
    } catch (error) {
      console.warn('[bio-workbench-client] 文件命令状态写入失败', error)
    }
  }

  /**
   * 记一条最近打开（M3）。
   *
   * 最近列表是宿主可选能力：旧宿主没有 `api.fileIO.recent` 时静默跳过，
   * 不能让“记不住最近文件”挡住已经成功的打开 / 保存。
   */
  function rememberPath(path, name) {
    if (typeof path !== 'string' || path.trim() === '') return
    const recent = api?.fileIO?.recent
    if (recent === null || typeof recent !== 'object' || typeof recent.add !== 'function') return
    try {
      recent.add({
        kind: 'path',
        path: path.trim(),
        ...(typeof name === 'string' && name.trim() !== '' ? { name: name.trim() } : {}),
      })
    } catch (error) {
      console.warn('[bio-workbench-client] 记录最近文件失败', error)
    }
  }

  /** 失败：notify 用服务端原文（需要时追加工况/问题清单），状态栏加动作前缀。 */
  /**
   * 动作名 → 词条 key。
   *
   * 调用点仍写中文动作名（`fail('保存', …)`）；在 fail/取消两处统一翻译，
   * 避免 20 多个调用点各写一遍 key、将来漏一个就出现"中英混排"的状态栏。
   */
  const ACTION_KEYS = {
    打开: 'workbench.file.action.open',
    保存: 'workbench.file.action.save',
    另存为: 'workbench.file.action.saveAs',
    导入: 'workbench.file.action.import',
    库导入: 'workbench.file.action.libraryImport',
    导出结果: 'workbench.file.action.exportResults',
    导出模型: 'workbench.file.action.exportModel',
    '导出 DXF': 'workbench.file.action.exportDxf',
    '导出 SAP2000': 'workbench.file.action.exportS2k',
    '导入 DXF': 'workbench.file.action.importDxf',
    '导入 SAP2000': 'workbench.file.action.importS2k',
  }
  function actionLabel(label) {
    const key = ACTION_KEYS[label]
    return key === undefined ? label : t(key)
  }

  /** 失败：notify 用服务端原文（需要时追加工况/问题清单），状态栏加动作前缀。 */
  function fail(label, message, issues = []) {
    const details = formatIssues(issues)
    notify(details === '' ? message : `${message}；${details}`, 'error')
    setStatus(t('workbench.file.failed', { action: actionLabel(label), message }))
    return false
  }

  /** 打开/导入/另存为之后：先让数据源重读快照，再刷新面板。 */
  async function refreshAfterOpen() {
    if (source !== null && typeof source === 'object' && typeof source.reload === 'function') {
      try {
        await source.reload()
      } catch (error) {
        // 打开已经成功；面板随后还会由 SSE 再刷新一次。不把"重读失败"说成"打开失败"。
        console.warn('[bio-workbench-client] 打开后重读工作台快照失败', error)
      }
    }
    try {
      store?.refresh?.()
    } catch (error) {
      console.warn('[bio-workbench-client] 打开后刷新面板失败', error)
    }
  }

  /** 广播窗口事件（无 window / 无 CustomEvent 的环境静默跳过：状态在命令里已报过）。 */
  function broadcast(name, detail) {
    try {
      if (typeof window !== 'object' || window === null || typeof window.dispatchEvent !== 'function') {
        return
      }
      if (typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent(name, { detail }))
      } else {
        const event = new Event(name)
        event.detail = detail
        window.dispatchEvent(event)
      }
    } catch (error) {
      console.warn(`[bio-workbench-client] 广播 ${name} 失败`, error)
    }
  }

  /**
   * 打开/导入的公共流程。
   *
   * @param {{ label: string, replaceNotice?: string }} options
   */
  /**
   * 打开/导入的来源选择（M0）。
   *
   * 新宿主用 `api.fileIO.pick({accept:'.json', allowPath:true})`：上传来源在
   * 客户端解码成文本（旧 `{document}` 形态），路径来源原样交给服务端读
   * （`{source}` 形态）。旧宿主 / 测试注入没有 `api.fileIO` 时回落到
   * `pickFile()`（保持原行为）。
   *
   * @returns {Promise<{kind:'upload',name:string,text:string} | {kind:'path',name:string,path:string} | null>}
   */
  async function pickOpenSource() {
    const fileIO = api?.fileIO
    if (fileIO !== null && typeof fileIO === 'object' && typeof fileIO.pick === 'function') {
      const picked = await fileIO.pick({
        accept: '.json,application/json',
        title: t('workbench.file.open'),
        allowPath: true,
      })
      if (picked === null || picked === undefined) return null
      const name = typeof picked.name === 'string' ? picked.name : ''
      if (picked.kind === 'path') {
        if (typeof picked.path !== 'string' || picked.path.trim() === '') return null
        return { kind: 'path', name, path: picked.path.trim() }
      }
      if (picked.bytes instanceof Uint8Array) {
        return {
          kind: 'upload',
          name,
          text: new TextDecoder('utf-8').decode(picked.bytes),
        }
      }
      return null
    }
    const legacy = await pickFile()
    if (legacy === undefined || legacy === null) return null
    return {
      kind: 'upload',
      name: typeof legacy.name === 'string' ? legacy.name : '',
      text: typeof legacy.text === 'string' ? legacy.text : '',
    }
  }

  async function openFlow({ label, replaceNotice, pickedSource }) {
    // 先说明"导入会替换当前文档"：用户点下去之前就该知道后果，而不是选完文件才说。
    if (replaceNotice !== undefined) notify(replaceNotice, 'info')
    let picked
    if (pickedSource !== undefined && pickedSource !== null) {
      // 拖放 / 最近打开已经拿到来源：跳过选择器，直接走同一套打开流程。
      picked = pickedSource
    } else {
      try {
        picked = await pickOpenSource()
      } catch (error) {
        return fail(label, messageOf(error))
      }
    }
    if (picked === null) {
      notify(t('workbench.file.cancelled', { action: actionLabel(label) }), 'info')
      setStatus(t('workbench.file.cancelled-status', { action: actionLabel(label) }))
      return false
    }
    const fileName =
      typeof picked.name === 'string' && picked.name !== ''
        ? picked.name
        : t('workbench.file.selected-file')
    setStatus(t('workbench.file.opening', { name: fileName }))
    const opened =
      picked.kind === 'path'
        ? await fileClient.openDocumentSource({
            kind: 'path',
            path: picked.path,
            ...(picked.name !== '' ? { name: picked.name } : {}),
          })
        : await fileClient.openDocument(picked.text)
    if (!opened.ok) return fail(label, opened.message, opened.issues)
    if (picked.kind === 'path') rememberPath(picked.path, picked.name)
    await refreshAfterOpen()
    broadcast(DOCUMENT_OPENED_EVENT, {
      fileName,
      // 路径来源时客户端手里没有文件文本：guid 交给下一次 state 刷新，
      // 事件只负责"换文档了"这个信号（消费方不读 guid）。
      guid: picked.kind === 'path' ? undefined : readDocumentGuid(picked.text),
      analysisBlocked: opened.analysisBlocked,
    })
    const issueCount = countIssues(opened.issues)
    if (opened.analysisBlocked) {
      // 坏文档也要能打开：这里把**具体问题**给出去，并明说求解被禁用。
      const details =
      formatIssues(opened.issues) || t('workbench.file.no-issues-listed')
      notify(t('workbench.file.opened-disabled-notify', { details }), 'error')
      setStatus(
      t('workbench.file.opened-disabled', { name: fileName, count: issueCount }),
    )
    } else {
      notify(t('workbench.file.opened', { name: fileName }), 'info')
      setStatus(t('workbench.file.opened', { name: fileName }))
    }
    return true
  }

  /**
   * 写盘 + 反馈。`picker` / `download` 的差异在这里统一翻译成人话。
   *
   * 返回 `{ ok, cancelled? }`；失败时 message 是**写盘层**的原文。
   */
  async function writeAndReport({ fileName, text, mime, label }) {
    let result
    try {
      // 把注入的下载函数一并传下去：`writeTextFile` 的回落路径要用**同一个**
      // 下载实现（宿主/测试替换下载时不希望保存回落偷偷走另一份）。
      result = await writeFile({ fileName, text, mime, download: downloadFileFn })
    } catch (error) {
      return { ok: false, message: messageOf(error) }
    }
    if (result === null || typeof result !== 'object') {
      return { ok: false, message: t('workbench.file.save-unconfirmed') }
    }
    if (result.mode === SAVE_MODE.cancelled) {
      notify(t('workbench.file.cancelled', { action: actionLabel(label) }), 'info')
      setStatus(t('workbench.file.cancelled-status', { action: actionLabel(label) }))
      return { ok: false, cancelled: true }
    }
    if (result.mode === SAVE_MODE.picker) {
      notify(t('workbench.file.saved-to-disk', { name: fileName }), 'info')
      setStatus(t('workbench.file.saved', { name: fileName }))
    } else if (result.mode === SAVE_MODE.download) {
      // 绝不说成"已写盘"：这是浏览器下载，用户还要在自己的下载目录里找。
      let notice
      if (typeof result.reason === 'string' && result.reason !== '') {
        notice = t('workbench.file.download-fallback', { reason: result.reason, name: fileName })
      } else if (result.pickerAvailable === false) {
        notice = t('workbench.file.download-no-picker', { name: fileName })
      } else {
        notice = t('workbench.file.download-no-dialog', { name: fileName })
      }
      notify(notice, 'info')
      setStatus(t('workbench.file.downloaded', { name: fileName }))
    } else {
      return { ok: false, message: t('workbench.file.save-unknown-result', { mode: String(result.mode) }) }
    }
    broadcast(DOCUMENT_SAVED_EVENT, { fileName })
    return { ok: true, mode: result.mode }
  }

  /** 打开（`struct.file.open`）。 */
  async function open() {
    try {
      return await openFlow({ label: '打开' })
    } catch (error) {
      return fail('打开', messageOf(error))
    }
  }

  /**
   * 拖放打开（M3）：宿主已把 File 转成统一 `FileSource`。
   *
   * 只把来源转换成打开流程认得的形状；不在这里重复服务端的路径校验。
   * 非项目 JSON 不消费（返回 false，宿主提示"当前工作台不支持"）。
   */
  async function openDropped(source) {
    let picked = null
    if (
      source !== null &&
      typeof source === 'object' &&
      source.kind === 'path' &&
      typeof source.path === 'string' &&
      source.path.trim() !== ''
    ) {
      picked = {
        kind: 'path',
        path: source.path.trim(),
        name: typeof source.name === 'string' ? source.name : '',
      }
    } else if (
      source !== null &&
      typeof source === 'object' &&
      source.kind === 'upload' &&
      source.bytes instanceof Uint8Array
    ) {
      picked = {
        kind: 'upload',
        name:
          typeof source.name === 'string' && source.name.trim() !== ''
            ? source.name.trim()
            : 'drop.json',
        text: new TextDecoder('utf-8').decode(source.bytes),
      }
    }
    if (picked === null) {
      notify(t('workbench.file.drop-unsupported'), 'info')
      return false
    }
    try {
      return await openFlow({ label: '打开', pickedSource: picked })
    } catch (error) {
      return fail('打开', messageOf(error))
    }
  }

  /**
   * 最近打开（`struct.file.recent`，M3）。
   *
   * 宿主没有 `api.fileIO.recent`（旧宿主 / 非浏览器）时明确提示能力不支持，
   * 不弹一个永远空着的窗口。
   */
  async function openRecent() {
    const recent = api?.fileIO?.recent
    if (
      recent === null ||
      typeof recent !== 'object' ||
      typeof recent.list !== 'function' ||
      typeof recent.remove !== 'function' ||
      typeof recent.clear !== 'function'
    ) {
      notify(t('workbench.recent.unsupported'), 'info')
      return false
    }
    try {
      openRecentDialog({
        api,
        recent,
        openEntry: (entry) =>
          openFlow({
            label: '打开',
            pickedSource: { kind: 'path', path: entry.path, name: entry.name ?? '' },
          }),
      })
      return true
    } catch (error) {
      return fail('打开', messageOf(error))
    }
  }

  /**
   * 保存（`struct.file.save`）：按**文档身份**决定写回哪里（M2）。
   *
   * 顺序与理由：
   *
   *  1. `identity.kind === 'file'` → `POST /api/struct/document/save`（无 sink）：
   *     服务端直接写回它打开时的 `sourcePath`，**不再让用户选一次位置**；
   *  2. `identity.kind === 'workspace'` → 现有流程（先 `/api/workspace/save`
   *     写回磁盘项目；不是项目时沿用既有 picker/下载回落）；
   *  3. 没有身份（还没打开文档 / 旧服务端不认 `documentIdentity`）→ 提示先
   *     打开或另存为，**不猜**一个目标。
   *
   * 旧服务端（没有 `readDocumentIdentity`）走第 2 条的老顺序：行为与本任务前一致。
   *
   * 失败不降级成"另存一份下载"：写盘失败时用户需要看到原因（权限/磁盘满/
   * 文件被删），静默下载会让"保存成功"变成一个错觉。
   */
  async function save() {
    try {
      const supportsIdentity = typeof fileClient.readDocumentIdentity === 'function'
      let identity = null
      if (supportsIdentity) {
        const current = await fileClient.readDocumentIdentity()
        if (current.ok !== true) return fail('保存', current.message)
        identity = current.identity
        if (identity === null && current.legacy !== true) {
          notify(t('workbench.file.save-no-target'), 'info')
          setStatus(t('workbench.file.save-no-target-status'))
          return false
        }
        if (identity.kind === 'file') {
          const saved = await fileClient.saveDocument()
          if (saved.ok !== true) return fail('保存', saved.message, saved.issues ?? [])
          const target = saved.savedPath !== '' ? saved.savedPath : identity.path
          rememberPath(target, identity.name)
          notify(t('workbench.file.saved-to-file-notify', { path: target }), 'info')
          setStatus(t('workbench.file.saved-to-file', { path: target }))
          broadcast(DOCUMENT_SAVED_EVENT, { fileName: target })
          return true
        }
      }

      // workspace（或旧服务端）：先写回磁盘项目，不是项目再走下载回落。
      const project = await fileClient.saveWorkspaceProject()
      if (project.ok !== true) return fail('保存', project.message)
      if (project.saved === true) {
        notify(t('workbench.file.saved-to-project-notify', { path: project.path }), 'info')
        setStatus(t('workbench.file.saved-to-project'))
        broadcast(DOCUMENT_SAVED_EVENT, { fileName: project.path })
        return true
      }

      setStatus(t('workbench.file.reading-document'))
      const document = await fileClient.getDocument()
      if (!document.ok) return fail('保存', document.message)
      const written = await writeAndReport({
        fileName: document.fileName,
        text: document.text,
        mime: DOCUMENT_MIME,
        label: '保存',
      })
      if (!written.ok) {
        if (written.cancelled === true) return false
        return fail('保存', written.message)
      }
      return true
    } catch (error) {
      return fail('保存', messageOf(error))
    }
  }

  /**
   * 旧宿主（没有 `api.fileIO.save`）的另存为：客户端复制换 guid → picker/下载 →
   * 打开副本。这是 M2 之前的行为，逐行保留，避免旧宿主回归。
   */
  async function saveAsWithPicker(document) {
    let copy
    try {
      copy = copyDocumentWithNewGuid(document.text, makeGuid())
    } catch (error) {
      return fail('另存为', messageOf(error))
    }
    const text = JSON.stringify(copy, null, 2)
    setStatus(t('workbench.file.saving-as', { name: document.fileName }))
    const written = await writeAndReport({
      fileName: document.fileName,
      text,
      mime: DOCUMENT_MIME,
      label: '另存为',
    })
    if (!written.ok) {
      if (written.cancelled === true) return false
      return fail('另存为', written.message)
    }

    // 文件已经写出去了。再让工作台换成副本：后续 Ctrl+S 保存的必须是新文档，
    // 否则会出现"文件叫新名字、保存的却是旧文档"的错位。
    const reopened = await fileClient.openDocument(text)
    if (!reopened.ok) {
      notify(t('workbench.file.saved-copy-unopened', { message: reopened.message }), 'error')
      setStatus(t('workbench.file.saved-as-not-switched', { name: document.fileName }))
      return true
    }
    await refreshAfterOpen()
    broadcast(DOCUMENT_OPENED_EVENT, {
      fileName: document.fileName,
      guid: copy.guid,
      analysisBlocked: reopened.analysisBlocked,
    })
    notify(
      reopened.analysisBlocked
        ? t('workbench.file.saved-as-new-blocked', { name: document.fileName })
        : t('workbench.file.saved-as-new', { name: document.fileName }),
      'info',
    )
    setStatus(t('workbench.file.saved-as', { name: document.fileName }))
    return true
  }

  /** 打开"另存为"产生的副本（服务端已写盘 / 已下载），并广播换文档事件。 */
  async function openSavedCopy({ text, savedPath, newGuid, displayName, okNotice }) {
    const reopened =
      typeof text === 'string' && text !== ''
        ? await fileClient.openDocument(text)
        : await fileClient.openDocumentSource({ kind: 'path', path: savedPath })
    if (!reopened.ok) {
      notify(t('workbench.file.saved-copy-unopened', { message: reopened.message }), 'error')
      setStatus(t('workbench.file.saved-as-not-switched', { name: displayName }))
      return true
    }
    if (typeof savedPath === 'string' && savedPath !== '') {
      rememberPath(savedPath, displayName)
    }
    await refreshAfterOpen()
    broadcast(DOCUMENT_OPENED_EVENT, {
      fileName: displayName,
      guid: newGuid,
      analysisBlocked: reopened.analysisBlocked,
    })
    notify(
      reopened.analysisBlocked
        ? t('workbench.file.saved-as-new-blocked', { name: displayName })
        : okNotice,
      'info',
    )
    setStatus(t('workbench.file.saved-as', { name: displayName }))
    return true
  }

  /**
   * 另存为（`struct.file.save-as`）：校验 → 选目标 → 服务端复制换新 guid →
   * 写盘 / 下载 → 打开副本（M2）。
   *
   * 目标两态都交给服务端 `POST /api/struct/document/save-as`：
   *
   *  - `path`：服务端原子写盘，并把文档身份切到新路径；随后工作台从该路径
   *    重新打开副本（Ctrl+S 之后写回新文件）；
   *  - `download`：服务端回换了新 guid 的字节，客户端下载后再打开副本。
   *    **下载态不产生文件路径身份**（客户端拿不到本机落盘位置），下一次
   *    「保存」仍会走项目流程/提示——这是契约文档里写明的已知限制。
   *
   * 旧宿主没有 `api.fileIO.save` 时退回 M2 前的客户端流程（`saveAsWithPicker`）。
   */
  async function saveAs() {
    try {
      setStatus(t('workbench.file.reading-document'))
      const document = await fileClient.getDocument()
      if (!document.ok) return fail('另存为', document.message)

      setStatus(t('workbench.file.reading-document'))
      const validation = await fileClient.validateDocument(document.text)
      if (!validation.ok) return fail('另存为', validation.message, validation.issues)
      let allowIssues = false
      if (validation.valid === false) {
        const issueCount = countIssues(validation.issues)
        const proceed = await confirmSaveAsInDialog(api, {
          issues: validation.issues,
          note: t('workbench.file.validate-blocked', { count: issueCount }),
          confirmLabel: t('workbench.file.save-anyway'),
        })
        if (!proceed) {
          notify(t('workbench.file.cancelled', { action: actionLabel('另存为') }), 'info')
          setStatus(t('workbench.file.cancelled-status', { action: actionLabel('另存为') }))
          return false
        }
        allowIssues = true
      } else {
        const warning = formatIssues(validation.issues)
        if (warning !== '') {
          notify(
            t('workbench.file.validate-ok', {
              count: countIssues(validation.issues),
              warning,
            }),
            'info',
          )
        }
      }

      if (!hasSaveTarget() || typeof fileClient.saveDocumentAs !== 'function') {
        return await saveAsWithPicker(document)
      }

      const target = await chooseSaveTarget({ name: document.fileName, mime: DOCUMENT_MIME })
      if (target === null) {
        notify(t('workbench.file.cancelled', { action: actionLabel('另存为') }), 'info')
        setStatus(t('workbench.file.cancelled-status', { action: actionLabel('另存为') }))
        return false
      }
      const sink = target.kind === 'path' ? { kind: 'path', path: target.path } : { kind: 'download' }
      setStatus(t('workbench.file.saving-as', { name: document.fileName }))
      const saved = await fileClient.saveDocumentAs({ sink, allowIssues })
      if (saved.ok !== true) return fail('另存为', saved.message, saved.issues ?? [])

      if (sink.kind === 'path') {
        const savedPath = saved.savedPath !== '' ? saved.savedPath : target.path
        const displayName = savedPath.split(/[\\/]+/u).pop() ?? savedPath
        return await openSavedCopy({
          savedPath,
          newGuid: saved.newGuid,
          displayName,
          okNotice: t('workbench.file.saved-as-new', { name: displayName }),
        })
      }

      const bytes = bytesFromBase64(saved.bytesBase64)
      if (bytes === undefined) {
        return fail('另存为', t('workbench.file.save-as-download-bad'))
      }
      const downloadName = saved.filename !== undefined && saved.filename !== '' ? saved.filename : document.fileName
      try {
        downloadFileFn({ fileName: downloadName, bytes, mime: DOCUMENT_MIME })
      } catch (error) {
        return fail('另存为', messageOf(error))
      }
      return await openSavedCopy({
        text: new TextDecoder('utf-8').decode(bytes),
        newGuid: saved.newGuid,
        displayName: downloadName,
        okNotice: t('workbench.file.saved-as-download', { name: downloadName }),
      })
    } catch (error) {
      return fail('另存为', messageOf(error))
    }
  }

  /**
   * 导入（`struct.file.import`）。
   *
   * 本轮没有合并语义：直接打开 = 替换当前文档。提示必须说清楚，不能让用户
   * 以为选中的构件/材料会被并进现有模型。
   */
  async function importDocument() {
    try {
      return await openFlow({
        label: '导入',
        replaceNotice: t('workbench.file.import-replaces-notice'),
      })
    } catch (error) {
      return fail('导入', messageOf(error))
    }
  }

  /** 库导入（`struct.file.import-library`）：选材料库/截面库，打开对应定义对话框。 */
  async function importLibrary() {
    // 锁定期间仍允许打开库选择与定义窗口查看；真正的导入按钮在对话框里
    // 被禁用，服务面兜底闸门也不发写请求。这里只拦求解中（文档冻结）。
    if (!guardDialogEntry(store?.state, 'dialog-save', notify)) return false
    try {
      const choice = await chooseLibraryInDialog(api)
      if (choice === undefined) {
        notify(t('workbench.file.cancelled-library'), 'info')
        setStatus(t('workbench.file.cancelled-library'))
        return false
      }
      try {
        if (choice === 'material') openMaterial(api, { source, store, openLibrary: true })
        else openSection(api, { source, store, openLibrary: true })
      } catch (error) {
        return fail('库导入', t('workbench.file.command-failed', { message: messageOf(error) }))
      }
      const openedMessage =
        choice === 'material'
          ? t('workbench.file.opened-library.material')
          : t('workbench.file.opened-library.section')
      notify(openedMessage, 'info')
      setStatus(openedMessage)
      return true
    } catch (error) {
      return fail('库导入', messageOf(error))
    }
  }

  /**
   * 导出结果 CSV（`struct.file.export-results`）。
   *
   * 多工况必须让用户选：服务端在没有 `?case=` 时返回 400 + 可用列表，
   * 但我们有了 `/api/struct/state` 的每工况结果，可以直接给出下拉框，
   * 而不是让用户先点一次、读一段错误、再改 URL。只列静力类与组合。
   */
  async function exportResults() {
    try {
      setStatus(t('workbench.file.reading-results'))
      const reading =
        typeof fileClient.readCaseChoices === 'function'
          ? await fileClient.readCaseChoices()
          : await fileClient.readCaseNames()
      const names = reading.ok ? reading.names : []
      const choices = reading.ok && Array.isArray(reading.choices) ? reading.choices : names
      let caseName = ''
      if (names.length > 1) {
        const chosen = await chooseCaseInDialog(api, choices)
        if (chosen === undefined) {
          notify(t('workbench.file.cancelled-export'), 'info')
          setStatus(t('workbench.file.cancelled-export'))
          return false
        }
        caseName = chosen
      } else if (names.length === 1) {
        caseName = names[0]
      }
      // names 为空（或读快照失败）时不带 case：让服务端用自己的口径回答
      // "还没有结果 / 结果已过期 / 有多个工况"，而不是客户端编一句。
      // M1：先选保存目标（本机路径 / 下载），再把 sink 交给端点。
      const suggestedName =
        caseName === '' ? 'results.csv' : `results-${safeFileName(caseName, 'case')}.csv`
      const target = await chooseSaveTarget({ name: suggestedName, mime: CSV_MIME })
      if (target === null) {
        notify(t('workbench.file.cancelled-export'), 'info')
        setStatus(t('workbench.file.cancelled-export'))
        return false
      }
      const exported = await fileClient.exportResults(
        caseName,
        target.kind === 'path' ? target : undefined,
      )
      if (!exported.ok) return fail('导出结果', exported.message)
      if (exported.saved === true && typeof exported.savedPath === 'string') {
        const message = t('workbench.file.saved-to', { path: exported.savedPath })
        notify(message, 'info')
        setStatus(message)
        return true
      }
      try {
        downloadFileFn({ fileName: exported.fileName, bytes: exported.bytes, mime: CSV_MIME })
      } catch (error) {
        return fail('导出结果', t('workbench.file.download-failed', { message: messageOf(error) }))
      }
      notify(t('workbench.file.exported-results', { name: exported.fileName }), 'info')
      setStatus(t('workbench.file.exported-results', { name: exported.fileName }))
      return true
    } catch (error) {
      return fail('导出结果', messageOf(error))
    }
  }

  /** 导出模型 CSV（`struct.file.export-model`）。 */
  async function exportModel() {
    try {
      setStatus(t('workbench.file.reading-document'))
      // M1：先选保存目标（本机路径 / 下载）。
      const target = await chooseSaveTarget({ name: 'model.csv', mime: CSV_MIME })
      if (target === null) {
        const message = t('workbench.file.cancelled', { action: actionLabel('导出模型') })
        notify(message, 'info')
        setStatus(message)
        return false
      }
      const exported = await fileClient.exportModel(
        target.kind === 'path' ? target : undefined,
      )
      if (!exported.ok) return fail('导出模型', exported.message)
      if (exported.saved === true && typeof exported.savedPath === 'string') {
        const message = t('workbench.file.saved-to', { path: exported.savedPath })
        notify(message, 'info')
        setStatus(message)
        return true
      }
      try {
        downloadFileFn({ fileName: exported.fileName, bytes: exported.bytes, mime: CSV_MIME })
      } catch (error) {
        return fail('导出模型', t('workbench.file.download-failed', { message: messageOf(error) }))
      }
      notify(t('workbench.file.exported-model', { name: exported.fileName }), 'info')
      setStatus(t('workbench.file.exported-model', { name: exported.fileName }))
      return true
    } catch (error) {
      return fail('导出模型', messageOf(error))
    }
  }

  /**
   * 导入 DXF（`struct.file.import-dxf`，P6.1）。
   *
   * 与「导入…」（整份文档替换）不同：DXF 导入是**追加**构件 / 连接，文档 guid
   * 不变、不重新求解。锁定期间仍打开对话框预览，只禁用「确认导入」；求解中
   * 在入口拦下（文档冻结）。成功后重读快照并只让视口重拉几何。
   */
  async function importDxf() {
    if (!guardDialogEntry(store?.state, 'dialog-save', notify)) return false
    try {
      const result = await openDxfImportDialog({
        api,
        client: fileClient,
        store,
        notify,
        formatIssues,
      })
      if (result?.imported !== true) {
        if (result?.available === false) {
          notify(t('workbench.dxf.no-dialog'), 'error')
          return false
        }
        notify(t('workbench.file.cancelled', { action: actionLabel('导入 DXF') }), 'info')
        return false
      }
      const applied = result.applied ?? {}
      const frames = Number.isFinite(applied.frames) ? applied.frames : 0
      const links = Number.isFinite(applied.links) ? applied.links : 0
      await refreshAfterOpen()
      // 只让视口重拉几何：文档没被替换，不需要重开工作区、更不自动求解。
      broadcast(GEOMETRY_CHANGED_EVENT, { frames, links })
      notify(t('workbench.dxf.import-success', { frames, links }), 'info')
      setStatus(t('workbench.dxf.import-success-status', { frames, links }))
      return true
    } catch (error) {
      return fail('导入 DXF', messageOf(error))
    }
  }

  /**
   * 导入 SAP2000 `.s2k`（`struct.file.import-s2k`，P7.17，ADR-0053）。
   *
   * 与 DXF 导入的差别：
   *  - **整份替换**：服务端 `service.open(candidate)` 换文档（新 guid），
   *    不 append、不合并；成功后要广播 `bio:document-replaced` 让视口重开
   *    工作区重拉几何（DXF 只发 `bio:struct-geometry-changed`）。
   *  - **不压撤销点**：替换不是 edit 命令；服务端同时清空旧文档的撤销历史
   *    （与「打开文件」一致）。成功文案里明确写"无撤销步"，不让用户以为能
   *    Ctrl+Z 回去。
   *  - 锁定态**允许打开对话框并预览**，只禁用「确认导入」（对话框里说明）；
   *    求解中直接挡下（文档不能在整个求解期间被换掉）。
   */
  async function importS2k() {
    const solving =
      store?.state?.solving === true || store?.state?.analysisStatus?.phase === 'solving'
    if (solving) {
      notify(t('workbench.s2k.solving-disabled'), 'info')
      return false
    }
    if (store?.state?.document === undefined) {
      notify(t('workbench.s2k.no-document'), 'error')
      return false
    }
    try {
      const result = await openS2kImportDialog({
        api,
        client: fileClient,
        store,
        notify,
        formatIssues,
      })
      if (result?.imported !== true) {
        if (result?.available === false) {
          notify(t('workbench.s2k.no-dialog'), 'error')
          return false
        }
        notify(t('workbench.file.cancelled', { action: actionLabel('导入 SAP2000') }), 'info')
        return false
      }
      const applied = result.applied ?? {}
      const members = Number.isFinite(applied.members) ? applied.members : 0
      await refreshAfterOpen()
      // 整份替换：视口重开工作区重拉 /api/state（与「生成 / 撤销」同一事件）。
      broadcast(DOCUMENT_REPLACED_EVENT, {})
      // 随后按「打开」语义让宿主清掉「未保存」标记（导入的文件才是权威）。
      broadcast(DOCUMENT_OPENED_EVENT, {
        fileName: typeof applied.name === 'string' ? applied.name : '',
        ...(typeof applied.guid === 'string' ? { guid: applied.guid } : {}),
        analysisBlocked: false,
      })
      const joints = Number(applied.joints)
      const message = t('workbench.s2k.import-success', {
        members,
        joints: Number.isFinite(joints) ? joints : 0,
      })
      notify(message, 'info')
      setStatus(message)
      return true
    } catch (error) {
      return fail('导入 SAP2000', messageOf(error))
    }
  }

  /**
   * 导出 DXF（`struct.file.export-dxf`，P6.4）。
   *
   * 只读命令：**不**过 `guardModelEdit`，锁定 / 求解中照常导出（服务端也不拦）。
   * 对话框成功后浏览器直接下载；这里只负责提示与状态栏。
   */
  async function exportDxf() {
    try {
      // 旧宿主没有 `api.fileIO.save`，不要为了一个必然的 download 目标多让出
      // 一个微任务：对话框保持同步打开（既有测试与"点了就有反应"的体感）。
      let target = { kind: 'download' }
      if (hasSaveTarget()) {
        target = await chooseSaveTarget({ name: 'model.dxf', mime: 'application/dxf' })
        if (target === null) {
          notify(t('workbench.file.cancelled', { action: actionLabel('导出 DXF') }), 'info')
          return false
        }
      }
      const result = await openDxfExportDialog({
        api,
        client: fileClient,
        store,
        downloadFile: downloadFileFn,
        formatIssues,
        ...(target.kind === 'path' ? { sink: target } : {}),
      })
      if (result?.exported !== true) {
        if (result?.available === false) {
          notify(t('workbench.dxfExport.no-dialog'), 'error')
          return false
        }
        notify(t('workbench.file.cancelled', { action: actionLabel('导出 DXF') }), 'info')
        return false
      }
      const savedPath =
        typeof result.response?.savedPath === 'string' ? result.response.savedPath : ''
      if (savedPath !== '') {
        const message = t('workbench.file.saved-to', { path: savedPath })
        notify(message, 'info')
        setStatus(message)
        return true
      }
      const summary = exportSummaryOf(result.response)
      const skipped =
        summary.skipped > 0
          ? t('workbench.dxfExport.success-skipped', { count: summary.skipped })
          : ''
      const message = t('workbench.dxfExport.success', {
        name: summary.name,
        entities: summary.entities,
        layers: summary.layers,
        skipped,
      })
      notify(message, 'info')
      setStatus(message)
      return true
    } catch (error) {
      return fail('导出 DXF', messageOf(error))
    }
  }

  /**
   * 导出 SAP2000 `.s2k`（`struct.file.export-s2k`，P7.18）。
   *
   * 只读命令：**不**过 `guardModelEdit`，锁定 / 求解中照常导出（服务端也不拦）。
   * 对话框成功后浏览器直接下载；成功提示由对话框 `notify` 播报（避免同一动作
   * 两次播报），这里只更新状态栏。
   */
  async function exportS2k() {
    try {
      let target = { kind: 'download' }
      if (hasSaveTarget()) {
        target = await chooseSaveTarget({
          name: 'model.s2k',
          mime: 'text/plain;charset=utf-8',
        })
        if (target === null) {
          notify(t('workbench.file.cancelled', { action: actionLabel('导出 SAP2000') }), 'info')
          return false
        }
      }
      const result = await openS2kExportDialog({
        api,
        client: fileClient,
        store,
        t,
        notify,
        download: downloadFileFn,
        formatIssues,
        ...(target.kind === 'path' ? { sink: target } : {}),
      })
      if (result?.exported !== true) {
        if (result?.available === false) {
          notify(t('workbench.s2kExport.no-dialog'), 'error')
          return false
        }
        notify(t('workbench.file.cancelled', { action: actionLabel('导出 SAP2000') }), 'info')
        return false
      }
      const savedPath =
        typeof result.response?.savedPath === 'string' ? result.response.savedPath : ''
      if (savedPath !== '') {
        setStatus(t('workbench.file.saved-to', { path: savedPath }))
        return true
      }
      const summary = s2kExportSummaryOf(result.response)
      setStatus(
        t('workbench.s2kExport.exported', {
          name: summary.name,
          bytes: summary.bytes,
        }),
      )
      return true
    } catch (error) {
      return fail('导出 SAP2000', messageOf(error))
    }
  }

  /** 每条命令的 `run` 都要吞异常：功能区不接 Promise 的 rejection。 */
  const run = (fn) => () => {
    const pending = fn()
    if (pending !== null && typeof pending === 'object' && typeof pending.catch === 'function') {
      pending.catch((error) =>
      notify(t('workbench.file.command-failed', { message: messageOf(error) }), 'error'),
    )
    }
    return pending
  }

  const commands = [
    {
      id: 'struct.file.open',
      title: () => t('workbench.file.open'),
      tab: FILE_TAB,
      group: FILE_GROUP,
      groupLabel: () => t('workbench.group.file'),
      order: 10,
      // P14 用户裁决：打开 / 保存 / 另存为改小按钮（与其它文件命令一致）。
      size: 'small',
      icon: ICONS.open,
      run: run(open),
    },
    {
      id: 'struct.file.save',
      title: () => t('workbench.file.save'),
      tab: FILE_TAB,
      group: FILE_GROUP,
      groupLabel: () => t('workbench.group.file'),
      order: 20,
      size: 'small',
      icon: ICONS.save,
      run: run(save),
    },
    {
      id: 'struct.file.save-as',
      title: () => t('workbench.file.saveAs'),
      tab: FILE_TAB,
      group: FILE_GROUP,
      groupLabel: () => t('workbench.group.file'),
      order: 30,
      size: 'small',
      icon: ICONS.saveAs,
      run: run(saveAs),
    },
    {
      id: 'struct.file.recent',
      title: () => t('workbench.file.recent'),
      tab: FILE_TAB,
      group: FILE_GROUP,
      groupLabel: () => t('workbench.group.file'),
      // 35：紧跟「另存为」(30)，都属于本机文件入口。
      order: 35,
      size: 'small',
      icon: ICONS.open,
      run: run(openRecent),
    },
    {
      id: 'struct.file.import',
      title: () => t('workbench.file.import'),
      tab: FILE_TAB,
      group: IMPORT_GROUP,
      groupLabel: () => t('workbench.group.import'),
      // 组顺序取组内最小 order：文件 10 / 导入 40 / 导出 60。
      // 并列时功能区按稳定组 id 排（不再按中文组名，切语言不会换顺序）。
      order: 40,
      size: 'small',
      icon: ICONS.import,
      run: run(importDocument),
    },
    {
      id: 'struct.file.import-dxf',
      title: () => t('workbench.file.importDxf'),
      tab: FILE_TAB,
      group: IMPORT_GROUP,
      groupLabel: () => t('workbench.group.import'),
      // 43：紧跟「导入…」（40），排在「库导入…」（50）之前——都是"导进来"，
      // 但 DXF 是几何、库是定义。
      order: 45,
      size: 'small',
      icon: ICONS.import,
      run: run(importDxf),
    },
    {
      id: 'struct.file.import-s2k',
      title: () => t('workbench.file.importS2k'),
      tab: FILE_TAB,
      group: IMPORT_GROUP,
      groupLabel: () => t('workbench.group.import'),
      // 47：紧跟「导入 DXF」(45)，排在「库导入…」(50) 之前——三个都是"导进来"，
      // 但 s2k 是整份模型、DXF 是几何、库是定义。
      order: 47,
      size: 'small',
      icon: ICONS.import,
      // 有工作台文档才能替换；求解中不可换文档。锁定**不**禁用（可预览，
      // 确认在对话框里禁用并说明）。
      enabled: () =>
        store?.state?.document !== undefined &&
        store.state.solving !== true &&
        store.state.analysisStatus?.phase !== 'solving',
      disabledReason: () =>
        store?.state?.document === undefined
          ? t('workbench.s2k.no-document')
          : t('workbench.s2k.solving-disabled'),
      run: run(importS2k),
    },
    {
      id: 'struct.file.import-library',
      title: () => t('workbench.file.importLibrary'),
      tab: FILE_TAB,
      group: IMPORT_GROUP,
      groupLabel: () => t('workbench.group.import'),
      order: 50,
      size: 'small',
      icon: ICONS.library,
      run: run(importLibrary),
    },
    {
      id: 'struct.file.export-results',
      title: () => t('workbench.file.exportResults'),
      tab: FILE_TAB,
      group: EXPORT_GROUP,
      groupLabel: () => t('workbench.group.export'),
      order: 60,
      size: 'small',
      icon: ICONS.results,
      run: run(exportResults),
    },
    {
      id: 'struct.file.export-dxf',
      title: () => t('workbench.file.exportDxf'),
      tab: FILE_TAB,
      group: EXPORT_GROUP,
      groupLabel: () => t('workbench.group.export'),
      // 65：在「导出结果」(60) 之后、「模型 CSV」(70) 之前——都是导出，
      // 但 DXF 是几何、CSV 是表格。
      order: 65,
      size: 'small',
      icon: ICONS.exportDxf,
      run: run(exportDxf),
    },
    {
      id: 'struct.file.export-s2k',
      title: () => t('workbench.file.exportS2k'),
      tab: FILE_TAB,
      group: EXPORT_GROUP,
      groupLabel: () => t('workbench.group.export'),
      // 67：在「导出 DXF」(65) 之后、「模型 CSV」(70) 之前——都是导出，
      // 但 s2k 是整份模型交换文件、CSV 是表格。只读：锁定 / 求解中仍可导出，
      // 因此不设 enabled（只有下载能力缺失时对话框自己报错）。
      order: 67,
      size: 'small',
      icon: ICONS.exportDxf,
      run: run(exportS2k),
    },
    {
      id: 'struct.file.export-model',
      title: () => t('workbench.file.exportModel'),
      tab: FILE_TAB,
      group: EXPORT_GROUP,
      groupLabel: () => t('workbench.group.export'),
      order: 70,
      size: 'small',
      icon: ICONS.model,
      run: run(exportModel),
    },
  ]

  return {
    commands,
    open,
    openDropped,
    openRecent,
    save,
    saveAs,
    importDocument,
    importDxf,
    importS2k,
    importLibrary,
    exportResults,
    exportDxf,
    exportS2k,
    exportModel,
  }
}
