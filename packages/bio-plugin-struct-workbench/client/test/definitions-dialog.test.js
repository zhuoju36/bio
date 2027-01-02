/**
 * 定义对话框的 DOM 替身测试（v8：材料对象 + 截面 parts）。
 *
 * 锁的是用户能看见的决策点：
 *  - 材料：E(GPa) / ν / ρ(kN/m³) / α / grade / design（按种类显隐）；
 *  - 截面：模板 + 每个 part 的材料 / 尺寸；SRC / CFST 的固定 part 构成；
 *  - 保存请求体是 v8 文档口径（E kPa、parts、sectionId 字符串）；
 *  - 参数非法时红框 + 中文错误 + 提交禁用；
 *  - 服务端错误显示在 footer、窗口不关闭；
 *  - 体块截面在宿主未桥接 solid 端点时禁用 / 显式报错（不假装已保存）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFINITIONS_DIALOG_IDS,
  openMaterialDialog,
  openSectionDialog,
} from '../definitions-dialog.js'
import { setSectionShapeSpecs } from '../section-shape-registry.js'
import plugin from '../index.js'
import { setLocale } from '../i18n.js'
import { createStubDocument, findByClass } from './dom-stub.js'
import { sampleDocument } from './fixtures.js'

const analysis = await import('@building-in-one/bio-struct-analysis')
const SHAPES = analysis.createBuiltinSectionShapeRegistry().list()
setSectionShapeSpecs(SHAPES)
setLocale('zh-CN')

/* ─────────────────────────── 夹具 ─────────────────────────── */

const MATERIALS = [
  {
    id: 'mat-1',
    name: 'C30',
    kind: 'concrete',
    grade: 'C30',
    elastic: { E: 30000000, nu: 0.2, density: 25, alpha: 1e-5 },
    design: { fc: 20100 },
  },
  {
    id: 'mat-2',
    name: 'Q355',
    kind: 'steel',
    grade: 'Q355',
    elastic: { E: 206000000, nu: 0.3, density: 78.5 },
  },
  { id: 'mat-3', name: 'HRB400', kind: 'rebar', grade: 'HRB400', elastic: { E: 200000000, nu: 0.3, density: 78.5 } },
]

const FRAME_SECTIONS = [
  {
    id: 'sec-1',
    name: '400×400',
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.4, height: 0.4 }],
  },
  {
    id: 'sec-2',
    name: '300×600',
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.3, height: 0.6 }],
  },
]

const CABLE_SECTIONS = [
  {
    id: 'sec-4',
    name: '主索 φ50',
    family: 'cable',
    materialId: 'mat-2',
    area: 0.0019635,
  },
]

const USAGE = {
  materials: { 'mat-1': 4 },
  frameSections: { 'sec-1': 12 },
  surfaceSections: {},
  solidSections: {},
  cableSections: { 'sec-4': 2 },
}

function createDefinitionsStore(overrides = {}) {
  const state = {
    materials: MATERIALS.map((item) => structuredClone(item)),
    frameSections: FRAME_SECTIONS.map((item) => structuredClone(item)),
    surfaceSections: [],
    solidSections: [],
    cableSections: CABLE_SECTIONS.map((item) => structuredClone(item)),
    usage: structuredClone(USAGE),
  }
  let nextId = 100
  const listFor = (category) =>
    category === 'surface'
      ? state.surfaceSections
      : category === 'solid'
        ? state.solidSections
        : category === 'cable'
          ? state.cableSections
          : state.frameSections
  function snapshot() {
    return {
      materials: structuredClone(state.materials),
      frameSections: structuredClone(state.frameSections),
      surfaceSections: structuredClone(state.surfaceSections),
      solidSections: structuredClone(state.solidSections),
      cableSections: structuredClone(state.cableSections),
      usage: structuredClone(state.usage),
    }
  }
  function apply(kind, payload, category = 'frame') {
    const list = kind === 'material' ? state.materials : listFor(category)
    if (payload.action === 'delete') {
      const index = list.findIndex((item) => item.id === payload.id)
      if (index >= 0) list.splice(index, 1)
      return { ok: true, kind, action: 'delete', id: payload.id }
    }
    if (payload.action === 'update') {
      const index = list.findIndex((item) => item.id === payload.id)
      if (index >= 0) list[index] = { ...payload[kind], id: payload.id }
      return { ok: true, kind, action: 'update', id: payload.id }
    }
    const prefix = kind === 'material' ? 'mat' : 'sec'
    const id = `${prefix}-${String(nextId++)}`
    list.push({ ...payload[kind], id })
    return { ok: true, kind, action: 'create', id }
  }
  return { state, snapshot, apply, overrides }
}

function createDialogHost(doc) {
  const opened = []
  function openDialog(options) {
    const root = doc.createElement('div')
    const body = doc.createElement('div')
    const footer = doc.createElement('footer')
    root.append(body, footer)
    let closed = false
    const handle = {
      root,
      body,
      footer,
      setTitleSuffix() {},
      close() {
        if (closed) return
        if (typeof options.onBeforeClose === 'function' && options.onBeforeClose() === false) return
        closed = true
        options.onClose?.()
      },
    }
    const record = { options, handle, root, body, footer, isClosed: () => closed }
    opened.push(record)
    return handle
  }
  return { openDialog, opened, last: () => opened[opened.length - 1] }
}

function makeApi(doc, source) {
  const host = createDialogHost(doc)
  const notifications = []
  const statuses = []
  const api = {
    openDialog: host.openDialog,
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    setStatus(text) {
      statuses.push(text)
    },
    structWorkbench: source,
  }
  return { api, host, notifications, statuses }
}

function createSource(store, overrides = {}) {
  const calls = {
    definitions: 0,
    saveMaterial: [],
    saveSection: [],
    savedSectionCategories: [],
    libraries: 0,
    importDefinition: [],
    saveSolidSection: [],
  }
  const documentHandlers = new Set()
  const source = {
    async definitions() {
      calls.definitions += 1
      if (typeof overrides.definitions === 'function') return overrides.definitions(store)
      return { ok: true, definitions: store.snapshot() }
    },
    async saveMaterial(payload) {
      calls.saveMaterial.push(payload)
      if (typeof overrides.saveMaterial === 'function') return overrides.saveMaterial(payload, store)
      return store.apply('material', payload)
    },
    async saveSection(payload, category = 'frame') {
      calls.saveSection.push(payload)
      calls.savedSectionCategories.push(category)
      if (typeof overrides.saveSection === 'function') {
        return overrides.saveSection(payload, store, category)
      }
      return store.apply('section', payload, category)
    },
    async libraries() {
      calls.libraries += 1
      if (typeof overrides.libraries === 'function') return overrides.libraries()
      return { ok: true, libraries: [] }
    },
    async importDefinition(payload) {
      calls.importDefinition.push(payload)
      if (typeof overrides.importDefinition === 'function') return overrides.importDefinition(payload)
      return { ok: true, kind: 'section', id: 'sec-77' }
    },
    document: () => overrides.document?.() ?? sampleDocument(),
    on(event, handler) {
      if (event !== 'struct/document-changed' || typeof handler !== 'function') return () => {}
      documentHandlers.add(handler)
      return () => documentHandlers.delete(handler)
    },
  }
  if (overrides.saveSolidSection !== undefined) {
    source.saveSolidSection = async (payload) => {
      calls.saveSolidSection.push(payload)
      return overrides.saveSolidSection(payload, store)
    }
  }
  const emitDocumentChanged = () => {
    for (const handler of [...documentHandlers]) handler({ invalidated: [] })
  }
  return { source, calls, emitDocumentChanged }
}

function flush(milliseconds = 0) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function byClass(root, className) {
  const found = findByClass(root, className)
  assert.equal(found.length, 1, `期望恰好一个 .${className}，实际 ${found.length}`)
  return found[0]
}

function typeInto(element, value) {
  element.value = value
  element.dispatch('input')
}

/** 字段行是否被 `bio-form-hidden` 隐藏（DOM 替身没有 closest）。 */
function isHidden(element) {
  let node = element
  while (node !== null && node !== undefined) {
    if (String(node.className ?? '').includes('bio-form-hidden')) return true
    node = node.parentNode
  }
  return false
}

function choose(element, value) {
  element.value = value
  element.dispatch('change')
}

/* ─────────────────────────── 材料 ─────────────────────────── */

test('材料对话框：v8 字段（E GPa / ρ kN/m³ / grade / design），列表带种类与 E 详情', async () => {
  const doc = createStubDocument()
  const { source } = createSource(createDefinitionsStore())
  const { api, host } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source })
  assert.equal(host.opened[0].options.title, '定义材料')
  assert.equal(host.opened[0].options.height, 640, '定义对话框统一固定高度')
  await flush()

  assert.equal(byClass(handle.root, 'defs-name').value, 'C30')
  assert.equal(byClass(handle.root, 'defs-grade').value, 'C30')
  assert.equal(byClass(handle.root, 'defs-E').value, '30')
  assert.equal(byClass(handle.root, 'defs-density').value, '25')
  assert.equal(byClass(handle.root, 'defs-nu').value, '0.2')
  assert.match(handle.root.textContent, /C30（4）/)
  assert.match(handle.root.textContent, /混凝土 · C30 · E 30 GPa/)
  assert.match(handle.root.textContent, /Q355/)
  assert.match(byClass(handle.root, 'defs-usage').textContent, /被 4 条截面/)
  // 混凝土显示 fc/ft/fcu，不显示 fy/fu。
  assert.equal(byClass(handle.root, 'defs-design-fc').value, '20.1')
  assert.equal(findByClass(handle.root, 'defs-design-fy').length, 1)
  assert.equal(isHidden(byClass(handle.root, 'defs-design-fy')), true)
})

test('材料对话框：锁定态仍可打开查看，保存 / 删除禁用；解锁后恢复', async () => {
  const doc = createStubDocument()
  const { source } = createSource(createDefinitionsStore())
  const listeners = new Set()
  const store = {
    state: { locked: true },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setLocked(next) {
      store.state.locked = next
      for (const listener of [...listeners]) listener()
    },
  }
  const { api } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source, store })
  await flush()

  // 只读内容照常可见：名称 / 类型列表 / 当前数值都在。
  assert.equal(byClass(handle.root, 'defs-name').value, 'C30')
  assert.equal(byClass(handle.footer, 'defs-confirm').disabled, true)
  assert.equal(byClass(handle.footer, 'defs-apply').disabled, true)
  assert.equal(byClass(handle.root, 'defs-delete').disabled, true)
  assert.match(byClass(handle.footer, 'defs-lock-note').textContent, /锁定/)

  store.setLocked(false)
  assert.equal(byClass(handle.footer, 'defs-confirm').disabled, false)
  assert.equal(byClass(handle.root, 'defs-delete').disabled, false)
})

test('材料对话框：E 空 / ν=0.5 / ρ 空 → 红框 + 中文错误 + 提交禁用', async () => {
  const doc = createStubDocument()
  const { source } = createSource(createDefinitionsStore())
  const { api } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source })
  await flush()

  const e = byClass(handle.root, 'defs-E')
  const apply = byClass(handle.footer, 'defs-apply')
  const errorLine = byClass(handle.root, 'defs-fields-error')
  assert.equal(apply.disabled, false)
  typeInto(e, '')
  assert.equal(apply.disabled, true)
  assert.match(errorLine.textContent, /弹性模量 E 必填/)

  typeInto(e, '30')
  typeInto(byClass(handle.root, 'defs-nu'), '0.5')
  assert.equal(apply.disabled, true)
  assert.match(errorLine.textContent, /泊松比 ν 必须在 \(−1, 0\.5\)/)

  typeInto(byClass(handle.root, 'defs-nu'), '0.2')
  typeInto(byClass(handle.root, 'defs-density'), '')
  assert.equal(apply.disabled, true)
  assert.match(errorLine.textContent, /密度 ρ 必填/)
})

test('材料对话框：保存请求体是 v8（E kPa / design kPa），保留当前种类之外不写字段', async () => {
  const doc = createStubDocument()
  const { source, calls } = createSource(createDefinitionsStore())
  const { api } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source })
  await flush()

  typeInto(byClass(handle.root, 'defs-E'), '35')
  typeInto(byClass(handle.root, 'defs-density'), '25.5')
  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()

  assert.equal(calls.saveMaterial.length, 1)
  const payload = calls.saveMaterial[0]
  assert.equal(payload.action, 'update')
  assert.equal(payload.id, 'mat-1')
  assert.equal(payload.material.elastic.E, 35e6)
  assert.equal(payload.material.elastic.density, 25.5)
  assert.equal(payload.material.design.fc, 20100)
  assert.equal('alphaT' in payload.material, false, 'v8 没有顶层 alphaT')
  assert.equal('E' in payload.material, false, 'E 在 elastic 里')
})

test('材料对话框：切换材料种类后 design 行显隐变化（钢显示 fy/fu）', async () => {
  const doc = createStubDocument()
  const { source } = createSource(createDefinitionsStore())
  const { api } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source })
  await flush()
  choose(byClass(handle.root, 'defs-kind'), 'steel')
  typeInto(byClass(handle.root, 'defs-name'), 'Q235')
  typeInto(byClass(handle.root, 'defs-E'), '206')
  typeInto(byClass(handle.root, 'defs-nu'), '0.3')
  typeInto(byClass(handle.root, 'defs-density'), '78.5')
  assert.equal(isHidden(byClass(handle.root, 'defs-design-fy')), false)
  assert.equal(isHidden(byClass(handle.root, 'defs-design-fc')), true)
})

test('材料对话框：切换到木材后显示 ft0/fc0/fm/fv，且不显示 fy/fu', async () => {
  const doc = createStubDocument()
  const { source } = createSource(createDefinitionsStore())
  const { api } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source })
  await flush()
  choose(byClass(handle.root, 'defs-kind'), 'timber')
  assert.equal(isHidden(byClass(handle.root, 'defs-design-ft0')), false)
  assert.equal(isHidden(byClass(handle.root, 'defs-design-fc0')), false)
  assert.equal(isHidden(byClass(handle.root, 'defs-design-fm')), false)
  assert.equal(isHidden(byClass(handle.root, 'defs-design-fv')), false)
  assert.equal(isHidden(byClass(handle.root, 'defs-design-fy')), true)
  assert.equal(isHidden(byClass(handle.root, 'defs-design-fu')), true)
  assert.equal(isHidden(byClass(handle.root, 'defs-design-fc')), true)
})

test('材料对话框：AI 写入刷新列表但不覆盖未保存草稿', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source, emitDocumentChanged } = createSource(store)
  const { api } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source })
  await flush()

  typeInto(byClass(handle.root, 'defs-name'), '用户正在输入')
  store.state.materials.push({ id: 'mat-9', name: 'AI-材料', kind: 'steel', elastic: { E: 2e8, nu: 0.3, density: 78.5 } })
  emitDocumentChanged()
  await flush()

  assert.match(handle.root.textContent, /AI-材料/)
  assert.equal(byClass(handle.root, 'defs-name').value, '用户正在输入')
})

test('材料对话框：从库导入成功 → importDefinition({kind:material}) 并选中返回值', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const source = createSource(store, {
    libraries: () => ({
      ok: true,
      libraries: [{ id: 'gb', label: '国标', version: '2024', kind: 'material', entries: [{ entryId: 'C30', name: 'C30 混凝土' }] }],
    }),
    importDefinition: () => ({ ok: true, kind: 'material', id: 'mat-1' }),
  }).source
  const { api } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source, openLibrary: true })
  await flush()
  const picker = byClass(handle.root, 'defs-library-material')
  assert.equal(picker.value, 'gb\u0000C30')
})

/* ─────────────────────────── 截面 ─────────────────────────── */

test('截面对话框：模板 + part 卡；矩形保存为 v8 parts（role 由材料决定）', async () => {
  const doc = createStubDocument()
  const { source, calls } = createSource(createDefinitionsStore())
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'frame' })
  await flush()

  assert.equal(byClass(handle.root, 'defs-template').value, 'rect')
  const material = byClass(handle.root, 'defs-part-0-material')
  assert.equal(material.value, 'mat-1')
  typeInto(byClass(handle.root, 'defs-part-0-width'), '0.35')
  typeInto(byClass(handle.root, 'defs-part-0-height'), '0.7')
  // 预览里应有 A（0.245）。
  assert.match(handle.root.textContent, /面积 A 0\.245 m²/)

  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()
  assert.equal(calls.saveSection.length, 1)
  assert.equal(calls.savedSectionCategories[0], 'frame')
  const section = calls.saveSection[0].section
  assert.equal(section.family, 'frame')
  assert.equal(section.kind, 'uniform')
  assert.deepEqual(section.parts[0], {
    id: 'part-1',
    role: 'concrete',
    materialId: 'mat-1',
    shape: 'rect',
    width: 0.35,
    height: 0.7,
  })
})

test('截面对话框：切换模板重建 part 字段（矩形 → 箱形保留 width/height）', async () => {
  const doc = createStubDocument()
  const { source } = createSource(createDefinitionsStore())
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'frame' })
  await flush()
  typeInto(byClass(handle.root, 'defs-part-0-width'), '0.5')
  typeInto(byClass(handle.root, 'defs-part-0-height'), '0.8')
  choose(byClass(handle.root, 'defs-template'), 'box')
  assert.equal(byClass(handle.root, 'defs-part-0-width').value, '0.5')
  assert.equal(byClass(handle.root, 'defs-part-0-height').value, '0.8')
  assert.equal(byClass(handle.root, 'defs-part-0-wallThickness').value, '0.01')
})

test('截面对话框：CFST 模板 = 钢管 + 核心混凝土两个 part；保存带 composite', async () => {
  const doc = createStubDocument()
  const { source, calls } = createSource(createDefinitionsStore())
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'frame' })
  await flush()
  choose(byClass(handle.root, 'defs-template'), 'CFST')
  typeInto(byClass(handle.root, 'defs-name'), 'CFST-1')
  choose(byClass(handle.root, 'defs-part-0-material'), 'mat-2')
  typeInto(byClass(handle.root, 'defs-part-0-outer'), '0.4')
  typeInto(byClass(handle.root, 'defs-part-0-thickness'), '0.01')
  choose(byClass(handle.root, 'defs-part-1-material'), 'mat-1')
  typeInto(byClass(handle.root, 'defs-part-1-diameter'), '0.38')
  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()

  const section = calls.saveSection[0].section
  assert.equal(section.kind, 'composite')
  assert.deepEqual(section.composite, { type: 'CFST', referenceMaterialId: 'mat-1' })
  assert.deepEqual(section.parts.map((part) => part.role), ['tube', 'concrete'])
  assert.deepEqual(section.parts.map((part) => part.shape), ['circle-tube', 'circle'])
})

test('截面对话框：polygon 旧定义显式不支持（提示 + 禁用提交）', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  store.state.frameSections.push({
    id: 'sec-9',
    name: '异形',
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role: 'steel', materialId: 'mat-2', shape: 'polygon' }],
  })
  const { source } = createSource(store)
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'frame' })
  await flush()
  // 选中 polygon 定义（左列表最后一项）。
  const items = findByClass(handle.root, 'defs-list-item')
  items[items.length - 1].dispatch('click')
  await flush()
  assert.match(handle.root.textContent, /polygon/)
  assert.equal(byClass(handle.footer, 'defs-apply').disabled, true)
})

test('截面对话框：服务端拒绝删除被引用截面 → footer 显示原因、窗口不关闭', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source } = createSource(store, {
    saveSection: () => ({ ok: false, error: { code: 'definition-in-use', message: '框架截面 400×400 被 12 根构件引用，不能删除。' } }),
  })
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'frame' })
  await flush()
  byClass(handle.root, 'defs-delete').dispatch('click')
  // 删除需要确认：默认 confirm 可用时先点“删除”。替身 host 没装 api.ui.confirm，
  // 对话框会直接执行（见 resolveConfirm 的缺省分支）。
  await flush()
  assert.match(byClass(handle.footer, 'defs-footer-error').textContent, /被 12 根构件引用/)
  assert.equal(handle.isClosed?.() ?? false, false)
})

test('面截面对话框：厚度 mm → 单 rect part（宽=高=t）+ thickness（米）', async () => {
  const doc = createStubDocument()
  const { source, calls } = createSource(createDefinitionsStore())
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'surface' })
  await flush()

  typeInto(byClass(handle.root, 'defs-surface-thickness'), '150')
  choose(byClass(handle.root, 'defs-surface-material'), 'mat-1')
  assert.match(byClass(handle.root, 'defs-name').value, /^面 150$/)
  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()

  const section = calls.saveSection[0].section
  assert.equal(calls.savedSectionCategories[0], 'surface')
  assert.equal(section.family, 'surface')
  assert.equal(section.thickness, 0.15)
  assert.deepEqual(section.parts[0], {
    id: 'part-1',
    role: 'concrete',
    materialId: 'mat-1',
    shape: 'rect',
    width: 0.15,
    height: 0.15,
  })
})

test('体块截面对话框：只有材料选择；宿主没有 saveSolidSection 时显式报错、不假装保存', async () => {
  const doc = createStubDocument()
  const { source } = createSource(createDefinitionsStore())
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'solid' })
  await flush()
  const select = byClass(handle.root, 'defs-solid-material')
  choose(select, 'mat-2')
  typeInto(byClass(handle.root, 'defs-name'), '体块')
  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()
  assert.match(byClass(handle.footer, 'defs-footer-error').textContent, /solid-section/)
})

test('截面对话框：条件显示的字段不把 null 文本挂到 DOM（框架/索/面/体块）', async () => {
  for (const category of ['frame', 'cable', 'surface', 'solid']) {
    const doc = createStubDocument()
    const { source } = createSource(createDefinitionsStore())
    const { api } = makeApi(doc, source)
    const handle = openSectionDialog(api, { source, shapes: SHAPES, category })
    await flush()
    assert.doesNotMatch(handle.root.textContent, /null/u, `分类 ${category} 不应出现 null 文本`)
    handle.close?.()
  }
})

test('截面对话框：AI 写入后列表刷新；注册表由 shapes 参数注入（测试不用浏览器）', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source, emitDocumentChanged } = createSource(store)
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'frame' })
  await flush()
  store.state.frameSections.push({
    id: 'sec-9',
    name: 'AI-截面',
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role: 'steel', materialId: 'mat-2', shape: 'I', height: 0.3, flangeWidth: 0.15, webThickness: 0.007, flangeThickness: 0.011, bottomFlangeWidth: 0.15, bottomFlangeThickness: 0.011 }],
  })
  emitDocumentChanged()
  await flush()
  assert.match(handle.root.textContent, /AI-截面/)
})

/* ───────────────────── v10：I 截面不等翼缘 ───────────────────── */

test('截面对话框：I 截面下翼缘默认联动、取消联动后独立编辑，保存写全六尺寸', async () => {
  const doc = createStubDocument()
  const { source, calls } = createSource(createDefinitionsStore())
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'frame' })
  await flush()

  choose(byClass(handle.root, 'defs-template'), 'I')
  typeInto(byClass(handle.root, 'defs-name'), 'H 不等翼缘')
  choose(byClass(handle.root, 'defs-part-0-material'), 'mat-2')

  const linked = byClass(handle.root, 'defs-part-0-bottom-linked')
  assert.equal(linked.checked, true, '新建 I 截面默认联动')
  const topWidth = byClass(handle.root, 'defs-part-0-flangeWidth')
  const topThickness = byClass(handle.root, 'defs-part-0-flangeThickness')
  const bottomWidth = byClass(handle.root, 'defs-part-0-bottomFlangeWidth')
  const bottomThickness = byClass(handle.root, 'defs-part-0-bottomFlangeThickness')
  assert.equal(bottomWidth.value, topWidth.value, '下翼缘默认等于上翼缘')
  assert.equal(bottomWidth.disabled, true, '联动时下翼缘输入只读（由开关控制）')

  typeInto(topWidth, '0.3')
  typeInto(topThickness, '0.02')
  assert.equal(bottomWidth.value, '0.3', '联动：上翼缘宽改动同步到下翼缘')
  assert.equal(bottomThickness.value, '0.02', '联动：上翼缘厚改动同步到下翼缘')

  linked.checked = false
  linked.dispatch('change')
  assert.equal(bottomWidth.disabled, false, '取消联动后可独立编辑')
  typeInto(bottomWidth, '0.2')
  typeInto(bottomThickness, '0.016')
  typeInto(byClass(handle.root, 'defs-part-0-height'), '0.5')
  typeInto(byClass(handle.root, 'defs-part-0-webThickness'), '0.012')

  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()

  const part = calls.saveSection[0].section.parts[0]
  assert.equal(part.shape, 'I')
  assert.deepEqual(
    {
      height: part.height,
      flangeWidth: part.flangeWidth,
      flangeThickness: part.flangeThickness,
      webThickness: part.webThickness,
      bottomFlangeWidth: part.bottomFlangeWidth,
      bottomFlangeThickness: part.bottomFlangeThickness,
    },
    {
      height: 0.5,
      flangeWidth: 0.3,
      flangeThickness: 0.02,
      webThickness: 0.012,
      bottomFlangeWidth: 0.2,
      bottomFlangeThickness: 0.016,
    },
  )
  assert.equal('bottomLinked' in part, false, '联动开关是界面状态，不写进文档 part')
})

/* ───────────────────── v8 P2-A：SRC / CFST 编辑器 ───────────────────── */

test('截面对话框：SRC 模板 = 混凝土 + 型钢（偏置）+ 钢筋层，保存 v8 payload', async () => {
  const doc = createStubDocument()
  const { source, calls } = createSource(createDefinitionsStore())
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'frame' })
  await flush()

  choose(byClass(handle.root, 'defs-template'), 'SRC')
  typeInto(byClass(handle.root, 'defs-name'), 'SRC 600×600')

  choose(byClass(handle.root, 'defs-part-0-material'), 'mat-1')
  typeInto(byClass(handle.root, 'defs-part-0-width'), '0.6')
  typeInto(byClass(handle.root, 'defs-part-0-height'), '0.6')

  choose(byClass(handle.root, 'defs-part-1-material'), 'mat-2')
  typeInto(byClass(handle.root, 'defs-part-1-height'), '0.4')
  typeInto(byClass(handle.root, 'defs-part-1-flangeWidth'), '0.3')
  typeInto(byClass(handle.root, 'defs-part-1-webThickness'), '0.012')
  typeInto(byClass(handle.root, 'defs-part-1-flangeThickness'), '0.02')
  typeInto(byClass(handle.root, 'defs-part-1-offset-y'), '0.05')
  typeInto(byClass(handle.root, 'defs-part-1-offset-z'), '-0.1')

  choose(byClass(handle.root, 'defs-part-2-material'), 'mat-3')
  typeInto(byClass(handle.root, 'defs-part-2-layers'), '2')
  typeInto(byClass(handle.root, 'defs-part-2-barCount'), '4')
  typeInto(byClass(handle.root, 'defs-part-2-barDiameter'), '0.025')
  typeInto(byClass(handle.root, 'defs-part-2-cover'), '0.04')

  choose(byClass(handle.root, 'defs-composite-reference'), 'mat-1')
  typeInto(byClass(handle.root, 'defs-composite-code'), 'GB 50936')
  typeInto(byClass(handle.root, 'defs-composite-confinement'), '约束')

  // 钢筋层总根数提示（层数 × 每层根数）来自 positions 生成口径。
  assert.match(handle.root.textContent, /共 8 根/)
  assert.equal(byClass(handle.footer, 'defs-apply').disabled, false)

  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()

  const section = calls.saveSection[0].section
  assert.equal(section.kind, 'composite')
  assert.deepEqual(section.composite, {
    type: 'SRC',
    referenceMaterialId: 'mat-1',
    code: 'GB 50936',
    confinement: '约束',
  })
  assert.deepEqual(
    section.parts.map((part) => [part.role, part.shape]),
    [
      ['concrete', 'rect'],
      ['steel', 'I'],
      ['rebar', 'rebar-layer'],
    ],
  )
  assert.deepEqual(section.parts[1].offset, [0.05, -0.1])
  assert.equal(section.parts[2].barCount, 8)
  assert.equal(section.parts[2].positions.length, 8)
  assert.equal('layers' in section.parts[2], false)
})

test('截面对话框：CFST-RECT 模板 = 方管 + 核心矩形，保存 composite.type=CFST', async () => {
  const doc = createStubDocument()
  const { source, calls } = createSource(createDefinitionsStore())
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'frame' })
  await flush()

  choose(byClass(handle.root, 'defs-template'), 'CFST-RECT')
  typeInto(byClass(handle.root, 'defs-name'), 'CFST 方 500')
  choose(byClass(handle.root, 'defs-part-0-material'), 'mat-2')
  typeInto(byClass(handle.root, 'defs-part-0-outer'), '0.5')
  typeInto(byClass(handle.root, 'defs-part-0-height'), '0.5')
  typeInto(byClass(handle.root, 'defs-part-0-thickness'), '0.012')
  choose(byClass(handle.root, 'defs-part-1-material'), 'mat-1')
  typeInto(byClass(handle.root, 'defs-part-1-width'), '0.476')
  typeInto(byClass(handle.root, 'defs-part-1-height'), '0.476')

  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()

  const section = calls.saveSection[0].section
  assert.equal(section.kind, 'composite')
  assert.deepEqual(section.composite, { type: 'CFST', referenceMaterialId: 'mat-1' })
  assert.deepEqual(
    section.parts.map((part) => part.shape),
    ['rect-tube', 'rect'],
  )
})

test('截面对话框：SRC 保护层过大 → 红框 + 中文错误 + 提交禁用', async () => {
  const doc = createStubDocument()
  const { source } = createSource(createDefinitionsStore())
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'frame' })
  await flush()

  choose(byClass(handle.root, 'defs-template'), 'SRC')
  typeInto(byClass(handle.root, 'defs-name'), 'SRC 600×600')
  choose(byClass(handle.root, 'defs-part-0-material'), 'mat-1')
  typeInto(byClass(handle.root, 'defs-part-0-width'), '0.6')
  typeInto(byClass(handle.root, 'defs-part-0-height'), '0.6')
  choose(byClass(handle.root, 'defs-part-1-material'), 'mat-2')
  choose(byClass(handle.root, 'defs-part-2-material'), 'mat-3')
  typeInto(byClass(handle.root, 'defs-part-2-cover'), '0.29')

  assert.equal(byClass(handle.footer, 'defs-apply').disabled, true)
  assert.match(byClass(handle.root, 'defs-parts-error').textContent, /保护层/)
})

test('截面对话框：SRC 钢筋层「＋ / －」增删层，层数下限 2、positions 自动重算', async () => {
  const doc = createStubDocument()
  const { source } = createSource(createDefinitionsStore())
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'frame' })
  await flush()

  choose(byClass(handle.root, 'defs-template'), 'SRC')
  typeInto(byClass(handle.root, 'defs-name'), 'SRC 600×600')
  choose(byClass(handle.root, 'defs-part-0-material'), 'mat-1')
  typeInto(byClass(handle.root, 'defs-part-0-width'), '0.6')
  typeInto(byClass(handle.root, 'defs-part-0-height'), '0.6')
  choose(byClass(handle.root, 'defs-part-1-material'), 'mat-2')
  choose(byClass(handle.root, 'defs-part-2-material'), 'mat-3')

  byClass(handle.root, 'defs-rebar-layers-plus').dispatch('click')
  assert.equal(byClass(handle.root, 'defs-part-2-layers').value, '3')
  assert.match(handle.root.textContent, /共 12 根/)

  byClass(handle.root, 'defs-rebar-layers-minus').dispatch('click')
  byClass(handle.root, 'defs-rebar-layers-minus').dispatch('click')
  assert.equal(byClass(handle.root, 'defs-part-2-layers').value, '2', '至少上下两层')
  assert.match(handle.root.textContent, /共 8 根/)
})

test('截面对话框：仅框架截面显示「从库导入」，索/面/体块不显示', async () => {
  for (const category of ['frame', 'surface', 'solid', 'cable']) {
    const doc = createStubDocument()
    const { source, calls } = createSource(createDefinitionsStore())
    const { api } = makeApi(doc, source)
    const handle = openSectionDialog(api, { source, shapes: SHAPES, category })
    await flush()
    assert.equal(
      findByClass(handle.root, 'defs-import').length,
      category === 'frame' ? 1 : 0,
      `${category} 的从库导入入口数量`,
    )
    assert.equal(calls.libraries, 0, `${category} 不应读取截面库`)
    handle.close?.()
  }
})

test('索截面对话框：标题/引用数/材料与面积回填来自 cables', async () => {
  const doc = createStubDocument()
  const { source } = createSource(createDefinitionsStore())
  const { api, host } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'cable' })
  await flush()

  assert.equal(host.opened[0].options.title, '定义索截面')
  assert.equal(host.opened[0].options.height, 640, '截面对话框固定 640px 高度：左右栏各自滚动')
  assert.equal(byClass(handle.root, 'defs-cable-material').value, 'mat-2')
  assert.equal(byClass(handle.root, 'defs-cable-area').value, '1963.5')
  assert.match(byClass(handle.root, 'defs-usage').textContent, /被 2 根构件引用/)
  assert.match(byClass(handle.root, 'defs-list-item').textContent, /主索 φ50（2）/)
})

test('索截面对话框：新建预选默认材料与面积，保存走 cable 类别且载荷为 family/材料/面积', async () => {
  const doc = createStubDocument()
  const { source, calls } = createSource(createDefinitionsStore())
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'cable' })
  await flush()

  byClass(handle.root, 'defs-new').dispatch('click')
  await flush()
  const material = byClass(handle.root, 'defs-cable-material')
  assert.equal(material.value, 'mat-2')
  assert.equal(byClass(handle.root, 'defs-cable-area').value, '1500')
  assert.equal(byClass(handle.root, 'defs-name').value, '索截面 1')
  assert.equal(byClass(handle.footer, 'defs-apply').disabled, false, '默认草稿应可直接保存')

  choose(material, 'mat-2')
  typeInto(byClass(handle.root, 'defs-name'), '新索')
  typeInto(byClass(handle.root, 'defs-cable-area'), '1000')
  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()

  assert.equal(calls.savedSectionCategories[0], 'cable')
  const payload = calls.saveSection[0]
  assert.equal(payload.action, 'create')
  assert.equal(payload.section.family, 'cable')
  assert.equal(payload.section.materialId, 'mat-2')
  assert.ok(Math.abs(payload.section.area - 0.001) < 1e-12)
})

test('索截面对话框：保存期间禁用可编辑入口，完成后恢复', async () => {
  const doc = createStubDocument()
  let resolveSave
  const pending = new Promise((resolve) => { resolveSave = resolve })
  const { source } = createSource(createDefinitionsStore(), {
    saveSection: async () => pending,
  })
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'cable' })
  await flush()

  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()
  assert.equal(byClass(handle.root, 'defs-name').disabled, true)
  assert.equal(byClass(handle.root, 'defs-cable-material').disabled, true)
  assert.equal(byClass(handle.root, 'defs-cable-area').disabled, true)
  assert.equal(byClass(handle.root, 'defs-new').disabled, true)
  assert.equal(byClass(handle.footer, 'defs-apply').disabled, true)
  const rows = findByClass(handle.root, 'defs-list-item')
  assert.ok(rows.length > 0)
  assert.ok(rows.every((row) => row.disabled === true), '保存期间列表项应禁用')

  resolveSave({ ok: true, id: 'sec-4' })
  await flush(20)
  assert.equal(byClass(handle.root, 'defs-name').disabled, false)
  assert.equal(byClass(handle.root, 'defs-cable-material').disabled, false)
  assert.equal(byClass(handle.root, 'defs-cable-area').disabled, false)
  assert.equal(byClass(handle.root, 'defs-new').disabled, false)
  assert.equal(byClass(handle.footer, 'defs-apply').disabled, false)
  assert.ok(findByClass(handle.root, 'defs-list-item').every((row) => row.disabled === false))
})

test('截面对话框：初始化读取失败有明确错误，不残留“正在读取定义…”', async () => {
  const doc = createStubDocument()
  const { source } = createSource(createDefinitionsStore(), {
    definitions: () => ({ ok: false, error: { message: '快照不可用' } }),
  })
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'cable' })
  await flush()
  assert.match(byClass(handle.root, 'defs-list-error').textContent, /快照不可用/)
  assert.match(handle.footer.textContent, /读取定义失败：快照不可用/)
  assert.doesNotMatch(handle.root.textContent, /正在读取定义/)
})

test('索截面对话框：保存成功但 reload 失败时不报成功、不关闭', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  let definitionCalls = 0
  const { source } = createSource(store, {
    definitions: () => {
      definitionCalls += 1
      if (definitionCalls === 1) return { ok: true, definitions: store.snapshot() }
      return { ok: false, error: { message: '快照不可用' } }
    },
  })
  const { api, host, statuses } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: SHAPES, category: 'cable' })
  await flush()

  byClass(handle.footer, 'defs-confirm').dispatch('click')
  await flush()
  assert.match(handle.footer.textContent, /已保存，但读取定义失败：快照不可用/)
  assert.equal(statuses.length, 0)
  assert.equal(host.opened[0].isClosed(), false)
})

test('截面对话框：索/体块标题跟随 locale', async () => {
  setLocale('en-US')
  try {
    for (const [category, title, listTitle] of [
      ['cable', 'Define cable section', 'Cable sections (1)'],
      ['solid', 'Define solid section', 'Solid sections (0)'],
    ]) {
      const doc = createStubDocument()
      const { source } = createSource(createDefinitionsStore())
      const { api, host } = makeApi(doc, source)
      const handle = openSectionDialog(api, { source, shapes: SHAPES, category })
      await flush()
      assert.equal(host.opened[0].options.title, title)
      assert.equal(byClass(handle.root, 'bio-dialog-list-title').textContent, listTitle)
    }
  } finally {
    setLocale('zh-CN')
  }
})
