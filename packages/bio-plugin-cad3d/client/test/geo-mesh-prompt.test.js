/**
 * 网格命令行提示会话（P297）的纯逻辑测试（Node，不加载 DOM / three）。
 *
 * 钉住用户可见决策：
 *  - 各类网格命令的步骤表与默认值（布尔 union/KeepInput、减面 50%、重网格平均
 *    边长、四边重网格建议边长、焊接 180°、拆分 30°、补洞 64、修复三开关）；
 *  - Enter 接受默认/下一步、Backspace 回退、Esc 零写入；
 *  - 非法输入原地报错、会话不关；改选后重新复核并刷新预览；
 *  - 预览请求体与内核契约一致（percent→ratio、KeepInput 透传、拆分按边）；
 *  - 应用走注入的 applyEdit = 一条 undo；导入/导出的格式/文件名口径。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MESH_FILL_MAX_EDGES,
  createGeoMeshPromptSession,
  createMeshPromptValues,
  formatMeshPromptPreview,
  meshPromptSteps,
  normalizeMeshExportName,
  parseMeshPromptAngle,
  parseMeshPromptBooleanOp,
  parseMeshPromptFormat,
  parseMeshPromptLength,
  parseMeshPromptMaxEdges,
  parseMeshPromptQuadCount,
  parseMeshPromptYesNo,
  parseMeshSimplifyPercent,
} from '../geo-mesh-prompt.js'

const LAYER = { id: 'ly-1', name: '默认', visible: true, locked: false }

function meshObject(id, triangleCount = 12) {
  return {
    kind: 'mesh',
    id,
    layerId: 'ly-1',
    positionsBase64: 'AAAA',
    indicesBase64: 'AAAA',
    vertexCount: 8,
    triangleCount,
  }
}

function makeDocument() {
  return {
    format: 'bio-arch',
    version: 4,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 0, curve: 0, surface: 0, mesh: 3, annotation: 0, layer: 1 },
    layers: [LAYER],
    currentLayerId: 'ly-1',
    objects: [meshObject('ms-1'), meshObject('ms-2'), meshObject('ms-open', 10)],
  }
}

function makeState(selectedIds) {
  return {
    document: makeDocument(),
    selectedIds,
    selectedId: selectedIds[0] ?? null,
    loaded: true,
    busy: false,
    lastError: null,
  }
}

/**
 * 构造会话 + 可观测的注入接口。
 *
 * 预览 stub 都有 `flushPreview` 收敛点；断言前先 await。
 */
function makeSession(options = {}) {
  const previews = []
  const booleanPreviews = []
  const repairPreviews = []
  const applied = []
  const prompts = []
  const toasts = []
  const history = []
  const imported = []
  const exported = []
  let clearedEdits = 0
  let clearedPrompts = 0
  let pickerCalls = 0
  let listener = null
  let selectedIds = options.selectedIds ?? ['ms-1']
  const context = {
    averageEdgeLength: 0.5,
    suggestedEdgeLength: 0.25,
    ...(options.context ?? {}),
  }

  const session = createGeoMeshPromptSession({
    getGeoState: () => makeState(selectedIds),
    resolveTarget: (kind, state) => {
      const ids = Array.isArray(state?.selectedIds) ? state.selectedIds : selectedIds
      if (kind === 'import') return { ok: true }
      if (kind === 'boolean') {
        if (ids.length !== 2) {
          return { ok: false, message: `网格布尔需要恰好 2 个网格（当前选中 ${ids.length} 个）。` }
        }
        return { ok: true, objectIds: [ids[0], ids[1]] }
      }
      return ids.length === 1
        ? { ok: true, objectId: ids[0] }
        : { ok: false, message: '一次只能编辑一个网格对象。' }
    },
    getContext: () => context,
    setPrompt: (prompt) => prompts.push(prompt),
    clearPrompt: () => {
      clearedPrompts += 1
    },
    notify: (message, kind) => toasts.push({ message, kind }),
    record: (kind, text) => {
      history.push({ kind, text })
      return true
    },
    setPreview: (preview) => {
      previews.push(preview)
      return preview
    },
    previewEdit: async (objectId, op, request) => {
      if (options.previewEdit !== undefined) return options.previewEdit(objectId, op, request)
      return {
        ok: true,
        preview: true,
        objectId,
        op,
        request,
        mesh: { positions: [], indices: [] },
        stats: { afterTriangles: 6, beforeTriangles: 12, targetRatio: request?.targetRatio },
        triangleCount: 6,
        beforeTriangleCount: 12,
      }
    },
    previewBoolean: async (aId, bId, op, request) => {
      booleanPreviews.push({ aId, bId, op, request })
      if (options.previewBoolean !== undefined) {
        return options.previewBoolean(aId, bId, op, request)
      }
      return {
        ok: true,
        preview: true,
        op,
        stats: { beforeTriangles: [12, 12], afterTriangles: 24, watertight: { watertight: true } },
        parts: [{ mesh: { positions: [], indices: [] } }],
      }
    },
    previewRepair: async (objectId, request) => {
      repairPreviews.push({ objectId, request })
      if (options.previewRepair !== undefined) return options.previewRepair(objectId, request)
      return {
        ok: true,
        preview: true,
        changed: true,
        op: 'repair',
        stats: {
          weldedVertices: 4,
          removedTriangles: 1,
          flippedTriangles: 2,
          nonManifoldEdges: 0,
        },
        mesh: { positions: [], indices: [] },
      }
    },
    applyEdit: async (objectId) => {
      applied.push(objectId)
      if (options.applyEdit !== undefined) return options.applyEdit(objectId)
      return { ok: true, id: objectId, triangleCount: 6 }
    },
    clearEdit: async () => {
      clearedEdits += 1
      return { ok: true }
    },
    pickImportFile: async () => {
      pickerCalls += 1
      if (options.pickImportFile !== undefined) return options.pickImportFile()
      return { name: 'wall.stl', dataBase64: 'AAAA' }
    },
    importFile: async (file, format) => {
      imported.push({ file, format })
      if (options.importFile !== undefined) return options.importFile(file, format)
      return { ok: true, id: 'ms-imported', info: { triangleCount: 8 } }
    },
    exportMesh: async (objectId, format, name) => {
      exported.push({ objectId, format, name })
      if (options.exportMesh !== undefined) return options.exportMesh(objectId, format, name)
      return { ok: true, filename: name === '' ? `mesh-${objectId}.${format}` : name, format }
    },
    refreshRibbon: () => {},
    subscribeGeo: (next) => {
      listener = next
      return () => {
        listener = null
      }
    },
    isCommandToken: (text) => text === 'line',
    reselect: () => ({ ok: true }),
    resetLegacyPreview: () => {},
  })

  return {
    session,
    prompts,
    previews,
    booleanPreviews,
    repairPreviews,
    applied,
    toasts,
    history,
    imported,
    exported,
    context,
    counts: () => ({
      clearedEdits,
      clearedPrompts,
      pickerCalls,
    }),
    setSelection: (ids, state = makeState(ids)) => {
      selectedIds = ids
      listener?.(state)
    },
    get lastPrompt() {
      return prompts.at(-1) ?? null
    },
  }
}

/* ─────────────────────────── 纯解析 ─────────────────────────── */

test('解析：百分比 5–95、角度 (0,180]、目标面数、格式/是/否别名', () => {
  assert.deepEqual(parseMeshSimplifyPercent('50'), { ok: true, value: 50 })
  assert.deepEqual(parseMeshSimplifyPercent('50%'), { ok: true, value: 50 })
  assert.equal(parseMeshSimplifyPercent('4').ok, false)
  assert.equal(parseMeshSimplifyPercent('96').ok, false)
  assert.match(parseMeshSimplifyPercent('4').message, /5–95/)

  assert.deepEqual(parseMeshPromptAngle('180'), { ok: true, value: 180 })
  assert.equal(parseMeshPromptAngle('0').ok, false)
  assert.equal(parseMeshPromptAngle('181').ok, false)

  assert.deepEqual(parseMeshPromptLength('0.25'), { ok: true, value: 0.25 })
  assert.deepEqual(parseMeshPromptLength('', true), { ok: true, value: undefined })
  assert.equal(parseMeshPromptLength('', false).ok, false)

  assert.deepEqual(parseMeshPromptQuadCount('600'), { ok: true, value: 600 })
  assert.deepEqual(parseMeshPromptQuadCount(''), { ok: true, value: undefined })
  assert.equal(parseMeshPromptQuadCount('2.5').ok, false)

  assert.equal(parseMeshPromptMaxEdges(String(MESH_FILL_MAX_EDGES)).ok, true)
  assert.equal(parseMeshPromptMaxEdges('2').ok, false)

  assert.equal(parseMeshPromptBooleanOp('u'), 'union')
  assert.equal(parseMeshPromptBooleanOp('差集'), 'difference')
  assert.equal(parseMeshPromptBooleanOp('i'), 'intersection')
  assert.equal(parseMeshPromptBooleanOp('xor'), undefined)

  assert.equal(parseMeshPromptYesNo('yes'), true)
  assert.equal(parseMeshPromptYesNo('off'), false)
  assert.equal(parseMeshPromptYesNo('maybe'), undefined)

  assert.equal(parseMeshPromptFormat('STL'), 'stl')
  assert.equal(parseMeshPromptFormat('自动'), 'auto')
  assert.equal(parseMeshPromptFormat('step'), undefined)
})

test('导出下载名：目录被丢掉、非法字符被清理、空名表示内核默认', () => {
  assert.deepEqual(normalizeMeshExportName(''), { ok: true, name: '' })
  const windows = normalizeMeshExportName('C:\\tmp\\wall.stl')
  assert.equal(windows.ok, true)
  assert.equal(windows.name, 'wall.stl')
  assert.equal(windows.strippedDir, true)
  assert.equal(normalizeMeshExportName('a/b/obj.obj').name, 'obj.obj')
  assert.equal(normalizeMeshExportName('wall?.stl').name, 'wall.stl')
})

/* ─────────────────────────── 步骤表 / 默认值 ─────────────────────────── */

test('步骤表：布尔两步、减面一步、重网格一步、四边两步、修复零步', () => {
  assert.deepEqual(
    meshPromptSteps('boolean', {}).map((step) => step.id),
    ['op', 'keepInput'],
  )
  assert.deepEqual(meshPromptSteps('simplify', {}).map((step) => step.id), ['percent'])
  assert.deepEqual(meshPromptSteps('remesh', {}).map((step) => step.id), ['targetEdgeLength'])
  assert.deepEqual(
    meshPromptSteps('quadremesh', {}).map((step) => step.id),
    ['targetEdgeLength', 'targetQuadCount'],
  )
  assert.deepEqual(meshPromptSteps('repair', []), [])
  assert.deepEqual(
    meshPromptSteps('unweld', { mode: 'angle' }).map((step) => step.id),
    ['mode', 'angleDeg'],
  )
  assert.deepEqual(
    meshPromptSteps('unweld', { mode: 'edges' }).map((step) => step.id),
    ['mode'],
  )
})

test('默认值：布尔 union/保留输入、减面 50%、重网格平均边长、焊接 180°、补洞 64', () => {
  assert.deepEqual(createMeshPromptValues('boolean', {}), { op: 'union', keepInput: true })
  assert.deepEqual(createMeshPromptValues('simplify', {}), { percent: 50 })
  assert.equal(createMeshPromptValues('remesh', { averageEdgeLength: 0.5 }).targetEdgeLength, 0.5)
  assert.equal(
    createMeshPromptValues('quadremesh', { suggestedEdgeLength: 0.25 }).targetEdgeLength,
    0.25,
  )
  assert.deepEqual(createMeshPromptValues('weld', {}), { angleDeg: 180 })
  assert.deepEqual(createMeshPromptValues('fillHoles', {}), { maxBoundaryEdges: 64 })
  assert.deepEqual(createMeshPromptValues('repair', {}), {
    weld: true,
    removeDegenerate: true,
    unifyNormals: true,
  })
  assert.deepEqual(createMeshPromptValues('unweld', {}), { mode: 'angle', angleDeg: 30 })
  assert.deepEqual(
    createMeshPromptValues('unweld', { hasSelectedEdges: true }).mode,
    'edges',
  )
})

/* ─────────────────────────── 会话：布尔 ─────────────────────────── */

test('布尔：Enter 默认 union/保留输入 → 预览 → Enter 应用（一条 undo）', async () => {
  const env = makeSession({ selectedIds: ['ms-1', 'ms-2'] })
  const started = env.session.start('boolean')
  assert.equal(started.ok, true)
  assert.equal(started.awaitSelection, true)
  assert.equal(env.session.state().step, 'op')
  assert.match(env.lastPrompt.text, /第 1\/2 步）布尔运算 <union>/)

  const enterOp = env.session.submitEnter()
  assert.equal(enterOp.ok, true)
  assert.equal(env.session.state().step, 'keepInput')

  await env.session.flushPreview()
  assert.ok(env.booleanPreviews.length >= 1)
  assert.equal(env.booleanPreviews.at(-1).op, 'union')
  assert.equal(env.booleanPreviews.at(-1).request.keepInput, true)

  env.session.submitEnter()
  await env.session.flushPreview()
  assert.equal(env.session.state().stage, 'confirm')
  assert.equal(env.session.state().pending, true)
  assert.match(env.lastPrompt.text, /保留输入 是/)
  assert.match(env.lastPrompt.text, /预览：三角 12 \+ 12 → 24，水密/)

  env.session.submitEnter()
  await new Promise((resolveDone) => setImmediate(resolveDone))
  assert.deepEqual(env.applied, ['ms-1'])
  assert.equal(env.session.isActive(), false)
  assert.match(env.toasts.at(-1).message, /已应用网格布尔/)
  assert.equal(env.previews.at(-1), null)
})

test('布尔：chip/输入切 difference 与 KeepInput=No，预览/应用口径一致', async () => {
  const env = makeSession({ selectedIds: ['ms-1', 'ms-2'] })
  env.session.start('boolean')
  const typed = env.session.submitInput('difference')
  assert.equal(typed.ok, true)
  assert.equal(env.session.state().step, 'keepInput')
  const keep = env.session.submitInput('no')
  assert.equal(keep.ok, true)
  await env.session.flushPreview()
  assert.equal(env.booleanPreviews.at(-1).op, 'difference')
  assert.equal(env.booleanPreviews.at(-1).request.keepInput, false)
  assert.equal(env.session.state().stage, 'confirm')
  assert.match(env.lastPrompt.text, /保留输入 否/)
  env.session.submitInput('')
  await new Promise((resolveDone) => setImmediate(resolveDone))
  assert.deepEqual(env.applied, ['ms-1'])
})

test('布尔：非法运算原地报错、不推进、零预览', async () => {
  const env = makeSession({ selectedIds: ['ms-1', 'ms-2'] })
  env.session.start('boolean')
  const before = env.booleanPreviews.length
  const invalid = env.session.submitInput('xor')
  assert.equal(invalid.ok, false)
  assert.match(invalid.output, /union \/ difference \/ intersection/)
  assert.equal(env.session.state().step, 'op')
  assert.equal(env.session.state().error.includes('union'), true)
  assert.equal(env.booleanPreviews.length, before)
})

test('布尔：选择不足进「选择不可用」态，改选成功后恢复预览', async () => {
  const env = makeSession({ selectedIds: ['ms-1'] })
  const started = env.session.start('boolean')
  assert.equal(started.ok, true)
  assert.equal(env.session.state().stage, 'selection-error')
  assert.match(env.lastPrompt.text, /恰好 2 个网格/)

  env.setSelection(['ms-1', 'ms-2'])
  await env.session.flushPreview()
  assert.equal(env.session.state().stage, 'prompt')
  assert.equal(env.session.state().selectionError, '')
  assert.ok(env.booleanPreviews.length >= 1)
})

/* ─────────────────────────── 会话：减面 / 重网格 / 四边 ─────────────────────────── */

test('减面：默认 50%、键入 30、预览 ratio=0.3、应用一条 undo', async () => {
  const env = makeSession({ selectedIds: ['ms-1'] })
  env.session.start('simplify')
  assert.equal(env.session.state().step, 'percent')
  assert.match(env.lastPrompt.text, /减面百分比/)
  const typed = env.session.submitInput('30%')
  assert.equal(typed.ok, true)
  await env.session.flushPreview()
  assert.equal(env.session.state().stage, 'confirm')
  assert.equal(env.session.state().values.percent, 30)

  env.session.submitEnter()
  await new Promise((resolveDone) => setImmediate(resolveDone))
  assert.equal(env.applied.length, 1)
  assert.equal(env.session.isActive(), false)
})

test('减面：默认值 Enter 先到确认，再 Enter 应用', async () => {
  const env = makeSession({ selectedIds: ['ms-1'] })
  env.session.start('simplify')
  await env.session.flushPreview()
  const first = env.session.submitEnter()
  assert.equal(first.ok, true)
  assert.equal(env.session.state().stage, 'confirm')
  assert.equal(env.session.state().values.percent, 50)
  env.session.submitEnter()
  await new Promise((resolveDone) => setImmediate(resolveDone))
  assert.equal(env.applied.length, 1)
})

test('减面：4% 越界原地报错、不推进、零写入', async () => {
  const env = makeSession({ selectedIds: ['ms-1'] })
  env.session.start('simplify')
  const invalid = env.session.submitInput('4')
  assert.equal(invalid.ok, false)
  assert.match(invalid.output, /5–95/)
  assert.equal(env.session.state().step, 'percent')
  assert.equal(env.applied.length, 0)
  env.session.submitInput('esc')
  assert.equal(env.session.isActive(), false)
  assert.equal(env.applied.length, 0)
  assert.ok(env.counts().clearedEdits >= 1)
})

test('重网格：默认取平均边长、留空=自动、可选迭代/边界/投影透传', async () => {
  const env = makeSession({ selectedIds: ['ms-1'] })
  env.session.start('remesh')
  assert.equal(env.session.state().values.targetEdgeLength, 0.5)
  assert.equal(env.session.state().stage, 'prompt')
  await env.session.flushPreview()
  env.session.submitInput('iterations 8')
  env.session.submitInput('boundary off')
  env.session.submitInput('project off')
  await env.session.flushPreview()
  const request = env.session.state()
  assert.equal(request.values.iterations, 8)
  assert.equal(request.values.preserveBoundary, false)
  assert.equal(request.values.projectToSurface, false)
  env.session.submitInput('') // Enter：接受默认平均边长 → 确认
  await env.session.flushPreview()
  assert.equal(env.session.state().stage, 'confirm')
  env.session.submitInput('') // Enter：应用
  await new Promise((resolveDone) => setImmediate(resolveDone))
  assert.equal(env.applied.length, 1)
  env.session.start('remesh', { skipSteps: true })
  await env.session.flushPreview()
  env.session.submitInput('')
  await new Promise((resolveDone) => setImmediate(resolveDone))
  assert.equal(env.applied.length, 2)
})

test('四边重网格：目标边长必填、空白报错；填 0.1 + 面数提示 → 质量摘要', async () => {
  const env = makeSession({
    selectedIds: ['ms-1'],
    previewEdit: async (objectId, op, request) => ({
      ok: true,
      preview: true,
      objectId,
      op,
      request,
      mesh: { positions: [], indices: [] },
      quality: {
        faceCount: 600,
        quadCount: 600,
        triangleCount: 0,
        nGonCount: 0,
        quadRatio: 1,
        boundaryEdges: 0,
        volumeError: 0.01,
        elapsedMs: 120,
      },
      triangleCount: 1200,
    }),
  })
  env.session.start('quadremesh')
  const blank = env.session.submitEnter() // 默认建议边长 0.25 有效，不会空白
  assert.equal(blank.ok, true)
  assert.equal(env.session.state().step, 'targetQuadCount')
  const hint = env.session.submitInput('600')
  assert.equal(hint.ok, true)
  await env.session.flushPreview()
  assert.equal(env.session.state().stage, 'confirm')
  assert.match(env.lastPrompt.text, /四边覆盖率 100\.0%/)
  assert.match(env.lastPrompt.text, /目标面数提示 600/)
})

test('四边重网格：删除建议值后空白 Enter 原地报错（必填）', async () => {
  const env = makeSession({
    selectedIds: ['ms-1'],
    context: { averageEdgeLength: undefined, suggestedEdgeLength: undefined },
  })
  env.session.start('quadremesh')
  const blank = env.session.submitEnter()
  assert.equal(blank.ok, false)
  assert.match(blank.output, /目标边长不能为空/)
  assert.equal(env.session.state().step, 'targetEdgeLength')
})

/* ─────────────────────────── 会话：焊接 / 拆分 / 补洞 / 修复 ─────────────────────────── */

test('焊接：默认 180°、键入 angle 30 后预览 angleDeg=30', async () => {
  const env = makeSession({ selectedIds: ['ms-1'] })
  env.session.start('weld')
  assert.equal(env.session.state().values.angleDeg, 180)
  const typed = env.session.submitInput('angle 30')
  assert.equal(typed.ok, true)
  await env.session.flushPreview()
  assert.equal(env.session.state().values.angleDeg, 30)
  env.session.submitInput('')
  assert.equal(env.session.state().stage, 'confirm')
})

test('拆分：按角默认 30°；改按边但没选边 → 原地拒绝；有边时步骤缩为一步', async () => {
  const env = makeSession({ selectedIds: ['ms-1'] })
  env.session.start('unweld')
  assert.equal(env.session.state().values.mode, 'angle')
  assert.equal(env.session.state().stepCount, 2)
  const rejected = env.session.submitInput('edges')
  assert.equal(rejected.ok, false)
  assert.match(rejected.output, /先.*选中至少一条边/)
  assert.equal(env.session.state().values.mode, 'angle')

  env.context.hasSelectedEdges = true
  env.context.edges = [[0, 1], [1, 2]]
  const accepted = env.session.submitInput('edges')
  assert.equal(accepted.ok, true)
  assert.equal(env.session.state().values.mode, 'edges')
  assert.equal(env.session.state().stepCount, 1)
  await env.session.flushPreview()
  assert.equal(env.session.state().stage, 'confirm')
})

test('补洞：默认 64、键入 max 16、2 越界原地报错', async () => {
  const env = makeSession({ selectedIds: ['ms-1'] })
  env.session.start('fillHoles')
  assert.equal(env.session.state().values.maxBoundaryEdges, 64)
  const typed = env.session.submitInput('max 16')
  assert.equal(typed.ok, true)
  await env.session.flushPreview()
  assert.equal(env.session.state().values.maxBoundaryEdges, 16)
  const bad = env.session.submitInput('max 2')
  assert.equal(bad.ok, false)
  assert.match(bad.output, /3–4096/)
})

test('修复：零步直接确认；三个开关各改一次都重跑预览；全关明确拒绝', async () => {
  let failAllOff = false
  const env = makeSession({
    selectedIds: ['ms-1'],
    previewRepair: async (objectId, request) => {
      if (failAllOff && request.weld === false && request.removeDegenerate === false && request.unifyNormals === false) {
        return { ok: false, message: '至少选择一项修复：Weld / RemoveDegenerate / UnifyNormals。' }
      }
      return {
        ok: true,
        preview: true,
        changed: true,
        op: 'repair',
        stats: { weldedVertices: 4, removedTriangles: 1, flippedTriangles: 2, nonManifoldEdges: 0 },
        mesh: { positions: [], indices: [] },
      }
    },
  })
  env.session.start('repair')
  assert.equal(env.session.state().stage, 'confirm')
  await env.session.flushPreview()
  assert.equal(env.repairPreviews.at(-1).request.weld, true)
  assert.match(env.lastPrompt.text, /焊接 4 顶点、去退化 1 三角、翻转 2 三角/)

  env.session.submitInput('weld off')
  await env.session.flushPreview()
  assert.equal(env.repairPreviews.at(-1).request.weld, false)
  env.session.submitInput('degenerate off')
  await env.session.flushPreview()
  failAllOff = true
  env.session.submitInput('normals off')
  await env.session.flushPreview()
  assert.equal(env.session.state().pending, false)
  assert.match(env.session.state().previewError, /至少选择一项修复/)
  assert.equal(env.session.state().active, true)
  assert.equal(env.applied.length, 0)
})

test('修复：内核无变化时不产生 pending，Enter 结束且零写入', async () => {
  const env = makeSession({
    selectedIds: ['ms-1'],
    previewRepair: async () => ({
      ok: true,
      preview: false,
      changed: false,
      op: 'repair',
      stats: { weldedVertices: 0, removedTriangles: 0, flippedTriangles: 0, nonManifoldEdges: 0 },
    }),
  })
  env.session.start('repair')
  await env.session.flushPreview()
  assert.equal(env.session.state().noChange, true)
  assert.equal(env.session.state().pending, false)
  const done = env.session.submitEnter()
  assert.equal(done.ok, true)
  assert.match(done.output, /未写入文档/)
  assert.equal(env.session.isActive(), false)
  assert.equal(env.applied.length, 0)
})

/* ─────────────────────────── 会话：导入 / 导出 ─────────────────────────── */

test('导入：格式 → Enter 打开文件选择 → 导入成功结束（一条 undo）', async () => {
  const env = makeSession({})
  env.session.start('import')
  assert.equal(env.session.state().step, 'format')
  env.session.submitEnter() // auto
  assert.equal(env.session.state().step, 'file')
  const opened = env.session.submitEnter()
  assert.equal(opened.ok, true)
  await new Promise((resolveDone) => setImmediate(resolveDone))
  assert.equal(env.counts().pickerCalls, 1)
  assert.deepEqual(env.imported.map((row) => row.file.name), ['wall.stl'])
  assert.equal(env.session.isActive(), false)
  assert.match(env.toasts.at(-1).message, /已导入网格 ms-imported/)
})

test('导入：指定格式与文件扩展名不符 → 原地报错、不导入', async () => {
  const env = makeSession({})
  env.session.start('import', { values: { format: 'obj' }, skipSteps: true })
  env.session.submitEnter()
  await new Promise((resolveDone) => setImmediate(resolveDone))
  assert.equal(env.imported.length, 0)
  assert.equal(env.session.isActive(), true)
  assert.match(env.session.state().error, /不是 OBJ 格式/)
})

test('导入：文件选择取消 → 留在会话，Esc 零写入', async () => {
  const env = makeSession({ pickImportFile: async () => null })
  env.session.start('import', { skipSteps: true })
  env.session.submitEnter()
  await new Promise((resolveDone) => setImmediate(resolveDone))
  assert.equal(env.session.isActive(), true)
  env.session.cancel()
  assert.equal(env.session.isActive(), false)
  assert.equal(env.imported.length, 0)
})

test('导出：格式 + 文件名 → 下载调用带覆盖名；扩展名与格式不符拒绝', async () => {
  const env = makeSession({ selectedIds: ['ms-1'] })
  env.session.start('export')
  env.session.submitEnter() // obj
  assert.equal(env.session.state().step, 'downloadName')
  const typed = env.session.submitInput('wall.obj')
  assert.equal(typed.ok, true)
  assert.equal(env.session.state().stage, 'confirm')
  env.session.submitEnter()
  await new Promise((resolveDone) => setImmediate(resolveDone))
  assert.deepEqual(env.exported, [{ objectId: 'ms-1', format: 'obj', name: 'wall.obj' }])
  assert.equal(env.session.isActive(), false)

  env.session.start('export', { values: { format: 'obj', downloadName: 'wall.stl' }, skipSteps: true })
  const rejected = env.session.submitEnter()
  assert.equal(rejected.ok, true) // Enter 启动异步导出
  await new Promise((resolveDone) => setImmediate(resolveDone))
  assert.equal(env.exported.length, 1)
  assert.match(env.session.state().error, /扩展名 \.stl 与导出格式 obj 不一致/)
})

/* ─────────────────────────── 统一交互 ─────────────────────────── */

test('Backspace：回退上一步；第一步再退只提示不写文档', async () => {
  const env = makeSession({ selectedIds: ['ms-1', 'ms-2'] })
  env.session.start('boolean')
  env.session.submitEnter() // 到 keepInput
  assert.equal(env.session.state().step, 'keepInput')
  assert.equal(env.session.backspace(), true)
  assert.equal(env.session.state().step, 'op')
  assert.equal(env.session.backspace(), true)
  assert.match(env.toasts.at(-1).message, /已经是第一步/)
  assert.equal(env.session.state().step, 'op')
})

test('Esc：取消丢弃预览并清 pending（零写入）', async () => {
  const env = makeSession({ selectedIds: ['ms-1'] })
  env.session.start('simplify')
  await env.session.flushPreview()
  assert.equal(env.session.state().pending, true)
  const cancelled = env.session.cancel()
  assert.equal(cancelled, true)
  assert.equal(env.session.isActive(), false)
  assert.equal(env.previews.at(-1), null)
  assert.ok(env.counts().clearedEdits >= 1)
  assert.equal(env.applied.length, 0)
})

test('应用失败：留在会话、原地报错、可重试', async () => {
  const env = makeSession({
    selectedIds: ['ms-1'],
    applyEdit: async () => ({ ok: false, message: '网格内核暂时不可用（HTTP 503）。' }),
  })
  env.session.start('simplify')
  await env.session.flushPreview()
  env.session.submitInput('') // 接受默认 → 确认
  await env.session.flushPreview()
  env.session.submitInput('') // 应用
  await new Promise((resolveDone) => setImmediate(resolveDone))
  assert.equal(env.session.isActive(), true)
  assert.match(env.session.state().error, /应用失败：网格内核暂时不可用/)
  assert.equal(env.session.state().pending, true)
})

test('输入中预览：键入 30 → 临时值刷新预览，Enter 前不推进步骤', async () => {
  const env = makeSession({ selectedIds: ['ms-1'] })
  env.session.start('simplify')
  const before = env.previews.length
  assert.equal(env.session.inputPreview('30'), true)
  await env.session.flushPreview()
  assert.ok(env.previews.length > before)
  assert.equal(env.session.state().step, 'percent')
  assert.equal(env.session.state().values.percent, 50)
})

test('已注册命令名：静默结束本会话并交回 dock 解析', async () => {
  const env = makeSession({ selectedIds: ['ms-1'] })
  env.session.start('simplify')
  const intercepted = env.session.submitInput('line')
  assert.equal(intercepted, null)
  assert.equal(env.session.isActive(), false)
})

test('选择变化：改选别的网格后按新目标重跑预览；撤销选择进选择不可用', async () => {
  const env = makeSession({ selectedIds: ['ms-1'] })
  env.session.start('simplify')
  await env.session.flushPreview()
  assert.equal(env.session.state().target.objectId, 'ms-1')
  env.setSelection(['ms-2'])
  await env.session.flushPreview()
  assert.equal(env.session.state().target.objectId, 'ms-2')
  assert.equal(env.session.isActive(), true)
  env.setSelection([])
  await env.session.flushPreview()
  assert.equal(env.session.state().stage, 'selection-error')
  assert.equal(env.session.state().pending, false)
})

test('预览摘要：缺失字段不编造，按已给字段展示', () => {
  assert.equal(formatMeshPromptPreview('weld', { stats: { weldedVertices: 3 } }, {}).includes('焊接 3'), true)
  assert.equal(formatMeshPromptPreview('quadremesh', { quality: { quadRatio: 0.5 } }, {}).includes('50.0%'), true)
  assert.equal(formatMeshPromptPreview('unknown', null, {}), '预览不可用')
})
