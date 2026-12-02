/**
 * P336 真机验收：模型树材料行归位（+/− 符号、树 body 内、无表头行）+
 * 反应谱库对话框的周期 - 谱值曲线（SVG 折线 / 轴 / 刻度 / 单位 / 点 / 空态 / 刷新）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p336-acceptance.mjs
 *
 * 自起一个隔离的 struct 演示服务（独立 `/tmp/p336-acc` 数据目录与随机端口），
 * 断言 ≥30；日志写 p336-verify-log.txt。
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
const LOG_PATH = resolve(HERE, 'p336-verify-log.txt')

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

function startServer(dataRoot) {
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
      BIO_PROFILE: 'struct',
      BIO_DATA_DIR: dataDir,
      BIO_WORKSPACE_DIR: workspaceDir,
      ...(existsSync(FEMRS_MODULE) ? { FEMRS_MODULE } : {}),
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
    for (const line of String(chunk).split('\n')) if (line.trim() !== '') lines.push(`[stderr] ${line}`)
  })
  return { child, lines }
}

async function withServer(fn) {
  server.port = await freePort()
  const base = `http://127.0.0.1:${server.port}/`
  const handle = startServer('/tmp/p336-acc')
  try {
    await waitUntil(
      async () => {
        try {
          return (await fetch(`${base}api/profile`)).ok
        } catch {
          return false
        }
      },
      'struct 服务启动',
      120000,
      200,
    )
    const profileBody = await (await fetch(`${base}api/profile`)).json()
    note(`演示服务启动（BIO_PROFILE=struct）：${base}`)
    await fn({ base, profile: profileBody })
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
    const location = typeof message.location === 'function' ? message.location().url ?? '' : ''
    const text = location === '' ? message.text() : `${message.text()} (${location})`
    errors.push(text)
  })
  page.on('dialog', (dialog) => {
    void dialog.accept()
  })
  return { page, errors, context }
}

async function closeDialogs(page) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if ((await page.locator('.bio-dialog-layer .bio-dialog').count()) === 0) return
    const close = page.locator('.bio-dialog-layer .bio-dialog-close').last()
    if ((await close.count()) > 0) await close.click({ force: true }).catch(() => {})
    await wait(300)
  }
}

async function openSpectrumDialog(page) {
  await page.getByText('定义', { exact: true }).first().click()
  await wait(600)
  await page.getByRole('button', { name: /反应谱/ }).first().click()
  await page.waitForSelector('.bio-dialog .rs-chart', { timeout: 30000 })
  await wait(500)
}

async function chartState(page) {
  return await page.evaluate(() => {
    const chart = document.querySelector('.rs-chart-body')
    const svg = chart?.querySelector('svg') ?? null
    const line = chart?.querySelector('.rs-chart-line') ?? null
    const circles = [...(chart?.querySelectorAll('circle.rs-chart-point') ?? [])]
    const ticks = [...(chart?.querySelectorAll('.rs-chart-tick') ?? [])]
    return {
      empty: chart?.getAttribute('data-chart-empty') ?? null,
      text: (chart?.textContent ?? '').trim(),
      svg: svg !== null,
      viewBox: svg?.getAttribute('viewBox') ?? null,
      role: svg?.getAttribute('role') ?? null,
      aria: svg?.getAttribute('aria-label') ?? null,
      circles: circles.length,
      xs: circles.map((circle) => Number(circle.getAttribute('cx'))),
      ys: circles.map((circle) => Number(circle.getAttribute('cy'))),
      path: line?.getAttribute('d') ?? null,
      axes: chart?.querySelectorAll('.rs-chart-axis').length ?? 0,
      ticks: ticks.length,
      tickTexts: ticks.map((tick) => tick.textContent ?? ''),
      labels: [...(chart?.querySelectorAll('.rs-chart-axis-label') ?? [])].map((e) => e.textContent),
      stroke: line === null ? '' : getComputedStyle(line).stroke,
    }
  })
}

async function fillPoint(page, index, period, value) {
  await page.fill(`.rs-period-${index}`, String(period))
  await page.fill(`.rs-value-${index}`, String(value))
}

async function main() {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true })
  let ok = true
  try {
    await withServer(async ({ base, profile }) => {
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

        /* ── 模型树：材料行在树 body 内，+/− 切换 ───────────────── */
        const tree = await page.evaluate(() => {
          const body = document.querySelector('.bio-tree-scroll')
          const head = body?.querySelector('[data-group-header="materials"]') ?? null
          const headers = [...document.querySelectorAll('.bio-tree-scroll [data-group-header]')]
          return {
            body: body !== null,
            definitions: document.querySelectorAll('.bio-tree-definitions').length,
            theads: document.querySelectorAll('.bio-model-tree thead').length,
            head: head !== null,
            first: headers[0]?.getAttribute('data-group-header') ?? null,
            headers: headers.length,
            arrow: head?.children?.[0]?.textContent ?? null,
            markers: headers.map((element) => element.children?.[0]?.textContent ?? ''),
            text: head?.textContent ?? '',
            role: head?.getAttribute('role') ?? null,
            tabindex: head?.getAttribute('tabindex') ?? null,
            ariaExpanded: head?.getAttribute('aria-expanded') ?? null,
            materialsDuplicates: document.querySelectorAll('[data-group-header="materials"]').length,
          }
        })
        expect(tree.body, '② 模型树有滚动 body（.bio-tree-scroll）')
        expect(tree.definitions === 0, '② 不再有置顶的独立材料块（.bio-tree-definitions 已移除）', String(tree.definitions))
        expect(tree.theads === 0, '② 模型树容器内没有 thead（材料组不在表头行）', String(tree.theads))
        expect(tree.head, '② 材料组头在树 body 内')
        expect(tree.first === 'materials', '② 材料是树 body 的第 1 组', String(tree.first))
        expect(tree.headers === 16, '② 16 个分组头都在同一个 body 里', String(tree.headers))
        expect(
          tree.materialsDuplicates === 1,
          '② 材料组在 DOM 里只有一份（不同时出现在别处）',
          String(tree.materialsDuplicates),
        )
        expect(tree.arrow === '+', '② 折叠态只显示 + 符号', String(tree.arrow))
        expect(
          tree.markers.every((marker) => marker === '+' || marker === '−'),
          '② 其余 9 组组头也是同一套 +/− 符号',
          JSON.stringify([...new Set(tree.markers)]),
        )
        expect(!/展开|折叠/.test(tree.text), '② 组头没有“展开/折叠”文字', tree.text.slice(0, 40))
        expect(tree.role === 'button', '② 组头 role=button（键盘可达）', String(tree.role))
        expect(tree.tabindex === '0', '② 组头 tabindex=0', String(tree.tabindex))
        expect(tree.ariaExpanded === 'false', '② 材料组默认折叠（aria-expanded=false）', String(tree.ariaExpanded))

        // 键盘 Enter 展开：焦点保留、材料行随树 body 出现。
        await page.evaluate(() => {
          document.querySelector('.bio-tree-scroll [data-group-header="materials"]')?.focus()
        })
        await page.keyboard.press('Enter')
        await wait(500)
        const expanded = await page.evaluate(() => {
          const body = document.querySelector('.bio-tree-scroll')
          const head = body?.querySelector('[data-group-header="materials"]')
          const rows = [...(body?.querySelectorAll('[data-item-kind="material"]') ?? [])]
          return {
            arrow: head?.children?.[0]?.textContent ?? null,
            ariaExpanded: head?.getAttribute('aria-expanded') ?? null,
            rows: rows.length,
            rowText: rows[0]?.textContent ?? '',
            rowInBody: rows[0] !== null && rows[0] !== undefined,
            focus: document.activeElement === head,
          }
        })
        expect(expanded.ariaExpanded === 'true', '② 键盘 Enter 展开材料组', String(expanded.ariaExpanded))
        expect(expanded.arrow === '−', '② 展开态只显示 − 符号', String(expanded.arrow))
        expect(expanded.rows >= 1, '② 展开后材料行出现', String(expanded.rows))
        expect(expanded.rowInBody, '② 材料行在树 body 内（随主树滚动）')
        expect(/C30/.test(expanded.rowText), '② 材料行是真实材料 C30', expanded.rowText.slice(0, 40))
        expect(expanded.focus, '② 键盘展开后焦点仍在组头')

        await page.keyboard.press(' ')
        await wait(500)
        const collapsed = await page.evaluate(() => {
          const head = document.querySelector('.bio-tree-scroll [data-group-header="materials"]')
          return {
            arrow: head?.children?.[0]?.textContent ?? null,
            ariaExpanded: head?.getAttribute('aria-expanded') ?? null,
            rows: document.querySelectorAll('.bio-tree-scroll [data-item-kind="material"]').length,
          }
        })
        expect(collapsed.ariaExpanded === 'false', '② 键盘 Space 折叠材料组', String(collapsed.ariaExpanded))
        expect(collapsed.arrow === '+', '② 折叠回 + 符号', String(collapsed.arrow))
        expect(collapsed.rows === 0, '② 折叠后材料行不可见', String(collapsed.rows))

        // 点击组头只切换展开，不误触选择 / 表头排序。
        const beforeClick = await page.evaluate(() => ({
          selected: document.querySelectorAll(
            '.bio-tree-scroll .is-selected, .bio-tree-scroll .is-active',
          ).length,
          sorted: document.querySelectorAll('[aria-sort="ascending"], [aria-sort="descending"]').length,
        }))
        await page.evaluate(() => {
          document.querySelector('.bio-tree-scroll [data-group-header="materials"]')?.click()
        })
        await wait(500)
        const afterClick = await page.evaluate(() => ({
          selected: document.querySelectorAll(
            '.bio-tree-scroll .is-selected, .bio-tree-scroll .is-active',
          ).length,
          sorted: document.querySelectorAll('[aria-sort="ascending"], [aria-sort="descending"]').length,
          ariaExpanded: document
            .querySelector('.bio-tree-scroll [data-group-header="materials"]')
            ?.getAttribute('aria-expanded'),
        }))
        expect(afterClick.ariaExpanded === 'true', '② 点击组头展开（+ → −）', String(afterClick.ariaExpanded))
        expect(
          afterClick.selected === beforeClick.selected,
          '② 点击组头不误触选择（选中行数不变）',
          `${beforeClick.selected} → ${afterClick.selected}`,
        )
        expect(
          afterClick.sorted === beforeClick.sorted,
          '② 点击组头不误触表头排序',
          `${beforeClick.sorted} → ${afterClick.sorted}`,
        )

        // 点材料行 → 选中引用它的构件（定义行只读、可点）。
        const materialRow = page.locator('.bio-tree-scroll [data-item-kind="material"]').first()
        expect((await materialRow.count()) === 1, '② 材料行可点（虚拟列表行）')
        await materialRow.click()
        await wait(900)
        const materialSelection = await page.evaluate(() => {
          const selected = [...document.querySelectorAll('.bio-tree-scroll .is-selected')]
          return {
            rows: selected.length,
            kinds: selected.map((row) => row.getAttribute('data-item-kind')),
          }
        })
        expect(materialSelection.rows >= 1, '② 点材料行后出现选中行', String(materialSelection.rows))

        /* ── 反应谱库：周期 - 谱值曲线 ────────────────────────── */
        await openSpectrumDialog(page)
        const empty = await chartState(page)
        expect(empty.empty === 'true', '③ 新建谱（空点列）显示空态', String(empty.empty))
        expect(empty.svg === false && empty.circles === 0, '③ 空态不画 SVG / 没有数据点')
        expect(/暂无可绘制的点/.test(empty.text), '③ 空态有可读说明', empty.text.slice(0, 40))
        const listEmpty = await page.evaluate(
          () => document.querySelectorAll('.rs-list-item').length,
        )
        expect(listEmpty === 0, '③ 新工作区还没有已保存的谱', String(listEmpty))

        // 填 3 个点（0/2.5、0.5/1.8、1.5/0.6）。
        await page.fill('.rs-name', 'P336 验收谱')
        await fillPoint(page, 0, 0, 2.5)
        await page.click('.rs-add-point')
        await wait(200)
        await fillPoint(page, 1, 0.5, 1.8)
        await page.click('.rs-add-point')
        await wait(200)
        await fillPoint(page, 2, 1.5, 0.6)
        await wait(500)
        const filled = await chartState(page)
        expect(filled.empty === 'false', '③ 有效点列画出曲线（空态消失）', String(filled.empty))
        expect(filled.svg, '③ 曲线用 SVG 折线（原生 SVG，无图表库）')
        expect(filled.viewBox === '0 0 640 208', '③ SVG 用 viewBox（宽度随容器缩放）', String(filled.viewBox))
        expect(filled.circles === 3, '③ 每个数据点一个小圆点：3 个点', String(filled.circles))
        expect(
          /^M[\d.]+ [\d.]+( L[\d.]+ [\d.]+)+$/.test(filled.path ?? ''),
          '③ 折线 path 连接 3 个点',
          String(filled.path),
        )
        expect(filled.axes === 2, '③ 有 x / y 两条坐标轴', String(filled.axes))
        expect(filled.ticks >= 4, '③ 有刻度线（x + y）', String(filled.ticks))
        expect(
          filled.labels.includes('周期 T (s)'),
          '③ x 轴标题带单位 s',
          JSON.stringify(filled.labels),
        )
        expect(
          filled.labels.some((label) => /谱值（m\/s²）/.test(label)),
          '③ y 轴标题带文档单位 m/s²',
          JSON.stringify(filled.labels),
        )
        expect(filled.role === 'img', '③ SVG 有 img 语义（读屏可读）')
        expect(/3 个点/.test(filled.aria ?? ''), '③ SVG aria-label 概述点数', String(filled.aria))
        expect(
          filled.xs.every((x) => x >= 60 && x <= 622),
          '③ 数据点 x 坐标都在绘图区内',
          JSON.stringify(filled.xs),
        )
        expect(
          filled.ys.every((y) => y >= 14 && y <= 172),
          '③ 数据点 y 坐标都在绘图区内',
          JSON.stringify(filled.ys),
        )
        // token 配色：折线描边 == --bio-accent 的解析色（深浅主题都跟随 token）。
        const tokenColor = await page.evaluate(() => {
          const probe = document.createElement('span')
          probe.style.color = 'var(--bio-accent)'
          document.body.append(probe)
          const color = getComputedStyle(probe).color
          probe.remove()
          return color
        })
        expect(filled.stroke === tokenColor, '③ 折线颜色用 --bio-accent token', `${filled.stroke} / ${tokenColor}`)

        // 点列编辑立即刷新（改第 3 个点的谱值，path 跟着变）。
        await page.fill('.rs-value-2', '1.2')
        await wait(400)
        const edited = await chartState(page)
        expect(edited.circles === 3, '③ 改点后仍是 3 个圆点')
        expect(edited.path !== filled.path, '③ 点列编辑立即重画曲线', `${filled.path} → ${edited.path}`)

        // 非法点列 → 空态；恢复后重画。
        await page.fill('.rs-value-2', '-1')
        await wait(300)
        const invalid = await chartState(page)
        expect(invalid.empty === 'false', '③ 单点非法时仍画有效点（不整张空白）', String(invalid.empty))
        expect(invalid.circles === 2, '③ 非法点被跳过：只剩 2 个有效点', String(invalid.circles))
        await page.fill('.rs-value-2', '')
        await wait(300)
        const cleared = await chartState(page)
        expect(cleared.circles === 2, '③ 清空一个点的谱值后不计入曲线', String(cleared.circles))
        await page.fill('.rs-value-2', '1.2')
        await wait(300)

        // 深浅主题：切到 dark 后折线描边跟着 token 变。
        const themeStroke = await page.evaluate(() => {
          const root = document.querySelector('.bio-root')
          const before = getComputedStyle(document.querySelector('.rs-chart-line')).stroke
          if (root !== null) root.dataset.theme = 'dark'
          document.documentElement.dataset.theme = 'dark'
          const after = getComputedStyle(document.querySelector('.rs-chart-line')).stroke
          return { before, after }
        })
        expect(themeStroke.before !== themeStroke.after, '③ 深浅色主题下折线颜色跟随 token', JSON.stringify(themeStroke))
        await page.evaluate(() => {
          const root = document.querySelector('.bio-root')
          if (root !== null) root.dataset.theme = 'light'
          document.documentElement.dataset.theme = 'light'
        })
        await wait(200)

        // 保存 → 列表出现；新建 → 空态；切回已保存谱 → 曲线恢复。
        await page.click('.defs-apply')
        await wait(1200)
        const saved = await page.evaluate(() => ({
          items: [...document.querySelectorAll('.rs-list-item')].map((element) => element.textContent ?? ''),
          footer: document.querySelector('.defs-footer-error')?.textContent ?? '',
        }))
        expect(saved.items.length === 1, '③ 保存后列表出现一条谱', String(saved.items.length))
        expect(/P336 验收谱/.test(saved.items[0] ?? ''), '③ 列表行显示谱名', saved.items[0] ?? '')
        expect(saved.footer === '', '③ 保存没有 footer 错误', saved.footer)

        await page.click('.defs-new')
        await wait(500)
        const createdNew = await chartState(page)
        expect(createdNew.empty === 'true', '③ 新建谱清空曲线（回到空态）', String(createdNew.empty))
        await page.locator('.rs-list-item').first().click()
        await wait(600)
        const reselected = await chartState(page)
        expect(reselected.circles === 3, '③ 切回已保存谱立即重画 3 个点', String(reselected.circles))
        expect(reselected.empty === 'false', '③ 切换谱后不再是空态', String(reselected.empty))

        // 关窗再重开：曲线按已保存谱恢复。
        await closeDialogs(page)
        await openSpectrumDialog(page)
        const reopened = await chartState(page)
        expect(reopened.svg, '③ 重开对话框后曲线存在')
        expect(reopened.circles === 3, '③ 重开对话框后仍画 3 个点', String(reopened.circles))
        expect(
          reopened.empty === 'false',
          '③ 重开对话框不是空态（自动选中已保存谱）',
          String(reopened.empty),
        )

        expect(errors.length === 0, '③ 全流程 0 pageerror / console error', errors.slice(0, 2).join(' | '))
        ok = ok && errors.length === 0
      } finally {
        await context.close()
      }
    })
  } finally {
    await browser.close()
  }

  const passed = checks.filter((check) => check.pass).length
  note('')
  note(`P336 结果：${passed} / ${checks.length} PASS`)
  if (passed !== checks.length) ok = false
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  if (!ok || passed !== checks.length) process.exitCode = 1
}

await main()
