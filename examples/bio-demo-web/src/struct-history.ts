/**
 * **文档编辑历史**的服务端记账（撤销 / 重做双栈的"一步是什么"与上限策略）。
 *
 * ## 为什么记在会话上、而不是每个 handler 各写一份
 *
 * 结构侧改文档的端点有十几条（构件 / 节点 / 支座 / 连接、生成、荷载、工况、
 * 组合、材料 / 截面、打开文档……）。如果每条 handler 自己决定"这次要不要记
 * 撤销点"，历史必然长成两套：某天新增一条编辑端点，忘了记撤销，Ctrl+Z 就
 * 少了这一步，而没人能一眼看出缺哪。这里把**判定**集中到两个函数：
 *
 *  - {@link recordEditRequest}：路由层在写成功后调用一次，负责快照、标签、
 *    合并批次的全部规则；
 *  - {@link describeOperation}：只回答"这一步叫什么"（用户看到的中文标签）。
 *
 * 路由层因此只剩"这里是一次文档编辑"这一句声明（传端点与请求体），不再各自
 * 维护撤销语义。打开文档走 `DocumentSession.recordOpen`（它有归属判定），
 * 清结果 / 删单条工况结果**不是**文档编辑，不进这里（ADR-0017 §一）。
 *
 * ## 一步的粒度
 *
 * | 用户动作 | 服务端看到 | 历史步数 |
 * |---|---|---|
 * | 点画一根构件 / 拖一个支座 | 1 个请求 | 1 |
 * | 对话框"应用" | 1 个请求（多字段） | 1 |
 * | 轴网生成 | generate + open | 1（记在 open：它才是替换文档的那一步） |
 * | 多选 3 根构件批量删除 | **1** 个 `batch-remove` 请求（P358） | 1 |
 * | 批量改释放（暂无批量端点） | N 个请求带同一个 `historyGroup` | **1**：只有第一次压快照 |
 *
 * 批量的合并是**协作式**的：客户端在一次用户动作开始时生成一个随机
 * `historyGroup`，该动作引发的每个请求都带上它（请求体字段，HTTP 层不解释，
 * 只有本模块读）。同一 group 的后续请求不再压新快照——撤销回到这批动作**之前**。
 * 客户端没带 group 时，每个请求各算一步，不会猜"这两个请求看起来像一批"。
 *
 * ## 上限与内存
 *
 * 快照式历史 = 每步一份完整文档。文档几 MB、9800 构件时不能无限留：
 * 默认 **30 步**、**200 MB**（两栈合计）。超限时**淘汰最旧**，只记
 * `dropped` 计数给诊断；界面不因此报错——撤销少一步比整块界面弹红更接近
 * "保存点被覆盖"的常见语义。单份快照本身就超过总量上限时保留它（否则一次
 * 编辑后连自己都不能撤），`dropped` 如实计数。
 *
 * 字节数按 `JSON.stringify(document)` 的 UTF-8 长度估算：文档以数字/结构为
 * 主，字符串只是名称与 id；用真实序列化长度而不是"实体数 × 常数"是为了
 * 让上限在任何文档形状下都说得通。
 */

import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import {
  arrayCommandLabel,
  cloneCommandLabel,
  emptyCloneCounts,
  mirrorCommandLabel,
  previewClone,
  previewMirrorCopy,
  previewTransform,
  transformCommandLabel,
} from '@building-in-one/bio-struct-model'

import type { DocumentOrigin, DocumentSession } from './current-document.ts'

/** 默认最多保留多少步（两栈各自计数）。 */
export const DEFAULT_HISTORY_STEPS = 30

/** 默认两栈快照合计的内存上限（字节）。 */
export const DEFAULT_HISTORY_BYTES = 200 * 1024 * 1024

/** 一次 `historyGroup` 字符串的长度上限：请求体来自网络，不接受任意长串。 */
export const MAX_HISTORY_GROUP_LENGTH = 128

/** 客户端批量标签的长度上限（超长按"没有标签"处理，不截断成半句话）。 */
export const MAX_HISTORY_LABEL_LENGTH = 80

/**
 * 一步历史的作用域。
 *
 * - `'edit'`：编辑当前文档（构件 / 荷载 / 定义 / 属性……）；
 * - `'replacement'`：整份替换（轴网生成）。与旧 `/api/struct/undo` 的
 *   `scope` 字段同一口径，旧客户端不需要改。
 */
export type HistoryScope = 'edit' | 'replacement'

/**
 * 历史快照的文档形状：**v7**（joints 一等实体）。
 *
 * ADR-0056 D2 之后工作台 `document()` 只出 v7，撤销 / 重做恢复的就是仓库
 * 内部表示本身，不再有"v6 快照 → 迁移一份等价文档"的退化路径。
 */
export type HistoryDocument = ProjectDocumentV8

/**
 * 一步历史：**操作前**的文档快照 + 用户看得懂的操作名。
 *
 * `document` 必须是深副本（`service.document()`）；调用方不得再改它。
 */
export interface HistoryEntry {
  /** 用户看到的中文名：`删除构件 #5` / `修改 B1（#5）的细分段数`。 */
  readonly label: string
  readonly document: HistoryDocument
  readonly workspaceId: string | undefined
  readonly origin: DocumentOrigin
  readonly scope: HistoryScope
  /** 快照的估算字节数（用于总内存上限）。 */
  readonly bytes: number
  /** 同一批动作的合并键；同一次用户动作的 N 个请求共用一个。 */
  readonly group: string | undefined
  /** 全局递增序号（诊断用；内存淘汰按插入顺序从最旧开始）。 */
  readonly seq: number
}

/** `/api/struct/state` 与撤销 / 重做响应里下发的历史状态。 */
export interface HistoryState {
  readonly canUndo: boolean
  readonly canRedo: boolean
  /** 下一次撤销会撤掉什么（服务端给的中文名）。 */
  readonly undoLabel?: string
  /** 下一次重做会恢复什么。 */
  readonly redoLabel?: string
  readonly undoSteps: number
  readonly redoSteps: number
  /** 两栈快照合计的估算字节数。 */
  readonly bytes: number
  readonly stepsLimit: number
  readonly bytesLimit: number
  /** 因步数 / 内存上限被淘汰的步数（只给诊断；界面不报错）。 */
  readonly dropped: number
}

/** 记录一步历史时可选的作用域 / 批次键。 */
export interface RecordStepOptions {
  readonly scope?: HistoryScope
  /** 同一次用户动作的合并键；与上一部相同则不再压新快照。 */
  readonly group?: string
  /** 合并时把标签换成这一句（批量动作的"N 个"比第一次的单步标签准确）。 */
  readonly coalesceLabel?: string
}

/** 安全取对象；数组 / null / 原始值一律当"没有字段"。 */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** 安全读字符串字段（去空白；空串按没有）。 */
function textOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

/** 安全读正整数。 */
function idOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

/**
 * 实体显示名：文档里有名字就用名字，否则只用 id。
 *
 * 名字本身已经以类别开头时（夹具的截面名就是「截面 300×600」）不再重复前缀，
 * 否则标签会变成「删除截面 截面 300×600」。
 */
function entityRef(kind: string, id: string | number | undefined, name?: string): string {
  if (id === undefined) return kind
  if (name === undefined) return `${kind} #${id}`
  const base = name.startsWith(kind) ? name : `${kind} ${name}`
  return `${base}（#${id}）`
}

/** 从**操作前**文档里找构件名（重命名 / 删除时标签更可读）。 */
function memberNameIn(previous: ProjectDocumentV8 | undefined, id: number | undefined): string | undefined {
  if (previous === undefined || id === undefined) return undefined
  try {
    const member = previous.members.find((candidate) => candidate.id === id)
    return textOf(member?.name)
  } catch {
    // 畸形文档（members 不是数组）不能让记账失败：标签退回只用 id。
    return undefined
  }
}

/** 从**操作前**文档里找定义名（材料 / 截面）。 */
function definitionNameIn(
  previous: ProjectDocumentV8 | undefined,
  collection: 'materials' | 'frameSections' | 'surfaceSections' | 'solidSections' | 'cableSections',
  id: string | number | undefined,
): string | undefined {
  if (previous === undefined || id === undefined) return undefined
  try {
    const list = previous[collection]
    const found = Array.isArray(list) ? list.find((candidate) => candidate.id === id) : undefined
    return textOf(found?.name)
  } catch {
    return undefined
  }
}

/** 构件更新补丁里最具体的那一项，用于"修改构件 #5 的细分段数"这类标签。 */
function memberPatchField(patch: unknown): string | undefined {
  const record = asRecord(patch)
  if (record === undefined) return undefined
  if (Object.hasOwn(record, 'segments')) return '细分段数'
  if (Object.hasOwn(record, 'releases')) return '端部释放'
  if (Object.hasOwn(record, 'beta')) return '方位角'
  if (Object.hasOwn(record, 'offsets')) return '端部偏移'
  if (Object.hasOwn(record, 'corners')) return '角点'
  if (Object.hasOwn(record, 'surface')) return '面行为'
  if (Object.hasOwn(record, 'name')) return '名称'
  if (Object.hasOwn(record, 'sectionId') || Object.hasOwn(record, 'materialId')) return '截面 / 材料'
  return '属性'
}

/** 构件端点（members）的一步标签。 */
function membersLabel(
  action: string | undefined,
  payload: Record<string, unknown> | undefined,
  previous: ProjectDocumentV8 | undefined,
): string {
  const id = idOf(payload?.['id'])
  const name = memberNameIn(previous, id)
  if (action === 'create') {
    const definition = asRecord(payload?.['member'])
    return definition?.['kind'] === 'surface' ? '新建面构件' : '新建构件'
  }
  if (action === 'remove') {
    const cascade = payload?.['cascade'] === true ? '（含引用）' : ''
    return `删除构件 #${id ?? '?'}${cascade}`
  }
  if (action === 'update') {
    const field = memberPatchField(payload?.['member'])
    if (id === undefined) return `修改构件${field === undefined ? '' : `的${field}`}`
    return `修改${entityRef('构件', id, name)}的${field ?? '属性'}`
  }
  if (action === 'translate') {
    const ids = payload?.['ids']
    return Array.isArray(ids) && ids.length > 0
      ? `平移 ${ids.length} 个构件`
      : '整体平移模型'
  }
  return '修改构件'
}

/** 孤立节点端点（nodes）的一步标签。 */
function nodesLabel(action: string | undefined, payload: Record<string, unknown> | undefined): string {
  const index = payload?.['index']
  const indexText =
    typeof index === 'number' && Number.isInteger(index) && index >= 0 ? `#${index}` : ''
  if (action === 'create') return '新建节点'
  if (action === 'remove') return `删除节点${indexText === '' ? '' : ` ${indexText}`}`
  if (action === 'move') {
    const from = payload?.['from']
    const text =
      Array.isArray(from) && from.length === 3
        ? `(${from.map((value) => (typeof value === 'number' ? String(Number(value.toPrecision(6))) : '?')).join(', ')})`
        : ''
    return `移动节点${text === '' ? '' : ` ${text}`}`
  }
  return '修改节点'
}

/** 连接端点（links）的一步标签。 */
function linksLabel(action: string | undefined, payload: Record<string, unknown> | undefined): string {
  const id = idOf(payload?.['id'])
  const ref = entityRef('连接', id)
  if (action === 'create') return '新建连接'
  if (action === 'update') return `修改${ref}`
  if (action === 'remove') return `删除${ref}`
  return '修改连接'
}

/**
 * 通用编组端点（groups）的一步标签。
 *
 * 组名优先从请求体读（改名时新名字才是用户刚做的事），改 / 删再退回操作前文档
 * 里的旧名字——只给 `#id` 的话，撤销栈里会出现"修改编组 #6"，用户对不上号。
 */
function groupsLabel(
  action: string | undefined,
  payload: Record<string, unknown> | undefined,
  previous: ProjectDocumentV8 | undefined,
): string {
  const body = asRecord(payload?.['group'])
  const id = idOf(payload?.['id'])
  const name = textOf(body?.['name']) ?? groupNameIn(previous, id)
  const ref =
    name === undefined ? (id === undefined ? '编组' : `编组 #${id}`) : `编组「${name}」`
  if (action === 'create') return `新建编组${name === undefined ? '' : `「${name}」`}`
  if (action === 'remove') return `删除${entityRef('编组', id, name)}`
  if (action === 'assign') return `加入${ref}`
  if (action === 'unassign') return `从${ref}移除构件`
  return `修改${entityRef('编组', id, name)}`
}

/**
 * 施工阶段端点（stages）的一步标签。
 *
 * 阶段名优先从请求体读（改名时新名字才是用户刚做的事），改 / 删退回
 * `stageName`——只给"修改施工阶段"的话，撤销栈里连着几步用户对不上是哪一段。
 */
function stagesLabel(
  action: string | undefined,
  payload: Record<string, unknown> | undefined,
): string {
  const body = asRecord(payload?.['stage'])
  const name = textOf(body?.['name']) ?? textOf(payload?.['stageName'])
  const ref = name === undefined ? '施工阶段' : `施工阶段「${name}」`
  if (action === 'add') return `新建${ref}`
  if (action === 'remove') return `删除${ref}`
  return `修改${ref}`
}

/**
 * 三维变换（P7.9）的一步标签：`移动 2 个构件（拆开 3 节点）` / `旋转 2 个构件`。
 *
 * 计数必须由 {@link previewTransform}（与执行**同一个**判定）在**操作前**文档上
 * 算出：标签里的"拆开几个共享节点"是几何推导的结果，请求体本身不带这个信息。
 * 算不出来（参数非法 / 文档读不到）时退回按 kind 的通用文案——标签只是展示，
 * 不能因为它让一次已经成功的编辑丢了一步历史。
 */
function transformLabel(
  record: Record<string, unknown> | undefined,
  previous: ProjectDocumentV8 | undefined,
): string {
  const kind = textOf(record?.['kind'])
  const action = kind === 'rotate' ? '旋转' : kind === 'translate' ? '移动' : '变换'
  if (previous === undefined) return `${action}模型`
  try {
    const preview = previewTransform(previous, record)
    return transformCommandLabel(kind === 'rotate' ? 'rotate' : 'translate', preview.counts)
  } catch {
    return `${action}模型`
  }
}

/**
 * 复制的一步标签（`复制 2 个构件`）。
 *
 * 计数从**操作前**文档用与执行同源的 `previewClone` 算；算不出来（请求体畸形 /
 * 目标已被删除）时退成"复制"——标签只是展示，不能因为算不出计数让一次成功
 * 编辑丢历史，也不能用错数字误导用户。
 */
function cloneLabel(
  record: Record<string, unknown> | undefined,
  previous: ProjectDocumentV8 | undefined,
): string {
  if (previous !== undefined) {
    try {
      return cloneCommandLabel(previewClone(previous, record).counts)
    } catch {
      // 落到下面的兜底：仍尽量给出构件条数。
    }
  }
  const targets = asRecord(record?.['targets'])
  const memberIds = targets?.['memberIds']
  const links = targets?.['linkIds']
  if (Array.isArray(memberIds) && memberIds.length > 0) return `复制 ${memberIds.length} 个构件`
  if (Array.isArray(links) && links.length > 0) return `复制 ${links.length} 条连接`
  return '复制'
}

/**
 * 镜像复制的一步标签（`镜像复制 2 个构件`）。
 *
 * 计数从**操作前**文档用与执行同源的 `previewMirrorCopy` 算；平面里的非对称
 * 截面 warning 不计入标签（标签只回答"撤掉什么"，warning 在结果里）。
 * 算不出来时退成按目标 id 数构件——标签只是展示，不能因为它让一次成功的
 * 编辑丢历史。镜像只作为复制方式：标签明确写"镜像复制"，不与"复制"混用。
 */
function mirrorLabel(
  record: Record<string, unknown> | undefined,
  previous: ProjectDocumentV8 | undefined,
): string {
  if (previous !== undefined) {
    try {
      return mirrorCommandLabel(previewMirrorCopy(previous, record).counts)
    } catch {
      // 落到下面的兜底：仍尽量给出构件条数。
    }
  }
  const targets = asRecord(record?.['targets'])
  const memberIds = targets?.['memberIds']
  const links = targets?.['linkIds']
  if (Array.isArray(memberIds) && memberIds.length > 0) {
    return `镜像复制 ${String(memberIds.length)} 个构件`
  }
  if (Array.isArray(links) && links.length > 0) {
    return `镜像复制 ${String(links.length)} 条连接`
  }
  return '镜像复制'
}

/**
 * 阵列的一步标签（`线性阵列 3 个副本` / `圆形阵列 4 个副本`）。
 *
 * 副本份数就是请求体的 `count`（**不含原件**），不需要读操作前文档；非法 count
 * 退成"阵列"（真正的拒绝由 store 负责，这里只记账）。
 */
function arrayLabel(record: Record<string, unknown> | undefined): string {
  const kind = textOf(record?.['kind']) === 'circular' ? 'circular' : 'linear'
  const raw = record?.['count']
  const copies = typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : 0
  if (copies === 0) return kind === 'circular' ? '圆形阵列' : '线性阵列'
  return arrayCommandLabel(kind, { ...emptyCloneCounts(), copies })
}

/** 从**操作前**文档里找编组名。 */
function groupNameIn(previous: ProjectDocumentV8 | undefined, id: number | undefined): string | undefined {
  if (previous === undefined || id === undefined) return undefined
  try {
    const groups = previous.groups
    const found = Array.isArray(groups) ? groups.find((candidate) => candidate.id === id) : undefined
    return textOf(found?.name)
  } catch {
    return undefined
  }
}

/** 荷载端点（loads）的一步标签。 */
function loadsLabel(action: string | undefined, payload: Record<string, unknown> | undefined): string {
  const load = asRecord(payload?.['load'])
  const kind = textOf(load?.['kind'])
  const suffix = kind === undefined ? '' : `（${kind}）`
  if (action === 'add') return `施加荷载${suffix}`
  if (action === 'update') return `修改荷载${suffix}`
  if (action === 'remove') return '删除荷载'
  // P6.5：按当前选择施加 / 覆盖——标签说明"施加到哪些目标、是否覆盖"。
  if (action === 'apply') {
    const targets = asRecord(payload?.['targets'])
    const count =
      arrayLengthOf(targets?.['memberIds']) +
      arrayLengthOf(targets?.['surfaceIds']) +
      arrayLengthOf(targets?.['joints'])
    const mode = payload?.['mode'] === 'replace' ? '覆盖并施加' : '施加'
    return `${mode} ${String(count)} 个目标上的荷载${suffix}`
  }
  // P6.6：跨内集中力 = 打断 + 节点荷载，一步撤销。
  if (action === 'apply-span-point') {
    return `跨内集中力（打断 ${String(arrayLengthOf(payload?.['memberIds']))} 根构件）${suffix}`
  }
  return '修改荷载'
}

/** 数组长度（非数组按 0；历史标签不因畸形请求体抛异常）。 */
function arrayLengthOf(value: unknown): number {
  return Array.isArray(value) ? value.length : 0
}

/** 带名字的定义类编辑：`新建工况「恒载」`。 */
function namedDefinitionLabel(
  action: string | undefined,
  kind: string,
  name: string | undefined,
): string {
  const suffix = name === undefined ? '' : `「${name}」`
  if (action === 'create') return `新建${kind}${suffix}`
  if (action === 'update') return `修改${kind}${suffix}`
  if (action === 'remove') return `删除${kind}${suffix}`
  return `修改${kind}`
}

/** 材料 / 截面定义的一步标签。 */
function definitionLabel(
  kind: '材料' | '框架截面' | '面截面' | '体块截面' | '索截面',
  action: string | undefined,
  payload: Record<string, unknown> | undefined,
  previous: ProjectDocumentV8 | undefined,
): string {
  const body = asRecord(payload?.[kind === '材料' ? 'material' : 'section'])
  // v8 的定义 id 是字符串（mat-1 / sec-1）；v6 的数字 id 仍兼容（旧调用方）。
  const rawId = payload?.['id']
  const id =
    typeof rawId === 'string' && rawId.length > 0 ? rawId : idOf(rawId)
  const collection =
    kind === '材料'
      ? 'materials'
      : kind === '框架截面'
        ? 'frameSections'
        : kind === '面截面'
          ? 'surfaceSections'
          : kind === '体块截面'
            ? 'solidSections'
            : 'cableSections'
  const rawName = textOf(body?.['name']) ?? definitionNameIn(previous, collection, id)
  // 截面名习惯写成「截面 300×600」；标签已经带类别前缀（框架截面 / 面截面），
  // 再拼一个「截面」会变成「删除框架截面 截面 300×600」。这里去掉重复的名词前缀。
  const name =
    rawName === undefined || kind === '材料' ? rawName : rawName.replace(/^截面\s*/u, '')
  if (action === 'create') return `新建${kind}${name === undefined ? '' : `「${name}」`}`
  if (action === 'update') {
    if (id === undefined) return `修改${kind}${name === undefined ? '' : `「${name}」`}`
    return `修改${entityRef(kind, id, name)}`
  }
  if (action === 'delete') {
    if (id === undefined) return `删除${kind}`
    return `删除${entityRef(kind, id, name)}`
  }
  return `修改${kind}`
}

/** 工况 / 组合定义的一步标签（名字在请求体的 `loadCase` / `combination` 里）。 */
function caseLikeLabel(
  kind: '工况' | '组合',
  action: string | undefined,
  payload: Record<string, unknown> | undefined,
): string {
  const body = asRecord(payload?.[kind === '工况' ? 'loadCase' : 'combination'])
  const name =
    textOf(body?.['name']) ??
    textOf(payload?.[kind === '工况' ? 'caseName' : 'combinationName'])
  return namedDefinitionLabel(action, kind, name)
}

/**
 * 这一步叫什么（用户可见的中文标签）。
 *
 * 面对畸形请求体不抛异常：缺字段时退回"修改构件"这类笼统说法，而不是让
 * 历史记账失败——记账失败会让一次成功的编辑**没有**撤销点，那比标签不精确
 * 更糟。
 */
export function describeOperation(
  endpoint: string,
  payload: unknown,
  previous?: ProjectDocumentV8,
): string {
  const record = asRecord(payload)
  const action = textOf(record?.['action'])
  switch (endpoint) {
    case '/api/struct/members':
      return membersLabel(action, record, previous)
    // 「指定」页的批量属性指定：一次事务 / 一步撤销，标签写清"改了几根"。
    // 两种请求形态（ids / updates）都按实际条目数记账；畸形请求退回笼统说法。
    case '/api/struct/members/batch-update': {
      const ids = Array.isArray(record?.['ids'])
        ? record['ids']
        : Array.isArray(record?.['updates'])
          ? record['updates']
          : []
      return ids.length === 0 ? '批量指定构件属性' : `批量指定 ${ids.length} 个构件属性`
    }
    // 自动成面等一次批量新建：一条请求 = 一步撤销，标签写清"建了几个"。
    case '/api/struct/members/batch-create': {
      const members = Array.isArray(record?.['members']) ? record['members'] : []
      return members.length === 0 ? '批量新建构件' : `批量新建 ${members.length} 个构件`
    }
    // P358 批量删除：一条请求 = 一条事务 = 一步撤销，标签写清"删了几根"。
    // 不再用 `historyGroup` 合并 N 个单根请求（那 N 个请求每根都会触发一次
    // 视口重建）；这里的条目数就是实际删除数。
    case '/api/struct/members/batch-remove': {
      const ids = Array.isArray(record?.['ids']) ? record['ids'] : []
      return ids.length === 0 ? '批量删除构件' : `批量删除 ${ids.length} 个构件`
    }
    // 反转节点顺序：面和框架 / 索共用端点；按编辑前文档的构件种类给历史动作名。
    case '/api/struct/members/reverse': {
      const ids = Array.isArray(record?.['ids']) ? record['ids'].map(idOf).filter((id) => id !== undefined) : []
      if (ids.length === 0) return '反转构件节点顺序'
      const members = new Map(
        (previous?.members ?? []).map((member) => [member.id, member] as const),
      )
      let surfaces = 0
      let axes = 0
      for (const id of ids) {
        const kind = members.get(id)?.kind
        if (kind === 'surface') surfaces += 1
        else if (kind === 'frame' || kind === 'cable') axes += 1
      }
      if (surfaces === ids.length) return `反转 ${ids.length} 个面的局部轴`
      if (axes === ids.length) return `反转 ${ids.length} 个框架/索的连接方向`
      return `反转 ${ids.length} 个构件的节点顺序`
    }
    // 批量删节点：一条请求 = 一条事务 = 一步撤销；标签写清"删了几个"，
    // 否则会落进 default 的 `修改或删除节点 #batch-remove`（路径段被当成 id）。
    case '/api/struct/joints/batch-remove': {
      const ids = Array.isArray(record?.['ids']) ? record['ids'] : []
      return ids.length === 0 ? '批量删除节点' : `批量删除 ${ids.length} 个节点`
    }
    // 批量指定节点属性：一次请求 = 一条事务 = 一步撤销；标签写清改了几个节点。
    case '/api/struct/joints/batch-update': {
      const updates = Array.isArray(record?.['updates']) ? record['updates'] : []
      return updates.length === 0 ? '批量指定节点属性' : `批量指定 ${updates.length} 个节点属性`
    }
    case '/api/struct/nodes':
      return nodesLabel(action, record)
    // 节点端点：POST /joints 建点、PATCH /:id 改属性、DELETE /:id 删、
    // POST /join 合并、POST /:id/split 拆分（后两者路径自带语义，见 default）。
    case '/api/struct/joints':
      return '新建节点'
    case '/api/struct/links':
      return linksLabel(action, record)
    case '/api/struct/groups':
      return groupsLabel(action, record, previous)
    case '/api/struct/stages':
      return stagesLabel(action, record)
    case '/api/struct/transform':
      return transformLabel(record, previous)
    case '/api/struct/clone':
      return cloneLabel(record, previous)
    case '/api/struct/array':
      return arrayLabel(record)
    case '/api/struct/mirror-copy':
      return mirrorLabel(record, previous)
    case '/api/struct/loads':
      return loadsLabel(action, record)
    case '/api/struct/patterns':
      return namedDefinitionLabel(action, '荷载样式', textOf(asRecord(record?.['pattern'])?.['name']))
    case '/api/struct/load-cases':
      return caseLikeLabel('工况', action, record)
    case '/api/struct/load-combinations':
      return caseLikeLabel('组合', action, record)
    case '/api/struct/definitions/material':
      return definitionLabel('材料', action, record, previous)
    case '/api/struct/definitions/frame-section':
      return definitionLabel('框架截面', action, record, previous)
    case '/api/struct/definitions/surface-section':
      return definitionLabel('面截面', action, record, previous)
    case '/api/struct/definitions/solid-section':
      return definitionLabel('体块截面', action, record, previous)
    case '/api/struct/definitions/cable-section':
      return definitionLabel('索截面', action, record, previous)
    case '/api/struct/definitions/time-function':
      return namedDefinitionLabel(
        action,
        '时程函数',
        textOf(asRecord(record?.['timeFunction'])?.['name']),
      )
    case '/api/struct/definitions/mass-source':
      return namedDefinitionLabel(
        action,
        '质量源',
        textOf(asRecord(record?.['massSource'])?.['name']),
      )
    case '/api/struct/definitions/response-spectrum':
      return namedDefinitionLabel(
        action,
        '反应谱',
        textOf(asRecord(record?.['responseSpectrum'])?.['name']),
      )
    case '/api/struct/definitions/import': {
      const kind = textOf(record?.['kind'])
      return `导入${kind === 'section' ? '截面' : '材料'}定义`
    }
    case '/api/struct/import-dxf':
      // 预览不写文档、也不会记账；这里主要是让"应用"这一步在撤销栈里可读。
      return action === 'apply' ? '导入 DXF' : '预览 DXF 导入'
    // ADR-0070 M1：轴线。批量追加 / 批量修改 / 批量删除都在 store 事务里合成
    // 一条撤销步，标签写清条数；PATCH / DELETE 单条走路径 id（default 分支）。
    case '/api/struct/axes': {
      const axes = Array.isArray(record?.['axes']) ? record['axes'] : []
      const ids = Array.isArray(record?.['ids']) ? record['ids'] : []
      const updates = Array.isArray(record?.['updates']) ? record['updates'] : []
      if (ids.length > 0) return `删除 ${ids.length} 条轴线`
      if (updates.length > 0) return `修改 ${updates.length} 条轴线`
      return axes.length === 0 ? '新建轴线' : `新建 ${axes.length} 条轴线`
    }
    default: {
      // 轴线路径：/api/struct/axes/:id 是改或删（与节点 /:id 同口径）。
      if (endpoint.startsWith('/api/struct/axes/')) {
        const id = endpoint.slice('/api/struct/axes/'.length)
        return id === '' ? '编辑轴线' : `修改或删除轴线 #${id}`
      }
      // 节点路径自带动作：join / split 是独立语义，/:id 是改或删。
      if (endpoint === '/api/struct/joints/join') return '合并节点'
      if (endpoint.startsWith('/api/struct/joints/')) {
        const rest = endpoint.slice('/api/struct/joints/'.length)
        const id = rest.endsWith('/split') ? rest.slice(0, -'/split'.length) : rest
        if (id === '') return '编辑节点'
        return rest.endsWith('/split') ? `拆分节点 #${id}` : `修改或删除节点 #${id}`
      }
      return '编辑模型'
    }
  }
}

/**
 * 读请求体里的批次键（同一次用户动作的 N 个请求共用一个）。
 *
 * 只接受 1–128 字符的字符串；畸形值按"没有批次"处理（逐请求各一步），
 * 不抛异常也不截断——猜一个合并键会把两次独立动作并成一步。
 */
export function readHistoryGroup(payload: unknown): string | undefined {
  const raw = asRecord(payload)?.['historyGroup']
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed.length > MAX_HISTORY_GROUP_LENGTH) return undefined
  return trimmed
}

/**
 * 读客户端给的批量标签（`删除 3 个构件`）。
 *
 * 只在批量动作时用：服务端看不到"这次要改几个实体"，标签由发起动作的客户端
 * 提供。空 / 超长 / 非字符串一律忽略，退回 {@link describeOperation} 的单步标签。
 */
export function readHistoryLabel(payload: unknown): string | undefined {
  const raw = asRecord(payload)?.['historyLabel']
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed.length > MAX_HISTORY_LABEL_LENGTH) return undefined
  return trimmed
}

/** 一份文档快照的估算字节数（UTF-8）。序列化失败按 0 记，不因统计挡住编辑。 */
export function documentBytes(document: HistoryDocument): number {
  try {
    const text = JSON.stringify(document)
    return typeof text === 'string' ? Buffer.byteLength(text, 'utf8') : 0
  } catch {
    return 0
  }
}

/**
 * 历史记账的**唯一底层入口**：把一份"操作前文档"压成一步。
 *
 * 路由（{@link recordEditRequest}）与 AI 工具（{@link recordHistoryEdit}）都走
 * 这里，避免"HTTP 会记、工具忘了记"或两边对空标签 / 缺失快照的处理分叉。
 *
 * @returns 是否真的记了一步（没有操作前快照时为 false）。
 */
export function recordHistoryStep(
  session: DocumentSession,
  previous: HistoryDocument | undefined,
  label: string,
  options: RecordStepOptions = {},
): boolean {
  if (previous === undefined) return false
  session.recordStep(label, previous, options)
  return true
}

/**
 * 路由层的统一记账：**写成功后**压一步历史。
 *
 * 调用顺序必须与生产一致：先 `readWorkbenchDocument(ctx)` 拿操作前快照，
 * 再调用编辑函数，`result.ok` 为真时才调本函数。失败不压点（文档没变，
 * 压了会让 Ctrl+Z 撤掉空气）。
 *
 * @returns 是否真的记了一步（失败 / 没有旧文档 / 被合并时为 false）。
 */
export function recordEditRequest(
  session: DocumentSession,
  endpoint: string,
  payload: unknown,
  previous: HistoryDocument | undefined,
  ok: boolean,
): boolean {
  if (!ok || previous === undefined) return false
  const group = readHistoryGroup(payload)
  const clientLabel = readHistoryLabel(payload)
  // 标签公式（成员名 / 复制计数）读**操作前文档**本身；v7 快照就是仓库内部
  // 形状（成员 id → 名称、构件 id 集合都在），不再需要 v6 投影。
  const label = clientLabel ?? describeOperation(endpoint, payload, previous)
  return recordHistoryStep(session, previous, label, {
    scope: 'edit',
    ...(group === undefined ? {} : { group }),
    ...(clientLabel === undefined ? {} : { coalesceLabel: clientLabel }),
    // 合并判断要能区分"没给标签"与"给了空标签"；空标签已在上面的读取里被
    // 归一成 undefined，所以这里给的就是有效标签。
  })
}

/**
 * 规范化序列化：对象键递归排序，数组保持顺序。
 *
 * 为什么不直接 `JSON.stringify`：`store.updateMember` 会把构件对象按
 * "定义字段 + id"重新拼装，键顺序与原文档不同；同样的模型会被字符串比较
 * 判成"变了"，于是"改成原值"也占一步历史。规范化排序只消除键顺序差异，
 * 不掩盖值差异（与 `hashAnalysisModel` 的规范化口径一致）。
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      const child = record[key]
      // 与 JSON.stringify 一致：值为 undefined 的键等同于缺键。
      if (child !== undefined) out[key] = canonicalize(child)
    }
    return out
  }
  return value
}

/**
 * 两份文档是否**语义等价**（用于"没有变化就不记一步"）。
 *
 * 为什么用规范化序列化而不是引用比较：`service.document()` 每次返回深副本，
 * 引用永远不同；而快照式历史记的就是文档内容，内容没变的一步只会让 Ctrl+Z
 * "撤掉空气"。序列化失败按"有变化"处理——宁可多记一步，也不能漏记真实编辑。
 */
export function sameDocument(left: ProjectDocumentV8, right: ProjectDocumentV8): boolean {
  try {
    return JSON.stringify(canonicalize(left)) === JSON.stringify(canonicalize(right))
  } catch {
    return false
  }
}

/** 供工具层读取当前文档的最小服务面。 */
export interface HistoryEditService {
  document(): ProjectDocumentV8
}

/** 一次"编辑 + 记账"的结果。 */
export interface HistoryEditResult<T> {
  /** 编辑函数自身的返回值（例如 `StructEditResult` / `LoadMutation`）。 */
  readonly value: T
  /** 是否真的往历史里压了一步。 */
  readonly recorded: boolean
}

/** {@link recordHistoryEdit} 的选项。 */
export interface RecordHistoryEditOptions<T> {
  readonly scope?: HistoryScope
  /**
   * 编辑函数返回"领域失败"时是否仍记账。
   *
   * 缺省按成功处理；工具层传 `(value) => value.ok !== false`，让被校验拒绝的
   * 请求不压历史（否则 Ctrl+Z 会撤掉一次没有发生的编辑）。
   */
  readonly succeeded?: (value: T) => boolean
}

/**
 * **AI 工具层**的一次可逆编辑：快照 → 执行 → 无变化不记步 → 记一步。
 *
 * 与 HTTP 路由共用 {@link recordHistoryStep} 与 `DocumentSession.recordStep`，
 * 所以工具改的模型与应用内 Ctrl+Z / Ctrl+Y 是同一份历史（不是两套栈）。
 *
 * 顺序刻意是"先拿快照、再执行"：编辑函数通常会直接调用工作台 `edit()`，
 * 编辑一旦发生就没有第二次"操作前"的时机。
 *
 * 约束：
 *  - `mutate` 抛错 → 原样抛出，**不记账**（工作台 `edit()` 失败时文档可能
 *    已部分改变，但那时没有成功结果可记；工具层会显式报错）；
 *  - `succeeded(value)` 为 false → **不记账**（领域校验拒绝，文档没变）；
 *  - 编辑成功但文档与快照逐字节相同 → **不记账**（无变化的成功不是一步）。
 *
 * @param label 用户可见的中文标签，或由**操作前文档**生成标签的函数
 *   （工具的标签公式和 HTTP 的 `describeOperation` 用同一套文案）。
 * @returns 编辑返回值 + 是否记了一步（工具据此回报 `canUndo`）。
 */
export function recordHistoryEdit<T>(
  session: DocumentSession,
  service: HistoryEditService,
  label: string | ((previous: ProjectDocumentV8) => string),
  mutate: () => T,
  options: RecordHistoryEditOptions<T> = {},
): HistoryEditResult<T> {
  // 读不到"操作前"文档时不执行编辑：没有快照就无法保证这次修改可撤销，
  // 而不可撤销的 AI 写入正是本任务要消灭的东西（工具层会把它变成可操作错误）。
  const previous = service.document()
  const value = mutate()
  if (options.succeeded !== undefined && !options.succeeded(value)) {
    return { value, recorded: false }
  }
  let after: ProjectDocumentV8 | undefined
  try {
    after = service.document()
  } catch {
    // 编辑已成功但读不回文档：不能因此漏记一步（那样这次修改无法撤销）。
    after = undefined
  }
  if (after !== undefined && sameDocument(previous, after)) {
    return { value, recorded: false }
  }
  const resolvedLabel = typeof label === 'function' ? label(previous) : label
  const recorded = recordHistoryStep(session, previous, resolvedLabel, {
    scope: options.scope ?? 'edit',
  })
  return { value, recorded }
}

/**
 * 给 `/api/struct/state` 快照补上历史状态。
 *
 * 为什么在路由层拼、而不是让 `buildStructSnapshot` 认识会话：快照是**只读
 * 服务面**的投影（`document()` / `result()` / `stale`），历史属于会话，不是
 * 文档。拼在响应上还能保证每次请求读到的是**当前**栈顶，不与快照去重缓存
 * 互相拖累。
 */
export function stateWithHistory<T extends object>(
  snapshot: T,
  session: DocumentSession,
): T & { readonly history: HistoryState; readonly locked: boolean } {
  // `locked` 与服务端锁一起下发：它是界面锁的**权威来源**，客户端首屏/刷新
  // 从这里静默校准（P104），验收脚本也不必再单独猜当前进程的锁态。见
  // `DocumentSession.locked` 的说明。
  return { ...snapshot, history: session.historyState(), locked: session.locked }
}
