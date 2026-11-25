/**
 * p51 验收：模型树的只读「截面 / 材料」两组 + 点击过滤（feat-tree-definitions）。
 *
 * 用法：先在 5511 起演示服务（本 worktree 代码），再
 *   node docs/ui-mockups/real/p51-acceptance.mjs
 *
 * 本机没有系统 Chrome，Chromium 来自 Playwright 缓存（`executablePath` 显式指定）。
 * 端到端走**真实 UI 操作**：门式刚架的树里读「截面 / 材料」两组与引用数 → 点截面行
 * （选中集合 + 构件表过滤条）→ 点清除恢复 → 新建一个未被引用的截面并点它
 * （提示且不清空选择）→ 切英文检查组名/副标题（定义名与尺寸不翻译）。
 *
 * ## 「画布高亮 N 根」为什么在这里只断言事件 detail
 *
 * 本分支基线 2850c68 的视口（`packages/bio-plugin-struct/client`）还没有选择反向通道；
 * 并行分支 `fix-delete-gaps` 正在加 `bio:struct-select-request` 的 `members` 分支。
 * 所以本脚本抓工作台派发的事件 detail，断言 `members` = 使用该截面的全部构件 id；
 * 画布像素级高亮在合并后由架构负责人在集成分支复验（见 p51-acceptance.md）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5511/'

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
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}

const screenshot = async (target, name) => {
  const locator = target === null ? page : page.locator(target)
  await locator.screenshot({ path: resolve(SHOT, `${name}.png`) })
  note(`SHOT ${name}.png`)
}

const definitions = () =>
  page.evaluate(async () => (await fetch('/api/struct/definitions')).json())

/** 取分组头（key / 标签 / 徽标）。 */
const readGroups = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-group-header]')].map((element) => ({
      key: element.dataset.groupHeader,
      label: element.children[1]?.textContent ?? '',
      badge: element.children[3]?.textContent ?? '',
    })),
  )

/** 取某一组里的条目（标签 / 副标题 / title）。 */
const readTreeItems = (kind) =>
  page.evaluate(
    (wanted) =>
      [...document.querySelectorAll(`[data-item-kind="${wanted}"]`)].map((element) => ({
        id: element.dataset.itemId,
        label: element.children[1]?.textContent ?? '',
        detail: element.children[2]?.textContent ?? '',
        title: element.title,
      })),
    kind,
  )

const readTableRows = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('.bio-table-content tbody tr[data-row-kind]')]
      .filter((row) => row.dataset.rowKind === 'member')
      .map((row) => row.dataset.rowId),
  )

const filterBarText = () =>
  page.evaluate(() =>
    (document.querySelector('.bio-table-definition-filter')?.textContent ?? '')
      .replace(/\s+/g, ' ')
      .trim(),
  )

const tableNote = () =>
  page.evaluate(() =>
    (document.querySelector('.bio-bottom-tables')?.textContent ?? '').replace(/\s+/g, ' '),
  )

/** 打开设置抽屉 → 选语言。 */
async function switchLocale(value, expectedProbe) {
  await page.waitForTimeout(1000)
  await page
    .locator('.bio-rail-actions button[title="设置"], .bio-rail-actions button[title="Settings"]')
    .first()
    .click()
  await page.waitForTimeout(400)
  const navItems = page.locator('.bio-settings-nav-item')
  const navCount = await navItems.count()
  for (let index = 0; index < navCount; index += 1) {
    await navItems.nth(index).click()
    if ((await page.locator('select[name="locale"]').count()) > 0) break
  }
  await page.waitForSelector('select[name="locale"]', { timeout: 5000 })
  await page.selectOption('select[name="locale"]', value)
  await page.waitForFunction((probe) => document.body.textContent.includes(probe), expectedProbe, {
    timeout: 5000,
  })
  await page.locator('.bio-settings-close').click()
  await page.waitForTimeout(800)
}

/** 把之前探测跑动出来的额外截面清掉，让验收从门式刚架的两截面开始。 */
async function resetDefinitions() {
  const snapshot = await definitions()
  for (const section of snapshot.sections ?? []) {
    if (section.id === 6 || section.id === 7) continue
    await page.evaluate(async (id) => {
      await fetch('/api/struct/definitions/section', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'delete', id }),
      })
    }, section.id)
  }
}

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForTimeout(3000)
await resetDefinitions()
await page.reload({ waitUntil: 'load' })
await page.waitForTimeout(3000)

/* ── ① 门式刚架：树里出现「截面 (2)」「材料 (1)」，400×400 显示被 N 根引用 ── */
const groups = await readGroups()
const groupIndex = (key) => groups.findIndex((group) => group.key === key)
const sectionsGroup = groups.find((group) => group.key === 'sections')
const materialsGroup = groups.find((group) => group.key === 'materials')
expect(sectionsGroup !== undefined, '树里有「截面」组')
expect(materialsGroup !== undefined, '树里有「材料」组')
expect(sectionsGroup?.badge === '2', '截面组徽标 = 2（定义数量）', sectionsGroup?.badge)
expect(materialsGroup?.badge === '1', '材料组徽标 = 1（定义数量）', materialsGroup?.badge)
expect(
  groupIndex('sections') === groupIndex('slabs') + 1 &&
    groupIndex('materials') === groupIndex('sections') + 1,
  '两组紧随「构件 / 板·墙」（定义是构件的属性）',
  `sections@${groupIndex('sections')} materials@${groupIndex('materials')} slabs@${groupIndex('slabs')}`,
)
const sectionItems = await readTreeItems('section')
const materialItems = await readTreeItems('material')
expect(sectionItems.length === 2, '截面条目 2 行', JSON.stringify(sectionItems))
expect(materialItems.length === 1, '材料条目 1 行', JSON.stringify(materialItems))
const rectItem = sectionItems.find((item) => item.label === '400×400')
expect(rectItem !== undefined, '截面行显示尺寸 400×400')
expect(rectItem?.detail === '被 2 根引用', '400×400 的副标题是「被 2 根引用」', rectItem?.detail)
expect(
  rectItem?.title === '400×400 · 被 2 根引用：柱 #1 · C1、柱 #4 · C2',
  '悬停提示列出引用构件',
  rectItem?.title,
)
expect(materialItems[0]?.label === 'C30', '材料行显示定义名 C30', materialItems[0]?.label)
expect(
  materialItems[0]?.detail === '被 4 根引用',
  'C30 的副标题是「被 4 根引用」',
  materialItems[0]?.detail,
)
const beforeRows = await readTableRows()
expect(beforeRows.join(',') === '1,2,3,4', '点之前构件表是全部 4 根', beforeRows.join(','))
await page.waitForTimeout(1200)
await screenshot(null, 'p51-01-tree-definitions')

/* ── ② 点截面行 → 选中集合（反向事件 members=N） + 构件表过滤 + 过滤条 ── */
await page.evaluate(() => {
  window.__p51Requests = []
  window.addEventListener('bio:struct-select-request', (event) => {
    window.__p51Requests.push(event.detail)
  })
})
await page.locator('[data-item-kind="section"][data-item-id="6"]').click()
await page.waitForTimeout(600)
const requests = await page.evaluate(() => window.__p51Requests)
const usage = (await definitions()).usage.sections['6']
expect(
  Array.isArray(requests[0]?.members) && requests[0].members.join(',') === '1,4',
  '派发 bio:struct-select-request，members = 使用该截面的构件 id',
  JSON.stringify(requests),
)
expect(requests[0]?.members?.length === usage, 'members 数量 = usage 计数', `${requests[0]?.members?.length} / ${usage}`)
expect(requests[0]?.id === 4, '反向事件的主选中 = 最后一根构件 #4', String(requests[0]?.id))
const filteredRows = await readTableRows()
expect(filteredRows.join(',') === '1,4', '构件表只剩引用截面 6 的两根', filteredRows.join(','))
const bar = await filterBarText()
expect(
  bar === '过滤中：截面 400×400（2 根） · 清除',
  '出现「过滤中：截面 400×400（2 根） · 清除」条',
  bar,
)
expect((await tableNote()).includes('已选 2 根构件'), '底栏说明已选 2 根')
await screenshot(null, 'p51-02-filtered-members')

/* ── ③ 点「清除」→ 表恢复全部 ─────────────────────────────────────── */
await page.locator('[data-action="clear-definition-filter"]').click()
await page.waitForTimeout(500)
const clearedRows = await readTableRows()
expect(clearedRows.join(',') === '1,2,3,4', '清除后构件表恢复全部 4 行', clearedRows.join(','))
expect((await filterBarText()) === '', '过滤条消失')
expect((await tableNote()).includes('已选 2 根构件'), '清除只撤过滤、不清空选择（仍已选 2 根）')
await screenshot(null, 'p51-03-cleared')

/* ── ④ 新建一个未被引用的截面 → 点它：提示且不清空选择 ─────────────── */
const created = await page.evaluate(async () => {
  const response = await fetch('/api/struct/definitions/section', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      action: 'create',
      section: { name: 'P51 未引用 200×400', shape: 'rect', params: { b: 0.2, h: 0.4 } },
    }),
  })
  return { status: response.status, body: await response.json() }
})
expect(created.status === 200 && typeof created.body?.id === 'number', '新建一个未被引用的截面', JSON.stringify(created))
await page.reload({ waitUntil: 'load' })
await page.waitForTimeout(3000)
const zeroRefId = String(created.body.id)
const rowsAfterCreate = await readTableRows()
expect(rowsAfterCreate.join(',') === '1,2,3,4', '刷新后构件表仍是全部 4 根')
// 刷新后选择是空的；先重新点一次截面（建立 2 根的选中），再清掉过滤——
// 0 引用点击必须保留这份选择。
await page.locator('[data-item-kind="section"][data-item-id="6"]').click()
await page.waitForTimeout(400)
await page.locator('[data-action="clear-definition-filter"]').click()
await page.waitForTimeout(400)
expect((await tableNote()).includes('已选 2 根构件'), '0 引用点击前已有 2 根选中')
await page.locator(`[data-item-kind="section"][data-item-id="${zeroRefId}"]`).click()
await page.waitForTimeout(600)
const toast = await page.evaluate(() => document.querySelector('.bio-toast-info')?.textContent ?? '')
expect(toast === '该截面没有被任何构件引用', '点 0 引用定义给出提示', toast)
expect((await filterBarText()) === '', '0 引用时不设置构件表过滤')
expect((await tableNote()).includes('已选 2 根构件'), '0 引用时不清空当前选择')
await screenshot(null, 'p51-04-zero-ref')

/* ── ⑤ 切英文：组名与副标题英文、定义名与尺寸不变 ────────────────── */
await switchLocale('en-US', 'Sections')
const enGroups = await readGroups()
const enSections = enGroups.find((group) => group.key === 'sections')
const enMaterials = enGroups.find((group) => group.key === 'materials')
expect(enSections?.label === 'Sections', '英文组名 Sections', enSections?.label)
expect(enMaterials?.label === 'Materials', '英文组名 Materials', enMaterials?.label)
const enSectionItems = await readTreeItems('section')
const enRect = enSectionItems.find((item) => item.label === '400×400')
expect(enRect !== undefined, '英文下截面尺寸 400×400 不变（数字不翻译）')
expect(
  enRect?.detail === 'Referenced by 2 members',
  '英文副标题 Referenced by N members',
  enRect?.detail,
)
const enMaterial = (await readTreeItems('material'))[0]
expect(enMaterial?.label === 'C30', '英文下材料名 C30 不变')
expect(
  (await readTreeItems('section')).some((item) => item.detail === 'Not referenced'),
  '英文下零引用写 Not referenced',
)
// 英文下点一次过滤条，确认底栏文案也跟语言走。
await page.locator('[data-item-kind="section"][data-item-id="6"]').click()
await page.waitForTimeout(500)
const enBar = await filterBarText()
expect(
  enBar === 'Filtering: Section 400×400 (2 members) · Clear',
  '英文过滤条 Filtering: Section 400×400 (2 members) · Clear',
  enBar,
)
await page.locator('[data-action="clear-definition-filter"]').click()
await page.waitForTimeout(300)
await page.waitForTimeout(1200)
await screenshot(null, 'p51-05-english')

/* ── ⑥ 控制台 0 错误 + 落盘 ─────────────────────────────────────── */
const failed = checks.filter((check) => check.pass !== true)
note(`⑥ 断言 ${checks.length} 条，失败 ${failed.length} 条；控制台错误 ${consoleErrors.length} 条`)
writeFileSync(resolve(SHOT, 'p51-console-errors.txt'), `${JSON.stringify(consoleErrors, null, 1)}\n`)
writeFileSync(resolve(SHOT, 'p51-verify-log.txt'), `${log.join('\n')}\n`)
await browser.close()

if (failed.length > 0 || consoleErrors.length > 0) {
  console.error('验收失败', failed)
  process.exitCode = 1
}
