/**
 * 模型 / 思考强度专用 popover（交互对齐 DSH 的 composer model seat）。
 *
 * 入口是一个按钮：`服务商 · 模型 · 强度`。点开后先看到「模型 / 思考强度」
 * 两个抽屉入口，再进入各自列表；模型超过 4 个时提供搜索。选择是会话级的，
 * 由面板注入的 `saveSelection` 落盘，保存成功才关闭并更新标签——失败时保留
 * 菜单和当前值，不把没保存的选择假装成已经生效。
 *
 * 为什么不复用宿主 `api.ui.Menu`：它只有平铺菜单项，没有“点一行再进入模型
 * 列表”的两级结构；模型目录需要分组、下钻、搜索和搜索态键盘高亮，这些都
 * 是 DSH 选择器本身的行为，所以面板自己画浮层，但颜色/间距/圆角仍只读
 * `--bio-*` token。
 */

import { t } from './i18n.js'

let modelSelectorSerial = 0

function el(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function setHidden(node, hidden) {
  const tokens = node.className.split(/\s+/).filter((token) => token !== '' && token !== 'is-hidden')
  if (hidden) tokens.push('is-hidden')
  node.className = tokens.join(' ')
}

function nodeContains(parent, child) {
  let current = child
  while (current !== null && current !== undefined) {
    if (current === parent) return true
    current = current.parentNode
  }
  return false
}

function normalizeSelection(value) {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const provider = typeof value.provider === 'string' ? value.provider.trim() : ''
  const model = typeof value.model === 'string' ? value.model.trim() : ''
  if (provider === '' || model === '') return null
  const effort =
    typeof value.reasoningEffort === 'string' ? value.reasoningEffort.trim() : ''
  return {
    provider,
    model,
    ...(effort === '' ? {} : { reasoningEffort: effort }),
  }
}

function normalizeModelOption(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id : ''
  if (id === '') return null
  const reasoningEfforts = Array.isArray(raw.reasoningEfforts)
    ? raw.reasoningEfforts.filter((level) => typeof level === 'string' && level !== '')
    : undefined
  return {
    id,
    ...(typeof raw.name === 'string' && raw.name !== '' ? { name: raw.name } : {}),
    ...(Number.isInteger(raw.contextWindow) && raw.contextWindow > 0
      ? { contextWindow: raw.contextWindow }
      : {}),
    ...(typeof raw.defaultReasoningEffort === 'string' && raw.defaultReasoningEffort !== ''
      ? { defaultReasoningEffort: raw.defaultReasoningEffort }
      : {}),
    ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
    ...(typeof raw.supportsReasoning === 'boolean'
      ? { supportsReasoning: raw.supportsReasoning }
      : {}),
  }
}

function normalizeCatalog(payload) {
  if (payload === null || typeof payload !== 'object' || payload.ok !== true) return null
  if (!Array.isArray(payload.models)) return null
  const models = []
  for (const candidate of payload.models) {
    const option = normalizeModelOption(candidate)
    if (option !== null) models.push(option)
  }
  const provider = typeof payload.provider === 'string' ? payload.provider : ''
  const providerLabel =
    typeof payload.providerLabel === 'string' && payload.providerLabel !== ''
      ? payload.providerLabel
      : provider
  return {
    provider,
    providerLabel,
    defaultModel: typeof payload.model === 'string' ? payload.model : '',
    models,
  }
}

function hasReasoning(option) {
  return (
    option !== undefined &&
    option !== null &&
    ((Array.isArray(option.reasoningEfforts) && option.reasoningEfforts.length > 0) ||
      (typeof option.defaultReasoningEffort === 'string' &&
        option.defaultReasoningEffort !== ''))
  )
}

function effortLevels(option) {
  if (!Array.isArray(option?.reasoningEfforts)) return []
  return option.reasoningEfforts
}

/**
 * DSH 同款“按字符顺序的子序列”匹配：前缀命中优先，其次看字符间隔与首次位置；
 * 查不到返回 null。搜索框为空时由调用方跳过匹配，不把 0 当“无结果”。
 */
function fuzzyScore(query, text) {
  if (query === '') return 0
  const q = query.toLowerCase()
  const s = text.toLowerCase()
  let qi = 0
  let first = -1
  let previous = -1
  let gaps = 0
  for (let index = 0; index < s.length && qi < q.length; index += 1) {
    if (s[index] !== q[qi]) continue
    if (first < 0) first = index
    if (previous >= 0) gaps += index - previous - 1
    previous = index
    qi += 1
  }
  if (qi < q.length) return null
  const prefixPenalty = s.startsWith(q) ? 0 : 10000
  return prefixPenalty + gaps * 10 + first
}

function filteredModelsOf(models, query) {
  const wanted = query.trim()
  if (wanted === '') return models.slice()
  const scored = []
  models.forEach((model, order) => {
    // 与 DSH 的字段索引一致：模型名与 id 分开匹配取更优分，不把两个字段
    // 拼起来，避免 "mini" 这类查询靠跨字段的字符顺序误中别的模型。
    const nameScore = fuzzyScore(wanted, model.name ?? '')
    const idScore = fuzzyScore(wanted, model.id)
    const score =
      nameScore === null ? idScore : idScore === null ? nameScore : Math.min(nameScore, idScore)
    if (score !== null) scored.push({ model, score, order })
  })
  scored.sort((left, right) => left.score - right.score || left.order - right.order)
  return scored.map((entry) => entry.model)
}

/** 造一个模型选择器；返回的 `trigger` 由本函数创建并挂到 `container`。 */
export function createModelSelector(options = {}) {
  const doc = options.doc ?? globalThis.document
  const container = options.container ?? doc?.body
  const fetchImpl =
    typeof options.fetch === 'function'
      ? options.fetch
      : typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : null
  const saveSelection = typeof options.saveSelection === 'function' ? options.saveSelection : null
  const onEffectiveChange =
    typeof options.onEffectiveChange === 'function' ? options.onEffectiveChange : () => {}
  const onOpen = typeof options.onOpen === 'function' ? options.onOpen : () => {}
  const selectorId = `bio-ai-model-selector-${(modelSelectorSerial += 1)}`

  /** 触发按钮：文字只有标签，箭头/保存中状态由 CSS `::after` 画，不污染可读名称。 */
  const trigger = el(doc, 'button', 'bio-ai-model')
  trigger.type = 'button'
  trigger.dataset['role'] = 'ai-model'
  trigger.setAttribute('aria-haspopup', 'menu')
  trigger.setAttribute('aria-expanded', 'false')
  trigger.setAttribute('aria-controls', selectorId)
  const triggerLabel = el(doc, 'span', 'bio-ai-model-label', '')
  trigger.append(triggerLabel)
  container.append(trigger)

  /** 浮层挂到 body：AI 槽位有 overflow:hidden，放在脚注里会被裁掉。 */
  const panel = el(doc, 'div', 'bio-ai-model-popover is-hidden')
  panel.id = selectorId
  panel.dataset['role'] = 'ai-model-popover'
  doc.body.append(panel)

  let status = null
  let statusError = null
  let sessionId = null
  let sessionSelection = null
  let catalog = null
  let catalogState = 'idle' // idle | loading | ready | error
  let catalogError = null
  let catalogSeq = 0
  let open = false
  let pane = 'root' // root | model | effort
  let query = ''
  let highlight = -1
  let pending = false
  let pendingSelection = undefined // undefined = 未保存；null = 重置为设置默认
  let saveSeq = 0
  let errorText = null
  let destroyed = false
  let focusKey = null
  let refs = {}
  let visibleModels = []
  let activeModelIndex = -1
  let lastProvider = null
  let modelSearchInput = null
  let modelSearchTools = null
  let modelNoteContainer = null
  let modelListContainer = null

  const syncSearchActiveDescendant = (searchNode, activeIndex) => {
    if (searchNode === null || searchNode === undefined) return
    if (activeIndex < 0) {
      if (typeof searchNode.removeAttribute === 'function') {
        searchNode.removeAttribute('aria-activedescendant')
      } else if (searchNode.attributes !== undefined) {
        delete searchNode.attributes['aria-activedescendant']
      }
    } else {
      searchNode.setAttribute('aria-activedescendant', `${selectorId}-model-${activeIndex}`)
    }
  }

  const setTriggerState = () => {
    trigger.dataset['state'] = pending ? 'saving' : 'idle'
    if (pending) trigger.setAttribute('aria-busy', 'true')
    else trigger.setAttribute('aria-busy', 'false')
  }

  const currentInfo = () => {
    const provider =
      status !== null && typeof status.provider === 'string' ? status.provider : ''
    const settingsSelection =
      provider !== '' && typeof status?.model === 'string' && status.model !== ''
        ? {
            provider,
            model: status.model,
            ...(typeof status.reasoningEffort === 'string' && status.reasoningEffort !== ''
              ? { reasoningEffort: status.reasoningEffort }
              : {}),
          }
        : null
    // provider 不匹配的旧覆盖（设置页换过服务商）不生效，但仍保留在会话里；
    // 用户能看到“跟随设置默认”入口把它清掉。
    const override =
      sessionSelection !== null &&
      settingsSelection !== null &&
      sessionSelection.provider === settingsSelection.provider
        ? sessionSelection
        : null
    const selection = override ?? settingsSelection
    const option =
      selection !== null && catalog !== null
        ? catalog.models.find(
            (candidate) =>
              candidate.id === selection.model &&
              (catalog.provider === '' || catalog.provider === selection.provider),
          )
        : undefined
    const providerLabel =
      typeof status?.providerLabel === 'string' && status.providerLabel !== ''
        ? status.providerLabel
        : provider
    const modelDisplay =
      option?.name !== undefined && option.name !== ''
        ? option.name
        : selection?.model ?? (typeof status?.model === 'string' ? status.model : '')
    let effortLabel = ''
    if (hasReasoning(option)) {
      if (selection?.reasoningEffort !== undefined && selection.reasoningEffort !== '') {
        effortLabel = selection.reasoningEffort
      } else if (
        typeof option?.defaultReasoningEffort === 'string' &&
        option.defaultReasoningEffort !== ''
      ) {
        effortLabel = option.defaultReasoningEffort
      } else {
        effortLabel = t('ai.model.default')
      }
    } else if (
      selection?.reasoningEffort !== undefined &&
      selection.reasoningEffort !== ''
    ) {
      // 目录暂不可用时仍展示已保存的覆盖，不让用户以为强度丢了。
      effortLabel = selection.reasoningEffort
    }
    return {
      provider,
      providerLabel,
      selection,
      option,
      modelDisplay,
      effortLabel,
      contextWindow:
        option !== undefined &&
        Number.isInteger(option.contextWindow) &&
        option.contextWindow > 0
          ? option.contextWindow
          : 0,
    }
  }

  const refreshTrigger = (notify = true) => {
    const info = currentInfo()
    let label = ''
    let title = ''
    let selectable = false
    if (statusError !== null) {
      label = statusError
    } else if (status === null || status === undefined) {
      label = t('ai.status.proxy-unavailable')
    } else if (status.configured !== true) {
      label = t('ai.status.unconfigured')
      title = t('ai.status.unconfigured-hint')
    } else {
      const model = info.modelDisplay === '' ? t('ai.model.unknown') : info.modelDisplay
      label =
        info.provider !== ''
          ? t('ai.model.label', { provider: info.providerLabel || info.provider, model })
          : t('ai.model.fallback', { model })
      if (info.effortLabel !== '') label = `${label} · ${info.effortLabel}`
      selectable =
        info.provider !== '' &&
        typeof status.model === 'string' &&
        status.model !== '' &&
        saveSelection !== null
      title = t('ai.model.selector-aria', { label })
    }
    triggerLabel.textContent = label
    trigger.disabled = !selectable
    trigger.title = title
    trigger.setAttribute(
      'aria-label',
      selectable ? t('ai.model.selector-aria', { label }) : title === '' ? label : title,
    )
    setTriggerState()
    if (!selectable && open) closePanel(false)
    if (selectable && status !== null && typeof status.provider === 'string') {
      if (lastProvider !== status.provider) {
        lastProvider = status.provider
        catalog = null
        catalogState = 'idle'
        catalogError = null
        catalogSeq += 1
        if (open) {
          pane = 'root'
          query = ''
          highlight = -1
        }
      }
    }
    if (notify) onEffectiveChange(info)
  }

  const positionPanel = () => {
    if (!open) return
    const rect =
      typeof trigger.getBoundingClientRect === 'function' ? trigger.getBoundingClientRect() : null
    if (rect === null || rect === undefined) return
    const view = doc.defaultView
    const width = Math.max(160, Number(view?.innerWidth) || 1024)
    const height = Math.max(160, Number(view?.innerHeight) || 768)
    // 结构性尺寸（浮层宽/高、与触发器的间距）按 DSH 的 360px 面板上限；
    // 颜色、圆角、间距仍全部取 token。
    const panelWidth = Math.min(360, Math.max(160, width - 16))
    const panelRight = Math.max(8, width - rect.right)
    const panelBottom = Math.max(8, height - rect.top + 8)
    const panelHeight = Math.max(120, Math.min(420, rect.top - 16))
    // 用 setProperty 而不是 cssText 赋值：几何量是运行时算出来的，但样式检查器
    // 仍希望内联样式只来自这一处受控的定位代码。
    panel.style.setProperty('position', 'fixed')
    panel.style.setProperty('right', `${panelRight}px`)
    panel.style.setProperty('bottom', `${panelBottom}px`)
    panel.style.setProperty('width', `${panelWidth}px`)
    panel.style.setProperty('max-height', `${panelHeight}px`)
  }

  const findFocusTarget = (wanted) => {
    if (wanted === null || wanted === undefined) return null
    return refs[wanted] ?? null
  }

  const focusTarget = (wanted) => {
    const target = findFocusTarget(wanted)
    if (target === null || typeof target.focus !== 'function') return false
    target.focus()
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'nearest' })
    }
    return true
  }

  const addErrorBlock = (parent, message, options = {}) => {
    if (typeof message !== 'string' || message === '') return
    const row = el(doc, 'div', 'bio-ai-model-error')
    row.setAttribute('role', options.role ?? 'alert')
    const text = el(doc, 'span', 'bio-ai-model-error-text', message)
    row.append(text)
    if (options.retry !== undefined) {
      const retry = el(doc, 'button', 'bio-ai-model-retry', t('ai.model.retry'))
      retry.type = 'button'
      retry.dataset['focusKey'] = 'retry'
      retry.addEventListener('click', options.retry)
      refs['retry'] = retry
      row.append(retry)
    }
    parent.append(row)
  }

  const buildRoot = () => {
    const info = currentInfo()
    const modelRow = el(doc, 'button', 'bio-ai-model-cell')
    modelRow.type = 'button'
    modelRow.setAttribute('role', 'menuitem')
    modelRow.dataset['action'] = 'open-model'
    modelRow.dataset['focusKey'] = 'root-model'
    modelRow.disabled = pending
    const modelLabel = el(doc, 'span', 'bio-ai-model-cell-label', t('ai.model.row-model'))
    const modelValue = el(
      doc,
      'span',
      'bio-ai-model-cell-value',
      info.modelDisplay === '' ? t('ai.model.unknown') : info.modelDisplay,
    )
    const modelChevron = el(doc, 'span', 'bio-ai-model-cell-chevron', '›')
    modelChevron.setAttribute('aria-hidden', 'true')
    modelRow.append(modelLabel, modelValue, modelChevron)
    modelRow.addEventListener('click', () => openPane('model'))
    refs['root-model'] = modelRow
    panel.append(modelRow)

    if (hasReasoning(info.option)) {
      const effortRow = el(doc, 'button', 'bio-ai-model-cell')
      effortRow.type = 'button'
      effortRow.setAttribute('role', 'menuitem')
      effortRow.dataset['action'] = 'open-effort'
      effortRow.dataset['focusKey'] = 'root-effort'
      effortRow.disabled = pending
      const effortLabel = el(doc, 'span', 'bio-ai-model-cell-label', t('ai.model.row-effort'))
      const effortValue = el(
        doc,
        'span',
        'bio-ai-model-cell-value',
        info.effortLabel === '' ? t('ai.model.default') : info.effortLabel,
      )
      const effortChevron = el(doc, 'span', 'bio-ai-model-cell-chevron', '›')
      effortChevron.setAttribute('aria-hidden', 'true')
      effortRow.append(effortLabel, effortValue, effortChevron)
      effortRow.addEventListener('click', () => openPane('effort'))
      refs['root-effort'] = effortRow
      panel.append(effortRow)
    }

    if (sessionSelection !== null) {
      const resetRow = el(doc, 'button', 'bio-ai-model-cell is-secondary')
      resetRow.type = 'button'
      resetRow.setAttribute('role', 'menuitem')
      resetRow.dataset['action'] = 'reset'
      resetRow.dataset['focusKey'] = 'root-reset'
      resetRow.disabled = pending
      const resetLabel = el(
        doc,
        'span',
        'bio-ai-model-cell-label',
        t('ai.model.follow-settings'),
      )
      const resetValue = el(
        doc,
        'span',
        'bio-ai-model-cell-value',
        pending && pendingSelection === null ? '…' : '',
      )
      resetRow.append(resetLabel, resetValue)
      resetRow.addEventListener('click', () => {
        if (sessionSelection === null) {
          closePanel(true)
          return
        }
        void persistSelection(null)
      })
      refs['root-reset'] = resetRow
      panel.append(resetRow)
    }

    if (catalogState === 'loading' && catalog === null) {
      panel.append(el(doc, 'div', 'bio-ai-model-status', t('ai.model.loading')))
    } else if (catalogState === 'error' && catalogError !== null) {
      addErrorBlock(
        panel,
        t('ai.model.catalog-failed', { message: catalogError }),
        { retry: () => void loadCatalog(true) },
      )
    }
  }

  const pendingForModel = (modelId) =>
    pending && pendingSelection !== undefined && pendingSelection !== null
      ? pendingSelection.model === modelId
      : false

  const pendingForEffort = (value) =>
    pending && pendingSelection !== undefined && pendingSelection !== null
      ? (pendingSelection.reasoningEffort ?? undefined) === value
      : false

  const updateModelList = () => {
    if (pane !== 'model' || modelListContainer === null) return
    const info = currentInfo()
    const models = catalog?.models ?? []
    visibleModels = filteredModelsOf(models, query)
    const showSearch = models.length > 4
    const selectedModelId = info.selection?.model ?? ''
    const currentVisibleIndex = visibleModels.findIndex((model) => model.id === selectedModelId)
    const activeIndex =
      visibleModels.length === 0
        ? -1
        : highlight >= 0 && highlight < visibleModels.length
          ? highlight
          : currentVisibleIndex >= 0
            ? currentVisibleIndex
            : 0
    activeModelIndex = activeIndex

    for (const key of Object.keys(refs)) {
      if (key.startsWith('model:')) delete refs[key]
    }

    if (modelSearchInput !== null) {
      syncSearchActiveDescendant(modelSearchInput, activeIndex)
    }

    if (modelSearchTools !== null) {
      modelSearchTools.replaceChildren()
      if (query !== '') {
        const clear = el(doc, 'button', 'bio-ai-model-search-clear', '×')
        clear.type = 'button'
        clear.setAttribute('aria-label', t('ai.model.search-clear'))
        clear.disabled = pending
        clear.addEventListener('click', () => {
          if (pending) return
          query = ''
          highlight = 0
          if (modelSearchInput !== null) {
            modelSearchInput.value = ''
            modelSearchInput.focus?.()
          }
          updateModelList()
        })
        modelSearchTools.append(clear)
      }
    }

    if (modelNoteContainer !== null) {
      modelNoteContainer.replaceChildren()
      if (info.selection !== null && catalog !== null && query.trim() === '') {
        const inCatalog = catalog.models.some((model) => model.id === info.selection.model)
        if (!inCatalog) {
          modelNoteContainer.append(
            el(
              doc,
              'div',
              'bio-ai-model-note',
              t('ai.model.current-missing', { model: info.selection.model }),
            ),
          )
        }
      }
    }

    modelListContainer.replaceChildren()
    if (catalog !== null && visibleModels.length > 0) {
      const heading = el(
        doc,
        'div',
        'bio-ai-model-group-heading',
        catalog.providerLabel || catalog.provider || info.providerLabel,
      )
      heading.setAttribute('role', 'presentation')
      modelListContainer.append(heading)
      visibleModels.forEach((model, index) => {
        const button = el(doc, 'button', 'bio-ai-model-option')
        button.type = 'button'
        button.setAttribute('role', 'menuitemradio')
        button.setAttribute('aria-checked', model.id === selectedModelId ? 'true' : 'false')
        button.id = `${selectorId}-model-${index}`
        button.title = model.id
        button.disabled = pending
        button.dataset['focusKey'] = `model:${model.id}`
        if (showSearch && index === activeIndex) button.className += ' is-active'
        const copy = el(doc, 'span', 'bio-ai-model-option-copy')
        const name = el(
          doc,
          'span',
          'bio-ai-model-option-name',
          model.name !== undefined && model.name !== '' ? model.name : model.id,
        )
        copy.append(name)
        const check = el(
          doc,
          'span',
          'bio-ai-model-option-check',
          pendingForModel(model.id) ? '…' : model.id === selectedModelId ? '✓' : '',
        )
        check.setAttribute('aria-hidden', 'true')
        button.append(copy, check)
        button.addEventListener('click', () => {
          if (pending) return
          const current = currentInfo().selection
          if (current !== null && current.provider === (status?.provider ?? '') && current.model === model.id) {
            closePanel(true)
            return
          }
          void persistSelection({
            provider: status?.provider ?? current?.provider ?? '',
            model: model.id,
          })
        })
        refs[`model:${model.id}`] = button
        modelListContainer.append(button)
      })
    } else if (catalog !== null) {
      modelListContainer.append(
        el(
          doc,
          'div',
          'bio-ai-model-status',
          query.trim() === '' ? t('ai.model.empty') : t('ai.model.search-empty'),
        ),
      )
    }
    positionPanel()
  }

  const buildModelPane = () => {
    const info = currentInfo()
    const models = catalog?.models ?? []
    const showSearch = models.length > 4

    if (catalogState === 'loading' && catalog === null) {
      panel.append(el(doc, 'div', 'bio-ai-model-status', t('ai.model.loading')))
    }
    if (catalogState === 'error' && catalogError !== null) {
      addErrorBlock(
        panel,
        t('ai.model.catalog-failed', { message: catalogError }),
        { retry: () => void loadCatalog(true) },
      )
    }
    if (catalog === null) return

    if (showSearch) {
      const searchRow = el(doc, 'div', 'bio-ai-model-search-row')
      const search = el(doc, 'input', 'bio-ai-model-search')
      search.type = 'text'
      search.value = query
      search.placeholder = t('ai.model.search-placeholder')
      search.setAttribute('role', 'combobox')
      search.setAttribute('aria-expanded', 'true')
      search.setAttribute('aria-autocomplete', 'list')
      search.setAttribute('aria-label', t('ai.model.search-placeholder'))
      search.setAttribute('aria-controls', `${selectorId}-models`)
      search.dataset['focusKey'] = 'search'
      search.addEventListener('input', () => {
        if (pending) return
        query = typeof search.value === 'string' ? search.value : ''
        highlight = 0
        updateModelList()
      })
      refs['search'] = search
      const searchTools = el(doc, 'div', 'bio-ai-model-search-tools')
      modelSearchInput = search
      modelSearchTools = searchTools
      searchRow.append(search, searchTools)
      panel.append(searchRow)
    }

    if (info.selection !== null) {
      const inCatalog = catalog.models.some((model) => model.id === info.selection.model)
      if (!inCatalog) {
        modelNoteContainer = el(doc, 'div')
        panel.append(modelNoteContainer)
      }
    }

    const list = el(doc, 'div', 'bio-ai-model-list')
    list.id = `${selectorId}-models`
    list.setAttribute('role', 'menu')
    list.setAttribute('aria-label', t('ai.model.row-model'))
    modelListContainer = list
    panel.append(list)
    updateModelList()
  }

  const buildEffortPane = () => {
    const info = currentInfo()
    const option = info.option
    if (option === undefined || !hasReasoning(option)) {
      panel.append(el(doc, 'div', 'bio-ai-model-status', t('ai.model.no-reasoning')))
      return
    }
    const levels = effortLevels(option)
    const defaultEffort = option.defaultReasoningEffort
    const effectiveEffort = info.selection?.reasoningEffort ?? defaultEffort ?? undefined
    const entries = []
    if (defaultEffort === undefined) {
      entries.push({ key: 'default', value: undefined, label: t('ai.model.default') })
    }
    if (levels.length > 0) {
      for (const level of levels) entries.push({ key: level, value: level, label: level })
    } else if (defaultEffort !== undefined) {
      entries.push({ key: defaultEffort, value: defaultEffort, label: defaultEffort })
    }
    const list = el(doc, 'div', 'bio-ai-model-list')
    list.setAttribute('role', 'menu')
    list.setAttribute('aria-label', t('ai.model.row-effort'))
    for (const entry of entries) {
      const checked =
        entry.value === undefined
          ? info.selection?.reasoningEffort === undefined
          : effectiveEffort === entry.value
      const button = el(doc, 'button', 'bio-ai-model-option')
      button.type = 'button'
      button.setAttribute('role', 'menuitemradio')
      button.setAttribute('aria-checked', checked ? 'true' : 'false')
      button.disabled = pending
      button.dataset['focusKey'] = `effort:${entry.key}`
      const copy = el(doc, 'span', 'bio-ai-model-option-copy')
      copy.append(el(doc, 'span', 'bio-ai-model-option-name', entry.label))
      const check = el(
        doc,
        'span',
        'bio-ai-model-option-check',
        pendingForEffort(entry.value) ? '…' : checked ? '✓' : '',
      )
      check.setAttribute('aria-hidden', 'true')
      button.append(copy, check)
      button.addEventListener('click', () => {
        if (pending) return
        if (effectiveEffort === entry.value) {
          closePanel(true)
          return
        }
        void persistSelection({
          provider: info.selection?.provider ?? status?.provider ?? '',
          model: info.selection?.model ?? status?.model ?? '',
          ...(entry.value === undefined ? {} : { reasoningEffort: entry.value }),
        })
      })
      refs[`effort:${entry.key}`] = button
      list.append(button)
    }
    panel.append(list)
  }

  const resolveAutoFocus = (wanted) => {
    if (wanted !== 'auto-model' && wanted !== 'auto-effort') return wanted
    const info = currentInfo()
    if (wanted === 'auto-model') {
      if ((catalog?.models.length ?? 0) > 4 && catalog !== null) return 'search'
      const selected = info.selection?.model ?? ''
      if (refs[`model:${selected}`] !== undefined) return `model:${selected}`
      const first = visibleModels[0]
      if (first !== undefined) return `model:${first.id}`
      return refs['retry'] === undefined ? wanted : 'retry'
    }
    if (info.option === undefined) {
      return refs['retry'] === undefined ? wanted : 'retry'
    }
    return expectedEffortFocus(info, wanted)
  }

  const expectedEffortFocus = (info, fallback) => {
    const option = info.option
    if (option === undefined) return fallback
    const effective = info.selection?.reasoningEffort ?? option.defaultReasoningEffort ?? undefined
    for (const key of Object.keys(refs)) {
      if (!key.startsWith('effort:')) continue
      const value = key.slice('effort:'.length)
      const entryValue = value === 'default' ? undefined : value
      if (entryValue === effective) return key
    }
    return (
      Object.keys(refs).find((key) => key.startsWith('effort:')) ??
      (refs['retry'] === undefined ? fallback : 'retry')
    )
  }

  const renderPanel = (wantedFocus) => {
    if (wantedFocus !== undefined) focusKey = wantedFocus
    refs = {}
    visibleModels = []
    modelSearchInput = null
    modelSearchTools = null
    modelNoteContainer = null
    modelListContainer = null
    panel.replaceChildren()
    if (destroyed || !open || trigger.disabled) {
      setHidden(panel, true)
      trigger.setAttribute('aria-expanded', 'false')
      return
    }
    setHidden(panel, false)
    trigger.setAttribute('aria-expanded', 'true')
    panel.setAttribute('role', pane === 'root' ? 'menu' : 'group')
    panel.setAttribute(
      'aria-label',
      pane === 'model' ? t('ai.model.row-model') : t('ai.model.menu-aria'),
    )
    if (errorText !== null) addErrorBlock(panel, errorText)
    if (pane === 'root') buildRoot()
    else if (pane === 'model') buildModelPane()
    else buildEffortPane()
    let resolved = resolveAutoFocus(focusKey)
    if (
      pane === 'root' &&
      resolved !== null &&
      resolved !== undefined &&
      refs[resolved] === undefined &&
      refs['root-model'] !== undefined
    ) {
      resolved = 'root-model'
    }
    if (resolved !== null && resolved !== undefined) focusKey = resolved
    if (focusKey !== null) focusTarget(focusKey)
    positionPanel()
  }

  const openPane = (nextPane) => {
    if (!open || pending) return
    pane = nextPane
    query = ''
    highlight = -1
    errorText = null
    renderPanel(nextPane === 'model' ? 'auto-model' : 'auto-effort')
  }

  const closePanel = (returnFocus) => {
    if (!open) return
    open = false
    pane = 'root'
    query = ''
    highlight = -1
    focusKey = null
    modelSearchInput = null
    modelSearchTools = null
    modelNoteContainer = null
    modelListContainer = null
    setHidden(panel, true)
    trigger.setAttribute('aria-expanded', 'false')
    if (returnFocus && !trigger.disabled) trigger.focus()
  }

  const openPanel = () => {
    if (pending || trigger.disabled) return
    if (open) return
    open = true
    pane = 'root'
    query = ''
    highlight = -1
    errorText = null
    onOpen()
    renderPanel('root-model')
    if (
      catalogState === 'idle' ||
      (catalog !== null &&
        status !== null &&
        typeof status.provider === 'string' &&
        catalog.provider !== '' &&
        catalog.provider !== status.provider)
    ) {
      void loadCatalog(false)
    }
  }

  const loadCatalog = async (refresh) => {
    if (destroyed) return
    if (refresh !== true && catalogSeq !== 0 && catalogState === 'loading') return
    if (fetchImpl === null) {
      catalogState = 'error'
      catalogError = t('ai.model.no-fetch')
      if (open) renderPanel(focusKey ?? 'root-model')
      return
    }
    const seq = ++catalogSeq
    catalogState = 'loading'
    catalogError = null
    if (open) renderPanel(focusKey ?? 'root-model')
    try {
      const response = await fetchImpl(refresh === true ? '/api/ai/models?refresh=1' : '/api/ai/models', {
        headers: { accept: 'application/json' },
      })
      const payload = await response.json().catch(() => null)
      if (destroyed || seq !== catalogSeq) return
      if (response.ok !== true || payload?.ok !== true) {
        throw new Error(
          typeof payload?.error === 'string' && payload.error !== ''
            ? payload.error
            : t('ai.model.catalog-failed-unknown'),
        )
      }
      const next = normalizeCatalog(payload)
      if (next === null) throw new Error(t('ai.model.catalog-invalid'))
      const wantedProvider =
        status !== null && typeof status.provider === 'string' ? status.provider : ''
      if (wantedProvider !== '' && next.provider !== wantedProvider) {
        throw new Error(t('ai.model.catalog-mismatch'))
      }
      catalog = next
      catalogState = 'ready'
      catalogError = null
    } catch (error) {
      if (destroyed || seq !== catalogSeq) return
      catalogState = 'error'
      catalogError = error instanceof Error ? error.message : String(error)
    }
    refreshTrigger()
    if (open) renderPanel(focusKey ?? 'root-model')
  }

  const persistSelection = async (selection) => {
    if (pending || !open) return
    if (saveSelection === null) {
      errorText = t('ai.model.save-unavailable')
      renderPanel(focusKey ?? 'root-model')
      return
    }
    pending = true
    pendingSelection = selection
    errorText = null
    const seq = ++saveSeq
    // DSH：保存期间焦点留在触发器上，菜单不关闭；成功才收起，失败把菜单留在原地。
    trigger.focus?.()
    setTriggerState()
    renderPanel(null)
    try {
      const result = await saveSelection(selection)
      if (destroyed || seq !== saveSeq) return
      pending = false
      pendingSelection = undefined
      if (result?.ok === true) {
        sessionSelection = normalizeSelection(result.session?.modelSelection)
        sessionId = typeof result.session?.id === 'string' ? result.session.id : sessionId
        errorText = null
        closePanel(true)
      } else {
        errorText = t('ai.model.save-failed', {
          message:
            typeof result?.error === 'string' && result.error !== ''
              ? result.error
              : t('ai.model.save-failed-unknown'),
        })
        renderPanel(null)
        trigger.focus?.()
      }
    } catch (error) {
      if (destroyed || seq !== saveSeq) return
      pending = false
      pendingSelection = undefined
      errorText = t('ai.model.save-failed', {
        message: error instanceof Error ? error.message : String(error),
      })
      renderPanel(null)
      trigger.focus?.()
    }
    refreshTrigger()
  }

  const moveFocus = (delta) => {
    const keys = Object.keys(refs).filter(
      (key) => key !== 'search' && key !== 'retry' && !refs[key]?.disabled,
    )
    if (keys.length === 0) return
    const active = doc.activeElement
    const currentKey = keys.find((key) => refs[key] === active)
    const currentIndex = currentKey === undefined ? -1 : keys.indexOf(currentKey)
    const nextIndex =
      currentIndex < 0
        ? delta > 0
          ? 0
          : keys.length - 1
        : (currentIndex + delta + keys.length) % keys.length
    focusKey = keys[nextIndex]
    focusTarget(focusKey)
  }

  const onPanelKeyDown = (event) => {
    if (!open) return
    const target = event?.target
    const key = event?.key
    const isSearch = refs['search'] !== undefined && target === refs['search']
    if (key === 'Escape' || (key === 'Tab' && event.shiftKey === true)) {
      event.preventDefault?.()
      event.stopPropagation?.()
      if (pane === 'root') {
        closePanel(true)
      } else {
        const returnKey = pane === 'model' ? 'root-model' : 'root-effort'
        pane = 'root'
        query = ''
        highlight = -1
        errorText = null
        renderPanel(returnKey)
      }
      return
    }
    if (key === 'Tab' && event.shiftKey !== true) {
      if (isSearch) {
        event.preventDefault?.()
        event.stopPropagation?.()
        const active =
          activeModelIndex >= 0 && activeModelIndex < visibleModels.length
            ? activeModelIndex
            : visibleModels.length > 0
              ? 0
              : -1
        if (active >= 0) chooseModel(visibleModels[active].id)
        return
      }
      const keyOfTarget = Object.keys(refs).find((candidate) => refs[candidate] === target)
      if (keyOfTarget !== undefined && (keyOfTarget.startsWith('model:') || keyOfTarget.startsWith('effort:'))) {
        // DSH 用 Tab 确认当前聚焦项；Shift+Tab 走上面的返回/关闭。
        event.preventDefault?.()
        event.stopPropagation?.()
        if (typeof target?.click === 'function') target.click()
        else if (typeof target?.dispatch === 'function') target.dispatch('click')
        return
      }
    }
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (isSearch && pane === 'model') {
        if (visibleModels.length === 0) return
        event.preventDefault?.()
        const current =
          activeModelIndex >= 0 && activeModelIndex < visibleModels.length ? activeModelIndex : 0
        const next =
          key === 'ArrowDown'
            ? (current + 1) % visibleModels.length
            : (current - 1 + visibleModels.length) % visibleModels.length
        highlight = next
        updateModelList()
        return
      }
      event.preventDefault?.()
      moveFocus(key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (key === 'Home' || key === 'End') {
      if (isSearch && pane === 'model' && visibleModels.length > 0) {
        event.preventDefault?.()
        highlight = key === 'Home' ? 0 : visibleModels.length - 1
        updateModelList()
        return
      }
      const keys = Object.keys(refs).filter(
        (candidate) => candidate !== 'search' && candidate !== 'retry' && !refs[candidate]?.disabled,
      )
      if (keys.length === 0) return
      event.preventDefault?.()
      focusTarget(keys[key === 'Home' ? 0 : keys.length - 1])
      return
    }
    if (key === 'Enter' && isSearch && pane === 'model') {
      if (visibleModels.length === 0) return
      event.preventDefault?.()
      const active =
        activeModelIndex >= 0 && activeModelIndex < visibleModels.length ? activeModelIndex : 0
      chooseModel(visibleModels[active].id)
    }
  }

  const chooseModel = (modelId) => {
    if (pending) return
    const info = currentInfo()
    if (info.selection !== null && info.selection.model === modelId) {
      closePanel(true)
      return
    }
    void persistSelection({
      provider: status?.provider ?? info.selection?.provider ?? '',
      model: modelId,
    })
  }

  trigger.addEventListener('click', () => {
    if (trigger.disabled || pending) return
    if (open) closePanel(false)
    else openPanel()
  })
  trigger.addEventListener('keydown', (event) => {
    if (trigger.disabled) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault?.()
      if (!open) openPanel()
    } else if (event.key === 'Escape' && open) {
      event.preventDefault?.()
      closePanel(false)
    }
  })
  // 浮层内容会在点击处理器里重绘：如果不拦住冒泡，document 上的“点外面
  // 关闭”看到的是已经从文档里摘下的旧按钮，会把它误判成外部点击。
  panel.addEventListener('click', (event) => {
    event.stopPropagation?.()
  })
  panel.addEventListener('keydown', onPanelKeyDown)

  const onDocumentClick = (event) => {
    if (!open) return
    if (pending) return
    const target = event?.target
    const path = typeof event?.composedPath === 'function' ? event.composedPath() : null
    if (Array.isArray(path) && (path.includes(panel) || path.includes(trigger))) return
    if (nodeContains(trigger, target) || nodeContains(panel, target)) return
    closePanel(false)
  }
  doc.addEventListener('click', onDocumentClick)
  const view = doc.defaultView
  const onResize = () => positionPanel()
  if (view !== null && view !== undefined && typeof view.addEventListener === 'function') {
    view.addEventListener('resize', onResize)
  }

  const setStatus = (nextStatus, nextError) => {
    if (destroyed) return
    if (nextStatus === null || nextStatus === undefined) {
      status = null
      statusError = typeof nextError === 'string' && nextError !== '' ? nextError : null
    } else if (typeof nextStatus === 'object') {
      status = nextStatus
      statusError = typeof nextError === 'string' && nextError !== '' ? nextError : null
    }
    refreshTrigger()
    const selectable =
      status !== null &&
      status.configured === true &&
      typeof status.provider === 'string' &&
      status.provider !== '' &&
      typeof status.model === 'string' &&
      status.model !== ''
    if (selectable && catalog === null && catalogState !== 'loading') {
      void loadCatalog(false)
    }
  }

  const setSession = (snapshot) => {
    if (destroyed) return
    const nextId = snapshot !== null && typeof snapshot?.id === 'string' ? snapshot.id : null
    const nextSelection = normalizeSelection(snapshot?.modelSelection)
    const sessionChanged = nextId !== sessionId
    const changed =
      sessionChanged ||
      JSON.stringify(nextSelection) !== JSON.stringify(sessionSelection)
    if (sessionChanged) {
      saveSeq += 1
      pending = false
      pendingSelection = undefined
      errorText = null
    }
    sessionId = nextId
    sessionSelection = nextSelection
    if (changed && open) closePanel(false)
    refreshTrigger()
  }

  const refreshCatalog = () => {
    if (destroyed) return
    refreshTrigger()
    if (status !== null && status.configured === true) void loadCatalog(true)
  }

  const refreshLocale = () => {
    if (destroyed) return
    refreshTrigger()
    if (open) renderPanel(focusKey)
  }

  const destroyedHandler = () => {
    destroyed = true
    open = false
    doc.removeEventListener('click', onDocumentClick)
    if (view !== null && view !== undefined && typeof view.removeEventListener === 'function') {
      view.removeEventListener('resize', onResize)
    }
    panel.remove()
    trigger.remove()
  }

  // 初始给一个可读名称，等面板 setStatus 后再按真实状态更新；避免首屏空按钮。
  refreshTrigger(false)

  return {
    trigger,
    popover: panel,
    get isOpen() {
      return open
    },
    setStatus,
    setSession,
    refreshCatalog,
    refreshLocale,
    destroy: destroyedHandler,
  }
}
