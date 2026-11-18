/**
 * 最小可交互 UI 的后端。
 *
 * 一个 Node HTTP 服务，三件事：
 *  1. 静态文件：页面、UI 外壳、three.js（都从本地依赖取，不依赖 CDN）；
 *  2. 计算 API：工作区列表、几何、求解——一切数值来自真实链路
 *     （工程模型 → 派生 → femrs WASM → 带溯源的结果）；
 *  3. 前端只负责画和点，不做任何结构计算。
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createDraftNodeBackend, createDraftService } from '@zhuoju36/bio-draft'
import { extractMembers } from '@zhuoju36/bio-struct-from-draft'
import { DEFAULT_RULES, StructModelStore } from '@zhuoju36/bio-struct-model'
import { FemrsSolver, createNodeLoader } from '@zhuoju36/bio-struct-solver-femrs'

import { buildAnalysisModel, listWorkspaces } from './src/model.ts'
import { extractionRulesFrom, createDemoSettings } from './src/settings.ts'

const settingsService = createDemoSettings()

const HERE = dirname(fileURLToPath(import.meta.url))
const PUBLIC = join(HERE, 'public')
const PORT = Number(process.env['PORT'] ?? 5199)
const require = createRequire(import.meta.url)

// three 的 exports 不暴露 ./package.json，从入口文件反推包根
const THREE_ROOT = dirname(dirname(require.resolve('three')))
const THREE_BUILD = join(THREE_ROOT, 'build')
const THREE_JSM = join(THREE_ROOT, 'examples/jsm')

/** UI 外壳：直接取工作区里构建好的产物，演示"外壳是独立机制包"。 */
const BIO_UI_DIST = join(HERE, '../../packages/bio-ui/dist')
/** 核心包：浏览器侧复用 core 的 CommandStack，不重写撤销栈。 */
const BIO_CORE_DIST = join(HERE, '../../packages/bio-core/dist')

/** femrs WASM 产物：构建物，不入库，按多个候选路径探测。 */
const FEMRS_CANDIDATES = [
  resolve(HERE, '../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../femrs/crates/fem-wasm/pkg/femrs.js'),
]

for (const [label, path] of [
  ['three 的浏览器构建', join(THREE_BUILD, 'three.module.js')],
  ['UI 外壳构建产物', join(BIO_UI_DIST, 'index.js')],
] as const) {
  if (!existsSync(path)) {
    console.error(`找不到${label}：${path}\n请先在仓库根目录执行 pnpm run build`)
    process.exit(1)
  }
}

const femrsPath = process.env['FEMRS_MODULE'] ?? FEMRS_CANDIDATES.find((p) => existsSync(p))
if (!femrsPath) {
  console.error('找不到 femrs WASM 产物。请先在其仓库执行：')
  console.error('  cargo build -p fem-wasm --target wasm32-unknown-unknown --release')
  console.error('  wasm-bindgen --target nodejs --out-dir crates/fem-wasm/pkg --out-name femrs \\')
  console.error('    target/wasm32-unknown-unknown/release/fem_wasm.wasm')
  console.error('或用 FEMRS_MODULE 环境变量指定 femrs.js 的路径。')
  process.exit(1)
}

// ── 图纸（draft-rs 的 wasm 产物）───────────────────────────────
const DRAFT_CANDIDATES = [
  resolve(HERE, '../../../draft-rs/pkg/draft_io.js'),
  resolve(HERE, '../../../../draft-rs/pkg/draft_io.js'),
  resolve(process.cwd(), '../draft-rs/pkg/draft_io.js'),
]
const draftModulePath =
  process.env['DRAFT_MODULE'] ?? DRAFT_CANDIDATES.find((p) => existsSync(p))

/** 可打开的图纸。真实产品里来自用户选文件，这里先固定两张夹具。 */
const DRAFT_FIXTURES = {
  plan: { file: 'plan.dxf', title: '结构平面图' },
  minimal: { file: 'minimal.dxf', title: '最小夹具' },
} as const

const draftService = draftModulePath
  ? createDraftService(createDraftNodeBackend({ modulePath: draftModulePath }))
  : null

const solver = new FemrsSolver({
  load: createNodeLoader({ modulePath: femrsPath }),
  standards: ['GB50009-2012', 'GB50010-2010'],
})

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
}

async function readBody(request: import('node:http').IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

function json(response: import('node:http').ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(payload))
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`)

  try {
    // ── API ──────────────────────────────────────────────────
    if (url.pathname === '/api/workspaces') {
      json(response, 200, { workspaces: listWorkspaces() })
      return
    }

    if (url.pathname === '/api/drafts') {
      json(response, 200, {
        available: draftService !== null,
        drafts: Object.entries(DRAFT_FIXTURES).map(([id, spec]) => ({ id, title: spec.title })),
      })
      return
    }

    if (url.pathname === '/api/draft') {
      if (!draftService) {
        json(response, 503, {
          error:
            'draft-rs 的 wasm 产物不存在。请先在其仓库执行 wasm 构建（约 12 分钟），' +
            '或用 DRAFT_MODULE 环境变量指定 draft_io.js 的路径。',
        })
        return
      }
      const name = url.searchParams.get('name') ?? 'plan'
      const fixture = DRAFT_FIXTURES[name as keyof typeof DRAFT_FIXTURES]
      if (!fixture) {
        json(response, 404, { error: `未知图纸：${name}` })
        return
      }
      const bytes = await readFile(join(HERE, '../../packages/bio-draft/test-fixtures', fixture.file))
      const started = Date.now()
      const document = await draftService.open(bytes)
      json(response, 200, {
        name,
        title: fixture.title,
        backend: draftService.backend,
        version: draftService.version,
        elapsedMs: Date.now() - started,
        format: document.format,
        layers: document.layers,
        bbox: document.bbox,
        skipped: document.skipped,
        entities: document.entities(),
      })
      return
    }

    if (url.pathname === '/api/draft/save' && request.method === 'POST') {
      if (!draftService) {
        json(response, 503, { error: 'draft-rs 的 wasm 产物不存在，无法写出' })
        return
      }
      const body = await readBody(request)
      const payload = body
        ? (JSON.parse(body) as { layers?: string[]; entities?: unknown[] })
        : {}
      if (!Array.isArray(payload.entities) || payload.entities.length === 0) {
        json(response, 400, { error: '没有可写出的图元' })
        return
      }
      const started = Date.now()
      try {
        const bytes = await draftService.save({
          layers: payload.layers ?? [],
          entities: payload.entities as never,
        })
        json(response, 200, {
          bytes: bytes.length,
          elapsedMs: Date.now() - started,
          /** base64：避免在 JSON 里塞二进制数组 */
          data: Buffer.from(bytes).toString('base64'),
        })
      } catch (error) {
        // 未支持的图元类型必须把错误透出去，不能假装成功
        json(response, 422, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    if (url.pathname === '/api/settings') {
      json(response, 200, { entries: await settingsService.describe() })
      return
    }

    if (url.pathname === '/api/settings/update' && request.method === 'POST') {
      const body = await readBody(request)
      const payload = body
        ? (JSON.parse(body) as {
            ns?: string
            patch?: Record<string, unknown>
            expectedRevision?: number
          })
        : {}
      if (typeof payload.ns !== 'string') {
        json(response, 400, { error: '缺少 ns' })
        return
      }
      try {
        await settingsService.update(
          payload.ns,
          (payload.patch ?? {}) as never,
          payload.expectedRevision,
        )
        json(response, 200, { entries: await settingsService.describe() })
      } catch (error) {
        // 校验失败与版本冲突都要如实透出，不能假装保存成功
        json(response, 422, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    if (url.pathname === '/api/settings/reset' && request.method === 'POST') {
      const body = await readBody(request)
      const payload = body ? (JSON.parse(body) as { ns?: string }) : {}
      if (typeof payload.ns !== 'string') {
        json(response, 400, { error: '缺少 ns' })
        return
      }
      await settingsService.reset(payload.ns)
      json(response, 200, { entries: await settingsService.describe() })
      return
    }

    if (url.pathname === '/api/draft/extract' && request.method === 'POST') {
      if (!draftService) {
        json(response, 503, { error: 'draft-rs 的 wasm 产物不存在' })
        return
      }
      const body = await readBody(request)
      const payload = body ? (JSON.parse(body) as { name?: string }) : {}
      const fixture = DRAFT_FIXTURES[(payload.name ?? 'plan') as keyof typeof DRAFT_FIXTURES]
      if (!fixture) {
        json(response, 404, { error: `未知图纸：${payload.name}` })
        return
      }
      const started = Date.now()
      const bytes = await readFile(join(HERE, '../../packages/bio-draft/test-fixtures', fixture.file))
      const document = await draftService.open(bytes)

      // 提取规则由**结构专业**决定，平台不知道"梁图层上的线是梁"。
      // 规则的具体取值来自设置页（闭环：改设置 → 提取结果变）。
      const views = await settingsService.describe()
      const extractView = views.find((view) => view.ns === 'bio-struct-from-draft')
      if (extractView === undefined) {
        json(response, 500, { error: '结构提取的设置未注册' })
        return
      }
      const rules = extractionRulesFrom(extractView.value)

      // 演示「把轴网也算作梁」：扩大梁图层的匹配范围。
      // 提取规则的 layer 本来就接受正则，因此不需要改文档。
      const beamMatcher =
        rules.extraBeamLayer === null ? rules.beams.layer : /梁|轴网/
      const result = extractMembers(document, {
        beams: { ...rules.beams, layer: beamMatcher },
        columns: rules.columns,
      })
      const store = new StructModelStore(
        { name: `来自图纸：${fixture.title}`, members: [...result.members] },
        {
          ...DEFAULT_RULES,
          materialProps: (material) => (material === 'C30' ? { E: 3.0e10 } : {}),
        },
      )
      const derived = store.derive()

      json(response, 200, {
        documentEntities: document.entities().length,
        members: result.members.length,
        beams: result.members.filter((m) => m.kind === 'beam').length,
        columns: result.members.filter((m) => m.kind === 'column').length,
        skipped: result.skipped.length,
        skippedSample: result.skipped.slice(0, 5),
        nodes: derived.model.nodes.length,
        elements: derived.model.elements.length,
        levels: [...new Set(derived.model.nodes.map((n) => n.coords[2]))].sort((a, b) => a - b),
        elapsedMs: Date.now() - started,
      })
      return
    }

    if (url.pathname === '/api/state') {
      const workspaceId = url.searchParams.get('workspace') ?? 'portal-frame'
      const { analysis, derived, info } = buildAnalysisModel(workspaceId)
      const members = analysis.elements.map((element) => {
        const memberId =
          [...derived.memberToElement.entries()].find(([, e]) => e === element.id)?.[0] ?? element.id
        const nodes = element.nodes.map((id) => analysis.nodes.find((n) => n.id === id)!)
        const props = element.props ?? {}
        return {
          id: memberId,
          elementId: element.id,
          type: element.type,
          section: props['section'] ?? '',
          material: props['material'] ?? '',
          from: nodes[0]!.coords,
          to: nodes[1]!.coords,
          nodeIds: element.nodes,
          b: props['b'] ?? 0,
          h: props['h'] ?? 0,
          bDir: props['bDir'] ?? [1, 0, 0],
        }
      })
      json(response, 200, {
        workspace: info,
        dofs: analysis.dofs,
        nodes: analysis.nodes,
        members,
        restraints: analysis.restraints,
        loadCases: (analysis.loadCases ?? []).map((c) => c.name),
        combinations: (analysis.combinations ?? []).map((c) => c.name),
      })
      return
    }

    if (url.pathname === '/api/solve' && request.method === 'POST') {
      const body = await readBody(request)
      const payload = body
        ? (JSON.parse(body) as { workspace?: string; sections?: Record<string, string> })
        : {}
      const workspaceId = payload.workspace ?? 'portal-frame'
      const { analysis, derived } = buildAnalysisModel(workspaceId, payload.sections ?? {})

      const started = Date.now()
      const result = await solver.solve(analysis)
      const elapsedMs = Date.now() - started

      json(response, 200, {
        workspaceId,
        dofs: analysis.dofs,
        nodes: analysis.nodes,
        derivationFingerprint: derived.fingerprint,
        elapsedMs,
        cases: Object.entries(result.cases).map(([name, value]) => ({
          name,
          displacements: value.displacements ? Array.from(value.displacements) : [],
          reactions: value.reactions ? Array.from(value.reactions) : [],
        })),
        provenance: result.provenance,
      })
      return
    }

    // ── 静态文件 ─────────────────────────────────────────────
    const resolveStatic = (pathname: string): string | null => {
      const safe = (text: string): string | null => (text.includes('..') ? null : normalize(text))

      if (pathname.startsWith('/vendor/jsm/')) {
        const name = safe(pathname.slice('/vendor/jsm/'.length))
        return name === null ? null : join(THREE_JSM, name)
      }
      if (pathname.startsWith('/vendor/bio-ui/')) {
        const name = safe(pathname.slice('/vendor/bio-ui/'.length))
        return name === null ? null : join(BIO_UI_DIST, name)
      }
      if (pathname.startsWith('/vendor/bio-core/')) {
        const name = safe(pathname.slice('/vendor/bio-core/'.length))
        return name === null ? null : join(BIO_CORE_DIST, name)
      }
      if (pathname.startsWith('/vendor/')) {
        const name = safe(pathname.slice('/vendor/'.length))
        return name === null ? null : join(THREE_BUILD, name)
      }
      const name = safe(pathname === '/' ? 'index.html' : pathname.slice(1))
      return name === null ? null : join(PUBLIC, name)
    }

    const filePath = resolveStatic(url.pathname)
    if (!filePath) {
      response.writeHead(403).end('forbidden')
      return
    }

    const content = await readFile(filePath)
    response.writeHead(200, {
      'content-type': MIME[extname(filePath)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    })
    response.end(content)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      response.writeHead(404).end('not found')
      return
    }
    console.error('[bio-demo]', error)
    json(response, 500, { error: error instanceof Error ? error.message : String(error) })
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`bio 最小 UI 已启动: http://127.0.0.1:${PORT}`)
  console.log(`femrs 内核: ${femrsPath}`)
})
