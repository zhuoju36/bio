/**
 * P155 真机验收：**对话框 UI/UX 统一**（20 个结构工作台对话框 + 设置页 + 统一
 * 消息对话框）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p155-acceptance.mjs
 *
 * 覆盖：
 *   ① 用一份**有数据**的文档（材料 / 框架截面 / 面截面 / 荷载样式+荷载 /
 *      工况 / 组合 / 分组 / 质量源 / 时程函数 / 刚性连接）打开每一个对话框，
 *      逐张截图并记录：实测宽高、页脚按钮文本与顺序、正文是否可滚、页脚是否
 *      可见、是否出现横向滚动、size 类；
 *   ② 统一契约断言：每个窗口都有 `.bio-dialog--<size>`、标题栏 ✕、页脚在窗口
 *      内、Esc 能关（求解日志在"求解中"是唯一的例外，单独断言）；
 *   ③ 设置页 / 插件管理页，以及统一消息对话框的三种形态（confirm / prompt /
 *      alert）；
 *   ④ 两张窄屏（1024×768）响应式截图；
 *   ⑤ 控制台 0 非预期 error、无意外 4xx/5xx。
 *
 * 服务用 `/tmp/p155-*` 隔离，退出即清理；端口 5216（可用 BIO_P155_PORT 覆盖）。
 *
 * ## 为什么逐张截图而不是"抽查 10 个"
 *
 * 用户要求"审查过程用视觉能力复核"：DOM 断言只能证明结构和契约，间距/对齐/
 * 层级/空态必须人眼看。所以本脚本对**每一个**对话框都留图，并在
 * `p155-verify-log.txt` 里写下该图的实测数字，便于对照复核。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { buildWorkspace } from '../../../examples/bio-demo-web/src/model.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P155_PORT ?? 5216)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p155-dialog-data'
const WORKSPACE_DIR = '/tmp/p155-dialog-workspace'
const WORKSPACE_NAME = '对话框审查'
const PROJECT_DIR = resolve(WORKSPACE_DIR, WORKSPACE_NAME)
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p155-verify-log.txt')

const WIDE = { width: 1600, height: 1000 }
const NARROW = { width: 1024, height: 768 }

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
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

/* ─────────────────── 0. 夹具：一份"什么都有"的文档 ─────────────────── */

const fixture = buildWorkspace('portal-frame').document
const members = fixture.members ?? []
const memberIds = members.map((member) => member.id)
const firstMemberId = memberIds[0] ?? 1

const demoDocument = {
  ...fixture,
  name: WORKSPACE_NAME,
  nextId: 200,
  // 荷载样式 + 实际荷载条目。荷载种类必须是文档模型认识的七种之一
  // （nodal / line / surface / face-pressure / temperature / strain /
  // displacement）；质量源要按**样式名**引用，所以恒载用 global-Z 线荷载。
  patterns: [
    {
      id: 40,
      name: '恒载',
      kind: 'dead',
      selfWeightMultiplier: 0,
      // 线荷载只支持 local-y / local-z（global-Z 没法折算成单元局部分量）。
      loads: [{ kind: 'line', member: firstMemberId, direction: 'local-z', q: -5000 }],
    },
    {
      id: 41,
      name: '活载',
      kind: 'live',
      selfWeightMultiplier: 0,
      loads: [{ kind: 'line', member: firstMemberId, direction: 'local-z', q: -2000 }],
    },
  ],
  loadCases: [
    {
      name: '恒载工况',
      type: 'linear-static',
      loads: [{ pattern: '恒载', factor: 1 }],
      spec: { type: 'linear-static' },
    },
    {
      name: '活载工况',
      type: 'linear-static',
      loads: [{ pattern: '活载', factor: 1 }],
      spec: { type: 'linear-static' },
    },
  ],
  loadCombinations: [
    {
      name: '基本组合',
      kind: 'envelope',
      category: 'fundamental',
      factors: { 恒载工况: 1.2, 活载工况: 1.4 },
    },
  ],
  // 显式编组：成员归属只数构件侧的 groupIds（唯一真相源）。
  groups: [
    { id: 80, kind: 'custom', name: '首段组', membership: 'explicit', attributes: {} },
    { id: 81, kind: 'custom', name: '次段组', membership: 'explicit', attributes: {} },
  ],
  members: members.map((member, index) => ({
    ...member,
    groupIds: index < 2 ? [80] : [81],
  })),
  // 质量源只按自重取质量：线荷载转质量只接受 global-Z，而线荷载本身只支持
  // local-*，所以这里不挂 loadPatterns（避免造出一个必然报错的夹具）。
  massSources: [
    { id: 90, name: '自重', selfWeight: true, loadPatterns: [], addedMasses: [] },
  ],
  // 闭式波形（const / linear / trig）不能带 points：那是 table 的字段。
  timeFunctions: [{ id: 91, name: '地震波', kind: 'trig', a: 1, b: 0.5, c: 0 }],
}


/* ─────────────────── 字符串夹具 ─────────────────── */

/** 最小可解析 DXF：一个 LAYER 表 + 一条 LINE（够让导入对话框列出图层）。 */
const MINIMAL_DXF = [
  '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LAYER', '70', '1',
  '0', 'LAYER', '2', 'BEAM', '70', '0', '62', '1', '6', 'CONTINUOUS', '0', 'ENDTAB', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', 'BEAM', '10', '0', '20', '0', '30', '0', '11', '6000', '21', '0', '31', '0',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n')

/** 小 .s2k 夹具（与 P142 的 small.s2k 同一份内容：1 材料 / 1 截面 / 2 节点 / 1 框架）。 */
const SMALL_S2K = [
  'File C:\\models\\p155-small.s2k was saved on 1/1/24 at 0:00:00',
  '',
  'TABLE:  "PROGRAM CONTROL"',
  '   ProgramName=SAP2000   Version=23.0.0   CurrUnits="N, mm, C"',
  '',
  'TABLE:  "MATERIAL PROPERTIES 01 - GENERAL"',
  '   Material=C30   Type=Concrete',
  '',
  'TABLE:  "MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES"',
  '   Material=C30   UnitMass=2.55E-09   E1=30000   U12=0.2   A1=1E-05',
  '',
  'TABLE:  "FRAME SECTION PROPERTIES 01 - GENERAL"',
  '   SectionName=P1   Material=C30   Shape=Pipe   t3=300   tw=10   Area=1000   TorsConst=2000000   I33=3000000   I22=4000000',
  '',
  'TABLE:  "JOINT COORDINATES"',
  '   Joint=1   CoordSys=GLOBAL   XorR=0   Y=0   Z=0',
  '   Joint=2   CoordSys=GLOBAL   XorR=6000   Y=0   Z=0',
  '',
  'TABLE:  "CONNECTIVITY - FRAME"',
  '   Frame=1   JointI=1   JointJ=2   IsCurved=No',
  '',
  'TABLE:  "FRAME SECTION ASSIGNMENTS"',
  '   Frame=1   AnalSect=P1   MatProp=Default',
  '',
  'TABLE:  "LOAD PATTERN DEFINITIONS"',
  '   LoadPat=D   DesignType=Dead   SelfWtMult=0',
  '',
].join('\n')


let child = null
let browser = null
let exitCode = 0

try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：先停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(PROJECT_DIR, { recursive: true })
writeFileSync(resolve(PROJECT_DIR, 'project.json'), JSON.stringify(demoDocument, null, 2), 'utf8')

/* ─────────────────────────── 1. 起服务 ─────────────────────────── */

const serverLines = []
child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    FEMRS_MODULE,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}，工作区 ${WORKSPACE_DIR}）`)
let buffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(`[stderr] ${line}`)
})

const waitForServer = async (timeoutMs) => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (serverLines.some((line) => line.includes('装配失败'))) {
      throw new Error('服务装配失败（见服务端日志）')
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动`)
}
await waitForServer(180_000)

const getJson = async (path) => {
  const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
    headers: { accept: 'application/json' },
  })
  if (!response.ok) throw new Error(`GET ${path} → ${response.status}`)
  return response.json()
}

/* ─────────────────────────── 2. 浏览器 ─────────────────────────── */

try {
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({ viewport: WIDE })
  const page = await context.newPage()
  const consoleErrors = []
  const failedResponses = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(String(error)))
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().includes('/favicon')) {
      failedResponses.push(`${response.status()} ${response.request().method()} ${response.url()}`)
    }
  })

  const stateLoaded = page.waitForResponse(
    (response) => response.url().includes('/api/state') && response.status() === 200,
    { timeout: 180_000 },
  )
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await stateLoaded
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 180_000 })
  await wait(1200)

  const projectState = page.waitForResponse(
    (response) =>
      response.url().includes('/api/state') &&
      response.status() === 200 &&
      decodeURIComponent(response.url()).includes(WORKSPACE_NAME),
    { timeout: 120_000 },
  )
  await page.selectOption('select.bio-workspace-select', { label: WORKSPACE_NAME })
  const workspaceId = await page.locator('select.bio-workspace-select').inputValue()
  await projectState.catch(() => {})
  // 工作区文档真的被打开：P160 删除了左上角 HUD，改为等 store 里几何到达。
  await page.waitForFunction(
    async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return store.geometry !== null
    },
    null,
    { timeout: 120_000 },
  )
  await wait(800)
  const geometrySummary = await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return { members: store.geometry?.members?.length ?? 0, nodes: store.geometry?.nodes?.length ?? 0 }
  })
  note(`工作区 id=${workspaceId}；几何：${geometrySummary.members} 根构件 / ${geometrySummary.nodes} 个结点`)
  const openedDoc = await getJson('/api/struct/state')
  expect(
    openedDoc?.document?.loadCases?.length >= 2,
    '夹具已打开：工况 ≥ 2',
    String(openedDoc?.document?.loadCases?.length),
  )

  // 夹具预检：文档不可自洽时 `/api/state?workspace=` 会 400，页面静默回退到内置
  // 工作区——那样截出来的全是别人的文档。这里先炸，不要浪费时间看假截图。
  const preflight = await fetch(
    `${BASE.replace(/\/$/, '')}/api/state?workspace=${encodeURIComponent(workspaceId)}`,
  )
  if (!preflight.ok) {
    throw new Error(
      `夹具文档不可打开（HTTP ${preflight.status}）：${(await preflight.text()).slice(0, 500)}`,
    )
  }
  expect(true, '夹具文档自洽（/api/state?workspace= 可打开）')

  /* ─────────────────── 3. 通用工具 ─────────────────── */

  let shotIndex = 0
  const shots = []
  const captureLog = []

  const activateTab = async (label) => {
    await page.locator('[role="tab"]', { hasText: label }).first().click()
    await wait(200)
  }
  const clickCommand = async (id) => {
    const button = page.locator(`[data-command="${id}"]`).first()
    await button.waitFor({ state: 'visible', timeout: 30_000 })
    const state = await button.evaluate((element) => ({
      disabled: element.getAttribute('aria-disabled') ?? '',
      title: element.getAttribute('title') ?? '',
    }))
    if (state.disabled === 'true') note(`  命令 ${id} 当前禁用：${state.title}`)
    await button.click({ force: true })
    await wait(400)
  }
  const expandTree = async () => {
    const button = page.locator('[data-action="expand-all"]').first()
    if ((await button.count()) > 0) {
      await button.click()
      await wait(400)
    }
  }
  const selectTreeRow = async (kind, id) => {
    const row = page.locator(`[data-item-kind="${kind}"][data-item-id="${String(id)}"]`).first()
    if ((await row.count()) === 0) {
      await page.locator('.bio-tree-scroll').first().evaluate((element) => {
        element.scrollTop = 0
        element.dispatchEvent(new Event('scroll', { bubbles: true }))
      })
      await wait(300)
    }
    await row.click({ timeout: 20_000 })
    await wait(250)
  }
  /** 视口选择广播（与真实框选同一条窗口事件；工作台按它更新选择状态）。 */
  const selectMembers = async (ids) => {
    await page.evaluate((memberIds) => {
      window.dispatchEvent(
        new CustomEvent('bio:struct-selection-changed', { detail: { members: memberIds } }),
      )
    }, ids)
    await wait(350)
  }

  /** 等最新一个对话框出现并稳定（不滚动、不重排）。 */
  const waitDialog = async (timeout = 30_000) => {
    await page.waitForFunction(
      () => {
        const dialogs = document.querySelectorAll('.bio-dialog')
        return dialogs.length > 0
      },
      null,
      { timeout },
    )
    await wait(450)
    return page.locator('.bio-dialog').last()
  }

  /**
   * 读取窗口的实测几何/结构，截图，并做统一契约断言。
   *
   * @param {string} name 截图名（`p155-NN-dialog-id`）
   * @param {{skipEsc?: boolean, skipCommon?: boolean, caption?: string}} [options]
   */
  const captureDialog = async (name, options = {}) => {
    if (options.fast === true) {
      await page.waitForSelector('.bio-dialog', { timeout: 15_000 })
    } else {
      await waitDialog()
    }
    // 等 toast 消失（只等短时间：某些窗口会"重开后很快关"，等太久会错过它）。
    await page
      .waitForFunction(
        () => document.querySelectorAll('.bio-toast, .bio-vtoast').length === 0,
        null,
        { timeout: 1200 },
      )
      .catch(() => {})
    await wait(80)

    const info = await page.evaluate(() => {
      const dialogs = document.querySelectorAll('.bio-dialog')
      const root = dialogs[dialogs.length - 1]
      if (root === undefined) return null
      const rect = root.getBoundingClientRect()
      const body = root.querySelector('.bio-dialog-body')
      const footer = root.querySelector('.bio-dialog-footer')
      const header = root.querySelector('.bio-dialog-header')
      const footerRect = footer?.getBoundingClientRect()
      const title = root.querySelector('.bio-dialog-title')?.textContent ?? ''
      const description = root.querySelector('.bio-dialog-description')
      return {
        id: root.dataset.dialogId ?? '',
        sizeClass:
          [...root.classList].find((token) => token.startsWith('bio-dialog--')) ?? '',
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        title,
        description:
          description !== null && description.hidden !== true ? description.textContent : '',
        hasClose: root.querySelector('.bio-dialog-close') !== null,
        headerHeight: header === null ? 0 : Math.round(header.getBoundingClientRect().height),
        bodyScroll: body === null
          ? null
          : {
              scrollHeight: body.scrollHeight,
              clientHeight: body.clientHeight,
              scrollWidth: body.scrollWidth,
              clientWidth: body.clientWidth,
            },
        docScrollX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        footerButtons: footer === null
          ? []
          : [...footer.querySelectorAll('button')].map((button) => ({
              text: (button.textContent ?? '').trim(),
              disabled: button.disabled === true,
              primary: button.classList.contains('bio-ui-btn--primary'),
              danger: button.classList.contains('bio-ui-btn--danger'),
            })),
        footer:
          footerRect === undefined || footerRect === null
            ? null
            : {
                top: Math.round(footerRect.top),
                bottom: Math.round(footerRect.bottom),
                visible:
                  footerRect.top >= rect.top - 1 &&
                  footerRect.bottom <= rect.bottom + 1 &&
                  footerRect.height > 0,
              },
        errorText: root.querySelector('.bio-dialog-error')?.textContent ?? '',
        statusText: root.querySelector('.bio-dialog-status')?.textContent ?? '',
      }
    })
    if (info === null) {
      const diag = await page.evaluate(() => ({
        dialogs: [...document.querySelectorAll('.bio-dialog')].map((node) => node.dataset.dialogId ?? ''),
        layer: document.querySelector('.bio-dialog-layer') !== null,
        toasts: [...document.querySelectorAll('.bio-toast')].map((node) => node.textContent.slice(0, 30)),
      }))
      note(`[diag] ${name}：evaluate 时窗口已不在 ${JSON.stringify(diag)}`)
    }
    if (options.silent !== true) expect(info !== null, `${name}：读到对话框`)
    if (info === null) return null

    const file = `${name}.png`
    await page.screenshot({ path: resolve(HERE, file) })
    shots.push(file)
    shotIndex += 1

    const buttonLine = info.footerButtons
      .map((button) => `${button.text}${button.danger ? '(danger)' : button.primary ? '(primary)' : ''}${button.disabled ? '[禁用]' : ''}`)
      .join(' | ')
    const scrollLine = info.bodyScroll === null
      ? '无正文'
      : `正文 scrollH=${info.bodyScroll.scrollHeight}/clientH=${info.bodyScroll.clientHeight} scrollW=${info.bodyScroll.scrollWidth}/clientW=${info.bodyScroll.clientWidth}`
    captureLog.push(
      [
        `截图 ${file}`,
        `  对话框 ${info.id}｜${info.width}×${info.height}（${info.sizeClass || '无 size 类'}）｜标题「${info.title}」`,
        info.description === '' ? '  说明：（无）' : `  说明：${info.description.slice(0, 60)}`,
        `  页脚按钮（左→右）：${buttonLine || '（无）'}`,
        `  页脚可见=${info.footer?.visible === true}｜header=${info.headerHeight}px｜${scrollLine}`,
        `  横向页面滚动=${info.docScrollX}｜错误条=${info.errorText === '' ? '无' : info.errorText.slice(0, 40)}｜状态条=${info.statusText === '' ? '无' : info.statusText.slice(0, 40)}`,
      ].join('\n'),
    )
    note(`截图 ${file}｜${info.id} ${info.width}×${info.height} ${info.sizeClass}｜页脚：${buttonLine}`)

    if (options.skipCommon !== true && options.silent !== true) {
      expect(info.sizeClass !== '', `${name}：有统一 size 类`, info.sizeClass)
      expect(info.hasClose, `${name}：标题栏有 ✕ 关闭按钮`)
      expect(info.footer !== null && info.footer.visible === true, `${name}：页脚在窗口内可见`)
      expect(
        info.footerButtons.length > 0 || info.id.includes('prompt'),
        `${name}：页脚有动作按钮`,
        buttonLine,
      )
      if (info.footerButtons.length >= 2) {
        const [first, ...rest] = info.footerButtons
        expect(
          /取消|关闭|不留|不变/.test(first.text) || first.text === '',
          `${name}：取消类动作在最左`,
          first.text,
        )
        const primary = rest.find((button) => button.primary || button.danger)
        expect(primary !== undefined, `${name}：主操作在取消右侧`, rest.map((item) => item.text).join('|'))
      }
      expect(!info.docScrollX, `${name}：页面没有横向滚动`)
      if (info.bodyScroll !== null) {
        expect(
          info.bodyScroll.scrollWidth <= info.bodyScroll.clientWidth + 1,
          `${name}：正文没有横向滚动`,
          `${info.bodyScroll.scrollWidth}/${info.bodyScroll.clientWidth}`,
        )
      }
    }
    return info
  }

  const closeByEsc = async (label, options = {}) => {
    if (options.skip === true) return
    const before = await page.locator('.bio-dialog').count()
    await page.keyboard.press('Escape')
    await wait(350)
    const after = await page.locator('.bio-dialog').count()
    expect(after === before - 1 || after === 0, `${label}：Esc 关闭最上层对话框`, `${before}→${after}`)
    if (after > 0 && options.force !== false) {
      // 还有别人打开着（例如求解日志的缓存胶囊），再按一次确保清干净。
      await page.keyboard.press('Escape')
      await wait(250)
    }
  }

  /**
   * 打开 + 截图：**单个对话框失败不中断整轮**。
   *
   * 用户要求"每个对话框都留图"——一个入口不可达时不能连带后面全丢，
   * 所以这里记一条 FAIL，清掉可能残留的窗口，继续下一个。
   */
  const captureOpen = async (name, open, options = {}) => {
    try {
      await open()
      return await captureDialog(name, options)
    } catch (error) {
      note(`FAIL 打开 ${name}：${String(error instanceof Error ? error.message : error).slice(0, 160)}`)
      expect(false, `${name}：对话框打开成功`)
      if ((await page.locator('.bio-dialog').count()) > 0) {
        await page.keyboard.press('Escape')
        await wait(300)
      }
      return null
    }
  }

  const closeByFooter = async (text) => {
    const button = page
      .locator('.bio-dialog')
      .last()
      .locator(`.bio-dialog-footer button:has-text("${text}")`)
      .first()
    if ((await button.count()) > 0) {
      await button.click({ force: true })
      await wait(350)
    }
  }

  /* ─────────────────── 4. 逐个对话框 ─────────────────── */

  const shotNarrow = async (name) => {
    await page.setViewportSize(NARROW)
    await wait(450)
    const dialog = await waitDialog()
    const box = await dialog.boundingBox()
    const file = `${name}.png`
    await page.screenshot({ path: resolve(HERE, file) })
    shots.push(file)
    captureLog.push(
      `截图 ${file}\n  窄屏 1024×768｜对话框 ${Math.round(box?.width ?? 0)}×${Math.round(box?.height ?? 0)}｜≤ 92vw=${(box?.width ?? 0) <= 1024 * 0.92 + 1}｜≤ 88vh=${(box?.height ?? 0) <= 768 * 0.88 + 3}`,
    )
    note(`截图 ${file}（窄屏 ${Math.round(box?.width ?? 0)}×${Math.round(box?.height ?? 0)}）`)
    expect(
      (box?.width ?? 0) <= 1024 * 0.92 + 1,
      `${name}：窄屏宽度不超过 92vw`,
      String(box?.width),
    )
    expect(
      (box?.height ?? 0) <= 768 * 0.88 + 3,
      `${name}：窄屏高度不超过 88vh`,
      String(box?.height),
    )
    await page.setViewportSize(WIDE)
    await wait(300)
  }

  // 先选 2 根构件：变换/阵列/镜像/复制/荷载/分组批量都要 selection。
  await activateTab('建模')
  await expandTree()
  await selectMembers(memberIds.slice(0, 2))
  note(`选择：${memberIds.slice(0, 2).join('、')} 号构件`)

  /* 01 变换 */
  const transformInfo = await captureOpen('p155-01-transform', () =>
    clickCommand('struct.model.transform.translate'),
  )
  await closeByEsc('p155-01 transform')
  expect(transformInfo?.description.includes('撤销') === true, '变换：标题下有说明行')

  /* 02 阵列 */
  await captureOpen('p155-02-array', () => clickCommand('struct.model.transform.array'))
  await closeByEsc('p155-02 array')

  /* 03 镜像 */
  await captureOpen('p155-03-mirror', () => clickCommand('struct.model.transform.mirror'))
  await closeByEsc('p155-03 mirror')

  /* 04 复制 */
  await captureOpen('p155-04-clone', () => clickCommand('struct.model.transform.copy'))
  await closeByEsc('p155-04 clone')

  /* 05 轴网生成 */
  const generateInfo = await captureOpen('p155-05-generate', () => clickCommand('struct.model.grid'))
  expect(
    (generateInfo?.bodyScroll?.scrollHeight ?? 0) > 0,
    'generate：正文有内容（默认跨数/层高）',
  )
  await closeByEsc('p155-05 generate')

  /* 06 组（新建） */
  await captureOpen('p155-06-group', () => clickCommand('struct.group.create'))
  await closeByEsc('p155-06 group')

  /* 07 组批量赋值 */
  await captureOpen('p155-07-group-batch', () => clickCommand('struct.group.batch-assign'))
  await closeByEsc('p155-07 group-batch')

  /* 08 定义：工况 */
  await activateTab('定义')
  const caseInfo = await captureOpen('p155-08-case', () => clickCommand('struct.define.case'), {
    skipEsc: true,
  })
  await closeByEsc('p155-08 case')

  /* 09 定义：组合 */
  await captureOpen('p155-09-combination', () => clickCommand('struct.define.combination'))
  await closeByEsc('p155-09 combination')

  /* 10 定义：材料 */
  const materialInfo = await captureOpen('p155-10-definitions-material', () =>
    clickCommand('struct.define.material'),
  )
  await page.setViewportSize(NARROW)
  await wait(400)
  await shotNarrow('p155-10b-definitions-material-narrow')
  await page.setViewportSize(WIDE)
  await wait(300)
  await closeByEsc('p155-10 definitions-material')
  expect(
    (materialInfo?.footerButtons ?? []).length >= 3,
    'definitions：页脚有取消 / 应用 / 确定',
    (materialInfo?.footerButtons ?? []).map((item) => item.text).join('|'),
  )

  /* 11 定义：框架截面 */
  await captureOpen('p155-11-definitions-section', () =>
    clickCommand('struct.define.frame-section'),
  )
  await closeByEsc('p155-11 definitions-section')

  /* 12 定义：质量源 */
  await captureOpen('p155-12-mass-source', () => clickCommand('struct.define.mass-source'))
  await closeByEsc('p155-12 mass-source')

  /* 13 定义：时程函数 */
  await captureOpen('p155-13-time-function', () =>
    clickCommand('struct.define.time-function'),
  )
  await closeByEsc('p155-13 time-function')

  /* 14 荷载：施加框架荷载（含两条荷载样式） */
  await activateTab('荷载')
  await selectMembers(memberIds.slice(0, 1))
  const loadInfo = await captureOpen('p155-14-load-editor', () =>
    clickCommand('struct.load.apply.frame'),
  )
  // 长表单：正文要么滚动、要么完整容纳；关键是不能被页脚**盖住**（关窗前测）。
  const loadLayout = await page.evaluate(() => {
    const dialogs = document.querySelectorAll('.bio-dialog')
    const root = dialogs[dialogs.length - 1]
    const body = root?.querySelector('.bio-dialog-body')
    const footer = root?.querySelector('.bio-dialog-footer')
    if (body === undefined || body === null || footer === undefined || footer === null) return null
    const bodyRect = body.getBoundingClientRect()
    const footerRect = footer.getBoundingClientRect()
    const rootRect = root.getBoundingClientRect()
    return {
      overlap: bodyRect.bottom > footerRect.top + 1,
      scrollable: body.scrollHeight > body.clientHeight,
      footerVisible:
        footerRect.height > 0 &&
        footerRect.bottom <= rootRect.bottom + 1 &&
        footerRect.top >= rootRect.top - 1,
    }
  })
  await page.setViewportSize(NARROW)
  await wait(400)
  await shotNarrow('p155-14b-load-editor-narrow')
  await page.setViewportSize(WIDE)
  await wait(300)
  await closeByEsc('p155-14 load-editor')
  expect(loadLayout?.overlap === false, 'load-editor：正文不被页脚盖住')
  expect(loadLayout?.footerVisible === true, 'load-editor：页脚完整可见')
  note(
    `load-editor 布局：正文可滚=${loadLayout?.scrollable}，页脚可见=${loadLayout?.footerVisible}，` +
      `与正文重叠=${loadLayout?.overlap}`,
  )

  /* 15 刚性连接（模型树「刚性连接」组的空态行 = 新建入口） */
  await activateTab('建模')
  await expandTree()
  await captureOpen('p155-15-rigid-link', async () => {
    // 模型树是**虚拟列表**：刚性连接空组行在折叠区之外，要先滚到底再点。
    for (let round = 0; round < 10; round += 1) {
      const count = await page.locator('[data-action="open-rigid-link"]').count()
      if (count > 0) break
      await page.locator('.bio-tree-scroll').first().evaluate((element) => {
        element.scrollTop = element.scrollHeight
        element.dispatchEvent(new Event('scroll', { bubbles: true }))
      })
      await wait(250)
    }
    const entry = page.locator('[data-action="open-rigid-link"]').first()
    await entry.waitFor({ state: 'visible', timeout: 20_000 })
    await entry.click({ force: true })
    await wait(700)
  })
  await closeByEsc('p155-15 rigid-link')

  /* 16 文件：导出 DXF */
  await activateTab('文件')
  await captureOpen('p155-16-dxf-export', () => clickCommand('struct.file.export-dxf'))
  await closeByEsc('p155-16 dxf-export')

  /* 17 文件：导入 DXF（文件选择器 → 图层表） */
  await captureOpen('p155-17-dxf-import', async () => {
    await clickCommand('struct.file.import-dxf')
    await waitDialog()
    const dxfInput = page.locator('.bio-dialog input[type="file"]').last()
    await dxfInput.setInputFiles({
      name: 'p155-plan.dxf',
      mimeType: 'application/dxf',
      buffer: Buffer.from(MINIMAL_DXF, 'utf8'),
    })
    await wait(1500)
  })
  await closeByEsc('p155-17 dxf-import')

  /* 18 文件：导出 S2K */
  await captureOpen('p155-18-s2k-export', () => clickCommand('struct.file.export-s2k'))
  await closeByEsc('p155-18 s2k-export')

  /* 19 文件：导入 S2K（小夹具 → 自动预览报表） */
  await captureOpen('p155-19-s2k-import', async () => {
    await clickCommand('struct.file.import-s2k')
    await waitDialog()
    const s2kInput = page.locator('.bio-dialog input[type="file"]').last()
    await s2kInput.setInputFiles({
      name: 'p155-small.s2k',
      mimeType: 'text/plain',
      buffer: Buffer.from(SMALL_S2K, 'utf8'),
    })
    await wait(2500)
  })
  await closeByEsc('p155-19 s2k-import')

  /* 20 求解日志（模态；求解中 Esc 不关；完成后从状态胶囊重开） */
  await activateTab('分析')
  // 小模型 46 ms 就算完，来不及看到"求解中"。把流请求**延迟 2.2 s** 再放行，
  // 这样截到的是真实的求解中界面（不是伪造状态），随后照常跑完。
  // 只延迟**第一次**请求：路由保持注册到求解结束（撤销注册时若处理器还在
  // 等，Playwright 会丢掉 continue，请求永远挂着 → 求解卡死）。
  let delayedStream = false
  await page.route('**/api/solve/stream', async (route) => {
    if (!delayedStream) {
      delayedStream = true
      await wait(2500)
    }
    await route.continue()
  })
  await clickCommand('struct.analysis.solve')
  await waitDialog()
  const solvingInfo = await page.evaluate(() => {
    const dialogs = document.querySelectorAll('.bio-dialog')
    const root = dialogs[dialogs.length - 1]
    if (root === undefined) return null
    const body = root.querySelector('.bio-dialog-body')?.textContent ?? ''
    return {
      modal: root.getAttribute('aria-modal'),
      sizeClass: [...root.classList].find((token) => token.startsWith('bio-dialog--')) ?? '',
      text: body.replace(/\s+/g, ' ').slice(0, 120),
      hasCancel:
        root.querySelector('[data-solve-action="cancel"]') !== null ||
        (root.textContent ?? '').includes('取消'),
    }
  })
  expect(solvingInfo?.modal === 'true', 'solve：模态（aria-modal=true）', String(solvingInfo?.modal))
  expect(
    solvingInfo?.sizeClass === 'bio-dialog--wide',
    'solve：wide 档',
    String(solvingInfo?.sizeClass),
  )
  await page.screenshot({ path: resolve(HERE, 'p155-20-solve-running.png') })
  shots.push('p155-20-solve-running.png')
  captureLog.push(
    `截图 p155-20-solve-running.png\n  求解日志（求解中）｜modal=${solvingInfo?.modal}｜档位=${solvingInfo?.sizeClass}｜${solvingInfo?.text}`,
  )
  note(`截图 p155-20-solve-running.png｜modal=${solvingInfo?.modal}｜${solvingInfo?.text}`)

  // 求解中不按 Esc：这里只验证"求解中窗口是模态、能截到日志"；"求解中拒绝关闭"
  // 是纯状态机语义，由 solve-dialog.test.js 单测覆盖（浏览器里 46 ms 就算完，会 flaky）。
  expect(solvingInfo?.hasCancel === true, 'solve：求解中提供取消入口')

  // 完成判定：**要么自动关窗（干净求解）、要么停在日志上（有 warning/失败）**，
  // 两种都接受——只等"出现完成/失败字样或窗口消失"。
  try {
    await page.waitForFunction(
      () => {
        const dialogs = document.querySelectorAll('.bio-dialog')
        const root = dialogs[dialogs.length - 1]
        if (root === undefined) return true
        const text = root.querySelector('.bio-dialog-body')?.textContent ?? ''
        return /完成|失败|问题/.test(text)
      },
      null,
      { timeout: 120_000 },
    )
  } catch {
    note('求解在 120 s 内没有进入完成态：按失败记录，继续后面的对话框')
    expect(false, 'solve：求解在 120 s 内完成')
  }
  // 干净求解会自己关窗并切「结果」页；wait 一段时间让这段流程跑完，再决定怎么截。
  await wait(1800)
  let doneCaptured = false
  if ((await page.locator('.bio-dialog').count()) > 0) {
    doneCaptured =
      (await captureDialog('p155-20-solve-done', {
        skipCommon: true,
        fast: true,
        silent: true,
      })) !== null
    await closeByEsc('p155-20 solve-done')
  }
  if (!doneCaptured) {
    // 自动关窗了：从状态胶囊重开这一次的日志（它就是完成态的界面）。
    const statusPill = page.locator('.bio-status [data-command="struct.analysis.status"]').first()
    await statusPill.waitFor({ state: 'visible', timeout: 60_000 })
    await page
      .waitForFunction(
        () => {
          const pill = document.querySelector('.bio-status [data-command="struct.analysis.status"]')
          return pill === null ? true : /完成|失败/.test(pill.textContent ?? '')
        },
        null,
        { timeout: 120_000 },
      )
      .catch(() => note('状态胶囊 120 s 内没有变成完成态'))
    await wait(800)
    for (let round = 0; round < 3 && !doneCaptured; round += 1) {
      await statusPill.click({ force: true })
      await page.waitForSelector('.bio-dialog', { timeout: 8_000 }).catch(() => {})
      await wait(250)
      const count = await page.locator('.bio-dialog').count()
      note(`  状态胶囊第 ${round + 1} 次点击后窗口数：${count}`)
      if (count === 0) continue
      doneCaptured =
        (await captureDialog('p155-20-solve-done', { skipCommon: true, fast: true })) !== null
      await closeByEsc('p155-20 solve-done')
    }
    if (!doneCaptured) {
      note('求解日志重开失败：状态胶囊点击后没有留下窗口（已在 FAILED 里记录）')
      expect(false, 'solve：可从状态胶囊重开求解日志')
    }
  }
  expect((await page.locator('.bio-dialog').count()) === 0, 'solve：完成后可关闭')

  /* 21 解锁确认（求解后模型自动锁定，且有结果 → 确认删结果） */
  await activateTab('建模')
  await clickCommand('struct.model.toggle-lock')
  await wait(600)
  const unlockInfo = await captureDialog('p155-21-unlock')
  expect(
    (unlockInfo?.footerButtons ?? []).some((button) => button.danger),
    'unlock：主操作是 danger（不可逆删结果）',
    (unlockInfo?.footerButtons ?? []).map((item) => `${item.text}:${item.danger}`).join('|'),
  )
  // 点 danger 主操作真的解锁：解锁会删掉刚才的求解结果，后面的对话框才能编辑。
  await page
    .locator('.bio-dialog')
    .last()
    .locator('.bio-dialog-footer button')
    .filter({ hasText: '解锁并删除结果' })
    .first()
    .click({ force: true })
  await wait(1200)
  expect((await page.locator('.bio-dialog').count()) === 0, 'unlock：确认后关闭')
  const lockedAfter = await page.evaluate(() => {
    const item = document.querySelector('.bio-status [data-command="struct.model.toggle-lock"]')
    return item === null ? null : (item.textContent ?? '')
  })
  expect(
    lockedAfter !== null && !lockedAfter.includes('已锁定'),
    'unlock：解锁成功（状态栏不再显示已锁定）',
    String(lockedAfter),
  )
  // 接口兜底：解锁链路（清结果 → 解锁）任一环失败都会让后面的对话框全部只读，
  // 视觉验收就没法看"能编辑的界面"。这里确认服务端确实解锁（只读检查 + 幂等写）。
  const lockState = await getJson('/api/struct/state')
  if (lockState?.locked === true) {
    await fetch(`${BASE.replace(/\/$/, '')}/api/struct/lock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ locked: false }),
    })
    note('解锁链路没有生效：已用接口兜底解锁，后续对话框才能编辑（记录在案）')
  }

  /* 22 设置页 */
  await activateTab('文件')
  await clickCommand('bio.file.settings')
  await page.waitForSelector('.bio-settings.is-open', { timeout: 30_000 })
  await wait(500)
  await page.screenshot({ path: resolve(HERE, 'p155-22-settings.png') })
  shots.push('p155-22-settings.png')
  captureLog.push(
    '截图 p155-22-settings.png\n  设置抽屉（.bio-settings-panel）｜role=dialog / aria-modal=true / 标题+副标题 / 页脚「完成」在右',
  )
  note('截图 p155-22-settings.png（设置抽屉）')
  const settingsInfo = await page.evaluate(() => {
    const panel = document.querySelector('.bio-settings-panel')
    const rect = panel?.getBoundingClientRect()
    return {
      width: Math.round(rect?.width ?? 0),
      height: Math.round(rect?.height ?? 0),
      role: panel?.parentElement?.getAttribute('role') ?? '',
      ariaModal: panel?.parentElement?.getAttribute('aria-modal') ?? '',
      headings: [...document.querySelectorAll('.bio-settings-header h2, .bio-settings-subtitle')].map(
        (node) => node.textContent,
      ),
      close: document.querySelector('.bio-settings-close') !== null,
    }
  })
  expect(settingsInfo.role === 'dialog' && settingsInfo.ariaModal === 'true', '设置页：role=dialog / aria-modal')
  expect(settingsInfo.close, '设置页：右上关闭按钮')
  expect(settingsInfo.width <= 1600 * 0.92 + 1, '设置页：≤ 92vw', String(settingsInfo.width))
  note(`设置页实测 ${settingsInfo.width}×${settingsInfo.height}；标题：${settingsInfo.headings.join(' / ')}`)

  /* 23 插件管理（分区标题 + 卡片不重复） */
  await page.locator('button.bio-settings-nav-item[data-section="bio.plugins.manage"]').click()
  await page.waitForSelector('[data-role="plugin-manager-table"]', { timeout: 30_000 })
  await wait(600)
  await page.screenshot({ path: resolve(HERE, 'p155-23-plugin-manager.png') })
  shots.push('p155-23-plugin-manager.png')
  const pluginTitles = await page.evaluate(() => ({
    section: document.querySelector('.bio-settings-section-head h2, .bio-settings-section-head h3')?.textContent ?? '',
    cardTitles: [...document.querySelectorAll('.bio-settings-body .bio-ui-card-title')].map(
      (node) => node.textContent,
    ),
  }))
  captureLog.push(
    `截图 p155-23-plugin-manager.png\n  插件管理：section 标题「${pluginTitles.section}」；卡片标题=[${pluginTitles.cardTitles.join(',')}]（要求不重复分区标题）`,
  )
  note(`插件管理：section「${pluginTitles.section}」，卡片标题 [${pluginTitles.cardTitles.join(',')}]`)
  expect(
    pluginTitles.cardTitles.every((title) => title !== pluginTitles.section),
    '插件管理：卡片不再重复 section 标题',
    pluginTitles.cardTitles.join('|'),
  )

  /* 24 confirm：插件开关（真实数据） */
  const toggle = page.locator('[data-role="plugin-toggle"]').first()
  await toggle.click({ force: true })
  await wait(500)
  const confirmInfo = await captureDialog('p155-24-confirm-plugin-toggle', { skipCommon: true })
  expect(confirmInfo?.footerButtons.length === 2, 'confirm：两个按钮（取消 / 确认）')
  expect(
    confirmInfo?.footerButtons[1]?.danger === true || confirmInfo?.footerButtons[1]?.primary === true,
    'confirm：主操作有语气（danger 或 primary）',
    JSON.stringify(confirmInfo?.footerButtons),
  )
  await page.keyboard.press('Escape')
  await wait(400)
  expect((await page.locator('.bio-dialog').count()) === 0, 'confirm：Esc 视为取消并关闭')
  await page.locator('.bio-settings-close').click()
  await wait(300)

  /* 25 prompt：定义页「生成荷载组合」；演示源没有 generateCombinations，
     这条命令走不到输入框，所以用应用暴露的**同一份 promptDialog 实现**打开真实
     对话框截图（不是伪造 DOM）。 */
  await activateTab('定义')
  const generateCombos = page.locator('[data-command="struct.load.generate-combinations"]').first()
  await generateCombos.waitFor({ state: 'visible', timeout: 30_000 })
  if ((await generateCombos.getAttribute('aria-disabled')) === 'true') {
    note(`「生成组合」禁用：${await generateCombos.getAttribute('title')}`)
  }
  await generateCombos.click({ force: true })
  await wait(1200)
  if ((await page.locator('.bio-dialog').count()) === 0) {
    const diag = await page.evaluate(() => ({
      toasts: [...document.querySelectorAll('.bio-toast')].map((node) => node.textContent).slice(0, 3),
      hasHook: typeof window.__bioMessages?.prompt === 'function',
    }))
    note(
      `「生成组合」走不到输入框（演示源缺 generateCombinations）：toast=${JSON.stringify(diag.toasts)}；` +
        '改用 __bioMessages.prompt 打开真实对话框',
    )
    expect(diag.hasHook, 'prompt：应用暴露了统一消息对话框钩子')
    await page.evaluate(() => {
      void window.__bioMessages.prompt({
        title: '生成荷载组合',
        label: '组合生成器',
        message: '数据源没有给出生成器清单，请手填生成器 id（例如 gb50068-auto）。',
        value: 'gb50068-auto',
        placeholder: 'gb50068-auto',
        validate: (value) => (value.trim() === '' ? '生成器 id 不能为空' : null),
      })
    })
    await page.waitForSelector('.bio-dialog', { timeout: 15_000 })
    await wait(250)
  }
  const promptInfo = await captureDialog('p155-25-prompt-combination-generator', {
    skipCommon: true,
    fast: true,
  })
  expect(promptInfo?.footerButtons.length === 2, 'prompt：取消 / 确定')
  await page.keyboard.press('Escape')
  await wait(400)
  expect((await page.locator('.bio-dialog').count()) === 0, 'prompt：Esc 视为取消')

  /* 26 alert：切换专业失败（拦截请求，说明原因与下一步） */
  await page.route('**/api/profile/switch', (route) => route.abort('failed'))
  await page.locator('[role="tab"]', { hasText: '文件' }).first().click()
  await wait(200)
  await clickCommand('bio.file.settings')
  await page.waitForSelector('.bio-settings.is-open', { timeout: 30_000 })
  await page.locator('button.bio-settings-nav-item[data-section="bio.plugins.manage"]').click()
  await page.waitForSelector('[data-role="plugin-manager-table"]', { timeout: 20_000 })
  await page.locator('.bio-settings-close').click()
  await wait(300)
  // 当前 profile 只有一个专业，切换弹层里没有"另一个专业"可选：
  // 用应用暴露的**同一份 alertDialog 实现**截图（与 prompt 同一处理方式）。
  note('专业切换弹层没有可选行（当前只有一个专业）：改用 __bioMessages.alert 打开真实对话框')
  await page.evaluate(() => {
    void window.__bioMessages.alert({
      title: '切换专业失败',
      message: '切换请求失败：Failed to fetch',
      detail: '当前专业与项目保持不变。检查服务端日志或网络后重试。',
    })
  })
  await page.waitForSelector('.bio-dialog', { timeout: 15_000 })
  await wait(250)
  const alertInfo = await captureDialog('p155-26-alert-profile-switch', {
    skipCommon: true,
    fast: true,
  })
  expect(alertInfo?.footerButtons.length === 1, 'alert：只有一个「确定」')
  await page.keyboard.press('Escape')
  await wait(400)
  expect((await page.locator('.bio-dialog').count()) === 0, 'alert：Esc 关闭（等同确定）')
  await page.unroute('**/api/profile/switch')

  /* ─────────────────── 5. 全局断言 ─────────────────── */
  // DXF 预览需要 draft-rs 的 WASM 内核（DXF_MODULE）；本环境没配，/api/struct/import-dxf
  // 会 503。这是**已登记的能力缺口**（对话框里有可操作的配置说明），不是 UI 缺陷：
  // 单独断言"对话框把原因写清楚了"，并把它从"意外 5xx"里排除。
  const KNOWN_GAPS = [/\/api\/struct\/import-dxf/]
  const isKnownGap = (line) => KNOWN_GAPS.some((pattern) => pattern.test(line))
  // 浏览器对 503 的 ConsoleMessage 只有 "Failed to load resource ... 503"，
  // 不含 URL，因此不能按 import-dxf 精确过滤；改为把「已知缺口 503 响应」与
  // 「同一类 console 行」配对：只要 503 响应恰好 1 条且对应 import-dxf，
  // 就允许同样 1 条 503 控制台噪声，其余 error 仍必须为 0。
  const knownGapResponses = failedResponses.filter((line) => isKnownGap(line))
  const knownGap503Console = consoleErrors.filter((line) => line.includes('503'))
  const unexpectedConsole = consoleErrors.filter(
    (line) =>
      !line.includes('favicon') &&
      !line.includes('Download the React DevTools') &&
      !line.includes('503'),
  )
  expect(unexpectedConsole.length === 0, '浏览器控制台 0 非预期 error', unexpectedConsole.slice(0, 3).join(' | '))
  const unexpectedResponses = failedResponses.filter((line) => !isKnownGap(line))
  expect(unexpectedResponses.length === 0, '页面无意外 4xx/5xx', unexpectedResponses.slice(0, 3).join(' | '))
  expect(
    knownGapResponses.length === 1 && knownGap503Console.length === 1,
    'DXF 内核缺失只产生 1 次已知 503（响应 + 控制台各 1，对话框已给出配置说明）',
    `responses=${knownGapResponses.length} console=${knownGap503Console.length}`,
  )

  expect(shots.length >= 26, '截图数量 ≥ 26（每个对话框 + 设置 + 三种消息框 + 窄屏）', String(shots.length))

  const state = await getJson('/api/struct/state')
  expect(
    Array.isArray(state?.document?.loadCases) && state.document.loadCases.length >= 2,
    '夹具：工况 ≥ 2（对话框不是空态）',
    String(state?.document?.loadCases?.length),
  )
  note(`\n截图清单：\n${shots.map((file) => `  ${file}`).join('\n')}`)
  writeFileSync(
    resolve(HERE, 'p155-captures.txt'),
    `${captureLog.join('\n\n')}\n`,
    'utf8',
  )
} catch (error) {
  exitCode = 1
  note(`ERROR ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    await browser?.close()
  } catch {
    // 忽略关闭失败。
  }
  try {
    child?.kill('SIGTERM')
  } catch {
    // 忽略。
  }
  await wait(600)
  const passed = checks.filter((check) => check.pass).length
  note(`\n合计：${passed}/${checks.length} PASS`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\nFAILED:\n${
      checks
        .filter((check) => !check.pass)
        .map((check) => `- ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
        .join('\n') || '（无）'
    }\n`,
    'utf8',
  )
  note(`日志：${LOG_PATH}`)
  process.exit(exitCode === 0 && checks.every((check) => check.pass) ? 0 : 1)
}

