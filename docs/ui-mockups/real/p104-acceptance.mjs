/**
 * P104 真机验收：模型锁**客户端 ↔ 服务端同步**。
 *
 * 用法（仓库根目录；脚本自起演示服务，默认端口 **5148**）：
 *
 *   node docs/ui-mockups/real/p104-acceptance.mjs
 *
 * 为什么默认 5148 而不是任务里写的 5149：并行 worktree 已有进程占着 5149
 * （`ss -ltn` 可见），不抢别的代理的服务；5148 空闲，且仍在 5150–5186 之外。
 *
 * 脚本自起一个进程：
 *  - 演示服务（5148，数据 `/tmp/p104-data`，工作区 `/tmp/p104-workspace`，
 *    struct profile，FEMRS_MODULE 指向本机构建产物）。
 *
 * 验收点（与 P104 任务 D 一一对应）：
 *  1. 界面状态栏**最左**的锁按钮「锁定」→ `GET /api/struct/lock` locked=true；
 *     刷新页面仍锁定；按钮变「解锁」→ false；锁切换本身发
 *     `POST /api/struct/lock`，不是只改本地；
 *  2. 服务端直接 `POST /api/struct/lock true`（模拟 AI/脚本）→ 客户端**无需刷新**
 *     自动变锁（最左按钮变「解锁」）；此时走界面编辑入口零写请求、文档不变；
 *  3. 服务端锁定时 AI 工具（`/api/tools/call`）被拒、HTTP 编辑/撤销 409
 *     `model-locked`（P89 的 409 与工具锁契约未破坏）；
 *  4. 求解成功 → 客户端自动锁 → 服务端 locked=true；解锁（有结果）先
 *     `POST /api/struct/results/clear` 再 `POST /api/struct/lock false`，
 *     顺序用真实网络请求钉死；结果确实清空；
 *  5. 切工作区（服务端打开新文档释放锁）→ 锁复位；切 profile（新
 *     `DocumentSession`）→ 锁复位；
 *  6. 控制台 0 error。
 *
 * 锁的判据是**按钮**而不是状态文本（用户 UI 裁决：有这个按钮就不需要对应的
 * 文字状态说明）：`.bio-status-leading` 里的
 * `[data-command="struct.model.toggle-lock"]` 文案是「锁定/解锁」，且它的
 * `getBoundingClientRect().left` 必须小于 `.bio-status-text` 的 left；状态栏
 * 文本不得再出现「模型已锁定 / 模型已解锁」。
 *
 * 截图：p104-01-lock-sync.png、p104-02-server-lock-pushed.png、
 *       p104-03-unlock-clear.png、p104-04-refresh-persist.png
 * 日志：p104-verify-log.txt
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P104_PORT ?? 5148)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DRAFT_GEOM_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg-geom/draft_geom.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p104-data'
const WORKSPACE_DIR = '/tmp/p104-workspace'
const LOG_PATH = resolve(HERE, 'p104-verify-log.txt')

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

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

async function waitUntil(run, label, timeoutMs = 120_000, intervalMs = 250) {
  const started = Date.now()
  let last = null
  while (Date.now() - started < timeoutMs) {
    try {
      last = await run()
      if (last) return last
    } catch {
      // 页面/服务可能正在切换；下一轮重试。
    }
    await sleep(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}；最后一次 ${JSON.stringify(last)}`)
}

async function api(path, init) {
  const response = await fetch(`${BASE}${path}`, init)
  let body = null
  try {
    body = await response.json()
  } catch {
    body = null
  }
  return { status: response.status, body }
}

/* ────────────────────────── 演示服务 ────────────────────────── */

function startServer() {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  note(`启动演示服务：${BASE}，数据 ${DATA_DIR}，工作区 ${WORKSPACE_DIR}`)

  const serverLines = []
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      BIO_PROFILE: 'struct',
      DRAFT_MODULE,
      DRAFT_GEOM_MODULE,
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) {
      if (line.trim() === '') continue
      serverLines.push(line)
      if (line.includes('已启动') || line.includes('装配失败') || line.includes('profile')) {
        note(`SERVER ${line}`)
      }
    }
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) {
      if (line.trim() !== '') serverLines.push(`[stderr] ${line}`)
    }
  })
  return { proc, serverLines }
}

const { proc: server, serverLines } = startServer()

const browser = await chromium.launch({
  executablePath: CHROME,
  args: ['--no-sandbox'],
})
let page = null
const consoleErrors = []
/** 模型写请求（不含锁、不含只读计算）。 */
const writeRequests = []
/** 锁写入与清结果的真实网络请求，顺序用于钉死"先清结果再解锁"。 */
const orderedPosts = []
const lockPosts = []

try {
  await waitUntil(async () => {
    const response = await fetch(`${BASE}api/profile`)
    return response.ok
  }, '演示服务就绪', 120_000, 300)

  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(String(error)))
  page.on('request', (request) => {
    if (request.method() !== 'POST') return
    const url = new URL(request.url())
    if (url.pathname === '/api/struct/lock') {
      lockPosts.push(request.postData())
      orderedPosts.push('lock')
      return
    }
    if (url.pathname === '/api/struct/results/clear') {
      orderedPosts.push('clear')
      return
    }
    if (!url.pathname.startsWith('/api/struct/')) return
    if (url.pathname.includes('preview') || url.pathname.endsWith('/validate')) return
    writeRequests.push({ path: url.pathname, body: request.postData() })
  })

  const shot = async (name) => {
    await page.screenshot({ path: resolve(HERE, name) })
    note(`SHOT ${name}`)
  }
  const wait = (ms) => page.waitForTimeout(ms)
  const statusText = () => page.locator('.bio-status-text').innerText()
  const lockButton = () =>
    page.locator('.bio-status-leading [data-command="struct.model.toggle-lock"]').first()
  /** 锁状态判据①：最左按钮的动作文案（未锁「锁定」/ 已锁「解锁」）。 */
  const lockText = async () => (await lockButton().innerText()).trim()
  /** 锁状态判据②：按钮 tooltip 说明点击后果（不再依赖状态文本）。 */
  const lockTitle = async () => ((await lockButton().getAttribute('title')) ?? '').trim()
  /**
   * 锁状态判据③：按钮确实在最左——在 `.bio-status-leading` 内，且左边沿小于
   * `.bio-status-text` 的左边沿。用真实布局矩形，不是 DOM 顺序的自说自话。
   */
  const lockGeometry = async () =>
    page.evaluate(() => {
      const button = document.querySelector(
        '.bio-status-leading [data-command="struct.model.toggle-lock"]',
      )
      const text = document.querySelector('.bio-status-text')
      if (!(button instanceof HTMLElement) || !(text instanceof HTMLElement)) return null
      const buttonRect = button.getBoundingClientRect()
      const textRect = text.getBoundingClientRect()
      return {
        inLeading: button.parentElement?.classList.contains('bio-status-leading') === true,
        buttonLeft: Math.round(buttonRect.left * 100) / 100,
        textLeft: Math.round(textRect.left * 100) / 100,
      }
    })
  /** 状态栏文本里不得再有锁状态说明（允许求解/操作回执）。 */
  const expectNoLockStatusText = async (label) => {
    const shown = await statusText()
    expect(
      !shown.includes('模型已锁定') && !shown.includes('模型已解锁'),
      label,
      shown.replaceAll('\n', ' | '),
    )
  }
  const toastText = async () => {
    const toast = page.locator('.bio-vtoast')
    if ((await toast.count()) === 0) return ''
    return (await toast.first().innerText()).trim()
  }
  const tab = async (name) => {
    await page.getByText(name, { exact: true }).first().click()
    await wait(250)
  }
  const command = async (id) => {
    await page.locator(`[data-command="${id}"]`).first().click()
    await wait(300)
  }
  /**
   * 关掉所有非模态/模态对话框。
   *
   * 求解命令会弹出「求解日志」对话框（有「关闭」按钮与右上角 ✕）；它不会
   * 自动关闭，留在页面上会挡住后面的页签点击。只关本步骤自己看的对话框。
   */
  const closeDialogs = async () => {
    for (let round = 0; round < 4; round += 1) {
      const close = page.locator('.bio-dialog-close').last()
      if ((await close.count()) === 0) return
      await close.click().catch(() => {})
      await wait(200)
    }
  }
  const serverLock = async () => {
    const response = await api('api/struct/lock')
    return response.status === 200 ? response.body?.locked === true : null
  }
  /**
   * 工作台就绪 = 左栏模型树已经出现构件行。
   *
   * 树的分组默认**折叠**（只画组头与计数），构件行要展开后才渲染；本脚本
   * 后面要按 `[data-item-kind="member"][data-item-id="1"]` 选构件，所以先点
   * 「全部展开」。展开是幂等的：每次重试点一下没有副作用，页面刷新后也会
   * 自动再展开一次。
   */
  const workbenchReady = async () => {
    const memberRows = page.locator('.bio-slot-left .bio-tree-row[data-item-kind="member"]')
    if ((await memberRows.count()) > 0) return true
    const expandAll = page.locator('.bio-model-tree-action[data-action="expand-all"]')
    if ((await expandAll.count()) > 0) await expandAll.first().click().catch(() => {})
    return (await memberRows.count()) > 0
  }
  const memberCount = async () => {
    const payload = await api('api/struct/state')
    return Array.isArray(payload.body?.document?.members)
      ? payload.body.document.members.length
      : -1
  }
  const stateLocked = async () => {
    const payload = await api('api/struct/state')
    return payload.body?.locked === true
  }

  /* ── 打开页面 ── */
  await page.goto(BASE, { waitUntil: 'load', timeout: 60_000 })
  await waitUntil(workbenchReady, '工作台模型树就绪')
  await tab('建模')
  await waitUntil(async () => (await lockButton().count()) === 1, '状态栏最左锁按钮就绪')
  expect((await serverLock()) === false, '首屏 GET /api/struct/lock 为未锁定')
  expect((await stateLocked()) === false, '/api/struct/state 下发 locked=false')
  const initialLock = await lockText()
  expect(initialLock === '锁定', '首屏最左按钮是「锁定」', initialLock)
  expect(
    (await lockTitle()).includes('锁定后停用'),
    '未锁按钮 tooltip 说明点击锁定模型的后果',
    await lockTitle(),
  )
  const initialGeometry = await lockGeometry()
  expect(
    initialGeometry !== null &&
      initialGeometry.inLeading === true &&
      initialGeometry.buttonLeft < initialGeometry.textLeft,
    '锁按钮在 .bio-status-leading 内且位于 .bio-status-text 左侧',
    JSON.stringify(initialGeometry),
  )
  await expectNoLockStatusText('首屏状态栏没有锁状态文字')

  /* ── ① 界面锁定 → 服务端真的 locked=true ── */
  const lockPostsBefore = lockPosts.length
  await command('struct.model.toggle-lock')
  await waitUntil(async () => (await serverLock()) === true, '界面锁定写到服务端')
  expect(
    lockPosts.length === lockPostsBefore + 1 &&
      JSON.parse(lockPosts.at(-1) ?? '{}').locked === true,
    '界面锁定发出 POST /api/struct/lock {locked:true}',
    lockPosts.at(-1) ?? '',
  )
  await waitUntil(async () => (await lockText()) === '解锁', '锁定后最左按钮变「解锁」')
  const lockedTitle = await lockTitle()
  expect(
    lockedTitle.includes('模型已锁定') && lockedTitle.includes('点击解锁'),
    '锁定后按钮 tooltip 说明模型已锁定、点击解锁',
    lockedTitle,
  )
  await expectNoLockStatusText('锁定后状态栏不写锁状态文字（按钮即状态）')
  const lockedGeometry = await lockGeometry()
  expect(
    lockedGeometry !== null &&
      lockedGeometry.inLeading === true &&
      lockedGeometry.buttonLeft < lockedGeometry.textLeft,
    '锁定后按钮仍在最左（left 小于状态文本 left）',
    JSON.stringify(lockedGeometry),
  )
  await shot('p104-01-lock-sync.png')

  /* ── ② 刷新页面 → 仍锁定（不再"刷新即解锁"） ── */
  await page.reload({ waitUntil: 'load', timeout: 60_000 })
  await waitUntil(workbenchReady, '刷新后工作台就绪')
  await waitUntil(async () => (await lockText()) === '解锁', '刷新后最左按钮恢复「解锁」')
  expect((await serverLock()) === true, '刷新后服务端仍 locked=true')
  expect((await stateLocked()) === true, '刷新后 /api/struct/state.locked=true')
  await expectNoLockStatusText('刷新后状态栏仍没有锁状态文字')
  // 刷新后 3D 视口比模型树晚一拍；等画布画出来再截图（与 P54 的等待口径一致）。
  await wait(2500)
  await shot('p104-04-refresh-persist.png')

  /* ── ③ 界面解锁 → 服务端 false；再由服务端反向推锁给客户端 ── */
  await command('struct.model.toggle-lock')
  await waitUntil(async () => (await serverLock()) === false, '界面解锁写到服务端')
  await waitUntil(async () => (await lockText()) === '锁定', '解锁后最左按钮变回「锁定」')
  await expectNoLockStatusText('解锁后状态栏仍没有锁状态文字')

  const pushed = await api('api/struct/lock', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ locked: true }),
  })
  expect(pushed.status === 200 && pushed.body?.locked === true, '服务端直接 POST 锁定成功（模拟 AI/脚本）')
  await waitUntil(async () => (await lockText()) === '解锁', 'SSE 推锁后客户端自动变锁（无需刷新）')
  expect((await stateLocked()) === true, '服务端推锁后 /api/struct/state.locked=true')
  await expectNoLockStatusText('服务端推锁后状态栏仍没有锁状态文字')
  // 上一步界面解锁的 toast 还在（约 6 s 自动消失）；等它退掉再截图，
  // 否则画面会同时出现"已解锁"toast 与红色的「解锁」按钮，看起来自相矛盾。
  await wait(4200)
  await shot('p104-02-server-lock-pushed.png')

  // ③′ 解锁（服务端 HTTP）→ 客户端自动跟随。
  const unlocked = await api('api/struct/lock', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ locked: false }),
  })
  expect(unlocked.body?.locked === false, '服务端直接解锁成功')
  await waitUntil(async () => (await lockText()) === '锁定', '服务端解锁后客户端自动跟随')

  /* ── ④ 求解 → 自动锁 → 服务端 locked=true；解锁先清结果再解锁 ── */
  await tab('分析')
  await command('struct.analysis.solve')
  await waitUntil(async () => {
    const state = await api('api/struct/state')
    return state.body?.run !== undefined && state.body?.run !== null
  }, '求解完成（有结果）', 120_000, 500)
  await waitUntil(async () => (await serverLock()) === true, '求解后自动锁写到服务端')
  // 状态栏按钮更新在锁请求的回执之后，与"服务端已 locked"有一拍微任务差。
  await waitUntil(async () => (await lockText()) === '解锁', '求解后最左按钮显示自动锁定', 10_000)
  await expectNoLockStatusText('求解自动锁后状态栏不写锁状态文字')
  note(`自动锁后服务端 locked=true（GET /api/struct/lock），最左按钮为「解锁」`)

  // 求解命令会留一个「求解日志」对话框；关掉再切页签。
  await closeDialogs()
  await tab('建模')
  const clearOrderStart = orderedPosts.length
  const lockWritesBeforeClear = lockPosts.length
  await command('struct.model.toggle-lock')
  await waitUntil(async () => {
    const dialog = page.locator('.bio-unlock-confirm')
    return (await dialog.count()) > 0
  }, '弹出解锁确认框')
  await page.locator('.bio-unlock-confirm').first().click()
  await waitUntil(async () => {
    const state = await api('api/struct/state')
    return (state.body?.run === undefined || state.body?.run === null) && (await serverLock()) === false
  }, '解锁完成且结果已清空', 60_000, 300)
  const order = orderedPosts.slice(clearOrderStart)
  expect(
    order.indexOf('clear') >= 0 && order.indexOf('lock') > order.indexOf('clear'),
    '解锁顺序：先 POST /api/struct/results/clear，再 POST /api/struct/lock false',
    JSON.stringify(order),
  )
  expect(lockPosts.length === lockWritesBeforeClear + 1, '解锁只发一次锁请求', String(lockPosts.length - lockWritesBeforeClear))
  await waitUntil(async () => (await lockText()) === '锁定', '解锁后最左按钮回到「锁定」')
  await expectNoLockStatusText('解锁后状态栏仍没有锁状态文字')
  await shot('p104-03-unlock-clear.png')

  /* ── ④′ 再次锁定：锁定态零写请求 + AI/HTTP 同一把锁 ── */
  await command('struct.model.toggle-lock')
  await waitUntil(async () => (await serverLock()) === true, '再次锁定（准备验证零写请求）')
  await waitUntil(async () => (await lockText()) === '解锁', '再次锁定后按钮为「解锁」')
  // ③′ 锁定态下走界面编辑入口：零写请求，文档不变。
  const membersBefore = await memberCount()
  const writesBeforeBlocked = writeRequests.length
  // 求解后的 reload 会把模型树重新折叠；点构件前再确保展开（workbenchReady
  // 幂等地点「全部展开」）。
  await waitUntil(workbenchReady, '锁定态编辑入口验证前模型树就绪')
  await page
    .locator('.bio-slot-left .bio-tree-row[data-item-kind="member"][data-item-id="1"]')
    .first()
    .click()
  await wait(200)
  await page.keyboard.press('Delete')
  await wait(400)
  const blockedToast = await toastText()
  expect(
    blockedToast.includes('模型已锁定') && blockedToast.includes('解锁'),
    '锁定时删除入口给出可读原因（含解锁路径）',
    blockedToast.replaceAll('\n', ' | '),
  )
  expect(writeRequests.length === writesBeforeBlocked, '锁定时界面写入口零写请求', `新增 ${writeRequests.length - writesBeforeBlocked} 条`)
  expect((await memberCount()) === membersBefore, '锁定时文档没有被改（构件数不变）')

  // ③″ AI 工具 / HTTP 写路由同一把锁：工具 200 + {ok:false}，HTTP 409。
  const toolLocked = await api('api/tools/call', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'struct.update_member',
      arguments: { id: 1, member: { sectionId: 2 } },
      confirmed: true,
    }),
  })
  expect(
    toolLocked.status === 200 &&
      toolLocked.body?.ok === false &&
      String(toolLocked.body?.error?.message ?? '').includes('已锁定'),
    '服务端锁定时 AI 工具被拒（200 + {ok:false} + 可读原因）',
    JSON.stringify(toolLocked.body?.error ?? ''),
  )
  const editLocked = await api('api/struct/members', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'update', id: 1, member: { sectionId: 2 } }),
  })
  expect(
    editLocked.status === 409 && editLocked.body?.error?.code === 'model-locked',
    '锁定态 HTTP 编辑路由 409 model-locked（P89 契约保留）',
    `HTTP ${editLocked.status}`,
  )
  const undoLocked = await api('api/struct/undo', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  expect(
    undoLocked.status === 409 && undoLocked.body?.error?.code === 'model-locked',
    '锁定态 HTTP 撤销 409 model-locked（P89 契约保留）',
    `HTTP ${undoLocked.status}`,
  )


  /* ── ⑤ 切工作区 → 锁复位（服务端打开新文档释放锁） ── */
  // 当前已因上一步保持锁定；直接切工作区，验证 open 释放锁。
  await page.selectOption('.bio-workspace-select', 'cantilever')
  await waitUntil(async () => {
    const state = await api('api/struct/state')
    return state.body?.document?.name === '悬臂梁'
  }, '切到悬臂梁工作区')
  await waitUntil(async () => (await serverLock()) === false, '切工作区后服务端锁复位')
  await waitUntil(async () => (await lockText()) === '锁定', '切工作区后按钮回到「锁定」')
  await expectNoLockStatusText('切工作区后状态栏仍没有锁状态文字')
  note('切工作区 → 服务端 locked=false、最左按钮回到「锁定」：锁复位')

  /* ── ⑥ 切 profile → 锁复位（新 DocumentSession） ── */
  // 先关浏览器：切换 profile 会 dispose 旧插件，长连接/轮询的预期 503 不该计入
  // "控制台 error"（与 P92 的预期 503 口径一致）。
  await browser.close()
  page = null

  const toCad = await api('api/profile/switch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ profileId: 'cad-only', confirm: true }),
  })
  expect(toCad.status === 200, '切到 cad-only 成功', `HTTP ${toCad.status}`)
  const lockInCad = await api('api/struct/lock')
  expect(lockInCad.status === 503, 'cad-only 下没有结构锁端点（503 能力缺失）', `HTTP ${lockInCad.status}`)

  const backToStruct = await api('api/profile/switch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ profileId: 'struct', confirm: true }),
  })
  expect(backToStruct.status === 200, '切回 struct 成功', `HTTP ${backToStruct.status}`)
  const lockAfterProfile = await api('api/struct/lock')
  expect(
    lockAfterProfile.status === 200 && lockAfterProfile.body?.locked === false,
    '切 profile 后新会话锁复位（locked=false）',
    JSON.stringify(lockAfterProfile.body),
  )

  /* ── 产物 ── */
  expect(consoleErrors.length === 0, '控制台 0 error', consoleErrors.slice(0, 4).join(' | '))
} catch (error) {
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  checks.push({ label: 'harness 未抛异常', pass: false, detail: String(error) })
} finally {
  if (page !== null) await browser.close().catch(() => {})
  server.kill('SIGTERM')
  await sleep(500)
  if (!server.killed) server.kill('SIGKILL')
}

/* ── 汇总 ── */
const passed = checks.filter((item) => item.pass).length
const failed = checks.length - passed
note('')
note(`结果：${passed} / ${checks.length} 通过，${failed} 失败`)
if (failed > 0) {
  note('失败项：')
  for (const item of checks.filter((entry) => !entry.pass)) {
    note(` - ${item.label}${item.detail === '' ? '' : `：${item.detail}`}`)
  }
}
note('')
note('服务端日志（尾部 40 行）：')
for (const line of serverLines.slice(-40)) note(`  ${line}`)

writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
process.exitCode = failed === 0 ? 0 : 1
