/**
 * 「场地参数」面板（ADR-0065 M1 + M2）。
 *
 * 面板是用户输入面：城市/经纬度/海拔/真北罗盘、红线绑定、退距规则与生成、
 * 控高与包络开关、超界列表与场地摘要；M2 追加「地形与周边」段（周边遮挡体
 * 勾选、显隐、地形高程/高程网格导入）与摘要 Markdown 复制。它只做三件事：
 *
 * ```text
 * 读：session.readDocument() → 闭合对象清单 / 红线 / 退界线（只读取，不缓存几何）
 * 写：session.writeContext / bindBoundary / generateSetback（面板不自己发 HTTP）
 * 传：成功后 state.set({context,...}) → 场景 provider 与摘要跟着更新
 * ```
 *
 * ## 为什么"读文档"和"写文档"分开
 *
 * 启动时读一次恢复控件；**每次渲染都不写文档**（写只在用户动作之后发生）。
 * 控件值来自 `state.context`，而 `state.context` 只在读到/写入成功后更新——
 * 这样"面板刷新"与"文档内容"不会因为回调顺序抖动而互相覆盖。
 *
 * ## 无三维视口时
 *
 * `api.viewport` 是 facade 的可选字段。缺席/未附着时面板顶部给可读提示，参数
 * 仍可编辑并写回文档——不装出一个"点了没反应"的假面板。`api.viewport.attached`
 * 为 false 时提示"等待宿主附着"（与日照面板同口径）。
 *
 * ## 视口点选北向（M1 没做到，如实写在这里）
 *
 * facade 上没有视口指针/射线事件（`api.viewport` 只转发 provider 注册与只读
 * 网格快照），所以 M1 **没有**"在三维视口里点一下指定北向"的入口。替代方案是
 * 面板里的罗盘：点击罗盘任意方向即把真北设到该方向（同一个 `trueNorthDeg`），
 * 输入框也随时可改。README「已知限制」与验收报告同样如实记录。
 */

import { t } from './i18n.js'
import {
  SITE_CITY_PRESETS,
  DEFAULT_CITY_ID,
  bodiesFromSceneMesh,
  buildSiteContext,
  cityIdOfContext,
  describeOccluders,
  describeSiteMarkdown,
  describeSiteState,
  describeViolation,
  findSiteCity,
  formatAreaM2,
  formatBounds,
  formatLengthMm,
  occluderStateOf,
  parseTerrainImportText,
} from './site-state.js'
import { SITE_STYLES } from './styles.js'
import {
  boundaryPolygonFromDocument,
  describeTerrain,
  normalizeTrueNorthDeg,
  polygonArea2d,
  readRole,
  siteContextFromDocument,
} from '@building-in-one/bio-site-context'
import { COMPASS_SIDES, SIDE_LABELS } from './offset-polygon.js'

/** 面板 id（带插件命名空间；宿主按它去重与定位）。 */
export const SITE_PANEL_ID = 'bio-plugin-site.panel'

/** 面板分段（命令用它把用户带到对应段）。 */
export const SITE_SECTIONS = Object.freeze({
  location: 'location',
  boundary: 'boundary',
  setback: 'setback',
  envelope: 'envelope',
  surroundings: 'surroundings',
})

/** 能当红线候选的闭合曲线 kind（其余由 M0 的抽取函数拒绝）。 */
const CLOSED_CURVE_KINDS = new Set(['polyline', 'polycurve', 'arc', 'ellipse'])

/** 罗盘 SVG 命名空间。 */
const SVG_NS = 'http://www.w3.org/2000/svg'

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
  if (!Number.isFinite(value)) return { ok: false, reason: t("site.0-is-not-a-valid-number", { 0: text }) }
  return { ok: true, value }
}

/** 对象顶点所在的 Z（mm）；读不到按 0。 */
function baseZOf(object) {
  if (object === null || typeof object !== 'object') return 0
  const vertices = object.vertices
  if (!Array.isArray(vertices) || !Array.isArray(vertices[0])) return 0
  const z = vertices[0][2]
  return typeof z === 'number' && Number.isFinite(z) ? z : 0
}

/**
 * 创建面板描述符。
 *
 * @param {{
 *   session: {
 *     get(): object|null,
 *     readContext(): Promise<object>,
 *     readDocument(): Promise<object>,
 *     writeContext(context: object): Promise<object>,
 *     bindBoundary(objectId: string): Promise<object>,
 *     generateSetback(options: object): Promise<object>,
 *   },
 *   state: ReturnType<typeof createSiteState>,
 *   viewport?: object | null,
 *   injectStylesOnce?: ((id: string, css: string) => unknown) | null,
 *   styles?: string,
 *   notify?: ((message: string, kind?: string) => void) | null,
 * }} options
 */
export function createSitePanel(options) {
  const session = options?.session
  if (session === null || typeof session !== 'object') {
    throw new TypeError(t("site.createsitepanel-needs-a-site-session-instance"))
  }
  const state = options.state
  if (state === null || typeof state !== 'object' || typeof state.get !== 'function') {
    throw new TypeError(t("site.createsitepanel-needs-a-site-state-instance"))
  }
  const viewport = options.viewport ?? null
  const notify = typeof options.notify === 'function' ? options.notify : null

  return {
    id: SITE_PANEL_ID,
    title: t("site.site-parameters"),
    slot: 'right',
    group: 'analysis',
    order: 31,
    mount(container, panelContext) {
      void panelContext
      const doc = container?.ownerDocument ?? globalThis.document
      if (doc === null || typeof doc?.createElement !== 'function') {
        throw new TypeError(t("site.the-site-parameters-panel-needs-a-dom-container"))
      }
      if (typeof options.injectStylesOnce === 'function') {
        options.injectStylesOnce(SITE_PANEL_ID, options.styles ?? SITE_STYLES)
      }

      const root = createElement(doc, 'div', 'bio-site-panel')
      root.dataset.role = 'site-panel'

      /** 顶部降级提示（视口缺失/未附着）。 */
      const viewportWarning = createElement(doc, 'p', 'bio-site-warning')
      viewportWarning.dataset.role = 'site-viewport-warning'
      viewportWarning.hidden = true
      root.append(viewportWarning)

      /** 功能区命令把用户带到哪一段（`site.locate` / `site.boundary` …）。 */
      const sectionHint = createElement(doc, 'p', 'bio-site-note')
      sectionHint.dataset.role = 'site-active-section'
      sectionHint.hidden = true
      root.append(sectionHint)

      /** 操作结果/错误（可读原因；错误用 is-error）。 */
      const statusLine = createElement(doc, 'p', 'bio-site-status')
      statusLine.dataset.role = 'site-status'
      root.append(statusLine)

      /** 段落元素表：命令设置 activeSection 后滚动到对应段（没有 scrollIntoView 就只更新提示）。 */
      const sectionElements = new Map()

      /* ── 场地参数 ────────────────────────────────────────────── */
      const locationSection = createElement(doc, 'section', 'bio-site-section')
      locationSection.dataset.section = SITE_SECTIONS.location
      sectionElements.set(SITE_SECTIONS.location, locationSection)
      locationSection.append(createElement(doc, 'h3', 'bio-site-section-title', t("site.site-parameters")))

      const cityRow = createElement(doc, 'div', 'bio-site-row')
      cityRow.append(createElement(doc, 'label', 'bio-site-label', t("site.city")))
      const citySelect = createElement(doc, 'select', 'bio-site-select')
      citySelect.dataset.role = 'site-city'
      for (const city of SITE_CITY_PRESETS) {
        const option = doc.createElement('option')
        option.value = city.id
        option.textContent = `${city.name}（${city.lat.toFixed(2)}, ${city.lng.toFixed(2)}）`
        citySelect.append(option)
      }
      const customOption = doc.createElement('option')
      customOption.value = 'custom'
      customOption.textContent = t("site.custom")
      citySelect.append(customOption)
      cityRow.append(citySelect)
      locationSection.append(cityRow)

      function numberRow({ label, role, step, hint, value }) {
        const row = createElement(doc, 'div', 'bio-site-row')
        row.append(createElement(doc, 'label', 'bio-site-label', label))
        const input = createElement(doc, 'input', 'bio-site-input')
        input.type = 'number'
        input.dataset.role = role
        input.setAttribute('step', String(step))
        if (hint !== undefined) input.title = hint
        if (value !== undefined) input.value = String(value)
        row.append(input)
        locationSection.append(row)
        return input
      }

      const latitudeInput = numberRow({ label: t("site.latitude"), role: 'site-latitude', step: 0.0001 })
      const longitudeInput = numberRow({ label: t("site.longitude"), role: 'site-longitude', step: 0.0001 })
      const altitudeInput = numberRow({
        label: t("site.elevation-m"),
        role: 'site-altitude',
        step: 1,
        hint: t("site.optional-leave-blank-to-omit-elevation"),
      })
      const trueNorthInput = numberRow({
        label: t("site.true-north-offset"),
        role: 'site-true-north',
        step: 0.5,
        hint: t("site.true-north-offset-from-project-y-positive"),
      })

      const compassWrap = createElement(doc, 'div', 'bio-site-compass-wrap')
      const createSvgElement = (tagName) =>
        typeof doc.createElementNS === 'function'
          ? doc.createElementNS(SVG_NS, tagName)
          : doc.createElement(tagName)
      const compass = createSvgElement('svg')
      compass.setAttribute('viewBox', '0 0 100 100')
      compass.dataset.role = 'site-compass'
      compass.setAttribute('class', 'bio-site-compass')
      compass.setAttribute('role', 'img')
      compass.setAttribute('aria-label', t("site.true-north-compass-click-to-set-north"))
      const ring = createSvgElement('circle')
      ring.setAttribute('cx', '50')
      ring.setAttribute('cy', '50')
      ring.setAttribute('r', '46')
      ring.setAttribute('class', 'bio-site-compass-ring')
      compass.append(ring)
      const ticks = createSvgElement('g')
      for (let index = 0; index < 8; index += 1) {
        const angle = (index * Math.PI) / 4
        const inner = index % 2 === 0 ? 36 : 40
        const tick = createSvgElement('line')
        tick.setAttribute('x1', String(50 + Math.sin(angle) * inner))
        tick.setAttribute('y1', String(50 - Math.cos(angle) * inner))
        tick.setAttribute('x2', String(50 + Math.sin(angle) * 44))
        tick.setAttribute('y2', String(50 - Math.cos(angle) * 44))
        tick.setAttribute('class', 'bio-site-compass-tick')
        ticks.append(tick)
      }
      compass.append(ticks)
      const arrowGroup = createSvgElement('g')
      arrowGroup.dataset.role = 'site-compass-arrow'
      arrowGroup.setAttribute('transform', 'rotate(0 50 50)')
      const arrow = createSvgElement('path')
      arrow.setAttribute('d', 'M50 12 L58 48 L50 42 L42 48 Z')
      arrow.setAttribute('class', 'bio-site-compass-arrow')
      arrowGroup.append(arrow)
      const northLabel = createSvgElement('text')
      northLabel.setAttribute('x', '50')
      northLabel.setAttribute('y', '24')
      northLabel.setAttribute('class', 'bio-site-compass-label')
      northLabel.append('N')
      arrowGroup.append(northLabel)
      compass.append(arrowGroup)
      compassWrap.append(compass)
      const compassHint = createElement(
        doc,
        'p',
        'bio-site-note',
        t("site.click-any-direction-on-the-compass-to-set-true"),
      )
      compassWrap.append(compassHint)
      locationSection.append(compassWrap)

      const locationStatus = createElement(doc, 'p', 'bio-site-note')
      locationStatus.dataset.role = 'site-location-status'
      locationStatus.textContent = t("site.changing-city-latitude-longitude-or-true-north")
      locationSection.append(locationStatus)
      root.append(locationSection)

      /* ── 用地红线 ────────────────────────────────────────────── */
      const boundarySection = createElement(doc, 'section', 'bio-site-section')
      boundarySection.dataset.section = SITE_SECTIONS.boundary
      sectionElements.set(SITE_SECTIONS.boundary, boundarySection)
      boundarySection.append(createElement(doc, 'h3', 'bio-site-section-title', t("site.site-boundary")))

      const boundaryRow = createElement(doc, 'div', 'bio-site-row')
      boundaryRow.append(createElement(doc, 'label', 'bio-site-label', t("site.closed-objects")))
      const boundarySelect = createElement(doc, 'select', 'bio-site-select')
      boundarySelect.dataset.role = 'site-boundary-select'
      boundaryRow.append(boundarySelect)
      boundarySection.append(boundaryRow)

      const boundaryButtons = createElement(doc, 'div', 'bio-site-checkline')
      const reloadButton = createElement(doc, 'button', 'bio-site-button', t("site.reload"))
      reloadButton.dataset.role = 'site-reload-objects'
      const bindButton = createElement(doc, 'button', 'bio-site-button', t("site.set-as-boundary"))
      bindButton.dataset.role = 'site-bind-boundary'
      boundaryButtons.append(reloadButton, bindButton)
      boundarySection.append(boundaryButtons)

      const boundaryReadout = createElement(doc, 'dl', 'bio-site-readout')
      const boundaryAreaValue = createElement(doc, 'dd')
      boundaryAreaValue.dataset.role = 'site-boundary-area'
      const boundaryObjectValue = createElement(doc, 'dd')
      boundaryObjectValue.dataset.role = 'site-boundary-object'
      boundaryReadout.append(
        createElement(doc, 'dt', undefined, t("site.boundary-object")),
        boundaryObjectValue,
        createElement(doc, 'dt', undefined, t("site.net-site-area")),
        boundaryAreaValue,
      )
      boundarySection.append(boundaryReadout)
      const boundaryNote = createElement(
        doc,
        'p',
        'bio-site-note',
        t("site.area-basis-stored-in-mm-in-the-document-shown"),
      )
      boundarySection.append(boundaryNote)
      root.append(boundarySection)

      /* ── 退距控制线 ──────────────────────────────────────────── */
      const setbackSection = createElement(doc, 'section', 'bio-site-section')
      setbackSection.dataset.section = SITE_SECTIONS.setback
      sectionElements.set(SITE_SECTIONS.setback, setbackSection)
      setbackSection.append(createElement(doc, 'h3', 'bio-site-section-title', t("site.setback-control-line")))

      const setbackDefaultRow = createElement(doc, 'div', 'bio-site-row')
      setbackDefaultRow.append(createElement(doc, 'label', 'bio-site-label', t("site.default-setback-mm")))
      const setbackDefaultInput = createElement(doc, 'input', 'bio-site-input')
      setbackDefaultInput.type = 'number'
      setbackDefaultInput.dataset.role = 'site-setback-default'
      setbackDefaultInput.setAttribute('step', '1')
      setbackDefaultRow.append(setbackDefaultInput)
      setbackSection.append(setbackDefaultRow)

      const sideInputs = {}
      for (const side of COMPASS_SIDES) {
        const row = createElement(doc, 'div', 'bio-site-row')
        row.append(
          createElement(doc, 'label', 'bio-site-label', t("site.setback-on-0-side-mm", { 0: SIDE_LABELS[side] })),
        )
        const input = createElement(doc, 'input', 'bio-site-input')
        input.type = 'number'
        input.dataset.role = `site-setback-${side}`
        input.setAttribute('step', '1')
        input.title = t("site.leave-blank-to-use-the-default")
        row.append(input)
        setbackSection.append(row)
        sideInputs[side] = input
      }

      const generateButton = createElement(doc, 'button', 'bio-site-button', t("site.generate-setback-line"))
      generateButton.dataset.role = 'site-generate-setback'
      setbackSection.append(generateButton)

      const setbackReadout = createElement(doc, 'dl', 'bio-site-readout')
      const setbackObjectValue = createElement(doc, 'dd')
      setbackObjectValue.dataset.role = 'site-setback-object'
      const setbackAreaValue = createElement(doc, 'dd')
      setbackAreaValue.dataset.role = 'site-setback-area'
      setbackReadout.append(
        createElement(doc, 'dt', undefined, t("site.setback-line")),
        setbackObjectValue,
        createElement(doc, 'dt', undefined, t("site.area-inside-control-line")),
        setbackAreaValue,
      )
      setbackSection.append(setbackReadout)
      const setbackStatus = createElement(doc, 'p', 'bio-site-note')
      setbackStatus.dataset.role = 'site-setback-status'
      setbackStatus.textContent =
        t("site.inward-direction-miter-truncation-and-self")
      setbackSection.append(setbackStatus)
      root.append(setbackSection)

      /* ── 控高与包络 ──────────────────────────────────────────── */
      const envelopeSection = createElement(doc, 'section', 'bio-site-section')
      envelopeSection.dataset.section = SITE_SECTIONS.envelope
      sectionElements.set(SITE_SECTIONS.envelope, envelopeSection)
      envelopeSection.append(createElement(doc, 'h3', 'bio-site-section-title', t("site.height-limit-and-envelope")))

      const maxHeightRow = createElement(doc, 'div', 'bio-site-row')
      maxHeightRow.append(createElement(doc, 'label', 'bio-site-label', t("site.planned-height-limit-mm")))
      const maxHeightInput = createElement(doc, 'input', 'bio-site-input')
      maxHeightInput.type = 'number'
      maxHeightInput.dataset.role = 'site-max-height'
      maxHeightInput.setAttribute('step', '100')
      maxHeightInput.title = t("site.stored-in-document-units-mm-leave-blank-to-clear")
      maxHeightRow.append(maxHeightInput)
      envelopeSection.append(maxHeightRow)

      const envelopeLine = createElement(doc, 'div', 'bio-site-checkline')
      const envelopeToggle = createElement(doc, 'input')
      envelopeToggle.type = 'checkbox'
      envelopeToggle.dataset.role = 'site-envelope-toggle'
      const envelopeLabel = createElement(doc, 'label', 'bio-site-label', t("site.show-height-envelope"))
      envelopeLine.append(envelopeToggle, envelopeLabel)
      envelopeSection.append(envelopeLine)

      const envelopeReadout = createElement(doc, 'dl', 'bio-site-readout')
      const envelopeHeightValue = createElement(doc, 'dd')
      envelopeHeightValue.dataset.role = 'site-envelope-height'
      const envelopeCountValue = createElement(doc, 'dd')
      envelopeCountValue.dataset.role = 'site-envelope-violation-count'
      envelopeReadout.append(
        createElement(doc, 'dt', undefined, t("site.height-limit")),
        envelopeHeightValue,
        createElement(doc, 'dt', undefined, t("site.out-of-bounds-bodies")),
        envelopeCountValue,
      )
      envelopeSection.append(envelopeReadout)

      const violationList = createElement(doc, 'ul', 'bio-site-violations')
      violationList.dataset.role = 'site-violations'
      envelopeSection.append(violationList)

      const violationNote = createElement(doc, 'p', 'bio-site-note')
      violationNote.dataset.role = 'site-violation-note'
      envelopeSection.append(violationNote)
      root.append(envelopeSection)

      /* ── 地形与周边 ──────────────────────────────────────────── */
      const surroundingsSection = createElement(doc, 'section', 'bio-site-section')
      surroundingsSection.dataset.section = SITE_SECTIONS.surroundings
      sectionElements.set(SITE_SECTIONS.surroundings, surroundingsSection)
      surroundingsSection.append(
        createElement(doc, 'h3', 'bio-site-section-title', t("site.terrain-and-surroundings")),
      )

      const occluderList = createElement(doc, 'ul', 'bio-site-occluders')
      occluderList.dataset.role = 'site-occluder-list'
      surroundingsSection.append(occluderList)

      const occluderViewLine = createElement(doc, 'div', 'bio-site-checkline')
      const occludersVisibleToggle = createElement(doc, 'input')
      occludersVisibleToggle.type = 'checkbox'
      occludersVisibleToggle.dataset.role = 'site-occluders-visible'
      const occludersVisibleLabel = createElement(
        doc,
        'label',
        'bio-site-label',
        t("site.show-surrounding-wireframes-plugin-overlay-only"),
      )
      occludersVisibleLabel.title =
        t("site.toggles-only-this-plugin-s-translucent-overlay")
      occluderViewLine.append(occludersVisibleToggle, occludersVisibleLabel)
      surroundingsSection.append(occluderViewLine)

      const occluderNote = createElement(doc, 'p', 'bio-site-note')
      occluderNote.dataset.role = 'site-occluder-note'
      occluderNote.textContent = t("site.candidates-come-from-the-current-3d-viewport-s")
      surroundingsSection.append(occluderNote)

      const terrainReadout = createElement(doc, 'dl', 'bio-site-readout')
      const terrainValue = createElement(doc, 'dd')
      terrainValue.dataset.role = 'site-terrain-readout'
      terrainReadout.append(createElement(doc, 'dt', undefined, t("site.current-terrain")), terrainValue)
      surroundingsSection.append(terrainReadout)

      const terrainElevationRow = createElement(doc, 'div', 'bio-site-row')
      terrainElevationRow.append(createElement(doc, 'label', 'bio-site-label', t("site.base-elevation-mm")))
      const terrainElevationInput = createElement(doc, 'input', 'bio-site-input')
      terrainElevationInput.type = 'number'
      terrainElevationInput.dataset.role = 'site-terrain-elevation'
      terrainElevationInput.setAttribute('step', '100')
      terrainElevationInput.title = t("site.one-base-elevation-for-the-whole-site-mm-may-be")
      terrainElevationRow.append(terrainElevationInput)
      surroundingsSection.append(terrainElevationRow)

      const terrainElevationButtons = createElement(doc, 'div', 'bio-site-checkline')
      const terrainElevationApply = createElement(
        doc,
        'button',
        'bio-site-button',
        t("site.set-base-elevation"),
      )
      terrainElevationApply.dataset.role = 'site-terrain-elevation-apply'
      const terrainClear = createElement(doc, 'button', 'bio-site-button', t("site.clear-terrain"))
      terrainClear.dataset.role = 'site-terrain-clear'
      terrainElevationButtons.append(terrainElevationApply, terrainClear)
      surroundingsSection.append(terrainElevationButtons)

      const terrainHeightmapRow = createElement(doc, 'div', 'bio-site-row')
      terrainHeightmapRow.append(createElement(doc, 'label', 'bio-site-label', t("site.elevation-grid-json")))
      const terrainHeightmapInput = createElement(doc, 'textarea', 'bio-site-input')
      terrainHeightmapInput.dataset.role = 'site-terrain-heights'
      terrainHeightmapInput.setAttribute('rows', '4')
      terrainHeightmapInput.setAttribute(
        'placeholder',
        '{"origin":[0,0],"spacing":1000,"rows":2,"cols":2,"heights":[0,0,0,0]}',
      )
      terrainHeightmapInput.title =
        t("site.you-can-also-paste-a-terrain-wrapper-kind")
      terrainHeightmapRow.append(terrainHeightmapInput)
      surroundingsSection.append(terrainHeightmapRow)

      const terrainImportButton = createElement(
        doc,
        'button',
        'bio-site-button',
        t("site.import-elevation-grid"),
      )
      terrainImportButton.dataset.role = 'site-terrain-import'
      surroundingsSection.append(terrainImportButton)

      const terrainStatus = createElement(doc, 'p', 'bio-site-note')
      terrainStatus.dataset.role = 'site-terrain-status'
      terrainStatus.textContent = t("site.terrain-is-stored-only-in-the-site-context-the")
      surroundingsSection.append(terrainStatus)
      root.append(surroundingsSection)

      /* ── 摘要 ───────────────────────────────────────────────── */
      const reportSection = createElement(doc, 'section', 'bio-site-section')
      reportSection.append(createElement(doc, 'h3', 'bio-site-section-title', t("site.site-summary")))
      const reportText = createElement(doc, 'p', 'bio-site-note')
      reportText.dataset.role = 'site-report-text'
      reportSection.append(reportText)

      const copySummaryButton = createElement(
        doc,
        'button',
        'bio-site-button',
        t("site.copy-summary-markdown"),
      )
      copySummaryButton.dataset.role = 'site-copy-summary'
      copySummaryButton.title = t("site.copy-as-markdown-text-no-file-written-no")
      reportSection.append(copySummaryButton)
      root.append(reportSection)

      const footer = createElement(
        doc,
        'p',
        'bio-site-footer',
        t("site.units-document-mm-areas-shown-in-m-the-height"),
      )
      root.append(footer)

      container.append(root)

      /* ── 状态 → 控件 ───────────────────────────────────────── */
      let syncedContext
      let syncedObjects
      let syncedViolations
      let syncedSection
      let syncedSceneBodies = null
      let syncedOccluders = null
      /** 导入失败等面板级地形提示：非 null 时优先于场景 provider 的 terrainNote。 */
      let terrainStatusOverride = null
      /** 当前渲染出的遮挡体勾选框：bodyId → input。 */
      const occluderCheckboxes = new Map()

      const SECTION_LABELS = Object.freeze({
        [SITE_SECTIONS.location]: t("site.location-and-orientation"),
        [SITE_SECTIONS.boundary]: t("site.site-boundary"),
        [SITE_SECTIONS.setback]: t("site.setback-control-line"),
        [SITE_SECTIONS.envelope]: t("site.height-limit-and-envelope"),
        [SITE_SECTIONS.surroundings]: t("site.terrain-and-surroundings"),
      })

      function setStatus(kind, message) {
        state.set({ status: { kind, message } })
      }

      function reportError(message) {
        setStatus('error', message)
        if (notify !== null) notify(message, 'warn')
      }

      function updateCompass(trueNorthDeg) {
        const angle = Number.isFinite(trueNorthDeg) ? trueNorthDeg : 0
        arrowGroup.setAttribute('transform', `rotate(${angle.toFixed(2)} 50 50)`)
      }

      function syncContextControls(contextSnapshot) {
        const location = contextSnapshot?.location
        citySelect.value = cityIdOfContext(contextSnapshot)
        if (location !== undefined) {
          latitudeInput.value = Number(location.lat).toFixed(4)
          longitudeInput.value = Number(location.lng).toFixed(4)
          trueNorthInput.value = Number(location.trueNorthDeg).toFixed(2)
          altitudeInput.value =
            typeof location.altitude === 'number' && Number.isFinite(location.altitude)
              ? String(location.altitude)
              : ''
          updateCompass(location.trueNorthDeg)
        } else {
          const city = findSiteCity(DEFAULT_CITY_ID)
          latitudeInput.value = city.lat.toFixed(4)
          longitudeInput.value = city.lng.toFixed(4)
          trueNorthInput.value = '0.00'
          altitudeInput.value = ''
          updateCompass(0)
        }
        const maxHeight = contextSnapshot?.constraints?.maxHeight
        maxHeightInput.value =
          typeof maxHeight === 'number' && Number.isFinite(maxHeight) ? String(maxHeight) : ''
      }

      function renderBoundaryOptions(snapshot) {
        const previous = boundarySelect.value
        boundarySelect.replaceChildren()
        const placeholder = doc.createElement('option')
        placeholder.value = ''
        placeholder.textContent = snapshot.closedObjects.length === 0
          ? t("site.no-closed-objects-in-the-document")
          : t("site.none-selected")
        boundarySelect.append(placeholder)
        for (const object of snapshot.closedObjects) {
          const option = doc.createElement('option')
          option.value = object.id
          const role =
            object.role === 'site-boundary'
              ? t("site.current-boundary")
              : object.role === 'setback'
                ? t("site.setback-line-2")
                : ''
          option.textContent = `${object.id} · ${object.kind} · ${formatAreaM2(object.area)}${role}`
          boundarySelect.append(option)
        }
        const bound = snapshot.context?.siteBoundary?.objectId
        if (
          typeof bound === 'string' &&
          snapshot.closedObjects.some((object) => object.id === bound)
        ) {
          boundarySelect.value = bound
        } else if (previous !== '') {
          boundarySelect.value = previous
        }
      }

      function renderViolations(snapshot) {
        violationList.replaceChildren()
        for (const violation of snapshot.violations) {
          const item = createElement(doc, 'li', undefined, describeViolation(violation))
          item.dataset.role = 'site-violation-item'
          if (typeof violation?.bodyId === 'string') item.dataset.bodyId = violation.bodyId
          violationList.append(item)
        }
        violationNote.textContent =
          snapshot.violationNote ??
          (snapshot.violations.length === 0
            ? t("site.no-out-of-bounds-bodies-no-judgment-without-a")
            : t("site.0-bodies-are-out-of-bounds-red-boxes-show-their", { 0: snapshot.violations.length }))
      }

      /**
       * 重读场景网格快照 → `state.sceneBodies`（M2 周边遮挡体候选）。
       *
       * 面板不缓存几何：每次场景变化都重新取，body 增删/几何变都能反映；
       * 已标记但本次快照里消失的 body 由 `occluderStateOf()` 算成"未加载"，
       * 标记本身不删。
       */
      function refreshSceneBodies() {
        if (viewport === null || typeof viewport.sceneMesh !== 'function') {
          state.set({
            sceneBodies: [],
            sceneBodiesNote: t("site.3d-viewport-is-not-ready-no-api-viewport"),
          })
          return
        }
        let snapshot
        try {
          snapshot = viewport.sceneMesh()
        } catch (error) {
          state.set({
            sceneBodies: [],
            sceneBodiesNote: t('site.failed-to-read-the-scene-mesh-0', { 0: error instanceof Error ? error.message : String(error) }),
          })
          return
        }
        if (snapshot === null || snapshot === undefined) {
          state.set({
            sceneBodies: [],
            sceneBodiesNote: t("site.the-viewport-has-no-mesh-snapshot-yet-host-not"),
          })
          return
        }
        const bodies = bodiesFromSceneMesh(snapshot)
        state.set({
          sceneBodies: bodies,
          sceneBodiesNote:
            bodies.length === 0 ? t("site.the-scene-has-no-bodies-scenemesh-meshes-is") : null,
        })
      }

      /** 挡住用户勾选时把标记写回 `SiteContext.contextOccluders`（一条 undo）。 */
      async function writeOccluderMarks(nextMarked) {
        if (state.get().busy === true) return
        const context = state.get().context
        if (context === null) {
          return reportError(t("site.write-site-parameters-latitude-longitude-true"))
        }
        const nextContext = { ...context }
        if (nextMarked.length === 0) delete nextContext.contextOccluders
        else nextContext.contextOccluders = nextMarked
        state.set({ busy: true })
        const written = await session.writeContext(nextContext)
        if (!written.ok) {
          state.set({ busy: false })
          // 写失败：勾选框回到文档里的真实标记，不留"看着已标记、文档没写"。
          renderOccluders(state.get())
          return reportError(written.message)
        }
        state.set({
          busy: false,
          context: written.context,
          cityId: cityIdOfContext(written.context),
          status: {
            kind: 'info',
            message:
              nextMarked.length === 0
                ? t("site.cleared-surrounding-occluder-marks-one-undo")
                : t("site.marked-0-surrounding-occluders-one-undo", { 0: nextMarked.length }),
          },
        })
      }

      /**
       * 勾选框 → 标记列表。**未加载**的旧标记必须保留：勾选框只覆盖当前快照
       * 里的 body，不能因为"这次没加载"就把文档里的周边建筑删掉。
       */
      function occluderMarksFromUi() {
        const existing = Array.isArray(state.get().context?.contextOccluders)
          ? state.get().context.contextOccluders
          : []
        const next = []
        for (const bodyId of existing) {
          const input = occluderCheckboxes.get(bodyId)
          if (input === undefined) {
            next.push(bodyId)
            continue
          }
          if (input.checked === true) next.push(bodyId)
        }
        for (const [bodyId, input] of occluderCheckboxes) {
          if (input.checked === true && !next.includes(bodyId)) next.push(bodyId)
        }
        return next
      }

      function renderOccluders(snapshot) {
        occluderCheckboxes.clear()
        occluderList.replaceChildren()
        const bodies = Array.isArray(snapshot.sceneBodies) ? snapshot.sceneBodies : []
        const marked = Array.isArray(snapshot.context?.contextOccluders)
          ? snapshot.context.contextOccluders
          : []
        for (const body of bodies) {
          const item = createElement(doc, 'li')
          const label = createElement(doc, 'label', 'bio-site-checkline')
          const input = createElement(doc, 'input')
          input.type = 'checkbox'
          input.dataset.role = 'site-occluder-checkbox'
          input.dataset.bodyId = body.bodyId
          input.checked = marked.includes(body.bodyId)
          input.addEventListener('change', () => {
            void writeOccluderMarks(occluderMarksFromUi())
          })
          occluderCheckboxes.set(body.bodyId, input)
          const text = createElement(
            doc,
            'span',
            'bio-site-occluder-label',
            t("site.0-1-2-triangles", { 0: body.bodyId, 1: formatBounds(body.bounds), 2: body.triangleCount }),
          )
          label.append(input, text)
          item.append(label)
          occluderList.append(item)
        }
        const occluders = occluderStateOf(snapshot)
        const parts = []
        if (snapshot.sceneBodiesNote !== null) parts.push(snapshot.sceneBodiesNote)
        if (bodies.length > 0) parts.push(t("site.0-candidates", { 0: bodies.length }))
        parts.push(describeOccluders(occluders))
        occluderNote.textContent = parts.join('；')
      }

      /** 地形读数 + 导入状态。 */
      function renderSurroundings(snapshot) {
        terrainValue.textContent = describeTerrain(snapshot.context?.terrain)
        const terrain = snapshot.context?.terrain
        if (terrain?.kind === 'elevation' && doc.activeElement !== terrainElevationInput) {
          terrainElevationInput.value = String(terrain.elevation)
        }
        if (terrainStatusOverride !== null) {
          terrainStatus.textContent = terrainStatusOverride
          return
        }
        terrainStatus.textContent =
          typeof snapshot.terrainNote === 'string' && snapshot.terrainNote !== ''
            ? snapshot.terrainNote
            : t("site.terrain-is-stored-only-in-the-site-context-the")
      }

      function syncStatus(snapshot) {
        const status = snapshot.status
        statusLine.textContent = status?.message ?? ''
        statusLine.className =
          status?.kind === 'error'
            ? 'bio-site-status is-error'
            : status?.kind === 'warn'
              ? 'bio-site-status is-warn'
              : 'bio-site-status'
      }

      function syncViewportWarning() {
        if (viewport === null) {
          viewportWarning.hidden = false
          viewportWarning.textContent =
            t("site.3d-viewport-is-not-ready-the-height-envelope")
          return
        }
        if (viewport.attached === false) {
          viewportWarning.hidden = false
          viewportWarning.textContent = t("site.the-3d-viewport-is-not-attached-yet-the")
          return
        }
        viewportWarning.hidden = true
        viewportWarning.textContent = ''
      }

      function syncReadouts(snapshot) {
        const boundary = snapshot.context?.siteBoundary
        boundaryObjectValue.textContent =
          typeof boundary?.objectId === 'string' ? boundary.objectId : t("site.not-bound")
        boundaryAreaValue.textContent =
          typeof boundary?.netArea === 'number' ? formatAreaM2(boundary.netArea) : '—'

        if (snapshot.setbackObjectId === null) {
          setbackObjectValue.textContent = t("site.not-generated")
          setbackAreaValue.textContent = '—'
        } else {
          setbackObjectValue.textContent = snapshot.setbackObjectId
          setbackAreaValue.textContent = formatAreaM2(
            Array.isArray(snapshot.setbackPolygon) ? polygonArea2d(snapshot.setbackPolygon) : undefined,
          )
        }

        const maxHeight = snapshot.context?.constraints?.maxHeight
        envelopeHeightValue.textContent =
          typeof maxHeight === 'number' ? formatLengthMm(maxHeight) : t("site.not-set")


        envelopeCountValue.textContent = t("site.0", { 0: snapshot.violations.length })

        const summary = describeSiteState(snapshot)
        reportText.textContent = summary.text
        locationStatus.textContent =
          snapshot.busy === true
            ? t("site.writing-to-the-document")
            : t("site.changing-city-latitude-longitude-or-true-north")
      }

      function syncButtons(snapshot) {
        const busy = snapshot.busy === true
        bindButton.disabled = busy
        reloadButton.disabled = busy
        envelopeToggle.checked = snapshot.envelopeVisible === true
        occludersVisibleToggle.checked = snapshot.occludersVisible !== false
        for (const input of occluderCheckboxes.values()) input.disabled = busy
        terrainElevationApply.disabled = busy
        terrainClear.disabled = busy
        terrainImportButton.disabled = busy
        // 没有红线就不能生成退界线（会话也会再校验一次，这里只是提前告知）。
        const hasBoundary = typeof snapshot.context?.siteBoundary?.objectId === 'string'
        generateButton.disabled = busy || !hasBoundary
        generateButton.title = hasBoundary ? '' : t("site.bind-a-site-boundary-first")
      }

      function syncActiveSection(snapshot) {
        if (snapshot.activeSection === syncedSection) return
        syncedSection = snapshot.activeSection
        const label = SECTION_LABELS[snapshot.activeSection]
        sectionHint.hidden = label === undefined
        sectionHint.textContent = label === undefined ? '' : t("site.current-command-target-0", { 0: label })
        const section = sectionElements.get(snapshot.activeSection)
        // 真实浏览器里把目标段滚到可视区；DOM 替身没有 scrollIntoView 就只留提示。
        if (section !== undefined && typeof section.scrollIntoView === 'function') {
          section.scrollIntoView({ block: 'nearest' })
        }
      }

      function refresh(snapshot) {
        syncViewportWarning()
        syncActiveSection(snapshot)
        if (snapshot.context !== syncedContext) {
          syncedContext = snapshot.context
          syncContextControls(snapshot.context)
        }
        if (snapshot.closedObjects !== syncedObjects) {
          syncedObjects = snapshot.closedObjects
          renderBoundaryOptions(snapshot)
        }
        if (snapshot.violations !== syncedViolations) {
          syncedViolations = snapshot.violations
          renderViolations(snapshot)
        }
        const occluders = snapshot.context?.contextOccluders
        if (snapshot.sceneBodies !== syncedSceneBodies || occluders !== syncedOccluders) {
          syncedSceneBodies = snapshot.sceneBodies
          syncedOccluders = occluders
          renderOccluders(snapshot)
        }
        renderSurroundings(snapshot)
        syncStatus(snapshot)
        syncReadouts(snapshot)
        syncButtons(snapshot)
      }

      /* ── 读文档（启动恢复控件 / 刷新闭合对象清单） ─────────── */
      async function refreshDocument() {
        const loaded = await session.readDocument()
        if (!loaded.ok) {
          setStatus('warn', loaded.message)
          return
        }
        const document = loaded.document
        const objects = Array.isArray(document.objects) ? document.objects : []
        const closedObjects = []
        for (const object of objects) {
          if (object === null || typeof object !== 'object' || typeof object.id !== 'string') continue
          if (!CLOSED_CURVE_KINDS.has(object.kind)) continue
          const polygon = boundaryPolygonFromDocument(document, object.id)
          if (!polygon.ok) continue
          closedObjects.push({
            id: object.id,
            kind: object.kind,
            area: polygonArea2d(polygon.points),
            role: readRole(object.userStrings) ?? null,
          })
        }
        const contextResult = siteContextFromDocument(document)
        const context = contextResult.ok ? contextResult.value : state.get().context
        const boundaryId = context?.siteBoundary?.objectId
        const boundaryObject =
          typeof boundaryId === 'string'
            ? objects.find((object) => object?.id === boundaryId)
            : undefined
        const boundaryZ = baseZOf(boundaryObject)
        let setbackObjectId = null
        let setbackPolygon = null
        const setbackObject = objects.find(
          (object) => readRole(object?.userStrings) === 'setback',
        )
        if (setbackObject !== undefined && typeof setbackObject.id === 'string') {
          const polygon = boundaryPolygonFromDocument(document, setbackObject.id)
          if (polygon.ok) {
            setbackObjectId = setbackObject.id
            setbackPolygon = polygon.points
          }
        }
        state.set({
          closedObjects,
          context,
          cityId: cityIdOfContext(context),
          boundaryZ,
          setbackObjectId,
          setbackPolygon,
        })
      }

      /* ── 写路径 ─────────────────────────────────────────────── */

      /** 把控件里的场地参数写入文档（越界拒绝，不钳制）。 */
      async function applyLocation(overrides = {}) {
        if (state.get().busy === true) return
        const latitude = parseNumberInput(latitudeInput)
        const longitude = parseNumberInput(longitudeInput)
        if (!latitude.ok) return reportError(t("site.latitude-0", { 0: latitude.reason }))
        if (!longitude.ok) return reportError(t("site.longitude-0", { 0: longitude.reason }))
        if (latitude.value === undefined) return reportError(t("site.latitude-cannot-be-empty"))
        if (longitude.value === undefined) return reportError(t("site.longitude-cannot-be-empty"))
        if (!(latitude.value >= -90 && latitude.value <= 90)) {
          return reportError(
            t("site.latitude-must-be-within-90-90-got-0-write", { 0: latitude.value }),
          )
        }
        if (!(longitude.value >= -180 && longitude.value <= 180)) {
          return reportError(
            t("site.longitude-must-be-within-180-180-got-0-write", { 0: longitude.value }),
          )
        }
        const trueNorth = parseNumberInput(trueNorthInput)
        if (!trueNorth.ok) return reportError(t("site.true-north-offset-0", { 0: trueNorth.reason }))
        if (trueNorth.value === undefined) return reportError(t("site.true-north-offset-cannot-be-empty"))
        const altitude = parseNumberInput(altitudeInput)
        if (!altitude.ok) return reportError(t("site.elevation-0", { 0: altitude.reason }))

        // 城市名只在"选预设"或"经纬度没变"时保留：手改经纬度就是自定义，
        // 但只改海拔/真北不该把用户选的北京/上海弄丢。
        const existingLocation = state.get().context?.location
        const coordinatesUnchanged =
          existingLocation !== undefined &&
          Math.abs(existingLocation.lat - latitude.value) <= 1e-9 &&
          Math.abs(existingLocation.lng - longitude.value) <= 1e-9
        const cityName =
          overrides.cityName ??
          (coordinatesUnchanged ? existingLocation.cityName : undefined)
        const built = buildSiteContext(state.get().context, {
          cityName,
          lat: latitude.value,
          lng: longitude.value,
          altitude: altitude.value,
          trueNorthDeg: normalizeTrueNorthDeg(trueNorth.value),
        })
        if (!built.ok) return reportError(t("site.invalid-site-context-0", { 0: built.errors.join('；') }))

        state.set({ busy: true })
        const written = await session.writeContext(built.value)
        if (!written.ok) {
          state.set({ busy: false })
          reportError(written.message)
          return
        }
        state.set({
          busy: false,
          context: written.context,
          cityId: cityIdOfContext(written.context),
          status: { kind: 'info', message: t("site.site-parameters-written-to-the-document-one-undo") },
        })
      }

      async function bindBoundary() {
        if (state.get().busy === true) return
        const objectId = boundarySelect.value
        if (typeof objectId !== 'string' || objectId === '') {
          return reportError(t("site.choose-a-closed-object-in-the-dropdown-first"))
        }
        state.set({ busy: true })
        const result = await session.bindBoundary(objectId)
        if (!result.ok) {
          state.set({ busy: false })
          return reportError(result.message)
        }
        await refreshDocument()
        state.set({
          busy: false,
          context: result.context,
          cityId: cityIdOfContext(result.context),
          status: {
            kind: 'info',
            message: t('site.bound-boundary-0-net-site-area-1-stored-in-mm', { 0: objectId, 1: formatAreaM2(
              result.context.siteBoundary?.netArea,
            ) }),
          },
        })
      }

      async function generateSetback() {
        if (state.get().busy === true) return
        const objectId = state.get().context?.siteBoundary?.objectId
        if (typeof objectId !== 'string') {
          return reportError(t("site.bind-a-site-boundary-before-generating-a"))
        }
        const defaultDistance = parseNumberInput(setbackDefaultInput)
        if (!defaultDistance.ok) return reportError(t("site.default-setback-0", { 0: defaultDistance.reason }))
        /** @type {Record<string, number>} */
        const bySide = {}
        for (const side of COMPASS_SIDES) {
          const parsed = parseNumberInput(sideInputs[side])
          if (!parsed.ok) return reportError(t("site.setback-on-0-side-1", { 0: SIDE_LABELS[side], 1: parsed.reason }))
          if (parsed.value !== undefined) bySide[side] = parsed.value
        }
        const rules = {}
        if (defaultDistance.value !== undefined) rules.default = defaultDistance.value
        if (Object.keys(bySide).length > 0) rules.bySide = bySide
        if (rules.default === undefined && rules.bySide === undefined) {
          return reportError(t("site.enter-a-default-setback-mm-or-at-least-one-side"))
        }

        state.set({ busy: true })
        const result = await session.generateSetback({ objectId, rules })
        if (!result.ok) {
          state.set({ busy: false })
          setbackStatus.textContent = result.message
          return reportError(result.message)
        }
        const truncated = result.warnings.filter(
          (warning) => warning.kind === 'miter-truncated',
        ).length
        state.set({
          busy: false,
          context: result.context,
          cityId: cityIdOfContext(result.context),
          setbackObjectId: result.objectId,
          setbackPolygon: result.polygon,
          status: {
            kind: truncated > 0 ? 'warn' : 'info',
            message:
              t("site.generated-setback-line-0-area-inside-control", { 0: result.objectId, 1: formatAreaM2(result.area) }) +
              t("site.0-undo-entries", { 0: result.undoCount }) +
              (truncated > 0 ? t("site.0-sharp-corners-truncated-see-warnings", { 0: truncated }) : ''),
          },
        })
        await refreshDocument()
      }

      async function applyMaxHeight() {
        if (state.get().busy === true) return
        const context = state.get().context
        if (context === null) {
          return reportError(t("site.write-site-parameters-latitude-longitude-true-2"))
        }
        const parsed = parseNumberInput(maxHeightInput)
        if (!parsed.ok) return reportError(t("site.height-limit-0", { 0: parsed.reason }))
        if (parsed.value !== undefined && !(parsed.value > 0)) {
          return reportError(t("site.the-height-limit-must-be-a-finite-number"))
        }
        const constraints = { ...(context.constraints ?? {}) }
        if (parsed.value === undefined) delete constraints.maxHeight
        else constraints.maxHeight = parsed.value
        const nextContext = {
          ...context,
          constraints: Object.keys(constraints).length > 0 ? constraints : undefined,
        }
        state.set({ busy: true })
        const written = await session.writeContext(nextContext)
        if (!written.ok) {
          state.set({ busy: false })
          return reportError(written.message)
        }
        state.set({
          busy: false,
          context: written.context,
          cityId: cityIdOfContext(written.context),
          status: {
            kind: 'info',
            message:
              parsed.value === undefined
                ? t("site.cleared-the-planned-height-limit-one-undo")
                : t("site.planned-height-limit-set-0-one-undo", { 0: formatLengthMm(parsed.value) }),
          },
        })
      }

      /**
       * 写地形（`terrain` 为 `null` = 清除）：只改 `SiteContext.terrain`。
       *
       * 与控高一样走 `session.writeContext`（一次 GET + 一次 POST = 一条 undo）。
       * 失败时保留原上下文，不留下"面板显示新地形、文档还是旧的"。
       *
       * @param {object|null} terrain
       * @param {string} successMessage
       */
      async function writeTerrain(terrain, successMessage) {
        if (state.get().busy === true) return
        const context = state.get().context
        if (context === null) {
          return reportError(t("site.write-site-parameters-latitude-longitude-true-3"))
        }
        const nextContext = { ...context }
        if (terrain === null) delete nextContext.terrain
        else nextContext.terrain = terrain
        state.set({ busy: true })
        const written = await session.writeContext(nextContext)
        if (!written.ok) {
          state.set({ busy: false })
          return reportError(written.message)
        }
        terrainStatusOverride = null
        state.set({
          busy: false,
          context: written.context,
          cityId: cityIdOfContext(written.context),
          terrainNote: null,
          status: { kind: 'info', message: t("site.0-one-undo", { 0: successMessage }) },
        })
        terrainStatus.textContent = successMessage
      }

      async function applyTerrainElevation() {
        if (state.get().busy === true) return
        const parsed = parseNumberInput(terrainElevationInput)
        if (!parsed.ok) return reportError(t("site.base-elevation-0", { 0: parsed.reason }))
        if (parsed.value === undefined) {
          return reportError(t("site.enter-a-base-elevation-mm-or-click-clear-terrain"))
        }
        await writeTerrain(
          { kind: 'elevation', elevation: parsed.value },
          t("site.site-base-elevation-set-0-mm", { 0: parsed.value }),
        )
      }

      async function importTerrainHeightmap() {
        if (state.get().busy === true) return
        const parsed = parseTerrainImportText(terrainHeightmapInput.value)
        if (!parsed.ok) {
          terrainStatusOverride = parsed.reason
          terrainStatus.textContent = parsed.reason
          return reportError(parsed.reason)
        }
        await writeTerrain(
          parsed.terrain,
          t("site.elevation-grid-imported-0-1", { 0: parsed.terrain.rows, 1: parsed.terrain.cols }),
        )
      }

      /** 场地摘要 → Markdown 文本（不写文件）；有剪贴板就复制，否则发到提示栏。 */
      function copySiteSummary() {
        const summary = describeSiteState(state.get())
        if (summary.ok !== true) {
          return reportError(summary.reason ?? t("site.no-site-context-yet"))
        }
        const markdown = describeSiteMarkdown(state.get())
        const nav = typeof globalThis !== 'undefined' ? globalThis.navigator : undefined
        const clipboard = nav === null || nav === undefined ? undefined : nav.clipboard
        if (clipboard !== undefined && clipboard !== null && typeof clipboard.writeText === 'function') {
          void Promise.resolve(clipboard.writeText(markdown)).then(
            () => setStatus('info', t("site.site-summary-copied-as-markdown-no-file-written")),
            (error) => {
              setStatus(
                'warn',
                t("site.copy-failed-0-the-summary-was-sent-to-the-hint", { 0: error instanceof Error ? error.message : String(error) }),
              )
              if (notify !== null) notify(markdown, 'info')
            },
          )
          return
        }
        setStatus('warn', t("site.this-host-has-no-clipboard-api-the-summary-was"))
        if (notify !== null) notify(markdown, 'info')
      }

      /* ── 控件 → 动作 ───────────────────────────────────────── */
      citySelect.addEventListener('change', () => {
        const city = findSiteCity(citySelect.value)
        if (city === undefined) {
          state.set({ cityId: 'custom' })
          return
        }
        latitudeInput.value = city.lat.toFixed(4)
        longitudeInput.value = city.lng.toFixed(4)
        void applyLocation({ cityName: city.name })
      })
      latitudeInput.addEventListener('change', () => void applyLocation())
      longitudeInput.addEventListener('change', () => void applyLocation())
      altitudeInput.addEventListener('change', () => void applyLocation())
      trueNorthInput.addEventListener('change', () => {
        const parsed = parseNumberInput(trueNorthInput)
        if (parsed.ok && parsed.value !== undefined) updateCompass(normalizeTrueNorthDeg(parsed.value))
        void applyLocation()
      })
      compass.addEventListener('click', (event) => {
        const element = event?.currentTarget ?? compass
        const rect =
          typeof element?.getBoundingClientRect === 'function'
            ? element.getBoundingClientRect()
            : null
        if (rect === null || !(rect.width > 0) || !(rect.height > 0)) return
        const deltaX = (event?.clientX ?? 0) - (rect.left + rect.width / 2)
        const deltaY = (event?.clientY ?? 0) - (rect.top + rect.height / 2)
        if (Math.hypot(deltaX, deltaY) < 4) return
        // 屏幕 y 向下：atan2(dx, -dy) 给出"顺时针从正上方算起"的角度（= 真北偏角）。
        const degrees = (Math.atan2(deltaX, -deltaY) * 180) / Math.PI
        trueNorthInput.value = degrees.toFixed(2)
        updateCompass(degrees)
        void applyLocation()
      })
      reloadButton.addEventListener('click', () => void refreshDocument())
      bindButton.addEventListener('click', () => void bindBoundary())
      generateButton.addEventListener('click', () => void generateSetback())
      maxHeightInput.addEventListener('change', () => void applyMaxHeight())
      envelopeToggle.addEventListener('change', () => {
        state.set({ envelopeVisible: envelopeToggle.checked === true })
        if (envelopeToggle.checked === true && state.get().context?.constraints?.maxHeight === undefined) {
          setStatus('warn', t("site.the-envelope-needs-a-planned-height-limit-enter"))
        }
      })
      occludersVisibleToggle.addEventListener('change', () => {
        state.set({ occludersVisible: occludersVisibleToggle.checked === true })
        if (
          occludersVisibleToggle.checked === true &&
          (state.get().context?.contextOccluders ?? []).length === 0
        ) {
          setStatus('warn', t("site.no-surrounding-occluders-are-marked-tick-them"))
        }
      })
      terrainElevationApply.addEventListener('click', () => void applyTerrainElevation())
      terrainClear.addEventListener('click', () => {
        terrainHeightmapInput.value = ''
        void writeTerrain(null, t("site.cleared-site-terrain"))
      })
      terrainImportButton.addEventListener('click', () => void importTerrainHeightmap())
      copySummaryButton.addEventListener('click', () => copySiteSummary())

      let offSceneMesh = null
      if (viewport !== null && typeof viewport.onSceneMeshChange === 'function') {
        offSceneMesh = viewport.onSceneMeshChange(() => refreshSceneBodies())
      }
      refreshSceneBodies()

      const offState = state.subscribe((snapshot) => refresh(snapshot))
      refresh(state.get())
      void refreshDocument()

      return () => {
        offState()
        if (typeof offSceneMesh === 'function') offSceneMesh()
        root.remove()
      }
    },
  }
}
