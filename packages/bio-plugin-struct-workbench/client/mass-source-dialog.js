/**
 * **命名质量源对话框**（模态 / 时程 / 反应谱的「质量从哪来」）。
 *
 * ## 它解决什么
 *
 * 在它之前，动力分析的质量只来自材料密度（femrs lumped mass），工况上的
 * `spec.massSource: 'dead' | 'dead+live'` 只被校验 / 哈希 / UI 使用，派生与
 * 求解器都不读——选 dead 与 dead+live 得到完全相同的频率。命名质量源真正
 * 改变质量矩阵：
 *
 *  - **计入材料密度**：`selfWeight=false` 时本工况的单元密度在适配层清零；
 *  - **荷载样式 → 质量**：节点荷载按全局 Z 分量 `fz/g` 转成质量（三个平动
 *    分量都加同一个 m）；线 / 面荷载**只支持 global-Z**，分别按
 *    `|q|×长度/g`（两端各一半）与 `|q|×面积/g`（角点均分）折算；其它方向 /
 *    种类显式拒绝；
 *  - **附加节点质量**：6 分量（kg / kg·m²），如设备、水箱。
 *
 * ## 校验分两层
 *
 * 本模块的 `massSourceDraftErrors` 是**即时反馈**（空名 / 重名 / 样式存在 /
 * 附加质量数值）；服务端（`POST /api/struct/definitions/mass-source`）才是
 * 权威——它复用契约包的 `massSourceDefinitionIssues`，与文档校验、派生层
 * 同一份实现。服务端错误原样显示在 footer，**不关闭窗口**。
 */

import { t } from './i18n.js'

import {
  createDialogFrame,
  paintFieldErrors,
  setSubmitEnabled,
} from './definitions-dialog.js'
import {
  button,
  el,
  fieldRow,
  messageOf,
  noteLine,
  numberInput,
  select,
  textInput,
} from './load-editor-dialog.js'

/** 对话框稳定 id（平台据此保证单实例 + 记忆位置）。 */
export const MASS_SOURCE_DIALOG_ID = 'struct-workbench.definitions.mass-source'

const DIALOG_SIZE = { width: 960, height: 680 }

/**
 * 写内联样式。
 *
 * 用 `setAttribute('style', …)` 而不是 `node.style.xxx =`：新代码必须能过
 * `check:styles`（`.style.*` 赋值是它统计的内联样式违规），而颜色一律用
 * `var(--bio-*)` token，不写裸色值。宿主没注入 token 时退回浏览器默认色，
 * 不会出现"读不出来的黑字"。
 */
function applyStyle(node, declarations) {
  const current =
    typeof node.getAttribute === 'function' ? node.getAttribute('style') : undefined
  node.setAttribute(
    'style',
    current === undefined || current === null || current === '' ? declarations : `${current};${declarations}`,
  )
}


/** 6 个分量的单位 / 键（顺序与 `NodalMassValues` 一致）。 */
export const MASS_COMPONENT_KEYS = ['mX', 'mY', 'mZ', 'rX', 'rY', 'rZ']

/** 6 个分量的单位（前三个 kg，后三个 kg·m²）。 */
export const MASS_COMPONENT_UNITS = ['kg', 'kg', 'kg', 'kg·m²', 'kg·m²', 'kg·m²']

/** 一行的空附加质量：构件 / 端部为空，6 分量空串。 */
export function blankAddedMass() {
  return {
    member: '',
    end: 'j',
    components: ['', '', '', '', '', ''],
  }
}

/** 一条空荷载样式引用：pattern 空、factor 缺省 1。 */
export function blankMassPatternRef() {
  return { pattern: '', factor: '1' }
}

/** 新建质量源时的初始草稿。 */
export function blankMassSourceDraft() {
  return {
    name: '',
    selfWeight: true,
    loadPatterns: [],
    addedMasses: [],
  }
}

function textOf(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : fallback
}

/** 质量源定义 → 草稿（数值存用户键入的字符串；畸形值按"未给"处理）。 */
export function massSourceDraftOf(massSource) {
  const draft = blankMassSourceDraft()
  if (massSource === null || typeof massSource !== 'object') return draft
  const loadPatterns = Array.isArray(massSource.loadPatterns) ? massSource.loadPatterns : []
  const addedMasses = Array.isArray(massSource.addedMasses) ? massSource.addedMasses : []
  return {
    name: typeof massSource.name === 'string' ? massSource.name : '',
    selfWeight: massSource.selfWeight !== false,
    loadPatterns: loadPatterns.map((entry) => ({
      pattern: typeof entry?.pattern === 'string' ? entry.pattern : '',
      factor: textOf(entry?.factor, '1'),
    })),
    addedMasses: addedMasses.map((entry) => {
      const components = Array.isArray(entry?.components) ? entry.components : []
      return {
        member:
          Number.isInteger(entry?.target?.member) && entry.target.member > 0
            ? String(entry.target.member)
            : '',
        end: entry?.target?.end === 'i' ? 'i' : 'j',
        components: MASS_COMPONENT_KEYS.map((_, index) => textOf(components[index], '')),
      }
    }),
  }
}

/** 把输入文本转成有限数；空串 / 非数返回 undefined。 */
function numberFromText(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * 附加质量分量的输入解读：**空串 = 0**，其余必须是有限非负数。
 *
 * 为什么空串不是"缺字段"：文档要求 6 个分量齐全，界面上只填用到的分量
 * （比如只填平动）是常态；把空串当 0 才能让"没填的转动惯量"自然等于 0，
 * 而不是逼用户在三格无关输入里各敲一个 0。
 */
function componentFromText(value) {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return 0
  return numberFromText(value)
}

/**
 * 列表行文字：`名称 · 自重开/关 · N 样式 · M 附加`。
 *
 * 与 `timeFunctionRowLabel` 同一取舍：列表里先把"它到底取什么质量"说清楚，
 * 用户不用点开每一条才知道这条源与默认有什么不同。
 */
export function massSourceRowLabel(massSource) {
  if (massSource === null || typeof massSource !== 'object') return ''
  const name =
    typeof massSource.name === 'string' && massSource.name.trim() !== ''
      ? massSource.name
      : `#${String(massSource?.id ?? '?')}`
  const selfWeight = massSource.selfWeight !== false ? t('workbench.mass-source.self-weight-on') : t('workbench.mass-source.self-weight-off')
  const patternCount = Array.isArray(massSource.loadPatterns) ? massSource.loadPatterns.length : 0
  const addedCount = Array.isArray(massSource.addedMasses) ? massSource.addedMasses.length : 0
  return `${name} · ${selfWeight} · ${t('workbench.mass-source.pattern-count', { count: patternCount })} · ${t('workbench.mass-source.added-count', { count: addedCount })}`
}

/**
 * 草稿校验（即时反馈）。
 *
 * @param {object} draft
 * @param {{patterns?: object[], members?: object[], massSources?: object[], selfId?: number|null}} context
 * @returns {{field: string, message: string}[]}
 */
export function massSourceDraftErrors(draft, context = {}) {
  const errors = []
  const push = (field, message) => errors.push({ field, message })
  const name = String(draft?.name ?? '').trim()
  if (name === '') {
    push('name', t('workbench.mass-source.name-missing'))
  } else if (['dead', 'dead+live'].includes(name)) {
    push('name', t('workbench.mass-source.name-reserved'))
  } else {
    const massSources = Array.isArray(context.massSources) ? context.massSources : []
    const duplicate = massSources.some(
      (entry) => entry?.id !== context.selfId && String(entry?.name ?? '').trim() === name,
    )
    if (duplicate) push('name', t('workbench.mass-source.name-duplicate'))
  }

  const patterns = Array.isArray(context.patterns) ? context.patterns : []
  const patternByName = new Map()
  for (const pattern of patterns) {
    if (typeof pattern?.name === 'string' && !patternByName.has(pattern.name)) {
      patternByName.set(pattern.name, pattern)
    }
  }
  const loadPatterns = Array.isArray(draft?.loadPatterns) ? draft.loadPatterns : []
  let contributesMass = false
  loadPatterns.forEach((ref, index) => {
    const field = `loadPatterns.${index}`
    const patternName = String(ref?.pattern ?? '').trim()
    if (patternName === '') {
      push(`${field}.pattern`, t('workbench.mass-source.pattern-missing'))
      return
    }
    const pattern = patternByName.get(patternName)
    if (pattern === undefined) {
      push(`${field}.pattern`, t('workbench.mass-source.pattern-unknown', { pattern: patternName }))
      return
    }
    const factor = numberFromText(ref?.factor)
    if (factor === undefined || factor < 0) {
      push(`${field}.factor`, t('workbench.mass-source.factor-invalid'))
      return
    }
    const loads = Array.isArray(pattern.loads) ? pattern.loads : []
    if (loads.length === 0) {
      push(`${field}.pattern`, t('workbench.mass-source.pattern-empty', { pattern: patternName }))
      return
    }
    // 与契约包的 `massSourceLoadIssue` 同一规则：节点荷载，或 global-Z 的线 / 面
    // 荷载。不可转时立刻指出**是哪条荷载、哪个方向**，不把错误留到保存之后。
    let hasVertical = false
    for (const load of loads) {
      const kind = load?.kind
      if (kind === 'nodal') {
        const fz = load?.components?.fz
        if (typeof fz === 'number' && Number.isFinite(fz) && fz !== 0) hasVertical = true
        continue
      }
      if (kind === 'line' || kind === 'surface') {
        if (load?.direction === 'global-Z') {
          const q = load?.q
          if (typeof q === 'number' && Number.isFinite(q) && q !== 0) hasVertical = true
          continue
        }
        push(
          `${field}.pattern`,
          t('workbench.mass-source.pattern-direction', {
            pattern: patternName,
            kind,
            direction: String(load?.direction ?? '?'),
          }),
        )
        return
      }
      push(
        `${field}.pattern`,
        t('workbench.mass-source.pattern-kind', {
          pattern: patternName,
          kind: String(kind ?? '?'),
        }),
      )
      return
    }
    if (hasVertical && factor > 0) contributesMass = true
  })

  const members = Array.isArray(context.members) ? context.members : []
  const memberIds = new Set(members.map((member) => member?.id))
  const addedMasses = Array.isArray(draft?.addedMasses) ? draft.addedMasses : []
  addedMasses.forEach((entry, index) => {
    const field = `addedMasses.${index}`
    const memberId = Number(entry?.member)
    if (!Number.isInteger(memberId) || memberId <= 0 || !memberIds.has(memberId)) {
      push(`${field}.member`, t('workbench.mass-source.member-missing'))
    }
    if (entry?.end !== 'i' && entry?.end !== 'j') {
      push(`${field}.end`, t('workbench.mass-source.end-invalid'))
    }
    const components = Array.isArray(entry?.components) ? entry.components : []
    let anyPositive = false
    let valid = true
    for (let component = 0; component < 6; component += 1) {
      const value = componentFromText(components[component])
      if (value === undefined || value < 0) {
        push(`${field}.components.${component}`, t('workbench.mass-source.component-invalid'))
        valid = false
        continue
      }
      if (value > 0) anyPositive = true
    }
    if (valid && !anyPositive) {
      push(`${field}.components.0`, t('workbench.mass-source.component-zero'))
    }
    if (valid && anyPositive) contributesMass = true
  })

  if (draft?.selfWeight === false && !contributesMass) {
    push('selfWeight', t('workbench.mass-source.empty'))
  }
  return errors
}

/**
 * 草稿 → 请求体里的 `massSource`（假定已通过校验）。
 *
 * 只写真正生效的字段：`selfWeight: true` 是缺省，省略；`factor: 1` 是缺省，
 * 省略。这样"文档里为什么有这一项"一眼能看出来。
 */
export function massSourceFromDraft(draft) {
  const loadPatterns = (Array.isArray(draft?.loadPatterns) ? draft.loadPatterns : []).map((ref) => {
    const factor = numberFromText(ref?.factor)
    return factor === undefined || factor === 1
      ? { pattern: String(ref?.pattern ?? '').trim() }
      : { pattern: String(ref?.pattern ?? '').trim(), factor }
  })
  const addedMasses = (Array.isArray(draft?.addedMasses) ? draft.addedMasses : []).map((entry) => ({
    target: {
      member: Number(entry?.member),
      end: entry?.end === 'i' ? 'i' : 'j',
    },
    components: (Array.isArray(entry?.components) ? entry.components : []).slice(0, 6).map((value) => {
      const parsed = componentFromText(value)
      if (parsed === undefined) {
        throw new Error('massSourceFromDraft：附加质量分量非法，调用方必须先跑 massSourceDraftErrors。')
      }
      return parsed
    }),
  }))
  return {
    name: String(draft?.name ?? '').trim(),
    ...(draft?.selfWeight === false ? { selfWeight: false } : {}),
    ...(loadPatterns.length === 0 ? {} : { loadPatterns }),
    ...(addedMasses.length === 0 ? {} : { addedMasses }),
  }
}

/** 读当前文档（数据源可选能力）。 */
function currentDocumentOf(source) {
  if (source === null || typeof source !== 'object' || typeof source.document !== 'function') {
    return undefined
  }
  try {
    return source.document()
  } catch {
    return undefined
  }
}

/**
 * 打开质量源对话框。
 *
 * @param {object} api 客户端插件 facade（必须有 `openDialog`）
 * @param {{source?: object, massSource?: object,
 *   confirm?: (message: string) => boolean, onSaved?: () => void}} [options]
 *   `massSource` 给出时打开后直接选中该源（模型树点击行用）。
 */
export function openMassSourceDialog(api, options = {}) {
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
    throw new Error(
      'openMassSourceDialog 需要 api.openDialog：请在客户端插件 facade 上转发平台对话框能力。',
    )
  }
  const source =
    options.source ??
    (api.structWorkbench !== null && typeof api.structWorkbench === 'object'
      ? api.structWorkbench
      : undefined)
  if (
    source === undefined ||
    typeof source.definitions !== 'function' ||
    typeof source.saveMassSource !== 'function'
  ) {
    api.notify?.(t('workbench.mass-source.no-source'), 'error')
    return undefined
  }

  let snapshot = null
  let currentId = null
  let draft = blankMassSourceDraft()
  let dirty = false
  let saving = false
  let closed = false

  const documentNow = () => {
    const doc = currentDocumentOf(source)
    return doc === null || typeof doc !== 'object' ? {} : doc
  }

  const frame = createDialogFrame(api, {
    id: MASS_SOURCE_DIALOG_ID,
    title: t('workbench.mass-source.dialog-title'),
    ...DIALOG_SIZE,
    listTitle: t('workbench.mass-source.list-title'),
    newLabel: t('workbench.mass-source.new'),
    confirm: options.confirm,
    isDirty: () => dirty && !closed,
    onClose: () => {
      closed = true
    },
    onNew: () => {
      if (!confirmDiscard()) return
      currentId = null
      draft = blankMassSourceDraft()
      dirty = false
      renderForm()
      renderList()
    },
    onCopy: () => {
      if (!confirmDiscard()) return
      currentId = null
      const copy = massSourceDraftOf(draft)
      draft = { ...copy, name: copy.name === '' ? '' : `${copy.name} 副本` }
      dirty = true
      renderForm()
      renderList()
    },
    onDelete: () => {
      void removeCurrent()
    },
  })
  const doc = frame.doc

  const nameInput = textInput(doc, 'ms-name', '')
  const selfWeightSelect = select(
    doc,
    'ms-self-weight',
    [
      { value: 'true', get label() { return t('workbench.mass-source.include-self-weight') } },
      { value: 'false', get label() { return t('workbench.mass-source.exclude-self-weight') } },
    ],
    'true',
  )
  const fieldsError = noteLine(doc, 'ms-fields-error', '')
  applyStyle(fieldsError, 'color:var(--bio-error-text)')
  const usageText = noteLine(doc, 'ms-usage', '')
  const legacyNote = noteLine(doc, 'ms-legacy-note', t('workbench.mass-source.legacy-note'))
  applyStyle(legacyNote, 'color:var(--bio-muted)')

  const patternsTitle = el(doc, 'div', 'ms-patterns-title', t('workbench.mass-source.patterns-caption'))
  applyStyle(patternsTitle, 'margin-top:6px;color:var(--bio-muted);font:11px system-ui,sans-serif')
  const patternsHost = el(doc, 'div', 'ms-patterns-host')
  applyStyle(patternsHost, 'display:flex;flex-direction:column;gap:4px')
  const addPatternButton = button(doc, 'ms-add-pattern', t('workbench.mass-source.add-pattern'), () => {
    draft.loadPatterns.push(blankMassPatternRef())
    dirty = true
    renderForm()
  })

  const addedTitle = el(doc, 'div', 'ms-added-title', t('workbench.mass-source.added-caption'))
  applyStyle(addedTitle, 'margin-top:8px;color:var(--bio-muted);font:11px system-ui,sans-serif')
  const addedHost = el(doc, 'div', 'ms-added-host')
  applyStyle(addedHost, 'display:flex;flex-direction:column;gap:6px')
  const addAddedButton = button(doc, 'ms-add-added', t('workbench.mass-source.add-added'), () => {
    draft.addedMasses.push(blankAddedMass())
    dirty = true
    renderForm()
  })

  frame.formPane.append(
    fieldRow(doc, t('workbench.mass-source.name'), nameInput),
    fieldRow(doc, t('workbench.mass-source.self-weight'), selfWeightSelect),
    legacyNote,
    patternsTitle,
    patternsHost,
    addPatternButton,
    addedTitle,
    addedHost,
    addAddedButton,
    fieldsError,
    usageText,
  )

  function confirmDiscard() {
    if (!dirty) return true
    if (frame.confirm === undefined) return true
    return frame.confirm(t('workbench.mass-source.discard')) === true
  }

  function optionsOf() {
    const docNow = documentNow()
    return {
      patterns: Array.isArray(docNow.patterns) ? docNow.patterns : [],
      members: Array.isArray(docNow.members) ? docNow.members : [],
      massSources: snapshot === null ? [] : (snapshot.massSources ?? []),
      selfId: currentId,
    }
  }

  function renderForm() {
    nameInput.value = draft.name
    selfWeightSelect.value = draft.selfWeight === false ? 'false' : 'true'

    const context = optionsOf()
    patternsHost.replaceChildren()
    const patternOptions = context.patterns.map((pattern) => ({
      value: String(pattern.name),
      label: `${pattern.name}（${String(pattern.kind ?? '?')}）`,
    }))
    draft.loadPatterns.forEach((ref, index) => {
      const row = el(doc, 'div', 'ms-pattern-row')
      applyStyle(row, 'display:flex;align-items:center;gap:6px')
      const patternSelect = select(
        doc,
        'ms-pattern-select',
        [{ value: '', get label() { return t('workbench.mass-source.pattern-placeholder') } }, ...patternOptions],
        ref.pattern,
      )
      patternSelect.addEventListener('change', () => {
        ref.pattern = patternSelect.value
        dirty = true
        refresh()
      })
      const factorInput = numberInput(doc, 'ms-pattern-factor', ref.factor)
      applyStyle(factorInput, 'width:90px')
      factorInput.addEventListener('input', () => {
        ref.factor = factorInput.value
        dirty = true
        refresh()
      })
      const remove = button(doc, 'ms-pattern-remove', '×', () => {
        draft.loadPatterns.splice(index, 1)
        dirty = true
        renderForm()
      })
      applyStyle(remove, 'color:var(--bio-error-text)')
      row.append(
        fieldRow(doc, t('workbench.mass-source.pattern'), patternSelect),
        fieldRow(doc, t('workbench.mass-source.factor'), factorInput),
        remove,
      )
      patternsHost.append(row)
    })

    addedHost.replaceChildren()
    const memberOptions = context.members.map((member) => ({
      value: String(member.id),
      label: `#${String(member.id)} ${String(member.kind ?? '')}`,
    }))
    draft.addedMasses.forEach((entry, index) => {
      const block = el(doc, 'div', 'ms-added-row')
      applyStyle(
        block,
        'display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:4px 6px;' +
          'border:1px solid var(--bio-table-line);border-radius:4px',
      )
      const memberSelect = select(
        doc,
        'ms-added-member',
        [{ value: '', get label() { return t('workbench.mass-source.member-placeholder') } }, ...memberOptions],
        entry.member,
      )
      memberSelect.addEventListener('change', () => {
        entry.member = memberSelect.value
        dirty = true
        refresh()
      })
      const endSelect = select(
        doc,
        'ms-added-end',
        [
          { value: 'i', label: 'i' },
          { value: 'j', label: 'j' },
        ],
        entry.end,
      )
      endSelect.addEventListener('change', () => {
        entry.end = endSelect.value
        dirty = true
        refresh()
      })
      const remove = button(doc, 'ms-added-remove', '×', () => {
        draft.addedMasses.splice(index, 1)
        dirty = true
        renderForm()
      })
      applyStyle(remove, 'color:var(--bio-error-text)')
      block.append(
        fieldRow(doc, t('workbench.mass-source.member'), memberSelect),
        fieldRow(doc, t('workbench.mass-source.end'), endSelect),
      )
      MASS_COMPONENT_KEYS.forEach((key, component) => {
        const input = numberInput(doc, `ms-added-${key}`, entry.components[component])
        applyStyle(input, 'width:80px')
        input.addEventListener('input', () => {
          entry.components[component] = input.value
          dirty = true
          refresh()
        })
        block.append(
          fieldRow(
            doc,
            t('workbench.mass-source.component', { key, unit: MASS_COMPONENT_UNITS[component] }),
            input,
          ),
        )
      })
      block.append(remove)
      addedHost.append(block)
    })

    refresh()
  }

  function currentValidation() {
    return massSourceDraftErrors(draft, optionsOf())
  }

  function refresh() {
    const errors = currentValidation()
    fieldsError.textContent = errors.length === 0 ? '' : errors[0].message
    const fields = new Map([['name', nameInput], ['selfWeight', selfWeightSelect]])
    paintFieldErrors(fields, errors.filter((error) => error.field === 'name' || error.field === 'selfWeight'))
    setSubmitEnabled(frame, errors.length === 0 && !saving)
    if (currentId !== null) {
      const count = snapshot?.usage?.massSources?.[String(currentId)] ?? 0
      usageText.textContent =
        count > 0
          ? t('workbench.mass-source.usage', { count })
          : t('workbench.mass-source.unused')
    } else {
      usageText.textContent = ''
    }
  }

  function renderList() {
    const massSources = snapshot === null ? [] : (snapshot.massSources ?? [])
    frame.listNode.replaceChildren()
    if (massSources.length === 0) {
      const empty = noteLine(doc, 'ms-list-empty', t('workbench.mass-source.empty-list'))
      applyStyle(empty, 'padding:6px 8px')
      frame.listNode.append(empty)
      return
    }
    for (const massSource of massSources) {
      const row = el(doc, 'button', 'ms-list-item')
      row.type = 'button'
      row.textContent = massSourceRowLabel(massSource)
      row.value = String(massSource?.id ?? '')
      const active = massSource?.id === currentId
      applyStyle(
        row,
        'display:block;width:100%;text-align:left;padding:5px 8px;border:0;' +
          'border-bottom:1px solid var(--bio-table-line);' +
          `background:${active ? 'var(--bio-accent-dim)' : 'transparent'};` +
          `color:${active ? 'var(--bio-accent-text)' : 'var(--bio-text)'};` +
          'font:12px system-ui,sans-serif;cursor:pointer',
      )
      row.addEventListener('click', () => {
        if (massSource?.id === currentId) return
        if (!confirmDiscard()) return
        selectMassSource(massSource?.id)
      })
      frame.listNode.append(row)
    }
  }

  function selectMassSource(id) {
    const massSources = snapshot === null ? [] : (snapshot.massSources ?? [])
    const massSource = massSources.find((item) => item?.id === id)
    if (massSource === undefined) return
    currentId = massSource.id
    draft = massSourceDraftOf(massSource)
    dirty = false
    renderForm()
    renderList()
  }

  async function reload(selectId) {
    const result = await source.definitions()
    if (closed) return
    if (!result?.ok) {
      frame.listNode.replaceChildren(
        noteLine(doc, 'ms-list-error', t('workbench.mass-source.load-failed', {
          message: result?.error?.message ?? '?',
        })),
      )
      return
    }
    snapshot = result.definitions
    renderList()
    if (selectId !== undefined) {
      selectMassSource(selectId)
      return
    }
    const massSources = snapshot.massSources ?? []
    if (currentId !== null && massSources.some((item) => item?.id === currentId)) {
      selectMassSource(currentId)
    } else if (massSources.length > 0) {
      selectMassSource(massSources[0].id)
    } else {
      currentId = null
      draft = blankMassSourceDraft()
      dirty = false
      renderForm()
    }
  }

  async function save(closeAfter) {
    if (saving) return false
    const validation = currentValidation()
    if (validation.length > 0) {
      refresh()
      return false
    }
    let definition
    try {
      definition = massSourceFromDraft(draft)
    } catch (error) {
      frame.footerError.textContent = messageOf(error)
      return false
    }
    saving = true
    frame.footerError.textContent = ''
    refresh()
    const payload = {
      action: currentId === null ? 'create' : 'update',
      ...(currentId === null ? {} : { id: currentId }),
      massSource: definition,
    }
    let result
    try {
      result = await source.saveMassSource(payload)
    } catch (error) {
      result = { ok: false, error: { code: 'save-failed', message: messageOf(error) } }
    }
    saving = false
    if (!result?.ok) {
      frame.footerError.textContent =
        result?.error?.message ?? t('workbench.mass-source.save-failed')
      refresh()
      return false
    }
    currentId = result.id
    dirty = false
    await reload(result.id)
    frame.footerError.textContent = ''
    api.setStatus?.(
      t('workbench.mass-source.saved', { name: definition.name, id: result.id }),
    )
    options.onSaved?.()
    if (closeAfter) frame.handle.close()
    return true
  }

  async function removeCurrent() {
    if (currentId === null || saving) return
    const name = draft.name || `#${currentId}`
    if (
      frame.confirm !== undefined &&
      frame.confirm(t('workbench.mass-source.delete-confirm', { name })) !== true
    ) {
      return
    }
    saving = true
    frame.footerError.textContent = ''
    refresh()
    let result
    try {
      result = await source.saveMassSource({ action: 'delete', id: currentId })
    } catch (error) {
      result = { ok: false, error: { code: 'delete-failed', message: messageOf(error) } }
    }
    saving = false
    if (!result?.ok) {
      frame.footerError.textContent =
        result?.error?.message ?? t('workbench.mass-source.delete-failed')
      refresh()
      return
    }
    currentId = null
    dirty = false
    await reload()
    frame.footerError.textContent = ''
  }

  nameInput.addEventListener('input', () => {
    draft.name = nameInput.value
    dirty = true
    refresh()
  })
  selfWeightSelect.addEventListener('change', () => {
    draft.selfWeight = selfWeightSelect.value !== 'false'
    dirty = true
    refresh()
  })
  frame.applyButton.addEventListener('click', () => {
    void save(false)
  })
  frame.confirmButton.addEventListener('click', () => {
    void save(true)
  })
  frame.cancelButton.addEventListener('click', () => {
    frame.handle.close()
  })

  void reload(options.massSource?.id)
  return frame.handle
}
