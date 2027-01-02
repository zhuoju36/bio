/**
 * 「日照参数」面板（M1，ADR-0064 §2）。
 *
 * 面板是**唯一**的用户输入面：城市/经纬度、真北偏角、计算日、时刻滑块
 * （0–24 h，步长 1 min）、阴影与轨迹开关。它只写 `viewer-state`，不直接
 * 操作 three 对象——同一个状态被场景 provider 订阅，因此"拖滑块 → 视口
 * 阴影跟着动"是同一条数据链路，而不是两套各写各的。
 *
 * ## 无三维视口时
 *
 * `api.viewport` 是 facade 上的**可选**字段（见 `bio-ui/src/client-plugin.ts`）。
 * 缺席时面板仍然可挂载（用户能看到参数与太阳位置读数），但顶部给出可读的
 * 「三维视口未就绪」提示——不装出一个"能拖但看不到任何效果"的假面板。
 * 视口存在但还没附着宿主时给的是较轻的"等待宿主"提示。
 *
 * ## 为什么不用 `api.ui` 原语
 *
 * 原语（Button/Field/…）是宿主给"表格/对话框"用的；本面板是**连续输入**
 * （滑块 + 数字框），需要与读数、单位、宽度一起控制。用原生 `<input>` 反而
 * 与右栏其它参数面板（属性/分析）的排版一致，也不会因为宿主没转发某个
 * 原语而崩。所有样式走 `.bio-sunlight-*` class（见 `styles.js`）。
 *
 * 不 import three、不 import 其它插件：面板只依赖 `viewer-state` 与 i18n。
 */

import {
  CITY_PRESETS,
  SOLAR_DAY_PRESETS,
  findCityPreset,
  solarDayPresetIdOf,
  stateInstantUtcMs,
  stateSunlightInput,
} from './viewer-state.js'
import { solarPosition } from '@building-in-one/bio-solar'
import { t } from './i18n.js'

/** 面板 id（带插件命名空间；宿主按它去重与定位）。 */
export const SUNLIGHT_PANEL_ID = 'bio-plugin-sunlight.settings'

/** 把 0–1440 的当地分钟数格式化成 `HH:MM`（1440 → `24:00`）。 */
export function formatClock(minutes) {
  const total = Math.max(0, Math.min(1440, Math.round(minutes)))
  const hours = Math.floor(total / 60)
  const mins = total % 60
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`
}

/** 把 UTC 毫秒格式化成**当地** `HH:MM`（无值 → `—`）。 */
export function formatLocalTime(utcMs, timeZoneOffsetMinutes) {
  if (typeof utcMs !== 'number' || !Number.isFinite(utcMs)) return '—'
  const shifted = new Date(utcMs + timeZoneOffsetMinutes * 60000)
  return formatClock(shifted.getUTCHours() * 60 + shifted.getUTCMinutes())
}

function createElement(doc, tagName, className, text) {
  const element = doc.createElement(tagName)
  if (className !== undefined) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

/**
 * 创建面板描述符。
 *
 * @param {{
 *   state: ReturnType<typeof import('./viewer-state.js').createViewerState>,
 *   viewport: object | null | undefined,
 *   injectStylesOnce?: ((id: string, css: string) => unknown) | null,
 * }} options
 */
export function createSunlightSettingsPanel(options) {
  const state = options?.state
  if (state === null || typeof state !== 'object' || typeof state.get !== 'function') {
    throw new TypeError('createSunlightSettingsPanel 需要 viewer-state 实例。')
  }
  const viewport = options.viewport ?? null
  // M2 场地联动：来源读数（场地/本地）与地形文字。没有服务时传 null。
  const siteLink = options.siteLink ?? null

  return {
    id: SUNLIGHT_PANEL_ID,
    title: t('sunlight.panel.title'),
    slot: 'right',
    group: 'analysis',
    order: 30,
    mount(container, context) {
      void context
      const doc = container?.ownerDocument ?? globalThis.document
      if (doc === null || typeof doc?.createElement !== 'function') {
        throw new TypeError('日照参数面板需要 DOM 容器（container.ownerDocument）。')
      }
      if (typeof options.injectStylesOnce === 'function') {
        // 样式经宿主注入器（P0）：同一文档只插一次，卸载后不残留第二份。
        options.injectStylesOnce(SUNLIGHT_PANEL_ID, options.styles ?? '')
      }

      const root = createElement(doc, 'div', 'bio-sunlight-panel')
      root.dataset.role = 'sunlight-panel'

      /* ── 视口提示（缺失/未附着） ─────────────────────────────── */
      const warning = createElement(doc, 'p', 'bio-sunlight-warning')
      warning.dataset.role = 'viewport-warning'
      root.append(warning)

      // 空场景提示：太阳轨迹按模型包围盒定尺度，没有模型时不会画（真机验收
      // 截图确认过：只有默认网格时看不到轨迹）。面板解释原因，别让用户以为坏了。
      const emptySceneHint = createElement(doc, 'p', 'bio-sunlight-warning')
      emptySceneHint.dataset.role = 'sunlight-empty-scene'
      emptySceneHint.hidden = true
      emptySceneHint.textContent = t('sunlight.empty-scene')
      root.append(emptySceneHint)

      /** 场景里有没有模型（拿不到 viewport/sceneMesh 时不提示，不猜）。 */
      function sceneHasModel() {
        if (viewport === null || typeof viewport.sceneMesh !== 'function') return true
        try {
          const snapshot = viewport.sceneMesh()
          return snapshot !== null && Array.isArray(snapshot.meshes) && snapshot.meshes.length > 0
        } catch {
          return true
        }
      }

      function updateViewportWarning(stateSnapshot) {
        void stateSnapshot
        emptySceneHint.hidden = !(viewport !== null && viewport.attached !== false && !sceneHasModel())
        if (viewport === null) {
          warning.textContent = t('sunlight.viewport-missing')
          warning.hidden = false
          return
        }
        const attached = viewport.attached
        if (attached === false) {
          warning.textContent = t('sunlight.viewport-waiting')
          warning.hidden = false
          return
        }
        warning.hidden = true
        warning.textContent = ''
      }

      /* ── 场地与气象 ──────────────────────────────────────────── */
      const siteSection = createElement(doc, 'section', 'bio-sunlight-section')
      siteSection.append(
        createElement(doc, 'h3', 'bio-sunlight-section-title', t('sunlight.group.site')),
      )

      const cityRow = createElement(doc, 'div', 'bio-sunlight-row')
      cityRow.append(createElement(doc, 'label', 'bio-sunlight-label', t('sunlight.field.city')))
      const citySelect = createElement(doc, 'select', 'bio-sunlight-select')
      citySelect.dataset.role = 'sunlight-city'
      citySelect.setAttribute('aria-label', t('sunlight.field.city'))
      for (const city of CITY_PRESETS) {
        const option = doc.createElement('option')
        option.value = city.id
        option.textContent = t('sunlight.city.option', {
          name: t(`sunlight.city.${city.id}`),
          latitude: city.latitude.toFixed(2),
          longitude: city.longitude.toFixed(2),
        })
        citySelect.append(option)
      }
      const customOption = doc.createElement('option')
      customOption.value = 'custom'
      customOption.textContent = t('sunlight.field.custom')
      citySelect.append(customOption)
      cityRow.append(citySelect)
      siteSection.append(cityRow)

      function numberField({ label, role, min, max, step, hint }) {
        const row = createElement(doc, 'div', 'bio-sunlight-row')
        row.append(createElement(doc, 'label', 'bio-sunlight-label', label))
        const input = createElement(doc, 'input', 'bio-sunlight-input')
        input.type = 'number'
        input.dataset.role = role
        input.setAttribute('aria-label', hint ?? label)
        input.setAttribute('min', String(min))
        input.setAttribute('max', String(max))
        input.setAttribute('step', String(step))
        if (hint !== undefined) input.title = hint
        row.append(input)
        siteSection.append(row)
        return input
      }

      const latitudeInput = numberField({
        label: t('sunlight.field.latitude'),
        role: 'sunlight-latitude',
        min: -90,
        max: 90,
        step: 0.01,
      })
      const longitudeInput = numberField({
        label: t('sunlight.field.longitude'),
        role: 'sunlight-longitude',
        min: -180,
        max: 180,
        step: 0.01,
      })
      const trueNorthInput = numberField({
        label: t('sunlight.field.true-north'),
        role: 'sunlight-true-north',
        min: -360,
        max: 360,
        step: 0.5,
        hint: t('sunlight.field.true-north-hint'),
      })

      /* ── 时刻与阴影 ──────────────────────────────────────────── */
      const timeSection = createElement(doc, 'section', 'bio-sunlight-section')
      timeSection.append(
        createElement(doc, 'h3', 'bio-sunlight-section-title', t('sunlight.group.time')),
      )

      const dateRow = createElement(doc, 'div', 'bio-sunlight-row')
      dateRow.append(createElement(doc, 'label', 'bio-sunlight-label', t('sunlight.field.date')))
      const dateSelect = createElement(doc, 'select', 'bio-sunlight-select')
      dateSelect.dataset.role = 'sunlight-date'
      dateSelect.setAttribute('aria-label', t('sunlight.field.date'))
      for (const preset of SOLAR_DAY_PRESETS) {
        const option = doc.createElement('option')
        option.value = preset.id
        option.textContent = t(`sunlight.day.${preset.id}`)
        dateSelect.append(option)
      }
      const customDateOption = doc.createElement('option')
      customDateOption.value = 'custom'
      customDateOption.textContent = t('sunlight.field.custom')
      dateSelect.append(customDateOption)
      dateRow.append(dateSelect)
      timeSection.append(dateRow)

      const timeRow = createElement(doc, 'div', 'bio-sunlight-row')
      timeRow.append(createElement(doc, 'label', 'bio-sunlight-label', t('sunlight.field.time')))
      const slider = createElement(doc, 'input', 'bio-sunlight-slider')
      slider.type = 'range'
      slider.dataset.role = 'sunlight-time'
      slider.setAttribute('aria-label', t('sunlight.field.time'))
      slider.setAttribute('min', '0')
      slider.setAttribute('max', '1440')
      slider.setAttribute('step', '1')
      const timeValue = createElement(doc, 'span', 'bio-sunlight-value')
      timeValue.dataset.role = 'sunlight-time-value'
      const timeField = createElement(doc, 'div', 'bio-sunlight-checkline')
      timeField.append(slider, timeValue)
      timeRow.append(timeField)
      timeSection.append(timeRow)

      function checkField(label, role) {
        const row = createElement(doc, 'div', 'bio-sunlight-checkline')
        const input = createElement(doc, 'input')
        input.type = 'checkbox'
        input.dataset.role = role
        input.setAttribute('aria-label', label)
        const text = createElement(doc, 'label', 'bio-sunlight-label', label)
        row.append(input, text)
        timeSection.append(row)
        return input
      }

      const shadowInput = checkField(t('sunlight.field.shadow'), 'sunlight-shadow')
      const pathInput = checkField(t('sunlight.field.path'), 'sunlight-path')
      root.append(siteSection, timeSection)

      /* ── 太阳位置读数 ───────────────────────────────────────── */
      const analysisSection = createElement(doc, 'section', 'bio-sunlight-section')
      analysisSection.append(
        createElement(doc, 'h3', 'bio-sunlight-section-title', t('sunlight.group.analysis')),
      )
      const readout = createElement(doc, 'dl', 'bio-sunlight-readout')
      readout.dataset.role = 'sunlight-readout'
      const readoutRows = [
        ['altitude', 'sunlight.readout.altitude'],
        ['azimuth', 'sunlight.readout.azimuth'],
        ['declination', 'sunlight.readout.declination'],
        ['sunrise', 'sunlight.readout.sunrise'],
        ['sunset', 'sunlight.readout.sunset'],
        ['solar-noon', 'sunlight.readout.solar-noon'],
        ['location-source', 'sunlight.readout.location-source'],
        ['true-north-source', 'sunlight.readout.true-north-source'],
        ['site-terrain', 'sunlight.readout.site-terrain'],
      ]
      const readoutValues = new Map()
      for (const [role, key] of readoutRows) {
        const dt = createElement(doc, 'dt', undefined, t(key))
        const dd = createElement(doc, 'dd')
        dd.dataset.role = `sunlight-readout-${role}`
        readoutValues.set(role, dd)
        readout.append(dt, dd)
      }
      const analysisNote = createElement(doc, 'p', 'bio-sunlight-note')
      analysisNote.dataset.role = 'sunlight-note'
      analysisSection.append(readout, analysisNote)
      root.append(analysisSection)

      const footer = createElement(doc, 'p', 'bio-sunlight-footer', t('sunlight.footer'))
      root.append(footer)
      container.append(root)

      let syncing = false

      /** 把状态回填到控件（用户正在输入的控件不覆盖）。 */
      function syncControls(stateSnapshot) {
        syncing = true
        citySelect.value = stateSnapshot.cityId
        if (doc.activeElement !== latitudeInput) latitudeInput.value = stateSnapshot.latitude.toFixed(4)
        if (doc.activeElement !== longitudeInput) {
          longitudeInput.value = stateSnapshot.longitude.toFixed(4)
        }
        if (doc.activeElement !== trueNorthInput) {
          trueNorthInput.value = stateSnapshot.trueNorthDeg.toFixed(2)
        }
        dateSelect.value = solarDayPresetIdOf(stateSnapshot)
        if (doc.activeElement !== slider) slider.value = String(stateSnapshot.minutesOfDay)
        timeValue.textContent = formatClock(stateSnapshot.minutesOfDay)
        shadowInput.checked = stateSnapshot.shadowEnabled
        pathInput.checked = stateSnapshot.pathVisible
        syncing = false
      }

      /** 用当前状态计算并刷新太阳位置读数。 */
      function syncReadout(stateSnapshot) {
        let position
        try {
          position = solarPosition({
            ...stateSunlightInput(stateSnapshot),
            date: stateInstantUtcMs(stateSnapshot),
            timeZoneOffsetMinutes: stateSnapshot.timeZoneOffsetMinutes,
          })
        } catch (error) {
          analysisNote.textContent = error instanceof Error ? error.message : String(error)
          return
        }
        readoutValues.get('altitude').textContent = `${position.altitude.toFixed(2)}°`
        readoutValues.get('azimuth').textContent = `${position.azimuth.toFixed(2)}°`
        readoutValues.get('declination').textContent = `${position.declination.toFixed(2)}°`
        readoutValues.get('sunrise').textContent = formatLocalTime(
          position.sunrise,
          stateSnapshot.timeZoneOffsetMinutes,
        )
        readoutValues.get('sunset').textContent = formatLocalTime(
          position.sunset,
          stateSnapshot.timeZoneOffsetMinutes,
        )
        readoutValues.get('solar-noon').textContent = formatLocalTime(
          position.solarNoon,
          stateSnapshot.timeZoneOffsetMinutes,
        )
        if (position.polar === 'day') {
          analysisNote.textContent = t('sunlight.readout.polar-day')
        } else if (position.polar === 'night') {
          analysisNote.textContent = t('sunlight.readout.polar-night')
        } else if (position.altitude <= 0) {
          analysisNote.textContent = t('sunlight.readout.below-horizon')
        } else {
          analysisNote.textContent = ''
        }
      }

      /**
       * 场地联动读数（M2）：经纬度/真北的来源 + 场地地形。
       *
       * 来源是 `viewer-state` 的字段（场地默认值 → `'site'`，用户改过 → `'local'`），
       * 不是"有没有 site 服务"：用户覆盖之后即使场地还在，也应当显示「本地」。
       */
      function syncSiteReadout(stateSnapshot) {
        const sourceText = (source) =>
          source === 'site' ? t('sunlight.source.site') : t('sunlight.source.local')
        readoutValues.get('location-source').textContent = sourceText(
          stateSnapshot.locationSource,
        )
        readoutValues.get('true-north-source').textContent = sourceText(
          stateSnapshot.trueNorthSource,
        )
        const context = siteLink === null ? null : siteLink.getContext()
        readoutValues.get('site-terrain').textContent =
          context === null || siteLink === null ? '—' : siteLink.terrainText()
      }

      function refreshFromState() {
        const stateSnapshot = state.get()
        updateViewportWarning(stateSnapshot)
        syncControls(stateSnapshot)
        syncReadout(stateSnapshot)
        syncSiteReadout(stateSnapshot)
      }

      /* ── 输入 → 状态 ───────────────────────────────────────── */
      citySelect.addEventListener('change', () => {
        const city = findCityPreset(citySelect.value)
        if (city === undefined) {
          state.set({ cityId: 'custom' })
          return
        }
        state.set({
          cityId: city.id,
          latitude: city.latitude,
          longitude: city.longitude,
          timeZoneOffsetMinutes: city.timeZoneOffsetMinutes,
          // M3：城市预设自带建筑气候区划（规范判定的阈值由它决定），
          // 切城市时一并带过去；用户仍可在「累计日照」面板里改区划。
          climateZone: city.climateZone,
          // M2 场地联动：用户选了城市 = 位置来源改为本地，之后场地再变不覆盖。
          locationSource: 'local',
        })
      })

      function bindNumber(input, apply) {
        input.addEventListener('input', () => {
          const value = Number(input.value)
          if (!Number.isFinite(value)) return
          apply(value)
        })
      }
      bindNumber(latitudeInput, (value) =>
        state.set({
          cityId: 'custom',
          latitude: Math.max(-90, Math.min(90, value)),
          locationSource: 'local',
        }),
      )
      bindNumber(longitudeInput, (value) =>
        state.set({
          cityId: 'custom',
          longitude: Math.max(-180, Math.min(180, value)),
          locationSource: 'local',
        }),
      )
      bindNumber(trueNorthInput, (value) =>
        state.set({ trueNorthDeg: value, trueNorthSource: 'local' }),
      )

      dateSelect.addEventListener('change', () => {
        if (dateSelect.value === 'custom') return
        const preset = SOLAR_DAY_PRESETS.find((candidate) => candidate.id === dateSelect.value)
        if (preset === undefined) return
        state.set({ month: preset.month, day: preset.day })
      })

      slider.addEventListener('input', () => {
        const minutes = Number(slider.value)
        if (!Number.isFinite(minutes)) return
        state.set({ minutesOfDay: minutes })
      })
      shadowInput.addEventListener('change', () => {
        state.set({ shadowEnabled: shadowInput.checked })
      })
      pathInput.addEventListener('change', () => {
        state.set({ pathVisible: pathInput.checked })
      })

      const offState = state.subscribe(() => {
        if (syncing) return
        refreshFromState()
      })
      refreshFromState()

      return () => {
        offState()
        root.remove()
      }
    },
  }
}
