/** ADR-0068 M2/M3 真机验收：HUD、Verb-Noun、ARRAY、SCALE 参考长度、标注快捷交互。 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env['CAD_CMD_PORT'] ?? 5942)
const BASE = `http://127.0.0.1:${PORT}`
const DRAFT_MODULE =
  process.env['DRAFT_MODULE'] ?? resolve(REPO, '../draft-rs/pkg/draft_io.js')
const LOG_PATH = join(HERE, 'm2-m3-cad-command-verify-log.txt')
const SHOT_PATH = join(HERE, 'm2-m3-cad-command.png')
const CHROME_BIN =
  process.env['CAD_CMD_CHROME'] ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1140/chrome-linux/chrome'

const lines = []
const failures = []
const log = (text) => { lines.push(text); console.log(text) }
const check = (name, ok, detail) => {
  log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : `  ${detail}`}`)
  if (!ok) failures.push(name)
}

function startServer() {
  const dataDir = mkdirSync(join(tmpdir(), `adr0068-${Date.now()}`), { recursive: true })
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'cad-only',
      DRAFT_MODULE,
      BIO_DATA_DIR: dataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', () => {})
  child.stderr.on('data', () => {})
  return child
}

async function waitForServer(timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/api/profile`)
      if (r.ok) return await r.json()
    } catch {}
    await new Promise((done) => setTimeout(done, 400))
  }
  throw new Error('服务未就绪')
}

let server = null
try {
  server = startServer()
  const profile = await waitForServer()
  check('cad-only profile 启动', (profile.profile?.id ?? profile.id) === 'cad-only')

  const browser = await chromium.launch({ executablePath: CHROME_BIN })
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error?.message ?? error)))
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => Boolean(window.__draftViewportApi), null, { timeout: 60_000 })

  await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('.bio-dock-tab, .bio-tab, [role="tab"]')]
    const node = tabs.find((tab) => /命令/.test((tab.textContent ?? '').trim()))
    if (node !== undefined) node.click()
  })
  await page.waitForTimeout(400)

  const inputBox = await page.evaluate(() => {
    const el = document.querySelector('input[aria-label="命令输入"]')
    if (el === null) return null
    const rect = el.getBoundingClientRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, hidden: rect.width === 0 || rect.height === 0 }
  })
  check('命令输入框可见', inputBox !== null && inputBox.hidden === false)

  const submit = async (text) => {
    await page.mouse.click(inputBox.x, inputBox.y)
    if (text !== '') await page.keyboard.type(text, { delay: 10 })
    await page.keyboard.press('Enter')
    await page.waitForTimeout(180)
  }
  const api = (fn, arg) => page.evaluate(fn, arg)
  const prompt = () => api(() => window.__draftViewportApi.commandPrompt())
  const count = () => api(() => window.__draftViewportApi.editor.entities.length)
  const moveWorld = async (x, y) => {
    const p = await api(([wx, wy]) => window.__draftViewportApi.worldToScreen(wx, wy), [x, y])
    await page.mouse.move(p.x, p.y)
    await page.waitForTimeout(120)
  }
  const clickWorld = async (x, y) => {
    const p = await api(([wx, wy]) => window.__draftViewportApi.worldToScreen(wx, wy), [x, y])
    await page.mouse.click(p.x, p.y)
    await page.waitForTimeout(120)
  }
  const hud = () => api(() => {
    const el = document.querySelector('[data-role="cad-dynamic-input"]')
    return el === null ? null : { display: getComputedStyle(el).display, text: el.textContent }
  })

  /* ── 1. M3 动态输入 HUD：长度/角度 + 输入回显 + 开关 ───────── */
  await submit('l')
  await submit('0,0')
  await moveWorld(600, 600)
  let bubble = await hud()
  check('HUD 在活动线段命令中可见', bubble?.display === 'block', JSON.stringify(bubble))
  check('HUD 显示长度与角度', /长 -?\d+\.\d+ · 角 \d+\.\d°/.test(bubble?.text ?? ''), bubble?.text)

  await page.keyboard.type('1000', { delay: 20 })
  await page.waitForTimeout(150)
  bubble = await hud()
  check('HUD 回显正在输入的数值', bubble?.text?.includes('输入 1000') === true, bubble?.text)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)
  const lineAfterDistance = await api(() => {
    const list = window.__draftViewportApi.editor.entities
    const e = list[list.length - 1]
    return e?.kind === 'line'
      ? Math.hypot(e.points[2] - e.points[0], e.points[3] - e.points[1])
      : null
  })
  check('数字回显后 Enter 用直接距离建出 1000 长线', Math.abs((lineAfterDistance ?? 0) - 1000) < 0.01, String(lineAfterDistance))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(150)
  bubble = await hud()
  check('Esc 后 HUD 隐藏', bubble?.display === 'none', JSON.stringify(bubble))

  await submit('l')
  await submit('0,0')
  await moveWorld(650, 650)
  const toggle = async () => api(() => {
    const btn = [...document.querySelectorAll('.bio-status-item')].find((el) => /动态输入/.test(el.textContent ?? ''))
    if (!btn) return null
    btn.click()
    return btn.textContent
  })
  await toggle()
  await moveWorld(660, 660)
  check('关闭动态输入后 HUD 隐藏',
    (await api(() => window.__draftViewportApi.commandState().dynamicInputEnabled)) === false
      && (await hud())?.display === 'none')
  check('动态输入关闭写入 localStorage',
    (await api(() => localStorage.getItem('bio.cad.dynamicInput'))) === 'off')
  await toggle()
  await moveWorld(670, 670)
  bubble = await hud()
  check('重新开启后 HUD 恢复', bubble?.display === 'block' && /长 /.test(bubble?.text ?? ''), bubble?.text)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(120)

  /* ── 2. M2：ERASE Verb-Noun（真实鼠标选对象） ─────────────── */
  const eraseTarget = await api(() => {
    const v = window.__draftViewportApi
    const scale = v.viewInfo().view.scale
    const tol = 8 / scale
    for (const e of v.editor.visibleEntities()) {
      if (e.kind !== 'line' || !Array.isArray(e.points) || e.points.length < 4) continue
      const x = (e.points[0] + e.points[2]) / 2
      const y = (e.points[1] + e.points[3]) / 2
      if (v.editor.hitTest(x, y, tol) !== e.id) continue
      const s = v.worldToScreen(x, y)
      if (s.x < 80 || s.y < 100 || s.x > window.innerWidth - 80 || s.y > window.innerHeight - 220) continue
      return { id: e.id, x, y }
    }
    return null
  })
  check('找到可用的 ERASE 线段目标', eraseTarget !== null)
  const beforeErase = await count()
  await submit('e')
  check('E 进入“选择对象”提示', /选择对象/.test((await prompt()).text))
  await clickWorld(eraseTarget.x, eraseTarget.y)
  check('ERASE 真实点选命中目标', await api((id) => window.__draftViewportApi.editor.selection.has(id), eraseTarget.id))
  await submit('')
  check('Enter 确认后删除选中的线段',
    (await count()) === beforeErase - 1
      && !(await api((id) => window.__draftViewportApi.editor.entities.some((e) => e.id === id), eraseTarget.id)))

  /* ── 3. M2：ARRAY 命令行矩形分支 ──────────────────────────── */
  const arrayTarget = await api(() => {
    const v = window.__draftViewportApi
    const e = v.editor.entities.find((item) => item.kind === 'line')
    if (!e) return null
    v.editor.setSelection([e.id])
    v.refresh()
    return e.id
  })
  check('ARRAY 预选对象存在', arrayTarget !== null)
  const beforeArray = await count()
  await submit('ar')
  check('AR 已有预选直接进入阵列类型选择', /矩形\(R\)\/环形\(P\)/.test((await prompt()).text))
  await submit('r')
  await submit('2')
  await submit('2')
  await submit('100')
  await submit('50')
  check('ARRAY 矩形 2×2 生成 3 个副本', (await count()) === beforeArray + 3)

  /* ── 3b. M2：SCALE 参考长度（基点 → R → 参照长度 → 新长度） ── */
  const scaleTarget = await api(() => {
    const v = window.__draftViewportApi
    const ids = v.editor.addEntities(
      [{ kind: 'line', layer: '0', points: [1000, 1000, 1100, 1000] }],
      '验收-SCALE 参考长度',
    )
    v.editor.setSelection(ids)
    v.refresh()
    return ids[0]
  })
  await submit('sc')
  check('SC 预选后进入基点步骤', /指定基点/.test((await prompt()).text))
  await submit('0,0')
  await submit('r')
  check('SC 输入 R 进入参照长度步骤', (await prompt()).step === 'referenceLength')
  await submit('100')
  await submit('250')
  const scaled = await api((id) => {
    const v = window.__draftViewportApi
    const e = v.editor.entities.find((item) => item.id === id)
    return e
      ? {
          kind: e.kind,
          length: Math.hypot(e.points[2] - e.points[0], e.points[3] - e.points[1]),
        }
      : null
  }, scaleTarget)
  check('SC 参考长度 100 → 新长度 250 缩放为 2.5 倍',
    scaled?.kind === 'line' && Math.abs(scaled.length - 250) < 0.01,
    JSON.stringify(scaled))

  /* ── 4. M3：线性标注 Enter 点选线段 ───────────────────────── */
  const dimTarget = await api(() => {
    const v = window.__draftViewportApi
    const scale = v.viewInfo().view.scale
    const tol = 8 / scale
    for (const e of v.editor.visibleEntities()) {
      if (e.kind !== 'line' || !Array.isArray(e.points) || e.points.length < 4) continue
      const x = (e.points[0] + e.points[2]) / 2
      const y = (e.points[1] + e.points[3]) / 2
      if (v.editor.hitTest(x, y, tol) !== e.id) continue
      const s = v.worldToScreen(x, y)
      if (s.x < 80 || s.y < 100 || s.x > window.innerWidth - 80 || s.y > window.innerHeight - 220) continue
      return { id: e.id, x, y, p1: [e.points[0], e.points[1]], p2: [e.points[2], e.points[3]] }
    }
    return null
  })
  check('找到可用的标注线段目标', dimTarget !== null)
  await submit('dli')
  check('DIMLINEAR 初始提示提示 Enter 点选', /Enter 点选单条线段/.test((await prompt()).text))
  await submit('')
  check('空回车切换到线段点选模式', (await prompt()).step === 'segment')
  await clickWorld(dimTarget.x, dimTarget.y)
  check('点选线段后进入尺寸线位置步骤', /尺寸线位置/.test((await prompt()).text))
  await clickWorld(dimTarget.x + 20, dimTarget.y + 80)
  const dimEntity = await api(() => {
    const v = window.__draftViewportApi
    const e = v.editor.entities[v.editor.entities.length - 1]
    return e?.kind === 'dimension'
      ? { dimType: e.dimType, measurement: e.measurement, points3d: e.points3d }
      : null
  })
  check('点选线段落成线性 DIMENSION', dimEntity?.dimType === 'linear' && Math.abs(dimEntity.measurement - Math.hypot(
    dimTarget.p2[0] - dimTarget.p1[0], dimTarget.p2[1] - dimTarget.p1[1])) < 0.01)

  /* ── 5. M3：TEXT 高度/角度默认与自定义 ─────────────────────── */
  await submit('text')
  await api(() => window.__draftViewportApi.clickWorld([[0, 0]]))
  check('TEXT 选点后先进入高度步骤', (await prompt()).step === 'height')
  await submit('')
  check('Enter 接受默认字高后进入角度步骤', (await prompt()).step === 'angle')
  await submit('')
  check('Enter 接受默认 0° 后进入文字内容步骤', (await prompt()).step === 'text')
  await submit('DEFAULT-TEXT')
  const defaultText = await api(() => {
    const v = window.__draftViewportApi
    const e = [...v.editor.entities].reverse().find((item) => item.kind === 'text' && item.text === 'DEFAULT-TEXT')
    return e ? { textHeight: e.textHeight, rotation: e.rotation ?? null } : null
  })
  check('默认字高文字落成且不带 rotation', defaultText !== null && defaultText.rotation === null, JSON.stringify(defaultText))

  await submit('text')
  await api(() => window.__draftViewportApi.clickWorld([[0, 200]]))
  await submit('500')
  check('输入 500 后进入角度步骤', (await prompt()).step === 'angle')
  await submit('30')
  await submit('ROTATED')
  const customText = await api(() => {
    const v = window.__draftViewportApi
    const e = [...v.editor.entities].reverse().find((item) => item.kind === 'text' && item.text === 'ROTATED')
    return e ? { textHeight: e.textHeight, rotation: e.rotation } : null
  })
  check('TEXT 自定义高度/角度写入图元',
    customText?.textHeight === 500 && Math.abs((customText?.rotation ?? 0) - Math.PI / 6) < 1e-9,
    JSON.stringify(customText))

  check('无 pageerror', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
  await api(() => window.__draftViewportApi.setTool('select'))
  await moveWorld(600, 600)
  await page.screenshot({ path: SHOT_PATH })
  check('截图已保存', true, SHOT_PATH)
  await browser.close()
} catch (error) {
  failures.push('exception')
  log(`FAIL exception  ${error instanceof Error ? error.message : String(error)}`)
  if (error instanceof Error && error.stack) log(error.stack)
} finally {
  if (server !== null) {
    server.kill('SIGKILL')
    await new Promise((done) => server.once('exit', done))
  }
  log(failures.length === 0 ? 'ALL_OK' : `FAILURES=${failures.join(',')}`)
  writeFileSync(LOG_PATH, `${lines.join('\n')}\n`, 'utf8')
  process.exit(failures.length === 0 ? 0 : 1)
}
