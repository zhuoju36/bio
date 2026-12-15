/**
 * 结构参照服务端（workspace 作用域）：sidecar 持久化 / API 请求函数契约测试。
 *
 * 用临时目录 + 假 `WorkspaceProjectResolver` + 内存图纸解析器，不依赖
 * ifcopenshell / draft-rs 构建产物。钉住：
 *  - 绑定模式：复制文件到 `references-files/`、sidecar 保存相对路径、不写
 *    `project.json`；
 *  - 链接模式：只接受允许根内的本机路径、保存真实绝对路径、缺文件显式报
 *    错/告警；
 *  - 显隐 / 名称 / 颜色更新与删除（绑定副本一并删）；
 *  - 解析失败 / 解析器不可用 / 空几何 / 坏 sidecar 都明确失败；
 *  - 内存工作台明确 `persistent:false`，只做会话级；
 *  - 缺文件、DWG sidecar 不可用等不静默空白成功。
 */
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { createDraftService, createMemoryBackend } from '@building-in-one/bio-draft'
import type { DraftDocument, DraftEntity } from '@building-in-one/bio-draft'

import type { FileCapabilities } from './file-source.ts'
import type { AxesDrawingParser } from './struct-axes-import.ts'
import {
  MAX_REFERENCE_BYTES,
  REFERENCES_FILES_DIR,
  REFERENCES_SIDECAR_FILE_NAME,
  createReferenceSessionStore,
  referenceDeleteRequest,
  referenceGeometryRequest,
  referenceImportRequest,
  referenceListRequest,
  referenceUpdateRequest,
} from './struct-reference-store.ts'
import type { ReferenceRequestContext } from './struct-reference-store.ts'
import type { WorkspaceProjectResolver } from './workspace-roots.ts'

/* ─────────────────────────── 夹具 ─────────────────────────── */

const PROJECT_JSON = `${JSON.stringify({ formatVersion: 8, name: '参照测试项目' }, null, 2)}\n`

interface ProjectFixture {
  readonly base: string
  readonly root: string
  readonly projectDir: string
  readonly access: WorkspaceProjectResolver
  readonly capabilities: FileCapabilities
}

function setupProject(): ProjectFixture {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'bio-struct-ref-')))
  const root = join(base, 'root')
  const projectDir = join(root, 'proj')
  mkdirSync(projectDir, { recursive: true })
  writeFileSync(join(projectDir, 'project.json'), PROJECT_JSON, 'utf8')
  const access = {
    isProjectId: (id: unknown) => typeof id === 'string' && id.startsWith('test:'),
    locate: (id: string) => {
      if (!id.startsWith('test:')) {
        throw new Error(`意外的工作区 id：${id}`)
      }
      return { rootId: 'test', rootPath: root, relPath: id.slice('test:'.length) }
    },
    read: () => {
      throw new Error('测试不读项目文档')
    },
    save: () => {
      throw new Error('测试不写项目文档')
    },
  } as unknown as WorkspaceProjectResolver
  const capabilities: FileCapabilities = {
    upload: true,
    localFiles: true,
    serverFiles: false,
    roots: [root],
    maxUploadBytes: MAX_REFERENCE_BYTES,
  }
  return { base, root, projectDir, access, capabilities }
}

function uploadSource(name: string, content = 'fake drawing bytes') {
  return {
    kind: 'upload',
    name,
    bytesBase64: Buffer.from(content, 'utf8').toString('base64'),
  }
}

function linkSource(path: string) {
  return { kind: 'path', path }
}

function fixtureParser(
  document: DraftDocument,
  options: { readonly throws?: Error; readonly counter?: { opens: number } } = {},
): AxesDrawingParser {
  return {
    format: 'dxf',
    description: '内存夹具',
    open: async () => {
      if (options.counter !== undefined) options.counter.opens += 1
      if (options.throws !== undefined) throw options.throws
      return document
    },
  }
}

async function makeDocument(
  entities: readonly DraftEntity[],
  options: { readonly insunits?: number } = {},
): Promise<DraftDocument> {
  return createDraftService(
    createMemoryBackend({
      layers: ['0', 'REF'],
      entities,
      ...(options.insunits === undefined ? {} : { insunits: options.insunits }),
    }),
  ).open(new Uint8Array([1]))
}

const LINE_AND_TEXT: readonly DraftEntity[] = [
  { kind: 'line', rawType: 'LINE', layer: 'REF', points: [0, 0, 1000, 0] },
  { kind: 'text', rawType: 'TEXT', layer: 'REF', points: [0, 0], text: 'NOTE' },
]

function createContext(
  fixture: ProjectFixture,
  options: {
    readonly parser?: AxesDrawingParser
    readonly env?: Readonly<Record<string, string | undefined>>
    readonly session?: ReturnType<typeof createReferenceSessionStore>
    readonly idPrefix?: string
  } = {},
): {
  readonly ctx: ReferenceRequestContext
  readonly session: ReturnType<typeof createReferenceSessionStore>
  readonly ids: { next: () => string }
} {
  const session = options.session ?? createReferenceSessionStore()
  let counter = 0
  const idPrefix = options.idPrefix ?? 'ref-test'
  const ids = {
    next: () => `${idPrefix}-${(counter += 1)}`,
  }
  const ctx: ReferenceRequestContext = {
    access: fixture.access,
    capabilities: fixture.capabilities,
    session,
    ...(options.parser === undefined ? {} : { parser: options.parser }),
    env: options.env ?? {},
    now: () => '2026-01-01T00:00:00.000Z',
    idFactory: () => ids.next(),
  }
  return { ctx, session, ids }
}

function sidecarOf(projectDir: string): { version: number; references: Record<string, unknown>[] } {
  return JSON.parse(
    readFileSync(join(projectDir, REFERENCES_SIDECAR_FILE_NAME), 'utf8'),
  ) as { version: number; references: Record<string, unknown>[] }
}

/* ─────────────────────────── 绑定模式 ─────────────────────────── */

test('绑定导入：复制到 references-files、保存相对路径、自动按 $INSUNITS 换算；不写 project.json', async () => {
  const fixture = setupProject()
  try {
    const document = await makeDocument(LINE_AND_TEXT, { insunits: 4 })
    const { ctx } = createContext(fixture, { parser: fixtureParser(document) })
    const result = await referenceImportRequest(ctx, {
      workspace: 'test:proj',
      payload: {
        mode: 'bind',
        source: uploadSource('plan.dxf'),
        options: { name: '平面参照', origin: [1, 2, 0], rotation: 0 },
      },
    })
    assert.equal(result.status, 200)
    const body = result.body as unknown as {
      ok: true
      persistent: boolean
      sidecar: string
      segmentCount: number
      warnings: string[]
      reference: {
        id: string
        name: string
        format: string
        source: { mode: string; path: string }
        transform: { unitScale: number; origin: number[]; rotation: number }
        persisted: boolean
        exists: boolean
      }
    }
    assert.equal(body.ok, true)
    assert.equal(body.persistent, true)
    assert.equal(body.sidecar, REFERENCES_SIDECAR_FILE_NAME)
    assert.equal(body.segmentCount, 1)
    assert.equal(body.reference.name, '平面参照')
    assert.equal(body.reference.format, 'dxf')
    assert.equal(body.reference.source.mode, 'bind')
    assert.ok(body.reference.source.path.startsWith(`${REFERENCES_FILES_DIR}/`))
    assert.equal(body.reference.transform.unitScale, 0.001, '$INSUNITS=4 → 米')
    assert.deepEqual(body.reference.transform.origin, [1, 2, 0])
    assert.equal(body.reference.persisted, true)
    assert.equal(body.reference.exists, true)
    assert.ok(body.warnings.some((warning) => /文字/u.test(warning)))

    // 绑定副本在项目目录内，project.json 原样未动。
    assert.equal(
      existsSync(join(fixture.projectDir, body.reference.source.path)),
      true,
      '绑定文件应复制进项目',
    )
    assert.equal(readFileSync(join(fixture.projectDir, 'project.json'), 'utf8'), PROJECT_JSON)
    const sidecar = sidecarOf(fixture.projectDir)
    assert.equal(sidecar.version, 1)
    assert.equal(sidecar.references.length, 1)
    assert.equal(sidecar.references[0]?.['id'], body.reference.id)
    // 相对路径存的是 references-files/...，不是绝对路径。
    assert.equal(
      (sidecar.references[0]?.['source'] as { path: string }).path,
      body.reference.source.path,
    )
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

test('列表 / 几何：参照按图层给出线段；隐藏的参照不解析，显隐 / 颜色 / 名称可更新', async () => {
  const fixture = setupProject()
  try {
    const document = await makeDocument(LINE_AND_TEXT, { insunits: 4 })
    const counter = { opens: 0 }
    const { ctx } = createContext(fixture, {
      parser: fixtureParser(document, { counter }),
    })
    const imported = await referenceImportRequest(ctx, {
      workspace: 'test:proj',
      payload: { mode: 'bind', source: uploadSource('plan.dxf') },
    })
    assert.equal(imported.status, 200)
    const id = (imported.body as unknown as { reference: { id: string } }).reference.id
    const opensAfterImport = counter.opens

    const list = await referenceListRequest(ctx, { workspace: 'test:proj' })
    assert.equal(list.status, 200)
    const listBody = list.body as unknown as {
      ok: true
      persistent: boolean
      references: { id: string; exists: boolean; persisted: boolean; visible: boolean }[]
    }
    assert.equal(listBody.references.length, 1)
    assert.equal(listBody.references[0]?.id, id)
    assert.equal(listBody.references[0]?.exists, true)
    assert.equal(listBody.references[0]?.persisted, true)

    const geometry = await referenceGeometryRequest(ctx, { workspace: 'test:proj' })
    assert.equal(geometry.status, 200)
    const geoBody = geometry.body as unknown as {
      ok: true
      references: {
        id: string
        status: string
        layers: { name: string; positions: number[] }[]
        segmentCount: number
        warnings: string[]
      }[]
    }
    assert.equal(geoBody.references[0]?.status, 'ok')
    assert.equal(geoBody.references[0]?.segmentCount, 1)
    assert.equal(geoBody.references[0]?.layers[0]?.name, 'REF')
    assert.deepEqual(geoBody.references[0]?.layers[0]?.positions, [0, 0, 0, 1, 0, 0])
    assert.ok(counter.opens > opensAfterImport, '几何请求重新解析可见参照')

    // 隐藏：几何返回 hidden 且不再解析；清单仍给出记录。
    const hidden = await referenceUpdateRequest(ctx, {
      workspace: 'test:proj',
      id,
      patch: { visible: false },
    })
    assert.equal(hidden.status, 200)
    assert.equal((hidden.body as unknown as { reference: { visible: boolean } }).reference.visible, false)
    const opensBeforeHiddenGeometry = counter.opens
    const hiddenGeometry = await referenceGeometryRequest(ctx, { workspace: 'test:proj' })
    const hiddenBody = hiddenGeometry.body as unknown as { references: { status: string }[] }
    assert.equal(hiddenBody.references[0]?.status, 'hidden')
    assert.equal(counter.opens, opensBeforeHiddenGeometry, '隐藏参照不读文件 / 不解析')

    // 显示 + 改名 + 改颜色。
    const updated = await referenceUpdateRequest(ctx, {
      workspace: 'test:proj',
      id,
      patch: { visible: true, name: '新名字', color: '#ff8800' },
    })
    assert.equal(updated.status, 200)
    const updatedRef = (updated.body as unknown as {
      reference: { visible: boolean; name: string; color: string }
    }).reference
    assert.equal(updatedRef.visible, true)
    assert.equal(updatedRef.name, '新名字')
    assert.equal(updatedRef.color, '#ff8800')

    assert.equal(
      (await referenceUpdateRequest(ctx, {
        workspace: 'test:proj',
        id,
        patch: { bogus: true },
      })).status,
      400,
    )
    assert.equal(
      (await referenceUpdateRequest(ctx, {
        workspace: 'test:proj',
        id: 'missing-id',
        patch: { visible: false },
      })).status,
      404,
    )
    // project.json 始终没动。
    assert.equal(readFileSync(join(fixture.projectDir, 'project.json'), 'utf8'), PROJECT_JSON)
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

test('删除：sidecar 移除记录并删绑定副本；重复删除 404；project.json 不变', async () => {
  const fixture = setupProject()
  try {
    const document = await makeDocument(LINE_AND_TEXT, { insunits: 4 })
    const { ctx } = createContext(fixture, { parser: fixtureParser(document) })
    const imported = await referenceImportRequest(ctx, {
      workspace: 'test:proj',
      payload: { mode: 'bind', source: uploadSource('plan.dxf') },
    })
    const body = imported.body as unknown as {
      reference: { id: string; source: { path: string } }
    }
    const boundFile = join(fixture.projectDir, body.reference.source.path)
    assert.equal(existsSync(boundFile), true)

    const removed = await referenceDeleteRequest(ctx, {
      workspace: 'test:proj',
      id: body.reference.id,
    })
    assert.equal(removed.status, 200)
    assert.equal((removed.body as unknown as { removed: boolean }).removed, true)
    assert.equal(existsSync(boundFile), false, '绑定副本应一并删除')
    assert.deepEqual(sidecarOf(fixture.projectDir).references, [])
    assert.equal(readFileSync(join(fixture.projectDir, 'project.json'), 'utf8'), PROJECT_JSON)
    assert.equal(
      (await referenceDeleteRequest(ctx, {
        workspace: 'test:proj',
        id: body.reference.id,
      })).status,
      404,
    )
    const list = await referenceListRequest(ctx, { workspace: 'test:proj' })
    assert.equal((list.body as unknown as { references: unknown[] }).references.length, 0)
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

/* ─────────────────────────── 链接模式 / 安全边界 ─────────────────────────── */

test('链接导入：保存允许根内文件的真实绝对路径；文件删除后列表 / 几何明确报缺失', async () => {
  const fixture = setupProject()
  try {
    const sourceDir = join(fixture.root, 'linked')
    mkdirSync(sourceDir, { recursive: true })
    const sourceFile = join(sourceDir, 'external.dxf')
    writeFileSync(sourceFile, 'fake external drawing', 'utf8')
    const realSource = realpathSync(sourceFile)
    const document = await makeDocument(LINE_AND_TEXT, { insunits: 4 })
    const { ctx } = createContext(fixture, { parser: fixtureParser(document) })
    const imported = await referenceImportRequest(ctx, {
      workspace: 'test:proj',
      payload: { mode: 'link', source: linkSource(sourceFile) },
    })
    assert.equal(imported.status, 200)
    const body = imported.body as unknown as {
      reference: {
        id: string
        source: { mode: string; path: string }
        persisted: boolean
      }
    }
    assert.equal(body.reference.source.mode, 'link')
    assert.equal(body.reference.source.path, realSource, '保存 realpath 后的绝对路径')
    assert.equal(existsSync(join(fixture.projectDir, REFERENCES_FILES_DIR)), false)
    assert.equal(readFileSync(join(fixture.projectDir, 'project.json'), 'utf8'), PROJECT_JSON)

    // 外部文件被删：清单 exists=false 且给出原因；几何 status=error，不静默空白。
    rmSync(sourceFile)
    const list = await referenceListRequest(ctx, { workspace: 'test:proj' })
    const listRef = (list.body as unknown as {
      references: { exists: boolean; missingReason?: string }[]
    }).references[0]
    assert.equal(listRef?.exists, false)
    assert.match(String(listRef?.missingReason), /file-not-found|不存在/u)

    const geometry = await referenceGeometryRequest(ctx, { workspace: 'test:proj' })
    const geometryRef = (geometry.body as unknown as {
      references: { status: string; code?: string; message?: string; layers: unknown[] }[]
    }).references[0]
    assert.equal(geometryRef?.status, 'error')
    assert.equal(geometryRef?.code, 'file-not-found')
    assert.match(String(geometryRef?.message), /不存在/u)
    assert.deepEqual(geometryRef?.layers, [])
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

test('链接 / 绑定都不得绕过允许根：根外本机路径明确 403', async () => {
  const fixture = setupProject()
  try {
    const outsideDir = join(fixture.base, 'outside')
    mkdirSync(outsideDir, { recursive: true })
    const outsideFile = join(outsideDir, 'outside.dxf')
    writeFileSync(outsideFile, 'outside bytes', 'utf8')
    const document = await makeDocument(LINE_AND_TEXT, { insunits: 4 })
    const { ctx } = createContext(fixture, { parser: fixtureParser(document) })
    for (const mode of ['link', 'bind'] as const) {
      const result = await referenceImportRequest(ctx, {
        workspace: 'test:proj',
        payload: { mode, source: linkSource(outsideFile) },
      })
      assert.equal(result.status, 403, mode)
      assert.equal(
        (result.body as unknown as { error: { code: string } }).error.code,
        'file-path-outside-roots',
      )
    }
    assert.equal(existsSync(join(fixture.projectDir, REFERENCES_SIDECAR_FILE_NAME)), false)
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

test('链接模式拒绝上传来源；上传路径必须带 .dxf/.dwg 扩展名', async () => {
  const fixture = setupProject()
  try {
    const document = await makeDocument(LINE_AND_TEXT, { insunits: 4 })
    const { ctx } = createContext(fixture, { parser: fixtureParser(document) })
    const linkUpload = await referenceImportRequest(ctx, {
      workspace: 'test:proj',
      payload: { mode: 'link', source: uploadSource('plan.dxf') },
    })
    assert.equal(linkUpload.status, 400)
    assert.equal(
      (linkUpload.body as unknown as { error: { code: string } }).error.code,
      'reference-link-requires-path',
    )
    const badName = await referenceImportRequest(ctx, {
      workspace: 'test:proj',
      payload: { mode: 'bind', source: uploadSource('plan.txt') },
    })
    assert.equal(badName.status, 400)
    assert.equal(
      (badName.body as unknown as { error: { code: string } }).error.code,
      'reference-format-unsupported',
    )
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

test('DWG 上传：按 .dwg 选解析器（注入的 sidecar 解析器）并保存 format=dwg', async () => {
  const fixture = setupProject()
  try {
    const document = await makeDocument(LINE_AND_TEXT, { insunits: 4 })
    const parser: AxesDrawingParser = {
      format: 'dwg',
      description: '假 draft-sidecar',
      open: async () => document,
    }
    const { ctx } = createContext(fixture, { parser })
    const result = await referenceImportRequest(ctx, {
      workspace: 'test:proj',
      payload: { mode: 'bind', source: uploadSource('plan.dwg') },
    })
    assert.equal(result.status, 200)
    const body = result.body as unknown as {
      reference: { format: string; source: { path: string } }
    }
    assert.equal(body.reference.format, 'dwg')
    assert.match(body.reference.source.path, /\.dwg$/u)
    assert.equal(
      existsSync(join(fixture.projectDir, body.reference.source.path)),
      true,
    )
    assert.equal(readFileSync(join(fixture.projectDir, 'project.json'), 'utf8'), PROJECT_JSON)
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

/* ─────────────────────────── 解析失败 / 解析器不可用 ─────────────────────────── */

test('解析失败 400、解析器不可用 503（含 hints）、DWG sidecar 缺失 503，都不写 sidecar', async () => {
  const fixture = setupProject()
  try {
    const document = await makeDocument(LINE_AND_TEXT, { insunits: 4 })
    const failing = createContext(fixture, {
      parser: fixtureParser(document, { throws: new Error('Unexpected EOF after code 0') }),
    })
    const parseFailed = await referenceImportRequest(failing.ctx, {
      workspace: 'test:proj',
      payload: { mode: 'bind', source: uploadSource('plan.dxf') },
    })
    assert.equal(parseFailed.status, 400)
    assert.equal(
      (parseFailed.body as unknown as { error: { code: string } }).error.code,
      'reference-parse-failed',
    )

    const noParser = createContext(fixture, {
      env: {
        DRAFT_MODULE: '/definitely/not/here/draft_io.js',
        BIO_DRAFT_MODULE: '/definitely/not/here/draft_io.js',
        BIO_DWG_SIDECAR: '/definitely/not/here/draft-sidecar',
        DRAFT_SIDECAR_BIN: '/definitely/not/here/draft-sidecar',
      },
    })
    const dxfUnavailable = await referenceImportRequest(noParser.ctx, {
      workspace: 'test:proj',
      payload: { mode: 'bind', source: uploadSource('plan.dxf') },
    })
    assert.equal(dxfUnavailable.status, 503)
    assert.equal(
      (dxfUnavailable.body as unknown as { error: { code: string } }).error.code,
      'import-parser-unavailable',
    )
    assert.ok(
      Array.isArray((dxfUnavailable.body as unknown as { hints?: string[] }).hints),
      '解析器不可用要给出可操作提示',
    )
    const dwgUnavailable = await referenceImportRequest(noParser.ctx, {
      workspace: 'test:proj',
      payload: { mode: 'bind', source: uploadSource('plan.dwg') },
    })
    assert.equal(dwgUnavailable.status, 503)
    assert.match(
      (dwgUnavailable.body as unknown as { error: { message: string } }).error.message,
      /draft-sidecar/u,
    )
    assert.equal(existsSync(join(fixture.projectDir, REFERENCES_SIDECAR_FILE_NAME)), false)
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

test('空几何 422：只有文字的图纸不静默导入；错误里带 warnings', async () => {
  const fixture = setupProject()
  try {
    const document = await makeDocument(
      [{ kind: 'text', rawType: 'TEXT', layer: 'REF', points: [0, 0], text: 'ONLY TEXT' }],
      { insunits: 4 },
    )
    const { ctx } = createContext(fixture, { parser: fixtureParser(document) })
    const result = await referenceImportRequest(ctx, {
      workspace: 'test:proj',
      payload: { mode: 'bind', source: uploadSource('only-text.dxf') },
    })
    assert.equal(result.status, 422)
    assert.equal(
      (result.body as unknown as { error: { code: string } }).error.code,
      'reference-empty-geometry',
    )
    const warnings = (result.body as unknown as { warnings?: string[] }).warnings ?? []
    assert.ok(warnings.some((warning) => /文字/u.test(warning)))
    assert.equal(existsSync(join(fixture.projectDir, REFERENCES_SIDECAR_FILE_NAME)), false)
    assert.equal(existsSync(join(fixture.projectDir, REFERENCES_FILES_DIR)), false)
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

test('几何阶段：导入后解析器不再可用时该参照 status=error，不静默空白', async () => {
  const fixture = setupProject()
  try {
    const document = await makeDocument(LINE_AND_TEXT, { insunits: 4 })
    const { ctx, session } = createContext(fixture, { parser: fixtureParser(document) })
    const imported = await referenceImportRequest(ctx, {
      workspace: 'test:proj',
      payload: { mode: 'bind', source: uploadSource('plan.dxf') },
    })
    assert.equal(imported.status, 200)
    const noParserCtx: ReferenceRequestContext = {
      access: fixture.access,
      capabilities: fixture.capabilities,
      session,
      env: {
        DRAFT_MODULE: '/definitely/not/here/draft_io.js',
        BIO_DRAFT_MODULE: '/definitely/not/here/draft_io.js',
      },
    }
    const geometry = await referenceGeometryRequest(noParserCtx, { workspace: 'test:proj' })
    assert.equal(geometry.status, 200)
    const ref = (geometry.body as unknown as {
      references: { status: string; code?: string; message?: string; hints?: string[] }[]
    }).references[0]
    assert.equal(ref?.status, 'error')
    assert.equal(ref?.code, 'import-parser-unavailable')
    assert.match(String(ref?.message), /DXF 解析器|draft_io/u)
    assert.ok(Array.isArray(ref?.hints))
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

/* ─────────────────────────── sidecar 损坏 ─────────────────────────── */

test('坏 sidecar / 非法路径明确 422，不假装空清单；project.json 不受影响', async () => {
  const fixture = setupProject()
  try {
    const document = await makeDocument(LINE_AND_TEXT, { insunits: 4 })
    const { ctx } = createContext(fixture, { parser: fixtureParser(document) })
    const sidecarFile = join(fixture.projectDir, REFERENCES_SIDECAR_FILE_NAME)
    writeFileSync(sidecarFile, '{ not json', 'utf8')
    const malformed = await referenceListRequest(ctx, { workspace: 'test:proj' })
    assert.equal(malformed.status, 422)
    assert.equal(
      (malformed.body as unknown as { error: { code: string } }).error.code,
      'references-sidecar-invalid',
    )

    writeFileSync(
      sidecarFile,
      JSON.stringify({
        version: 1,
        references: [
          {
            id: 'ref-1',
            name: 'x',
            format: 'dxf',
            source: { mode: 'bind', path: '../escape.dxf' },
            visible: true,
            color: '#8fb8d8',
            transform: { unitScale: 1, origin: [0, 0, 0], rotation: 0 },
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      }),
      'utf8',
    )
    const escaped = await referenceListRequest(ctx, { workspace: 'test:proj' })
    assert.equal(escaped.status, 422)
    assert.match(
      (escaped.body as unknown as { error: { message: string } }).error.message,
      /references-files/u,
    )
    const geometry = await referenceGeometryRequest(ctx, { workspace: 'test:proj' })
    assert.equal(geometry.status, 422)
    assert.equal(readFileSync(join(fixture.projectDir, 'project.json'), 'utf8'), PROJECT_JSON)
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

/* ─────────────────────────── 内存工作台 ─────────────────────────── */

test('内存工作台：明确 persistent:false，会话级绑定导入 / 几何 / 删除可用，不写任务目录', async () => {
  const fixture = setupProject()
  try {
    const document = await makeDocument(LINE_AND_TEXT, { insunits: 4 })
    const session = createReferenceSessionStore()
    const ctx: ReferenceRequestContext = {
      access: fixture.access,
      capabilities: fixture.capabilities,
      session,
      parser: fixtureParser(document),
      env: {},
      idFactory: () => 'ref-memory',
    }
    const workspace = 'portal-frame'
    const imported = await referenceImportRequest(ctx, {
      workspace,
      payload: { mode: 'bind', source: uploadSource('memory.dxf') },
    })
    assert.equal(imported.status, 200)
    const body = imported.body as unknown as {
      persistent: boolean
      sidecar?: string
      reference: { id: string; persisted: boolean; exists: boolean; source: { path: string } }
    }
    assert.equal(body.persistent, false)
    assert.equal(body.sidecar, undefined)
    assert.equal(body.reference.persisted, false)
    assert.equal(body.reference.exists, true)
    assert.equal(existsSync(join(fixture.projectDir, REFERENCES_SIDECAR_FILE_NAME)), false)

    const list = await referenceListRequest(ctx, { workspace })
    assert.equal((list.body as unknown as { persistent: boolean }).persistent, false)
    assert.equal((list.body as unknown as { references: { persisted: boolean }[] }).references[0]?.persisted, false)

    const geometry = await referenceGeometryRequest(ctx, { workspace })
    const geo = (geometry.body as unknown as { references: { status: string; segmentCount: number }[] })
      .references[0]
    assert.equal(geo?.status, 'ok')
    assert.equal(geo?.segmentCount, 1)

    const removed = await referenceDeleteRequest(ctx, {
      workspace,
      id: body.reference.id,
    })
    assert.equal(removed.status, 200)
    const after = await referenceGeometryRequest(ctx, { workspace })
    assert.equal((after.body as unknown as { references: unknown[] }).references.length, 0)
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})
