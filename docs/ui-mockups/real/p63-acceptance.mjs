/**
 * p63 真机验收：右栏「工作区」文件管理器（只读）。
 *
 * 用法：先在 5184 起演示服务，再
 *   node docs/ui-mockups/real/p63-acceptance.mjs
 *
 * 服务启动示例：
 *   BIO_WORKSPACE_DIR=/tmp/p63-workspace PORT=5184 node examples/bio-demo-web/server.ts
 *
 * 覆盖：
 *  1. 右栏 files 段标题「工作区」、绝对根路径 + 悬停完整路径；
 *  2. 目录在前、文件在后，大小/时间格式；
 *  3. 展开目录触发第二个 GET `?path=models`（懒加载），子项缩进 +1 层；
 *     再收起后子项消失；
 *  4. 「刷新」重新请求根目录；
 *  5. 切换语言后面板文案跟着变（Workspace / Refresh），切回中文复原；
 *  6. 展开无权限目录触发 404 错误态：可读原因 + 「重试」，重试再发一次 GET；
 *  7. 只读边界：面板内除「刷新 / 重试」外无按钮、无输入框、无拖拽、
 *     无可编辑元素；文件行不可点；
 *  8. 网络：文件管理器相关请求全部 GET；交互阶段（首屏稳定之后）没有任何
 *     非 GET 请求。启动阶段的既有 POST（结构工作台 open/solve）单独列出，
 *     与文件管理器无关。
 *
 * 截图：p63-01-files-panel.png / p63-02-expanded-folder.png / p63-03-error-state.png
 * 日志：p63-verify-log.txt
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5184/'
const EXPECTED_ROOT = process.env.P63_WORKSPACE ?? '/tmp/p63-workspace'
const SHOT = HERE
const LOG = resolve(HERE, 'p63-verify-log.txt')
mkdirSync(SHOT, { recursive: true })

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
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })

const requests = []
page.on('request', (request) => {
  requests.push({ method: request.method(), url: request.url() })
})
const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))

const screenshot = async (name) => {
  await page.screenshot({ path: resolve(SHOT, name) })
  note(`SHOT ${name}`)
}

const entryPaths = () =>
  page.$$eval('.bio-files-list .bio-files-entry', (nodes) =>
    nodes.map((node) => ({
      path: node.dataset.path,
      kind: node.dataset.kind,
      // 行 textContent 含名字；大小/时间在 meta 里，单独取来断言格式。
      text: node.querySelector('.bio-files-meta')?.textContent ?? '',
    })),
  )

const isFileUrl = (url) => url.includes('/api/workspace/files')

try {
  note(`BASE ${BASE}`)
  note(`EXPECTED_ROOT ${EXPECTED_ROOT}`)
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bio-files', { timeout: 30000 })
  await page.waitForFunction(
    (root) => {
      const el = document.querySelector('.bio-files-root')
      return el !== null && el.textContent !== '' && el.textContent !== '加载中…'
    },
    EXPECTED_ROOT,
    { timeout: 30000 },
  )
  // SSE（/api/struct/events）会一直保持连接，`networkidle` 永远到不了；
  // 首屏稳定用固定等待代替，随后建立交互阶段的网络基线。
  await wait(1500)
  const interactiveStart = requests.length
  note(`NETWORK baseline index=${interactiveStart}（此前为页面启动阶段）`)

  // ── 1. 面板与根路径 ──────────────────────────────────────────
  const section = page.locator('section.bio-stack-section[data-section="files"]')
  expect((await section.count()) === 1, '右栏存在 files 分组段')
  const sectionTitle = (await section.locator('.bio-stack-section-title').textContent())?.trim()
  expect(sectionTitle === '工作区', '段标题回退为面板标题「工作区」', String(sectionTitle))

  const rootText = (await page.locator('.bio-files-root').textContent())?.trim()
  const rootTitle = await page.locator('.bio-files-root').getAttribute('title')
  expect(rootText === EXPECTED_ROOT, '头部显示绝对根路径', String(rootText))
  expect(rootTitle === EXPECTED_ROOT, '根路径 title 悬停为完整路径', String(rootTitle))

  const initial = await entryPaths()
  note(`ENTRIES ${JSON.stringify(initial.map((entry) => entry.path))}`)
  expect(
    initial.map((entry) => entry.path).join(',') ===
      'locked,models,README.md,solver.log',
    '目录在前、同类按名字（locked/models 后接文件）',
    initial.map((entry) => entry.path).join(','),
  )
  expect(
    initial.slice(0, 2).every((entry) => entry.kind === 'dir') &&
      initial.slice(2).every((entry) => entry.kind === 'file'),
    'kind 判定与顺序一致',
  )
  const readme = initial.find((entry) => entry.path === 'README.md')
  expect(readme !== undefined, '文件 README.md 存在')
  expect(
    readme !== undefined && /^25 B · \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(readme.text ?? ''),
    '文件行显示大小 + YYYY-MM-DD HH:mm',
    String(readme?.text),
  )
  await screenshot('p63-01-files-panel.png')

  // ── 2. 展开目录：懒加载 + 缩进，再收起 ──────────────────────
  const modelsRow = page.locator('.bio-files-entry[data-path="models"]')
  expect((await modelsRow.count()) === 1, 'models 目录行存在')
  const rootRequestsBefore = requests.filter(
    (item) => isFileUrl(item.url) && !item.url.includes('path='),
  ).length

  const childResponse = page.waitForResponse(
    (response) => isFileUrl(response.url()) && response.url().includes('path=models'),
    { timeout: 15000 },
  )
  await modelsRow.click()
  const child = await childResponse
  expect(child.request().method() === 'GET', '展开目录只发 GET ?path=models', child.request().method())
  const childStatus = child.status()
  expect(childStatus === 200, '展开目录响应 200', String(childStatus))
  await page.waitForSelector('.bio-files-entry[data-path="models/frame-01.bio.json"]', {
    timeout: 15000,
  })
  const expanded = await entryPaths()
  const modelChildren = expanded.filter((entry) => entry.path?.startsWith('models/'))
  expect(
    modelChildren.map((entry) => entry.path).join(',') ===
      'models/frame-01.bio.json,models/frame-02.bio.json,models/notes.txt',
    '子目录内容按名字排序',
    modelChildren.map((entry) => entry.path).join(','),
  )
  const childPadding = await page
    .locator('.bio-files-entry[data-path="models/frame-01.bio.json"]')
    .evaluate((node) => getComputedStyle(node).paddingLeft)
  expect(childPadding === '22px', '子项缩进 +14px（根 8px → 子 22px）', childPadding)
  const expandedAria = await modelsRow.getAttribute('aria-expanded')
  expect(expandedAria === 'true', '目录行 aria-expanded=true', String(expandedAria))
  const secondRootRequests = requests.filter(
    (item) => isFileUrl(item.url) && !item.url.includes('path='),
  ).length
  expect(
    secondRootRequests === rootRequestsBefore,
    '展开子目录不会重复请求根目录',
    `root ${rootRequestsBefore}→${secondRootRequests}`,
  )
  await screenshot('p63-02-expanded-folder.png')

  await modelsRow.click()
  await wait(150)
  expect(
    (await page.locator('.bio-files-entry[data-path="models/frame-01.bio.json"]').count()) === 0,
    '再次点击收起后子项从 DOM 移除',
  )
  expect((await modelsRow.getAttribute('aria-expanded')) === 'false', '收起后 aria-expanded=false')

  // ── 3. 刷新重新请求根目录 ───────────────────────────────────
  const refreshRequestsBefore = requests.filter(
    (item) => isFileUrl(item.url) && !item.url.includes('path='),
  ).length
  const refreshed = page.waitForResponse(
    (response) => isFileUrl(response.url()) && !response.url().includes('path='),
    { timeout: 15000 },
  )
  await page.locator('.bio-files-refresh').click()
  const refreshResponse = await refreshed
  expect(refreshResponse.request().method() === 'GET', '刷新只发 GET')
  await wait(300)
  const refreshRequestsAfter = requests.filter(
    (item) => isFileUrl(item.url) && !item.url.includes('path='),
  ).length
  expect(
    refreshRequestsAfter === refreshRequestsBefore + 1,
    '刷新新增一次根目录请求',
    `${refreshRequestsBefore}→${refreshRequestsAfter}`,
  )
  expect((await page.locator('.bio-files-entry[data-path="models"]').count()) === 1, '刷新后列表恢复')

  // ── 4. 语言切换：面板文案重新渲染 ───────────────────────────
  await page.locator('button.bio-icon-button[title="设置"]').click()
  await page.locator('button.bio-settings-nav-item[data-section="bio.locale"]').click()
  await page.waitForSelector('#bio-settings-locale', { timeout: 10000 })
  await page.selectOption('#bio-settings-locale', 'en-US')
  await wait(200)
  expect(sectionTitle === '工作区', '切换前段标题是中文（基线）')
  const enTitle = (await section.locator('.bio-stack-section-title').textContent())?.trim()
  const enRefresh = (await page.locator('.bio-files-refresh').textContent())?.trim()
  const enFooter = (await page.locator('.bio-files-footer').textContent())?.trim()
  expect(enTitle === 'Workspace', '切到 en-US 后段标题变 Workspace', String(enTitle))
  expect(enRefresh === 'Refresh', '切到 en-US 后刷新按钮变 Refresh', String(enRefresh))
  expect(
    enFooter?.startsWith('Read-only') === true,
    '切到 en-US 后只读说明变英文',
    String(enFooter),
  )
  await page.selectOption('#bio-settings-locale', 'zh-CN')
  await wait(200)
  const zhTitle = (await section.locator('.bio-stack-section-title').textContent())?.trim()
  const zhRefresh = (await page.locator('.bio-files-refresh').textContent())?.trim()
  expect(zhTitle === '工作区', '切回 zh-CN 后段标题复原', String(zhTitle))
  expect(zhRefresh === '刷新', '切回 zh-CN 后刷新按钮复原', String(zhRefresh))
  await page.locator('.bio-settings-close').click()
  await wait(150)

  // ── 5. 无权限目录：错误态 + 重试 ────────────────────────────
  const lockedRow = page.locator('.bio-files-entry[data-path="locked"]')
  expect((await lockedRow.count()) === 1, 'locked 目录行存在')
  const lockedResponse = page.waitForResponse(
    (response) => isFileUrl(response.url()) && response.url().includes('path=locked'),
    { timeout: 15000 },
  )
  await lockedRow.click()
  const failed = await lockedResponse
  expect(failed.status() === 404, '无权限目录返回 404', String(failed.status()))
  const failedBody = await failed.json()
  expect(
    failedBody?.error?.code === 'workspace-read-failed',
    '错误码 workspace-read-failed',
    JSON.stringify(failedBody?.error ?? null),
  )
  await page.waitForSelector('.bio-files-note.is-error', { timeout: 10000 })
  const errorText = (await page.locator('.bio-files-note.is-error').textContent())?.trim()
  expect(errorText?.includes('读取目录失败') === true, '错误态含「读取目录失败」', String(errorText))
  expect(errorText?.includes('权限不足') === true, '错误态含具体原因「权限不足」', String(errorText))
  expect(
    (await page.locator('.bio-files-note.is-error .bio-files-retry').count()) === 1,
    '错误态提供「重试」按钮',
  )
  const retryResponse = page.waitForResponse(
    (response) => isFileUrl(response.url()) && response.url().includes('path=locked'),
    { timeout: 15000 },
  )
  await page.locator('.bio-files-note.is-error .bio-files-retry').click()
  const retried = await retryResponse
  expect(retried.status() === 404, '重试再次请求并仍得到 404', String(retried.status()))
  await page.waitForSelector('.bio-files-note.is-error', { timeout: 10000 })
  await screenshot('p63-03-error-state.png')

  // ── 6. 只读边界（DOM） ──────────────────────────────────────
  const panelControls = await page.$eval('.bio-files', (root) => ({
    buttons: [...root.querySelectorAll('button')].map((button) => button.textContent?.trim() ?? ''),
    inputs: root.querySelectorAll('input, textarea, select').length,
    draggable: root.querySelectorAll('[draggable="true"]').length,
    editable: root.querySelectorAll('[contenteditable="true"]').length,
    fileTabIndex: [
      ...root.querySelectorAll('.bio-files-entry.is-file'),
    ].map((row) => row.getAttribute('tabindex')),
    fileRole: [
      ...root.querySelectorAll('.bio-files-entry.is-file'),
    ].map((row) => row.getAttribute('role')),
  }))
  const allowedButtons = new Set(['刷新', '重试'])
  expect(
    panelControls.buttons.every((text) => allowedButtons.has(text)),
    '面板内按钮只有「刷新 / 重试」',
    panelControls.buttons.join(' / '),
  )
  expect(panelControls.inputs === 0, '面板内没有输入框/下拉框', String(panelControls.inputs))
  expect(panelControls.draggable === 0, '面板内没有 draggable 元素', String(panelControls.draggable))
  expect(panelControls.editable === 0, '面板内没有 contenteditable 元素', String(panelControls.editable))
  expect(
    panelControls.fileTabIndex.every((value) => value === null),
    '文件行不可聚焦（没有点击目标）',
    JSON.stringify(panelControls.fileTabIndex),
  )

  // ── 7. 网络：文件管理器全 GET；交互阶段无非 GET ─────────────
  const fileRequests = requests.filter((item) => isFileUrl(item.url))
  note(`FILE_REQUESTS ${fileRequests.length}（全部 ${[...new Set(fileRequests.map((item) => item.method))].join('/')}）`)
  for (const item of fileRequests) note(`  ${item.method} ${item.url}`)
  expect(
    fileRequests.length >= 4,
    '文件管理器至少 4 次请求（根 + 展开 + 刷新 + 错误/重试）',
    String(fileRequests.length),
  )
  expect(
    fileRequests.every((item) => item.method === 'GET'),
    '文件管理器相关请求全部是 GET',
    fileRequests.map((item) => item.method).join(','),
  )
  const interactiveRequests = requests.slice(interactiveStart)
  const writes = interactiveRequests.filter((item) => item.method !== 'GET')
  expect(
    writes.length === 0,
    '交互阶段（首屏稳定之后）没有任何非 GET 请求',
    writes.map((item) => `${item.method} ${item.url}`).join(' | '),
  )
  const bootWrites = requests
    .slice(0, interactiveStart)
    .filter((item) => item.method !== 'GET')
  note(
    `BOOT_WRITES ${bootWrites.length}（页面启动阶段的既有结构工作台请求，与文件管理器无关）：` +
      (bootWrites.map((item) => `${item.method} ${new URL(item.url).pathname}`).join(' | ') || '无'),
  )
  expect(
    bootWrites.every((item) => !isFileUrl(item.url)),
    '启动阶段的非 GET 请求没有一个是文件管理器端点',
    bootWrites.map((item) => item.url).join(' | '),
  )

  const fatalConsole = consoleErrors.filter(
    (text) => !/favicon|404 \(Not Found\)/i.test(text),
  )
  note(`CONSOLE_ERRORS ${fatalConsole.length}`)
  for (const text of fatalConsole) note(`  ${text}`)
} catch (error) {
  expect(false, '验收脚本未抛异常', error instanceof Error ? error.message : String(error))
  note(`ERROR ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  await browser.close()
}

const failed = checks.filter((check) => !check.pass)
note(`SUMMARY ${checks.length - failed.length}/${checks.length} PASS, ${failed.length} FAIL`)
if (failed.length > 0) {
  for (const check of failed) note(`FAIL-DETAIL ${check.label}：${check.detail}`)
}
writeFileSync(LOG, `${log.join('\n')}\n`, 'utf8')
console.log(`\n日志：${LOG}`)
process.exit(failed.length === 0 ? 0 : 1)
