/**
 * P318 真机验收：统一 UI 基础件（对话框壳 / NumberInput / ColorSwatch /
 * SearchBox / toast）+ 钢结构、结构工作台、CAD2D、CAD3D 代表迁移。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p318-acceptance.mjs
 *
 * 三段 profile 顺序起停（互不共享数据目录）：
 *  ① `struct`     —— 钢结构首选项/结果、结构工作台工况/编组、toast 统一；
 *  ② `cad-only`   —— CAD2D 打开图纸/布局管理器（统一壳 + Field）；
 *  ③ `arch-scheme`—— 三维项目浏览器 SearchBox / 图层 ColorSwatch。
 *
 * 断言 ≥30；日志写 p318-verify-log.txt，截图 p318-*.png（图片不入库）。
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
const LOG_PATH = resolve(HERE, 'p318-verify-log.txt')
const SHOT_DIR = '/tmp'

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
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
      // CAD2D 的启动预检读 DRAFT_MODULE（p314 口径）；三维导入走 DXF_MODULE。
      ...(existsSync(DXF_MODULE) ? { DRAFT_MODULE: DXF_MODULE, DXF_MODULE } : {}),
      ...(existsSync(DXF_GEOM_MODULE) ? { DRAFT_GEOM_MODULE: DXF_GEOM_MODULE, DXF_GEOM_MODULE } : {}),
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
  const handle = startServer(profile, `/tmp/p318-acc-${phaseName}`)
  try {
    await waitUntil(
      async () => {
        try {
          const response = await fetch(`${base}api/profile`)
          return response.ok === true
        } catch {
          return false
        }
      },
      `${profile} 服务就绪`,
      180000,
      200,
    ).catch((error) => {
      note(handle.lines.slice(-25).join('\n'))
      throw error
    })
    expect(true, `演示服务启动（BIO_PROFILE=${profile}）`, `${base}`)
    await fn(base)
  } finally {
    try {
      handle.child.kill('SIGTERM')
    } catch {
      // 已经退出。
    }
    await wait(300)
  }
}

const clickTab = async (page, title) => {
  await page.locator('.bio-shell-ribbon-tab', { hasText: title }).first().click()
  await wait(180)
}

const clickTabId = async (page, tabId) => {
  await page.locator(`.bio-shell-ribbon-tab[data-tab="${tabId}"]`).first().click()
  await wait(180)
}

const command = (page, id) => page.locator(`[data-command="${id}"]`).first()

async function openCommand(page, tabTitle, commandId) {
  await clickTab(page, tabTitle)
  const button = command(page, commandId)
  await button.waitFor({ state: 'visible', timeout: 15000 })
  await button.click()
  await wait(220)
}

const dialog = (page) => page.locator('.bio-dialog').first()

let browser = null
let exitCode = 1
try {
  browser = await chromium.launch({ headless: true, executablePath: CHROME })

  /* ═══════════════ ① struct：钢结构 + 工作台 ═══════════════ */
  await withServer('struct', 'struct', async (base) => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 950 } })
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    await page.goto(`${base}?workspace=portal-frame`, { waitUntil: 'domcontentloaded' })
    await waitUntil(
      async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
      '外壳 + 插件加载',
      60000,
    )
    await waitUntil(
      async () => (await page.locator('.bio-shell-ribbon-tab', { hasText: '钢结构' }).count()) === 1,
      '钢结构页签',
      60000,
    )
    expect(true, '外壳 + struct profile 插件加载完成')

    /* 1. 平台提示宿主 */
    const toastHost = page.locator('.bio-toasts')
    expect((await toastHost.count()) === 1, '平台短提示宿主存在（.bio-toasts）')
    expect(
      (await toastHost.getAttribute('class'))?.includes('bio-toasts--top-center') === true,
      '短提示默认顶部居中（与 P312 位置一致）',
      String(await toastHost.getAttribute('class')),
    )

    /* 2. 钢结构首选项：统一壳 + NumberInput */
    await openCommand(page, '钢结构', 'steel.preferences')
    await dialog(page).waitFor({ state: 'visible', timeout: 20000 })
    const shell = page.locator('.bio-dialog.bio-dialog-shell').first()
    expect((await shell.count()) === 1, '钢结构首选项走统一对话框壳（.bio-dialog-shell）')
    const title = await page.locator('.bio-dialog-title').first().innerText()
    expect(title.includes('钢结构设计首选项'), '壳标题由平台统一渲染', title)
    expect(
      (await page.locator('.bio-dialog').first().getAttribute('aria-modal')) === 'true',
      '钢结构的模态对话框 aria-modal=true',
    )
    expect(
      (await shell.getAttribute('aria-labelledby')) !== null,
      '对话框有 aria-labelledby 指向标题',
    )

    const numbers = page.locator('.bio-dialog .bio-ui-number')
    const numberCount = await numbers.count()
    expect(numberCount >= 11, '首选项数值字段全部走 NumberInput', String(numberCount))
    expect(
      (await page.locator('.bio-dialog .bio-ui-number-unit', { hasText: 'm' }).count()) === 3,
      '长度字段显示单位后缀 m（Kx/Ky/Kz 无单位）',
    )
    const firstNumber = numbers.first()
    expect(
      (await firstNumber.locator('.bio-ui-number-step').count()) === 2,
      'NumberInput 渲染 −/＋ 两个步进按钮',
    )
    expect(
      (await firstNumber.locator('.bio-ui-number-control').getAttribute('aria-label')) !== null,
      'NumberInput 输入框有可读名称',
    )

    const primary = page.locator('.bio-dialog-footer .bio-ui-btn--primary')
    expect((await primary.count()) === 1, '页脚主操作是统一的 Button 原语（primary）')
    expect((await primary.innerText()).includes('保存'), '页脚主按钮文案为「保存」')
    expect(
      (await page.locator('.bio-dialog-footer .bio-ui-btn').count()) >= 3,
      '页脚按钮全部走 Button 原语（取消/恢复默认/保存）',
    )

    // 步进：默认 Kx 0.8 → + → 0.85
    const kxInput = firstNumber.locator('.bio-ui-number-control')
    const before = Number(await kxInput.inputValue())
    await firstNumber.locator('.bio-ui-number-step').nth(1).click()
    await wait(120)
    const after = Number(await kxInput.inputValue())
    expect(Math.abs(after - (before + 0.05)) < 1e-9, 'NumberInput 步进按 0.05 增加', `${before} → ${after}`)

    // 校验：Lx 填 -1 → 就地红框 + 错误文案
    const lxField = page.locator('.bio-dialog .bio-ui-field', { hasText: '默认 Lx' }).first()
    const lxInput = lxField.locator('.bio-ui-number-control')
    await lxInput.fill('-1')
    await lxInput.dispatchEvent('input')
    await wait(120)
    expect(
      (await lxInput.getAttribute('aria-invalid')) === 'true',
      'NumberInput 低于下限时 aria-invalid=true',
    )
    const errorText = await lxField.locator('.bio-ui-number-error').innerText()
    expect(errorText.includes('不能小于'), 'NumberInput 就地显示校验原因', errorText)
    await lxInput.fill('3.5')
    await lxInput.dispatchEvent('input')
    await wait(120)
    expect(
      (await lxInput.getAttribute('aria-invalid')) === null,
      '改正后 aria-invalid 清除',
    )

    // Esc 关闭（平台焦点/关闭机制）
    await page.keyboard.press('Escape')
    await waitUntil(async () => (await page.locator('.bio-dialog').count()) === 0, '首选项关窗')
    expect(true, '统一壳支持 Esc 关闭')

    /* 3. toast：保存回执进平台 `.bio-toast`，不再用视口 `.bio-vtoast` */
    await openCommand(page, '钢结构', 'steel.preferences')
    await dialog(page).waitFor({ state: 'visible', timeout: 20000 })
    await page.locator('.bio-dialog-footer .bio-ui-btn--primary').first().click()
    await waitUntil(
      async () => (await page.locator('.bio-toast').count()) > 0 && (await page.locator('.bio-dialog').count()) === 0,
      '保存回执 toast',
      20000,
    )
    const toast = page.locator('.bio-toast').first()
    const toastText = await toast.innerText()
    expect(toastText.includes('已保存'), '保存成功回执走统一短提示', toastText)
    expect(
      (await toast.getAttribute('class'))?.includes('bio-toast-info') === true,
      'toast 语义色为 info/success 档',
      String(await toast.getAttribute('class')),
    )
    const toastBox = await toast.boundingBox()
    const viewport = page.viewportSize()
    expect(
      toastBox !== null &&
        viewport !== null &&
        Math.abs(toastBox.x + toastBox.width / 2 - viewport.width / 2) < 24 &&
        toastBox.y < 400,
      'toast 位置在画布顶部居中（不是右下角）',
      toastBox === null ? 'no box' : `${Math.round(toastBox.x)},${Math.round(toastBox.y)}`,
    )

    /* 4. 结构视口短回声也走平台 toast：回执文案必须出现在 `.bio-toast`，
     *    不能落进视口自建的 `.bio-vtoast`（后者只是旧宿主兜底）。 */
    await openCommand(page, '视图', 'struct.view.grid')
    await wait(500)
    const viewEcho = await waitUntil(
      async () => {
        const texts = await page.locator('.bio-toast').allTextContents()
        return texts.find((text) => text.includes('网格')) ?? false
      },
      '网格开关回执',
      10000,
    )
    expect(typeof viewEcho === 'string' && viewEcho.includes('网格'), '视图命令回执出现在统一 toast 中', String(viewEcho))
    const viewportToastTexts = await page
      .locator('.bio-vtoast[data-state="shown"]')
      .allTextContents()
      .catch(() => [])
    expect(
      viewportToastTexts.some((text) => text.includes('网格')) === false,
      '没落到视口自建的 .bio-vtoast（统一到平台宿主）',
      viewportToastTexts.join(' | '),
    )

    /* 5. 结构工作台工况对话框：统一壳 */
    await openCommand(page, '定义', 'struct.define.case')
    await dialog(page).waitFor({ state: 'visible', timeout: 20000 })
    expect(
      (await page.locator('.bio-dialog.bio-dialog-shell').count()) === 1,
      '工况对话框走统一壳（case-dialog 迁移）',
    )
    const caseTitle = await page.locator('.bio-dialog-title').first().innerText()
    expect(caseTitle.length > 0, '工况对话框标题非空', caseTitle)
    expect(
      (await page.locator('.bio-dialog').first().getAttribute('class'))?.includes('bio-dialog--wide') === true,
      '工况对话框使用 wide 尺寸档（不再手写 760/900）',
      String(await page.locator('.bio-dialog').first().getAttribute('class')),
    )
    expect(
      (await page.locator('.bio-dialog-footer .bio-ui-btn').count()) >= 2,
      '工况页脚按钮是原语按钮（取消/确定）',
    )
    expect(
      (await page.locator('.case-dialog-layout').count()) === 1,
      '工况两栏业务内容保留（左列表 + 右表单）',
    )
    await page.keyboard.press('Escape')
    await waitUntil(async () => (await page.locator('.bio-dialog').count()) === 0, '工况关窗')
    expect(true, '工况对话框 Esc 关闭')

    /* 6. 编组对话框（entry 可用时）：统一壳 */
    await clickTabId(page, 'model')
    const groupButton = command(page, 'struct.group.create')
    const groupEnabled = (await groupButton.count()) === 0 ? false : await groupButton.isEnabled()
    if (groupEnabled) {
      await groupButton.click()
      await wait(400)
      const groupShell = page.locator('.bio-dialog.bio-dialog-shell')
      if ((await groupShell.count()) === 1) {
        expect(true, '编组对话框走统一壳（group-dialog 迁移）')
        expect(
          (await page.locator('.group-dialog-root').count()) === 1,
          '编组业务内容（.group-dialog-root）保留',
        )
        await page.keyboard.press('Escape')
        await waitUntil(async () => (await page.locator('.bio-dialog').count()) === 0, '编组关窗')
      } else {
        expect(false, '编组对话框走统一壳（group-dialog 迁移）')
      }
    } else {
      note('SKIP 编组入口在有模型但无保存权限时禁用；工况/钢结构两处已覆盖统一壳')
    }

    expect(pageErrors.length === 0, 'struct 阶段无 pageerror', pageErrors.join(' | ').slice(0, 300))
    await page.screenshot({ path: `${SHOT_DIR}/p318-struct.png` })
    await page.close()
  })

  /* ═══════════════ ② cad-only：CAD2D 对话框 + Field ═══════════════ */
  await withServer('cad-only', 'cad', async (base) => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 950 } })
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    await page.goto(base, { waitUntil: 'domcontentloaded' })
    await waitUntil(
      async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
      'CAD 外壳加载',
      60000,
    )

    await openCommand(page, '文件', 'cad.cmd.fileOpen')
    await dialog(page).waitFor({ state: 'visible', timeout: 20000 })
    expect(
      (await page.locator('.bio-dialog.bio-dialog-shell').count()) === 1,
      'CAD2D 打开图纸对话框走统一壳（scaffold 迁移）',
    )
    expect(
      (await page.locator('.bio-dialog-title').first().innerText()).includes('打开图纸'),
      'CAD2D 对话框标题统一渲染',
    )
    expect(
      (await page.locator('.bio-dialog .bio-ui-field').count()) >= 1,
      'CAD2D 表单字段走 Field 原语（label/hint/关联）',
    )
    expect(
      (await page.locator('.bio-dialog-footer button').count()) >= 2,
      'CAD2D 对话框有页脚按钮',
    )
    await page.keyboard.press('Escape')
    await waitUntil(async () => (await page.locator('.bio-dialog').count()) === 0, 'CAD 打开图纸关窗')

    await openCommand(page, '布局', 'cad.cmd.layoutManager')
    await dialog(page).waitFor({ state: 'visible', timeout: 20000 })
    expect(
      (await page.locator('.bio-dialog.bio-dialog-shell').count()) === 1,
      'CAD2D 布局管理器走统一壳',
    )
    expect(
      (await page.locator('[data-role="cad-layout-list"]').count()) === 1,
      '布局管理器业务内容保留（布局列表）',
    )
    await page.keyboard.press('Escape')
    await waitUntil(async () => (await page.locator('.bio-dialog').count()) === 0, '布局管理器关窗')
    expect(pageErrors.length === 0, 'cad-only 阶段无 pageerror', pageErrors.join(' | ').slice(0, 300))
    await page.screenshot({ path: `${SHOT_DIR}/p318-cad2d.png` })
    await page.close()
  })

  /* ═══════════════ ③ arch-scheme：三维 SearchBox / ColorSwatch ═══════════════ */
  await withServer('arch-scheme', 'arch', async (base) => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 950 } })
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    await page.goto(base, { waitUntil: 'domcontentloaded' })
    await waitUntil(async () => (await page.locator('.bio-browser').count()) === 1, '项目浏览器加载', 60000)
    expect(true, '外壳 + arch-scheme 三维浏览器加载完成')

    await page.locator('[data-browser-tab="layers"]').click()
    await wait(250)
    expect(
      (await page.locator('.bio-browser .bio-ui-swatch').count()) >= 1,
      '三维图层色块走 ColorSwatch 原语（.bio-ui-swatch）',
    )
    expect(
      (await page.locator('.bio-browser-layer-swatch').count()) === 0,
      '三维图层不再自建 .bio-browser-layer-swatch',
    )

    await page.locator('[data-browser-tab="model"]').click()
    await wait(250)
    expect(
      (await page.locator('.bio-browser .bio-ui-search').count()) === 1,
      '三维项目浏览器搜索框走 SearchBox 原语（.bio-ui-search）',
    )
    const searchInput = page.locator('[data-role="browser-search"]')
    expect(
      (await searchInput.count()) === 1 && (await searchInput.getAttribute('aria-label')) === '搜索对象',
      'SearchBox 保留 data-role 与可读名称',
    )
    await searchInput.fill('__p318_no_match__')
    await wait(350)
    const emptyText = await page.locator('.bio-browser-empty').first().innerText()
    expect(emptyText.includes('没有匹配'), 'SearchBox 输入触发搜索过滤（空态提示按搜索口径）', emptyText.slice(0, 60))
    await page.screenshot({ path: `${SHOT_DIR}/p318-cad3d.png` })
    expect(pageErrors.length === 0, 'arch-scheme 阶段无 pageerror', pageErrors.join(' | ').slice(0, 300))
    await page.close()
  })

  exitCode = checks.every((entry) => entry.pass) ? 0 : 1
} catch (error) {
  note(`ERROR ${error instanceof Error ? error.message : String(error)}`)
  if (error instanceof Error && error.stack) note(error.stack)
  exitCode = 1
} finally {
  if (browser !== null) {
    try {
      await browser.close()
    } catch {
      // 已关闭。
    }
  }
  const passed = checks.filter((entry) => entry.pass).length
  note('')
  note(`P318 真机验收：${passed} / ${checks.length} 通过`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  process.exitCode = exitCode
}
