/**
 * P79 / T4b 真机验收：属性面板端部释放编辑 + 变形/内力图改用单元端位移。
 *
 * 用法（仓库根目录，**先确保 5166 空闲**）：
 *
 *   node docs/ui-mockups/real/p79-acceptance.mjs
 *
 * 脚本自己起演示服务（端口 5166，隔离数据目录 /tmp/p79-data、工作区根
 * /tmp/p79-workspace），用 Playwright Chromium 真机打开门式刚架：
 *
 *  1. 选中梁 B1，属性面板出现「端部释放」2×6 复选框；勾选 B1 j 端 ry；
 *  2. 机构规则前置：i 端 ry 复选框禁用并给出 tooltip（另一端同名弯曲？不——
 *     ry/rz 两端允许，这里检查的是 j 端已释放后 i 端**仍可点**；平动 ux 在
 *     对端释放后才禁用，由纯函数测试钉住）；
 *  3. 勾选 B1 j 端 rz、B2 i 端 ry/rz → `/api/struct/state` 文档里 releases
 *     规范化为 `{j:['ry','rz']}` / `{i:['ry','rz']}`；
 *  4. 「文件 → 保存」下载 project.json，逐字段断言 releases 保留；
 *  5. 手动求解（编辑**不**自动重算）→ 响应带 `elementEndDisplacements`；
 *     共享节点两侧端转角不同（折角），释放端 My/Mz 端力为 0；
 *  6. 变形图截图（跨中折角）、弯矩 M_z 截图（铰处为 0），另附 My 图；
 *  7. 求解后模型锁定：释放复选框全部禁用、点击零写请求、面板给出锁定原因；
 *  8. 解锁（确认删除结果）→ 取消全部释放 → 文档里 releases 字段被**删除**
 *     （不是空数组）→ 再求解：响应**没有** elementEndDisplacements（回归到
 *     结点位移路径）→ 变形图截图（恢复光滑）。
 *
 * 截图：p79-01-release-editor.png、p79-02-hinge-deformed.png、
 *       p79-03-hinge-mz.png、p79-03b-hinge-my.png、p79-04-unrelease-restored.png
 * 日志：p79-verify-log.txt（本脚本写）
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P79_PORT ?? 5166)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p79-data'
const WORKSPACE_DIR = '/tmp/p79-workspace'
const SAVED_PROJECT = resolve(WORKSPACE_DIR, 'p79-portal-frame.bio.json')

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
const wait = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

/* ─────────────────────────── 起演示服务 ─────────────────────────── */

// 5166 是本任务专用；被占用时不抢别人的进程（5167–5186 是并行任务），直接失败。
try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：请先按 PID 停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}，工作区 ${WORKSPACE_DIR}）`)

let buffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(`[stderr] ${line}`)
})

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (child.exitCode !== null) {
      throw new Error(`演示服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`演示服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

let browser = null
let page = null
let failed = null

try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 2,
    acceptDownloads: true,
  })
  page = await context.newPage()

  /* ─────────────────────────── 网络 / 控制台 ─────────────────────────── */

  const writeRequests = []
  const solveRequests = []
  const solveResponses = []
  const clearResultRequests = []
  page.on('request', (request) => {
    const url = request.url()
    if (!url.startsWith(BASE)) return
    if (request.method() !== 'POST') return
    if (url.includes('/api/struct/members')) writeRequests.push(url)
    if (url.includes('/api/struct/results/clear')) clearResultRequests.push(url)
    if (url.includes('/api/solve')) solveRequests.push(url)
  })
  page.on('response', async (response) => {
    if (!response.url().startsWith(BASE) || !response.url().includes('/api/solve')) return
    try {
      solveResponses.push({ status: response.status(), body: await response.json() })
    } catch {
      solveResponses.push({ status: response.status(), body: null })
    }
  })
  const consoleErrors = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(String(error)))

  /* ───────────────────────────── 工具 ───────────────────────────── */

  const raf2 = () =>
    page.evaluate(
      () =>
        new Promise((resolveFrame) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))
        }),
    )

  async function clickTab(tab) {
    await page.evaluate((tabId) => {
      const button = document.querySelector(`.bio-shell-ribbon-tab[data-tab="${tabId}"]`)
      if (button === null) throw new Error(`找不到功能区选项卡 ${tabId}`)
      button.click()
    }, tab)
    await raf2()
  }

  async function clickCommand(commandId) {
    return page.evaluate((id) => {
      const button = document.querySelector(`button[data-command="${id}"]`)
      if (button === null) throw new Error(`找不到命令按钮 ${id}`)
      button.click()
      return button.textContent?.trim() ?? ''
    }, commandId)
  }

  async function selectMember(memberId) {
    await page.evaluate((id) => {
      const row = document.querySelector(`[data-item-kind="member"][data-item-id="${id}"]`)
      if (row === null) throw new Error(`模型树里找不到构件 ${id}`)
      row.click()
    }, memberId)
    await page.waitForTimeout(450)
  }

  /** 把属性面板滚到「端部释放」区块（该区块在 β/偏心下面，需要滚动才能看到）。 */
  async function scrollReleasesIntoView() {
    await page.evaluate(() => {
      const releases = document.querySelector('[data-role="releases"]')
      const scroller = releases?.closest('.bio-stack-section-body')
      if (!scroller) return
      // 把区块**顶部**对齐到滚动容器顶部：截图要看到标题「端部释放」与完整表格，
      // 而不是只露出提示语的尾巴。
      const top = releases.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      scroller.scrollTop += top - 2
    })
    await page.waitForTimeout(200)
  }

  function releaseCheckbox(end, dof) {
    return page.locator(
      `[data-role="release-checkbox"][data-end="${end}"][data-dof="${dof}"]`,
    )
  }

  async function waitReleaseState(end, dof, checked) {
    await page.waitForFunction(
      ({ targetEnd, targetDof, targetChecked }) => {
        const box = document.querySelector(
          `[data-role="release-checkbox"][data-end="${targetEnd}"][data-dof="${targetDof}"]`,
        )
        return box !== null && box.checked === targetChecked
      },
      { targetEnd: end, targetDof: dof, targetChecked: checked },
      { timeout: 15_000, polling: 100 },
    )
  }

  /** 勾选/取消一个释放分量；等待那次 `POST /api/struct/members` 的 200。 */
  async function setRelease(end, dof, checked) {
    await scrollReleasesIntoView()
    const box = releaseCheckbox(end, dof)
    const current = await box.isChecked()
    if (current === checked) return false
    const responsePromise = page.waitForResponse(
      (response) =>
        response.url().includes('/api/struct/members') &&
        response.request().method() === 'POST',
      { timeout: 30_000 },
    )
    await box.click()
    const response = await responsePromise
    const body = await response.json().catch(() => null)
    expect(
      response.status() === 200 && body?.ok === true,
      `${end} 端 ${dof} → ${checked ? '勾选' : '取消'}：编辑命令 200`,
      `HTTP ${response.status()}`,
    )
    await waitReleaseState(end, dof, checked)
    await page.waitForTimeout(250)
    return true
  }

  async function documentReleases() {
    return page.evaluate(async () => {
      const response = await fetch('/api/struct/state', { headers: { accept: 'application/json' } })
      const snapshot = await response.json()
      return snapshot.document.members.map((member) => ({
        id: member.id,
        name: member.name,
        releases: member.releases,
        hasReleases: Object.prototype.hasOwnProperty.call(member, 'releases'),
      }))
    })
  }

  async function waitForSolved(timeout = 180_000) {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      const status = await page.evaluate(() => {
        const node = document.querySelector('.bio-status-text') ?? document.querySelector('.bio-status')
        return node?.textContent?.trim() ?? ''
      })
      if (status.includes('求解完成') || status.includes('模型已锁定')) return status
      if (status.includes('求解失败')) throw new Error(`求解失败：${status}`)
      await wait(250)
    }
    throw new Error('求解超时：状态栏没有出现「求解完成 / 模型已锁定」')
  }

  async function runSolveForAssertions() {
    const before = solveResponses.length
    await clickTab('analysis')
    await page.waitForTimeout(250)
    await clickCommand('struct.analysis.solve')
    await waitForSolved()
    const started = Date.now()
    while (Date.now() - started < 30_000 && solveResponses.length === before) await wait(100)
    if (solveResponses.length === before) throw new Error('没有捕获到 /api/solve 响应')
    const response = solveResponses.at(-1)
    const cases = response.body?.cases ?? response.body?.result?.cases ?? []
    return { response, cases }
  }

  /** 端位移 / 端力按 elementId 取 12 元组。 */
  function tupleOf(table, elementId) {
    if (!table) return null
    const values = Array.isArray(table.values) ? table.values : table.values?.data
    const ids = Array.isArray(table.elementIds) ? table.elementIds : table.elementIds?.data
    const offsets = Array.isArray(table.offsets) ? table.offsets : table.offsets?.data
    if (!Array.isArray(values) || !Array.isArray(ids) || !Array.isArray(offsets)) return null
    const index = ids.indexOf(elementId)
    if (index < 0) return null
    return Array.from(values.slice(offsets[index], offsets[index] + 12))
  }

  async function screenshot(name) {
    await raf2()
    const path = resolve(HERE, name)
    await page.screenshot({ path })
    note(`SCREENSHOT ${path}`)
  }

  /* ───────────────────────── 打开门式刚架 ───────────────────────── */

  await page.goto(BASE, { waitUntil: 'load', timeout: 240_000 })
  await page.waitForFunction(
    () => {
      // 不绑定分组 key / 文案：P2 会把 members→frames、slabs→surfaces。
      // 组头的计数徽标仍是最可靠的“树已就绪”信号。
      const header = [...document.querySelectorAll('.bio-tree-group-header')].find((row) =>
        (row.textContent ?? '').includes('4'),
      )
      const hud = document.querySelector('.bio-viewport-hud')
      return (
        header !== undefined &&
        hud !== null &&
        hud.textContent.includes('原始构架') &&
        !hud.textContent.includes('正在加载模型')
      )
    },
    null,
    { timeout: 240_000, polling: 100 },
  )
  await page.waitForTimeout(800)
  expect(true, '门式刚架打开（4 构件）且画布就绪')

  const initialReleases = await documentReleases()
  expect(
    initialReleases.every((member) => member.hasReleases === false),
    '初始文档没有任何 releases 字段（缺省 = 两端刚接）',
  )
  expect(solveRequests.length === 0, '打开工作区不自动求解（零 /api/solve）', `POST × ${solveRequests.length}`)

  /* ───────────── 1. 选中 B1：端部释放编辑器出现 ───────────── */

  await selectMember(2)
  await scrollReleasesIntoView()
  const initialCheckboxes = await page.locator('[data-role="release-checkbox"]').count()
  expect(initialCheckboxes === 12, 'B1 属性面板出现 2×6 = 12 个释放复选框', String(initialCheckboxes))
  expect(
    (await page.locator('[data-role="release-checkbox"][checked]').count()) === 0,
    '初始状态 12 个复选框全部未勾选',
  )
  const headers = await page.evaluate(() =>
    [...document.querySelectorAll('[data-role="releases"] th')].map((node) => node.textContent?.trim()),
  )
  expect(
    headers.includes('i 端') && headers.includes('j 端'),
    '两列表头是 i 端 / j 端',
    headers.join(' / '),
  )

  /* ───────────── 1b. 机构规则前置（真机）───────────── */

  await setRelease('j', 'ux', true)
  const oppositeUx = releaseCheckbox('i', 'ux')
  expect(
    (await oppositeUx.isDisabled()) === true,
    'i 端已释放 ux 时，对端 j 端 ux 复选框禁用（机构规则前置）',
  )
  const mechanismTitle = await oppositeUx.getAttribute('title')
  expect(
    typeof mechanismTitle === 'string' && mechanismTitle.includes('两端同时释放会成为机构'),
    '禁用项带可操作 tooltip',
    mechanismTitle ?? '（无）',
  )
  await setRelease('j', 'ux', false)
  const afterProbe = await documentReleases()
  expect(
    afterProbe.find((member) => member.id === 2)?.hasReleases === false,
    '取消最后一个释放后 releases 字段被删除（机构规则探针不残留数据）',
  )

  /* ───────────── 2. 勾选 B1 j 端 ry / rz ───────────── */

  await setRelease('j', 'ry', true)
  await setRelease('j', 'rz', true)
  expect(
    (await releaseCheckbox('j', 'ry').isChecked()) && (await releaseCheckbox('j', 'rz').isChecked()),
    'B1 j 端 ry / rz 已勾选',
  )
  // 弯曲是标准铰：对端（i 端）同名分量仍可点。
  expect(
    (await releaseCheckbox('i', 'ry').isDisabled()) === false,
    'ry/rz 两端同时释放是标准铰：对端同名复选框不禁用',
  )
  await waitForNoErrorToasts()

  const afterB1 = await documentReleases()
  const b1 = afterB1.find((member) => member.id === 2)
  expect(
    JSON.stringify(b1?.releases) === JSON.stringify({ j: ['ry', 'rz'] }),
    'B1 releases 规范化为 {j:[ry,rz]}（走编辑命令写回文档）',
    JSON.stringify(b1?.releases),
  )

  await scrollReleasesIntoView()
  await waitForNoErrorToasts()
  await screenshot('p79-01-release-editor.png')

  /* ───────────── 3. B2 i 端 ry / rz ───────────── */

  await selectMember(3)
  await scrollReleasesIntoView()
  await setRelease('i', 'ry', true)
  await setRelease('i', 'rz', true)
  const afterB2 = await documentReleases()
  const b2 = afterB2.find((member) => member.id === 3)
  expect(
    JSON.stringify(b2?.releases) === JSON.stringify({ i: ['ry', 'rz'] }),
    'B2 releases 规范化为 {i:[ry,rz]}',
    JSON.stringify(b2?.releases),
  )
  // 机构规则：B2 的 j 端（对端）同名平动分量此时被禁用（同端另一侧已释放）。
  // 这里释放的是弯曲，不构成机构；改用一只临时勾选验证规则太破坏性，
  // 由纯函数测试钉住禁用 + tooltip（properties-releases.test.js）。
  expect(
    (await releaseCheckbox('i', 'ry').isDisabled()) === false,
    'B2 i 端 ry 可勾选（对端 j 端未释放）',
  )

  /* ───────────── 4. 保存文档（下载 project.json）───────────── */

  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 })
  await clickTab('file')
  await page.waitForTimeout(250)
  await clickCommand('struct.file.save')
  const download = await downloadPromise
  await download.saveAs(SAVED_PROJECT)
  const saved = JSON.parse(readFileSync(SAVED_PROJECT, 'utf8'))
  const savedB1 = saved.members.find((member) => member.id === 2)
  const savedB2 = saved.members.find((member) => member.id === 3)
  expect(
    JSON.stringify(savedB1?.releases) === JSON.stringify({ j: ['ry', 'rz'] }) &&
      JSON.stringify(savedB2?.releases) === JSON.stringify({ i: ['ry', 'rz'] }),
    '「保存」下载的 project.json 保留两端 releases',
    `${savedB1?.releases ? JSON.stringify(savedB1.releases) : 'B1 无'} / ${savedB2?.releases ? JSON.stringify(savedB2.releases) : 'B2 无'}`,
  )
  note(`SAVED ${SAVED_PROJECT}`)

  /* ───────────── 5. 手动求解 → 端位移/端力断言 ───────────── */

  const beforeSolve = solveRequests.length
  expect(beforeSolve === 0, '编辑没有触发自动求解（手动点「求解」之前零 /api/solve）')
  const first = await runSolveForAssertions()
  expect(first.response.status === 200, '手动求解 HTTP 200', `HTTP ${first.response.status}`)
  expect(first.cases.length >= 1, '求解结果含工况/组合', first.cases.map((c) => c.name).join(' / '))

  const caseResult = first.cases.find((candidate) => candidate.name === '恒载') ?? first.cases[0]
  const endTable = caseResult.elementEndDisplacements
  const forces = caseResult.localEndForces
  expect(endTable !== undefined, '有释放的模型：求解响应带 elementEndDisplacements')
  expect(forces !== undefined, '有释放的模型：求解响应带 localEndForces')

  const combined = first.cases.find((candidate) => candidate.name === '基本组合')
  expect(
    combined?.elementEndDisplacements !== undefined,
    '组合结果同样带 elementEndDisplacements（T4a 按系数线性合成；变形图用组合值时不需要第二条路径）',
  )
  if (combined?.localEndForces !== undefined) {
    const combinedB1 = tupleOf(combined.localEndForces, 2)
    if (combinedB1) {
      expect(
        Math.abs(combinedB1[10]) < 1e-9 && Math.abs(combinedB1[11]) < 1e-9,
        '组合结果的铰端端力 My = Mz = 0（系数叠加后仍为 0）',
        `My=${combinedB1[10]} Mz=${combinedB1[11]}`,
      )
    }
  }

  const b1Disp = tupleOf(endTable, 2)
  const b2Disp = tupleOf(endTable, 3)
  const b1Force = tupleOf(forces, 2)
  const b2Force = tupleOf(forces, 3)
  expect(Array.isArray(b1Disp) && Array.isArray(b2Disp), 'B1/B2 的端位移 12 元组都在（按单元 id）')

  if (b1Disp && b2Disp) {
    // 两段梁同轴（+X），共享点两侧的端转角应不同 → 折角；端平动应相同（释放的是转角）。
    const b1JRot = b1Disp.slice(9, 12)
    const b2IRot = b2Disp.slice(3, 6)
    const rotationDelta = Math.hypot(
      b1JRot[0] - b2IRot[0],
      b1JRot[1] - b2IRot[1],
      b1JRot[2] - b2IRot[2],
    )
    expect(
      rotationDelta > 1e-6,
      '跨中共享节点两侧端转角不同 → 变形图出现折角（不是强行平滑）',
      `Δθ = ${rotationDelta.toExponential(3)} rad`,
    )
    const b1JTranslation = b1Disp.slice(6, 9)
    const b2ITranslation = b2Disp.slice(0, 3)
    const translationDelta = Math.hypot(
      b1JTranslation[0] - b2ITranslation[0],
      b1JTranslation[1] - b2ITranslation[1],
      b1JTranslation[2] - b2ITranslation[2],
    )
    expect(
      translationDelta < 1e-9,
      '共享节点两侧端平动相同（释放的是转角，不是把节点拆开）',
      `Δu = ${translationDelta.toExponential(3)} m`,
    )
  }

  if (b1Force && b2Force) {
    // 局部 12 元组：每端 [u,v,w,rx,ry,rz]。B1 j 端 = 下标 10/11，B2 i 端 = 4/5。
    expect(
      Math.abs(b1Force[10]) < 1e-9 && Math.abs(b1Force[11]) < 1e-9,
      'B1 j 端 ry/rz 释放后端力 My = Mz = 0',
      `My=${b1Force[10]} Mz=${b1Force[11]}`,
    )
    expect(
      Math.abs(b2Force[4]) < 1e-9 && Math.abs(b2Force[5]) < 1e-9,
      'B2 i 端 ry/rz 释放后端力 My = Mz = 0',
      `My=${b2Force[4]} Mz=${b2Force[5]}`,
    )
  }

  /* ───────────── 6. 变形图 / 弯矩截图 ───────────── */

  await clickTab('result')
  await page.waitForTimeout(300)
  await clickCommand('struct.result.deformation')
  await page.waitForTimeout(1200)
  await screenshot('p79-02-hinge-deformed.png')

  await clickCommand('struct.result.moment-mz')
  await page.waitForTimeout(1500)
  await screenshot('p79-03-hinge-mz.png')

  // 该门式刚架竖向荷载下梁的主弯矩是 My；rz 释放同时把 Mz 清零。
  // Mz 本来就沿梁恒 0，为了让人眼也能看出"铰处弯矩归零"，另拍 My。
  await clickCommand('struct.result.moment-my')
  await page.waitForTimeout(1500)
  await screenshot('p79-03b-hinge-my.png')

  /* ───────────── 7. 锁定态：释放编辑被拦 ───────────── */

  await selectMember(2)
  await scrollReleasesIntoView()
  const lockedNote = await page.locator('[data-role="release-note"]').textContent()
  expect(lockedNote.includes('模型已锁定'), '求解后模型锁定，释放区块给出可读原因', lockedNote)
  const disabledCount = await page.locator('[data-role="release-checkbox"][disabled]').count()
  expect(disabledCount === 12, '锁定态 12 个释放复选框全部禁用（不出现假可编辑控件）', String(disabledCount))
  const writesBefore = writeRequests.length
  await page.evaluate(() => {
    // 真实浏览器里 disabled 元素不会派发 change；这里强行派发，验证 handler 自己也拦住。
    const box = document.querySelector('[data-role="release-checkbox"][data-end="i"][data-dof="ux"]')
    if (box) {
      box.disabled = false
      box.dispatchEvent(new Event('change', { bubbles: true }))
    }
  })
  await page.waitForTimeout(700)
  expect(
    writeRequests.length === writesBefore,
    '锁定态尝试修改释放：零写请求（客户端闸门先拦）',
    `POST /api/struct/members × ${writeRequests.length - writesBefore}`,
  )

  /* ───────────── 8. 解锁 → 取消释放 → 再求解（回归光滑）───────────── */

  await clickTab('model')
  await page.waitForTimeout(250)
  await clickCommand('struct.model.toggle-lock')
  await page.waitForTimeout(700)
  const unlockButton = page.locator('.bio-unlock-confirm')
  expect((await unlockButton.count()) === 1, '有结果时解锁先弹确认框（删除求解结果）')
  if ((await unlockButton.count()) === 1) await unlockButton.click()
  await page.waitForTimeout(1200)
  const unlockedStatus = await page.evaluate(() => {
    const node = document.querySelector('.bio-status-text') ?? document.querySelector('.bio-status')
    return node?.textContent?.trim() ?? ''
  })
  expect(
    clearResultRequests.length === 1,
    '解锁确认后调用一次 /api/struct/results/clear（结果与输入绑定，解锁即删除）',
    `POST × ${clearResultRequests.length}`,
  )
  expect(
    unlockedStatus.includes('模型已解锁'),
    '解锁后状态栏恢复「模型已解锁」',
    unlockedStatus,
  )
  await page.waitForTimeout(500)

  await selectMember(2)
  await scrollReleasesIntoView()
  await setRelease('j', 'ry', false)
  await setRelease('j', 'rz', false)
  await selectMember(3)
  await scrollReleasesIntoView()
  await setRelease('i', 'ry', false)
  await setRelease('i', 'rz', false)

  const cleared = await documentReleases()
  const clearedB1 = cleared.find((member) => member.id === 2)
  const clearedB2 = cleared.find((member) => member.id === 3)
  expect(
    clearedB1?.hasReleases === false && clearedB2?.hasReleases === false,
    '全部取消后 releases 字段被删除（不留下空数组 / 空键）',
    `B1 hasReleases=${clearedB1?.hasReleases} / B2 hasReleases=${clearedB2?.hasReleases}`,
  )

  const second = await runSolveForAssertions()
  expect(second.response.status === 200, '取消释放后再次求解 HTTP 200')
  const noEndTable = second.cases.every(
    (candidate) => candidate.elementEndDisplacements === undefined,
  )
  expect(
    noEndTable,
    '无释放模型：响应没有 elementEndDisplacements（变形图回退到结点位移旧路径）',
  )
  const smoothCase = second.cases.find((candidate) => candidate.name === '恒载') ?? second.cases[0]
  expect(
    smoothCase.localEndForces !== undefined,
    '无释放模型仍正常输出内力表（内力图未被破坏）',
  )

  await clickTab('result')
  await page.waitForTimeout(300)
  await clickCommand('struct.result.deformation')
  await page.waitForTimeout(1500)
  await screenshot('p79-04-unrelease-restored.png')

  /* ───────────────────────── 控制台 ───────────────────────── */

  expect(
    consoleErrors.length === 0,
    '全流程控制台 0 error / 0 pageerror',
    consoleErrors.slice(0, 3).join(' | '),
  )

  const failures = checks.filter((check) => check.pass !== true)
  if (failures.length > 0) failed = new Error(`${failures.length} 条断言失败`)
} catch (error) {
  failed = error
  note(`FAIL 脚本异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  if (page !== null) {
    try {
      await page.screenshot({ path: resolve(HERE, 'p79-failure.png') })
      note(`SCREENSHOT ${resolve(HERE, 'p79-failure.png')}`)
    } catch {
      // 截图失败不改变结论。
    }
  }
} finally {
  try {
    await browser?.close()
  } catch {
    // 浏览器关闭失败不影响日志。
  }
  try {
    child.kill('SIGTERM')
  } catch {
    // 进程可能已退出。
  }
  const passCount = checks.filter((check) => check.pass === true).length
  note(`RESULT ${passCount}/${checks.length} 条通过${failed === null ? '' : '（存在失败）'}`)
  writeFileSync(resolve(HERE, 'p79-verify-log.txt'), `${log.join('\n')}\n`)
  if (failed !== null) process.exitCode = 1
}

async function waitForNoErrorToasts(timeout = 12_000) {
  try {
    await page.waitForFunction(
      () => document.querySelectorAll('.bio-toast-error').length === 0,
      null,
      { timeout, polling: 100 },
    )
  } catch {
    // 持续错误 toast 不阻断截图：控制台错误在最后统一断言。
  }
}
