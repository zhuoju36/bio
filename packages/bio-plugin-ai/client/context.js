/**
 * AI 输入条的上下文 chip 与会话抽屉"本轮上下文"的数据来源。
 *
 * 这一层只做**只读**读取与归一化：不请求、不订阅、不抛错。取不到的字段返回
 * `undefined`，面板据此**不显示**对应 chip——"没有数据"与"数据是 0/空"是
 * 两件事，把前者画成后者会误导用户（例如把"没连上"画成"选中 0 构件"）。
 *
 * 数据源按以下顺序找（与结构工作台客户端一致）：
 *
 *  1. 宿主 facade 的 `api.structWorkbench` / `api.structAnalysis`；
 *  2. 全局桥 `globalThis.__structWorkbenchSource`（AI 自己的约定）；
 *  3. 既有的 `globalThis.__BIO_STRUCT_WORKBENCH__`（结构工作台客户端用的兜底）。
 *
 * 只认"有 `document()` / `result()` / `state` 中至少一个"的对象——它不必是
 * 完整的工作台数据源。**当前选择不在这些源里**：它只存在于结构工作台客户端的
 * store 中，宿主还没有桥接出来；宿主可通过 `getSelection()` 或全局
 * `__structSelection` 提供，没有就不显示"选中"chip（见 `readContext` 的
 * `selection` 选项）。
 */

import { selectionLabels, summarizeSelection } from './selection-source.js'

/**
 * 工具影响面 → 界面标签（P273 起从已删除的 `proposal.js` 移到这里）。
 *
 * 影响面只用于工具清单的 title/颜色提示；写工具已自动应用，不再有
 * “确认/提案”语义。
 */
export const IMPACT_LABELS = Object.freeze({
  read: '只读',
  reversible: '可撤销写',
  irreversible: '不可恢复（模型会拒绝）',
  unknown: '影响面未知',
})

/** 判断"可能是 getter / 函数 / 值"的字段并安全读取。 */
function readField(target, key) {
  if (target === null || target === undefined) return undefined
  try {
    const raw = target[key]
    return typeof raw === 'function' ? raw.call(target) : raw
  } catch {
    // 源的 getter 抛错（例如"尚未打开文档"）不是崩溃：只是这个字段读不到
    return undefined
  }
}

/** 安全调用一个无参只读方法。 */
function callMethod(target, name) {
  if (target === null || target === undefined) return undefined
  try {
    const method = target[name]
    return typeof method === 'function' ? method.call(target) : undefined
  } catch {
    return undefined
  }
}

/** 是否是普通对象。 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 安全判断一个属性是不是函数（不调用它，getter 抛错时算"没有"）。 */
function hasMethod(target, name) {
  try {
    return typeof target[name] === 'function'
  } catch {
    return false
  }
}

/** 安全判断一个属性是否存在（getter 抛错时算"没有"）。 */
function hasProperty(target, name) {
  try {
    return target[name] !== undefined
  } catch {
    return false
  }
}

/**
 * 从宿主 facade / 全局桥里找一个可用的上下文源。
 *
 * @param api 客户端插件 facade（可能带 `structWorkbench` / `structAnalysis` 扩展）
 * @param globalObject 全局对象（测试可注入）
 * @returns 数据源；没有时 `undefined`
 */
export function resolveContextSource(api, globalObject = globalThis) {
  const candidates = []
  try {
    candidates.push(api?.structWorkbench, api?.structAnalysis)
  } catch {
    // facade 的 getter 抛错时当作没有扩展
  }
  if (globalObject !== null && globalObject !== undefined) {
    candidates.push(globalObject.__structWorkbenchSource, globalObject.__BIO_STRUCT_WORKBENCH__)
  }

  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue
    const type = typeof candidate
    if (type !== 'object' && type !== 'function') continue
    if (
      hasMethod(candidate, 'document') ||
      hasMethod(candidate, 'result') ||
      hasProperty(candidate, 'state')
    ) {
      return candidate
    }
  }
  return undefined
}

/** 工作区名：优先宿主给的 `activeWorkspace`，其次源/快照里的字段。 */
function workspaceNameOf(workspace, source, snapshot) {
  if (typeof workspace === 'string' && workspace.trim() !== '') return workspace
  if (isRecord(workspace) && typeof workspace.name === 'string' && workspace.name !== '') {
    return workspace.name
  }

  for (const holder of [source, snapshot]) {
    if (!isRecord(holder)) continue
    const direct = readField(holder, 'workspaceName')
    if (typeof direct === 'string' && direct !== '') return direct
    const nested = readField(holder, 'workspace') ?? readField(holder, 'project')
    if (isRecord(nested) && typeof nested.name === 'string' && nested.name !== '') return nested.name
  }
  return undefined
}

/**
 * 选择集 → 选中的构件数。
 *
 * 接受这些形状（都来自"当前选择"这个语义）：
 *
 *  - `{ count: 2, ids: [...], items: [...] }` —— `bio.selection.v1` 快照
 *    （`services.get('bio.selection.v1').get()` 的返回值，见 `selection-source.js`）；
 *  - `{ kind: 'member', id: 2 }` —— 结构工作台 store 的选中形状；
 *  - `[2, 3]` / `[{ kind: 'member', id: 2 }]` —— 多选；
 *  - `{ ids: [...] }` / `{ members: [...] }`。
 *
 * 快照的 `count` 是**权威计数**：契约允许 `ids` 被截断（≤500），所以不能用
 * `ids.length` 反推数量。`count` 不是有限非负数时（畸形/旧对象）才退回旧逻辑。
 * 非 `member` 的实体（材料、分组）不计入"选中 N 构件"。
 */
export function countSelection(selection) {
  if (selection === null || selection === undefined) return 0
  if (Array.isArray(selection)) {
    return selection.filter((item) => {
      if (isRecord(item)) return item.kind === undefined || item.kind === 'member'
      return typeof item === 'number' || typeof item === 'string'
    }).length
  }
  if (!isRecord(selection)) return 0
  if (
    typeof selection.count === 'number' &&
    Number.isFinite(selection.count) &&
    selection.count >= 0
  ) {
    return selection.count
  }
  if (typeof selection.kind === 'string' && selection.kind !== 'member') return 0
  if (Array.isArray(selection.members)) return selection.members.length
  if (Array.isArray(selection.ids)) return selection.ids.length
  return selection.id === undefined ? 0 : 1
}

/** 读当前选择：显式选项优先，其次源上的 `selection`（getter 或函数都接）。 */
function selectionOf(source, selection) {
  if (selection !== undefined && selection !== null) return selection
  return readField(source, 'selection')
}

/** 派生指纹：源自己的字段 → 最近一次结果 → 快照。 */
function derivationOf(source, snapshot) {
  const fromSource = readField(source, 'derivationFingerprint')
  if (typeof fromSource === 'string' && fromSource !== '') return fromSource
  const run = isRecord(snapshot) ? snapshot.run : undefined
  const fromRun = readField(run, 'derivedFingerprint') ?? readField(run, 'derivationFingerprint')
  if (typeof fromRun === 'string' && fromRun !== '') return fromRun
  const direct = isRecord(snapshot) ? snapshot.derivationFingerprint : undefined
  return typeof direct === 'string' && direct !== '' ? direct : undefined
}

/** 最近结果的 inputHash（只取前 8 位，与设计稿一致）。 */
function resultHashOf(source, snapshot) {
  const fromSource = readField(callMethod(source, 'result'), 'inputHash')
  if (typeof fromSource === 'string' && fromSource !== '') return fromSource.slice(0, 8)
  const run = isRecord(snapshot) ? snapshot.run : undefined
  const fromSnapshot = readField(run, 'inputHash')
  return typeof fromSnapshot === 'string' && fromSnapshot !== '' ? fromSnapshot.slice(0, 8) : undefined
}

/** 分析禁令：只接受真正的布尔值，别的状态按"不知道"（不显示）处理。 */
function analysisBlockedOf(source, snapshot) {
  const fromSource = readField(source, 'analysisBlocked')
  if (typeof fromSource === 'boolean') return fromSource
  const fromSnapshot = isRecord(snapshot) ? snapshot.analysisBlocked : undefined
  return typeof fromSnapshot === 'boolean' ? fromSnapshot : undefined
}

/**
 * 模型锁：与 `analysisBlocked` 同一口径——只接受真正的布尔值。
 *
 * P104：锁是服务端会话态，`source.locked`（桥接层）或 `/api/struct/state.locked`
 * 都能读到；缺字段/非布尔按"不知道"（显示 `—`），不能把未知当成未锁定。
 */
function lockedOf(source, snapshot) {
  const fromSource = readField(source, 'locked')
  if (typeof fromSource === 'boolean') return fromSource
  const fromSnapshot = isRecord(snapshot) ? snapshot.locked : undefined
  return typeof fromSnapshot === 'boolean' ? fromSnapshot : undefined
}

/**
 * 读一份上下文快照。
 *
 * @param source 数据源（可为 `undefined`）
 * @param options.workspace 宿主提供的工作区（`WorkspaceInfo` 或名字）
 * @param options.selection 宿主提供的当前选择（不给就读源上的 `selection`）
 * @param options.snapshot `/api/struct/state` 的兜底快照（源不可用时的退化路径）
 * @returns 所有字段都可能缺省；面板按"取不到就不显示"处理
 */
export function readContext(source, options = {}) {
  const snapshot = isRecord(options.snapshot) ? options.snapshot : undefined
  const selection = selectionOf(source, options.selection)
  const summarized = summarizeSelection(selection)
  const labels = selectionLabels(selection)
  return {
    workspaceName: workspaceNameOf(options.workspace, source, snapshot),
    selectedCount: countSelection(selection),
    // 摘要与标签只在快照真的给了选择时出现：无选择/旧对象时字段整个缺省，
    // 面板与提示词按"没有"处理（不拿空串占位，避免渲染出空行）。
    ...(summarized.summary === '' ? {} : { selectionSummary: summarized.summary }),
    ...(labels.length === 0 ? {} : { selectedLabels: labels }),
    unit: 'm·kN',
    derivation: derivationOf(source, snapshot),
    resultHash: resultHashOf(source, snapshot),
    analysisBlocked: analysisBlockedOf(source, snapshot),
    locked: lockedOf(source, snapshot),
  }
}

/**
 * 从宿主 facade 的 `api.profile`（`/api/profile` 的响应）提取提示词需要的两个字段。
 *
 * 为什么要归一化而不是把响应原样塞进动态上下文：
 *  - `/api/profile` 是**界面视角**的形状（`profile.name`、`capabilities` 布尔表），
 *    而 `buildDynamicContext` / `selectDomainPrompt` 只认 profile id 与能力数组；
 *  - 能力表可能来自 `/api/profile.capabilities`（对象）或调用方直接给数组，两种都接；
 *  - 读不到 / 字段畸形时返回空对象，让上游按“没有上下文”回退，不抛异常。
 *
 * @param {unknown} profileInfo 宿主 facade 上的 profile 快照
 * @returns {{profile?:string, profileCapabilities?:readonly string[]}}
 */
export function profileContextOf(profileInfo) {
  if (typeof profileInfo === 'string') {
    const id = profileInfo.trim()
    return id === '' ? {} : { profile: id }
  }
  if (!isRecord(profileInfo)) return {}

  const nested = isRecord(profileInfo.profile) ? profileInfo.profile : undefined
  const rawId = nested !== undefined ? nested.id : profileInfo.id
  const id = typeof rawId === 'string' ? rawId.trim() : ''

  const rawCapabilities = profileInfo.profileCapabilities ?? profileInfo.capabilities
  let capabilities = []
  if (Array.isArray(rawCapabilities)) {
    capabilities = rawCapabilities
      .filter((item) => typeof item === 'string' && item.trim() !== '')
      .map((item) => item.trim())
  } else if (isRecord(rawCapabilities)) {
    // 只认显式 true：`{cad3d:false}` 不能被当成“有该能力”。
    capabilities = Object.keys(rawCapabilities).filter((key) => rawCapabilities[key] === true)
  }

  return {
    ...(id === '' ? {} : { profile: id }),
    ...(capabilities.length === 0 ? {} : { profileCapabilities: capabilities }),
  }
}

/**
 * 工具表 → 面板上的工具清单。
 *
 * 优先 `tools.list()`（带 `impact` 的原始描述符），退化到 `functions()`
 * （没有影响面，标成 `unknown`）。任何异常都返回空表：工具表坏了时面板说
 * "没有工具"，而不是把异常抛到渲染路径上。
 */
export function buildToolCatalog(tools) {
  if (tools === null || tools === undefined) return []

  const collect = (read) => {
    try {
      const listed = read()
      if (!Array.isArray(listed)) return []
      return listed
        .filter((entry) => entry !== null && typeof entry === 'object')
        .map((entry) => ({
          name: typeof entry.name === 'string' ? entry.name : '',
          title: typeof entry.title === 'string' ? entry.title : '',
          description: typeof entry.description === 'string' ? entry.description : '',
          // 来源：客户端注册表 / 服务端网关。合并工具表会带上 source；
          // 只有旧版 __draftTools 时才没有——那时一律是客户端。
          source:
            entry.source === 'client' || entry.source === 'server'
              ? entry.source
              : 'client',
          impact:
            entry.impact === 'read' ||
            entry.impact === 'reversible' ||
            entry.impact === 'irreversible'
              ? entry.impact
              : 'unknown',
        }))
        .filter((entry) => entry.name !== '')
    } catch {
      return []
    }
  }

  if (typeof tools.list === 'function') {
    const listed = collect(tools.list.bind(tools))
    if (listed.length > 0) return listed
  }
  if (typeof tools.functions === 'function') return collect(tools.functions.bind(tools))
  return []
}

/**
 * 读工具表自己报告的状态（来源数量 / 降级原因）。
 *
 * 合并工具表（`tools.js`）提供 `status()`；旧 bridge 没有这个方法，
 * 返回 `null` 表示"没有额外信息可显示"，而不是伪造一个 0。
 */
export function readToolStatus(tools) {
  if (tools === null || tools === undefined) return null
  try {
    if (typeof tools.status !== 'function') return null
    const status = tools.status()
    if (status === null || typeof status !== 'object' || Array.isArray(status)) return null
    return {
      client: Number.isInteger(status.client) ? status.client : 0,
      server: Number.isInteger(status.server) ? status.server : 0,
      loading: status.loading === true,
      issues: Array.isArray(status.issues)
        ? status.issues
            .filter((issue) => issue !== null && typeof issue === 'object')
            .map((issue) => ({
              code: typeof issue.code === 'string' ? issue.code : 'tool-issue',
              message: typeof issue.message === 'string' ? issue.message : String(issue.message),
            }))
        : [],
    }
  } catch {
    return null
  }
}
