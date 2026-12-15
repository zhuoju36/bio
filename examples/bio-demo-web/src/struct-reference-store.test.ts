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
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createDraftService, createMemoryBackend } from '@building-in-one/bio-draft'
import type { DraftDocument, DraftEntity, DraftLayerColor } from '@building-in-one/bio-draft'

import type { FileCapabilities } from './file-source.ts'
import { resolveAxesDrawingParser } from './struct-axes-import.ts'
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
  referenceReloadRequest,
  referenceScanRequest,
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
  options: {
    readonly insunits?: number
    readonly layers?: readonly string[]
    readonly layerColors?: readonly DraftLayerColor[]
  } = {},
): Promise<DraftDocument> {
  return createDraftService(
    createMemoryBackend({
      layers: options.layers ?? ['0', 'REF'],
      entities,
      ...(options.insunits === undefined ? {} : { insunits: options.insunits }),
      ...(options.layerColors === undefined ? {} : { layerColors: options.layerColors }),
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
    // M2：文字现在是显示图元（不再是跳过告警）；返回 textCount。
    assert.equal((body as unknown as { textCount?: number }).textCount, 1)
    assert.ok(!body.warnings.some((warning) => /文字/u.test(warning)))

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

test('空几何 422：只有不支持的图元不静默导入；错误里带 warnings', async () => {
  const fixture = setupProject()
  try {
    const document = await makeDocument(
      [{ kind: 'point', rawType: 'POINT', layer: 'REF', points: [0, 0] }],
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
    assert.ok(warnings.some((warning) => /没有可显示的线框几何/u.test(warning)))
    assert.equal(existsSync(join(fixture.projectDir, REFERENCES_SIDECAR_FILE_NAME)), false)
    assert.equal(existsSync(join(fixture.projectDir, REFERENCES_FILES_DIR)), false)
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

test('M2：只有文字的图纸也能导入（textCount>0，不再是空几何）', async () => {
  const fixture = setupProject()
  try {
    const document = await makeDocument(
      [{ kind: 'text', rawType: 'TEXT', layer: 'REF', points: [0, 0], text: 'ONLY TEXT', textHeight: 5 }],
      { insunits: 4 },
    )
    const { ctx } = createContext(fixture, { parser: fixtureParser(document) })
    const result = await referenceImportRequest(ctx, {
      workspace: 'test:proj',
      payload: { mode: 'bind', source: uploadSource('only-text.dxf') },
    })
    assert.equal(result.status, 200)
    const body = result.body as unknown as {
      segmentCount: number
      textCount?: number
      reference: { id: string }
    }
    assert.equal(body.segmentCount, 0)
    assert.equal(body.textCount, 1)
    const geometry = await referenceGeometryRequest(ctx, { workspace: 'test:proj' })
    const item = (geometry.body as unknown as {
      references: { status: string; texts: { text: string; source: string }[]; layers: unknown[] }[]
    }).references[0]
    assert.equal(item?.status, 'ok')
    assert.equal(item?.texts[0]?.text, 'ONLY TEXT')
    assert.equal(item?.texts[0]?.source, 'text')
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

/* ─────────────────────────── M1：扫描预览 ─────────────────────────── */

test('M1：scan 返回图层 / 图元 / 线段 / 文字 / 单位建议；不写 sidecar', async () => {
  const fixture = setupProject()
  try {
    const document = await makeDocument(LINE_AND_TEXT, { insunits: 4 })
    const { ctx } = createContext(fixture, { parser: fixtureParser(document) })
    const result = await referenceScanRequest(ctx, {
      payload: { source: uploadSource('plan.dxf') },
    })
    assert.equal(result.status, 200)
    const body = result.body as unknown as {
      ok: true
      file: {
        name: string
        format: string
        insunits: number | null
        unitScaleSuggestion: number | null
        entityCount: number
      }
      unitScaleUsed: number
      layers: { name: string; color: string; entityCount: number; segmentCount: number; textCount: number }[]
      kinds: Record<string, number>
      segmentCount: number
      textCount: number
      warnings: string[]
    }
    assert.equal(body.file.name, 'plan.dxf')
    assert.equal(body.file.format, 'dxf')
    assert.equal(body.file.insunits, 4)
    assert.equal(body.file.unitScaleSuggestion, 0.001)
    assert.equal(body.file.entityCount, 2)
    assert.equal(body.unitScaleUsed, 0.001)
    assert.equal(body.layers.length, 1)
    assert.equal(body.layers[0]?.name, 'REF')
    assert.equal(body.layers[0]?.entityCount, 2)
    assert.equal(body.layers[0]?.segmentCount, 1)
    assert.equal(body.layers[0]?.textCount, 1)
    assert.deepEqual(body.kinds, { line: 1, text: 1 })
    assert.equal(body.segmentCount, 1)
    assert.equal(body.textCount, 1)
    assert.deepEqual(body.warnings, [])
    assert.equal(existsSync(join(fixture.projectDir, REFERENCES_SIDECAR_FILE_NAME)), false)
    assert.equal(existsSync(join(fixture.projectDir, REFERENCES_FILES_DIR)), false)
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

test('M1：scan 的解析失败 / 空几何 / 解析器不可用都明确报错', async () => {
  const fixture = setupProject()
  try {
    const emptyDoc = await makeDocument(
      [{ kind: 'point', rawType: 'POINT', layer: 'REF', points: [0, 0] }],
      { insunits: 4 },
    )
    const { ctx } = createContext(fixture, {
      parser: fixtureParser(emptyDoc),
    })
    const empty = await referenceScanRequest(ctx, {
      payload: { source: uploadSource('only-point.dxf') },
    })
    assert.equal(empty.status, 422)
    assert.equal(
      (empty.body as unknown as { error: { code: string } }).error.code,
      'reference-empty-geometry',
    )
    assert.ok(
      Array.isArray((empty.body as unknown as { warnings?: string[] }).warnings),
      '空几何要带 warnings',
    )

    const failing = createContext(fixture, {
      parser: fixtureParser(emptyDoc, { throws: new Error('bad dxf') }),
    })
    const failed = await referenceScanRequest(failing.ctx, {
      payload: { source: uploadSource('broken.dxf') },
    })
    assert.equal(failed.status, 400)
    assert.equal(
      (failed.body as unknown as { error: { code: string } }).error.code,
      'reference-parse-failed',
    )

    const noParser = createContext(fixture, {
      env: {
        DRAFT_MODULE: '/definitely/not/here/draft_io.js',
        BIO_DRAFT_MODULE: '/definitely/not/here/draft_io.js',
      },
    })
    const unavailable = await referenceScanRequest(noParser.ctx, {
      payload: { source: uploadSource('plan.dxf') },
    })
    assert.equal(unavailable.status, 503)
    assert.equal(
      (unavailable.body as unknown as { error: { code: string } }).error.code,
      'import-parser-unavailable',
    )
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

/* ─────────────────────────── M1：图层过滤 / 变换 / 着色 ─────────────────────────── */

test('M1：导入时按图层过滤并持久化；PATCH 改图层 / 变换 / 自定义色后几何跟着变', async () => {
  const fixture = setupProject()
  try {
    const document = await makeDocument(
      [
        { kind: 'line', rawType: 'LINE', layer: 'A', points: [0, 0, 1000, 0] },
        { kind: 'line', rawType: 'LINE', layer: 'B', points: [0, 0, 0, 500] },
        { kind: 'text', rawType: 'TEXT', layer: 'A', points: [0, 0], text: 'A', textHeight: 5 },
      ],
      {
        layers: ['A', 'B'],
        layerColors: [{ name: 'A', rgb: '#ff0000' }],
        insunits: 4,
      },
    )
    const { ctx } = createContext(fixture, { parser: fixtureParser(document) })
    const imported = await referenceImportRequest(ctx, {
      workspace: 'test:proj',
      payload: {
        mode: 'bind',
        source: uploadSource('layers.dxf'),
        options: { layers: ['A'], colorMode: 'layer' },
      },
    })
    assert.equal(imported.status, 200)
    const importBody = imported.body as unknown as {
      segmentCount: number
      textCount?: number
      availableLayers?: string[]
      reference: {
        id: string
        layers?: string[]
        availableLayers?: string[]
        colorMode?: string
      }
    }
    assert.equal(importBody.reference.layers ? importBody.reference.layers.join(',') : '', 'A')
    assert.deepEqual(importBody.availableLayers, ['A', 'B'])
    assert.equal(importBody.reference.colorMode, 'layer')
    assert.equal(importBody.segmentCount, 1)
    assert.equal(importBody.textCount, 1)
    const id = importBody.reference.id

    const geometryOf = async () => {
      const response = await referenceGeometryRequest(ctx, { workspace: 'test:proj' })
      assert.equal(response.status, 200)
      return (response.body as unknown as {
        references: {
          status: string
          layers: {
            name: string
            color: string
            positions: number[]
            segmentCount: number
            textCount: number
          }[]
          texts: { text: string; color: string }[]
        }[]
      }).references[0]!
    }

    let geometry = await geometryOf()
    assert.deepEqual(geometry.layers.map((layer) => layer.name), ['A'])
    assert.equal(geometry.layers[0]?.color, '#ff0000', '优先使用 DXF 图层颜色')
    assert.deepEqual(geometry.layers[0]?.positions, [0, 0, 0, 1, 0, 0])
    assert.equal(geometry.texts[0]?.color, '#ff0000')
    assert.equal(geometry.layers[0]?.textCount, 1)

    // 切到 B 图层：只有 B 的 500 单位线；A 的文字 / 线都不在几何里。
    const patchLayers = await referenceUpdateRequest(ctx, {
      workspace: 'test:proj',
      id,
      patch: { layers: ['B'] },
    })
    assert.equal(patchLayers.status, 200)
    geometry = await geometryOf()
    assert.deepEqual(geometry.layers.map((layer) => layer.name), ['B'])
    assert.deepEqual(geometry.layers[0]?.positions, [0, 0, 0, 0, 0.5, 0])
    assert.equal(geometry.texts.length, 0)

    // 改变换：unitScale=1 + origin + 旋转 90°（几何必须应用新变换）。
    const patchTransform = await referenceUpdateRequest(ctx, {
      workspace: 'test:proj',
      id,
      patch: { unitScale: 1, origin: [10, 20, 0], rotation: Math.PI / 2 },
    })
    assert.equal(patchTransform.status, 200)
    geometry = await geometryOf()
    const transformed = geometry.layers[0]?.positions ?? []
    assert.equal(transformed.length, 6)
    assert.ok(Math.abs((transformed[0] ?? 0) - 10) < 1e-9)
    assert.ok(Math.abs((transformed[1] ?? 0) - 20) < 1e-9)
    assert.equal(transformed[2], 0)
    assert.ok(Math.abs((transformed[3] ?? 0) + 490) < 1e-9)
    assert.ok(Math.abs((transformed[4] ?? 0) - 20) < 1e-9)
    assert.equal(transformed[5], 0)

    // 改自定义色：结合层色不再是 DXF 色。
    const patchColor = await referenceUpdateRequest(ctx, {
      workspace: 'test:proj',
      id,
      patch: { colorMode: 'custom', color: '#123456' },
    })
    assert.equal(patchColor.status, 200)
    geometry = await geometryOf()
    assert.equal(geometry.layers[0]?.color, '#123456')

    assert.equal(
      (await referenceUpdateRequest(ctx, {
        workspace: 'test:proj',
        id,
        patch: { layers: [] },
      })).status,
      400,
    )
    assert.equal(
      (await referenceUpdateRequest(ctx, {
        workspace: 'test:proj',
        id,
        patch: { unitScale: 0 },
      })).status,
      400,
    )
    // sidecar 里记下了图层与变换，project.json 未动。
    const sidecar = sidecarOf(fixture.projectDir)
    const record = sidecar.references[0] as unknown as {
      layers?: string[]
      availableLayers?: string[]
      colorMode?: string
      transform: { unitScale: number; origin: number[]; rotation: number }
    }
    assert.deepEqual(record.layers, ['B'])
    assert.deepEqual(record.availableLayers, ['A', 'B'])
    assert.equal(record.colorMode, 'custom')
    assert.equal(record.transform.unitScale, 1)
    assert.deepEqual(record.transform.origin, [10, 20, 0])
    assert.equal(record.transform.rotation, Math.PI / 2)
    assert.equal(readFileSync(join(fixture.projectDir, 'project.json'), 'utf8'), PROJECT_JSON)
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

/* ─────────────────────────── M1：重载 / 缺失恢复 ─────────────────────────── */

test('M1：链接文件缺失 → 列表 / 几何明确报错 → 文件恢复后 reload 重新显示', async () => {
  const fixture = setupProject()
  try {
    const sourceDir = join(fixture.root, 'linked')
    mkdirSync(sourceDir, { recursive: true })
    const sourceFile = join(sourceDir, 'external.dxf')
    writeFileSync(sourceFile, 'fake external drawing', 'utf8')
    const document = await makeDocument(LINE_AND_TEXT, { insunits: 4 })
    const { ctx } = createContext(fixture, { parser: fixtureParser(document) })
    const imported = await referenceImportRequest(ctx, {
      workspace: 'test:proj',
      payload: { mode: 'link', source: linkSource(sourceFile) },
    })
    assert.equal(imported.status, 200)
    const id = (imported.body as unknown as { reference: { id: string } }).reference.id

    rmSync(sourceFile)
    const reloadMissing = await referenceReloadRequest(ctx, {
      workspace: 'test:proj',
      id,
    })
    assert.equal(reloadMissing.status, 200)
    const missingBody = reloadMissing.body as unknown as {
      reference: { exists: boolean }
      geometry: { status: string; code?: string }
    }
    assert.equal(missingBody.reference.exists, false)
    assert.equal(missingBody.geometry.status, 'error')
    assert.equal(missingBody.geometry.code, 'file-not-found')

    writeFileSync(sourceFile, 'restored external drawing', 'utf8')
    const reloaded = await referenceReloadRequest(ctx, { workspace: 'test:proj', id })
    assert.equal(reloaded.status, 200)
    const restored = reloaded.body as unknown as {
      reference: { exists: boolean }
      geometry: { status: string; segmentCount: number; texts: unknown[] }
    }
    assert.equal(restored.reference.exists, true)
    assert.equal(restored.geometry.status, 'ok')
    assert.equal(restored.geometry.segmentCount, 1)
    assert.equal(restored.geometry.texts.length, 1)

    // 列表也恢复（不是只支持首次导入）。
    const list = await referenceListRequest(ctx, { workspace: 'test:proj' })
    assert.equal(
      (list.body as unknown as { references: { exists: boolean }[] }).references[0]?.exists,
      true,
    )
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

test('M1：绑定副本缺失 → reload 报错 → 副本恢复后 reload 成功', async () => {
  const fixture = setupProject()
  try {
    const document = await makeDocument(LINE_AND_TEXT, { insunits: 4 })
    const { ctx } = createContext(fixture, { parser: fixtureParser(document) })
    const imported = await referenceImportRequest(ctx, {
      workspace: 'test:proj',
      payload: { mode: 'bind', source: uploadSource('plan.dxf') },
    })
    assert.equal(imported.status, 200)
    const body = imported.body as unknown as {
      reference: { id: string; source: { path: string } }
    }
    const boundFile = join(fixture.projectDir, body.reference.source.path)
    const bytes = readFileSync(boundFile)
    rmSync(boundFile)
    const missing = await referenceReloadRequest(ctx, {
      workspace: 'test:proj',
      id: body.reference.id,
    })
    assert.equal(missing.status, 200)
    assert.equal(
      (missing.body as unknown as { geometry: { status: string; code?: string } }).geometry.code,
      'reference-file-missing',
    )
    writeFileSync(boundFile, bytes)
    const restored = await referenceReloadRequest(ctx, {
      workspace: 'test:proj',
      id: body.reference.id,
    })
    assert.equal(
      (restored.body as unknown as { geometry: { status: string } }).geometry.status,
      'ok',
    )
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

test('M1：reload 会更新图纸最新的 availableLayers 并让新图层参与几何', async () => {
  const fixture = setupProject()
  try {
    const docA = await makeDocument(
      [{ kind: 'line', rawType: 'LINE', layer: 'A', points: [0, 0, 10, 0] }],
      { layers: ['A'] },
    )
    const docB = await makeDocument(
      [
        { kind: 'line', rawType: 'LINE', layer: 'A', points: [0, 0, 10, 0] },
        { kind: 'line', rawType: 'LINE', layer: 'B', points: [0, 0, 0, 10] },
      ],
      { layers: ['A', 'B'] },
    )
    let opens = 0
    const parser: AxesDrawingParser = {
      format: 'dxf',
      description: '切换夹具',
      open: async () => {
        const document = opens === 0 ? docA : docB
        opens += 1
        return document
      },
    }
    const { ctx } = createContext(fixture, { parser })
    const imported = await referenceImportRequest(ctx, {
      workspace: 'test:proj',
      payload: { mode: 'bind', source: uploadSource('plan.dxf') },
    })
    assert.equal(imported.status, 200)
    const body = imported.body as unknown as {
      reference: { id: string }
      availableLayers?: string[]
    }
    assert.deepEqual(body.availableLayers, ['A'])
    const reloaded = await referenceReloadRequest(ctx, {
      workspace: 'test:proj',
      id: body.reference.id,
    })
    const reloadBody = reloaded.body as unknown as {
      reference: { availableLayers?: string[] }
      geometry: {
        layers: { name: string }[]
        availableLayers?: string[]
        status: string
      }
    }
    assert.deepEqual(reloadBody.reference.availableLayers, ['A', 'B'])
    assert.deepEqual(reloadBody.geometry.availableLayers, ['A', 'B'])
    assert.deepEqual(reloadBody.geometry.layers.map((layer) => layer.name), ['A', 'B'])
    assert.equal(reloadBody.geometry.status, 'ok')
    const sidecarRecord = sidecarOf(fixture.projectDir).references[0] as unknown as {
      availableLayers?: string[]
    }
    assert.deepEqual(sidecarRecord.availableLayers, ['A', 'B'])
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

/* ─────────────────────────── M1：旧 sidecar 兼容 ─────────────────────────── */

test('M1：旧 sidecar（无 layers / availableLayers / colorMode）仍能读；自定义色推断为 custom', async () => {
  const fixture = setupProject()
  try {
    writeFileSync(
      join(fixture.projectDir, REFERENCES_SIDECAR_FILE_NAME),
      JSON.stringify({
        version: 1,
        references: [
          {
            id: 'ref-old',
            name: '旧参照',
            format: 'dxf',
            source: { mode: 'link', path: '/tmp/old.dxf' },
            visible: true,
            color: '#ff0000',
            transform: { unitScale: 1, origin: [0, 0, 0], rotation: 0 },
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      }),
      'utf8',
    )
    const document = await makeDocument(LINE_AND_TEXT, { insunits: 4 })
    const { ctx } = createContext(fixture, { parser: fixtureParser(document) })
    const list = await referenceListRequest(ctx, { workspace: 'test:proj' })
    assert.equal(list.status, 200)
    const reference = (list.body as unknown as {
      references: { colorMode?: string; layers?: string[]; availableLayers?: string[] }[]
    }).references[0]
    assert.equal(reference?.colorMode, 'custom')
    assert.equal(reference?.layers, undefined)
    assert.equal(reference?.availableLayers, undefined)
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

/* ─────────────────────────── 真实 draft-rs 集成（有 wasm 时） ─────────────────────────── */

const TEST_HERE = dirname(fileURLToPath(import.meta.url))
const REAL_DRAFT_MODULE = [
  ...(typeof process.env.DRAFT_MODULE === 'string' && process.env.DRAFT_MODULE !== ''
    ? [resolve(process.env.DRAFT_MODULE)]
    : []),
  resolve(TEST_HERE, '../../../../draft-rs/pkg/draft_io.js'),
  resolve(TEST_HERE, '../../../../../draft-rs/pkg/draft_io.js'),
  resolve(process.cwd(), 'draft-rs/pkg/draft_io.js'),
  resolve(process.cwd(), '../draft-rs/pkg/draft_io.js'),
  resolve(process.cwd(), '../../draft-rs/pkg/draft_io.js'),
].find((candidate) => existsSync(candidate))
const PLAN_FIXTURE = resolve(TEST_HERE, '../../../packages/bio-draft/test-fixtures/plan.dxf')
const PLAN_FIXTURE_EXISTS = existsSync(PLAN_FIXTURE)

test(
  '集成（真实 draft-rs）：plan.dxf 扫描 / 导入 / 几何都走真实解析并含文字',
  {
    skip:
      REAL_DRAFT_MODULE === undefined || !PLAN_FIXTURE_EXISTS
        ? '未找到 draft-rs/pkg/draft_io.js 或 plan.dxf（不影响契约用例）'
        : false,
  },
  async () => {
    const fixture = setupProject()
    try {
      const bytes = readFileSync(PLAN_FIXTURE)
      const parserResolution = resolveAxesDrawingParser('dxf', {
        DRAFT_MODULE: REAL_DRAFT_MODULE,
      })
      assert.equal(parserResolution.ok, true)
      if (parserResolution.ok !== true) return
      const { ctx } = createContext(fixture, { parser: parserResolution.parser })
      const source = {
        kind: 'upload',
        name: 'plan.dxf',
        bytesBase64: Buffer.from(bytes).toString('base64'),
      }
      const scan = await referenceScanRequest(ctx, { payload: { source } })
      assert.equal(scan.status, 200)
      const scanBody = scan.body as unknown as {
        file: { format: string; entityCount: number }
        layers: { name: string; segmentCount: number; textCount: number }[]
        segmentCount: number
        textCount: number
        skipped: { total: number }
      }
      assert.equal(scanBody.file.format, 'dxf')
      assert.ok(scanBody.file.entityCount > 0)
      assert.ok(scanBody.layers.length > 0)
      assert.ok(scanBody.segmentCount > 0, '真实图纸应产出线段')
      assert.ok(scanBody.textCount > 0, 'M2 后真实图纸的文字应出现在参照里')
      // 记录到测试名里便于验收报告引用实际数量。
      console.log(
        `[struct-reference] plan.dxf: ${scanBody.layers.length} layers, ${scanBody.segmentCount} segments, ${scanBody.textCount} texts, skipped ${scanBody.skipped.total}`,
      )

      const imported = await referenceImportRequest(ctx, {
        workspace: 'test:proj',
        payload: {
          mode: 'bind',
          source,
          options: {
            // 只导入扫描到的前 2 个图层，验证真实解析下的图层过滤。
            layers: scanBody.layers.slice(0, Math.min(2, scanBody.layers.length)).map((layer) => layer.name),
            colorMode: 'layer',
          },
        },
      })
      assert.equal(imported.status, 200)
      const importBody = imported.body as unknown as {
        segmentCount: number
        textCount?: number
        reference: { layers?: string[]; availableLayers?: string[] }
      }
      assert.ok(importBody.segmentCount > 0)
      assert.equal(importBody.reference.layers?.length, Math.min(2, scanBody.layers.length))
      assert.equal(importBody.reference.availableLayers?.length, scanBody.layers.length)

      const geometry = await referenceGeometryRequest(ctx, { workspace: 'test:proj' })
      assert.equal(geometry.status, 200)
      const item = (geometry.body as unknown as {
        references: {
          status: string
          segmentCount: number
          textCount: number
          layers: { name: string; color: string }[]
          texts: { text: string; height: number }[]
        }[]
      }).references[0]
      assert.equal(item?.status, 'ok')
      assert.ok((item?.segmentCount ?? 0) > 0)
      assert.ok(Array.isArray(item?.layers) && item.layers.length <= 2)
      if (item !== undefined) {
        for (const layer of item.layers) assert.match(layer.color, /^#[0-9a-fA-F]{6}$/u)
      }
    } finally {
      rmSync(fixture.base, { recursive: true, force: true })
    }
  },
)
