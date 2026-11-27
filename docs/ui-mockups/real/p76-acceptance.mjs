/**
 * P76 真机验收：AI 助手设置的用户反馈 / UX（secret 不回显 + 测试连接 + 面板即时同步）。
 *
 * 用法（先在本 worktree 起演示服务；端口用环境变量指定）：
 *
 *   FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
 *     PORT=5187 BIO_DATA_DIR=/tmp/p76-bio-data node examples/bio-demo-web/server.ts
 *   BIO_DEMO_URL=http://127.0.0.1:5187/ node docs/ui-mockups/real/p76-acceptance.mjs
 *
 * 断言（与任务验收一一对应）：
 *  1. `/api/settings` 不再回传 apiKey 明文：返回体不含假 key，value 为空，
 *     `secrets.apiKey` 表达"已配置"；重新打开设置页时密码框为空、占位「已配置」；
 *  2. 保存假 key 后，AI 分区状态条**立刻**显示「已保存 · 服务端已读到 API Key
 *     （DeepSeek · deepseek-flash）」；
 *  3. 「测试连接」真的打 `POST /api/ai/verify`（服务端 GET /models）：
 *     假 key → 显示真实失败（HTTP 401），红色，不伪造成功；
 *  4. 清空 key 后状态条变「未检测到 API Key」；
 *  5. AI 面板**不刷新页面**从 `DeepSeek · deepseek-flash` 变回「未配置 API Key」，
 *     并通过窗口标记证明没有发生页面重载；
 *  6. 全程控制台 0 错误。
 *
 * 截图：p76-01-ai-settings-status.png、p76-02-ai-test-fail.png、p76-03-ai-panel-sync.png。
 *
 * 说明：假 key `sk-p76-dummy-not-used` 只用于让 configured=true 并触发一次真实的
 * `GET https://api.deepseek.com/models` 鉴权失败（401）；**不调用任何真实 LLM**，
 * 不伪造成功响应。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5187/'
const API = BASE.replace(/\/+$/, '')
const DUMMY_KEY = 'sk-p76-dummy-not-used'

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const context = await browser.newContext({
  viewport: { width: 1600, height: 1100 },
  deviceScaleFactor: 2,
})
const page = await context.newPage()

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

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

async function waitFor(read, predicate, label, timeout = 20000) {
  const deadline = Date.now() + timeout
  let last = null
  while (Date.now() < deadline) {
    last = await read()
    if (predicate(last)) return last
    await sleep(150)
  }
  throw new Error(`等待超时：${label}；最后一次 ${JSON.stringify(last)}`)
}

/** 直接 curl `/api/ai/status`（服务端事实，不依赖页面）。 */
function curlStatus() {
  const output = execFileSync('curl', ['-sS', `${API}/api/ai/status`], { encoding: 'utf8' }).trim()
  note(`CURL /api/ai/status → ${output}`)
  return JSON.parse(output)
}

/** 设置页字段：按可见 label 找所在的 `.bio-config-field` 下标。 */
async function fieldIndex(label) {
  const index = await page.evaluate((wanted) => {
    const fields = [...document.querySelectorAll('.bio-config-field')]
    return fields.findIndex(
      (field) => field.querySelector('.bio-config-label > span')?.textContent?.trim() === wanted,
    )
  }, label)
  if (index < 0) throw new Error(`设置页找不到字段「${label}」`)
  return index
}

async function fieldSnapshot(target, label) {
  const index = await target.evaluate((wanted) => {
    const fields = [...document.querySelectorAll('.bio-config-field')]
    return fields.findIndex(
      (field) => field.querySelector('.bio-config-label > span')?.textContent?.trim() === wanted,
    )
  }, label)
  if (index < 0) throw new Error(`设置页找不到字段「${label}」`)
  return target.evaluate((fieldIndex2) => {
    const field = document.querySelectorAll('.bio-config-field')[fieldIndex2]
    const control = field?.querySelector('select, input')
    return {
      tag: control?.tagName ?? null,
      type: control?.getAttribute('type') ?? null,
      value: control?.value ?? null,
      placeholder: control?.placeholder ?? null,
      hint: field?.querySelector('.bio-config-hint')?.textContent?.trim() ?? '',
    }
  }, index)
}

async function setText(label, value) {
  const index = await fieldIndex(label)
  const input = page.locator('.bio-config-field').nth(index).locator('input')
  await input.fill(value)
  await input.press('Tab')
  await sleep(900)
  const error = await page.evaluate(
    () => document.querySelector('.bio-config-status.is-error')?.textContent ?? null,
  )
  if (error !== null) throw new Error(`保存「${label}」失败：${error}`)
}

async function openAiSettings(target = page) {
  await target.goto(`${BASE}?settings=1`, { waitUntil: 'load', timeout: 60000 })
  await target.waitForSelector('.bio-settings.is-open', { timeout: 30000 })
  const nav = target.locator('.bio-settings-nav-item', { hasText: 'AI 助手' }).first()
  await nav.waitFor({ state: 'visible', timeout: 30000 })
  await nav.click()
  await target.waitForSelector('.bio-config-field', { timeout: 30000 })
  await target.waitForTimeout(400)
}

const aiStatusBar = () =>
  page.evaluate(() => {
    const node = document.querySelector('[data-role="ai-settings-status"]')
    return node === null
      ? null
      : {
          text: node.textContent?.trim() ?? '',
          className: node.className,
          color: getComputedStyle(node).color,
        }
  })

const aiTestButton = () =>
  page.evaluate(() => {
    const node = document.querySelector('[data-role="ai-test-connection"]')
    return node === null
      ? null
      : { text: node.textContent?.trim() ?? '', disabled: node.disabled === true, title: node.title }
  })

const aiTestDetail = () =>
  page.evaluate(() => {
    const node = document.querySelector('[data-role="ai-test-detail"]')
    return node === null
      ? null
      : { text: node.textContent?.trim() ?? '', className: node.className }
  })

const panelLabel = () =>
  page.evaluate(() => document.querySelector('.bio-ai-model')?.textContent?.trim() ?? null)

/* ───────────────────────── 1. 打开设置：初始「未配置」 ───────────────────────── */

await openAiSettings()
// 标记：页面若被刷新，这个变量会消失（后面用它证明"面板没有刷新页面就同步了"）
await page.evaluate(() => {
  window.__p76NoReload = true
})

const initialStatus = await waitFor(
  aiStatusBar,
  (bar) => bar !== null && bar.text.includes('未检测到 API Key'),
  '初始状态条显示未检测到 API Key',
)
expect(
  initialStatus.text.includes('未检测到 API Key'),
  '初始状态条如实体察服务端（未检测到 API Key）',
  initialStatus.text,
)
expect(
  initialStatus.text.includes('DEEPSEEK_API_KEY'),
  '未配置提示给出可操作的环境变量名',
  initialStatus.text,
)

const initialKey = await fieldSnapshot(page, 'API Key')
expect(initialKey.tag === 'INPUT', '「API Key」存在且是输入框', initialKey.tag ?? '缺失')
expect(initialKey.type === 'password', '「API Key」渲染成密码框（不回显）', initialKey.type ?? '缺失')
expect(initialKey.value === '', '初始 API Key 输入框为空（服务端不回传明文）', String(initialKey.value))
expect(initialKey.placeholder === '未配置', '未配置时占位「未配置」', initialKey.placeholder ?? '')
expect(initialKey.hint.includes('DEEPSEEK_API_KEY'), 'API Key 字段保留环境变量说明', initialKey.hint)

const initialButton = await aiTestButton()
expect(initialButton !== null, '配置分区底部有「测试连接」按钮')
expect(initialButton?.text === '测试连接', '按钮文案是「测试连接」', initialButton?.text ?? '')
expect(initialButton?.disabled === true, '未配置时按钮禁用（不给假按钮）')
expect(
  (initialButton?.title ?? '').includes('未配置 API Key'),
  '禁用按钮的 tooltip 说明为什么不能测',
  initialButton?.title ?? '',
)

const initialPanel = await panelLabel()
expect(
  (initialPanel ?? '').includes('未配置 API Key'),
  'AI 面板初始如实显示「未配置 API Key」',
  initialPanel ?? '',
)

const statusBefore = curlStatus()
expect(statusBefore.configured === false, 'curl：初始 configured=false')

/* ───────────────────────── 2. 保存假 key：状态条立刻变「已保存 · 已读到」 ───────────────────────── */

await setText('API Key', DUMMY_KEY)

const savedStatus = await waitFor(
  aiStatusBar,
  (bar) => bar !== null && bar.text.includes('已保存 · 服务端已读到 API Key'),
  '保存后状态条显示「已保存 · 服务端已读到 API Key」',
)
expect(
  savedStatus.text.includes('已保存 · 服务端已读到 API Key（DeepSeek · deepseek-flash）'),
  '状态条文案带服务商与模型',
  savedStatus.text,
)
expect(savedStatus.className.includes('is-ok'), '已配置状态条是成功色', savedStatus.className)
expect(savedStatus.text.includes(DUMMY_KEY) === false, '状态条不含 key 明文')

const savedButton = await aiTestButton()
expect(savedButton?.disabled === false, '已配置后「测试连接」可点', JSON.stringify(savedButton))

const statusAfterSave = curlStatus()
expect(
  statusAfterSave.configured === true,
  'curl：保存后 configured=true（服务端真的读到了）',
)

// 面板已被 bio:settings-changed 唤醒（设置抽屉还开着，面板在背后同步）
const syncedPanel = await waitFor(
  panelLabel,
  (text) => text === 'DeepSeek · deepseek-flash',
  '保存后面板即时显示 DeepSeek · deepseek-flash',
)
expect(syncedPanel === 'DeepSeek · deepseek-flash', '保存后面板即时同步（无需刷新）', syncedPanel ?? '')

// 滚动到 AI 分区底部，让状态条 + 按钮进画面
await page.evaluate(() => {
  const body = document.querySelector('.bio-settings-body')
  if (body !== null) body.scrollTop = body.scrollHeight
})
await sleep(200)
await page.screenshot({ path: resolve(SHOT, 'p76-01-ai-settings-status.png') })
note('SHOT p76-01-ai-settings-status.png')

/* ───────────────────────── 3. `/api/settings` 不回显明文 ───────────────────────── */

const settingsProbe = await page.evaluate(async () => {
  const response = await fetch('/api/settings')
  const text = await response.text()
  const payload = JSON.parse(text)
  const entry = payload.entries.find((candidate) => candidate.ns === 'bio-plugin-ai')
  return {
    text,
    value: entry?.value ?? null,
    secrets: entry?.secrets ?? null,
    user: entry?.user ?? null,
  }
})
expect(
  settingsProbe.text.includes(DUMMY_KEY) === false,
  '/api/settings 返回体不含假 key 明文',
  settingsProbe.text.includes(DUMMY_KEY) ? '发现明文！' : '未发现',
)
expect(settingsProbe.value?.apiKey === '', 'API 视图里 value.apiKey 是空串', JSON.stringify(settingsProbe.value))
expect(settingsProbe.secrets?.apiKey === true, 'API 视图用 secrets.apiKey=true 表达已配置', JSON.stringify(settingsProbe.secrets))
expect(settingsProbe.user?.apiKey === '', 'user 层保留覆盖标记但值被抹掉', JSON.stringify(settingsProbe.user))

// 另开一个标签页（全新表单，不碰主页面正在编辑的输入框）验证"不回显"
const fresh = await context.newPage()
try {
  await openAiSettings(fresh)
  const freshKey = await fieldSnapshot(fresh, 'API Key')
  expect(freshKey.value === '', '重新打开设置页：密码框为空（不回显明文）', String(freshKey.value))
  expect(
    freshKey.placeholder === '已配置（不显示；输入新值可替换）',
    '重新打开设置页：占位说明「已配置（不显示；输入新值可替换）」',
    freshKey.placeholder ?? '',
  )
} finally {
  await fresh.close()
}

/* ───────────────────────── 4. 测试连接：真实 401 失败 ───────────────────────── */

await page.locator('[data-role="ai-test-connection"]').click()
const failedDetail = await waitFor(
  aiTestDetail,
  (detail) => detail !== null && detail.text.includes('连接失败'),
  '点击测试连接后显示真实失败',
  30000,
)
expect(failedDetail.text.startsWith('连接失败'), '测试结论不是假成功，而是「连接失败」', failedDetail.text)
expect(failedDetail.text.includes('401'), '失败原因来自服务端真实 HTTP 401', failedDetail.text)
expect(failedDetail.text.includes('API Key 无效'), '失败原因可操作（API Key 无效）', failedDetail.text)
expect(failedDetail.className.includes('is-error'), '失败结论是红色', failedDetail.className)

const buttonAfterTest = await waitFor(
  aiTestButton,
  (button) => button !== null && button.text === '测试连接' && button.disabled === false,
  '测试结束后按钮恢复可点',
)
expect(buttonAfterTest?.text === '测试连接', '测试结束后按钮文案恢复')

await page.evaluate(() => {
  const body = document.querySelector('.bio-settings-body')
  if (body !== null) body.scrollTop = body.scrollHeight
})
await sleep(200)
await page.screenshot({ path: resolve(SHOT, 'p76-02-ai-test-fail.png') })
note('SHOT p76-02-ai-test-fail.png')

/* ───────────────────────── 5. 清空 key：状态条 + 面板同步 ───────────────────────── */

await setText('API Key', '')

const clearedStatus = await waitFor(
  aiStatusBar,
  (bar) => bar !== null && bar.text.includes('未检测到 API Key'),
  '清空 key 后状态条变「未检测到 API Key」',
)
expect(clearedStatus.text.includes('已保存 · 未检测到 API Key'), '清空后状态条带「已保存 · 」前缀', clearedStatus.text)
expect(clearedStatus.className.includes('is-ok') === false, '未配置状态条不再是成功色', clearedStatus.className)
expect(
  clearedStatus.color === 'rgb(255, 180, 84)',
  '未配置状态条用警告色（--bio-warn）',
  clearedStatus.color,
)

const statusAfterClear = curlStatus()
expect(statusAfterClear.configured === false, 'curl：清空后 configured=false')

const clearedPanel = await waitFor(
  panelLabel,
  (text) => (text ?? '').includes('未配置 API Key'),
  '清空后面板变回「未配置 API Key」',
)
expect((clearedPanel ?? '').includes('未配置 API Key'), '面板变回未配置', clearedPanel ?? '')

const noReload = await page.evaluate(() => window.__p76NoReload === true)
expect(noReload, '全程没有发生页面刷新（面板是自己同步的）')

// 关掉设置抽屉，展开 AI 抽屉拍第三张图
await page.locator('.bio-settings-close').click()
await page.waitForSelector('.bio-settings.is-open', { state: 'detached', timeout: 10000 }).catch(() => {})
await page.keyboard.press('Control+l')
await page.waitForSelector('.bio-ai-drawer:not(.is-hidden)', { timeout: 10000 })
await sleep(300)
const finalLabel = await panelLabel()
expect(finalLabel === '未配置 API Key（设置 → AI 助手）', '面板正文给出可操作提示（设置 → AI 助手）', finalLabel ?? '')
await page.screenshot({ path: resolve(SHOT, 'p76-03-ai-panel-sync.png') })
note('SHOT p76-03-ai-panel-sync.png')

/* ───────────────────────── 6. 控制台 ───────────────────────── */

expect(consoleErrors.length === 0, '控制台 0 错误', consoleErrors.join(' | ').slice(0, 500))

const failed = checks.filter((check) => !check.pass)
note('')
note(`TOTAL ${checks.length} / PASS ${checks.length - failed.length} / FAIL ${failed.length}`)
if (consoleErrors.length > 0) note(`CONSOLE ERRORS: ${JSON.stringify(consoleErrors)}`)

await browser.close()
process.exitCode = failed.length === 0 ? 0 : 1
