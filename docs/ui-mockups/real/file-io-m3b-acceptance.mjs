/**
 * **统一文件 IO M3 缺口补齐**真机验收：
 *
 *  1. 2D：`BIO_SERVER_FILES=1` 下按本机路径打开 DXF（自动把所在目录提升为
 *     工作区根），打开后 Ctrl+S / 保存写回同一路径；拖放上传 DXF 也走同一
 *     打开端点；
 *  2. 3D：把 `.3dm` / `.dxf` 拖进窗口 → 分别走 3dm 导入与 DXF 追加导入；
 *  3. `serverFiles` 动态根：工作区根新增后 `/api/file-io` 的 roots 立即同步。
 *
 * 自起演示服务（隔离 `/tmp/file-io-m3b-*`，端口默认 5955 / 5965），不碰 5199。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/file-io-m3b-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/file-io-m3b-verify-log.txt`
 */
import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { export3dm } from '../../../packages/bio-3dm/dist/index.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE =
  process.env.DRAFT_MODULE ?? resolve(REPO, '../draft-rs/pkg/draft_io.js')
const ROOT = '/tmp/file-io-m3b'
const DATA_2D = join(ROOT, 'data-2d')
const WORKSPACE_2D = join(ROOT, 'workspace-2d')
const FILES_2D = join(ROOT, 'files-2d')
const DATA_3D = join(ROOT, 'data-3d')
const WORKSPACE_3D = join(ROOT, 'workspace-3d')
const DXF_PATH = join(FILES_2D, 'plan.dxf')
const MINIMAL_DXF = resolve(REPO, 'examples/bio-demo-web/assets/draft-fixtures/minimal.dxf')
const THREE_DM_PATH = join(ROOT, 'fixture.3dm')
const LOG_PATH = resolve(HERE, 'file-io-m3b-verify-log.txt')

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面 / 服务可能正在切换或请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

async function freePort(start) {
  for (let offset = 0; offset < 12; offset += 1) {
    const port = start + offset
    try {
      const server = await import('node:http').then(({ createServer }) => createServer())
      await new Promise((resolveListen, reject) => {
        server.once('error', reject)
        server.listen(port, '127.0.0.1', resolveListen)
      })
      await new Promise((resolveClose) => server.close(resolveClose))
      return port
    } catch {
      // 换下一个端口。
    }
  }
  throw new Error(`从 ${start} 起找不到空闲端口。`)
}

async function startServer({ port, profile, dataDir, workspaceDir, env = {}, tag }) {
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      BIO_PROFILE: profile,
      BIO_DATA_DIR: dataDir,
      BIO_WORKSPACE_DIR: workspaceDir,
      DRAFT_MODULE,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  note(`${tag} 演示服务 PID=${child.pid}（端口 ${port}，profile=${profile}）`)
  let buffer = ''
  const collect = (chunk, prefix = '') => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) {
      lines.push(`${prefix}${line}`)
      if (line.includes('已启动') || line.includes('文件 IO：')) note(`${tag} SERVER ${line}`)
    }
  }
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => collect(chunk))
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => collect(chunk, '[stderr] '))
  const started = Date.now()
  while (Date.now() - started < 180000) {
    if (lines.some((line) => line.includes('已启动'))) return { child, base: `http://127.0.0.1:${port}/` }
    if (child.exitCode !== null) {
      throw new Error(`${tag} 服务提前退出（exit=${child.exitCode}）：\n${lines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`${tag} 服务 180000 ms 内没有启动：\n${lines.join('\n')}`)
}

async function stopServer(child) {
  if (child === null || child === undefined || child.exitCode !== null) return
  const exited = new Promise((resolveExit) => child.once('exit', resolveExit))
  child.kill('SIGTERM')
  const timeout = new Promise((resolveTimeout) => setTimeout(resolveTimeout, 8000, 'timeout'))
  const result = await Promise.race([exited, timeout])
  if (result === 'timeout') {
    child.kill('SIGKILL')
    await new Promise((resolveExit) => child.once('exit', resolveExit))
  }
}

function jsonRequest(base, path, init) {
  return fetch(`${base}${String(path).replace(/^\//, '')}`, init)
    .then(async (response) => {
      const text = await response.text()
      let json = null
      try {
        json = JSON.parse(text)
      } catch {
        json = null
      }
      return { status: response.status, json, text }
    })
}
const postJson = (base, path, body, options = {}) =>
  jsonRequest(base, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body ?? {}),
    ...options,
  })

async function launchPage(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  await page.goto(base, { waitUntil: 'domcontentloaded' })
  return { page, pageErrors, consoleErrors }
}

const THREE_DM_FIXTURE = {
  format: 'bio-arch',
  version: 6,
  units: 'm',
  tolerance: 1e-6,
  layers: [
    { id: 'ly-1', name: '结构', color: '#ff8000', visible: true, locked: false, order: 0 },
    { id: 'ly-2', name: '梁', visible: true, locked: false, order: 1, parentId: 'ly-1' },
  ],
  currentLayerId: 'ly-1',
  counters: { point: 2, curve: 2, surface: 0, mesh: 0, annotation: 0, layer: 2, block: 0 },
  objects: [
    { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
    { kind: 'point', id: 'pt-2', layerId: 'ly-2', point: [2, 0, 0] },
    {
      kind: 'arc',
      id: 'cv-1',
      layerId: 'ly-1',
      center: [0, 0, 0],
      normal: [0, 0, 1],
      radius: 1,
      startAngle: 0,
      endAngle: Math.PI * 2,
    },
    {
      kind: 'ellipse',
      id: 'cv-2',
      layerId: 'ly-2',
      center: [2, 0, 0],
      normal: [0, 0, 1],
      xAxis: [1, 0, 0],
      majorRadius: 1,
      minorRadius: 0.4,
      startAngle: 0,
      endAngle: Math.PI * 2,
    },
  ],
}

let browser = null
let server2d = null
let server3d = null
let exitCode = 1
try {
  if (!existsSync(CHROME)) throw new Error(`缺少 Chromium：${CHROME}`)
  rmSync(ROOT, { recursive: true, force: true })
  mkdirSync(DATA_2D, { recursive: true })
  mkdirSync(WORKSPACE_2D, { recursive: true })
  mkdirSync(FILES_2D, { recursive: true })
  mkdirSync(DATA_3D, { recursive: true })
  mkdirSync(WORKSPACE_3D, { recursive: true })
  const dxfBytes = readFileSync(MINIMAL_DXF)
  writeFileSync(DXF_PATH, dxfBytes)
  const threeDmFixture = export3dm(THREE_DM_FIXTURE)
  writeFileSync(THREE_DM_PATH, Buffer.from(threeDmFixture.bytes))
  const dxfBase64 = dxfBytes.toString('base64')
  const threeDmBase64 = readFileSync(THREE_DM_PATH).toString('base64')
  note(`夹具：2D DXF ${DXF_PATH}（${dxfBytes.length} B）；3D 3dm ${THREE_DM_PATH}`)

  /* ═══════════════ A. 2D：自动提升工作区根 + 按路径打开 + 保存回写 + 拖放 ═══════════════ */
  const port2d = await freePort(5955)
  server2d = await startServer({
    port: port2d,
    profile: 'cad-only',
    dataDir: DATA_2D,
    workspaceDir: WORKSPACE_2D,
    env: { BIO_SERVER_FILES: '1' },
    tag: '[2D]',
  })
  const base2d = server2d.base
  const capsBefore = await jsonRequest(base2d, '/api/file-io')
  expect(
    capsBefore.status === 200 &&
      capsBefore.json?.capabilities?.serverFiles === true &&
      capsBefore.json?.capabilities?.localFiles === true &&
      capsBefore.json.capabilities.roots.includes(realpathSync(WORKSPACE_2D)),
    'M3b-1 serverFiles=1：默认工作区根并入文件 IO 允许根',
    JSON.stringify(capsBefore.json?.capabilities),
  )
  const initialRoots = await jsonRequest(base2d, '/api/workspace/roots')
  expect(
    initialRoots.status === 200 &&
      initialRoots.json?.roots?.some((root) => root.path === realpathSync(WORKSPACE_2D)),
    'M3b-2 初始工作区根已登记',
  )

  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const opened2d = await launchPage(browser, base2d)
  const page2d = opened2d.page
  await waitUntil(
    async () =>
      await page2d.evaluate(
        () => window.__draftViewportApi?.commandState?.().drawingLoaded === true,
      ),
    '2D 视口就绪',
    60000,
  )
  note('[2D] 视口就绪，打开「文件 → 打开」')
  await page2d.locator('.bio-shell-ribbon-tab[data-tab="file"]').first().click()
  await page2d.locator('[data-command="cad.cmd.fileOpen"]').first().click()
  await page2d.locator('[data-role="cad-file-open"]').first().waitFor({ state: 'visible', timeout: 30000 })
  note('[2D] 打开对话框出现，点「从本机选择…」')
  await page2d.locator('[data-role="cad-file-open-local"]').first().click()
  const pathInput = page2d.locator('input[data-role="file-io-path"]').first()
  await pathInput.waitFor({ state: 'visible', timeout: 30000 })
  await pathInput.fill(DXF_PATH)
  note('[2D] 路径输入完成，确认选择本机路径')
  const [rootResponse] = await Promise.all([
    page2d.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/workspace/roots',
      { timeout: 60000 },
    ),
    page2d.locator('button[data-action="confirm"]:visible').first().click(),
  ])
  // 不读这个响应的 body：客户端自己的 fetch 也不消费它（只看 ok），
  // Playwright 在该 fetch 未消费 body 时读 body 会一直等。改由 Node 重新
  // GET 根列表验证落盘结果。
  const rootsAfterPick = await waitUntil(
    async () => {
      const listed = await jsonRequest(base2d, '/api/workspace/roots')
      return listed.json?.roots?.some((root) => root.path === realpathSync(FILES_2D))
        ? listed.json
        : null
    },
    '自动提升的工作区根出现在根列表',
    30000,
  )
  note('[2D] 工作区根 POST 已返回')
  expect(
    rootResponse.status() === 200 &&
      rootsAfterPick?.roots?.some((root) => root.path === realpathSync(FILES_2D)),
    'M3b-3 选择本机 DXF 时自动把所在目录登记为工作区根',
    JSON.stringify(rootsAfterPick?.roots?.map((root) => root.path)),
  )
  await waitUntil(
    async () =>
      (await page2d.locator('[data-role="cad-file-open-name"]').first().inputValue()) === 'plan.dxf',
    '打开对话框回填本机文件名',
    30000,
  )
  note('[2D] 文件名回填完成，点击打开')
  const [open2dResponse] = await Promise.all([
    page2d.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/draft/open',
      { timeout: 60000 },
    ),
    page2d.locator('button.bio-cad-dialog-btn.is-primary:visible').first().click(),
  ])
  const open2dBody = await open2dResponse.json()
  note('[2D] /api/draft/open 已返回')
  expect(
    open2dResponse.status() === 200 &&
      open2dBody?.name === 'plan.dxf' &&
      open2dBody?.path === realpathSync(DXF_PATH),
    'M3b-4 按本机路径打开 DXF（/api/draft/open source=path）200',
    JSON.stringify({ name: open2dBody?.name, path: open2dBody?.path }),
  )
  note(
    `[2D] open 后状态：${JSON.stringify(
      await page2d.evaluate(() => {
        const state = window.__draftViewportApi?.commandState?.()
        return state === undefined || state === null
          ? null
          : {
              fileName: state.fileName,
              filePath: state.filePath,
              dirty: state.dirty,
              drawingLoaded: state.drawingLoaded,
            }
      }),
    )}`,
  )
  await waitUntil(
    async () =>
      await page2d.evaluate(
        (expectedPath) =>
          window.__draftViewportApi?.commandState?.().fileName === 'plan.dxf' &&
          window.__draftViewportApi.commandState().filePath === expectedPath &&
          window.__draftViewportApi.commandState().dirty === false,
        DXF_PATH,
      ),
    '2D 打开本地文件后的身份',
    30000,
  )
  expect(true, 'M3b-5 2D 身份切到本机路径（fileName/path/dirty）')
  const capsAfter = await jsonRequest(base2d, '/api/file-io')
  expect(
    capsAfter.json?.capabilities?.roots?.includes(realpathSync(FILES_2D)),
    'M3b-6 新工作区根立即进入 /api/file-io 允许根',
    JSON.stringify(capsAfter.json?.capabilities?.roots),
  )

  const mtimeBefore = existsSync(DXF_PATH) ? readFileSync(DXF_PATH).length : 0
  const [save2dResponse] = await Promise.all([
    page2d.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/draft/save',
      { timeout: 60000 },
    ),
    page2d.evaluate(() => window.__draftViewportApi.saveFile()),
  ])
  const save2dBody = await save2dResponse.json()
  expect(
    save2dResponse.status() === 200 &&
      save2dBody?.savedPath === realpathSync(DXF_PATH) &&
      mtimeBefore > 0,
    'M3b-7 本机 DXF 打开后「保存」写回原路径',
    JSON.stringify({ savedPath: save2dBody?.savedPath, bytes: save2dBody?.bytes }),
  )
  expect(
    await page2d.evaluate(
      (expectedPath) => window.__draftViewportApi.commandState().filePath === expectedPath,
      DXF_PATH,
    ),
    'M3b-8 保存后仍保持本机路径身份',
  )

  const [drop2dResponse] = await Promise.all([
    page2d.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/draft/open',
      { timeout: 60000 },
    ),
    page2d.evaluate(
      ({ content, name }) => {
        const file = new File([content], name, { type: 'application/dxf' })
        const dataTransfer = new DataTransfer()
        dataTransfer.items.add(file)
        window.dispatchEvent(
          new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }),
        )
      },
      { content: dxfBytes.toString('utf8'), name: 'minimal.dxf' },
    ),
  ])
  expect(
    drop2dResponse.status() === 200,
    'M3b-9 拖放 DXF 到二维窗口 → /api/draft/open 200',
    String(drop2dResponse.status()),
  )
  await waitUntil(
    async () =>
      await page2d.evaluate(
        () => window.__draftViewportApi?.commandState?.().fileName === 'minimal.dxf',
      ),
    '2D 拖放后图纸名',
    30000,
  )
  expect(true, 'M3b-10 2D 拖放上传来源打开成功（fileName=minimal.dxf）')

  const unexpected2d = {
    page: opened2d.pageErrors,
    console: opened2d.consoleErrors.filter((text) => !/favicon|net::ERR_|Failed to load resource/.test(text)),
  }
  expect(unexpected2d.page.length === 0, 'M3b-11 2D 无 pageerror', unexpected2d.page.join(' | '))
  expect(unexpected2d.console.length === 0, 'M3b-12 2D 无异常 console error', unexpected2d.console.join(' | '))

  /* ═══════════════ B. 3D：窗口拖放 .3dm / .dxf ═══════════════ */
  const port3d = await freePort(5965)
  server3d = await startServer({
    port: port3d,
    profile: 'modeling',
    dataDir: DATA_3D,
    workspaceDir: WORKSPACE_3D,
    tag: '[3D]',
  })
  const base3d = server3d.base
  const opened3d = await launchPage(browser, base3d)
  const page3d = opened3d.page
  await page3d.waitForSelector('.bio-cad3d-viewport', { timeout: 120000 })
  await page3d.waitForSelector('.bio-geo-panel', { timeout: 120000 })
  await page3d.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 120000 })
  await waitUntil(
    async () => (await page3d.evaluate(() => window.__cad3dGeo.state())).loaded === true,
    '3D 几何会话加载完成',
    60000,
  )

  const [drop3dmResponse] = await Promise.all([
    page3d.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/geo/import-3dm',
      { timeout: 60000 },
    ),
    page3d.evaluate(
      ({ base64, name }) => {
        const binary = atob(base64)
        const bytes = new Uint8Array(binary.length)
        for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
        const file = new File([bytes], name, { type: 'application/octet-stream' })
        const dataTransfer = new DataTransfer()
        dataTransfer.items.add(file)
        window.dispatchEvent(
          new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }),
        )
      },
      { base64: threeDmBase64, name: 'drop-fixture.3dm' },
    ),
  ])
  const drop3dmBody = await drop3dmResponse.json()
  expect(
    drop3dmResponse.status() === 200 && drop3dmBody?.ok === true,
    'M3b-13 拖放 .3dm 到三维窗口 → /api/geo/import-3dm 200',
    drop3dmResponse.status === 200 ? '' : JSON.stringify(drop3dmBody),
  )
  await waitUntil(
    async () => {
      const state = await page3d.evaluate(() => window.__cad3dGeo.state())
      return state.document?.objects?.length >= 4
    },
    '3D 3dm 导入后对象出现',
    60000,
  )
  const after3dm = await page3d.evaluate(() => window.__cad3dGeo.state())
  expect(
    after3dm.document.objects.length === 4,
    'M3b-14 3dm 导入后文档 4 个对象',
    String(after3dm.document.objects.length),
  )

  const [dropDxf3dResponse] = await Promise.all([
    page3d.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/geo/import-dxf',
      { timeout: 60000 },
    ),
    page3d.evaluate(
      ({ base64, name }) => {
        const binary = atob(base64)
        const bytes = new Uint8Array(binary.length)
        for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
        const file = new File([bytes], name, { type: 'application/dxf' })
        const dataTransfer = new DataTransfer()
        dataTransfer.items.add(file)
        window.dispatchEvent(
          new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }),
        )
      },
      { base64: dxfBase64, name: 'drop-curves.dxf' },
    ),
  ])
  const dropDxf3dBody = await dropDxf3dResponse.json()
  expect(
    dropDxf3dResponse.status() === 200 &&
      dropDxf3dBody?.ok === true &&
      dropDxf3dBody?.count > 0,
    'M3b-15 拖放 .dxf 到三维窗口 → /api/geo/import-dxf 200 + count>0',
    JSON.stringify({ count: dropDxf3dBody?.count, error: dropDxf3dBody?.error }),
  )
  await waitUntil(
    async () => {
      const state = await page3d.evaluate(() => window.__cad3dGeo.state())
      return state.document?.objects?.length > 4
    },
    '3D DXF 追加导入后对象增加',
    60000,
  )
  const afterDxf = await page3d.evaluate(() => window.__cad3dGeo.state())
  expect(
    afterDxf.document.objects.length > after3dm.document.objects.length,
    'M3b-16 DXF 追加导入后对象数增加',
    `${after3dm.document.objects.length} → ${afterDxf.document.objects.length}`,
  )

  const unexpected3d = {
    page: opened3d.pageErrors,
    console: opened3d.consoleErrors.filter((text) => !/favicon|net::ERR_|Failed to load resource/.test(text)),
  }
  expect(unexpected3d.page.length === 0, 'M3b-17 3D 无 pageerror', unexpected3d.page.join(' | '))
  expect(unexpected3d.console.length === 0, 'M3b-18 3D 无异常 console error', unexpected3d.console.join(' | '))

  await browser.close()
  browser = null
  exitCode = checks.every((check) => check.pass) ? 0 : 1
} catch (error) {
  note(`FAIL 验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  exitCode = 1
} finally {
  try {
    await browser?.close()
  } catch {
    // 关闭失败不覆盖原始验收结果。
  }
  await stopServer(server2d?.child ?? null)
  await stopServer(server3d?.child ?? null)
  const passed = checks.filter((check) => check.pass).length
  note(`\n结果：${passed}/${checks.length} 通过（exit=${exitCode}）`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exit(exitCode)
}
