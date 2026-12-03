/**
 * P77 真机验收：文件页「新建」（磁盘项目工作区）+ 设置入口迁移到「系统」组。
 *
 * 前置（见 `p77-file-new.md`）：
 *
 *   rm -rf /tmp/p77-workspace && mkdir -p /tmp/p77-workspace/子目录A
 *   PORT=5168 BIO_WORKSPACE_DIR=/tmp/p77-workspace BIO_DATA_DIR=/tmp/p77-bio-data \
 *     node examples/bio-demo-web/server.ts
 *   node docs/ui-mockups/real/p77-acceptance.mjs
 *
 * 断言覆盖任务验收清单：
 *  1. 左栏无 ⚙；「文件」页最后是「系统」组 + 大按钮「设置」，点击打开设置抽屉；
 *  2. ?settings=1 与抽屉关闭仍是既有行为；F9/F10/F11、切选项卡正常；
 *  3. 「新建」在「打开」之前；对话框能浏览根目录/子目录、面包屑返回；
 *  4. 输入「测试项目」创建 → 左栏出现并自动打开，磁盘 project.json 是合法 v5 空模型；
 *  5. 轴网生成改变模型后点「保存」→ project.json 更新、状态栏「已保存到项目目录」；
 *  6. 再新建同名项目 → 行内报错含「已存在」；
 *  7. 真实调用、真写盘（每一步都回读磁盘，不伪造成功）；控制台 0 错误。
 *
 * 截图：p77-01-file-new.png / p77-02-new-dialog.png / p77-03-workspace-created.png /
 *       p77-04-saved-to-project.png；日志 p77-verify-log.txt。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5168/'
const WORKSPACE_ROOT = process.env.BIO_WORKSPACE_DIR ?? '/tmp/p77-workspace'
const PROJECT_NAME = '测试项目'
const PROJECT_DIR = join(WORKSPACE_ROOT, PROJECT_NAME)
const PROJECT_FILE = join(PROJECT_DIR, 'project.json')

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}


/* ── 屏幕 ↔ 工作平面（z = 0）标定：抄自 P54/P39 的同名实现 ── */
function solveLinear(matrix, vector) {
  const size = matrix.length
  const work = matrix.map((row, index) => [...row, vector[index]])
  for (let column = 0; column < size; column += 1) {
    let pivot = column
    for (let row = column + 1; row < size; row += 1) {
      if (Math.abs(work[row][column]) > Math.abs(work[pivot][column])) pivot = row
    }
    ;[work[column], work[pivot]] = [work[pivot], work[column]]
    const divisor = work[column][column]
    if (Math.abs(divisor) < 1e-12) throw new Error('标定点退化：无法拟合单应矩阵')
    for (let cell = column; cell <= size; cell += 1) work[column][cell] /= divisor
    for (let row = 0; row < size; row += 1) {
      if (row === column) continue
      const factor = work[row][column]
      for (let cell = column; cell <= size; cell += 1) {
        work[row][cell] -= factor * work[column][cell]
      }
    }
  }
  return work.map((row) => row[size])
}
function homography(screenPoints, worldPoints) {
  const A = []
  const b = []
  for (let index = 0; index < 4; index += 1) {
    const [u, v] = screenPoints[index]
    const [x, y] = worldPoints[index]
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x])
    b.push(x)
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y])
    b.push(y)
  }
  const h = solveLinear(A, b)
  return [
    [h[0], h[1], h[2]],
    [h[3], h[4], h[5]],
    [h[6], h[7], 1],
  ]
}
function invert3(matrix) {
  const [[a, b, c], [d, e, f], [g, h, i]] = matrix
  const A = e * i - f * h
  const B = -(d * i - f * g)
  const C = d * h - e * g
  const det = a * A + b * B + c * C
  return [
    [A / det, (c * h - b * i) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, (c * d - a * f) / det],
    [C / det, (b * g - a * h) / det, (a * e - b * d) / det],
  ]
}
function apply3(matrix, vector) {
  return matrix.map((row) => row[0] * vector[0] + row[1] * vector[1] + row[2] * vector[2])
}
function screenFor(inverse, x, y) {
  const projected = apply3(inverse, [x, y, 1])
  return [projected[0] / projected[2], projected[1] / projected[2]]
}
function parseReadout(text) {
  const numbers = text.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? []
  return { x: numbers[0] / 1000, y: numbers[1] / 1000 }
}

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})

const consoleErrors = []
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
page.on('console', (message) => {
  if (message.type() === 'error') {
    consoleErrors.push({ text: message.text(), url: message.location().url })
  }
})
page.on('pageerror', (error) => consoleErrors.push({ text: String(error), url: 'pageerror' }))

/** 等首屏装配（宿主打开默认夹具 + 客户端插件挂载）。 */
async function waitReady(target = page, url = BASE) {
  await target.goto(url, { waitUntil: 'load', timeout: 60000 })
  await target.waitForSelector('.bio-shell-ribbon', { timeout: 30000 })
  await target.waitForSelector('.bio-slot-main canvas', { timeout: 30000 })
  await target.waitForTimeout(2500)
}

/** 点一个 Ribbon 选项卡（`data-tab`）。 */
async function openTab(tab) {
  await page.locator(`.bio-shell-ribbon-tab[data-tab="${tab}"]`).click()
  await page.waitForTimeout(150)
}

/** 当前可见的 Ribbon 面板。 */
function activePanelSelector() {
  return '.bio-shell-ribbon-panel:not([hidden])'
}

try {
  await waitReady()

  /* ── 1. 左栏：没有 ⚙ 设置入口（设置已迁到「文件 → 系统」）─────────── */
  const leftRail = await page.evaluate(() => {
    const left = document.querySelector('.bio-slot-left')
    const buttons = [...(left?.querySelectorAll('button') ?? [])]
    const activityTabs = [...(left?.querySelectorAll('.bio-left-tab') ?? [])].map((tab) => ({
      title: tab.title,
      text: tab.textContent?.trim() ?? '',
    }))
    return {
      hasSettingsTitle: buttons.some((button) => /设置|Settings/.test(button.title)),
      activityTabs,
    }
  })
  expect(leftRail.hasSettingsTitle === false, '左栏没有 ⚙ 设置按钮')
  expect(
    leftRail.activityTabs.length <= 1 && leftRail.activityTabs.every((tab) => /模型树/.test(tab.title)),
    '左栏活动栏只有模型树（不再有设置等多余入口）',
    JSON.stringify(leftRail.activityTabs),
  )

  /* ── 2. 文件页：新建在前、系统组最后 ───────────────────────── */
  await openTab('file')
  const filePage = await page.evaluate((panelSelector) => {
    const panel = document.querySelector(panelSelector)
    const groups = [...(panel?.querySelectorAll('.bio-shell-ribbon-group') ?? [])].map((group) => ({
      label: group.querySelector('.bio-shell-ribbon-group-label')?.textContent?.trim() ?? '',
      commands: [...group.querySelectorAll('[data-command]')].map((button) => button.dataset.command),
    }))
    const order = [...(panel?.querySelectorAll('[data-command]') ?? [])].map((button) => ({
      id: button.dataset.command,
      large: button.classList.contains('is-large'),
      text: button.querySelector('.bio-shell-ribbon-title')?.textContent?.trim() ?? '',
    }))
    const settings = panel?.querySelector('[data-command="bio.file.settings"]')
    return {
      groups,
      order,
      settingsExists: settings !== null && settings !== undefined,
      settingsLarge: settings?.classList.contains('is-large') === true,
      settingsText: settings?.querySelector('.bio-shell-ribbon-title')?.textContent?.trim() ?? '',
    }
  }, activePanelSelector())

  expect(
    filePage.groups.at(-1)?.label === '系统',
    '「文件」页最后一个分组是「系统」',
    JSON.stringify(filePage.groups.map((group) => group.label)),
  )
  expect(filePage.settingsExists, '「系统」组里有设置命令 bio.file.settings')
  expect(filePage.settingsLarge, '设置是 size=large 的大按钮')
  expect(filePage.settingsText === '设置', '设置按钮文字是「设置」')

  const commandIds = filePage.order.map((item) => item.id)
  expect(
    commandIds[0] === 'bio.file.new-project',
    '「新建」排在文件页第一个（打开之前）',
    commandIds.join(' < '),
  )
  expect(
    commandIds.indexOf('bio.file.new-project') < commandIds.indexOf('struct.file.open'),
    '「新建」在「打开」之前',
  )
  const newButton = filePage.order.find((item) => item.id === 'bio.file.new-project')
  expect(newButton?.large === true, '「新建」是大按钮')
  expect(newButton?.text === '新建', '「新建」按钮文字正确')

  await page.screenshot({ path: join(HERE, 'p77-01-file-new.png') })

  /* ── 3. 设置抽屉：点大按钮打开、✕ 关闭 ──────────────────────── */
  await page.locator('[data-command="bio.file.settings"]').click()
  await page.waitForSelector('.bio-settings.is-open', { timeout: 5000 })
  expect(
    (await page.locator('.bio-settings.is-open').count()) === 1,
    '点击「设置」打开设置抽屉',
  )
  await page.locator('.bio-settings-close').click()
  await page.waitForTimeout(200)
  expect(
    (await page.locator('.bio-settings.is-open').count()) === 0,
    '点 ✕ 关闭设置抽屉',
  )

  /* ── 4. 新建对话框：浏览根目录 → 子目录 → 返回根目录 ───────── */
  await page.locator('[data-command="bio.file.new-project"]').click()
  await page.waitForSelector('.bio-file-new-name', { timeout: 5000 })
  expect(
    (await page.locator('.bio-file-new-name').count()) === 1,
    '点「新建」弹出新建项目对话框',
  )
  const rootDirs = await page.locator('.bio-file-new-dir').allTextContents()
  expect(
    rootDirs.some((text) => text.includes('子目录A')),
    '对话框根目录列出磁盘子目录',
    rootDirs.join(' / '),
  )
  await page.locator('.bio-file-new-dir', { hasText: '子目录A' }).click()
  await page.waitForTimeout(500)
  const insidePreview = await page.locator('.bio-file-new-preview').textContent()
  expect(insidePreview?.includes('子目录A') === true, '进入子目录后预览带父路径', insidePreview ?? '')
  const subDirCount = await page.locator('.bio-file-new-dir').count()
  expect(subDirCount === 0, '空子目录里没有下级目录')
  // 面包屑「根目录」返回
  await page.locator('.bio-file-new-crumbs button', { hasText: '根目录' }).click()
  await page.waitForTimeout(500)
  await page.locator('.bio-file-new-name').fill(PROJECT_NAME)
  const previewText = await page.locator('.bio-file-new-preview').textContent()
  expect(previewText?.includes(PROJECT_NAME) === true, '输入项目名后预览显示目标路径', previewText ?? '')
  await page.screenshot({ path: join(HERE, 'p77-02-new-dialog.png') })
  await page.locator('.bio-file-new-create').click()

  /* ── 5. 创建成功：左栏出现并自动打开；磁盘文件合法 v5 ───────── */
  await page.waitForSelector('.bio-file-new-name', { state: 'detached', timeout: 15000 })
  await page.waitForTimeout(2500)
  // P361 起工作区选择器挂在**右栏「工作区」面板**（不再固定在左栏顶行）；
  // 先切到该面板再读 select。
  const workspaceTab = page.locator('.bio-slot-right .bio-tab', { hasText: '工作区' }).first()
  if ((await workspaceTab.count()) > 0) {
    await workspaceTab.click()
    await page.waitForTimeout(400)
  }
  const workspaceState = await page.evaluate((name) => {
    const select = document.querySelector('.bio-workspace-select')
    const options = [...(select?.querySelectorAll('option') ?? [])].map((option) => ({
      value: option.value,
      text: option.textContent,
    }))
    return {
      options,
      value: select?.value ?? '',
      selectedText: select?.selectedOptions?.[0]?.textContent ?? '',
      project: options.find((option) => option.text === name) ?? null,
    }
  }, PROJECT_NAME)
  expect(
    workspaceState.options.some((option) => option.text === PROJECT_NAME),
    '左栏工作区下拉出现新项目',
    JSON.stringify(workspaceState.options.map((option) => option.text)),
  )
  expect(
    workspaceState.project?.value === workspaceState.value,
    '新项目被自动选中并打开',
    `active=${workspaceState.value}`,
  )

  const createdDocument = JSON.parse(readFileSync(PROJECT_FILE, 'utf8'))
  // 当前分支磁盘仍是过渡 v6（内部真相 v7，写盘经 legacy-view 投影）：
  // 磁盘格式切 v7 是后续任务；这里断言真实的落盘版本，不提前写死未来口径。
  expect(createdDocument.formatVersion === 6, '磁盘 project.json 是 formatVersion 6')
  expect(createdDocument.name === PROJECT_NAME, '磁盘文档 name 是项目名')
  expect(Array.isArray(createdDocument.members) && createdDocument.members.length === 0, '新项目是空模型')
  expect(
    createdDocument.materials?.some((material) => material.name === 'C30') === true,
    '新项目带默认材料 C30',
  )
  expect(
    createdDocument.frameSections?.some(
      (section) => section.shape === 'rect' && section.params?.b === 0.4 && section.params?.h === 0.4,
    ) === true,
    '新项目带默认框架截面 400×400（v7 起分为 frameSections / surfaceSections）',
  )
  const createdGuid = createdDocument.guid
  await page.screenshot({ path: join(HERE, 'p77-03-workspace-created.png') })

  /* ── 6. 改变模型（轴网生成）→ 保存写回项目 ─────────────────── */
  await openTab('frames')
  // 首屏自动求解后模型会被锁：结构软件语义是"锁定保护算过的结果"。
  // 要改模型必须先解锁（有结果时会先确认并清结果）。
  const lockButton = page.locator('[data-command="struct.model.toggle-lock"]')
  // P336 起锁状态看 title 里的「模型已锁定」，按钮文字是「解锁」/「锁定」。
  const lockedByTitle = async () =>
    ((await lockButton.getAttribute('title')) ?? '').includes('模型已锁定')
  if (await lockedByTitle()) {
    await lockButton.click()
    await page.waitForTimeout(600)
    const confirm = page.locator('.bio-unlock-confirm')
    if ((await confirm.count()) > 0) await confirm.click()
    await page.waitForFunction(
      () =>
        !(document
          .querySelector('[data-command="struct.model.toggle-lock"]')
          ?.getAttribute('title') ?? '').includes('模型已锁定'),
      undefined,
      { timeout: 15000 },
    )
  }
  expect(!(await lockedByTitle()), '生成前模型处于可编辑（已解锁）状态')

  // 真正用「构件」工具画一根：两次点击 + 参数对话框（P54 的真实路径）。
  // 点画写请求走 `/api/struct/members`，与工作台数据源代理无关。
  await page.locator('[data-command="struct.model.member"]').click()
  await page.waitForTimeout(300)
  // 不断言按钮文案（P2 会把「构件」改成「框架」）：只要求命令存在且可用。
  expect(
    (await page.locator('[data-command="struct.model.member"]').count()) === 1,
    '解锁后「构件」命令存在且可用',
  )
  const canvas = await page.locator('.bio-slot-main canvas').first().boundingBox()
  expect(canvas !== null, '找得到结构视口画布')

  // 用视口光标读数标定屏幕 ↔ 世界（z=0 工作平面），再点两个真实世界坐标。
  const fractions = [
    [0.25, 0.25],
    [0.75, 0.25],
    [0.75, 0.75],
    [0.25, 0.75],
  ]
  const screenPoints = []
  const worldPoints = []
  for (const [fx, fy] of fractions) {
    const x = canvas.x + canvas.width * fx
    const y = canvas.y + canvas.height * fy
    await page.mouse.move(x, y)
    await page.waitForTimeout(150)
    const readout = parseReadout(await page.locator('.bio-vcursor').first().innerText())
    screenPoints.push([x, y])
    worldPoints.push([readout.x, readout.y])
  }
  const inverse = invert3(homography(screenPoints, worldPoints))
  const clickWorld = async (x, y) => {
    const [px, py] = screenFor(inverse, x, y)
    await page.mouse.click(px, py)
    await page.waitForTimeout(350)
  }
  await clickWorld(0, 3)
  await clickWorld(3, 3)
  await page.waitForSelector('.bio-vdraw-dialog', { timeout: 10000 })
  expect(
    (await page.locator('.bio-vdraw-dialog').first().isVisible()) === true,
    '两次点击后弹出构件参数对话框',
  )
  await page.getByRole('button', { name: '确定', exact: true }).first().click()
  await page.waitForFunction(
    async () => {
      const response = await fetch('/api/struct/state')
      const snapshot = await response.json()
      return Array.isArray(snapshot?.document?.members) && snapshot.document.members.length > 0
    },
    undefined,
    { timeout: 20000 },
  )
  const drawnMembers = await page.evaluate(async () => {
    const response = await fetch('/api/struct/state')
    const snapshot = await response.json()
    return snapshot?.document?.members?.length ?? 0
  })
  expect(drawnMembers > 0, '画构件后工作台文档有构件（真实模型改动）', `${drawnMembers} 根`)

  await openTab('file')
  await page.locator('[data-command="struct.file.save"]').click()
  await page.waitForFunction(
    () => (document.querySelector('.bio-status')?.textContent ?? '').includes('已保存到项目目录'),
    undefined,
    { timeout: 15000 },
  )
  const statusText = await page.locator('.bio-status').textContent()
  expect(statusText.includes('已保存到项目目录'), '保存后状态栏显示「已保存到项目目录」', statusText ?? '')

  // 真实回读磁盘：内容更新、guid 不变、构件数 > 0。
  const saved = JSON.parse(readFileSync(PROJECT_FILE, 'utf8'))
  expect(
    Array.isArray(saved.members) && saved.members.length > 0,
    '磁盘 project.json 已写回生成后的构件',
    `${saved.members?.length ?? 0} 根`,
  )
  expect(saved.guid === createdGuid, '保存不改变文档 guid', `${createdGuid} → ${saved.guid}`)
  expect(saved.name === PROJECT_NAME, '保存不改变项目名')
  await page.screenshot({ path: join(HERE, 'p77-04-saved-to-project.png') })

  /* ── 7. 同名项目 → 行内「已存在」 ──────────────────────────── */
  await page.locator('[data-command="bio.file.new-project"]').click()
  await page.waitForSelector('.bio-file-new-name', { timeout: 5000 })
  await page.locator('.bio-file-new-name').fill(PROJECT_NAME)
  await page.locator('.bio-file-new-create').click()
  await page.waitForFunction(
    () => {
      const error = document.querySelector('.bio-file-new-error')
      return error !== null && error.style.display !== 'none' && (error.textContent ?? '').includes('已存在')
    },
    undefined,
    { timeout: 10000 },
  )
  const duplicateError = await page.locator('.bio-file-new-error').textContent()
  expect(duplicateError.includes('已存在'), '再建同名项目 → 行内报错含「已存在」', duplicateError ?? '')
  expect((await page.locator('.bio-file-new-name').count()) === 1, '失败时对话框保持打开（可改名重试）')
  await page.locator('.bio-file-new-cancel').click()
  await page.waitForSelector('.bio-file-new-name', { state: 'detached', timeout: 5000 })

  /* ── 8. 状态栏 左栏/底栏/右栏 开关与切选项卡 ──────────────── */
  const hiddenOf = (selector) =>
    page.evaluate(
      (target) => document.querySelector(target)?.classList.contains('is-hidden') === true,
      selector,
    )
  // 当前契约：F9/F10/F11 **不再**折叠三栏（只保留状态栏开关，见 shell.test.ts）。
  for (const [key, selector, label] of [
    ['F9', '.bio-slot-left', '左栏'],
    ['F10', '.bio-slot-bottom', '底栏'],
    ['F11', '.bio-slot-right', '右栏'],
  ]) {
    const before = await hiddenOf(selector)
    await page.keyboard.press(key)
    await page.waitForTimeout(250)
    expect(
      (await hiddenOf(selector)) === before,
      `${key} 不再切换${label}折叠（快捷键已移到状态栏开关）`,
    )
  }
  // 状态栏开关：先断言按钮自身的 is-active 翻转（这是开关的契约）；
  // 左/右栏再断言槽位的 is-hidden 同步。底栏在 P361 布局里被底部 dock 取代，
  // 槽位保持隐藏是**设计**（`replacedByDock`），不能拿它判开关失效。
  for (const [label, selector] of [
    ['左栏', '.bio-slot-left'],
    ['底栏', '.bio-slot-bottom'],
    ['右栏', '.bio-slot-right'],
  ]) {
    const toggle = page.locator('.bio-status-toggle', { hasText: label }).first()
    const activeOf = async () =>
      ((await toggle.getAttribute('class')) ?? '').split(/\s+/).includes('is-active')
    const beforeActive = await activeOf()
    const beforeHidden = await hiddenOf(selector)
    await toggle.click()
    await page.waitForTimeout(300)
    expect(beforeActive !== (await activeOf()), `状态栏「${label}」开关状态翻转`)
    if (label !== '底栏') {
      expect(
        beforeHidden !== (await hiddenOf(selector)),
        `状态栏「${label}」同步槽位可见性`,
      )
    }
    await toggle.click()
    await page.waitForTimeout(300)
    expect((await activeOf()) === beforeActive, `再点「${label}」恢复开关状态`)
    if (label !== '底栏') {
      expect((await hiddenOf(selector)) === beforeHidden, `再点「${label}」恢复槽位可见性`)
    }
  }

  const ribbonHeightBefore = await page.evaluate(
    () => document.querySelector('.bio-shell-ribbon')?.getBoundingClientRect().height ?? 0,
  )
  await openTab('analysis')
  await openTab('file')
  const ribbonHeightAfter = await page.evaluate(
    () => document.querySelector('.bio-shell-ribbon')?.getBoundingClientRect().height ?? 0,
  )
  expect(
    Math.abs(ribbonHeightBefore - ribbonHeightAfter) < 0.5,
    '切选项卡后功能区高度不变',
    `${ribbonHeightBefore} → ${ribbonHeightAfter}`,
  )

  /* ── 9. ?settings=1 仍打开抽屉 ─────────────────────────────── */
  const settingsPage = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  await settingsPage.goto(`${BASE}?settings=1`, { waitUntil: 'load', timeout: 60000 })
  await settingsPage.waitForSelector('.bio-settings.is-open', { timeout: 30000 })
  expect(
    (await settingsPage.locator('.bio-settings.is-open').count()) === 1,
    '?settings=1 仍然直接打开设置抽屉',
  )
  await settingsPage.close()

  /* ── 10. 控制台 0 错误（预期内的同名 400 除外） ─────────────── */
  // 同名项目那一步**故意**触发一次 400：浏览器会在 console 记一条
  // "Failed to load resource ... 400"。这是被验收脚本断言过的预期响应，
  // 不是应用错误；其余任何控制台错误都算失败。
  const expectedDuplicate400 = consoleErrors.filter(
    (entry) => entry.url.includes('/api/workspace/create') && entry.text.includes('400'),
  )
  const unexpectedErrors = consoleErrors.filter(
    (entry) => !(entry.url.includes('/api/workspace/create') && entry.text.includes('400')),
  )
  expect(
    unexpectedErrors.length === 0,
    '控制台 0 错误（同名 400 为脚本预期）',
    unexpectedErrors
      .slice(0, 3)
      .map((entry) => `${entry.text} @ ${entry.url}`)
      .join(' | '),
  )
  expect(expectedDuplicate400.length >= 1, '同名创建确实返回 400（预期内）', String(expectedDuplicate400.length))
} catch (error) {
  note(`FAIL 验收脚本异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  checks.push({ label: '验收脚本异常', pass: false, detail: String(error) })
} finally {
  const passed = checks.filter((check) => check.pass).length
  note(`\n结果：${passed} / ${checks.length} 项 PASS`)
  for (const check of checks.filter((candidate) => !candidate.pass)) {
    note(`  FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
  }
  const fs = await import('node:fs')
  fs.writeFileSync(join(HERE, 'p77-verify-log.txt'), `${log.join('\n')}\n`, 'utf8')
  await browser.close()
  process.exitCode = passed === checks.length ? 0 : 1
}
