/**
 * 施工阶段的**结构化编辑器模型**（纯函数，无 DOM、无 three）。
 *
 * ## 为什么需要这一层
 *
 * ADR-0036 D7 明确把"结构化阶段编辑器"留给 P7.3：在此之前，阶段是工况对话框
 * 里的一个 JSON 文本域。用户要按施工顺序建三个阶段，就得手写 JSON、自己数
 * 编组 id、自己保证"同一阶段不能既装又拆"。这个文件把**编辑器的语义**从 DOM
 * 里拆出来：
 *
 *  - 行（row）⇄ 文档阶段（`spec.stages`）⇄ JSON 文本**三向转换**；
 *  - 校验（阶段名、手写 id、编组展开、同阶段冲突、跨阶段重复 / 拆除未激活、
 *    第 1 阶段不能为空、荷载系数）；
 *  - 阶段活动集预览（前 k 阶段并集 − 已拆除）。
 *
 * 这样"加一个阶段后跨阶段重复激活被报出来"这类决策点能用 `node --test`
 * 钉住，而不是只能靠真机验收。
 *
 * ## 校验为什么是客户端第二份实现
 *
 * 浏览器拿不到 `bio-struct-analysis` 的校验器（它是服务端 TS 包）。这里按
 * **同口径**在客户端再实现一条：错误码与文案都对齐文档校验器（`stage-*`），
 * 保存前让用户看到"第 2 阶段的 activateGroups 引用了不存在的编组 99"。
 * 服务端仍然会再校验一遍——界面漏判时拦得住；两份规则漂移时以服务端为准
 * （`docs/p7.3-staged-editor-and-group-ui.md` 记录了这条取舍）。
 *
 * ## 畸形输入不抛异常
 *
 * 打开一份手改坏的文档时，结构化编辑器必须能显示"哪一项坏了"，而不是让
 * 整个工况对话框崩掉。所有读取函数对缺字段 / `null` / 非数组 / 坏 id 都按
 * 空集合处理；**未知阶段字段**（更新版本写的）原样保留在 `extras` 里，切换
 * 到 JSON 模式或保存时不会被悄悄丢掉。
 */

import { t } from './i18n.js'
import { expandStageGroupRefs } from './stages.js'

/** 编辑器里的阶段行（草稿态；id 用数字，荷载系数用字符串以便逐字输入）。 */
export function newStageRow(index = 0) {
  return {
    name: t('workbench.stage.default-name', { index: index + 1 }),
    /** 本阶段**手写**新增激活的构件 id。 */
    activates: [],
    /** 本阶段**手写**拆除的构件 id。 */
    deactivates: [],
    /** 本阶段新增激活的**显式编组** id（ADR-0036）。 */
    activateGroups: [],
    /** 本阶段拆除的**显式编组** id。 */
    deactivateGroups: [],
    /** 本阶段增量荷载：`{ pattern, factor }`（factor 是输入框文本）。 */
    loads: [],
    /** 文里本编辑器不认识的键（未来字段）——原样保留，不静默丢弃。 */
    extras: {},
  }
}

const STAGE_KNOWN_KEYS = [
  'name',
  'activates',
  'deactivates',
  'activateGroups',
  'deactivateGroups',
  'loads',
]

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 正整数 id 的数组；坏值丢弃（结构化编辑器不显示"第几项是 NaN"这种中间态）。 */
function positiveIds(value) {
  const ids = []
  for (const raw of asArray(value)) {
    const id = typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : undefined
    if (id !== undefined && !ids.includes(id)) ids.push(id)
  }
  return ids
}

/** 去重、升序（与文档写入路径的归一化口径一致）。 */
function normalizedIds(value) {
  return [...new Set(positiveIds(value))].sort((left, right) => left - right)
}

/**
 * 文档阶段数组 → 编辑器行。畸形条目按空行处理，**不抛**。
 *
 * @param {unknown} stages 文档的 `spec.stages`
 * @returns {object[]}
 */
export function stageRowsFromSpec(stages) {
  return asArray(stages).map((stage) => {
    const source = isRecord(stage) ? stage : {}
    const extras = {}
    for (const [key, value] of Object.entries(source)) {
      if (STAGE_KNOWN_KEYS.includes(key)) continue
      extras[key] = value
    }
    const loads = asArray(source.loads)
      .filter((load) => isRecord(load))
      .map((load) => ({
        pattern: typeof load.pattern === 'string' ? load.pattern : '',
        factor: load.factor === undefined ? '1' : String(load.factor),
      }))
    return {
      name: typeof source.name === 'string' ? source.name : '',
      activates: positiveIds(source.activates),
      deactivates: positiveIds(source.deactivates),
      activateGroups: positiveIds(source.activateGroups),
      deactivateGroups: positiveIds(source.deactivateGroups),
      loads,
      extras,
    }
  })
}

/** 荷载行 → 文档 `CaseLoadRef`；系数不是有限数时按 1（校验会先拦下）。 */
function loadRefOf(row) {
  const factor = Number(row?.factor)
  return {
    pattern: typeof row?.pattern === 'string' ? row.pattern : '',
    factor: Number.isFinite(factor) ? factor : 1,
  }
}

/**
 * 编辑器行 → 文档阶段数组。
 *
 * 规范化为文档契约的形状：id 去重升序、空数组**省略字段**（不写 `activates: []`）、
 * 荷载空表省略。`extras` 先展开、已知字段覆盖——未来版本写的字段保留，
 * 但不会覆盖用户在编辑器里改过的同名字段。
 *
 * @param {unknown} rows
 * @returns {object[]}
 */
export function stageSpecFromRows(rows) {
  return asArray(rows).map((raw) => {
    const row = isRecord(raw) ? raw : {}
    const extras = isRecord(row.extras) ? row.extras : {}
    const activates = normalizedIds(row.activates)
    const deactivates = normalizedIds(row.deactivates)
    const activateGroups = normalizedIds(row.activateGroups)
    const deactivateGroups = normalizedIds(row.deactivateGroups)
    const loads = asArray(row.loads).map(loadRefOf)
    return {
      ...extras,
      name: typeof row.name === 'string' ? row.name.trim() : '',
      ...(activates.length === 0 ? {} : { activates }),
      ...(deactivates.length === 0 ? {} : { deactivates }),
      ...(activateGroups.length === 0 ? {} : { activateGroups }),
      ...(deactivateGroups.length === 0 ? {} : { deactivateGroups }),
      ...(loads.length === 0 ? {} : { loads }),
    }
  })
}

/** 编辑器行 → JSON 文本（JSON 模式的初值 / 切回结构化时的比对基准）。 */
export function stageRowsJson(rows) {
  return JSON.stringify(stageSpecFromRows(rows), null, 2)
}

/* ─────────────────────────── 增删 / 排序 ─────────────────────────── */

/**
 * 在 `index` 处插入一个新阶段（插在 `index` 之后；`index < 0` = 末尾）。
 *
 * 返回**新数组**：界面据此重画并保证"加阶段"不进撤销栈（对话框内的草稿，
 * 点「确定」才是一条文档编辑）。
 */
export function insertStageRow(rows, index) {
  const list = asArray(rows).slice()
  const at = Number.isInteger(index) && index >= 0 && index < list.length ? index + 1 : list.length
  const row = newStageRow(at)
  list.splice(at, 0, row)
  // 默认名避开已有名字：插在中间时「阶段 2」可能已被占用，重名会直接触发
  // `stage-name-duplicate`——加一个阶段就报错不是用户想要的。
  const used = new Set(
    list.filter((entry) => entry !== row).map((entry) => (typeof entry?.name === 'string' ? entry.name.trim() : '')),
  )
  for (let offset = 0; offset <= used.size + 1; offset += 1) {
    const candidate = t('workbench.stage.default-name', { index: at + 1 + offset })
    if (used.has(candidate)) continue
    return list.map((entry) => (entry === row ? { ...row, name: candidate } : entry))
  }
  return list
}

/** 删除第 `index` 个阶段（越界 = 原样返回新数组，不抛）。 */
export function removeStageRow(rows, index) {
  const list = asArray(rows).slice()
  if (!Number.isInteger(index) || index < 0 || index >= list.length) return list
  list.splice(index, 1)
  return list
}

/**
 * 把第 `index` 个阶段上移（`delta = -1`）或下移（`delta = +1`）。
 *
 * 数组顺序 = 施工顺序，所以"上移"就是与前一阶段交换。越界 / 非整数
 * 返回原顺序的新数组（界面上对应的按钮本来就该禁用）。
 */
export function moveStageRow(rows, index, delta) {
  const list = asArray(rows).slice()
  if (!Number.isInteger(index) || !Number.isInteger(delta)) return list
  const target = index + delta
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return list
  const moved = list[index]
  list[index] = list[target]
  list[target] = moved
  return list
}

/**
 * JSON 文本 → 编辑器行（JSON 模式切回结构化时用）。
 *
 * 失败时返回 `{ error }`，**不返回半份行**：半份行会让用户在结构化里看到
 * 一棵凭空少了几个阶段/几项字段的树，还会覆盖正在编辑的 JSON 文本。
 *
 * @param {unknown} text
 * @returns {{ rows: object[] } | { error: string }}
 */
export function stageRowsFromJson(text) {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (raw === '') return { error: t('workbench.stage.json-empty') }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return {
      error: t('workbench.stage.json-invalid', {
        message: error instanceof Error ? error.message : String(error),
      }),
    }
  }
  if (!Array.isArray(parsed)) return { error: t('workbench.stage.json-array') }
  if (parsed.length === 0) return { error: t('workbench.stage.json-empty-array') }
  for (const [index, stage] of parsed.entries()) {
    if (!isRecord(stage)) {
      return { error: t('workbench.stage.json-object', { index: index + 1 }) }
    }
  }
  return { rows: stageRowsFromSpec(parsed) }
}

/**
 * 阶段行的**客户端校验**：返回全部问题（不是第一条），每条带定位信息。
 *
 * 每条问题形如：
 *
 * ```js
 * { stageIndex, field, code, message }
 * ```
 *
 * `field` 是 `spec.stages.<i>.<字段>`（阶段名为 `spec.stages.<i>.name`），
 * 对话框据此把红框打在具体阶段的具体控件上；`message` 已经翻译好，可直接显示。
 * 校验规则与 `bio-struct-analysis` 的 `checkStagedConstructionCase` 同口径
 * （见文件头"客户端第二份实现"）。
 *
 * @param {object|null|undefined} document 当前项目文档（编组展开 / 构件存在性）
 * @param {unknown} rows 编辑器行
 * @returns {{ issues: object[], preview: object[] }}
 *   `preview[k]` 是第 k 阶段末的活动集（前 k 阶段并集 − 已拆除）与编组展开明细。
 */
export function validateStageRows(document, rows) {
  const list = asArray(rows)
  const issues = []
  const add = (stageIndex, field, code, message) => {
    issues.push({ stageIndex, field: `spec.stages.${stageIndex}.${field}`, code, message })
  }

  const members = new Map()
  for (const member of asArray(document?.members)) {
    if (!isRecord(member)) continue
    const id = typeof member.id === 'number' && Number.isInteger(member.id) ? member.id : undefined
    if (id !== undefined) members.set(id, member)
  }
  const kindLabelOf = (kind) => {
    if (kind === 'frame') return t('workbench.frame')
    if (kind === 'surface') return t('workbench.surface')
    if (kind === 'solid') return t('workbench.solid')
    return typeof kind === 'string' && kind !== ''
      ? kind
      : t('workbench.stage.unknown-kind')
  }

  const names = new Map()
  /** 构件 id → 在第几个阶段被激活（0 基）。 */
  const activatedAt = new Map()
  const deactivated = new Set()
  const preview = []

  for (const [index, raw] of list.entries()) {
    const row = isRecord(raw) ? raw : {}
    const label = t('workbench.stage.label', { index: index + 1 })

    // ── 名称：非空 + 本工况内唯一（阶段名是阶段结果的键） ─────────────
    const name = typeof row.name === 'string' ? row.name.trim() : ''
    if (name === '') {
      add(index, 'name', 'stage-name-invalid', t('workbench.stage.name-required', { label }))
    } else if (names.has(name)) {
      add(
        index,
        'name',
        'stage-name-duplicate',
        t('workbench.stage.name-duplicate', {
          label,
          name,
          first: names.get(name) + 1,
        }),
      )
    } else {
      names.set(name, index)
    }

    // ── 手写构件 id：正整数 + 必须存在 ───────────────────────────────
    const readMemberIds = (field) => {
      const ids = []
      for (const value of asArray(row[field])) {
        if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
          add(
            index,
            field,
            'stage-member-id-invalid',
            t('workbench.stage.member-id-invalid', { label, field, value: JSON.stringify(value) }),
          )
          continue
        }
        if (!members.has(value)) {
          add(
            index,
            field,
            'stage-member-missing',
            t('workbench.stage.member-missing', { label, field, member: value }),
          )
          continue
        }
        ids.push(value)
      }
      return [...new Set(ids)].sort((left, right) => left - right)
    }
    const explicitActivates = readMemberIds('activates')
    const explicitDeactivates = readMemberIds('deactivates')

    // ── 显式编组：展开规则只写在 `stages.js` 一处 ────────────────────
    const expandGroups = (field) => {
      const expanded = expandStageGroupRefs(document, row[field], field)
      let broken = false
      for (const problem of expanded.problems) {
        broken = true
        add(index, field, problem.code, stageGroupProblemMessage(problem, index + 1, field))
      }
      return { ...expanded, broken }
    }
    const activateGroups = expandGroups('activateGroups')
    const deactivateGroups = expandGroups('deactivateGroups')

    // ── 并集：手写 id 在前、编组展开在后（与文档校验逐条同序） ───────
    const activateSet = new Set([...explicitActivates, ...activateGroups.memberIds])
    const deactivateSet = new Set([...explicitDeactivates, ...deactivateGroups.memberIds])

    const both = [...activateSet].filter((id) => deactivateSet.has(id))
    if (both.length > 0) {
      add(
        index,
        'activates',
        'stage-member-both',
        t('workbench.stage.member-both', { label, members: both.join('、') }),
      )
    }

    for (const id of activateSet) {
      if (deactivated.has(id)) {
        add(
          index,
          'activates',
          'stage-activate-deactivated-member',
          t('workbench.stage.activate-deactivated', { label, member: id }),
        )
      }
      const previous = activatedAt.get(id)
      if (previous !== undefined) {
        add(
          index,
          'activates',
          'stage-member-duplicate',
          t('workbench.stage.member-duplicate', {
            label,
            member: id,
            previous: previous + 1,
          }),
        )
      } else {
        activatedAt.set(id, index)
      }
    }
    for (const id of deactivateSet) {
      if (!activatedAt.has(id)) {
        add(
          index,
          'deactivates',
          'stage-deactivate-inactive-member',
          t('workbench.stage.deactivate-inactive', { label, member: id }),
        )
      }
      deactivated.add(id)
    }

    if (index === 0 && activateSet.size === 0) {
      add(index, 'activates', 'stage-first-empty', t('workbench.stage.first-empty', { label }))
    }

    // ── 荷载增量：样式名非空 + 系数是有限数 ─────────────────────────
    for (const [loadIndex, load] of asArray(row.loads).entries()) {
      const pattern = typeof load?.pattern === 'string' ? load.pattern.trim() : ''
      if (pattern === '') {
        add(
          index,
          `loads.${loadIndex}.pattern`,
          'stage-load-pattern-missing',
          t('workbench.stage.load-pattern', { label, index: loadIndex + 1 }),
        )
      }
      const factor = Number(load?.factor)
      if (!Number.isFinite(factor)) {
        add(
          index,
          `loads.${loadIndex}.factor`,
          'stage-load-factor-invalid',
          t('workbench.stage.load-factor', { label, index: loadIndex + 1 }),
        )
      }
    }

    // ── 预览：本阶段末的活动集（并集 − 已拆除） ─────────────────────
    const active = new Set()
    const known = (ids) => ids.filter((id) => members.has(id))
    for (let position = 0; position <= index; position += 1) {
      const entry = list[position]
      if (!isRecord(entry)) continue
      const entryActivate = new Set([
        ...known(normalizedIds(entry.activates)),
        ...expandStageGroupRefs(document, entry.activateGroups, 'activateGroups').memberIds,
      ])
      const entryDeactivate = new Set([
        ...known(normalizedIds(entry.deactivates)),
        ...expandStageGroupRefs(document, entry.deactivateGroups, 'deactivateGroups').memberIds,
      ])
      for (const id of entryActivate) active.add(id)
      for (const id of entryDeactivate) active.delete(id)
    }
    preview.push({
      index,
      name,
      activates: [...activateSet].sort((left, right) => left - right),
      deactivates: [...deactivateSet].sort((left, right) => left - right),
      activeCount: active.size,
      activeMemberIds: [...active].sort((left, right) => left - right),
      activateGroups: activateGroups.groupIds.map((groupId) => ({
        groupId,
        memberCount: groupMemberCount(document, groupId),
      })),
      deactivateGroups: deactivateGroups.groupIds.map((groupId) => ({
        groupId,
        memberCount: groupMemberCount(document, groupId),
      })),
    })
  }

  return { issues, preview }
}

/** 一个显式编组当前的成员数（从构件侧数，与单一真相源一致）。 */
function groupMemberCount(document, groupId) {
  let count = 0
  for (const member of asArray(document?.members)) {
    if (!isRecord(member)) continue
    if (asArray(member.groupIds).some((id) => id === groupId)) count += 1
  }
  return count
}

/**
 * 编组展开问题 → 可读文案。
 *
 * code 与 `stages.js` / 文档校验器同一套；这里只负责措辞（与工况对话框里
 * JSON 模式的 `stageGroupIssueMessage` 是同一批词条，避免同一个错误在两种
 * 编辑模式里说法不同）。
 */
function stageGroupProblemMessage(problem, stageNumber, field) {
  // 词条模板自带「第 {index} 个阶段」，这里传**数字**；传 label（"第 1 个阶段"）
  // 会渲染成"第 第 1 个阶段 个阶段"。
  const label = stageNumber
  const group = problem.groupId
  switch (problem?.code) {
    case 'stage-groups-malformed':
      return t('workbench.case.stage.groups-malformed', { index: label, field })
    case 'stage-group-id-invalid':
      return t('workbench.case.stage.group-id-invalid', {
        index: label,
        field,
        value: JSON.stringify(problem.value ?? null),
      })
    case 'stage-group-missing':
      return t('workbench.case.stage.group-missing', { index: label, field, group })
    case 'stage-group-not-explicit':
      return t('workbench.case.stage.group-not-explicit', {
        index: label,
        field,
        group,
        name: problem.groupName,
        membership: problem.membership === undefined ? 'resolved' : String(problem.membership),
      })
    case 'stage-group-empty':
      return t('workbench.case.stage.group-empty', {
        index: label,
        field,
        group,
        name: problem.groupName,
      })
    case 'stage-group-non-2node':
      return t('workbench.case.stage.group-non-2node', {
        index: label,
        field,
        group,
        name: problem.groupName,
        members: asArray(problem.members)
          .map((member) => `#${member.memberId}（${member.kind}）`)
          .join('、'),
      })
    default:
      return t('workbench.stage.group-problem', { label, field, code: String(problem?.code ?? '?') })
  }
}
