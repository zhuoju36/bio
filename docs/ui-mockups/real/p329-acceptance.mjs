/**
 * P329 真机验收：Table 可选列布局（列宽拖拽/自适应/列显隐/持久化/多级表头）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p329-acceptance.mjs
 *
 * 两段 profile：
 *  ① `struct` 业务：求解后底栏「结果表」启用列宽拖拽/表头列菜单；拖拽、
 *     隐藏/显示、键盘菜单、双击自适应、刷新后状态保持、虚拟窗口不退化；
 *  ② 页面内 harness（真实 Chromium + `/vendor/bio-ui/index.js`）：10k 行虚拟表、
 *     拖拽精确像素/夹取、溢出时其余列不被压成 0、双击贴合内容、按 tableId
 *     持久化、多级表头 colspan/rowspan、排序与焦点保持。
 *
 * 断言 ≥25；日志写 p329-verify-log.txt。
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
const LOG_PATH = resolve(HERE, 'p329-verify-log.txt')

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
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(server.port),
      BIO_PROFILE: profile,
      BIO_DATA_DIR: dataDir,
      BIO_WORKSPACE_DIR: workspaceDir,
      ...(existsSync(FEMRS_MODULE) ? { FEMRS_MODULE } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', () => {})
  child.stderr.on('data', () => {})
  return { child }
}

async function withServer(profile, phaseName, fn) {
  server.port = await freePort()
  const base = `http://127.0.0.1:${server.port}/`
  const handle = startServer(profile, `/tmp/p329-acc-${phaseName}`)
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
    note(`演示服务启动（BIO_PROFILE=${profile}）：${base}`)
    await fn({ base })
  } finally {
    try {
      handle.child.kill('SIGTERM')
    } catch {
      // 服务可能已经退出。
    }
    await wait(300)
  }
}

async function newPage(browser) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const text = `${message.text()} (${message.location().url ?? ''})`
    if (text.includes('/api/struct/state') || text.includes('/api/steel/state')) return
    errors.push(text)
  })
  page.on('response', (response) => {
    if (response.status() >= 500) errors.push(`HTTP ${response.status()} ${response.url()}`)
  })
  return { page, errors, context }
}

async function ready(page) {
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
  await wait(900)
}

async function clickRibbonTab(page, text) {
  const tab = page.locator('.bio-shell-ribbon-tab', { hasText: text }).first()
  await tab.waitFor({ timeout: 30000 })
  await tab.click()
  await wait(250)
}

async function solveOnce(page) {
  await clickRibbonTab(page, '分析')
  const button = page.locator('[data-command="struct.analysis.solve"]').first()
  await button.waitFor({ state: 'visible', timeout: 30000 })
  await button.click()
  await waitUntil(
    async () =>
      await page.evaluate(async () => {
        const state = await (await fetch('/api/struct/state')).json()
        return state?.run !== null && state?.run !== undefined && state?.stale === false
      }),
    '真机求解完成',
    300000,
    300,
  )
  await wait(1200)
}

/** 打开底栏「结果表」；没有结果时先补一次求解。 */
async function openResultsDock(page) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const tab = page.locator('.bio-dock-tab', { hasText: '结果表' }).first()
    if ((await tab.count()) === 0) {
      await wait(500)
      continue
    }
    await tab.click()
    const found = await waitUntil(
      async () => await page.evaluate(() => document.querySelector('.bio-bottom-tables[data-tab="results"] .bio-ui-table') !== null),
      '底栏结果表挂载',
      15000,
      200,
    ).catch(() => false)
    if (found) return
    await solveOnce(page)
  }
  throw new Error('底栏结果表没有挂载')
}

/** 读取底栏结果表的 DOM/布局快照。 */
const bottomInfo = (page) =>
  page.evaluate(() => {
    const sections = [...document.querySelectorAll('.bio-bottom-tables')]
    const section =
      sections.find((entry) => entry.dataset.tab === 'results' && entry.getClientRects().length > 0) ??
      sections.find((entry) => entry.dataset.tab === 'results') ??
      null
    const root = section?.querySelector('.bio-ui-table') ?? null
    if (root === null) return { root: false }
    const table = root.querySelector('table')
    const scroll = root.querySelector('.bio-ui-table-scroll')
    const headers = [...table.querySelectorAll('thead th')].filter(
      (th) => !th.classList.contains('bio-ui-table-filler'),
    )
    const dataRows = [...table.querySelectorAll('tbody tr')].filter(
      (row) => !row.classList.contains('bio-ui-table-spacer'),
    )
    return {
      root: true,
      classes: root.className,
      headers: headers.map((th) => ({
        key: th.dataset.columnKey ?? null,
        label: th.textContent.trim(),
        width: Math.round(th.getBoundingClientRect().width),
      })),
      dataRows: dataRows.length,
      rowCells: dataRows[0]?.querySelectorAll('td').length ?? 0,
      cols: table.querySelectorAll('colgroup col').length,
      fillers: table.querySelectorAll('.bio-ui-table-filler').length,
      resizers: root.querySelectorAll('.bio-ui-table-resizer').length,
      menus: root.querySelectorAll('.bio-ui-table-column-menu-button').length,
      headerPosition: headers[0] === undefined ? null : getComputedStyle(headers[0]).position,
      scrollWidth: scroll?.scrollWidth ?? 0,
      clientWidth: scroll?.clientWidth ?? 0,
    }
  })

async function dragResizer(page, locator, deltaX) {
  const box = await locator.boundingBox()
  if (box === null) throw new Error('列分隔线不可见')
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + deltaX, y, { steps: 8 })
  await page.mouse.up()
  await wait(250)
}

/* ───────────────────── ① 底栏结果表 ───────────────────── */

async function structPhase(browser) {
  await withServer('struct', 'struct', async ({ base }) => {
    const { page, errors, context } = await newPage(browser)
    try {
      await page.goto(`${base}?workspace=portal-frame`, { waitUntil: 'load', timeout: 240000 })
      await ready(page)
      expect(true, '① 门式刚架打开（模型树 / 画布就绪）')
      await solveOnce(page)
      expect(true, '① 分析 → 求解完成（run 且 stale=false）')
      await openResultsDock(page)

      const info = await bottomInfo(page)
      expect(info.root === true, '① 底栏结果表走统一 Table')
      expect(String(info.classes).includes('bio-ui-table--virtual'), '① 底栏结果表仍是虚拟窗口', String(info.classes))
      expect(String(info.classes).includes('bio-ui-table--columns'), '① 底栏结果表启用列布局', String(info.classes))
      expect(info.headers.length === 6, '① 底栏结果表保留 6 列', String(info.headers.length))
      expect(info.cols === 7, '① colgroup = 6 数据列 + 1 填充列', String(info.cols))
      expect(info.resizers === 6 && info.menus === 6, '① 每列都有分隔线与列菜单', `${info.resizers}/${info.menus}`)
      expect(info.fillers >= 1, '① 填充列吸收剩余宽度', String(info.fillers))
      expect(info.headerPosition === 'sticky', '① 单级表头仍是粘性表头（列布局不覆盖 position）', String(info.headerPosition))
      expect(info.dataRows > 0 && info.dataRows <= 40, '① 底栏表只挂可见窗口行', String(info.dataRows))
      const caseBefore = info.headers.find((header) => header.key === 'case')
      expect(caseBefore !== undefined, '① 找到工况列')

      // 拖拽第一列 +50px：显式列宽是精确像素（填充列吸收剩余）。
      const firstResizer = page.locator('.bio-bottom-tables[data-tab="results"] .bio-ui-table-resizer').first()
      await dragResizer(page, firstResizer, 50)
      let after = await bottomInfo(page)
      const caseAfter = after.headers.find((header) => header.key === 'case')
      expect(
        caseAfter !== undefined && Math.abs(caseAfter.width - (caseBefore.width + 50)) <= 2,
        '① 拖拽第一列 +50px 生效',
        `${caseBefore.width} → ${caseAfter?.width}`,
      )
      const stored = await page.evaluate(() => localStorage.getItem('bio-ui.table.workbench.tables.results'))
      const parsed = stored === null ? null : JSON.parse(stored)
      expect(parsed?.version === 1, '① 列布局持久化 schema version=1', String(parsed?.version))
      expect(parsed?.widths?.case === caseAfter?.width, '① 持久化列宽 = 实际列宽', JSON.stringify(parsed?.widths))
      expect(parsed?.hidden?.length === 0, '① 初始无隐藏列')

      // 隐藏「支座反力」→ 表头/数据行同步少一列。
      const beforeHide = after.headers.length
      await page
        .locator('.bio-bottom-tables[data-tab="results"] .bio-ui-table-column-menu-button[data-column-key="reaction"]')
        .click()
      await page.waitForSelector('.bio-ui-menu', { timeout: 5000 })
      const menuLabels = await page.locator('.bio-ui-menu [role="menuitemcheckbox"]').allTextContents()
      expect(menuLabels.some((label) => label.includes('支座反力')), '① 列菜单列出全部叶子列', menuLabels.join(' / '))
      await page
        .locator('.bio-ui-menu [role="menuitemcheckbox"]')
        .filter({ hasText: '支座反力' })
        .click()
      await wait(400)
      after = await bottomInfo(page)
      expect(after.headers.length === beforeHide - 1, '① 菜单隐藏「支座反力」后少一列', String(after.headers.length))
      expect(after.rowCells === after.headers.length + 1, '① 数据行同步少一个单元格', String(after.rowCells))
      const hiddenStored = JSON.parse(
        (await page.evaluate(() => localStorage.getItem('bio-ui.table.workbench.tables.results'))) ?? '{}',
      )
      expect(
        Array.isArray(hiddenStored.hidden) && hiddenStored.hidden.includes('reaction'),
        '① 隐藏列写入持久化',
        JSON.stringify(hiddenStored.hidden),
      )

      // 刷新：结果仍在时直接读持久化布局；结果失效则补一次求解。
      await page.goto(`${base}?workspace=portal-frame`, { waitUntil: 'load', timeout: 240000 })
      await ready(page)
      await openResultsDock(page)
      let restored = await bottomInfo(page)
      if (restored.root !== true) {
        await solveOnce(page)
        await openResultsDock(page)
        restored = await bottomInfo(page)
      }
      expect(restored.root === true, '① 刷新后结果表重新挂载')
      const restoredCase = restored.headers.find((header) => header.key === 'case')
      expect(
        restoredCase !== undefined && Math.abs(restoredCase.width - caseAfter.width) <= 2,
        '① 刷新后列宽保持',
        `${caseAfter.width} → ${restoredCase?.width}`,
      )
      expect(
        restored.headers.some((header) => header.key === 'reaction') === false,
        '① 刷新后隐藏列保持',
        restored.headers.map((header) => header.key).join(','),
      )

      // 从另一列菜单把「支座反力」显示回来。
      await page
        .locator('.bio-bottom-tables[data-tab="results"] .bio-ui-table-column-menu-button[data-column-key="case"]')
        .click()
      await page.waitForSelector('.bio-ui-menu', { timeout: 5000 })
      await page
        .locator('.bio-ui-menu [role="menuitemcheckbox"]')
        .filter({ hasText: '支座反力' })
        .click()
      await wait(400)
      after = await bottomInfo(page)
      expect(after.headers.length === 6, '① 菜单可重新显示隐藏列', String(after.headers.length))
      expect(after.headers.some((header) => header.key === 'reaction'), '① 显示后列 key 回到结果表')

      // 双击自适应：先把「最大位移」拖到 48px，再双击让它贴合可见内容。
      await dragResizer(
        page,
        page.locator('.bio-bottom-tables[data-tab="results"] .bio-ui-table-resizer[aria-label*="最大位移"]'),
        -400,
      )
      let narrow = await bottomInfo(page)
      const narrowWidth = narrow.headers.find((header) => header.key === 'maxDisplacement')?.width
      expect(narrowWidth === 48, '① 拖拽向左夹到 minWidth=48', String(narrowWidth))
      await page
        .locator('.bio-bottom-tables[data-tab="results"] .bio-ui-table-resizer[aria-label*="最大位移"]')
        .dblclick()
      await wait(400)
      const fitted = await bottomInfo(page)
      const fittedWidth = fitted.headers.find((header) => header.key === 'maxDisplacement')?.width
      expect(fittedWidth !== undefined && fittedWidth > 48, '① 双击分隔线自适应（48 → 内容宽度）', String(fittedWidth))
      const fits = await page.evaluate(() => {
        const table = document.querySelector('.bio-bottom-tables[data-tab="results"] .bio-ui-table table')
        const cell = [...table.querySelectorAll('tbody tr td')].find(
          (td) => td.closest('tr')?.querySelectorAll('td').length > 0 && td.cellIndex === 1,
        )
        return cell === undefined ? true : cell.scrollWidth <= cell.clientWidth + 1
      })
      expect(fits, '① 自适应后单元格内容不再被裁切')

      // 键盘：焦点在列菜单按钮上按 Enter 打开，第一个可用项是「增加列宽」。
      const menuButton = page.locator(
        '.bio-bottom-tables[data-tab="results"] .bio-ui-table-column-menu-button[data-column-key="case"]',
      )
      await menuButton.focus()
      await page.keyboard.press('Enter')
      await page.waitForSelector('.bio-ui-menu', { timeout: 5000 })
      const widthBeforeKey = (await bottomInfo(page)).headers.find((header) => header.key === 'case')?.width ?? 0
      await page.keyboard.press('Enter')
      await wait(400)
      const widthAfterKey = (await bottomInfo(page)).headers.find((header) => header.key === 'case')?.width ?? 0
      expect(widthAfterKey === widthBeforeKey + 16, '① 键盘 Enter 走「增加列宽」+16px', `${widthBeforeKey} → ${widthAfterKey}`)
      expect(
        (await menuButton.getAttribute('aria-expanded')) === 'false',
        '① 菜单选择后关闭 aria-expanded=false',
      )
      const focusBack = await page.evaluate(
        () => document.activeElement?.getAttribute('data-column-key') ?? null,
      )
      expect(focusBack === 'case', '① 菜单关闭后焦点回到列菜单按钮', String(focusBack))

      const finalInfo = await bottomInfo(page)
      expect(finalInfo.dataRows > 0 && finalInfo.dataRows <= 40, '① 多次列操作后仍是虚拟窗口', String(finalInfo.dataRows))
      expect(finalInfo.headers.length === 6, '① 列操作后列数恢复', String(finalInfo.headers.length))
      expect(errors.length === 0, '① struct 阶段 0 pageerror / console error', errors.slice(0, 3).join(' | '))
    } finally {
      await context.close()
    }
  })
}

/* ───────────────────── ② 页面内 harness ───────────────────── */

async function harnessPhase(browser) {
  await withServer('struct', 'harness', async ({ base }) => {
    const { page, errors, context } = await newPage(browser)
    try {
      await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 120000 })
      await waitUntil(
        async () => (await page.evaluate(() => document.querySelector('.bio-shell') !== null)) === true,
        '外壳装配',
        60000,
      )
      const sizes = await page.evaluate(async () => {
        const ui = await import('/vendor/bio-ui/index.js')
        window.__ui = ui
        window.__tables = {}
        const host = document.createElement('div')
        host.id = 'p329-harness'
        Object.assign(host.style, {
          position: 'fixed',
          left: '0',
          top: '0',
          width: '900px',
          height: '640px',
          zIndex: '40',
          background: 'var(--bio-bg)',
          overflow: 'auto',
        })
        document.body.append(host)
        window.__host = host
        localStorage.removeItem('bio-ui.table.p329.harness')
        const rows = Array.from({ length: 10000 }, (_value, index) => ({
          id: `r${index}`,
          name: `构件 ${index}`,
          force: 10000 - index,
          note: index === 0 ? '这一列有一段很长很长的备注文字需要自适应显示' : '正常',
        }))
        const columns = [
          { key: 'name', label: '名称', value: (row) => row.name, width: '160px' },
          { key: 'force', label: '内力', value: (row) => row.force, numeric: true, unit: 'kN', width: '200px' },
          { key: 'note', label: '备注', value: (row) => row.note, width: '220px', maxWidth: 620 },
        ]
        const table = ui.Table({
          columns,
          rows,
          rowKey: (row) => row.id,
          ariaLabel: 'P329 大表',
          virtualize: true,
          rowHeight: 26,
          overscan: 3,
          fallbackViewportHeight: 420,
          resizableColumns: true,
          tableId: 'p329.harness',
        })
        host.append(table.element)
        table.element.style.height = '480px'
        window.__tables.a = table
        window.__rows = rows
        window.__columns = columns
        const ths = [...table.element.querySelectorAll('thead th')].filter(
          (th) => !th.classList.contains('bio-ui-table-filler'),
        )
        return {
          widths: ths.map((th) => Math.round(th.getBoundingClientRect().width)),
          cols: table.element.querySelectorAll('colgroup col').length,
          fillers: table.element.querySelectorAll('col').length - ths.length,
          inlineWidthAttrs: [...table.element.querySelectorAll('col')].filter(
            (col) => col.getAttribute('width') !== null || col.style.getPropertyValue('width') !== '',
          ).length,
          vars: [...table.element.querySelectorAll('col')].map((col) =>
            col.style.getPropertyValue('--bio-table-col-width'),
          ),
          resizers: table.element.querySelectorAll('.bio-ui-table-resizer').length,
          menus: table.element.querySelectorAll('.bio-ui-table-column-menu-button').length,
          dataRows: [...table.element.querySelectorAll('tbody tr')].filter(
            (row) => !row.classList.contains('bio-ui-table-spacer'),
          ).length,
          scrollWidth: table.element.querySelector('.bio-ui-table-scroll').scrollWidth,
          clientWidth: table.element.querySelector('.bio-ui-table-scroll').clientWidth,
        }
      })
      expect(sizes.cols === 4, '② colgroup = 3 数据列 + 1 填充列', String(sizes.cols))
      expect(sizes.fillers === 1, '② 恰好一个填充列', String(sizes.fillers))
      expect(sizes.inlineWidthAttrs === 0, '② 列宽不写内联 width 属性/样式（只用 CSS 变量）', String(sizes.inlineWidthAttrs))
      expect(sizes.vars.slice(0, 3).join(',') === '160px,200px,220px', '② 初始列宽经 --bio-table-col-width 下发', sizes.vars.join(','))
      expect(sizes.resizers === 3 && sizes.menus === 3, '② 每列分隔线/菜单齐全', `${sizes.resizers}/${sizes.menus}`)
      expect(sizes.dataRows > 0 && sizes.dataRows <= 24, '② 10k 行只挂可见窗口行', String(sizes.dataRows))

      const host = page.locator('#p329-harness')
      const resizer = (index) => host.locator('.bio-ui-table-resizer').nth(index)
      const thWidth = (key) =>
        page.evaluate(
          (columnKey) => {
            const table = window.__tables.a.element.querySelector('table')
            const th = [...table.querySelectorAll('thead th')].find(
              (entry) => entry.dataset.columnKey === columnKey,
            )
            return th === undefined ? null : Math.round(th.getBoundingClientRect().width)
          },
          key,
        )

      // 精确像素拖拽：160 + 60 = 220。
      await dragResizer(page, resizer(0), 60)
      expect((await thWidth('name')) === 220, '② 拖拽 +60px 后列宽精确为 220', String(await thWidth('name')))
      const stored = JSON.parse(
        (await page.evaluate(() => localStorage.getItem('bio-ui.table.p329.harness'))) ?? '{}',
      )
      expect(stored.version === 1, '② 持久化 schema version=1', String(stored.version))
      expect(stored.widths?.name === 220, '② 持久化列宽 px', JSON.stringify(stored.widths))

      // 溢出：把第二列拖大，表格横向滚动，其余列不被压成 0。
      await dragResizer(page, resizer(1), 600)
      const overflow = await page.evaluate(() => {
        const root = window.__tables.a.element
        const table = root.querySelector('table')
        const scroll = root.querySelector('.bio-ui-table-scroll')
        return {
          forceWidth: Math.round(
            [...table.querySelectorAll('thead th')]
              .find((th) => th.dataset.columnKey === 'force')
              .getBoundingClientRect().width,
          ),
          widths: [...table.querySelectorAll('thead th')]
            .filter((th) => !th.classList.contains('bio-ui-table-filler'))
            .map((th) => Math.round(th.getBoundingClientRect().width)),
          scrollWidth: scroll.scrollWidth,
          clientWidth: scroll.clientWidth,
          tableWidth: Math.round(table.getBoundingClientRect().width),
        }
      })
      expect(overflow.forceWidth > 600, '② 第二列拖大后仍是显式像素宽', String(overflow.forceWidth))
      expect(overflow.widths.every((width) => width > 0), '② 溢出时其余列不被压成 0', JSON.stringify(overflow.widths))
      expect(overflow.scrollWidth > overflow.clientWidth, '② 列宽之和超出容器时横向滚动', `${overflow.scrollWidth}/${overflow.clientWidth}`)
      expect(overflow.tableWidth > overflow.clientWidth, '② 表宽随列宽之和增长', `${overflow.tableWidth}/${overflow.clientWidth}`)

      // 夹取：拖到负值 → 48；再拖到 >960 → 960。
      await dragResizer(page, resizer(0), -400)
      expect((await thWidth('name')) === 48, '② 拖到负值夹到 minWidth=48', String(await thWidth('name')))
      await dragResizer(page, resizer(0), 1200)
      expect((await thWidth('name')) === 960, '② 拖到超远夹到 maxWidth=960', String(await thWidth('name')))

      // 双击自适应：内容不再被裁切，且宽度小于 maxWidth。
      // 先重置列宽：第一列已拖到 960px，备注列会被挤出可视区而无法拖拽。
      await page.evaluate(() => window.__tables.a.resetColumnLayout())
      await wait(250)
      await dragResizer(page, resizer(2), -400)
      expect((await thWidth('note')) === 48, '② 备注列先压到 minWidth=48')
      await resizer(2).dblclick()
      await wait(400)
      const fit = await page.evaluate(() => {
        const root = window.__tables.a.element
        const table = root.querySelector('table')
        const ths = [...table.querySelectorAll('thead th')].filter(
          (th) => !th.classList.contains('bio-ui-table-filler'),
        )
        const noteIndex = ths.findIndex((th) => th.dataset.columnKey === 'note')
        const th = ths[noteIndex]
        const firstRow = [...table.querySelectorAll('tbody tr')].find(
          (row) => !row.classList.contains('bio-ui-table-spacer'),
        )
        const cell = firstRow?.querySelectorAll('td')[noteIndex]
        return {
          width: Math.round(th.getBoundingClientRect().width),
          scrollWidth: cell?.scrollWidth ?? 0,
          clientWidth: cell?.clientWidth ?? 0,
        }
      })
      expect(fit.width > 48 && fit.width <= 620, '② 双击自适应在 min/max 之间', String(fit.width))
      expect(fit.scrollWidth <= fit.clientWidth + 1, '② 自适应后备注内容不裁切', `${fit.scrollWidth}/${fit.clientWidth}`)

      // 隐藏/显示：菜单 + 虚拟窗口 + 至少一列保留。
      await host.locator('.bio-ui-table-column-menu-button[data-column-key="force"]').click()
      await page.waitForSelector('.bio-ui-menu', { timeout: 5000 })
      await page.locator('.bio-ui-menu [role="menuitemcheckbox"]').filter({ hasText: '内力' }).click()
      await wait(300)
      const hiddenInfo = await page.evaluate(() => {
        const root = window.__tables.a.element
        const table = root.querySelector('table')
        return {
          headers: [...table.querySelectorAll('thead th')].filter(
            (th) => !th.classList.contains('bio-ui-table-filler'),
          ).length,
          cells: [...table.querySelectorAll('tbody tr')]
            .find((row) => !row.classList.contains('bio-ui-table-spacer'))
            ?.querySelectorAll('td').length ?? 0,
          rows: [...table.querySelectorAll('tbody tr')].filter(
            (row) => !row.classList.contains('bio-ui-table-spacer'),
          ).length,
          hidden: window.__tables.a.hiddenColumns,
        }
      })
      expect(hiddenInfo.headers === 2, '② 菜单隐藏「内力」后表头少一列', String(hiddenInfo.headers))
      expect(hiddenInfo.cells === 3, '② 数据行同步少一个单元格（含填充单元格）', String(hiddenInfo.cells))
      expect(hiddenInfo.hidden.includes('force'), '② hiddenColumns API 返回隐藏列', JSON.stringify(hiddenInfo.hidden))
      expect(hiddenInfo.rows <= 24, '② 隐藏列后仍是虚拟窗口', String(hiddenInfo.rows))

      const guarded = await page.evaluate(() => {
        window.__tables.a.setHiddenColumns(['name', 'force', 'note'])
        return {
          hidden: window.__tables.a.hiddenColumns,
          headers: [...window.__tables.a.element.querySelectorAll('thead th')].filter(
            (th) => !th.classList.contains('bio-ui-table-filler'),
          ).length,
        }
      })
      expect(guarded.hidden.length === 2 && guarded.headers === 1, '② API 隐藏全部时至少保留一列', `${guarded.hidden.length}/${guarded.headers}`)

      // 焦点：聚焦 r5000 后再隐藏列，焦点仍在原行。
      await page.evaluate(() => {
        window.__tables.a.setHiddenColumns(['force'])
        window.__tables.a.focus('r5000')
      })
      await page.evaluate(() => {
        window.__tables.a.setHiddenColumns(['force', 'note'])
      })
      await wait(300)
      const focusInfo = await page.evaluate(() => ({
        row: document.activeElement?.dataset?.rowKey ?? null,
        rows: [...window.__tables.a.element.querySelectorAll('tbody tr')].filter(
          (row) => !row.classList.contains('bio-ui-table-spacer'),
        ).length,
      }))
      expect(focusInfo.row === 'r5000', '② 隐藏列重绘后焦点仍在原行', String(focusInfo.row))
      expect(focusInfo.rows <= 30, '② 重绘后仍是窗口行', String(focusInfo.rows))

      // 键盘：focus 菜单按钮 → Enter 打开 → Enter 执行「增加列宽」。
      await page.evaluate(() => {
        window.__tables.a.resetColumnLayout()
      })
      await wait(250)
      const menuButton = host.locator('.bio-ui-table-column-menu-button[data-column-key="name"]')
      const beforeKey = await thWidth('name')
      await menuButton.focus()
      await page.keyboard.press('Enter')
      await page.waitForSelector('.bio-ui-menu', { timeout: 5000 })
      await page.keyboard.press('Enter')
      await wait(300)
      expect((await thWidth('name')) === beforeKey + 16, '② 键盘菜单「增加列宽」+16px', `${beforeKey} → ${await thWidth('name')}`)
      expect((await menuButton.getAttribute('aria-expanded')) === 'false', '② 键盘选择后菜单关闭')
      expect(
        (await page.evaluate(() => document.activeElement?.getAttribute('data-column-key'))) === 'name',
        '② 键盘菜单关闭后焦点回到按钮',
      )

      // 持久化：销毁后同 tableId 重建，列宽/显隐恢复。
      const persisted = await page.evaluate(() => {
        const table = window.__tables.a
        const scroll = table.element.querySelector('.bio-ui-table-scroll')
        table.setColumnWidth('force', 333)
        table.setHiddenColumns(['note'])
        const before = {
          widths: table.columnWidths,
          hidden: table.hiddenColumns,
          scrollWidth: scroll.scrollWidth,
        }
        table.destroy()
        const host = window.__host
        host.replaceChildren()
        const next = window.__ui.Table({
          columns: window.__columns,
          rows: window.__rows.slice(0, 20),
          rowKey: (row) => row.id,
          ariaLabel: 'P329 恢复',
          resizableColumns: true,
          tableId: 'p329.harness',
        })
        host.append(next.element)
        window.__tables.b = next
        return {
          before,
          hidden: next.hiddenColumns,
          widths: next.columnWidths,
          cols: [...next.element.querySelectorAll('col')].map((col) =>
            col.style.getPropertyValue('--bio-table-col-width'),
          ),
          headers: [...next.element.querySelectorAll('thead th')].filter(
            (th) => !th.classList.contains('bio-ui-table-filler'),
          ).length,
        }
      })
      expect(persisted.hidden.includes('note'), '② 重建后隐藏列恢复', JSON.stringify(persisted.hidden))
      expect(persisted.widths.force === 333, '② 重建后列宽恢复', String(persisted.widths.force))
      expect(persisted.cols.slice(0, 2).join(',') === `${persisted.widths.name}px,333px`, '② 重建后 col 变量恢复', persisted.cols.join(','))
      expect(persisted.headers === 2, '② 重建后可见列数恢复', String(persisted.headers))

      // 多级表头：colspan/rowspan + 排序 + 虚拟窗口 + 隐藏叶子列。
      const multi = await page.evaluate(() => {
        const host = window.__host
        host.replaceChildren()
        const rows = Array.from({ length: 400 }, (_value, index) => ({
          id: `m${index}`,
          ux: index,
          uy: 400 - index,
          combination: `C${index % 3}`,
        }))
        const columns = [
          {
            key: 'displacement',
            label: '位移',
            children: [
              { key: 'ux', label: 'Ux', value: (row) => row.ux, numeric: true, width: '120px' },
              { key: 'uy', label: 'Uy', value: (row) => row.uy, numeric: true, width: '120px' },
            ],
          },
          { key: 'combination', label: '组合', value: (row) => row.combination, width: '140px' },
        ]
        const table = window.__ui.Table({
          columns,
          rows,
          rowKey: (row) => row.id,
          ariaLabel: '多级表头',
          resizableColumns: true,
          virtualize: true,
          rowHeight: 24,
          overscan: 3,
          fallbackViewportHeight: 420,
        })
        host.append(table.element)
        table.element.style.height = '480px'
        window.__tables.multi = table
        const tableEl = table.element.querySelector('table')
        const ths = [...tableEl.querySelectorAll('thead th')].filter(
          (th) => !th.classList.contains('bio-ui-table-filler'),
        )
        const group = ths.find((th) => th.dataset.columnKey === 'displacement')
        const combination = ths.find((th) => th.dataset.columnKey === 'combination')
        return {
          colspan: group?.getAttribute('colspan') ?? null,
          combinationRowspan: combination?.getAttribute('rowspan') ?? null,
          rows: [...tableEl.querySelectorAll('tbody tr')].filter(
            (row) => !row.classList.contains('bio-ui-table-spacer'),
          ).length,
          cellCount: [...tableEl.querySelectorAll('tbody tr')]
            .find((row) => !row.classList.contains('bio-ui-table-spacer'))
            ?.querySelectorAll('td').length ?? 0,
          sortButtons: table.element.querySelectorAll('.bio-ui-table-sort').length,
        }
      })
      expect(multi.colspan === '2', '② 多级表头分组列 colspan=2', String(multi.colspan))
      expect(multi.combinationRowspan === '2', '② 顶层叶子列 rowspan=2', String(multi.combinationRowspan))
      expect(multi.rows > 0 && multi.rows <= 30, '② 多级表头 + 虚拟窗口只挂可见行', String(multi.rows))
      expect(multi.sortButtons === 3, '② 多级表头只有叶子列可排序', String(multi.sortButtons))

      // 在真实浏览器里点叶子列表头排序：Ux 升序第一行 ux=0。
      await page
        .locator('#p329-harness .bio-ui-table-sort[data-column-key="ux"]')
        .click()
      await wait(300)
      const sorted = await page.evaluate(() => {
        const table = window.__tables.multi.element
        const firstRow = [...table.querySelectorAll('tbody tr')].find(
          (row) => !row.classList.contains('bio-ui-table-spacer'),
        )
        const heads = [...table.querySelectorAll('thead th')]
        return {
          firstCell: firstRow?.querySelectorAll('td')[0]?.textContent ?? null,
          ariaSort: heads.find((th) => th.dataset.columnKey === 'ux')?.getAttribute('aria-sort'),
        }
      })
      expect(sorted.firstCell === '0', '② 多级表头叶子列排序生效', String(sorted.firstCell))
      expect(sorted.ariaSort === 'ascending', '② 多级表头叶子列 aria-sort=ascending', String(sorted.ariaSort))

      const collapsed = await page.evaluate(() => {
        window.__tables.multi.setHiddenColumns(['uy'])
        const table = window.__tables.multi.element.querySelector('table')
        const group = [...table.querySelectorAll('thead th')].find(
          (th) => th.dataset.columnKey === 'displacement',
        )
        return {
          colspan: group?.getAttribute('colspan') ?? null,
          headers: [...table.querySelectorAll('thead th')].filter(
            (th) => !th.classList.contains('bio-ui-table-filler'),
          ).length,
          dataCells: [...table.querySelectorAll('tbody tr')]
            .find((row) => !row.classList.contains('bio-ui-table-spacer'))
            ?.querySelectorAll('td').length ?? 0,
        }
      })
      expect(
        collapsed.colspan === null && collapsed.headers === 3 && collapsed.dataCells === 3,
        '② 隐藏分组内叶子列后 colspan 回到 1',
        `${collapsed.colspan}/${collapsed.headers}/${collapsed.dataCells}`,
      )

      // 隐藏分组 key 展开成叶子列。
      const groupHidden = await page.evaluate(() => {
        window.__tables.multi.setHiddenColumns(['displacement'])
        return window.__tables.multi.hiddenColumns
      })
      expect(
        groupHidden.includes('ux') && groupHidden.includes('uy') && groupHidden.length === 2,
        '② 隐藏分组 key 展开成叶子列',
        JSON.stringify(groupHidden),
      )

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
  note(`P329 真机验收：${passed} / ${checks.length} 通过`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  if (passed !== checks.length) process.exitCode = 1
}
