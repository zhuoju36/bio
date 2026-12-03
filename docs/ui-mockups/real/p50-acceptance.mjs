/**
 * p50 验收：统一删除入口（构件 / 板墙 / 支座 / 连接 / 孤立节点）。
 *
 * 用法：先在 5499 起演示服务（本 worktree 代码），再
 *   node docs/ui-mockups/real/p50-acceptance.mjs
 *
 * ## 为什么要先打开一份**专用文档**
 *
 * 验收要求"板/墙删除成功"，但演示的 `plate` 工作区里 16 块板全部被面荷载
 * 引用，服务端按既有规则拒绝删除并给原文（`removeMember` 的引用守卫）。
 * 为了验证"可删路径 + Ctrl+Z"而不绕过这条守卫，这里打开一份**无荷载**的
 * 自定义文档（`p50-delete-model`）：1 根梁 + 2 根柱 + 1 块板 + 1 面墙 +
 * 2 个支座 + 1 条连接 + 2 个孤立节点。全部删除动作走真实 UI（树点击、
 * 画布右键、Delete 键），断言读 `/api/struct/state` 的实际计数。
 *
 * 打开方式与 p48 相同：`POST /api/struct/document/open`（宿主打开入口），
 * 再刷新页面让视口按 `/api/state` 重新读几何。文档归属沿用刷新前的工作区
 * （`DocumentSession.noteOpened` 的继承规则），因此刷新后画布/树读的是这份文档。
 *
 * 截图与日志落在本目录 `p50-*`。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5499/'
const GUIDE = 'P50DELETEMODEL00000000'

/* ─────────────────────── 验收专用文档（无荷载，全部实体可删） ─────────────────────── */

function acceptanceDocument() {
  return {
    formatVersion: 7,
    guid: GUIDE,
    name: 'p50 删除验收模型',
    units: 'SI',
    conventions: 'bio/v1',
    specializations: [],
    codes: [],
    nextId: 100,
    nextJointId: 10,
    joints: [
      { id: 1, coords: [0, 0, 3] },
      { id: 2, coords: [6, 0, 3] },
      { id: 3, coords: [0, 0, 0] },
      { id: 4, coords: [6, 0, 0] },
      { id: 5, coords: [6, 4, 3] },
      { id: 6, coords: [0, 4, 3] },
      { id: 7, coords: [6, 4, 0] },
      { id: 8, coords: [9, 0, 0] },
      { id: 9, coords: [10, 0, 0] },
    ],
    members: [
      { id: 1, kind: 'frame', name: 'B1', sectionId: 1, materialId: 3, joints: [1, 2] },
      { id: 2, kind: 'frame', name: 'C1', sectionId: 1, materialId: 3, joints: [3, 1] },
      { id: 3, kind: 'frame', name: 'C2', sectionId: 1, materialId: 3, joints: [4, 2] },
      // 板 / 墙：v7 只存 joint id（顺序 = 四角点顺序）。
      {
        id: 4,
        kind: 'surface',
        name: '面 B-1',
        surface: { behavior: 'shell' },
        sectionId: 2,
        materialId: 3,
        joints: [1, 2, 5, 6],
      },
      {
        id: 5,
        kind: 'surface',
        name: '面 W-1',
        surface: { behavior: 'shell' },
        sectionId: 2,
        materialId: 3,
        joints: [3, 4, 2, 1],
      },
      {
        id: 20,
        kind: 'link',
        name: '端部弹簧',
        // 端点 A 落在**只有这块板**引用的角点上（6,4,3）：删除板后服务端派生
        // 会给出 link-dangling-endpoint，验收脚本据此检查连通性告警。
        joints: [5, 7],
        stiffness: [1e6, 1e6, 0, 0, 0, 0],
      },
    ],
    frameSections: [{ id: 1, name: '300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    surfaceSections: [{ id: 2, name: '板厚 150', params: { thickness: 0.15 } }],
    materials: [{ id: 3, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 }],
    groups: [],
    supports: [
      // 支座锚在**柱**上而不是梁上：①要验证"树选中梁 → 右键删除"的 P0，
      // 梁若被支座引用会先被服务端引用守卫拒绝，测的就不是选择同步了。
      { id: 10, joint: 3, preset: 'pinned' },
      { id: 11, joint: 4, preset: 'fixed' },
    ],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
const consoleErrors = []
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text())
})
page.on('pageerror', (e) => consoleErrors.push(String(e)))
page.on('dialog', (dialog) => dialog.accept())

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const assert = (condition, message) => {
  if (!condition) throw new Error(`验收失败：${message}`)
}

const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, name) })
  note(`SHOT ${name}`)
}

const state = () => page.evaluate(async () => (await fetch('/api/struct/state')).json())
const counts = async () => {
  const snapshot = await state()
  const document = snapshot?.document
  const members = document?.members ?? []
  // v7：连接并入 members；孤立结点 = 没有任何引用的 joint。
  const referenced = new Set()
  for (const member of members) {
    for (const jointId of member.joints ?? []) referenced.add(jointId)
  }
  for (const support of document?.supports ?? []) referenced.add(support.joint)
  for (const pattern of document?.patterns ?? []) {
    for (const load of pattern.loads ?? []) {
      if (load?.joint !== undefined) referenced.add(load.joint)
    }
  }
  for (const group of document?.groups ?? []) {
    for (const jointId of group.jointIds ?? []) referenced.add(jointId)
  }
  for (const rigidLink of document?.rigidLinks ?? []) {
    referenced.add(rigidLink.master)
    referenced.add(rigidLink.slave)
  }
  return {
    guid: document?.guid,
    // 断言口径沿用 v6：`members` 是构件（框架 / 面 / 体块），连接单列。
    members: members.filter((member) => member.kind !== 'link').length,
    supports: Array.isArray(document?.supports) ? document.supports.length : 0,
    links: members.filter((member) => member.kind === 'link').length,
    isolated: (document?.joints ?? []).filter((joint) => !referenced.has(joint.id)).length,
    kinds: members.map((member) => `${member.id}:${member.kind}`),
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

/* ─────────────────────── DOM 操作 ─────────────────────── */

const treeRow = (kind, id) =>
  page.locator(`.bio-slot-left .bio-tree-row[data-item-kind="${kind}"][data-item-id="${id}"]`)

/** 展开一个分组（只点一次；已展开时再点会折叠，所以调用方保证只点一次）。 */
const expandGroup = async (key) => {
  const header = page.locator(`.bio-slot-left .bio-tree-row[data-group-header="${key}"]`)
  await header.click()
  await page.waitForTimeout(200)
}

const openMenu = async () => {
  const box = await page.locator('.bio-viewport canvas').boundingBox()
  assert(box !== null, '画布应可见')
  // 在画布右上空白处右键：菜单按**当前选择**生成，与鼠标下有没有对象无关。
  await page.mouse.click(box.x + box.width * 0.78, box.y + box.height * 0.28, { button: 'right' })
  await page.waitForTimeout(250)
}
const menuItems = () =>
  page.evaluate(() => {
    const menu = document.querySelector('.bio-vcontext-menu')
    if (menu === null || getComputedStyle(menu).display === 'none') return null
    return [...menu.children].map((child) => ({
      action: child.dataset.action,
      text: child.textContent,
    }))
  })
const menuActions = async () => {
  const items = await menuItems()
  return items === null ? null : items.map((item) => item.action)
}
const clickMenuItem = async (action) => {
  await page.locator(`.bio-vcontext-menu [data-action="${action}"]`).click()
  await page.waitForTimeout(300)
}
const undo = async () => {
  await page.keyboard.press('Control+z')
  await page.waitForTimeout(900)
}

const selectTreeRow = async (kind, id) => {
  await treeRow(kind, id).click()
  await page.waitForTimeout(250)
}

/* ─────────────────────── ⓪ 打开专用文档 ─────────────────────── */

note('⓪ 打开 p50 验收文档（无荷载；走 /api/struct/document/open）')
await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForTimeout(3000)
const seed = await page.evaluate(async (document) => {
  const response = await fetch('/api/struct/document/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ document }),
  })
  return { status: response.status, body: await response.text() }
}, acceptanceDocument())
note(`  HTTP ${seed.status} ${seed.body.slice(0, 200)}`)
assert(seed.status === 200, `打开验收文档失败：${seed.body}`)
// 刷新：视口按 /api/state 重新读几何，工作台重新打开同一份文档。
await page.reload({ waitUntil: 'load', timeout: 60000 })
await page.waitForTimeout(4000)
const initial = await waitFor((current) => current.guid === GUIDE, '打开验收文档')
assert(initial.members === 5, `初始构件数应为 5，实际 ${initial.members}`)
assert(initial.supports === 2, `初始支座数应为 2，实际 ${initial.supports}`)
assert(initial.links === 1, `初始连接数应为 1，实际 ${initial.links}`)
assert(initial.isolated === 2, `初始孤立节点数应为 2，实际 ${initial.isolated}`)
note(
  `  ✓ 文档 ${GUIDE}：构件 ${initial.members} / 支座 ${initial.supports} / 连接 ${initial.links} / 孤立节点 ${initial.isolated}`,
)

/* ─────────────────────── ① P0：树里选中 → 画布右键删除构件 ─────────────────────── */

note('\n① 树里点「梁 B1」→ 画布右键「删除构件」→ 真的删掉；Ctrl+Z 恢复')
await selectTreeRow('member', 1)
const viewportText = await page.locator('.bio-viewport').innerText()
if (!viewportText.includes('已选 1 个构件')) {
  note(`  调试：视口文本 ${viewportText.slice(0, 400)}`)
  note(`  调试：树选中文本 ${(await page.locator('.bio-slot-left').innerText()).slice(0, 200)}`)
}
assert(
  viewportText.includes('已选 1 个构件'),
  '树里选中构件后，视口状态栏应显示「已选 1 个构件」',
)
await openMenu()
const memberMenu = await menuItems()
assert(memberMenu !== null, '右键应弹出菜单')
assert(
  memberMenu.some((item) => item.action === 'delete-members'),
  '选中构件时菜单应有「删除构件」',
)
await screenshot('p50-01-tree-select-member.png')
await clickMenuItem('delete-members')
const afterBeamDelete = await waitFor((current) => current.members === 4, '删除梁 B1')
note(`  ✓ 构件 ${initial.members} → ${afterBeamDelete.members}（B1 已删除）`)
await screenshot('p50-02-member-deleted.png')
await undo()
const afterBeamUndo = await waitFor((current) => current.members === 5, 'Ctrl+Z 恢复梁 B1')
note(`  ✓ Ctrl+Z 后构件恢复到 ${afterBeamUndo.members}`)

/* ─────────────────────── ② 板删除 + 菜单动态 ─────────────────────── */

note('\n② 选中板 → 右键菜单只给「删除板/墙」→ 删除成功；Ctrl+Z 恢复')
await expandGroup('slabs')
await selectTreeRow('member', 4)
await openMenu()
const slabMenu = await menuItems()
assert(slabMenu !== null, '选中板后右键应弹出菜单')
assert(
  slabMenu.some((item) => item.action === 'delete-shells'),
  '选中板时菜单应有「删除板/墙」',
)
assert(
  !slabMenu.some((item) => item.action === 'delete-members'),
  '选中板时菜单**不应**出现「删除构件」',
)
note(`  ✓ 选中板菜单：${slabMenu.map((item) => item.text).join(' / ')}`)
await screenshot('p50-03-slab-menu.png')
await clickMenuItem('delete-shells')
const afterSlabDelete = await waitFor((current) => current.members === 4, '删除板 B-1')
note(`  ✓ 构件 ${initial.members} → ${afterSlabDelete.members}（板 B-1 已删除）`)
// 连通性告警：这块板是连接端点 (6,4,3) 的唯一宿主，删除后服务端派生会报
// link-dangling-endpoint；界面把新出现的告警显示出来，但不阻止删除。
const danglingNote = await page.evaluate(() => {
  const nodes = [...document.querySelectorAll('.bio-viewport > div')]
  const hit = nodes.find((node) => node.textContent.includes('不再被任何构件/板墙引用'))
  return hit === null ? '' : hit.textContent
})
assert(
  danglingNote.includes('不再被任何构件/板墙引用'),
  `删除板后应提示连接端点悬空（连通性告警），实际「${danglingNote}」`,
)
note('  ✓ 删除板后提示连接端点悬空（不阻止删除）')
await screenshot('p50-03b-slab-dangling-warning.png')
await undo()
await waitFor((current) => current.members === 5, 'Ctrl+Z 恢复板 B-1')

note('\n②c 墙删除走同一条「删除板/墙」动作；Ctrl+Z 恢复')
await selectTreeRow('member', 5)
await openMenu()
const wallMenu = await menuItems()
assert(
  wallMenu.some((item) => item.action === 'delete-shells'),
  '选中墙时菜单应有「删除板/墙」',
)
await clickMenuItem('delete-shells')
await waitFor((current) => current.members === 4, '删除墙 W-1')
note(`  ✓ 构件 5 → 4（墙 W-1 已删除）`)
await undo()
await waitFor((current) => current.members === 5, 'Ctrl+Z 恢复墙 W-1')

note('\n②b 选中构件时菜单**不应**出现「删除板/墙」')
await selectTreeRow('member', 1)
await openMenu()
const beamMenu = await menuItems()
assert(
  !beamMenu.some((item) => item.action === 'delete-shells'),
  '选中构件时菜单**不应**出现「删除板/墙」',
)
assert(
  beamMenu.some((item) => item.action === 'delete-members'),
  '选中构件时菜单应有「删除构件」',
)
note(`  ✓ 选中构件菜单：${beamMenu.map((item) => item.text).join(' / ')}`)

/* ─────────────────────── ③ 支座删除（树行 + 释放约束） ─────────────────────── */

note('\n③a 模型树支座行「删除」→ 支座数 −1；Ctrl+Z 恢复')
await expandGroup('supports')
// 选中支座后右键菜单只应有「释放约束…」（不再出现「删除构件」这类错项）。
await selectTreeRow('support', 10)
await openMenu()
const supportMenu = await menuItems()
assert(
  supportMenu !== null &&
    supportMenu.length === 1 &&
    supportMenu[0].action === 'release-supports',
  `选中支座时菜单应只有「释放约束…」，实际 ${JSON.stringify(supportMenu)}`,
)
note(`  ✓ 选中支座菜单：${supportMenu.map((item) => item.text).join(' / ')}`)
await page.keyboard.press('Escape')
await page.waitForTimeout(200)
await page.locator('.bio-slot-left .bio-tree-row[data-item-kind="support"][data-item-id="10"] [data-action="delete-support"]').click()
const afterSupportDelete = await waitFor((current) => current.supports === 1, '删除支座 #10')
note(`  ✓ 支座 ${initial.supports} → ${afterSupportDelete.supports}`)
await screenshot('p50-04-support-row-delete.png')
await undo()
await waitFor((current) => current.supports === 2, 'Ctrl+Z 恢复支座 #10')

note('\n③b 选中柱 → 右键「释放约束…」→ 删除该构件端点上的支座')
await selectTreeRow('member', 2)
await openMenu()
const releaseMenu = await menuItems()
assert(
  releaseMenu.some((item) => item.action === 'release-supports'),
  '选中构件时菜单应有「释放约束…」',
)
await clickMenuItem('release-supports')
const afterRelease = await waitFor((current) => current.supports === 1, '释放柱端点支座')
note(`  ✓ 支座 ${initial.supports} → ${afterRelease.supports}（柱端点支座已释放）`)

note('\n③c 没有支座可释放时给明确提示')
await selectTreeRow('member', 2)
await openMenu()
await clickMenuItem('release-supports')
await page.waitForTimeout(400)
const toastText = await page.evaluate(() => {
  const nodes = [...document.querySelectorAll('.bio-viewport > div')]
  const toast = nodes.find((node) => node.textContent.includes('没有支座可释放'))
  return toast === null ? '' : toast.textContent
})
assert(toastText.includes('没有支座可释放'), `应提示“该端点没有支座可释放”，实际「${toastText}」`)
note('  ✓ 无支座时提示「该端点没有支座可释放」')
await undo()
await waitFor((current) => current.supports === 2, 'Ctrl+Z 恢复支座')

/* ─────────────────────── ④ 孤立节点删除 ─────────────────────── */

note('\n④ 模型树节点组里孤立节点行「删除」→ 节点数 −1；Ctrl+Z 恢复')
await expandGroup('nodes')
await page
  .locator('.bio-slot-left .bio-tree-row[data-item-kind="isolated"][data-item-id="0"] [data-action="delete-isolated"]')
  .click()
const afterIsolatedDelete = await waitFor((current) => current.isolated === 1, '删除孤立节点')
note(`  ✓ 孤立节点 ${initial.isolated} → ${afterIsolatedDelete.isolated}`)
await screenshot('p50-05-isolated-node-delete.png')
await undo()
await waitFor((current) => current.isolated === 2, 'Ctrl+Z 恢复孤立节点')

/* ─────────────────────── ⑤ Delete 快捷键 ─────────────────────── */

note('\n⑤ 树里选中梁 → 按 Delete → 删除')
await selectTreeRow('member', 1)
await page.keyboard.press('Delete')
const afterDeleteKey = await waitFor((current) => current.members === 4, 'Delete 键删除梁')
note(`  ✓ 构件 ${initial.members} → ${afterDeleteKey.members}（Delete 键）`)
await undo()
await waitFor((current) => current.members === 5, 'Ctrl+Z 恢复梁')

note('\n⑤a2 Backspace 与 Delete 同义')
await selectTreeRow('member', 1)
await page.keyboard.press('Backspace')
await waitFor((current) => current.members === 4, 'Backspace 删除梁')
note(`  ✓ 构件 5 → 4（Backspace）`)
await undo()
await waitFor((current) => current.members === 5, 'Ctrl+Z 恢复梁')

note('\n⑤b 无选中时按 Delete 只提示、不改文档')
await page.keyboard.press('Escape')
await page.waitForTimeout(300)
await page.keyboard.press('Delete')
await page.waitForTimeout(500)
const noSelection = await counts()
assert(noSelection.members === 5, '无选中按 Delete 不应删除任何对象')
note('  ✓ 无选中时 Delete 不改文档')

/* ─────────────────────── ⑥ 连接删除 ─────────────────────── */

note('\n⑥ 模型树约束组里连接行「删除」→ 连接数 −1；Ctrl+Z 恢复')
await expandGroup('constraints')
await page.locator('.bio-slot-left .bio-tree-row[data-item-kind="link"][data-item-id="20"] [data-action="delete-link"]').click()
const afterLinkDelete = await waitFor((current) => current.links === 0, '删除连接 #20')
note(`  ✓ 连接 ${initial.links} → ${afterLinkDelete.links}`)
await undo()
await waitFor((current) => current.links === 1, 'Ctrl+Z 恢复连接 #20')

/* ─────────────────────── ⑦ 收尾 ─────────────────────── */

await page.keyboard.press('Escape')
await page.waitForTimeout(400)
await screenshot('p50-06-final.png')
assert(consoleErrors.length === 0, `控制台应有 0 错误，实际 ${consoleErrors.join(' | ')}`)
note('\n⑦ 控制台 0 错误')

writeFileSync(resolve(SHOT, 'p50-console-errors.txt'), consoleErrors.join('\n'))
writeFileSync(resolve(SHOT, 'p50-verify-log.txt'), log.join('\n') + '\n')
note('\n全部验收通过。')
await browser.close()
