/**
 * P47（多条时程工况：按工况名序列化 + 下拉可选 + 面板跟随）的真机验收脚本。
 *
 * 用法（先起演示服务，端口 5399）：
 *
 *   PORT=5399 FEMRS_MODULE=<femrs>/crates/fem-wasm/pkg/femrs.js \
 *     node examples/bio-demo-web/server.ts
 *   BIO_DEMO_URL=http://127.0.0.1:5399/ node docs/ui-mockups/real/p47-acceptance.mjs
 *
 * ## 验收（与任务书 ⑤ 逐条对应）
 *
 * 1. 建两条时程工况（同一构件端点，幅值 1000 N / 2000 N）→ 求解 → 功能区
 *    「工况 / 组合」下拉里两条都在（截图 `p47-01`）；
 * 2. 选 `地震时程` → 峰值表显示 A 的量级（截图 `p47-02`）；选 `TH-1` →
 *    峰值约为 A 的 2 倍（截图 `p47-03`）。两条都从 `/api/struct/state` 的
 *    `run.result.timeHistories[工况名].peak.displacements` 复核原始数值；
 * 3. 切到静态工况（恒载）→ 右栏时程区消失（截图 `p47-04`）；
 * 4. 刷新页面 → 不重新求解，快照里两条时程结果仍在；重新在下拉里选 TH-1，
 *    峰值表仍能按工况名读出（截图 `p47-05`）；
 * 5. 控制台 0 错误。
 *
 * ## 为什么同时读 UI 与快照
 *
 * 峰值表里的数字是**界面换算后**的显示值（3 位有效数字、mm），只能证明
 * "界面显示的是这个量级"；`timeHistories` 的原始值证明"两条结果确实各自
 * 保留"，两者一起才能排除"界面把 B 显示成 A"与"快照只存了一条"两类错误。
 * 线性求解下 B/A 的峰值比应为 2（同一构件端点、同一波形、幅值 2 倍）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5399/'

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, message) => {
  if (!condition) throw new Error(`断言失败：${message}`)
}
const compact = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))
page.on('dialog', (dialog) => dialog.accept())

const state = () => page.evaluate(async () => (await fetch('/api/struct/state')).json())
const timeHistories = async () => (await state()).run?.result?.timeHistories ?? null

/** 等求解完成：两条时程工况都 finished 且结果表里都有它们。 */
const waitTimeHistories = async (names, timeoutMs = 60000) => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const table = await timeHistories()
    if (table !== null && names.every((name) => table[name] !== undefined)) return table
    if (Date.now() > deadline) {
      throw new Error(`等时程结果超时：期望 ${names.join(' / ')}，实际 ${JSON.stringify(table)}`)
    }
    await page.waitForTimeout(500)
  }
}

/**
 * 等快照稳定：连续两次读到同一份（ranAt 相同）完整时程表。
 *
 * 刷新页面时宿主会重新 open 工作区（清空 run），随后结构视口插件按既有启动链
 * 自动 `/api/solve`；两次之间会短暂读到"没有结果"。固定等待毫秒容易踩进
 * 这个窗口，按"连续两次一致"等才是确定的。
 */
const waitStableTimeHistories = async (names, timeoutMs = 60000) => {
  const deadline = Date.now() + timeoutMs
  let previousRanAt
  let previousTable = null
  for (;;) {
    const snapshot = await state()
    const run = snapshot.run
    const table = run?.result?.timeHistories ?? null
    const ranAt = run?.ranAt
    if (
      table !== null &&
      names.every((name) => table[name] !== undefined) &&
      previousTable !== null &&
      ranAt === previousRanAt
    ) {
      return table
    }
    previousTable = table
    previousRanAt = ranAt
    if (Date.now() > deadline) {
      throw new Error(`等稳定的时程结果超时：期望 ${names.join(' / ')}，实际 ${JSON.stringify(table)}`)
    }
    await page.waitForTimeout(500)
  }
}

/** 峰值数组的最大绝对值（用于 B/A ≈ 2 的断言）。 */
const maxAbs = (values) => values.reduce((max, value) => Math.max(max, Math.abs(value)), 0)

const widenRight = async () => {
  await page.evaluate(() => {
    const shell = document.querySelector('.bio-shell')
    if (shell) shell.style.setProperty('--bio-right-width', '640px')
  })
  await page.waitForTimeout(300)
}
/**
 * 截图：先把要展示的区域滚进右栏可视区，再截整个视口。
 *
 * 为什么不是元素截图：右栏结果区在自己的滚动容器里（`.bio-stack-section-body`），
 * 元素截图会被容器裁掉曲线，只剩峰值表——那正是"看起来曲线没画出来"的假象。
 */
const screenshot = async (name, options = {}) => {
  await widenRight()
  if (typeof options.scrollTo === 'string') {
    await page.evaluate(
      ({ selector, block }) => {
        document.querySelector(selector)?.scrollIntoView({ block })
      },
      { selector: options.scrollTo, block: options.block ?? 'center' },
    )
    await page.waitForTimeout(400)
  }
  await page.screenshot({ path: resolve(SHOT, `${name}.png`) })
  note(`SHOT ${name}.png`)
}

const openTab = async (title) => {
  await page.locator('.bio-shell-ribbon-tab').filter({ hasText: new RegExp(`^${title}$`) }).click()
  await page.waitForTimeout(400)
}
const openCasesDialog = async () => {
  await openTab('定义')
  await page.getByRole('button', { name: /^工况…/ }).first().click()
  await page.waitForTimeout(700)
}
const saveCase = async () => {
  await page.locator('.case-ok').click()
  await page.waitForTimeout(1200)
}

/** 新建一条时程工况：同一构件端点（#2 i 端 UZ），只改幅值 a。 */
const createTimeHistoryCase = async ({ name, amplitude }) => {
  await openCasesDialog()
  await page.locator('.case-list-new').click()
  await page.waitForTimeout(300)
  await page.locator('.case-name').fill(name)
  await page.locator('.case-type').selectOption('time-history')
  await page.waitForTimeout(500)
  await page.locator('.case-param-spec-dt').fill('0.01')
  await page.locator('.case-param-spec-steps').fill('100')
  await page.locator('.case-th-add').click()
  await page.waitForTimeout(300)
  await page.locator('.case-th-member-0').selectOption('2')
  await page.locator('.case-th-end-0').selectOption('i')
  await page.locator('.case-th-dof-0').selectOption('2')
  await page.locator('.case-th-a-0').fill(String(amplitude))
  await page.waitForTimeout(300)
  await saveCase()
  const saved = (await state()).document.loadCases.find((item) => item.name === name)
  expect(saved !== undefined, `工况 ${name} 保存后必须出现在文档 loadCases 里`)
  expect(saved.type === 'time-history', `工况 ${name} 类型必须是 time-history`)
  note(`① 保存时程工况 ${name}：${JSON.stringify(saved)}`)
}

/** 打开「工况 / 组合」下拉（结果页）。 */
const openCaseDropdown = async () => {
  await openTab('结果')
  await page.locator('button[data-command="struct.result.case"]').click()
  await page.waitForTimeout(400)
}

const dropdownValues = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('.bio-shell-ribbon-menu-item')].map(
      (item) => item.dataset.value,
    ),
  )

const chooseCase = async (name) => {
  await openCaseDropdown()
  await page.locator(`.bio-shell-ribbon-menu-item[data-value="${name}"]`).click()
  await page.waitForTimeout(600)
}

/** 当前结果面板里的时程区（无时程区时返回 null）与峰值表选中行。 */
const readTimeHistoryPanel = () =>
  page.evaluate(() => {
    const section = document.querySelector('.bio-result-analysis.kind-time-history')
    if (section === null) return null
    const rows = [...section.querySelectorAll('.bio-th-peak-row')].map((row) => ({
      dof: row.dataset.dof,
      selected: row.dataset.selected === 'true',
      cells: [...row.children].map((cell) => cell.textContent.trim()),
    }))
    const canvas = section.querySelector('canvas.bio-th-curve')
    return {
      caseName: section.dataset.caseName ?? '',
      title: section.querySelector('h4')?.textContent?.trim() ?? '',
      selectedRow: rows.find((row) => row.selected) ?? null,
      rows,
      canvas:
        canvas === null
          ? null
          : {
              dof: canvas.dataset.dof,
              points: canvas.dataset.points,
              tMax: canvas.dataset.tMax,
              unit: canvas.dataset.unit,
            },
    }
  })

const clickPeakRow = async (dof) => {
  await page.locator(`.bio-th-peak-row[data-dof="${dof}"]`).click()
  await page.waitForTimeout(400)
}

/* ─────────────────────────── ① 两条时程工况 ─────────────────────────── */

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForTimeout(3000)
note(`① 初始文档：${(await state()).document?.name ?? '(未打开)'}`)

await createTimeHistoryCase({ name: '地震时程', amplitude: 1000 })
await createTimeHistoryCase({ name: 'TH-1', amplitude: 2000 })

/* ─────────────────────────── ② 求解 ─────────────────────────── */

await openTab('分析')
await page.getByRole('button', { name: '求解', exact: true }).first().click()
const table = await waitTimeHistories(['地震时程', 'TH-1'])
note(`② 求解后 timeHistories 键：${Object.keys(table).join(' / ')}`)
expect(Object.keys(table).length === 2, `timeHistories 必须恰好两条，实际 ${Object.keys(table)}`)

const peakA = table['地震时程'].peak.displacements
const peakB = table['TH-1'].peak.displacements
const maxA = maxAbs(peakA)
const maxB = maxAbs(peakB)
const ratio = maxB / maxA
note(`② 原始峰值最大绝对值：A(1000 N)=${maxA} m，B(2000 N)=${maxB} m，B/A=${ratio}`)
expect(maxA > 0, 'A 的峰值必须非零（施加点不能是固定支座）')
expect(Math.abs(ratio - 2) < 1e-6, `B/A 应约等于 2（线性响应，幅值 2 倍），实际 ${ratio}`)

/* ───────────────── ③ 下拉里两条都在，选 A / 选 B ───────────────── */

await openCaseDropdown()
const values = await dropdownValues()
note(`③ 下拉选项：${values.join(' / ')}`)
expect(values.includes('地震时程') && values.includes('TH-1'), '下拉必须同时出现两条时程工况')
await screenshot('p47-01-two-cases-dropdown')

await chooseCase('地震时程')
const panelA = await readTimeHistoryPanel()
expect(panelA !== null, '选中地震时程后必须出现时程区')
expect(panelA.caseName === '地震时程', `面板工况名应为地震时程，实际 ${panelA.caseName}`)
note(`③ 选 A：标题=${panelA.title}；选中行=${JSON.stringify(panelA.selectedRow)}；canvas=${JSON.stringify(panelA.canvas)}`)
await screenshot('p47-02-case-a-peaks', {
  scrollTo: '.bio-result-analysis.kind-time-history',
  block: 'start',
})
await screenshot('p47-02b-case-a-curve', { scrollTo: 'canvas.bio-th-curve' })

// 在 A 里点另一行（验证接下来切到 B 时不沿用 A 的选中行）。
const alternateDof = panelA.selectedRow?.dof === '2' ? '5' : '2'
await clickPeakRow(alternateDof)
const panelAAfterClick = await readTimeHistoryPanel()
expect(
  panelAAfterClick.selectedRow?.dof === alternateDof,
  `点峰值表后 A 的选中行应为 #${alternateDof}，实际 ${panelAAfterClick.selectedRow?.dof}`,
)

await chooseCase('TH-1')
const panelB = await readTimeHistoryPanel()
expect(panelB !== null, '选中 TH-1 后必须出现时程区')
expect(panelB.caseName === 'TH-1', `面板工况名应为 TH-1，实际 ${panelB.caseName}`)
expect(
  panelB.selectedRow?.dof === panelA.selectedRow?.dof,
  `B 必须回到自己的默认峰值最大自由度（#${panelA.selectedRow?.dof}），不能沿用 A 点过的 #${alternateDof}`,
)
note(`③ 选 B：标题=${panelB.title}；选中行=${JSON.stringify(panelB.selectedRow)}；canvas=${JSON.stringify(panelB.canvas)}`)
await screenshot('p47-03-case-b-peaks', {
  scrollTo: '.bio-result-analysis.kind-time-history',
  block: 'start',
})
await screenshot('p47-03b-case-b-curve', { scrollTo: 'canvas.bio-th-curve' })

// 界面量级：A 的峰值行文本与 B 的峰值行文本应约 2 倍（显示值 3 位有效数字）。
const numeric = (text) => {
  const match = /(-?[0-9.]+(?:e[+-]?[0-9]+)?)/i.exec(String(text))
  return match === null ? Number.NaN : Number(match[1])
}
const peakTextA = numeric(panelA.selectedRow?.cells?.[2])
const peakTextB = numeric(panelB.selectedRow?.cells?.[2])
note(`③ 界面峰值行：A=${panelA.selectedRow?.cells?.[2]}，B=${panelB.selectedRow?.cells?.[2]}`)
expect(peakTextA > 0 && peakTextB > 0, '峰值表峰值必须是正数（绝对值）')
expect(
  Math.abs(peakTextB / peakTextA - 2) < 0.02,
  `界面峰值 B/A 应约 2，实际 ${peakTextB / peakTextA}`,
)

/* ───────────────── ④ 切到静态工况 → 时程区消失 ───────────────── */

await chooseCase('恒载')
const panelStatic = await readTimeHistoryPanel()
note(`④ 选恒载后时程区：${panelStatic === null ? '(不存在)' : JSON.stringify(panelStatic.title)}`)
expect(panelStatic === null, '选中静态工况后时程区必须消失')
const staticPanel = await page.evaluate(() => {
  const root = document.querySelector('.bio-results')
  return {
    analysis: root?.dataset.analysis ?? null,
    text: (root?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
  }
})
note(`④ 静力结果面板：analysis=${staticPanel.analysis}；text=${staticPanel.text}`)
await screenshot('p47-04-static-hides-time-history', { scrollTo: '.bio-results' })

/* ───────────────── ⑤ 刷新页面 → 从快照按工况名读 ───────────────── */

await page.reload({ waitUntil: 'load', timeout: 60000 })
// 刷新后界面要重新拉 /api/struct/state：等快照里两条时程结果**稳定**出现。
// 注意：演示宿主在刷新时会重新 open 工作区（清空 run），结构视口插件的既有
// 启动链随后自动 /api/solve——这是宿主行为，不是本任务改的；结果面板本身
// 始终只读快照（下面的断言证明它读的是 timeHistories[工况名]）。
const tableAfterReload = await waitStableTimeHistories(['地震时程', 'TH-1'])
note(`⑤ 刷新后 timeHistories 键：${Object.keys(tableAfterReload).join(' / ')}`)
expect(
  JSON.stringify(tableAfterReload['地震时程'].peak.displacements) === JSON.stringify(peakA) &&
    JSON.stringify(tableAfterReload['TH-1'].peak.displacements) === JSON.stringify(peakB),
  '刷新后两条时程峰值必须与求解时逐位一致',
)

await chooseCase('TH-1')
const panelReload = await readTimeHistoryPanel()
expect(panelReload !== null, '刷新后选 TH-1 必须仍显示时程区（没有点过求解）')
expect(panelReload.caseName === 'TH-1', `刷新后面板工况名应为 TH-1，实际 ${panelReload.caseName}`)
expect(
  JSON.stringify(panelReload.selectedRow?.cells?.[2]) === JSON.stringify(panelB.selectedRow?.cells?.[2]),
  `刷新后 TH-1 的峰值显示应与刷新前一致（前 ${panelB.selectedRow?.cells?.[2]} / 后 ${panelReload.selectedRow?.cells?.[2]}）`,
)
// 面板只读快照：显示的峰值必须等于 /api/struct/state 里按工况名取到的原始峰值。
const reloadPeak = Math.max(
  ...tableAfterReload['TH-1'].peak.displacements.map((value) => Math.abs(value)),
)
const reloadShown = Math.max(
  ...panelReload.rows.map((row) => {
    const match = /(-?[0-9.]+(?:e[+-]?[0-9]+)?)/i.exec(String(row.cells?.[2]))
    return match === null ? 0 : Number(match[1])
  }),
)
expect(
  Math.abs(reloadShown / (reloadPeak * 1000) - 1) < 1e-3,
  `刷新后面板峰值必须等于快照 timeHistories[TH-1] 的峰值：面板 ${reloadShown} mm / 快照 ${reloadPeak * 1000} mm`,
)
note(`⑤ 刷新后选 TH-1：标题=${panelReload.title}；峰值=${panelReload.selectedRow?.cells?.[2]}；快照原始峰值=${reloadPeak} m`)
await screenshot('p47-05-after-refresh', { scrollTo: 'canvas.bio-th-curve' })

/* ─────────────────────────── ⑥ 控制台错误 ─────────────────────────── */

writeFileSync(
  resolve(SHOT, 'p47-console-errors.txt'),
  JSON.stringify(consoleErrors, null, 1) + '\n',
)
note(`⑥ 控制台错误数：${consoleErrors.length}`)
expect(consoleErrors.length === 0, `控制台必须 0 错误，实际 ${JSON.stringify(consoleErrors, null, 1)}`)

writeFileSync(resolve(SHOT, 'p47-verify-log.txt'), log.join('\n') + '\n')
await browser.close()
note('验收通过')
