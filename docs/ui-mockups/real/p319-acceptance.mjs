/**
 * P319 真机验收：Tree / Table / CommandDock / PropertyInspector 四个模式组件，
 * 以及结构模型树（材料分区）、结构结果表、CAD2D 命令坞、结构属性面板的迁移。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p319-acceptance.mjs
 *
 * 三段 profile 顺序起停（互不共享数据目录）：
 *  ① `struct`     —— 模型树材料分区走 Tree（展开/键盘/点击过滤）、属性面板走
 *                    PropertyInspector、求解后结果面板的表走 Table（排序）；
 *  ② `cad-only`   —— 命令坞壳接管 2D 命令栏（提示/chips/历史/执行）；
 *  ③ 页面内 harness —— 用 `/vendor/bio-ui/index.js` 在真实 Chromium 里实例化
 *                    四个组件，验证业务面板没有覆盖到的能力（行内重命名、
 *                    表空态/行选择、属性可编辑/错误、补全）。
 *
 * 断言 ≥30；日志写 p319-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ?? '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DXF_MODULE =
  process.env.DXF_MODULE ?? '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DXF_GEOM_MODULE =
  process.env.DXF_GEOM_MODULE ??
  '/home/zhuoju36/software-automation/draft-rs/pkg-geom/draft_geom.js'
const LOG_PATH = resolve(HERE, 'p319-verify-log.txt')

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
const waitUntil = async (predicate, label, timeout = 30000, interval = 120) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try {
      const value = await predicate()
      if (value) return value
    } catch {
      // 页面/服务可能正在切换或请求在途。
    }
    await wait(interval)
  }
  throw new Error(`等待超时：${label}`)
}

async function freePort() {
  return await new Promise((done, fail) => {
    const probe = createNetServer()
    probe.unref()
    probe.on('error', fail)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      probe.close(() => done(typeof address === 'object' && address !== null ? address.port : 0))
    })
  })
}

function startServer(profile, dataRoot) {
  const dataDir = `${dataRoot}/data`
  const workspaceDir = `${dataRoot}/workspace`
  rmSync(dataRoot, { recursive: true, force: true })
  mkdirSync(workspaceDir, { recursive: true })
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(server.port),
      BIO_PROFILE: profile,
      BIO_DATA_DIR: dataDir,
      BIO_WORKSPACE_DIR: workspaceDir,
      ...(existsSync(FEMRS_MODULE) ? { FEMRS_MODULE } : {}),
      // cad-only 的启动预检读 DRAFT_MODULE（P314 口径）；三维导入走 DXF_MODULE。
      ...(existsSync(DXF_MODULE)
        ? { DRAFT_MODULE: DXF_MODULE, DXF_MODULE, DXF_GEOM_MODULE }
        : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    for (const line of String(chunk).split('\n')) if (line.trim() !== '') lines.push(line)
  })
  child.stderr.on('data', (chunk) => {
    for (const line of String(chunk).split('\n')) {
      if (line.trim() !== '') lines.push(`[stderr] ${line}`)
    }
  })
  return { child, lines }
}

const server = { port: 0 }

async function withServer(profile, phaseName, fn) {
  server.port = await freePort()
  const base = `http://127.0.0.1:${server.port}/`
  const handle = startServer(profile, `/tmp/p319-acc-${phaseName}`)
  try {
    await waitUntil(
      async () => {
        try {
          const response = await fetch(`${base}api/profile`)
          return response.ok
        } catch {
          return false
        }
      },
      `${profile} 服务启动`,
      120000,
      200,
    )
    const profileBody = await (await fetch(`${base}api/profile`)).json()
    note(`演示服务启动（BIO_PROFILE=${profile}）：${base}`)
    await fn({ base, profile: profileBody, handle })
  } finally {
    try {
      handle.child.kill('SIGTERM')
    } catch {
      // 服务可能已经退出。
    }
    await wait(300)
  }
}

async function newPage(browser, ignoreUrls = []) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await context.newPage()
  const errors = []
  const ignored = []
  const shouldIgnore = (text) => ignoreUrls.some((url) => String(text).includes(url))
  page.on('pageerror', (error) => errors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    // 资源加载失败的 console 文本不含 URL，定位信息在 `message.location()`。
    const location = typeof message.location === 'function' ? message.location().url ?? '' : ''
    const text = location === '' ? message.text() : `${message.text()} (${location})`
    if (shouldIgnore(text) || shouldIgnore(location)) {
      ignored.push(text)
      return
    }
    errors.push(text)
  })
  // 资源 5xx 也要带上 URL：只报 "Failed to load resource" 无法定位是哪个模块。
  page.on('response', (response) => {
    if (response.status() < 500) return
    const text = `HTTP ${response.status()} ${response.url()}`
    if (shouldIgnore(text)) {
      ignored.push(text)
      return
    }
    errors.push(text)
  })
  page.on('dialog', (dialog) => {
    void dialog.accept()
  })
  return { page, errors, ignored, context }
}

async function closeDialogs(page) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if ((await page.locator('.bio-dialog-layer .bio-dialog').count()) === 0) return
    const close = page.locator('.bio-dialog-layer .bio-dialog-close').last()
    if ((await close.count()) > 0) await close.click({ force: true }).catch(() => {})
    await wait(300)
  }
}

/* ───────────────────────── ① struct ───────────────────────── */

async function structPhase(browser) {
  let ok = true
  await withServer('struct', 'struct', async ({ base, profile }) => {
    expect(profile?.profile?.id === 'struct', '① 服务端 profile = struct', String(profile?.profile?.id))
    const { page, errors, context } = await newPage(browser)
    try {
      await page.goto(`${base}?workspace=portal-frame`, { waitUntil: 'load', timeout: 240000 })
      await page.waitForFunction(
        () => {
          // 本分支的结构视口没有 `.bio-viewport-hud`（P313 之后外壳文案改动）；
          // 就绪判据是"模型树有组头 + 视口已挂载 + 视口提示不再说正在加载"。
          const headers = document.querySelectorAll('[data-group-header]')
          const viewport = document.querySelector('.bio-viewport')
          const notices = document.querySelector('.bio-viewport-notices')
          return (
            headers.length > 0 &&
            viewport !== null &&
            !(notices?.textContent ?? '').includes('正在加载模型')
          )
        },
        null,
        { timeout: 240000, polling: 100 },
      )
      await wait(800)
      expect(true, '① 门式刚架打开（模型树 / 画布就绪）')

      /* 材料组 → 同一个树 body（P336：不再单独置顶成表头块） */
      const treeInfo = await page.evaluate(() => {
        const body = document.querySelector('.bio-tree-scroll')
        const head = body?.querySelector('[data-group-header="materials"]') ?? null
        const duplicates = [...document.querySelectorAll('[data-group-header="materials"]')].length
        const theads = document.querySelectorAll('.bio-model-tree thead').length
        return {
          body: body !== null,
          head: head !== null,
          firstGroup: body?.querySelector('[data-group-header]')?.getAttribute('data-group-header') ?? null,
          arrow: head?.children?.[0]?.textContent ?? null,
          text: head?.textContent ?? '',
          tag: head?.tagName ?? null,
          ariaExpanded: head?.getAttribute('aria-expanded') ?? null,
          role: head?.getAttribute('role') ?? null,
          tabindex: head?.getAttribute('tabindex') ?? null,
          duplicates,
          theads,
        }
      })
      expect(treeInfo.body, '① 模型树有滚动 body（.bio-tree-scroll）')
      expect(treeInfo.head, '① 材料组头在树 body 内（.bio-tree-scroll [data-group-header=materials]）')
      expect(treeInfo.firstGroup === 'materials', '① 材料是树 body 的第 1 组', String(treeInfo.firstGroup))
      expect(treeInfo.duplicates === 1, '① 材料组在 DOM 里只有一份', String(treeInfo.duplicates))
      expect(treeInfo.theads === 0, '① 模型树容器内没有 thead（材料组不在表头行）', String(treeInfo.theads))
      expect(treeInfo.arrow === '+', '① 折叠态只显示 + 符号（不是 ▸/文字）', String(treeInfo.arrow))
      expect(!/展开|折叠/.test(treeInfo.text), '① 组头无“展开/折叠”文字', treeInfo.text.slice(0, 40))
      expect(treeInfo.role === 'button', '① 组头 role=button（键盘可达）', String(treeInfo.role))
      expect(treeInfo.tabindex === '0', '① 组头 tabindex=0', String(treeInfo.tabindex))
      expect(treeInfo.ariaExpanded === 'false', '① 材料组默认折叠（aria-expanded=false）', String(treeInfo.ariaExpanded))

      /* 键盘：Enter 展开、Space 折叠；焦点重绘后仍回到组头 */
      await page.evaluate(() => {
        document.querySelector('.bio-tree-scroll [data-group-header="materials"]')?.focus()
      })
      await page.keyboard.press('Enter')
      await wait(500)
      const expanded = await page.evaluate(() => {
        const head = document.querySelector('.bio-tree-scroll [data-group-header="materials"]')
        const rows = [...document.querySelectorAll('.bio-tree-scroll [data-item-kind="material"]')]
        return {
          ariaExpanded: head?.getAttribute('aria-expanded'),
          arrow: head?.children?.[0]?.textContent ?? null,
          rows: rows.length,
          focus: document.activeElement === head,
        }
      })
      expect(expanded.ariaExpanded === 'true', '① 键盘 Enter 展开材料组', String(expanded.ariaExpanded))
      expect(expanded.arrow === '−', '① 展开态只显示 − 符号', String(expanded.arrow))
      expect(expanded.rows >= 1, '① 展开后材料行出现在树 body 内', String(expanded.rows))
      expect(expanded.focus, '① 展开后焦点仍在该组头')

      await page.keyboard.press(' ')
      await wait(500)
      const collapsed = await page.evaluate(() => {
        const head = document.querySelector('.bio-tree-scroll [data-group-header="materials"]')
        return {
          ariaExpanded: head?.getAttribute('aria-expanded'),
          arrow: head?.children?.[0]?.textContent ?? null,
          rows: document.querySelectorAll('.bio-tree-scroll [data-item-kind="material"]').length,
        }
      })
      expect(collapsed.ariaExpanded === 'false', '① 键盘 Space 折叠材料组', String(collapsed.ariaExpanded))
      expect(collapsed.arrow === '+', '① 折叠回 + 符号', String(collapsed.arrow))
      expect(collapsed.rows === 0, '① 折叠后材料行不可见', String(collapsed.rows))

      /* 点击组头：只切换展开，不误触选择（选中行数不变） */
      const beforeClick = await page.evaluate(() => ({
        selected: document.querySelectorAll('.bio-tree-scroll .is-selected, .bio-tree-scroll .is-active').length,
      }))
      await page.evaluate(() => {
        document.querySelector('.bio-tree-scroll [data-group-header="materials"]')?.click()
      })
      await wait(500)
      const afterClick = await page.evaluate(() => ({
        selected: document.querySelectorAll('.bio-tree-scroll .is-selected, .bio-tree-scroll .is-active').length,
        ariaExpanded: document
          .querySelector('.bio-tree-scroll [data-group-header="materials"]')
          ?.getAttribute('aria-expanded'),
      }))
      expect(afterClick.ariaExpanded === 'true', '① 点击组头展开（+ → −）', String(afterClick.ariaExpanded))
      expect(
        afterClick.selected === beforeClick.selected,
        '① 点击组头不误触选择（选中行数不变）',
        `${beforeClick.selected} → ${afterClick.selected}`,
      )

      /* 展开并点击材料行 → 选中引用它的构件 */
      const materialRow = page.locator('.bio-tree-scroll [data-item-kind="material"]').first()
      expect((await materialRow.count()) === 1, '① 材料行可点（树 body 内的虚拟列表行）')
      await materialRow.click()
      await wait(900)

      /* 属性面板 → PropertyInspector */
      const inspector = await page.evaluate(() => {
        const panel = document.querySelector('.bio-properties')
        const inspector = panel?.querySelector('.bio-ui-inspector') ?? null
        const table = panel?.querySelector('table.bio-properties-table') ?? null
        const rows = table === null ? 0 : table.querySelectorAll('tbody tr').length
        return {
          inspector: inspector !== null,
          table: table !== null,
          rows,
          header: table?.textContent?.slice(0, 40) ?? '',
        }
      })
      expect(inspector.inspector, '① 属性面板走 PropertyInspector（.bio-ui-inspector）')
      expect(inspector.table, '① 属性表仍是语义 table（业务定位类名保留）')
      expect(/属性/.test(inspector.header) && /值/.test(inspector.header), '① 表头「属性 / 值」', inspector.header)
      expect(inspector.rows >= 2, '① 属性表有数据行', String(inspector.rows))

      /* 求解 → 结果面板 Table */
      const solveResponse = page.waitForResponse(
        (response) =>
          response.url().includes('/api/solve') && response.request().method() === 'POST',
        { timeout: 120000 },
      )
      await page.evaluate(() => document.body.focus())
      await page.keyboard.press('F5')
      const solved = await solveResponse
      expect(solved.status() === 200, '① 求解返回 200')
      await wait(2500)
      await closeDialogs(page)

      /* 结果面板：唯一选中构件 1 → 端力表。
       * 用工作台 store 直接设置选择：模型树是虚拟列表，构件行可能在窗口外，
       * 这条验收要测的是"结果表 → Table"，不是虚拟列表的滚动。 */
      await page.evaluate(async () => {
        const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
        store.select({ kind: 'member', id: 1 })
      })
      await wait(600)
      // 右栏是**标签页**（属性 / 分析 / 结果 / 文件），只有激活面板挂载：
      // 先切到「结果」再等 Table。
      const resultsTab = page.locator('.bio-slot-right [data-panel="struct-workbench.results"]').first()
      if ((await resultsTab.count()) > 0) await resultsTab.click()
      await wait(600)
      await page.waitForSelector('.bio-slot-right .bio-ui-table', { timeout: 30000 })
      const resultTable = await page.evaluate(() => {
        const table = document.querySelector('.bio-slot-right .bio-ui-table')
        const el = table?.querySelector('table') ?? null
        const heads = el === null ? [] : [...el.querySelectorAll('thead th')].map((th) => th.textContent?.trim())
        return {
          table: table !== null,
          ariaBusy: el?.getAttribute('aria-busy') ?? null,
          heads,
          sortButtons: table?.querySelectorAll('.bio-ui-table-sort').length ?? 0,
          rows: table?.querySelectorAll('tbody tr').length ?? 0,
        }
      })
      expect(resultTable.table, '① 结构结果表走 Table 原语（.bio-ui-table）')
      expect(resultTable.heads.includes('分量'), '① 结果表列定义：分量', JSON.stringify(resultTable.heads))
      expect(resultTable.sortButtons >= 2, '① 结果表数值列可排序', String(resultTable.sortButtons))
      expect(resultTable.rows >= 2, '① 结果表有数据行', String(resultTable.rows))

      /* 点表头排序 → aria-sort 与行序变化 */
      const beforeRows = await page.evaluate(() =>
        [...document.querySelectorAll('.bio-slot-right tbody tr')].map((tr) => tr.textContent?.trim()).
          slice(0, 6),
      )
      await page.locator('.bio-slot-right .bio-ui-table-sort').nth(0).click()
      await wait(500)
      const afterSort = await page.evaluate(() => {
        const ths = [...document.querySelectorAll('.bio-slot-right thead th')]
        const sortedTh = ths.find((th) => th.getAttribute('aria-sort') !== 'none')
        const rows = [...document.querySelectorAll('.bio-slot-right tbody tr')].map((tr) =>
          tr.textContent?.trim(),
        )
        return { ariaSort: sortedTh?.getAttribute('aria-sort') ?? null, rows: rows.slice(0, 6) }
      })
      expect(afterSort.ariaSort === 'ascending', '① 点表头排序：aria-sort=ascending', String(afterSort.ariaSort))
      expect(
        JSON.stringify(afterSort.rows) !== JSON.stringify(beforeRows),
        '① 排序后行序发生变化',
        JSON.stringify(afterSort.rows),
      )

      expect(errors.length === 0, '① struct 阶段 0 pageerror / console error', errors.slice(0, 2).join(' | '))
      ok = ok && errors.length === 0
    } finally {
      await context.close()
    }
  })
  return ok
}

/* ──────────────────────── ② cad-only ─────────────────────── */

async function cadPhase(browser) {
  let ok = true
  await withServer('cad-only', 'cad', async ({ base, profile }) => {
    expect(profile?.profile?.id === 'cad-only', '② 服务端 profile = cad-only', String(profile?.profile?.id))
    // cad-only 没有装配 struct 插件：演示宿主仍会探测一次 `/api/struct/state`
    // 并拿到 503（P318 起既有行为，只监听 pageerror 时看不到）。这不是命令坞
    // 迁移引入的错误，单独记为"预期探测"，其余错误仍然必须为 0。
    const { page, errors, ignored, context } = await newPage(browser, ['/api/struct/state'])
    try {
      await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 120000 })
      await waitUntil(
        async () =>
          (await page.evaluate(
            () => window.__draftViewportApi?.commandState?.()?.drawingLoaded === true,
          )) === true,
        '图纸装载',
        60000,
      )
      await wait(600)

      const shell = await page.evaluate(() => {
        const dock = document.querySelector('[data-role="cad-command-dock"]')
        const input = document.querySelector('[data-role="cad-command-input"]')
        return {
          shell: dock !== null,
          primitive: dock?.classList.contains('bio-ui-command-dock') === true,
          legacyClass: dock?.classList.contains('bio-cad-cmd') === true,
          input: input !== null,
          history: dock?.querySelector('.bio-ui-command-history') !== null,
          historyRole: dock?.querySelector('.bio-ui-command-history')?.getAttribute('role') ?? null,
        }
      })
      expect(shell.shell, '② CAD 命令坞存在（data-role=cad-command-dock）')
      expect(shell.primitive, '② 命令坞走 CommandDock 壳（.bio-ui-command-dock）')
      expect(shell.legacyClass, '② 保留业务类名 bio-cad-cmd', String(shell.legacyClass))
      expect(shell.input, '② 输入框保留 data-role=cad-command-input')
      expect(shell.historyRole === 'log', '② 历史区 role=log', String(shell.historyRole))

      // 底部 dock 默认可能停在 AI/图层标签：先切到「命令」。
      const commandTab = page.locator('[class*="bio-dock-tab"]', { hasText: '命令' }).first()
      if ((await commandTab.count()) > 0) await commandTab.click()
      await wait(400)
      const typeCommand = async (text) => {
        const input = page.locator('[data-role="cad-command-input"]').first()
        await input.fill(text)
        await input.press('Enter')
        await wait(250)
      }

      await typeCommand('line')
      const linePrompt = await page.evaluate(() => {
        const row = document.querySelector('[data-role="cad-command-prompt"]')
        return { hidden: row?.hidden ?? true, text: row?.textContent?.trim() ?? '' }
      })
      expect(linePrompt.hidden === false, '② 命令提示行显示（shell prompt）')
      expect(/指定起点/.test(linePrompt.text), '② 提示文案「指定起点」', linePrompt.text)
      const chips = await page.locator('.bio-cad-cmd .bio-ui-command-chip').count()
      expect(chips === 2, '② 提示行带「完成 / 取消」chips', String(chips))

      await typeCommand('0,0')
      const secondPrompt = await page.evaluate(() =>
        document.querySelector('[data-role="cad-command-prompt"]')?.textContent?.trim() ?? '',
      )
      expect(/指定下一点/.test(secondPrompt), '② 提示推进到「指定下一点」', secondPrompt)

      const before = await page.evaluate(() => window.__draftViewportApi.editor.entities.length)
      await typeCommand('@1200,0')
      const after = await page.evaluate(() => window.__draftViewportApi.editor.entities.length)
      expect(after === before + 1, '② 坐标逐步输入落成一条线', `${before} → ${after}`)

      await typeCommand('not-a-command')
      const history = await page.evaluate(() =>
        [...document.querySelectorAll('.bio-cad-cmd-entry')].map((node) => node.textContent).join(' | '),
      )
      expect(/未知命令/.test(history), '② 未知命令进历史并报错', history.slice(-120))

      await page.keyboard.press('Escape')
      await wait(300)
      const promptAfterEsc = await page.evaluate(() => {
        const row = document.querySelector('[data-role="cad-command-prompt"]')
        return { hidden: row?.hidden ?? true }
      })
      expect(promptAfterEsc.hidden === true, '② Esc 取消后提示行收起')

      expect(
        ignored.some((line) => line.includes('/api/struct/state')),
        '② cad-only 的 struct 快照探测是预期 503（struct 插件未装配）',
        ignored.slice(0, 1).join(' | '),
      )
      expect(errors.length === 0, '② cad-only 阶段 0 非预期 pageerror / console error', errors.slice(0, 2).join(' | '))
      ok = ok && errors.length === 0
    } finally {
      await context.close()
    }
  })
  return ok
}

/* ─────────────────── ③ 组件 harness（同页面） ─────────────────── */

async function harnessPhase(browser) {
  await withServer('struct', 'harness', async ({ base }) => {
    // cad-only 没有装配 struct 插件：演示宿主仍会探测一次 `/api/struct/state`
    // 并拿到 503（P318 起既有行为，只监听 pageerror 时看不到）。这不是命令坞
    // 迁移引入的错误，单独记为"预期探测"，其余错误仍然必须为 0。
    const { page, errors, ignored, context } = await newPage(browser, ['/api/struct/state'])
    try {
      await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 120000 })
      await waitUntil(
        async () => (await page.evaluate(() => document.querySelector('.bio-shell') !== null)) === true,
        '外壳装配',
        60000,
      )

      const result = await page.evaluate(async () => {
        const ui = await import('/vendor/bio-ui/index.js')
        const host = document.createElement('div')
        host.id = 'p319-harness'
        host.style.position = 'fixed'
        host.style.left = '0'
        host.style.top = '0'
        host.style.width = '900px'
        host.style.zIndex = '99999'
        host.style.background = 'var(--bio-bg)'
        document.body.append(host)

        const out = {}

        /* Tree：展开/选中/重命名/键盘 */
        const renames = []
        const tree = ui.Tree({
          nodes: [
            {
              id: 'g',
              label: '材料',
              badge: '2',
              dataset: { 'data-group-header': 'demo-materials' },
              children: [
                { id: 'a', label: 'C30', dataset: { 'data-item-kind': 'material', 'data-item-id': '1' } },
                { id: 'b', label: 'C40', dataset: { 'data-item-kind': 'material', 'data-item-id': '2' } },
              ],
            },
          ],
          ariaLabel: '演示树',
          defaultExpanded: ['g'],
          onRename: (id, label) => renames.push([id, label]),
        })
        host.append(tree.element)
        out.treeRole = tree.element.getAttribute('role')
        const head = tree.element.querySelector('[data-group-header="demo-materials"]')
        out.treeExpanded = head?.getAttribute('aria-expanded')
        out.treeItems = tree.element.querySelectorAll('[role="treeitem"]').length
        out.treeFont = getComputedStyle(head).fontSize
        head?.focus()
        tree.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
        // 键盘事件落在 head 自己身上（roving tabindex）。
        head.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
        await new Promise((done) => setTimeout(done, 50))
        out.treeKeyboardActive = document.activeElement?.getAttribute('aria-level') ?? null
        tree.beginRename('a')
        const renameInput = tree.element.querySelector('.bio-ui-tree-rename')
        out.treeRenameInput = renameInput !== null
        if (renameInput !== null) {
          renameInput.value = 'C30 新'
          renameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        }
        out.treeRenamed = JSON.stringify(renames)
        tree.destroy()

        /* Table：排序/行选择/空态 */
        const table = ui.Table({
          columns: [
            { key: 'name', label: '名称', value: (row) => row.name },
            {
              key: 'force',
              label: '内力',
              value: (row) => row.force,
              numeric: true,
              unit: 'kN',
              sortValue: (row) => row.force,
            },
          ],
          rows: [
            { id: 'a', name: 'A', force: 12 },
            { id: 'b', name: 'B', force: -3 },
          ],
          rowKey: (row) => row.id,
          ariaLabel: '演示表',
          selectionMode: 'single',
          stickyHeader: true,
        })
        host.append(table.element)
        out.tableTag = table.element.querySelector('table')?.tagName ?? null
        out.tableSticky = getComputedStyle(table.element.querySelector('thead th')).position
        table.element.querySelectorAll('.bio-ui-table-sort')[1]?.dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        )
        out.tableAriaSort = table.element
          .querySelector('thead th:nth-child(2)')
          ?.getAttribute('aria-sort')
        out.tableFirstRow = table.element.querySelector('tbody tr')?.textContent?.trim() ?? ''
        table.element.querySelector('tbody tr')?.dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        )
        out.tableSelected = table.element
          .querySelector('tbody tr')
          ?.getAttribute('aria-selected')
        table.destroy()

        const emptyTable = ui.Table({
          columns: [{ key: 'x', label: 'X', value: (row) => row }],
          rows: [],
          rowKey: (_row, index) => `r${index}`,
          ariaLabel: '空表',
          emptyTitle: '没有数据',
        })
        host.append(emptyTable.element)
        out.tableEmpty =
          emptyTable.element.querySelector('.bio-ui-table-state')?.getAttribute('role') ?? null
        out.tableEmptyText = emptyTable.element.textContent?.includes('没有数据') ?? false
        emptyTable.destroy()

        /* PropertyInspector：可编辑 + 错误 */
        const changes = []
        const inspector = ui.PropertyInspector({
          groups: [
            {
              id: 'edit',
              title: '几何',
              rows: [
                {
                  id: 'depth',
                  label: '高度',
                  value: 600,
                  unit: 'mm',
                  kind: 'number',
                  onChange: (value, row) => changes.push([row.id, value]),
                },
                {
                  id: 'bad',
                  label: '宽度',
                  value: 0,
                  kind: 'number',
                  error: '宽度必须大于 0',
                },
              ],
            },
          ],
        })
        host.append(inspector.element)
        const numberInput = inspector.element.querySelectorAll('.bio-ui-inspector-input')[0]
        numberInput.value = '700'
        numberInput.dispatchEvent(new Event('change', { bubbles: true }))
        out.inspectorChange = JSON.stringify(changes)
        const bad = inspector.element.querySelector('.bio-ui-inspector-row.is-invalid')
        out.inspectorInvalid = bad !== null
        out.inspectorAlert = bad?.querySelector('.bio-ui-inspector-error')?.getAttribute('role') ?? null
        inspector.destroy()

        /* CommandDock：补全 + 提交 */
        const submitted = []
        const dock = ui.CommandDock({
          ariaLabel: '演示命令',
          completion: (text) => (text.startsWith('L') ? ['LINE', 'LAYER'] : []),
          onSubmit: (text) => submitted.push(text),
        })
        host.append(dock.element)
        const input = dock.element.querySelector('.bio-ui-command-input')
        input.value = 'L'
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
        out.dockOptions = dock.element.querySelectorAll('.bio-ui-command-option').length
        dock.setValue('LINE 0,0')
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        out.dockSubmitted = JSON.stringify(submitted)
        dock.appendHistory({ kind: 'error', text: '未知命令' })
        out.dockErrorEntry =
          dock.element.querySelector('.bio-ui-command-entry.is-error') !== null
        dock.destroy()

        host.remove()
        return out
      })

      expect(result.treeRole === 'tree', '③ Tree role=tree')
      expect(result.treeExpanded === 'true', '③ Tree 组头 aria-expanded=true', String(result.treeExpanded))
      expect(result.treeItems === 3, '③ Tree 渲染 3 行（组 + 2 子）', String(result.treeItems))
      expect(result.treeFont === '12px', '③ Tree 行字号 12px（与模型树一致的密度）', String(result.treeFont))
      expect(result.treeKeyboardActive === '2', '③ Tree ↓ 键把焦点移到子行（aria-level=2）', String(result.treeKeyboardActive))
      expect(result.treeRenameInput === true, '③ Tree beginRename 出现行内输入框')
      expect(result.treeRenamed === '[["a","C30 新"]]', '③ Tree 行内重命名提交（去掉首尾空白）', String(result.treeRenamed))

      expect(result.tableTag === 'TABLE', '③ Table 是语义 table')
      expect(result.tableSticky === 'sticky', '③ Table 表头 sticky', String(result.tableSticky))
      expect(result.tableAriaSort === 'ascending', '③ Table 表头排序 aria-sort=ascending', String(result.tableAriaSort))
      expect(/B/.test(result.tableFirstRow), '③ Table 排序后第一行是 B（-3 < 12）', String(result.tableFirstRow))
      expect(result.tableSelected === 'true', '③ Table 单选行 aria-selected=true', String(result.tableSelected))
      expect(result.tableEmpty === 'status', '③ Table 空态 role=status', String(result.tableEmpty))
      expect(result.tableEmptyText === true, '③ Table 空态显示业务文案')

      expect(result.inspectorChange === '[["depth",700]]', '③ PropertyInspector number 提交 700', String(result.inspectorChange))
      expect(result.inspectorInvalid === true, '③ PropertyInspector 错误行 is-invalid')
      expect(result.inspectorAlert === 'alert', '③ PropertyInspector 错误 role=alert', String(result.inspectorAlert))

      expect(result.dockOptions === 2, '③ CommandDock Tab 补全列出 2 个候选', String(result.dockOptions))
      expect(result.dockSubmitted === '["LINE 0,0"]', '③ CommandDock Enter 提交文本', String(result.dockSubmitted))
      expect(result.dockErrorEntry === true, '③ CommandDock 错误历史行 is-error')

      expect(errors.length === 0, '③ harness 阶段 0 pageerror / console error', errors.slice(0, 2).join(' | '))
    } finally {
      await context.close()
    }
  })
}

/* ─────────────────────────── main ─────────────────────────── */

let browser = null
try {
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  await structPhase(browser)
  await cadPhase(browser)
  await harnessPhase(browser)
} finally {
  if (browser !== null) await browser.close()
  const passed = checks.filter((check) => check.pass).length
  note('')
  note(`P319 真机验收：${passed} / ${checks.length} 通过`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  if (passed !== checks.length) process.exitCode = 1
}
