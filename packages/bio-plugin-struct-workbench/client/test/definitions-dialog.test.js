/**
 * 定义对话框的 DOM 替身测试。
 *
 * 锁的是用户能看见的决策点（不是内部实现）：
 *
 *  - 材料：E 空 / E=-1 → 输入框红框 + 一行中文错误 + 「应用/确定」禁用；
 *  - 材料：保存请求带的是**转成 Pa 的数值**（不是输入框里的 GPa 字符串）；
 *  - 截面：切换形状后参数行按 `spec.params` 重建（矩形 2 行、H 型钢 6 行），
 *    **同名参数值保留**；
 *  - 截面：参数变化 → `compute()` 被调用、预览文字更新；
 *  - 截面：`compute()` 抛错 → 预览区红字、提交被禁用（判断：参数非法不许写文档）；
 *  - 删除被引用定义 → footer 显示服务端中文错误、**窗口不关闭**；
 *  - 功能区：同 id 骨架占位还在时注册失败必须显式提示，插件仍完成装配。
 *
 * 对话框宿主是 `api.openDialog` 的替身（同形于 `bio-ui` 的 `DialogHandle`）：
 * 客户端插件不 import `bio-ui`，替身正好锁住 facade 契约。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFINITIONS_DIALOG_IDS,
  loadSectionShapesFromVendor,
  openMaterialDialog,
  openSectionDialog,
} from '../definitions-dialog.js'
import { translate } from '../i18n.js'
import plugin from '../index.js'
import { createStubDocument, findByClass, findByTag } from './dom-stub.js'
import { sampleDocument } from './fixtures.js'

/* ─────────────────────────── 夹具 ─────────────────────────── */

/** 形状替身：矩形（2 个必填参数）。 */
function rectSpec(compute) {
  return {
    kind: 'rect',
    label: '矩形',
    params: {
      b: { label: '宽', unit: 'm', required: true, description: '截面宽' },
      h: { label: '高', unit: 'm', required: true, description: '截面高' },
    },
    compute:
      compute ??
      ((params) => ({
        A: params.b * params.h,
        Iu: (params.b * params.h ** 3) / 12,
        Iv: (params.h * params.b ** 3) / 12,
        J: 1e-4,
        Wu: (params.b * params.h ** 2) / 6,
        WplU: (params.b * params.h ** 2) / 4,
      })),
  }
}

/** 形状替身：H 型钢（6 个参数，2 个可选）。 */
function hSpec() {
  const param = (label, required) => ({ label, unit: 'm', required, description: `${label}的说明` })
  return {
    kind: 'h',
    label: 'H 型钢',
    params: {
      h: param('截面高', true),
      b: param('上翼缘宽', true),
      tw: param('腹板厚', true),
      tf: param('上翼缘厚', true),
      bb: param('下翼缘宽', false),
      tb: param('下翼缘厚', false),
    },
    compute: () => ({ A: 0.02, Iu: 1e-3, Iv: 2e-4, J: 1e-5 }),
  }
}

const MATERIALS = [
  { id: 5, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500, alphaT: 1e-5 },
  { id: 6, name: 'C40', kind: 'concrete', E: 3.25e10, nu: 0.2, density: 2500 },
]

const SECTIONS = [
  { id: 7, name: '400×400', shape: 'rect', params: { b: 0.4, h: 0.4 } },
  { id: 8, name: '300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } },
]

const USAGE = { materials: { 5: 4, 6: 0 }, frameSections: { 7: 12, 8: 2 } }

/**
 * 一个最小"定义仓库"：支持 create/update/delete 并维护快照，
 * 让对话框的"保存后重新读列表"走的是与生产一致的路径。
 */
function createDefinitionsStore(overrides = {}) {
  const state = {
    materials: MATERIALS.map((item) => ({ ...item })),
    frameSections: SECTIONS.map((item) => ({ ...item })),
    // 面截面是独立集合（ADR-0045）；测试按需 push。
    surfaceSections: [],
    usage: { materials: { ...USAGE.materials }, frameSections: { ...USAGE.frameSections }, surfaceSections: {} },
  }
  let nextId = 100
  const sectionList = (category) =>
    category === 'surface' ? state.surfaceSections : state.frameSections
  function snapshot() {
    return {
      materials: state.materials.map((item) => ({ ...item, params: item.params ? { ...item.params } : undefined })),
      frameSections: state.frameSections.map((item) => ({ ...item, params: { ...item.params } })),
      surfaceSections: state.surfaceSections.map((item) => ({ ...item, params: { ...item.params } })),
      usage: {
        materials: { ...state.usage.materials },
        frameSections: { ...state.usage.frameSections },
        surfaceSections: { ...state.usage.surfaceSections },
      },
    }
  }
  function apply(kind, payload, category = 'frame') {
    const list =
      kind === 'material'
        ? state.materials
        : kind === 'section'
          ? sectionList(category)
          : state.frameSections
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
    const id = nextId++
    list.push({ ...payload[kind], id })
    return { ok: true, kind, action: 'create', id }
  }
  return {
    state,
    snapshot,
    apply,
    overrides,
  }
}

/** 平台对话框替身：遵守 onBeforeClose / onClose / setTitleSuffix 契约。 */
function createDialogHost(doc) {
  const opened = []
  function openDialog(options) {
    const root = doc.createElement('div')
    const body = doc.createElement('div')
    const footer = doc.createElement('footer')
    // 与真实 bio-ui 的 DialogHandle 同构：body/footer 是 root 的子节点。
    // 不挂上去的话，测试用 handle.root 查元素会永远查不到（替身比真实 DOM 少结构）。
    root.append(body, footer)
    let closed = false
    let titleSuffix = null
    const handle = {
      root,
      body,
      footer,
      setTitleSuffix(node) {
        titleSuffix = node
      },
      close() {
        if (closed) return
        if (typeof options.onBeforeClose === 'function' && options.onBeforeClose() === false) return
        closed = true
        options.onClose?.()
      },
    }
    const record = {
      options,
      handle,
      root,
      body,
      footer,
      isClosed: () => closed,
      titleSuffix: () => titleSuffix,
    }
    opened.push(record)
    return handle
  }
  return { openDialog, opened, last: () => opened[opened.length - 1] }
}

/** 组装 facade 替身与假数据源。 */
function makeApi(doc, source, extra = {}) {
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
    ...extra,
  }
  return { api, host, notifications, statuses }
}

/** 用仓库 + 可覆盖动作组装数据源。 */
function createSource(store, overrides = {}) {
  const calls = {
    definitions: 0,
    saveMaterial: [],
    saveSection: [],
    savedSectionCategories: [],
    libraries: 0,
    importDefinition: [],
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
      return { ok: true, kind: 'section', id: 77 }
    },
    document: () => overrides.document?.() ?? sampleDocument(),
    /** 文档变更事件（对话框订阅它来刷新列表）；`emitDocumentChanged()` 触发。 */
    on(event, handler) {
      if (event !== 'struct/document-changed' || typeof handler !== 'function') return () => {}
      documentHandlers.add(handler)
      return () => documentHandlers.delete(handler)
    },
  }
  const emitDocumentChanged = (payload = { invalidated: [] }) => {
    for (const handler of [...documentHandlers]) handler(payload)
  }
  return { source, calls, emitDocumentChanged, documentHandlers }
}

/** 等微任务 / 一个定时器轮次。 */
function flush(milliseconds = 0) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

/** 取唯一命中 class 的元素。 */
function byClass(root, className) {
  const found = findByClass(root, className)
  assert.equal(found.length, 1, `期望恰好一个 .${className}，实际 ${found.length}`)
  return found[0]
}

/** 按 dataset 找参数输入框。 */
function paramInput(root, key) {
  const found = findByClass(root, 'defs-param').filter((element) => element.dataset?.param === key)
  assert.equal(found.length, 1, `期望恰好一个参数输入框 ${key}，实际 ${found.length}`)
  return found[0]
}

/** 触发输入（真实浏览器里 input 事件带 target；替身补上，控件读自身 value）。 */
function typeInto(element, value) {
  element.value = value
  element.dispatch('input')
}

/* ─────────────────────────── 材料对话框 ─────────────────────────── */

test('材料对话框：打开后按当前定义填表（E 显示为 GPa），列表带引用数', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source } = createSource(store)
  const { api, host } = makeApi(doc, source)

  const handle = openMaterialDialog(api, { source })
  assert.equal(host.opened.length, 1)
  assert.equal(host.opened[0].options.title, '定义材料')
  // P155：尺寸改为档位（wide=720×600），不再由调用方各写一个 px 宽度。
  assert.equal(host.opened[0].options.size, 'wide')
  assert.equal(host.opened[0].options.width, undefined)
  assert.equal(handle, host.opened[0].handle)

  await flush()
  assert.equal(byClass(handle.root, 'defs-name').value, 'C30')
  assert.equal(byClass(handle.root, 'defs-E').value, '30')
  assert.equal(byClass(handle.root, 'defs-nu').value, '0.2')
  assert.equal(byClass(handle.root, 'defs-density').value, '2500')
  assert.match(handle.root.textContent, /C30（4）/)
  assert.match(handle.root.textContent, /C40（0）/)
  assert.match(byClass(handle.root, 'defs-usage').textContent, /被 4 根构件引用/)
})

test('材料对话框：AI 写入后订阅文档变更，左侧列表立刻出现新定义', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source, emitDocumentChanged } = createSource(store)
  const { api } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source })
  await flush()
  assert.doesNotMatch(handle.root.textContent, /AI-材料/)

  // 模拟 struct.add_material（服务端 edit → SSE struct/document-changed）：
  // 对话框没有自己保存，列表也必须刷新——树与对话框同源。
  store.state.materials.push({
    id: 101,
    name: 'AI-材料',
    kind: 'steel',
    E: 2.06e11,
    nu: 0.3,
    density: 7850,
  })
  emitDocumentChanged()
  await flush()

  assert.match(handle.root.textContent, /AI-材料/, 'AI 新建的材料必须出现在列表里')
  assert.equal(byClass(handle.root, 'defs-name').value, 'C30', '当前编辑项不被外部写入改掉')

  // 关窗后解除订阅：再发事件不再读源。
  handle.close()
  store.state.materials.push({ id: 102, name: '关窗后', kind: 'steel', E: 2e11 })
  emitDocumentChanged()
  await flush()
  assert.doesNotMatch(handle.root.textContent, /关窗后/)
})

test('材料对话框：有未保存草稿时外部写入只刷新列表，不覆盖右侧输入', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source, emitDocumentChanged } = createSource(store)
  const { api } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source })
  await flush()

  typeInto(byClass(handle.root, 'defs-name'), '用户正在输入的新材料')
  store.state.materials.push({ id: 103, name: 'AI-材料2', kind: 'steel', E: 2e11 })
  emitDocumentChanged()
  await flush()

  assert.match(handle.root.textContent, /AI-材料2/, '列表仍然刷新')
  assert.equal(
    byClass(handle.root, 'defs-name').value,
    '用户正在输入的新材料',
    '未保存草稿不能被 AI 写入覆盖',
  )
})

test('材料对话框：E 空 / E=-1 → 红框 + 中文错误 + 「应用/确定」禁用', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source } = createSource(store)
  const { api } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source })
  await flush()

  const e = byClass(handle.root, 'defs-E')
  const apply = byClass(handle.footer, 'defs-apply')
  const confirm = byClass(handle.footer, 'defs-confirm')
  const errorLine = byClass(handle.root, 'defs-fields-error')
  assert.equal(apply.disabled, false, '初始合法参数应可提交')

  typeInto(e, '')
  assert.equal(apply.disabled, true, 'E 为空时必须禁用提交')
  assert.equal(confirm.disabled, true)
  assert.match(errorLine.textContent, /弹性模量 E 必填/)
  assert.match(e.className, /is-invalid/)
  // 红框不再写行内 borderColor：由 is-invalid 类 + 注入样式/原语样式负责。
  assert.equal(e.getAttribute('aria-invalid'), 'true')

  typeInto(e, '-1')
  assert.equal(apply.disabled, true)
  assert.match(errorLine.textContent, /必须为正（GPa），当前 -1/)

  typeInto(e, '35')
  assert.equal(apply.disabled, false, '改回合法值后应恢复提交')
  assert.doesNotMatch(e.className, /is-invalid/)
  assert.equal(errorLine.textContent, '')
})

test('材料对话框：「应用」保存但不关窗，请求体是 SI（GPa → Pa）', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source, calls } = createSource(store)
  const { api, statuses } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source })
  await flush()

  typeInto(byClass(handle.root, 'defs-E'), '35')
  const apply = byClass(handle.footer, 'defs-apply')
  apply.dispatch('click')
  await flush()

  assert.equal(calls.saveMaterial.length, 1)
  assert.deepEqual(calls.saveMaterial[0], {
    action: 'update',
    id: 5,
    material: {
      name: 'C30',
      kind: 'concrete',
      E: 35e9,
      nu: 0.2,
      density: 2500,
      alphaT: 1e-5,
    },
  })
  const record = calls.saveMaterial[0]
  assert.equal(typeof record.material.E, 'number', '请求体必须是数字 Pa，不是输入框字符串')
  assert.equal(statuses.length, 1)
  assert.match(statuses[0], /已保存材料 C30/)
})

test('材料对话框：新建 → 名称/E 填好后「确定」保存并关窗', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source, calls } = createSource(store)
  const { api, host } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source })
  await flush()

  byClass(handle.root, 'defs-new').dispatch('click')
  // P155：新建要过一道异步"丢弃未应用修改？"确认（没有 dirty 时立即放行，
  // 但 handler 是 async），所以等一个微任务再断言。
  await flush()
  assert.equal(byClass(handle.root, 'defs-name').value, '')
  typeInto(byClass(handle.root, 'defs-name'), 'C50')
  typeInto(byClass(handle.root, 'defs-E'), '34.5')
  byClass(handle.footer, 'defs-confirm').dispatch('click')
  await flush()

  assert.equal(calls.saveMaterial.length, 1)
  assert.equal(calls.saveMaterial[0].action, 'create')
  assert.equal(calls.saveMaterial[0].id, undefined)
  assert.equal(calls.saveMaterial[0].material.name, 'C50')
  assert.equal(calls.saveMaterial[0].material.E, 34.5e9)
  assert.equal(host.last().isClosed(), true)
})

test('材料对话框：服务端重名错误显示在 footer、窗口不关闭', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source } = createSource(store, {
    saveMaterial: () => ({
      ok: false,
      error: {
        code: 'material-name-duplicate',
        message: '材料名称「C50」已存在，请换一个名字（重名会让构件引用无法区分）。',
        field: 'material.name',
      },
    }),
  })
  const { api, host } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source })
  await flush()

  // 名字不与本地列表冲突（客户端校验放行），错误只可能来自服务端 → 验证 footer 通路。
  typeInto(byClass(handle.root, 'defs-name'), 'C50')
  typeInto(byClass(handle.root, 'defs-E'), '34')
  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()

  assert.match(byClass(handle.footer, 'defs-footer-error').textContent, /C50.*已存在/)
  assert.equal(host.last().isClosed(), false)
})

test('材料对话框：删除被引用定义 → 显示服务端错误、窗口不关闭', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source, calls } = createSource(store, {
    saveMaterial: () => ({
      ok: false,
      error: {
        code: 'definition-in-use',
        message:
          '材料 C30 被 4 根构件引用，不能删除。请先把这些构件的材料改到别的定义，再删除。',
        field: 'id',
      },
    }),
  })
  const { api, host } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source, confirm: () => true })
  await flush()

  byClass(handle.root, 'defs-delete').dispatch('click')
  await flush()

  assert.equal(calls.saveMaterial.length, 1)
  assert.deepEqual(calls.saveMaterial[0], { action: 'delete', id: 5 })
  assert.match(
    byClass(handle.footer, 'defs-footer-error').textContent,
    /材料 C30 被 4 根构件引用，不能删除/,
  )
  assert.equal(host.last().isClosed(), false, '被引用不能删时窗口必须留着，让用户先改引用')
})

test('材料对话框：未应用修改时标题栏出现「未应用」；取消不保存', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source, calls } = createSource(store)
  const { api, host } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source })
  await flush()
  assert.equal(host.last().titleSuffix(), null)

  typeInto(byClass(handle.root, 'defs-E'), '32')
  const suffix = host.last().titleSuffix()
  assert.ok(suffix, '有未应用修改时标题栏应有标记')
  assert.equal(suffix.textContent, '未应用')

  byClass(handle.footer, 'defs-cancel').dispatch('click')
  assert.equal(calls.saveMaterial.length, 0)
  assert.equal(host.last().isClosed(), true)
})

/* ─────────────────────────── 截面对话框 ─────────────────────────── */

test('截面对话框：特性卡在右侧一栏，尺寸/参数留在左栏（DOM = Tab 顺序），布局样式走 token', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source } = createSource(store)
  const injected = []
  const { api } = makeApi(doc, source, {
    injectStylesOnce(id, css) {
      injected.push([id, css])
    },
  })
  const handle = openSectionDialog(api, { source, shapes: [rectSpec()] })
  await flush()

  const columns = byClass(handle.root, 'defs-form-columns')
  const main = byClass(handle.root, 'defs-form-main')
  const aside = byClass(handle.root, 'defs-form-aside')
  assert.deepEqual(columns.children, [main, aside], '主栏在前、特性栏在后')

  // 特性预览（含形状轮廓）只出现在右栏；左栏保留名称 / 形状 / 参数 / 厚度 / 导入。
  assert.equal(findByClass(aside, 'defs-preview-body').length, 1)
  assert.equal(findByClass(aside, 'defs-outline').length, 1)
  assert.equal(findByClass(main, 'defs-preview-body').length, 0)
  assert.equal(findByClass(main, 'defs-outline').length, 0)
  assert.equal(findByClass(aside, 'defs-group').length, 1, '右栏只有一个特性卡')
  assert.equal(findByClass(main, 'defs-name').length, 1)
  assert.equal(findByClass(main, 'defs-shape').length, 1)
  assert.ok(findByClass(main, 'defs-param').length >= 2)
  assert.equal(byClass(handle.root, 'defs-import').parentNode, main, '从库导入留在主栏')
  assert.equal(byClass(handle.root, 'defs-usage').parentNode, main)

  // 两栏用 flex-wrap + 最小宽度：900px 档放得下，更窄时副栏换行而不横向溢出。
  const entry = injected.find(([id]) => id === 'bio-workbench.definitions-layout')
  assert.ok(entry !== undefined, '应注入两栏布局样式')
  assert.match(entry[1], /flex-wrap: wrap/)
  assert.match(entry[1], /flex: 1 1 320px/)
  assert.match(entry[1], /flex: 1 1 240px/)
  assert.match(entry[1], /var\(--bio-space-3\)/)
  assert.doesNotMatch(entry[1], /#[0-9a-f]{3,6}/i, '不写裸色值')
})

test('截面对话框：参数行完全由 spec.params 生成——矩形 2 行、H 型钢 6 行，切换保留同名值', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source } = createSource(store)
  const { api } = makeApi(doc, source)
  const shapes = [rectSpec(), hSpec()]
  const handle = openSectionDialog(api, { source, shapes })
  await flush()

  // 400×400（rect）→ 2 个参数行。
  assert.equal(findByClass(handle.root, 'defs-param').length, 2)
  assert.equal(paramInput(handle.root, 'b').value, '0.4')
  assert.equal(paramInput(handle.root, 'h').value, '0.4')

  // 切到 H 型钢 → 6 行；同名参数 b/h 的值保留。
  const shape = byClass(handle.root, 'defs-shape')
  shape.value = 'h'
  shape.dispatch('change')
  assert.equal(findByClass(handle.root, 'defs-param').length, 6)
  assert.equal(paramInput(handle.root, 'b').value, '0.4')
  assert.equal(paramInput(handle.root, 'h').value, '0.4')
  assert.equal(paramInput(handle.root, 'tw').value, '')

  // 切回矩形 → 只剩 2 行（H 独有的键不会漏进矩形表单）。
  shape.value = 'rect'
  shape.dispatch('change')
  assert.equal(findByClass(handle.root, 'defs-param').length, 2)
})

test('截面对话框：AI 写入后订阅文档变更，左侧列表立刻出现新截面', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source, emitDocumentChanged } = createSource(store)
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: [rectSpec(), hSpec()] })
  await flush()
  assert.doesNotMatch(handle.root.textContent, /AI-截面/)

  store.state.frameSections.push({ id: 104, name: 'AI-截面', shape: 'rect', params: { b: 0.5, h: 0.5 } })
  emitDocumentChanged()
  await flush()

  assert.match(handle.root.textContent, /AI-截面/, 'AI 新建的截面必须出现在列表里')
})

test('截面对话框：新建时按 defaultValue 预填，切形状后仍预填（真注册表）', async () => {
  const { createBuiltinSectionShapeRegistry } = await import('@building-in-one/bio-struct-analysis')
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  // 清空已有截面：走「空库新建」路径，blankSectionDraft 的预填才会显示出来。
  store.state.frameSections = []
  const { source } = createSource(store)
  const { api } = makeApi(doc, source)
  const shapes = createBuiltinSectionShapeRegistry().list()
  const handle = openSectionDialog(api, { source, shapes })
  await flush()
  await flush()

  // 第一个可编辑形状是矩形：b/h 已按工程常用量级预填。
  assert.equal(byClass(handle.root, 'defs-shape').value, 'rect')
  assert.equal(paramInput(handle.root, 'b').value, '0.3')
  assert.equal(paramInput(handle.root, 'h').value, '0.6')
  assert.equal(findByClass(handle.root, 'defs-outline-placeholder').length, 0)

  // 轮廓预览：SVG path 存在、evenodd 填充、尺寸标注数字来自预填值。
  const path = findByTag(handle.root, 'path')
  assert.equal(path.length, 1)
  assert.match(path[0].attributes['d'], /^M/)
  assert.equal(path[0].attributes['fill-rule'], 'evenodd')
  const labels = findByTag(handle.root, 'text').map((node) => node.textContent)
  assert.ok(labels.includes('b = 300 mm'), `尺寸标注应显示毫米：${labels.join(' / ')}`)
  assert.ok(labels.includes('h = 600 mm'))
  assert.ok(labels.includes('u') && labels.includes('v'), '应画形心轴 u/v')

  // 切到圆管：d/t 用默认值预填，轮廓随之重画（同一次 refresh 路径）。
  const shape = byClass(handle.root, 'defs-shape')
  shape.value = 'ring'
  shape.dispatch('change')
  assert.equal(paramInput(handle.root, 'd').value, '0.3')
  assert.equal(paramInput(handle.root, 't').value, '0.01')
  const ringLabels = findByTag(handle.root, 'text').map((node) => node.textContent)
  assert.ok(ringLabels.includes('d = 300 mm'), `圆管尺寸标注：${ringLabels.join(' / ')}`)
  assert.equal(findByTag(handle.root, 'path').length, 1)
})

test('截面对话框：参数不全时显示「参数不全，暂不预览」占位，不崩也不画错形状', async () => {
  const { createBuiltinSectionShapeRegistry } = await import('@building-in-one/bio-struct-analysis')
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  store.state.frameSections = []
  const { source } = createSource(store)
  const { api } = makeApi(doc, source)
  const shapes = createBuiltinSectionShapeRegistry().list()
  const handle = openSectionDialog(api, { source, shapes })
  await flush()
  await flush()

  assert.equal(findByTag(handle.root, 'svg').length, 1)
  typeInto(paramInput(handle.root, 'h'), '')
  const placeholder = byClass(handle.root, 'defs-outline-placeholder')
  assert.equal(placeholder.textContent, translate('zh-CN', 'workbench.section.preview-placeholder'))
  assert.equal(findByTag(handle.root, 'svg').length, 0, '缺参时不能画一个错形状')

  // 填回后恢复预览（占位不是永久状态）。
  typeInto(paramInput(handle.root, 'h'), '0.6')
  assert.equal(findByTag(handle.root, 'svg').length, 1)
})

test('截面对话框：参数变化即时调 compute() 并刷新预览文字', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source } = createSource(store)
  const { api } = makeApi(doc, source)
  let computeCalls = 0
  const spec = rectSpec((params) => {
    computeCalls += 1
    return {
      A: params.b * params.h,
      Iu: (params.b * params.h ** 3) / 12,
      Iv: (params.h * params.b ** 3) / 12,
      J: 1e-4,
    }
  })
  const handle = openSectionDialog(api, { source, shapes: [spec] })
  await flush()

  const callsAfterLoad = computeCalls
  assert.ok(callsAfterLoad > 0, '打开对话框时至少算一次预览')
  assert.match(byClass(handle.root, 'defs-preview-body').textContent, /面积 A 0\.16 m²/)
  assert.match(byClass(handle.root, 'defs-preview-body').textContent, /惯性矩 Iu 2\.133e-3 m⁴/)

  typeInto(paramInput(handle.root, 'h'), '0.6')
  assert.ok(computeCalls > callsAfterLoad, '参数变化必须触发 compute()')
  assert.match(byClass(handle.root, 'defs-preview-body').textContent, /面积 A 0\.24 m²/)
  assert.match(byClass(handle.root, 'defs-preview-body').textContent, /惯性矩 Iu 7\.2e-3 m⁴/)
})

test('截面对话框：compute() 抛错 → 预览区红字、提交被禁用（参数非法不许写文档）', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source } = createSource(store)
  const { api } = makeApi(doc, source)
  const spec = rectSpec((params) => {
    if (params.h > 1) throw new Error('h 超过允许高度')
    return { A: params.b * params.h, Iu: 1e-3, Iv: 1e-3, J: 1e-4 }
  })
  const handle = openSectionDialog(api, { source, shapes: [spec] })
  await flush()

  typeInto(paramInput(handle.root, 'h'), '2')
  const error = byClass(handle.root, 'defs-preview-error')
  assert.equal(error.hidden, false)
  assert.match(error.textContent, /h 超过允许高度/)
  assert.equal(byClass(handle.footer, 'defs-confirm').disabled, true)
  assert.equal(byClass(handle.footer, 'defs-apply').disabled, true)

  typeInto(paramInput(handle.root, 'h'), '0.4')
  assert.equal(error.hidden, true)
  assert.equal(byClass(handle.footer, 'defs-confirm').disabled, false)
})

test('截面对话框：保存带正确的 shape/params（米），并显示引用数', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source, calls } = createSource(store)
  const { api, statuses } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: [rectSpec()] })
  await flush()

  assert.match(byClass(handle.root, 'defs-usage').textContent, /被 12 根构件引用/)
  typeInto(paramInput(handle.root, 'h'), '0.5')
  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()

  assert.equal(calls.saveSection.length, 1)
  assert.deepEqual(calls.saveSection[0], {
    action: 'update',
    id: 7,
    section: { name: '400×400', shape: 'rect', params: { b: 0.4, h: 0.5 } },
  })
  assert.match(statuses[0], /已保存截面 400×400/)
})

test('截面对话框：polygon 等需要额外数据的形状明确说明不能在此编辑，并禁用提交', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  store.state.frameSections.push({
    id: 9,
    name: '多边形截面',
    shape: 'polygon',
    params: { t: 0.01 },
    outline: [[0, 0], [1, 0], [1, 1]],
  })
  const { source } = createSource(store)
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: [rectSpec()] })
  await flush()

  // 选中第三个（polygon）列表项：列表按文档顺序，点最后一项。
  const rows = findByClass(handle.root, 'defs-list-item')
  assert.equal(rows.length, 3)
  rows[2].dispatch('click')
  await flush()
  assert.match(handle.root.textContent, /需要轮廓\/分区数据，不能在本对话框里编辑/)
  assert.equal(byClass(handle.footer, 'defs-confirm').disabled, true)
})

test('截面对话框：「从库导入…」没有可用库时给可操作提示（不弹空选择框）', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source, calls } = createSource(store)
  const { api, notifications } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: [rectSpec()] })
  await flush()

  byClass(handle.root, 'defs-import').dispatch('click')
  await flush()
  assert.equal(calls.libraries, 1)
  assert.equal(findByClass(handle.root, 'defs-library').length, 0)
  assert.equal(notifications.length, 1)
  assert.match(notifications[0].message, /没有装配可用的截面库插件/)
})

test('截面对话框：从库导入成功 → 调 importDefinition 并重新选中导入的截面', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const libraries = [
    {
      kind: 'section',
      id: 'gb-cn',
      label: 'GB 截面',
      version: '2024-11',
      entries: [{ entryId: 'HW300', name: 'HW300×300' }],
    },
  ]
  const { source, calls } = createSource(store, {
    libraries: () => ({ ok: true, libraries }),
    importDefinition: () => {
      store.state.frameSections.push({ id: 77, name: 'HW300×300', shape: 'h', params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 } })
      return { ok: true, kind: 'section', id: 77 }
    },
  })
  const { api, host } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: [rectSpec(), hSpec()] })
  await flush()

  byClass(handle.root, 'defs-import').dispatch('click')
  await flush()
  const picker = byClass(handle.root, 'defs-library')
  assert.equal(picker.value, 'gb-cn\u0000HW300')
  byClass(handle.root, 'defs-import-confirm').dispatch('click')
  await flush()

  assert.deepEqual(calls.importDefinition[0], { kind: 'section', libraryId: 'gb-cn', entryId: 'HW300' })
  assert.equal(byClass(handle.root, 'defs-name').value, 'HW300×300')
  assert.match(handle.root.textContent, /HW300×300（0）/)
})

test('材料对话框：「从库导入…」没有可用库时给可操作提示（不弹空选择框）', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source, calls } = createSource(store)
  const { api, notifications } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source })
  await flush()

  byClass(handle.root, 'defs-import').dispatch('click')
  await flush()
  assert.equal(calls.libraries, 1)
  assert.equal(findByClass(handle.root, 'defs-library-material').length, 0)
  assert.equal(notifications.length, 1)
  assert.match(notifications[0].message, /没有装配可用的材料库插件/)
})

test('材料对话框：从库导入成功 → importDefinition({kind:\'material\'}) 并选中导入的材料', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const libraries = [
    {
      kind: 'material',
      id: 'gb-material',
      label: 'GB 材料',
      version: '2024-11',
      entries: [{ entryId: 'C40', name: 'C40 混凝土' }],
    },
  ]
  const { source, calls } = createSource(store, {
    libraries: () => ({ ok: true, libraries }),
    importDefinition: () => {
      store.state.materials.push({
        id: 78,
        name: 'C40 混凝土',
        kind: 'concrete',
        E: 3.25e10,
        nu: 0.2,
        density: 2500,
      })
      return { ok: true, kind: 'material', id: 78 }
    },
  })
  const { api, statuses } = makeApi(doc, source)
  const handle = openMaterialDialog(api, { source })
  await flush()

  byClass(handle.root, 'defs-import').dispatch('click')
  await flush()
  const picker = byClass(handle.root, 'defs-library-material')
  assert.equal(picker.value, 'gb-material\u0000C40')
  byClass(handle.root, 'defs-import-confirm-material').dispatch('click')
  await flush()

  assert.deepEqual(calls.importDefinition[0], {
    kind: 'material',
    libraryId: 'gb-material',
    entryId: 'C40',
  })
  // 导入成功后对话框选中新材料（名称 + E 都来自服务端返回值）。
  assert.equal(byClass(handle.root, 'defs-name').value, 'C40 混凝土')
  assert.match(statuses.at(-1), /已从库导入材料 #78/)
})

test('openLibrary:true：材料/截面库命令打开后直接展开「从库导入」', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const libraries = [
    {
      kind: 'material',
      id: 'gb-material',
      label: 'GB 材料',
      entries: [{ entryId: 'C30', name: 'C30 混凝土' }],
    },
    {
      kind: 'section',
      id: 'gb-cn',
      label: 'GB 截面',
      entries: [{ entryId: 'HW300', name: 'HW300×300' }],
    },
  ]
  const { source } = createSource(store, { libraries: () => ({ ok: true, libraries }) })
  const { api } = makeApi(doc, source)

  const material = openMaterialDialog(api, { source, openLibrary: true })
  await flush()
  assert.equal(findByClass(material.root, 'defs-library-material').length, 1)

  const section = openSectionDialog(api, { source, shapes: [rectSpec()], openLibrary: true })
  await flush()
  assert.equal(findByClass(section.root, 'defs-library').length, 1)
})

test('截面对话框：形状注册表不可用时显式报错、禁用提交，而不是空白表单', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source } = createSource(store)
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, {
    source,
    shapes: () => Promise.reject(new Error('缺少 /vendor/bio-struct-analysis/index.js')),
  })
  await flush()

  assert.match(byClass(handle.footer, 'defs-footer-error').textContent, /截面形状注册表不可用/)
  assert.equal(byClass(handle.footer, 'defs-confirm').disabled, true)
})

test('宿主没有定义编辑接口时：notify 可操作原因、不开窗口', () => {
  const doc = createStubDocument()
  const { api, notifications } = makeApi(doc, {})
  const result = openMaterialDialog(api, { source: {} })
  assert.equal(result, undefined)
  assert.equal(notifications.length, 1)
  assert.match(notifications[0].message, /没有定义编辑能力/)
})

test('loadSectionShapesFromVendor 在非浏览器环境失败时把原因抛给调用方（不吞）', async () => {
  await assert.rejects(
    () => loadSectionShapesFromVendor('/definitely-not-a-real-module.js'),
    (error) => {
      assert.ok(error instanceof Error)
      return true
    },
  )
})

/* ─────────────────────────── 功能区注册 ─────────────────────────── */

/** 记录注册命令的 facade（`existing` 里的 id 模拟骨架占位仍存在 → 抛错）。 */
function createRibbonApi(existing = new Set()) {
  const commands = new Map()
  const notifications = []
  const api = {
    registerPanel: () => () => {},
    registerRibbonCommand(command) {
      if (existing.has(command.id)) {
        throw new Error(`功能区命令 id ${command.id} 已存在（骨架占位仍在）`)
      }
      commands.set(command.id, command)
      return () => commands.delete(command.id)
    },
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    setStatus() {},
    structWorkbench: undefined,
  }
  return { api, commands, notifications }
}

test('功能区：注册 struct.define.material / section / 材料库 / 截面库', () => {
  const { api, commands } = createRibbonApi()
  api.structWorkbench = { document: () => sampleDocument() }
  plugin.apply(api)
  assert.ok(commands.has('struct.define.material'))
  assert.ok(commands.has('struct.define.frame-section'))
  assert.ok(commands.has('struct.define.surface-section'))
  // P313：定义页「反应谱」分组（质量源 25 与时程函数 30 之间）。
  assert.ok(commands.has('struct.define.response-spectrum'))
  assert.equal(commands.get('struct.define.response-spectrum').group, 'response-spectrum')
  assert.equal(commands.get('struct.define.response-spectrum').order, 27)
  // 「材料库… / 截面库…」本轮已接真命令（打开对话框并直接落到「从库导入」）。
  assert.ok(commands.has('struct.define.material-library'))
  assert.ok(commands.has('struct.define.section-library'))
  assert.equal(commands.get('struct.define.material').tab, 'define')
  // P349：框架 / 面截面定义从「定义」页迁到对象页签；需求 3 起「截面」组
  // 排在页签最前（10），高于绘制 20 / 指定 30 / 视图 40。
  assert.equal(commands.get('struct.define.frame-section').tab, 'frames')
  assert.equal(commands.get('struct.define.frame-section').order, 10)
  assert.equal(commands.get('struct.define.surface-section').tab, 'surfaces')
  assert.equal(commands.get('struct.define.surface-section').order, 10)
  assert.equal(commands.get('struct.define.frame-section').group, 'section')
  assert.equal(commands.get('struct.define.surface-section').group, 'section')
  assert.equal(
    commands.get('struct.define.frame-section').groupLabel(),
    translate('zh-CN', 'workbench.group.section'),
  )
  // 标题是函数（ribbon.refresh() 会重算文字），但 P313 起**不带数量**：
  // `材料（3）` 会让按钮宽度随文档内容跳。
  assert.equal(typeof commands.get('struct.define.material').title, 'function')
  assert.equal(
    commands.get('struct.define.material').title(),
    translate('zh-CN', 'workbench.define.material'),
  )
  assert.equal(
    commands.get('struct.define.frame-section').title(),
    translate('zh-CN', 'workbench.define.frame-section'),
  )
})

test('功能区：同 id 骨架占位仍在时注册失败必须显式提示，插件仍完成装配', () => {
  const { api, notifications } = createRibbonApi(
    new Set(['struct.define.material', 'struct.define.frame-section', 'struct.define.surface-section']),
  )
  api.structWorkbench = { document: () => sampleDocument() }
  const dispose = plugin.apply(api)
  assert.equal(typeof dispose, 'function')
  // 两条失败合成一条通知：用户不需要为同一个原因滚屏看两遍。
  assert.equal(notifications.length, 1)
  assert.match(notifications[0].message, /定义命令注册失败/)
  assert.match(notifications[0].message, /struct\.define\.material/)
  assert.match(notifications[0].message, /struct\.define\.section/)
  assert.match(notifications[0].message, /ribbon-skeleton\.js/)
})

test('功能区：命令 run 打开对应对话框（数据源由宿主注入）', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  const { source } = createSource(store)
  const host = createDialogHost(doc)
  const { api: ribbonApi, commands } = createRibbonApi()
  const api = {
    ...ribbonApi,
    openDialog: host.openDialog,
    structWorkbench: source,
  }
  plugin.apply(api)

  commands.get('struct.define.material').run()
  await flush()
  assert.equal(host.opened.length, 1)
  assert.equal(host.opened[0].options.id, DEFINITIONS_DIALOG_IDS.material)

  commands.get('struct.define.frame-section').run()
  await flush()
  assert.equal(host.opened.length, 2)
  assert.equal(host.opened[1].options.id, DEFINITIONS_DIALOG_IDS.frameSection)

  // 面截面是**另一个入口**：打开的是同一套表单、但类别固定为 surface。
  commands.get('struct.define.surface-section').run()
  await flush()
  assert.equal(host.opened.length, 3)
  assert.equal(host.opened[2].options.id, DEFINITIONS_DIALOG_IDS.surfaceSection)
})

/* ─────────────────── 面截面（kind: surface）对话框 ─────────────────── */

/** 把列表里的某个定义选中（列表项是原生 dropdown 替身？用 store 顺序 + 点击行）。 */
function listItem(root, text) {
  const items = findByClass(root, 'defs-list-item')
  const hit = items.find((item) => item.textContent.includes(text))
  assert.ok(hit, `列表里应当有「${text}」，实际：${items.map((item) => item.textContent).join(' / ')}`)
  return hit
}

test('面截面对话框：只显示厚度（mm），不渲染形状 / 参数行；默认名 面 <t mm>', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  store.state.frameSections = []
  const { source } = createSource(store)
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: [rectSpec()], category: 'surface' })
  await flush()

  // 两个入口 = 两个窗口：面截面窗口没有「截面类型」下拉，也就没有跨类切换。
  assert.equal(findByClass(handle.root, 'defs-kind').length, 0)
  assert.equal(findByClass(handle.root, 'defs-param').length, 0, '面截面不渲染形状参数行')
  assert.equal(byClass(handle.root, 'defs-group-surface').hidden, false)
  // 面截面同样两栏：厚度输入在左栏，右侧「特性」卡显示厚度特性。
  assert.equal(findByClass(byClass(handle.root, 'defs-form-main'), 'defs-surface-thickness').length, 1)
  assert.equal(findByClass(byClass(handle.root, 'defs-form-aside'), 'defs-preview-body').length, 1)

  const thickness = byClass(handle.root, 'defs-surface-thickness')
  assert.equal(thickness.value, '')
  assert.equal(byClass(handle.footer, 'defs-confirm').disabled, true, '缺厚度时不能保存')

  typeInto(thickness, '200')
  // 名称默认 `面 200`（可改：只有空名 / 自动名时才会被覆盖）。
  assert.equal(byClass(handle.root, 'defs-name').value, '面 200')
  assert.equal(byClass(handle.footer, 'defs-confirm').disabled, false)
  const preview = byClass(handle.root, 'defs-preview-body')
  assert.match(preview.textContent, /厚度 t 200 mm/)
})

test('面截面对话框：新建保存走 surface 资源，请求体只有 name + params.thickness（米）', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  store.state.frameSections = []
  const { source, calls } = createSource(store)
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: [rectSpec()], category: 'surface' })
  await flush()

  typeInto(byClass(handle.root, 'defs-surface-thickness'), '200')
  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()

  assert.equal(calls.saveSection.length, 1)
  assert.deepEqual(calls.saveSection[0], {
    action: 'create',
    section: { name: '面 200', params: { thickness: 0.2 } },
  })
  assert.deepEqual(calls.savedSectionCategories, ['surface'])
  assert.ok(store.state.surfaceSections.some((section) => section.name === '面 200'))
})

test('面截面对话框：厚度 0 / 非数 → 红框 + 中文错误，确定禁用', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  store.state.frameSections = []
  const { source } = createSource(store)
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: [rectSpec()], category: 'surface' })
  await flush()

  const thickness = byClass(handle.root, 'defs-surface-thickness')
  typeInto(thickness, '0')
  assert.equal(thickness.getAttribute('aria-invalid'), 'true')
  assert.match(byClass(handle.root, 'defs-params-error').textContent, /必须为正/u)
  assert.equal(byClass(handle.footer, 'defs-confirm').disabled, true)

  typeInto(thickness, '')
  assert.match(byClass(handle.root, 'defs-params-error').textContent, /必填/u)
})

test('面截面对话框：编辑已有面截面，自动名随厚度同步后保存', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  store.state.frameSections = []
  store.state.surfaceSections = [{ id: 60, name: '面 150', params: { thickness: 0.15 } }]
  const { source, calls } = createSource(store)
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: [rectSpec()], category: 'surface' })
  await flush()

  const thickness = byClass(handle.root, 'defs-surface-thickness')
  assert.equal(thickness.value, '150')

  typeInto(thickness, '250')
  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()

  assert.deepEqual(calls.saveSection[0], {
    action: 'update',
    id: 60,
    section: { name: '面 250', params: { thickness: 0.25 } },
  })
  assert.deepEqual(calls.savedSectionCategories, ['surface'])
})

test('面截面对话框：空清单新建时保持面截面口径（形状就绪后仍是面）', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  store.state.frameSections = []
  store.state.surfaceSections = []
  const { source, calls } = createSource(store)
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: [rectSpec()], category: 'surface' })
  await flush()
  await flush()

  // 形状注册表加载完成后重建草稿：类别不能被重置成框架。
  assert.equal(findByClass(handle.root, 'defs-param').length, 0, '不应出现形状参数行')
  assert.equal(byClass(handle.root, 'defs-group-surface').hidden, false)
  typeInto(byClass(handle.root, 'defs-surface-thickness'), '120')
  assert.equal(byClass(handle.footer, 'defs-confirm').disabled, false)
  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()

  assert.deepEqual(calls.saveSection[0], {
    action: 'create',
    section: { name: '面 120', params: { thickness: 0.12 } },
  })
  assert.deepEqual(calls.savedSectionCategories, ['surface'])
})

test('面截面对话框：服务端拒绝时 footer 显示原因、窗口不关闭', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  store.state.frameSections = []
  const serverError = {
    code: 'definition-in-use',
    message: '面截面 面 200 被 2 根构件引用，不能删除。',
    field: 'id',
  }
  const { source } = createSource(store, {
    saveSection: () => ({ ok: false, error: serverError }),
  })
  const { api, host } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: [rectSpec()], category: 'surface' })
  await flush()
  typeInto(byClass(handle.root, 'defs-surface-thickness'), '200')
  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()

  assert.match(byClass(handle.footer, 'defs-footer-error').textContent, /被 2 根构件引用/u)
  assert.equal(host.last().isClosed(), false, '保存失败不得关闭窗口')
})

test('两个截面窗口互不串类：各自的列表只来自对应集合', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  store.state.frameSections = [{ id: 7, name: '400×400', shape: 'rect', params: { b: 0.4, h: 0.4 } }]
  store.state.surfaceSections = [{ id: 60, name: '面 150', params: { thickness: 0.15 } }]
  const { source } = createSource(store)
  const { api } = makeApi(doc, source)

  const frame = openSectionDialog(api, { source, shapes: [rectSpec()], category: 'frame' })
  await flush()
  assert.equal(
    findByClass(frame.root, 'defs-list-item').some((row) => row.textContent.includes('面 150')),
    false,
    '框架截面窗口不能列出面截面',
  )

  const surface = openSectionDialog(api, { source, shapes: [rectSpec()], category: 'surface' })
  await flush()
  assert.equal(
    findByClass(surface.root, 'defs-list-item').some((row) => row.textContent.includes('400×400')),
    false,
    '面截面窗口不能列出框架截面',
  )
})

test('截面对话框：新框架截面不写 kind（旧文档逐位不变）', async () => {
  const doc = createStubDocument()
  const store = createDefinitionsStore()
  store.state.frameSections = []
  const { source, calls } = createSource(store)
  const { api } = makeApi(doc, source)
  const handle = openSectionDialog(api, { source, shapes: [rectSpec()] })
  await flush()

  typeInto(byClass(handle.root, 'defs-name'), 'KL-1')
  typeInto(paramInput(handle.root, 'b'), '0.3')
  typeInto(paramInput(handle.root, 'h'), '0.6')
  byClass(handle.footer, 'defs-apply').dispatch('click')
  await flush()

  const payload = calls.saveSection[0]
  assert.equal('kind' in payload.section, false, '框架截面请求体不应带 kind')
})
