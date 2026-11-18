/**
 * 最小可交互 UI 的后端（P3.5）。
 *
 * 一个 Node HTTP 服务，两件事：
 *  1. 静态文件：页面 + three.js（从 node_modules 直接取，不依赖 CDN）；
 *  2. 计算 API：`/api/state` 给几何，`/api/solve` 跑真实求解链路
 *     （结构工程模型 → 派生 → femrs WASM → 带溯源的结果）。
 *
 * 前端只负责画和点，**一切数值来自这里**——没有在浏览器里重算，
 * 也没有硬编码的假数据。
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { FemrsSolver, createNodeLoader } from '@zhuoju36/bio-struct-solver-femrs'

import { DEMO_CASE_NAMES, buildAnalysisModel } from './src/model.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const PUBLIC = join(HERE, 'public')
/**
 * 定位 three 的文件目录。
 *
 * 通过 `require.resolve` 找，而不是写死 `<repo>/node_modules/three`——
 * pnpm 把依赖放在 `.pnpm` 里再符号链接，写死的路径会失效。
 */
const require = createRequire(import.meta.url)
// three 的 exports 不暴露 `./package.json`，所以从入口文件反推包根：
// require.resolve('three') → <pkg>/build/three.cjs，上两级即包根
const THREE_ROOT = dirname(dirname(require.resolve('three')))
const THREE_BUILD = join(THREE_ROOT, 'build')
const THREE_JSM = join(THREE_ROOT, 'examples/jsm')

if (!existsSync(join(THREE_BUILD, 'three.module.js'))) {
  console.error(`找不到 three 的浏览器构建产物：${THREE_BUILD}`)
  process.exit(1)
}
const PORT = Number(process.env['PORT'] ?? 5199)

/** femrs WASM 产物：构建物，不入库，因此按多个候选路径探测。 */
const FEMRS_CANDIDATES = [
  resolve(HERE, '../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../femrs/crates/fem-wasm/pkg/femrs.js'),
]

const femrsPath = process.env['FEMRS_MODULE'] ?? FEMRS_CANDIDATES.find((p) => existsSync(p))
if (!femrsPath) {
  console.error('找不到 femrs WASM 产物。请先在其仓库执行：')
  console.error('  wasm-pack build crates/fem-wasm --target nodejs --release')
  console.error('或用 FEMRS_MODULE 环境变量指定 femrs.js 的路径。')
  process.exit(1)
}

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

/** 读请求体。 */
async function readBody(request: import('node:http').IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

/** 响应 JSON。 */
function json(response: import('node:http').ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(body)
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`)

  try {
    // ── API ──────────────────────────────────────────────────
    if (url.pathname === '/api/state') {
      const { analysis, derived } = buildAnalysisModel()
      const members = analysis.elements.map((element, index) => {
        const member = derived.memberToElement
        const memberId = [...member.entries()].find(([, e]) => e === element.id)?.[0] ?? index + 1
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
          // 截面尺寸与方向：前端据此把构件画成有厚度的盒体，
          // 这样"改截面"在视口里是看得见的
          b: props['b'] ?? 0,
          h: props['h'] ?? 0,
          bDir: props['bDir'] ?? [1, 0, 0],
        }
      })
      json(response, 200, {
        frame: { name: '门式刚架' },
        dofs: analysis.dofs,
        nodes: analysis.nodes,
        members,
        restraints: analysis.restraints,
        loadCases: [...DEMO_CASE_NAMES],
      })
      return
    }

    if (url.pathname === '/api/solve' && request.method === 'POST') {
      const body = await readBody(request)
      const overrides = body ? (JSON.parse(body) as { sections?: Record<string, string> }) : {}
      const { analysis, derived } = buildAnalysisModel({ sections: overrides.sections })

      const started = Date.now()
      const result = await solver.solve(analysis)
      const elapsedMs = Date.now() - started

      json(response, 200, {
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
    let filePath: string
    if (url.pathname.startsWith('/vendor/jsm/')) {
      const name = normalize(url.pathname.slice('/vendor/jsm/'.length))
      if (name.includes('..')) {
        response.writeHead(403).end('forbidden')
        return
      }
      filePath = join(THREE_JSM, name)
    } else if (url.pathname.startsWith('/vendor/')) {
      const name = normalize(url.pathname.slice('/vendor/'.length))
      if (name.includes('..')) {
        response.writeHead(403).end('forbidden')
        return
      }
      filePath = join(THREE_BUILD, name)
    } else {
      const name = url.pathname === '/' ? 'index.html' : normalize(url.pathname.slice(1))
      if (name.includes('..')) {
        response.writeHead(403).end('forbidden')
        return
      }
      filePath = join(PUBLIC, name)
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
