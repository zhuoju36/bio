#!/usr/bin/env node
/**
 * P343 / 视口内核 Phase 0：结构与 CAD3D 的视口基线采集。
 *
 * 只**采集**，不修改任何业务视口实现。脚本做的事：
 *  1. 自起演示服务（BIO_PROFILE=struct / arch-scheme，隔离 /tmp 数据目录）；
 *  2. 用 Playwright 打开演示，装载一份结构夹具 / 造一组 CAD3D 曲线与实体；
 *  3. 记录 renderer（WebGL vendor/renderer）、首帧时间、draw calls / triangles /
 *     geometries / textures、画布尺寸与 DPR、页面 JS 堆；
 *  4. 结构侧生成约 10k 构件模型，按 P53 同一口径测「选中 1 / 50 根」的耗时
 *     （脚本内明确记录口径；跑不了就 skip 并写明原因）；
 *  5. 截图到 docs/ui-mockups/real/p343-struct.png / p343-cad3d.png，
 *     数据写入 docs/ui-mockups/real/p343-baseline.json。
 *
 * 指标读取方式（见 JSON `method` / `limitations`）：
 *  - draw calls / triangles / geometries / textures 取 three.js `renderer.info`
 *    最近一次 render 的快照。为了拿到 instance，脚本用 `page.route` 拦截
 *    `/vendor/three.module.js`，在模块末尾追加一个 `WebGLRenderer` 子类把实例
 *    记到 `globalThis.__bioThreeProbed`。**不改仓库文件、不改业务代码**；拦截
 *    失败时退回 WebGL 层 draw 调用计数并在 JSON 里标 `source: 'gl-probe'`。
 *  - 首帧 = 页面内 `performance.now()` 相对 navigationStart 的第一次 WebGL
 *    draw 调用（不是 FCP/LCP，也不含网络以外的人为等待）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/viewport-core-migration-baseline.mjs
 *   node docs/viewport-core-migration-baseline.mjs --profile struct
 *   node docs/viewport-core-migration-baseline.mjs --profile cad3d
 *   P343_SKIP_PERF=1 node docs/viewport-core-migration-baseline.mjs
 *
 * Playwright 不在仓库依赖里（与既有验收脚本一致）。脚本按顺序尝试：
 *   `BIO_PLAYWRIGHT_MODULE` → 本机常驻路径 → 仓库 node_modules → 裸 `playwright`。
 * 一个都没有时以退出码 2 结束，并打印如何提供 Playwright。
 */

import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { activateTabForCommand, clickCommand } from './ui-mockups/real/ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const OUT_DIR = resolve(REPO, 'docs/ui-mockups/real')
/**
 * 输出路径 / 截图前缀可覆盖：
 *  - Phase 0 复现默认写 `p343-baseline.json` / `p343-*.png`；
 *  - Phase 1 对比写 `p345-baseline.json` / `p345-*.png`，不覆盖 Phase 0 基线。
 *
 *   node docs/viewport-core-migration-baseline.mjs --profile=struct \
 *     --out=docs/ui-mockups/real/p345-baseline.json --shot-prefix=p345
 */
function cliValue(name) {
  const prefix = `--${name}=`
  const match = process.argv.find((argument) => argument.startsWith(prefix))
  return match === undefined ? null : match.slice(prefix.length)
}
const SHOT_PREFIX = cliValue('shot-prefix') ?? 'p343'
/**
 * 可选：结构视口的宿主路径（`host` / `legacy`）。缺省不拼查询参数，
 * 即由业务默认值（Phase 1 起为 host）决定；A/B 时显式传 `--viewport-host=legacy`。
 */
const VIEWPORT_HOST_MODE = cliValue('viewport-host')
const JSON_PATH = resolve(
  REPO,
  cliValue('out') ?? 'docs/ui-mockups/real/p343-baseline.json',
)
const STRUCT_SHOT = resolve(OUT_DIR, `${SHOT_PREFIX}-struct.png`)
const CAD3D_SHOT = resolve(OUT_DIR, `${SHOT_PREFIX}-cad3d.png`)
const STRUCT_FIXTURE = resolve(DEMO_DIR, 'examples/three-story-frame.project.json')

const STRUCT_PORT = Number(process.env.BIO_P343_STRUCT_PORT ?? 5310)
const CAD3D_PORT = Number(process.env.BIO_P343_CAD3D_PORT ?? 5311)
const STRUCT_BASE = `http://127.0.0.1:${STRUCT_PORT}/`
const CAD3D_BASE = `http://127.0.0.1:${CAD3D_PORT}/`
const STRUCT_DATA = '/tmp/p343-baseline-struct-data'
const STRUCT_WS = '/tmp/p343-baseline-struct-ws'
const CAD3D_DATA = '/tmp/p343-baseline-cad3d-data'
const CAD3D_WS = '/tmp/p343-baseline-cad3d-ws'

const VIEWPORT = { width: 1600, height: 1000 }
const HEADLESS = process.env.BIO_P343_HEADFUL !== '1'
const SKIP_PERF = process.env.P343_SKIP_PERF === '1'

const log = []
const errors = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

async function waitUntil(run, label, timeoutMs = 60_000, intervalMs = 150) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面可能正在重载 / 请求在途：继续等。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时：${label}`)
}

function gitCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim()
  } catch {
    return null
  }
}

/* ───────────────────────── Playwright / Chromium ───────────────────────── */

async function loadChromium() {
  const candidates = [
    process.env.BIO_PLAYWRIGHT_MODULE,
    '/home/zhuoju36/dev/node_modules/playwright/index.mjs',
    resolve(REPO, 'node_modules/playwright/index.mjs'),
    resolve(DEMO_DIR, 'node_modules/playwright/index.mjs'),
    'playwright',
  ].filter((candidate) => typeof candidate === 'string' && candidate !== '')

  const failures = []
  for (const candidate of candidates) {
    try {
      const specifier = candidate.startsWith('/')
        ? pathToFileURL(candidate).href
        : candidate
      const module = await import(specifier)
      if (typeof module.chromium?.launch === 'function') return module.chromium
      failures.push(`${candidate}：没有导出 chromium`)
    } catch (error) {
      failures.push(`${candidate}：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  console.error(
    [
      '无法加载 Playwright：Phase 0 基线脚本需要 Playwright（Node 包）驱动 Chromium。',
      '',
      '已尝试：',
      ...failures.map((line) => `  - ${line}`),
      '',
      '解决方式（任选其一）：',
      '  1. 安装到仓库：pnpm add -Dw playwright && pnpm exec playwright install chromium',
      '  2. 指向已安装的模块：BIO_PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node docs/viewport-core-migration-baseline.mjs',
      '',
      '脚本不会在缺少 Playwright 时静默跳过：没有数据就没有基线。',
    ].join('\n'),
  )
  process.exit(2)
}

function resolveChromePath(chromium) {
  const candidates = [
    process.env.BIO_CHROME,
    '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
    typeof chromium.executablePath === 'function' ? chromium.executablePath() : null,
  ].filter((candidate) => typeof candidate === 'string' && candidate !== '')
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

/* ───────────────────────── 演示服务 ───────────────────────── */

function startServer(profile, port, dataDir, workspaceDir) {
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(workspaceDir, { recursive: true, force: true })
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(workspaceDir, { recursive: true })

  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      BIO_PROFILE: profile,
      BIO_DATA_DIR: dataDir,
      BIO_WORKSPACE_DIR: workspaceDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const lines = []
  let buffer = ''
  const wire = (stream) => {
    stream.setEncoding('utf8')
    stream.on('data', (chunk) => {
      buffer += chunk
      const split = buffer.split('\n')
      buffer = split.pop() ?? ''
      for (const line of split) lines.push(line)
    })
  }
  wire(child.stdout)
  wire(child.stderr)

  const stop = async () => {
    if (child.exitCode !== null) return
    await new Promise((done) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        done()
      }
      child.once('exit', finish)
      try {
        child.kill('SIGTERM')
      } catch {
        finish()
        return
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // 已退出。
        }
        finish()
      }, 5000)
    })
  }

  return { child, lines, stop }
}

async function waitForServer(base, expectedProfile, server) {
  let lastError = null
  const started = Date.now()
  while (Date.now() - started < 180_000) {
    try {
      const response = await fetch(`${base}api/profile`, { signal: AbortSignal.timeout(1500) })
      if (response.ok) {
        const body = await response.json()
        if (body?.profile?.id === expectedProfile) return
        lastError = `profile=${body?.profile?.id}（期望 ${expectedProfile}）`
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
    }
    if (server.lines.some((line) => line.includes('装配失败'))) {
      throw new Error(`演示服务（${expectedProfile}）装配失败：\n${server.lines.slice(-12).join('\n')}`)
    }
    await wait(250)
  }
  throw new Error(
    `演示服务（${expectedProfile}）180s 内未就绪：${lastError ?? '未知原因'}\n` +
      server.lines.slice(-12).join('\n'),
  )
}

/* ───────────────────────── 页面探针（只注入，不改仓库代码） ───────────────────────── */

/** 拦截 three 模块，在末尾追加 WebGLRenderer 子类，把实例暴露给验收脚本。 */
async function installThreeProbe(page) {
  const state = { intercepted: 0, error: null }
  await page.route('**/vendor/three.module.js', async (route) => {
    try {
      const response = await route.fetch()
      const body = await response.text()
      state.intercepted += 1
      const patch = `
;globalThis.__bioThreeProbed = globalThis.__bioThreeProbed || []
;(function () {
  try {
    const Original = WebGLRenderer
    class ProbedWebGLRenderer extends Original {
      constructor() {
        super(...arguments)
        const list = globalThis.__bioThreeProbed
        if (list.indexOf(this) === -1) list.push(this)
      }
    }
    WebGLRenderer = ProbedWebGLRenderer
  } catch (error) {
    globalThis.__bioThreeProbeError = String(error)
  }
})()
`
      const headers = { ...response.headers(), 'content-type': 'text/javascript' }
      // 追加补丁后 body 长度变了：不要让原 content-length 截断模块。
      delete headers['content-length']
      await route.fulfill({ status: 200, headers, body: body + patch })
    } catch (error) {
      state.error = error instanceof Error ? error.message : String(error)
      note(`[probe] three 模块拦截失败：${state.error}（将退回 GL 级计数）`)
      await route.continue()
    }
  })
  return state
}

/** 纯 WebGL 层探针：首帧时间 + draw calls/triangles + 纹理/缓冲存活数（兜底）。 */
async function installGlProbe(page) {
  await page.addInitScript(() => {
    const probe = {
      firstDrawAt: null,
      total: { drawCalls: 0, triangles: 0 },
      current: { drawCalls: 0, triangles: 0 },
      lastFrame: null,
      frames: [],
      texturesLive: 0,
      buffersLive: 0,
    }
    globalThis.__bioGlProbe = probe

    const TRIANGLES = 0x0004
    const TRIANGLE_STRIP = 0x0005
    const TRIANGLE_FAN = 0x0006
    const triangleCount = (mode, count, instances) => {
      if (!Number.isFinite(count) || count <= 0) return 0
      if (mode === TRIANGLES) return Math.floor(count / 3) * instances
      if (mode === TRIANGLE_STRIP || mode === TRIANGLE_FAN) {
        return Math.max(0, count - 2) * instances
      }
      return 0
    }
    const beginDraw = () => {
      probe.total.drawCalls += 1
      probe.current.drawCalls += 1
      if (probe.firstDrawAt === null) probe.firstDrawAt = performance.now()
    }
    const addTriangles = (mode, count, instances) => {
      const triangles = triangleCount(mode, count, instances)
      if (triangles === 0) return
      probe.total.triangles += triangles
      probe.current.triangles += triangles
    }

    const drawWrappers = [
      // name, modeIndex, countIndex, instanceIndex（非 instanced 用 -1）
      ['drawElements', 0, 1, -1],
      ['drawArrays', 0, 2, -1],
      ['drawElementsInstanced', 0, 1, 4],
      ['drawArraysInstanced', 0, 2, 3],
      ['drawRangeElements', 0, 3, -1],
    ]

    const wrapContextPrototype = (prototype) => {
      if (prototype === undefined || prototype === null || prototype.__bioGlProbed) return
      prototype.__bioGlProbed = true
      for (const [name, modeIndex, countIndex, instanceIndex] of drawWrappers) {
        const original = prototype[name]
        if (typeof original !== 'function') continue
        prototype[name] = function (...args) {
          beginDraw()
          const instances =
            instanceIndex >= 0 && typeof args[instanceIndex] === 'number'
              ? args[instanceIndex]
              : 1
          addTriangles(args[modeIndex], args[countIndex], instances)
          return original.apply(this, args)
        }
      }
      const wrapCreateDelete = (createName, deleteName, counter) => {
        const create = prototype[createName]
        if (typeof create === 'function') {
          prototype[createName] = function (...args) {
            probe[counter] += 1
            return create.apply(this, args)
          }
        }
        const remove = prototype[deleteName]
        if (typeof remove === 'function') {
          prototype[deleteName] = function (...args) {
            probe[counter] -= 1
            return remove.apply(this, args)
          }
        }
      }
      wrapCreateDelete('createTexture', 'deleteTexture', 'texturesLive')
      wrapCreateDelete('createBuffer', 'deleteBuffer', 'buffersLive')
    }

    const originalGetContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      const context = originalGetContext.call(this, type, ...rest)
      if (
        context !== null &&
        (type === 'webgl2' || type === 'webgl' || type === 'experimental-webgl')
      ) {
        wrapContextPrototype(Object.getPrototypeOf(context))
      }
      return context
    }

    const originalRaf = window.requestAnimationFrame
    if (typeof originalRaf === 'function') {
      window.requestAnimationFrame = function (callback) {
        return originalRaf.call(this, function (time) {
          if (probe.current.drawCalls > 0) {
            probe.lastFrame = {
              at: performance.now(),
              drawCalls: probe.current.drawCalls,
              triangles: probe.current.triangles,
            }
            probe.frames.push(probe.lastFrame)
            if (probe.frames.length > 240) probe.frames.shift()
            probe.current = { drawCalls: 0, triangles: 0 }
          }
          return callback(time)
        })
      }
    }
  })
}

async function installProbes(page) {
  await installGlProbe(page)
  return installThreeProbe(page)
}

/**
 * 等 three 模块探针捕获 renderer 实例。
 *
 * 拦截失败（代理/缓存/three 构建变化）不是基线失败：draw calls/triangles
 * 退回 GL 级计数，geometries/textures 记为 null（JSON `metrics.method =
 * gl-probe`），并在日志里说明。
 */
async function waitForThreeProbe(page, timeoutMs = 20_000) {
  try {
    await waitUntil(
      () => page.evaluate(() => (globalThis.__bioThreeProbed ?? []).length > 0),
      'three WebGLRenderer 实例',
      timeoutMs,
    )
    return true
  } catch {
    note(
      '[probe] 未捕获到 three renderer 实例：draw calls/triangles 用 GL 级计数，' +
        'geometries/textures 记为 null（不伪造）。',
    )
    return false
  }
}

/** 截断异常长的 console 错误，JSON 里保留可读原文。 */
function collectConsoleErrors(page) {
  const messages = []
  page.on('console', (message) => {
    if (message.type() === 'error') messages.push(`console: ${message.text()}`)
  })
  page.on('pageerror', (error) => messages.push(`pageerror: ${error.message}`))
  return messages
}

/* ───────────────────────── 指标读取 ───────────────────────── */

async function collectMetrics(page, selector) {
  return page.evaluate((canvasSelector) => {
    const canvas = document.querySelector(canvasSelector)
    if (canvas === null) throw new Error(`找不到画布：${canvasSelector}`)
    const rect = canvas.getBoundingClientRect()
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
    const debugInfo =
      gl === null ? null : gl.getExtension('WEBGL_debug_renderer_info')

    const renderers = globalThis.__bioThreeProbed ?? []
    const active = renderers.find((renderer) => renderer.domElement === canvas) ?? null
    const info = active === null ? null : active.info
    const glProbe = globalThis.__bioGlProbe ?? null
    const frames = glProbe === null ? [] : glProbe.frames
    const lastGlFrame = frames.length === 0 ? null : frames[frames.length - 1]

    return {
      method: active === null ? 'gl-probe' : 'three-renderer-info',
      canvas: {
        cssWidth: Math.round(rect.width * 100) / 100,
        cssHeight: Math.round(rect.height * 100) / 100,
        drawingBufferWidth: canvas.width,
        drawingBufferHeight: canvas.height,
        devicePixelRatio: globalThis.devicePixelRatio ?? null,
        rendererPixelRatio:
          active !== null && typeof active.getPixelRatio === 'function'
            ? active.getPixelRatio()
            : null,
      },
      webgl: gl === null
        ? null
        : {
            version: gl.getParameter(gl.VERSION),
            vendor: gl.getParameter(gl.VENDOR),
            renderer: gl.getParameter(gl.RENDERER),
            unmaskedVendor:
              debugInfo === null ? null : gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL),
            unmaskedRenderer:
              debugInfo === null ? null : gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL),
          },
      frame:
        lastGlFrame === null
          ? info === null
            ? null
            : {
                drawCalls: info.render.calls,
                triangles: info.render.triangles,
                points: info.render.points,
                lines: info.render.lines,
                source: 'three-renderer-info',
              }
          : {
              drawCalls: lastGlFrame.drawCalls,
              triangles: lastGlFrame.triangles,
              atMs: Math.round(lastGlFrame.at * 100) / 100,
              source: 'gl-probe-last-animation-frame',
            },
      // three 的 renderer.info 每调一次 render() 就重置；CAD3D 的坐标轴 gizmo
      // 会在主场景后再 render 一次（renderGizmo），所以 info 的快照是
      // **最后一次 render pass**，不是整帧。这里单列，避免误读。
      threeLastRenderPass:
        info === null
          ? null
          : {
              renderFrame: info.render.frame,
              drawCalls: info.render.calls,
              triangles: info.render.triangles,
              points: info.render.points,
              lines: info.render.lines,
            },
      memory:
        info === null
          ? {
              geometries: null,
              textures: glProbe === null ? null : glProbe.texturesLive,
              buffersLive: glProbe === null ? null : glProbe.buffersLive,
            }
          : {
              geometries: info.memory.geometries,
              textures: info.memory.textures,
              programs: Array.isArray(info.programs) ? info.programs.length : null,
            },
      firstFrame: {
        // 页面内 performance.now()：相对 navigationStart 的第一次 WebGL draw。
        firstDrawAtMs:
          glProbe === null || glProbe.firstDrawAt === null
            ? null
            : Math.round(glProbe.firstDrawAt * 100) / 100,
        lastGlFrameAtMs:
          lastGlFrame === null ? null : Math.round(lastGlFrame.at * 100) / 100,
        firstContentfulPaintMs: (() => {
          const entry = performance.getEntriesByName('first-contentful-paint')[0]
          return entry === undefined ? null : Math.round(entry.startTime * 100) / 100
        })(),
      },
      totals: glProbe === null ? null : { ...glProbe.total },
      probeError: globalThis.__bioThreeProbeError ?? null,
      jsHeapUsedBytes:
        typeof performance.memory === 'object' && performance.memory !== null
          ? performance.memory.usedJSHeapSize
          : null,
      rendererCount: renderers.length,
    }
  }, selector)
}

/** 等一次性 toast 消失，避免截图里盖着「正在加载模型…」的过程提示。 */
async function waitForToastsGone(page, timeoutMs = 8000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const visible = await page.evaluate(() => {
      for (const node of document.querySelectorAll('.bio-vtoast')) {
        const style = getComputedStyle(node)
        if (style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0) {
          return true
        }
      }
      return false
    })
    if (!visible) return
    await wait(250)
  }
}

async function settleFrames(page) {
  await page.evaluate(
    () =>
      new Promise((done) => {
        requestAnimationFrame(() => requestAnimationFrame(done))
      }),
  )
}

/* ───────────────────────── 结构 profile ───────────────────────── */

async function runStruct(chromium, chromePath) {
  const server = startServer('struct', STRUCT_PORT, STRUCT_DATA, STRUCT_WS)
  const result = {
    profile: 'struct',
    url: STRUCT_BASE,
    fixture: relative(REPO, STRUCT_FIXTURE),
    screenshot: relative(REPO, STRUCT_SHOT),
    screenshotSize: VIEWPORT,
    fixtureMembers: null,
    metrics: null,
    selection10k: null,
    consoleErrors: [],
  }

  let browser = null
  try {
    await waitForServer(STRUCT_BASE, 'struct', server)
    note(`[struct] 演示服务就绪：${STRUCT_BASE}`)

    browser = await chromium.launch({
      executablePath: chromePath ?? undefined,
      headless: HEADLESS,
      args: ['--no-sandbox'],
    })
    const page = await browser.newPage({ viewport: VIEWPORT })
    const consoleErrors = collectConsoleErrors(page)
    const probeState = await installProbes(page)

    await page.goto(
      VIEWPORT_HOST_MODE === null
        ? STRUCT_BASE
        : `${STRUCT_BASE}?bioViewportHost=${VIEWPORT_HOST_MODE}`,
      { waitUntil: 'domcontentloaded', timeout: 120_000 },
    )
    await page.waitForSelector('.bio-viewport canvas', { timeout: 120_000 })
    const threeProbeAvailable = await waitForThreeProbe(page)
    note('[struct] 视口已挂载')

    const fixture = JSON.parse(readFileSync(STRUCT_FIXTURE, 'utf8'))
    result.fixtureMembers = Array.isArray(fixture.members) ? fixture.members.length : null

    const openResponse = await fetch(`${STRUCT_BASE}api/struct/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ document: fixture, mode: 'editable' }),
    })
    const openBody = await openResponse.json().catch(() => null)
    if (!openResponse.ok) {
      throw new Error(`/api/struct/open 失败：HTTP ${openResponse.status} ${JSON.stringify(openBody?.error ?? null)}`)
    }
    await page.evaluate(() => window.dispatchEvent(new Event('bio:document-replaced')))

    await waitUntil(
      () =>
        page.evaluate(async () => {
          const { store } = await import('/plugins/bio-plugin-struct/store.js')
          return (store.geometry?.members?.length ?? 0) >= 70
        }),
      '三层框架模型进入 store',
      120_000,
    )
    await wait(1800)
    await settleFrames(page)
    await waitForToastsGone(page)

    result.metrics = await collectMetrics(page, '.bio-viewport canvas')
    await page.screenshot({ path: STRUCT_SHOT })
    note(
      `[struct] 截图 ${relative(REPO, STRUCT_SHOT)}；` +
        `draw calls=${result.metrics.frame?.drawCalls ?? '?'}，` +
        `triangles=${result.metrics.frame?.triangles ?? '?'}，` +
        `geometries=${result.metrics.memory?.geometries ?? '?'}，` +
        `textures=${result.metrics.memory?.textures ?? '?'}`,
    )

    if (SKIP_PERF) {
      result.selection10k = { skipped: true, reason: 'P343_SKIP_PERF=1' }
    } else {
      result.selection10k = await measureSelection10k(page)
    }
    result.consoleErrors = consoleErrors.slice(0, 20)
    result.probe = {
      interceptedThreeModules: probeState.intercepted,
      rendererInfoAvailable: threeProbeAvailable,
      error: probeState.error,
    }
  } finally {
    if (browser !== null) await browser.close().catch(() => {})
    await server.stop()
  }
  return result
}

/**
 * 约 10k 构件模型的选择耗时。
 *
 * 口径与 `docs/ui-mockups/real/p53-perf.mjs` 一致：
 *  - 模型：10×10 跨、30 层 → 10230 根构件（生成器默认截面/材料）；
 *  - 选中走正式通道 `bio:struct-select-request`，与模型树点选同一个入口；
 *  - `viewportOnly`：临时屏蔽 `bio:struct-selection-changed` 广播，只量
 *    store → 视口 sync（工作台不重绘）；
 *  - `withWorkbench`：真实整页（工作台模型树/属性面板按选择重绘）；
 *  - `frameViewport`：选择 + 等下一帧渲染。
 *  - 计时用 CDP `Performance.getMetrics().ScriptDuration` 差值（ms），
 *    每种口径 5 轮、2 轮热身，报中位数 / p90 / min / max。
 */
async function measureSelection10k(page) {
  const selection = {
    method:
      'CDP Performance.getMetrics ScriptDuration 差值；选中走 bio:struct-select-request；' +
      'viewportOnly 屏蔽 bio:struct-selection-changed 广播；5 轮，2 轮热身',
    model: { members: null, axisSpans: [10, 10], stories: 30 },
    timing: {},
    sets: {},
    skipped: false,
    reason: null,
  }

  try {
    const generated = await page.evaluate(async () => {
      const spans = (count, length) => Array.from({ length: count }, () => length)
      const post = async (url, body) => {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        const json = await response.json().catch(() => null)
        return { status: response.status, json }
      }
      const generateStarted = performance.now()
      const built = await post('/api/struct/generate', {
        options: {
          name: 'P343 10k 基线',
          axisX: { spans: spans(10, 6) },
          axisY: { spans: spans(10, 6) },
          stories: { heights: spans(30, 3.6), baseElevation: 0 },
          defaults: { materialName: 'C30' },
          want: { columns: true, beams: true, slabs: false, supports: true },
        },
      })
      const generateMs = Math.round(performance.now() - generateStarted)
      if (built.status !== 200) {
        return { ok: false, stage: 'generate', status: built.status, json: built.json }
      }
      const openStarted = performance.now()
      const opened = await post('/api/struct/open', {
        document: built.json.document,
        mode: 'editable',
      })
      const openMs = Math.round(performance.now() - openStarted)
      window.dispatchEvent(new Event('bio:document-replaced'))
      return {
        ok: opened.status === 200,
        stage: opened.status === 200 ? null : 'open',
        status: opened.status,
        members: built.json.document.members.length,
        generateMs,
        openMs,
      }
    })
    Object.assign(selection.timing, {
      generateMs: generated.generateMs ?? null,
      openResponseMs: generated.openMs ?? null,
    })
    if (!generated.ok) {
      throw new Error(`生成/打开 10k 模型失败（${generated.stage}，HTTP ${generated.status}）`)
    }

    const loadStarted = Date.now()
    let lastCount = -1
    let stable = 0
    await waitUntil(
      async () => {
        const count = await page.evaluate(async () => {
          const { store } = await import('/plugins/bio-plugin-struct/store.js')
          return store.geometry?.members?.length ?? 0
        })
        stable = count === lastCount && count >= 10_000 ? stable + 1 : 0
        lastCount = count
        return stable >= 2
      },
      '10k 模型进入 store 并稳定',
      180_000,
    )
    selection.timing.clientLoadMs = Date.now() - loadStarted
    selection.model.members = lastCount
    await settleFrames(page)

    // 10k 模型下的视口指标（与 3 层夹具分开记录，避免混淆）。
    selection.modelMetrics = await collectMetrics(page, '.bio-viewport canvas')

    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    const scriptSeconds = async () => {
      const metrics = (await cdp.send('Performance.getMetrics')).metrics
      const metric = metrics.find((entry) => entry.name === 'ScriptDuration')
      return metric === undefined ? 0 : metric.value
    }
    const nextFrame = () =>
      page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
      )
    const dispatch = (memberIds, skipWorkbench) =>
      page.evaluate(
        ({ ids, skip }) => {
          const originalDispatch = window.dispatchEvent
          if (skip) {
            window.dispatchEvent = function (event) {
              if (event?.type === 'bio:struct-selection-changed') return true
              return originalDispatch.call(this, event)
            }
          }
          try {
            window.dispatchEvent(
              new CustomEvent('bio:struct-select-request', {
                detail: { members: ids, nodes: [] },
              }),
            )
          } finally {
            window.dispatchEvent = originalDispatch
          }
        },
        { ids: memberIds, skip: skipWorkbench },
      )
    const measure = async (run) => {
      const before = await scriptSeconds()
      const started = Date.now()
      const value = await run()
      const wallMs = Date.now() - started
      const after = await scriptSeconds()
      return {
        scriptDurationMs: Math.round((after - before) * 1000 * 100) / 100,
        wallMs,
        value,
      }
    }

    const ids = await page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return (store.geometry?.members ?? [])
        .filter((member) => Number.isFinite(member?.id))
        .map((member) => member.id)
    })
    if (ids.length < 50) throw new Error(`模型只有 ${ids.length} 根构件，不足 50 根`)

    const clear = async () => {
      await dispatch([], true)
      await nextFrame()
    }
    const sets = { one: ids.slice(0, 1), fifty: ids.slice(0, 50) }
    const samples = {
      one: { viewportOnly: [], withWorkbench: [], frameViewport: [] },
      fifty: { viewportOnly: [], withWorkbench: [], frameViewport: [] },
    }

    for (let round = 0; round < 2; round += 1) {
      for (const key of ['one', 'fifty']) {
        await clear()
        await dispatch(sets[key], true)
        await nextFrame()
      }
    }

    const ROUNDS = 5
    for (let round = 0; round < ROUNDS; round += 1) {
      for (const key of ['one', 'fifty']) {
        await clear()
        samples[key].viewportOnly.push(await measure(() => dispatch(sets[key], true)))
        await clear()
        samples[key].withWorkbench.push(await measure(() => dispatch(sets[key], false)))
        await clear()
        samples[key].frameViewport.push(
          await measure(async () => {
            await dispatch(sets[key], true)
            await nextFrame()
          }),
        )
        await nextFrame()
      }
    }

    const summarize = (entries) => {
      const script = entries.map((entry) => entry.scriptDurationMs).sort((a, b) => a - b)
      const wall = entries.map((entry) => entry.wallMs).sort((a, b) => a - b)
      const pick = (values, ratio) => {
        const index = Math.min(values.length - 1, Math.max(0, Math.ceil(values.length * ratio) - 1))
        return values[index]
      }
      return {
        rounds: entries.map((entry) => ({ scriptDurationMs: entry.scriptDurationMs, wallMs: entry.wallMs })),
        scriptDurationMs: {
          median: pick(script, 0.5),
          p90: pick(script, 0.9),
          min: script[0],
          max: script[script.length - 1],
        },
        wallMs: {
          median: pick(wall, 0.5),
          p90: pick(wall, 0.9),
          min: wall[0],
          max: wall[wall.length - 1],
        },
      }
    }

    selection.rounds = ROUNDS
    for (const key of ['one', 'fifty']) {
      selection.sets[key] = {
        count: sets[key].length,
        viewportOnly: summarize(samples[key].viewportOnly),
        withWorkbench: summarize(samples[key].withWorkbench),
        frameViewport: summarize(samples[key].frameViewport),
      }
    }
  } catch (error) {
    selection.skipped = true
    selection.reason = error instanceof Error ? error.message : String(error)
    note(`[struct] SKIP 10k 选中耗时：${selection.reason}`)
  }

  return selection
}

/* ───────────────────────── CAD3D / arch-scheme ───────────────────────── */

async function createCad3dDemoScene(page, result) {
  const created = await page.evaluate(async () => {
    const post = async (body) => {
      const response = await fetch('/api/geo/objects', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      return {
        status: response.status,
        body: await response.json().catch(() => null),
      }
    }
    const results = []
    for (let index = 0; index < 5; index += 1) {
      results.push(
        await post({ kind: 'line', start: [index - 2, -2, 0], end: [index - 2, 2, 0] }),
      )
    }
    results.push(await post({ kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 2 }))
    return results
  })
  const failed = created.filter((entry) => entry.status !== 200)
  if (failed.length > 0) {
    throw new Error(`创建 CAD3D 演示曲线失败：${JSON.stringify(failed[0]?.body?.error ?? null)}`)
  }
  await page.evaluate(() => globalThis.__cad3dGeo.session.load())
  await waitUntil(
    () => page.evaluate(() => globalThis.__cad3dGeo.state().document.objects.length >= 6),
    'CAD3D 文档 6 个曲线对象',
    60_000,
  )
  result.scene = { curves: 6, solidBodies: 0 }
  note('[cad3d] 已创建 5 条直线 + 1 个圆')
}

async function createCad3dSolid(page, result) {
  const status = await fetch(`${CAD3D_BASE}api/solid/status`, {
    signal: AbortSignal.timeout(10_000),
  })
  const body = await status.json().catch(() => null)
  const ready = status.ok && body?.ok === true
  // `bodies` 是数量（number）；兼容旧实现可能给数组。
  const bodyCount = (snapshot) => {
    if (typeof snapshot?.bodies === 'number') return snapshot.bodies
    if (Array.isArray(snapshot?.bodies)) return snapshot.bodies.length
    return null
  }
  result.solidKernel = {
    ready,
    backend: body?.backend ?? null,
    occtVersion: body?.capabilities?.occtVersion ?? null,
    bodiesBefore: bodyCount(body),
  }
  if (!ready) {
    note('[cad3d] 三维内核未就绪：跳过实体，保留曲线场景')
    return
  }

  for (const commandId of ['cad3d.create.box', 'cad3d.create.cylinder']) {
    const found = await activateTabForCommand(page, commandId)
    if (!found) {
      result.solidKernel.skipped = `功能区找不到 ${commandId}`
      note(`[cad3d] 跳过 ${commandId}：功能区未找到`)
      continue
    }
    await clickCommand(page, commandId)
    await waitUntil(
      async () => {
        const probe = await fetch(`${CAD3D_BASE}api/solid/status`, {
          signal: AbortSignal.timeout(5000),
        })
        const snapshot = await probe.json().catch(() => null)
        const bodies =
          typeof snapshot?.bodies === 'number'
            ? snapshot.bodies
            : Array.isArray(snapshot?.bodies)
              ? snapshot.bodies.length
              : 0
        return bodies > (result.solidKernel.bodiesBefore ?? 0) + result.scene.solidBodies
      },
      `CAD3D 实体 +1（${commandId}）`,
      60_000,
    )
    result.scene.solidBodies += 1
    result.solidKernel.bodiesBefore = null
  }
  const finalStatus = await fetch(`${CAD3D_BASE}api/solid/status`, {
    signal: AbortSignal.timeout(10_000),
  })
  const finalBody = await finalStatus.json().catch(() => null)
  result.solidKernel.bodiesAfter =
    typeof finalBody?.bodies === 'number'
      ? finalBody.bodies
      : Array.isArray(finalBody?.bodies)
        ? finalBody.bodies.length
        : null
  note(`[cad3d] 三维内核就绪：共 ${result.solidKernel.bodiesAfter ?? '?'} 个实体`)
}

async function runCad3d(chromium, chromePath) {
  const server = startServer('arch-scheme', CAD3D_PORT, CAD3D_DATA, CAD3D_WS)
  const result = {
    profile: 'arch-scheme',
    url: CAD3D_BASE,
    screenshot: relative(REPO, CAD3D_SHOT),
    screenshotSize: VIEWPORT,
    scene: null,
    solidKernel: null,
    metrics: null,
    consoleErrors: [],
  }

  let browser = null
  try {
    await waitForServer(CAD3D_BASE, 'arch-scheme', server)
    note(`[cad3d] 演示服务就绪：${CAD3D_BASE}`)

    browser = await chromium.launch({
      executablePath: chromePath ?? undefined,
      headless: HEADLESS,
      args: ['--no-sandbox'],
    })
    const page = await browser.newPage({ viewport: VIEWPORT })
    const consoleErrors = collectConsoleErrors(page)
    const probeState = await installProbes(page)

    await page.goto(CAD3D_BASE, { waitUntil: 'domcontentloaded', timeout: 120_000 })
    await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 120_000 })
    await page.waitForFunction(() => globalThis.__cad3dGeo !== undefined, null, {
      timeout: 120_000,
    })
    const threeProbeAvailable = await waitForThreeProbe(page)
    note('[cad3d] 视口已挂载')

    await createCad3dDemoScene(page, result)
    try {
      await createCad3dSolid(page, result)
    } catch (error) {
      result.solidKernel = {
        ...(result.solidKernel ?? { ready: false }),
        skipped: error instanceof Error ? error.message : String(error),
      }
      note(`[cad3d] SKIP 实体创建：${result.solidKernel.skipped}`)
    }

    await settleFrames(page)
    await wait(1500)
    await settleFrames(page)
    await waitForToastsGone(page)

    result.metrics = await collectMetrics(page, 'canvas.bio-cad3d-canvas')
    await page.screenshot({ path: CAD3D_SHOT })
    note(
      `[cad3d] 截图 ${relative(REPO, CAD3D_SHOT)}；` +
        `draw calls=${result.metrics.frame?.drawCalls ?? '?'}，` +
        `triangles=${result.metrics.frame?.triangles ?? '?'}，` +
        `geometries=${result.metrics.memory?.geometries ?? '?'}，` +
        `textures=${result.metrics.memory?.textures ?? '?'}`,
    )

    result.consoleErrors = consoleErrors.slice(0, 20)
    result.probe = {
      interceptedThreeModules: probeState.intercepted,
      rendererInfoAvailable: threeProbeAvailable,
      error: probeState.error,
    }
  } finally {
    if (browser !== null) await browser.close().catch(() => {})
    await server.stop()
  }
  return result
}

/* ───────────────────────── 主流程 ───────────────────────── */

async function main() {
  const profileArg = process.argv.find((argument) => argument.startsWith('--profile='))
  const profile = profileArg === undefined ? 'all' : profileArg.slice('--profile='.length)
  if (!['all', 'struct', 'cad3d'].includes(profile)) {
    throw new Error(`未知 --profile=${profile}；可用：all / struct / cad3d`)
  }

  mkdirSync(OUT_DIR, { recursive: true })
  const chromium = await loadChromium()
  const chromePath = resolveChromePath(chromium)
  if (chromePath === null) {
    console.error(
      '找不到 Chromium 可执行文件：设置 BIO_CHROME=/path/to/chrome，' +
        '或运行 pnpm exec playwright install chromium。',
    )
    process.exit(2)
  }
  note(`Chromium：${chromePath}`)
  note(`Playwright headless=${HEADLESS}，viewport=${VIEWPORT.width}×${VIEWPORT.height}`)

  const baseline = {
    phase: 'Phase 0',
    title: '三维视口内核迁移基线',
    generatedAt: new Date().toISOString(),
    commit: gitCommit(),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      headless: HEADLESS,
      chromeExecutable: chromePath,
      viewport: VIEWPORT,
      playwright:
        typeof chromium.name === 'function' ? chromium.name() : 'playwright (chromium)',
    },
    method: {
      rendererInfo:
        'page.route 拦截 /vendor/three.module.js，在模块末尾用 WebGLRenderer 子类把实例记录到 __bioThreeProbed；' +
        'geometries/textures 取 renderer.info.memory。',
      frame:
        'draw calls / triangles 取 GL 层一个 requestAnimationFrame 窗口内的全部 draw 调用（含 gizmo 等额外 pass）；' +
        'threeLastRenderPass 另列为 renderer.info 最后一次 render 的快照（CAD3D 会先画主场景再画坐标轴 gizmo，info 只保留后者）。',
      firstFrame:
        '页面内 performance.now() 相对 navigationStart 的第一次 WebGL draw（drawElements/drawArrays/instanced 包装）；不是 FCP/LCP。',
      selection:
        'CDP Performance.getMetrics().ScriptDuration 差值；10×10 跨 × 30 层 = 10230 根构件；' +
        '选中走 bio:struct-select-request（与模型树点选同一入口）。',
    },
    limitations: [
      'headless Chromium 使用 SwiftShader 软件光栅（webgl.unmaskedRenderer 有记录），draw calls/首帧/triangles 不代表真实 GPU 机器。',
      '首帧是第一次 WebGL draw 的页面内时间，不是 FCP/LCP，也不含页面加载前的人为等待。',
      'draw calls/triangles 是 GL 层按动画帧统计的全部 draw 调用；geometries/textures 来自 three.js WebGLRenderer.info。通过拦截 three 模块追加热补丁读取 renderer 实例，未修改仓库业务代码；拦截失败时退回 GL 级计数（metrics.method 会标 gl-probe）。',
      'CAD3D 每帧先 render 主场景再 render 坐标轴 gizmo，renderer.info 只保留最后一次 pass；因此 frame 用 GL 层整帧计数，threeLastRenderPass 单列，两者不可混读。',
      '10k 选中只覆盖结构 profile；CAD3D 没有等价的 10k 场景，不伪造数据。',
      '未测：100k 曲线/构件的 draw calls、GPU 显存/视口内存。JSON 的 jsHeapUsedBytes 是整页 JS 堆，不等于 GPU 内存。',
      'Phase 0 不修改 struct/cad3d 现有视口实现；截图与数字只是迁移前基线。',
    ],
    struct: null,
    cad3d: null,
    errors: [],
  }

  try {
    if (profile === 'all' || profile === 'struct') {
      note('=== 结构视口基线 ===')
      baseline.struct = await runStruct(chromium, chromePath)
    }
    if (profile === 'all' || profile === 'cad3d') {
      note('=== CAD3D 视口基线 ===')
      baseline.cad3d = await runCad3d(chromium, chromePath)
    }
  } catch (error) {
    const message = error instanceof Error ? error.stack ?? error.message : String(error)
    baseline.errors.push(message)
    errors.push(message)
    console.error(message)
  }

  // 单 profile 复跑时保留上一次另一侧的基线，不把 JSON 覆盖成半边。
  if (profile !== 'all' && existsSync(JSON_PATH)) {
    try {
      const previous = JSON.parse(readFileSync(JSON_PATH, 'utf8'))
      if (baseline.struct === null && previous.struct != null) baseline.struct = previous.struct
      if (baseline.cad3d === null && previous.cad3d != null) baseline.cad3d = previous.cad3d
      baseline.log = [...(Array.isArray(previous.log) ? previous.log : []), ...log]
    } catch {
      // 旧 JSON 坏了不阻塞本次采集；本次只写自己这一侧。
    }
  }
  baseline.log = log
  writeFileSync(JSON_PATH, `${JSON.stringify(baseline, null, 2)}\n`, 'utf8')
  note(`基线 JSON：${relative(REPO, JSON_PATH)}`)

  if (errors.length > 0) {
    console.error(`\n基线采集失败（${errors.length} 项），详见 JSON errors。`)
    process.exitCode = 1
  } else {
    console.log('\n基线采集完成。')
  }
}

await main()
