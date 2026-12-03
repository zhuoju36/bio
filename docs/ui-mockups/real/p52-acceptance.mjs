/**
 * p52 验收：删除构件的「引用清单 + 级联删除 + 一步撤销」。
 *
 * 用法：先在 5511 起演示服务（本 worktree 代码），再
 *   node docs/ui-mockups/real/p52-acceptance.mjs
 *
 * ## v7 语义（ADR-0056）
 *
 *  - 支座锚 `support.joint`、结点荷载锚 `nodal.joint`：删构件**不会**让它们
 *    悬空，因此它们不再计入「构件引用」；
 *  - 会被级联删除的只有**构件级荷载行**（line / surface / temperature /
 *    strain）与时程荷载；本脚本用线荷载构造该场景；
 *  - 界面上 Delete / 右键删除已改为**静默级联**（P358：先批量查引用、
 *    一次批量删除，不再弹确认框）；确认分支的文案与取消语义由
 *    `packages/bio-plugin-struct/client/delete-flow.test.js` 单测覆盖。
 *
 * ## 走的是真实 UI
 *
 * 画布/模型树的选中、`Delete` 键、`Ctrl+Z` 全部由浏览器事件触发；
 * 断言读 `/api/struct/state` 与 `GET /api/struct/member-references` 的实际数据。
 * 批量删除用工作台本来就有的反向选择通道（`bio:struct-select-request`，
 * detail 带 `members`）——树只能单选，画布框选依赖相机位置。
 *
 * ## 覆盖
 *
 *  ① 门式刚架：给梁 B1（#2）补一条线荷载 → Delete 直接级联删除 →
 *     构件 4→3、线荷载行消失、结点荷载与支座保留 → 一次 Ctrl+Z 全部恢复；
 *  ② 无引用构件（B2 #3）→ 直接删除，无确认框；
 *  ③ 批量选 C1/C2（各补一条线荷载）→ 一次批量删除 = 一步撤销；
 *  ④ 板工作区：板被面荷载引用 → 删除 → 面荷载行同步减少 → 撤销恢复；
 *  ⑤ 控制台 0 错误 + 截图落盘。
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
// `/api/struct/state.document` 是完整 v7 文档（与 `/api/state` 的显示摘要不同）。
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

const postJson = (path, body) =>
  page.evaluate(
    async ({ path, body }) => {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      return { status: response.status, body: await response.json().catch(() => null) }
    },
    { path, body },
  )

const references = (id) =>
  page.evaluate(async (memberId) => {
    const response = await fetch(`/api/struct/member-references?id=${memberId}`)
    return { status: response.status, body: await response.json() }
  }, id)

/* ─────────────────────── DOM 操作 ─────────────────────── */

const treeRow = (kind, id) =>
  page.locator(`.bio-slot-left .bio-tree-row[data-item-kind="${kind}"][data-item-id="${id}"]`)

/** P7.7 起模型树分组默认折叠：先展开（已展开时不要再点，否则会折叠）。 */
const expandGroup = async (key) => {
  const header = page.locator(`.bio-slot-left [data-group-header="${key}"]`).first()
  if ((await header.count()) === 0) return
  if ((await header.getAttribute('aria-expanded')) !== 'true') {
    await header.click()
    await page.waitForTimeout(250)
  }
}

const selectTreeRow = async (kind, id) => {
  await expandGroup(kind === 'member' ? 'members' : 'supports')
  await treeRow(kind, id).first().click()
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

const deleteSelection = async () => {
  await page.keyboard.press('Delete')
  await page.waitForTimeout(900)
}
const undo = async () => {
  await page.keyboard.press('Control+z')
  await page.waitForTimeout(900)
}
const toastText = () =>
  page.evaluate(() => document.querySelector('.bio-vtoast')?.textContent ?? '')

/** 当前 UI 的 Delete 是静默级联：不应出现任何确认框。 */
const confirmDialogCount = () => page.locator('.bio-vdelete-confirm').count()

/* ─────────────────────── ⓪ 门式刚架 ─────────────────────── */

note('⓪ 打开门式刚架（页面默认工作区）')
await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForTimeout(4000)
const portal = await waitFor((current) => current.members === 4, '门式刚架打开')
expect(portal.members === 4, '门式刚架 4 根构件', String(portal.members))
expect((await confirmDialogCount()) === 0, '首屏没有删除确认框（当前 UI 静默级联）')

// v7：支座锚 joint、结点荷载锚 joint——删构件不会让它们悬空，因此都不再算
// 「构件引用」。B1 本身的引用应为 0；下面补一条线荷载，构成级联删除场景。
const b1 = await references(2)
expect(
  b1.status === 200 && b1.body?.total === 0 && b1.body.supports.length === 0,
  'v7：B1 没有构件级引用（结点荷载 / 支座锚 joint，不再计入构件引用）',
  JSON.stringify(b1.body),
)
const lineAdded = await postJson('/api/struct/loads', {
  action: 'add',
  patternId: 10,
  load: { kind: 'line', member: 2, direction: 'gravity', q: 5000 },
})
expect(lineAdded.status === 200 && lineAdded.body?.ok === true, '构造：给 B1 补一条线荷载', JSON.stringify(lineAdded.body))
const b1Referenced = await references(2)
expect(
  b1Referenced.body?.total === 1 &&
    b1Referenced.body.patternLoads.length === 1 &&
    b1Referenced.body.patternLoads[0].patternName === '恒载样式' &&
    b1Referenced.body.patternLoads[0].kind === 'line' &&
    b1Referenced.body.supports.length === 0,
  'GET member-references：B1 被恒载样式的线荷载引用',
  JSON.stringify(b1Referenced.body),
)
note(`  ✓ B1 引用：${JSON.stringify(b1Referenced.body)}`)

/* ─────────────── ① 有引用 → Delete 静默级联 → 一次撤销全恢复 ─────────────── */

note('\n① 树里选梁 B1（#2）→ Delete → 构件 4→3、线荷载行消失、结点荷载/支座保留')
await selectTreeRow('member', 2)
await deleteSelection()
expect((await confirmDialogCount()) === 0, 'Delete 有引用时也不弹确认框（静默级联）')
const afterCascade = await waitFor((current) => current.members === 3, '级联删除 B1')
expect(afterCascade.members === 3, '构件数 4 → 3', String(afterCascade.members))
expect(
  afterCascade.supports === portal.supports,
  'v7：支座锚 joint，删梁不删支座',
  `${portal.supports} → ${afterCascade.supports}`,
)
const loadPattern = afterCascade.patterns.find((pattern) => pattern.name === '恒载样式')
expect(
  loadPattern !== undefined && loadPattern.loads === 1,
  '线荷载行被级联删除；结点荷载行保留（锚 joint，不随构件消失）',
  JSON.stringify(loadPattern),
)
const doneToast = await toastText()
expect(
  doneToast.includes('已删除 1 个构件') && doneToast.includes('含 1 处引用'),
  '完成提示：已删除 1 个构件（含 1 处引用）',
  doneToast,
)
await screenshot('p52-01-cascade-deleted.png')

await undo()
const afterUndo = await waitFor((current) => current.members === 4, 'Ctrl+Z 恢复 B1')
const restoredPattern = afterUndo.patterns.find((pattern) => pattern.name === '恒载样式')
expect(afterUndo.members === 4, '一次 Ctrl+Z 恢复构件')
expect(
  restoredPattern !== undefined && restoredPattern.loads === 2,
  '同一次 Ctrl+Z 也恢复被级联删除的线荷载行（单步撤销边界）',
  JSON.stringify(restoredPattern),
)
note('  ✓ 一次 Ctrl+Z：构件与线荷载行一起回来')

/* ─────────────── ② 无引用 → 直接删除 ─────────────── */

note('\n② 选无引用的梁 B2（#3）→ Delete → 直接删（无确认框）')
const b2 = await references(3)
expect(b2.body?.total === 0, 'B2 没有任何引用', JSON.stringify(b2.body))
await selectTreeRow('member', 3)
await deleteSelection()
expect((await confirmDialogCount()) === 0, '无引用时同样不弹确认框')
const afterDirect = await waitFor((current) => current.members === 3, '直接删除 B2')
expect(afterDirect.members === 3, '构件数 4 → 3（无确认）', String(afterDirect.members))
const directToast = await toastText()
expect(
  directToast.includes('已删除 1 个构件') && !directToast.includes('引用'),
  '无引用时完成提示不带「含 N 处引用」',
  directToast,
)
await undo()
await waitFor((current) => current.members === 4, 'Ctrl+Z 恢复 B2')

/* ─────────────── ③ 批量：一次删除 = 一步撤销 ─────────────── */

note('\n③ 批量选 C1（#1）与 C2（#4）→ Delete → 两根都删（一次撤销）')
// v7：柱脚支座锚 joint、风载结点荷载锚 joint，都不再是「构件引用」；
// 各补一条线荷载，让批量删除真的带上级联清单。
for (const memberId of [1, 4]) {
  const added = await postJson('/api/struct/loads', {
    action: 'add',
    patternId: 10,
    load: { kind: 'line', member: memberId, direction: 'gravity', q: 5000 },
  })
  expect(added.status === 200 && added.body?.ok === true, `构造：给构件 #${memberId} 补一条线荷载`)
}
await selectMembers([1, 4], 1)
await deleteSelection()
expect((await confirmDialogCount()) === 0, '批量删除同样不弹确认框')
const afterBatch = await waitFor(
  (current) => !current.memberIds.includes(1) && !current.memberIds.includes(4),
  '批量级联删除 C1/C2',
)
expect(afterBatch.members === 2, '构件数 4 → 2（两根都被删除）', String(afterBatch.members))
expect(
  afterBatch.supports === 2,
  'v7：支座锚 joint，删构件不会删除支座',
  String(afterBatch.supports),
)
const windPattern = afterBatch.patterns.find((pattern) => pattern.name === '风载样式')
expect(
  windPattern !== undefined && windPattern.loads === 1,
  'v7：风载结点荷载锚 joint，删构件不会删除它',
  JSON.stringify(windPattern),
)
const batchToast = await toastText()
expect(
  batchToast.includes('已删除 2 个构件') && batchToast.includes('含 2 处引用'),
  '批量完成提示：已删除 2 个构件（含 2 处引用）',
  batchToast,
)
await screenshot('p52-02-batch-deleted.png')

// 批量删除是一条 store 命令 = 一步撤销（P51 起不再逐根记历史）。
await undo()
const afterOneUndo = await waitFor((current) => current.members === 4, 'Ctrl+Z 恢复整批')
expect(afterOneUndo.members === 4, '一次 Ctrl+Z 恢复整批两根构件', String(afterOneUndo.members))
const restoredLines = afterOneUndo.patterns.find((pattern) => pattern.name === '恒载样式')
expect(
  restoredLines !== undefined && restoredLines.loads === 4,
  '同一次撤销也恢复两条被级联删除的线荷载（B1 线荷载 + 2 条结点荷载一直在）',
  JSON.stringify(restoredLines),
)

/* ─────────────── ④ 板工作区：面荷载引用同样级联 ─────────────── */

note('\n④ 打开板工作区（16 块板，全部被面荷载引用）→ 删一块板 → 面荷载行 -1')
await page.goto(`${BASE}?workspace=plate`, { waitUntil: 'load', timeout: 60000 })
await page.waitForTimeout(4500)
const plate = await waitFor((current) => current.members === 32, '打开板工作区（16 板 + 16 边梁）')
expect(plate.members === 32, '板工作区 32 根构件', String(plate.members))
const slabRow = await references(5)
expect(slabRow.body?.total === 1, '板 #5 被 1 处面荷载引用', JSON.stringify(slabRow.body))
expect(
  slabRow.body?.patternLoads?.[0]?.kind === 'surface',
  '引用种类是面荷载（surface）',
  JSON.stringify(slabRow.body?.patternLoads),
)
// 面构件行在虚拟树里要滚动才进 DOM；反向选择通道是同一份选择状态的生产路径。
await selectMembers([5], 5)
await deleteSelection()
expect((await confirmDialogCount()) === 0, '删板同样不弹确认框（静默级联）')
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
await screenshot('p52-03-plate-restored.png')

/* ─────────────── ⑤ 控制台 0 错误 + 落盘 ─────────────── */

const failed = checks.filter((check) => check.pass !== true)
note(`\n⑤ 断言 ${checks.length} 条，失败 ${failed.length} 条；控制台错误 ${consoleErrors.length} 条`)
writeFileSync(resolve(SHOT, 'p52-console-errors.txt'), `${JSON.stringify(consoleErrors, null, 1)}\n`)
writeFileSync(resolve(SHOT, 'p52-verify-log.txt'), `${log.join('\n')}\n`)
await browser.close()

if (failed.length > 0 || consoleErrors.length > 0) {
  console.error('验收失败', failed, consoleErrors)
  process.exitCode = 1
}
