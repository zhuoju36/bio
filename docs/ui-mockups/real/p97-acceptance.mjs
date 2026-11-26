/**
 * P97 真机验收：设计系统 P1a 的 UI-kit 预览页。
 *
 * 用法（仓库根目录；脚本自起静态服务，端口 5197）：
 *
 *   node docs/ui-mockups/real/p97-acceptance.mjs
 *
 * 为什么自己起一个**很小的静态服务**而不是 `pnpm demo:web`：本页的边界是
 * "不依赖 profile/服务端"，只 import `/vendor/bio-ui/index.js`（构建产物）。
 * 小服务把 `public/` 与三个 dist 目录按产品服务端的同一套路径下发
 * （`/vendor/bio-ui`、`/vendor/bio-core`、`/vendor/bio-i18n`），页面代码与
 * 产品里完全一致；产品演示服务下 `http://127.0.0.1:5199/ui-kit.html` 也同源可用
 * （server.ts 的静态分支会把 `/ui-kit.html` 落到 public/）。
 *
 * 验收点：
 *  1. 页面加载、console 0 error、0 pageerror、0 个 4xx/5xx；
 *  2. token 真的注入了（--bio-bg/--bio-accent/--bio-control-md 非空且等于 P0 值）；
 *  3. 按钮：点击有回调；disabled / loading 时点击不回调；loading 结束后恢复；
 *  4. 输入：文本 input/change 回调；密码 reveal 真的把 type 在 password/text 间切换；
 *  5. 校验态：Field error + TextInput invalid 可切换（hidden 与 aria-invalid 同步）；
 *  6. Select / Checkbox / Switch / Card 操作 / Toolbar / 组合示例全部可交互；
 *  7. 键盘焦点：focus-visible 目标可聚焦（截图 p97-01 显示焦点环）；
 *  8. 4 张 1440×900 截图（buttons / fields / cards / composed）。
 *
 * 截图：p97-01-ui-kit-buttons.png、p97-02-ui-kit-fields.png、
 *       p97-03-ui-kit-cards-chips.png、p97-04-ui-kit-dark.png
 * 证据：p97-verify-log.txt
 */
import { createServer } from 'node:http'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, dirname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const PUBLIC_DIR = resolve(REPO, 'examples/bio-demo-web/public')
const VENDOR_DIRS = {
  '/vendor/bio-ui/': resolve(REPO, 'packages/bio-ui/dist'),
  '/vendor/bio-core/': resolve(REPO, 'packages/bio-core/dist'),
  '/vendor/bio-i18n/': resolve(REPO, 'packages/bio-i18n/dist'),
}
const PORT = Number(process.env.BIO_P97_PORT ?? 5197)
const BASE = `http://127.0.0.1:${PORT}`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const LOG_PATH = resolve(HERE, 'p97-verify-log.txt')
const SHOTS = {
  buttons: resolve(HERE, 'p97-01-ui-kit-buttons.png'),
  fields: resolve(HERE, 'p97-02-ui-kit-fields.png'),
  cards: resolve(HERE, 'p97-03-ui-kit-cards-chips.png'),
  composed: resolve(HERE, 'p97-04-ui-kit-dark.png'),
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
}

const lines = []
const failures = []
let checks = 0

function check(name, condition, detail) {
  checks += 1
  if (condition) {
    lines.push(`PASS ${name}${detail === undefined ? '' : ` · ${detail}`}`)
    return
  }
  failures.push(`${name}${detail === undefined ? '' : ` · ${detail}`}`)
  lines.push(`FAIL ${name}${detail === undefined ? '' : ` · ${detail}`}`)
}

/** 安全解析：只允许 public/ 与已登记的 vendor 前缀，拒绝 `..`。 */
function resolveRequest(pathname) {
  for (const [prefix, directory] of Object.entries(VENDOR_DIRS)) {
    if (!pathname.startsWith(prefix)) continue
    const name = normalize(pathname.slice(prefix.length))
    if (name.includes('..')) return null
    return join(directory, name)
  }
  const name = normalize(pathname === '/' ? 'index.html' : pathname.slice(1))
  if (name.includes('..')) return null
  return join(PUBLIC_DIR, name)
}

function startServer() {
  const server = createServer((request, response) => {
    const pathname = (request.url ?? '/').split('?')[0] ?? '/'
    const filePath = resolveRequest(pathname)
    if (filePath === null) {
      response.writeHead(403).end('forbidden')
      return
    }
    try {
      const body = readFileSync(filePath)
      response.writeHead(200, {
        'content-type': MIME[extname(filePath)] ?? 'application/octet-stream',
        'cache-control': 'no-store',
      })
      response.end(body)
    } catch {
      response.writeHead(404).end('not found')
    }
  })
  return new Promise((resolveServer) => {
    server.listen(PORT, '127.0.0.1', () => resolveServer(server))
  })
}

async function scrollTo(page, id) {
  await page.evaluate((targetId) => {
    const element = document.getElementById(targetId)
    if (element !== null) element.scrollIntoView({ block: 'start' })
  }, id)
  await page.waitForTimeout(120)
}

function shotSize(path) {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}

/**
 * 用 Tab 焦点导航到指定 id。
 *
 * 直接 `element.focus()` 在 Chromium 里**不保证**触发 `:focus-visible`
 * （取决于最近一次交互是键盘还是鼠标）；验收要看的正是键盘焦点环，
 * 所以从文档开头按 Tab 走过去，而不是脚本聚焦。
 */
async function focusByKeyboard(page, id) {
  await page.evaluate(() => document.activeElement?.blur())
  for (let index = 0; index < 80; index += 1) {
    await page.keyboard.press('Tab')
    const active = await page.evaluate(() => document.activeElement?.id ?? '')
    if (active === id) return true
  }
  return false
}

async function main() {
  const server = await startServer()
  const browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  })
  const page = await context.newPage()

  const consoleErrors = []
  const pageErrors = []
  const badResponses = []
  const failedRequests = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('response', (response) => {
    if (response.status() >= 400) badResponses.push(`${response.status()} ${response.url()}`)
  })
  page.on('requestfailed', (request) => {
    failedRequests.push(`${request.url()} · ${request.failure()?.errorText ?? 'failed'}`)
  })

  try {
    await page.goto(`${BASE}/ui-kit.html`, { waitUntil: 'load' })
    await page.waitForFunction(() => typeof window.__BIO_UI_KIT__ === 'object')
    await page.waitForSelector('#kit-root .bio-ui-kit-block')

    check('页面加载：标题', (await page.title()).includes('UI-kit'))
    check(
      '页面加载：5 个区块',
      (await page.locator('#kit-root .bio-ui-kit-block').count()) === 5,
    )

    /* ── token ─────────────────────────────────────────────── */
    const tokens = await page.evaluate(() => window.__BIO_UI_KIT__.tokenVariables())
    check('token 注入：--bio-bg', tokens.bg === '#10151c', tokens.bg)
    check('token 注入：--bio-accent', tokens.accent === '#4cc2ff', tokens.accent)
    check('token 注入：--bio-control-md', tokens.controlMd === '30px', tokens.controlMd)

    const logCount = () => page.evaluate(() => window.__BIO_UI_KIT__.logCount())
    const before = await logCount()
    check('交互日志：初始 1 条（页面就绪）', before === 1, String(before))

    /* ── 截图（先拍初始状态：错误/禁用/未选等都在） ─────────── */
    await scrollTo(page, 'buttons')
    const reached = await focusByKeyboard(page, 'kit-focus-target')
    check('键盘焦点：Tab 可到达 focus 目标', reached)
    await page.locator('#kit-hover-target').hover()
    await page.screenshot({ path: SHOTS.buttons })
    check('截图：p97-01 buttons', shotSize(SHOTS.buttons) > 10000, `${shotSize(SHOTS.buttons)} B`)

    const focused = await page.evaluate(() => document.activeElement?.id ?? '')
    check('键盘焦点：focus 目标是当前元素', focused === 'kit-focus-target', focused)
    const focusRing = await page.evaluate(() => {
      const element = document.getElementById('kit-focus-target')
      return element === null ? '' : getComputedStyle(element).boxShadow
    })
    check('focus-visible：焦点环来自 token', focusRing.includes('rgba(76, 194, 255'), focusRing)

    await scrollTo(page, 'fields')
    await page.locator('#fields input[type="text"]').first().focus()
    await page.screenshot({ path: SHOTS.fields })
    check('截图：p97-02 fields', shotSize(SHOTS.fields) > 10000, `${shotSize(SHOTS.fields)} B`)

    await scrollTo(page, 'cards')
    await page.screenshot({ path: SHOTS.cards })
    check('截图：p97-03 cards/chips', shotSize(SHOTS.cards) > 10000, `${shotSize(SHOTS.cards)} B`)

    await scrollTo(page, 'composed')
    await page.screenshot({ path: SHOTS.composed })
    check('截图：p97-04 dark composed', shotSize(SHOTS.composed) > 10000, `${shotSize(SHOTS.composed)} B`)

    /* ── Button 行为 ───────────────────────────────────────── */
    await page.locator('#buttons .bio-ui-btn--primary').first().click()
    check('Button：点击触发回调', (await logCount()) === before + 1)

    const disabled = page.getByRole('button', { name: '禁用', exact: true })
    await disabled.dispatchEvent('click')
    check('Button：disabled 不触发', (await logCount()) === before + 1, '日志未增加')
    check('Button：disabled 属性存在', await disabled.isDisabled())

    const loadingStatic = page.getByRole('button', { name: '求解中…', exact: true })
    await loadingStatic.dispatchEvent('click')
    check('Button：loading 不触发', (await logCount()) === before + 1)
    check(
      'Button：loading 带 aria-busy',
      (await loadingStatic.getAttribute('aria-busy')) === 'true',
    )

    const interactive = page.getByRole('button', { name: '模拟加载 1.2s', exact: true })
    await interactive.click()
    check('Button：点击后进入 loading', await interactive.isDisabled())
    await page.waitForTimeout(1500)
    check('Button：loading 结束后恢复', await interactive.isEnabled())

    await page.getByRole('button', { name: '新建项目', exact: true }).click()
    check('Button：icon + label 可点', (await logCount()) === before + 4)

    await page.getByRole('button', { name: '打开设置', exact: true }).click()
    check('IconButton：aria-label 可定位并点击', (await logCount()) === before + 5)

    /* ── TextInput ─────────────────────────────────────────── */
    const textInput = page.locator('#fields input[type="text"]').first()
    await textInput.fill('门式刚架测试')
    check('TextInput：input 回调', (await logCount()) === before + 6)
    await textInput.press('Tab')
    check('TextInput：change 回调（失焦）', (await logCount()) === before + 7)

    // 用容器选择器而不是 input[type=password]：点击"显示"后属性会变成 text，
    // 若按属性定位，第二次 getAttribute 就找不到元素了（locator 每次重新解析）。
    const password = page.locator('#fields .bio-ui-input.has-reveal input').first()
    check('TextInput：password 初始 type', (await password.getAttribute('type')) === 'password')
    const reveal = page.locator('#fields .bio-ui-input-reveal').first()
    await reveal.click()
    check('TextInput：reveal → text', (await password.getAttribute('type')) === 'text')
    await reveal.click()
    check('TextInput：reveal → password', (await password.getAttribute('type')) === 'password')

    /* ── 校验态 ────────────────────────────────────────────── */
    const numberInput = page.locator('#fields input[type="number"]').first()
    check('TextInput：invalid aria-invalid', (await numberInput.getAttribute('aria-invalid')) === 'true')
    // 字段顺序：文本 / 密码 / 数字（第三个面板）。按"第一个 error 元素"定位会落在
    // 项目名称字段的隐藏 error 上，必须按面板定位才能验证数字字段的错误态。
    const errorNode = page
      .locator('#fields .bio-ui-kit-panel')
      .nth(2)
      .locator('.bio-ui-field-error')
    check('Field：error 初始可见', (await errorNode.evaluate((node) => node.hidden)) === false)
    await page.getByRole('button', { name: '切换校验态', exact: true }).click()
    check('Field：error 可隐藏', (await errorNode.evaluate((node) => node.hidden)) === true)
    check('TextInput：invalid 可清除', (await numberInput.getAttribute('aria-invalid')) === null)
    await page.getByRole('button', { name: '切换校验态', exact: true }).click()
    check('Field：error 可恢复', (await errorNode.evaluate((node) => node.hidden)) === false)

    /* ── Select / Checkbox / Switch ───────────────────────── */
    await page.locator('#fields select').selectOption('c40')
    const materialChip = page.locator('#fields .bio-ui-chip--info').first()
    check('Select：change 更新 chip', (await materialChip.textContent())?.includes('已选 C40'))
    check('Select：disabled option 存在', (await page.locator('#fields select option:disabled').count()) >= 1)

    const checkbox = page.locator('#fields input[type="checkbox"]').first()
    check('Checkbox：初始选中', await checkbox.isChecked())
    await checkbox.uncheck()
    check('Checkbox：可取消勾选', !(await checkbox.isChecked()))

    const fieldSwitch = page.locator('#fields button[role="switch"]').first()
    check('Switch：初始 aria-checked=false', (await fieldSwitch.getAttribute('aria-checked')) === 'false')
    await fieldSwitch.click()
    check('Switch：点击后 aria-checked=true', (await fieldSwitch.getAttribute('aria-checked')) === 'true')

    /* ── Card / Toolbar / 组合示例 ────────────────────────── */
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    check('Card：actions 按钮可点', (await logCount()) >= before + 12)

    await page.getByRole('button', { name: '新建', exact: true }).click()
    check('Toolbar：命令按钮可点', (await logCount()) >= before + 13)

    await page.getByRole('button', { name: '开始求解', exact: true }).click()
    // 同样按"第一个 chip"定位而不是 `.bio-ui-chip--info`：重置会把 tone 换回 ok，
    // 按 tone 类名定位的 locator 第二次就匹配不到了。
    const composedStatus = page.locator('#composed .bio-ui-chip').first()
    check('组合示例：状态 chip 更新', (await composedStatus.textContent())?.includes('求解中'))
    await page.getByRole('button', { name: '重置', exact: true }).click()
    check('组合示例：重置恢复', (await composedStatus.textContent())?.includes('配置已就绪'))

    /* ── 控制台 / 网络 ─────────────────────────────────────── */
    check('控制台：0 error', consoleErrors.length === 0, consoleErrors.join(' | '))
    check('页面：0 pageerror', pageErrors.length === 0, pageErrors.join(' | '))
    check('网络：0 个 4xx/5xx', badResponses.length === 0, badResponses.join(' | '))
    check('网络：0 个失败请求', failedRequests.length === 0, failedRequests.join(' | '))

    lines.push('')
    lines.push(`结果：${checks - failures.length} / ${checks} 通过`)
    if (failures.length > 0) {
      lines.push('失败项：')
      for (const failure of failures) lines.push(`  - ${failure}`)
    }
    writeFileSync(LOG_PATH, `${lines.join('\n')}\n`)
    console.log(lines.join('\n'))
    if (failures.length > 0) process.exitCode = 1
  } catch (error) {
    console.log('CONSOLE ERRORS:', consoleErrors)
    console.log('PAGE ERRORS:', pageErrors)
    console.log('BAD RESPONSES:', badResponses)
    console.log('FAILED REQUESTS:', failedRequests)
    throw error
  } finally {
    await context.close()
    await browser.close()
    await new Promise((resolveClose) => server.close(resolveClose))
  }
}

await main()
