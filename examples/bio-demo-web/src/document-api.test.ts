/**
 * 文件页四个服务端端点的**响应契约**测试。
 *
 * `server.ts` 不能 import（顶层副作用：装配插件、探测 wasm、监听端口）。所以端点
 * 的判定/序列化都放在 `src/document-api.ts`，这里用真实 `StructWorkbench`（不带
 * 求解器，打开/校验都不需要 femrs）验状态码、响应头与错误体；HTTP 帧本身由
 * `curl` 冒烟（报告里贴真实响应头）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CheckRegistry,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
} from '@zhuoju36/bio-struct-analysis'
import type { ProjectDocument } from '@zhuoju36/bio-struct-analysis'
import { StructWorkbench } from '@zhuoju36/bio-plugin-struct-workbench'

import { LEGACY_CANTILEVER_V1 } from './document.ts'
import {
  documentJsonResponse,
  documentOpenResponse,
  documentValidateResponse,
  modelCsvResponse,
  resultsCsvResponse,
  validateDocumentRequest,
} from './document-api.ts'
import type { StructSnapshotLike } from './export-csv.ts'
import { buildWorkspace } from './model.ts'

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

function portalFrame(): ProjectDocument {
  return buildWorkspace('portal-frame').document
}

/** 内容层坏文档：第一个材料的 E 为负（editable 应允许打开、禁止分析）。 */
function documentWithInvalidMaterial(): ProjectDocument {
  const base = portalFrame()
  return {
    ...base,
    materials: base.materials.map((material, index) =>
      index === 0 ? { ...material, E: -1 } : material,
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
  assert.equal(payload['formatVersion'], 3)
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
  const unsupported = { ...portalFrame(), formatVersion: 4 } as unknown as ProjectDocument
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

test('document/open：v1 旧文档 → 200 + migratedFrom=1（不静默升级）', () => {
  const response = documentOpenResponse(
    createWorkbench(),
    JSON.stringify({ document: LEGACY_CANTILEVER_V1 }),
  )
  assert.equal(response.status, 200)
  const payload = bodyOf(response)
  assert.equal(payload['ok'], true)
  assert.equal(payload['migratedFrom'], 1)
  assert.equal(payload['analysisBlocked'], false)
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

test('document/validate：坏文档 → 200 + ok:false + issues（不是 400）', () => {
  const response = documentValidateResponse(
    JSON.stringify({ document: documentWithInvalidMaterial() }),
  )
  assert.equal(response.status, 200, '校验结果本身就是成功回答')
  const payload = bodyOf(response)
  assert.equal(payload['ok'], false)
  assert.ok((payload['issues'] as unknown[]).length > 0)
})

test('document/validate：v1 自动升级后校验，并带 migratedFrom', () => {
  const result = validateDocumentRequest(LEGACY_CANTILEVER_V1)
  assert.equal(result.ok, true)
  assert.equal(result.migratedFrom, 1)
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

test('export/model.csv：没有文档 → 409；有文档 → 200 + 三张表的 CSV', () => {
  const missing = modelCsvResponse(undefined)
  assert.equal(missing.status, 409)
  assert.equal(errorOf(missing).code, 'document-missing')

  const response = modelCsvResponse(portalFrame())
  assert.equal(response.status, 200)
  assert.equal(response.headers['content-type'], 'text/csv; charset=utf-8')
  assert.match(response.headers['content-disposition'] ?? '', /^attachment; filename=/)
  assert.ok(response.body.startsWith('\uFEFF'))
  assert.match(response.body, /# 结点\r\n/)
  assert.match(response.body, /# 构件\r\n/)
  assert.match(response.body, /# 荷载\r\n/)
})
