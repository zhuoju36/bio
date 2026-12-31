/**
 * 文件页四个服务端端点的**响应契约**测试。
 *
 * `server.ts` 不能 import（顶层副作用：装配插件、探测 wasm、监听端口）。所以端点
 * 的判定/序列化都放在 `src/document-api.ts`，这里用真实 `StructWorkbench`（不带
 * 求解器，打开/校验都不需要 femrs）验状态码、响应头与错误体；HTTP 帧本身由
 * `curl` 冒烟（报告里贴真实响应头）。
 */

import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  CheckRegistry,
  FORMAT_VERSION,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
} from '@building-in-one/bio-struct-analysis'
import type { ProjectDocument, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { StructWorkbench } from '@building-in-one/bio-plugin-struct-workbench'
import { MULTISTORY_SPECIALIZATION } from '@building-in-one/bio-plugin-struct-multistory'

import { DocumentSession } from './current-document.ts'
import {
  documentJsonResponse,
  documentOpenFromSourceResponse,
  documentOpenResponse,
  documentSaveAsResponse,
  documentSaveResponse,
  documentValidateResponse,
  serializeDocumentText,
  modelCsvResponse,
  resultsCsvResponse,
  validateDocumentRequest,
} from './document-api.ts'
import { resolveFileSourceRequest } from './file-source.ts'
import type { FileCapabilities } from './file-source.ts'
import { DEFAULT_MAX_UPLOAD_BYTES } from './file-source.ts'
import type { StructSnapshotLike } from './export-csv.ts'
import { buildWorkspace } from './model.ts'
import { createProjectWorkspace, readProjectWorkspace } from './workspace-projects.ts'
import { saveWorkspaceDocument } from './workspace-save.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */

/** 不带求解器的工作台：打开/校验不选求解器，也不该在无 wasm 的环境硬失败。 */
function createWorkbench(): StructWorkbench {
  return new StructWorkbench({
    solvers: new StructSolverRegistryImpl(),
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })
}

function portalFrame(): ProjectDocumentV8 {
  return buildWorkspace('portal-frame').document
}

/** 内容层坏文档：第一个材料的 E 为负（editable 应允许打开、禁止分析）。 */
function documentWithInvalidMaterial(): ProjectDocumentV8 {
  const base = portalFrame()
  return {
    ...base,
    materials: base.materials.map((material, index) =>
      index === 0 ? { ...material, elastic: { ...material.elastic, E: -1 } } : material,
    ),
  }
}

/** 一条可下载的假结果快照：只要 document + cases，不需要真求解。 */
function snapshotWithResult(): StructSnapshotLike {
  return {
    document: portalFrame(),
    stale: false,
    run: {
      result: {
        cases: {
          恒载: {
            kind: 'static',
            displacements: new Array<number>(5 * 6).fill(0),
            reactions: new Array<number>(5 * 6).fill(0),
          },
        },
      },
    },
  }
}

function bodyOf(response: { body: string }): Record<string, unknown> {
  const parsed: unknown = JSON.parse(response.body)
  assert.equal(typeof parsed, 'object')
  assert.notEqual(parsed, null)
  return parsed as Record<string, unknown>
}

function errorOf(response: { body: string }): {
  code: string
  message: string
  field: string
} {
  const payload = bodyOf(response)
  const error = payload['error']
  assert.equal(typeof error, 'object')
  assert.notEqual(error, null)
  return error as { code: string; message: string; field: string }
}

/* ─────────────────────────── document.json ─────────────────────────── */

test('document.json：没有打开文档 → 409 + 可操作错误体', () => {
  const response = documentJsonResponse(undefined)
  assert.equal(response.status, 409)
  assert.equal(errorOf(response).code, 'document-missing')
  assert.match(errorOf(response).message, /POST \/api\/struct\/document\/open/)
})

test('document.json：有文档 → 200 + attachment + 完整 JSON', () => {
  const document = portalFrame()
  const response = documentJsonResponse(document)
  assert.equal(response.status, 200)
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8')
  const disposition = response.headers['content-disposition'] ?? ''
  assert.match(disposition, /^attachment; filename="/)
  // 中文名必须走 RFC 5987，否则 Node 写响应头会抛 ERR_INVALID_CHAR。
  assert.match(disposition, /filename\*=UTF-8''/)
  assert.equal(
    decodeURIComponent(/filename\*=UTF-8''([^;]+)$/u.exec(disposition)?.[1] ?? ''),
    '门式刚架.bio.json',
  )
  // 下载的是完整文档，不是摘要；缩进 2 空格便于人工核对。
  assert.equal(response.body, JSON.stringify(document, null, 2))
  const payload = bodyOf(response)
  assert.equal(payload['name'], '门式刚架')
  assert.equal(payload['formatVersion'], FORMAT_VERSION)
})

test('document.json：文件名非法字符被替换，空名回落 model', () => {
  const document = { ...portalFrame(), name: 'a/b:c' }
  const disposition = documentJsonResponse(document).headers['content-disposition'] ?? ''
  assert.equal(disposition, 'attachment; filename="a_b_c.bio.json"')

  const unnamed = documentJsonResponse({ ...portalFrame(), name: '  ' })
  const unnamedDisposition = unnamed.headers['content-disposition'] ?? ''
  assert.equal(unnamedDisposition, 'attachment; filename="model.bio.json"')
})

/* ─────────────────────────── document/open ─────────────────────────── */

test('document/open：合法文档 → 200，analysisBlocked=false', () => {
  const response = documentOpenResponse(createWorkbench(), JSON.stringify({ document: portalFrame() }))
  assert.equal(response.status, 200)
  const payload = bodyOf(response)
  assert.equal(payload['ok'], true)
  assert.equal(payload['analysisBlocked'], false)
  assert.deepEqual(payload['issues'], [])
})

test('document/open：坏文档 → 200 + analysisBlocked=true + issues（宽松打开约定）', () => {
  const response = documentOpenResponse(
    createWorkbench(),
    JSON.stringify({ document: documentWithInvalidMaterial() }),
  )
  assert.equal(response.status, 200, '内容层 error 也应允许进入编辑器')
  const payload = bodyOf(response)
  assert.equal(payload['ok'], true)
  assert.equal(payload['analysisBlocked'], true)
  const issues = payload['issues']
  assert.ok(Array.isArray(issues) && issues.length > 0, '必须给出"哪里坏了"')
  assert.ok(
    (issues as { severity: string }[]).some((issue) => issue.severity === 'error'),
    'E 为负应报 error 级问题',
  )
})

test('document/open：document 可传 JSON 文本（文件内容原样塞入）', () => {
  const response = documentOpenResponse(
    createWorkbench(),
    JSON.stringify({ document: JSON.stringify(portalFrame()) }),
  )
  assert.equal(response.status, 200)
  assert.equal(bodyOf(response)['ok'], true)
})

test('document/open：缺少 document / 非法 JSON / 非法文档文本 → 400 统一错误体', () => {
  const missing = documentOpenResponse(createWorkbench(), '{}')
  assert.equal(missing.status, 400)
  assert.equal(errorOf(missing).code, 'document-missing')
  assert.equal(errorOf(missing).field, 'document')

  const invalidJson = documentOpenResponse(createWorkbench(), '{')
  assert.equal(invalidJson.status, 400)
  assert.equal(errorOf(invalidJson).code, 'invalid-json')

  const invalidDocumentText = documentOpenResponse(createWorkbench(), '{"document":"not json"}')
  assert.equal(invalidDocumentText.status, 400)
  assert.equal(errorOf(invalidDocumentText).code, 'invalid-json')
  assert.equal(errorOf(invalidDocumentText).field, 'document')
})

test('document/open：版本门拒绝 → 400，错误码与 issues 都保留', () => {
  // 断言说明：故意构造运行时非法的版本号，只用于验证版本门，不进入计算路径。
  const unsupported = { ...portalFrame(), formatVersion: 3 } as unknown as ProjectDocument
  const response = documentOpenResponse(createWorkbench(), JSON.stringify({ document: unsupported }))
  assert.equal(response.status, 400)
  assert.equal(errorOf(response).code, 'format-version-unsupported')
  const payload = bodyOf(response)
  assert.ok(Array.isArray(payload['issues']), '失败也要能指出问题')
  assert.ok(
    (payload['issues'] as { code: string }[]).some(
      (issue) => issue.code === 'format-version-unsupported',
    ),
  )
})

/* ───────────────────── 轴线 round-trip（ADR-0070 M0） ───────────────────── */

/**
 * 轴线文档：`document.json` 的序列化 → `document/validate` → `document/open`
 * 必须走同一条路径，并逐字段带回 `axes` / `nextAxisId`（含一条 NURBS）。
 */
function documentWithAxes(): ProjectDocumentV8 {
  return {
    ...portalFrame(),
    axes: [
      {
        id: 1,
        name: 'A1',
        curve: { kind: 'line', start: [0, 0, 0], end: [6, 0, 0] },
        visible: true,
      },
      {
        id: 2,
        name: 'A2',
        curve: {
          kind: 'nurbs-curve',
          degree: 2,
          controlPoints: [
            [0, 0, 0],
            [3, 3, 0],
            [6, 0, 0],
          ],
          knots: [0, 1],
          multiplicities: [3, 3],
          periodic: false,
        },
      },
    ],
    nextAxisId: 3,
  }
}

test('轴线 round-trip：document.json → validate → open 逐字段一致（含 NURBS）', () => {
  const document = documentWithAxes()

  // 保存：GET /api/struct/document.json 的响应体就是完整文档 JSON。
  const saved = documentJsonResponse(document)
  assert.equal(saved.status, 200)
  const reopened = JSON.parse(saved.body) as ProjectDocumentV8
  assert.deepEqual(reopened, document, '保存后逐字段一致')
  assert.deepEqual(reopened.axes, document.axes)
  assert.equal(reopened.nextAxisId, 3)
  const nurbs = reopened.axes?.find((axis) => axis.curve.kind === 'nurbs-curve')
  assert.deepEqual(nurbs?.curve, document.axes?.[1]?.curve, 'NURBS 曲线逐字段往返')

  // 校验：POST /api/struct/document/validate 接受同一份 JSON 文本。
  const validation = documentValidateResponse(JSON.stringify({ document: saved.body }))
  assert.equal(validation.status, 200)
  assert.equal(bodyOf(validation)['ok'], true, '轴线文档校验通过')
  assert.deepEqual(bodyOf(validation)['issues'], [])

  // 打开：POST /api/struct/document/open 走既有 open 路径，工作台文档含轴线。
  const workbench = createWorkbench()
  const opened = documentOpenResponse(workbench, JSON.stringify({ document: saved.body }))
  assert.equal(opened.status, 200)
  assert.equal(bodyOf(opened)['ok'], true)
  const openedDocument = workbench.document()
  assert.deepEqual(openedDocument.axes, document.axes, '打开后 axes 逐字段一致')
  assert.equal(openedDocument.nextAxisId, 3, '打开后水位线一致')
})

test('轴线：坏曲线在 validate / open 上按稳定错误码报告（不静默丢弃）', () => {
  const document: ProjectDocumentV8 = {
    ...portalFrame(),
    axes: [{ id: 1, curve: { kind: 'spline' } as never }],
    nextAxisId: 2,
  }
  const validation = documentValidateResponse(JSON.stringify({ document }))
  assert.equal(validation.status, 200)
  const validationBody = bodyOf(validation)
  assert.equal(validationBody['ok'], false)
  const issues = validationBody['issues'] as { code: string; severity: string }[]
  assert.ok(issues.some((issue) => issue.code === 'axis-curve-unsupported'))

  // 打开是**宽松**入口（内容层 error 允许进编辑器修）：200 + analysisBlocked，
  // 与 joints / members 的坏数据同一取舍；严格打开由 StructModelStore.from 拒绝。
  const opened = documentOpenResponse(createWorkbench(), JSON.stringify({ document }))
  assert.equal(opened.status, 200)
  const openedBody = bodyOf(opened)
  assert.equal(openedBody['analysisBlocked'], true)
  assert.ok((openedBody['issues'] as { code: string }[]).some((issue) => issue.code === 'axis-curve-unsupported'))
})

/* ─────────────────────────── document/validate ─────────────────────────── */

test('document/validate：合法文档 → { ok: true, issues: [] }，且不打开文档', () => {
  const workbench = createWorkbench()
  const response = documentValidateResponse(JSON.stringify({ document: portalFrame() }))
  assert.equal(response.status, 200)
  const payload = bodyOf(response)
  assert.equal(payload['ok'], true)
  assert.deepEqual(payload['issues'], [])
  // 只校验不打开：工作台仍处于"从未 open"状态。
  assert.throws(() => workbench.document(), /尚未|没有|not open|open/i)
})

test('document/validate：宿主传入特化注册表后，已装配的 multistory 不再报缺特化', () => {
  const document = {
    ...portalFrame(),
    specializations: [MULTISTORY_SPECIALIZATION.id],
  }
  const bare = bodyOf(documentValidateResponse(JSON.stringify({ document })))
  assert.ok(
    (bare['issues'] as { code: string }[]).some((issue) => issue.code === 'specialization-missing'),
    '未传注册表时仍应如实报缺特化，证明上面的对照不是恒真',
  )

  const specializations = new StructSpecializationRegistry()
  specializations.register(MULTISTORY_SPECIALIZATION)
  const wired = bodyOf(
    documentValidateResponse(JSON.stringify({ document }), { specializations }),
  )
  assert.equal(
    (wired['issues'] as { code: string }[]).some((issue) => issue.code === 'specialization-missing'),
    false,
    '传入宿主注册表后不应再误报 spec',
  )
})

test('document/validate：没有宿主注册表时按空表降级，不抛错也不冒充插件规则', () => {
  const document = {
    ...portalFrame(),
    nextId: 100,
    specializations: [MULTISTORY_SPECIALIZATION.id],
    groups: [
      {
        id: 99,
        kind: 'storey',
        name: '1F',
        attributes: { elevation: '不是数字' },
      },
    ],
  }
  const response = documentValidateResponse(JSON.stringify({ document }))
  assert.equal(response.status, 200)
  const payload = bodyOf(response)
  const codes = (payload['issues'] as { code: string }[]).map((issue) => issue.code)
  assert.ok(
    codes.includes('group-kind-unknown') || codes.includes('specialization-missing'),
    `空注册表应如实降级，实际：${JSON.stringify(codes)}`,
  )
  assert.equal(
    codes.includes('group-attributes-invalid'),
    false,
    '没有特化注册表不可能知道 storey 属性的插件规则',
  )
})

test('document/open：失败回退的 issues 也使用传入的宿主特化注册表', () => {
  const specializations = new StructSpecializationRegistry()
  specializations.register(MULTISTORY_SPECIALIZATION)
  const document = {
    ...portalFrame(),
    nextId: 100,
    specializations: [MULTISTORY_SPECIALIZATION.id],
    groups: [
      {
        id: 99,
        kind: 'storey',
        name: '1F',
        attributes: { elevation: '不是数字' },
      },
    ],
  }
  // 失败路径不依赖完整服务：只需 open 抛错，随后 openRequest 重新校验原始文档。
  const service = {
    open() {
      throw new Error('stub-open-failed')
    },
  } as unknown as Parameters<typeof documentOpenResponse>[0]

  const bare = bodyOf(
    documentOpenResponse(service, JSON.stringify({ document: document })),
  )
  const bareCodes = (bare['issues'] as { code: string }[]).map((issue) => issue.code)
  assert.equal(
    bareCodes.includes('group-attributes-invalid'),
    false,
    '没传注册表时回退清单不知道插件规则',
  )

  const wired = bodyOf(
    documentOpenResponse(service, JSON.stringify({ document: document }), undefined, {
      specializations,
    }),
  )
  const wiredCodes = (wired['issues'] as { code: string }[]).map((issue) => issue.code)
  assert.ok(
    wiredCodes.includes('group-attributes-invalid'),
    `传入注册表后，document/open 的失败回退也必须看到 group-attributes-invalid，实际：${JSON.stringify(wiredCodes)}`,
  )
})

test('document/validate：坏文档 → 200 + ok:false + issues（不是 400）', () => {
  const response = documentValidateResponse(
    JSON.stringify({ document: documentWithInvalidMaterial() }),
  )
  assert.equal(response.status, 200, '校验结果本身就是成功回答')
  const payload = bodyOf(response)
  assert.equal(payload['ok'], false)
  assert.ok((payload['issues'] as unknown[]).length > 0)
})

test('document/validate：版本不受支持 → ok:false + format-version-unsupported', () => {
  // 断言说明：同上，故意构造运行时非法版本号。
  const unsupported = { ...portalFrame(), formatVersion: 99 } as unknown as ProjectDocument
  const result = validateDocumentRequest(unsupported)
  assert.equal(result.ok, false)
  assert.ok(result.issues.some((issue) => issue.code === 'format-version-unsupported'))
})

test('document/validate：缺少 document → 400', () => {
  const response = documentValidateResponse('{}')
  assert.equal(response.status, 400)
  assert.equal(errorOf(response).code, 'document-missing')
})

/* ─────────────────────────── 导出端点 ─────────────────────────── */

test('export/results.csv：有结果 → 200 + text/csv + attachment + BOM', () => {
  const response = resultsCsvResponse(snapshotWithResult(), '恒载')
  assert.equal(response.status, 200)
  assert.equal(response.headers['content-type'], 'text/csv; charset=utf-8')
  const disposition = response.headers['content-disposition'] ?? ''
  assert.match(disposition, /^attachment; filename=/)
  assert.equal(
    decodeURIComponent(/filename\*=UTF-8''([^;]+)$/u.exec(disposition)?.[1] ?? ''),
    '门式刚架-results-恒载.csv',
  )
  assert.ok(response.body.startsWith('\uFEFF'))
  assert.match(response.body, /# 结点位移\r\n/)
  assert.match(response.body, /# 支座反力\r\n/)
})

test('export/results.csv：没有文档 → 409；工况不存在 → 400 + 可用工况列表', () => {
  const noDocument = resultsCsvResponse({ document: null }, '恒载')
  assert.equal(noDocument.status, 409)
  assert.equal(errorOf(noDocument).code, 'no-document')

  const unknownCase = resultsCsvResponse(snapshotWithResult(), '恒载x')
  assert.equal(unknownCase.status, 400)
  assert.equal(errorOf(unknownCase).code, 'case-not-found')
  assert.equal(errorOf(unknownCase).message, '工况 "恒载x" 不存在；可用：恒载')
})

test('export/results.csv：无可导出结果 / 包络不完整分别映射 409 / 422', () => {
  const onlyModal = resultsCsvResponse(
    {
      document: portalFrame(),
      stale: false,
      run: {
        result: {
          cases: {
            模态: {
              kind: 'modal',
              modal: {
                frequencies: [1],
                eigenvalues: [1],
                modes: [[1]],
                converged: true,
              },
            },
          },
        },
      },
    },
    '模态',
  )
  assert.equal(onlyModal.status, 409)
  assert.equal(errorOf(onlyModal).code, 'no-exportable-case')

  const incompleteEnvelope = resultsCsvResponse(
    {
      document: portalFrame(),
      stale: false,
      run: {
        result: {
          cases: {},
          combinations: {
            包络: {
              kind: 'envelope',
              omissions: [],
              sources: [{ name: '恒载', factor: 1, kind: 'static' }],
            },
          } as never,
        },
      },
    },
    '包络',
  )
  assert.equal(incompleteEnvelope.status, 422)
  assert.equal(errorOf(incompleteEnvelope).code, 'envelope-incomplete')
})

test('export/model.csv：没有文档 → 409；有文档 → 200 + 三张表的 CSV', () => {
  const missing = modelCsvResponse(undefined)
  assert.equal(missing.status, 409)
  assert.equal(errorOf(missing).code, 'document-missing')

  const response = modelCsvResponse(portalFrame())
  assert.equal(response.status, 200)
  assert.equal(response.headers['content-type'], 'text/csv; charset=utf-8')
  assert.match(response.headers['content-disposition'] ?? '', /^attachment; filename=/)
  assert.ok(response.body.startsWith('\uFEFF'))
  assert.match(response.body, /# 节点\r\n/)
  assert.match(response.body, /# 构件\r\n/)
  assert.match(response.body, /# 荷载\r\n/)
})


/* ─────────────── M0：统一文件 IO 的 document/open 来源两态 ─────────────── */

test('document/open（M0）：path 读盘后与 {document} 同一 parse→validate→open', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-doc-source-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const document = portalFrame()
  const text = JSON.stringify(document)
  const file = join(dir, 'project.bio.json')
  writeFileSync(file, text)
  const capabilities = {
    upload: true as const,
    localFiles: true,
    serverFiles: false,
    maxUploadBytes: 200 * 1024 * 1024,
    roots: [dir],
  }

  const resolved = await resolveFileSourceRequest(
    { source: { kind: 'path', path: file } },
    { capabilities },
  )
  assert.equal(resolved.ok, true)
  if (resolved.ok !== true) return
  assert.equal(resolved.name, 'project.bio.json')
  const opened = documentOpenFromSourceResponse(
    createWorkbench(),
    Buffer.from(resolved.bytes).toString('utf8'),
  )
  assert.equal(opened.status, 200)
  assert.equal(bodyOf(opened)['ok'], true)

  // 上传两态：同一份文本经 base64 来源，结果一致。
  const uploaded = await resolveFileSourceRequest(
    {
      source: {
        kind: 'upload',
        name: 'project.bio.json',
        bytesBase64: Buffer.from(text).toString('base64'),
      },
    },
    { capabilities: { ...capabilities, localFiles: false, roots: [] } },
  )
  assert.equal(uploaded.ok, true)
  if (uploaded.ok === true) {
    const uploadOpened = documentOpenFromSourceResponse(
      createWorkbench(),
      Buffer.from(uploaded.bytes).toString('utf8'),
    )
    assert.equal(uploadOpened.status, 200)
    assert.equal(bodyOf(uploadOpened)['ok'], true)
  }

  // 越界 / 未开放：解析阶段就 403，不进入 open。
  const outside = await resolveFileSourceRequest(
    { source: { kind: 'path', path: '/etc/passwd' } },
    { capabilities },
  )
  assert.equal(outside.ok, false)
  if (outside.ok === false) {
    assert.equal(outside.error.code, 'file-path-outside-roots')
    assert.equal(outside.error.status, 403)
  }

  const unavailable = await resolveFileSourceRequest(
    { source: { kind: 'path', path: file } },
    { capabilities: { ...capabilities, localFiles: false, roots: [] } },
  )
  assert.equal(unavailable.ok, false)
  if (unavailable.ok === false) {
    assert.equal(unavailable.error.code, 'local-files-unavailable')
    assert.equal(unavailable.error.status, 403)
  }
})

test('document/open（M0）：文件内容不是 JSON → 与上传坏文件同一 invalid-json', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-doc-source-bad-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'broken.bio.json')
  writeFileSync(file, '{"formatVersion": 3, "members": [')
  const capabilities = {
    upload: true as const,
    localFiles: true,
    serverFiles: false,
    maxUploadBytes: 1024,
    roots: [dir],
  }
  const resolved = await resolveFileSourceRequest(
    { source: { kind: 'path', path: file } },
    { capabilities },
  )
  assert.equal(resolved.ok, true)
  if (resolved.ok !== true) return
  const response = documentOpenFromSourceResponse(
    createWorkbench(),
    Buffer.from(resolved.bytes).toString('utf8'),
  )
  assert.equal(response.status, 400)
  assert.equal(errorOf(response).code, 'invalid-json')
})

/* ─────────────────── M2：保存 / 另存为（身份 + 原子写） ─────────────────── */

function fileCapabilities(roots: readonly string[]): FileCapabilities {
  return {
    upload: true,
    localFiles: roots.length > 0,
    serverFiles: false,
    maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
    roots,
  }
}

function tempRoot(t: { after: (fn: () => void) => void }, prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('document/save：file 身份无 sink → 写回 sourcePath，字节 = document.json 序列化', async (t) => {
  const root = tempRoot(t, 'bio-doc-save-file-')
  const document = portalFrame()
  const originalPath = join(root, 'project.bio.json')
  writeFileSync(originalPath, '{"old":true}', 'utf8')
  const session = new DocumentSession()
  session.recordOpen(undefined, document, 'portal-frame', {
    clear: true,
    sourcePath: originalPath,
    sourceName: 'project.bio.json',
  })

  const response = await documentSaveResponse({
    document,
    session,
    sink: undefined,
    capabilities: fileCapabilities([root]),
  })
  assert.equal(response.status, 200)
  const payload = bodyOf(response)
  assert.equal(payload['savedPath'], originalPath)
  assert.equal(payload['bytes'], Buffer.byteLength(serializeDocumentText(document)))
  assert.equal(readFileSync(originalPath, 'utf8'), serializeDocumentText(document))
  const identity = payload['identity'] as { kind: string; path: string }
  assert.equal(identity.kind, 'file')
  assert.equal(identity.path, originalPath)
  assert.equal(session.documentIdentity()?.path, originalPath)
})

test('document/save：sink.path 直接写目标并切换身份；overwrite:false 400 且原文不动', async (t) => {
  const root = tempRoot(t, 'bio-doc-save-sink-')
  const document = portalFrame()
  const originalPath = join(root, 'original.bio.json')
  const originalText = serializeDocumentText(document)
  writeFileSync(originalPath, originalText, 'utf8')
  const session = new DocumentSession()
  session.recordOpen(undefined, document, 'portal-frame', {
    clear: true,
    sourcePath: originalPath,
  })

  const target = join(root, 'explicit.bio.json')
  const response = await documentSaveResponse({
    document,
    session,
    sink: { kind: 'path', path: target },
    capabilities: fileCapabilities([root]),
  })
  assert.equal(response.status, 200)
  assert.equal(bodyOf(response)['savedPath'], target)
  assert.equal(readFileSync(target, 'utf8'), serializeDocumentText(document))
  assert.equal(session.documentIdentity()?.kind, 'file')
  assert.equal(session.documentIdentity()?.path, target)
  assert.equal(readFileSync(originalPath, 'utf8'), originalText, '原文件不该被动')

  const before = readFileSync(target, 'utf8')
  const rejected = await documentSaveResponse({
    document,
    session,
    sink: { kind: 'path', path: target, overwrite: false },
    capabilities: fileCapabilities([root]),
  })
  assert.equal(rejected.status, 400)
  assert.equal(errorOf(rejected).code, 'file-sink-invalid')
  assert.equal(readFileSync(target, 'utf8'), before, '拒绝覆盖时目标文件一个字节都不变')
})

test('document/save：workspace 身份 → 走 saveWorkspaceDocument（写 project.json）', async (t) => {
  const root = tempRoot(t, 'bio-doc-save-workspace-')
  const created = createProjectWorkspace(root, { parent: '', name: '保存分支' })
  const loaded = readProjectWorkspace(root, created.id)
  const edited = { ...(loaded.raw as Record<string, unknown>), name: '工作台版本' }
  const document = edited as unknown as ProjectDocumentV8
  const session = new DocumentSession()
  session.recordOpen(undefined, document, created.id)

  const response = await documentSaveResponse({
    document,
    session,
    sink: undefined,
    capabilities: fileCapabilities([root]),
    saveWorkspace: () =>
      saveWorkspaceDocument({
        root,
        session,
        workbench: { structAnalysis: { document: () => document } },
      }),
  })
  assert.equal(response.status, 200)
  const payload = bodyOf(response)
  assert.ok(
    typeof payload['savedPath'] === 'string' &&
      (payload['savedPath'] as string).endsWith('保存分支/project.json'),
    'saveWorkspaceDocument 的 path 是项目相对路径（既有行为）',
  )
  assert.equal(payload['saved'], true)
  const saved = JSON.parse(readFileSync(join(root, '保存分支', 'project.json'), 'utf8')) as {
    readonly name: string
  }
  assert.equal(saved.name, '工作台版本')
  const identity = payload['identity'] as { kind: string; workspaceId: string }
  assert.equal(identity.kind, 'workspace')
  assert.equal(identity.workspaceId, created.id)
})

test('document/save：没有文件身份 / 不是磁盘项目 → 400 save-target-unknown；没有文档 → 409', async (t) => {
  const root = tempRoot(t, 'bio-doc-save-none-')
  const noTarget = await documentSaveResponse({
    document: portalFrame(),
    session: new DocumentSession(),
    sink: undefined,
    capabilities: fileCapabilities([root]),
  })
  assert.equal(noTarget.status, 400)
  assert.equal(errorOf(noTarget).code, 'save-target-unknown')

  const missing = await documentSaveResponse({
    document: undefined,
    session: new DocumentSession(),
    sink: undefined,
    capabilities: fileCapabilities([root]),
  })
  assert.equal(missing.status, 409)
  assert.equal(errorOf(missing).code, 'document-missing')
})

test('document/save：写盘失败 → 500 file-write-failed，不留半文件也不覆盖原文件', async (t) => {
  if (process.platform === 'win32') {
    t.skip('Windows 的目录只读位不阻止写入，无法用 chmod 造失败')
    return
  }
  const root = mkdtempSync(join(tmpdir(), 'bio-doc-save-readonly-'))
  const out = join(root, 'out')
  mkdirSync(out)
  const target = join(out, 'project.bio.json')
  writeFileSync(target, 'old', 'utf8')
  t.after(() => {
    try {
      chmodSync(out, 0o755)
    } catch {
      // 目录可能已被删除。
    }
    rmSync(root, { recursive: true, force: true })
  })
  const session = new DocumentSession()
  session.recordOpen(undefined, portalFrame(), 'portal-frame', { clear: true, sourcePath: target })
  chmodSync(out, 0o555)

  const response = await documentSaveResponse({
    document: portalFrame(),
    session,
    sink: undefined,
    capabilities: fileCapabilities([root]),
  })
  assert.equal(response.status, 500)
  assert.equal(errorOf(response).code, 'file-write-failed')
  assert.equal(readFileSync(target, 'utf8'), 'old', '失败不覆盖原文件')
  assert.deepEqual(readdirSync(out), ['project.bio.json'], '失败后不留临时文件 / 半文件')
})

test('document/save-as（path）：新 guid 写入新文件；原文件完全不变；身份切到新路径', async (t) => {
  const root = tempRoot(t, 'bio-doc-saveas-path-')
  const document = portalFrame()
  const originalPath = join(root, 'original.bio.json')
  const originalText = serializeDocumentText(document)
  writeFileSync(originalPath, originalText, 'utf8')
  const session = new DocumentSession()
  session.recordOpen(undefined, document, 'portal-frame', {
    clear: true,
    sourcePath: originalPath,
  })

  const target = join(root, 'copy.bio.json')
  const response = await documentSaveAsResponse({
    document,
    session,
    sink: { kind: 'path', path: target },
    capabilities: fileCapabilities([root]),
  })
  assert.equal(response.status, 200)
  const payload = bodyOf(response)
  const newGuidValue = payload['newGuid']
  assert.equal(typeof newGuidValue, 'string')
  assert.notEqual(newGuidValue, document.guid, '另存为必须是新文档')
  assert.equal(payload['savedPath'], target)
  assert.equal(payload['filename'], '门式刚架.bio.json')

  const copy = JSON.parse(readFileSync(target, 'utf8')) as { readonly guid: string }
  assert.equal(copy.guid, newGuidValue)
  assert.equal(readFileSync(originalPath, 'utf8'), originalText, '原文件不该被另存为改写')
  const identity = payload['identity'] as { kind: string; path: string }
  assert.equal(identity.kind, 'file')
  assert.equal(identity.path, target)
  assert.equal(session.documentIdentity()?.path, target)
})

test('document/save-as（download）：回 bytesBase64 + 新 guid，不写盘、身份不变', async (t) => {
  const root = tempRoot(t, 'bio-doc-saveas-download-')
  const document = portalFrame()
  const originalPath = join(root, 'original.bio.json')
  writeFileSync(originalPath, serializeDocumentText(document), 'utf8')
  const session = new DocumentSession()
  session.recordOpen(undefined, document, 'portal-frame', {
    clear: true,
    sourcePath: originalPath,
  })
  const before = readdirSync(root).sort()

  const response = await documentSaveAsResponse({
    document,
    session,
    sink: { kind: 'download' },
    capabilities: fileCapabilities([root]),
  })
  assert.equal(response.status, 200)
  const payload = bodyOf(response)
  assert.equal(typeof payload['bytesBase64'], 'string')
  assert.equal(payload['newGuid'] === document.guid, false)
  const downloaded = Buffer.from(payload['bytesBase64'] as string, 'base64').toString('utf8')
  const parsed = JSON.parse(downloaded) as { readonly guid: string }
  assert.equal(parsed.guid, payload['newGuid'])
  assert.equal(serializeDocumentText(document) === downloaded, false, '下载的是换了 guid 的副本')
  assert.deepEqual(readdirSync(root).sort(), before, '下载态不写盘')
  assert.equal(session.documentIdentity()?.path, originalPath, '下载态身份不变（拿不到本机路径）')
})

test('document/save-as：校验失败 → 400 document-invalid 且不写盘；allowIssues 才落盘；越界 403', async (t) => {
  const root = tempRoot(t, 'bio-doc-saveas-invalid-')
  const invalid = documentWithInvalidMaterial()
  const target = join(root, 'invalid.bio.json')
  const session = new DocumentSession()
  session.recordOpen(undefined, invalid, 'portal-frame', { clear: true })

  const rejected = await documentSaveAsResponse({
    document: invalid,
    session,
    sink: { kind: 'path', path: target },
    capabilities: fileCapabilities([root]),
  })
  assert.equal(rejected.status, 400)
  assert.equal(errorOf(rejected).code, 'document-invalid')
  assert.equal(readdirSync(root).length, 0, '校验失败不写盘')

  const allowed = await documentSaveAsResponse({
    document: invalid,
    session,
    sink: { kind: 'path', path: target },
    capabilities: fileCapabilities([root]),
    allowIssues: true,
  })
  assert.equal(allowed.status, 200)
  assert.ok(readFileSync(target, 'utf8').length > 0)
  assert.ok(Array.isArray(bodyOf(allowed)['issues']))

  const outside = await documentSaveAsResponse({
    document: portalFrame(),
    session,
    sink: { kind: 'path', path: '/etc/passwd' },
    capabilities: fileCapabilities([root]),
  })
  assert.equal(outside.status, 403)
  assert.equal(errorOf(outside).code, 'file-path-outside-roots')

  const noSink = await documentSaveAsResponse({
    document: portalFrame(),
    session,
    sink: undefined,
    capabilities: fileCapabilities([root]),
  })
  assert.equal(noSink.status, 400)
  assert.equal(errorOf(noSink).code, 'file-sink-invalid')
})
