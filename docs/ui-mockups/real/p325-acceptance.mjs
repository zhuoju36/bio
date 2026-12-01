/**
 * P325 真机验收：**对话框壳全覆盖 + 2D 图层颜色持久化 + CAD3D 内联错误统一**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p325-acceptance.mjs
 *
 * 三段 profile 顺序起停（互不共享数据目录）：
 *
 *  ① `struct`     —— 结构工作台 10 个对话框：全部走 `.bio-dialog-shell`
 *                    （标题/说明/正文/页脚/尺寸档/Esc/单实例/焦点归还），
 *                    宽高只能落在四个档位，长内容窗口正文可滚且无横向滚动；
 *  ② `cad-only`   —— 2D 命令坞壳（P319 回归）＋图层颜色的**文档化**：
 *                    改色 → 保存 DXF → 服务端按文件回读 → 页面刷新重开 → 颜色仍在；
 *  ③ `arch-scheme`—— CAD3D 点对话框：非法输入显示**平台错误条**
 *                    （`.bio-dialog-error`），不再出现自建的 `.bio-geo-inline-error`。
 *
 * 断言 ≥45；日志写 p325-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { buildWorkspace } from '../../../examples/bio-demo-web/src/model.ts'
import { clickCommand as clickRibbonCommand } from './ribbon-helper.mjs'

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
const LOG_PATH = resolve(HERE, 'p325-verify-log.txt')

/** 对话框尺寸档位（与 bio-ui/src/dialog.ts 的 DIALOG_SIZES 一致）。 */
const DIALOG_TIERS = { compact: 400, standard: 520, wide: 720, xwide: 900 }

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
const waitUntil = async (predicate, label, timeout = 60000, interval = 120) => {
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
  return { child, lines, workspaceDir }
}

/** 起一段隔离服务，跑完关掉；`fn` 收到 base URL、页面与错误收集器。 */
async function withServer(profile, phaseName, fn) {
  server.port = await freePort()
  const base = `http://127.0.0.1:${server.port}/`
  const dataRoot = `/tmp/p325-acc-${phaseName}`
  rmSync(dataRoot, { recursive: true, force: true })
  mkdirSync(dataRoot, { recursive: true })
  const started = startServer(profile, dataRoot)
  try {
    await waitUntil(
      () => Promise.resolve(started.lines.some((line) => line.includes('已启动'))),
      `${phaseName} 服务启动`,
      180000,
    )
    note(`演示服务启动（BIO_PROFILE=${profile}）：${base}`)
    return await fn({ base, workspaceDir: started.workspaceDir })
  } finally {
    started.child.kill('SIGTERM')
    await wait(400)
    try {
      started.child.kill('SIGKILL')
    } catch {
      // 已退出
    }
  }
}

async function newPage(browser, ignoredUrlParts = []) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await context.newPage()
  const errors = []
  const ignored = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    // 资源加载失败的 console 文本不含 URL，定位信息在 `message.location()`。
    const location = typeof message.location === 'function' ? (message.location().url ?? '') : ''
    const text = location === '' ? message.text() : `${message.text()} (${location})`
    if (ignoredUrlParts.some((part) => text.includes(part) || location.includes(part))) {
      ignored.push(text)
      return
    }
    errors.push(text)
  })
  page.on('pageerror', (error) => {
    const text = String(error)
    if (ignoredUrlParts.some((part) => text.includes(part))) ignored.push(text)
    else errors.push(text)
  })
  return { context, page, errors, ignored }
}

/* ───────────────────── 夹具：一份"什么都有"的结构文档 ───────────────────── */

const fixture = buildWorkspace('portal-frame').document
const firstMemberId = (fixture.members ?? [])[0]?.id ?? 1
const demoDocument = {
  ...fixture,
  name: '对话框验收',
  nextId: 200,
  patterns: [
    {
      id: 40,
      name: '恒载',
      kind: 'dead',
      selfWeightMultiplier: 0,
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
  massSources: [{ id: 90, name: '自重', selfWeight: true, loadPatterns: [], addedMasses: [] }],
  timeFunctions: [{ id: 91, name: '地震波', kind: 'trig', a: 1, b: 0.5, c: 0 }],
}

/* ───────────────────────── ① 结构对话框（壳） ───────────────────────── */

/** 要逐一打开的对话框（命令 id 来自 P155 的同一份清单；顺序影响不大）。 */
const STRUCT_DIALOGS = [
  { command: 'struct.model.transform.array', label: '阵列' },
  { command: 'struct.model.transform.mirror', label: '镜像' },
  { command: 'struct.model.transform.copy', label: '复制' },
  { command: 'struct.group.create', label: '编组' },
  { command: 'struct.group.batch-assign', label: '批量编组' },
  { command: 'struct.define.case', label: '工况' },
  { command: 'struct.define.combination', label: '荷载组合' },
  { command: 'struct.define.material', label: '材料' },
  { command: 'struct.define.frame-section', label: '框架截面' },
  { command: 'struct.define.mass-source', label: '质量源' },
  { command: 'struct.define.time-function', label: '时程函数' },
  { command: 'struct.file.export-dxf', label: '导出 DXF' },
  { command: 'struct.file.export-s2k', label: '导出 S2K' },
]

async function structPhase(browser) {
  await withServer('struct', 'struct', async ({ base, workspaceDir }) => {
    const projectDir = resolve(workspaceDir, '对话框验收')
    mkdirSync(projectDir, { recursive: true })
    writeFileSync(resolve(projectDir, 'project.json'), JSON.stringify(demoDocument, null, 2), 'utf8')

    const { page, errors, context } = await newPage(browser)
    try {
      await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 120000 })
      await page.waitForSelector('.bio-shell-ribbon', { timeout: 180000 })
      await wait(800)
      const workspaceSelect = page.locator('select.bio-workspace-select')
      if ((await workspaceSelect.count()) > 0) {
        const stateLoaded = page.waitForResponse(
          (response) =>
            response.url().includes('/api/state') &&
            decodeURIComponent(response.url()).includes('对话框验收'),
          { timeout: 120000 },
        )
        await workspaceSelect.selectOption({ label: '对话框验收' })
        await stateLoaded.catch(() => {})
      }
      await page.waitForFunction(
        async () => {
          const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
          return store.geometry !== null
        },
        null,
        { timeout: 240000 },
      )
      await wait(800)
      expect(true, '① 对话框验收文档已打开（几何就绪）')

      // 变换/编组类对话框需要选中构件：用 store 直接选，避免虚拟列表滚动。
      await page.evaluate(async (memberId) => {
        const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
        store.select({ kind: 'member', id: memberId })
      }, firstMemberId)
      await wait(400)

      /**
       * 在任一功能区页签里找命令按钮（不依赖命令属于哪一页）。
       *
       * 不用 ribbon-helper 的 `clickCommand`：它对禁用按钮会等 30 秒超时，
       * 而这里要"跳过当前禁用的对话框"（例如还没有编组时的批量编组）。
       */
      const findCommandButton = async (command) => {
        const tabs = page.locator('.bio-shell-ribbon-tab')
        const count = await tabs.count()
        for (let index = 0; index < count; index += 1) {
          const tab = tabs.nth(index)
          if ((await tab.isVisible()) !== true) continue
          await tab.click()
          await wait(120)
          const button = page.locator(`.bio-shell-ribbon-button[data-command="${command}"]`).first()
          if ((await button.count()) > 0 && (await button.isVisible())) return button
        }
        return null
      }

      /** 点功能区命令；找不到返回 false，当前禁用也返回 false 并说明原因。 */
      const clickCommand = async (command) => {
        const button = await findCommandButton(command)
        if (button === null) {
          note(`  跳过：功能区没有 ${command}`)
          return false
        }
        if ((await button.getAttribute('aria-disabled')) === 'true') {
          note(`  跳过（当前禁用）：${command} — ${(await button.getAttribute('title')) ?? ''}`)
          return false
        }
        await button.click()
        return true
      }

      /** 读最新窗口的壳信息。 */
      const readDialog = () =>
        page.evaluate(() => {
          const dialogs = document.querySelectorAll('.bio-dialog')
          const root = dialogs[dialogs.length - 1]
          if (root === undefined) return null
          const rect = root.getBoundingClientRect()
          const body = root.querySelector('.bio-dialog-body')
          const footer = root.querySelector('.bio-dialog-footer')
          const description = root.querySelector('.bio-dialog-description')
          return {
            id: root.dataset.dialogId ?? '',
            shell: root.classList.contains('bio-dialog-shell'),
            sizeClass: [...root.classList].find((token) => token.startsWith('bio-dialog--')) ?? '',
            title: root.querySelector('.bio-dialog-title')?.textContent?.trim() ?? '',
            description:
              description !== null && description.hidden !== true
                ? (description.textContent ?? '').trim()
                : '',
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            body: body !== null,
            bodyScroll:
              body === null
                ? null
                : {
                    scrollHeight: body.scrollHeight,
                    clientHeight: body.clientHeight,
                    scrollWidth: body.scrollWidth,
                    clientWidth: body.clientWidth,
                  },
            footerButtons:
              footer === null
                ? 0
                : footer.querySelectorAll('button').length,
            primitiveButtons:
              footer === null ? 0 : footer.querySelectorAll('button.bio-ui-btn').length,
            footerVisible:
              footer !== null &&
              footer.getBoundingClientRect().height > 0 &&
              footer.getBoundingClientRect().bottom <= rect.bottom + 1,
            ariaRole: root.getAttribute('role'),
            ariaModal: root.getAttribute('aria-modal'),
          }
        })

      const closeTopDialog = async () => {
        await page.keyboard.press('Escape')
        await wait(350)
        const remaining = await page.evaluate(() => document.querySelectorAll('.bio-dialog').length)
        if (remaining > 0) {
          // 有些窗口有未保存守卫：再按一次 Esc 或点取消兜底。
          const cancel = page.locator('.bio-dialog-footer button', { hasText: '取消' }).last()
          if ((await cancel.count()) > 0) await cancel.click({ force: true })
          await wait(350)
        }
        return page.evaluate(() => document.querySelectorAll('.bio-dialog').length)
      }

      let opened = 0
      for (const entry of STRUCT_DIALOGS) {
        const clicked = await clickCommand(entry.command)
        if (!clicked) continue
        const appeared = await page
          .waitForSelector('.bio-dialog-shell', { timeout: 30000 })
          .then(() => true)
          .catch(() => false)
        if (!appeared) {
          note(`  FAIL ① 「${entry.label}」没有出现统一壳窗口（${entry.command}）`)
          expect(false, `① 「${entry.label}」走统一对话框壳（${entry.command}）`)
          continue
        }
        await wait(500)
        const info = await readDialog()
        opened += 1
        if (info === null) {
          expect(false, `① 「${entry.label}」窗口信息可读`)
          continue
        }
        const tierWidth = DIALOG_TIERS[info.sizeClass.replace('bio-dialog--', '')]
        expect(
          info.shell &&
            info.body &&
            info.footerButtons >= 1 &&
            info.footerVisible &&
            info.ariaRole === 'dialog' &&
            info.title !== '',
          `① 「${entry.label}」走统一壳（标题/正文/页脚/role）`,
          JSON.stringify({
            shell: info.shell,
            body: info.body,
            footer: info.footerButtons,
            title: info.title,
            role: info.ariaRole,
          }),
        )
        // `getBoundingClientRect().width` 含左右各 1px 边框，档位宽度是内容宽。
        expect(
          tierWidth !== undefined &&
            Math.abs(info.width - tierWidth) <= 4,
          `① 「${entry.label}」宽度落在档位内（${info.sizeClass}=${tierWidth}，实测 ${info.width}）`,
          String(info.width),
        )
        expect(
          info.primitiveButtons >= 1,
          `① 「${entry.label}」页脚按钮走 Button 原语`,
          `${info.primitiveButtons}/${info.footerButtons}`,
        )
        const closedLeft = await closeTopDialog()
        expect(closedLeft === 0, `① 「${entry.label}」Esc 关窗`, String(closedLeft))
      }
      expect(opened >= 10, '① 至少打开 10 个结构工作台对话框', String(opened))

      /* ── 说明字段：变换类对话框必须有 description（标题下的第二行） ── */
      if (await clickCommand('struct.model.transform.mirror')) {
        await page.waitForSelector('.bio-dialog-shell', { timeout: 30000 })
        await wait(400)
        const described = await readDialog()
        expect(
          (described?.description ?? '') !== '',
          '① 对话框说明统一由壳渲染（镜像：非空 description）',
          described?.description ?? '',
        )
        await closeTopDialog()
      }

      /* ── 单实例：同一命令连点两次只开一个窗口 ── */
      if (await clickCommand('struct.define.material')) {
        await page.waitForSelector('.bio-dialog-shell', { timeout: 30000 })
        await wait(400)
        await clickCommand('struct.define.material')
        await wait(400)
        const count = await page.evaluate(() => document.querySelectorAll('.bio-dialog').length)
        expect(count === 1, '① 同一命令重复打开只有一份窗口（单实例）', String(count))
        await closeTopDialog()
      }

      /* ── 长内容：工况编辑器正文可滚、无横向滚动 ── */
      if (await clickCommand('struct.define.case')) {
        await page.waitForSelector('.bio-dialog-shell', { timeout: 30000 })
        await wait(700)
        const scroll = await readDialog()
        const overflowY = await page.evaluate(() => {
          const bodies = document.querySelectorAll('.bio-dialog-body')
          const body = bodies[bodies.length - 1]
          return body === null || body === undefined ? '' : getComputedStyle(body).overflowY
        })
        expect(
          scroll !== null &&
            scroll.bodyScroll !== null &&
            scroll.bodyScroll.scrollHeight >= scroll.bodyScroll.clientHeight &&
            overflowY === 'auto',
          '① 对话框正文是滚动容器（overflow:auto，长内容可滚）',
          `${overflowY} ${JSON.stringify(scroll?.bodyScroll ?? null)}`,
        )
        expect(
          scroll !== null &&
            scroll.bodyScroll !== null &&
            scroll.bodyScroll.scrollWidth <= scroll.bodyScroll.clientWidth + 1,
          '① 长内容对话框无横向滚动',
          JSON.stringify(scroll?.bodyScroll ?? null),
        )
        await closeTopDialog()
      }

      expect(errors.length === 0, '① struct 阶段 0 pageerror / console error', errors.slice(0, 2).join(' | '))
    } finally {
      await context.close()
    }
  })
}

/* ──────────────────── ② cad-only：2D 命令坞 + 图层色 ──────────────────── */

async function cadPhase(browser) {
  await withServer('cad-only', 'cad', async ({ base }) => {
    const { page, errors, context } = await newPage(browser, ['/api/struct/state'])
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
      await wait(500)

      /* ── 命令坞壳（P319 回归） ── */
      const dock = await page.evaluate(() => {
        const root = document.querySelector('[data-role="cad-command-dock"]')
        return {
          shell: root !== null,
          primitive: root?.classList.contains('bio-ui-command-dock') === true,
          businessClass: root?.classList.contains('bio-cad-cmd') === true,
          input: document.querySelector('[data-role="cad-command-input"]') !== null,
          historyRole: root?.querySelector('.bio-ui-command-history')?.getAttribute('role') ?? null,
        }
      })
      expect(dock.shell, '② 2D 命令坞存在（data-role=cad-command-dock）')
      expect(dock.primitive, '② 命令坞走 CommandDock 壳（.bio-ui-command-dock）')
      expect(dock.businessClass, '② 保留业务类名 .bio-cad-cmd')
      expect(dock.input, '② 输入框保留 data-role=cad-command-input')
      expect(dock.historyRole === 'log', '② 历史区 role=log', String(dock.historyRole))

      const commandTab = page.locator('[class*="bio-dock-tab"]', { hasText: '命令' }).first()
      if ((await commandTab.count()) > 0) await commandTab.click()
      await wait(300)
      const input = page.locator('[data-role="cad-command-input"]').first()
      await input.fill('line')
      await input.press('Enter')
      await wait(400)
      const prompt = await page.evaluate(() => {
        const root = document.querySelector('[data-role="cad-command-dock"]')
        return {
          text: root?.querySelector('.bio-ui-command-prompt-text')?.textContent ?? '',
          chips: root?.querySelectorAll('.bio-ui-command-chip').length ?? 0,
        }
      })
      expect(/指定起点/.test(prompt.text), '② 命令提示行显示「指定起点」', prompt.text)
      expect(prompt.chips >= 2, '② 提示行带完成/取消 chips', String(prompt.chips))
      await input.press('Escape')
      await wait(300)

      /* ── 图层颜色：文档数据（改色 → 快照） ── */
      const colorFlow = await page.evaluate(async () => {
        const api = window.__draftViewportApi
        const layerName = '梁'
        const before = api.layers().layers.find((layer) => layer.name === layerName) ?? null
        const invalid = api.setLayerColor(layerName, 'red')
        const changed = api.setLayerColor(layerName, '#12AB34')
        const after = api.layers().layers.find((layer) => layer.name === layerName) ?? null
        return {
          layerName,
          beforeColor: before?.color ?? '',
          invalidOk: invalid?.ok === true,
          changedOk: changed?.ok === true,
          afterColor: after?.color ?? '',
          message: changed?.message ?? '',
        }
      })
      expect(colorFlow.invalidOk === false, '② 非法颜色被拒绝（不是静默接受）')
      expect(colorFlow.changedOk === true, '② 图层改色成功', colorFlow.message)
      expect(colorFlow.afterColor === '#12ab34', '② 图层快照读到规范化颜色', colorFlow.afterColor)

      /* 图层色块显示文档颜色（--bio-layer-color） */
      await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('bio:draft-layers-change'))
      })
      await wait(400)
      const swatch = await page.evaluate(() => {
        const row = [...document.querySelectorAll('.bio-cad-layer-row')].find(
          (element) => element.dataset.layer === '梁',
        )
        const button = row?.querySelector('[data-layer-action="color"]')
        return {
          exists: button !== undefined && button !== null,
          color: button?.style?.getPropertyValue('--bio-layer-color') ?? '',
        }
      })
      expect(swatch.exists, '② 图层面板有颜色色块')
      expect(swatch.color === '#12ab34', '② 色块显示文档里的图层颜色', swatch.color)

      /* ── 保存 DXF → 服务端按文件回读（draft-rs 写出/读入） ── */
      const fileName = `p325-color-${Date.now()}.dxf`
      const saved = await page.evaluate(async (name) => {
        const api = window.__draftViewportApi
        return await api.saveFileAs(name)
      }, fileName)
      expect(saved?.ok === true, '② 另存为 DXF 成功', saved?.message ?? '')

      const reopened = await page.evaluate(async (name) => {
        const response = await fetch('/api/draft/open', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name }),
        })
        const payload = await response.json()
        const beam = (payload.layerColors ?? []).find((entry) => entry.name === '梁') ?? null
        return { status: response.status, layers: payload.layers ?? [], beam, error: payload.error ?? '' }
      }, fileName)
      expect(reopened.status === 200, '② 服务端可重新打开刚保存的 DXF', reopened.error)
      expect(
        reopened.beam !== null && reopened.beam.rgb === '#12ab34',
        '② DXF 图层表保留真彩色（#12ab34）',
        JSON.stringify(reopened.beam),
      )
      expect(
        reopened.layers.includes('梁'),
        '② 重开后图层表仍有「梁」',
        JSON.stringify(reopened.layers),
      )

      /* ── 刷新页面 → 重新打开该文件 → 颜色仍在（会话级 → 文档级） ── */
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 120000 })
      await waitUntil(
        async () =>
          (await page.evaluate(
            () => window.__draftViewportApi?.commandState?.()?.drawingLoaded === true,
          )) === true,
        '刷新后图纸装载',
        60000,
      )
      const reloaded = await page.evaluate(async (name) => {
        const api = window.__draftViewportApi
        const result = await api.openFile(name)
        const beam = api.layers().layers.find((layer) => layer.name === '梁') ?? null
        return { ok: result?.ok === true, color: beam?.color ?? '', message: result?.message ?? '' }
      }, fileName)
      expect(reloaded.ok === true, '② 刷新后重新打开该图纸成功', reloaded.message)
      expect(
        reloaded.color === '#12ab34',
        '② 重开图纸后图层颜色仍在（不是会话级）',
        reloaded.color,
      )

      /* ── 壳本身：尺寸档 / 正文滚动 / 错误条 / 焦点归还（页面内真机 harness） ── */
      const shellHarness = await page.evaluate(async () => {
        const ui = await import('/vendor/bio-ui/index.js')
        const opener = document.createElement('button')
        opener.textContent = '打开测试窗口'
        opener.id = 'p325-harness-opener'
        document.body.append(opener)
        opener.focus()
        const content = document.createElement('div')
        content.textContent = '很高的正文'
        content.style.flex = '0 0 900px'
        content.style.height = '900px'
        const handle = ui.openDialogShell({
          id: 'p325.harness',
          title: '壳测试',
          description: '测尺寸/滚动/错误条/焦点',
          size: 'compact',
          content,
        })
        const root = document.querySelector('.bio-dialog[data-dialog-id="p325.harness"]')
        const body = root?.querySelector('.bio-dialog-shell-body') ?? null
        const description = root?.querySelector('.bio-dialog-description')
        const width = root === null ? 0 : Math.round(root.getBoundingClientRect().width)
        const overflow = body === null ? '' : getComputedStyle(body).overflowY
        handle.setError('错误条测试')
        const error = root?.querySelector('.bio-dialog-error') ?? null
        const during = {
          width,
          overflow,
          description:
            description !== null && description.hidden !== true
              ? (description.textContent ?? '')
              : '',
          errorVisible: error !== null && error.hidden === false,
          errorRole: error?.getAttribute('role') ?? '',
          bodyScrollable: body !== null && body.scrollHeight > body.clientHeight,
          focusInside: document.activeElement !== opener,
        }
        handle.close()
        const focusBack = document.activeElement === opener
        opener.remove()
        return { ...during, focusBack }
      })
      expect(
        Math.abs(shellHarness.width - DIALOG_TIERS.compact) <= 4,
        '② 壳：compact 档宽度统一',
        String(shellHarness.width),
      )
      expect(shellHarness.description !== '', '② 壳：说明行由壳渲染', shellHarness.description)
      expect(shellHarness.overflow === 'auto', '② 壳：正文是滚动容器', shellHarness.overflow)
      expect(shellHarness.bodyScrollable, '② 壳：长正文可滚动（scrollHeight > clientHeight）')
      expect(
        shellHarness.errorVisible && shellHarness.errorRole === 'alert',
        '② 壳：错误条是平台 role=alert 条',
        `${shellHarness.errorVisible} ${shellHarness.errorRole}`,
      )
      expect(shellHarness.focusInside, '② 壳：打开后焦点进入窗口')
      expect(shellHarness.focusBack, '② 壳：关闭后焦点回到打开者（focus restore）')

      expect(errors.length === 0, '② cad-only 阶段 0 非预期 pageerror / console error', errors.slice(0, 2).join(' | '))
    } finally {
      await context.close()
    }
  })
}

/* ───────────────── ③ arch-scheme：CAD3D 对话框错误条 ───────────────── */

async function geoPhase(browser) {
  await withServer('arch-scheme', 'geo', async ({ base }) => {
    // arch-scheme 没有装配结构插件：宿主仍会探测一次 `/api/struct/state` 并拿到
    // 503（P318 起既有行为）。这是**预期探测**，单独忽略，其余错误仍然必须为 0。
    const { page, errors, context } = await newPage(browser, ['/api/struct/state'])
    try {
      await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 120000 })
      await waitUntil(
        async () => (await page.evaluate(() => typeof window.__cad3dGeo?.state === 'function')) === true,
        '几何会话就绪',
        180000,
      )
      await wait(800)

      /** 点 3D 功能区命令；返回是否点到（而不是抛超时）。 */
      const clickGeoCommand = async (command) => {
        try {
          await clickRibbonCommand(page, command)
          return true
        } catch (error) {
          note(`  3D 命令点击失败：${command}：${error instanceof Error ? error.message : String(error)}`)
          return false
        }
      }

      /* 「剖切平面」对话框：真实命令 → 统一壳 → 平台错误条（P325 迁移目标） */
      const clicked = await clickGeoCommand('cad3d.view.section')
      expect(clicked === true, '③ 功能区找到「剖切…」命令')
      const dialog = page.locator('[data-geo-dialog="view-section"]')
      await dialog.waitFor({ state: 'visible', timeout: 30000 })
      await wait(400)

      const shellInfo = await page.evaluate(() => {
        const form = document.querySelector('[data-geo-dialog="view-section"]')
        const root = form?.closest('.bio-dialog') ?? null
        const rect = root?.getBoundingClientRect() ?? null
        return {
          shell: root?.classList.contains('bio-dialog-shell') === true,
          geoClass: root?.classList.contains('bio-geo-dialog') === true,
          width: rect === null ? 0 : Math.round(rect.width),
          hasInlineError:
            document.querySelector('[data-geo-dialog="view-section"] .bio-geo-inline-error') !== null,
          hasPlatformError: root?.querySelector('.bio-dialog-error') !== null,
          description: (root?.querySelector('.bio-dialog-description')?.textContent ?? '').trim(),
        }
      })
      expect(shellInfo.shell, '③ 几何对话框走平台壳（.bio-dialog-shell）')
      expect(shellInfo.geoClass, '③ 保留 CAD3D 作用域类 .bio-geo-dialog')
      expect(
        Math.abs(shellInfo.width - DIALOG_TIERS.compact) <= 4,
        '③ 几何对话框用 compact 档宽度',
        String(shellInfo.width),
      )
      expect(shellInfo.description !== '', '③ 几何对话框说明由壳渲染', shellInfo.description)
      expect(shellInfo.hasInlineError === false, '③ 不再自建 .bio-geo-inline-error')
      expect(shellInfo.hasPlatformError === true, '③ 平台错误条节点存在')

      /* 非法偏移 → 平台错误条；不关窗、不写入 */
      const before = await page.evaluate(() => window.__cad3dGeo.state().document.objects.length)
      await page.locator('[data-geo-dialog="view-section"] [data-geo-param="offset"]').fill('不是数字')
      await page.locator('.bio-geo-dialog-footer [data-action="submit"]').last().click()
      await waitUntil(
        async () =>
          (await page.evaluate(() => {
            const root = document.querySelector('[data-geo-dialog="view-section"]')?.closest('.bio-dialog')
            const error = root?.querySelector('.bio-dialog-error')
            return error !== null && error !== undefined && error.hidden === false
              ? (error.textContent ?? '')
              : ''
          })) !== '',
        '非法输入显示平台错误条',
        10000,
      )
      const errorText = await page.evaluate(() => {
        const root = document.querySelector('[data-geo-dialog="view-section"]')?.closest('.bio-dialog')
        const error = root?.querySelector('.bio-dialog-error')
        return {
          text: error?.textContent ?? '',
          role: error?.getAttribute('role') ?? '',
          stillOpen: root !== null,
          invalid:
            document
              .querySelector('[data-geo-dialog="view-section"] [data-geo-param="offset"]')
              ?.getAttribute('aria-invalid') ?? '',
        }
      })
      expect(/不是有效数字/.test(errorText.text), '③ 平台错误条显示可操作原因', errorText.text)
      expect(errorText.role === 'alert', '③ 平台错误条 role=alert', errorText.role)
      expect(errorText.invalid === 'true', '③ 出错字段 aria-invalid=true', errorText.invalid)
      expect(errorText.stillOpen, '③ 非法输入不关窗（改完可重试）')
      const after = await page.evaluate(() => window.__cad3dGeo.state().document.objects.length)
      expect(after === before, '③ 非法输入零写入（对象数不变）', `${before} → ${after}`)

      /* 改正后提交：关窗 */
      await page.locator('[data-geo-dialog="view-section"] [data-geo-param="offset"]').fill('0.5')
      await page.locator('.bio-geo-dialog-footer [data-action="submit"]').last().click()
      await page.locator('[data-geo-dialog="view-section"]').waitFor({ state: 'detached', timeout: 20000 })
      expect(true, '③ 改正后应用剖切并关窗')

      /* 单实例 + Esc：同一 id 重复打开只提层 */
      await clickGeoCommand('cad3d.view.section')
      await page.waitForSelector('[data-geo-dialog="view-section"]', { timeout: 20000 })
      await clickGeoCommand('cad3d.view.section')
      await wait(400)
      const single = await page.evaluate(() => document.querySelectorAll('.bio-dialog').length)
      expect(single === 1, '③ 同一几何对话框只有一个窗口（单实例）', String(single))
      await page.keyboard.press('Escape')
      await page.locator('[data-geo-dialog="view-section"]').waitFor({ state: 'detached', timeout: 20000 })
      expect(true, '③ Esc 关闭几何对话框')

      expect(errors.length === 0, '③ arch-scheme 阶段 0 pageerror / console error', errors.slice(0, 2).join(' | '))
    } finally {
      await context.close()
    }
  })
}

/* ─────────────────────────────── main ─────────────────────────────── */

let browser = null
try {
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  await structPhase(browser)
  await cadPhase(browser)
  await geoPhase(browser)
} finally {
  if (browser !== null) await browser.close()
  const passed = checks.filter((check) => check.pass).length
  note('')
  note(`P325 真机验收：${passed} / ${checks.length} 通过`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  if (passed !== checks.length) process.exitCode = 1
}
