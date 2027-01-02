/**
 * 「体块」面板（ADR-0066 **M1**）：单面板三段——标高 / 体块 / 轴网。
 *
 * 面板只做三件事：
 *
 * ```text
 * 读：documentStore.readDocStore()（GET /api/geo/state）+ viewport.sceneMesh()（bodyId 列表）
 * 写：documentStore.setLevels / setBuilding / removeBuilding / setGrids（面板不自己发 HTTP）
 * 传：成功后状态经 documentStore 的订阅回流 → 面板与叠加层一起刷新
 * ```
 *
 * ## 数据角色（验收按 `data-role` 取）
 *
 * | role | 含义 |
 * |---|---|
 * | `mass-levels-list` | 标高表列表 |
 * | `mass-level-add` | 添加一层 |
 * | `mass-level-elevation` / `mass-level-height` | 每层底标高 / 层高（mm） |
 * | `mass-level-remove` | 删除该层 |
 * | `mass-building-select` | 场景 bodyId 下拉（来自 `sceneMesh()`） |
 * | `mass-building-usetype` | 业态（M0 固定词表） |
 * | `mass-building-counted` | 是否计容 |
 * | `mass-building-wwr` | 整栋窗墙比 |
 * | `mass-wwr-north` / `mass-wwr-east` / `mass-wwr-south` / `mass-wwr-west` | 按朝向窗墙比（M2） |
 * | `mass-facade-list` | 立面分段列表（M2） |
 * | `mass-facade-orientation` / `mass-facade-from` / `mass-facade-to` / `mass-facade-wwr` | 每段朝向 / 底标高 / 顶标高（mm）/ 窗墙比 |
 * | `mass-facade-add` / `mass-facade-remove` | 增删立面分段 |
 * | `mass-shape-coefficient` | 体形系数（外表面积 / 体积，1/m；M2） |
 * | `mass-building-enable-levels` | 是否参与逐层切片 |
 * | `mass-grids-x` / `mass-grids-y` | 正交轴线坐标输入（逗号/空格分隔） |
 * | `mass-grids-apply` | 应用轴网 |
 * | `mass-summary` | 摘要 |
 *
 * ## 诚实降级
 *
 * - 没有 `api.viewport` / `sceneMesh()`：顶部明确说"读不到场景体块"，体块控件
 *   禁用；标高与轴网仍可编辑并写回文档。
 * - 场景里没有体块：体块下拉写"场景没有体块（sceneMesh 为空）"，**不伪造**
 *   任何 bodyId，也不把"未标注"当成"没有单体"。
 * - 保存失败（坏 JSON / HTTP 错误 / 校验失败）把 `message` 原样显示在状态行，
 *   不静默吞掉。
 */

import { t } from './i18n.js'
import {
  BUILDING_USE_TYPES,
  DEFAULT_BUILDING_USE_TYPE,
  FACADE_ORIENTATIONS,
  WWR_ORIENTATIONS,
  shapeCoefficient,
} from './semantics/index.js'
import { parseGridValueList } from './semantics/document-store.js'
import { MASS_STYLES } from './styles.js'

/** 面板 id（带插件命名空间；宿主按它去重与定位）。 */
export const MASS_PANEL_ID = 'bio-plugin-arch-mass.panel'

/** 默认层高（mm）：新增层/第一次打底用。 */
export const DEFAULT_LEVEL_HEIGHT = 3000

/**
 * 业态标签：文档里存的是固定中文数据值，界面按当前语言显示；
 * 未识别的值原样显示，避免把用户自定义值翻译坏。
 */
const USE_TYPE_LABEL_KEYS = Object.freeze({
  '住宅': 'archmass.use-type.residential',
  '办公': 'archmass.use-type.office',
  '商业': 'archmass.use-type.commercial',
  '酒店': 'archmass.use-type.hotel',
  '配套': 'archmass.use-type.ancillary',
  '架空': 'archmass.use-type.open-ground',
  '地下': 'archmass.use-type.basement',
  '未分类': 'archmass.use-type.uncategorized',
})

export function useTypeLabel(value) {
  const key = typeof value === 'string' ? USE_TYPE_LABEL_KEYS[value] : undefined
  return key === undefined ? String(value ?? '') : t(key)
}

function createElement(doc, tagName, className, text) {
  const element = doc.createElement(tagName)
  if (className !== undefined) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

/** 数字输入解析：空串 = "未填"（`undefined`），非法数字给可读 reason。 */
export function parseNumberInput(input) {
  const text = String(input?.value ?? '').trim()
  if (text === '') return { ok: true, value: undefined }
  const value = Number(text)
  if (!Number.isFinite(value)) return { ok: false, reason: t('archmass.0-is-not-a-valid-number', { 0: text }) }
  return { ok: true, value }
}

/** 从场景网格快照里列出 bodyId（去重、保序；非字符串/空串跳过）。 */
export function bodyIdsFromSceneMesh(snapshot) {
  const meshes = Array.isArray(snapshot?.meshes) ? snapshot.meshes : []
  const ids = []
  for (const mesh of meshes) {
    const bodyId = typeof mesh?.bodyId === 'string' ? mesh.bodyId.trim() : ''
    if (bodyId === '' || ids.includes(bodyId)) continue
    ids.push(bodyId)
  }
  return ids
}

/** 下一个层 id：`L1`、`L2`……（避开已有 id）。 */
export function nextLevelId(levels) {
  const used = new Set(levels.map((level) => level.id))
  let index = levels.length + 1
  while (used.has(`L${index}`)) index += 1
  return `L${index}`
}

/**
 * 在现有层表上追加一层：底标高 = 最高层顶（没有层时 0），层高默认 3000。
 *
 * @param {ReadonlyArray<object>} levels
 * @returns {{id:string, name:string, elevation:number, height:number}}
 */
export function appendLevel(levels) {
  const list = Array.isArray(levels) ? levels : []
  const last = list.at(-1)
  const elevation =
    last !== undefined && Number.isFinite(last.elevation) && Number.isFinite(last.height)
      ? last.elevation + last.height
      : 0
  return {
    id: nextLevelId(list),
    name: `${list.length + 1}F`,
    elevation,
    height: Number.isFinite(last?.height) && last.height > 0 ? last.height : DEFAULT_LEVEL_HEIGHT,
  }
}

/**
 * 创建面板描述符。
 *
 * @param {{
 *   store: {
 *     get(): object|null,
 *     subscribe(fn: (value: object|null) => void): () => void,
 *     readDocStore(): Promise<object>,
 *     setLevels(levels: object): Promise<object>,
 *     setBuilding(bodyId: string, spec: object): Promise<object>,
 *     removeBuilding(bodyId: string): Promise<object>,
 *     setGrids(grids: object): Promise<object>,
 *   },
 *   state: ReturnType<typeof import('./mass-state.js').createMassState>,
 *   viewport?: {
 *     attached?: boolean,
 *     sceneMesh?: () => object|null,
 *     onSceneMeshChange?: (listener: (change: object) => void) => () => void,
 *   } | null,
 *   injectStylesOnce?: ((id: string, css: string) => unknown) | null,
 *   styles?: string,
 *   notify?: ((message: string, kind?: string) => void) | null,
 * }} options
 */
export function createMassPanel(options) {
  const store = options?.store
  if (store === null || typeof store !== 'object' || typeof store.get !== 'function') {
    throw new TypeError(t('archmass.createmasspanel-needs-a-document-store-instance'))
  }
  const state = options.state
  if (state === null || typeof state !== 'object' || typeof state.get !== 'function') {
    throw new TypeError(t('archmass.createmasspanel-needs-a-mass-state-instance'))
  }
  const viewport = options.viewport ?? null
  const notify = typeof options.notify === 'function' ? options.notify : null

  return {
    id: MASS_PANEL_ID,
    title: t('archmass.massing'),
    slot: 'right',
    group: 'analysis',
    order: 29,
    mount(container, panelContext) {
      void panelContext
      const doc = container?.ownerDocument ?? globalThis.document
      if (doc === null || typeof doc?.createElement !== 'function') {
        throw new TypeError(t('archmass.the-massing-panel-needs-a-dom-container'))
      }
      if (typeof options.injectStylesOnce === 'function') {
        options.injectStylesOnce(MASS_PANEL_ID, options.styles ?? MASS_STYLES)
      }

      const root = createElement(doc, 'div', 'bio-mass-panel')
      root.dataset.role = 'mass-panel'

      /** 顶部降级提示（视口缺失/未附着）。 */
      const viewportWarning = createElement(doc, 'p', 'bio-mass-warning')
      viewportWarning.dataset.role = 'mass-viewport-warning'
      viewportWarning.hidden = true
      root.append(viewportWarning)

      /** 功能区命令把用户带到哪一段。 */
      const sectionHint = createElement(doc, 'p', 'bio-mass-note')
      sectionHint.dataset.role = 'mass-active-section'
      sectionHint.hidden = true
      root.append(sectionHint)

      /** 操作结果/错误。 */
      const statusLine = createElement(doc, 'p', 'bio-mass-status')
      statusLine.dataset.role = 'mass-status'
      root.append(statusLine)

      /* ── 标高 ─────────────────────────────────────────────────── */
      const levelsSection = createElement(doc, 'section', 'bio-mass-section')
      levelsSection.dataset.section = 'levels'
      levelsSection.append(createElement(doc, 'h3', 'bio-mass-section-title', t('archmass.levels')))
      const levelsList = createElement(doc, 'ul', 'bio-mass-list')
      levelsList.dataset.role = 'mass-levels-list'
      levelsSection.append(levelsList)
      const levelNote = createElement(doc, 'p', 'bio-mass-note')
      levelNote.dataset.role = 'mass-levels-note'
      levelsSection.append(levelNote)
      const levelAddButton = createElement(doc, 'button', 'bio-mass-button', t('archmass.add-level'))
      levelAddButton.type = 'button'
      levelAddButton.dataset.role = 'mass-level-add'
      levelAddButton.disabled = false
      levelsSection.append(levelAddButton)
      root.append(levelsSection)

      /* ── 体块 ─────────────────────────────────────────────────── */
      const buildingsSection = createElement(doc, 'section', 'bio-mass-section')
      buildingsSection.dataset.section = 'buildings'
      buildingsSection.append(createElement(doc, 'h3', 'bio-mass-section-title', t('archmass.mass-annotation')))

      const buildingRow = createElement(doc, 'div', 'bio-mass-row')
      buildingRow.append(createElement(doc, 'label', 'bio-mass-label', t('archmass.massing')))
      const buildingSelect = createElement(doc, 'select', 'bio-mass-select')
      buildingSelect.dataset.role = 'mass-building-select'
      buildingRow.append(buildingSelect)
      buildingsSection.append(buildingRow)

      const buildingNote = createElement(doc, 'p', 'bio-mass-note')
      buildingNote.dataset.role = 'mass-buildings-note'
      buildingsSection.append(buildingNote)

      const useTypeRow = createElement(doc, 'div', 'bio-mass-row')
      useTypeRow.append(createElement(doc, 'label', 'bio-mass-label', t('archmass.use-type')))
      const useTypeSelect = createElement(doc, 'select', 'bio-mass-select')
      useTypeSelect.dataset.role = 'mass-building-usetype'
      for (const useType of BUILDING_USE_TYPES) {
        const option = doc.createElement('option')
        option.value = useType
        option.textContent = useTypeLabel(useType)
        useTypeSelect.append(option)
      }
      useTypeRow.append(useTypeSelect)
      buildingsSection.append(useTypeRow)

      const countedRow = createElement(doc, 'div', 'bio-mass-checkline')
      const countedInput = createElement(doc, 'input')
      countedInput.type = 'checkbox'
      countedInput.dataset.role = 'mass-building-counted'
      const countedLabel = createElement(doc, 'label', 'bio-mass-label', t('archmass.counted'))
      countedRow.append(countedInput, countedLabel)
      buildingsSection.append(countedRow)

      const wwrRow = createElement(doc, 'div', 'bio-mass-row')
      wwrRow.append(createElement(doc, 'label', 'bio-mass-label', t('archmass.window-to-wall-ratio')))
      const wwrInput = createElement(doc, 'input', 'bio-mass-input')
      wwrInput.type = 'number'
      wwrInput.dataset.role = 'mass-building-wwr'
      wwrInput.setAttribute('step', '0.05')
      wwrInput.setAttribute('min', '0')
      wwrInput.setAttribute('max', '1')
      wwrInput.title = t('archmass.0-1-leave-blank-to-omit-the-ratio-m1-stores-it')
      wwrRow.append(wwrInput)
      buildingsSection.append(wwrRow)

      const enableLevelsRow = createElement(doc, 'div', 'bio-mass-checkline')
      const enableLevelsInput = createElement(doc, 'input')
      enableLevelsInput.type = 'checkbox'
      enableLevelsInput.dataset.role = 'mass-building-enable-levels'
      const enableLevelsLabel = createElement(doc, 'label', 'bio-mass-label', t('archmass.participate-in-storey-slicing'))
      enableLevelsRow.append(enableLevelsInput, enableLevelsLabel)
      buildingsSection.append(enableLevelsRow)
      root.append(buildingsSection)

      /* ── 立面 / 窗墙比（M2） ──────────────────────────────────── */
      const facadeSection = createElement(doc, 'section', 'bio-mass-section')
      facadeSection.dataset.section = 'facades'
      facadeSection.append(createElement(doc, 'h3', 'bio-mass-section-title', t('archmass.facades-window-to-wall-ratio')))

      const facadeNote = createElement(doc, 'p', 'bio-mass-note')
      facadeNote.dataset.role = 'mass-facade-note'
      facadeSection.append(facadeNote)

      /** 当前选中体块的整栋 wwr（已有控件）之外，再来四个朝向输入。 */
      const wwrByOrientationInputs = {}
      const orientationLabels = { north: t('archmass.north'), east: t('archmass.east'), south: t('archmass.south'), west: t('archmass.west') }
      for (const orientation of WWR_ORIENTATIONS) {
        const row = createElement(doc, 'div', 'bio-mass-row')
        row.append(
          createElement(doc, 'label', 'bio-mass-label', t('archmass.0-window-to-wall-ratio', { 0: orientationLabels[orientation] })),
        )
        const input = createElement(doc, 'input', 'bio-mass-input')
        input.type = 'number'
        input.dataset.role = `mass-wwr-${orientation}`
        input.setAttribute('step', '0.05')
        input.setAttribute('min', '0')
        input.setAttribute('max', '1')
        input.title = t('archmass.0-window-to-wall-ratio-0-1-leave-blank-to-leave', { 0: orientationLabels[orientation] })
        row.append(input)
        facadeSection.append(row)
        wwrByOrientationInputs[orientation] = input
      }

      const facadeList = createElement(doc, 'ul', 'bio-mass-list')
      facadeList.dataset.role = 'mass-facade-list'
      facadeSection.append(facadeList)

      const facadeAddButton = createElement(doc, 'button', 'bio-mass-button', t('archmass.add-facade-segment'))
      facadeAddButton.type = 'button'
      facadeAddButton.dataset.role = 'mass-facade-add'
      facadeSection.append(facadeAddButton)
      root.append(facadeSection)

      /* ── 体形系数（M2） ──────────────────────────────────────── */
      const shapeSection = createElement(doc, 'section', 'bio-mass-section')
      shapeSection.dataset.section = 'shape'
      shapeSection.append(createElement(doc, 'h3', 'bio-mass-section-title', t('archmass.shape-coefficient')))
      const shapeText = createElement(doc, 'p', 'bio-mass-shape')
      shapeText.dataset.role = 'mass-shape-coefficient'
      shapeSection.append(shapeText)
      const shapeNote = createElement(doc, 'p', 'bio-mass-note')
      shapeNote.dataset.role = 'mass-shape-note'
      shapeNote.textContent =
        t('archmass.basis-shape-coefficient-exterior-surface-area')
      shapeSection.append(shapeNote)
      root.append(shapeSection)

      /* ── 轴网 ─────────────────────────────────────────────────── */
      const gridsSection = createElement(doc, 'section', 'bio-mass-section')
      gridsSection.dataset.section = 'grids'
      gridsSection.append(createElement(doc, 'h3', 'bio-mass-section-title', t('archmass.grids')))

      const gridXRow = createElement(doc, 'div', 'bio-mass-row')
      gridXRow.append(createElement(doc, 'label', 'bio-mass-label', t('archmass.x-grid-lines-mm')))
      const gridsXInput = createElement(doc, 'input', 'bio-mass-input')
      gridsXInput.type = 'text'
      gridsXInput.dataset.role = 'mass-grids-x'
      gridsXInput.placeholder = '0, 6000, 12000'
      gridXRow.append(gridsXInput)
      gridsSection.append(gridXRow)

      const gridYRow = createElement(doc, 'div', 'bio-mass-row')
      gridYRow.append(createElement(doc, 'label', 'bio-mass-label', t('archmass.y-grid-lines-mm')))
      const gridsYInput = createElement(doc, 'input', 'bio-mass-input')
      gridsYInput.type = 'text'
      gridsYInput.dataset.role = 'mass-grids-y'
      gridsYInput.placeholder = '0, 6000'
      gridYRow.append(gridsYInput)
      gridsSection.append(gridYRow)

      const gridNote = createElement(doc, 'p', 'bio-mass-note')
      gridNote.dataset.role = 'mass-grids-note'
      gridsSection.append(gridNote)

      const gridsApplyButton = createElement(doc, 'button', 'bio-mass-button', t('archmass.apply-grids'))
      gridsApplyButton.type = 'button'
      gridsApplyButton.dataset.role = 'mass-grids-apply'
      gridsSection.append(gridsApplyButton)
      root.append(gridsSection)

      /* ── 摘要 ─────────────────────────────────────────────────── */
      const summary = createElement(doc, 'p', 'bio-mass-summary')
      summary.dataset.role = 'mass-summary'
      root.append(summary)

      container.append(root)

      /* ── 渲染 ─────────────────────────────────────────────────── */

      let syncedDoc = undefined
      let syncedSceneBodies = undefined
      let syncedSelected = undefined
      let syncedSection = undefined
      let syncedFacadeDoc = undefined
      let syncedFacadeSelected = undefined
      let syncedShapeBodies = undefined
      let syncedShapeDoc = undefined

      function reportStatus(kind, message) {
        state.set({ status: { kind, message } })
      }

      function reportError(message) {
        reportStatus('error', message)
      }

      /** 拒绝写入后强制回读文档重画立面控件（状态变化不会触发立面重画）。 */
      function rerenderFacades() {
        syncedFacadeDoc = undefined
        syncedFacadeSelected = undefined
        render()
      }

      function syncViewportWarning() {
        if (viewport === null) {
          viewportWarning.hidden = false
          viewportWarning.textContent =
            t('archmass.3d-viewport-not-ready-no-api-viewport-scene') +
            t('archmass.levels-and-grids-can-still-be-edited-and')
          return
        }
        if (viewport.attached === false) {
          viewportWarning.hidden = false
          viewportWarning.textContent = t('archmass.the-3d-viewport-is-not-attached-yet-the-scene')
          return
        }
        viewportWarning.hidden = true
        viewportWarning.textContent = ''
      }

      function syncStatus(snapshot) {
        const status = snapshot.status
        statusLine.textContent = status?.message ?? ''
        statusLine.className =
          status?.kind === 'error'
            ? 'bio-mass-status is-error'
            : status?.kind === 'warn'
              ? 'bio-mass-status is-warn'
              : 'bio-mass-status'
      }

      function syncActiveSection(snapshot) {
        if (snapshot.activeSection === syncedSection) return
        syncedSection = snapshot.activeSection
        const labels = { levels: t('archmass.levels'), buildings: t('archmass.mass-annotation'), grids: t('archmass.grids') }
        const label = labels[snapshot.activeSection]
        sectionHint.hidden = label === undefined
        sectionHint.textContent = label === undefined ? '' : t('archmass.current-command-target-0', { 0: label })
        const target = sectionElements.get(snapshot.activeSection)
        if (target !== undefined && typeof target.scrollIntoView === 'function') {
          target.scrollIntoView({ block: 'nearest' })
        }
      }

      const sectionElements = new Map([
        ['levels', levelsSection],
        ['buildings', buildingsSection],
        ['grids', gridsSection],
      ])

      function syncButtons(snapshot) {
        const busy = snapshot.busy === true
        levelAddButton.disabled = busy
        gridsApplyButton.disabled = busy
        const canAnnotate = snapshot.selectedBodyId !== null && busy !== true
        useTypeSelect.disabled = !canAnnotate
        countedInput.disabled = !canAnnotate
        wwrInput.disabled = !canAnnotate
        enableLevelsInput.disabled = !canAnnotate
        facadeAddButton.disabled = !canAnnotate
        for (const orientation of WWR_ORIENTATIONS) {
          wwrByOrientationInputs[orientation].disabled = !canAnnotate
        }
      }

      /** 当前文档里的层数组（没有文档时为空数组，不凭空造层）。 */
      function levelsOf(documentSnapshot) {
        const levels = documentSnapshot?.levels?.levels
        return Array.isArray(levels) ? levels : []
      }

      function renderLevels(documentSnapshot) {
        levelsList.replaceChildren()
        const levels = levelsOf(documentSnapshot)
        for (const level of levels) {
          const item = createElement(doc, 'li', 'bio-mass-level-item')
          item.dataset.role = 'mass-level-item'
          item.dataset.levelId = level.id
          const name = createElement(doc, 'span', 'bio-mass-level-name', `${level.name}（${level.id}）`)
          name.title = t('archmass.base-elevation-0-mm-storey-height-1-mm', { 0: level.elevation, 1: level.height })
          const elevationInput = createElement(doc, 'input', 'bio-mass-input')
          elevationInput.type = 'number'
          elevationInput.dataset.role = 'mass-level-elevation'
          elevationInput.dataset.levelId = level.id
          elevationInput.setAttribute('step', '100')
          elevationInput.title = t('archmass.level-base-elevation-mm-may-be-negative')
          elevationInput.value = String(level.elevation)
          const heightInput = createElement(doc, 'input', 'bio-mass-input')
          heightInput.type = 'number'
          heightInput.dataset.role = 'mass-level-height'
          heightInput.dataset.levelId = level.id
          heightInput.setAttribute('step', '100')
          heightInput.title = t('archmass.storey-height-mm-must-be-0')
          heightInput.value = String(level.height)
          const removeButton = createElement(doc, 'button', 'bio-mass-button', t('archmass.delete'))
          removeButton.type = 'button'
          removeButton.dataset.role = 'mass-level-remove'
          removeButton.dataset.levelId = level.id
          elevationInput.addEventListener('change', () => {
            void updateLevel(level.id, { elevation: elevationInput })
          })
          heightInput.addEventListener('change', () => {
            void updateLevel(level.id, { height: heightInput })
          })
          removeButton.addEventListener('click', () => void removeLevel(level.id))
          item.append(name, elevationInput, heightInput, removeButton)
          levelsList.append(item)
        }
        levelNote.textContent =
          levels.length === 0
            ? t('archmass.the-document-has-no-level-table-click-add-level')
            : t('archmass.0-levels-base-elevation-and-storey-height-are', { 0: levels.length })
      }

      function renderGrids(documentSnapshot) {
        const grids = documentSnapshot?.grids
        gridsXInput.value = Array.isArray(grids?.x?.values) ? grids.x.values.join(', ') : ''
        gridsYInput.value = Array.isArray(grids?.y?.values) ? grids.y.values.join(', ') : ''
        const xCount = Array.isArray(grids?.x?.values) ? grids.x.values.length : 0
        const yCount = Array.isArray(grids?.y?.values) ? grids.y.values.length : 0
        const labels = grids?.labels
        const labelText =
          labels !== undefined && (labels.x !== undefined || labels.y !== undefined)
            ? t('archmass.grid-labels-x-0-y-1', { 0: labels.x ?? '—', 1: labels.y ?? '—' })
            : ''
        gridNote.textContent =
          xCount + yCount === 0
            ? t('archmass.no-grid-lines-yet-enter-x-y-coordinates-comma')
            : t('archmass.0-x-1-y-grid-lines-2-drawn-clipped-to-the-scene', { 0: xCount, 1: yCount, 2: labelText })
      }

      function renderBuildings(documentSnapshot) {
        const snapshot = state.get()
        const bodies = Array.isArray(snapshot.sceneBodies) ? snapshot.sceneBodies : []
        const specs =
          documentSnapshot !== null && typeof documentSnapshot?.buildings === 'object'
            ? documentSnapshot.buildings
            : {}

        const previous = buildingSelect.value
        buildingSelect.replaceChildren()
        const placeholder = doc.createElement('option')
        placeholder.value = ''
        placeholder.textContent =
          bodies.length === 0 ? t('archmass.no-bodies-in-the-scene') : t('archmass.choose-a-body')
        buildingSelect.append(placeholder)
        for (const bodyId of bodies) {
          const option = doc.createElement('option')
          option.value = bodyId
          const spec = specs?.[bodyId]
          option.textContent =
            spec !== undefined
              ? `${bodyId} · ${useTypeLabel(spec.useType ?? DEFAULT_BUILDING_USE_TYPE)}`
              : t('archmass.0-unannotated', { 0: bodyId })
          buildingSelect.append(option)
        }

        const selected =
          typeof snapshot.selectedBodyId === 'string' && bodies.includes(snapshot.selectedBodyId)
            ? snapshot.selectedBodyId
            : null
        buildingSelect.value = selected ?? previous ?? ''
        buildingSelect.disabled = bodies.length === 0
        // 选中的 body 本轮被删掉/还没选：清掉选择，避免把语义写到不存在的体块上。
        if (selected === null && snapshot.selectedBodyId !== null) {
          state.set({ selectedBodyId: null })
        }

        if (viewport === null) {
          buildingNote.textContent =
            t('archmass.3d-viewport-not-ready-no-api-viewport-scenemesh')
        } else if (snapshot.sceneBodiesNote !== null && snapshot.sceneBodiesNote !== undefined) {
          buildingNote.textContent = snapshot.sceneBodiesNote
        } else if (bodies.length === 0) {
          buildingNote.textContent = t('archmass.the-scene-has-no-bodies-scenemesh-is-empty')
        } else if (selected === null) {
          buildingNote.textContent = t('archmass.the-scene-has-0-bodies-choose-one-to-set-use', { 0: bodies.length })
        } else {
          const spec = specs?.[selected]
          buildingNote.textContent =
            spec === undefined
              ? t('archmass.body-0-is-not-annotated-yet-changing-any-field', { 0: selected })
              : t('archmass.body-0-is-annotated-changing-any-field-writes', { 0: selected })
        }

        const spec = selected === null ? undefined : specs?.[selected]
        useTypeSelect.value =
          typeof spec?.useType === 'string' ? spec.useType : DEFAULT_BUILDING_USE_TYPE
        countedInput.checked = spec?.counted !== false
        enableLevelsInput.checked = spec?.enableLevels !== false
        wwrInput.value =
          typeof spec?.wwr === 'number' && Number.isFinite(spec.wwr) ? String(spec.wwr) : ''
      }

      /** 当前选中体块的 spec（没选 / 没标注 → undefined）。 */
      function selectedSpec(documentSnapshot) {
        const bodyId = state.get().selectedBodyId
        if (typeof bodyId !== 'string' || bodyId === '') return { bodyId: null, spec: undefined }
        const spec =
          documentSnapshot !== null && typeof documentSnapshot?.buildings === 'object'
            ? documentSnapshot.buildings[bodyId]
            : undefined
        return { bodyId, spec }
      }

      /** 场景 bodyId 的网格高度（mm）；读不到返回 null（不猜）。 */
      function bodyHeightOf(bodyId) {
        if (viewport === null || typeof viewport.sceneMesh !== 'function') return null
        let snapshot
        try {
          snapshot = viewport.sceneMesh()
        } catch {
          return null
        }
        const meshes = Array.isArray(snapshot?.meshes) ? snapshot.meshes : []
        const scale = snapshot?.lengthUnit === 'm' ? 1000 : 1
        for (const mesh of meshes) {
          if (typeof mesh?.bodyId !== 'string' || mesh.bodyId.trim() !== bodyId) continue
          const positions = mesh.positions
          if (positions === null || positions === undefined || typeof positions.length !== 'number') {
            return null
          }
          let minZ = Infinity
          let maxZ = -Infinity
          for (let index = 2; index < positions.length; index += 3) {
            const z = Number(positions[index]) * scale
            if (!Number.isFinite(z)) return null
            if (z < minZ) minZ = z
            if (z > maxZ) maxZ = z
          }
          if (!Number.isFinite(minZ) || !Number.isFinite(maxZ)) return null
          return maxZ - minZ
        }
        return null
      }

      /** 在给定朝向上找一个 [0, height] 内不与已有分段重叠的默认区间。 */
      function nextFacadeDefault(facades, height) {
        for (const orientation of FACADE_ORIENTATIONS) {
          const list = facades
            .filter((facade) => facade.orientation === orientation)
            .slice()
            .sort((left, right) => left.from - right.from)
          let cursor = 0
          for (const facade of list) {
            if (facade.from - cursor >= 1) {
              return { orientation, from: cursor, to: Math.min(facade.from, height) }
            }
            cursor = Math.max(cursor, facade.to)
            if (cursor >= height) break
          }
          if (height - cursor >= 1) return { orientation, from: cursor, to: height }
        }
        return null
      }

      function readFacadeRow(controls) {
        const from = parseNumberInput(controls.from)
        if (!from.ok) return { ok: false, reason: t('archmass.base-elevation-0', { 0: from.reason }) }
        const to = parseNumberInput(controls.to)
        if (!to.ok) return { ok: false, reason: t('archmass.top-elevation-0', { 0: to.reason }) }
        const wwr = parseNumberInput(controls.wwr)
        if (!wwr.ok) return { ok: false, reason: t('archmass.window-to-wall-ratio-0', { 0: wwr.reason }) }
        if (from.value === undefined || to.value === undefined) {
          return { ok: false, reason: t('archmass.a-facade-segment-s-base-and-top-elevations') }
        }
        if (!(from.value >= 0)) {
          return { ok: false, reason: t('archmass.base-elevation-must-be-0-got-0-mm', { 0: from.value }) }
        }
        if (!(to.value > from.value)) {
          return { ok: false, reason: t('archmass.top-elevation-must-be-greater-than-base', { 0: from.value, 1: to.value }) }
        }
        if (wwr.value === undefined || wwr.value < 0 || wwr.value > 1) {
          return { ok: false, reason: t('archmass.window-to-wall-ratio-must-be-within-0-1-got-0', { 0: String(wwr.value) }) }
        }
        return {
          ok: true,
          value: {
            orientation: String(controls.orientation.value ?? ''),
            from: from.value,
            to: to.value,
            wwr: wwr.value,
          },
        }
      }

      function renderFacades(documentSnapshot) {
        const { bodyId, spec } = selectedSpec(documentSnapshot)
        const byOrientation =
          spec !== undefined && typeof spec.wwrByOrientation === 'object' && spec.wwrByOrientation !== null
            ? spec.wwrByOrientation
            : {}
        for (const orientation of WWR_ORIENTATIONS) {
          const input = wwrByOrientationInputs[orientation]
          const value = byOrientation[orientation]
          input.value = typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
          input.disabled = bodyId === null
        }

        facadeList.replaceChildren()
        const facades = Array.isArray(spec?.facades) ? spec.facades : []
        for (let index = 0; index < facades.length; index += 1) {
          const facade = facades[index]
          const item = createElement(doc, 'li', 'bio-mass-facade-item')
          item.dataset.role = 'mass-facade-item'
          item.dataset.index = String(index)
          const orientationSelect = createElement(doc, 'select', 'bio-mass-select')
          orientationSelect.dataset.role = 'mass-facade-orientation'
          for (const candidate of FACADE_ORIENTATIONS) {
            const option = doc.createElement('option')
            option.value = candidate
            option.textContent = candidate
            orientationSelect.append(option)
          }
          orientationSelect.value = facade.orientation
          const fromInput = createElement(doc, 'input', 'bio-mass-input')
          fromInput.type = 'number'
          fromInput.dataset.role = 'mass-facade-from'
          fromInput.setAttribute('step', '100')
          fromInput.title = t('archmass.facade-segment-base-elevation-mm-0')
          fromInput.value = String(facade.from)
          const toInput = createElement(doc, 'input', 'bio-mass-input')
          toInput.type = 'number'
          toInput.dataset.role = 'mass-facade-to'
          toInput.setAttribute('step', '100')
          toInput.title = t('archmass.facade-segment-top-elevation-mm-base-elevation')
          toInput.value = String(facade.to)
          const wwrInput = createElement(doc, 'input', 'bio-mass-input')
          wwrInput.type = 'number'
          wwrInput.dataset.role = 'mass-facade-wwr'
          wwrInput.setAttribute('step', '0.05')
          wwrInput.setAttribute('min', '0')
          wwrInput.setAttribute('max', '1')
          wwrInput.title = t('archmass.window-to-wall-ratio-for-this-segment-0-1')
          wwrInput.value = String(facade.wwr)
          const removeButton = createElement(doc, 'button', 'bio-mass-button', t('archmass.delete'))
          removeButton.type = 'button'
          removeButton.dataset.role = 'mass-facade-remove'
          removeButton.dataset.index = String(index)
          const sync = () => {
            const read = readFacadeRow({
              orientation: orientationSelect,
              from: fromInput,
              to: toInput,
              wwr: wwrInput,
            })
            if (!read.ok) {
              reportError(t('archmass.facade-segment-0', { 0: read.reason }))
              rerenderFacades()
              return
            }
            void updateFacade(index, read.value)
          }
          orientationSelect.addEventListener('change', sync)
          fromInput.addEventListener('change', sync)
          toInput.addEventListener('change', sync)
          wwrInput.addEventListener('change', sync)
          removeButton.addEventListener('click', () => void removeFacade(index))
          item.append(orientationSelect, fromInput, toInput, wwrInput, removeButton)
          facadeList.append(item)
        }

        if (bodyId === null) {
          facadeNote.textContent =
            t('archmass.choose-a-body-in-mass-annotation-first-set-a')
        } else {
          const counts = WWR_ORIENTATIONS.filter((orientation) =>
            typeof byOrientation[orientation] === 'number',
          ).length
          const whole = typeof spec?.wwr === 'number' ? spec.wwr : null
          facadeNote.textContent =
            t('archmass.body-0-whole-building-window-to-wall-ratio-1', { 0: bodyId, 1: whole === null ? t('archmass.not-set') : whole }) +
            t('archmass.0-per-orientation-1-facade-segments', { 0: counts, 1: facades.length }) +
            (facades.length > 0
              ? t('archmass.facade-areas-are-classified-by-normal-angle')
              : t('archmass.click-add-facade-segment-to-append-a-default'))
        }
      }

      function renderShape(documentSnapshot) {
        void documentSnapshot
        const snapshot = state.get()
        const bodies = Array.isArray(snapshot.sceneBodies) ? snapshot.sceneBodies : []
        if (viewport === null || typeof viewport.sceneMesh !== 'function') {
          shapeText.textContent =
            t('archmass.the-shape-coefficient-needs-the-3d-viewport-api')
          return
        }
        if (bodies.length === 0) {
          shapeText.textContent = t('archmass.the-scene-has-no-bodies-no-shape-coefficient-to')
          return
        }
        let meshSnapshot
        try {
          meshSnapshot = viewport.sceneMesh()
        } catch (error) {
          shapeText.textContent = t('archmass.failed-to-read-the-scene-mesh-0', { 0: error instanceof Error ? error.message : String(error) })
          return
        }
        const meshes = Array.isArray(meshSnapshot?.meshes) ? meshSnapshot.meshes : []
        if (meshes.length === 0) {
          shapeText.textContent = t('archmass.the-viewport-has-no-mesh-scenemesh-meshes-is')
          return
        }
        const scale = meshSnapshot?.lengthUnit === 'm' ? 1000 : 1
        const parts = []
        for (const bodyId of bodies) {
          const mesh = meshes.find((candidate) => {
            const id = typeof candidate?.bodyId === 'string' ? candidate.bodyId.trim() : ''
            return id === bodyId
          })
          if (mesh === undefined) {
            parts.push(t('archmass.0-this-body-s-mesh-was-not-found-in-the-scene', { 0: bodyId }))
            continue
          }
          const positions = mesh.positions
          const indices = mesh.indices
          if (
            positions === null ||
            positions === undefined ||
            typeof positions.length !== 'number' ||
            indices === null ||
            indices === undefined
          ) {
            parts.push(t('archmass.0-the-mesh-is-missing-positions-indices', { 0: bodyId }))
            continue
          }
          const scaledPositions =
            scale === 1 ? positions : Float64Array.from(positions, (value) => Number(value) * scale)
          const result = shapeCoefficient({ positions: scaledPositions, indices })
          if (result.ok !== true) {
            parts.push(t('archmass.0-unavailable-1', { 0: bodyId, 1: result.reason }))
            continue
          }
          parts.push(
            `${bodyId}：${formatRatio(result.coefficient)} 1/m` +
              t('archmass.exterior-surface-0-m-volume-1-m', { 0: formatArea(result.surfaceAreaM2), 1: formatArea(
                result.volumeM3,
              ) }),
          )
        }
        shapeText.textContent = parts.join('；')
      }

      /** 数字读数：保留 4 位，去掉多余的 0（面板用，不是存储口径）。 */
      function formatRatio(value) {
        return Number.isFinite(value) ? String(Number(value.toFixed(4))) : '—'
      }

      function formatArea(value) {
        return Number.isFinite(value) ? value.toFixed(1) : '—'
      }

      function renderSummary(documentSnapshot) {
        const snapshot = state.get()
        const levelCount = levelsOf(documentSnapshot).length
        const buildingCount =
          documentSnapshot !== null && typeof documentSnapshot?.buildings === 'object'
            ? Object.keys(documentSnapshot.buildings).length
            : 0
        const xCount = Array.isArray(documentSnapshot?.grids?.x?.values)
          ? documentSnapshot.grids.x.values.length
          : 0
        const yCount = Array.isArray(documentSnapshot?.grids?.y?.values)
          ? documentSnapshot.grids.y.values.length
          : 0
        const bodyCount = Array.isArray(snapshot.sceneBodies) ? snapshot.sceneBodies.length : 0
        const parts = []
        if (documentSnapshot === null) {
          parts.push(t('archmass.the-document-has-no-massing-semantics-bio-arch'))
        } else {
          parts.push(
            t('archmass.0-levels-1-annotated-buildings', { 0: levelCount, 1: buildingCount }) +
              t('archmass.grids-x-0-y-1-2-scene-bodies', { 0: xCount, 1: yCount, 2: bodyCount }),
          )
        }
        if (typeof snapshot.overlayNote === 'string' && snapshot.overlayNote !== '') {
          parts.push(snapshot.overlayNote)
        }
        summary.textContent = parts.join('；')
      }

      function render() {
        const snapshot = state.get()
        syncViewportWarning()
        syncActiveSection(snapshot)
        syncStatus(snapshot)
        const documentSnapshot = store.get()
        if (documentSnapshot !== syncedDoc) {
          syncedDoc = documentSnapshot
          renderLevels(documentSnapshot)
          renderGrids(documentSnapshot)
        }
        if (snapshot.selectedBodyId !== syncedFacadeSelected || documentSnapshot !== syncedFacadeDoc) {
          syncedFacadeSelected = snapshot.selectedBodyId
          syncedFacadeDoc = documentSnapshot
          renderFacades(documentSnapshot)
        }
        if (snapshot.sceneBodies !== syncedShapeBodies || documentSnapshot !== syncedShapeDoc) {
          syncedShapeBodies = snapshot.sceneBodies
          syncedShapeDoc = documentSnapshot
          renderShape(documentSnapshot)
        }
        if (
          snapshot.sceneBodies !== syncedSceneBodies ||
          snapshot.selectedBodyId !== syncedSelected ||
          documentSnapshot !== syncedDoc
        ) {
          syncedSceneBodies = snapshot.sceneBodies
          syncedSelected = snapshot.selectedBodyId
          renderBuildings(documentSnapshot)
        }
        renderSummary(documentSnapshot)
        syncButtons(snapshot)
      }

      /* ── 读路径 ───────────────────────────────────────────────── */

      function refreshSceneBodies() {
        if (viewport === null || typeof viewport.sceneMesh !== 'function') {
          state.set({
            sceneBodies: [],
            sceneBodiesNote:
              t('archmass.3d-viewport-not-ready-no-api-viewport-scenemesh'),
          })
          return
        }
        let snapshot
        try {
          snapshot = viewport.sceneMesh()
        } catch (error) {
          state.set({
            sceneBodies: [],
            sceneBodiesNote: t('archmass.failed-to-read-the-scene-mesh-0', { 0: error instanceof Error ? error.message : String(error) }),
          })
          return
        }
        if (snapshot === null || snapshot === undefined) {
          state.set({
            sceneBodies: [],
            sceneBodiesNote: t('archmass.the-viewport-has-no-mesh-snapshot-yet-host-not'),
          })
          return
        }
        const bodies = bodyIdsFromSceneMesh(snapshot)
        state.set({
          sceneBodies: bodies,
          sceneBodiesNote:
            bodies.length === 0 ? t('archmass.the-scene-has-no-bodies-scenemesh-meshes-is') : null,
        })
      }

      async function reload() {
        const result = await store.readDocStore()
        if (!result.ok) {
          reportError(result.message ?? result.reason ?? t('archmass.failed-to-reload-the-document'))
        }
      }

      /* ── 写路径 ───────────────────────────────────────────────── */

      async function runWrite(label, write, successMessage) {
        if (state.get().busy === true) return
        state.set({ busy: true })
        let result
        try {
          result = await write()
        } catch (error) {
          state.set({
            busy: false,
            status: {
              kind: 'error',
              message: t('archmass.0-failed-1', { 0: label, 1: error instanceof Error ? error.message : String(error) }),
            },
          })
          return
        }
        if (result?.ok !== true) {
          state.set({
            busy: false,
            status: {
              kind: 'error',
              message: result?.message ?? result?.reason ?? t('archmass.0-failed', { 0: label }),
            },
          })
          return
        }
        const message =
          typeof successMessage === 'function' ? successMessage(result) : successMessage
        state.set({ busy: false, status: { kind: 'info', message } })
      }

      async function updateLevel(levelId, inputs) {
        const levels = levelsOf(store.get())
        const target = levels.find((level) => level.id === levelId)
        if (target === undefined) {
          reportError(t('archmass.level-0-was-not-found', { 0: levelId }))
          return
        }
        const patch = {}
        if (inputs.elevation !== undefined) {
          const elevation = parseNumberInput(inputs.elevation)
          if (!elevation.ok) {
            reportError(t('archmass.base-elevation-0', { 0: elevation.reason }))
            render()
            return
          }
          if (elevation.value === undefined) {
            reportError(t('archmass.base-elevation-cannot-be-empty'))
            render()
            return
          }
          patch.elevation = elevation.value
        }
        if (inputs.height !== undefined) {
          const height = parseNumberInput(inputs.height)
          if (!height.ok) {
            reportError(t('archmass.storey-height-0', { 0: height.reason }))
            render()
            return
          }
          if (height.value === undefined) {
            reportError(t('archmass.storey-height-cannot-be-empty'))
            render()
            return
          }
          if (!(height.value > 0)) {
            reportError(t('archmass.storey-height-must-be-0-got-0-mm', { 0: height.value }))
            render()
            return
          }
          patch.height = height.value
        }
        const nextLevels = levels.map((level) =>
          level.id === levelId ? { ...level, ...patch } : level,
        )
        await runWrite(
          t('archmass.save-level-table'),
          () => store.setLevels({ version: 1, levels: nextLevels }),
          t('archmass.saved-the-level-table-0-levels-one-undo', { 0: nextLevels.length }),
        )
      }

      async function addLevel() {
        const levels = levelsOf(store.get())
        const next = appendLevel(levels)
        const nextLevels = [...levels, next]
        await runWrite(
          t('archmass.add-level-2'),
          () => store.setLevels({ version: 1, levels: nextLevels }),
          t('archmass.added-0-base-elevation-1-mm-storey-height-2-mm', { 0: next.name, 1: next.elevation, 2: next.height }),
        )
      }

      async function removeLevel(levelId) {
        const levels = levelsOf(store.get())
        if (!levels.some((level) => level.id === levelId)) {
          reportError(t('archmass.level-0-was-not-found', { 0: levelId }))
          return
        }
        const nextLevels = levels.filter((level) => level.id !== levelId)
        if (nextLevels.length === 0) {
          reportError(t('archmass.keep-at-least-1-level-the-level-table-cannot-be'))
          return
        }
        await runWrite(
          t('archmass.delete-level'),
          () => store.setLevels({ version: 1, levels: nextLevels }),
          t('archmass.deleted-level-0-1-levels-left-one-undo', { 0: levelId, 1: nextLevels.length }),
        )
      }

      async function saveBuilding() {
        const bodyId = state.get().selectedBodyId
        if (typeof bodyId !== 'string' || bodyId === '') {
          reportError(t('archmass.choose-a-scene-body-in-the-massing-dropdown'))
          return
        }
        const documentSnapshot = store.get()
        const existing =
          documentSnapshot?.buildings?.[bodyId] !== undefined
            ? { ...documentSnapshot.buildings[bodyId] }
            : { version: 1 }
        const wwr = parseNumberInput(wwrInput)
        if (!wwr.ok) {
          reportError(t('archmass.window-to-wall-ratio-0', { 0: wwr.reason }))
          return
        }
        if (
          wwr.value !== undefined &&
          (wwr.value < 0 || wwr.value > 1)
        ) {
          reportError(t('archmass.window-to-wall-ratio-must-be-within-0-1-got-0-2', { 0: wwr.value }))
          return
        }
        const spec = {
          ...existing,
          version: 1,
          useType: useTypeSelect.value,
          counted: countedInput.checked === true,
          enableLevels: enableLevelsInput.checked === true,
        }
        if (wwr.value === undefined) delete spec.wwr
        else spec.wwr = wwr.value
        await runWrite(
          t('archmass.save-mass-semantics'),
          () => store.setBuilding(bodyId, spec),
          t('archmass.saved-semantics-for-body-0-use-type-1-one-undo', { 0: bodyId, 1: useTypeLabel(spec.useType) }),
        )
      }

      /** 当前选中体块的已保存 spec（副本；没有就是 `{version:1}`）。 */
      function existingSpecOf(bodyId) {
        const documentSnapshot = store.get()
        const spec = documentSnapshot?.buildings?.[bodyId]
        return spec !== null && typeof spec === 'object' ? { ...spec } : { version: 1 }
      }

      /** 写一份体块语义（统一走 document store 的读-改-写 = 一条 undo）。 */
      async function writeBuildingSpec(bodyId, spec, label, message) {
        await runWrite(label, () => store.setBuilding(bodyId, spec), message)
      }

      /** 改/删/加立面分段（M2）：一次写 = 一条 undo，重叠由 store 校验拒绝。 */
      async function updateFacade(index, patch) {
        const bodyId = state.get().selectedBodyId
        if (typeof bodyId !== 'string' || bodyId === '') {
          reportError(t('archmass.choose-a-scene-body-in-the-massing-dropdown'))
          return
        }
        const existing = existingSpecOf(bodyId)
        const facades = Array.isArray(existing.facades)
          ? existing.facades.map((facade) => ({ ...facade }))
          : []
        if (index < 0 || index >= facades.length) {
          reportError(t('archmass.facade-segment-0-was-not-found', { 0: index }))
          rerenderFacades()
          return
        }
        facades[index] = { ...facades[index], ...patch }
        // 人工面积只在原区间成立；改了朝向/区间就清掉，让下游按网格重新算（不猜）。
        delete facades[index].area
        await writeBuildingSpec(
          bodyId,
          { ...existing, version: 1, facades },
          t('archmass.save-facade-segment'),
          t('archmass.saved-facade-segments-for-body-0-1-segments-one', { 0: bodyId, 1: facades.length }),
        )
      }

      async function removeFacade(index) {
        const bodyId = state.get().selectedBodyId
        if (typeof bodyId !== 'string' || bodyId === '') {
          reportError(t('archmass.choose-a-scene-body-in-the-massing-dropdown'))
          return
        }
        const existing = existingSpecOf(bodyId)
        const facades = Array.isArray(existing.facades) ? [...existing.facades] : []
        if (index < 0 || index >= facades.length) {
          reportError(t('archmass.facade-segment-0-was-not-found', { 0: index }))
          rerenderFacades()
          return
        }
        facades.splice(index, 1)
        await writeBuildingSpec(
          bodyId,
          { ...existing, version: 1, facades },
          t('archmass.delete-facade-segment'),
          t('archmass.deleted-1-facade-segment-0-left-one-undo', { 0: facades.length }),
        )
      }

      async function addFacade() {
        const bodyId = state.get().selectedBodyId
        if (typeof bodyId !== 'string' || bodyId === '') {
          reportError(t('archmass.choose-a-scene-body-in-the-massing-dropdown'))
          return
        }
        const existing = existingSpecOf(bodyId)
        const facades = Array.isArray(existing.facades)
          ? existing.facades.map((facade) => ({ ...facade }))
          : []
        const height = bodyHeightOf(bodyId)
        const bodyHeight = height !== null && height > 0 ? height : DEFAULT_LEVEL_HEIGHT
        const next = nextFacadeDefault(facades, bodyHeight)
        if (next === null) {
          reportError(
            t('archmass.all-four-orientations-already-have-segments-in', { 0: bodyHeight }),
          )
          return
        }
        const wwr = typeof existing.wwr === 'number' ? existing.wwr : 0.4
        facades.push({ ...next, wwr })
        await writeBuildingSpec(
          bodyId,
          { ...existing, version: 1, facades },
          t('archmass.add-facade-segment-2'),
          t('archmass.added-facade-0-1-2-mm-window-to-wall-ratio-3', { 0: next.orientation, 1: next.from, 2: next.to, 3: wwr }),
        )
      }

      /** 写某个朝向的窗墙比：留空 = 删除该朝向（整块为空时删掉字段）。 */
      async function saveWwrByOrientation(orientation) {
        const bodyId = state.get().selectedBodyId
        if (typeof bodyId !== 'string' || bodyId === '') {
          reportError(t('archmass.choose-a-scene-body-in-the-massing-dropdown'))
          return
        }
        const parsed = parseNumberInput(wwrByOrientationInputs[orientation])
        if (!parsed.ok) {
          reportError(t('archmass.window-to-wall-ratio-0', { 0: parsed.reason }))
          rerenderFacades()
          return
        }
        if (
          parsed.value !== undefined &&
          (parsed.value < 0 || parsed.value > 1)
        ) {
          reportError(t('archmass.window-to-wall-ratio-must-be-within-0-1-got-0-2', { 0: parsed.value }))
          rerenderFacades()
          return
        }
        const existing = existingSpecOf(bodyId)
        const byOrientation =
          existing.wwrByOrientation !== null &&
          typeof existing.wwrByOrientation === 'object' &&
          !Array.isArray(existing.wwrByOrientation)
            ? { ...existing.wwrByOrientation }
            : {}
        if (parsed.value === undefined) delete byOrientation[orientation]
        else byOrientation[orientation] = parsed.value
        const next = { ...existing, version: 1 }
        if (Object.keys(byOrientation).length === 0) delete next.wwrByOrientation
        else next.wwrByOrientation = byOrientation
        await writeBuildingSpec(
          bodyId,
          next,
          t('archmass.save-orientation-window-to-wall-ratio'),
          t('archmass.saved-0-window-to-wall-ratio-1-one-undo', { 0: orientation, 1: parsed.value === undefined ? t('archmass.cleared') : ` ${parsed.value}` }),
        )
      }

      async function applyGrids() {
        const x = parseGridValueList(gridsXInput.value)
        if (!x.ok) {
          reportError(t('archmass.x-grid-lines-0', { 0: x.reason }))
          return
        }
        const y = parseGridValueList(gridsYInput.value)
        if (!y.ok) {
          reportError(t('archmass.y-grid-lines-0', { 0: y.reason }))
          return
        }
        const documentSnapshot = store.get()
        const labels =
          documentSnapshot?.grids?.labels !== undefined ? documentSnapshot.grids.labels : {}
        await runWrite(
          t('archmass.save-grids'),
          () =>
            store.setGrids({
              x: { values: x.values },
              y: { values: y.values },
              labels,
            }),
          t('archmass.saved-grids-0-x-1-y-lines-one-undo', { 0: x.values.length, 1: y.values.length }),
        )
      }

      /* ── 事件接线 ─────────────────────────────────────────────── */

      levelAddButton.addEventListener('click', () => void addLevel())
      gridsApplyButton.addEventListener('click', () => void applyGrids())
      buildingSelect.addEventListener('change', () => {
        const value = String(buildingSelect.value ?? '').trim()
        state.set({ selectedBodyId: value === '' ? null : value })
        render()
      })
      useTypeSelect.addEventListener('change', () => void saveBuilding())
      countedInput.addEventListener('change', () => void saveBuilding())
      wwrInput.addEventListener('change', () => void saveBuilding())
      enableLevelsInput.addEventListener('change', () => void saveBuilding())
      facadeAddButton.addEventListener('click', () => void addFacade())
      for (const orientation of WWR_ORIENTATIONS) {
        wwrByOrientationInputs[orientation].addEventListener('change', () =>
          void saveWwrByOrientation(orientation),
        )
      }

      const offStore = store.subscribe(() => render())
      const offState = state.subscribe(() => render())
      let offScene = null
      if (viewport !== null && typeof viewport.onSceneMeshChange === 'function') {
        offScene = viewport.onSceneMeshChange(() => {
          refreshSceneBodies()
          render()
        })
      }

      refreshSceneBodies()
      render()
      void reload()

      return () => {
        offStore()
        offState()
        if (typeof offScene === 'function') offScene()
        root.remove()
      }
    },
  }
}

/* 面板用的轴网解析放在语义层（document-store.js）；重新导出便于测试/调用。 */
export { parseGridValueList }
