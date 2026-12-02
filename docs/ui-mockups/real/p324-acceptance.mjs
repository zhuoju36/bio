/**
 * P324 真机验收：UI 阶段三（正确性 + 虚拟化 + 迁移）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p324-acceptance.mjs
 *
 * 两段 profile：
 *  ① `struct` 业务：材料分区走虚拟 Tree；求解后底栏结果表走虚拟 Table；
 *     属性面板 PropertyInspector 仍可用；
 *  ② 页面内 harness：用 `/vendor/bio-ui/index.js` 在真实 Chromium 里实例化
 *     组件，验证 10k 行/节点的可见窗口、焦点/滚动/aria、补全活动项、对话框
 *     焦点归还与单例、toast 过渡 token、SVG 白名单、SearchBox destroy 幂等。
 *
 * 断言 ≥50；日志写 p324-verify-log.txt。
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
const LOG_PATH = resolve(HERE, 'p324-verify-log.txt')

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

const server = { port: 0 }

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
      ...(existsSync(DXF_MODULE) ? { DRAFT_MODULE: DXF_MODULE, DXF_MODULE, DXF_GEOM_MODULE } : {}),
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

async function withServer(profile, phaseName, fn) {
  server.port = await freePort()
  const base = `http://127.0.0.1:${server.port}/`
  const handle = startServer(profile, `/tmp/p324-acc-${phaseName}`)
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
    const location = typeof message.location === 'function' ? message.location().url ?? '' : ''
    const text = location === '' ? message.text() : `${message.text()} (${location})`
    if (shouldIgnore(text) || shouldIgnore(location)) {
      ignored.push(text)
      return
    }
    errors.push(text)
  })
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

/* ───────────────────── ① struct 业务 ───────────────────── */

async function structPhase(browser) {
  await withServer('struct', 'struct', async ({ base, profile }) => {
    expect(profile?.profile?.id === 'struct', '① 服务端 profile = struct', String(profile?.profile?.id))
    const { page, errors, context } = await newPage(browser)
    try {
      await page.goto(`${base}?workspace=portal-frame`, { waitUntil: 'load', timeout: 240000 })
      await page.waitForFunction(
        () => {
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

      // P336：材料组不再单独走 Tree，而是与其余 9 组同在 .bio-tree-scroll
      // 虚拟列表里（组头 +/−、role=button、Enter/Space 键盘）。
      const treeInfo = await page.evaluate(() => {
        const body = document.querySelector('.bio-tree-scroll')
        const head = body?.querySelector('[data-group-header="materials"]') ?? null
        return {
          body: body !== null,
          rows: document.querySelectorAll('.bio-tree-scroll .bio-tree-row').length,
          head: head !== null,
          first: body?.querySelector('[data-group-header]')?.getAttribute('data-group-header') ?? null,
          arrow: head?.children?.[0]?.textContent ?? null,
          ariaExpanded: head?.getAttribute('aria-expanded') ?? null,
          role: head?.getAttribute('role') ?? null,
          tabindex: head?.getAttribute('tabindex') ?? null,
          theads: document.querySelectorAll('.bio-model-tree thead').length,
        }
      })
      expect(treeInfo.body, '① 模型树有统一滚动 body（.bio-tree-scroll）')
      expect(treeInfo.rows <= 40, '① 虚拟列表只挂可见窗口行', String(treeInfo.rows))
      expect(treeInfo.theads === 0, '① 模型树容器内没有 thead（材料组不在表头行）', String(treeInfo.theads))
      expect(treeInfo.head, '① 材料组头在树 body 内（data-group-header 定位器）')
      expect(treeInfo.first === 'materials', '① 材料是树 body 的第 1 组', String(treeInfo.first))
      expect(treeInfo.arrow === '+', '① 折叠态只显示 + 符号', String(treeInfo.arrow))
      expect(treeInfo.ariaExpanded === 'false', '① 材料组默认折叠（aria-expanded=false）', String(treeInfo.ariaExpanded))
      expect(treeInfo.role === 'button', '① 组头 role=button（键盘可达）', String(treeInfo.role))
      expect(treeInfo.tabindex === '0', '① 组头 tabindex=0', String(treeInfo.tabindex))

      await page.evaluate(() => {
        document.querySelector('.bio-tree-scroll [data-group-header="materials"]')?.focus()
      })
      await page.keyboard.press('Enter')
      await wait(500)
      const expanded = await page.evaluate(() => {
        const head = document.querySelector('.bio-tree-scroll [data-group-header="materials"]')
        return {
          ariaExpanded: head?.getAttribute('aria-expanded'),
          arrow: head?.children?.[0]?.textContent ?? null,
          active: document.activeElement === head,
        }
      })
      expect(expanded.ariaExpanded === 'true', '① 键盘 Enter 展开材料组', String(expanded.ariaExpanded))
      expect(expanded.arrow === '−', '① 展开态只显示 − 符号', String(expanded.arrow))
      expect(expanded.active === true, '① 展开后焦点仍在组头（虚拟列表重绘不丢焦点）')
      await page.keyboard.press(' ')
      await wait(500)
      expect(
        (await page.evaluate(() =>
          document
            .querySelector('.bio-tree-scroll [data-group-header="materials"]')
            ?.getAttribute('aria-expanded'),
        )) === 'false',
        '① 键盘 Space 折叠材料组',
      )

      /* 展开材料组并点一行，让属性面板出现属性/值表 */
      await page.evaluate(() => {
        document.querySelector('.bio-tree-scroll [data-group-header="materials"]')?.click()
      })
      await wait(500)
      const materialRow = page.locator('.bio-tree-scroll [data-item-kind="material"]').first()
      if ((await materialRow.count()) > 0) await materialRow.click()
      await wait(900)

      /* 属性面板仍走 PropertyInspector */
      const inspector = await page.evaluate(() => {
        const panel = document.querySelector('.bio-properties')
        const inspector = panel?.querySelector('.bio-ui-inspector') ?? null
        const table = panel?.querySelector('table.bio-properties-table') ?? null
        return {
          inspector: inspector !== null,
          rows: table === null ? 0 : table.querySelectorAll('tbody tr').length,
        }
      })
      expect(inspector.inspector, '① 属性面板走 PropertyInspector（.bio-ui-inspector）')
      expect(inspector.rows >= 2, '① 属性表有数据行', String(inspector.rows))

      /* 求解 → 底栏结果表走 Table 虚拟窗口 */
      const solveResponse = page.waitForResponse(
        (response) => response.url().includes('/api/solve') && response.request().method() === 'POST',
        { timeout: 120000 },
      )
      await page.evaluate(() => document.body.focus())
      await page.keyboard.press('F5')
      const solved = await solveResponse
      expect(solved.status() === 200, '① 求解返回 200')
      await wait(2500)
      await closeDialogs(page)

      const dockTab = page.locator('.bio-dock-tab', { hasText: '结果表' }).first()
      expect((await dockTab.count()) > 0, '① 底栏有「结果表」dock 标签')
      await dockTab.click()
      await wait(1000)
      await page.waitForSelector('.bio-bottom-tables .bio-ui-table', { timeout: 30000 })
      const bottom = await page.evaluate(() => {
        const table = document.querySelector('.bio-bottom-tables .bio-ui-table')
        const el = table?.querySelector('table') ?? null
        const rows = el === null ? [] : [...el.querySelectorAll('tbody tr')]
        const dataRows = rows.filter((row) => !row.classList.contains('bio-ui-table-spacer'))
        return {
          table: table !== null,
          ariaRowCount: el?.getAttribute('aria-rowcount') ?? null,
          heads: el === null ? [] : [...el.querySelectorAll('thead th')].map((th) => th.textContent?.trim() ?? ''),
          dataRows: dataRows.length,
          tabStops: dataRows.filter((row) => row.tabIndex === 0).length,
          virtual: table?.classList.contains('bio-ui-table--virtual') === true,
        }
      })
      expect(bottom.table, '① 底栏结果表走 Table 模式组件（.bio-bottom-tables .bio-ui-table）')
      expect(bottom.virtual, '① 底栏结果表开启虚拟窗口')
      expect(bottom.ariaRowCount !== null, '① 底栏表带 aria-rowcount', String(bottom.ariaRowCount))
      expect(bottom.heads.includes('工况'), '① 底栏表保留工况列', JSON.stringify(bottom.heads))
      expect(bottom.heads.some((head) => head.includes('位移')), '① 底栏表保留最大位移列', JSON.stringify(bottom.heads))
      expect(bottom.dataRows >= 1, '① 底栏表渲染数据行', String(bottom.dataRows))
      expect(bottom.dataRows <= 40, '① 底栏表只挂可见窗口行', String(bottom.dataRows))
      expect(bottom.tabStops === 1, '① 底栏表初始有一个 roving tab stop', String(bottom.tabStops))

      expect(errors.length === 0, '① struct 阶段 0 pageerror / console error', errors.slice(0, 3).join(' | '))
    } finally {
      await context.close()
    }
  })
}

/* ───────────────────── ② 页面内 harness ───────────────────── */

async function harnessPhase(browser) {
  await withServer('struct', 'harness', async ({ base }) => {
    const { page, errors, context } = await newPage(browser, ['/api/struct/state'])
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
        host.id = 'p324-harness'
        Object.assign(host.style, {
          position: 'fixed',
          left: '0',
          top: '0',
          width: '980px',
          height: '700px',
          zIndex: '99999',
          background: 'var(--bio-bg)',
          overflow: 'auto',
        })
        document.body.append(host)
        const out = {}

        /* ── Table：10k 行虚拟窗口 + 排序原始下标 + 焦点/滚动 ── */
        const rows = Array.from({ length: 10000 }, (_value, index) => ({
          id: `r${index}`,
          name: `构件 ${index}`,
          force: 10000 - index,
        }))
        const columns = [
          { key: 'name', label: '名称', value: (row) => row.name },
          {
            key: 'force',
            label: '内力',
            value: (row) => row.force,
            numeric: true,
            unit: 'kN',
            sortValue: (row) => row.force,
          },
        ]
        const table = ui.Table({
          columns,
          rows,
          rowKey: (row) => row.id,
          ariaLabel: '大结果表',
          virtualize: true,
          rowHeight: 26,
          overscan: 4,
          fallbackViewportHeight: 400,
        })
        host.append(table.element)
        table.element.style.height = '420px'
        const tableEl = table.element.querySelector('table')
        const dataRows = () =>
          [...table.element.querySelectorAll('tbody tr')].filter(
            (row) => !row.classList.contains('bio-ui-table-spacer'),
          )
        out.tableRowCount = tableEl.getAttribute('aria-rowcount')
        out.tableDomRows = dataRows().length
        out.tableDomNodes = table.element.querySelectorAll('*').length + 1
        out.tableFirst = dataRows()[0]?.dataset.rowKey ?? null
        out.tableTabStops = dataRows().filter((row) => row.tabIndex === 0).length
        const scrollHost = table.element.querySelector('.bio-ui-table-scroll')
        out.tableScrollHeight = scrollHost.scrollHeight
        out.tableClientHeight = scrollHost.clientHeight
        scrollHost.scrollTop = scrollHost.scrollHeight
        out.tableScrollTopSet = scrollHost.scrollTop
        scrollHost.dispatchEvent(new Event('scroll'))
        out.tableLast = dataRows().at(-1)?.dataset.rowKey ?? null
        out.tableTailDomRows = dataRows().length
        table.focus('r5000')
        out.tableFocus = document.activeElement?.dataset?.rowKey ?? null
        out.tableFocusScroll = scrollHost.scrollTop
        // 排序：先清掉行焦点并回到顶部，避免"排序后恢复焦点"把窗口拉回 r5000。
        document.activeElement?.blur?.()
        scrollHost.scrollTop = 0
        scrollHost.dispatchEvent(new Event('scroll'))
        table.element.querySelectorAll('.bio-ui-table-sort')[1].dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        )
        out.tableSortAscFirst = dataRows()[0]?.dataset.rowKey ?? null
        out.tableSortAscAria = table.element.querySelectorAll('thead th')[1].getAttribute('aria-sort')
        table.element.querySelectorAll('.bio-ui-table-sort')[1].dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        )
        out.tableSortFirst = dataRows()[0]?.dataset.rowKey ?? null
        out.tableSortAria = table.element.querySelectorAll('thead th')[1].getAttribute('aria-sort')
        out.tableAfterSortDom = dataRows().length
        scrollHost.scrollTop = 0
        scrollHost.dispatchEvent(new Event('scroll'))
        table.focus('r7')
        const beforeFocus = document.activeElement?.dataset?.rowKey ?? null
        table.update({ rows: [...rows] })
        out.tableUpdateFocus = document.activeElement?.dataset?.rowKey ?? null
        out.tableBeforeFocus = beforeFocus
        table.destroy()

        /* 惰性 100k 行：只为可见行构造对象 */
        let built = 0
        const lazy = {
          rowCount: 100000,
          rowAt(index) {
            built += 1
            return { id: `l${index}`, name: `惰性 ${index}`, force: index }
          },
          rowKeyAt(index) {
            return `l${index}`
          },
        }
        const lazyTable = ui.Table({
          columns,
          rows: [],
          lazy,
          rowKey: (row) => row.id,
          ariaLabel: '惰性大表',
          virtualize: true,
          rowHeight: 26,
          overscan: 4,
          fallbackViewportHeight: 400,
        })
        host.append(lazyTable.element)
        lazyTable.element.style.height = '420px'
        out.lazyBuilt = built
        out.lazyRows = [...lazyTable.element.querySelectorAll('tbody tr')].filter(
          (row) => !row.classList.contains('bio-ui-table-spacer'),
        ).length
        out.lazyRowCount = lazyTable.element.querySelector('table').getAttribute('aria-rowcount')
        lazyTable.destroy()

        /* ── Tree：10k 节点虚拟窗口 + 展开/焦点 + 重命名 ── */
        const children = Array.from({ length: 10000 }, (_value, index) => ({
          id: `n${index}`,
          label: `节点 ${index}`,
        }))
        const treeNodes = () => [{ id: 'root', label: '全部', children }]
        const renames = []
        const tree = ui.Tree({
          nodes: treeNodes(),
          ariaLabel: '大模型树',
          defaultExpanded: ['root'],
          virtualize: true,
          rowHeight: 24,
          overscan: 4,
          fallbackViewportHeight: 400,
          onRename: (id, label) => renames.push([id, label]),
        })
        host.append(tree.element)
        tree.element.style.height = '420px'
        const treeItems = () => [...tree.element.querySelectorAll('.bio-ui-tree-item')]
        out.treeVirtual = tree.element.classList.contains('bio-ui-tree--virtual')
        out.treeDomRows = treeItems().length
        out.treeFirst = treeItems()[0]?.dataset.treeId ?? null
        out.treeLevel = treeItems()[1]?.getAttribute('aria-level') ?? null
        tree.element.scrollTop = tree.element.scrollHeight
        tree.element.dispatchEvent(new Event('scroll'))
        out.treeLast = treeItems().at(-1)?.dataset.treeId ?? null
        out.treeTailRows = treeItems().length
        out.treeScrollBefore = tree.element.scrollTop
        out.treeScrollHeight = tree.element.scrollHeight
        out.treeClientHeight = tree.element.clientHeight
        tree.focus('n5000')
        out.treeFocus = document.activeElement?.dataset?.treeId ?? null
        out.treeFocusScroll = tree.element.scrollTop
        // 键盘 ↓：从 n5000 移到 n5001。
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
        out.treeDown = document.activeElement?.dataset?.treeId ?? null
        // 行内重命名：失焦提交不抢焦点、不删点击目标。
        tree.beginRename('n0')
        const renameInput = tree.element.querySelector('.bio-ui-tree-rename')
        renameInput.value = '节点 0 新'
        const outside = document.createElement('button')
        outside.textContent = '外部'
        host.append(outside)
        outside.focus()
        await new Promise((done) => setTimeout(done, 30))
        out.renameBlurFocus = document.activeElement === outside
        out.renameCommitted = tree.element.querySelector('.bio-ui-tree-rename') === null
        out.renameValue = JSON.stringify(renames).includes('节点 0 新')
        outside.remove()
        // 重命名期间 update 不重绘输入框。
        tree.beginRename('n1')
        const inputBefore = tree.element.querySelector('.bio-ui-tree-rename')
        tree.update({ nodes: treeNodes() })
        const inputAfter = tree.element.querySelector('.bio-ui-tree-rename')
        out.renameUpdateKept = inputBefore === inputAfter && inputAfter !== null
        inputAfter.value = '节点 1 新'
        inputAfter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        out.renameEnter = tree.element.querySelector('.bio-ui-tree-rename') === null
        out.renameEvents = JSON.stringify(renames)
        tree.destroy()

        /* ── CommandDock：aria-activedescendant / Enter 选补全 ── */
        const submitted = []
        const dock = ui.CommandDock({
          ariaLabel: '演示命令',
          completion: (text) => (text.startsWith('L') ? ['LINE', 'LAYER'] : []),
          onSubmit: (text) => submitted.push(text),
        })
        host.append(dock.element)
        const dockInput = dock.element.querySelector('.bio-ui-command-input')
        dockInput.value = 'L'
        dockInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
        const options = [...dock.element.querySelectorAll('.bio-ui-command-option')]
        out.dockOptions = options.length
        out.dockActive = dockInput.getAttribute('aria-activedescendant')
        out.dockFirstOptionId = options[0]?.id ?? null
        dockInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
        out.dockActiveDown = dockInput.getAttribute('aria-activedescendant')
        out.dockSecondOptionId = options[1]?.id ?? null
        dockInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        out.dockValue = dockInput.value
        out.dockSubmitted = JSON.stringify(submitted)
        out.dockActiveAfter = dockInput.getAttribute('aria-activedescendant')
        out.dockExpanded = dockInput.getAttribute('aria-expanded')
        out.dockFocused = document.activeElement === dockInput
        dock.destroy()

        /* ── Dialog：焦点归还 + 单例不重复 append ── */
        const opener = document.createElement('button')
        opener.textContent = '打开'
        host.append(opener)
        opener.focus()
        const dialog = ui.openDialog({ id: 'p324.dialog', title: '焦点归还' })
        out.dialogOpen = document.querySelector('.bio-dialog-layer [data-dialog-id="p324.dialog"]') !== null
        dialog.close()
        out.dialogRestored = document.activeElement === opener
        const shellA = ui.openDialogShell({
          id: 'p324.shell',
          title: '壳',
          content: document.createElement('div'),
          actions: [{ label: '取消', closeOnClick: true }],
        })
        const shellB = ui.openDialogShell({
          id: 'p324.shell',
          title: '壳（重复）',
          content: document.createElement('div'),
          actions: [{ label: '保存' }],
        })
        out.shellSame = shellA === shellB
        out.shellBodies = document.querySelectorAll('.bio-dialog-shell-body').length
        out.shellActions = document.querySelectorAll('.bio-dialog-shell-actions').length
        shellA.close()

        /* ── Toast：--bio-dur-base 过渡真的生效 ── */
        const toastContainer = document.createElement('div')
        host.append(toastContainer)
        const toasts = ui.createToastHost({ container: toastContainer, holdMs: 4000, fadeMs: 240 })
        toasts.show('保存成功', 'success')
        const toastEl = toastContainer.querySelector('.bio-toast')
        const toastStyle = getComputedStyle(toastEl)
        out.toastDuration = toastStyle.transitionDuration
        out.toastProperty = toastStyle.transitionProperty
        toasts.destroy()
        toastContainer.remove()

        /* ── Ribbon：command.icon 白名单净化 ── */
        out.svgScript = ui.sanitizeSvgIcon('<svg onload="alert(1)"><script>alert(1)</script></svg>')
        out.svgValid = ui.sanitizeSvgIcon('<svg viewBox="0 0 16 16"><path d="M2 8h12"/></svg>')
        const ribbon = ui.createRibbon({ tabs: [{ id: 't', title: '测试' }] })
        host.append(ribbon.root)
        ribbon.registerCommand({
          id: 'p324.icon.ok',
          title: '合法图标',
          tab: 't',
          group: 'g',
          icon: '<svg viewBox="0 0 16 16"><path d="M2 8h12"/></svg>',
        })
        ribbon.registerCommand({
          id: 'p324.icon.bad',
          title: '坏图标',
          tab: 't',
          group: 'g',
          icon: '<svg onload="alert(1)"><script>alert(1)</script></svg>',
        })
        out.ribbonOkSvg = document.querySelector('[data-command="p324.icon.ok"] svg') !== null
        const badIcon = document.querySelector('[data-command="p324.icon.bad"] .bio-shell-ribbon-icon')
        out.ribbonBadHtml = badIcon?.innerHTML ?? null
        out.ribbonBadText = badIcon?.textContent ?? null

        /* ── SearchBox：destroy 幂等（独立 iframe，避免与外壳样式共表） ── */
        const frame = document.createElement('iframe')
        document.body.append(frame)
        const fdoc = frame.contentDocument
        const searchA = ui.SearchBox({ ariaLabel: '搜索 A' }, { doc: fdoc })
        const searchB = ui.SearchBox({ ariaLabel: '搜索 B', value: '荷载' }, { doc: fdoc })
        fdoc.body.append(searchA.element, searchB.element)
        searchA.destroy()
        searchA.destroy()
        searchA.destroy()
        out.searchStyleAlive = fdoc.getElementById('bio-ui.primitives') !== null
        out.searchBValue = searchB.value
        out.searchBHeight = fdoc.defaultView.getComputedStyle(searchB.input).height
        searchB.destroy()
        out.searchStyleGone = fdoc.getElementById('bio-ui.primitives') === null
        frame.remove()

        host.remove()
        return out
      })

      /* Table */
      expect(result.tableRowCount === '10001', '② Table 10k 行 aria-rowcount', String(result.tableRowCount))
      expect(result.tableDomRows > 0 && result.tableDomRows <= 24, '② Table 只挂可见窗口行', String(result.tableDomRows))
      expect(result.tableDomNodes < 300, '② Table DOM 节点常数级', String(result.tableDomNodes))
      expect(result.tableFirst === 'r0', '② Table 初始第一行 r0', String(result.tableFirst))
      expect(result.tableTabStops === 1, '② Table 初始一个 roving tab stop', String(result.tableTabStops))
      expect(result.tableLast === 'r9999', '② Table 滚到底最后一行 r9999', `${result.tableLast} h=${result.tableScrollHeight} c=${result.tableClientHeight} top=${result.tableScrollTopSet}`)
      expect(result.tableTailDomRows <= 24, '② Table 滚动后仍只保留窗口行', String(result.tableTailDomRows))
      expect(result.tableFocus === 'r5000', '② Table focus(key) 定位窗口外行', String(result.tableFocus))
      expect(result.tableFocusScroll > 0, '② Table focus 先滚动到该行', String(result.tableFocusScroll))
      expect(result.tableSortAscFirst === 'r9999', '② Table 第一次排序升序第一行 r9999', String(result.tableSortAscFirst))
      expect(result.tableSortAscAria === 'ascending', '② Table 升序 aria-sort=ascending', String(result.tableSortAscAria))
      expect(result.tableSortFirst === 'r0', '② Table 再点一次降序第一行 r0', String(result.tableSortFirst))
      expect(result.tableSortAria === 'descending', '② Table 排序 aria-sort=descending', String(result.tableSortAria))
      expect(result.tableAfterSortDom <= 30, '② Table 排序后 DOM 仍是窗口行', String(result.tableAfterSortDom))
      expect(result.tableBeforeFocus === 'r7', '② Table update 前焦点 r7', String(result.tableBeforeFocus))
      expect(result.tableUpdateFocus === 'r7', '② Table update 后焦点仍是 r7', String(result.tableUpdateFocus))
      expect(result.lazyBuilt > 0 && result.lazyBuilt < 80, '② Table 惰性 100k 行只构造可见对象', String(result.lazyBuilt))
      expect(result.lazyRows > 0 && result.lazyRows <= 24, '② Table 惰性行窗口行数', String(result.lazyRows))
      expect(result.lazyRowCount === '100001', '② Table 惰性行 aria-rowcount', String(result.lazyRowCount))

      /* Tree */
      expect(result.treeVirtual === true, '② Tree 虚拟模式类名')
      expect(result.treeDomRows > 0 && result.treeDomRows <= 24, '② Tree 只挂可见窗口节点', String(result.treeDomRows))
      expect(result.treeFirst === 'root', '② Tree 第一行 root', String(result.treeFirst))
      expect(result.treeLevel === '2', '② Tree 拍平后 aria-level=2', String(result.treeLevel))
      expect(result.treeLast === 'n9999', '② Tree 滚到底最后节点 n9999', String(result.treeLast))
      expect(result.treeTailRows <= 24, '② Tree 滚动后仍只保留窗口节点', String(result.treeTailRows))
      expect(result.treeFocus === 'n5000', '② Tree focus(id) 定位窗口外节点', String(result.treeFocus))
      expect(result.treeFocusScroll > 0, '② Tree focus 先滚动到该节点', `${result.treeFocusScroll} before=${result.treeScrollBefore} h=${result.treeScrollHeight} c=${result.treeClientHeight}`)
      expect(result.treeDown === 'n5001', '② Tree ↓ 键移到窗口内下一节点', String(result.treeDown))
      expect(result.renameBlurFocus === true, '② Tree 行内重命名失焦不抢焦点')
      expect(result.renameCommitted === true, '② Tree 失焦提交结束重命名')
      expect(result.renameValue === true, '② Tree 失焦提交标签原位更新')
      expect(result.renameUpdateKept === true, '② Tree 重命名期间 update 不重绘输入框')
      expect(result.renameEnter === true, '② Tree 重命名 Enter 提交')
      expect(result.renameEvents === '[["n0","节点 0 新"],["n1","节点 1 新"]]', '② Tree 重命名回调内容', String(result.renameEvents))

      /* CommandDock */
      expect(result.dockOptions === 2, '② CommandDock 补全 2 个候选', String(result.dockOptions))
      expect(result.dockActive === result.dockFirstOptionId, '② CommandDock aria-activedescendant=首项', String(result.dockActive))
      expect(result.dockActiveDown === result.dockSecondOptionId, '② CommandDock ↓ 同步活动项', String(result.dockActiveDown))
      expect(result.dockValue === 'LAYER', '② CommandDock Enter 选补全候选', String(result.dockValue))
      expect(result.dockSubmitted === '[]', '② CommandDock Enter 不提交半截命令', String(result.dockSubmitted))
      expect(result.dockActiveAfter === null, '② CommandDock 收起清空 aria-activedescendant', String(result.dockActiveAfter))
      expect(result.dockExpanded === 'false', '② CommandDock 收起 aria-expanded=false', String(result.dockExpanded))
      expect(result.dockFocused === true, '② CommandDock 选完补全焦点仍在输入框')

      /* Dialog */
      expect(result.dialogOpen === true, '② Dialog 打开')
      expect(result.dialogRestored === true, '② Dialog 关闭焦点回到打开者')
      expect(result.shellSame === true, '② DialogShell 同 id 复用同一个句柄')
      expect(result.shellBodies === 1, '② DialogShell 单例不重复 append 正文', String(result.shellBodies))
      expect(result.shellActions === 1, '② DialogShell 单例不重复 append 页脚', String(result.shellActions))

      /* Toast */
      expect(result.toastDuration.includes('0.18s') || result.toastDuration.includes('180ms'), '② Toast 过渡时长取 --bio-dur-base', String(result.toastDuration))
      expect(result.toastProperty.includes('opacity'), '② Toast 过渡作用于 opacity', String(result.toastProperty))

      /* Ribbon / SVG */
      expect(result.svgScript === '', '② sanitizeSvgIcon 拒绝 script/on*')
      expect(result.svgValid.length > 0, '② sanitizeSvgIcon 保留合法 SVG')
      expect(result.ribbonOkSvg === true, '② Ribbon 合法图标渲染成 svg')
      expect(!String(result.ribbonBadHtml).includes('<svg') && !String(result.ribbonBadHtml).includes('<script'), '② Ribbon 非法图标不写 SVG/script', String(result.ribbonBadHtml))
      expect(result.ribbonBadText === '坏', '② Ribbon 非法图标退化首字', String(result.ribbonBadText))

      /* SearchBox */
      expect(result.searchStyleAlive === true, '② SearchBox 重复 destroy 不摘别人的样式')
      expect(result.searchBValue === '荷载', '② SearchBox 另一个实例仍可用')
      expect(result.searchBHeight !== '0px', '② SearchBox 另一个实例仍有样式高度', String(result.searchBHeight))
      expect(result.searchStyleGone === true, '② 最后一个 SearchBox 销毁移除样式')

      expect(errors.length === 0, '② harness 阶段 0 pageerror / console error', errors.slice(0, 3).join(' | '))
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
  await harnessPhase(browser)
} finally {
  if (browser !== null) await browser.close()
  const passed = checks.filter((check) => check.pass).length
  note('')
  note(`P324 真机验收：${passed} / ${checks.length} 通过`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  if (passed !== checks.length) process.exitCode = 1
}
