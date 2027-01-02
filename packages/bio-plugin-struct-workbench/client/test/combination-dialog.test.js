/**
 * 组合对话框的单元测试。
 *
 * 钉住的决策点：
 *
 *  1. **`kind` 与 `category` 是两个字段**：`kind` 是数学叠加方式，`category` 是规范
 *     类别（P3 新增）；保存后文档里两个字段都对；
 *  2. **`linear-add` 引用非线性 / 时程工况 → 就地 error**（ADR-0024 §4，不是 warning）；
 *  3. `srss` 只接受模态 / 反应谱；引用静力工况就地报错；
 *  4. 分项沿用 v4 的"工况名 → 系数"对象（不是数组、不是 id）；
 *  5. 取消不写、服务端错误原样显示且不关窗。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  COMBINATION_CATEGORY_OPTIONS,
  COMBINATION_DIALOG_ID,
  COMBINATION_RESPONSE_SPECTRUM_RULE_OPTIONS,
  blankCombinationDraft,
  buildCombinationDefinition,
  combinationDraftErrors,
  draftFromCombination,
  openCombinationDialog,
} from '../combination-dialog.js'
import { click, collectElements, createStubDocument, findByClass } from './dom-stub.js'
import { v4Document } from './fixtures.js'

/* ─────────────────────────── 替身 ─────────────────────────── */

test('对话框标题统一为定义荷载组合，不随新建 / 编辑切换', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)

  openCombinationDialog(api, { source })
  assert.equal(host.last().options.title, '定义荷载组合')
  openCombinationDialog(api, { source, combination: v4Document().loadCombinations[0] })
  assert.equal(host.last().options.title, '定义荷载组合')
})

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
        closed = true
        options.onClose?.()
      },
    }
    opened.push({ options, handle, root, body, footer, isClosed: () => closed })
    return handle
  }
  return { openDialog, opened, last: () => opened[opened.length - 1] }
}

function makeApi(doc, source) {
  const host = createDialogHost(doc)
  const statuses = []
  const notifications = []
  return {
    host,
    statuses,
    notifications,
    api: {
      openDialog: host.openDialog,
      notify: (message, kind) => notifications.push({ message, kind }),
      setStatus: (text) => statuses.push(text),
      structWorkbench: source,
    },
  }
}

function createSource(document, overrides = {}) {
  const calls = { saveCombination: [], reload: 0, generateCombinations: [] }
  const source = {
    calls,
    document: () => overrides.document?.() ?? document,
    async reload() {
      calls.reload += 1
    },
    async saveCombination(payload) {
      calls.saveCombination.push(payload)
      if (typeof overrides.saveCombination === 'function') return overrides.saveCombination(payload)
      return {
        ok: true,
        action: payload.action,
        combinationName: payload.combination?.name ?? payload.combinationName,
      }
    },
    ...(typeof overrides.combinationGenerators === 'function'
      ? { combinationGenerators: overrides.combinationGenerators }
      : {}),
    ...(typeof overrides.generateCombinations === 'function'
      ? {
          async generateCombinations(generatorId) {
            calls.generateCombinations.push(generatorId)
            return overrides.generateCombinations(generatorId)
          },
        }
      : {}),
  }
  return source
}

function byClass(root, className) {
  const found = findByClass(root, className)
  assert.equal(found.length, 1, `期望恰好一个 .${className}，实际 ${found.length}`)
  return found[0]
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** 额外加一条非线性静力工况（用来验证 linear-add 的跨类型规则）。 */
function documentWithNonlinear() {
  const document = v4Document()
  return v4Document({
    loadCases: [
      ...document.loadCases,
      {
        name: '非线性',
        type: 'nonlinear-static',
        loads: [{ pattern: '恒载样式', factor: 1 }],
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 50,
          loadApplication: 'full',
        },
      },
    ],
  })
}

test('组合对话框：左侧列出全部组合，点选回填；取消删除不写服务端', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCombinationDialog(api, { source, confirm: () => false })
  const record = host.last()
  await flush()

  const items = findByClass(record.root, 'combination-list-item')
  assert.equal(items.length, v4Document().loadCombinations.length, '列表显示文档里的每一条组合')

  items[0].dispatch('click')
  await flush()
  assert.equal(byClass(record.root, 'combination-name').value, v4Document().loadCombinations[0].name)

  items[1].dispatch('click')
  await flush()
  assert.equal(byClass(record.root, 'combination-name').value, v4Document().loadCombinations[1].name)

  byClass(record.footer, 'combination-delete').dispatch('click')
  await flush()
  assert.equal(source.calls.saveCombination.length, 0, '取消删除不写服务端')
})

test('组合对话框：锁定态仍可打开查看，应用 / 确定 / 删除禁用；解锁后恢复', () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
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
  const { api, host } = makeApi(doc, source)
  openCombinationDialog(api, {
    source,
    store,
    combination: v4Document().loadCombinations[0],
  })
  const record = host.last()

  assert.equal(byClass(record.root, 'combination-name').value, '基本组合')
  assert.equal(byClass(record.footer, 'combination-apply').disabled, true)
  assert.equal(byClass(record.footer, 'combination-ok').disabled, true)
  assert.equal(byClass(record.footer, 'combination-delete').disabled, true)
  assert.equal(byClass(record.root, 'combination-generate').disabled, true)

  store.setLocked(false)
  assert.equal(byClass(record.footer, 'combination-apply').disabled, false)
  assert.equal(byClass(record.footer, 'combination-ok').disabled, false)
  assert.equal(byClass(record.footer, 'combination-delete').disabled, false)
  assert.equal(byClass(record.root, 'combination-generate').disabled, false)
})

test('组合对话框：AI 写入后刷新左列表（有草稿时不覆盖右侧）', async () => {
  const doc = createStubDocument()
  const fixture = v4Document()
  const handlers = new Set()
  const source = createSource(fixture)
  source.on = (event, handler) => {
    if (event !== 'struct/document-changed') return () => {}
    handlers.add(handler)
    return () => handlers.delete(handler)
  }
  const { api, host } = makeApi(doc, source)
  openCombinationDialog(api, { source })
  const record = host.last()
  await flush()

  byClass(record.root, 'combination-name').value = '正在输入'
  byClass(record.root, 'combination-name').dispatch('input')
  fixture.loadCombinations.push({
    name: 'AI-组合',
    kind: 'linear-add',
    factors: { 恒载: 1 },
  })
  for (const handler of [...handlers]) handler({ invalidated: [] })
  await flush()

  assert.match(record.root.textContent, /AI-组合/, '外部写入后列表刷新')
  assert.equal(byClass(record.root, 'combination-name').value, '正在输入', '草稿不被覆盖')
})

test('组合对话框：左侧「生成组合」选生成器，生成后刷新组合列表', async () => {
  const doc = createStubDocument()
  let current = v4Document()
  const source = createSource(current, {
    document: () => current,
    combinationGenerators: () => [{ id: 'gb50068-auto', label: 'GB 50068 自动组合' }],
    generateCombinations() {
      current = {
        ...current,
        loadCombinations: [
          ...current.loadCombinations,
          { name: '自动组合', kind: 'linear-add', factors: { 恒载: 1 } },
        ],
      }
      return { ok: true, added: ['自动组合'], skipped: [] }
    },
  })
  const { api, host, notifications } = makeApi(doc, source)
  openCombinationDialog(api, { source })
  const record = host.last()
  await flush()

  const generateButton = byClass(record.root, 'combination-generate')
  assert.equal(generateButton.disabled, false)
  click(generateButton)
  await new Promise((resolve) => setImmediate(resolve))

  const picker = host.last()
  assert.notEqual(picker, record, '生成器选择使用平台对话框')
  assert.equal(picker.options.modal, false)
  const selects = collectElements(picker.body, (element) => element.tagName === 'SELECT')
  assert.equal(selects.length, 1)
  const confirm = collectElements(
    picker.root,
    (element) => String(element.className).includes('bio-generate-combinations-confirm'),
  )[0]
  assert.ok(confirm !== undefined)
  click(confirm)
  await flush()
  await flush()

  assert.deepEqual(source.calls.generateCombinations, ['gb50068-auto'])
  assert.match(record.root.textContent, /自动组合/, '生成后左侧列表刷新')
  assert.ok(
    notifications.some((entry) => /已生成 1 个组合/.test(entry.message)),
    '生成结果通过通知播报',
  )
})

/* ─────────────────────────── 纯函数 ─────────────────────────── */

test('草稿：预填 kind / category / 分项（工况名 → 系数）', () => {
  const draft = draftFromCombination(v4Document().loadCombinations[0])
  assert.equal(draft.name, '基本组合')
  assert.equal(draft.kind, 'envelope')
  assert.equal(draft.category, 'fundamental')
  assert.deepEqual(draft.factors, [
    { caseName: '恒载', factor: '1.2' },
    { caseName: '风载', factor: '1.4' },
  ])
})

test('buildCombinationDefinition：kind 与 category 并列写出；未分类时不写 category', () => {
  const draft = draftFromCombination(v4Document().loadCombinations[1])
  assert.deepEqual(buildCombinationDefinition(draft), {
    name: '标准组合',
    kind: 'linear-add',
    category: 'characteristic',
    factors: { 恒载: 1, 风载: 1 },
  })

  const unclassified = blankCombinationDraft({
    name: '未分类',
    kind: 'envelope',
    factors: [{ caseName: '恒载', factor: '1' }],
  })
  assert.deepEqual(buildCombinationDefinition(unclassified), {
    name: '未分类',
    kind: 'envelope',
    factors: { 恒载: 1 },
  })
})

test('校验：linear-add 引用非线性工况 → error（ADR-0024 §4，不是 warning）', () => {
  const document = documentWithNonlinear()
  const draft = blankCombinationDraft({
    name: '线性叠加',
    kind: 'linear-add',
    factors: [{ caseName: '非线性', factor: '1' }],
  })
  const error = combinationDraftErrors(draft, document).find((item) =>
    item.field.startsWith('factors['),
  )
  assert.ok(error !== undefined)
  assert.match(error.message, /linear-add/)
  assert.match(error.message, /叠加在物理上无效/)
})

test('校验：srss 引用静力工况 → error；envelope 引用非线性 → 允许', () => {
  const document = documentWithNonlinear()
  const srss = blankCombinationDraft({
    name: '平方和',
    kind: 'srss',
    factors: [{ caseName: '恒载', factor: '1' }],
  })
  assert.match(
    combinationDraftErrors(srss, document)[0].message,
    /平方和|静力结果取平方和/,
  )

  const envelope = blankCombinationDraft({
    name: '包络',
    kind: 'envelope',
    factors: [{ caseName: '非线性', factor: '1' }],
  })
  assert.deepEqual(combinationDraftErrors(envelope, document), [])
})

test('校验：空分项 / 系数 0 / 工况不存在 / 名称重复都报错', () => {
  const document = v4Document()
  assert.match(
    combinationDraftErrors(blankCombinationDraft({ name: '空' }), document)[0].message,
    /至少需要一个工况分项/,
  )
  assert.match(
    combinationDraftErrors(
      blankCombinationDraft({
        name: '零系数',
        factors: [{ caseName: '恒载', factor: '0' }],
      }),
      document,
    ).find((error) => error.field === 'factors[0].factor').message,
    /系数是 0/,
  )
  assert.match(
    combinationDraftErrors(
      blankCombinationDraft({
        name: '悬空',
        factors: [{ caseName: '不存在的工况', factor: '1' }],
      }),
      document,
    ).find((error) => error.field === 'factors[0].caseName').message,
    /不在当前文档中/,
  )
  assert.match(
    combinationDraftErrors(blankCombinationDraft({ name: '恒载' }), document).find(
      (error) => error.field === 'name',
    ).message,
    /已被占用/,
  )
})

/** 带反应谱工况的文档：用于 B-09 的来源方向判定。 */
function documentWithRsaCases() {
  const base = v4Document()
  const rsa = (name, dirs) => ({
    name,
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase: '模态',
      combination: 'srss',
      damping: 0.05,
      directions: dirs.map((dir) => ({ dir })),
    },
  })
  return v4Document({
    loadCases: [
      ...base.loadCases,
      rsa('谱X', [0]),
      rsa('谱X2', [0]),
      rsa('谱Y', [1]),
      rsa('谱XY', [0, 1]),
    ],
  })
}

test('B-09：responseSpectrumRule / frequent 写入组合定义并保存；0.85 方向不满足就地报错', async () => {
  const document = documentWithRsaCases()
  const draft = blankCombinationDraft({
    name: '双向地震',
    kind: 'linear-add',
    category: 'frequent',
    responseSpectrumRule: 'srss-0.85',
    factors: [
      { caseName: '谱X', factor: '1.4' },
      { caseName: '谱Y', factor: '1.4' },
    ],
  })
  assert.ok(
    COMBINATION_CATEGORY_OPTIONS.some((option) => option.value === 'frequent'),
    '规范类别下拉必须有频遇组合',
  )
  assert.deepEqual(
    COMBINATION_RESPONSE_SPECTRUM_RULE_OPTIONS.map((option) => option.value),
    ['', 'linear-sum-abs', 'srss', 'srss-0.85'],
  )
  assert.deepEqual(combinationDraftErrors(draft, document), [])
  assert.deepEqual(buildCombinationDefinition(draft), {
    name: '双向地震',
    kind: 'linear-add',
    category: 'frequent',
    responseSpectrumRule: 'srss-0.85',
    factors: { 谱X: 1.4, 谱Y: 1.4 },
  })

  // 多方向 RSA 工况（combined 是 L1 幅值和）不能冒充 srss / 0.85 的来源。
  const multi = blankCombinationDraft({
    name: '多方向',
    kind: 'linear-add',
    responseSpectrumRule: 'srss',
    factors: [{ caseName: '谱XY', factor: '1' }],
  })
  assert.match(
    combinationDraftErrors(multi, document).find((error) => error.field === 'responseSpectrumRule')
      ?.message ?? '',
    /多个方向|拆成独立/,
  )
  const sameDirection = blankCombinationDraft({
    name: '同向',
    kind: 'linear-add',
    responseSpectrumRule: 'srss-0.85',
    factors: [
      { caseName: '谱X', factor: '1.4' },
      { caseName: '谱X2', factor: '1.4' },
    ],
  })
  assert.match(
    combinationDraftErrors(sameDirection, document).find(
      (error) => error.field === 'responseSpectrumRule',
    )?.message ?? '',
    /不能同向|一个 X/,
  )
  const preReduced = blankCombinationDraft({
    name: '预折减',
    kind: 'linear-add',
    responseSpectrumRule: 'srss-0.85',
    factors: [
      { caseName: '谱X', factor: '1.4' },
      { caseName: '谱Y', factor: '1.19' },
    ],
  })
  assert.match(
    combinationDraftErrors(preReduced, document).find(
      (error) => error.field === 'responseSpectrumRule',
    )?.message ?? '',
    /同一基准系数|不要写成 1\.4 \/ 1\.19/,
  )
  const noRsa = blankCombinationDraft({
    name: '纯静力',
    kind: 'linear-add',
    responseSpectrumRule: 'srss',
    factors: [{ caseName: '恒载', factor: '1' }],
  })
  assert.match(
    combinationDraftErrors(noRsa, document).find((error) => error.field === 'responseSpectrumRule')
      ?.message ?? '',
    /没有反应谱工况/,
  )

  const doc = createStubDocument()
  const source = createSource(document)
  const { api, host } = makeApi(doc, source)
  openCombinationDialog(api, { source })
  const record = host.last()
  byClass(record.root, 'combination-name').value = '双向地震'
  byClass(record.root, 'combination-name').dispatch('input')
  const category = byClass(record.root, 'combination-category')
  category.value = 'frequent'
  category.dispatch('change')
  const rule = byClass(record.root, 'combination-response-spectrum-rule')
  rule.value = 'srss-0.85'
  rule.dispatch('change')
  // 新建默认已带一条兼容工况行，直接把它改成第一条反应谱工况。
  const xSelect = byClass(record.root, 'combination-factor-case-0')
  xSelect.value = '谱X'
  xSelect.dispatch('change')
  const xFactor = byClass(record.root, 'combination-factor-value-0')
  xFactor.value = '1.4'
  xFactor.dispatch('input')
  byClass(record.root, 'combination-add').dispatch('click')
  const ySelect = byClass(record.root, 'combination-factor-case-1')
  ySelect.value = '谱Y'
  ySelect.dispatch('change')
  const yFactor = byClass(record.root, 'combination-factor-value-1')
  yFactor.value = '1.4'
  yFactor.dispatch('input')
  byClass(record.footer, 'combination-ok').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.saveCombination[0], {
    action: 'create',
    combination: {
      name: '双向地震',
      kind: 'linear-add',
      category: 'frequent',
      responseSpectrumRule: 'srss-0.85',
      factors: { 谱X: 1.4, 谱Y: 1.4 },
    },
  })
})

/* ─────────────────────────── 对话框 ─────────────────────────── */

test('对话框：编辑既有组合预填 kind / category，保存写回两个字段', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCombinationDialog(api, { source, combination: v4Document().loadCombinations[0] })
  const record = host.last()

  assert.equal(record.options.id, COMBINATION_DIALOG_ID)
  assert.equal(record.options.height, 640, '定义对话框统一固定高度')
  assert.equal(byClass(record.root, 'combination-name').value, '基本组合')
  assert.equal(byClass(record.root, 'combination-kind').value, 'envelope')
  assert.equal(byClass(record.root, 'combination-category').value, 'fundamental')

  byClass(record.footer, 'combination-ok').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.saveCombination[0], {
    action: 'update',
    combinationName: '基本组合',
    combination: {
      name: '基本组合',
      kind: 'envelope',
      category: 'fundamental',
      factors: { 恒载: 1.2, 风载: 1.4 },
    },
  })
})

test('对话框：新建选 envelope + 规范类别「标准组合」→ 请求体两个字段都对', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document())
  const { api, host } = makeApi(doc, source)
  openCombinationDialog(api, { source })
  const record = host.last()

  byClass(record.root, 'combination-name').value = '标准组合 2'
  byClass(record.root, 'combination-name').dispatch('input')
  const kind = byClass(record.root, 'combination-kind')
  kind.value = 'envelope'
  kind.dispatch('change')
  const category = byClass(record.root, 'combination-category')
  category.value = 'characteristic'
  category.dispatch('change')
  // 默认首行引用第一条兼容工况；修改它即可，不再额外加一条重复行。
  const caseSelect = byClass(record.root, 'combination-factor-case-0')
  caseSelect.value = '恒载'
  caseSelect.dispatch('change')
  const factor = byClass(record.root, 'combination-factor-value-0')
  factor.value = '1.2'
  factor.dispatch('input')
  byClass(record.footer, 'combination-ok').dispatch('click')
  await flush()

  assert.deepEqual(source.calls.saveCombination[0], {
    action: 'create',
    combination: {
      name: '标准组合 2',
      kind: 'envelope',
      category: 'characteristic',
      factors: { 恒载: 1.2 },
    },
  })
  assert.equal(record.isClosed(), true)
})

test('对话框：linear-add 选了非线性工况 → 就地报错、确定禁用、不发请求', async () => {
  const doc = createStubDocument()
  const document = documentWithNonlinear()
  const source = createSource(document)
  const { api, host } = makeApi(doc, source)
  openCombinationDialog(api, { source })
  const record = host.last()

  byClass(record.root, 'combination-name').value = '线性叠加'
  byClass(record.root, 'combination-name').dispatch('input')
  byClass(record.root, 'combination-add').dispatch('click')
  const caseSelect = byClass(record.root, 'combination-factor-case-0')
  caseSelect.value = '非线性'
  caseSelect.dispatch('change')

  assert.equal(byClass(record.footer, 'combination-ok').disabled, true)
  assert.match(byClass(record.root, 'combination-error').textContent, /叠加在物理上无效/)

  byClass(record.footer, 'combination-ok').dispatch('click')
  await flush()
  assert.deepEqual(source.calls.saveCombination, [])
})

test('对话框：取消不写；服务端错误原样显示且不关窗', async () => {
  const doc = createStubDocument()
  const source = createSource(v4Document(), {
    saveCombination: () => ({
      ok: false,
      error: {
        code: 'combination-invalid',
        message: '荷载组合 基本组合 是 linear-add，但引用了非线性静力工况。',
        field: 'combination.kind',
      },
    }),
  })
  const { api, host } = makeApi(doc, source)
  openCombinationDialog(api, { source, combination: v4Document().loadCombinations[0] })
  const record = host.last()

  byClass(record.footer, 'combination-ok').dispatch('click')
  await flush()
  assert.match(byClass(record.footer, 'combination-footer-error').textContent, /linear-add/)
  assert.equal(record.isClosed(), false)

  byClass(record.footer, 'combination-cancel').dispatch('click')
  assert.equal(record.isClosed(), true)
})

test('组合对话框：删除必须走 requireConfirm，异步确认防竞态并保持 reload 期间禁用（B3-M16）', async () => {
  // 1. 缺少确认能力时拒绝删除并报错，不发请求。
  {
    const doc = createStubDocument()
    const source = createSource(v4Document())
    const { api, host, notifications } = makeApi(doc, source)
    openCombinationDialog(api, { source, combination: v4Document().loadCombinations[0] })
    const record = host.last()

    byClass(record.footer, 'combination-delete').dispatch('click')
    await flush()
    assert.equal(source.calls.saveCombination.length, 0, '缺少确认能力不得静默删除')
    assert.ok(notifications.some((entry) => entry.kind === 'error'))
  }

  // 2. 等待确认期间窗口关闭 → 确认返回 true 也不发删除请求。
  {
    const doc = createStubDocument()
    const source = createSource(v4Document())
    const { api, host } = makeApi(doc, source)
    let resolveConfirm
    openCombinationDialog(api, {
      source,
      combination: v4Document().loadCombinations[0],
      confirm: () =>
        new Promise((resolve) => {
          resolveConfirm = resolve
        }),
    })
    const record = host.last()

    byClass(record.footer, 'combination-delete').dispatch('click')
    record.handle.close()
    resolveConfirm(true)
    await flush()
    assert.equal(source.calls.saveCombination.length, 0, '窗口已关闭不得继续删除')
  }

  // 3. 确认前锁定目标名、reload 完成前按钮保持禁用、完成后列表刷新。
  {
    const doc = createStubDocument()
    let current = v4Document()
    let resolveConfirm
    let resolveReload
    const source = createSource(current, {
      document: () => current,
      saveCombination(payload) {
        if (payload.action === 'remove') {
          current = {
            ...current,
            loadCombinations: current.loadCombinations.filter(
              (item) => item.name !== payload.combinationName,
            ),
          }
        }
        return {
          ok: true,
          action: payload.action,
          combinationName: payload.combinationName,
        }
      },
    })
    source.reload = () =>
      new Promise((resolve) => {
        source.calls.reload += 1
        resolveReload = resolve
      })
    const { api, host, statuses } = makeApi(doc, source)
    openCombinationDialog(api, {
      source,
      combination: current.loadCombinations[0],
      confirm: () =>
        new Promise((resolve) => {
          resolveConfirm = resolve
        }),
    })
    const record = host.last()

    byClass(record.footer, 'combination-delete').dispatch('click')
    // 确认挂起期间切换到第二条组合：删除目标仍是点击删除时的「基本组合」。
    findByClass(record.root, 'combination-list-item')[1].dispatch('click')
    await flush()
    assert.equal(byClass(record.root, 'combination-name').value, current.loadCombinations[1].name)

    resolveConfirm(true)
    await flush()
    assert.deepEqual(source.calls.saveCombination, [
      { action: 'remove', combinationName: '基本组合' },
    ])
    assert.equal(byClass(record.footer, 'combination-ok').disabled, true, 'reload 完成前保持禁用')
    assert.equal(byClass(record.footer, 'combination-delete').disabled, true)

    resolveReload()
    await flush()
    assert.match(statuses.at(-1), /基本组合/)
    const remaining = findByClass(record.root, 'combination-list-item').map(
      (node) => node.dataset.combinationName,
    )
    assert.deepEqual(remaining, [v4Document().loadCombinations[1].name])
  }
})
