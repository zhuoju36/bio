/**
 * P73 真机验收：AI 插件 LLM provider 设置（DeepSeek / Kimi）。
 *
 * 用法（先在本 worktree 起演示服务，端口 5173）：
 *
 *   FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
 *     PORT=5173 BIO_DATA_DIR=/tmp/p73-bio-data node examples/bio-demo-web/server.ts
 *   BIO_DEMO_URL=http://127.0.0.1:5173/ node docs/ui-mockups/real/p73-acceptance.mjs
 *
 * 断言（与任务验收一一对应）：
 *  1. 设置页能看到「服务商」下拉（deepseek / kimi）与 baseUrl / model / apiKey
 *     三个字段；后三者默认空串且各自有说明；
 *  2. 存盘后 `/api/ai/status` 返回 provider=deepseek、model=deepseek-flash
 *     （用 curl 断言，不只看页面）；
 *  3. 填显式 baseUrl/model 后切 provider，三个字段的值不被清空（字段独立）；
 *  4. 清空显式覆盖后，Kimi 的默认端点/模型跟着 provider 变：
 *     provider=kimi、model=kimi-k3.1-pro；
 *  5. AI 面板显示「服务商 · 模型」（先 DeepSeek，再 Kimi）；
 *  6. 全程控制台 0 错误。
 *
 * 截图：p73-ai-provider-settings.png（设置里的服务商下拉与三个字段）、
 *       p73-ai-provider-panel.png（AI 面板「DeepSeek · deepseek-flash」）。
 *
 * 说明：验收用假 API Key（`sk-p73-dummy-not-used`）只为让 `configured: true`
 * 并显示「服务商 · 模型」；**不发起任何真实 LLM 请求**，也不伪造模型响应。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5173/'
const DUMMY_KEY = 'sk-p73-dummy-not-used'

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })

const consoleErrors = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', (error) => consoleErrors.push(String(error)))
page.on('dialog', (dialog) => dialog.accept())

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 直接 curl `/api/ai/status`（任务要求用 curl 断言）。 */
function curlStatus() {
  const output = execFileSync('curl', ['-sS', `${BASE}api/ai/status`], { encoding: 'utf8' }).trim()
  note(`CURL /api/ai/status → ${output}`)
  return JSON.parse(output)
}

async function waitForStatus(predicate, label, timeout = 15000) {
  const deadline = Date.now() + timeout
  let last = null
  while (Date.now() < deadline) {
    last = curlStatus()
    if (predicate(last)) return last
    await sleep(300)
  }
  throw new Error(`等待状态超时：${label}；最后一次 ${JSON.stringify(last)}`)
}

/** 设置页字段：按可见 label 找所在的 `.bio-config-field` 下标。 */
async function fieldIndex(label) {
  const index = await page.evaluate((label) => {
    const fields = [...document.querySelectorAll('.bio-config-field')]
    return fields.findIndex(
      (field) =>
        field.querySelector('.bio-config-label > span')?.textContent?.trim() === label,
    )
  }, label)
  if (index < 0) throw new Error(`设置页找不到字段「${label}」`)
  return index
}

async function readField(label) {
  const index = await fieldIndex(label)
  return page.evaluate((index) => {
    const field = document.querySelectorAll('.bio-config-field')[index]
    const control = field?.querySelector('select, input')
    return {
      tag: control?.tagName ?? null,
      value: control?.value ?? null,
      options: control?.tagName === 'SELECT' ? [...control.options].map((option) => option.value) : null,
      hint: field?.querySelector('.bio-config-hint')?.textContent?.trim() ?? '',
    }
  }, index)
}

async function setText(label, value) {
  const index = await fieldIndex(label)
  const input = page.locator('.bio-config-field').nth(index).locator('input')
  await input.fill(value)
  await input.press('Tab')
  await sleep(700)
  const error = await page.evaluate(
    () => document.querySelector('.bio-config-status.is-error')?.textContent ?? null,
  )
  if (error !== null) throw new Error(`保存「${label}」失败：${error}`)
}

async function selectOption(label, value) {
  const index = await fieldIndex(label)
  await page.locator('.bio-config-field').nth(index).locator('select').selectOption(value)
  await sleep(700)
  const error = await page.evaluate(
    () => document.querySelector('.bio-config-status.is-error')?.textContent ?? null,
  )
  if (error !== null) throw new Error(`保存「${label}」失败：${error}`)
}

async function openAiSettings() {
  await page.goto(`${BASE}?settings=1`, { waitUntil: 'load', timeout: 60000 })
  await page.waitForSelector('.bio-settings.is-open', { timeout: 30000 })
  const nav = page.locator('.bio-settings-nav-item', { hasText: 'AI 助手' }).first()
  await nav.waitFor({ state: 'visible', timeout: 30000 })
  await nav.click()
  await page.waitForSelector('.bio-settings-section h3', { timeout: 30000 })
  await page.waitForTimeout(300)
}

async function panelModelLabel() {
  await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
  await page.waitForSelector('.bio-ai-assistant', { timeout: 30000 })
  await page.keyboard.press('Control+l')
  await page.waitForSelector('.bio-ai-drawer:not(.is-hidden)', { timeout: 10000 })
  return page.evaluate(
    () => document.querySelector('.bio-ai-model')?.textContent?.trim() ?? '',
  )
}

/* ───────────────────────── 1. 设置页契约（默认 DeepSeek） ───────────────────────── */

await openAiSettings()

const providerField = await readField('服务商')
expect(providerField.tag === 'SELECT', '「服务商」是一个下拉', providerField.tag ?? '缺失')
expect(
  JSON.stringify(providerField.options) === JSON.stringify(['deepseek', 'kimi']),
  '服务商选项为 deepseek / kimi',
  JSON.stringify(providerField.options),
)
expect(providerField.value === 'deepseek', '默认服务商是 deepseek', providerField.value ?? '')
expect(providerField.hint.includes('默认值'), '服务商有说明（默认值/覆盖）', providerField.hint)

for (const label of ['接口地址', '模型', 'API Key']) {
  const field = await readField(label)
  expect(field.tag === 'INPUT', `字段「${label}」存在且是文本输入`, field.tag ?? '缺失')
  expect(field.value === '', `字段「${label}」默认空串（由服务商预设决定）`, JSON.stringify(field.value))
  expect(field.hint !== '', `字段「${label}」有说明`, field.hint.slice(0, 80))
}

const baseUrlHint = (await readField('接口地址')).hint
expect(baseUrlHint.includes('https://api.deepseek.com'), '接口地址说明含 DeepSeek 默认')
expect(baseUrlHint.includes('https://api.moonshot.cn/v1'), '接口地址说明含 Kimi 默认')
const modelHint = (await readField('模型')).hint
expect(modelHint.includes('deepseek-flash'), '模型说明含 deepseek-flash')
expect(modelHint.includes('kimi-k3.1-pro'), '模型说明含 kimi-k3.1-pro')

await page.screenshot({ path: resolve(SHOT, 'p73-ai-provider-settings.png') })
note('SHOT p73-ai-provider-settings.png')

/* ───────────────────────── 2. 存盘后 status（DeepSeek） ───────────────────────── */

const defaultStatus = await waitForStatus(
  (status) =>
    status.provider === 'deepseek' && status.model === 'deepseek-flash' && status.configured === false,
  '默认 DeepSeek / deepseek-flash / 未配置 key',
)
expect(defaultStatus.provider === 'deepseek', '存盘前 status provider=deepseek')
expect(defaultStatus.model === 'deepseek-flash', '存盘前 status model=deepseek-flash')

await setText('API Key', DUMMY_KEY)
const configuredStatus = await waitForStatus(
  (status) => status.configured === true && status.provider === 'deepseek',
  '写入假 key 后 configured=true',
)
expect(configuredStatus.model === 'deepseek-flash', 'DeepSeek 默认模型仍是 deepseek-flash', configuredStatus.model)

/* ───────────────────────── 3. 面板显示「服务商 · 模型」（DeepSeek） ───────────────────────── */

const deepseekLabel = await panelModelLabel()
expect(deepseekLabel === 'DeepSeek · deepseek-flash', '面板显示「DeepSeek · deepseek-flash」', deepseekLabel)

/* 重新截一张面板图（设置页截图已经单独拍） */
await page.screenshot({ path: resolve(SHOT, 'p73-ai-provider-panel.png') })
note('SHOT p73-ai-provider-panel.png')

/* ───────────────────────── 4. 字段独立：显式值在切 provider 后保留 ───────────────────────── */

await openAiSettings()
await setText('接口地址', 'https://example.invalid/v1')
await setText('模型', 'demo-model')

const explicitStatus = await waitForStatus(
  (status) => status.provider === 'deepseek' && status.model === 'demo-model',
  '显式 model 覆盖服务商默认',
)
expect(explicitStatus.model === 'demo-model', '显式 model 优先于 DeepSeek 默认', explicitStatus.model)

await selectOption('服务商', 'kimi')
const afterSwitch = await waitForStatus(
  (status) => status.provider === 'kimi' && status.model === 'demo-model',
  '切到 Kimi 后显式 model 仍然优先',
)
expect(afterSwitch.provider === 'kimi', '切 provider 后 status provider=kimi')
expect(afterSwitch.model === 'demo-model', '切 provider 不清空显式 model（字段独立）', afterSwitch.model)

const kept = {
  baseUrl: await readField('接口地址'),
  model: await readField('模型'),
  apiKey: await readField('API Key'),
}
expect(kept.baseUrl.value === 'https://example.invalid/v1', '切 provider 后接口地址保留', kept.baseUrl.value)
expect(kept.model.value === 'demo-model', '切 provider 后模型保留', kept.model.value)
expect(kept.apiKey.value === DUMMY_KEY, '切 provider 后 API Key 保留（不回显到别处）', kept.apiKey.value)

/* ───────────────────────── 5. 清空覆盖 → Kimi 默认端点/模型 ───────────────────────── */

await setText('接口地址', '')
await setText('模型', '')
const kimiStatus = await waitForStatus(
  (status) => status.provider === 'kimi' && status.model === 'kimi-k3.1-pro',
  'Kimi 默认模型 kimi-k3.1-pro',
)
expect(kimiStatus.provider === 'kimi', '清空覆盖后 status provider=kimi', kimiStatus.provider)
expect(kimiStatus.model === 'kimi-k3.1-pro', 'Kimi 默认模型 kimi-k3.1-pro', kimiStatus.model)

/* 设置页此时也显示三个字段：provider=kimi，baseUrl/model 空 */
const kimiField = await readField('服务商')
expect(kimiField.value === 'kimi', '设置页服务商切到 kimi', kimiField.value)

/* ───────────────────────── 6. 面板跟着 provider 变 ───────────────────────── */

const kimiLabel = await panelModelLabel()
expect(kimiLabel === 'Kimi · kimi-k3.1-pro', '面板显示「Kimi · kimi-k3.1-pro」', kimiLabel)

/* ───────────────────────── 7. 切回 DeepSeek（默认状态） ───────────────────────── */

await openAiSettings()
await selectOption('服务商', 'deepseek')
const backStatus = await waitForStatus(
  (status) => status.provider === 'deepseek' && status.model === 'deepseek-flash',
  '切回 DeepSeek 默认',
)
expect(backStatus.provider === 'deepseek', '切回 deepseek 后 status provider=deepseek', backStatus.provider)
expect(backStatus.model === 'deepseek-flash', '切回 deepseek 后默认模型 deepseek-flash', backStatus.model)

const finalPanel = await panelModelLabel()
expect(finalPanel === 'DeepSeek · deepseek-flash', '面板最终回到「DeepSeek · deepseek-flash」', finalPanel)

/* ───────────────────────── 8. 控制台 ───────────────────────── */

expect(consoleErrors.length === 0, '控制台 0 错误', consoleErrors.join(' | ').slice(0, 400))

const failed = checks.filter((check) => !check.pass)
note('')
note(`TOTAL ${checks.length} / PASS ${checks.length - failed.length} / FAIL ${failed.length}`)
if (consoleErrors.length > 0) note(`CONSOLE ERRORS: ${JSON.stringify(consoleErrors)}`)

await browser.close()
process.exitCode = failed.length === 0 ? 0 : 1
