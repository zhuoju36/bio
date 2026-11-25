/**
 * p56 验收：点线模式内力图填充三角带（feat-force-fill）。
 *
 * 用法：先在本 worktree 起演示服务（5193），再
 *   node docs/ui-mockups/real/p56-acceptance.mjs
 *
 * 端到端走真实 UI：门式刚架 → 求解 → 结果页「弯矩 M_z」→ 点线模式截图
 * （填充可见）→ 双击构件缩放到选中（轴线/选中高亮压在填充带上）→ 切实体
 * 模式截图（外观与改造前一致）→ 变形视图（无 HUD 长说明、色标仍在）→
 * 原始模型（无填充残留、无结果说明）→ 删除确认框仍正常。
 *
 * 最后另开 bench.html?preset=medium（2250 构件）用**真实** geometry /
 * result-reuse / wire 模块复跑"切换内力视图"的 CPU 路径：
 *  - 改造前 = 只收曲线（旧行为）；
 *  - 改造后 = 曲线 + forceFlagQuads 填充带；
 * 各 5 次取中位数，并统计填充带带来的 draw call 增量（应恰好 +1）。
 *
 * 本机没有系统 Chrome，Chromium 来自 Playwright 缓存（executablePath 显式指定）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5193/'

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}

const wait = (ms) => page.waitForTimeout(ms)

/** 功能区当前面板里按可见文字点按钮。 */
async function clickPanelButton(name) {
  await page.locator('.bio-shell-ribbon-panel:not([hidden]) button', { hasText: name }).first().click()
  await wait(600)
}

const ribbonLabels = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('.bio-shell-ribbon-panel:not([hidden]) button')].map((button) =>
      button.textContent.trim(),
    ),
  )

const notices = () =>
  page.evaluate(() => document.querySelector('.bio-viewport-notices')?.textContent ?? '')
const hudText = () =>
  page.evaluate(() => document.querySelector('.bio-viewport-hud')?.textContent ?? '')
const colorbar = () =>
  page.evaluate(() => {
    const node = document.querySelector('.bio-viewport-colorbar')
    return {
      display: node === null ? 'none' : getComputedStyle(node).display,
      text: node?.textContent ?? '',
    }
  })

const solved = async () => {
  const response = await page.evaluate(async () => {
    const result = await fetch('/api/struct/state', { headers: { accept: 'application/json' } })
    return result.ok ? result.json() : null
  })
  return response?.run?.result !== null && response?.run?.result !== undefined
}

const solve = async () => {
  await page.getByText('分析', { exact: true }).first().click()
  await wait(400)
  await page.getByRole('button', { name: '求解', exact: true }).first().click()
  await wait(7000)
}

const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, name) })
  note(`SHOT ${name}`)
}

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await wait(3000)
note(`打开演示：${BASE}`)

/* ── 1. 求解门式刚架 ───────────────────────────────────── */
if (!(await solved())) await solve()
expect(await solved(), '门式刚架已求解（有结果）')

/* ── 2. 点线模式 + 弯矩 M_z：填充带可见 ──────────────────── */
await page.getByText('结果', { exact: true }).first().click()
await wait(400)
await clickPanelButton('弯矩 M_z')
const forceNotices = await notices()
note(`弯矩 M_z 点线：${forceNotices}`)
expect(forceNotices.includes('正/负两色填充带'), 'HUD 写明「正/负两色填充带」', forceNotices)
expect(!forceNotices.includes('仅曲线'), 'HUD 不再写「仅曲线、无填充带」')
expect(forceNotices.includes('最大偏移'), 'HUD 仍写最大偏移（数值说明保留）', forceNotices)

// 显示模式默认点线（persist 缺省）：从「视图」页标题确认，再回到结果页。
await page.getByText('视图', { exact: true }).first().click()
await wait(300)
const viewLabels = await ribbonLabels()
expect(
  viewLabels.some((label) => label === '显示模式：点线'),
  '当前显示模式为点线',
  viewLabels.join(' | '),
)
await page.getByText('结果', { exact: true }).first().click()
await wait(300)
await screenshot('p56-01-wire-force-filled.png')

/* ── 3. 双击梁缩放到选中：轴线/选中高亮仍压在填充带上 ───── */
// 门式刚架梁在默认透视下的屏幕中点（1440×1000 视口）；双击同时选中并
// 缩放到选中范围（viewport.js 的 onDoubleClick 生产路径）。
await page.mouse.dblclick(776, 344)
await wait(1600)
const selectedHud = await hudText()
note(`双击后 HUD：${selectedHud}`)
expect(selectedHud.includes('已选 1 个构件'), '双击选中了 1 根构件', selectedHud)
await screenshot('p56-02-zoom-wire-visible.png')

/* ── 4. 实体模式：外观与改造前一致（实体路径未改） ───────── */
await page.getByText('视图', { exact: true }).first().click()
await wait(300)
await clickPanelButton('显示模式：点线')
const solidLabels = await ribbonLabels()
expect(
  solidLabels.some((label) => label === '显示模式：实体'),
  '已切到实体模式',
  solidLabels.join(' | '),
)
// 双击缩放把相机留在了梁的近景；切实体前先缩放到全部，截图才与改造前的
// 整体外观可比。
await clickPanelButton('缩放到全部')
await page.getByText('结果', { exact: true }).first().click()
await wait(300)
await clickPanelButton('弯矩 M_z')
await page.keyboard.press('Escape')
await wait(1600)
await screenshot('p56-03-solid-unchanged.png')
const solidNotices = await notices()
expect(solidNotices.includes('正/负两色填充带'), '实体模式 HUD 仍写填充带', solidNotices)

/* ── 5. 变形云图：无 HUD 长说明、色标仍在 ─────────────────── */
await clickPanelButton('变形')
await wait(700)
const deformation = { notices: await notices(), colorbar: await colorbar() }
note(`变形视图：colorbar=${deformation.colorbar.display}，notices=${JSON.stringify(deformation.notices)}`)
expect(deformation.colorbar.display === 'block', '变形视图右侧色标仍在')
expect(/1\.074/.test(deformation.colorbar.text) && deformation.colorbar.text.includes('mm'), '色标仍显示数值范围（1.074 mm）', deformation.colorbar.text.slice(0, 120))
expect(!deformation.notices.includes('变形云图'), 'HUD 不再有「变形云图：N 个结点按…」长说明', deformation.notices)
expect(!deformation.notices.includes('结点按'), 'HUD 不再有「结点按…着色」描述')
await screenshot('p56-04-no-deformation-note.png')

/* ── 6. 原始模型（none）：无结果说明、无填充残留 ────────── */
// 先切回点线并重新画一次弯矩图，确保待清空的是**点线批次**里的填充带
// （实体模式的旗面走 groups.internalForces，不是本次要验证的路径）。
await page.getByText('视图', { exact: true }).first().click()
await wait(300)
await clickPanelButton('显示模式：实体')
const backToWire = await ribbonLabels()
expect(
  backToWire.some((label) => label === '显示模式：点线'),
  '切回点线模式',
  backToWire.join(' | '),
)
await page.getByText('结果', { exact: true }).first().click()
await wait(300)
await clickPanelButton('弯矩 M_z')
await clickPanelButton('原始模型')
await wait(700)
const raw = { notices: await notices(), colorbar: await colorbar() }
note(`原始模型：colorbar=${raw.colorbar.display}，notices=${JSON.stringify(raw.notices)}`)
expect(raw.colorbar.display === 'none', '原始模型不显示色标')
expect(!/变形|内力|填充带|弯矩/.test(raw.notices), '原始模型不写结果说明（旗面已清空）', raw.notices)
await screenshot('p56-06-none-cleared.png')

/* ── 7. 删除确认框仍正常（本波其它改动不受影响） ────────── */
await page.locator('.bio-slot-left .bio-tree-row[data-item-kind="member"][data-item-id="2"]').click()
await wait(300)
await page.keyboard.press('Delete')
await wait(700)
const dialog = page.locator('.bio-vdelete-confirm')
expect((await dialog.count()) > 0, '删除被引用构件仍弹确认框')
if ((await dialog.count()) > 0) {
  const text = await dialog.innerText()
  note(`确认框标题：${text.split('\n')[0] ?? ''}`)
  expect(text.includes('删除构件 #2'), '确认框标题写明构件 #2', text.split('\n')[0] ?? '')
  expect(text.includes('引用'), '确认框仍列引用清单')
  await dialog.locator('button', { hasText: '取消' }).first().click()
  await wait(500)
}
expect(!/已删除构件/.test(await page.evaluate(() => document.querySelector('.bio-vtoast')?.textContent ?? '')), '取消后未删除')

/* ── 8. bench.html?preset=medium（2250 构件）切换耗时 ───── */
note('\n── bench.html?preset=medium（2250 构件）切换内力视图 ──')
const benchPage = await browser.newPage({ viewport: { width: 1280, height: 800 } })
const benchErrors = []
benchPage.on('console', (message) => {
  if (message.type() === 'error') benchErrors.push(message.text())
})
benchPage.on('pageerror', (error) => benchErrors.push(String(error)))
await benchPage.goto(`${BASE}bench.html?preset=medium`, { waitUntil: 'load', timeout: 120000 })
await benchPage.waitForFunction(() => window.__bench?.ready === true, null, { timeout: 180000 })
const bench = await benchPage.evaluate(async () => {
  const G = await import('/plugins/bio-plugin-struct/geometry.js')
  const R = await import('/plugins/bio-plugin-struct/result-reuse.js')
  const W = await import('/plugins/bio-plugin-struct/wire.js')
  const THREE = await import('three')
  const S = await import('/plugins/bio-plugin-struct/scene.js')
  // 用产品自己的材质（含 forceSinglePass / polygonOffset），而不是在基准里
  // 重抄一份参数——否则"1 个 draw call"测的就不是产品路径。
  const palette = S.createPalette()
  const debug = window.__bench.debug
  const { renderer, scene, camera } = debug
  const memberCount = 2250
  const stationCount = 11
  const maxOffset = 1.2

  // 合成 2250 根构件的端力采样（每根 11 个桩号、正负交替），与产品
  // forceViewFor() 的线性插值同形；bench 页本身没有内力数据。
  const members = []
  for (let index = 0; index < memberCount; index += 1) {
    const base = index * 0.4
    const from = [base, 0, 0]
    const to = [base + 3, 0, 0]
    const stations = []
    for (let station = 0; station < stationCount; station += 1) {
      const s = station / (stationCount - 1)
      stations.push({ s, value: Math.sin(s * Math.PI) * (index % 2 === 0 ? 50 : -35) })
    }
    members.push({ from, to, stations })
  }

  const line = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true }))
  line.renderOrder = 999
  line.frustumCulled = false
  line.visible = false
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), palette.wireFlag)
  mesh.renderOrder = 5
  mesh.frustumCulled = false
  mesh.visible = false
  scene.add(line, mesh)

  const batch = R.createReusableResultBatch({
    createLine: () => line,
    createPoints: null,
    createMesh: () => mesh,
    attributeFactory: (array, itemSize) => new THREE.BufferAttribute(array, itemSize),
  })

  const concat = (parts) => {
    let length = 0
    for (const part of parts) length += part.length
    const output = new Float32Array(length)
    let offset = 0
    for (const part of parts) {
      output.set(part, offset)
      offset += part.length
    }
    return output
  }

  // 切一次内力视图 = 逐构件重算 flag + 收集曲线（旧路径）/ 填充（新路径）
  // + 写回可复用批次 + 渲染一帧（含 GPU 上传）。
  const switchOnce = (withFill, viewIndex) => {
    const started = performance.now()
    const curves = []
    const fills = []
    const fillColors = []
    for (const member of members) {
      const sign = viewIndex % 2 === 0 ? 1 : -1
      const flag = G.internalForceFlag({
        from: member.from,
        to: member.to,
        planeDir: [0, 0, 1],
        stations: member.stations.map((station) => ({ s: station.s, value: station.value * sign })),
        maxOffset,
      })
      if (flag === null) continue
      curves.push(flag.curve)
      if (withFill) {
        const quads = G.forceFlagQuads(flag)
        fills.push(quads.positions)
        fillColors.push(quads.colors)
      }
    }
    const positions = W.curveSegments(curves)
    const colors = new Float32Array(positions.length)
    colors.fill(0.8)
    const frame = {
      positions,
      colors,
      nodePositions: new Float32Array(0),
      nodeColors: new Float32Array(0),
      fillPositions: withFill ? concat(fills) : new Float32Array(0),
      fillColors: withFill ? concat(fillColors) : new Float32Array(0),
    }
    batch.apply(frame)
    // 拆两段：CPU 侧（重算 flag + 打包 + 写 attribute）与整帧（含 GPU 上传 /
    // 软件光栅）。SwiftShader 上后者抖动极大，拆开才能看清"填充带本身贵不贵"。
    const cpu = performance.now() - started
    const renderStarted = performance.now()
    renderer.render(scene, camera)
    return { cpu, total: performance.now() - started, render: performance.now() - renderStarted }
  }

  const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b)
    const middle = Math.floor(sorted.length / 2)
    return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
  }

  // 预热：首次 apply 要分配 attribute 缓冲，不计入切换耗时。
  switchOnce(false, 0)
  switchOnce(true, 0)
  const before = []
  const after = []
  // 6 个内力视图轮流切（momentY/momentZ/shearY/shearZ/axial/torsion）。
  // 前后交替测量：宿主机 loadavg 在并行代理下会漂移，先跑完 30 次"前"再跑
  // 30 次"后"会把漂移全算进差值里；交替后中位数只反映同一时段的真实差异。
  for (let cycle = 0; cycle < 5; cycle += 1) {
    for (let view = 0; view < 6; view += 1) {
      before.push(switchOnce(false, view))
      after.push(switchOnce(true, view))
    }
  }

  // three 对象引用：连续切 6 个视图后仍是同一 LineSegments / Mesh。
  const lineRef = line
  const meshRef = mesh
  const lineGeometry = line.geometry
  const meshGeometry = mesh.geometry
  for (let view = 0; view < 6; view += 1) switchOnce(true, view)
  const referenceStable = line === lineRef && mesh === meshRef &&
    line.geometry === lineGeometry && mesh.geometry === meshGeometry
  const attributeVersions = {
    line: line.geometry.attributes.position.version,
    mesh: mesh.geometry.attributes.position.version,
    meshColor: mesh.geometry.attributes.color.version,
  }
  const indices = mesh.geometry.getAttribute('index')

  // draw call：同一场景下填充带可见 vs 隐藏的差值。
  switchOnce(true, 0)
  renderer.render(scene, camera)
  const callsWithFill = renderer.info.render.calls
  mesh.visible = false
  renderer.render(scene, camera)
  const callsWithoutFill = renderer.info.render.calls

  // 空 payload（原始模型/变形视图）必须隐藏两个对象，不留上一视图旗面。
  batch.apply({})
  const emptyHidden = line.visible === false && mesh.visible === false

  const fillVertices = memberCount * 6 * (stationCount - 1)
  const cpuBefore = before.map((sample) => sample.cpu)
  const cpuAfter = after.map((sample) => sample.cpu)
  const totalBefore = before.map((sample) => sample.total)
  const totalAfter = after.map((sample) => sample.total)
  palette.dispose()
  return {
    memberCount,
    stationCount,
    fillVertices,
    before: cpuBefore,
    after: cpuAfter,
    beforeMedian: median(cpuBefore),
    afterMedian: median(cpuAfter),
    beforeMin: Math.min(...cpuBefore),
    beforeMax: Math.max(...cpuBefore),
    afterMin: Math.min(...cpuAfter),
    afterMax: Math.max(...cpuAfter),
    beforeTotalMedian: median(totalBefore),
    afterTotalMedian: median(totalAfter),
    callsWithFill,
    callsWithoutFill,
    drawCallDelta: callsWithFill - callsWithoutFill,
    referenceStable,
    attributeVersions,
    hasIndex: indices !== undefined,
    emptyHidden,
    rendererLabel: renderer.getContext().getParameter(renderer.getContext().VERSION),
    env: window.__bench.snapshot.env,
  }
})
note(`构件数 ${bench.memberCount} × 桩号 ${bench.stationCount} → 填充带顶点 ${bench.fillVertices}`)
note(`环境：${bench.env?.cpuCount ?? '?'} 核 · loadavg ${bench.env?.loadavg ?? '—'} · ${bench.env?.renderer ?? '?'}（其它代理并行时数值仅同机比对）`)
note(`改造前（只收曲线）CPU 中位 ${bench.beforeMedian.toFixed(2)} ms，范围 ${bench.beforeMin.toFixed(2)}–${bench.beforeMax.toFixed(2)} ms；含渲染中位 ${bench.beforeTotalMedian.toFixed(2)} ms`)
note(`改造后（曲线+填充）CPU 中位 ${bench.afterMedian.toFixed(2)} ms，范围 ${bench.afterMin.toFixed(2)}–${bench.afterMax.toFixed(2)} ms；含渲染中位 ${bench.afterTotalMedian.toFixed(2)} ms`)
note(`draw calls：填充可见 ${bench.callsWithFill}，隐藏 ${bench.callsWithoutFill}，差值 ${bench.drawCallDelta}`)
note(`对象引用稳定：${bench.referenceStable}；attribute version ${JSON.stringify(bench.attributeVersions)}；hasIndex=${bench.hasIndex}；空 payload 隐藏=${bench.emptyHidden}`)
expect(bench.drawCallDelta === 1, '填充带只增加 1 个 draw call', String(bench.drawCallDelta))
expect(bench.referenceStable === true, '连续切 6 个视图后 three 对象/几何引用不变')
expect(bench.attributeVersions.line > 0 && bench.attributeVersions.mesh > 0, 'attribute 版本确实递增')
expect(bench.hasIndex === false, '填充带 Geometry 没有 index attribute')
expect(bench.emptyHidden === true, '空 payload 时填充带/曲线批次隐藏')
expect(bench.drawCallDelta >= 0 && bench.afterMedian > 0, '切换耗时已测到')
expect(benchErrors.length === 0, 'bench 页控制台 0 错误', benchErrors.join(' | '))
await benchPage.screenshot({ path: resolve(SHOT, 'p56-05-bench-medium.png') })
note('SHOT p56-05-bench-medium.png')
await benchPage.close()

const failed = checks.filter((check) => !check.pass)
writeFileSync(resolve(SHOT, 'p56-verify-log.txt'), `${log.join('\n')}\n`)
writeFileSync(resolve(SHOT, 'p56-console-errors.txt'), `${JSON.stringify(consoleErrors, null, 1)}\n`)
note(`\n${checks.length - failed.length}/${checks.length} 条断言通过；控制台错误 ${consoleErrors.length} 条`)
if (failed.length > 0) process.exitCode = 1

await browser.close()
