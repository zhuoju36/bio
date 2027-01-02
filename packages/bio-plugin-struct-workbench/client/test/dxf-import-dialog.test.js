/**
 * 「导入 DXF」对话框的**决策点**测试（P6.1，ADR-0031）。
 *
 * 分两层：
 *
 *  - 纯函数：表单 → `rules` 的校验（单位 / 容差 mm→m / 段数 / 图层目标 /
 *    连接刚度）、报告文案、base64 与文件读取、截面材料候选；
 *  - DOM 流程（`dom-stub.js`）：选文件 → 读取图层表 → 设置目标 → 预览 →
 *    确认导入；以及"锁定态确认按钮禁用"。
 *
 * 服务端用替身：这里验证的是"界面把用户的规则**原样**发出去、把服务端的报告
 * 显示出来"，服务端重算与写入语义在 `src/dxf-import.test.ts` 里测。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DXF_IMPORT_DIALOG_ID,
  buildDxfRules,
  base64FromBytes,
  definitionOptions,
  openDxfImportDialog,
  parseStiffnessInput,
  readDxfFile,
  reportLines,
} from '../dxf-import-dialog.js'
import { translate } from '@building-in-one/bio-i18n'
import { collectElements, createStubDocument } from './dom-stub.js'

const zh = (key, values) => translate('zh-CN', key, values)

/* ───────────────────────────── 纯函数 ───────────────────────────── */

test('刚度输入：6 个非负数，逗号 / 空格 / 中文顿号都接受', () => {
  assert.deepEqual(parseStiffnessInput('0,0,1e6,0,0,0'), {
    ok: true,
    stiffness: [0, 0, 1e6, 0, 0, 0],
  })
  assert.deepEqual(parseStiffnessInput('1e6 0 0 0 0 2.5e5'), {
    ok: true,
    stiffness: [1e6, 0, 0, 0, 0, 2.5e5],
  })
  assert.deepEqual(parseStiffnessInput('1e6、0、0、0、0、0'), {
    ok: true,
    stiffness: [1e6, 0, 0, 0, 0, 0],
  })
})

test('刚度输入：缺项 / 多一项 / 负数 / 非法数 / 全 0 都是可读错误（不静默取 0）', () => {
  for (const text of ['', '1,2,3', '1,2,3,4,5,6,7', '1,2,3,4,5,-1', '1,2,3,4,5,abc', '0,0,0,0,0,0']) {
    const result = parseStiffnessInput(text)
    assert.equal(result.ok, false, `${JSON.stringify(text)} 应当被拒绝`)
    assert.ok(result.reason.length > 0, '必须给出原因')
  }
})

test('buildDxfRules：默认 mm / 1 mm 吸附 / 16 段，容差换算成米', () => {
  const result = buildDxfRules({
    layers: [{ name: '梁', target: 'frame', zOffset: '4', sectionId: '3' }],
  })
  assert.equal(result.ok, true, result.ok ? '' : result.message)
  if (!result.ok) return
  assert.equal(result.rules.units, 'mm')
  assert.equal(result.rules.snapTolerance, 0.001)
  assert.equal(result.rules.arcSegments, 16)
  assert.deepEqual(result.rules.layers['梁'], {
    target: 'frame',
    zOffset: 4,
    sectionId: 3,
  })
})

test('buildDxfRules：v8 字符串截面 id（sec-N）原样下发；材料不进入图层规则', () => {
  const result = buildDxfRules({
    layers: [
      {
        name: '梁',
        target: 'frame',
        zOffset: '0',
        sectionId: 'sec-4',
        // 旧行可能残留的 materialId 不能把 v8 规则变成会被服务端拒绝的载荷。
        materialId: 'mat-2',
      },
    ],
  })
  assert.equal(result.ok, true, result.ok ? '' : result.message)
  if (!result.ok) return
  assert.deepEqual(result.rules.layers['梁'], {
    target: 'frame',
    zOffset: 0,
    sectionId: 'sec-4',
  })
})

test('buildDxfRules：忽略的图层也显式发出（区分"用户忽略"与"未列出"）', () => {
  const result = buildDxfRules({ layers: [{ name: '轴网', target: 'ignore' }] })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.rules.layers['轴网'], { target: 'ignore', zOffset: 0 })
})

test('buildDxfRules：单位 / 容差 / 段数 / 目标 / 标高 / 连接刚度逐项校验', () => {
  const bad = (input) => {
    const result = buildDxfRules({ layers: [], ...input })
    assert.equal(result.ok, false)
    return result
  }
  assert.match(bad({ units: 'mile' }).message, /mm \/ cm/)
  assert.match(bad({ snapMillimetres: '-1' }).message, /≥ 0/)
  assert.match(bad({ snapMillimetres: 'abc' }).message, /≥ 0/)
  assert.match(bad({ arcSegments: '0' }).message, /1…1024/)
  assert.match(bad({ arcSegments: '2.5' }).message, /1…1024/)
  assert.match(
    bad({ layers: [{ name: '梁', target: 'solid' }] }).message,
    /目标类型/,
  )
  assert.match(
    bad({ layers: [{ name: '梁', target: 'frame', zOffset: 'abc' }] }).message,
    /标高/,
  )
  const noStiffness = bad({ layers: [{ name: '弹簧', target: 'link', zOffset: '0' }] })
  assert.equal(noStiffness.field, 'layers.弹簧.stiffness')
  assert.match(noStiffness.message, /6 个刚度分量/)
})

test('buildDxfRules：连接层带上刚度（SI，不平移）', () => {
  const result = buildDxfRules({
    layers: [{ name: '弹簧', target: 'link', zOffset: '3', stiffness: '0,0,1e6,0,0,0' }],
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.rules.layers['弹簧'].stiffness, [0, 0, 1e6, 0, 0, 0])
})

test('reportLines：摘要 / 弦高 / 跳过 / 说明都成为可读行；不再输出按层统计', () => {
  const lines = reportLines({
    frames: 26,
    links: 1,
    entities: 8,
    skippedTotal: 2,
    snapPairs: 2,
    duplicates: 2,
    maxChordHeight: 0.0096,
    layers: [
      { name: 'BEAM', frames: 4, links: 0, skipped: 1, duplicates: 2 },
      { name: 'AXIS', frames: 0, links: 0, skipped: 1, duplicates: 0 },
    ],
    skipped: [
      {
        code: 'layer-not-mapped',
        count: 1,
        layers: ['AXIS'],
        rawTypes: ['LINE'],
        reason: '图层「AXIS」不在映射表中',
      },
    ],
    notes: ['P6.1 不含真实 Z'],
  })
  assert.match(lines.summary, /框架 26/)
  assert.match(lines.summary, /吸附 2 对/)
  assert.match(lines.chord, /弦高误差/)
  assert.match(lines.chord, /m/)
  assert.ok(lines.skipped[0].includes('layer-not-mapped'))
  assert.deepEqual(lines.notes, ['P6.1 不含真实 Z'])
  assert.equal('layers' in lines, false, '结构设计工作台没有按层统计的展示')
})

test('reportLines：面计数（三角 / 四角 / 三角化）进摘要', () => {
  const lines = reportLines({
    frames: 0,
    links: 0,
    faces: 5,
    triangles: 4,
    quads: 1,
    triangulated: 4,
    entities: 2,
    skippedTotal: 1,
    snapPairs: 0,
    duplicates: 0,
    units: 'm',
    insunits: 6,
    layers: [{ name: 'FILL', frames: 0, links: 0, faces: 5, triangles: 4, quads: 1, triangulated: 4, skipped: 1, duplicates: 0 }],
  })
  assert.match(lines.summary, /面 5/)
  assert.match(lines.summary, /三角 4/)
  assert.match(lines.summary, /四角 1/)
  assert.match(lines.summary, /三角化 4/)
  assert.equal('layers' in lines, false)
})

test('buildDxfRules：目标类型可以是面（P6.2），面层同样带截面 / 标高偏移', () => {
  const result = buildDxfRules({
    layers: [{ name: '填充', target: 'surface', zOffset: '3.5', sectionId: '7' }],
  })
  assert.equal(result.ok, true, result.ok ? '' : result.message)
  if (!result.ok) return
  assert.deepEqual(result.rules.layers['填充'], {
    target: 'surface',
    zOffset: 3.5,
    sectionId: 7,
  })
})

test('definitionOptions：只从文档已有定义生成候选，不猜', () => {
  const options = definitionOptions({
    frameSections: [
      { id: 4, name: '400x400' },
      { id: 5, name: '300x600' },
      { id: 0, name: 'bad' },
    ],
    materials: [{ id: 2, name: 'C30' }],
  })
  // 框架截面进 frameSections、面截面进 surfaceSections（ADR-0045）；
  // 合并的 sections 供"全部候选"展示，类别随行给出。
  assert.deepEqual(options.sections, [
    { id: 4, category: 'frame', label: '400x400（#4）' },
    { id: 5, category: 'frame', label: '300x600（#5）' },
  ])
  assert.deepEqual(options.frameSections, options.sections)
  assert.deepEqual(options.surfaceSections, [])
  assert.deepEqual(definitionOptions(undefined), {
    sections: [],
    frameSections: [],
    surfaceSections: [],
  })
})

test('definitionOptions：v8 字符串 id（sec-N / mat-N）也能进入候选', () => {
  const options = definitionOptions({
    frameSections: [{ id: 'sec-4', name: '400x400' }],
    surfaceSections: [{ id: 'sec-7', name: '板 150' }],
    materials: [{ id: 'mat-2', name: 'C30' }],
  })
  assert.deepEqual(options.frameSections, [
    { id: 'sec-4', category: 'frame', label: '400x400（#sec-4）' },
  ])
  assert.deepEqual(options.surfaceSections, [
    { id: 'sec-7', category: 'surface', label: '板 150（#sec-7）' },
  ])
})

test('base64FromBytes / readDxfFile：字节编码正确，DWG / 空文件被拒绝', async () => {
  const bytes = new TextEncoder().encode('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n')
  const encoded = base64FromBytes(bytes)
  assert.equal(encoded, Buffer.from(bytes).toString('base64'))

  const dxf = await readDxfFile({
    name: 'plan.dxf',
    arrayBuffer: async () => bytes,
  })
  assert.equal(dxf.name, 'plan.dxf')
  assert.equal(dxf.dataBase64, encoded)
  assert.equal(dxf.bytes, bytes.byteLength)

  await assert.rejects(
    () => readDxfFile({ name: 'plan.dwg', arrayBuffer: async () => bytes }),
    /不是 \.dxf/,
  )
  await assert.rejects(
    () => readDxfFile({ name: 'empty.dxf', arrayBuffer: async () => new Uint8Array(0) }),
    /空文件/,
  )
  await assert.rejects(() => readDxfFile(null), /无法读取/)
})

/* ───────────────────────────── DOM 流程 ───────────────────────────── */

/** 造一个报告（服务端替身的返回值）。 */
function reportOf(overrides = {}) {
  return {
    entities: 3,
    frames: 2,
    links: 0,
    duplicates: 0,
    snapPairs: 0,
    maxChordHeight: 0,
    skippedTotal: 1,
    layers: [
      { name: 'BEAM', entities: 2, kinds: { line: 2 }, target: 'ignore', frames: 0, links: 0, skipped: 0, duplicates: 0 },
      { name: 'AXIS', entities: 1, kinds: { line: 1 }, target: 'ignore', frames: 0, links: 0, skipped: 1, duplicates: 0 },
    ],
    skipped: [
      { code: 'layer-not-mapped', count: 1, layers: ['AXIS'], rawTypes: ['LINE'], reason: '图层「AXIS」不在映射表中' },
    ],
    notes: ['P6.1 不含真实 Z'],
    ...overrides,
  }
}

function createHarness({ locked = false, reportOf: inventoryReport = undefined } = {}) {
  const doc = createStubDocument()
  const openOptions = []
  let onClose = null
  const dialogRoot = doc.createElement('div')
  const dialogBody = doc.createElement('div')
  const dialogFooter = doc.createElement('div')
  dialogRoot.append(dialogBody, dialogFooter)
  const handle = {
    body: dialogBody,
    footer: dialogFooter,
    root: dialogRoot,
    close() {
      if (typeof onClose === 'function') onClose()
    },
  }
  const api = {
    openDialog(options) {
      openOptions.push(options)
      onClose = options.onClose
      return handle
    },
    notify() {},
  }
  const calls = []
  const client = {
    async importDxf(payload) {
      calls.push(payload)
      if (payload.action === 'preview' && Object.keys(payload.rules.layers).length === 0) {
        // 第一次：只读图层表（全部未映射）。`inventoryReport` 让个别用例改报告
        // （例如带 $INSUNITS 预填单位的场景）。
        return {
          ok: true,
          action: 'preview',
          report: typeof inventoryReport === 'function' ? inventoryReport() : reportOf(),
          issues: [],
        }
      }
      if (payload.action === 'preview') {
        return { ok: true, action: 'preview', report: reportOf({ frames: 2 }), issues: [] }
      }
      return {
        ok: true,
        action: 'apply',
        report: reportOf({ frames: 2 }),
        applied: { frames: 2, links: 0, membersBefore: 1, membersAfter: 3, linksBefore: 0, linksAfter: 0, memberIds: [2, 3], linkIds: [] },
        issues: [],
      }
    },
  }
  const store = { state: { locked, document: { frameSections: [{ id: 4, name: '400x400' }], materials: [{ id: 2, name: 'C30' }] } } }
  return { api, client, store, handle, calls, openOptions }
}

const byRole = (root, role) =>
  collectElements(root, (element) => element.dataset?.role === role)
const byDxfAction = (root, action) =>
  collectElements(root, (element) => element.dataset?.dxfAction === action)

/** 等异步链（dispatch 是同步的，处理器里有多个 await）。 */
async function flush(times = 12) {
  for (let index = 0; index < times; index += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

async function waitFor(predicate, label, timeout = 2000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (predicate()) return
    await new Promise((resolve) => setImmediate(resolve))
  }
  throw new Error(`等待超时：${label}`)
}

const FILE = {
  name: 'plan.dxf',
  arrayBuffer: async () => new TextEncoder().encode('0\nSECTION\n0\nEOF\n'),
}

test('对话框：选文件 → 读出图层表 → 设置目标 → 预览 → 确认导入', async () => {
  const { api, client, store, handle, calls, openOptions } = createHarness()
  const done = openDxfImportDialog({ api, client, store, formatIssues: () => '' })
  assert.equal(openOptions.length, 1)
  assert.equal(openOptions[0].id, DXF_IMPORT_DIALOG_ID)

  const fileInput = byRole(handle.body, 'dxf-file')[0]
  assert.ok(fileInput !== undefined, '必须有 .dxf 文件输入')
  assert.deepEqual(byRole(handle.body, 'dxf-target'), [], '选文件前没有图层行')

  // 选文件：读字节 + 读图层表。
  fileInput.files = [FILE]
  fileInput.dispatch('change')
  await waitFor(() => byRole(handle.body, 'dxf-target').length === 2, '图层表出现')
  assert.equal(calls[0].action, 'preview')
  assert.deepEqual(calls[0].rules.layers, {}, '第一次请求只读图层表')
  assert.match(byRole(handle.body, 'dxf-status')[0].textContent, /已读取 2 个图层/)

  // 把 BEAM 设成框架、标高 4；截面选 400x400。
  const rows = collectElements(handle.body, (element) => element.tagName === 'TR' && element.dataset?.layer === 'BEAM')
  assert.equal(rows.length, 1)
  assert.equal(byRole(handle.body, 'dxf-material').length, 0, 'v8 材料随截面，不再有材料下拉')
  const target = byRole(handle.body, 'dxf-target')[0]
  target.value = 'frame'
  target.dispatch('change')
  const zInput = byRole(handle.body, 'dxf-z')[0]
  zInput.value = '4'
  zInput.dispatch('input')
  const section = byRole(handle.body, 'dxf-section')[0]
  assert.ok(
    collectElements(section, (element) => element.tagName === 'OPTION').some((option) => option.value === '4'),
    '截面下拉应包含文档已有定义 #4',
  )
  section.value = '4'
  section.dispatch('change')

  // 预览：确认按钮此前是禁用的。
  const confirm = byDxfAction(handle.root, 'dxf-confirm')[0]
  assert.equal(confirm.disabled, true, '还没预览时不能确认导入')
  const preview = byDxfAction(handle.root, 'dxf-preview')[0]
  preview.dispatch('click')
  await waitFor(() => byDxfAction(handle.root, 'dxf-confirm')[0].disabled === false, '预览后可确认')
  const previewCall = calls[calls.length - 1]
  assert.equal(previewCall.action, 'preview')
  assert.deepEqual(previewCall.rules.layers['BEAM'], { target: 'frame', zOffset: 4, sectionId: 4 })
  assert.match(byRole(handle.body, 'dxf-report')[0].textContent, /框架 2/)
  assert.match(byRole(handle.body, 'dxf-report')[0].textContent, /layer-not-mapped/)

  // 确认导入：应用请求携带同一份规则；结果回到调用方。
  confirm.dispatch('click')
  await flush()
  const result = await done
  assert.equal(result.imported, true)
  assert.equal(result.applied.frames, 2)
  const applyCall = calls[calls.length - 1]
  assert.equal(applyCall.action, 'apply')
  assert.deepEqual(applyCall.rules.layers['BEAM'], { target: 'frame', zOffset: 4, sectionId: 4 })
})

test('对话框：目标下拉包含「面」，且单位按 $INSUNITS 预填（用户改过就不再覆盖）', async () => {
  const { api, client, store, handle, calls } = createHarness({
    // 服务端报告：图纸 $INSUNITS=6 → 单位 m（读图层表那一次请求带的是默认 mm，
    // 报告里的 units 是 mm —— 预填必须看 insunits）。
    reportOf: () => reportOf({ units: 'mm', insunits: 6 }),
  })
  const done = openDxfImportDialog({ api, client, store, formatIssues: () => '' })
  const fileInput = byRole(handle.body, 'dxf-file')[0]
  fileInput.files = [FILE]
  fileInput.dispatch('change')
  await waitFor(() => byRole(handle.body, 'dxf-target').length === 2, '图层表出现')

  // 目标下拉有四项：忽略 / 框架 / 连接 / 面。
  const options = collectElements(byRole(handle.body, 'dxf-target')[0], (element) => element.tagName === 'OPTION')
  assert.deepEqual(
    options.map((option) => option.value),
    ['ignore', 'frame', 'link', 'surface'],
  )
  // 单位被图纸变量预填成 m（第一次请求带的是默认 mm，但只用于读图层表）。
  const units = byRole(handle.body, 'dxf-units')[0]
  assert.equal(units.value, 'm')
  assert.match(byRole(handle.body, 'dxf-status')[0].textContent, /预填为 m/)
  assert.equal(calls[0].rules.units, 'mm', '读图层表那一次用的是表单默认值')

  // 用户手动改单位后，再预览不会被图纸变量覆盖回去。
  units.value = 'cm'
  units.dispatch('change')
  const preview = byDxfAction(handle.root, 'dxf-preview')[0]
  preview.dispatch('click')
  await waitFor(() => byDxfAction(handle.root, 'dxf-confirm')[0].disabled === false, '预览后可确认')
  assert.equal(units.value, 'cm', '用户改过的单位不被覆盖')
  byDxfAction(handle.root, 'dxf-cancel')[0].dispatch('click')
  await done
})

test('对话框：改参数后必须重新预览（防"看到的数字不是要写入的那份"）', async () => {
  const { api, client, store, handle } = createHarness()
  const done = openDxfImportDialog({ api, client, store, formatIssues: () => '' })
  const fileInput = byRole(handle.body, 'dxf-file')[0]
  fileInput.files = [FILE]
  fileInput.dispatch('change')
  await waitFor(() => byRole(handle.body, 'dxf-target').length === 2, '图层表出现')
  const preview = byDxfAction(handle.root, 'dxf-preview')[0]
  preview.dispatch('click')
  await waitFor(() => byDxfAction(handle.root, 'dxf-confirm')[0].disabled === false, '预览后可确认')
  const snap = byRole(handle.body, 'dxf-snap')[0]
  snap.value = '2'
  snap.dispatch('input')
  assert.equal(byDxfAction(handle.root, 'dxf-confirm')[0].disabled, true, '改了参数必须重新预览')
  assert.match(byRole(handle.body, 'dxf-status')[0].textContent, /重新「预览」/)
  // 取消收尾。
  byDxfAction(handle.root, 'dxf-cancel')[0].dispatch('click')
  const result = await done
  assert.equal(result.imported, false)
})

test('对话框：锁定态给出原因并禁用确认导入', async () => {
  const { api, client, store, handle } = createHarness({ locked: true })
  const done = openDxfImportDialog({ api, client, store, formatIssues: () => '' })
  const error = byRole(handle.body, 'dxf-error')[0]
  assert.equal(error.hidden, false)
  assert.match(error.textContent, /已锁定/)
  assert.equal(byDxfAction(handle.root, 'dxf-confirm')[0].disabled, true)

  const fileInput = byRole(handle.body, 'dxf-file')[0]
  fileInput.files = [FILE]
  fileInput.dispatch('change')
  await waitFor(() => byRole(handle.body, 'dxf-target').length === 2, '图层表出现')
  const preview = byDxfAction(handle.root, 'dxf-preview')[0]
  preview.dispatch('click')
  await flush()
  assert.equal(byDxfAction(handle.root, 'dxf-confirm')[0].disabled, true, '锁定态即使预览过也不能导入')
  byDxfAction(handle.root, 'dxf-cancel')[0].dispatch('click')
  await done
})

test('对话框：服务端拒绝时显示可读错误（含 issues），不静默', async () => {
  const doc = createStubDocument()
  let onClose = null
  const dialogRoot = doc.createElement('div')
  const dialogBody = doc.createElement('div')
  const dialogFooter = doc.createElement('div')
  dialogRoot.append(dialogBody, dialogFooter)
  const handle = {
    body: dialogBody,
    footer: dialogFooter,
    root: dialogRoot,
    close() {
      if (typeof onClose === 'function') onClose()
    },
  }
  const api = {
    openDialog(options) {
      onClose = options.onClose
      return handle
    },
  }
  const client = {
    async importDxf() {
      return { ok: false, status: 422, message: '模型已锁定：请先解锁', issues: [{ code: 'model-locked', message: '解锁后重试' }] }
    },
  }
  const done = openDxfImportDialog({
    api,
    client,
    store: { state: {} },
    formatIssues: (issues) => issues.map((issue) => `${issue.code}: ${issue.message}`).join('；'),
  })
  const fileInput = byRole(handle.body, 'dxf-file')[0]
  fileInput.files = [FILE]
  fileInput.dispatch('change')
  await waitFor(() => byRole(handle.body, 'dxf-error')[0].hidden === false, '错误可见')
  const error = byRole(handle.body, 'dxf-error')[0]
  assert.match(error.textContent, /模型已锁定/)
  assert.match(error.textContent, /解锁后重试/)
  byDxfAction(handle.root, 'dxf-cancel')[0].dispatch('click')
  const result = await done
  assert.equal(result.imported, false)
})

test('对话框：宿主没有 openDialog 时返回 available=false（不假装打开）', async () => {
  const result = await openDxfImportDialog({ api: {}, client: {}, store: { state: {} } })
  assert.deepEqual(result, { imported: false, available: false })
})
