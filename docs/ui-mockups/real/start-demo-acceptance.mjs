/**
 * **演示服务启动脚本（start-demo.sh）与 DXF/DWG 解析器配置**真机验收。
 *
 * 验证的是"部署方按 README 启动"这条路径，而不是在本脚本里重写一遍环境变量：
 *
 *  1. 直接执行 `examples/bio-demo-web/start-demo.sh`（只给 `PORT` / `BIO_PROFILE`
 *     / 隔离数据目录，**不设置** `DRAFT_MODULE` 与 `BIO_DWG_SIDECAR`），由脚本
 *     自己按仓库布局推导默认值；
 *  2. `/api/profile` 200 且 profile=struct；`/api/draft/files` 503（struct 不装
 *     CAD 插件，预期）；
 *  3. `POST /api/struct/axes/import/scan` 传一个极小 DXF → 200：证明默认的
 *     `DRAFT_MODULE`（draft-rs wasm）真的被脚本带上了；
 *  4. 若默认的 `draft-sidecar` 存在：扫一个**坏 DWG** → 状态不是 503，错误码不是
 *     `import-parser-unavailable`（400 解析失败是允许的）——证明 `BIO_DWG_SIDECAR`
 *     生效、DWG 不会退回 wasm；sidecar 不存在时如实记录跳过原因。
 *
 * 自起服务：端口默认 5945（**不碰 5199**），`BIO_DATA_DIR` / `BIO_WORKSPACE_DIR`
 * 均在 `/tmp/start-demo-*`。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/start-demo-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/start-demo-verify-log.txt`
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const START_SCRIPT = resolve(DEMO_DIR, 'start-demo.sh')
const DRAFT_RS_DIR = resolve(DEMO_DIR, '../../../draft-rs')
const SIDECAR_DEFAULT = resolve(DRAFT_RS_DIR, 'target/release/draft-sidecar')
const DXF_FIXTURE = resolve(REPO, 'packages/bio-draft/test-fixtures/minimal.dxf')
const PORT = Number(process.env.BIO_START_DEMO_PORT ?? 5945)
const DATA_DIR = '/tmp/start-demo-data'
const WORKSPACE_DIR = '/tmp/start-demo-workspace'
const LOG_PATH = resolve(HERE, 'start-demo-verify-log.txt')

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

async function waitUntil(run, label, timeoutMs = 180000, intervalMs = 200) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 服务可能还没监听。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

let BASE = ''
async function request(path, init) {
  const response = await fetch(`${BASE}${String(path).replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

async function pickPort() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = PORT + attempt * 10
    try {
      await fetch(`http://127.0.0.1:${candidate}/`, { signal: AbortSignal.timeout(600) })
    } catch (error) {
      if (error instanceof Error && /abort|timed? ?out/i.test(error.message)) continue
      return candidate
    }
  }
  throw new Error(`从 ${PORT} 起连续 8 个端口都被占用，无法起验收服务。`)
}

if (!existsSync(START_SCRIPT)) {
  console.error(`缺少启动脚本：${START_SCRIPT}`)
  process.exit(2)
}
if (!existsSync(DXF_FIXTURE)) {
  console.error(`缺少 DXF 夹具：${DXF_FIXTURE}`)
  process.exit(2)
}

const ACTUAL_PORT = await pickPort()
BASE = `http://127.0.0.1:${ACTUAL_PORT}/`
const mode = statSync(START_SCRIPT).mode
expect((mode & 0o111) !== 0, 'A0 start-demo.sh 可执行', `mode=${(mode & 0o777).toString(8)}`)

/* ─────────────────────────── 启动（脚本自己推导默认值） ─────────────────────────── */

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

// 清掉父进程可能带进来的解析器配置：本验收要证明脚本的**默认值**可用。
const env = { ...process.env }
for (const key of ['DRAFT_MODULE', 'BIO_DRAFT_MODULE', 'BIO_DWG_SIDECAR', 'DRAFT_SIDECAR_BIN']) {
  delete env[key]
}
env.PORT = String(ACTUAL_PORT)
env.BIO_PROFILE = 'struct'
env.BIO_DATA_DIR = DATA_DIR
env.BIO_WORKSPACE_DIR = WORKSPACE_DIR

const serverLines = []
const child = spawn('bash', [START_SCRIPT], {
  cwd: DEMO_DIR,
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`start-demo.sh PID=${child.pid}（端口 ${ACTUAL_PORT}，数据 ${DATA_DIR}）`)
let buffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (
      line.includes('[start-demo]') ||
      line.includes('已启动') ||
      line.includes('装配失败')
    ) {
      note(`SERVER ${line}`)
    }
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(`[stderr] ${line}`)
})

let exitCode = 1
try {
  await waitUntil(
    () => serverLines.some((line) => line.includes('已启动')),
    'start-demo.sh 启动服务',
  )
  note(`演示服务已启动：${BASE}`)

  /* ─────────── B. 脚本默认值 ─────────── */
  const draftModuleLine = serverLines.find((line) => line.startsWith('[start-demo] DRAFT_MODULE='))
  expect(
    typeof draftModuleLine === 'string' &&
      draftModuleLine.includes(resolve(DRAFT_RS_DIR, 'pkg/draft_io.js')),
    'B1 start-demo.sh 默认导出 SCRIPT_DIR/../../../draft-rs/pkg/draft_io.js',
    draftModuleLine ?? '（无该行）',
  )
  const sidecarExists = existsSync(SIDECAR_DEFAULT)
  const sidecarLine = serverLines.find((line) => line.startsWith('[start-demo] BIO_DWG_SIDECAR='))
  if (sidecarExists) {
    expect(
      typeof sidecarLine === 'string' && sidecarLine.includes(SIDECAR_DEFAULT),
      'B2 sidecar 存在 → 默认导出 BIO_DWG_SIDECAR',
      sidecarLine ?? '（无该行）',
    )
  } else {
    note(`SKIP sidecar 不存在（${SIDECAR_DEFAULT}），DWG 解析器无法验证；脚本应打印提示。`)
    expect(
      serverLines.some((line) => line.includes('未找到 DWG sidecar')),
      'B2 sidecar 不存在 → 打印提示且不阻断启动',
    )
  }

  /* ─────────── C. profile / draft files ─────────── */
  const profile = await request('/api/profile')
  expect(
    profile.status === 200 && profile.json?.profile?.id === 'struct',
    'C1 /api/profile 200 且 profile=struct',
    `HTTP ${profile.status} id=${profile.json?.profile?.id}`,
  )
  const draftFiles = await request('/api/draft/files')
  expect(
    draftFiles.status === 503,
    'C2 /api/draft/files 503（struct 无 CAD 插件，预期）',
    `HTTP ${draftFiles.status} ${draftFiles.text.slice(0, 160)}`,
  )

  /* ─────────── D. DXF scan 200（证明 DRAFT_MODULE 生效） ─────────── */
  const dxfBytes = readFileSync(DXF_FIXTURE)
  const dxfScan = await request('/api/struct/axes/import/scan?name=plan.dxf', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', accept: 'application/json' },
    body: dxfBytes,
  })
  expect(
    dxfScan.status === 200 && dxfScan.json?.ok === true,
    'D1 DXF scan 200（默认 DRAFT_MODULE 生效）',
    `HTTP ${dxfScan.status} ${dxfScan.text.slice(0, 300)}`,
  )
  expect(
    Array.isArray(dxfScan.json?.layers) && dxfScan.json.layers.some((layer) => layer?.name === '梁'),
    'D2 DXF scan 返回图层统计（非空结果）',
    JSON.stringify(dxfScan.json?.layers ?? null).slice(0, 240),
  )

  /* ─────────── E. DWG scan 不是 503（证明 sidecar 生效） ─────────── */
  if (sidecarExists) {
    const dwgScan = await request('/api/struct/axes/import/scan?name=plan.dwg', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', accept: 'application/json' },
      // 坏 DWG：sidecar 可能解析失败（400），但**不能**是"解析器不可用"。
      body: Buffer.from('this is not a dwg file', 'utf8'),
    })
    const code = dwgScan.json?.error?.code ?? null
    expect(
      dwgScan.status !== 503 && code !== 'import-parser-unavailable',
      'E1 坏 DWG → 不是 503 / import-parser-unavailable（sidecar 已生效）',
      `HTTP ${dwgScan.status} code=${String(code)} ${dwgScan.text.slice(0, 300)}`,
    )
    note(
      `DWG 原文：HTTP ${dwgScan.status} ${dwgScan.text.slice(0, 400)}` +
        (dwgScan.status === 400 ? '（400 解析失败是允许的）' : ''),
    )
  } else {
    note('SKIP E1：sidecar 不存在，DWG 只可能是 503；跳过断言（如实记录，不伪造通过）。')
  }

  exitCode = 0
} catch (error) {
  note(`FAIL 验收中断：${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
  exitCode = 1
} finally {
  try {
    child.kill('SIGTERM')
  } catch {
    // 已退出。
  }
  await wait(500)
  const passed = checks.filter((check) => check.pass).length
  note('')
  note(`结果：${passed}/${checks.length} PASS`)
  note(exitCode === 0 && passed === checks.length ? 'ALL_OK' : 'NOT_OK')
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`日志：${LOG_PATH}`)
  process.exitCode = exitCode
}
