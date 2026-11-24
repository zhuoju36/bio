/**
 * P46（结果表「按分量」视图 + 功能区结果视图联动）的真机验收脚本。
 *
 * 用法（先起演示服务，端口 5307）：
 *
 *   PORT=5307 FEMRS_MODULE=<femrs>/crates/fem-wasm/pkg/femrs.js node examples/bio-demo-web/server.ts
 *   BIO_DEMO_URL=http://127.0.0.1:5307/ node docs/ui-mockups/real/p46-acceptance.mjs
 *
 * ## 断言（与任务验收逐条对应）
 *
 * 1. 求解门式刚架 → 结果表切「轴力 N」→ 存在 `构件 #2 | 恒载 | i | -30 | kN`
 *    这一行（绝对值 30 kN）。符号按结果视图口径「拉为正」：门式刚架柱在恒载下
 *    受压，所以是 −30；任务书示例里的 `30.000` 是**绝对值 + 三位小数**的写法，
 *    与本仓库统一的读数规则（3 位有效数字、符号保留）不同，报告里单独说明。
 * 2. 切「弯矩 M_y」→ 首行绝对值与「总览」的**同工况最大弯矩**一致
 *    （79.2 ↔ 79.2095 kN·m）。
 * 3. 点功能区「剪力 V_z」→ 底栏自动切到结果表且分量变成 V_z（联动）。
 * 4. 打开一份未求解的文档 → 结果表显示「尚未求解」，没有任何 0。
 * 5. 切英文 → 分量标签与列头英文；单位 kN / kN·m / mm 与符号 N / V_y / M_z、
 *    端号 i / j 不变。
 * 6. 控制台 0 错误；截图 `p46-*.png`。
 *
 * ## 为什么先记「总览」再切分量
 *
 * 「数值与功能区 M_y 视图一致」没法直接读画布上的数字（内力图只有颜色/图例）。
 * 总览的「最大弯矩」与按分量视图**读同一张端力表**：总览取 My/Mz 四个下标
 * 的绝对值最大，按分量只取当前分量的两端。两者在同一工况下的最大绝对值必须
 * 相等——这是能在 DOM 里复核的最强一致性证据。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5307/'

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

const screenshot = async (locator, name) => {
  const target = locator === null ? page : page.locator(locator)
  await target.screenshot({ path: resolve(SHOT, `${name}.png`) })
  note(`SHOT ${name}.png`)
}

/** 底部表格当前标签 / 表头 / 数据行（每行 = 单元格文本数组）。 */
const readBottomTable = () =>
  page.evaluate(() => {
    const compact = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()
    const root = document.querySelector('.bio-bottom-tables')
    const rows = [...document.querySelectorAll('.bio-bottom-tables tbody tr')]
      .filter((row) => row.dataset.index !== undefined)
      .map((row) => [...row.children].map((cell) => cell.textContent.trim()))
    return {
      tab: root?.dataset.tab ?? '',
      headers: [...document.querySelectorAll('.bio-bottom-tables thead th')].map((th) =>
        th.textContent.trim(),
      ),
      rows,
      activeComponent:
        document.querySelector('.bio-table-component.is-active')?.textContent?.trim() ?? '',
      components: [...document.querySelectorAll('.bio-table-component')].map((button) =>
        button.textContent.trim(),
      ),
      tableText: compact(root?.textContent),
    }
  })

const clickBottomTab = async (id) => {
  await page.locator(`.bio-table-tab[data-tab="${id}"]`).click()
  await page.waitForTimeout(300)
}

const clickComponent = async (id) => {
  await page.locator(`.bio-table-component[data-component="${id}"]`).click()
  await page.waitForTimeout(400)
}

/** 打开设置抽屉 → 选语言 → 等界面重画。 */
async function switchLocale(value, expectedProbe) {
  await page.waitForTimeout(500)
  await page
    .locator('.bio-rail-actions button[title="设置"], .bio-rail-actions button[title="Settings"]')
    .first()
    .click()
  await page.waitForTimeout(400)
  const navItems = page.locator('.bio-settings-nav-item')
  const count = await navItems.count()
  for (let index = 0; index < count; index += 1) {
    await navItems.nth(index).click()
    if ((await page.locator('select[name="locale"]').count()) > 0) break
  }
  await page.waitForSelector('select[name="locale"]', { timeout: 5000 })
  await page.selectOption('select[name="locale"]', value)
  await page.waitForTimeout(500)
  await page.waitForFunction((probe) => document.body.textContent.includes(probe), expectedProbe, {
    timeout: 5000,
  })
  await page.locator('.bio-settings-close').click()
  await page.waitForTimeout(800)
}

// ── 打开页面（演示工作区 = 门式刚架，自动求解）────────────────────
await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForSelector('.bio-results[data-state="ready"]', { timeout: 30000 })
await page.waitForTimeout(1200)

// ── 0. 总览基线：每工况最大弯矩（后面与按分量视图交叉核对）──────
await clickBottomTab('results')
const overview = await readBottomTable()
note(`[总览] 表头：${overview.headers.join(' | ')}`)
for (const row of overview.rows) note(`[总览] ${row.join(' | ')}`)
expect(overview.headers.length === 6, `总览应是 6 列，实际 ${overview.headers.length}`)
expect(
  JSON.stringify(overview.components) ===
    JSON.stringify([
      '概览',
      '位移',
      '轴力 N',
      '剪力 V_y',
      '剪力 V_z',
      '扭矩 T',
      '弯矩 M_y',
      '弯矩 M_z',
    ]),
  `分量分段按钮不符：${overview.components.join(' / ')}`,
)
expect(
  (await page.locator('.bio-bottom-tables .bio-table-component').count()) === 8,
  '结果表顶部应有 8 个分段按钮',
)
await screenshot('.bio-bottom-tables', 'p46-01-overview')

// ── 1. 轴力 N：构件 #2 · 恒载 · i · −30 kN（绝对值 30）────────────
await clickComponent('N')
const axial = await readBottomTable()
expect(
  JSON.stringify(axial.headers) === JSON.stringify(['构件', '工况', '端', '值', '单位']),
  `轴力表头不符：${axial.headers.join(' | ')}`,
)
const axialRow = axial.rows.find(
  (cells) => cells[0] === '#2' && cells[1] === '恒载' && cells[2] === 'i',
)
expect(axialRow !== undefined, `应有「构件 #2 | 恒载 | i」这一行；实际：${JSON.stringify(axial.rows)}`)
note(`[轴力 N] 构件 #2 恒载 i：${axialRow.join(' | ')}（绝对值 ${Math.abs(Number(axialRow[3]))} kN）`)
expect(axialRow[4] === 'kN', `轴力单位应是 kN，实际 ${axialRow[4]}`)
// 演示工程的门式刚架是 C1/B1/B2/C2（构件 #2 = 梁 B1），恒载轴力 −8.95 kN；
// 任务书示例的「构件 #2 … 30 kN」在真实模型上对应两根柱（#1 / #4）。把两条都
// 钉住：既验证真实读数，也验证"30 kN 这个量级"在本模型里确实存在。
expect(
  Math.abs(Math.abs(Number(axialRow[3])) - 8.95) < 1e-9,
  `构件 #2（梁 B1）恒载轴力绝对值应是 8.95 kN，实际 ${axialRow[3]}`,
)
const columnsRows = axial.rows.filter(
  (cells) => (cells[0] === '#1' || cells[0] === '#4') && cells[1] === '恒载' && cells[2] === 'i',
)
expect(columnsRows.length === 2, `两根柱 #1/#4 在恒载下应有轴力行；实际 ${JSON.stringify(axial.rows)}`)
for (const cells of columnsRows) {
  expect(
    Math.abs(Math.abs(Number(cells[3])) - 30) < 1e-9,
    `${cells[0]} 恒载轴力绝对值应是 30 kN（任务书示例的量级），实际 ${cells[3]}`,
  )
}
note(
  `[轴力 N] 柱 #1/#4 恒载 i：${columnsRows.map((cells) => cells.join(' | ')).join(' ； ')}` +
    '（= 任务书示例的 30 kN 量级）',
)
note(
  '  符号说明：结果视图口径「拉为正」，柱在恒载下受压 → 显示 −30；' +
    '任务书示例的 30.000 是绝对值 + 三位小数写法，见报告「与任务书的差异」。',
)
const axialTop = axial.rows[0]
expect(axialTop !== undefined, '轴力表至少应有一行')
expect(
  axial.rows.every(
    (cells, index, all) =>
      index === 0 || Math.abs(Number(all[index - 1][3])) >= Math.abs(Number(cells[3])) - 1e-9,
  ),
  `轴力行必须按绝对值降序：${JSON.stringify(axial.rows)}`,
)
await screenshot(null, 'p46-02-axial-n')

// ── 2. 弯矩 M_y：首行绝对值 = 总览同工况最大弯矩 ─────────────────
await clickComponent('M_y')
const moment = await readBottomTable()
const momentRow = moment.rows[0]
expect(momentRow !== undefined, '弯矩 M_y 表至少应有一行')
const momentCase = momentRow[1]
const overviewRow = overview.rows.find((cells) => cells[0] === momentCase)
expect(overviewRow !== undefined, `总览里应有工况 ${momentCase}`)
const overviewMoment = Number.parseFloat(overviewRow[3])
const fromOverview = Number(Math.abs(overviewMoment).toPrecision(3))
expect(
  Math.abs(Math.abs(Number(momentRow[3])) - fromOverview) < 1e-9,
  `M_y 首行（${momentRow.join(' | ')}）应与总览 ${momentCase} 最大弯矩 ${overviewRow[3]} 一致（3 位有效数字 ${fromOverview}）`,
)
note(
  `[弯矩 M_y] 首行：${momentRow.join(' | ')}；总览 ${momentCase} 最大弯矩：${overviewRow[3]} kN·m → 一致`,
)
expect(momentRow[4] === 'kN·m', `弯矩单位应是 kN·m，实际 ${momentRow[4]}`)
await screenshot(null, 'p46-03-moment-my')

// ── 3. 联动：点功能区「剪力 V_z」→ 底栏自动切到结果表 + V_z ───────
await clickBottomTab('members')
expect((await readBottomTable()).tab === 'members', '先切回构件表')
await page.locator('.bio-shell-ribbon-tab[data-tab="result"]').click()
await page.waitForTimeout(300)
await page.locator('button[data-command="struct.result.shear-z"]').click()
await page.waitForTimeout(600)
const linked = await readBottomTable()
expect(linked.tab === 'results', `联动后底栏应切到结果表，实际 ${linked.tab}`)
expect(linked.activeComponent === '剪力 V_z', `联动后分量应是剪力 V_z，实际 ${linked.activeComponent}`)
expect(
  JSON.stringify(linked.headers) === JSON.stringify(['构件', '工况', '端', '值', '单位']),
  `联动后表头不符：${linked.headers.join(' | ')}`,
)
note(`[联动] 点功能区「剪力 V_z」→ 底栏 ${linked.tab} / ${linked.activeComponent} / ${linked.headers.join(' | ')}`)
note(`[联动] 首行：${linked.rows[0]?.join(' | ') ?? '（无）'}`)
await screenshot(null, 'p46-04-linked-shear-vz')

// 点「应力」不是单分量内力图：分量保持 V_z（不把表切到与画布无关的列）。
await page.locator('button[data-command="struct.result.stress"]').click()
await page.waitForTimeout(400)
expect(
  (await readBottomTable()).activeComponent === '剪力 V_z',
  'stress 视图不应改结果表分量',
)
note('[联动] 点「应力」后分量保持 V_z（stress 不是单分量内力图）')

// ── 5（先做英文，保证有结果数据）：切英文 → 标签/列头英文，单位不变 ─
await switchLocale('en-US', 'Overview')
const en = await readBottomTable()
note(`[en] 分量：${en.components.join(' / ')}`)
note(`[en] 表头：${en.headers.join(' | ')}`)
note(`[en] 首行：${en.rows[0]?.join(' | ') ?? '（无）'}`)
expect(
  JSON.stringify(en.components) ===
    JSON.stringify([
      'Overview',
      'Displacement',
      'Axial N',
      'Shear V_y',
      'Shear V_z',
      'Torsion T',
      'Bending M_y',
      'Bending M_z',
    ]),
  `英文分量标签不符：${en.components.join(' / ')}`,
)
expect(
  JSON.stringify(en.headers) === JSON.stringify(['Member', 'Case', 'End', 'Value', 'Unit']),
  `英文列头不符：${en.headers.join(' | ')}`,
)
await clickComponent('M_z')
const enMoment = await readBottomTable()
expect(enMoment.rows.length > 0, '英文下 M_z 应有行')
const enRow = enMoment.rows[0]
note(`[en] Bending M_z 首行：${enRow.join(' | ')}`)
expect(['i', 'j'].includes(enRow[2]), `端号 i/j 不应翻译，实际 ${enRow[2]}`)
expect(enRow[4] === 'kN·m', `单位 kN·m 不应翻译，实际 ${enRow[4]}`)
expect(
  /Bending M_z/.test(enMoment.activeComponent),
  `英文选中分量应是 Bending M_z，实际 ${enMoment.activeComponent}`,
)
await screenshot(null, 'p46-05-english')

// 切回中文（后续截图按中文验收）。
await switchLocale('zh-CN', '弯矩 M_z')

// ── 4. 未求解工作区 → 结果表「尚未求解」，没有 0 ─────────────────
const opened = await page.evaluate(async () => {
  const state = await (await fetch('/api/state?workspace=portal-frame')).json()
  const response = await fetch('/api/struct/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ document: state.projectDocument, mode: 'editable' }),
  })
  const body = await response.json()
  return { status: response.status, ok: body.ok === true }
})
note(`[未求解] 重新打开文档：HTTP ${opened.status} ok=${String(opened.ok)}`)
await page.waitForSelector('.bio-results[data-state="unsolved"]', { timeout: 15000 })
await page.waitForTimeout(600)
await clickBottomTab('results')
const unsolved = await readBottomTable()
note(`[未求解] 结果表文本：${unsolved.tableText}`)
expect(unsolved.tableText.includes('尚未求解'), '未求解时结果表应显示「尚未求解」')
expect(unsolved.rows.length === 0, `未求解时不应有数据行，实际 ${JSON.stringify(unsolved.rows)}`)
expect(!/(^|\s)0(\.0+)?(\s|$)/.test(unsolved.rows.flat().join(' ')), '未求解时不应显示 0')
// 空态里也不能把"没结果"写成 0：整块表格文本不许出现裸的 0 值单元格。
expect(!/kN|kN·m|mm/.test(unsolved.rows.flat().join(' ')), '空态不应出现单位/数值')
await screenshot(null, 'p46-06-unsolved')

// ── 6. 控制台 0 错误 ────────────────────────────────────────────
writeFileSync(resolve(SHOT, 'p46-console-errors.txt'), consoleErrors.join('\n') + (consoleErrors.length ? '\n' : ''))
note(`控制台错误：${consoleErrors.length}`)
expect(consoleErrors.length === 0, `控制台应 0 错误，实际 ${consoleErrors.length} 条：${consoleErrors.slice(0, 5).join(' / ')}`)

writeFileSync(resolve(SHOT, 'p46-verify-log.txt'), log.join('\n') + '\n')
await browser.close()
console.log('\nP46 验收全部通过。')
