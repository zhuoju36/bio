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
 * | `mass-building-wwr` | 窗墙比（M1 只存，不联动分析） |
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
} from './semantics/building-spec.js'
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

      function reportStatus(kind, message) {
        state.set({ status: { kind, message } })
      }

      function reportError(message) {
        reportStatus('error', message)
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
