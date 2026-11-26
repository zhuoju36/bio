/**
 * p48 验收：工况对话框的「表格波形」与「地面运动」（ADR-0026）。
 *
 * 用法：先在 5499 起演示服务（本 worktree 代码），再
 *   node docs/ui-mockups/real/p48-acceptance.mjs
 *
 * 本机没有系统 Chrome，Chromium 来自 Playwright 缓存（`executablePath` 显式指定）。
 * 端到端走**真实 UI 操作**：建时程工况 → 荷载行选表格 → 粘贴 CSV → 保存 → 求解；
 * 同一工况启用地面运动 UZ 表格（半正弦 2001 点）→ 保存 → 求解 → 峰值与后端对拍；
 * 切英文检查新文案；非法表格保存被拦。截图与日志落在本目录 `p48-*`。
 *
 * ## 模型为什么不是演示的「门式刚架」
 *
 * 验收第 2 条要求界面峰值与**后端 SDOF 对拍值** `3.926183e-3 m` 一致。门式刚架
 * 是多自由度框架，峰值没有这个参考值。所以脚本通过 `/api/struct/document/open`
 * 打开一份**与内核基准同口径的 SDOF 文档**（5 m 悬臂 + 柱顶只放开 UZ 的弹簧支座），
 * 再在界面上完成工况编辑——验收的是对话框，不是建模器。
 *
 * 模型参数与 `femrs.integration.test.ts` 的 `GROUND_SDOF` 对齐：
 * `ω_n = 20 rad/s`（由密度反算）、半正弦 `A=1 m/s²`、`dt=T/200`、`steps=400`。
 * 为了消除派生层的 Timoshenko 剪切柔度（内核基准用 Euler–Bernoulli）与有限
 * 转动弹簧的偏差，截面显式给 `Asu=Asv=1e10 m²`、支座弹簧取 `1e15`：
 * 二者都是"足够大"，剩余偏差见脚本实测（`p48-verify-log.txt`）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5499/'

/* ─────────────────────── SDOF 基准模型（与内核测试同口径） ─────────────────────── */

const OMEGA = 20
const PERIOD = (2 * Math.PI) / OMEGA
const PULSE = PERIOD / 2
const DT = PERIOD / 200
const STEPS = Math.round((2 * PERIOD) / DT)
const POINT_COUNT = 2000
/** 半正弦地面运动：A = 1 m/s²，末点 ≈ 0（区间外钳位为 0）。 */
const HALF_SINE = Array.from({ length: POINT_COUNT + 1 }, (_item, index) => {
  const t = (PULSE * index) / POINT_COUNT
  return { t, a: Math.sin((Math.PI * t) / PULSE) }
})
/** 11 点测试表：常数 1000 N 的表格形式（施加在固定支座自由度上，不改变响应）。 */
const ELEVEN_POINT_LOAD = Array.from({ length: 11 }, (_item, index) => ({
  t: index * 0.01,
  a: 1000,
}))

const csvOf = (points) => points.map((point) => `${point.t},${point.a}`).join('\n')

function sdofDocument() {
  const length = 5
  const b = 0.4
  const h = 0.4
  const E = 2.1e11
  const area = b * h
  const inertia = (b * h ** 3) / 12
  const density = (24 * E * inertia) / (OMEGA ** 2 * area * length ** 4)
  return {
    // v5：ADR-0028 起只写 v5（v4 仍可读，由加载入口迁移）。
    formatVersion: 5,
    guid: 'p48-sdof-ground-motion',
    name: 'SDOF 地面运动（p48 验收）',
    units: 'SI',
    conventions: 'bio/v1',
    specializations: [],
    codes: [],
    nextId: 100,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'SDOF 悬臂',
        sectionId: 6,
        materialId: 5,
        points: [
          [0, 0, 0],
          [length, 0, 0],
        ],
      },
    ],
    sections: [
      {
        id: 6,
        name: '400×400（显式特性，剪切面积取极大以对齐 Euler–Bernoulli 内核基准）',
        shape: 'rect',
        params: { b, h },
        properties: {
          A: area,
          Iu: inertia,
          Iv: inertia,
          J: 0.229 * b * h ** 3,
          Asu: 1e10,
          Asv: 1e10,
        },
      },
    ],
    materials: [{ id: 5, name: 'SDOF 等效材料', kind: 'concrete', E, nu: 0.3, density }],
    groups: [],
    supports: [
      { id: 8, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      {
        id: 9,
        target: { kind: 'member-end', member: 1, end: 'j' },
        // 只放开 UZ 平动；其余 5 个自由度用大刚度近似固定。集中质量没有转动惯量，
        // 转动由静力凝聚跟随；1e15 下与"转动固定"的差异在 3e-7 量级（见日志）。
        preset: 'spring',
        springs: [1e15, 1e15, 0, 1e15, 1e15, 1e15],
      },
    ],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      // v5 已删除模型级 segmentsPerMember；discretization 仍是必填对象（壳边长暂时不用）。
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/* ─────────────────────────────── 浏览器 ─────────────────────────────── */

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1440, height: 1180 } })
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
const state = () => page.evaluate(async () => (await fetch('/api/struct/state')).json())
const timeHistoryOf = async (name) => (await state())?.run?.result?.timeHistories?.[name] ?? null
const statusesOf = async () => (await state())?.run?.result?.statuses ?? {}
/**
 * 往 textarea 里"粘贴"大段 CSV。
 *
 * 为什么不用 `locator.fill`：2001 行 CSV 约 50 KB，Playwright 的 fill 走
 * `Input.insertText`，在这张页面上会卡住几十秒（实测超时）。这里直接设置
 * `value`——与用户粘贴后解析按钮读取的是同一个属性，解析逻辑完全走产品代码。
 */
const pasteCsv = async (selector, text) => {
  await page.locator(selector).evaluate((element, value) => {
    element.value = value
  }, text)
}
const peakMaxOf = (timeHistory) => {
  const peaks = timeHistory?.peak?.displacements ?? []
  let max = 0
  for (const value of peaks) if (Math.abs(value) > Math.abs(max)) max = value
  return max
}
const widenRight = async () => {
  await page.evaluate(() => {
    const shell = document.querySelector('.bio-shell')
    if (shell) shell.style.setProperty('--bio-right-width', '640px')
  })
  await page.waitForTimeout(250)
}
const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, name) })
  console.log('SHOT', name)
}
const openCases = async () => {
  // 语言无关：ribbon 的页签按 class 定位，菜单按钮同时接受中英两种标题
  // （切英文后 `定义` 变成 `Define`、`工况…` 变成 `Load cases…`）。
  await page
    .locator('.bio-shell-ribbon-tab')
    .filter({ hasText: /^(定义|Define)$/ })
    .first()
    .click()
  await page.waitForTimeout(400)
  await page
    .getByRole('button', { name: /^(工况…|Load cases…)/ })
    .first()
    .click()
  await page.waitForTimeout(700)
}
const chooseCase = async (name) => {
  await page.locator(`.case-list-item[data-case-name="${name}"]`).click()
  await page.waitForTimeout(500)
}
const saveCase = async () => {
  await page.locator('.case-ok').click()
  await page.waitForTimeout(1400)
}
const solve = async () => {
  await page.getByText('分析', { exact: true }).first().click()
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: '求解', exact: true }).first().click()
  await page.waitForTimeout(6000)
}
const caseOf = async (name) => (await state())?.document?.loadCases?.find((item) => item.name === name)

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForTimeout(3000)

/* ── 0. 打开 SDOF 文档（通过演示宿主的打开入口，替换门式刚架） ───────── */
const seed = await page.evaluate(async (document) => {
  const response = await fetch('/api/struct/document/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ document }),
  })
  return { status: response.status, body: await response.text() }
}, sdofDocument())
note(`⓪ 打开 SDOF 文档：HTTP ${seed.status} ${seed.body.slice(0, 200)}`)
for (let attempt = 0; attempt < 40; attempt += 1) {
  const current = await state()
  if (current?.document?.guid === 'p48-sdof-ground-motion') break
  await page.waitForTimeout(250)
}
note(`⓪ 工作台当前文档：${(await state())?.document?.name}`)

/* ── ① 建时程工况 + 一条荷载行选「表格」→ 粘贴 11 点 → 保存 ─────────── */
await openCases()
await page.locator('.case-name').fill('地震时程')
await page.locator('.case-type').selectOption('time-history')
await page.waitForTimeout(500)
await page.locator('.case-param-spec-dt').fill(String(DT))
await page.locator('.case-param-spec-steps').fill(String(STEPS))
await page.locator('.case-th-add').click()
await page.waitForTimeout(300)
await page.locator('.case-th-member-0').selectOption('1')
await page.locator('.case-th-end-0').selectOption('i')
await page.locator('.case-th-dof-0').selectOption('2')
await page.locator('.case-th-kind-0').selectOption('table')
await page.waitForTimeout(500)
const aHidden = await page.locator('.case-th-a-0').count()
const tableShown = await page.locator('.case-th-table-0-editor').count()
await pasteCsv('.case-th-table-0-paste', csvOf(ELEVEN_POINT_LOAD))
await page.locator('.case-th-table-0-parse').click()
await page.waitForTimeout(400)
const tableStatus = await page.locator('.case-th-table-0-status').textContent()
note(`① 表格波形：a 输入隐藏=${aHidden === 0}，编辑器出现=${tableShown === 1}，状态="${tableStatus}"`)
await screenshot('p48-01-case-table-load.png')
await saveCase()
const caseAfterLoad = await caseOf('地震时程')
note(`① 保存后的 spec：${JSON.stringify(caseAfterLoad?.spec).slice(0, 300)}`)
note(
  `① 荷载表格点数=${caseAfterLoad?.spec?.loads?.[0]?.points?.length}，` +
    `有 a/b/c=${['a', 'b', 'c'].some((key) => key in (caseAfterLoad?.spec?.loads?.[0] ?? {}))}，` +
    `groundMotion=${JSON.stringify(caseAfterLoad?.spec?.groundMotion)}`,
)

/* ── ② 求解（只有表格荷载，施加在固定支座自由度上 → 峰值应为 0） ────── */
await solve()
const loadSolved = await timeHistoryOf('地震时程')
const statuses1 = await statusesOf()
note(`② 求解状态：${JSON.stringify(statuses1)}；峰值最大 |u| = ${peakMaxOf(loadSolved)} m`)
await widenRight()
await screenshot('p48-02-table-load-solved.png')

/* ── ③ 同一工况启用地面运动 UZ 表格（半正弦 2001 点）→ 保存 → 求解 ──── */
await openCases()
await chooseCase('地震时程')
await page.locator('.case-gm-enabled').check()
await page.waitForTimeout(400)
await page.locator('.case-gm-dof').selectOption('UZ')
await page.locator('.case-gm-kind').selectOption('table')
await page.waitForTimeout(400)
const gmUnits = await page.locator('.load-unit').allTextContents()
const gmDofs = await page
  .locator('.case-gm-dof option')
  .evaluateAll((options) => options.map((option) => option.value))
await pasteCsv('.case-gm-table-paste', csvOf(HALF_SINE))
await page.locator('.case-gm-table-parse').click()
await page.waitForTimeout(500)
const gmStatus = await page.locator('.case-gm-table-status').textContent()
const gmDensity = await page.locator('.case-gm-density').textContent()
note(`③ 地面运动：方向下拉=${JSON.stringify(gmDofs)}，单位=${JSON.stringify(gmUnits)}`)
note(`③ 地面运动表格状态="${gmStatus}"；密度提示="${gmDensity}"`)
await screenshot('p48-03-ground-motion-table.png')
await saveCase()
const caseWithGroundMotion = await caseOf('地震时程')
const savedGroundMotion = caseWithGroundMotion?.spec?.groundMotion
note(
  `③ 保存后的 groundMotion：dof=${savedGroundMotion?.dof} kind=${savedGroundMotion?.kind} ` +
    `points=${savedGroundMotion?.points?.length} a/b/c=${['a', 'b', 'c'].some((key) => key in (savedGroundMotion ?? {}))}`,
)
note(`③ 荷载行仍保留：${JSON.stringify(caseWithGroundMotion?.spec?.loads?.[0]?.kind)}`)

await solve()
const groundMotionHistory = await timeHistoryOf('地震时程')
const peak = peakMaxOf(groundMotionHistory)
const BACKEND = 3.926183e-3
const relative = Math.abs(Math.abs(peak) - BACKEND) / BACKEND
note(
  `③ 地面运动求解：max|u| = ${peak.toExponential(9)} m；` +
    `后端 SDOF 基准 ${BACKEND.toExponential(6)} m；相对差 ${relative.toExponential(3)}`,
)
// 界面峰值表（mm）里应出现 ≈3.926。
const resultsText = await page.locator('.bio-results').innerText()
const mmMatches = [...resultsText.matchAll(/3\.9\d+(?:e[+-]?\d+)?/g)].map((match) => match[0])
note(`③ 界面峰值表里的 3.9x 片段：${JSON.stringify(mmMatches)}`)
await widenRight()
await screenshot('p48-04-ground-motion-peak.png')

/* ── ④ 切英文：新文案英文，单位与方向符号不变 ───────────────────────── */
//
// 演示外壳**没有注册** bio-ui 的「界面语言」设置分区（`createLanguageSettingsSection`
// 只在平台外壳里提供，演示 app.js 没挂），所以没有可点的语言下拉。这里用外壳
// 自己的持久化约定 `localStorage['bio-ui.locale.v1']` 切语言并重载，再把刚保存的
// 文档交给打开入口——验收的是对话框文案，不是设置页。
const savedDocument = (await state()).document
const reloadWithDocument = async (locale) => {
  await page.evaluate((value) => {
    globalThis.localStorage.setItem('bio-ui.locale.v1', value)
  }, locale)
  await page.reload({ waitUntil: 'load', timeout: 60000 })
  await page.waitForTimeout(3000)
  const reSeeded = await page.evaluate(async (document) => {
    const response = await fetch('/api/struct/document/open', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ document }),
    })
    return { status: response.status, body: await response.text() }
  }, savedDocument)
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const current = await state()
    if (current?.document?.guid === 'p48-sdof-ground-motion') break
    await page.waitForTimeout(250)
  }
  note(`④ 重载语言=${locale}：打开文档 HTTP ${reSeeded.status}`)
}

await reloadWithDocument('en-US')
await openCases()
await chooseCase('地震时程')
const english = {
  caption: await page.locator('.case-gm-caption').textContent(),
  enable: await page.locator('.case-gm-enable-caption').textContent(),
  dofValues: await page
    .locator('.case-gm-dof option')
    .evaluateAll((options) => options.map((option) => option.value)),
  kindTable: await page.locator('.case-th-kind-0 option[value="table"]').textContent(),
  units: await page.locator('.load-unit').allTextContents(),
  tableStatus: await page.locator('.case-gm-table-status').textContent(),
  superpose: await page.locator('.case-gm-superpose').textContent(),
}
note(`④ 英文文案：${JSON.stringify(english)}`)
// 单位与方向符号不翻译。表格波形没有 `a` 输入，先切到常数让 m/s² 出现。
await page.locator('.case-gm-kind').selectOption('const')
await page.waitForTimeout(400)
const englishUnits = await page.locator('.load-unit').allTextContents()
const amplitudeUnit = await page.locator('.case-gm-a').getAttribute('placeholder')
await page.locator('.case-gm-kind').selectOption('table')
await page.waitForTimeout(300)
const unitsKept = ['m/s²', 's'].every((unit) => englishUnits.join(' | ').includes(unit))
const dofsKept = JSON.stringify(english.dofValues) === JSON.stringify(['UX', 'UY', 'UZ'])
note(
  `④ 单位保持=${unitsKept}（units=${JSON.stringify(englishUnits)}，a 占位符=${amplitudeUnit}）；` +
    `方向符号保持=${dofsKept}；superpose 含 f_eff=${english.superpose.includes('f_eff')}`,
)
await widenRight()
await screenshot('p48-05-english.png')
await page.locator('.case-cancel').click()
await page.waitForTimeout(300)

/* ── ⑤ 非法表格（t 逆序 / 1 点）→ 保存被拦 + 可操作原因 ────────────── */
await reloadWithDocument('zh-CN')
await openCases()
await chooseCase('地震时程')
await page.locator('.case-th-kind-0').selectOption('table')
await page.waitForTimeout(400)
// 先用一张 2 点表把 2001 行的地面运动表换成可编辑的小表（逆序 / 删到 1 点都方便）。
await pasteCsv('.case-th-table-0-paste', '0,0\n0.1,1\n')
await page.locator('.case-th-table-0-parse').click()
await page.waitForTimeout(400)
const firstT = await page.locator('.case-th-table-0-t-0').inputValue()
await page.locator('.case-th-table-0-t-1').fill(firstT)
await page.waitForTimeout(400)
const invalidDisabled = await page.locator('.case-ok').isDisabled()
const invalidMessage = await page.locator('.case-th-table-0-message').textContent()
const invalidRowBorder = await page
  .locator('.case-th-table-0-t-1')
  .evaluate((element) => element.style.borderColor)
note(`⑤ t 逆序：确定禁用=${invalidDisabled}；报错="${invalidMessage}"；格子红框=${invalidRowBorder}`)
await screenshot('p48-06-invalid-order.png')
// 删到只剩 1 点 → 另一条可操作原因。
await page.locator('.case-th-table-0-remove-1').click()
await page.waitForTimeout(400)
const onePointMessage = await page.locator('.case-th-table-0-message').textContent()
const onePointDisabled = await page.locator('.case-ok').isDisabled()
note(`⑤ 1 点：确定禁用=${onePointDisabled}；报错="${onePointMessage}"`)
await screenshot('p48-07-invalid-one-point.png')
const dialogStillOpen = (await page.locator('.case-dialog-layout').count()) === 1
await page.locator('.case-cancel').click()
await page.waitForTimeout(300)
const afterCancel = await caseOf('地震时程')
note(
  `⑤ 非法表格未保存：对话框仍在=${dialogStillOpen}；` +
    `文档里荷载表格仍=${afterCancel?.spec?.loads?.[0]?.points?.length} 点、` +
    `地面运动仍=${afterCancel?.spec?.groundMotion?.points?.length} 点`,
)

/* ── ⑥ 控制台错误 + 日志落盘 ────────────────────────────────────────── */
writeFileSync(resolve(SHOT, 'p48-console-errors.txt'), `${JSON.stringify(consoleErrors, null, 1)}\n`)
note(`⑥ 控制台错误数：${consoleErrors.length}`)
writeFileSync(resolve(SHOT, 'p48-verify-log.txt'), `${log.join('\n')}\n`)
await browser.close()
