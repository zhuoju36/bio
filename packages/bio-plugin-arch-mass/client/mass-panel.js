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
  if (!Number.isFinite(value)) return { ok: false, reason: `「${text}」不是有效数字` }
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
    throw new TypeError('createMassPanel 需要 document store 实例。')
  }
  const state = options.state
  if (state === null || typeof state !== 'object' || typeof state.get !== 'function') {
    throw new TypeError('createMassPanel 需要 mass-state 实例。')
  }
  const viewport = options.viewport ?? null
  const notify = typeof options.notify === 'function' ? options.notify : null

  return {
    id: MASS_PANEL_ID,
    title: '体块',
    slot: 'right',
    group: 'analysis',
    order: 29,
    mount(container, panelContext) {
      void panelContext
      const doc = container?.ownerDocument ?? globalThis.document
      if (doc === null || typeof doc?.createElement !== 'function') {
        throw new TypeError('体块面板需要 DOM 容器（container.ownerDocument）。')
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
      levelsSection.append(createElement(doc, 'h3', 'bio-mass-section-title', '标高'))
      const levelsList = createElement(doc, 'ul', 'bio-mass-list')
      levelsList.dataset.role = 'mass-levels-list'
      levelsSection.append(levelsList)
      const levelNote = createElement(doc, 'p', 'bio-mass-note')
      levelNote.dataset.role = 'mass-levels-note'
      levelsSection.append(levelNote)
      const levelAddButton = createElement(doc, 'button', 'bio-mass-button', '添加层')
      levelAddButton.type = 'button'
      levelAddButton.dataset.role = 'mass-level-add'
      levelAddButton.disabled = false
      levelsSection.append(levelAddButton)
      root.append(levelsSection)

      /* ── 体块 ─────────────────────────────────────────────────── */
      const buildingsSection = createElement(doc, 'section', 'bio-mass-section')
      buildingsSection.dataset.section = 'buildings'
      buildingsSection.append(createElement(doc, 'h3', 'bio-mass-section-title', '体块标注'))

      const buildingRow = createElement(doc, 'div', 'bio-mass-row')
      buildingRow.append(createElement(doc, 'label', 'bio-mass-label', '体块'))
      const buildingSelect = createElement(doc, 'select', 'bio-mass-select')
      buildingSelect.dataset.role = 'mass-building-select'
      buildingRow.append(buildingSelect)
      buildingsSection.append(buildingRow)

      const buildingNote = createElement(doc, 'p', 'bio-mass-note')
      buildingNote.dataset.role = 'mass-buildings-note'
      buildingsSection.append(buildingNote)

      const useTypeRow = createElement(doc, 'div', 'bio-mass-row')
      useTypeRow.append(createElement(doc, 'label', 'bio-mass-label', '业态'))
      const useTypeSelect = createElement(doc, 'select', 'bio-mass-select')
      useTypeSelect.dataset.role = 'mass-building-usetype'
      for (const useType of BUILDING_USE_TYPES) {
        const option = doc.createElement('option')
        option.value = useType
        option.textContent = useType
        useTypeSelect.append(option)
      }
      useTypeRow.append(useTypeSelect)
      buildingsSection.append(useTypeRow)

      const countedRow = createElement(doc, 'div', 'bio-mass-checkline')
      const countedInput = createElement(doc, 'input')
      countedInput.type = 'checkbox'
      countedInput.dataset.role = 'mass-building-counted'
      const countedLabel = createElement(doc, 'label', 'bio-mass-label', '计容')
      countedRow.append(countedInput, countedLabel)
      buildingsSection.append(countedRow)

      const wwrRow = createElement(doc, 'div', 'bio-mass-row')
      wwrRow.append(createElement(doc, 'label', 'bio-mass-label', '窗墙比'))
      const wwrInput = createElement(doc, 'input', 'bio-mass-input')
      wwrInput.type = 'number'
      wwrInput.dataset.role = 'mass-building-wwr'
      wwrInput.setAttribute('step', '0.05')
      wwrInput.setAttribute('min', '0')
      wwrInput.setAttribute('max', '1')
      wwrInput.title = '0–1；留空 = 不写窗墙比（M1 只存不联动分析）'
      wwrRow.append(wwrInput)
      buildingsSection.append(wwrRow)

      const enableLevelsRow = createElement(doc, 'div', 'bio-mass-checkline')
      const enableLevelsInput = createElement(doc, 'input')
      enableLevelsInput.type = 'checkbox'
      enableLevelsInput.dataset.role = 'mass-building-enable-levels'
      const enableLevelsLabel = createElement(doc, 'label', 'bio-mass-label', '参与逐层切片')
      enableLevelsRow.append(enableLevelsInput, enableLevelsLabel)
      buildingsSection.append(enableLevelsRow)
      root.append(buildingsSection)

      /* ── 立面 / 窗墙比（M2） ──────────────────────────────────── */
      const facadeSection = createElement(doc, 'section', 'bio-mass-section')
      facadeSection.dataset.section = 'facades'
      facadeSection.append(createElement(doc, 'h3', 'bio-mass-section-title', '立面 / 窗墙比'))

      const facadeNote = createElement(doc, 'p', 'bio-mass-note')
      facadeNote.dataset.role = 'mass-facade-note'
      facadeSection.append(facadeNote)

      /** 当前选中体块的整栋 wwr（已有控件）之外，再来四个朝向输入。 */
      const wwrByOrientationInputs = {}
      const orientationLabels = { north: '北', east: '东', south: '南', west: '西' }
      for (const orientation of WWR_ORIENTATIONS) {
        const row = createElement(doc, 'div', 'bio-mass-row')
        row.append(
          createElement(doc, 'label', 'bio-mass-label', `${orientationLabels[orientation]}向窗墙比`),
        )
        const input = createElement(doc, 'input', 'bio-mass-input')
        input.type = 'number'
        input.dataset.role = `mass-wwr-${orientation}`
        input.setAttribute('step', '0.05')
        input.setAttribute('min', '0')
        input.setAttribute('max', '1')
        input.title = `${orientationLabels[orientation]}向窗墙比（0–1）；留空 = 不单独设置该朝向`
        row.append(input)
        facadeSection.append(row)
        wwrByOrientationInputs[orientation] = input
      }

      const facadeList = createElement(doc, 'ul', 'bio-mass-list')
      facadeList.dataset.role = 'mass-facade-list'
      facadeSection.append(facadeList)

      const facadeAddButton = createElement(doc, 'button', 'bio-mass-button', '添加立面段')
      facadeAddButton.type = 'button'
      facadeAddButton.dataset.role = 'mass-facade-add'
      facadeSection.append(facadeAddButton)
      root.append(facadeSection)

      /* ── 体形系数（M2） ──────────────────────────────────────── */
      const shapeSection = createElement(doc, 'section', 'bio-mass-section')
      shapeSection.dataset.section = 'shape'
      shapeSection.append(createElement(doc, 'h3', 'bio-mass-section-title', '体形系数'))
      const shapeText = createElement(doc, 'p', 'bio-mass-shape')
      shapeText.dataset.role = 'mass-shape-coefficient'
      shapeSection.append(shapeText)
      const shapeNote = createElement(doc, 'p', 'bio-mass-note')
      shapeNote.dataset.role = 'mass-shape-note'
      shapeNote.textContent =
        '口径：体形系数 = 外表面积 / 体积（1/m）；只对闭合、外向绕序的体块有效，未闭合明确失败。'
      shapeSection.append(shapeNote)
      root.append(shapeSection)

      /* ── 轴网 ─────────────────────────────────────────────────── */
      const gridsSection = createElement(doc, 'section', 'bio-mass-section')
      gridsSection.dataset.section = 'grids'
      gridsSection.append(createElement(doc, 'h3', 'bio-mass-section-title', '轴网'))

      const gridXRow = createElement(doc, 'div', 'bio-mass-row')
      gridXRow.append(createElement(doc, 'label', 'bio-mass-label', 'X 轴线（mm）'))
      const gridsXInput = createElement(doc, 'input', 'bio-mass-input')
      gridsXInput.type = 'text'
      gridsXInput.dataset.role = 'mass-grids-x'
      gridsXInput.placeholder = '0, 6000, 12000'
      gridXRow.append(gridsXInput)
      gridsSection.append(gridXRow)

      const gridYRow = createElement(doc, 'div', 'bio-mass-row')
      gridYRow.append(createElement(doc, 'label', 'bio-mass-label', 'Y 轴线（mm）'))
      const gridsYInput = createElement(doc, 'input', 'bio-mass-input')
      gridsYInput.type = 'text'
      gridsYInput.dataset.role = 'mass-grids-y'
      gridsYInput.placeholder = '0, 6000'
      gridYRow.append(gridsYInput)
      gridsSection.append(gridYRow)

      const gridNote = createElement(doc, 'p', 'bio-mass-note')
      gridNote.dataset.role = 'mass-grids-note'
      gridsSection.append(gridNote)

      const gridsApplyButton = createElement(doc, 'button', 'bio-mass-button', '应用轴网')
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
            '三维视口未就绪（没有 api.viewport）：读不到场景体块，体块控件不可用；' +
            '标高与轴网仍可编辑并写回文档。'
          return
        }
        if (viewport.attached === false) {
          viewportWarning.hidden = false
          viewportWarning.textContent = '三维视口尚未附着宿主：场景体块列表要等视口就绪后才出现。'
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
        const labels = { levels: '标高', buildings: '体块标注', grids: '轴网' }
        const label = labels[snapshot.activeSection]
        sectionHint.hidden = label === undefined
        sectionHint.textContent = label === undefined ? '' : `当前命令目标：${label}`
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
          name.title = `底标高 ${level.elevation} mm · 层高 ${level.height} mm`
          const elevationInput = createElement(doc, 'input', 'bio-mass-input')
          elevationInput.type = 'number'
          elevationInput.dataset.role = 'mass-level-elevation'
          elevationInput.dataset.levelId = level.id
          elevationInput.setAttribute('step', '100')
          elevationInput.title = '层底标高（mm，可为负）'
          elevationInput.value = String(level.elevation)
          const heightInput = createElement(doc, 'input', 'bio-mass-input')
          heightInput.type = 'number'
          heightInput.dataset.role = 'mass-level-height'
          heightInput.dataset.levelId = level.id
          heightInput.setAttribute('step', '100')
          heightInput.title = '层高（mm，必须 > 0）'
          heightInput.value = String(level.height)
          const removeButton = createElement(doc, 'button', 'bio-mass-button', '删除')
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
            ? '文档还没有标高表：点「添加层」创建（保存后写入文档，一条 undo）。'
            : `${levels.length} 层，底标高/层高单位 mm；改完即保存（一次写 = 一条 undo）。`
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
            ? `；轴号 X ${labels.x ?? '—'} / Y ${labels.y ?? '—'}`
            : ''
        gridNote.textContent =
          xCount + yCount === 0
            ? '还没有轴线：输入 X / Y 坐标（逗号或空格分隔）后点「应用轴网」。'
            : `X ${xCount} 条 / Y ${yCount} 条轴线${labelText}；视口里按场景包围盒截断绘制。`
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
          bodies.length === 0 ? '（场景没有体块）' : '（选择一个体块）'
        buildingSelect.append(placeholder)
        for (const bodyId of bodies) {
          const option = doc.createElement('option')
          option.value = bodyId
          const spec = specs?.[bodyId]
          option.textContent =
            spec !== undefined
              ? `${bodyId} · ${spec.useType ?? DEFAULT_BUILDING_USE_TYPE}`
              : `${bodyId} · 未标注`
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
            '三维视口未就绪（没有 api.viewport.sceneMesh）：读不到场景体块，不能标注。'
        } else if (snapshot.sceneBodiesNote !== null && snapshot.sceneBodiesNote !== undefined) {
          buildingNote.textContent = snapshot.sceneBodiesNote
        } else if (bodies.length === 0) {
          buildingNote.textContent = '场景没有体块（sceneMesh 为空）：先在三维 CAD 里拉一个体块。'
        } else if (selected === null) {
          buildingNote.textContent = `场景有 ${bodies.length} 个体块：选一个后设置业态/计容/窗墙比。`
        } else {
          const spec = specs?.[selected]
          buildingNote.textContent =
            spec === undefined
              ? `体块 ${selected} 还没有标注：修改任意字段即写入文档。`
              : `体块 ${selected} 已标注：修改任意字段即写入文档（一条 undo）。`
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
        if (!from.ok) return { ok: false, reason: `底标高${from.reason}` }
        const to = parseNumberInput(controls.to)
        if (!to.ok) return { ok: false, reason: `顶标高${to.reason}` }
        const wwr = parseNumberInput(controls.wwr)
        if (!wwr.ok) return { ok: false, reason: `窗墙比${wwr.reason}` }
        if (from.value === undefined || to.value === undefined) {
          return { ok: false, reason: '立面分段的底标高 / 顶标高不能为空' }
        }
        if (!(from.value >= 0)) {
          return { ok: false, reason: `底标高必须 ≥ 0（收到 ${from.value} mm）` }
        }
        if (!(to.value > from.value)) {
          return { ok: false, reason: `顶标高必须大于底标高（收到 ${from.value} → ${to.value} mm）` }
        }
        if (wwr.value === undefined || wwr.value < 0 || wwr.value > 1) {
          return { ok: false, reason: `窗墙比必须在 0–1 内（收到 ${String(wwr.value)}）` }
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
          fromInput.title = '立面分段底标高（mm，≥ 0）'
          fromInput.value = String(facade.from)
          const toInput = createElement(doc, 'input', 'bio-mass-input')
          toInput.type = 'number'
          toInput.dataset.role = 'mass-facade-to'
          toInput.setAttribute('step', '100')
          toInput.title = '立面分段顶标高（mm，> 底标高）'
          toInput.value = String(facade.to)
          const wwrInput = createElement(doc, 'input', 'bio-mass-input')
          wwrInput.type = 'number'
          wwrInput.dataset.role = 'mass-facade-wwr'
          wwrInput.setAttribute('step', '0.05')
          wwrInput.setAttribute('min', '0')
          wwrInput.setAttribute('max', '1')
          wwrInput.title = '该分段窗墙比（0–1）'
          wwrInput.value = String(facade.wwr)
          const removeButton = createElement(doc, 'button', 'bio-mass-button', '删除')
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
              reportError(`立面分段${read.reason}`)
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
            '先在「体块标注」里选一个体块：可设整栋 / 按朝向窗墙比，或按标高区间增删立面分段。'
        } else {
          const counts = WWR_ORIENTATIONS.filter((orientation) =>
            typeof byOrientation[orientation] === 'number',
          ).length
          const whole = typeof spec?.wwr === 'number' ? spec.wwr : null
          facadeNote.textContent =
            `体块 ${bodyId}：整栋窗墙比 ${whole === null ? '未设置' : whole} · ` +
            `按朝向 ${counts} 个 · 立面分段 ${facades.length} 段` +
            (facades.length > 0
              ? '；立面面积按法向分类（法向与朝向夹角 < 45°）计算，单位 mm 区间。'
              : '；点「添加立面段」按体块高度补一段默认区间。')
        }
      }

      function renderShape(documentSnapshot) {
        void documentSnapshot
        const snapshot = state.get()
        const bodies = Array.isArray(snapshot.sceneBodies) ? snapshot.sceneBodies : []
        if (viewport === null || typeof viewport.sceneMesh !== 'function') {
          shapeText.textContent =
            '体形系数需要三维视口（api.viewport.sceneMesh）：当前读不到网格，不显示 0 值。'
          return
        }
        if (bodies.length === 0) {
          shapeText.textContent = '场景没有体块：没有可计算的体形系数。'
          return
        }
        let meshSnapshot
        try {
          meshSnapshot = viewport.sceneMesh()
        } catch (error) {
          shapeText.textContent = `读取场景网格失败：${
            error instanceof Error ? error.message : String(error)
          }`
          return
        }
        const meshes = Array.isArray(meshSnapshot?.meshes) ? meshSnapshot.meshes : []
        if (meshes.length === 0) {
          shapeText.textContent = '视口没有网格（sceneMesh().meshes 为空）：不显示 0 值。'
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
            parts.push(`${bodyId}：场景里找不到这个体块的网格`)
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
            parts.push(`${bodyId}：网格缺少 positions / indices`)
            continue
          }
          const scaledPositions =
            scale === 1 ? positions : Float64Array.from(positions, (value) => Number(value) * scale)
          const result = shapeCoefficient({ positions: scaledPositions, indices })
          if (result.ok !== true) {
            parts.push(`${bodyId}：不可用——${result.reason}`)
            continue
          }
          parts.push(
            `${bodyId}：${formatRatio(result.coefficient)} 1/m` +
              `（外表面积 ${formatArea(result.surfaceAreaM2)} m² / 体积 ${formatArea(
                result.volumeM3,
              )} m³）`,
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
          parts.push('文档还没有体块语义（bio.arch-mass.doc.v1）：保存任意一项后创建。')
        } else {
          parts.push(
            `标高 ${levelCount} 层 · 已标注单体 ${buildingCount} 个 · ` +
              `轴网 X ${xCount} / Y ${yCount} · 场景体块 ${bodyCount} 个`,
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
              '三维视口未就绪（没有 api.viewport.sceneMesh）：读不到场景体块，不能标注。',
          })
          return
        }
        let snapshot
        try {
          snapshot = viewport.sceneMesh()
        } catch (error) {
          state.set({
            sceneBodies: [],
            sceneBodiesNote: `读取场景网格失败：${
              error instanceof Error ? error.message : String(error)
            }`,
          })
          return
        }
        if (snapshot === null || snapshot === undefined) {
          state.set({
            sceneBodies: [],
            sceneBodiesNote: '视口还没有网格快照（宿主尚未附着或场景未加载）：读不到体块。',
          })
          return
        }
        const bodies = bodyIdsFromSceneMesh(snapshot)
        state.set({
          sceneBodies: bodies,
          sceneBodiesNote:
            bodies.length === 0 ? '场景没有体块（sceneMesh().meshes 为空）。' : null,
        })
      }

      async function reload() {
        const result = await store.readDocStore()
        if (!result.ok) {
          reportError(result.message ?? result.reason ?? '重新读取文档失败')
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
              message: `${label}失败：${error instanceof Error ? error.message : String(error)}`,
            },
          })
          return
        }
        if (result?.ok !== true) {
          state.set({
            busy: false,
            status: {
              kind: 'error',
              message: result?.message ?? result?.reason ?? `${label}失败`,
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
          reportError(`找不到标高 ${levelId}`)
          return
        }
        const patch = {}
        if (inputs.elevation !== undefined) {
          const elevation = parseNumberInput(inputs.elevation)
          if (!elevation.ok) {
            reportError(`底标高${elevation.reason}`)
            render()
            return
          }
          if (elevation.value === undefined) {
            reportError('底标高不能为空')
            render()
            return
          }
          patch.elevation = elevation.value
        }
        if (inputs.height !== undefined) {
          const height = parseNumberInput(inputs.height)
          if (!height.ok) {
            reportError(`层高${height.reason}`)
            render()
            return
          }
          if (height.value === undefined) {
            reportError('层高不能为空')
            render()
            return
          }
          if (!(height.value > 0)) {
            reportError(`层高必须 > 0（收到 ${height.value} mm）`)
            render()
            return
          }
          patch.height = height.value
        }
        const nextLevels = levels.map((level) =>
          level.id === levelId ? { ...level, ...patch } : level,
        )
        await runWrite(
          '保存标高表',
          () => store.setLevels({ version: 1, levels: nextLevels }),
          `已保存标高表（${nextLevels.length} 层，一条 undo）`,
        )
      }

      async function addLevel() {
        const levels = levelsOf(store.get())
        const next = appendLevel(levels)
        const nextLevels = [...levels, next]
        await runWrite(
          '添加标高',
          () => store.setLevels({ version: 1, levels: nextLevels }),
          `已添加 ${next.name}（底标高 ${next.elevation} mm，层高 ${next.height} mm，一条 undo）`,
        )
      }

      async function removeLevel(levelId) {
        const levels = levelsOf(store.get())
        if (!levels.some((level) => level.id === levelId)) {
          reportError(`找不到标高 ${levelId}`)
          return
        }
        const nextLevels = levels.filter((level) => level.id !== levelId)
        if (nextLevels.length === 0) {
          reportError('至少保留 1 层标高：层表不能为空')
          return
        }
        await runWrite(
          '删除标高',
          () => store.setLevels({ version: 1, levels: nextLevels }),
          `已删除标高 ${levelId}（剩 ${nextLevels.length} 层，一条 undo）`,
        )
      }

      async function saveBuilding() {
        const bodyId = state.get().selectedBodyId
        if (typeof bodyId !== 'string' || bodyId === '') {
          reportError('先在「体块」下拉里选一个场景体块')
          return
        }
        const documentSnapshot = store.get()
        const existing =
          documentSnapshot?.buildings?.[bodyId] !== undefined
            ? { ...documentSnapshot.buildings[bodyId] }
            : { version: 1 }
        const wwr = parseNumberInput(wwrInput)
        if (!wwr.ok) {
          reportError(`窗墙比${wwr.reason}`)
          return
        }
        if (
          wwr.value !== undefined &&
          (wwr.value < 0 || wwr.value > 1)
        ) {
          reportError(`窗墙比必须在 0–1 内（收到 ${wwr.value}）；已拒绝写入，不钳制`)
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
          '保存体块语义',
          () => store.setBuilding(bodyId, spec),
          `已保存体块 ${bodyId} 的语义（业态 ${spec.useType}，一条 undo）`,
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
          reportError('先在「体块」下拉里选一个场景体块')
          return
        }
        const existing = existingSpecOf(bodyId)
        const facades = Array.isArray(existing.facades)
          ? existing.facades.map((facade) => ({ ...facade }))
          : []
        if (index < 0 || index >= facades.length) {
          reportError(`找不到立面分段 ${index}`)
          rerenderFacades()
          return
        }
        facades[index] = { ...facades[index], ...patch }
        // 人工面积只在原区间成立；改了朝向/区间就清掉，让下游按网格重新算（不猜）。
        delete facades[index].area
        await writeBuildingSpec(
          bodyId,
          { ...existing, version: 1, facades },
          '保存立面分段',
          `已保存体块 ${bodyId} 的立面分段（${facades.length} 段，一条 undo）`,
        )
      }

      async function removeFacade(index) {
        const bodyId = state.get().selectedBodyId
        if (typeof bodyId !== 'string' || bodyId === '') {
          reportError('先在「体块」下拉里选一个场景体块')
          return
        }
        const existing = existingSpecOf(bodyId)
        const facades = Array.isArray(existing.facades) ? [...existing.facades] : []
        if (index < 0 || index >= facades.length) {
          reportError(`找不到立面分段 ${index}`)
          rerenderFacades()
          return
        }
        facades.splice(index, 1)
        await writeBuildingSpec(
          bodyId,
          { ...existing, version: 1, facades },
          '删除立面分段',
          `已删除 1 段立面分段（剩 ${facades.length} 段，一条 undo）`,
        )
      }

      async function addFacade() {
        const bodyId = state.get().selectedBodyId
        if (typeof bodyId !== 'string' || bodyId === '') {
          reportError('先在「体块」下拉里选一个场景体块')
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
            `四个朝向在 [0, ${bodyHeight} mm] 内都已有分段：没有空区间可加，请先删除或调整已有分段`,
          )
          return
        }
        const wwr = typeof existing.wwr === 'number' ? existing.wwr : 0.4
        facades.push({ ...next, wwr })
        await writeBuildingSpec(
          bodyId,
          { ...existing, version: 1, facades },
          '添加立面分段',
          `已添加立面 ${next.orientation} [${next.from}, ${next.to}] mm（窗墙比 ${wwr}，一条 undo）`,
        )
      }

      /** 写某个朝向的窗墙比：留空 = 删除该朝向（整块为空时删掉字段）。 */
      async function saveWwrByOrientation(orientation) {
        const bodyId = state.get().selectedBodyId
        if (typeof bodyId !== 'string' || bodyId === '') {
          reportError('先在「体块」下拉里选一个场景体块')
          return
        }
        const parsed = parseNumberInput(wwrByOrientationInputs[orientation])
        if (!parsed.ok) {
          reportError(`窗墙比${parsed.reason}`)
          rerenderFacades()
          return
        }
        if (
          parsed.value !== undefined &&
          (parsed.value < 0 || parsed.value > 1)
        ) {
          reportError(`窗墙比必须在 0–1 内（收到 ${parsed.value}）；已拒绝写入，不钳制`)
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
          '保存朝向窗墙比',
          `已保存 ${orientation} 向窗墙比${
            parsed.value === undefined ? '（已清除）' : ` ${parsed.value}`
          }（一条 undo）`,
        )
      }

      async function applyGrids() {
        const x = parseGridValueList(gridsXInput.value)
        if (!x.ok) {
          reportError(`X 轴线${x.reason}`)
          return
        }
        const y = parseGridValueList(gridsYInput.value)
        if (!y.ok) {
          reportError(`Y 轴线${y.reason}`)
          return
        }
        const documentSnapshot = store.get()
        const labels =
          documentSnapshot?.grids?.labels !== undefined ? documentSnapshot.grids.labels : {}
        await runWrite(
          '保存轴网',
          () =>
            store.setGrids({
              x: { values: x.values },
              y: { values: y.values },
              labels,
            }),
          `已保存轴网：X ${x.values.length} 条 / Y ${y.values.length} 条（一条 undo）`,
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
