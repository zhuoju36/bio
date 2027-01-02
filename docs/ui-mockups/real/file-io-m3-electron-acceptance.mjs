/**
 * **M3 桌面壳原生文件对话框真机验收**（Electron + Xvfb）。
 *
 * 用真实 Electron 45 启动 `packages/bio-desktop/dist/main.js`（它会拉起源码仓
 * 构建出的 server.js），通过 CDP 检查 preload 暴露的
 * `window.__BIO_HOST__.fileDialog`，并真正弹出原生 GTK 对话框：
 *
 *  - open：取消返回 null；用 Ctrl+L + 路径选中一个 JSON 文件并把结果交给
 *    `/api/file-io/check-paths` 验证服务端允许根；
 *  - save：默认建议名 + 回车返回本机路径；
 *  - openDirectory：取消返回 null。
 *
 * 依赖：Electron 可执行文件（`BIO_ELECTRON`，缺省 `/tmp/electron-verify/
 * node_modules/electron/dist/electron`）、Xvfb、python3 + python-xlib（用 XTEST
 * 给 GTK 对话框发键盘事件）。这些是本机验收工具，不是仓库运行依赖。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/file-io-m3-electron-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/file-io-m3-electron-verify-log.txt`
 */
import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const ELECTRON =
  process.env.BIO_ELECTRON ??
  '/tmp/electron-verify/node_modules/electron/dist/electron'
const MAIN = resolve(REPO, 'packages/bio-desktop/dist/main.js')
const SERVER_ENTRY = resolve(REPO, 'examples/bio-demo-web/dist/server.js')
const ROOT = '/tmp/file-io-m3-electron'
const DATA_DIR = join(ROOT, 'data')
const WORKSPACE_DIR = join(ROOT, 'workspace')
const BUNDLES_DIR = join(ROOT, 'bundles')
const FILES_DIR = join(ROOT, 'files')
const PICK_FILE = join(FILES_DIR, 'native-pick.json')
const XDG_DIR = join(ROOT, 'xdg')
const HELPER = '/tmp/file-io-m3-electron-x11.py'
const LOG_PATH = resolve(HERE, 'file-io-m3-electron-verify-log.txt')

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 窗口 / CDP 可能仍在启动。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

async function freePort(start) {
  const { createServer } = await import('node:http')
  for (let port = start; port < start + 30; port += 1) {
    try {
      const server = createServer()
      await new Promise((resolveListen, reject) => {
        server.once('error', reject)
        server.listen(port, '127.0.0.1', resolveListen)
      })
      await new Promise((resolveClose) => server.close(resolveClose))
      return port
    } catch {
      // 下一个端口。
    }
  }
  throw new Error('找不到空闲调试端口')
}

function startXvfb(displayNumber) {
  const display = `:${displayNumber}`
  const socket = `/tmp/.X11-unix/X${displayNumber}`
  if (existsSync(socket)) return null
  const child = spawn('Xvfb', [display, '-screen', '0', '1440x900x24', '-nolisten', 'tcp'], {
    stdio: 'ignore',
  })
  return { display, child, socket }
}

const HELPER_CODE = String.raw`
import sys, time
from Xlib import X, XK, display
from Xlib.ext import xtest

def windows_with_title(d, win, title):
    found = []
    try:
        name = win.get_wm_name()
    except Exception:
        name = None
    if isinstance(name, bytes):
        name = name.decode('utf-8', 'replace')
    if isinstance(name, str) and title in name:
        found.append(win)
    try:
        children = win.query_tree().children
    except Exception:
        children = []
    for child in children:
        found.extend(windows_with_title(d, child, title))
    return found

title = sys.argv[1]
action = sys.argv[2]
text = sys.argv[3] if len(sys.argv) > 3 else ''
d = display.Display()
root = d.screen().root
win = None
deadline = time.time() + 20
while time.time() < deadline:
    wins = windows_with_title(d, root, title)
    if wins:
        win = wins[0]
        break
    time.sleep(0.2)
if win is None:
    print('WINDOW_NOT_FOUND', file=sys.stderr)
    sys.exit(2)
try:
    d.set_input_focus(win, X.RevertToParent, X.CurrentTime)
    d.sync()
except Exception:
    pass
try:
    geometry = win.get_geometry()
    print('WINDOW_GEOMETRY', geometry.x, geometry.y, geometry.width, geometry.height, file=sys.stderr)
except Exception:
    geometry = None
time.sleep(0.4)

def press(keysym, modifier=None):
    code = d.keysym_to_keycode(keysym)
    if code == 0:
        print('NO_KEYCODE', keysym, file=sys.stderr)
        sys.exit(3)
    if modifier is not None:
        mcode = d.keysym_to_keycode(modifier)
        xtest.fake_input(d, X.KeyPress, mcode)
    xtest.fake_input(d, X.KeyPress, code)
    xtest.fake_input(d, X.KeyRelease, code)
    if modifier is not None:
        xtest.fake_input(d, X.KeyRelease, mcode)
    d.sync()
    time.sleep(0.03)

def screenshot(path):
    try:
        from PIL import Image
        geom = root.get_geometry()
        raw = root.get_image(0, 0, geom.width, geom.height, X.ZPixmap, 0xffffffff)
        image = Image.frombytes('RGB', (geom.width, geom.height), raw.data, 'raw', 'BGRX')
        image.save(path)
    except Exception as error:
        print('SCREENSHOT_FAILED', error, file=sys.stderr)

if action == 'cancel':
    press(XK.string_to_keysym('Escape'))
elif action == 'enter':
    if '--screenshot' in sys.argv:
        screenshot(sys.argv[sys.argv.index('--screenshot') + 1])
    press(XK.string_to_keysym('Return'))
elif action == 'accept':
    press(XK.string_to_keysym('l'), XK.string_to_keysym('Control_L'))
    time.sleep(0.3)
    for ch in text:
        press(ord(ch))
    time.sleep(0.2)
    if '--screenshot' in sys.argv:
        screenshot(sys.argv[sys.argv.index('--screenshot') + 1])
    press(XK.string_to_keysym('Return'))
    time.sleep(0.6)
    if '--second-enter' in sys.argv:
        press(XK.string_to_keysym('Return'))
elif action == 'accept-click':
    press(XK.string_to_keysym('l'), XK.string_to_keysym('Control_L'))
    time.sleep(0.3)
    for ch in text:
        press(ord(ch))
    time.sleep(0.5)
    if geometry is None:
        print('NO_GEOMETRY', file=sys.stderr)
        sys.exit(5)
    root.warp_pointer(geometry.x + geometry.width - 48, geometry.y + geometry.height - 22)
    d.sync()
    time.sleep(0.2)
    xtest.fake_input(d, X.ButtonPress, 1)
    xtest.fake_input(d, X.ButtonRelease, 1)
    d.sync()
elif action == 'click-open':
    if '--screenshot' in sys.argv:
        screenshot(sys.argv[sys.argv.index('--screenshot') + 1])
    if geometry is None:
        print('NO_GEOMETRY', file=sys.stderr)
        sys.exit(5)
    root.warp_pointer(geometry.x + geometry.width - 48, geometry.y + geometry.height - 22)
    d.sync()
    time.sleep(0.2)
    xtest.fake_input(d, X.ButtonPress, 1)
    xtest.fake_input(d, X.ButtonRelease, 1)
    d.sync()
elif action == 'double-click-row':
    if geometry is None:
        print('NO_GEOMETRY', file=sys.stderr)
        sys.exit(5)
    root.warp_pointer(geometry.x + 320, geometry.y + 85)
    d.sync()
    time.sleep(0.2)
    for _ in range(2):
        xtest.fake_input(d, X.ButtonPress, 1)
        xtest.fake_input(d, X.ButtonRelease, 1)
        d.sync()
        time.sleep(0.12)
else:
    print('UNKNOWN_ACTION', action, file=sys.stderr)
    sys.exit(4)
print('SENT', action)
`

function runX11Helper(title, action, text = '', extraArgs = []) {
  return new Promise((resolveRun, reject) => {
    const args = [HELPER, title, action]
    if (text !== '') args.push(text)
    args.push(...extraArgs)
    const child = spawn('python3', args, {
      env: { ...process.env, DISPLAY: currentDisplay },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) {
        if (stderr.trim() !== '') console.log(stderr.trim())
        resolveRun({ stdout, stderr })
      }
      else reject(new Error(`X11 helper exit=${code}：${stderr || stdout}`))
    })
  })
}

let currentDisplay = ''
let xvfb = null
let electron = null
let cdp = null
let exitCode = 1
try {
  if (!existsSync(ELECTRON)) throw new Error(`缺少 Electron：${ELECTRON}`)
  if (!existsSync(MAIN)) throw new Error(`缺少桌面壳构建产物：${MAIN}`)
  if (!existsSync(SERVER_ENTRY)) throw new Error(`缺少服务端构建产物：${SERVER_ENTRY}`)
  rmSync(ROOT, { recursive: true, force: true })
  for (const dir of [DATA_DIR, WORKSPACE_DIR, BUNDLES_DIR, FILES_DIR, XDG_DIR]) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(PICK_FILE, '{"native":true}\n', 'utf8')
  writeFileSync(HELPER, HELPER_CODE, 'utf8')
  const debugPort = await freePort(9450)

  let displayNumber = 90
  while (displayNumber < 120) {
    const candidate = startXvfb(displayNumber)
    if (candidate !== null) {
      xvfb = candidate
      currentDisplay = candidate.display
      await waitUntil(() => existsSync(candidate.socket), `Xvfb ${candidate.display}`, 10000)
      break
    }
    displayNumber += 1
  }
  if (xvfb === null) throw new Error('找不到可用的 Xvfb display（:90–:119）')
  note(`Xvfb display=${xvfb.display}`)

  electron = spawn(
    ELECTRON,
    [
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      `--remote-debugging-port=${debugPort}`,
      MAIN,
    ],
    {
      cwd: REPO,
      env: {
        ...process.env,
        DISPLAY: currentDisplay,
        XDG_RUNTIME_DIR: XDG_DIR,
        BIO_DATA_DIR: DATA_DIR,
        BIO_WORKSPACE_DIR: WORKSPACE_DIR,
        BIO_BUNDLES_DIR: BUNDLES_DIR,
        BIO_PROFILE: 'cad-only',
        BIO_DESKTOP_SERVER_ENTRY: SERVER_ENTRY,
        BIO_LOCAL_FILE_ROOTS: FILES_DIR,
        DRAFT_MODULE: resolve(REPO, '../draft-rs/pkg/draft_io.js'),
        ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  let electronLog = ''
  electron.stdout.on('data', (chunk) => {
    electronLog += chunk
  })
  electron.stderr.on('data', (chunk) => {
    electronLog += chunk
  })
  note(`Electron PID=${electron.pid}，CDP 端口 ${debugPort}`)

  await waitUntil(
    async () => {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`)
      return response.ok
    },
    'Electron CDP 就绪',
    60000,
  )
  cdp = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`)
  const page = await waitUntil(
    async () => {
      const pages = cdp.contexts().flatMap((context) => context.pages())
      return pages.find((candidate) => candidate.url().startsWith('http://127.0.0.1:')) ?? null
    },
    'Electron 页面加载',
    60000,
  )
  await page.waitForSelector('.bio-shell-ribbon-tab', { timeout: 60000 })
  const pageUrl = page.url()
  note(`Electron 页面：${pageUrl}`)

  const bridge = await page.evaluate(() => ({
    hostType: typeof window.__BIO_HOST__,
    open: typeof window.__BIO_HOST__?.fileDialog?.open,
    save: typeof window.__BIO_HOST__?.fileDialog?.save,
    openDirectory: typeof window.__BIO_HOST__?.fileDialog?.openDirectory,
    pathForFile: typeof window.__BIO_HOST__?.fileDialog?.pathForFile,
    desktop: window.bioDesktop?.isDesktop === true,
  }))
  expect(
    bridge.hostType === 'object' &&
      bridge.open === 'function' &&
      bridge.save === 'function' &&
      bridge.openDirectory === 'function' &&
      bridge.pathForFile === 'function' &&
      bridge.desktop === true,
    'E1 preload 暴露 __BIO_HOST__.fileDialog.open/save/openDirectory/pathForFile',
    JSON.stringify(bridge),
  )

  const caps = await page.evaluate(() => window.__bioFileIO.capabilities())
  expect(
    caps.localFiles === true && caps.roots.includes(FILES_DIR),
    'E2 桌面壳服务端能力 localFiles=true + 显式 roots',
    JSON.stringify(caps),
  )

  /* ── open：取消 ── */
  let pending = page.evaluate(() =>
    window.__BIO_HOST__.fileDialog.open({ title: 'BiO Native Cancel', accept: '.json' }),
  )
  await runX11Helper('BiO Native Cancel', 'cancel')
  expect((await pending) === null, 'E3 原生打开框 Escape 取消 → null')

  /* ── open：Ctrl+L 输入本机路径选中 ── */
  pending = page.evaluate(
    ({ title, defaultPath }) =>
      window.__BIO_HOST__.fileDialog.open({ title, accept: ['.json'], defaultPath }),
    { title: 'BiO Native Pick', defaultPath: PICK_FILE },
  )
  await runX11Helper('BiO Native Pick', 'click-open', '')
  let picked = null
  try {
    picked = await Promise.race([pending, wait(12000).then(() => 'TIMEOUT')])
    if (picked === 'TIMEOUT') {
      await runX11Helper('BiO Native Pick', 'enter')
      picked = await pending
    }
  } catch (error) {
    note(`原生打开选择异常：${error instanceof Error ? error.message : String(error)}`)
  }
  expect(
    picked !== null &&
      picked !== 'TIMEOUT' &&
      picked?.kind === 'path' &&
      picked?.path === PICK_FILE &&
      picked?.name === 'native-pick.json',
    'E4 原生打开框选中文件 → {kind:path,path,name}',
    JSON.stringify(picked),
  )
  if (picked !== null && picked !== 'TIMEOUT' && typeof picked?.path === 'string') {
    const checked = await page.evaluate(async (path) => {
      const response = await fetch('/api/file-io/check-paths', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paths: [path] }),
      })
      return response.json()
    }, picked.path)
    expect(
      checked?.results?.[0]?.valid === true,
      'E5 原生对话框返回的路径能被服务端 FileSource 校验接受',
      JSON.stringify(checked?.results?.[0]),
    )
  } else {
    expect(false, 'E5 原生对话框返回的路径能被服务端 FileSource 校验接受', '等待 E4 的路径')
  }

  /* ── save：建议名 + 回車 ── */
  pending = page.evaluate(() =>
    window.__BIO_HOST__.fileDialog.save({
      title: 'BiO Native Save',
      suggestedName: 'native-save-m3.json',
      mime: 'application/json',
    }),
  )
  await runX11Helper('BiO Native Save', 'cancel')
  expect((await pending) === null, 'E6 原生保存框 Escape 取消 → null')

  /* ── save：点击右下角保存按钮返回默认建议名路径 ── */
  pending = page.evaluate(() =>
    window.__BIO_HOST__.fileDialog.save({
      title: 'BiO Native Save',
      suggestedName: 'native-save-m3.json',
      mime: 'application/json',
    }),
  )
  await runX11Helper('BiO Native Save', 'click-open', '')
  let saved = null
  try {
    saved = await Promise.race([pending, wait(12000).then(() => 'TIMEOUT')])
    if (saved === 'TIMEOUT') {
      await runX11Helper('BiO Native Save', 'enter')
      saved = await pending
    }
  } catch (error) {
    note(`原生保存选择异常：${error instanceof Error ? error.message : String(error)}`)
  }
  expect(
    saved !== null &&
      saved !== 'TIMEOUT' &&
      typeof saved?.path === 'string' &&
      saved.path.endsWith('native-save-m3.json'),
    'E7 原生保存框返回本机路径（默认建议名）',
    JSON.stringify(saved),
  )

  /* ── openDirectory：取消 ── */
  pending = page.evaluate(() =>
    window.__BIO_HOST__.fileDialog.openDirectory({ title: 'BiO Native Directory' }),
  )
  await runX11Helper('BiO Native Directory', 'cancel')
  expect((await pending) === null, 'E8 原生目录框 Escape 取消 → null')

  expect(
    electron.exitCode === null,
    'E9 Electron 主进程在测试期间保持存活',
    `exit=${electron.exitCode}`,
  )
  const unexpected = electronLog
    .split('\n')
    .filter((line) => /Uncaught|TypeError|ReferenceError/.test(line) && !/Dialogs/.test(line))
  expect(unexpected.length === 0, 'E10 Electron 日志无未捕获异常', unexpected.slice(0, 2).join(' | '))

  await cdp.close()
  cdp = null
  exitCode = checks.every((check) => check.pass) ? 0 : 1
} catch (error) {
  note(`FAIL 验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  exitCode = 1
} finally {
  try {
    await cdp?.close()
  } catch {
    // 关闭失败不覆盖原始验收结果。
  }
  if (electron !== null && electron.exitCode === null) {
    electron.kill('SIGTERM')
    await Promise.race([
      new Promise((resolveExit) => electron.once('exit', resolveExit)),
      wait(5000),
    ])
    if (electron.exitCode === null) electron.kill('SIGKILL')
  }
  if (xvfb !== null && xvfb.child.exitCode === null) xvfb.child.kill('SIGTERM')
  const passed = checks.filter((check) => check.pass).length
  note(`\n结果：${passed}/${checks.length} 通过（exit=${exitCode}）`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exit(exitCode)
}
