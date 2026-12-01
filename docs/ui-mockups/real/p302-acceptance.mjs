/**
 * P302 真机验收：三维 CAD UI 打磨（11 项）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p302-acceptance.mjs
 *
 * 自起演示服务（端口 5403、隔离 /tmp/p302-acc-*），逐项断言：
 *  ① 专业切换四按钮：同一行、当前亮/其余暗、浅色主题不再是写死深色；
 *  ② Gumball 屏幕恒定尺寸（按手柄所在深度补偿，不是只随相机距离缩放）；
 *  ③ Ribbon 曲线页去掉「（绘制）」但命令 id 不变；
 *  ④ UI 文字默认不可选中，AI 对话/命令历史例外；
 *  ⑤ 文件页只剩一个「新建」大按钮，新增「另存为」并验证真实落盘路径；
 *  ⑥ 三维交换组**没有**新增 STL 入口（P308 移除 P302 新增的两条小按钮）；
 *  ⑦ 管理页独立承载图层/编组/块；
 *  ⑧ 视图页独立「可见性」组承载隐藏/隔离/显示全部/显示选中；
 *  ⑨ 顶部栏加高后，窄窗横向滚动时一列仍完整显示三个小按钮；
 *  ⑨b 命令栏移除上方提示/选项行，提示统一走输入框下方说明；
 *  ⑩ 没有工作区时左栏顶行不占空白，左/右栏内容顶边对齐；
 *  ⑪ F9/F10/F11 与 [ / ] 不再切换栏位，状态栏按钮仍可点击。
 *
 * 截图写到本目录（`*.png` 在 .gitignore 中，不入库）。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P302_PORT ?? 5403)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p302-acc-data'
const WORKSPACE_DIR = '/tmp/p302-acc-workspace'
const LOG_PATH = resolve(HERE, 'p302-verify-log.txt')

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
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 90000, intervalMs = 120) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await Promise.race([
        run(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('probe timeout')), 12000)),
      ])
      if (value) return value
    } catch {
      // 页面可能还在装配。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

function startServer() {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'modeling',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const lines = []
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    lines.push(...buffer.split('\n').filter(Boolean))
    buffer = ''
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => lines.push(...String(chunk).split('\n').filter(Boolean)))
  return { child, lines }
}

async function waitServer(server) {
  await waitUntil(async () => {
    try {
      const response = await fetch(`${BASE}api/profile`)
      return response.ok === true
    } catch {
      return false
    }
  }, '演示服务就绪', 180000, 200)
  const banner = server.lines.find((line) => line.includes('BiO 最小 UI 已启动'))
  if (banner === undefined) note(`服务日志：${server.lines.slice(-8).join(' | ')}`)
}

const clickTab = async (page, title) => {
  const tab = page.locator('.bio-shell-ribbon-tab', { hasText: title }).first()
  await tab.click()
  await wait(180)
}

const pageRibbon = (page) =>
  page.evaluate(() => ({
    tabs: [...document.querySelectorAll('.bio-shell-ribbon-tab')].map((tab) => tab.textContent),
    active: document.querySelector('.bio-shell-ribbon-tab.is-active')?.textContent ?? '',
    buttons: [...document.querySelectorAll('.bio-shell-ribbon-panel:not([hidden]) .bio-shell-ribbon-button')].map(
      (button) => ({
        id: button.dataset.command ?? '',
        title: button.querySelector('.bio-shell-ribbon-title')?.textContent ?? '',
        size: button.classList.contains('is-small') ? 'small' : 'large',
        height: button.getBoundingClientRect().height,
        x: button.getBoundingClientRect().x,
        bottom: button.getBoundingClientRect().bottom,
      }),
    ),
    groups: [...document.querySelectorAll('.bio-shell-ribbon-panel:not([hidden]) .bio-shell-ribbon-group')].map(
      (group) => ({
        label: group.querySelector('.bio-shell-ribbon-group-label')?.textContent ?? '',
        ids: [...group.querySelectorAll('.bio-shell-ribbon-button')].map(
          (button) => button.dataset.command ?? '',
        ),
      }),
    ),
  }))

async function main() {
  const server = startServer()
  let browser = null
  try {
    await waitServer(server)
    browser = await chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    })
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
    const page = await context.newPage()
    const pageErrors = []
    const consoleErrors = []
    const nativeDialogs = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    page.on('dialog', async (dialog) => {
      nativeDialogs.push(dialog.type())
      await dialog.dismiss()
    })

    await page.goto(BASE, { waitUntil: 'domcontentloaded' })
    await waitUntil(async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0, '功能区装配')
    await wait(1800)

    const profile = await (await fetch(`${BASE}api/profile`)).json()
    expect(profile?.profile?.id === 'modeling', '服务端 profile = modeling', String(profile?.profile?.id))
    expect(
      Array.isArray(profile?.availableProfiles) && profile.availableProfiles.length === 4,
      '可用专业 = 4 个',
      String(profile?.availableProfiles?.length),
    )

    /* ── 1. Ribbon 页签 / 文件页 ───────────────────────────── */
    const initial = await pageRibbon(page)
    expect(
      initial.tabs.join(',') === '文件,编辑,管理,视图,曲线,曲面,实体,网格,SDF,注释,变换',
      'Ribbon 11 页签顺序（P313 起平台「工具」页删除）',
      initial.tabs.join(','),
    )
    expect(initial.active === '文件', '启动落在文件页', initial.active)
    const fileNew = initial.buttons.filter((button) => button.title === '新建')
    expect(fileNew.length === 1, '文件页只剩一个「新建」', String(fileNew.length))
    expect(fileNew[0]?.size === 'large', '保留的「新建」是 Ribbon 大按钮', fileNew[0]?.size ?? '')
    expect(
      initial.buttons.every((button) => button.id !== 'cad3d.geo.new'),
      '小「新建」(cad3d.geo.new) 不再渲染',
    )
    const saveAs = initial.buttons.find((button) => button.id === 'cad3d.geo.save-as')
    expect(saveAs !== undefined && saveAs.size === 'small', '文件页有「另存为」小按钮')
    const exchangeIds = initial.buttons.map((button) => button.id)
    const exchangeRequired = [
      'cad3d.import.step',
      'cad3d.export.step',
      'cad3d.geo.import-3dm',
      'cad3d.geo.export-3dm',
      'cad3d.geo.import-dxf',
      'cad3d.geo.export-dxf',
    ]
    expect(
      exchangeRequired.every((id) => exchangeIds.includes(id)),
      '三维交换组包含 STEP / 3dm / DXF',
      exchangeIds.join(','),
    )
    // P308：P302 新增的 STL 小按钮整条移除（用户要求"只改小"，不是新增入口）；
    // 网格页既有的导入/导出仍在，不在这个三维交换组里重复。
    const stlButtons = initial.buttons.filter(
      (button) => button.id === 'cad3d.import.stl' || button.id === 'cad3d.export.stl',
    )
    expect(stlButtons.length === 0, '三维交换组不含新增的 STL 入口', JSON.stringify(stlButtons.map((button) => button.id)))
    const stepButtons = initial.buttons.filter(
      (button) => button.id === 'cad3d.import.step' || button.id === 'cad3d.export.step',
    )
    expect(
      stepButtons.length === 2 && stepButtons.every((button) => button.size === 'large'),
      'STEP 仍是 Ribbon 大按钮',
    )
    const fileSmall = initial.buttons.filter((button) =>
      ['cad3d.geo.open', 'cad3d.geo.save', 'cad3d.geo.save-as'].includes(button.id),
    )
    expect(
      fileSmall.length === 3 && new Set(fileSmall.map((button) => Math.round(button.x))).size === 1,
      '打开/保存/另存为在同一列',
      JSON.stringify(fileSmall.map((button) => [button.id, button.x])),
    )

    const sizes = await page.evaluate(() => {
      const ribbon = document.querySelector('.bio-shell-ribbon')
      const body = document.querySelector('.bio-shell-ribbon-body')
      return {
        ribbon: ribbon?.getBoundingClientRect().height ?? 0,
        body: body?.getBoundingClientRect().height ?? 0,
      }
    })
    expect(sizes.ribbon === 132, '顶部栏加高到 132px', String(sizes.ribbon))
    expect(sizes.body === 104, '功能区内容区 104px（含滚动条余量）', String(sizes.body))

    /* ── 2. 管理 / 视图 / 曲线 ───────────────────────────── */
    await clickTab(page, '管理')
    const manage = await pageRibbon(page)
    expect(
      manage.groups.map((group) => group.label).join(',') === '编组,块,图层,自动化',
      '管理页 = 编组 / 块 / 图层 / 自动化 四组（P313 合并）',
      manage.groups.map((group) => group.label).join(','),
    )
    expect(
      JSON.stringify(manage.groups.map((group) => group.ids)) ===
        JSON.stringify([
          ['cad3d.edit.group', 'cad3d.edit.ungroup', 'cad3d.edit.select-group'],
          [
            'cad3d.block.create',
            'cad3d.block.insert',
            'cad3d.block.explode',
            'cad3d.block.edit',
            'cad3d.block.editDefinition',
            'cad3d.block.saveEdit',
            'cad3d.block.cancelEdit',
          ],
          [
            'cad3d.geo.layer-new',
            'cad3d.geo.layer-rename',
            'cad3d.geo.layer-color',
            'cad3d.geo.layer-current',
            'cad3d.geo.layer-delete',
            'cad3d.geo.assign-layer',
          ],
          ['cad3d.geo.script', 'cad3d.geo.ai-tools'],
        ]),
      '管理页命令归属正确',
      JSON.stringify(manage.groups.map((group) => group.ids)),
    )
    await clickTab(page, '编辑')
    const edit = await pageRibbon(page)
    expect(
      edit.groups.every(
        (group) => !['编组', '块', '图层'].includes(group.label),
      ),
      '编辑页不再散落编组/块/图层',
      edit.groups.map((group) => group.label).join(','),
    )
    expect(
      edit.buttons.every(
        (button) =>
          ![
            'cad3d.edit.hide',
            'cad3d.edit.isolate',
            'cad3d.edit.show-all',
            'cad3d.edit.show-selected',
          ].includes(button.id),
      ),
      '编辑页不再有隐藏/隔离/显示全部/显示选中',
    )
    await clickTab(page, '视图')
    const view = await pageRibbon(page)
    const visibility = view.groups.find((group) => group.label === '可见性')
    expect(visibility !== undefined, '视图页有独立的「可见性」组')
    expect(
      visibility !== undefined &&
        visibility.ids.join(',') ===
          'cad3d.edit.hide,cad3d.edit.isolate,cad3d.edit.show-all,cad3d.edit.show-selected',
      '可见性组包含隐藏/隔离/显示全部/显示选中',
      visibility?.ids.join(',') ?? '',
    )
    await clickTab(page, '曲线')
    const curve = await pageRibbon(page)
    const line = curve.buttons.find((button) => button.id === 'cad3d.draw.line')
    const polyline = curve.buttons.find((button) => button.id === 'cad3d.draw.polyline')
    expect(line?.title === '直线', '直线按钮去掉「（绘制）」', line?.title ?? '')
    expect(polyline?.title === '多段线', '多段线按钮去掉「（绘制）」', polyline?.title ?? '')
    expect(
      curve.buttons.every((button) => !button.title.includes('（绘制）')),
      '曲线页没有「（绘制）」后缀',
    )
    expect(
      line !== undefined && polyline !== undefined,
      '绘制命令 id 未变（cad3d.draw.line / cad3d.draw.polyline）',
    )

    /* ── 3. user-select 例外 ─────────────────────────────── */
    const select = await page.evaluate(() => {
      const style = (selector) => {
        const element = document.querySelector(selector)
        return element ? getComputedStyle(element).userSelect : null
      }
      return {
        shell: style('.bio-shell'),
        ribbon: style('.bio-shell-ribbon-button'),
        right: style('.bio-slot-right .bio-slot-body'),
        aiChat: style('.bio-ai-chat'),
        history: style('.bio-cmd-dock-history'),
      }
    })
    expect(select.shell === 'none' && select.ribbon === 'none' && select.right === 'none', 'UI 信息文字不可选中')
    expect(select.aiChat === 'text', 'AI 对话保留可选中')
    expect(select.history === 'text', '命令历史保留可选中')

    /* ── 4. 左栏顶边 / 快捷键 ───────────────────────────── */
    // 右栏自 7f948799 起固定有「属性/分析/结果/工作区」标题行（标签栏），
    // 所以"顶边对齐"的口径是**左栏内容 ↔ 右栏标题行**；右栏内容体在标题行
    // 之下（这正是 P303 右栏四标签的布局），不再拿体区顶边去比。
    const leftRight = await page.evaluate(() => {
      const top = document.querySelector('.bio-rail-top')
      const left = document.querySelector('.bio-slot-left .bio-slot-body')
      const rightHead = document.querySelector('.bio-slot-right .bio-slot-head')
      const rightBody = document.querySelector('.bio-slot-right .bio-slot-body')
      return {
        topHeight: top?.getBoundingClientRect().height ?? 0,
        topHidden: top?.hidden === true,
        leftTop: left?.getBoundingClientRect().top ?? 0,
        rightHeadTop: rightHead?.getBoundingClientRect().top ?? 0,
        rightBodyTop: rightBody?.getBoundingClientRect().top ?? 0,
      }
    })
    expect(leftRight.topHidden || leftRight.topHeight === 0, '没有工作区时左栏顶行不占空白', JSON.stringify(leftRight))
    expect(
      Math.abs(leftRight.leftTop - leftRight.rightHeadTop) <= 1,
      '左栏内容与右栏标题行顶边对齐',
      `${leftRight.leftTop} / ${leftRight.rightHeadTop}`,
    )
    expect(
      leftRight.rightBodyTop > leftRight.rightHeadTop,
      '右栏标题行（标签栏）占位、内容体在其下',
      `${leftRight.rightBodyTop} / ${leftRight.rightHeadTop}`,
    )

    const beforeShortcut = await page.evaluate(() => ({
      left: getComputedStyle(document.querySelector('.bio-slot-left').closest('.bio-col')).display,
      bottom: getComputedStyle(document.querySelector('.bio-slot-bottom')).display,
      right: getComputedStyle(document.querySelector('.bio-slot-right').closest('.bio-col')).display,
    }))
    for (const key of ['F9', 'F10', 'F11', '[', ']']) {
      await page.keyboard.press(key)
      await wait(120)
    }
    const afterShortcut = await page.evaluate(() => ({
      left: getComputedStyle(document.querySelector('.bio-slot-left').closest('.bio-col')).display,
      bottom: getComputedStyle(document.querySelector('.bio-slot-bottom')).display,
      right: getComputedStyle(document.querySelector('.bio-slot-right').closest('.bio-col')).display,
    }))
    expect(
      JSON.stringify(beforeShortcut) === JSON.stringify(afterShortcut),
      'F9/F10/F11 与方括号不再切换栏位',
      JSON.stringify(afterShortcut),
    )
    const leftToggle = page.locator('.bio-status-toggle', { hasText: '左栏' }).first()
    if ((await leftToggle.count()) > 0) {
      await leftToggle.click()
      await wait(200)
      const hidden = await page.evaluate(
        () => getComputedStyle(document.querySelector('.bio-slot-left').closest('.bio-col')).display,
      )
      await leftToggle.click()
      await wait(200)
      expect(hidden === 'none', '状态栏「左栏」按钮仍可折叠（不依赖快捷键）', hidden)
    } else {
      expect(false, '状态栏「左栏」按钮存在')
    }

    /* ── 5. 命令栏：提示统一走下方说明 ───────────────────── */
    await page.locator('[data-role="dock-tab"]', { hasText: '命令' }).first().click()
    await wait(300)
    const dock = await page.evaluate(() => {
      const hint = document.querySelector('[data-role="command-input-hint"]')
      const dockRoot = document.querySelector('.bio-cmd-dock')
      return {
        promptRow: document.querySelector('.bio-cmd-dock-prompt') !== null,
        promptChips: document.querySelector('[data-role="command-prompt-chip"]') !== null,
        hint: hint?.textContent ?? '',
        rows: dockRoot ? [...dockRoot.children].map((child) => child.className) : [],
      }
    })
    expect(dock.promptRow === false && dock.promptChips === false, '命令栏移除上方提示/选项行', JSON.stringify(dock.rows))
    await page.evaluate(() =>
      window.__cad3dGeo?.commandLine?.setPrompt?.({
        text: '指定圆心',
        options: [
          { label: '中心', value: 'c' },
          { label: '取消', value: 'esc' },
        ],
      }),
    )
    await wait(200)
    const customHint = await page.evaluate(() => ({
      hint: document.querySelector('[data-role="command-input-hint"]')?.textContent ?? '',
      promptRow: document.querySelector('.bio-cmd-dock-prompt') !== null,
    }))
    expect(
      customHint.promptRow === false &&
        customHint.hint.includes('指定圆心') &&
        customHint.hint.includes('中心'),
      '自定义命令提示统一走下方说明文字',
      customHint.hint,
    )

    /* ── 6. Gumball 屏幕恒定尺寸 ─────────────────────────── */
    // 走客户端会话创建（不是裸 POST）：视口/功能区订阅的是同一份会话状态，
    // 裸写服务端不会触发覆盖层重建，Gumball 也就不会出现。
    const pointId = await page.evaluate(async () => {
      const result = await window.__cad3dGeo.session.create({
        kind: 'point',
        point: [1, 2, 3],
      })
      return result?.ok === true ? result.id : null
    })
    expect(typeof pointId === 'string' && pointId !== '', '客户端会话创建测试点', String(pointId))
    await wait(500)
    const cameraBefore = await page.evaluate(() => {
      window.__cad3dGeo.select('pt-1')
      return window.__cad3dGeo.cameraState()
    })
    await wait(500)
    await page.evaluate(() => window.__cad3dGeo.setGumballEnabled(true))
    await wait(500)
    await page.evaluate(() => window.__cad3dGeo.select('pt-1'))
    await wait(500)
    const gumball = await page.evaluate(() => window.__cad3dGeo.gumball())
    expect(gumball !== null && gumball.visible === true, '选中点后显示 Gumball')
    expect(gumball?.sizePx === 80 && Number.isFinite(gumball?.sizeWorld), 'Gumball 世界尺寸有限且标记 80px')
    const project = (point) => page.evaluate((p) => window.__cad3dGeo.projectPoint(p), point)
    const centerPage = await project([1, 2, 3])
    expect(
      gumball !== null &&
        Math.abs(gumball.center.x - centerPage.x) < 1.5 &&
        Math.abs(gumball.center.y - centerPage.y) < 1.5,
      'Gumball 落在选中点（不漂移）',
      `${gumball?.center?.x},${gumball?.center?.y} / ${centerPage?.x},${centerPage?.y}`,
    )
    const depthOf = (camera, point) => {
      const forward = [
        camera.target[0] - camera.position[0],
        camera.target[1] - camera.position[1],
        camera.target[2] - camera.position[2],
      ]
      const length = Math.hypot(...forward)
      const unit = forward.map((value) => value / length)
      const delta = [
        point[0] - camera.position[0],
        point[1] - camera.position[1],
        point[2] - camera.position[2],
      ]
      return Math.abs(delta[0] * unit[0] + delta[1] * unit[1] + delta[2] * unit[2])
    }
    const depthBefore = depthOf(cameraBefore, [1, 2, 3])
    const screenBefore = gumball === null ? 0 : Math.hypot(
      gumball.axes.x.x - gumball.center.x,
      gumball.axes.x.y - gumball.center.y,
    )
    const zoomedCamera = {
      ...cameraBefore,
      position: [
        (cameraBefore.position[0] - cameraBefore.target[0]) * 2 + cameraBefore.target[0],
        (cameraBefore.position[1] - cameraBefore.target[1]) * 2 + cameraBefore.target[1],
        (cameraBefore.position[2] - cameraBefore.target[2]) * 2 + cameraBefore.target[2],
      ],
    }
    const applied = await page.evaluate(
      (state) => window.__cad3dGeo.setCameraState(state),
      zoomedCamera,
    )
    await wait(600)
    const gumballFar = await page.evaluate(() => window.__cad3dGeo.gumball())
    const depthAfter = depthOf(
      await page.evaluate(() => window.__cad3dGeo.cameraState()),
      [1, 2, 3],
    )
    expect(applied?.ok === true, '相机 dolly 2× 生效')
    expect(
      gumballFar !== null &&
        Math.abs(gumballFar.sizeWorld / gumball.sizeWorld - depthAfter / depthBefore) < 0.07,
      'Gumball 世界尺寸按手柄所在深度补偿（×2 相机 ≈ ×2 世界尺寸）',
      `${gumballFar?.sizeWorld}/${gumball?.sizeWorld} vs ${depthAfter}/${depthBefore}`,
    )
    const screenAfter = gumballFar === null ? 0 : Math.hypot(
      gumballFar.axes.x.x - gumballFar.center.x,
      gumballFar.axes.x.y - gumballFar.center.y,
    )
    expect(
      screenBefore > 0 && Math.abs(screenAfter / screenBefore - 1) < 0.15,
      '相机拉远后屏幕投影尺寸保持（<15% 透视方向差）',
      `${screenAfter.toFixed(1)} / ${screenBefore.toFixed(1)}`,
    )
    const diagnostics = await page.evaluate(() => window.__cad3dGeo.viewportDiagnostics())
    expect(
      diagnostics?.gizmo?.css?.size === 92,
      '左上角坐标轴 gizmo 固定 92px（不随缩放）',
      String(diagnostics?.gizmo?.css?.size),
    )

    /* ── 7. 另存为：真实路径与失败提示 ───────────────────── */
    await clickTab(page, '文件')
    await page.locator('.bio-shell-ribbon-button[data-command="cad3d.geo.save-as"]').click()
    await wait(400)
    expect((await page.locator('.bio-dialog').count()) >= 1, '另存为打开真实对话框')
    const nameInput = page.locator('.bio-dialog input[data-geo-param="name"]').first()
    await nameInput.fill('bad/name')
    await page.locator('.bio-dialog button', { hasText: '另存为' }).last().click()
    await wait(300)
    const invalid = await page.evaluate(() => ({
      dialog: document.querySelectorAll('.bio-dialog').length,
      error:
        document.querySelector('.bio-dialog .bio-geo-inline-error')?.textContent ??
        document.querySelector('.bio-dialog .bio-dialog-error')?.textContent ??
        '',
    }))
    expect(invalid.dialog >= 1 && /路径分隔符|控制字符/.test(invalid.error), '非法文件名在对话框内报错', invalid.error)
    await nameInput.fill('p302-save')
    await page.locator('.bio-dialog button', { hasText: '另存为' }).last().click()
    await wait(900)
    const savedPath = `${DATA_DIR}/p302-save.json`
    expect(existsSync(savedPath), '另存为真实落盘（文件存在）', savedPath)
    if (existsSync(savedPath)) {
      const saved = JSON.parse(readFileSync(savedPath, 'utf8'))
      expect(Array.isArray(saved?.objects) && saved.objects.length >= 1, '落盘文档包含当前对象', String(saved?.objects?.length))
    }
    const toast = await page.evaluate(() =>
      [...document.querySelectorAll('.bio-toast')].map((element) => element.textContent).join('|'),
    )
    expect(toast.includes(savedPath), '成功提示包含真实保存路径', toast)
    expect((await page.locator('.bio-dialog').count()) === 0, '另存为成功后对话框关闭')

    /* ── 8. 专业切换四按钮 ───────────────────────────────── */
    // P312 起没有持久化偏好时跟随系统（headless Chromium 默认浅色）；本节
    // 断言的是深色强调色，先显式落一个 dark 偏好再重载，不依赖机器默认。
    await page.evaluate(() => localStorage.setItem('bio-ui.theme.v1', 'dark'))
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitUntil(async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0, '深色主题装配')
    await wait(1200)
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.locator('.bio-shell-ribbon-button', { hasText: '切换专业' }).click()
    await wait(500)
    const profileDialog = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.bio-profile-switch-row')]
      return rows.map((row) => {
        const rect = row.getBoundingClientRect()
        const style = getComputedStyle(row)
        return {
          text: row.textContent,
          current: row.classList.contains('is-current'),
          disabled: row.disabled,
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          bg: style.backgroundColor,
          color: style.color,
          border: style.borderColor,
        }
      })
    })
    expect(profileDialog.length === 4, '切换专业对话框列出 4 个专业', String(profileDialog.length))
    expect(
      profileDialog.length === 4 && new Set(profileDialog.map((row) => Math.round(row.y))).size === 1,
      '四个专业按钮同一行并排',
      JSON.stringify(profileDialog.map((row) => [row.text, Math.round(row.y)])),
    )
    expect(
      profileDialog.every((row) => row.height >= 64),
      '四个专业按钮是 Ribbon 风格大按钮',
      JSON.stringify(profileDialog.map((row) => Math.round(row.height))),
    )
    const current = profileDialog.find((row) => row.current)
    const others = profileDialog.filter((row) => !row.current)
    expect(current !== undefined && current.disabled === true, '当前专业按钮高亮且不可再次切换')
    expect(
      current !== undefined && /rgb\(76, 194, 255\)/.test(current.bg),
      '当前专业按钮用强调色实心（亮）',
      current?.bg ?? '',
    )
    expect(
      others.every((row) => !/rgb\(76, 194, 255\)/.test(row.bg)),
      '未选中专业按钮不是强调色（暗）',
    )
    expect(
      others.every((row) => row.bg !== current?.bg),
      '选中/未选中视觉可区分',
    )
    await page.screenshot({ path: resolve(HERE, 'p302-profile.png') })

    /* ── 9. 浅色主题 ─────────────────────────────────────── */
    await page.keyboard.press('Escape')
    await page.evaluate(() => localStorage.setItem('bio-ui.theme.v1', 'light'))
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitUntil(async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0, '浅色主题装配')
    await wait(1500)
    expect(
      (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light',
      '浅色主题已应用',
    )
    await page.locator('.bio-shell-ribbon-button', { hasText: '切换专业' }).click()
    await wait(400)
    const lightRows = await page.evaluate(() =>
      [...document.querySelectorAll('.bio-profile-switch-row')].map((row) => {
        const style = getComputedStyle(row)
        return { bg: style.backgroundColor, color: style.color, current: row.classList.contains('is-current') }
      }),
    )
    const lightCurrent = lightRows.find((row) => row.current)
    const lightOthers = lightRows.filter((row) => !row.current)
    expect(
      lightOthers.every((row) => {
        const match = /rgb\((\d+), (\d+), (\d+)\)/.exec(row.bg)
        if (match === null) return false
        const [r, g, b] = [Number(match[1]), Number(match[2]), Number(match[3])]
        return r >= 200 && g >= 200 && b >= 200
      }),
      '浅色模式下未选中按钮是浅底（不再写死深色）',
      JSON.stringify(lightRows.map((row) => row.bg)),
    )
    expect(
      lightCurrent !== undefined && /rgb\(11, 110, 168\)/.test(lightCurrent.bg),
      '浅色模式下当前专业用强调色',
      lightCurrent?.bg ?? '',
    )
    await page.screenshot({ path: resolve(HERE, 'p302-profile-light.png') })
    await page.keyboard.press('Escape')
    await wait(300)
    await page.screenshot({ path: resolve(HERE, 'p302-light.png') })

    await page.evaluate(() => localStorage.setItem('bio-ui.theme.v1', 'dark'))
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitUntil(async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0, '深色主题装配')
    await wait(1200)
    await page.screenshot({ path: resolve(HERE, 'p302-dark.png') })

    /* ── 10. 窄窗横向滚动仍保持一列三个小按钮 ────────────── */
    await page.setViewportSize({ width: 680, height: 800 })
    await wait(600)
    const narrow = await page.evaluate(() => {
      const body = document.querySelector('.bio-shell-ribbon-body')
      const fileGroup = [...document.querySelectorAll('.bio-shell-ribbon-group')].find((group) =>
        group.textContent.includes('文件'),
      )
      const smalls = [...(fileGroup?.querySelectorAll('.bio-shell-ribbon-button.is-small') ?? [])]
      const bodyRect = body.getBoundingClientRect()
      const items = fileGroup?.querySelector('.bio-shell-ribbon-items')
      return {
        scrollWidth: body.scrollWidth,
        clientWidth: body.clientWidth,
        bodyBottom: bodyRect.bottom,
        itemsHeight: items?.getBoundingClientRect().height ?? 0,
        smalls: smalls.map((button) => ({
          text: button.textContent,
          bottom: button.getBoundingClientRect().bottom,
        })),
      }
    })
    expect(narrow.scrollWidth > narrow.clientWidth, '窄窗出现横向滚动', `${narrow.scrollWidth}/${narrow.clientWidth}`)
    expect(narrow.itemsHeight === 70, '横向滚动时列高仍是 70px', String(narrow.itemsHeight))
    expect(
      narrow.smalls.length === 3 && narrow.smalls.every((button) => button.bottom <= narrow.bodyBottom + 0.5),
      '横向滚动时一列三个小按钮完整可见',
      JSON.stringify(narrow.smalls),
    )
    await page.screenshot({ path: resolve(HERE, 'p302-narrow.png') })
    await page.setViewportSize({ width: 1600, height: 1000 })

    /* ── 11. 控制台与原生对话框 ─────────────────────────── */
    const unexpectedConsole = consoleErrors.filter(
      (message) => !/503|Failed to load resource/i.test(message),
    )
    expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
    expect(unexpectedConsole.length === 0, '0 意外 console.error', unexpectedConsole.join(' | '))
    expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))
  } finally {
    if (browser !== null) await browser.close()
    server.child.kill('SIGTERM')
  }

  const passed = checks.filter((check) => check.pass).length
  note('')
  note(`总计 ${passed}/${checks.length} PASS`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  if (passed !== checks.length) process.exitCode = 1
}

await main()
