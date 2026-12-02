/**
 * P332 真机验收：AI 助手富文本框按 Markdown 渲染。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p332-acceptance.mjs
 *
 * 自起演示服务（端口 5399，隔离 /tmp/p332-arch-*，BIO_PROFILE=arch-scheme），
 * 用 NDJSON 假模型跑真实客户端编排，覆盖：
 *  ① 标题 #–######、段落/换行、粗体/斜体/删除线、行内代码；
 *  ② 代码围栏：语言标签、空白保留、复制按钮写入剪贴板、横向滚动；
 *  ③ 有序/无序/任务列表、引用、分隔线；
 *  ④ 表格：表头、列对齐、横向滚动；
 *  ⑤ 链接：http/https/mailto 的 target=_blank + rel；javascript:/data: 不生成锚点；
 *  ⑥ 原始 HTML（script/iframe/img/on*）只作为文本，不执行、不建元素；
 *  ⑦ 裸 URL / <…> 自动链接；
 *  ⑧ 助手最终回复按 Markdown 渲染（is-md），用户消息与错误气泡保持纯文本；
 *  ⑨ 深浅色主题下 Markdown 正文颜色跟随 token；0 pageerror / 0 非预期 console error；
 *  ⑩ 截图 p332-01…05。
 *
 * 断言 ≥30。日志写 p332-verify-log.txt（本文件同目录）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P332_PORT ?? 5399)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p332-arch-data'
const WORKSPACE_DIR = '/tmp/p332-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p332-verify-log.txt')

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

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 100) {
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

async function requestJson(path, init) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

function startServer() {
  const lines = []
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
      lines.push(line)
      if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) lines.push(`[stderr] ${line}`)
  })
  return { child, lines }
}

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const state = await requestJson('/api/geo/state')
      if (state.status === 200) return state.json
    } catch {
      // 端口尚未监听。
    }
    await wait(500)
  }
  return null
}

const ndjson = (events) => `${events.map((event) => JSON.stringify(event)).join('\n')}\n`

function textReply(text) {
  return ndjson([
    { type: 'delta', text },
    { type: 'done', message: { role: 'assistant', content: text }, finishReason: 'stop' },
  ])
}

/* ── 供假模型返回的富文本 ─────────────────────────────────────── */

const TABLE_COLUMNS = 40
const tableHeader = `| ${Array.from({ length: TABLE_COLUMNS }, (_, index) => `列${index + 1}`).join(' | ')} |`
const tableAligns = Array.from({ length: TABLE_COLUMNS }, (_, index) =>
  index === 0 ? ':---' : index === 1 ? ':---:' : index === TABLE_COLUMNS - 1 ? '---:' : '---',
)
const tableDelimiter = `| ${tableAligns.join(' | ')} |`
const tableRow = `| ${Array.from({ length: TABLE_COLUMNS }, (_, index) => `值${index + 1}`).join(' | ')} |`

const LONG_CODE_LINE = `const veryLongLine = '${'abcdefghij'.repeat(30)}'`

const RICH_MARKDOWN = [
  '# 一级标题',
  '## 二级标题',
  '### 三级标题',
  '#### 四级标题',
  '##### 五级标题',
  '###### 六级标题',
  '',
  '这是段落，包含 **粗体**、*斜体*、~~删除~~ 和 `行内代码`。',
  '',
  '- 无序一',
  '- 无序二',
  '  - 嵌套项',
  '- [ ] 待办',
  '- [x] 已完成',
  '',
  '1. 第一步',
  '2. 第二步',
  '',
  '> 引用一行',
  '',
  '---',
  '',
  tableHeader,
  tableDelimiter,
  tableRow,
  '',
  '```js',
  'const answer = 42',
  'function add(a, b) {',
  '  return a + b',
  '}',
  LONG_CODE_LINE,
  '```',
  '',
  '[官网](https://example.com) [邮件](mailto:test@example.com) [坏链](javascript:window.__pwned=true) [数据](data:text/html,x)',
  '',
  '<https://auto.example/path>',
  '',
  '<script>window.__pwned = true</script>',
  '',
  '<iframe src="javascript:alert(1)"></iframe>',
  '',
  '<img src=x onerror="window.__pwned = true">',
].join('\n')

let browser = null
let page = null
let server = null
let fatal = null
const nativeDialogs = []
const modelState = { calls: 0, requests: [] }

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪（arch-scheme）')

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    permissions: ['clipboard-read', 'clipboard-write'],
  })
  page = await context.newPage()
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss()
  })

  page.route('**/api/ai/status', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        configured: true,
        provider: 'deepseek',
        providerLabel: 'DeepSeek',
        model: 'fake-model',
      }),
    })
  })

  page.route('**/api/ai/chat/stream', async (route) => {
    let payload = {}
    try {
      payload = JSON.parse(route.request().postData() ?? '{}')
    } catch {
      payload = {}
    }
    const messages = Array.isArray(payload.messages) ? payload.messages : []
    const lastUser = [...messages].reverse().find((message) => message?.role === 'user')
    const userText = typeof lastUser?.content === 'string' ? lastUser.content : ''
    modelState.calls += 1
    modelState.requests.push(payload)

    if (userText.includes('触发错误')) {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: '**错误**：模型不可用' }),
      })
      return
    }
    if (userText.includes('渲染富文本')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/x-ndjson',
        body: textReply(RICH_MARKDOWN),
      })
      return
    }
    const text = `收到：${userText.slice(0, 80)}`
    await route.fulfill({
      status: 200,
      contentType: 'application/x-ndjson',
      body: textReply(text),
    })
  })

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo?.state?.().loaded)) === true,
    '几何文档加载',
  )
  await wait(800)

  const aiInput = () => page.locator('.bio-ai-input')
  const chatText = () => page.locator('.bio-ai-chat').innerText()
  const sendAi = async (text) => {
    await aiInput().click()
    await aiInput().fill(text)
    await wait(120)
    await aiInput().press('Enter')
    await wait(200)
  }
  const shot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }

  await page.locator('[data-role="dock-tab"][data-dock-tab="ai"]').click()
  await wait(400)
  expect((await aiInput().count()) === 1, 'AI 输入行可用')
  await shot('p332-01-initial.png')

  /* ───────── ① 富文本渲染 ───────── */
  await sendAi('渲染富文本')
  const mdBubble = page.locator('.bio-ai-bubble.is-md').last()
  await waitUntil(async () => (await mdBubble.count()) === 1, '助手气泡切换为 Markdown', 60000)
  await wait(200)

  const bubbleText = await mdBubble.innerText()
  expect(bubbleText.includes('一级标题') && !bubbleText.includes('```'), '助手最终回复按 Markdown 渲染，不再出现原始围栏')
  expect((await mdBubble.locator('h1').innerText()) === '一级标题', 'h1 标题')
  expect((await mdBubble.locator('h2').innerText()) === '二级标题', 'h2 标题')
  expect((await mdBubble.locator('h3').innerText()) === '三级标题', 'h3 标题')
  expect((await mdBubble.locator('h4').innerText()) === '四级标题', 'h4 标题')
  expect((await mdBubble.locator('h5').innerText()) === '五级标题', 'h5 标题')
  expect((await mdBubble.locator('h6').innerText()) === '六级标题', 'h6 标题')
  expect((await mdBubble.locator('p').count()) >= 1, '段落')
  expect((await mdBubble.locator('strong').first().innerText()) === '粗体', '粗体')
  expect((await mdBubble.locator('em').first().innerText()) === '斜体', '斜体')
  expect((await mdBubble.locator('del').first().innerText()) === '删除', '删除线')
  expect((await mdBubble.locator('.bio-ai-md-inline-code').first().innerText()) === '行内代码', '行内代码')
  expect((await mdBubble.locator('ul').count()) >= 1, '无序列表')
  expect((await mdBubble.locator('ol').count()) === 1, '有序列表')
  expect((await mdBubble.locator('input[type="checkbox"]').count()) === 2, '任务列表复选框')
  expect((await mdBubble.locator('input[type="checkbox"]').nth(0).isChecked()) === false, '未完成任务未勾选')
  expect((await mdBubble.locator('input[type="checkbox"]').nth(1).isChecked()) === true, '已完成任务已勾选')
  expect((await mdBubble.locator('blockquote').innerText()).includes('引用一行'), '引用')
  expect((await mdBubble.locator('hr').count()) === 1, '分隔线')
  expect((await mdBubble.locator('table').count()) === 1, '表格')
  expect((await mdBubble.locator('th').count()) === TABLE_COLUMNS, '表头列数')
  expect((await mdBubble.locator('th').first().innerText()) === '列1', '表头文字')
  const tableAlign = await mdBubble.evaluate((node) => {
    const heads = [...node.querySelectorAll('th')]
    return {
      first: getComputedStyle(heads[0]).textAlign,
      second: getComputedStyle(heads[1]).textAlign,
      last: getComputedStyle(heads[heads.length - 1]).textAlign,
    }
  })
  expect(tableAlign.first === 'left', '表格左对齐列', tableAlign.first)
  expect(tableAlign.second === 'center', '表格居中对齐列', tableAlign.second)
  expect(tableAlign.last === 'right', '表格右对齐列', tableAlign.last)
  await page.locator('.bio-ai-chat').evaluate((node) => {
    node.scrollTop = 0
  })
  await wait(150)
  await shot('p332-02-markdown-top.png')

  /* ───────── ② 链接 / 安全 ───────── */
  const linkCount = await mdBubble.locator('a').count()
  expect(linkCount === 3, '只给合法链接生成锚点（http/mailto/自动链接）', String(linkCount))
  const firstLink = mdBubble.locator('a').first()
  expect((await firstLink.getAttribute('href')) === 'https://example.com', 'http 链接 href')
  expect((await firstLink.getAttribute('target')) === '_blank', '链接 target=_blank')
  expect(/noopener/.test((await firstLink.getAttribute('rel')) ?? ''), '链接 rel 含 noopener')
  expect((await mdBubble.locator('a[href^="javascript:"]').count()) === 0, 'javascript: 不生成锚点')
  expect((await mdBubble.locator('a[href^="data:"]').count()) === 0, 'data: 不生成锚点')
  expect((await mdBubble.locator('script').count()) === 0, 'script 不建元素')
  expect((await mdBubble.locator('iframe').count()) === 0, 'iframe 不建元素')
  expect((await mdBubble.locator('img').count()) === 0, 'img 不建元素')
  expect((await page.evaluate(() => window.__pwned)) === undefined, '原始 HTML 里的脚本没有执行')
  expect(bubbleText.includes('<script>window.__pwned = true</script>'), 'script 原文按字面文本显示')
  expect(bubbleText.includes('<iframe'), 'iframe 原文按字面文本显示')
  expect(bubbleText.includes('onerror='), 'on* 属性按字面文本显示')
  expect((await mdBubble.locator('a[href="https://auto.example/path"]').count()) === 1, '裸 URL 自动链接')

  /* ───────── ③ 代码块 + 复制 ───────── */
  const pre = mdBubble.locator('pre').first()
  const codeText = await pre.innerText()
  expect(codeText.includes('const answer = 42'), '代码块保留正文')
  expect(codeText.includes('\n  return a + b'), '代码块保留缩进')
  expect((await mdBubble.locator('.bio-ai-md-code-lang').innerText()) === 'js', '代码块语言标签')
  const codeScroll = await pre.evaluate((node) => ({ scroll: node.scrollWidth, client: node.clientWidth }))
  expect(codeScroll.scroll > codeScroll.client, '代码块横向滚动', `${codeScroll.scroll} > ${codeScroll.client}`)
  expect((await mdBubble.locator('.bio-ai-md-copy').count()) === 1, '代码块复制按钮')
  await mdBubble.locator('.bio-ai-md-copy').click()
  await waitUntil(
    async () => (await mdBubble.locator('.bio-ai-md-copy').innerText()).includes('已复制'),
    '复制按钮给出成功反馈',
    10000,
  )
  const clipboard = await page.evaluate(() => navigator.clipboard.readText())
  expect(clipboard.includes('const answer = 42'), '复制内容写入剪贴板')
  expect(clipboard.includes('  return a + b'), '复制内容保留缩进')
  await shot('p332-02-markdown.png')

  /* ───────── ④ 表格横向滚动 / 样式 token ───────── */
  const tableWrap = mdBubble.locator('.bio-ai-md-table-wrap').first()
  const tableOverflow = await tableWrap.evaluate((node) => getComputedStyle(node).overflowX)
  expect(tableOverflow === 'auto', '表格容器横向滚动', tableOverflow)
  const tableScroll = await tableWrap.evaluate((node) => ({ scroll: node.scrollWidth, client: node.clientWidth }))
  expect(tableScroll.scroll > tableScroll.client, '宽表格出现横向滚动', `${tableScroll.scroll} > ${tableScroll.client}`)
  await mdBubble.locator('table').scrollIntoViewIfNeeded()
  await wait(150)
  await shot('p332-02b-markdown-table.png')
  const codeWhiteSpace = await pre.evaluate((node) => getComputedStyle(node).whiteSpace)
  expect(codeWhiteSpace === 'pre', '代码块保留空白（white-space:pre）', codeWhiteSpace)
  const fontSizes = await mdBubble.evaluate((node) => {
    const h1 = node.querySelector('h1')
    const p = node.querySelector('p')
    return { h1: parseFloat(getComputedStyle(h1).fontSize), p: parseFloat(getComputedStyle(p).fontSize) }
  })
  expect(fontSizes.h1 > fontSizes.p, '标题字号大于正文（沿用 11.5px 基准）', JSON.stringify(fontSizes))

  /* ───────── ⑤ 深色 / 浅色 token 跟随 ───────── */
  const themeBefore = await page.evaluate(() => document.documentElement.dataset.theme || 'dark')
  const targetTheme = themeBefore === 'light' ? 'dark' : 'light'
  const darkColor = await mdBubble.locator('h1').evaluate((node) => getComputedStyle(node).color)
  await page.evaluate((theme) => {
    document.documentElement.dataset.theme = theme
    document.querySelector('.bio-root')?.setAttribute('data-theme', theme)
  }, targetTheme)
  await wait(250)
  const lightColor = await mdBubble.locator('h1').evaluate((node) => getComputedStyle(node).color)
  expect(lightColor !== darkColor, `切换主题后 Markdown 标题颜色跟随 token（${targetTheme}）`, `${darkColor} → ${lightColor}`)
  await shot('p332-03-theme.png')
  await page.evaluate((theme) => {
    document.documentElement.dataset.theme = theme
    document.querySelector('.bio-root')?.setAttribute('data-theme', theme)
  }, themeBefore)
  await wait(200)

  /* ───────── ⑥ 用户消息 / 错误气泡保持纯文本 ───────── */
  await sendAi('**用户粗体** ~~删除~~ `code`')
  await waitUntil(async () => (await chatText()).includes('收到：'), '用户消息轮完成', 30000)
  const userBubble = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.bio-ai-msg')].filter((row) =>
      row.querySelector('.bio-ai-av.is-me'),
    )
    const last = rows.at(-1)
    return {
      text: last?.textContent ?? '',
      strong: last?.querySelectorAll('strong').length ?? -1,
      del: last?.querySelectorAll('del').length ?? -1,
      code: last?.querySelectorAll('.bio-ai-md-inline-code').length ?? -1,
      markdown: last?.querySelector('.bio-ai-bubble.is-md') !== null,
    }
  })
  expect(userBubble.text.includes('**用户粗体**'), '用户消息按原文显示')
  expect(userBubble.strong === 0, '用户消息不渲染粗体')
  expect(userBubble.del === 0, '用户消息不渲染删除线')
  expect(userBubble.code === 0, '用户消息不渲染行内代码')
  expect(userBubble.markdown === false, '用户消息气泡不是 Markdown 气泡')
  await shot('p332-04-user-plain.png')

  await sendAi('触发错误')
  const errorBubble = page.locator('.bio-ai-msg.is-error .bio-ai-bubble').last()
  await waitUntil(async () => (await errorBubble.count()) === 1, '错误气泡出现', 30000)
  const errorState = await errorBubble.evaluate((node) => ({
    text: node.textContent ?? '',
    strong: node.querySelectorAll('strong').length,
    markdown: node.classList.contains('is-md'),
  }))
  expect(errorState.text.includes('**错误**：模型不可用'), '错误原文保留')
  expect(errorState.strong === 0, '错误气泡不渲染 Markdown')
  expect(errorState.markdown === false, '错误气泡不是 Markdown 气泡')
  await shot('p332-05-error-plain.png')

  /* ───────── ⑦ 全局错误面 ───────── */
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.slice(0, 2).join(' | '))
  const unexpectedConsoleErrors = consoleErrors.filter(
    (text) => !/Failed to load resource|ERR_ABORTED|net::ERR/.test(text),
  )
  expect(unexpectedConsoleErrors.length === 0, '0 非预期 console error', unexpectedConsoleErrors.slice(0, 2).join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  if (page !== null) {
    try {
      await page.close()
    } catch {
      // 页面可能已经崩溃
    }
  }
  if (browser !== null) {
    try {
      await browser.close()
    } catch {
      // ignore
    }
  }
  if (server !== null) {
    try {
      server.child.kill('SIGTERM')
    } catch {
      // ignore
    }
  }
  const failed = checks.filter((check) => check.pass !== true)
  const passed = checks.length - failed.length
  note('')
  note('# P332 验收日志（AI 助手 Markdown 富文本）')
  note(`断言 ${checks.length} 项：通过 ${passed}，失败 ${failed.length}${fatal === null ? '' : '，运行时异常'}`)
  if (fatal !== null) note(`运行时异常：${fatal instanceof Error ? fatal.message : String(fatal)}`)
  for (const check of failed) note(`FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
  note(`结果：${fatal === null && failed.length === 0 ? 'PASS' : 'FAIL'}`)
  try {
    writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  } catch {
    // 日志写失败不影响退出码
  }
  if (fatal !== null || failed.length > 0) process.exitCode = 1
}
