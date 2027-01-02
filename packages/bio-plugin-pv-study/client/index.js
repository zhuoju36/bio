/**
 * 光伏方案摘要插件的客户端入口（ADR-0108 M0）。
 *
 * 通过跨插件只读服务 `pv.project.v1` 读取最近一次有效项目与派生摘要；不 import
 * 布置插件、不自己重算容量。服务缺失或尚未发布时显示可读原因。M0 不包含
 * 发电量 / 气象，`pv.result.v1` 在 M1 由真正的评估插件发布。
 */
import { subscribeLocale, t } from './i18n.js'
import { PV_STUDY_STYLES } from './styles.js'

export const PV_STUDY_PLUGIN_ID = 'bio-plugin-pv-study'
export const PV_STUDY_PANEL_ID = 'bio-plugin-pv-study.summary'
const PV_PROJECT_SERVICE_ID = 'pv.project.v1'

function element(doc, tag, className) {
  const node = doc.createElement(tag)
  if (className !== undefined && className !== '') node.className = className
  return node
}

function row(doc, label, value) {
  const line = element(doc, 'div', 'bio-pv-summary-row')
  const left = element(doc, 'span', 'bio-pv-summary-label')
  left.textContent = label
  const right = element(doc, 'span', 'bio-pv-summary-value')
  right.textContent = value
  line.append(left, right)
  return line
}

function formatNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '—'
}

const plugin = {
  id: PV_STUDY_PLUGIN_ID,
  apply(api) {
    if (api === null || typeof api !== 'object' || typeof api.registerPanel !== 'function') {
      throw new Error('bio-plugin-pv-study: host facade must provide api.registerPanel(panel)')
    }
    const disposers = []
    const injectStylesOnce =
      typeof api.injectStylesOnce === 'function' ? api.injectStylesOnce : null

    const panel = {
      id: PV_STUDY_PANEL_ID,
      get title() {
        return t('pv.study.panel-title')
      },
      slot: 'right',
      group: 'results',
      order: 20,
      mount(container) {
        const doc = container?.ownerDocument ?? globalThis.document
        if (doc === null || typeof doc?.createElement !== 'function') {
          throw new TypeError('光伏方案摘要面板需要 DOM 容器。')
        }
        if (injectStylesOnce !== null) injectStylesOnce('bio-plugin-pv-study.styles', PV_STUDY_STYLES)

        const root = element(doc, 'div', 'bio-pv-summary')
        root.dataset.role = 'pv-study-panel'
        const heading = element(doc, 'h3', 'bio-pv-summary-heading')
        heading.textContent = t('pv.study.heading')
        root.append(heading)

        const section = element(doc, 'section', 'bio-pv-summary-section')
        const rows = {
          roofs: row(doc, t('pv.study.roofs'), '—'),
          arrays: row(doc, t('pv.study.arrays'), '—'),
          modules: row(doc, t('pv.study.modules'), '—'),
          capacity: row(doc, t('pv.study.capacity'), '—'),
          area: row(doc, t('pv.study.module-area'), '—'),
        }
        section.append(rows.roofs, rows.arrays, rows.modules, rows.capacity, rows.area)
        root.append(section)

        const message = element(doc, 'p', 'bio-pv-summary-note')
        message.dataset.role = 'pv-study-message'
        message.textContent = t('pv.study.waiting')
        const note = element(doc, 'p', 'bio-pv-summary-note')
        note.textContent = t('pv.study.note')
        root.append(message, note)
        container.replaceChildren(root)

        function clearRows() {
          rows.roofs.children[1].textContent = '—'
          rows.arrays.children[1].textContent = '—'
          rows.modules.children[1].textContent = '—'
          rows.capacity.children[1].textContent = '—'
          rows.area.children[1].textContent = '—'
        }

        let serviceState = 'waiting'
        let lastSnapshot = null

        function render(snapshot) {
          lastSnapshot = snapshot ?? null
          if (lastSnapshot === null) {
            clearRows()
            message.textContent = t('pv.study.waiting')
            return
          }
          const summary = lastSnapshot.derived?.summary
          if (summary === null || summary === undefined) {
            clearRows()
            message.textContent = t('pv.study.waiting')
            return
          }
          rows.roofs.children[1].textContent = String(summary.roofCount)
          rows.arrays.children[1].textContent = String(summary.arrayCount)
          rows.modules.children[1].textContent = String(summary.moduleCount)
          rows.capacity.children[1].textContent = `${formatNumber(summary.dcCapacityKWp)} ${t('pv.study.unit-kwp')}`
          rows.area.children[1].textContent = `${formatNumber(summary.moduleAreaM2)} ${t('pv.study.unit-m2')}`
          message.textContent = ''
        }

        function applyLocale() {
          heading.textContent = t('pv.study.heading')
          rows.roofs.children[0].textContent = t('pv.study.roofs')
          rows.arrays.children[0].textContent = t('pv.study.arrays')
          rows.modules.children[0].textContent = t('pv.study.modules')
          rows.capacity.children[0].textContent = t('pv.study.capacity')
          rows.area.children[0].textContent = t('pv.study.module-area')
          note.textContent = t('pv.study.note')
          if (serviceState === 'no-service') {
            message.textContent = t('pv.study.no-service')
          } else if (serviceState === 'waiting') {
            message.textContent = t('pv.study.waiting')
          } else {
            render(lastSnapshot)
          }
        }

        let offInner = null
        let offService = null
        function detachInner() {
          if (typeof offInner === 'function') offInner()
          offInner = null
        }
        function attachService(service) {
          detachInner()
          if (service === null || service === undefined) {
            serviceState = 'no-service'
            lastSnapshot = null
            clearRows()
            message.textContent = t('pv.study.no-service')
            return
          }
          if (typeof service.subscribe === 'function') {
            serviceState = 'attached'
            offInner = service.subscribe((snapshot) => render(snapshot))
          } else if (typeof service.get === 'function') {
            serviceState = 'attached'
            render(service.get())
          } else {
            serviceState = 'no-service'
            lastSnapshot = null
            clearRows()
            message.textContent = t('pv.study.no-service')
          }
        }

        const services = api.services
        if (
          services !== null &&
          typeof services === 'object' &&
          typeof services.subscribe === 'function'
        ) {
          offService = services.subscribe(PV_PROJECT_SERVICE_ID, (service) => attachService(service))
        } else {
          serviceState = 'no-service'
          message.textContent = t('pv.study.no-service')
        }
        if (offService === null && typeof services?.get === 'function') {
          attachService(services.get(PV_PROJECT_SERVICE_ID))
        }

        const offLocale = subscribeLocale(applyLocale)

        return () => {
          offLocale()
          detachInner()
          if (typeof offService === 'function') offService()
        }
      },
    }

    disposers.push(api.registerPanel(panel))

    if (
      typeof api.registerRibbonCommand === 'function' &&
      api.shell !== null &&
      typeof api.shell === 'object' &&
      typeof api.shell.openPanel === 'function'
    ) {
      disposers.push(
        api.registerRibbonCommand({
          id: 'pv.study.summary',
          title: () => t('pv.study.command.summary'),
          tab: 'pv',
          group: 'pv-evaluate',
          groupLabel: () => t('pv.study.panel-title'),
          order: 90,
          run: () => api.shell.openPanel(PV_STUDY_PANEL_ID),
        }),
      )
    }

    return () => {
      for (const dispose of [...disposers].reverse()) {
        try {
          dispose()
        } catch (error) {
          console.error('[bio-plugin-pv-study] 注销贡献失败', error)
        }
      }
    }
  },
}

export default plugin
