/**
 * P339 真机验收（草稿）：9 项功能在真实 Web 宿主 + 浏览器里逐条检查。
 * 端口 5239；数据在 /tmp/p339-data。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const PORT = Number(process.env.BIO_P339_PORT ?? 5239)
const BASE = `http://127.0.0.1:${PORT}/`
const DATA_DIR = '/tmp/p339-data'
const WORKSPACE_DIR = '/tmp/p339-workspace'
const LOG_PATH = resolve(HERE, 'p339-verify-log.txt')

const log = []
const checks = []
const note = (line) => { log.push(line); console.log(line) }
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

let child = null
let browser = null
let exitCode = 0
const serverLines = []
let buffer = ''
function wire(proc) {
  proc.stdout.setEncoding('utf8'); proc.stderr.setEncoding('utf8')
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.on('data', (chunk) => {
      buffer += chunk
      const lines = buffer.split('\n'); buffer = lines.pop() ?? ''
      for (const line of lines) serverLines.push(line)
    })
  }
}
async function waitServer() {
  const started = Date.now()
  while (Date.now() - started < 180_000) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (serverLines.some((line) => line.includes('装配失败'))) throw new Error('服务装配失败')
    await wait(200)
  }
  throw new Error('服务 180s 内未启动')
}
async function waitUntil(predicate, label, timeout = 30_000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await predicate()) return
    await wait(150)
  }
  throw new Error(`等待超时：${label}`)
}
async function stopServer() {
  const proc = child; child = null
  if (proc === null) return
  await new Promise((done) => {
    let settled = false
    const finish = () => { if (!settled) { settled = true; done() } }
    proc.once('exit', finish)
    try { proc.kill('SIGTERM') } catch { finish(); return }
    setTimeout(() => { try { proc.kill('SIGKILL') } catch {} ; finish() }, 5000)
  })
}

try {
  try {
    const probe = await fetch(`${BASE}api/profile`, { signal: AbortSignal.timeout(800) })
    if (probe.ok) throw new Error(`端口 ${PORT} 已被占用`)
  } catch (error) {
    if (error instanceof Error && error.message.includes('已被占用')) throw error
  }
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  wire(child)
  await waitServer()
  note(`服务 PID=${child.pid} 端口 ${PORT}`)

  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const errors = []
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  page.on('dialog', (dialog) => { void dialog.accept() })

  const tab = async (name) => {
    await page.locator('[role="tab"]', { hasText: name }).first().click()
    await page.waitForTimeout(250)
  }
  const command = (id) => page.locator(`[data-command="${id}"]`).first()
  const clickCommand = async (id) => { await command(id).click(); await page.waitForTimeout(450) }
  const statusCounts = async () =>
    ((await page.locator('[data-command="struct-workbench.selection"]').first().innerText()) ?? '').trim()
  const selectMembers = async (members, nodes = []) => {
    // 用产品自己的跨包选择通道（与工作台"选中使用该截面的全部构件"同一条），
    // 让视口 store 真正写入选择并回播 —— 只发 selection-changed 只改工作台镜像。
    await page.evaluate((detail) => {
      window.dispatchEvent(new CustomEvent('bio:struct-select-request', { detail }))
    }, { members, nodes, id: members.at(-1) })
    await page.waitForTimeout(400)
  }
  const structStore = () => page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return {
      workspaceId: store.workspaceId,
      document: store.document,
      selectedMembers: store.selectedMembers,
      selectedNodes: store.selectedNodes,
      hidden: [...store.hiddenMemberIds],
      displayMode: store.displayMode,
      surfaceDisplayMode: store.surfaceDisplayMode,
      solidDisplayMode: store.solidDisplayMode,
      showNodes: store.showNodes,
    }
  })
  const docState = async () => {
    const response = await fetch(`${BASE}api/struct/state`)
    return response.json()
  }

  await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'domcontentloaded', timeout: 90_000 })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 90_000 })
  await page.waitForFunction(
    () =>
      document.querySelector('.bio-viewport canvas') !== null &&
      document.querySelectorAll('[data-group-header]').length > 0,
    null,
    { timeout: 120_000, polling: 200 },
  )
  await page.waitForTimeout(2000)
  expect(true, '页面加载：门式刚架进入工作台（画布/树就绪）')

  /* ── 9：项目选择在右栏「工作区」面板 ── */
  // 右栏是标签页布局：项目选择在「工作区」标签里，先切到该面板。
  await page.locator('[data-panel="bio-plugin-files.workspace"]').first().click()
  await page.waitForSelector('.bio-files-project-row .bio-workspace-select', { timeout: 30_000 })
  const leftSelect = await page.locator('.bio-slot-left .bio-workspace-select').count()
  const rightSelect = await page.locator('.bio-files-project-row .bio-workspace-select').count()
  expect(leftSelect === 0, '左栏不再显示项目选择', String(leftSelect))
  expect(rightSelect === 1, '右栏「工作区」面板顶部有项目选择', String(rightSelect))
  const rightTitle = await page.locator('.bio-files-title').first().textContent()
  expect((rightTitle ?? '').includes('工作区'), '右栏面板标题是「工作区」', rightTitle ?? '')
  const optionValues = await page.locator('.bio-files-project-row .bio-workspace-select option').evaluateAll(
    (nodes) => nodes.map((node) => node.value),
  )
  expect(optionValues.includes('portal-frame') && optionValues.includes('plate'), '项目下拉包含夹具工作区', JSON.stringify(optionValues))
  await page.selectOption('.bio-files-project-row .bio-workspace-select', 'plate')
  await waitUntil(async () => (await structStore()).workspaceId === 'plate', '切换到 plate')
  expect(true, '切换项目行为不变（视口打开 plate）')
  await page.selectOption('.bio-files-project-row .bio-workspace-select', 'portal-frame')
  await waitUntil(async () => (await structStore()).workspaceId === 'portal-frame', '切回 portal-frame')
  expect(true, '切回项目行为不变（视口打开 portal-frame）')
  await page.waitForTimeout(1200)

  /* ── 8：+/− 按钮 ── */
  const expand = page.locator('.bio-model-tree-heading [data-action="expand-all"]').first()
  const collapse = page.locator('.bio-model-tree-heading [data-action="collapse-all"]').first()
  const expandMeta = await expand.evaluate((el) => ({ aria: el.getAttribute('aria-label'), title: el.title }))
  const collapseMeta = await collapse.evaluate((el) => ({ aria: el.getAttribute('aria-label'), title: el.title }))
  expect(((await expand.textContent()) ?? '').trim() === '+', '全部展开按钮只显示 +')
  expect(((await collapse.textContent()) ?? '').trim() === '−', '全部折叠按钮只显示 −')
  expect((expandMeta.aria ?? '').includes('展开') && (expandMeta.aria ?? '').includes('分组'), 'aria-label 保留展开说明', JSON.stringify(expandMeta))
  expect((collapseMeta.title ?? '').includes('折叠') && (collapseMeta.title ?? '').includes('分组'), 'title 保留折叠说明', JSON.stringify(collapseMeta))
  await expand.click(); await page.waitForTimeout(350)
  const rowsAfterExpand = await page.locator('.bio-slot-left .bio-tree-row[data-item-kind="member"]').count()
  expect(rowsAfterExpand === 4, '点 + 后展开 4 根构件', String(rowsAfterExpand))
  await collapse.click(); await page.waitForTimeout(350)
  const rowsAfterCollapse = await page.locator('.bio-slot-left .bio-tree-row[data-item-kind="member"]').count()
  expect(rowsAfterCollapse === 0, '点 − 后回到组头', String(rowsAfterCollapse))
  await expand.click(); await page.waitForTimeout(350)

  /* ── 4：状态栏分类计数 ── */
  const statusItem = page.locator('[data-command="struct-workbench.selection"]').first()
  expect((await statusItem.count()) === 1, '状态栏有选中计数项')
  expect((await page.locator('.bio-status-leading [data-command="struct.model.toggle-lock"]').count()) === 1, '计数项与锁定按钮同处 leading 区')
  const initialCounts = await statusCounts()
  expect(/节点\s*0/.test(initialCounts), '初始节点 0', initialCounts)
  expect(/框架\s*0/.test(initialCounts), '初始框架 0', initialCounts)
  expect(/面\s*0/.test(initialCounts), '初始面 0', initialCounts)
  expect(/体块\s*0/.test(initialCounts), '初始体块 0', initialCounts)
  await selectMembers([1, 2, 3])
  const threeCounts = await statusCounts()
  expect(/框架\s*3/.test(threeCounts), '选中 3 根框架 → 框架 3', threeCounts)
  await selectMembers([], [2])
  const nodeCounts = await statusCounts()
  expect(/节点\s*1/.test(nodeCounts), '选中 1 个节点 → 节点 1', nodeCounts)
  await selectMembers([], [])
  expect(/框架\s*0/.test(await statusCounts()), '清空选择 → 计数归零')

  /* ── 3：隐藏后不可选中 ── */
  await tab('视图')
  await selectMembers([1])
  expect((await command('struct.view.hide-selected').getAttribute('aria-disabled')) === 'false', '选中后「隐藏选中」可用')
  await clickCommand('struct.view.hide-selected')
  const afterHide = await structStore()
  expect(afterHide.hidden.includes(1), '隐藏集合写入构件 #1', JSON.stringify(afterHide.hidden))
  expect(afterHide.selectedMembers.length === 0, '隐藏后取消已选', JSON.stringify(afterHide.selectedMembers))
  expect(/框架\s*0/.test(await statusCounts()), '隐藏后状态栏计数为 0')
  const hiddenRow = page.locator('.bio-slot-left .bio-tree-row[data-item-kind="member"]').first()
  await hiddenRow.click({ force: true }).catch(() => {})
  await page.waitForTimeout(350)
  expect((await structStore()).selectedMembers.length === 0, '模型树点隐藏构件不再选中')
  expect((await command('struct.view.show-all').getAttribute('aria-disabled')) === 'false', '「显示全部」可用')
  await clickCommand('struct.view.show-all')
  expect((await structStore()).hidden.length === 0, '显示全部清空隐藏集合')
  await page.locator('.bio-slot-left .bio-tree-row[data-item-kind="member"]').first().click({ force: true })
  await page.waitForTimeout(350)
  expect((await structStore()).selectedMembers.includes(1), '显示全后模型树可重新选中')

  // 结点隐藏（点显示=隐藏）：模型树点结点也不选中。
  await tab('视图')
  await clickCommand('struct.view.points.hide')
  const nodesHeader = page.locator('[data-group-header="nodes"]').first()
  if ((await nodesHeader.count()) > 0) await nodesHeader.click().catch(() => {})
  await page.waitForTimeout(400)
  const nodeRow = page.locator('.bio-slot-left .bio-tree-row[data-item-kind="node"]').first()
  await nodeRow.click({ force: true }).catch(() => {})
  await page.waitForTimeout(400)
  expect((await structStore()).selectedNodes.length === 0, '结点隐藏后模型树点结点不选中')
  expect(/节点\s*0/.test(await statusCounts()), '结点隐藏后计数仍为 0')
  await clickCommand('struct.view.points.show')
  const nodesHeaderAfter = page.locator('[data-group-header="nodes"]').first()
  if ((await nodesHeaderAfter.count()) > 0) await nodesHeaderAfter.click().catch(() => {})
  await page.waitForTimeout(400)
  await page.locator('.bio-slot-left .bio-tree-row[data-item-kind="node"]').first().click({ force: true }).catch(() => {})
  await page.waitForTimeout(400)
  expect((await structStore()).selectedNodes.length === 1, '显示点后模型树可重新选中结点')

  /* ── 1/5：荷载工况下拉只列工况并即时刷新 ── */
  await tab('荷载')
  const caseButton = page.locator('[data-command="struct.load.display.case"]').first()
  await caseButton.click(); await page.waitForTimeout(300)
  const menuTexts = async () =>
    page.locator('.bio-shell-ribbon-menu-item').evaluateAll((nodes) => nodes.map((node) => (node.textContent ?? '').trim()))
  const initialMenu = await menuTexts()
  expect(initialMenu.some((text) => text.includes('恒载')), '下拉列出恒载', JSON.stringify(initialMenu))
  expect(initialMenu.some((text) => text.includes('风载')), '下拉列出风载', JSON.stringify(initialMenu))
  expect(initialMenu.every((text) => !text.includes('基本组合')), '下拉不列荷载组合 基本组合', JSON.stringify(initialMenu))
  expect(initialMenu.every((text) => !text.includes('· 组合')), '下拉没有组合类型后缀', JSON.stringify(initialMenu))
  await page.keyboard.press('Escape'); await page.waitForTimeout(200)

  const create = await page.evaluate(async (name) => {
    const response = await fetch('/api/struct/load-cases', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'create', loadCase: { name, loads: [{ pattern: '恒载样式', factor: 1 }] } }),
    })
    return { status: response.status, body: await response.json().catch(() => null) }
  }, 'P339新增')
  expect(create.status === 200 && create.body?.ok !== false, 'AI/脚本新增工况成功', JSON.stringify(create).slice(0, 160))
  await page.waitForTimeout(900)
  await caseButton.click(); await page.waitForTimeout(300)
  const afterAdd = await menuTexts()
  expect(afterAdd.some((text) => text.includes('P339新增')), '新增工况后下拉立即出现（无需刷新页面）', JSON.stringify(afterAdd))
  expect(afterAdd.every((text) => !text.includes('基本组合')), '刷新后仍不列组合')
  await page.keyboard.press('Escape'); await page.waitForTimeout(150)

  const updateCase = await page.evaluate(async () => {
    const response = await fetch('/api/struct/load-cases', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'update', caseName: 'P339新增', loadCase: { name: 'P339新增', loads: [{ pattern: '风载样式', factor: 1 }] } }),
    })
    return { status: response.status, body: await response.json().catch(() => null) }
  })
  expect(updateCase.status === 200 && updateCase.body?.ok !== false, 'AI/脚本修改工况定义成功', JSON.stringify(updateCase).slice(0, 160))
  await page.waitForTimeout(900)
  await caseButton.click(); await page.waitForTimeout(300)
  const afterRename = await menuTexts()
  expect(afterRename.some((text) => text.includes('P339新增')), '修改工况后下拉仍立即列出该工况', JSON.stringify(afterRename))
  expect(afterRename.every((text) => !text.includes('基本组合')), '修改后仍不列组合')
  await page.keyboard.press('Escape'); await page.waitForTimeout(150)

  const remove = await page.evaluate(async () => {
    const response = await fetch('/api/struct/load-cases', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'remove', caseName: 'P339新增' }),
    })
    return { status: response.status, body: await response.json().catch(() => null) }
  })
  expect(remove.status === 200 && remove.body?.ok !== false, 'AI/脚本删除工况成功', JSON.stringify(remove).slice(0, 160))
  await page.waitForTimeout(900)
  await caseButton.click(); await page.waitForTimeout(300)
  const afterRemove = await menuTexts()
  expect(afterRemove.every((text) => !text.includes('P339新增')), '删除后下拉立即移除该工况', JSON.stringify(afterRemove))
  expect(afterRemove.some((text) => text.includes('恒载')), '删除后原有工况仍在')
  await page.keyboard.press('Escape'); await page.waitForTimeout(150)

  /* ── 10：面显示实体模式 ── */
  await page.selectOption('.bio-files-project-row .bio-workspace-select', 'plate')
  await waitUntil(async () => (await structStore()).workspaceId === 'plate', '切到 plate 面模型')
  await page.waitForTimeout(1500)
  await tab('视图')
  const checked = async (id) => (await page.locator(`[data-command="${id}"] .bio-ribbon-check.is-on`).count()) === 1
  expect(await checked('struct.view.surface.wire'), '默认面显示 = 线框')
  await clickCommand('struct.view.surface.filled')
  expect((await structStore()).surfaceDisplayMode === 'filled', '填充命令写入 filled')
  expect(await checked('struct.view.surface.filled'), '填充命令勾选')
  await clickCommand('struct.view.surface.solid')
  expect((await structStore()).surfaceDisplayMode === 'solid', '实体命令写入 solid')
  expect(await checked('struct.view.surface.solid'), '实体命令勾选且互斥')
  const solidShot = await page.locator('.bio-viewport canvas').first().screenshot()
  await clickCommand('struct.view.surface.filled')
  const filledShot = await page.locator('.bio-viewport canvas').first().screenshot()
  expect(Buffer.compare(solidShot, filledShot) !== 0, '实体与填充画面不同（厚度可见）')
  await clickCommand('struct.view.surface.hidden')
  expect((await structStore()).surfaceDisplayMode === 'hidden', '隐藏命令写入 hidden')
  const slabsHeader = page.locator('[data-group-header="slabs"]').first()
  if ((await slabsHeader.count()) > 0) await slabsHeader.click().catch(() => {})
  await page.waitForTimeout(400)
  const surfaceRow = page.locator('.bio-slot-left .bio-tree-row[data-item-kind="member"]').first()
  await surfaceRow.click({ force: true }).catch(() => {})
  await page.waitForTimeout(400)
  expect((await structStore()).selectedMembers.length === 0, '面隐藏后模型树点面不选中')
  await clickCommand('struct.view.surface.wire')
  await surfaceRow.click({ force: true }).catch(() => {})
  await page.waitForTimeout(400)
  expect((await structStore()).selectedMembers.length === 1, '面恢复线框后模型树可重新选中面')
  expect((await structStore()).surfaceDisplayMode === 'wire', '线框命令恢复 wire')
  const modeButtons = await page.locator('[data-command^="struct.view.surface."]').count()
  expect(modeButtons === 4, '面显示组有 4 个命令', String(modeButtons))

  /* ── 3（体块）：体块隐藏后模型树不选中 ── */
  await page.selectOption('.bio-files-project-row .bio-workspace-select', 'solid-block')
  await waitUntil(async () => (await structStore()).workspaceId === 'solid-block', '切到 solid-block 体块模型')
  await page.waitForTimeout(1200)
  await tab('视图')
  await clickCommand('struct.view.solid.hidden')
  expect((await structStore()).solidDisplayMode === 'hidden', '体块隐藏命令写入 hidden')
  const solidsHeader = page.locator('[data-group-header="solids"]').first()
  if ((await solidsHeader.count()) > 0) await solidsHeader.click().catch(() => {})
  await page.waitForTimeout(400)
  const solidRow = page.locator('.bio-slot-left .bio-tree-row[data-item-kind="member"]').first()
  await solidRow.click({ force: true }).catch(() => {})
  await page.waitForTimeout(400)
  expect((await structStore()).selectedMembers.length === 0, '体块隐藏后模型树点体块不选中')
  await clickCommand('struct.view.solid.show')
  const solidsHeaderAfter = page.locator('[data-group-header="solids"]').first()
  if ((await solidsHeaderAfter.count()) > 0) await solidsHeaderAfter.click().catch(() => {})
  await page.waitForTimeout(400)
  await page.locator('.bio-slot-left .bio-tree-row[data-item-kind="member"]').first().click({ force: true }).catch(() => {})
  await page.waitForTimeout(400)
  expect((await structStore()).selectedMembers.length === 1, '体块恢复显示后模型树可重新选中')

  /* ── 2：实体轮廓随文档更新（面/框架共用口径）── */
  await page.selectOption('.bio-files-project-row .bio-workspace-select', 'portal-frame')
  await waitUntil(async () => (await structStore()).workspaceId === 'portal-frame', '回 portal-frame 验证截面')
  await page.waitForTimeout(1500)
  await tab('视图')
  await clickCommand('struct.view.frame.solid')
  expect((await structStore()).displayMode === 'solid', '框架切到实体模式')
  const beforeSection = await structStore()
  const section = (beforeSection.document?.frameSections ?? []).find((item) => item?.name === '400x400') ??
    (beforeSection.document?.frameSections ?? [])[0]
  expect(section !== undefined, '文档里有可编辑截面', JSON.stringify((beforeSection.document?.frameSections ?? []).map((s) => s?.name)))
  const canvasBefore = await page.locator('.bio-viewport canvas').first().screenshot()
  const updated = await page.evaluate(async (target) => {
    const response = await fetch('/api/struct/definitions/frame-section', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'update', id: target.id, section: { name: target.name, shape: 'rect', params: { b: 0.7, h: 1.1 } } }),
    })
    return { status: response.status, body: await response.json().catch(() => null) }
  }, { id: section.id, name: section.name })
  expect(updated.status === 200 && updated.body?.ok !== false, 'AI/脚本修改截面尺寸成功', JSON.stringify(updated).slice(0, 160))
  await page.waitForTimeout(1800)
  const afterSection = await structStore()
  const changedSection = (afterSection.document?.frameSections ?? []).find((item) => item?.id === section.id)
  expect(changedSection?.params?.b === 0.7 && changedSection?.params?.h === 1.1, '视口文档快照立即采用新截面（P339 origin 修复）', JSON.stringify(changedSection?.params ?? null))
  const canvasAfter = await page.locator('.bio-viewport canvas').first().screenshot()
  expect(Buffer.compare(canvasBefore, canvasAfter) !== 0, '实体轮廓画面随截面更新（不是旧轮廓）')

  /* ── 7：全局线荷载对话框 ── */
  await tab('荷载')
  await selectMembers([1])
  expect((await command('struct.load.apply.frame').getAttribute('aria-disabled')) === 'false', '选中框架后「框架荷载」可用')
  await clickCommand('struct.load.apply.frame')
  await page.waitForSelector('.bio-dialog .load-coordinate', { timeout: 20_000 })
  const dialog = page.locator('.bio-dialog').last()
  const coordOptions = await dialog.locator('.load-coordinate option').evaluateAll((nodes) => nodes.map((node) => node.value))
  expect(coordOptions.includes('local'), '线荷载坐标系含局部', JSON.stringify(coordOptions))
  expect(coordOptions.includes('global'), '线荷载坐标系含整体', JSON.stringify(coordOptions))
  expect(coordOptions.includes('gravity'), '线荷载坐标系含重力', JSON.stringify(coordOptions))
  await dialog.locator('.load-coordinate').selectOption('global')
  await page.waitForTimeout(300)
  const axisOptionsGlobal = await dialog.locator('.load-direction option').evaluateAll((nodes) => nodes.map((node) => node.value))
  expect(axisOptionsGlobal.includes('x') && axisOptionsGlobal.includes('y') && axisOptionsGlobal.includes('z'), '整体轴含 X/Y/Z', JSON.stringify(axisOptionsGlobal))
  await dialog.locator('.load-coordinate').selectOption('local')
  await page.waitForTimeout(300)
  const axisOptionsLocal = await dialog.locator('.load-direction option').evaluateAll((nodes) => nodes.map((node) => node.value))
  expect(axisOptionsLocal.includes('y') && axisOptionsLocal.includes('z') && !axisOptionsLocal.includes('x'), '局部轴仍只有 y/z', JSON.stringify(axisOptionsLocal))
  const closeDialog = page.locator('.bio-dialog .bio-dialog-close').last()
  if ((await closeDialog.count()) > 0) await closeDialog.click().catch(() => {})
  else await page.keyboard.press('Escape')

  const addGlobal = await page.evaluate(async () => {
    const response = await fetch('/api/struct/loads', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'add', patternId: 10, load: { kind: 'line', member: 1, direction: 'global-X', q: 5000 } }),
    })
    return { status: response.status, body: await response.json().catch(() => null) }
  })
  expect(addGlobal.status === 200 && addGlobal.body?.ok !== false, 'API 写入 global-X 框架线荷载', JSON.stringify(addGlobal).slice(0, 160))
  await page.waitForTimeout(700)
  const stateAfterLoad = await docState()
  const patterns = stateAfterLoad?.document?.patterns ?? stateAfterLoad?.projectDocument?.patterns ?? []
  const globalLoad = (patterns.find((item) => item?.id === 10)?.loads ?? []).find((load) => load?.direction === 'global-X')
  expect(globalLoad?.kind === 'line' && globalLoad?.q === 5000, '文档保留 global-X 线荷载', JSON.stringify(globalLoad))
  expect(globalLoad?.q2 === undefined, '已有局部/全局荷载默认字段不变（q2 不伪造）')

  /* ── console ── */
  expect(errors.length === 0, '浏览器 console / pageerror 0 error', errors.slice(0, 3).join(' | '))

  note(`\n汇总：${checks.filter((item) => item.pass).length}/${checks.length} PASS`)
  exitCode = checks.every((item) => item.pass) ? 0 : 1
} catch (error) {
  note(`\n异常：${error instanceof Error ? error.message : String(error)}`)
  note(error instanceof Error && error.stack ? error.stack : '')
  exitCode = 1
} finally {
  try { await browser?.close() } catch {}
  await stopServer()
  const pass = checks.filter((item) => item.pass).length
  writeFileSync(LOG_PATH, [...log, `\n结果：${pass}/${checks.length} PASS`].join('\n'))
  note(`日志：${LOG_PATH}`)
  process.exitCode = exitCode
}
