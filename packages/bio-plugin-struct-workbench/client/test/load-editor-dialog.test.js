/**
 * 荷载编辑对话框的 DOM 替身测试。
 *
 * 锁的是用户能看见的决策点（不是内部实现）：
 *
 *  - 类型切换只显示该类型真实的字段（线荷载给分量/坐标系、集中力给位置）；
 *  - 数值非法 → 输入框红框 + 一行中文 + 「应用/确定」禁用；
 *  - 提交的是**转成 SI 的数值**（界面 -10 kN/m → 文档 -10000 N/m），换算只经 units.js；
 *  - 集中力按端点（i/j）提交；面荷载没有可用构件时明确说"没有板/墙"而不是空列表；
 *  - 编辑既有荷载 → `action:'update'` + 原 `loadIndex`，且不允许换样式；
 *  - 服务端错误在 footer 原样显示、窗口不关；成功后「应用」不关窗、「确定」关窗。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  LOAD_DIALOG_IDS,
  buildLoadPayload,
  draftFromLoad,
  loadDraftErrors,
  openCaseDialog,
  openCombinationDialog,
  openLoadEditorDialog,
  openPatternDialog,
} from '../load-editor-dialog.js'
import { createStubDocument, findByClass } from './dom-stub.js'
import { sampleDocument } from './fixtures.js'

/* ─────────────────────────── 夹具 ─────────────────────────── */

function createDialogHost(doc) {
  const opened = []
  function openDialog(options) {
    const root = doc.createElement('div')
    const body = doc.createElement('div')
    const footer = doc.createElement('footer')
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
    const record = { options, handle, root, body, footer, isClosed: () => closed }
    opened.push(record)
    return handle
  }
  return { openDialog, opened, last: () => opened[opened.length - 1] }
}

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

function createSource(document, overrides = {}) {
  const calls = { saveLoad: [], savePattern: [], saveCase: [], saveCombination: [], reload: 0 }
  const source = {
    calls,
    document: () => overrides.document?.() ?? document,
    async reload() {
      calls.reload += 1
    },
    async saveLoad(payload) {
      calls.saveLoad.push(payload)
      if (typeof overrides.saveLoad === 'function') return overrides.saveLoad(payload)
      return { ok: true, action: payload.action, patternId: payload.patternId, loadIndex: 1 }
    },
    async savePattern(payload) {
      calls.savePattern.push(payload)
      if (typeof overrides.savePattern === 'function') return overrides.savePattern(payload)
      return { ok: true, action: payload.action, patternId: 99 }
    },
    async saveCase(payload) {
      calls.saveCase.push(payload)
      if (typeof overrides.saveCase === 'function') return overrides.saveCase(payload)
      return { ok: true, action: payload.action, caseId: 77 }
    },
    async saveCombination(payload) {
      calls.saveCombination.push(payload)
      if (typeof overrides.saveCombination === 'function') return overrides.saveCombination(payload)
      return { ok: true, action: payload.action, combinationId: 88 }
    },
  }
  return source
}

function byClass(root, className) {
  const found = findByClass(root, className)
  assert.equal(found.length, 1, `期望恰好一个 .${className}，实际 ${found.length}`)
  return found[0]
}

function maybeClass(root, className) {
  const found = findByClass(root, className)
  return found[0]
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

const LINE_LOAD = { kind: 'line', member: 3, direction: 'local-z', q: -30_000 }

/* ─────────────────────────── 纯函数 ─────────────────────────── */

test('草稿：界面数值按类型转 SI，非法输入不折成 0', () => {
  const line = draftFromLoad(40, 0, LINE_LOAD)
  assert.equal(line.type, 'line')
  assert.equal(line.value, '-30')
  assert.deepEqual(buildLoadPayload({ ...line, value: '-10' }), {
    kind: 'line',
    member: 3,
    direction: 'local-z',
    q: -10_000,
  })

  const nodal = draftFromLoad(40, 1, {
    kind: 'nodal',
    member: 3,
    end: 'j',
    components: { fz: -60_000 },
  })
  assert.equal(nodal.type, 'nodal')
  assert.equal(nodal.end, 'j')
  assert.equal(nodal.value, '-60')
  assert.deepEqual(buildLoadPayload(nodal), {
    kind: 'nodal',
    member: 3,
    end: 'j',
    components: { fz: -60_000 },
  })

  const document = sampleDocument()
  const errors = loadDraftErrors(
    { ...line, value: '不是数' },
    document,
  )
  assert.match(errors[0]?.message ?? '', /数值必须是有限数/)
})

test('草稿：面荷载只能落在板 / 墙上（样例文档没有板墙 → 明确报错）', () => {
  const document = sampleDocument()
  const draft = draftFromLoad(40, 0, LINE_LOAD)
  const errors = loadDraftErrors({ ...draft, type: 'surface', value: '-2' }, document)
  assert.match(errors[0]?.message ?? '', /面荷载只能施加在板 \/ 墙构件上/)
})

test('草稿：集中力六个分量全零 / 缺目标也在提交前拦下', () => {
  const document = sampleDocument()
  const draft = draftFromLoad(40, 0, {
    kind: 'nodal',
    member: 3,
    end: 'i',
    components: { fz: -60_000 },
  })
  assert.match(
    loadDraftErrors({ ...draft, value: '0' }, document)[0]?.message ?? '',
    /分量不能为 0/,
  )
  assert.match(
    loadDraftErrors({ ...draft, memberId: '' }, document)[0]?.message ?? '',
    /请选择目标构件/,
  )
})

/* ─────────────────────────── 施加荷载窗口 ─────────────────────────── */

test('施加荷载：线荷载默认字段就是线荷载那套（分量 / 坐标系可见，位置不可见）', () => {
  const doc = createStubDocument()
  const { api, host } = makeApi(doc, createSource(sampleDocument()))
  openLoadEditorDialog(api, { source: api.structWorkbench })

  const record = host.last()
  assert.equal(record.options.title, '施加荷载')
  assert.equal(record.options.width, 560)
  assert.equal(record.options.height, 420)
  const directionRow = byClass(record.root, 'load-direction').parentNode
  const nodalRow = byClass(record.root, 'load-end').parentNode
  assert.equal(directionRow.style.display, '', '线荷载显示分量/坐标系')
  assert.equal(nodalRow.style.display, 'none', '线荷载不显示集中力的位置')
  assert.equal(byClass(record.root, 'load-value-unit').textContent, 'kN/m')
})

test('施加荷载：切到集中力只显示位置字段，单位变 kN', () => {
  const doc = createStubDocument()
  const { api, host } = makeApi(doc, createSource(sampleDocument()))
  openLoadEditorDialog(api, { source: api.structWorkbench })
  const record = host.last()

  const nodalRadio = maybeClass(record.root, 'load-type-nodal')
  nodalRadio.checked = true
  nodalRadio.dispatch('change')

  assert.equal(byClass(record.root, 'load-direction').parentNode.style.display, 'none')
  assert.equal(byClass(record.root, 'load-end').parentNode.style.display, '')
  assert.equal(byClass(record.root, 'load-value-unit').textContent, 'kN')
})

test('施加荷载：数值非法 → 红框 + 中文错误 + 提交禁用；改成合法后恢复', () => {
  const doc = createStubDocument()
  const { api, host } = makeApi(doc, createSource(sampleDocument()))
  openLoadEditorDialog(api, { source: api.structWorkbench })
  const record = host.last()

  const value = byClass(record.root, 'load-value')
  const apply = byClass(record.footer, 'load-apply')
  value.value = ''
  value.dispatch('input')
  assert.match(byClass(record.root, 'load-error').textContent, /数值必须是有限数/)
  assert.equal(apply.disabled, true)
  assert.match(value.className, /is-invalid/)

  value.value = '-10'
  value.dispatch('input')
  assert.equal(byClass(record.root, 'load-error').textContent, '')
  assert.equal(apply.disabled, false)
  assert.doesNotMatch(value.className, /is-invalid/)
})

test('施加荷载「应用」：不关窗、按 SI 提交、状态栏说明箭头显示', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host, statuses } = makeApi(doc, source)
  const handle = openLoadEditorDialog(api, { source, target: { kind: 'member', id: 3 } })
  const record = host.last()

  byClass(record.root, 'load-value').value = '-10'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()

  assert.equal(source.calls.saveLoad.length, 1, '应用发一次 POST')
  assert.deepEqual(source.calls.saveLoad[0], {
    action: 'add',
    patternId: 40,
    load: { kind: 'line', member: 3, direction: 'global-Z', q: -10_000 },
  })
  assert.match(statuses.at(-1) ?? '', /荷载已施加/)
  assert.match(statuses.at(-1) ?? '', /箭头/)
  assert.equal(record.isClosed(), false, '「应用」不关窗，可以连续加多条')
  assert.equal(handle, record.handle)
})

test('施加荷载：集中力按端点提交，位置只给 i/j', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, { source, target: { kind: 'member', id: 3 } })
  const record = host.last()

  const nodalRadio = maybeClass(record.root, 'load-type-nodal')
  nodalRadio.checked = true
  nodalRadio.dispatch('change')
  const endSelect = byClass(record.root, 'load-end')
  assert.deepEqual(
    endSelect.childNodes.map((option) => option.value),
    ['i', 'j', 'mid', 'ratio'],
  )
  assert.equal(
    endSelect.childNodes.find((option) => option.value === 'mid')?.disabled,
    true,
    '跨中在文档层无法表达：显式禁用，不静默映射到 i 端',
  )
  endSelect.value = 'j'
  endSelect.dispatch('change')
  byClass(record.root, 'load-value').value = '-60'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.saveLoad[0], {
    action: 'add',
    patternId: 40,
    load: { kind: 'nodal', member: 3, end: 'j', components: { fz: -60_000 } },
  })
})

test('施加荷载：编辑既有荷载用 update + 原下标，且不允许换样式', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, {
    source,
    initial: { patternId: 40, loadIndex: 0, load: LINE_LOAD },
  })
  const record = host.last()

  assert.equal(record.options.title, '编辑荷载')
  const style = byClass(record.root, 'load-pattern')
  assert.equal(style.disabled, true, '换样式等于删掉再建一条，会改变撤销粒度')
  assert.equal(style.value, '40')
  assert.equal(byClass(record.root, 'load-value').value, '-30')

  byClass(record.root, 'load-value').value = '-12'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.footer, 'load-confirm').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.saveLoad[0], {
    action: 'update',
    patternId: 40,
    loadIndex: 0,
    load: { kind: 'line', member: 3, direction: 'local-z', q: -12_000 },
  })
  assert.equal(record.isClosed(), true, '「确定」保存成功后关窗')
})

test('施加荷载：服务端错误在 footer 原样显示，窗口不关', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument(), {
    saveLoad: () => ({
      ok: false,
      error: { code: 'load-target-missing', message: '构件 #999 不存在：结点荷载必须施加在已有构件上。', field: 'load.member' },
    }),
  })
  const { api, host } = makeApi(doc, source)
  openLoadEditorDialog(api, { source, target: { kind: 'member', id: 3 } })
  const record = host.last()

  byClass(record.root, 'load-value').value = '-10'
  byClass(record.root, 'load-value').dispatch('input')
  byClass(record.footer, 'load-apply').dispatch('click')
  await flush()
  assert.match(byClass(record.footer, 'load-footer-error').textContent, /构件 #999 不存在/)
  assert.equal(record.isClosed(), false)
})

test('施加荷载：没有对话框能力时显式报错，不静默失败', () => {
  const notifications = []
  assert.throws(
    () => openLoadEditorDialog({ notify: (message) => notifications.push(message) }, {}),
    /需要 api\.openDialog/,
  )
})

/* ─────────────────────────── 样式 / 工况 / 组合 ─────────────────────────── */

test('样式对话框：新建提交名称/种类/空荷载数组', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openPatternDialog(api, { source })
  const record = host.last()
  assert.equal(record.options.id, LOAD_DIALOG_IDS.pattern)

  byClass(record.root, 'load-pattern-name').value = '风载 2'
  byClass(record.root, 'load-pattern-name').dispatch('input')
  byClass(record.root, 'load-pattern-kind').value = 'wind'
  byClass(record.footer, 'load-pattern-save').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.savePattern[0], {
    action: 'create',
    pattern: { name: '风载 2', kind: 'wind', loads: [] },
  })
})

test('样式对话框：删除被工况引用时显示服务端中文原因、不关窗', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument(), {
    savePattern: () => ({
      ok: false,
      error: {
        code: 'pattern-in-use',
        message: '荷载样式 恒载样式（id 40）仍被 2 个荷载工况引用：恒载（id 50）、恒载+风载（id 52）。',
        field: 'patternId',
      },
    }),
  })
  const { api, host } = makeApi(doc, source)
  openPatternDialog(api, {
    source,
    pattern: sampleDocument().patterns[0],
    confirm: () => true,
  })
  const record = host.last()
  byClass(record.footer, 'load-pattern-delete').dispatch('click')
  await flush()

  assert.match(byClass(record.footer, 'load-footer-error').textContent, /仍被 2 个荷载工况引用/)
  assert.equal(record.isClosed(), false)
})

test('工况对话框：勾选两个样式并按系数提交；空名称/空引用禁用保存', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openCaseDialog(api, { source })
  const record = host.last()

  const name = byClass(record.root, 'load-ref-name')
  name.value = ''
  name.dispatch('input')
  assert.equal(byClass(record.footer, 'load-ref-save').disabled, true, '空名称不能保存')

  name.value = '恒+风'
  name.dispatch('input')
  const checks = findByClass(record.root, 'load-ref-check')
  assert.equal(checks.length, 2)
  const factors = findByClass(record.root, 'load-ref-factor')
  for (const check of checks) {
    check.checked = true
    check.dispatch('change')
  }
  factors[1].value = '0.6'
  factors[1].dispatch('input')
  assert.equal(byClass(record.footer, 'load-ref-save').disabled, false)

  byClass(record.footer, 'load-ref-save').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.saveCase[0], {
    action: 'create',
    loadCase: {
      name: '恒+风',
      patterns: [
        { patternId: 40, factor: 1 },
        { patternId: 41, factor: 0.6 },
      ],
    },
  })
})

test('组合对话框：按工况分项系数提交，种类来自下拉', async () => {
  const doc = createStubDocument()
  const source = createSource(sampleDocument())
  const { api, host } = makeApi(doc, source)
  openCombinationDialog(api, { source })
  const record = host.last()

  const name = byClass(record.root, 'load-ref-name')
  name.value = '基本组合'
  name.dispatch('input')
  const kind = byClass(record.root, 'load-ref-kind')
  kind.value = 'fundamental'
  const checks = findByClass(record.root, 'load-ref-check')
  // 样例文档有 3 个工况（50 / 51 / 52）；这里只勾前两个，锁"勾选的才进组合"。
  for (const check of checks.slice(0, 2)) {
    check.checked = true
    check.dispatch('change')
  }
  const factors = findByClass(record.root, 'load-ref-factor')
  factors[0].value = '1.2'
  factors[0].dispatch('input')
  factors[1].value = '1.4'
  factors[1].dispatch('input')

  byClass(record.footer, 'load-ref-save').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.saveCombination[0], {
    action: 'create',
    combination: {
      name: '基本组合',
      kind: 'fundamental',
      factors: [
        { caseId: 50, factor: 1.2 },
        { caseId: 51, factor: 1.4 },
      ],
    },
  })
})
