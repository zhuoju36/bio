/**
 * P330 真机验收：可编辑 PropertyInspector · 荷载表 · β / 偏心内联编辑。
 *
 * 用法（仓库根目录；先 `pnpm run build`，它会把 bio-ui 构建到 dist 供
 * `/vendor/bio-ui/` 下发）：
 *   node docs/ui-mockups/real/p330-acceptance.mjs
 *
 * 三段：
 *  ① `struct` 几何页：β / 偏心行是**真输入框**（单位 / step / min-max）；
 *     提交 β 只发一个 `/api/struct/members` 请求，写入后**一次撤销**回到原值；
 *     空值 / 服务端 400 都**零写入**（文档不变、请求数不增）；
 *     提交成功后焦点回到同一行；偏移按当前局部系换算成全局偏移。
 *  ② `struct` 荷载页：样式 = 跨列分组行、工况 = 跨列备注、条目 = 带「编辑」
 *     动作的行；「编辑」打开既有荷载编辑器（预填 -60 kN），改成 -80 后一次
 *     撤销回到 -60；清空数值被本地校验拦下，不发请求。
 *  ③ 页面内 harness：用 `/vendor/bio-ui/index.js` 实例化可编辑检查器，覆盖
 *     大表（200 行）滚动/焦点/草稿跨 update 保持、脏值、提交/取消、校验零写入、
 *     单位/step/min-max、跨列分组行与行尾动作。
 *
 * 断言 ≥35；日志写 p330-verify-log.txt。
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
const LOG_PATH = resolve(HERE, 'p330-verify-log.txt')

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
      ...(existsSync(DXF_MODULE) ? { DRAFT_MODULE: DXF_MODULE, DXF_MODULE } : {}),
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
  const handle = startServer(profile, `/tmp/p330-acc-${phaseName}`)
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
  const requests = []
  page.on('pageerror', (error) => errors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('request', (request) => {
    const url = request.url()
    if (!url.includes('/api/struct/')) return
    if (request.method() !== 'POST') return
    let body = null
    try {
      body = JSON.parse(request.postData() ?? '{}')
    } catch {
      body = null
    }
    requests.push({ url, body })
  })
  page.on('dialog', (dialog) => {
    void dialog.accept()
  })
  return { page, errors, requests, context }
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
  await wait(1000)
}

/** 通过工作台 store 选中实体（对象识别比虚拟列表滚行稳定）。 */
async function selectEntity(page, kind, id) {
  await page.evaluate(
    async ({ kind, id }) => {
      const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
      store.select({ kind, id })
    },
    { kind, id },
  )
  await wait(900)
}

async function readState(base) {
  const response = await fetch(`${base}api/struct/state?workspace=portal-frame`)
  const payload = await response.json()
  return payload.document ?? payload
}

async function postJson(base, path, body = {}) {
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  return { status: response.status, payload }
}

function memberPosts(requests) {
  return requests.filter((entry) => entry.url.includes('/api/struct/members'))
}

function loadPosts(requests) {
  return requests.filter((entry) => entry.url.includes('/api/struct/loads'))
}

/** 故意触发的 400 会在 Chromium 里留一条 "Failed to load resource" console error。 */
function dropExpected400(errors) {
  for (let index = errors.length - 1; index >= 0; index -= 1) {
    if (/status of 400/.test(errors[index])) errors.splice(index, 1)
  }
}

function betaOf(document_) {
  return document_?.members?.find((member) => member.id === 2)?.beta
}

function offsetsOf(document_) {
  return document_?.members?.find((member) => member.id === 2)?.offsets
}

/* ───────────────────────── ① 几何页：β / 偏心 ───────────────────────── */

async function geometryPhase(browser) {
  let ok = true
  await withServer('struct', 'geometry', async ({ base, profile }) => {
    expect(profile?.profile?.id === 'struct', '① 服务端 profile = struct', String(profile?.profile?.id))
    const { page, errors, requests, context } = await newPage(browser)
    try {
      await page.goto(`${base}?workspace=portal-frame`, { waitUntil: 'load', timeout: 240000 })
      await ready(page)
      await selectEntity(page, 'member', 2)

      const intro = await page.evaluate(async () => {
        const ui = await import('/vendor/bio-ui/index.js')
        const caps = ui.PropertyInspector.capabilities ?? null
        const panel = document.querySelector('.bio-properties')
        const inspector = panel?.querySelector('.bio-ui-inspector') ?? null
        const beta = panel?.querySelector('.bio-properties-beta-input') ?? null
        const offsets = [...(panel?.querySelectorAll('.bio-properties-offset-i-x, .bio-properties-offset-i-y, .bio-properties-offset-i-z, .bio-properties-offset-j-x, .bio-properties-offset-j-y, .bio-properties-offset-j-z') ?? [])]
        const subgroup = panel?.querySelector('.bio-ui-inspector-subgroup') ?? null
        const betaRow = beta?.closest('.bio-ui-inspector-row') ?? null
        return {
          caps,
          inspector: inspector !== null,
          beta: beta !== null,
          betaType: beta?.type ?? null,
          betaUnit: betaRow?.querySelector('.bio-ui-inspector-unit')?.textContent ?? '',
          offsetCount: offsets.length,
          offsetStep: offsets[0]?.step ?? '',
          offsetUnit: offsets[0]?.closest('.bio-ui-inspector-row')?.querySelector('.bio-ui-inspector-unit')?.textContent ?? '',
          subgroup: subgroup?.textContent ?? '',
          subgroupScope: subgroup?.querySelector('th')?.getAttribute('scope') ?? '',
          rowCount: inspector?.querySelectorAll('.bio-ui-inspector-row').length ?? 0,
        }
      })
      expect(intro.caps?.editable === true && intro.caps?.validate === true, '① 宿主检查器声明可编辑/校验能力', JSON.stringify(intro.caps))
      expect(intro.inspector, '① 属性面板仍走 PropertyInspector')
      expect(intro.beta === true, '① β 行是可编辑 number 输入框')
      expect(intro.betaType === 'number', '① β 输入框 type=number', String(intro.betaType))
      expect(intro.betaUnit.includes('°'), '① β 行显示单位 °', intro.betaUnit)
      expect(intro.offsetCount === 6, '① 偏心是 i/j × xyz 六个可编辑分量', String(intro.offsetCount))
      expect(intro.offsetStep === '1', '① 偏心输入框带 step=1（mm）', String(intro.offsetStep))
      expect(intro.offsetUnit.includes('mm'), '① 偏心行显示单位 mm', intro.offsetUnit)
      expect(intro.subgroup.includes('端部偏心'), '① 偏心是跨列分组行', intro.subgroup)
      expect(intro.subgroupScope === 'colgroup', '① 分组行 scope=colgroup（跨列表头）', intro.subgroupScope)

      /* β：一次提交 = 一个请求 = 一条 undo */
      const before = requests.length
      const betaResponse = page.waitForResponse(
        (response) =>
          response.url().includes('/api/struct/members') &&
          response.request().method() === 'POST',
        { timeout: 30000 },
      )
      const betaInput = page.locator('.bio-properties-beta-input')
      await betaInput.focus()
      await betaInput.fill('90')
      await betaInput.press('Enter')
      const committed = await betaResponse
      expect(committed.status() === 200, '① 提交 β 返回 200', String(committed.status()))
      await wait(1200)
      const postsAfterBeta = memberPosts(requests).length
      expect(
        postsAfterBeta === 1 && requests.length === before + 1,
        '① 一次 β 编辑只发一个请求（Enter 后的 change 不重复提交）',
        `members=${postsAfterBeta} total=${requests.length - before}`,
      )
      const betaBody = memberPosts(requests).at(-1)?.body
      expect(
        betaBody?.action === 'update' && betaBody?.id === 2 && Math.abs((betaBody?.member?.beta ?? 0) - Math.PI / 2) < 1e-9,
        '① β 以弧度写入（90° = π/2）',
        JSON.stringify(betaBody),
      )
      await waitUntil(async () => Math.abs((betaOf(await readState(base)) ?? 0) - Math.PI / 2) < 1e-9, 'β 写入文档')
      expect(true, '① 文档里 β = π/2')
      const focusAfterCommit = await page.evaluate(() => {
        const active = document.activeElement
        return {
          row: active?.closest?.('.bio-ui-inspector-row')?.dataset?.rowId ?? null,
          cls: active?.className ?? '',
        }
      })
      expect(
        focusAfterCommit.row === 'beta' && /bio-properties-beta-input/.test(focusAfterCommit.cls),
        '① 提交成功后焦点回到 β 行（重绘不丢焦点）',
        JSON.stringify(focusAfterCommit),
      )

      /* 一次 undo 回到原值 */
      const undo = await postJson(base, 'api/struct/undo')
      expect(undo.status === 200 && undo.payload?.ok === true, '① 一次撤销成功', JSON.stringify(undo.payload)?.slice(0, 120))
      await waitUntil(async () => betaOf(await readState(base)) === undefined, 'β 撤销回原值')
      expect(true, '① 一次 undo 就把 β 撤回（无多余历史步）')

      /* 校验失败：空值零写入 */
      const beforeInvalid = requests.length
      await page.locator('.bio-properties-beta-input').fill('')
      await page.locator('.bio-properties-beta-input').press('Enter')
      await wait(700)
      const invalid = await page.evaluate(() => {
        const row = document.querySelector('.bio-ui-inspector-row[data-row-id="beta"]')
        return {
          invalid: row?.classList.contains('is-invalid') === true,
          message: row?.querySelector('.bio-ui-inspector-error')?.textContent ?? '',
          role: row?.querySelector('.bio-ui-inspector-error')?.getAttribute('role') ?? '',
          aria: row?.querySelector('input')?.getAttribute('aria-invalid') ?? '',
        }
      })
      expect(invalid.invalid, '① 空 β 被行级校验拒绝（is-invalid）')
      expect(/β/.test(invalid.message) && invalid.role === 'alert', '① 行内错误 role=alert 且给出原因', invalid.message)
      expect(invalid.aria === 'true', '① 错误行 aria-invalid=true')
      expect(requests.length === beforeInvalid, '① 校验失败零写入（请求数不增）', String(requests.length - beforeInvalid))
      expect(betaOf(await readState(base)) === undefined, '① 校验失败文档不变')

      /* 服务端拒绝：行内显示原文、文档不变 */
      let intercepted = 0
      await page.route('**/api/struct/members', async (route) => {
        intercepted += 1
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            issues: [{ code: 'p330-rejected', message: 'P330 服务端拒绝这次修改' }],
          }),
        })
      })
      await page.locator('.bio-properties-beta-input').fill('45')
      await page.locator('.bio-properties-beta-input').press('Enter')
      await waitUntil(async () => intercepted === 1, '服务端拒绝请求到达')
      await wait(900)
      const serverError = await page.evaluate(() => {
        const row = document.querySelector('.bio-ui-inspector-row[data-row-id="beta"]')
        return {
          message: row?.querySelector('.bio-ui-inspector-error')?.textContent ?? '',
          invalid: row?.classList.contains('is-invalid') === true,
        }
      })
      await page.unroute('**/api/struct/members')
      dropExpected400(errors)
      expect(
        serverError.message.includes('P330 服务端拒绝这次修改') && serverError.invalid,
        '① 服务端错误原文显示在行内',
        serverError.message,
      )
      expect(betaOf(await readState(base)) === undefined, '① 服务端拒绝后文档不变（零写入）')

      /* 偏心：按局部系换算成全局 */
      const beforeOffset = requests.length
      const offsetResponse = page.waitForResponse(
        (response) =>
          response.url().includes('/api/struct/members') &&
          response.request().method() === 'POST',
        { timeout: 30000 },
      )
      await page.locator('.bio-properties-offset-i-x').fill('100')
      await page.locator('.bio-properties-offset-i-x').press('Enter')
      const offsetCommitted = await offsetResponse
      expect(offsetCommitted.status() === 200, '① 提交偏心返回 200')
      await wait(1200)
      expect(requests.length === beforeOffset + 1, '① 一次偏心编辑只发一个请求', String(requests.length - beforeOffset))
      const offsetBody = memberPosts(requests).at(-1)?.body
      expect(
        Array.isArray(offsetBody?.member?.offsets?.i) &&
          offsetBody.member.offsets.i.some((value) => Math.abs(value) > 1e-9),
        '① 偏心按局部系换算成非零全局偏移',
        JSON.stringify(offsetBody?.member?.offsets)?.slice(0, 120),
      )
      await waitUntil(async () => offsetsOf(await readState(base)) !== undefined, '偏心写入文档')
      expect(true, '① 文档里出现 offsets')
      const undoOffset = await postJson(base, 'api/struct/undo')
      expect(undoOffset.status === 200 && undoOffset.payload?.ok === true, '① 偏心一次撤销成功')
      await waitUntil(async () => offsetsOf(await readState(base)) === undefined, '偏心撤销回原值')
      expect(true, '① 一次 undo 撤回偏心')

      /* 外部刷新（store.refresh）后焦点仍在 β 行 */
      const betaAgain = page.locator('.bio-properties-beta-input')
      await betaAgain.focus()
      await page.evaluate(async () => {
        const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
        store.refresh()
      })
      await wait(1200)
      const focusAfterRefresh = await page.evaluate(() => ({
        row: document.activeElement?.closest?.('.bio-ui-inspector-row')?.dataset?.rowId ?? null,
        cls: document.activeElement?.className ?? '',
      }))
      expect(
        focusAfterRefresh.row === 'beta' && /bio-properties-beta-input/.test(focusAfterRefresh.cls),
        '① 面板重绘（外部刷新）后焦点仍在 β 行',
        JSON.stringify(focusAfterRefresh),
      )

      expect(errors.length === 0, '① 几何页 0 非预期 pageerror / console error', errors.slice(0, 2).join(' | '))
      ok = ok && errors.length === 0
    } finally {
      await context.close()
    }
  })
  return ok
}

/* ───────────────────────── ② 荷载页：分组 + 编辑 ───────────────────────── */

async function loadsPhase(browser) {
  let ok = true
  await withServer('struct', 'loads', async ({ base }) => {
    const { page, errors, requests, context } = await newPage(browser)
    try {
      await page.goto(`${base}?workspace=portal-frame`, { waitUntil: 'load', timeout: 240000 })
      await ready(page)
      await selectEntity(page, 'member', 2)
      // P338：三块同时可见，荷载块直接可读；不再点「荷载」标签页。
      await wait(1000)
      const tabCount = await page.locator('.bio-properties-tab').count()
      expect(tabCount === 0, '② 属性面板没有分类标签页', String(tabCount))

      const table = await page.evaluate(() => {
        const panel = document.querySelector('.bio-properties')
        const inspector =
          panel?.querySelector('section[data-block="loads"] .bio-ui-inspector') ?? null
        const subgroup = inspector?.querySelector('.bio-ui-inspector-subgroup') ?? null
        const note = inspector?.querySelector('.bio-ui-inspector-note') ?? null
        const row = inspector?.querySelector('.bio-ui-inspector-row') ?? null
        const action = inspector?.querySelector('.bio-ui-inspector-action') ?? null
        return {
          inspector: inspector !== null,
          subgroup: subgroup?.textContent ?? '',
          role: subgroup?.getAttribute('data-role') ?? '',
          note: note?.textContent ?? '',
          row: row?.textContent ?? '',
          action: action?.textContent ?? '',
          actionId: action?.dataset?.action ?? '',
        }
      })
      expect(table.inspector, '② 荷载页仍走 PropertyInspector')
      expect(table.subgroup.includes('恒载样式'), '② 样式是跨列分组行', table.subgroup)
      expect(table.role === 'load-group', '② 分组行保留 data-role="load-group" 定位器', table.role)
      expect(/工况：恒载/.test(table.note), '② 工况是跨列备注行', table.note)
      expect(/FZ -60 kN/.test(table.row), '② 条目行显示荷载值', table.row)
      expect(table.action === '编辑' && table.actionId === 'edit-load', '② 条目行有「编辑」动作', JSON.stringify(table))

      /* 打开既有编辑器：预填 -60 */
      await page.locator('section[data-block="loads"] .bio-ui-inspector-action').click()
      await wait(1200)
      const dialog = await page.evaluate(() => {
        const root = document.querySelector('.bio-dialog-layer .bio-dialog')
        return {
          exists: root !== null,
          title: root?.querySelector('.bio-dialog-title')?.textContent ?? '',
          value: root?.querySelector('.load-value')?.value ?? '',
        }
      })
      expect(dialog.exists, '② 点「编辑」打开对话框')
      expect(dialog.title.includes('编辑荷载'), '② 对话框是「编辑荷载」而不是新建', dialog.title)
      expect(dialog.value === '-60', '② 预填既有荷载 -60 kN', dialog.value)

      /* 本地校验：清空数值后提交按钮禁用，一个请求都不发 */
      const beforeInvalid = requests.length
      await page.locator('.load-value').fill('')
      await wait(500)
      const invalid = await page.evaluate(() => {
        const root = document.querySelector('.bio-dialog-layer .bio-dialog')
        return {
          open: root !== null,
          confirmDisabled: root?.querySelector('.load-confirm')?.disabled ?? null,
        }
      })
      expect(invalid.open, '② 校验失败不关窗')
      expect(invalid.confirmDisabled === true, '② 空数值让「确定」禁用（本地校验拦下）')
      expect(requests.length === beforeInvalid, '② 校验失败零写请求', String(requests.length - beforeInvalid))
      const loadsBefore = await readState(base)
      expect(
        loadsBefore.patterns.find((pattern) => pattern.id === 10).loads[0].components.fz === -60000,
        '② 校验失败文档里的荷载不变',
      )

      /* 服务端拒绝：错误原文显示在页脚、不关窗、文档不变 */
      await page.locator('.load-value').fill('-80')
      let rejected = 0
      await page.route('**/api/struct/loads', async (route) => {
        rejected += 1
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            error: { code: 'p330-rejected', message: 'P330 荷载服务端拒绝' },
          }),
        })
      })
      const requestsBeforeReject = requests.length
      await page.locator('.load-confirm').click()
      await waitUntil(async () => rejected === 1, '荷载拒绝请求到达')
      await wait(900)
      const serverReject = await page.evaluate(() => {
        const root = document.querySelector('.bio-dialog-layer .bio-dialog')
        const footer = root?.querySelector('.load-footer-error')
        return {
          open: root !== null,
          message: footer?.hidden === false ? (footer.textContent ?? '') : '',
        }
      })
      await page.unroute('**/api/struct/loads')
      dropExpected400(errors)
      expect(serverReject.open, '② 服务端拒绝不关窗')
      expect(serverReject.message.includes('P330 荷载服务端拒绝'), '② 服务端原文显示在页脚', serverReject.message)
      expect(requests.length === requestsBeforeReject + 1, '② 服务端拒绝只有那一个请求（没有重试写）')
      expect(
        (await readState(base)).patterns.find((pattern) => pattern.id === 10).loads[0].components.fz === -60000,
        '② 服务端拒绝后文档不变（零写入）',
      )

      /* 改成 -80：一个请求，一次 undo 回到 -60 */
      await page.locator('.load-value').fill('-80')
      const loadsBeforeSave = loadPosts(requests).length
      const loadResponse = page.waitForResponse(
        (response) =>
          response.url().includes('/api/struct/loads') &&
          response.request().method() === 'POST',
        { timeout: 30000 },
      )
      await page.locator('.load-confirm').click()
      const saved = await loadResponse
      expect(saved.status() === 200, '② 保存荷载返回 200')
      await wait(1200)
      expect(loadPosts(requests).length === loadsBeforeSave + 1, '② 一次编辑只发一个荷载请求', String(loadPosts(requests).length - loadsBeforeSave))
      await waitUntil(
        async () =>
          (await readState(base)).patterns.find((pattern) => pattern.id === 10).loads[0].components.fz === -80000,
        '荷载写入文档',
      )
      expect(true, '② 文档里荷载 = -80 kN')
      const closed = await page.evaluate(() => document.querySelector('.bio-dialog-layer .bio-dialog') === null)
      expect(closed, '② 「确定」保存后关闭对话框')

      const undo = await postJson(base, 'api/struct/undo')
      expect(undo.status === 200 && undo.payload?.ok === true, '② 一次撤销成功')
      await waitUntil(
        async () =>
          (await readState(base)).patterns.find((pattern) => pattern.id === 10).loads[0].components.fz === -60000,
        '荷载撤销回原值',
      )
      expect(true, '② 一次 undo 把荷载撤回 -60 kN')

      expect(errors.length === 0, '② 荷载页 0 非预期 pageerror / console error', errors.slice(0, 2).join(' | '))
      ok = ok && errors.length === 0
    } finally {
      await context.close()
    }
  })
  return ok
}

/* ───────────────────────── ③ 组件 harness ───────────────────────── */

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

      const result = await page.evaluate(async () => {
        const ui = await import('/vendor/bio-ui/index.js')
        const host = document.createElement('div')
        host.id = 'p330-harness'
        host.style.position = 'fixed'
        host.style.left = '0'
        host.style.top = '0'
        host.style.width = '760px'
        host.style.height = '360px'
        host.style.overflow = 'auto'
        host.style.zIndex = '99999'
        host.style.background = 'var(--bio-bg)'
        document.body.append(host)

        const out = {}
        out.caps = ui.PropertyInspector.capabilities ?? null

        /* 大表 + 分组行 + 动作 + 可编辑行 */
        const changes = []
        const dirty = []
        const activated = []
        const rows = []
        for (let index = 0; index < 198; index += 1) {
          rows.push({ id: `r${index}`, label: `行 ${index}`, value: index, readonly: true })
        }
        const inspector = ui.PropertyInspector({
          groups: [
            {
              id: 'big',
              title: '大表',
              rows,
              subgroups: [
                {
                  id: 'beta-block',
                  title: 'β / 偏心',
                  description: '局部坐标',
                  note: '工况：恒载',
                  dataset: { role: 'load-group' },
                  rows: [
                    {
                      id: 'beta',
                      label: 'β',
                      value: 0,
                      unit: '°',
                      kind: 'number',
                      step: 1,
                      min: -360,
                      max: 360,
                      controlClassName: 'p330-beta',
                      validate: (value) =>
                        typeof value === 'number' && Number.isFinite(value)
                          ? undefined
                          : 'β 必须是有限数值',
                      onChange: (value, row) => changes.push([row.id, value]),
                    },
                    {
                      id: 'load-1',
                      label: '节点荷载',
                      value: '-60 kN',
                      readonly: true,
                      action: {
                        id: 'edit-load',
                        label: '编辑',
                        onActivate: () => activated.push('load-1'),
                      },
                    },
                  ],
                },
              ],
            },
          ],
          onDirtyChange: (value) => dirty.push(value),
        })
        host.append(inspector.element)
        out.rowCount = inspector.element.querySelectorAll('.bio-ui-inspector-row').length
        const subgroup = inspector.element.querySelector('.bio-ui-inspector-subgroup')
        out.subgroupScope = subgroup?.querySelector('th')?.getAttribute('scope') ?? ''
        out.subgroupColspan = subgroup?.querySelector('th')?.getAttribute('colspan') ?? ''
        out.subgroupRole = subgroup?.getAttribute('data-role') ?? ''
        const note = inspector.element.querySelector('.bio-ui-inspector-note')
        out.noteColspan = note?.querySelector('td')?.getAttribute('colspan') ?? ''
        out.noteText = note?.textContent ?? ''

        const beta = inspector.element.querySelector('.p330-beta')
        out.betaStep = beta?.step ?? ''
        out.betaMin = beta?.min ?? ''
        out.betaMax = beta?.max ?? ''
        out.betaUnit =
          beta?.closest('.bio-ui-inspector-row')?.querySelector('.bio-ui-inspector-unit')?.textContent ?? ''

        /* 行内动作 */
        inspector.element.querySelector('.bio-ui-inspector-action')?.dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        )
        out.activated = activated.length

        /* 提交 */
        beta.value = '90'
        beta.dispatchEvent(new Event('input', { bubbles: true }))
        out.dirtyAfterInput = inspector.isDirty('beta')
        beta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        out.changes = JSON.stringify(changes)
        out.dirtyAfterCommit = inspector.isDirty('beta')
        out.dirtyFlags = JSON.stringify(dirty)

        /* 校验失败：不提交、行内错误、草稿保留 */
        const before = changes.length
        beta.value = ''
        beta.dispatchEvent(new Event('input', { bubbles: true }))
        beta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        const betaRow = beta.closest('.bio-ui-inspector-row')
        out.invalidMessage = betaRow?.querySelector('.bio-ui-inspector-error')?.textContent ?? ''
        out.invalidRole = betaRow?.querySelector('.bio-ui-inspector-error')?.getAttribute('role') ?? ''
        out.invalidAria = beta.getAttribute('aria-invalid') ?? ''
        out.noCommit = changes.length === before
        out.dirtyAfterFailure = inspector.isDirty('beta')
        out.commitReturns = inspector.commit('beta')

        /* 取消：回到上次提交值 */
        beta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        out.cancelledValue = beta.value
        out.dirtyAfterCancel = inspector.isDirty('beta')

        /* update 保留焦点 / 草稿 / 滚动 */
        beta.value = '45'
        beta.dispatchEvent(new Event('input', { bubbles: true }))
        beta.focus()
        // focus() 会把行滚进视口；先聚焦再定位，才能测"update 不重置滚动"。
        host.scrollTop = 420
        inspector.update({
          groups: [
            {
              id: 'big',
              title: '大表',
              rows,
              subgroups: [
                {
                  id: 'beta-block',
                  title: 'β / 偏心',
                  description: '局部坐标',
                  note: '工况：恒载',
                  dataset: { role: 'load-group' },
                  rows: [
                    {
                      id: 'beta',
                      label: 'β',
                      value: 90,
                      unit: '°',
                      kind: 'number',
                      step: 1,
                      min: -360,
                      max: 360,
                      controlClassName: 'p330-beta',
                      validate: (value) =>
                        typeof value === 'number' && Number.isFinite(value)
                          ? undefined
                          : 'β 必须是有限数值',
                      onChange: (value, row) => changes.push([row.id, value]),
                    },
                  ],
                },
              ],
            },
          ],
        })
        const nextBeta = inspector.element.querySelector('.p330-beta')
        out.draftAfterUpdate = nextBeta?.value ?? ''
        out.focusAfterUpdate = document.activeElement?.classList?.contains('p330-beta') === true
        out.scrollAfterUpdate = host.scrollTop
        out.dirtyAfterUpdate = inspector.isDirty('beta')
        inspector.destroy()

        /* 只读缺省：没有 kind 的行不是输入框 */
        const readonly = ui.PropertyInspector({
          groups: [{ id: 'ro', rows: [{ id: 'a', label: '只读', value: '文本', readonly: true }] }],
        })
        host.append(readonly.element)
        out.readonlyInputs = readonly.element.querySelectorAll('input').length
        readonly.destroy()
        host.remove()
        return out
      })

      expect(result.caps?.editable === true, '③ 能力标记：可编辑', JSON.stringify(result.caps))
      expect(result.caps?.subgroups === true && result.caps?.actions === true, '③ 能力标记：分组行 / 动作')
      expect(result.rowCount === 200, '③ 200 行大表全部渲染（198 + β + 荷载）', String(result.rowCount))
      expect(result.subgroupScope === 'colgroup', '③ 分组行 scope=colgroup')
      expect(result.subgroupColspan === '2', '③ 分组行横跨两列（colspan=2）')
      expect(result.subgroupRole === 'load-group', '③ 分组行保留 data-role 定位器')
      expect(result.noteColspan === '2' && /工况/.test(result.noteText), '③ 工况备注是跨列行')
      expect(result.betaStep === '1' && result.betaMin === '-360' && result.betaMax === '360', '③ step/min/max 写到原生控件', `${result.betaStep}/${result.betaMin}/${result.betaMax}`)
      expect(result.betaUnit.includes('°'), '③ 可编辑行显示单位后缀', result.betaUnit)
      expect(result.activated === 1, '③ 行尾动作按钮可点')
      expect(result.dirtyAfterInput === true, '③ 输入中文草稿标脏')
      expect(result.changes === '[["beta",90]]', '③ number 提交 90（一次）', result.changes)
      expect(result.dirtyAfterCommit === false, '③ 提交后清脏')
      expect(result.dirtyFlags.includes('true') && result.dirtyFlags.includes('false'), '③ onDirtyChange 聚合通知', result.dirtyFlags)
      expect(result.noCommit === true, '③ 校验失败不调用 onChange（零写入）')
      expect(/β/.test(result.invalidMessage) && result.invalidRole === 'alert', '③ 校验失败显示行内 role=alert 错误', result.invalidMessage)
      expect(result.invalidAria === 'true', '③ 校验失败 aria-invalid=true')
      expect(result.dirtyAfterFailure === true, '③ 校验失败保留草稿')
      expect(result.commitReturns === false, '③ handle.commit 对非法值返回 false')
      expect(result.cancelledValue === '90', '③ Esc 撤回上次提交值', result.cancelledValue)
      expect(result.dirtyAfterCancel === false, '③ 取消后清脏')
      expect(result.draftAfterUpdate === '45', '③ update 保留未提交草稿', result.draftAfterUpdate)
      expect(result.focusAfterUpdate === true, '③ update 后焦点仍在原控件')
      expect(result.scrollAfterUpdate === 420, '③ update 后滚动位置保持（大表不跳回顶部）', String(result.scrollAfterUpdate))
      expect(result.dirtyAfterUpdate === true, '③ update 后草稿仍标脏')
      expect(result.readonlyInputs === 0, '③ readonly 行是文本、没有输入框')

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
  await geometryPhase(browser)
  await loadsPhase(browser)
  await harnessPhase(browser)
} finally {
  if (browser !== null) await browser.close()
  const passed = checks.filter((check) => check.pass).length
  note('')
  note(`P330 真机验收：${passed} / ${checks.length} 通过`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  if (passed !== checks.length) process.exitCode = 1
}
