/**
 * P71 真机验收：右栏「属性」「分析」两段各只保留一个面板，段标题下拉自然消失。
 *
 * 用法（先在本 worktree 起演示服务，端口 5176）：
 *
 *   PORT=5176 FEMRS_MODULE=<femrs>/crates/fem-wasm/pkg/femrs.js node examples/bio-demo-web/server.ts
 *   BIO_DEMO_URL=http://127.0.0.1:5176/ node docs/ui-mockups/real/p71-acceptance.mjs
 *
 * 断言（与任务验收一一对应）：
 *  1. 右栏仍是 stack，段序 properties / analysis / results / files；
 *  2. 「属性」段标题就是「属性」，段体直接是属性面板（`.bio-properties`），
 *     标题行里 `.bio-stack-section-select` 数量为 0、selector 容器 display:none；
 *  3. 「分析」段标题就是「分析」，段体直接是工况树（`.bio-case-tree`），
 *     同样无下拉；
 *  4. 「结果」「工作区」不受影响：两段仍在，结果段有结果面板内容，
 *     工作区段有 `.bio-files`；两段各自只有一个面板，同样无下拉；
 *  5. 旧链接 `?tab=members` / `?tab=loads` 不再弹「没有面板」（别名已删除，
 *     短名静默退回默认布局），右栏仍装配出 4 段；
 *  6. 全程控制台 0 错误。
 *
 * 截图：p71-01-right-panels.png（整页，右栏可见）、
 *       p71-02-no-dropdown.png（属性/分析段标题区域特写）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const SHOT = dirname(fileURLToPath(import.meta.url))
mkdirSync(SHOT, { recursive: true })
const BASE = process.env.BIO_DEMO_URL ?? 'http://127.0.0.1:5176/'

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

/** 读右栏所有段：标题、段体文字、下拉是否存在/可见。 */
const readRight = () =>
  page.evaluate(() => {
    const right = document.querySelector('.bio-slot-right')
    const sections = [...(right?.querySelectorAll('.bio-stack-section') ?? [])].map((section) => ({
      key: section.dataset.section ?? '',
      group: section.dataset.group ?? '',
      title: section.querySelector('.bio-stack-section-title')?.textContent?.trim() ?? '',
      body: (section.querySelector('.bio-stack-section-body')?.textContent ?? '')
        .replace(/\s+/g, ' ')
        .trim(),
      selects: section.querySelectorAll('.bio-stack-section-select').length,
      selectorDisplay: section.querySelector('.bio-stack-section-selector')?.style.display ?? '',
      hasProperties: section.querySelector('.bio-properties') !== null,
      hasCaseTree: section.querySelector('.bio-case-tree') !== null,
      hasResults: section.querySelector('.bio-results') !== null,
      hasFiles: section.querySelector('.bio-files') !== null,
    }))
    return {
      stack: right?.classList.contains('is-stack') === true,
      sections,
      allSelects: right?.querySelectorAll('.bio-stack-section-select').length ?? -1,
      toasts: [...(document.querySelectorAll('.bio-toast') ?? [])].map((toast) =>
        (toast.textContent ?? '').trim(),
      ),
    }
  })

const screenshot = async (name, locator = null, clip = null) => {
  if (locator !== null) {
    await page.locator(locator).screenshot({ path: resolve(SHOT, `${name}.png`) })
  } else if (clip !== null) {
    await page.screenshot({ path: resolve(SHOT, `${name}.png`), clip })
  } else {
    await page.screenshot({ path: resolve(SHOT, `${name}.png`) })
  }
  note(`SHOT ${name}.png`)
}

/** 段标题区域（属性 + 分析两段头部）的外接矩形，用于特写。 */
const sectionHeadsClip = () =>
  page.evaluate(() => {
    const sections = [...document.querySelectorAll('.bio-slot-right .bio-stack-section')].filter(
      (section) => section.dataset.section === 'properties' || section.dataset.section === 'analysis',
    )
    const heads = sections.map((section) => section.querySelector('.bio-stack-section-head'))
    const rects = heads.map((head) => head.getBoundingClientRect())
    const left = Math.min(...rects.map((rect) => rect.left))
    const top = Math.min(...rects.map((rect) => rect.top))
    const right = Math.max(...rects.map((rect) => rect.right))
    // 多留 130px：把「分析」段标题下工况树的前几行也带进特写，
    // 证明段体内容确实直接跟着标题，而不是被下拉/空白占位。
    const bottom = Math.max(...rects.map((rect) => rect.bottom)) + 130
    return { x: left, y: top, width: right - left, height: bottom - top }
  })

// ── 1. 打开演示，等右栏 4 段都装配出来（files 是最后一个动态加载的客户端插件）──
await page.goto(BASE, { waitUntil: 'load', timeout: 60000 })
await page.waitForSelector('.bio-stack-section[data-section="files"]', { timeout: 30000 })
await page.waitForSelector('.bio-stack-section[data-section="properties"] .bio-properties', {
  timeout: 30000,
})
await page.waitForSelector('.bio-stack-section[data-section="analysis"] .bio-case-tree', {
  timeout: 30000,
})
await page.waitForTimeout(800)

const right = await readRight()
note(`右栏 stack=${right.stack}，段：${right.sections.map((s) => `${s.key}(${s.title})`).join(' / ')}`)
for (const section of right.sections) {
  note(`  段 ${section.key}：selects=${section.selects} selector=${section.selectorDisplay} body=${section.body.slice(0, 60)}`)
}

expect(right.stack, '右栏仍是 stack 布局')
expect(
  right.sections.map((section) => section.key).join(',') === 'properties,analysis,results,files',
  '段序为 properties / analysis / results / files',
  right.sections.map((section) => section.key).join(','),
)

const properties = right.sections.find((section) => section.key === 'properties')
const analysis = right.sections.find((section) => section.key === 'analysis')
const results = right.sections.find((section) => section.key === 'results')
const files = right.sections.find((section) => section.key === 'files')

expect(properties !== undefined, '存在「属性」段')
expect(properties?.title === '属性', '「属性」段标题是段名而不是面板名', properties?.title)
expect(properties?.hasProperties === true, '「属性」段直接挂载属性面板')
expect(properties?.body.includes('未选中实体') || properties?.body.includes('属性'), '「属性」段体是属性内容', properties?.body.slice(0, 80))
expect(properties?.selects === 0, '「属性」段标题下拉元素不存在', String(properties?.selects))
expect(properties?.selectorDisplay === 'none', '「属性」段 selector 容器 display:none', properties?.selectorDisplay)

expect(analysis !== undefined, '存在「分析」段')
expect(analysis?.title === '分析', '「分析」段标题是段名而不是面板名', analysis?.title)
expect(analysis?.hasCaseTree === true, '「分析」段直接挂载工况树面板')
expect(analysis?.body.includes('工况树'), '「分析」段体是工况树内容', analysis?.body.slice(0, 80))
expect(analysis?.selects === 0, '「分析」段标题下拉元素不存在', String(analysis?.selects))
expect(analysis?.selectorDisplay === 'none', '「分析」段 selector 容器 display:none', analysis?.selectorDisplay)

expect(results !== undefined, '「结果」段仍在（不受影响）')
expect(results?.hasResults === true, '「结果」段仍挂载结果面板')
expect(results?.selects === 0, '「结果」段本来就只有 1 个面板（无下拉）', String(results?.selects))

expect(files !== undefined, '「工作区」段仍在（不受影响）')
expect(files?.hasFiles === true, '「工作区」段仍挂载文件面板')
expect(files?.selects === 0, '「工作区」段本来就只有 1 个面板（无下拉）', String(files?.selects))

expect(right.allSelects === 0, '右栏不存在任何段标题下拉', String(right.allSelects))

// ── 2. 截图 ───────────────────────────────────────────────────
await screenshot('p71-01-right-panels')
await screenshot('p71-02-no-dropdown', null, await sectionHeadsClip())

// ── 3. 旧 URL 别名：不弹「没有面板」，退回默认布局 ──────────────
for (const alias of ['members', 'loads']) {
  await page.goto(`${BASE}?tab=${alias}`, { waitUntil: 'load', timeout: 60000 })
  await page.waitForSelector('.bio-stack-section[data-section="files"]', { timeout: 30000 })
  await page.waitForTimeout(1500)
  const after = await readRight()
  const missing = after.toasts.filter((text) => text.includes('没有面板'))
  note(`[?tab=${alias}] 段数=${after.sections.length} toasts=${JSON.stringify(after.toasts)}`)
  expect(missing.length === 0, `?tab=${alias} 不弹「没有面板」`, JSON.stringify(after.toasts))
  expect(
    after.sections.map((section) => section.key).join(',') === 'properties,analysis,results,files',
    `?tab=${alias} 退回默认布局，右栏 4 段仍在`,
    after.sections.map((section) => section.key).join(','),
  )
}

expect(consoleErrors.length === 0, '控制台 0 错误', consoleErrors.join(' | '))

// ── 4. 写日志 ─────────────────────────────────────────────────
const failed = checks.filter((check) => check.pass !== true)
const summary = [
  `P71 真机验收：${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}`,
  `时间：${new Date().toISOString()}`,
  `地址：${BASE}`,
  `检查项：${checks.length}，通过 ${checks.length - failed.length}，失败 ${failed.length}`,
  '',
  ...log,
  '',
  `控制台错误：${consoleErrors.length}`,
  ...consoleErrors.map((error) => `  - ${error}`),
  '',
]
if (failed.length > 0) {
  summary.push('失败项：')
  for (const check of failed) summary.push(`  - ${check.label}：${check.detail}`)
}
writeFileSync(resolve(SHOT, 'p71-verify-log.txt'), summary.join('\n'), 'utf8')
note(`LOG p71-verify-log.txt`)

await browser.close()
if (failed.length > 0) process.exitCode = 1
