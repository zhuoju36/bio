/**
 * 宿主侧的**结构工作台数据源适配器**。
 *
 * 工作台客户端插件（`packages/bio-plugin-struct-workbench/client/`）不 import
 * 服务端包，它只认一组只读方法（契约见该包 `client/store.js` 文件头）：
 *
 * ```js
 * {
 *   document(), result(), stale, checkSpecs(), runChecks(),
 *   on(event, handler),   // 可选
 * }
 * ```
 *
 * 服务端的 `ctx.structAnalysis` 恰好也是这组方法，但它活在 Node 进程里。
 * 本文件把浏览器能拿到的两个通道拼成同一个形状：
 *
 * | 客户端要的 | 浏览器里的来源 |
 * |---|---|
 * | `document()` / `result()` / `stale` / `analysisBlocked` / `checkSpecs()` / `runChecks()` | `GET /api/struct/state`（快照） |
 * | `documentIssues()` / `memberToElements()` / `derivationFingerprint` | 同一份快照的对应字段（`undefined` = 读不到，**不是**空值） |
 * | `nodeOrder()`（分析结点 id 按结果数组顺序） | 同一份快照的 `nodeOrder` 字段（稀疏结点 id → 结果下标的唯一映射） |
 * | `warnings()`（派生 warning，例如 `link-dangling-endpoint`） | 同一份快照的 `warnings` 字段（服务端派生 + 按文档缓存；客户端不再按几何重算） |
 * | `derivationError()`（派生失败原因，服务端原文） | 同一份快照的 `derivationError` 字段（`null` = 没有失败）；属性面板如实显示"这种面行为为什么现在不能算" |
 * | `on('struct/document-changed' \| 'struct/result-changed')` | `GET /api/struct/events`（SSE） |
 * | `previewGeneration(options)` / `generate(options)` | `POST /api/struct/preview-generate` / `POST /api/struct/generate`（公式只在服务端；生成后打开 + `reload()` + 广播 `bio:document-replaced`） |
 * | `undo()` / `redo()` | `POST /api/struct/undo` / `POST /api/struct/redo`（服务端快照式历史；成功后 `reload()` + 广播同一事件） |
 * | `history`（getter） | 同一份快照的 `history` 字段（`canUndo` / `canRedo` / 标签；缺字段按"都不能"） |
 * | `clearResults()` | `POST /api/struct/results/clear`（解锁模型确认后清空全部结果；不是文档编辑） |
 * | `requestLock(locked)` | `POST /api/struct/lock`（P104：界面锁与服务端同一把；成功后才改本地） |
 * | `locked`（getter） | 同一份快照的 `locked` 字段（服务端锁的只读镜像） |
 * | `on('struct/lock-changed')` | 同一条 SSE；载荷 `{ locked, at }`，AI/脚本改锁无需刷新即可看到 |
 *
 * ## 广播 `bio:document-replaced`
 *
 * 工作台面板通过 SSE 自己刷新，但 3D 视口的几何来自 `/api/state`——两条通道。
 * 生成/撤销都**整份替换**了工作台文档，视口必须重拉 `/api/state` 并重新求解，
 * 否则就是这次要修的"树 105 构件、画布还是旧门式刚架"。用一条窗口事件通知，
 * 不新增轮询：监听方见 `@building-in-one/bio-plugin-struct` 的 `client/store.js`。
 *
 * ## 宿主主动刷新：`reload()` 与 `reset()`
 *
 * SSE 只回答"工作台自己变了"。**工作区切换**是宿主的动作：它先 `POST
 * /api/struct/open` 把新文档交给工作台，再让面板重画。这条路径没有 SSE
 * 事件可等，所以数据源必须提供两个显式动作：
 *
 *  - `reset()`：丢掉当前快照并通知面板。**先清空再加载**，否则切换期间面板
 *    会继续显示上一个工作区的模型树——切错的树比空树更危险。
 *  - `reload()`：重读一次快照，成功/失败都通知面板（失败时快照已被清空，
 *    面板显示"读不到"，而不是继续画旧数字）。
 *
 * 两者都走同一条串行队列：与 SSE 事件竞争时不会出现"旧快照覆盖新快照"。
 *
 * `analysisBlocked` 是**打开时判定的分析禁令**（工作台在 `open(document, {mode})`
 * 那一刻算出的值）：`true` 表示"只能编辑、不能求解/验算"。它与快照里
 * `documentIssues` 的 error 数量**不是**同一个口径——展示清单用的是当前 profile
 * 的特化注册表，与打开时刻的快照相比可能因后装/卸载特化或编辑而多报或少报，
 * 所以客户端**不能用 issues 自推可算性**，只能读这个字段。两条通道都必须
 * fail-closed：快照缺字段、事件载荷缺字段、值不是
 * 布尔时一律按 `true`（"不知道能不能分析"绝不能当成"可算"）。
 *
 * ## 哪些事件要先重读快照
 *
 * 客户端 `store.applyEvent` 收到事件后会立刻 `refresh()` 重读数据源；
 * 如果本适配器还没把新快照装进来，`refresh()` 读到的就是旧数据，
 * 界面会"收到变更却显示旧结果"——这是最危险的一类静默错误。
 * 因此文档变更等需要新文档/结果的事件仍然是"`load()` 成功后才通知"，
 * 失败时先清空快照，让界面显示"读不到"。
 *
 * 两个例外不需要整份快照：
 *  - `lock-changed` 只带一个布尔值，直接更新内存快照里的 `locked` 再通知；
 *  - 本端求解期间的结果事件由最终求解响应直接登记（`acceptSolveResult`），
 *    响应已经带回 cases/statuses，没必要再拉一遍 90 MB 的完整快照。
 *
 * ## 为什么不用 `api.structAnalysis` / `globalThis.__BIO_STRUCT_WORKBENCH__`
 *
 * 客户端按 `structWorkbench → structAnalysis → globalThis` 三条优先级找源。
 * 应用宿主明确选**第一条**（`api.structWorkbench`，专为浏览器扩展预留的槽位），
 * 不挂全局变量、也不复用服务面方法名——否则同一份界面会有两个可能的来源，
 * 排查"为什么面板是空的"时要猜是哪一条生效了。
 */

import { registerCatalog, t } from '@building-in-one/bio-i18n'

/** 桥接层错误/状态文案（生成、撤销、求解流都走这里，必须能中英切换）。 */
export const STRUCT_BRIDGE_MESSAGES = {
  'zh-CN': {
    'bridge.snapshot-read-failed': '读取结构工作台快照失败：{message}',
    'bridge.snapshot-not-loaded':
      '结构工作台快照尚未载入（宿主正在读取 /api/struct/state）。',
    'bridge.no-document': '尚未打开项目文档。',
    'bridge.combination-name-required': '计算组合需要非空组合名。',
    'bridge.combination-unsupported': '当前宿主不支持计算组合（缺 fetchCombination）。',
    'bridge.combination-empty': '计算组合 {name} 返回了空结果。',
    'bridge.combination-other-model':
      '组合 {name} 的计算结果对应另一份模型（结果可能已更新），请重新选择。',
    'bridge.combination-no-results': '当前没有可用的求解结果，无法加载组合。',
    'bridge.no-fetch-generate':
      '当前环境没有 fetch，{label} 必须在服务端完成（公式只有一份）。',
    'bridge.request-failed': '{label}请求失败：{message}',
    'bridge.request-http-failed': '{label}失败（HTTP {status}）',
    'bridge.label.preview': '生成预演',
    'bridge.label.generate': '生成',
    'bridge.label.open-generated': '载入生成结果',
    'bridge.label.combination': '计算荷载组合',
    'bridge.label.undo': '撤销',
    'bridge.label.redo': '重做',
    'bridge.preview-missing':
      '生成预演响应缺少 preview 字段：服务端与客户端版本可能不一致。请确认演示服务已更新（POST /api/struct/preview-generate）。',
    'bridge.report-missing':
      '生成响应缺少 report 字段：服务端与客户端版本可能不一致。请确认演示服务已更新（POST /api/struct/generate）。',
    'bridge.document-missing':
      '生成响应缺少 document 字段，无法交给工作台打开；请检查服务端版本。',
    'bridge.generated-open-failed': '模型已生成，但载入工作台失败：{message}',
    'bridge.generated-refused': '模型已生成，但工作台拒绝了这份文档。',
    'bridge.action-rejected': '{verb}被服务端拒绝，但没有给出原因。',
    'bridge.no-fetch-definitions': '当前环境没有 fetch，无法调用定义接口。',
    'bridge.read-path-failed': '读取 {path} 失败：{message}',
    'bridge.http-no-reason': '{path} 返回 HTTP {status}，但没有可读的错误原因。',
    'bridge.generator-id-missing': '缺少组合生成器 id：请先在生成器清单里选一个。',
    'bridge.case-name-missing': '缺少工况名。',
    'bridge.lock-invalid': '模型锁只接受 true / false；缺字段或非布尔值一律拒绝。',
    'bridge.no-fetch-snapshot': '当前环境没有 fetch，无法读取结构工作台快照',
    'bridge.no-eventsource':
      '浏览器不支持 EventSource：只能显示首屏快照，收不到结构变更事件。',
    'bridge.combination-incomplete': '计算组合 {name} 的响应不完整。',
    'bridge.stream-no-body':
      '求解流没有响应体：宿主或浏览器不支持流式读取，请回退到 /api/solve。',
    'bridge.stream-not-readable':
      '求解流响应体不是可读流（缺 getReader）：请回退到 /api/solve。',
    'bridge.stream-invalid-json':
      '求解流第 {line} 行不是合法 JSON：{text}（服务端与客户端版本可能不一致）。',
    'bridge.stream-not-object': '求解流第 {line} 行不是对象：{text}。',
    'bridge.stream-missing-result': '求解流第 {line} 行是 result，但缺少 result 对象。',
    'bridge.solve-failed-no-reason': '求解失败（服务端未给出原因）。',
    'bridge.stream-unknown-event':
      '求解流第 {line} 行了未知事件类型 {type}：只接受 start / log / result / cancelled / error。',
    'bridge.solve-cancelled':
      '已取消求解：服务端已终止后台 worker，本次没有产生结果。',
    'bridge.stream-ended':
      '求解流在返回结果前结束（没有 {type:"result"} 行）：服务端可能中途崩溃或连接被中断。请重试；若反复出现，刷新页面后重试。',
    'bridge.no-fetch-solve-stream': '当前环境没有 fetch：无法发起求解流请求。',
    'bridge.solve-stream-request-failed': '求解流请求失败：{message}',
    'bridge.solve-stream-http-failed':
      '求解流失败（HTTP {status}）：服务端没有返回可读原因。',
    'bridge.unknown': '未知',
    'bridge.no-fetch-cancel': '当前环境没有 fetch：无法发起取消请求。',
    'bridge.cancel-needs-id':
      '取消求解需要 solveId：它来自求解流首行 {type:"start", solveId}；还没有拿到 id 说明求解尚未真正开始。',
    'bridge.cancel-request-failed':
      '取消请求失败：{message}。求解可能仍在进行；请等待结果，或刷新页面后重试。',
    'bridge.cancel-http-failed':
      '取消失败（HTTP {status}）：服务端没有返回可读原因。',
  },
  'en-US': {
    'bridge.snapshot-read-failed':
      'Failed to read the struct workbench snapshot: {message}',
    'bridge.snapshot-not-loaded':
      'The struct workbench snapshot is not loaded yet (the host is reading /api/struct/state).',
    'bridge.no-document': 'No project document is open yet.',
    'bridge.combination-name-required': 'Combination calculation needs a non-empty name.',
    'bridge.combination-unsupported':
      'This host does not support combination calculation (fetchCombination is missing).',
    'bridge.combination-empty': 'Combination calculation {name} returned an empty result.',
    'bridge.combination-other-model':
      'The result for combination {name} was computed for another model (results may have changed); select it again.',
    'bridge.combination-no-results':
      'No solve results are available; the combination cannot be loaded.',
    'bridge.no-fetch-generate':
      'This environment has no fetch; {label} must run on the server (there is only one formula).',
    'bridge.request-failed': '{label} request failed: {message}',
    'bridge.request-http-failed': '{label} failed (HTTP {status})',
    'bridge.label.preview': 'Generation preview',
    'bridge.label.generate': 'Generation',
    'bridge.label.open-generated': 'Loading the generated result',
    'bridge.label.combination': 'Load combination calculation',
    'bridge.label.undo': 'Undo',
    'bridge.label.redo': 'Redo',
    'bridge.preview-missing':
      'The generation preview response lacks a preview field: the server and client versions may be out of sync. Make sure the demo service is up to date (POST /api/struct/preview-generate).',
    'bridge.report-missing':
      'The generation response lacks a report field: the server and client versions may be out of sync. Make sure the demo service is up to date (POST /api/struct/generate).',
    'bridge.document-missing':
      'The generation response lacks a document field, so it cannot be opened in the workbench; check the server version.',
    'bridge.generated-open-failed':
      'The model was generated, but loading it into the workbench failed: {message}',
    'bridge.generated-refused':
      'The model was generated, but the workbench rejected the document.',
    'bridge.action-rejected': 'The server rejected {verb} without giving a reason.',
    'bridge.no-fetch-definitions':
      'This environment has no fetch; the definition API cannot be called.',
    'bridge.read-path-failed': 'Failed to read {path}: {message}',
    'bridge.http-no-reason': '{path} returned HTTP {status} without a readable error reason.',
    'bridge.generator-id-missing':
      'Missing combination generator id: choose one from the generator list first.',
    'bridge.case-name-missing': 'Missing case name.',
    'bridge.lock-invalid':
      'The model lock accepts only true / false; missing or non-boolean values are rejected.',
    'bridge.no-fetch-snapshot':
      'This environment has no fetch; the struct workbench snapshot cannot be read',
    'bridge.no-eventsource':
      'The browser does not support EventSource: only the initial snapshot can be shown and struct change events cannot be received.',
    'bridge.combination-incomplete': 'The response for combination {name} is incomplete.',
    'bridge.stream-no-body':
      'The solve stream has no response body: the host or browser does not support streaming; fall back to /api/solve.',
    'bridge.stream-not-readable':
      'The solve stream response body is not a readable stream (getReader is missing); fall back to /api/solve.',
    'bridge.stream-invalid-json':
      'Line {line} of the solve stream is not valid JSON: {text} (the server and client versions may be out of sync).',
    'bridge.stream-not-object':
      'Line {line} of the solve stream is not an object: {text}.',
    'bridge.stream-missing-result':
      'Line {line} of the solve stream is a result but lacks the result object.',
    'bridge.solve-failed-no-reason': 'Solve failed (the server gave no reason).',
    'bridge.stream-unknown-event':
      'Line {line} of the solve stream has unknown event type {type}: only start / log / result / cancelled / error are accepted.',
    'bridge.solve-cancelled':
      'Solve cancelled: the server terminated the background worker and produced no result.',
    'bridge.stream-ended':
      'The solve stream ended before returning a result (no {type:"result"} line): the server may have crashed or the connection was interrupted. Try again; if it keeps happening, refresh the page and retry.',
    'bridge.no-fetch-solve-stream':
      'This environment has no fetch; the solve stream request cannot be started.',
    'bridge.solve-stream-request-failed': 'Solve stream request failed: {message}',
    'bridge.solve-stream-http-failed':
      'Solve stream failed (HTTP {status}): the server returned no readable reason.',
    'bridge.unknown': 'unknown',
    'bridge.no-fetch-cancel':
      'This environment has no fetch; the cancel request cannot be started.',
    'bridge.cancel-needs-id':
      'Cancelling a solve requires a solveId, which comes from the first solve-stream line {type:"start", solveId}; not having an id yet means the solve has not really started.',
    'bridge.cancel-request-failed':
      'Cancel request failed: {message}. The solve may still be running; wait for the result or refresh the page and try again.',
    'bridge.cancel-http-failed':
      'Cancel failed (HTTP {status}): the server returned no readable reason.',
  },
}

registerCatalog('demo-struct-bridge', STRUCT_BRIDGE_MESSAGES)

/**
 * 三条结构事件名。与 `STRUCT_EVENTS` / 客户端 `store.js` / 服务端
 * `src/struct-events.ts` 同名。
 *
 * `lockChanged` 是会话级事件（锁不是文档内容），载荷 `{ locked, at }`：
 * 服务端在显式 `POST /api/struct/lock` 与打开/替换文档释放锁时推送。
 */
export const STRUCT_EVENT_NAMES = {
  documentChanged: 'struct/document-changed',
  resultChanged: 'struct/result-changed',
  lockChanged: 'struct/lock-changed',
}

/**
 * 视口/工作台之间传递"按需算出的单条组合结果"的窗口事件。
 *
 * 组合不在求解响应/状态快照里预置；用户选中时才由服务端计算并回填到两个
 * 客户端 store。载荷只含 `{ name, result }`（与 `run.result.combinations[name]`
 * 同形），不重复整个结果快照。
 */
export const COMBINATION_RESULT_EVENT = 'bio:struct-combination-result'

/**
 * 结果页查看组合时实际消费的字段。
 *
 * `mass` 是模型不变量、结果页从不用它画图；`springForces` 也不由这套结果
 * 界面消费。两者不再随每次组合请求下发，响应体积只保留视图真正需要的量。
 * `elementEndDisplacements` 必须保留：有端部释放的模型画变形图时，它决定
 * 铰端的真实转角，缺了会退回节点位移、把铰接画成刚接。
 */
export const COMBINATION_VIEW_FIELDS = [
  'displacements',
  'reactions',
  'localEndForces',
  'elementEndDisplacements',
]

const KNOWN_EVENTS = [
  STRUCT_EVENT_NAMES.documentChanged,
  STRUCT_EVENT_NAMES.resultChanged,
  STRUCT_EVENT_NAMES.lockChanged,
]

/** 锁端点（与 `src/struct-events.ts` / 服务端路由同一路径）。 */
export const LOCK_ENDPOINT = '/api/struct/lock'

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 把一次求解响应折成 `/api/struct/state.run` 的形状。
 *
 * 求解响应本来就是 `SerializeSolveResult` 再拼少量元数据；返回 `undefined`
 * 表示这个宿主还是会漏字段的旧版本，调用方应退回整份快照重读，不能把
 * 残缺的 run 塞进本地快照。`ranAt` 是新主机与旧主机的版本判据。
 */
function serializedRunFromSolveResponse(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return undefined
  if (typeof payload.ranAt !== 'string' || payload.ranAt === '') return undefined
  if (typeof payload.solverId !== 'string' || payload.solverId === '') return undefined
  if (typeof payload.inputHash !== 'string' || payload.inputHash === '') return undefined
  if (typeof payload.derivationFingerprint !== 'string') return undefined
  if (typeof payload.dofs !== 'number' || typeof payload.elapsedMs !== 'number') return undefined
  if (
    payload.cases === null ||
    typeof payload.cases !== 'object' ||
    Array.isArray(payload.cases) ||
    payload.combinations === null ||
    typeof payload.combinations !== 'object' ||
    Array.isArray(payload.combinations) ||
    payload.statuses === null ||
    typeof payload.statuses !== 'object' ||
    Array.isArray(payload.statuses) ||
    payload.problems === null ||
    typeof payload.problems !== 'object' ||
    Array.isArray(payload.problems) ||
    payload.provenance === null ||
    typeof payload.provenance !== 'object' ||
    Array.isArray(payload.provenance)
  ) {
    return undefined
  }
  return {
    solverId: payload.solverId,
    inputHash: payload.inputHash,
    dofs: payload.dofs,
    derivedFingerprint: payload.derivationFingerprint,
    result: {
      cases: payload.cases,
      combinations: payload.combinations,
      statuses: payload.statuses,
      problems: payload.problems,
      provenance: payload.provenance,
    },
    elapsedMs: payload.elapsedMs,
    ranAt: payload.ranAt,
    ...(typeof payload.caseName === 'string' && payload.caseName !== ''
      ? { caseName: payload.caseName }
      : {}),
    ...(payload.combinationsDeferred === true ? { combinationsDeferred: true } : {}),
    ...(Array.isArray(payload.stages) ? { stages: [...payload.stages] } : {}),
    ...(Array.isArray(payload.skippedCombinations)
      ? {
          skippedCombinations: payload.skippedCombinations.map((entry) => ({
            name: entry?.name,
            reason: entry?.reason,
          })),
        }
      : {}),
    ...(payload.complete === true || payload.complete === false
      ? { complete: payload.complete }
      : {}),
    ...(payload.runSummary === null || typeof payload.runSummary !== 'object'
      ? {}
      : { runSummary: payload.runSummary }),
  }
}

/**
 * 解析**分析禁令**（与宿主 `parseDocumentChanged` 同款 fail-closed）。
 *
 * 只有明确的 `false` 才是"可分析"。缺字段（旧版宿主 / 手工夹具 / 事件载荷被
 * 裁剪）、`null`、字符串 `"false"`、数字 `0` 等一律归为 `true`：解析失败时唯一
 * 安全的结论是"不能算"。为什么不能默认 `false`——把"未知"当成"可算"会让界面
 * 在坏文档上放行求解，那正是 ADR-0017 §一 要消灭的静默错误。
 *
 * @param {unknown} value 事件载荷或快照里的 `analysisBlocked`
 * @returns {boolean}
 */
export function parseAnalysisBlocked(value) {
  return value === false ? false : true
}

/**
 * 一条 `struct/document-changed` 对宿主界面的两类影响：是否需要标脏、
 * 是否需要让 3D 视口重拉 `/api/state`。
 *
 * 服务端在批量写操作结束后会明确给出 `geometryChanged: false`（只有荷载 /
 * 工况 / 组合等非几何字段变了）。此时：
 *  - 工作台文档快照仍会通过同一条事件刷新（树 / 表格 / 荷载显示据此更新）；
 *  - 但 `/api/state` 的几何不会变，重拉 3.5 MB + 重建整场景是纯浪费，必须跳过。
 *
 * **旧宿主或字段缺失一律保守为“需要刷新几何”**——漏画一根构件比多拉一次
 * 严重得多。`geometryChanged` 只有字面量 `false` 才被采信。
 *
 * @param {object|null|undefined} payload 事件载荷
 * @param {boolean} signatureChanged 宿主文档签名是否变化（O(1) 标量/长度）
 * @returns {{dirty:boolean, needsGeometryRefresh:boolean}}
 */
export function documentChangeEffects(payload, signatureChanged) {
  const record =
    payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? payload : null
  const invalidated = Array.isArray(record?.invalidated) ? record.invalidated : []
  const dirty = invalidated.length > 0 || signatureChanged === true
  return {
    dirty,
    needsGeometryRefresh: dirty && record?.geometryChanged !== false,
  }
}

/**
 * 解析**历史状态**（`/api/struct/state.history`）。
 *
 * fail-closed：缺字段、非对象、`canUndo` 不是 `true` 一律按"不能撤销 / 重做"，
 * 按钮不会因为一次读失败而亮着。标签只接受非空字符串；没有就省略，界面
 * 显示"撤销"而不是"撤销：undefined"。
 *
 * @param {unknown} value 快照里的 `history`
 * @returns {{ canUndo: boolean, canRedo: boolean, undoLabel?: string,
 *   redoLabel?: string, undoSteps: number, redoSteps: number }}
 */
export function parseHistoryState(value) {
  const record =
    value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null
  const text = (candidate) =>
    typeof candidate === 'string' && candidate.trim() !== '' ? candidate.trim() : undefined
  const count = (candidate) =>
    typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 0 ? candidate : 0
  const undoLabel = text(record?.undoLabel)
  const redoLabel = text(record?.redoLabel)
  return {
    // 只有明确的 true 才算"能"：读不到状态时按钮必须是禁用的。
    canUndo: record?.canUndo === true,
    canRedo: record?.canRedo === true,
    ...(undoLabel === undefined ? {} : { undoLabel }),
    ...(redoLabel === undefined ? {} : { redoLabel }),
    undoSteps: count(record?.undoSteps),
    redoSteps: count(record?.redoSteps),
  }
}

/**
 * 用两个可注入的通道造一个数据源（浏览器与 Node 测试共用）。
 *
 * @param {{
 *   load: () => Promise<object>,             // 读一份 `/api/struct/state` 快照
 *   fetchCombination?: (name: string) => Promise<{ inputHash?: string, result: object }>,
 *   subscribe?: (handlers: {
 *     onEvent: (event: string, payload: object) => void,
 *     onError?: (error: Error) => void,
 *   }) => (() => void) | undefined,          // 订阅三条事件；返回解除函数
 * }} options
 */
export function createStructWorkbenchSource(options) {
  if (options === null || typeof options !== 'object' || typeof options.load !== 'function') {
    throw new Error('createStructWorkbenchSource 需要 load()：它负责读取 /api/struct/state')
  }

  const load = options.load
  const fetchCombination =
    typeof options.fetchCombination === 'function' ? options.fetchCombination : undefined
  const subscribe = typeof options.subscribe === 'function' ? options.subscribe : undefined

  /** event → Set<handler>。 */
  const handlers = new Map(KNOWN_EVENTS.map((event) => [event, new Set()]))

  let snapshot = null
  let loadError = null
  let started = false
  let disposed = false
  let unsubscribeTransport = () => {}
  /** 首屏读取只做一次：`ready()` 与第一次订阅共用同一个 promise。 */
  let initialLoad = null
  /** 串行队列：保证"先装快照、再通知"，且多次事件不会乱序覆盖。 */
  let queue = Promise.resolve()
  /**
   * 锁写入代数与最近一次本端确认的锁值。
   *
   * `POST /api/struct/lock` 成功后由 {@link noteLock} 立刻更新内存快照。若此时
   * 还有一次**更早发出**的 `/api/struct/state` 读取在途，它的 `locked` 是旧值，
   * 落到快照里会让紧接着的 `document-changed` 把本地锁改回去。代数变化时用
   * 本端刚确认的值覆盖该次读取的 `locked` —— 其他字段仍以新快照为准。
   */
  let lockGeneration = 0
  let latestLock = false
  /**
   * 本端正在求解的层数；期间 SSE `result-changed` 不读整份快照。
   *
   * 求解响应本身已经带完整结果，客户端应直接把这份 run 登进快照，而不是
   * 在求解收尾时再拉一遍 90+ MB 的 `GET /api/struct/state`。非本端发起的
   * 求解（另一个浏览器 / AI 工具）不计数，仍走原来的整份快照重读。
   */
  let localSolveDepth = 0
  /** 求解期间收到的 result-changed；求解失败/取消时用它补一次正常刷新。 */
  let suppressedResultChanged
  /** 本端这一轮求解是否已把结果直接登记进快照。 */
  let acceptedLocalSolve = false
  /**
   * 本地结果代数：在途的旧快照不能把刚登记的新结果覆盖回去。
   *
   * 与锁的 `lockGeneration` 同一个思路；以 `ranAt` 比较，若快照里已有更新的
   * 结果则让服务端为准。
   */
  let solveResultGeneration = 0
  let latestSolvedRun

  function requireSnapshot() {
    if (loadError !== null) {
      throw new Error(t('bridge.snapshot-read-failed', { message: messageOf(loadError) }))
    }
    if (snapshot === null) {
      throw new Error(t('bridge.snapshot-not-loaded'))
    }
    return snapshot
  }

  /**
   * 把事件载荷折成客户端能安全消费的形状。
   *
   * 只补 `analysisBlocked`，且只在 `document-changed` 上补：它是决策字段，缺失
   * 时不能让客户端自己猜。其余字段（`invalidated` / `issues`）保持原样——
   * 那些是展示信息，客户端本来就会重读快照，桥接层不该顺手改写。
   */
  function normalizePayload(event, payload) {
    const record =
      payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}
    if (event !== STRUCT_EVENT_NAMES.documentChanged) return record
    return { ...record, analysisBlocked: parseAnalysisBlocked(record.analysisBlocked) }
  }

  function dispatch(event, payload) {
    const set = handlers.get(event)
    if (set === undefined) return
    const normalized = normalizePayload(event, payload)
    for (const handler of [...set]) {
      try {
        handler(normalized)
      } catch (error) {
        // 一个面板的订阅者炸了，不该让其他面板收不到更新（与客户端 store 同策略）。
        console.error(`[bio-demo] 结构工作台事件 ${event} 的订阅者执行失败`, error)
      }
    }
  }

  /** 比较两个 run 的完成时刻；服务端快照里已有更晚的结果时让位给它。 */
  function localSolvedRunWins(loadedRun, localRun) {
    if (loadedRun === null || loadedRun === undefined) return true
    const loadedAt = typeof loadedRun.ranAt === 'string' ? Date.parse(loadedRun.ranAt) : Number.NaN
    const localAt = typeof localRun.ranAt === 'string' ? Date.parse(localRun.ranAt) : Number.NaN
    if (Number.isFinite(loadedAt) && Number.isFinite(localAt)) return localAt >= loadedAt
    return false
  }

  /** 排队读一次快照；返回本次读取的 promise（失败会 reject，由调用方决定怎么报）。 */
  function enqueueLoad() {
    // 读取开始时记下锁代数；读到一半本端写过锁时，用已确认值覆盖这次读取的
    // `locked`（见 `lockGeneration` 的注释）。读取完成后的新事件不受影响。
    const generation = lockGeneration
    const solveGeneration = solveResultGeneration
    const run = queue.then(async () => {
      if (disposed) return
      try {
        let next = await load()
        if (lockGeneration !== generation) {
          next = { ...next, locked: latestLock }
        }
        // 本地求解结果在读取之后才落地：旧读取不能把新结果擦掉。
        if (
          solveGeneration !== solveResultGeneration &&
          latestSolvedRun !== undefined &&
          localSolvedRunWins(next.run, latestSolvedRun)
        ) {
          next = {
            ...next,
            run: latestSolvedRun,
            runSummary: latestSolvedRun.runSummary,
            stale: false,
            resultError: null,
          }
        }
        snapshot = next
        loadError = null
      } catch (error) {
        // 读失败时清空快照：继续用上一份会让"改过的模型"配上"没变的数字"。
        snapshot = null
        loadError = error
        throw error
      }
    })
    // 队列本身不因一次失败而断掉：下一次事件仍要能重新读取。
    queue = run.catch(() => {})
    return run
  }

  /** 先装快照、再通知；读失败也通知，由面板显示"读不到"。 */
  function loadThenDispatch(event, payload) {
    enqueueLoad()
      .then(
        () => dispatch(event, payload),
        () => dispatch(event, payload),
      )
      .catch(() => {})
  }

  function handleEvent(event, payload) {
    if (disposed || !handlers.has(event)) return
    // 锁是会话级标量：更新快照里的 locked 即可。把锁事件也当成整份快照重读
    // 会在大模型上白拉 90+ MB；自动锁恰好跟在每次求解结果后面。
    if (event === STRUCT_EVENT_NAMES.lockChanged) {
      const locked = payload?.locked
      if (typeof locked === 'boolean') noteLock(locked)
      dispatch(event, payload)
      return
    }
    if (event === STRUCT_EVENT_NAMES.resultChanged) {
      const currentRun = snapshot?.run
      if (
        currentRun !== null &&
        currentRun !== undefined &&
        typeof payload?.inputHash === 'string' &&
        typeof payload?.ranAt === 'string' &&
        payload.inputHash === currentRun.inputHash &&
        payload.ranAt === currentRun.ranAt
      ) {
        // 已经拿到这份结果（典型是本端刚登记完、迟到的同一次 SSE 通知）。
        return
      }
      if (localSolveDepth > 0) {
        // 求解响应会带回同一份结果；这次不重读快照。若求解失败，结束时再补。
        suppressedResultChanged = payload
        return
      }
    }
    loadThenDispatch(event, payload)
  }

  function start() {
    if (started || disposed) return
    started = true
    if (subscribe !== undefined) {
      try {
        const dispose = subscribe({
          onEvent: handleEvent,
          onError: (error) => {
            console.error('[bio-demo] 结构工作台事件通道异常', error)
          },
        })
        if (typeof dispose === 'function') unsubscribeTransport = dispose
      } catch (error) {
        // 订阅失败不阻塞首屏：没有事件就只剩首屏快照，用户会看到界面不刷新。
        console.error('[bio-demo] 订阅结构工作台事件失败', error)
      }
    }
  }

  /**
   * 开始订阅并读取首屏快照。
   *
   * 若客户端在 `ready()` 之前就 `on()` 了（手工夹具 / 宿主忘了 await），
   * 首屏读完后补发一条 `document-changed`：store 会重新读源并重画，
   * 而不是停在"快照尚未载入"。
   */
  function ensureStarted() {
    start()
    if (initialLoad === null) {
      initialLoad = enqueueLoad()
      initialLoad.then(
        () => {
          if (!disposed) dispatch(STRUCT_EVENT_NAMES.documentChanged, { invalidated: [] })
        },
        () => {},
      )
    }
    return initialLoad
  }

  /** 首屏快照读取完成；失败时 reject（数据源仍可订阅，但界面会显示读取错误）。 */
  function ready() {
    return ensureStarted()
  }

  function document() {
    const current = requireSnapshot()
    if (current.document === null || current.document === undefined) {
      throw new Error(
        typeof current.documentError === 'string' && current.documentError.length > 0
          ? current.documentError
          : t('bridge.no-document'),
      )
    }
    return current.document
  }

  function result() {
    return requireSnapshot().run ?? undefined
  }

  /**
   * 把一条按需算出的组合合并进**本地快照**（不改服务端、不落盘）。
   *
   * 组合名来自用户文档，赋值用 `defineProperty` 避免 `__proto__` 之类的键
   * 改到组合表的原型。
   */
  function noteCombinationResult(name, result) {
    let current
    try {
      current = requireSnapshot()
    } catch {
      return false
    }
    const run = current.run
    if (
      run === null ||
      run === undefined ||
      run.result === null ||
      run.result === undefined ||
      typeof run.result !== 'object'
    ) {
      return false
    }
    const previous =
      run.result.combinations !== null &&
      run.result.combinations !== undefined &&
      typeof run.result.combinations === 'object' &&
      !Array.isArray(run.result.combinations)
        ? run.result.combinations
        : {}
    const combinations = Object.create(null)
    for (const [key, value] of Object.entries(previous)) {
      Object.defineProperty(combinations, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true,
      })
    }
    Object.defineProperty(combinations, name, {
      value: result,
      enumerable: true,
      configurable: true,
      writable: true,
    })
    snapshot = {
      ...current,
      run: {
        ...run,
        result: { ...run.result, combinations },
      },
    }
    return true
  }

  /** 通知视口插件合并这条组合结果（跨包窗口事件，不依赖 import）。 */
  function broadcastCombinationResult(name, result) {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return false
    try {
      const detail = { name, result }
      const event =
        typeof CustomEvent === 'function'
          ? new CustomEvent(COMBINATION_RESULT_EVENT, { detail })
          : new Event(COMBINATION_RESULT_EVENT)
      if (typeof CustomEvent !== 'function') event.detail = detail
      window.dispatchEvent(event)
      return true
    } catch (error) {
      console.warn('[bio-demo] 广播组合结果失败', error)
      return false
    }
  }

  /**
   * 按需取一条组合：先查本地已缓存的组合，否则请求宿主计算当前这一条。
   * 不重新读整份快照。
   */
  async function combinationResult(name) {
    if (typeof name !== 'string' || name === '') {
      throw new Error(t('bridge.combination-name-required'))
    }
    const current = requireSnapshot()
    const run = current.run
    const combos =
      run?.result?.combinations !== null &&
      run?.result?.combinations !== undefined &&
      typeof run.result.combinations === 'object' &&
      !Array.isArray(run.result.combinations)
        ? run.result.combinations
        : {}
    if (Object.hasOwn(combos, name)) return combos[name]
    if (fetchCombination === undefined) {
      throw new Error(t('bridge.combination-unsupported'))
    }
    const loaded = await fetchCombination(name)
    if (
      loaded === null ||
      typeof loaded !== 'object' ||
      loaded.result === null ||
      typeof loaded.result !== 'object'
    ) {
      throw new Error(t('bridge.combination-empty', { name: JSON.stringify(name) }))
    }
    const latest = requireSnapshot()
    if (
      typeof loaded.inputHash === 'string' &&
      loaded.inputHash !== '' &&
      latest.run?.inputHash !== loaded.inputHash
    ) {
      throw new Error(t('bridge.combination-other-model', { name: JSON.stringify(name) }))
    }
    if (!noteCombinationResult(name, loaded.result)) {
      throw new Error(t('bridge.combination-no-results'))
    }
    broadcastCombinationResult(name, loaded.result)
    return loaded.result
  }

  /**
   * 当前文档的问题清单（**展示口径**，与 `analysisBlocked` 的打开口径不同）。
   *
   * @returns {unknown[] | undefined} 数组 = 校验过的问题；`undefined` = 读不到。
   *   **不补空数组**：空数组的语义是"校验过、没有问题"，把它当成"读不到"的
   *   默认值会让界面把"不知道"显示成绿色的"OK"。
   */
  function documentIssues() {
    if (loadError !== null || snapshot === null) return undefined
    return snapshot.documentIssues
  }

  /**
   * 当前文档的**派生 warning**（`link-dangling-endpoint` 等）。
   *
   * 与 `documentIssues`（文档校验）是两个口径：悬空 Link 的文档完全自洽，
   * 只是求解会 `MATRIX_SINGULAR`。来源是 `/api/struct/state.warnings`
   * （服务端派生、按完整文档缓存），客户端**不再**按几何重算。
   *
   * @returns {unknown[] | undefined} 数组 = 派生了（空数组 = 没有 warning）；
   *   `undefined` = 快照里没有这个字段（旧宿主 / 派生失败），**不补空数组**：
   *   "不知道"与"没有悬空端点"是两件事。
   */
  function warnings() {
    if (loadError !== null || snapshot === null) return undefined
    const value = snapshot.warnings
    return Array.isArray(value) ? value : undefined
  }

  /**
   * 派生失败的原因（服务端原文）。
   *
   * 与 `warnings` 同一份快照、同一套"读不到不补默认值"的约定：`plate` /
   * `membrane` / `solid` 是**派生层** fail-closed，文档校验器不会报这些码，
   * 属性面板只能引用这里的原文，不能自己写一句硬编码的"未实现"——P4/P5 接通后
   * 那句硬编码就会变成假话。
   *
   * @returns {string | null} 字符串 = 派生失败原因；`null` = 派生成功 / 未尝试。
   */
  function derivationError() {
    if (loadError !== null || snapshot === null) return null
    const value = snapshot.derivationError
    return typeof value === 'string' && value.length > 0 ? value : null
  }

  /**
   * 构件 id → 派生出的单元 id 列表（与 `DerivationResult.memberToElements` 同义）。
   *
   * 快照里是普通对象（Map 过不了 JSON），这里还原成 `Map<number, number[]>`：
   * 面板按构件 id 查表，数字键比字符串键少一处 `String(id)` 的隐式转换。
   *
   * @returns {Map<number, number[]> | undefined} `undefined` = 快照里没有这个字段
   *   （旧宿主 / 文档禁止分析 / 派生失败），**不造空 Map**：空映射会被显示成
   *   "每个构件都没有单元"，与"这份文档没有构件"是两件事。
   */
  function memberToElements() {
    if (loadError !== null || snapshot === null) return undefined
    const record = snapshot.memberToElements
    if (record === null || typeof record !== 'object' || Array.isArray(record)) return undefined
    const entries = Object.entries(record)
    const map = new Map()
    for (const [key, elementIds] of entries) {
      const memberId = Number(key)
      if (!Number.isInteger(memberId) || !Array.isArray(elementIds)) continue
      // 只保留数字单元 id：形状不对的条目丢**这一条**，不让整个映射变成假数据。
      map.set(
        memberId,
        elementIds.filter((elementId) => Number.isInteger(elementId)),
      )
    }
    // 有条目却一条都解析不出来：说明数据形状坏了，按"读不到"处理。
    if (entries.length > 0 && map.size === 0) return undefined
    return map
  }

  /**
   * 分析结点 id 按结果数组顺序（position = result index，0 起）。
   *
   * 结果面板不能拿结点 id 当数组下标：当前 v8 的 joint id 很稀疏（如
   * 10001994），而结果数组只有 2604 个结点。快照未提供时返回 undefined，
   * 客户端旧路径才回退 `id - 1`。
   */
  function nodeOrder() {
    if (loadError !== null || snapshot === null) return undefined
    const value = snapshot.nodeOrder
    if (!Array.isArray(value)) return undefined
    // 位置就是结果下标：重复 / 非正整数会破坏映射，整份按"读不到"处理。 store
    // 侧还会再次校验；这里是网络/SSE 边界的第一道 fail-closed。
    const order = []
    const seen = new Set()
    for (const id of value) {
      if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) return undefined
      seen.add(id)
      order.push(id)
    }
    return order
  }

  function checkSpecs() {
    return requireSnapshot().checkSpecs ?? []
  }

  function runChecks() {
    const current = requireSnapshot()
    if (typeof current.checksError === 'string' && current.checksError.length > 0) {
      throw new Error(current.checksError)
    }
    return current.checks
  }

  function on(event, handler) {
    const set = handlers.get(event)
    if (set === undefined) {
      // 客户端只订阅结构领域的三条；其他平台事件一律忽略。
      return () => {}
    }
    if (typeof handler !== 'function') {
      throw new Error(`on(${JSON.stringify(event)}) 需要一个函数处理器`)
    }
    set.add(handler)
    // 先订阅、后读快照：两次操作之间产生的变更不会丢。
    ensureStarted()
    return () => {
      set.delete(handler)
    }
  }

  /**
   * 丢掉当前快照并通知面板。
   *
   * 用于**切换工作区**：宿主要在打开新文档之前先把旧树清掉。这里不读网络，
   * `loadError` 一并清空（切换不是"读取失败"，别把上一次的错误留在界面上）。
   *
   * 同步执行：`document()` 立即变成"快照尚未载入"，面板收到通知后重画时
   * 不会再拿到上一份文档。真正的加载由随后的 {@link reload} 完成。
   */
  function reset() {
    if (disposed) return
    snapshot = null
    loadError = null
    latestSolvedRun = undefined
    solveResultGeneration += 1
    lockGeneration += 1
    latestLock = undefined
    localSolveDepth = 0
    suppressedResultChanged = undefined
    acceptedLocalSolve = false
    dispatch(STRUCT_EVENT_NAMES.documentChanged, { invalidated: [] })
  }

  /**
   * 主动重读一次快照并通知面板（宿主打开/切换文档后调用）。
   *
   * 与 SSE 路径同一条队列：先装新快照、再通知。读失败时快照已被清空，
   * 通知仍然发出——面板应显示"读不到"，而不是继续画可能过期的数据。
   *
   * 返回的 promise 在"通知已发完"后 resolve（不等面板自己的异步动作），
   * 调用方可以据此决定何时更新状态栏。
   */
  function reload() {
    if (disposed) return Promise.resolve()
    start()
    const task = enqueueLoad()
    return task.then(
      () => {
        if (!disposed) dispatch(STRUCT_EVENT_NAMES.documentChanged, { invalidated: [] })
      },
      () => {
        if (!disposed) dispatch(STRUCT_EVENT_NAMES.documentChanged, { invalidated: [] })
      },
    )
  }

  /**
   * 记录一次**本端已确认**的锁写入（`POST /api/struct/lock` 的回执）。
   *
   * 只由 `attachLockCommands` 在 HTTP 成功后调用。它让内存快照与刚刚写进服务端
   * 的值一致，并让在途旧快照的 `locked` 不再覆盖它（见 `lockGeneration`）。
   *
   * @param {boolean} locked
   * @returns {boolean} 是否采纳
   */
  function noteLock(locked) {
    if (typeof locked !== 'boolean') return false
    lockGeneration += 1
    latestLock = locked
    if (snapshot !== null) snapshot = { ...snapshot, locked }
    return true
  }

  /** 本端开始一次求解：期间的 `result-changed` 由最终求解响应直接落地。 */
  function beginSolveTracking() {
    if (localSolveDepth === 0) {
      suppressedResultChanged = undefined
      acceptedLocalSolve = false
    }
    localSolveDepth += 1
    return true
  }

  /**
   * 把本端求解响应直接登记进内存快照，并通知工作台 store。
   *
   * 成功返回 `true` 时调用方**不需要**再 `reload()`；返回 `false` 表示宿主
   * 响应缺字段（旧版本）或快照不可用，由调用方退回整份快照重读。
   */
  function acceptSolveResult(payload) {
    const run = serializedRunFromSolveResponse(payload)
    if (run === undefined) return false
    if (snapshot === null || loadError !== null) return false
    const nextLocked = typeof payload?.locked === 'boolean' ? payload.locked : snapshot.locked
    snapshot = {
      ...snapshot,
      run,
      stale: false,
      resultError: null,
      checks: Array.isArray(payload?.checks) ? payload.checks : null,
      checksError: typeof payload?.checksError === 'string' ? payload.checksError : null,
      locked: nextLocked,
      runSummary: run.runSummary,
    }
    solveResultGeneration += 1
    latestSolvedRun = run
    acceptedLocalSolve = true
    suppressedResultChanged = undefined
    dispatch(STRUCT_EVENT_NAMES.resultChanged, {
      inputHash: run.inputHash,
      solverId: run.solverId,
      dofs: run.dofs,
      elapsedMs: run.elapsedMs,
      ranAt: run.ranAt,
    })
    return true
  }

  /**
   * 本端求解结束（成功或失败）。
   *
   * 失败/取消时如果期间压了一条 `result-changed`，补一次正常的“读快照→通知”；
   * 成功且已 `acceptSolveResult` 的情况不回读。
   */
  function endSolveTracking() {
    if (localSolveDepth > 0) localSolveDepth -= 1
    if (localSolveDepth > 0) return
    const suppressed = suppressedResultChanged
    suppressedResultChanged = undefined
    if (!acceptedLocalSolve && suppressed !== undefined) {
      loadThenDispatch(STRUCT_EVENT_NAMES.resultChanged, suppressed)
    }
    acceptedLocalSolve = false
  }

  function dispose() {
    if (disposed) return
    disposed = true
    try {
      unsubscribeTransport()
    } catch (error) {
      console.error('[bio-demo] 解除结构工作台事件订阅失败', error)
    }
    unsubscribeTransport = () => {}
    handlers.clear()
    snapshot = null
  }

  return {
    document,
    result,
    documentIssues,
    warnings,
    derivationError,
    memberToElements,
    nodeOrder,
    checkSpecs,
    runChecks,
    combinationResult,
    on,
    ready,
    reload,
    reset,
    /** 锁写入成功后的内存快照校准（见 `noteLock`；不属于对外数据源契约）。 */
    noteLock,
    /** 本端求解期间抑制 SSE 全量快照重读，并把求解响应直接登记（见上）。 */
    beginSolveTracking,
    acceptSolveResult,
    endSolveTracking,
    dispose,
    /**
     * 服务端模型锁的只读镜像（`/api/struct/state.locked`）。
     *
     * 缺字段 / 非布尔 → `false`：服务端默认未锁定，读不到时按"未锁定"不会
     * 拦掉用户本来就能做的事；真正的服务端锁仍会拦写请求（409）。
     */
    get locked() {
      return snapshot === null ? false : snapshot.locked === true
    },
    get derivationFingerprint() {
      // 读不到时返回 undefined：状态栏据此显示"派生 —"，不编造指纹。
      if (snapshot === null) return undefined
      const fingerprint = snapshot.derivationFingerprint
      return typeof fingerprint === 'string' && fingerprint.length > 0 ? fingerprint : undefined
    },
    get stale() {
      // 没有快照时按过期处理：宁可显示"结果不可用"，也不让界面误信旧值。
      return snapshot === null ? true : snapshot.stale === true
    },
    get analysisBlocked() {
      // 没有快照时按"禁止分析"处理：还没读到文档，谈不上"可以算"。
      // 快照里有值也走 fail-closed 解析：缺字段 / 非布尔 → true。
      return snapshot === null ? true : parseAnalysisBlocked(snapshot.analysisBlocked)
    },
    get history() {
      // 没有快照时按"两栈都空"处理：还没读到文档，Ctrl+Z 没有可撤的东西。
      return parseHistoryState(snapshot?.history)
    },
  }
}

/* ───────────────────────── 参数化生成命令 ───────────────────────── */

/** 轴网生成端点（服务端算公式，浏览器只发参数）。 */
export const GENERATE_ENDPOINTS = {
  preview: '/api/struct/preview-generate',
  generate: '/api/struct/generate',
  open: '/api/struct/open',
  undo: '/api/struct/undo',
}

/** 撤销 / 重做端点（服务端权威历史；响应形状相同）。 */
export const HISTORY_ENDPOINTS = {
  undo: '/api/struct/undo',
  redo: '/api/struct/redo',
}

/**
 * 文档被**整份替换**（生成成功 / 撤销成功）时广播的窗口事件。
 *
 * 工作台面板已经通过 SSE 自己刷新了，但 3D 视口的几何来自 `/api/state`：
 * 它不订阅工作台事件，也没有理由知道"轴网生成对话框"存在。用一条平台级
 * 窗口事件把两件事接起来，**不加轮询**——生成/撤销各只发生一次。
 *
 * 监听方是 `@building-in-one/bio-plugin-struct` 的 `client/store.js`：收到后重新
 * `openWorkspace(当前工作区)`（重拉 `/api/state` + 重新求解）。
 */
export const DOCUMENT_REPLACED_EVENT = 'bio:document-replaced'

/**
 * 广播"文档已整份替换"。浏览器里走 `window`；Node（测试/服务端渲染）里
 * 什么都不做，返回 `false`。
 *
 * @param {{ origin?: 'workbench' | 'fixture' }} [detail]
 * @returns {boolean} 是否真的广播了
 */
export function dispatchDocumentReplaced(detail = {}) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return false
  // `CustomEvent` 在极老的浏览器/测试替身里可能缺失：退回普通 Event。
  // 监听方只关心"发生了什么"，detail 是可选的诊断信息。
  const event =
    typeof CustomEvent === 'function'
      ? new CustomEvent(DOCUMENT_REPLACED_EVENT, { detail })
      : new Event(DOCUMENT_REPLACED_EVENT)
  window.dispatchEvent(event)
  return true
}

/** 把响应里的 `error` 折成结构化错误（缺字段时给可操作的兜底文案）。 */
function parseGenerateError(payload, fallbackMessage) {
  const record =
    payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}
  const error =
    record.error !== null && typeof record.error === 'object' && !Array.isArray(record.error)
      ? record.error
      : {}
  const code = typeof error.code === 'string' && error.code !== '' ? error.code : 'request-failed'
  const message =
    typeof error.message === 'string' && error.message !== '' ? error.message : fallbackMessage
  const field = typeof error.field === 'string' && error.field !== '' ? error.field : 'options'
  return { code, message, field }
}

/**
 * 发一次 POST 并读 JSON；**不抛**——把失败折成 `{ ok: false, error }`。
 *
 * 为什么返回值而不是异常：对话框要把错误显示在底部并保持窗口打开，
 * 调用方不该为两种失败（网络 / 服务端 400）写两套 try/catch。
 */
async function postJson(fetchImpl, url, body, label) {
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      error: {
        code: 'no-fetch',
        message: t('bridge.no-fetch-generate', { label }),
        field: 'options',
      },
    }
  }
  let response
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    })
  } catch (error) {
    return {
      ok: false,
      error: {
        code: 'network-error',
        message: t('bridge.request-failed', { label, message: messageOf(error) }),
        field: 'options',
      },
    }
  }

  let payload = null
  try {
    payload = await response.json()
  } catch {
    // 响应体不是 JSON：保留状态码，不把"解析失败"伪装成成功。
    payload = null
  }
  if (response.ok !== true) {
    return {
      ok: false,
      error: parseGenerateError(
        payload,
        t('bridge.request-http-failed', { label, status: response.status }),
      ),
    }
  }
  return { ok: true, payload }
}

/**
 * 参数化生成的**命令客户端**：预演、生成、把生成结果交给工作台并刷新。
 *
 * 与 `createStructWorkbenchSource` 分开：数据源只读，生成是**写**动作。
 * 但两者共用同一个 `source`（生成成功后 `source.reload()`，面板立刻重读）。
 *
 * ## 为什么预览也必须请求服务端
 *
 * "将生成 48 节点 / 87 构件"如果由前端按参数自己算，就是第二份公式。
 * 生成器改一个数量（例如板按跨计还是按层计），前端不会跟着改，对话框就会
 * 预览 44、生成 48。所以预览走 `POST /api/struct/preview-generate`，由服务端
 * 用**同一套** `planFrame` / `plan*` 回答。
 *
 * ## 生成后的顺序：生成 → 打开 → 重读
 *
 * 端点只返回文档，不改工作台状态（纯函数，失败不留半成品）。所以这里显式：
 *
 *  1. `POST /api/struct/generate` 拿到 `{ document, report, analysisBlocked }`；
 *  2. `POST /api/struct/open` 把文档交给工作台（**不求解**，与"编辑不自动重算"一致）；
 *  3. `source.reload()` 让面板读到新快照（SSE 也会发，但这里显式等它完成，
 *     状态栏文案才能落在"已经能看到的模型"之后）。
 *
 * 打开失败时**不**返回成功：生成成功但界面看不到模型，对用户等于失败。
 *
 * 打开并重读快照之后，还要广播 {@link DOCUMENT_REPLACED_EVENT}：3D 视口的
 * 几何来自 `/api/state`，不广播的话"面板已是新模型、画布还是旧模型"——正是
 * 这次要修的那种不一致。广播发生在 `reload()` 之后，监听方读到的快照已是新的。
 *
 * @param {{
 *   fetch?: typeof fetch,
 *   baseUrl?: string,
 *   source?: object,          // 生成后需要 source.reload()
 *   endpoints?: Partial<typeof GENERATE_ENDPOINTS>,
 *   notifyDocumentReplaced?: (detail: { origin: 'workbench' | 'fixture' }) => void,
 * }} [options]
 */
export function createStructGenerationClient(options = {}) {
  const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl.replace(/\/$/, '') : ''
  const fetchImpl = options.fetch ?? globalThis.fetch
  const source = options.source
  const endpoints = { ...GENERATE_ENDPOINTS, ...(options.endpoints ?? {}) }
  const notifyDocumentReplaced =
    typeof options.notifyDocumentReplaced === 'function'
      ? options.notifyDocumentReplaced
      : dispatchDocumentReplaced

  /**
   * 预览：只回统计与轴网坐标，不写任何状态。
   *
   * **不发送当前文档**：对话框是 `replace` 流程（从零建一个模型），基准身份
   * 由服务端新建；把几 MB 的旧文档传上去既无意义，还会让"旧文档格式不受支持"
   * 错误挡住本可以成功的生成。
   */
  async function previewGeneration(options_) {
    const posted = await postJson(
      fetchImpl,
      `${baseUrl}${endpoints.preview}`,
      { options: options_ },
      t('bridge.label.preview'),
    )
    if (!posted.ok) return posted

    const preview = posted.payload?.preview
    if (preview === null || typeof preview !== 'object' || Array.isArray(preview)) {
      return {
        ok: false,
        error: {
          code: 'invalid-response',
          message: t('bridge.preview-missing'),
          field: 'options',
        },
      }
    }
    return { ok: true, preview }
  }

  /**
   * 生成并交给工作台。
   *
   * @returns {Promise<{ ok: true, report: object, analysisBlocked: boolean }
   *   | { ok: false, error: { code: string, message: string, field: string } }>}
   */
  async function generate(options_) {
    const posted = await postJson(
      fetchImpl,
      `${baseUrl}${endpoints.generate}`,
      { options: options_ },
      t('bridge.label.generate'),
    )
    if (!posted.ok) return posted

    const payload = posted.payload
    const report = payload?.report
    if (report === null || typeof report !== 'object' || Array.isArray(report)) {
      return {
        ok: false,
        error: {
          code: 'invalid-response',
          message: t('bridge.report-missing'),
          field: 'options',
        },
      }
    }
    const document = payload?.document
    if (document === null || typeof document !== 'object' || Array.isArray(document)) {
      return {
        ok: false,
        error: {
          code: 'invalid-response',
          message: t('bridge.document-missing'),
          field: 'document',
        },
      }
    }

    // 打开失败 = 生成结果用户看不到。返回失败让对话框保持打开并显示原因，
    // 而不是"状态栏说生成了、画布还是旧模型"。
    const opened = await postJson(
      fetchImpl,
      `${baseUrl}${endpoints.open}`,
      { document, mode: 'editable' },
      t('bridge.label.open-generated'),
    )
    if (!opened.ok) {
      return {
        ok: false,
        error: {
          ...opened.error,
          message: t('bridge.generated-open-failed', { message: opened.error.message }),
        },
      }
    }
    // `/api/struct/open` 也用 200 + `{ ok: false }` 表达"服务层拒绝"（严格的
    // 内容层 error 在 editable 下不会走到这里，但旧版服务可能没有 editable）。
    if (opened.payload?.ok === false) {
      return {
        ok: false,
        error: parseGenerateError(opened.payload, t('bridge.generated-refused')),
      }
    }

    if (source !== null && typeof source === 'object' && typeof source.reload === 'function') {
      await source.reload()
    }

    // 面板已经重读；再让 3D 视口按同一份文档重拉 `/api/state` 并重新求解。
    // 先 reload 再广播：监听方读到的快照已经是新的，不会"收到变更却显示旧结果"。
    notifyDocumentReplaced({ origin: 'workbench' })

    return {
      ok: true,
      report,
      // fail-closed：只有服务端明确说 false 才允许分析；缺字段按"禁止"。
      analysisBlocked: payload?.analysisBlocked === false ? false : true,
    }
  }

  return { previewGeneration, generate }
}

/* ─────────────────────── 撤销 / 重做命令 ─────────────────────── */

/**
 * 撤销 / 重做客户端：发 `POST /api/struct/undo|redo`，成功后让面板与视口同步。
 *
 * 历史是**服务端权威**的（快照式双栈，见 `src/struct-undo.ts`）：客户端不保存
 * 历史，只把服务端的 `{ label, canUndo, canRedo }` 交给界面。没有可撤销 / 可重做
 * 的一步时服务端回 409 + 结构化错误，原样交给界面（不在这里改写成"没有响应"）。
 *
 * 成功后 `source.reload()`（面板重读快照，按钮 enabled 跟着变）再广播
 * `bio:document-replaced`（视口重拉 `/api/state`）。广播只发生一次，不轮询——
 * 两次 `reload()` 之间不再补第二次快照请求。
 *
 * @param {{
 *   fetch?: typeof fetch,
 *   baseUrl?: string,
 *   source?: object,          // 撤销后需要 source.reload()
 *   endpoint?: string,        // 兼容：自定义撤销端点（测试/旧宿主）
 *   redoEndpoint?: string,
 *   notifyDocumentReplaced?: (detail: { origin: 'workbench' | 'fixture' }) => void,
 * }} [options]
 */
export function createStructUndoClient(options = {}) {
  const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl.replace(/\/$/, '') : ''
  const fetchImpl = options.fetch ?? globalThis.fetch
  const source = options.source
  const endpoints = {
    undo: typeof options.endpoint === 'string' ? options.endpoint : HISTORY_ENDPOINTS.undo,
    redo:
      typeof options.redoEndpoint === 'string' ? options.redoEndpoint : HISTORY_ENDPOINTS.redo,
  }
  const notifyDocumentReplaced =
    typeof options.notifyDocumentReplaced === 'function'
      ? options.notifyDocumentReplaced
      : dispatchDocumentReplaced

  /**
   * 执行一次撤销 / 重做。**不抛**：失败折成 `{ ok: false, error }`，
   * 键盘处理器/命令按钮才能统一交给提示条。
   *
   * @param {'undo' | 'redo'} direction
   * @returns {Promise<{ ok: true, direction: string, label: string,
   *   canUndo: boolean, canRedo: boolean, origin?: string, members?: number }
   *   | { ok: false, error: { code: string, message: string, field: string },
   *       canUndo?: boolean, canRedo?: boolean }>}
   */
  async function run(direction) {
    const verb = direction === 'undo' ? t('bridge.label.undo') : t('bridge.label.redo')
    const posted = await postJson(fetchImpl, `${baseUrl}${endpoints[direction]}`, {}, verb)
    if (!posted.ok) {
      // postJson 已经把 409 的服务端原因折进 error；保留两栈状态供按钮更新。
      return {
        ok: false,
        error: posted.error,
        ...historyFieldsOf(posted.payload),
      }
    }

    const payload = posted.payload
    if (payload === null || typeof payload !== 'object' || payload.ok !== true) {
      return {
        ok: false,
        error: {
          code: direction === 'undo' ? 'undo-rejected' : 'redo-rejected',
          message:
            typeof payload?.error === 'string' && payload.error !== ''
              ? payload.error
              : t('bridge.action-rejected', { verb }),
          field: 'document',
        },
        ...historyFieldsOf(payload),
      }
    }

    if (source !== null && typeof source === 'object' && typeof source.reload === 'function') {
      await source.reload()
    }
    // 撤销 / 重做都会**整份换掉文档**：视口必须重拉 `/api/state`，否则面板已经
    // 回到上一步、画布还停在旧模型。
    notifyDocumentReplaced({
      origin: typeof payload.origin === 'string' ? payload.origin : 'fixture',
    })

    const label =
      typeof payload.label === 'string' && payload.label.trim() !== ''
        ? payload.label.trim()
        : undefined
    return {
      ok: true,
      direction,
      ...(label === undefined ? {} : { label }),
      canUndo: payload.canUndo === true,
      canRedo: payload.canRedo === true,
      origin: payload.origin,
      members: typeof payload.members === 'number' ? payload.members : undefined,
    }
  }

  return {
    undo: () => run('undo'),
    redo: () => run('redo'),
  }
}

/** 从响应里抽 `{ canUndo, canRedo }`（缺字段时省略，不让界面把 undefined 当 false 之外的东西）。 */
function historyFieldsOf(payload) {
  if (payload === null || typeof payload !== 'object') return {}
  return {
    canUndo: payload.canUndo === true,
    canRedo: payload.canRedo === true,
  }
}

/**
 * 把**定义编辑命令**挂到数据源上（与只读快照方法同挂在 `api.structWorkbench`）。
 *
 * 只读面回答"当前文档长什么样"；这里回答"改定义"——它必须走 HTTP，因为写文档
 * 的入口是服务端的 `service.edit()`（撤销栈、`struct/document-changed`、与求解
 * 互斥都在那一侧）。客户端不缓存定义，也不把列表拼成假数据：
 *
 * ```
 * GET  /api/struct/definitions          → { materials, frameSections, surfaceSections, usage }
 * GET  /api/struct/libraries            → { libraries }
 * POST /api/struct/definitions/material → { kind, action, id }
 * POST /api/struct/definitions/:category-section  → { kind, action, id }
 *        （category = frame / surface / solid；三族截面是三个资源，ADR-0059）
 * POST /api/struct/definitions/import   → { kind, id }
 * ```
 *
 * ## 为什么失败也 resolve，不 throw
 *
 * 对话框要在**原地**显示"材料 C30 被 4 根构件引用，不能删除"这类中文原因，
 * 并且**不关闭窗口**。抛出会让调用方多写一层 try/catch，还容易把业务失败
 * 误当成程序缺陷；统一返回 `{ ok:false, error }` 与轴网生成的命令同形。
 *
 * ## 为什么用 `defineProperty` 而不是展开对象
 *
 * 数据源的 `stale` / `analysisBlocked` 是 **getter**：`{ ...source }` 会在展开
 * 那一刻把它们的值固化成常量，之后永远返回首帧的布尔——界面会一直以为结果
 * 过期 / 文档不能分析。这里逐个挂方法，不碰任何既有属性。
 */
/**
 * 统一 JSON 请求器：网络错误与 HTTP 错误都折成 `{ ok:false, error }`。
 *
 * 定义端点与荷载端点共用同一份：两边如果各写一套错误折算，迟早出现
 * "定义窗口能显示服务端中文原因、荷载窗口只显示 HTTP 500"的差异。
 */
function createJsonRequester(baseUrl, fetchImpl, options = {}) {
  /** 错误响应是否连同原始 payload 一起返回（复制 / 阵列 / 镜像对话框读 issues 用）。 */
  const includeErrorPayload = options.includeErrorPayload === true
  /** 统一请求：网络错误与 HTTP 错误都折成 `{ ok:false, error }`。 */
  async function requestJson(path, init = {}) {
    if (typeof fetchImpl !== 'function') {
      return {
        ok: false,
        error: {
          code: 'fetch-unavailable',
          message: t('bridge.no-fetch-definitions'),
          field: 'environment',
        },
      }
    }
    let response
    try {
      response = await fetchImpl(`${baseUrl}${path}`, init)
    } catch (error) {
      return {
        ok: false,
        error: {
          code: 'network-error',
          message: t('bridge.read-path-failed', {
            path,
            message: error instanceof Error ? error.message : String(error),
          }),
          field: 'network',
        },
      }
    }
    let payload = null
    try {
      payload = await response.json()
    } catch {
      payload = null
    }
    if (!response.ok) {
      const error = payload?.error
      // 内容级拒绝（400）通常是 `{ ok:false, issues }` 而没有 `error`：把原始
      // payload 一并带回，调用方（复制 / 阵列 / 镜像对话框）才能显示 store 的
      // 逐字段原因，而不是退化成"HTTP 400，没有可读原因"。
      const carried =
        includeErrorPayload && payload !== null && payload !== undefined ? { payload } : {}
      if (error !== null && typeof error === 'object' && typeof error.message === 'string') {
        return {
          ok: false,
          error: {
            code: typeof error.code === 'string' ? error.code : 'http-error',
            message: error.message,
            field: typeof error.field === 'string' ? error.field : 'body',
          },
          ...carried,
        }
      }
      return {
        ok: false,
        error: {
          code: 'http-error',
          message: t('bridge.http-no-reason', { path, status: response.status }),
          field: 'body',
        },
        ...carried,
      }
    }
    return { ok: true, payload }
  }

  function postJson(path, body) {
    return requestJson(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body ?? {}),
    })
  }

  return { requestJson, postJson }
}

/**
 * 把**荷载编辑命令**挂到数据源上（与定义命令同形）。
 *
 * 荷载是文档的一部分，写它必须走服务端 `service.edit()`（撤销栈、失效标记、
 * 与求解互斥都在那一侧），所以客户端只发请求、不直接改快照：
 *
 * ```
 * GET  /api/struct/loads             → { patterns:[…] }
 * POST /api/struct/loads             → { action, patternId, loadIndex }
 * POST /api/struct/patterns          → { action, patternId }
 * POST /api/struct/load-cases        → { action, caseName }        （v4 按名字识别）
 * POST /api/struct/load-combinations → { action, combinationName }
 * GET  /api/struct/combinations/generators → { generators:[{id,label,…}] }
 * POST /api/struct/combinations/generate   → { generatorId, dryRun? } → { added, skipped, notes }
 * POST /api/struct/case-results      → { action:'remove', caseName }（不是文档编辑）
 * ```
 *
 * 失败**不抛**：对话框要在原地显示"构件 #999 不存在"这类中文原因并保持打开，
 * 统一返回 `{ ok:false, error }`（HTTP 层 400 的载荷原样转出）。
 *
 * 与定义命令一样用 `Object.defineProperty` 逐个挂：数据源上的 `stale` /
 * `analysisBlocked` 是 getter，展开对象会把它们固化成一帧快照。
 */
export function attachLoadCommands(source, options = {}) {
  const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl.replace(/\/$/, '') : ''
  const fetchImpl = options.fetch ?? globalThis.fetch
  const { requestJson, postJson } = createJsonRequester(baseUrl, fetchImpl)

  async function loads() {
    const result = await requestJson('/api/struct/loads', {
      headers: { accept: 'application/json' },
    })
    if (!result.ok) return result
    return { ok: true, patterns: result.payload?.patterns ?? [] }
  }

  async function saveLoad(payload) {
    const result = await postJson('/api/struct/loads', payload)
    if (!result.ok) return result
    return {
      ok: true,
      action: result.payload?.action,
      patternId: result.payload?.patternId,
      loadIndex: result.payload?.loadIndex,
    }
  }

  /**
   * 按当前选择施加 / 覆盖（P6.5）：`{ action:'apply', patternId, load, targets, mode }`。
   *
   * 与 {@link saveLoad} 分开放，是因为返回载荷不同：应用模式要显示
   * `applied / replaced / skipped / notes`（覆盖了几条、跳过了哪些目标、锚点说明），
   * `saveLoad` 的单条 add/update 只有 patternId + loadIndex。这里原样转出服务端载荷，
   * 客户端不重算（服务端才是"最后一条规则"）。
   */
  async function applyLoad(payload) {
    const result = await postJson('/api/struct/loads', { action: 'apply', ...payload })
    if (!result.ok) return result
    // 服务端载荷是扁平的 applied/replaced/skipped/notes；postJson 把它放在
    // payload 里。对话框直接读 result.applied，这里必须摊平，否则状态永远显示 0。
    return { ok: true, ...(result.payload ?? {}) }
  }

  /** 通知 3D 视口重拉 /api/state：打断改变了构件集合，不广播画布会停在旧几何。 */
  function notifyGeometryChanged() {
    if (typeof options.notifyGeometryChanged === 'function') {
      options.notifyGeometryChanged()
      return
    }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new Event('bio:struct-geometry-changed'))
    }
  }

  /**
   * 跨内集中力（P6.6）：`{ action:'apply-span-point', patternId, memberIds, at, components }`。
   *
   * 一次调用 = 打断 + 节点荷载（服务端同一事务、一步撤销）。返回里带
   * `splits`（原 id / 新 id / 打断点）与 `counts`，对话框据此显示"新 #17"。
   */
  async function applySpanPointLoad(payload) {
    const result = await postJson('/api/struct/loads', { action: 'apply-span-point', ...payload })
    if (!result.ok) return result
    const data = result.payload ?? {}
    // 打断后新段是新的文档构件，但它的网格来自 /api/state；只发文档事件不会
    // 让视口重建，于是"树里两段、画布只有旧的一段"，新段点不中。这里广播
    // 几何变化，由 struct 客户端重拉几何后再重建 pickables。
    const split = Number(data.counts?.split ?? 0)
    // 延迟一帧再广播：打断响应返回时，视口可能还有一个**打断前**发出的
    // /api/state 在读（首屏/上一次编辑），立即重拉会拿到旧几何；等宿主
    // 完成这一轮快照后再刷新，避免“只重拉一次仍然没有新段”。
    if (split > 0) setTimeout(notifyGeometryChanged, 80)
    return { ok: true, ...data }
  }

  /**
   * 刚性连接（P5.2）：写入口与其它编辑端点同构（服务端 `service.edit()` 可撤销）。
   *
   * ```
   * POST /api/struct/rigid-links { action:'create'|'update'|'remove', rigidLink?, id?, patch? }
   * ```
   *
   * 返回 `{ ok, action, id, issues, warnings? }`——`issues` 里既有 error 也有
   * 文档 warning，对话框原样展示服务端原因（不在客户端重算）。
   */
  async function saveRigidLink(payload) {
    const result = await postJson('/api/struct/rigid-links', payload)
    if (!result.ok) return result
    return {
      ok: true,
      action: result.payload?.action,
      id: result.payload?.id,
      issues: result.payload?.issues,
      warnings: result.payload?.warnings,
      warningsError: result.payload?.warningsError,
    }
  }

  async function savePattern(payload) {
    const result = await postJson('/api/struct/patterns', payload)
    if (!result.ok) return result
    return {
      ok: true,
      action: result.payload?.action,
      patternId: result.payload?.patternId,
    }
  }

  async function saveCase(payload) {
    const result = await postJson('/api/struct/load-cases', payload)
    if (!result.ok) return result
    // v4：工况按名字识别，服务端回的是 caseName（不再有 caseId）。
    return { ok: true, action: result.payload?.action, caseName: result.payload?.caseName }
  }

  async function saveCombination(payload) {
    const result = await postJson('/api/struct/load-combinations', payload)
    if (!result.ok) return result
    return {
      ok: true,
      action: result.payload?.action,
      combinationName: result.payload?.combinationName,
    }
  }

  /**
   * 当前 profile 已登记的组合生成器（只读；B-10）。
   *
   * 返回数组而不是 `{ok,payload}`：工作台客户端 `readCombinationGenerators`
   * 直接消费清单；读不到时返回 `undefined`，由界面的 prompt/错误提示决定
   * 下一步，而不是把装配缺失伪装成空清单。
   */
  async function combinationGenerators() {
    const result = await requestJson('/api/struct/combinations/generators', {
      headers: { accept: 'application/json' },
    })
    if (!result.ok) return undefined
    const generators = result.payload?.generators
    return Array.isArray(generators) ? generators : undefined
  }

  /**
   * 用规范插件的生成器生成并写入荷载组合（一次可撤销编辑）。
   *
   * 服务端 `generate` 在失败（未知生成器 / 生成器 problems / 契约错误）时回
   * 4xx，这里原样返回 `{ok:false,error}`；成功只转出客户端需要的
   * `added / skipped / notes`（`dryRun` 预览只给脚本/测试用，界面生成走实际写入）。
   */
  async function generateCombinations(generatorId, options = {}) {
    if (typeof generatorId !== 'string' || generatorId === '') {
      return {
        ok: false,
        error: {
          code: 'generator-id-missing',
          message: t('bridge.generator-id-missing'),
        },
      }
    }
    const result = await postJson('/api/struct/combinations/generate', {
      generatorId,
      ...(options.dryRun === true ? { dryRun: true } : {}),
    })
    if (!result.ok) return result
    return {
      ok: true,
      ...(result.payload?.dryRun === true ? { dryRun: true } : {}),
      added: result.payload?.added ?? [],
      skipped: result.payload?.skipped ?? [],
      notes: result.payload?.notes ?? [],
    }
  }

  /**
   * 删除单条工况结果（工况树右键「删除结果」）。
   *
   * 不是文档编辑：服务端只改缓存里的 `AnalysisRun` 并按依赖图级联失效下游，
   * 所以**不**走 `saveCase` / `edit()`。返回 `{ ok, statuses }`：
   * 面板可以立刻重画徽标，不必等下一次快照读取。
   */
  async function deleteCaseResult(caseName) {
    if (typeof caseName !== 'string' || caseName === '') {
      return {
        ok: false,
        error: {
          code: 'case-name-missing',
          message: t('bridge.case-name-missing'),
          field: 'caseName',
        },
      }
    }
    const result = await postJson('/api/struct/case-results', {
      action: 'remove',
      caseName,
    })
    if (!result.ok) return result
    return {
      ok: true,
      action: result.payload?.action,
      caseNames: result.payload?.caseNames,
      statuses: result.payload?.statuses,
    }
  }

  for (const [name, fn] of Object.entries({
    loads,
    saveLoad,
    applyLoad,
    applySpanPointLoad,
    savePattern,
    saveRigidLink,
    saveCase,
    saveCombination,
    deleteCaseResult,
    combinationGenerators,
    generateCombinations,
  })) {
    Object.defineProperty(source, name, {
      value: fn,
      enumerable: true,
      configurable: true,
      writable: false,
    })
  }
  return source
}

/**
 * 把**定义编辑命令**挂到数据源上（与只读快照方法同挂在 `api.structWorkbench`）。
 *
 * 只读面回答"当前文档长什么样"；这里回答"改定义"——它必须走 HTTP，因为写文档
 * 的入口是服务端的 `service.edit()`（撤销栈、`struct/document-changed`、与求解
 * 互斥都在那一侧）。客户端不缓存定义，也不把列表拼成假数据：
 *
 * ```
 * GET  /api/struct/definitions          → { materials, frameSections, surfaceSections, usage }
 * GET  /api/struct/libraries            → { libraries }
 * POST /api/struct/definitions/material → { kind, action, id }
 * POST /api/struct/definitions/:category-section  → { kind, action, id }
 *        （category = frame / surface / solid；三族截面是三个资源，ADR-0059）
 * POST /api/struct/definitions/import   → { kind, id }
 * ```
 *
 * ## 为什么失败也 resolve，不 throw
 *
 * 对话框要在**原地**显示"材料 C30 被 4 根构件引用，不能删除"这类中文原因，
 * 并且**不关闭窗口**。抛出会让调用方多写一层 try/catch，还容易把业务失败
 * 误当成程序缺陷；统一返回 `{ ok:false, error }` 与轴网生成的命令同形。
 *
 * ## 为什么用 `defineProperty` 而不是展开对象
 *
 * 数据源的 `stale` / `analysisBlocked` 是 **getter**：`{ ...source }` 会在展开
 * 那一刻把它们的值固化成常量，之后永远返回首帧的布尔——界面会一直以为结果
 * 过期 / 文档不能分析。这里逐个挂方法，不碰任何既有属性。
 */
export function attachDefinitionCommands(source, options = {}) {
  const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl.replace(/\/$/, '') : ''
  const fetchImpl = options.fetch ?? globalThis.fetch
  const { requestJson, postJson } = createJsonRequester(baseUrl, fetchImpl)

  async function definitions() {
    const result = await requestJson('/api/struct/definitions', {
      headers: { accept: 'application/json' },
    })
    if (!result.ok) return result
    return { ok: true, definitions: result.payload }
  }

  async function libraries() {
    const result = await requestJson('/api/struct/libraries', {
      headers: { accept: 'application/json' },
    })
    if (!result.ok) return result
    return { ok: true, libraries: result.payload?.libraries ?? [] }
  }

  async function saveMaterial(payload) {
    const result = await postJson('/api/struct/definitions/material', payload)
    if (!result.ok) return result
    return {
      ok: true,
      kind: 'material',
      action: result.payload?.action,
      id: result.payload?.id,
    }
  }

  /**
   * 保存一条截面定义。
   *
   * `category`（`frame` / `surface`）决定打到哪个资源：框架截面与面截面是
   * **两个端点**（ADR-0045），请求体不再带 `kind` 表达用途，编辑时不可能
   * 把一条定义从一类改成另一类。
   */
  async function saveSection(payload, category = 'frame') {
    const path =
      category === 'surface'
        ? '/api/struct/definitions/surface-section'
        : category === 'solid'
          ? '/api/struct/definitions/solid-section'
          : category === 'cable'
            ? '/api/struct/definitions/cable-section'
            : '/api/struct/definitions/frame-section'
    const result = await postJson(path, payload)
    if (!result.ok) return result
    return {
      ok: true,
      kind: 'section',
      action: result.payload?.action,
      id: result.payload?.id,
    }
  }

  /**
   * 保存一条**体块截面**（v8 第三族：只有 `materialId`，没有 parts / 厚度）。
   *
   * 客户端 `definitions-dialog.js` 用 `typeof source.saveSolidSection === 'function'`
   * 探测能力门；不挂这个方法时「体块截面」按钮禁用。请求体与 frame / surface
   * 同形：`{ action:'create'|'update'|'delete', section: { name, materialId } }`。
   */
  async function saveSolidSection(payload) {
    const result = await postJson('/api/struct/definitions/solid-section', payload)
    if (!result.ok) return result
    return {
      ok: true,
      kind: 'section',
      action: result.payload?.action,
      id: result.payload?.id,
    }
  }

  async function saveTimeFunction(payload) {
    const result = await postJson('/api/struct/definitions/time-function', payload)
    if (!result.ok) return result
    return {
      ok: true,
      kind: 'time-function',
      action: result.payload?.action,
      id: result.payload?.id,
    }
  }

  async function saveMassSource(payload) {
    const result = await postJson('/api/struct/definitions/mass-source', payload)
    if (!result.ok) return result
    return {
      ok: true,
      kind: 'mass-source',
      action: result.payload?.action,
      id: result.payload?.id,
    }
  }

  async function saveResponseSpectrum(payload) {
    const result = await postJson('/api/struct/definitions/response-spectrum', payload)
    if (!result.ok) return result
    return {
      ok: true,
      kind: 'response-spectrum',
      action: result.payload?.action,
      id: result.payload?.id,
    }
  }

  /**
   * 保存一条 Link 属性（v10 / ADR-0100）。
   *
   * `POST /api/struct/definitions/link-property` 的成功响应带
   * `{ kind:'link-property', action, id, linkProperty, issues }`；失败与其它
   * 定义命令同形（`{ ok:false, error }`，不抛异常）。这里保留写后的定义与
   * 整份文档校验 `issues`，供 `link-property-dialog` / AI 工具当场刷新与提示。
   */
  async function saveLinkProperty(payload) {
    const result = await postJson('/api/struct/definitions/link-property', payload)
    if (!result.ok) return result
    return {
      ok: true,
      kind: result.payload?.kind ?? 'link-property',
      action: result.payload?.action,
      id: result.payload?.id,
      ...(result.payload?.linkProperty === undefined
        ? {}
        : { linkProperty: result.payload.linkProperty }),
      ...(result.payload?.issues === undefined ? {} : { issues: result.payload.issues }),
    }
  }

  async function importDefinition(payload) {
    const result = await postJson('/api/struct/definitions/import', payload)
    if (!result.ok) return result
    return { ok: true, kind: result.payload?.kind, id: result.payload?.id }
  }

  for (const [name, fn] of Object.entries({
    definitions,
    libraries,
    saveMaterial,
    saveSection,
    saveSolidSection,
    saveTimeFunction,
    saveMassSource,
    saveResponseSpectrum,
    saveLinkProperty,
    importDefinition,
  })) {
    Object.defineProperty(source, name, {
      value: fn,
      enumerable: true,
      configurable: true,
      writable: false,
    })
  }
  return source
}

/**
 * 把**通用编组命令**挂到数据源上（P7.1 / ADR-0035）。
 *
 * ```
 * POST /api/struct/groups { action:'create'|'update'|'remove'|'assign'|'unassign', … }
 *   → { ok, action, id, memberCount, document, issues, notes? }
 * ```
 *
 * 编组是**文档内容**：写它必须走服务端 `service.edit()`（撤销栈、
 * `struct/document-changed`、与求解互斥）。客户端不缓存组，也不在本地改
 * `members[].groupIds`——成功响应带服务端规范化后的整份文档，需要时直接刷新快照。
 *
 * 返回 `{ ok, action, id, memberCount, issues, notes, document }` 或
 * `{ ok:false, error }`：对话框据此在窗口内显示原因（锁定 422 / 成员已删除 /
 * 文档不自洽），不关窗。
 */
export function attachGroupCommands(source, options = {}) {
  const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl.replace(/\/$/, '') : ''
  const fetchImpl = options.fetch ?? globalThis.fetch
  const { postJson } = createJsonRequester(baseUrl, fetchImpl)

  async function saveGroup(payload) {
    const result = await postJson('/api/struct/groups', payload)
    if (!result.ok) return result
    const body = result.payload ?? {}
    return {
      ok: true,
      action: body.action,
      id: body.id,
      memberCount: body.memberCount,
      document: body.document,
      issues: Array.isArray(body.issues) ? body.issues : [],
      ...(Array.isArray(body.notes) ? { notes: body.notes } : {}),
    }
  }

  Object.defineProperty(source, 'saveGroup', {
    value: saveGroup,
    enumerable: true,
    configurable: true,
    writable: false,
  })

  return source
}

/**
 * 把**三维变换**挂到数据源上（P7.9 / 设计文档 §4.2）。
 *
 * ```
 * POST /api/struct/transform { kind:'translate'|'rotate', targets, mode?,
 *                              delta?|pivot?/axis?/angle?, dryRun? }
 *   → { ok, action:'transform', kind, counts, warnings, issues, blocked?, dryRun? }
 * ```
 *
 * 两个方法，语义不同：
 *
 *  - `transform(payload)`：**写**文档（服务端 `service.edit()`：撤销栈、
 *    `document-changed`、与求解互斥），锁定 / 求解期间被客户端的兜底闸门拦住；
 *  - `previewTransform(payload)`：只算影响预览（内部强制 `dryRun: true`），
 *    不写文档、不占撤销步、不发事件——**锁定期间也照常可用**（预览不是编辑）。
 *
 * 为什么预览也走 HTTP：哪些共享节点会被拆开、会不会与已有节点合并，只有服务端
 * 的节点簇判定知道；客户端再算一遍必然与执行结果漂移（设计文档 §3.2）。
 *
 * 与其它写命令一样失败**不抛**：对话框要在原地显示"变换后会出现零长度构件"
 * 这类中文原因并保持打开，统一返回 `{ ok:false, error, issues }`。
 */
export function attachTransformCommands(source, options = {}) {
  const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl.replace(/\/$/, '') : ''
  const fetchImpl = options.fetch ?? globalThis.fetch
  const { postJson } = createJsonRequester(baseUrl, fetchImpl)

  async function transform(payload) {
    const result = await postJson('/api/struct/transform', payload)
    if (!result.ok) return result
    const body = result.payload ?? {}
    return {
      ok: true,
      action: body.action,
      kind: body.kind,
      counts: body.counts,
      warnings: Array.isArray(body.warnings) ? body.warnings : [],
      issues: Array.isArray(body.issues) ? body.issues : [],
      ...(Array.isArray(body.blocked) ? { blocked: body.blocked } : {}),
    }
  }

  async function previewTransform(payload) {
    const body = payload !== null && typeof payload === 'object' ? payload : {}
    const result = await postJson('/api/struct/transform', { ...body, dryRun: true })
    if (!result.ok) return result
    const response = result.payload ?? {}
    return {
      ok: true,
      action: response.action,
      kind: response.kind,
      dryRun: true,
      counts: response.counts,
      warnings: Array.isArray(response.warnings) ? response.warnings : [],
      issues: Array.isArray(response.issues) ? response.issues : [],
      blocked: Array.isArray(response.blocked) ? response.blocked : [],
    }
  }

  for (const [name, fn] of Object.entries({ transform, previewTransform })) {
    Object.defineProperty(source, name, {
      value: fn,
      enumerable: true,
      configurable: true,
      writable: false,
    })
  }
  return source
}

/**
 * 把**复制 / 阵列**挂到数据源上（P7.10，设计文档 §12 / ADR-0048）。
 *
 * ```
 * POST /api/struct/clone { targets, transform?, options?, dryRun? }
 *   → { ok, action:'clone', counts, warnings, issues, blocked? }
 * POST /api/struct/array { memberIds, kind:'linear'|'circular', …, options?, dryRun? }
 *   → { ok, action:'array', kind, counts, warnings, issues, blocked? }
 * ```
 *
 * 每个端点两个方法，语义与变换相同：
 *
 *  - `clone` / `array` / `mirror`：**写**文档（服务端 `service.edit()`：撤销栈、
 *    `document-changed`、与求解互斥），锁定 / 求解期间被客户端兜底闸门拦住；
 *  - `previewClone` / `previewArray` / `previewMirror`：只算影响预览（内部强制
 *    `dryRun: true`），不写文档、不占撤销步、不发事件——锁定期间也照常可用
 *    （预览不是编辑）。
 *
 * 镜像复制（`/api/struct/mirror-copy`，P7.11）复用同一套 send：请求体是
 * `{ targets, plane:{point,normal}, options?, dryRun? }`，响应多一个
 * `counts.asymmetricMembers`（非双对称截面的 warning 数）。
 *
 * 为什么预览也走 HTTP："将新建 N 构件、M 支座、K 荷载条目"取决于副本几何与
 * 既有对象的引用关系，只有服务端知道；失败**不抛**，对话框要原地显示原因。
 */
export function attachCopyCommands(source, options = {}) {
  const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl.replace(/\/$/, '') : ''
  const fetchImpl = options.fetch ?? globalThis.fetch
  // 复制 / 阵列 / 镜像的 400 响应是 `{ ok:false, issues }`（没有 `error`）：
  // 需要原始 payload 才能把逐字段原因显示到对话框。其余命令的返回形状保持不变。
  const { postJson } = createJsonRequester(baseUrl, fetchImpl, { includeErrorPayload: true })

  async function send(endpoint, payload) {
    const result = await postJson(endpoint, payload)
    if (!result.ok) {
      // 400 的 `{ ok:false, issues }` 没有 `error`：把 issues 抬到返回值上，
      // 复制 / 阵列 / 镜像对话框才能原地显示真实原因（例如"实体内镜像"）。
      const failedBody = result.payload ?? {}
      return {
        ok: false,
        error: result.error,
        ...(Array.isArray(failedBody.issues) ? { issues: failedBody.issues } : {}),
      }
    }
    const body = result.payload ?? {}
    return {
      ok: true,
      action: body.action,
      ...(body.kind === undefined ? {} : { kind: body.kind }),
      counts: body.counts,
      warnings: Array.isArray(body.warnings) ? body.warnings : [],
      issues: Array.isArray(body.issues) ? body.issues : [],
      ...(Array.isArray(body.blocked) ? { blocked: body.blocked } : {}),
      ...(body.dryRun === true ? { dryRun: true } : {}),
    }
  }

  async function clone(payload) {
    return send('/api/struct/clone', payload)
  }

  async function previewClone(payload) {
    const body = payload !== null && typeof payload === 'object' ? payload : {}
    return send('/api/struct/clone', { ...body, dryRun: true })
  }

  async function array(payload) {
    return send('/api/struct/array', payload)
  }

  async function previewArray(payload) {
    const body = payload !== null && typeof payload === 'object' ? payload : {}
    return send('/api/struct/array', { ...body, dryRun: true })
  }

  async function mirror(payload) {
    return send('/api/struct/mirror-copy', payload)
  }

  async function previewMirror(payload) {
    const body = payload !== null && typeof payload === 'object' ? payload : {}
    return send('/api/struct/mirror-copy', { ...body, dryRun: true })
  }

  for (const [name, fn] of Object.entries({
    clone,
    previewClone,
    array,
    previewArray,
    mirror,
    previewMirror,
  })) {
    Object.defineProperty(source, name, {
      value: fn,
      enumerable: true,
      configurable: true,
      writable: false,
    })
  }
  return source
}

/**
 * 把**清空求解结果**挂到数据源上（解锁模型确认删除结果后调用）。
 *
 * ```
 * POST /api/struct/results/clear → { ok: true, cleared: N }
 * ```
 *
 * 为什么不做成 `source.deleteCaseResult()` 的循环：一次 HTTP 是一个原子动作，
 * 中途失败不会留下"删了一半"的结果；而且模态 / 屈曲 / 阶段结果没有工况名，
 * 客户端根本枚举不出来（服务端才知道哪些槽有东西）。
 *
 * 返回 `{ ok:true, cleared }` 或 `{ ok:false, error }`：解锁命令据 `ok` 决定
 * 是否解锁——失败时结果还在，锁必须还在。
 *
 * 与 `attachLoadCommands` 一样不写 JSDoc 参数类型：数据源是动态挂方法的对象，
 * 写死形状会让 TS 侧把它收窄成 `object`、测试里读任何属性都报"不存在"。
 *
 * @param source 数据源
 * @param options `{ baseUrl?, fetch? }`
 * @returns 同一个数据源（挂在 `clearResults` 上）
 */
export function attachResultCommands(source, options = {}) {
  const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl.replace(/\/$/, '') : ''
  const fetchImpl = options.fetch ?? globalThis.fetch
  const { postJson } = createJsonRequester(baseUrl, fetchImpl)

  async function clearResults() {
    const result = await postJson('/api/struct/results/clear', {})
    if (!result.ok) return result
    const cleared = result.payload?.cleared
    return {
      ok: true,
      cleared:
        typeof cleared === 'number' && Number.isFinite(cleared) && cleared >= 0
          ? Math.floor(cleared)
          : 0,
    }
  }

  Object.defineProperty(source, 'clearResults', {
    value: clearResults,
    enumerable: true,
    configurable: true,
    writable: false,
  })
  return source
}

/**
 * 模型锁写命令：`POST /api/struct/lock`。
 *
 * 客户端 `store.requestLock()` 只认这个数据源方法：成功返回
 * `{ ok:true, locked, changed }`，失败返回 `{ ok:false, error }`（服务端
 * `{error:{code,message,field}}` 原样透出）。**不抛异常**——调用方（功能区
 * 命令 / 自动锁）统一按返回值提示，网络错误也折成可读文案。
 *
 * 与 `attachResultCommands` 一样不写死数据源形状：它是动态挂方法的对象，
 * 用泛型 `T` 保留调用方已有的方法（生成 / 撤销等），只追加 `requestLock`。
 *
 * @template {object} T
 * @param {T} source 数据源
 * @param {{baseUrl?: string, fetch?: typeof fetch}} [options]
 * @returns {T & {requestLock: (locked: boolean) => Promise<{
 *   ok: boolean, locked?: boolean, changed?: boolean,
 *   error?: {code: string, message: string, field?: string}}}>}
 */
export function attachLockCommands(source, options = {}) {
  const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl.replace(/\/$/, '') : ''
  const fetchImpl = options.fetch ?? globalThis.fetch
  const { postJson } = createJsonRequester(baseUrl, fetchImpl)

  async function requestLock(locked) {
    if (typeof locked !== 'boolean') {
      return {
        ok: false,
        error: {
          code: 'lock-invalid',
          message: t('bridge.lock-invalid'),
          field: 'locked',
        },
      }
    }
    const result = await postJson(LOCK_ENDPOINT, { locked })
    if (!result.ok) return result
    const next = result.payload?.locked
    const resolved = typeof next === 'boolean' ? next : locked
    // 内存快照立即对齐服务端：随后的 document-changed 重读不能用旧快照把锁改回去。
    if (typeof source.noteLock === 'function') source.noteLock(resolved)
    return {
      ok: true,
      locked: resolved,
      changed: result.payload?.changed === true,
    }
  }

  Object.defineProperty(source, 'requestLock', {
    value: requestLock,
    enumerable: true,
    configurable: true,
    writable: false,
  })
  return source
}

/**
 * 面向本演示应用的数据源：`fetch` + `EventSource`。
 *
 * @param {{
 *   baseUrl?: string,
 *   fetch?: typeof fetch,
 *   EventSource?: typeof EventSource,
 * }} [options]
 */
export function createHttpStructWorkbenchSource(options = {}) {
  const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl.replace(/\/$/, '') : ''
  const fetchImpl = options.fetch ?? globalThis.fetch
  const EventSourceImpl = options.EventSource ?? globalThis.EventSource

  async function load() {
    if (typeof fetchImpl !== 'function') {
      throw new Error(t('bridge.no-fetch-snapshot'))
    }
    const response = await fetchImpl(`${baseUrl}/api/struct/state`, {
      headers: { accept: 'application/json' },
    })
    if (!response.ok) {
      let reason = `HTTP ${response.status}`
      try {
        const payload = await response.json()
        if (typeof payload?.error === 'string') reason = payload.error
      } catch {
        // 响应体不是 JSON：保留状态码作为原因，不吞掉失败。
      }
      throw new Error(reason)
    }
    return response.json()
  }

  function subscribe(handlers) {
    if (typeof EventSourceImpl !== 'function') {
      handlers.onError?.(
        new Error(t('bridge.no-eventsource')),
      )
      return () => {}
    }
    const source = new EventSourceImpl(`${baseUrl}/api/struct/events`)
    const onMessage = (event) => {
      let payload = {}
      if (typeof event.data === 'string' && event.data.length > 0) {
        try {
          payload = JSON.parse(event.data)
        } catch {
          // 事件载荷坏掉时仍按"变了"处理：客户端会重读快照，数据以快照为准。
          payload = {}
        }
      }
      handlers.onEvent(event.type, payload)
    }
    for (const event of KNOWN_EVENTS) {
      source.addEventListener(event, onMessage)
    }
    // EventSource 会在断线后自动重连，但**不重放**断开期间的事件。
    // 重连成功时主动重读一次快照，否则界面会停在旧状态，直到下一次有人改文档。
    // 第一次 open 不重复读：`ready()` 已经读过首屏。
    let openedOnce = false
    source.addEventListener('open', () => {
      if (!openedOnce) {
        openedOnce = true
        return
      }
      handlers.onEvent(STRUCT_EVENT_NAMES.documentChanged, { invalidated: [] })
    })
    return () => source.close()
  }

  async function fetchCombination(name) {
    const result = await postJson(
      fetchImpl,
      `${baseUrl}/api/struct/combinations/result`,
      { name, fields: [...COMBINATION_VIEW_FIELDS] },
      t('bridge.label.combination'),
    )
    if (!result.ok) throw new Error(result.error.message)
    const payload = result.payload
    if (
      payload === null ||
      typeof payload !== 'object' ||
      payload.ok !== true ||
      payload.name !== name ||
      payload.result === null ||
      typeof payload.result !== 'object'
    ) {
      throw new Error(t('bridge.combination-incomplete', { name: JSON.stringify(name) }))
    }
    return {
      ...(typeof payload.inputHash === 'string' && payload.inputHash !== ''
        ? { inputHash: payload.inputHash }
        : {}),
      result: payload.result,
    }
  }

  const source = createStructWorkbenchSource({ load, subscribe, fetchCombination })
  const withDefinitions = attachDefinitionCommands(source, { baseUrl, fetch: fetchImpl })
  // P7.1：通用编组的写命令（显式成员集合；成功后客户端重读快照）。
  const withGroups = attachGroupCommands(withDefinitions, { baseUrl, fetch: fetchImpl })
  // P7.9 三维变换：transform（写）+ previewTransform（dryRun 只读预览）。
  const withTransform = attachTransformCommands(withGroups, { baseUrl, fetch: fetchImpl })
  // P7.10 复制 / 阵列：clone / array（写）+ previewClone / previewArray（dryRun）。
  const withCopy = attachCopyCommands(withTransform, { baseUrl, fetch: fetchImpl })
  const withLoads = attachLoadCommands(withCopy, { baseUrl, fetch: fetchImpl })
  // P73：清空全部结果（解锁模型确认后调用）。与荷载/定义命令分开挂：它们都是
  // 写命令，但这条不是文档编辑（不清文档、不进撤销栈），语义上与锁更近。
  const withResults = attachResultCommands(withLoads, { baseUrl, fetch: fetchImpl })
  // P104：模型锁写命令（先写服务端，成功后才改本地；见 store.requestLock）。
  const withLock = attachLockCommands(withResults, { baseUrl, fetch: fetchImpl })
  const generation = createStructGenerationClient({
    fetch: fetchImpl,
    baseUrl,
    source: withLock,
  })
  const undoer = createStructUndoClient({ fetch: fetchImpl, baseUrl, source: withLock })
  // 用 defineProperties 而不是 `{ ...source }`：源上的 `stale` / `analysisBlocked`
  // 是 getter，展开会把它们求值成一帧快照，之后永远不再更新。
  Object.defineProperties(withLock, {
    previewGeneration: { value: generation.previewGeneration, enumerable: true },
    generate: { value: generation.generate, enumerable: true },
    undo: { value: undoer.undo, enumerable: true },
    redo: { value: undoer.redo, enumerable: true },
  })
  return withLock
}

/* ─────────────── 求解流（P93：POST /api/solve/stream，NDJSON） ─────────────── */

/** 求解流端点。与 `/api/solve` 同一请求体，只是响应换成 NDJSON。 */
export const SOLVE_STREAM_ENDPOINT = '/api/solve/stream'

/**
 * 判断异常是否来自 `AbortController.abort()`。
 *
 * P9 起界面里有「取消求解」按钮，但取消走的是 `POST /api/solve/cancel`
 * （服务端 terminate worker），**不是** abort：abort 只断开 HTTP 连接，
 * 服务端要额外解释"客户端断开 = 放弃本次求解"。两条通道都要能区分
 * "用户主动停止"与"真实失败"，所以这里保留 Abort 识别。
 */
export function isAbortError(error) {
  return (
    error !== null &&
    typeof error === 'object' &&
    (error.name === 'AbortError' || error.code === 'ABORT_ERR')
  )
}

/** 从一个已结束的 `response` 里读错误正文（读不到就返回空串，不抛）。 */
async function readErrorText(response) {
  try {
    if (typeof response.json === 'function') {
      const payload = await response.json()
      if (typeof payload?.error === 'string' && payload.error !== '') return payload.error
      if (typeof payload?.error?.message === 'string') return payload.error.message
    }
  } catch {
    // 非 JSON 错误体：下面按状态码给兜底文案。
  }
  return ''
}

/**
 * 消费 NDJSON 求解流：首行 `start` 给出 solveId，`log` 逐条回调，
 * `result` 作为返回值，`cancelled` 抛 `solve-cancelled`。
 *
 * 输入是 `fetch` 的 `Response`（不直接收 URL），这样测试可以喂一个
 * `ReadableStream` 而不用启 HTTP。分块边界是**任意**的：一行可能被拆成多个
 * chunk，也可能一个 chunk 里有多行，这里按 `\n` 缓冲到下一块。
 *
 * P9 新增两种事件（旧客户端不认也不会把结果读错）：
 *  - `start` → `onStart({solveId})`：客户端据此发起取消；缺省忽略；
 *  - `cancelled` → 抛 `Error`，`error.code = 'solve-cancelled'`：**用户意图**，
 *    不是失败；调用方据此显示"已取消"而不是"求解失败"。
 *
 * 失败语义：
 *  - 流内 `{type:'error'}` → 抛 `Error(message)`，`error.code` 保留（如
 *    `solve-in-progress` / `wasm-missing` / `solve-timeout`）；
 *  - 非法 JSON 行 / 未知事件类型 / 结果缺失 / 流提前结束 → 抛可读错误
 *    （带"哪一行/为什么"）；
 *  - `onLog` / `onStart` 抛错**不影响**解析（观测层不能把一次成功求解变成失败）。
 *
 * @param {{ body?: object|null, json?: () => Promise<unknown>, status?: number }} response
 * @param {{ onLog?: (entry: object) => void, onStart?: (info: { solveId?: string }) => void,
 *   signal?: AbortSignal }} [options]
 * @returns {Promise<object>} 结果行里的 `result`
 */
export async function readSolveStream(response, options = {}) {
  const onLog = typeof options.onLog === 'function' ? options.onLog : undefined
  const onStart = typeof options.onStart === 'function' ? options.onStart : undefined
  if (response?.body === null || response?.body === undefined) {
    throw new Error(t('bridge.stream-no-body'))
  }
  if (typeof response.body.getReader !== 'function') {
    throw new Error(t('bridge.stream-not-readable'))
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let lineNumber = 0
  let result
  let sawResult = false
  let sawStart = false
  let cancelled = false
  let streamError

  const handleLine = (rawLine) => {
    const line = rawLine.trim()
    if (line === '') return
    lineNumber += 1
    let event
    try {
      event = JSON.parse(line)
    } catch {
      throw new Error(
        t('bridge.stream-invalid-json', { line: lineNumber, text: line.slice(0, 120) }),
      )
    }
    if (event === null || typeof event !== 'object') {
      throw new Error(
        t('bridge.stream-not-object', { line: lineNumber, text: line.slice(0, 120) }),
      )
    }
    if (event.type === 'start') {
      // 只有第一行才是 start；重复出现说明服务端契约坏了，但不必因此让求解失败
      // （结果仍可读），只保留第一次的 solveId。
      if (sawStart) return
      sawStart = true
      const solveId = typeof event.solveId === 'string' && event.solveId !== '' ? event.solveId : undefined
      if (onStart !== undefined) {
        try {
          onStart({ solveId })
        } catch (error) {
          console.warn('[bio] 求解开始回调失败（不影响求解）', error)
        }
      }
      return
    }
    if (event.type === 'log') {
      const entry = normalizeSolveLogEntry(event)
      if (entry !== undefined && onLog !== undefined) {
        try {
          onLog(entry)
        } catch (error) {
          console.warn('[bio] 求解日志回调失败（不影响求解）', error)
        }
      }
      return
    }
    if (event.type === 'result') {
      if (event.result === null || typeof event.result !== 'object') {
        throw new Error(t('bridge.stream-missing-result', { line: lineNumber }))
      }
      result = event.result
      sawResult = true
      return
    }
    if (event.type === 'cancelled') {
      // 用户取消：流会随后结束；标记后在收尾处抛 `solve-cancelled`。
      cancelled = true
      return
    }
    if (event.type === 'error') {
      const message =
        typeof event.error?.message === 'string' && event.error.message !== ''
          ? event.error.message
          : t('bridge.solve-failed-no-reason')
      const error = new Error(message)
      if (typeof event.error?.code === 'string') error.code = event.error.code
      streamError = error
      return
    }
    throw new Error(
      t('bridge.stream-unknown-event', {
        line: lineNumber,
        type: JSON.stringify(event.type),
      }),
    )
  }

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      handleLine(line)
      newline = buffer.indexOf('\n')
    }
  }
  buffer += decoder.decode()
  if (buffer !== '') handleLine(buffer)
  if (streamError !== undefined) throw streamError
  if (cancelled && !sawResult) {
    const error = new Error(t('bridge.solve-cancelled'))
    error.code = 'solve-cancelled'
    throw error
  }
  if (!sawResult) {
    throw new Error(t('bridge.stream-ended'))
  }
  return result
}

/**
 * 归一化一条日志：只保留契约字段，畸形条目也能显示（缺字段用兜底值）。
 *
 * 为什么不丢弃畸形条目：日志是诊断信息，宁可显示 "unknown" 也不要让一行
 * 坏数据导致整个对话框不工作。
 */
export function normalizeSolveLogEntry(event) {
  if (event === null || typeof event !== 'object') return undefined
  const level = event.level === 'warn' || event.level === 'error' ? event.level : 'info'
  const at =
    typeof event.at === 'string' && event.at !== '' ? event.at : new Date().toISOString()
  const scope = typeof event.scope === 'string' && event.scope !== '' ? event.scope : 'run'
  const message = typeof event.message === 'string' ? event.message : String(event.message ?? '')
  return { at, level, scope, message }
}

/**
 * `POST /api/solve/stream` 的浏览器侧封装（可注入 `fetch`，便于 Node 测试）。
 *
 * @param {{
 *   fetch?: typeof fetch,
 *   url?: string,
 *   body?: object,
 *   signal?: AbortSignal,
 *   onLog?: (entry: object) => void,
 *   onStart?: (info: { solveId?: string }) => void,
 * }} options
 * @returns {Promise<object>} 与 `/api/solve` 同一份响应体
 */
export async function runSolveStream(options = {}) {
  const fetchImpl =
    typeof options.fetch === 'function'
      ? options.fetch
      : typeof globalThis === 'object' && typeof globalThis.fetch === 'function'
        ? globalThis.fetch
        : undefined
  if (fetchImpl === undefined) {
    throw new Error(t('bridge.no-fetch-solve-stream'))
  }
  let response
  try {
    response = await fetchImpl(options.url ?? SOLVE_STREAM_ENDPOINT, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/x-ndjson, application/json',
      },
      body: JSON.stringify(options.body ?? {}),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  } catch (error) {
    if (isAbortError(error)) throw error
    throw new Error(
      t('bridge.solve-stream-request-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
    )
  }
  if (response.ok !== true) {
    const text = await readErrorText(response)
    const error = new Error(
      text !== ''
        ? text
        : t('bridge.solve-stream-http-failed', {
            status: response.status ?? t('bridge.unknown'),
          }),
    )
    // 404/405 = 这个宿主还没有流式端点：调用方可以据此**明确回退**旧 run，
    // 而不是把"路由不存在"当成一次求解失败。
    if (response.status === 404 || response.status === 405) error.code = 'stream-unsupported'
    throw error
  }
  return readSolveStream(response, {
    ...(options.onLog === undefined ? {} : { onLog: options.onLog }),
    ...(options.onStart === undefined ? {} : { onStart: options.onStart }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
}

/** `POST /api/solve/cancel` 的浏览器侧封装（可注入 `fetch`，便于 Node 测试）。 */
export const SOLVE_CANCEL_ENDPOINT = '/api/solve/cancel'

/**
 * 取消一次在途求解。
 *
 * 服务端 terminate 后台 worker 并让**原求解流**写一行 `{type:'cancelled'}`；
 * 本函数只负责把"想取消"这个意图送到服务端。返回 200 只代表"服务端已终止"，
 * 不代表界面可以立刻解除阻塞——那要等流里收到 `cancelled`（`readSolveStream`
 * 会抛 `solve-cancelled`）。未知 / 已结束的 solveId 会拿到 404，调用方应提示
 * "本次求解已经结束"，而不是假装取消成功。
 *
 * @param {{ fetch?: typeof fetch, url?: string, solveId: string }} options
 * @returns {Promise<{ ok: true, solveId: string }>}
 */
export async function cancelSolveRequest(options = {}) {
  const fetchImpl =
    typeof options.fetch === 'function'
      ? options.fetch
      : typeof globalThis === 'object' && typeof globalThis.fetch === 'function'
        ? globalThis.fetch
        : undefined
  if (fetchImpl === undefined) {
    throw new Error(t('bridge.no-fetch-cancel'))
  }
  if (typeof options.solveId !== 'string' || options.solveId === '') {
    throw new Error(t('bridge.cancel-needs-id'))
  }
  let response
  try {
    response = await fetchImpl(options.url ?? SOLVE_CANCEL_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ solveId: options.solveId }),
    })
  } catch (error) {
    throw new Error(
      t('bridge.cancel-request-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
    )
  }
  let payload = null
  try {
    payload = typeof response.json === 'function' ? await response.json() : null
  } catch {
    payload = null
  }
  if (response.ok !== true) {
    const message =
      typeof payload?.error?.message === 'string' && payload.error.message !== ''
        ? payload.error.message
        : typeof payload?.error === 'string' && payload.error !== ''
          ? payload.error
          : t('bridge.cancel-http-failed', {
              status: response.status ?? t('bridge.unknown'),
            })
    const error = new Error(message)
    if (typeof payload?.error?.code === 'string') error.code = payload.error.code
    throw error
  }
  return { ok: true, solveId: options.solveId }
}
