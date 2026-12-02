/**
 * P351 真机验收：三维视口 Phase 5 —— 领域 provider 化。
 *
 * 覆盖（真实 Chromium + WebGL，>=40 断言）：
 *
 *  A. **内核 provider 契约 v2**：真实 `createViewportHost` 上注册多 provider；
 *     `SceneProvider.build/update/dispose`、`OverlayProvider.attach/update/render`、
 *     `PickProvider.pickables/resolve`、对象所有权（移除/销毁时倒序释放）、
 *     `dispatchSceneChange` 按注册顺序广播、三类 id 快照、重复 id 报错、
 *     build 失败清理、真实 dispose 倒序。
 *  B. **结构视口 provider 接入**：`struct-model` / `struct-results` /
 *     `struct-pick` / `struct-overlay` 已注册；模型/荷载/结果/选择/隐藏/色条
 *     仍走同一 store 语义；实体模式拾取经过 PickProvider；色条经过
 *     OverlayProvider（内容签名短路，不每帧重写）。
 *  C. **钢 D/C 云图**：色条 328 / 刻度左条右 / 无 provider 脚注，仍由
 *     `struct-overlay` 渲染。
 *  D. **旧路径回退**：`?bioViewportHost=legacy` 不建宿主，但仍是同一批
 *     provider 实例驱动（`providers.mode === 'legacy'`），色条照常工作。
 *  E. **CAD3D 后置证据**：CAD3D 视口仍自建 renderer、未 import
 *     `createViewportHost`；`geo-viewport` 的 Phase 3 剖切接入未破坏。
 *  F. **性能门禁**：`p351-baseline.json`（本 worktree 真机采集）与 Phase 0/1
 *     基线 JSON 对比：draw calls / 首帧 / 10k 选中 ≤ +10%。
 *  G. **环境**：0 pageerror / 0 console error。
 *
 * 端口 5551（`BIO_P351_PORT` 可覆盖），数据在 `/tmp/p351-acc-*`。运行前先
 * `pnpm run build`，并先生成 `p351-baseline.json`：
 *   node docs/viewport-core-migration-baseline.mjs --profile=struct \
 *     --out=docs/ui-mockups/real/p351-baseline.json --shot-prefix=p351
 *
 * 用法（仓库根）：
 *   node docs/ui-mockups/real/p351-acceptance.mjs
 *   BIO_P351_SKIP_PERF=1 node ...   # 跳性能门禁
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const PORT = Number(process.env.BIO_P351_PORT ?? 5551)
const DATA_DIR = '/tmp/p351-acc-data'
const WORKSPACE_DIR = '/tmp/p351-acc-ws'
const LOG_PATH = resolve(HERE, 'p351-verify-log.txt')
const PERF_PATH = resolve(HERE, 'p351-perf.json')
const BASELINE_PATH = resolve(HERE, 'p351-baseline.json')
const PHASE0_PATH = resolve(HERE, 'p343-baseline.json')
const PHASE1_PATH = resolve(HERE, 'p345-baseline.json')
const SKIP_PERF = process.env.BIO_P351_SKIP_PERF === '1'

const STEEL_RUN = 'steel.run'
const STEEL_CLOUD = 'steel.cloud'

const log = []
const checks = []
const badge = (value) => (value === undefined ? '?' : String(value))

const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

let BASE = ''
async function waitUntil(predicate, label, timeout = 90_000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await predicate()) return
    await wait(150)
  }
  throw new Error(`等待超时：${label}`)
}

async function requestJson(path, init) {
  const response = await fetch(`${BASE}${String(path).replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}
const getJson = (path) => requestJson(path, { headers: { accept: 'application/json' } })

async function pickPort() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = PORT + attempt * 10
    try {
      await fetch(`http://127.0.0.1:${candidate}/`, { signal: AbortSignal.timeout(600) })
    } catch (error) {
      if (error instanceof Error && /abort|timed? ?out/i.test(error.message)) continue
      return candidate
    }
  }
  throw new Error(`从 ${PORT} 起连续 8 个端口都被占用，无法起验收服务。`)
}

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const ACTUAL_PORT = await pickPort()
BASE = `http://127.0.0.1:${ACTUAL_PORT}/`

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(ACTUAL_PORT),
    BIO_PROFILE: 'struct',
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverBuffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  serverBuffer += chunk
  const lines = serverBuffer.split('\n')
  serverBuffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  serverBuffer += chunk
  const lines = serverBuffer.split('\n')
  serverBuffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(`[stderr] ${line}`)
})

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (child.exitCode !== null) {
      throw new Error(`服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

let browser = null
let exitCode = 1
try {
  await waitForServer(180_000)
  note(`演示服务已启动：${BASE}`)
  expect(true, 'P351-00 演示服务启动（BIO_PROFILE=struct）')

  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  /* ═══════════ A. 内核 provider 契约（真实宿主） ═══════════ */
  note('▶ A. 内核 provider 契约 v2（真实 createViewportHost）')

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  const kernel = await page.evaluate(async () => {
    const vp = await import('/vendor/bio-viewport/index.js')
    const THREE = await import('/vendor/three.module.js')
    const hostEl = document.createElement('div')
    hostEl.style.cssText = 'position:absolute;left:-2000px;top:0;width:320px;height:240px;'
    document.body.append(hostEl)

    const log = []
    const host = vp.createViewportHost({
      container: hostEl,
      units: { length: 'm', force: 'kN' },
      cameraOptions: { position: [0, 0, 10], up: [0, 0, 1] },
      autoStart: true,
    })

    const geometry = {
      disposed: false,
      dispose() {
        this.disposed = true
        log.push('resource:geometry')
      },
    }
    let sceneContext = null
    const sceneA = {
      id: 'model-a',
      build(context) {
        log.push('build:model-a')
        sceneContext = {
          sceneMatches: context.scene === host.scene,
          hasOwnership: typeof context.ownership?.add === 'function',
          hasRequestRender: typeof context.requestRender === 'function',
        }
        context.ownership.add(geometry)
      },
      update(change) {
        log.push(`update:model-a:${change.kind}`)
      },
      dispose() {
        log.push('dispose:model-a')
      },
    }
    const sceneB = {
      id: 'results-b',
      build() {
        log.push('build:results-b')
      },
      update(change) {
        log.push(`update:results-b:${change.kind}`)
      },
      dispose() {
        log.push('dispose:results-b')
      },
    }
    const overlay = {
      id: 'overlay-c',
      attach(context) {
        log.push('attach:overlay-c')
        context.ownership.add({ dispose: () => log.push('resource:overlay') })
      },
      update(change) {
        log.push(`update:overlay-c:${change.kind}`)
      },
      render() {
        log.push('render:overlay-c')
      },
      dispose() {
        log.push('dispose:overlay-c')
      },
    }
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshBasicMaterial(),
    )
    mesh.userData.memberId = 77
    host.scene.add(mesh)
    host.camera.position.set(0, 0, 10)
    host.camera.lookAt(0, 0, 0)
    host.camera.updateMatrixWorld(true)
    const picker = new vp.Picker({ camera: host.camera })
    picker.setFromNdc(0, 0)
    const pickProvider = {
      id: 'pick-d',
      pickables: () => [mesh],
      resolve: (hit) =>
        Number.isFinite(hit.object.userData.memberId)
          ? { kind: 'member', id: hit.object.userData.memberId }
          : null,
    }

    host.addSceneProvider(sceneA)
    host.addSceneProvider(sceneB)
    host.addPickProvider(pickProvider)
    host.addOverlayProvider(overlay)
    const idsBefore = {
      scene: host.sceneProviderIds,
      pick: host.pickProviderIds,
      overlay: host.overlayProviderIds,
    }
    const picked = picker.pickProviders([pickProvider])

    const dispatchStart = log.length
    host.dispatchSceneChange({ kind: 'rebuild', detail: { reason: 'test' } })
    const dispatchLog = log.slice(dispatchStart)

    // 重复 id：同 kind 抛错；跨 kind 允许。
    let duplicateError = null
    try {
      host.addSceneProvider({ id: 'model-a', build() {}, dispose() {} })
    } catch (error) {
      duplicateError = { name: error?.name, providerKind: error?.providerKind }
    }

    // build 抛错：已登记资源立即释放，且不进入注册表。
    const partial = {
      disposed: false,
      dispose() {
        this.disposed = true
        log.push('resource:partial')
      },
    }
    let buildError = null
    try {
      host.addSceneProvider({
        id: 'broken',
        build(context) {
          context.ownership.add(partial)
          throw new Error('build 失败')
        },
        dispose() {},
      })
    } catch (error) {
      buildError = String(error?.message ?? error)
    }
    const idsAfterBroken = host.sceneProviderIds

    // 移除一个 provider：它的所有权资源应在 dispose 之后释放。
    host.removeSceneProvider('model-a')

    // 等宿主画一帧，overlay.render 必须被调用。
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    const overlayRenders = log.filter((entry) => entry === 'render:overlay-c').length

    const disposeStart = log.length
    host.dispose()
    const disposeLog = log.slice(disposeStart)

    // 独立所有权作用域：重复登记只释放一次、幂等、销毁后登记立即释放。
    const ownership = vp.createProviderOwnership()
    const owned = {
      count: 0,
      dispose() {
        this.count += 1
      },
    }
    ownership.add(owned)
    ownership.add(owned)
    ownership.dispose()
    ownership.dispose()
    ownership.add({ dispose() {} })

    const result = {
      sceneContext,
      idsBefore,
      pick: picked === null ? null : { providerId: picked.providerId, selection: picked.selection },
      dispatchLog,
      duplicateError,
      buildError,
      partialDisposed: partial.disposed === true,
      geometryDisposed: geometry.disposed === true,
      idsAfterBroken,
      overlayRenders,
      disposeLog,
      ownership: { size: ownership.size, disposed: ownership.disposed, ownedCount: owned.count },
      instanceOfHost: host instanceof Object,
    }
    hostEl.remove()
    return result
  })

  expect(
    kernel.sceneContext?.sceneMatches === true &&
      kernel.sceneContext?.hasOwnership === true &&
      kernel.sceneContext?.hasRequestRender === true,
    'P351-A01 scene build 拿到宿主 scene / ownership / requestRender',
    JSON.stringify(kernel.sceneContext),
  )
  expect(
    JSON.stringify(kernel.idsBefore.scene) === JSON.stringify(['model-a', 'results-b']) &&
      JSON.stringify(kernel.idsBefore.pick) === JSON.stringify(['pick-d']) &&
      JSON.stringify(kernel.idsBefore.overlay) === JSON.stringify(['overlay-c']),
    'P351-A02 三类 provider id 快照按注册顺序',
    JSON.stringify(kernel.idsBefore),
  )
  expect(
    kernel.pick?.providerId === 'pick-d' && kernel.pick?.selection?.id === 77,
    'P351-A03 PickProvider：pickables 求交 → resolve 出结构选中项',
    JSON.stringify(kernel.pick),
  )
  expect(
    JSON.stringify(kernel.dispatchLog) ===
      JSON.stringify([
        'update:model-a:rebuild',
        'update:results-b:rebuild',
        'update:overlay-c:rebuild',
      ]),
    'P351-A04 dispatchSceneChange 按注册顺序广播、每个 provider 一次',
    JSON.stringify(kernel.dispatchLog),
  )
  expect(
    kernel.duplicateError?.name === 'ProviderRegistrationError' &&
      kernel.duplicateError?.providerKind === 'scene',
    'P351-A05 同 kind 重复 id → ProviderRegistrationError',
    JSON.stringify(kernel.duplicateError),
  )
  expect(
    kernel.buildError === 'build 失败' &&
      kernel.partialDisposed === true &&
      JSON.stringify(kernel.idsAfterBroken) === JSON.stringify(['model-a', 'results-b']),
    'P351-A06 build 抛错：已登记资源立即释放、不进入注册表',
    JSON.stringify({ buildError: kernel.buildError, partialDisposed: kernel.partialDisposed }),
  )
  expect(kernel.geometryDisposed === true, 'P351-A07 移除 scene provider → ownership 资源被释放')
  expect(kernel.overlayRenders >= 1, 'P351-A08 OverlayProvider.render 在真实 draw 之后被调用', badge(kernel.overlayRenders))
  expect(
    JSON.stringify(kernel.disposeLog) ===
      JSON.stringify([
        'dispose:overlay-c',
        'resource:overlay',
        'dispose:results-b',
      ]),
    'P351-A09 dispose 按注册倒序释放（overlay → results；model 已先移除）',
    JSON.stringify(kernel.disposeLog),
  )
  expect(
    kernel.ownership.size === 0 && kernel.ownership.disposed === true && kernel.ownership.ownedCount === 1,
    'P351-A10 ProviderOwnership：重复登记只释放一次、dispose 幂等',
    JSON.stringify(kernel.ownership),
  )

  /* ═══════════ B. 结构视口 provider 接入 ═══════════ */
  note('▶ B. 结构视口：模型 / 荷载 / 结果 / 选择 / 隐藏 / 色条')

  const tab = (id) => page.locator(`.bio-shell-ribbon-tab[data-tab="${id}"]`).first()
  const command = (id) => page.locator(`[data-command="${id}"]`).first()
  const readStore = () => page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return {
      members: store.geometry?.members?.length ?? 0,
      memberIds: (store.geometry?.members ?? []).map((member) => member?.id).filter(Number.isInteger),
      selectedMembers: [...(store.selectedMembers ?? [])],
      hidden: [...(store.hiddenMemberIds ?? new Set())],
      resultView: store.resultView,
      displayMode: store.displayMode,
      showLoads: store.showLoads === true,
    }
  })
  const viewportDiagnostics = () => page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    return viewportCommands.viewportDiagnostics()
  })
  const loadDiagnostics = () => page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    return viewportCommands.loadDiagnostics()
  })
  const colorbarGeometry = () => page.evaluate(() => {
    const bar = document.querySelector('.bio-viewport-colorbar')
    if (bar === null) return null
    const row = bar.children[1]
    const tick = row?.children?.[0] ?? null
    const swatch = row?.children?.[1] ?? null
    const wrapper = bar.parentElement
    const tickRect = tick === null ? null : tick.getBoundingClientRect()
    const barRect = swatch === null ? null : swatch.getBoundingClientRect()
    return {
      visible: getComputedStyle(bar).display !== 'none',
      tickSide: bar.dataset.tickSide ?? null,
      barHeight: Number(bar.dataset.barHeight) || 0,
      barWidth: Number(bar.dataset.barWidth) || 0,
      hasNote: bar.dataset.hasNote ?? null,
      viewportRight: wrapper === null ? 0 : wrapper.getBoundingClientRect().right,
      tickRect: tickRect === null ? null : { left: tickRect.left, right: tickRect.right },
      barRect: barRect === null ? null : { left: barRect.left, right: barRect.right, top: barRect.top, bottom: barRect.bottom },
      text: bar.innerText,
    }
  })
  const bootPage = async (suffix = '') => {
    await page.goto(`${BASE}?workspace=steel-frame${suffix}`, { waitUntil: 'domcontentloaded' })
    await waitUntil(
      async () => (await page.locator('.bio-shell-ribbon-tab').count()) >= 7,
      '功能区页签就绪',
      60000,
    )
    await waitUntil(async () => (await page.locator('.bio-viewport canvas').count()) === 1, '三维视口就绪', 40000)
  }
  const solveViaRibbon = async () => {
    await tab('analysis').click()
    await wait(200)
    await command('struct.analysis.solve').click()
    await waitUntil(async () => {
      const state = await getJson('/api/struct/state')
      return state.json?.run && state.json?.stale === false
    }, '真机求解完成', 300000)
    const close = page.locator('.bio-dialog-layer button[data-solve-action="close"]')
    if ((await close.count()) > 0) {
      await waitUntil(
        async () => (await close.isEnabled().catch(() => false)) || (await close.count()) === 0,
        '求解对话框可关闭',
        120000,
      )
      if ((await close.count()) > 0) await close.click()
      await waitUntil(async () => (await page.locator('.bio-dialog-layer').count()) === 0, '关闭求解对话框', 15000)
    }
  }

  await bootPage()
  await solveViaRibbon()
  const solved = await readStore()
  expect(solved.members > 0, 'P351-B01 steel-frame 打开并完成真机求解', badge(solved.members))

  const hostDiagnostics = await viewportDiagnostics()
  expect(
    hostDiagnostics?.viewportHost?.mode === 'host' &&
      hostDiagnostics.viewportHost.rendererMatches === true &&
      hostDiagnostics.viewportHost.cameraMatches === true,
    'P351-B02 renderer/camera/controls 仍由宿主独占（同一实例）',
    JSON.stringify(hostDiagnostics?.viewportHost ?? null),
  )
  expect(
    JSON.stringify(hostDiagnostics?.providers?.host?.scene) ===
      JSON.stringify(['struct-model', 'struct-results']) &&
      JSON.stringify(hostDiagnostics.providers.host.pick) === JSON.stringify(['struct-pick']) &&
      JSON.stringify(hostDiagnostics.providers.host.overlay) === JSON.stringify(['struct-overlay']),
    'P351-B03 4 个结构 provider 已注册到宿主',
    JSON.stringify(hostDiagnostics?.providers?.host ?? null),
  )
  expect(
    hostDiagnostics?.providers?.model?.buildCount === 1 &&
      hostDiagnostics.providers.results.buildCount === 1 &&
      hostDiagnostics.providers.model.updateCount > 0,
    'P351-B04 场景 provider：build 一次、update 已随 sync 驱动',
    JSON.stringify({
      model: hostDiagnostics?.providers?.model,
      results: hostDiagnostics?.providers?.results,
    }),
  )
  expect(
    hostDiagnostics?.providers?.overlay?.attached === true,
    'P351-B05 OverlayProvider attach 建色条/问题清单',
    JSON.stringify(hostDiagnostics?.providers?.overlay ?? null),
  )

  // 荷载：显隐切换经过 results provider（updateCount 增长），图元真的增减。
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setResultView('none')
    store.setShowLoads(true)
  })
  await wait(400)
  const loadsOn = await loadDiagnostics()
  const updatesBeforeLoad = (await viewportDiagnostics()).providers.results.updateCount
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setShowLoads(false)
  })
  await wait(400)
  const loadsOff = await loadDiagnostics()
  const updatesAfterLoad = (await viewportDiagnostics()).providers.results.updateCount
  expect(
    loadsOn.objectCount > 0 && loadsOff.objectCount === 0,
    'P351-B06 荷载显示/隐藏仍由 store 驱动并重建图元',
    JSON.stringify({ on: loadsOn.objectCount, off: loadsOff.objectCount }),
  )
  expect(
    updatesAfterLoad > updatesBeforeLoad,
    'P351-B07 荷载变化经过 struct-results provider.update',
    `${updatesBeforeLoad} → ${updatesAfterLoad}`,
  )
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setShowLoads(true)
    store.setResultView('deformation')
  })
  await waitUntil(async () => (await readStore()).resultView === 'deformation', '切到变形视图')
  const resultObjects = () => page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    return viewportCommands.surfaceDiagnostics()
  })
  await waitUntil(async () => (await resultObjects())?.deformationLegend !== null, '变形结果层就绪', 20000)
  const deformationObjects = await resultObjects()
  // 变形图元可能走 groups.deformed，也可能走可复用结果批次（groups.resultsReuse）；
  // `deformationLegend` 是 rebuildResults 真正算出色标范围的证据，比数 children
  // 更稳定（不把"批次复用"误判成"没画"）。
  expect(
    deformationObjects?.deformationLegend !== null,
    'P351-B08 变形结果层由 struct-results provider 重建（色标范围已算出）',
    JSON.stringify({
      deformationLegend: deformationObjects?.deformationLegend,
      deformedLineObjects: deformationObjects?.deformedLineObjects,
      internalForceObjects: deformationObjects?.internalForceObjects,
    }),
  )
  await waitUntil(async () => (await colorbarGeometry())?.barRect !== null, '变形色条出现')
  const deformation = await colorbarGeometry()
  expect(
    deformation?.visible === true && deformation?.tickSide === 'left' && deformation?.barHeight === 328,
    'P351-B09 变形色条 328 / 刻度在左（OverlayProvider 渲染）',
    JSON.stringify(deformation),
  )
  expect(
    deformation?.tickRect !== null &&
      deformation?.barRect !== null &&
      deformation.barRect.left >= deformation.tickRect.right - 1,
    'P351-B10 颜色条在刻度右侧',
    JSON.stringify({ tick: deformation?.tickRect, bar: deformation?.barRect }),
  )
  expect(
    deformation?.barRect !== null && deformation.barRect.right <= deformation.viewportRight + 8,
    'P351-B11 色条不越出画布右缘',
    JSON.stringify({ bar: deformation?.barRect, right: deformation?.viewportRight }),
  )
  expect(deformation?.hasNote === 'false', 'P351-B12 结构色条无多余脚注', deformation?.hasNote ?? '')
  expect((deformation?.text ?? '').includes('位移'), 'P351-B13 色条标题来自结构结果语义', (deformation?.text ?? '').slice(0, 60))

  const overlayAfterLegend = (await viewportDiagnostics()).providers.overlay
  expect(
    overlayAfterLegend.legendRenders >= 1 && overlayAfterLegend.renderCalls > 0,
    'P351-B14 色条内容经 OverlayProvider.render 落到 DOM（有渲染计数）',
    JSON.stringify(overlayAfterLegend),
  )
  await page.screenshot({ path: resolve(HERE, 'p351-01-deformation-colorbar.png') })

  // 选择：实体模式经 PickProvider；点画布写回 store（对象级 {kind:'member'}）。
  // 回到原始模型视图：变形视图默认隐藏原构形（`showUndeformed=false`），
  // 实体网格不可见时拾取应当什么也选不中——那是正确行为，不是回归。
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setResultView('none')
    store.setDisplayMode('solid')
    store.setHiddenMembers(new Set())
  })
  await waitUntil(async () => {
    const state = await readStore()
    return state.resultView === 'none' && state.displayMode === 'solid'
  }, '切回原始模型 + 实体模式')
  await waitUntil(async () => (await readStore()).displayMode === 'solid', '切到实体模式')
  await wait(500)
  const solidPoint = await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    const memberId = store.geometry?.members?.find((member) => Number.isInteger(member?.id) && member.id > 0)?.id ?? null
    if (memberId === null) return null
    return { memberId, point: viewportCommands.memberScreenPoint(memberId) }
  })
  expect(solidPoint?.point !== null && solidPoint?.point !== undefined, 'P351-B15 实体模式下定位到可点构件', JSON.stringify(solidPoint))
  if (solidPoint?.point) {
    const canvasBox = await page.locator('.bio-viewport canvas').boundingBox()
    await page.mouse.click(canvasBox.x + solidPoint.point.x, canvasBox.y + solidPoint.point.y)
    await waitUntil(async () => (await readStore()).selectedMembers.length > 0, '点选写回 store', 20000)
    const selection = await page.evaluate(async () => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return {
        diagnostics: viewportCommands.selectionDiagnostics(),
        pick: viewportCommands.viewportDiagnostics().providers.pick,
      }
    })
    expect(
      selection.diagnostics.selection.primary?.kind === 'member' &&
        selection.pick.pickablesCalls > 0 &&
        selection.pick.resolveCalls > 0,
      'P351-B16 选择走 struct-pick：pickables/resolve 被调用，主选中是 member',
      JSON.stringify({ primary: selection.diagnostics.selection.primary, pick: selection.pick }),
    )
    await page.screenshot({ path: resolve(HERE, 'p351-02-solid-selection.png') })

    // 隐藏：隐藏后同一屏幕点不可再选中该构件。
    await page.evaluate(async (value) => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.setHiddenMembers(new Set([value.memberId]))
    }, solidPoint)
    await waitUntil(async () => (await viewportDiagnostics()).model.hidden >= 1, '隐藏进入建模路径', 20000)
    const hiddenDiagnostics = await viewportDiagnostics()
    const repick = await page.evaluate(async (value) => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return viewportCommands.pickMemberAt(value.point.x, value.point.y)
    }, solidPoint)
    expect(
      hiddenDiagnostics.model.hidden === 1 && repick !== solidPoint.memberId,
      'P351-B17 隐藏过滤仍生效：诊断 hidden=1，同点不再命中该构件',
      JSON.stringify({ hidden: hiddenDiagnostics.model, repick, memberId: solidPoint.memberId }),
    )
    await page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.setHiddenMembers(new Set())
    })
    await wait(300)
  }

  /* ═══════════ C. 钢 D/C 云图色条（仍走 OverlayProvider） ═══════════ */
  note('▶ C. 钢 D/C 3D 云图色条')
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setDisplayMode('wire')
    store.setResultView('none')
  })
  await wait(300)
  await page.locator('.bio-shell-ribbon-tab', { hasText: '钢结构' }).first().click()
  await wait(300)
  await waitUntil(async () => {
    const locator = command(STEEL_RUN)
    if ((await locator.count()) === 0) return false
    return (await locator.getAttribute('aria-disabled')) !== 'true'
  }, '钢「运行验算」可用', 30000)
  await command(STEEL_RUN).click()
  await waitUntil(async () => (await getJson('/api/steel/state')).json?.result !== null, '钢验算完成', 180000)
  await page.locator('.bio-shell-ribbon-tab', { hasText: '钢结构' }).first().click()
  await wait(300)
  await command(STEEL_CLOUD).click()
  await waitUntil(async () => (await readStore()).resultView === 'resultColor', '切到钢 3D 云图')
  await waitUntil(async () => (await colorbarGeometry())?.barRect !== null, '钢色条出现')
  const steel = await colorbarGeometry()
  expect(
    steel?.visible === true && steel?.tickSide === 'left' && steel?.barHeight === 328,
    'P351-C01 钢 D/C 色条 328 / 刻度在左',
    JSON.stringify(steel),
  )
  expect(
    steel?.tickRect !== null && steel?.barRect !== null && steel.barRect.left >= steel.tickRect.right - 1,
    'P351-C02 钢颜色条在刻度右侧',
  )
  expect(
    steel?.hasNote === 'false' && !(steel?.text ?? '').includes('按构件包络最大 D/C'),
    'P351-C03 钢 D/C 色条无 provider 脚注',
    (steel?.text ?? '').slice(0, 100),
  )
  expect(
    (steel?.text ?? '').includes('1.0000') && (steel?.text ?? '').includes('0.0000'),
    'P351-C04 钢 D/C 刻度 0/0.5/1',
    (steel?.text ?? '').slice(0, 100),
  )
  await page.screenshot({ path: resolve(HERE, 'p351-03-steel-cloud.png') })

  /* ═══════════ D. 旧路径回退 ═══════════ */
  note('▶ D. ?bioViewportHost=legacy 旧路径回退')
  await bootPage('&bioViewportHost=legacy')
  const legacy = await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    store.setResultView('deformation')
    await new Promise((done) => setTimeout(done, 800))
    const diagnostics = viewportCommands.viewportDiagnostics()
    const bar = document.querySelector('.bio-viewport-colorbar')
    return {
      viewportHost: diagnostics?.viewportHost === null ? null : 'object',
      providerMode: diagnostics?.providers?.mode ?? null,
      hostIds: diagnostics?.providers?.host === undefined ? 'missing' : diagnostics.providers.host,
      providers: diagnostics?.providers ?? null,
      colorbarCount: document.querySelectorAll('.bio-viewport-colorbar').length,
      colorbarVisible: bar === null ? false : getComputedStyle(bar).display !== 'none',
      colorbarText: bar?.innerText ?? '',
      hudCount: document.querySelectorAll('.bio-viewport-hud').length,
    }
  })
  expect(
    legacy.viewportHost === null && legacy.providerMode === 'legacy' && legacy.hostIds === null,
    'P351-D01 legacy 不建宿主，provider 生命周期归视口（mode=legacy）',
    JSON.stringify({ host: legacy.viewportHost, mode: legacy.providerMode, ids: legacy.hostIds }),
  )
  expect(
    legacy.providers?.model?.built === true &&
      legacy.providers?.results?.built === true &&
      legacy.providers?.overlay?.attached === true,
    'P351-D02 legacy 复用同一批 provider 实例（build/attach 已执行）',
    JSON.stringify({
      model: legacy.providers?.model,
      overlay: legacy.providers?.overlay,
    }),
  )
  expect(
    legacy.colorbarCount === 1 &&
      legacy.colorbarVisible === true &&
      legacy.colorbarText.includes('位移') &&
      legacy.hudCount === 0,
    'P351-D03 legacy 色条仍由 struct-overlay 渲染、无 HUD',
    JSON.stringify({ count: legacy.colorbarCount, text: legacy.colorbarText.slice(0, 40) }),
  )

  /* ═══════════ E. CAD3D 后置证据 ═══════════ */
  note('▶ E. CAD3D：本轮明确后置（源码零改动，geo-viewport 未破坏）')
  // CAD3D 插件不在 struct profile 的装配里，`/plugins/bio-plugin-cad3d/**` 会
  // 被宿主按"未装配插件"返回 403；这里直接读仓库源码证明"一行未接宿主"。
  const cadViewportPath = resolve(REPO, 'packages/bio-plugin-cad3d/client/viewport.js')
  const cadGeoPath = resolve(REPO, 'packages/bio-plugin-cad3d/client/geo-viewport.js')
  const cad = {
    viewportExists: existsSync(cadViewportPath),
    geoExists: existsSync(cadGeoPath),
    viewportText: existsSync(cadViewportPath) ? readFileSync(cadViewportPath, 'utf8') : '',
    geoText: existsSync(cadGeoPath) ? readFileSync(cadGeoPath, 'utf8') : '',
  }
  expect(
    cad.viewportExists && cad.geoExists && cad.viewportText.length > 5000 && cad.geoText.length > 5000,
    'P351-E01 CAD3D 视口/几何源码仍在（本轮未动）',
    JSON.stringify({ viewport: cad.viewportText.length, geo: cad.geoText.length }),
  )
  expect(
    cad.viewportText.includes('new THREE.WebGLRenderer') &&
      !cad.viewportText.includes('createViewportHost'),
    'P351-E02 CAD3D 仍自建 renderer、未接 createViewportHost（明确后置）',
    JSON.stringify({
      ownRenderer: cad.viewportText.includes('new THREE.WebGLRenderer'),
      importsHost: cad.viewportText.includes('createViewportHost'),
    }),
  )
  expect(
    cad.geoText.includes('createSection') && cad.geoText.includes('createGrid'),
    'P351-E03 CAD3D 的 Phase 3 剖切/网格接入未被破坏',
    JSON.stringify({
      section: cad.geoText.includes('createSection'),
      grid: cad.geoText.includes('createGrid'),
    }),
  )

  /* ═══════════ F. 性能门禁 ═══════════ */
  const perf = {
    title: 'P351 视口 Phase 5 provider 化性能门禁（同机基线 JSON 对照）',
    generatedAt: new Date().toISOString(),
    method:
      'p351-baseline.json 由 docs/viewport-core-migration-baseline.mjs 在本 worktree 真机采集（headless Chromium + SwiftShader）；参考值为 Phase 0（p343）与 Phase 1（p345）同机基线。门禁 ≤ +10%。',
    gate: { thresholdPct: 10 },
    checks: {},
  }
  if (!SKIP_PERF) {
    note('▶ F. 性能门禁（draw calls / 首帧 / 10k 选中）')
    try {
      if (!existsSync(BASELINE_PATH)) {
        throw new Error(
          `缺少 ${BASELINE_PATH}；先运行 node docs/viewport-core-migration-baseline.mjs --profile=struct --out=...`,
        )
      }
      const current = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))
      const phase0 = JSON.parse(readFileSync(PHASE0_PATH, 'utf8'))
      const phase1 = JSON.parse(readFileSync(PHASE1_PATH, 'utf8'))
      const metric = (json) => ({
        drawCalls: json.struct?.metrics?.frame?.drawCalls ?? Number.NaN,
        firstFrame: json.struct?.metrics?.firstFrame?.firstDrawAtMs ?? Number.NaN,
        selectionOne:
          json.struct?.selection10k?.sets?.one?.viewportOnly?.scriptDurationMs?.median ?? Number.NaN,
      })
      const now = metric(current)
      const ref0 = metric(phase0)
      const ref1 = metric(phase1)
      const reference = {
        drawCalls: Math.max(ref0.drawCalls, ref1.drawCalls),
        firstFrame: Math.max(ref0.firstFrame, ref1.firstFrame),
        selectionOne: Math.max(ref0.selectionOne, ref1.selectionOne),
      }
      const pct = (value, base) => Number((((value - base) / base) * 100).toFixed(1))
      perf.checks = {
        drawCalls: { current: now.drawCalls, reference: reference.drawCalls, changePct: pct(now.drawCalls, reference.drawCalls) },
        firstFrame: { current: now.firstFrame, reference: reference.firstFrame, changePct: pct(now.firstFrame, reference.firstFrame) },
        selectionOne: { current: now.selectionOne, reference: reference.selectionOne, changePct: pct(now.selectionOne, reference.selectionOne) },
      }
      perf.gate = {
        ...perf.gate,
        drawCallsPass: perf.checks.drawCalls.changePct <= 10,
        firstFramePass: perf.checks.firstFrame.changePct <= 10,
        selectionPass: perf.checks.selectionOne.changePct <= 10,
      }
      writeFileSync(PERF_PATH, `${JSON.stringify(perf, null, 2)}\n`, 'utf8')
      expect(perf.checks.drawCalls.changePct <= 10, 'P351-F01 draw calls 不退化 >10%', JSON.stringify(perf.checks.drawCalls))
      expect(perf.checks.firstFrame.changePct <= 10, 'P351-F02 首帧不退化 >10%（同机基线 JSON）', JSON.stringify(perf.checks.firstFrame))
      expect(perf.checks.selectionOne.changePct <= 10, 'P351-F03 10k 选中不退化 >10%', JSON.stringify(perf.checks.selectionOne))
    } catch (error) {
      expect(false, 'P351-F04 性能门禁可执行', String(error).slice(0, 220))
    }
  } else {
    note('SKIP 性能门禁（BIO_P351_SKIP_PERF=1）')
  }

  /* ═══════════ G. 环境 ═══════════ */
  note('▶ G. 环境')
  expect(pageErrors.length === 0, 'P351-G01 0 pageerror', pageErrors.join(' | ').slice(0, 300))
  expect(consoleErrors.length === 0, 'P351-G02 0 console error', consoleErrors.join(' | ').slice(0, 300))

  const passed = checks.filter((check) => check.pass).length
  note(`\nP351 真机验收：${passed}/${checks.length} PASS`)
  exitCode = passed === checks.length ? 0 : 1
  if (checks.length < 40) {
    note(`FAIL 断言数不足 40（实际 ${checks.length}）`)
    exitCode = 1
  }
} catch (error) {
  note(`\n验收异常：${error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)}`)
  exitCode = 1
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 浏览器可能已退出。
  }
  try {
    child.kill('SIGTERM')
  } catch {
    // 服务可能已退出。
  }
  mkdirSync(dirname(LOG_PATH), { recursive: true })
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  note(`日志：${LOG_PATH}`)
  process.exit(exitCode)
}
