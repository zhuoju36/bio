/**
 * P224/P225 真机验收：免责声明与合规提示的 UI 入口。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p225-acceptance.mjs
 *
 * 自起演示服务（端口 5278，隔离 /tmp/p225-*，BIO_PROFILE=arch-scheme）：
 *  ① 首屏可见免责声明常驻条（工程辅助软件 / 不用于施工图审查签字 / 需注册工程师复核），
 *     位置在状态栏上方，且没有首次启动强制模态；
 *  ② 点「详情」打开 `role=dialog` + `data-role="legal-notice"` 对话框：
 *     无担保、不用于审查签字验收、注册工程师复核、AI 会发往模型提供方、
 *     NOTICE/THIRD_PARTY_LICENSES、版本号；焦点在对话框内；
 *  ③ 关闭按钮与 Esc 都能关闭，关闭后焦点回到打开它的按钮；
 *  ④ 点「收起」后常驻条隐藏并写 localStorage，状态栏「法律声明」入口仍在；
 *     刷新后仍隐藏、入口仍能打开；清掉存储后刷新常驻条恢复；
 *  ⑤ AI 抽屉底部有合规提示（AI 可能出错 / 对话会发送给模型提供方），
 *     输入框仍可用（不改变发送流程）；
 *  ⑥ 用真实命令创建一个点后导出 3dm：下载触发、toast 含「不用于施工」；
 *  ⑦ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p225-01…06。
 *
 * 日志写 p225-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { clickCommand as clickRibbonCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P225_PORT ?? 5278)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p225-legal-data'
const WORKSPACE_DIR = '/tmp/p225-legal-workspace'
const LOG_PATH = resolve(HERE, 'p225-verify-log.txt')
/** 与 app.js 的存储 key 一致；验收通过界面操作读写，不直接篡改内部状态。 */
const LEGAL_STORAGE_KEY = 'bio.legal-notice.collapsed.v1'

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 30000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面可能正在重绘 / 请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

async function getJson(path) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`)
  let json = null
  const text = await response.text()
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

function startServer() {
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'arch-scheme',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) {
      if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) log.push(`[stderr] ${line}`)
  })
  return child
}

let browser = null
let page = null
let fatal = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  const server = startServer()
  try {
    const started = Date.now()
    let ready = false
    while (Date.now() - started < 90000) {
      try {
        const state = await getJson('/api/geo/state')
        if (state.status === 200) {
          ready = true
          break
        }
      } catch {
        // 服务未就绪。
      }
      await wait(200)
    }
    expect(ready, '演示服务已启动且 /api/geo/state 可读', String(ready))

    /* ───────── ① profile / 能力 ───────── */
    const profile = await getJson('/api/profile')
    expect(profile.status === 200, 'GET /api/profile = 200', String(profile.status))
    expect(
      profile.json?.profile?.id === 'arch-scheme',
      'profile = arch-scheme',
      String(profile.json?.profile?.id),
    )
    expect(
      profile.json?.capabilities?.ai === true,
      '能力 ai = true（AI 抽屉可验收）',
      String(profile.json?.capabilities?.ai),
    )
    expect(
      profile.json?.capabilities?.cad3d === true,
      '能力 cad3d = true（导出可验收）',
      String(profile.json?.capabilities?.cad3d),
    )

    /* ───────── ② 浏览器首屏 ───────── */
    browser = await chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: ['--no-sandbox'],
    })
    page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
    page.setDefaultTimeout(120000)
    const consoleErrors = []
    const pageErrors = []
    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push({ text: message.text(), url: message.location().url })
      }
    })
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    const nativeDialogs = []
    page.on('dialog', async (dialog) => {
      nativeDialogs.push(dialog.type())
      await dialog.dismiss().catch(() => {})
    })

    await page.goto(BASE, { waitUntil: 'load' })
    const banner = page.locator('[data-role="legal-banner"]')
    await banner.waitFor({ state: 'visible', timeout: 30000 })

    /* ───────── ③ 首屏常驻免责声明 ───────── */
    const bannerText = await banner.innerText()
    expect(bannerText.includes('工程辅助软件'), '首屏免责声明含「工程辅助软件」', bannerText)
    expect(
      bannerText.includes('不用于施工图审查/签字'),
      '首屏免责声明含「不用于施工图审查/签字」',
      bannerText,
    )
    expect(
      bannerText.includes('结果须由注册工程师复核'),
      '首屏免责声明含「结果须由注册工程师复核」',
      bannerText,
    )
    const detailButton = banner.locator('[data-role="legal-detail"]')
    expect((await detailButton.innerText()) === '详情', '常驻条有「详情」按钮')
    expect(await detailButton.isVisible(), '「详情」按钮可见')
    const dismissButton = banner.locator('[data-role="legal-dismiss"]')
    expect(await dismissButton.isVisible(), '常驻条可收起（有收起按钮）')

    const bannerBox = await banner.boundingBox()
    const statusBox = await page.locator('.bio-status').boundingBox()
    expect(bannerBox !== null && statusBox !== null, '常驻条与状态栏都有可见几何')
    expect(
      bannerBox !== null && statusBox !== null
        ? bannerBox.y + bannerBox.height <= statusBox.y + 0.5
        : false,
      '常驻条位于状态栏上方（不覆盖状态栏）',
      JSON.stringify({ bannerBottom: bannerBox && bannerBox.y + bannerBox.height, statusTop: statusBox?.y }),
    )

    // 首屏不能出现强制模态：否则既有验收脚本会被挡住。
    expect(
      (await page.locator('[data-role="legal-notice"]').count()) === 0,
      '首屏没有强制打开法律声明模态',
    )
    expect(nativeDialogs.length === 0, '首屏没有原生 dialog', nativeDialogs.join(','))
    // 常驻条不覆盖画布中心：点画布仍落到画布（而不是免责声明条）。
    const centerHit = await page.evaluate(() => {
      const root = document.querySelector('.bio-center')
      if (root === null) return ''
      const rect = root.getBoundingClientRect()
      const element = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
      return element === null ? '' : element.closest('[data-role="legal-banner"]') === null ? 'free' : 'blocked'
    })
    expect(centerHit === 'free', '常驻条不覆盖工作区中心（不阻塞正常操作）', centerHit)
    await page.screenshot({ path: resolve(HERE, 'p225-01-first-screen.png') })
    note('截图 p225-01-first-screen.png')

    /* ───────── ④ 法律声明对话框 ───────── */
    const dialog = page.locator('[role="dialog"][data-role="legal-notice"]')
    await detailButton.click()
    await dialog.waitFor({ state: 'visible', timeout: 15000 })
    expect(await dialog.isVisible(), '点「详情」打开法律声明对话框')
    expect(
      (await dialog.getAttribute('aria-modal')) === 'true',
      '法律声明是模态对话框（打开期间焦点在内）',
      String(await dialog.getAttribute('aria-modal')),
    )
    const dialogText = await dialog.innerText()
    expect(dialogText.includes('无担保'), '对话框写明无担保', dialogText.slice(0, 120))
    expect(
      dialogText.includes('不用于施工图审查、签字与验收'),
      '对话框写明不用于施工图审查/签字/验收',
    )
    expect(dialogText.includes('注册工程师'), '对话框写明需注册工程师复核')
    expect(dialogText.includes('AI 输出可能出错'), '对话框写明 AI 可能出错')
    expect(dialogText.includes('DeepSeek'), '对话框写明对话会发送给模型提供方（如 DeepSeek）')
    expect(dialogText.includes('项目数据'), '对话框写明用户对项目数据/上传/导出负责')
    expect(
      dialogText.includes('NOTICE') && dialogText.includes('DISCLAIMER.md'),
      '对话框引用 NOTICE 与 DISCLAIMER.md',
    )
    expect(
      dialogText.includes('THIRD_PARTY_LICENSES') && dialogText.includes('MIT OR Apache-2.0'),
      '对话框引用 THIRD_PARTY_LICENSES 与双许可口径',
    )
    expect(/版本\s+0\.1\.0/.test(dialogText), '对话框显示版本号', dialogText.slice(-80))
    const focusState = await page.evaluate(() => {
      const root = document.querySelector('[data-role="legal-notice"]')
      if (root === null) return { inside: false, role: '' }
      const active = document.activeElement
      return {
        inside: active !== null && root.contains(active),
        role: active instanceof Element ? active.getAttribute('data-role') ?? '' : '',
      }
    })
    expect(focusState.inside, '打开后焦点在对话框内')
    expect(focusState.role === 'legal-close', '初始焦点落在「关闭」按钮', focusState.role)
    await page.screenshot({ path: resolve(HERE, 'p225-02-legal-dialog.png') })
    note('截图 p225-02-legal-dialog.png')

    /* ───────── ⑤ 关闭按钮 / Esc / 焦点归还 ───────── */
    await dialog.locator('[data-role="legal-close"]').click()
    await waitUntil(async () => (await dialog.count()) === 0, '点关闭后对话框移除', 10000)
    expect((await page.locator('[data-role="legal-notice"]').count()) === 0, '关闭按钮可关闭对话框')
    const focusAfterClose = await page.evaluate(
      () => document.activeElement?.getAttribute('data-role') ?? '',
    )
    expect(focusAfterClose === 'legal-detail', '关闭后焦点回到「详情」按钮', focusAfterClose)

    await detailButton.click()
    await dialog.waitFor({ state: 'visible', timeout: 15000 })
    expect(await dialog.isVisible(), 'Esc 测试前可再次打开对话框')
    await page.keyboard.press('Escape')
    await waitUntil(async () => (await dialog.count()) === 0, 'Esc 后对话框移除', 10000)
    expect((await page.locator('[data-role="legal-notice"]').count()) === 0, 'Esc 可关闭对话框')

    /* ───────── ⑥ 收起 + 持久化 + 状态栏入口 ───────── */
    await dismissButton.click()
    expect(await banner.isHidden(), '点「收起」后常驻条隐藏')
    const stored = await page.evaluate((key) => localStorage.getItem(key), LEGAL_STORAGE_KEY)
    expect(stored === '1', '收起状态写入 localStorage', String(stored))
    expect(
      await page.evaluate(() => document.getElementById('root')?.classList.contains('bio-has-legal-notice') === false),
      '收起后移除 toast 抬升标记',
    )
    const statusEntry = page.locator('[data-command="bio.legal.notice"]')
    await statusEntry.waitFor({ state: 'visible', timeout: 10000 })
    expect(await statusEntry.isVisible(), '收起后状态栏仍有「法律声明」入口')
    expect((await statusEntry.innerText()).includes('法律声明'), '状态栏入口文案为「法律声明」')
    await statusEntry.click()
    await dialog.waitFor({ state: 'visible', timeout: 15000 })
    expect(await dialog.isVisible(), '收起后点状态栏入口仍能打开法律声明')
    await dialog.locator('.bio-dialog-close').click()
    await waitUntil(async () => (await dialog.count()) === 0, '标题栏关闭按钮可关闭', 10000)
    expect(true, '对话框标题栏关闭按钮可用')
    await page.screenshot({ path: resolve(HERE, 'p225-03-collapsed.png') })
    note('截图 p225-03-collapsed.png')

    // 刷新：收起状态仍在，入口仍可打开。
    await page.reload({ waitUntil: 'load' })
    await banner.waitFor({ state: 'attached', timeout: 30000 })
    expect(await banner.isHidden(), '刷新后常驻条仍隐藏（localStorage 生效）')
    const statusEntryAfterReload = page.locator('[data-command="bio.legal.notice"]')
    await statusEntryAfterReload.waitFor({ state: 'visible', timeout: 30000 })
    expect(await statusEntryAfterReload.isVisible(), '刷新后状态栏入口仍存在')
    await statusEntryAfterReload.click()
    await page.locator('[role="dialog"][data-role="legal-notice"]').waitFor({
      state: 'visible',
      timeout: 15000,
    })
    expect(
      await page.locator('[role="dialog"][data-role="legal-notice"]').isVisible(),
      '刷新后入口仍可打开法律声明',
    )
    await page.keyboard.press('Escape')
    await waitUntil(
      async () => (await page.locator('[data-role="legal-notice"]').count()) === 0,
      '刷新后 Esc 关闭',
      10000,
    )
    expect(
      (await page.locator('[data-role="legal-notice"]').count()) === 0,
      '刷新后 Esc 可关闭对话框',
    )

    // 清掉存储再刷新：常驻条恢复（证明"收起"不是一次性消失）。
    await page.evaluate((key) => localStorage.removeItem(key), LEGAL_STORAGE_KEY)
    await page.reload({ waitUntil: 'load' })
    await banner.waitFor({ state: 'visible', timeout: 30000 })
    expect(await banner.isVisible(), '清掉存储后刷新常驻条恢复')
    expect(
      await page.evaluate(() => document.getElementById('root')?.classList.contains('bio-has-legal-notice') === true),
      '恢复后重新启用 toast 抬升标记',
    )
    await page.screenshot({ path: resolve(HERE, 'p225-04-restored.png') })
    note('截图 p225-04-restored.png')

    /* ───────── ⑦ AI 抽屉合规提示 ───────── */
    await page.waitForSelector('.bio-ai-input', { state: 'visible', timeout: 180000 })
    // Ctrl+L 是 AI 面板自己的"展开抽屉并聚焦"快捷键（不触发浏览器地址栏）。
    await page.keyboard.press('Control+l')
    const aiNote = page.locator('[data-role="ai-legal-note"]')
    await aiNote.waitFor({ state: 'visible', timeout: 15000 })
    const aiNoteText = await aiNote.innerText()
    expect(aiNoteText.includes('AI 输出可能错误'), 'AI 抽屉含「AI 输出可能错误」', aiNoteText)
    expect(aiNoteText.includes('需人工复核'), 'AI 抽屉含「需人工复核」', aiNoteText)
    expect(aiNoteText.includes('模型提供方'), 'AI 抽屉含「对话会发送给模型提供方」', aiNoteText)
    expect(await page.locator('.bio-ai-input').isVisible(), 'AI 输入框仍可见（不改变发送流程）')
    expect((await page.locator('.bio-ai-input').isEnabled()), 'AI 输入框仍可用')
    expect((await page.locator('.bio-ai-send-btn').count()) === 1, 'AI 发送按钮仍存在')
    await page.screenshot({ path: resolve(HERE, 'p225-05-ai-note.png') })
    note('截图 p225-05-ai-note.png')
    // 收起抽屉，避免遮住后续功能区操作。
    await page.keyboard.press('Escape')
    await waitUntil(
      async () => (await page.locator('.bio-ai-drawer').isHidden()) === true,
      'AI 抽屉收起',
      10000,
    )
    expect(await page.locator('.bio-ai-drawer').isHidden(), 'Esc 收起 AI 抽屉')

    /* ───────── ⑧ 导出成功提示 ───────── */
    await page.waitForSelector('.bio-geo-panel', { state: 'visible', timeout: 180000 })
    await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
    const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
    const objectCount = async () => (await geoState()).document.objects.length
    expect((await objectCount()) === 0, '导出前几何文档为空')

    // 真实界面创建一个点：同时证明常驻条不挡功能区/对话框。
    await clickRibbonCommand(page, 'cad3d.geo.point')
    const pointDialog = page.locator('[data-geo-dialog="point"]')
    await pointDialog.waitFor({ state: 'visible', timeout: 30000 })
    await page.locator('[data-geo-dialog="point"] [data-geo-axis="x"]').fill('1')
    await page.locator('[data-geo-dialog="point"] [data-geo-axis="y"]').fill('2')
    await page.locator('[data-geo-dialog="point"] [data-geo-axis="z"]').fill('0')
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
    await pointDialog.waitFor({ state: 'detached', timeout: 30000 })
    await waitUntil(async () => (await objectCount()) === 1, '界面创建 1 个点', 15000)
    expect((await objectCount()) === 1, '常驻条显示时仍能正常创建对象')

    const downloadPromise = page.waitForEvent('download', { timeout: 30000 })
    await clickRibbonCommand(page, 'cad3d.geo.export-3dm')
    const download = await downloadPromise
    expect(download.suggestedFilename() === 'model.3dm', '3dm 导出触发下载', download.suggestedFilename())
    const exportToast = await waitUntil(
      async () => {
        const texts = await page.locator('.bio-toast').allInnerTexts()
        return texts.find((text) => text.includes('已导出 3dm')) ?? null
      },
      '导出成功 toast 出现',
      15000,
    )
    expect(typeof exportToast === 'string' && exportToast.includes('不用于施工'), '导出 toast 含「不用于施工」', String(exportToast))
    expect(
      typeof exportToast === 'string' && exportToast.includes('注册工程师复核'),
      '导出 toast 含「注册工程师复核」',
      String(exportToast),
    )
    await page.screenshot({ path: resolve(HERE, 'p225-06-export-toast.png') })
    note('截图 p225-06-export-toast.png')
    expect((await objectCount()) === 1, '导出不改变几何文档（只读）')

    /* ───────── ⑨ 控制台 / 原生对话框 ───────── */
    expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
    const unexpectedConsole = consoleErrors.filter(
      (entry) =>
        !/Failed to load resource/.test(entry.text) &&
        !/status of (503|409)/i.test(entry.text),
    )
    expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole))
    expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
  } finally {
    server.kill('SIGTERM')
    await wait(400)
    if (server.exitCode === null) server.kill('SIGKILL')
  }
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error)
  note(`FATAL ${fatal}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed + (fatal === null ? 0 : 1)
const summary = [
  '# P225 免责声明与合规提示真机验收日志',
  '',
  `- 端口 ${PORT}；数据 ${DATA_DIR}；工作区 ${WORKSPACE_DIR}`,
  `- 检查项：${passed}/${checks.length} PASS；FAIL ${failed}`,
  fatal === null ? '- 运行：完成' : `- 运行：异常 ${fatal instanceof Error ? fatal.message : String(fatal)}`,
  '',
  ...log,
]
writeFileSync(LOG_PATH, `${summary.join('\n')}\n`)
console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} ${passed} / ${checks.length}`)
if (fatal !== null) console.error(fatal)
process.exit(failed === 0 ? 0 : 1)
