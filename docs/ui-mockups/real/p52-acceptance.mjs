/**
 * p52 验收：删除构件/板墙的「引用清单 + 确认 + 级联删除（单步撤销）」。
 *
 * 用法：先在 5511 起演示服务（本 worktree 代码），再
 *   node docs/ui-mockups/real/p52-acceptance.mjs
 *
 * ## 走的是真实 UI
 *
 * 画布/模型树的选中、`Delete` 键、确认框按钮、`Ctrl+Z` 全部由浏览器事件触发；
 * 断言读 `/api/struct/state` 与 `GET /api/struct/member-references` 的实际数据。
 * 批量删除的"选中两根被引用构件"用工作台本来就有的反向选择通道
 * （`bio:struct-select-request`，detail 带 `members`）——树只能单选，画布框选
 * 依赖相机位置，这条通道正是模型树批量选择的生产路径（P51 已用它验收）。
 *
 * ## 覆盖
 *
 *  ① 门式刚架：梁 B1（#2）被恒载样式的结点荷载引用 → 删除弹确认（列 1 处荷载）
 *    → 确认 → 构件 4→3、荷载行消失 → 一次 Ctrl+Z 全部恢复；
 *  ② 无引用构件（B2 #3）→ 不弹确认框，直接删除；
 *  ③ 批量选 C1/C2（#1、#4 都被引用）→ **一个**汇总确认框 → 确认 → 两根都删，
 *    逐根一次撤销；
 *  ④ 取消 → 文档逐字节不变；
 *  ⑤ 板工作区：板被面荷载引用 → 确认框列「面荷载」→ 确认删除；
 *  ⑥ 控制台 0 错误 + 截图落盘。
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
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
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

const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, name) })
  note(`SHOT ${name}`)
}

const state = () => page.evaluate(async () => (await fetch('/api/struct/state')).json())
const documentOf = async () => (await state())?.document
const counts = async () => {
  const document = await documentOf()
  return {
    guid: document?.guid,
    members: Array.isArray(document?.members) ? document.members.length : 0,
    memberIds: (document?.members ?? []).map((member) => member.id),
    supports: Array.isArray(document?.supports) ? document.supports.length : 0,
    patterns: (document?.patterns ?? []).map((pattern) => ({
      name: pattern.name,
      loads: Array.isArray(pattern.loads) ? pattern.loads.length : 0,
      members: (pattern.loads ?? []).map((load) => load.member),
    })),
  }
}
const waitFor = async (predicate, label, timeout = 8000) => {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    last = await counts()
    if (predicate(last)) return last
    await page.waitForTimeout(200)
  }
  throw new Error(`验收失败：等待「${label}」超时，最后计数 ${JSON.stringify(last)}`)
}

const references = (id) =>
  page.evaluate(async (memberId) => {
    const response = await fetch(`/api/struct/member-references?id=${memberId}`)
    return { status: response.status, body: await response.json() }
  }, id)

/* ─────────────────────── DOM 操作 ─────────────────────── */

const treeRow = (kind, id) =>
  page.locator(`.bio-slot-left .bio-tree-row[data-item-kind="${kind}"][data-item-id="${id}"]`)

const expandGroup = async (key) => {
  const header = page.locator(`.bio-slot-left .bio-tree-row[data-group-header="${key}"]`)
  await header.click()
  await page.waitForTimeout(200)
}

const selectTreeRow = async (kind, id) => {
  await treeRow(kind, id).click()
  await page.waitForTimeout(250)
}

/** 工作台 → 视口的反向选择通道（树批量选择的生产路径）。 */
const selectMembers = async (members, primary) => {
  await page.evaluate(
    (detail) =>
      window.dispatchEvent(new CustomEvent('bio:struct-select-request', { detail })),
    { kind: 'member', id: primary, members },
  )
  await page.waitForTimeout(350)
}

const confirmDialog = () => page.locator('.bio-vdelete-confirm')
const dialogVisible = async () => (await confirmDialog().count()) > 0
const dialogText = async () =>
  (await dialogVisible()) ? confirmDialog().innerText() : ''
const clickDialogButton = async (label) => {
  await confirmDialog().locator('button', { hasText: label }).first().click()
  await page.waitForTimeout(500)
}
const toastText = () =>
  page.evaluate(() => document.querySelector('.bio-vtoast')?.textContent ?? '')
const undo = async () => {
  await page.keyboard.press('Control+z')
  await page.waitForTimeout(900)
}
const deleteSelection = async () => {
  await page.keyboard.press('Delete')
  await page.waitForTimeout(700)
}

/* ─────────────────────── ⓪ 门式刚架 ─────────────────────── */

note('⓪ 打开门式刚架（页面默认工作区）')
await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForTimeout(4000)
const portal = await waitFor((current) => current.members === 4, '门式刚架打开')
expect(portal.members === 4, '门式刚架 4 根构件', String(portal.members))
const b1 = await references(2)
expect(
  b1.status === 200 &&
    b1.body?.total === 1 &&
    b1.body.patternLoads.length === 1 &&
    b1.body.patternLoads[0].patternName === '恒载样式' &&
    b1.body.patternLoads[0].kind === 'nodal' &&
    b1.body.patternLoads[0].end === 'j' &&
    b1.body.supports.length === 0,
  'GET member-references：B1 只被恒载样式的结点荷载（j 端）引用',
  JSON.stringify(b1.body),
)
note(`  ✓ B1 引用：${JSON.stringify(b1.body)}`)

/* ─────────────── ① 有引用 → 确认框 → 级联删除 → 一次撤销全恢复 ─────────────── */

note('\n① 树里选梁 B1（#2）→ Delete → 确认框列 1 处荷载 → 确认 → 构件 4→3、荷载行消失')
await selectTreeRow('member', 2)
await deleteSelection()
expect(await dialogVisible(), '有引用时弹出删除确认框')
const dialog = await dialogText()
note(`  确认框原文：\n${dialog.split('\n').map((line) => `    ${line}`).join('\n')}`)
expect(dialog.includes('删除构件 #2（B1）'), '确认框标题写明构件 #2（B1）', dialog.split('\n')[0] ?? '')
expect(dialog.includes('会一并删除 1 处引用'), '确认框写明会一并删除 1 处引用')
expect(dialog.includes('（单步撤销可全部恢复）'), '单根删除写明单步撤销')
expect(dialog.includes('荷载：恒载样式 · 结点荷载（j 端）'), '明细列出恒载样式 · 结点荷载（j 端）')
expect(dialog.includes('删除（含引用）'), '确认按钮是「删除（含引用）」')
await screenshot('p52-01-confirm-dialog.png')

await clickDialogButton('删除（含引用）')
const afterCascade = await waitFor((current) => current.members === 3, '级联删除 B1')
const loadPattern = afterCascade.patterns.find((pattern) => pattern.name === '恒载样式')
expect(afterCascade.members === 3, '构件数 4 → 3', String(afterCascade.members))
expect(
  afterCascade.supports === portal.supports,
  'B1 上没有支座，支座数不变（没有被误删）',
  `${portal.supports} → ${afterCascade.supports}`,
)
expect(
  loadPattern !== undefined && loadPattern.loads === 0,
  '恒载样式里的结点荷载行被一并删除（空样式保留）',
  JSON.stringify(loadPattern),
)
const doneToast = await toastText()
expect(
  doneToast.includes('已删除构件 #2') && doneToast.includes('并一并删除 1 处引用'),
  '完成提示：已删除构件 #2，并一并删除 1 处引用',
  doneToast,
)
await screenshot('p52-02-cascade-deleted.png')

await undo()
const afterUndo = await waitFor((current) => current.members === 4, 'Ctrl+Z 恢复 B1')
const restoredPattern = afterUndo.patterns.find((pattern) => pattern.name === '恒载样式')
expect(afterUndo.members === 4, '一次 Ctrl+Z 恢复构件')
expect(
  restoredPattern !== undefined && restoredPattern.loads === 1,
  '同一次 Ctrl+Z 也恢复被级联删除的荷载行（单步撤销边界）',
  JSON.stringify(restoredPattern),
)
note('  ✓ 一次 Ctrl+Z：构件与荷载行一起回来')

/* ─────────────── ② 无引用 → 直接删除，不弹确认框 ─────────────── */

note('\n② 选无引用的梁 B2（#3）→ Delete → 不弹确认框、直接删')
const b2 = await references(3)
expect(b2.body?.total === 0, 'B2 没有任何引用', JSON.stringify(b2.body))
await selectTreeRow('member', 3)
await deleteSelection()
expect(!(await dialogVisible()), '无引用时不弹确认框（直接删除）')
const afterDirect = await waitFor((current) => current.members === 3, '直接删除 B2')
expect(afterDirect.members === 3, '构件数 4 → 3（无确认）', String(afterDirect.members))
await undo()
await waitFor((current) => current.members === 4, 'Ctrl+Z 恢复 B2')

/* ─────────────── ③ 取消 → 文档逐字节不变 ─────────────── */

note('\n③ 选 B1 → Delete → 取消 → /api/struct/state 的 document 前后逐字节一致')
const beforeCancel = JSON.stringify(await documentOf())
await selectTreeRow('member', 2)
await deleteSelection()
expect(await dialogVisible(), '取消前确认框已出现')
const cancelDialog = await dialogText()
expect(cancelDialog.includes('会一并删除 1 处引用'), '取消用例同样列出引用清单')
await screenshot('p52-03-confirm-before-cancel.png')
await clickDialogButton('取消')
expect(!(await dialogVisible()), '取消后确认框关闭')
const afterCancel = JSON.stringify(await documentOf())
expect(beforeCancel === afterCancel, '取消不做任何写入（document 前后完全一致）')
expect(
  (await toastText()).includes('已取消删除，文档未改动'),
  '取消提示：已取消删除，文档未改动',
  await toastText(),
)
await screenshot('p52-04-cancelled.png')

/* ─────────────── ④ 批量：一个汇总确认框 ─────────────── */

note('\n④ 批量选 C1（#1，支座+风载）与 C2（#4，支座）→ 一个汇总确认框 → 两根都删')
await selectMembers([1, 4], 1)
const viewportText = await page.locator('.bio-viewport').innerText()
expect(viewportText.includes('已选 2 个构件'), '反向选择通道选中 2 根构件', viewportText.slice(0, 120))
await deleteSelection()
expect(await dialogVisible(), '批量删除弹出确认框')
const batchDialog = await dialogText()
note(`  汇总确认框原文：\n${batchDialog.split('\n').map((line) => `    ${line}`).join('\n')}`)
expect(
  batchDialog.includes('删除 2 个构件'),
  '批量确认框标题写明 2 个构件',
  batchDialog.split('\n')[0] ?? '',
)
expect(batchDialog.includes('会一并删除 3 处引用'), '批量确认框写明 3 处引用（C1 两处 + C2 一处）')
expect(batchDialog.includes('逐根一次撤销，未合并'), '批量确认框如实写明逐根一次撤销')
expect(
  batchDialog.includes('#1（C1）：荷载：风载样式 · 结点荷载（j 端）') &&
    batchDialog.includes('#1（C1）：支座：构件 #1 的 i 端') &&
    batchDialog.includes('#4（C2）：支座：构件 #4 的 i 端'),
  '汇总框按构件分组列出每根被一并删除的引用',
)
await screenshot('p52-05-batch-confirm.png')
await clickDialogButton('删除（含引用）')
const afterBatch = await waitFor(
  (current) => !current.memberIds.includes(1) && !current.memberIds.includes(4),
  '批量级联删除 C1/C2',
)
expect(afterBatch.members === 2, '构件数 4 → 2（两根都被删除）', String(afterBatch.members))
expect(
  afterBatch.supports === 0,
  '两根柱端点上的支座被一并删除',
  String(afterBatch.supports),
)
const windPattern = afterBatch.patterns.find((pattern) => pattern.name === '风载样式')
expect(
  windPattern !== undefined && windPattern.loads === 0,
  '风载样式里的结点荷载行被一并删除（空样式保留）',
  JSON.stringify(windPattern),
)
await screenshot('p52-06-batch-deleted.png')
await undo()
const afterOneUndo = await waitFor((current) => current.members === 3, 'Ctrl+Z 恢复 C2')
expect(afterOneUndo.members === 3, '批量删除是一根一个撤销步：第一次撤销恢复 1 根', String(afterOneUndo.members))
await undo()
const afterTwoUndo = await waitFor((current) => current.members === 4, 'Ctrl+Z 恢复 C1')
expect(afterTwoUndo.members === 4, '第二次撤销恢复另一根（撤销未合并）')
const restoredWind = afterTwoUndo.patterns.find((pattern) => pattern.name === '风载样式')
expect(
  restoredWind !== undefined && restoredWind.loads === 1,
  '恢复 C1 时风载样式里被级联删掉的荷载行也回来',
  JSON.stringify(restoredWind),
)

/* ─────────────── ⑤ 板工作区：面荷载引用同样走确认 ─────────────── */

note('\n⑤ 打开板工作区（16 块板，全部被面荷载引用）→ 删一块板 → 确认框列面荷载')
await page.goto(`${BASE}?workspace=plate`, { waitUntil: 'load', timeout: 60000 })
await page.waitForTimeout(4500)
const plate = await waitFor((current) => current.members === 32, '打开板工作区（16 板 + 16 边梁）')
const slabRow = await references(5)
expect(slabRow.body?.total === 1, '板 #5 被 1 处面荷载引用', JSON.stringify(slabRow.body))
expect(
  slabRow.body?.patternLoads?.[0]?.kind === 'surface',
  '引用种类是面荷载（surface）',
  JSON.stringify(slabRow.body?.patternLoads),
)
await expandGroup('slabs')
await selectTreeRow('member', 5)
await deleteSelection()
expect(await dialogVisible(), '删除板同样弹出确认框')
const plateDialog = await dialogText()
note(`  板确认框原文：\n${plateDialog.split('\n').map((line) => `    ${line}`).join('\n')}`)
expect(plateDialog.includes('删除板/墙'), '板/墙用独立量词（删除板/墙）', plateDialog.split('\n')[0] ?? '')
expect(plateDialog.includes('荷载：面荷载样式 · 面荷载'), '明细列出面荷载样式 · 面荷载')
await screenshot('p52-07-plate-confirm.png')
await clickDialogButton('删除（含引用）')
const afterPlate = await waitFor((current) => current.members === 31, '删除板 #5')
expect(afterPlate.members === 31, '构件数 32 → 31', String(afterPlate.members))
const surfacePattern = afterPlate.patterns.find((pattern) => pattern.name === '面荷载样式')
expect(
  surfacePattern !== undefined && surfacePattern.loads === 15,
  '面荷载样式从 16 行减到 15 行（只删这块板那一行）',
  JSON.stringify(surfacePattern?.loads),
)
await undo()
const afterPlateUndo = await waitFor((current) => current.members === 32, 'Ctrl+Z 恢复板 #5')
const restoredSurface = afterPlateUndo.patterns.find((pattern) => pattern.name === '面荷载样式')
expect(
  restoredSurface !== undefined && restoredSurface.loads === 16,
  '一次 Ctrl+Z 恢复板与面荷载行',
  JSON.stringify(restoredSurface?.loads),
)
await screenshot('p52-08-plate-restored.png')

/* ─────────────── ⑥ 控制台 0 错误 + 落盘 ─────────────── */

note('')
const failed = checks.filter((check) => check.pass !== true)
note(`⑥ 断言 ${checks.length} 条，失败 ${failed.length} 条；控制台错误 ${consoleErrors.length} 条`)
writeFileSync(resolve(SHOT, 'p52-console-errors.txt'), `${JSON.stringify(consoleErrors, null, 1)}\n`)
writeFileSync(resolve(SHOT, 'p52-verify-log.txt'), `${log.join('\n')}\n`)
await browser.close()

if (failed.length > 0 || consoleErrors.length > 0) {
  console.error('验收失败', failed, consoleErrors)
  process.exitCode = 1
}
