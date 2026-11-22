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
import { basename, dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

import type { DraftEntity, DraftGeometryEntity } from '@zhuoju36/bio-draft'
import type {} from '@zhuoju36/bio-plugin-ai'
import type {} from '@zhuoju36/bio-plugin-cad'
import type {} from '@zhuoju36/bio-plugin-struct'
// 空类型导入：`ctx.structAnalysis` 的类型由 workbench 的 `declare module 'cordis'` 提供，
// 必须让它进入本文件的作用域；运行时装配由 profile 清单负责。
import type {} from '@zhuoju36/bio-plugin-struct-workbench'
import { createFileStore } from '@zhuoju36/bio-settings'
import { createHost } from '@zhuoju36/bio-host'
import { createProfileRuntime, installLoader, resolvePluginClient } from '@zhuoju36/bio-host'
import { createSettingsFromRuntime } from '@zhuoju36/bio-host'
import { StructModelStore } from '@zhuoju36/bio-struct-model'

import { buildWorkspace, listWorkspaces } from './src/model.ts'
import { PROFILES, findProfile } from './src/profiles.ts'
import { solveRequest } from './src/solve.ts'
import { openRequest } from './src/struct-open.ts'
import type { OpenRequestBody } from './src/struct-open.ts'
import { buildStructSnapshot } from './src/struct-snapshot.ts'
import { StructEventHub, bridgeStructEvents } from './src/struct-events.ts'


const HERE = dirname(fileURLToPath(import.meta.url))
const PUBLIC = join(HERE, 'public')
const PORT = Number(process.env['PORT'] ?? 5199)
/** 实例数据目录（ADR-0012 §七：设置是实例数据，不在仓库里）。 */
const DATA_DIR = process.env['BIO_DATA_DIR'] ?? join(homedir(), '.bio')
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
if (femrsPath) {
  // 探测到的路径要写回环境变量：femrs 求解器插件按约定「配置留空 → 读 FEMRS_MODULE」，
  // 不写回的话，装配出来的求解器会因缺内核而起不来。
  // （图纸提取插件不再持有求解器，它不需要这个路径；这里只服务于求解器插件。）
  process.env['FEMRS_MODULE'] = femrsPath
}
if (!femrsPath) {
  console.error('找不到 femrs WASM 产物。请先在其仓库执行：')
  console.error('  cargo build -p fem-wasm --target wasm32-unknown-unknown --release')
  console.error('  wasm-bindgen --target nodejs --out-dir crates/fem-wasm/pkg --out-name femrs \\')
  console.error('    target/wasm32-unknown-unknown/release/fem_wasm.wasm')
  console.error('或用 FEMRS_MODULE 环境变量指定 femrs.js 的路径。')
  process.exit(1)
}

/**
 * 几何内核（draft-geom）：**可选**。
 *
 * 没有它，图纸读写、编辑、导出全都正常，只有「交点打断」不可用——
 * 因此探测不到只提示，不退出。这与 femrs 这种必需依赖区别对待。
 */
const geomPath =
  process.env['DRAFT_GEOM_MODULE'] ??
  [
    resolve(HERE, '../../../draft-rs/pkg-geom/draft_geom.js'),
    resolve(HERE, '../../../../draft-rs/pkg-geom/draft_geom.js'),
    resolve(process.cwd(), '../draft-rs/pkg-geom/draft_geom.js'),
  ].find((candidate) => existsSync(candidate))
if (geomPath) {
  process.env['DRAFT_GEOM_MODULE'] = geomPath
} else {
  console.warn(
    '未找到 draft-geom 的 WASM 产物——「交点打断」将不可用（其余功能不受影响）',
  )
}

/** 可打开的图纸。真实产品里来自用户选文件，这里先固定两张夹具。 */
const DRAFT_FIXTURES = {
  plan: { file: 'plan.dxf', title: '结构平面图' },
  minimal: { file: 'minimal.dxf', title: '最小夹具' },
} as const


// ── 从 profile 装配 ───────────────────────────────────────────
//
// 这是 ADR-0012 落地的地方：**应用从 profile 装配，而不是硬编码插件**。
// 换 BIO_PROFILE 就是换一套能力。

const profileId = process.env['BIO_PROFILE'] ?? 'struct'
const profile = findProfile(profileId)

const host = createHost()
await host.start()

// baseUrl 必须在挂 Loader 之前设好（ADR-0014：顺序反了条目会静默不挂载）
installLoader(host, { root: HERE })
await new Promise((resolve) => setTimeout(resolve, 50))
const runtime = createProfileRuntime(host, { root: HERE })
const bootReport = await runtime.apply(profile)

const settings = createSettingsFromRuntime(runtime, createFileStore(DATA_DIR))

/**
 * 已装配插件对应的客户端模块 URL。
 *
 * 应用不需要知道哪个面板属于哪个插件——它只把这份表交给
 * `loadClientPlugins`，由各插件的 `apply()` 自己注册。
 */
const clientModules: { id: string; client?: string }[] = profile.layers
  .flatMap((layer) => layer.manifests)
  .filter((manifest) => manifest.client !== undefined)
  .map((manifest) => ({
    id: manifest.id,
    // URL 必须用**真实文件名**：`/plugins/<id>/client.js` 只在入口恰好叫
    // client.js 时成立，而入口是 `client/index.js`。写死文件名会让浏览器
    // 404，而动态 import 的 404 表现为「模块加载失败」+ 空界面。
    client: `/plugins/${manifest.id}/${basename(manifest.client!)}`,
  }))

/**
 * 插件 id → 客户端模块**目录**。
 *
 * 存目录而不是单个文件：客户端入口会 import 同目录下的兄弟模块
 * （`./layers.js` 等），浏览器会按相对路径再发请求，
 * 只服务入口文件会让这些子模块 404——而 404 在动态 import 里表现为
 * 「模块加载失败」，界面静默变空。
 */
const clientDirs = new Map<string, string>()
for (const layer of profile.layers) {
  for (const manifest of layer.manifests) {
    if (manifest.client === undefined) continue
    try {
      const path = resolvePluginClient(manifest, HERE)
      if (path !== undefined) clientDirs.set(manifest.id, dirname(path))
    } catch (error) {
      console.error(`[bio-demo] 解析 ${manifest.id} 的客户端模块失败:`, error)
    }
  }
}

/** 已装配的能力：缺哪个，对应接口就明确拒绝，而不是假装能用。 */
const capabilities = {
  cad: (host.ctx as unknown as Record<string, unknown>)['cad'] !== undefined,
  struct: (host.ctx as unknown as Record<string, unknown>)['struct'] !== undefined,
  /** 求解走工作台；只有它在了才谈得上"能算"（求解器是另一层，选不出来会显式失败）。 */
  structAnalysis:
    (host.ctx as unknown as Record<string, unknown>)['structAnalysis'] !== undefined,
  ai: (host.ctx as unknown as Record<string, unknown>)['ai'] !== undefined,
}

/**
 * 结构工作台的事件桥。
 *
 * `ctx.structAnalysis` 的两条事件是**服务端 Cordis 事件**，浏览器收不到。
 * 这里接一个扇出 Hub，HTTP 层再把它写成 SSE。事件载荷只带元数据
 * （见 `src/struct-events.ts`），完整数据仍由 `/api/struct/state` 提供。
 */
const structEvents = new StructEventHub()
const detachStructEvents = capabilities.structAnalysis
  ? bridgeStructEvents(host.ctx, structEvents)
  : () => {}

/** 进程退出时解除事件订阅（对长时间运行的演示进程是整洁，对测试是防泄漏）。 */
function shutdown(): void {
  detachStructEvents()
  structEvents.close()
  server.close()
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
}

async function readBody(request: import('node:http').IncomingMessage): Promise<string> {
  return (await readBodyBytes(request)).toString('utf8')
}

/** 原始字节：列式二进制通道用。 */
async function readBodyBytes(request: import('node:http').IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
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

    if (url.pathname === '/api/profile') {
      json(response, 200, {
        profile: { id: profile.id, name: profile.name, description: profile.description },
        availableProfiles: PROFILES.map((item) => ({ id: item.id, name: item.name })),
        plugins: bootReport.applied.map((entry) => entry.pluginId),
        clientModules: clientModules.filter((item) =>
          bootReport.applied.some((entry) => entry.pluginId === item.id),
        ),
        degraded: bootReport.degraded,
        disabled: bootReport.disabled,
        failed: bootReport.failed,
        capabilities,
      })
      return
    }

    if (url.pathname === '/api/drafts') {
      json(response, 200, {
        available: capabilities.cad,
        drafts: Object.entries(DRAFT_FIXTURES).map(([id, spec]) => ({ id, title: spec.title })),
      })
      return
    }

    if (url.pathname === '/api/draft') {
      if (!capabilities.cad) {
        json(response, 503, {
          error: `当前 profile（${profile.id}）没有装配 CAD 插件，无法读取图纸。`,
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
      const document = await host.ctx.cad.open(bytes)
      json(response, 200, {
        name,
        title: fixture.title,
        backend: host.ctx.cad.backend,
        version: host.ctx.cad.version,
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
      if (!capabilities.cad) {
        json(response, 503, { error: `当前 profile（${profile.id}）没有装配 CAD 插件，无法写出图纸。` })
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
        const bytes = await host.ctx.cad.save({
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

    // 求交 + 切分（列式二进制）：服务端只转发字节，不做任何解析
    if (url.pathname === '/api/draft/break-at-intersections-bytes' && request.method === 'POST') {
      if (!capabilities.cad) {
        json(response, 503, { error: `当前 profile（${profile.id}）没有装配 CAD 插件。` })
        return
      }
      const body = await readBodyBytes(request)
      if (body.length === 0) {
        json(response, 400, { error: '没有收到图元数据' })
        return
      }
      try {
        const result = host.ctx.cad.breakAtIntersectionsBytes(new Uint8Array(body))
        response.writeHead(200, {
          'content-type': 'application/octet-stream',
          'cache-control': 'no-store',
        })
        response.end(Buffer.from(result))
      } catch (error) {
        json(response, 503, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    // ── 场景会话：图元留在 wasm 内存里，后续调用只传句柄 ──
    if (url.pathname === '/api/draft/scene' && request.method === 'POST') {
      if (!capabilities.cad) {
        json(response, 503, { error: `当前 profile（${profile.id}）没有装配 CAD 插件。` })
        return
      }
      const body = await readBodyBytes(request)
      if (body.length === 0) {
        json(response, 400, { error: '没有收到图元数据' })
        return
      }
      try {
        const handle = host.ctx.cad.createScene(new Uint8Array(body))
        json(response, 200, { handle })
      } catch (error) {
        json(response, 422, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    if (url.pathname === '/api/draft/scene/drop' && request.method === 'POST') {
      const body = await readBody(request)
      const payload = body ? (JSON.parse(body) as { handle?: number }) : {}
      if (typeof payload.handle !== 'number') {
        json(response, 400, { error: '缺少 handle' })
        return
      }
      json(response, 200, { dropped: host.ctx.cad.dropScene(payload.handle) })
      return
    }

    if (url.pathname === '/api/draft/scene/break' && request.method === 'POST') {
      const body = await readBody(request)
      const payload = body ? (JSON.parse(body) as { handle?: number }) : {}
      if (typeof payload.handle !== 'number') {
        json(response, 400, { error: '缺少 handle' })
        return
      }
      const started = Date.now()
      try {
        const result = host.ctx.cad.sceneBreakAtIntersections(payload.handle)
        response.writeHead(200, {
          'content-type': 'application/octet-stream',
          'cache-control': 'no-store',
          'x-elapsed-ms': String(Date.now() - started),
        })
        response.end(Buffer.from(result))
      } catch (error) {
        json(response, 422, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    for (const [endpoint, kind] of [
      ['/api/draft/scene/trim', 'trim'],
      ['/api/draft/scene/extend', 'extend'],
    ] as const) {
      if (url.pathname !== endpoint || request.method !== 'POST') continue
      const body = await readBody(request)
      const payload = body
        ? (JSON.parse(body) as { handle?: number; targets?: number[]; boundaries?: number[] })
        : {}
      if (typeof payload.handle !== 'number') {
        json(response, 400, { error: '缺少 handle' })
        return
      }
      if (!Array.isArray(payload.targets) || payload.targets.length === 0) {
        json(response, 400, { error: '没有目标图元' })
        return
      }
      if (!Array.isArray(payload.boundaries) || payload.boundaries.length === 0) {
        json(response, 400, { error: '没有边界图元' })
        return
      }
      const started = Date.now()
      try {
        const result =
          kind === 'trim'
            ? host.ctx.cad.sceneTrimOuter(payload.handle, payload.targets, payload.boundaries)
            : host.ctx.cad.sceneExtendEnds(payload.handle, payload.targets, payload.boundaries)
        response.writeHead(200, {
          'content-type': 'application/octet-stream',
          'cache-control': 'no-store',
          'x-elapsed-ms': String(Date.now() - started),
        })
        response.end(Buffer.from(result))
      } catch (error) {
        json(response, 422, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    // 求交 + 切分（一次调用）：省掉一整趟实体序列化，客户端少一个往返
    if (url.pathname === '/api/draft/break-at-intersections' && request.method === 'POST') {
      if (!capabilities.cad) {
        json(response, 503, { error: `当前 profile（${profile.id}）没有装配 CAD 插件。` })
        return
      }
      const body = await readBody(request)
      const payload = body ? (JSON.parse(body) as { entities?: unknown[] }) : {}
      if (!Array.isArray(payload.entities) || payload.entities.length === 0) {
        json(response, 400, { error: '没有可求交的图元' })
        return
      }
      const started = Date.now()
      try {
        const result = host.ctx.cad.breakAtIntersections(payload.entities as DraftGeometryEntity[])
        json(response, 200, { ...result, elapsedMs: Date.now() - started })
      } catch (error) {
        json(response, 503, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    // ── AI 助手：密钥只在服务端，浏览器拿不到 ──
    if (url.pathname === '/api/ai/status') {
      if (!capabilities.ai) {
        json(response, 200, { configured: false, model: null, reason: `当前 profile（${profile.id}）没有装配 AI 插件。` })
        return
      }
      json(response, 200, { configured: host.ctx.ai.configured, model: host.ctx.ai.model })
      return
    }

    if (url.pathname === '/api/ai/chat' && request.method === 'POST') {
      if (!capabilities.ai) {
        json(response, 503, { error: `当前 profile（${profile.id}）没有装配 AI 插件。` })
        return
      }
      let payload: { messages?: unknown; tools?: unknown }
      try {
        payload = JSON.parse(await readBody(request))
      } catch {
        json(response, 400, { error: '请求体不是合法 JSON' })
        return
      }
      if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
        json(response, 400, { error: 'messages 必须是非空数组' })
        return
      }
      try {
        const reply = await host.ctx.ai.chat({
          messages: payload.messages as never,
          ...(Array.isArray(payload.tools) ? { tools: payload.tools as never } : {}),
        })
        json(response, 200, reply)
      } catch (error) {
        json(response, 502, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    if (url.pathname === '/api/settings') {
      json(response, 200, { entries: await settings.describe() })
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
        await settings.update(
          payload.ns,
          (payload.patch ?? {}) as never,
          payload.expectedRevision,
        )
        json(response, 200, { entries: await settings.describe() })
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
      await settings.reset(payload.ns)
      json(response, 200, { entries: await settings.describe() })
      return
    }

    // 批量修剪 / 批量延伸：目标是"要动的图元"，边界是"尺子"
    for (const [endpoint, label] of [
      ['/api/draft/trim', '修剪'],
      ['/api/draft/extend', '延伸'],
    ] as const) {
      if (url.pathname !== endpoint || request.method !== 'POST') continue
      if (!capabilities.cad) {
        json(response, 503, { error: `当前 profile（${profile.id}）没有装配 CAD 插件。` })
        return
      }
      const body = await readBody(request)
      const payload = body
        ? (JSON.parse(body) as { targets?: unknown[]; boundaries?: unknown[] })
        : {}
      if (!Array.isArray(payload.targets) || payload.targets.length === 0) {
        json(response, 400, { error: `没有要${label}的图元（请先选中）` })
        return
      }
      if (!Array.isArray(payload.boundaries) || payload.boundaries.length === 0) {
        json(response, 400, { error: `没有可作边界的图元（选中之外至少需要一条${label === '修剪' ? '边界线' : '边界'}）` })
        return
      }
      const started = Date.now()
      try {
        const targets = payload.targets as DraftGeometryEntity[]
        const boundaries = payload.boundaries as DraftGeometryEntity[]
        const result =
          label === '修剪'
            ? host.ctx.cad.trimOuter(targets, boundaries)
            : host.ctx.cad.extendEnds(targets, boundaries)
        json(response, 200, { ...result, elapsedMs: Date.now() - started })
      } catch (error) {
        json(response, 503, { error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    if (url.pathname === '/api/draft/extract' && request.method === 'POST') {
      if (!capabilities.cad || !capabilities.struct) {
        json(response, 503, {
          error: `当前 profile（${profile.id}）缺少能力：需要 CAD + 结构插件才能提取。`,
        })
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
      const document = await host.ctx.cad.open(bytes)

      if (!capabilities.struct) {
        json(response, 503, {
          error: `当前 profile（${profile.id}）没有装配结构插件，无法提取构件。`,
        })
        return
      }

      // 提取规则由**结构专业插件**决定（ADR-0011 §七），平台不知道
      // "梁图层上的线是梁"。规则取值来自该插件的设置。
      const result = host.ctx.struct.extract(document)
      // 派生属于 store（`ctx.struct.derive` 曾经存在，T7c 已删除）：提取结果只带
      // `sectionId` / `materialId` 引用，所以要显式把插件生成的定义一起交给 store。
      // 这里构造的是**完整 v2 文档**（store 负责补 `patterns` 等集合）；
      // 工况只能引用样式，不能内联荷载。
      const store = new StructModelStore({
        name: `来自图纸：${fixture.title}`,
        members: [...result.members],
        sections: host.ctx.struct.definitions.sections,
        materials: host.ctx.struct.definitions.materials,
      })
      const derived = store.derive()
      const extracted = store.snapshot()

      json(response, 200, {
        formatVersion: extracted.formatVersion,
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

    // ── 结构工作台：浏览器只读快照 + 事件流 ─────────────────────
    //
    // `GET` 只读：不打开文档、不求解、不发事件。若在这里"顺手打开默认工作区"，
    // 一次轮询就会把用户正在看的结果换成另一份文档的结果。
    if (url.pathname === '/api/struct/state') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error:
            `当前 profile（${profile.id}）没有装配结构工作台` +
            '（bio-plugin-struct-workbench），没有可显示的结构文档与结果。',
        })
        return
      }
      json(response, 200, buildStructSnapshot(host.ctx.structAnalysis))
      return
    }

    // SSE：`event:` 直接用 Cordis 的事件名，浏览器 EventSource 按同名监听。
    // 载荷只有元数据（见 src/struct-events.ts），完整快照仍走 /api/struct/state。
    if (url.pathname === '/api/struct/events') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error: `当前 profile（${profile.id}）没有装配结构工作台，没有事件可推。`,
        })
        return
      }
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      })
      // 先写一行注释：让浏览器立刻把连接视为已建立，而不是等第一条事件。
      response.write(': connected\n\n')
      const unsubscribe = structEvents.subscribe((event) => {
        try {
          response.write(`event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`)
        } catch (error) {
          // 单个连接写失败（浏览器已关标签页等）不应影响其他连接。
          console.error('[bio-demo] 结构事件推送失败', error)
          cleanup()
        }
      })
      // 心跳：代理会掐掉长时间无数据的连接；注释行不触发浏览器事件。
      const heartbeat = setInterval(() => {
        response.write(': ping\n\n')
      }, 15_000)
      heartbeat.unref()

      let closed = false
      /** 关闭清理可重入：request close 与 response error 可能都触发。 */
      function cleanup(): void {
        if (closed) return
        closed = true
        clearInterval(heartbeat)
        unsubscribe()
      }
      request.once('close', cleanup)
      // 已断开的 socket 上写数据会触发 response 的 'error'（如 EPIPE）；
      // 不监听会让整个演示进程因一个关掉的标签页而崩掉。
      response.once('error', (error) => {
        console.error('[bio-demo] 结构事件连接出错，已关闭', error)
        cleanup()
      })
      return
    }

    // 打开文档（编辑入口）：唯一能拿到 `editable` 宽松打开的地方。
    //
    // `/api/solve` 恒严格打开（求解是"这份文档能不能算"的最终判定）；
    // 坏文档要能进编辑器修，就必须有第二个入口。这里**不**放宽 solve。
    //
    // 响应同时给两个问题口径：`issues` 是打开决策（空特化注册表），
    // `documentIssues` 是展示（当前 profile 注入的特化注册表）。二者语义不同，
    // 客户端不能用前者里的 error 推断可算性，详见 src/struct-open.ts。
    //
    // 状态码口径：
    //  - 200：打开成功（editable 下内容层 error 也算成功，`analysisBlocked: true`）；
    //  - 400：请求不可解释（缺 document / mode 未知）、文件层 error、或 strict 下的
    //    内容层 error。文档层判定全部交给服务，HTTP 层不按 error code 数量猜。
    if (url.pathname === '/api/struct/open' && request.method === 'POST') {
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error:
            `当前 profile（${profile.id}）没有装配结构工作台` +
            '（bio-plugin-struct-workbench），无法打开文档。',
        })
        return
      }
      const body = await readBody(request)
      let payload: OpenRequestBody
      try {
        payload = body ? (JSON.parse(body) as OpenRequestBody) : {}
      } catch {
        json(response, 400, { error: '请求体不是合法 JSON' })
        return
      }
      const attempt = openRequest(host.ctx.structAnalysis, payload)
      // 失败响应已经带 `{ ok: false, error, issues }`，与 solve 的错误风格一致：
      // 错误消息原样透出，不在这里改写成笼统的 500。
      json(response, attempt.ok ? 200 : 400, attempt)
      return
    }

    if (url.pathname === '/api/state') {
      const workspaceId = url.searchParams.get('workspace') ?? 'portal-frame'
      const { analysis, derived, info, document, migratedFrom } = buildWorkspace(workspaceId)
      const members = analysis.elements.map((element) => {
        // 变截面构件按段派生：一根构件对应多个单元，这里反查"这个单元属于哪根构件"。
        const memberId =
          [...derived.memberToElements.entries()].find(([, elementIds]) =>
            elementIds.includes(element.id),
          )?.[0] ?? element.id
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
        // 文档版本随几何一起下发：客户端拿到 `geometry.document.migratedFrom`
        // 就能提示"这份文档已升级"，不需要再发一次请求。
        document: {
          formatVersion: document.formatVersion,
          name: document.name,
          guid: document.guid,
          ...(migratedFrom === undefined ? {} : { migratedFrom }),
        },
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
      if (!capabilities.structAnalysis) {
        json(response, 503, {
          error:
            `当前 profile（${profile.id}）没有装配结构工作台` +
            '（bio-plugin-struct-workbench），无法求解。',
        })
        return
      }
      const body = await readBody(request)
      let payload: {
        workspace?: string
        sections?: Record<string, string>
        document?: unknown
        mode?: unknown
      }
      try {
        payload = body ? (JSON.parse(body) as typeof payload) : {}
      } catch {
        json(response, 400, { error: '请求体不是合法 JSON' })
        return
      }
      try {
        // 求解链路的唯一入口：**文档** → 工作台（检查 → 派生 → 选求解器 → 求解 → 缓存）。
        // 这里不再手工拼 IR 交给某个插件，也不缓存"上次算过"——结果是否过期由工作台
        // 按 inputHash 判定（ADR-0017 §一）。
        // 请求体里的 `document` 走同一道版本门（v1 自动升级，响应带 migratedFrom）。
        // `mode` **不改变**求解路径：求解永远严格打开。只有显式 `'editable'` 会被
        // 原样传给 solveRequest，由它忽略并在响应 notes 里说明——静默丢弃会让
        // 调用方误以为宽打开生效了。未知值直接不传，不猜。
        const mode =
          payload.mode === 'editable' || payload.mode === 'strict' ? payload.mode : undefined
        const solved = await solveRequest(host.ctx.structAnalysis, {
          ...(payload.workspace === undefined ? {} : { workspace: payload.workspace }),
          ...(payload.sections === undefined ? {} : { sections: payload.sections }),
          ...(payload.document === undefined ? {} : { document: payload.document }),
          ...(mode === undefined ? {} : { mode }),
        })
        json(response, 200, solved)
      } catch (error) {
        // 文档不自洽 / 选不出求解器 / 求解器报错都是**可操作**的失败，
        // 用 422 而不是笼统的 500，消息原样透给界面。
        json(response, 422, { error: error instanceof Error ? error.message : String(error) })
      }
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
      if (pathname.startsWith('/plugins/')) {
        // /plugins/<id>/<任意相对路径> → 该插件客户端目录下的文件
        const match = /^\/plugins\/([^/]+)\/(.+)$/.exec(pathname)
        if (match === null) return null
        const dir = clientDirs.get(decodeURIComponent(match[1]!))
        if (dir === undefined) return null
        const relative = safe(decodeURIComponent(match[2]!))
        return relative === null ? null : join(dir, relative)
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
  console.log(`profile: ${profile.id}（${profile.name}）`)
  console.log(
    `装配: ${bootReport.applied.map((entry) => entry.pluginId).join(', ') || '（空）'}`,
  )
  if (bootReport.failed.length > 0) {
    for (const failure of bootReport.failed) {
      console.error(`  装配失败 ${failure.id}: ${failure.reason}`)
    }
  }
  if (bootReport.degraded.length > 0) {
    for (const item of bootReport.degraded) {
      console.warn(`  降级 ${item.id}: 缺 ${item.missing.join(', ')}`)
    }
  }
})
