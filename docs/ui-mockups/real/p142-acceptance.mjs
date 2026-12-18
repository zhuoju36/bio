/**
 * P142 真机验收：**SAP2000 `.s2k` 导入（P7.17，ADR-0053）**——35 MB 真实模型，
 * 解析 / 映射 / 整份替换 / 视口与模型树 / 错误路径。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p142-acceptance.mjs
 *
 * 样例 `samples/shantou.s2k`（35 MB，用户提供、`samples/` 已 gitignore、**不入库**）
 * 缺失时脚本打印 SKIP 并 **exit 0**——"没跑"不能伪装成"通过"。
 *
 * 覆盖（对应设计文档 §5）：
 *   ① preview 计数与样例表规模一致（5762 节点 / 17392 框架 / 8083 面行；说明：
 *     `CONNECTIVITY - AREA` 的 8152 是**物理行数**，其中 69 行是续行，实际面
 *     记录 8083 条，与 `AREA SECTION ASSIGNMENTS` 的 8083 行一致），且 < 5 s；
 *   ② apply 后 `/api/struct/state`：members 25475、截面 82 / 面截面 5 / 材料 13 /
 *     支座 48 / 荷载样式 6 / 编组 16，`/api/state` 的 derivationError 为空；
 *     撤销栈被清空（替换不是编辑，409 无可撤销）；
 *   ③ 浏览器：文件页「导入 SAP2000 (.s2k)…」→ 自动预览 → 确认导入；视口渲染
 *     新模型、模型树出现「框架 17392」「面 8083」「编组 16 个编组」；
 *   ④ 错误路径：锁定 apply 422（preview 照常）、Content-Length 超限 413、
 *     非 s2k 400；截图 p142-01…04。
 *
 * 样例 35 MB：preview / apply 各上传一次 base64（约 48 MB）。耗时记入日志
 * （本机实测解析 + 映射 + 校验 + 响应 < 5 s；25k 构件的派生约 1.5 s）。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P142_PORT ?? 5203)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p142-s2k-data'
const WORKSPACE_DIR = '/tmp/p142-s2k-workspace'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p142-verify-log.txt')
const SAMPLE = resolve(REPO, 'samples/shantou.s2k')
const WORKSPACE = 'portal-frame'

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
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 150) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面可能正在重绘 / 请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

/* ─────────────────────────── 样例缺失 → SKIP ─────────────────────────── */

if (!existsSync(SAMPLE)) {
  note(`SKIP 样例不存在：${SAMPLE}`)
  note('samples/ 已 gitignore（用户提供的 35 MB SAP2000 模型不入库）。')
  note('补跑方式：把 shantou.s2k 放到 samples/ 后重新执行本脚本（或在主仓 samples/ 里执行 cp 到本 worktree）。')
  note('本轮结论：SKIP（exit 0），不是通过也不是失败。')
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exit(0)
}

const sampleBytes = statSync(SAMPLE).size
note(`样例：${SAMPLE}（${(sampleBytes / 1024 / 1024).toFixed(1)} MB）`)

/* ─────────────────────────── HTTP 小工具 ─────────────────────────── */

async function postJson(path, body, timeoutMs = 180000) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, text, json }
}

async function getJson(path) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(180000),
  })
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, text, json }
}

/**
 * 只发请求头、故意声明一个超大的 Content-Length：服务端在读取请求体之前就
 * 按声明长度回 413。用 raw http 是为了能设置与 body 不一致的 Content-Length
 * （`fetch` 不允许）。
 */
function oversizedRequest(path, declaredLength) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: PORT,
        path,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'content-length': String(declaredLength),
        },
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          body += chunk
        })
        res.on('end', () => {
          let json = null
          try {
            json = JSON.parse(body)
          } catch {
            json = null
          }
          resolvePromise({ status: res.statusCode, text: body, json })
        })
      },
    )
    req.on('error', rejectPromise)
    req.write('{"action":"preview","file":{"name":"big.s2k","dataBase64":""}}')
    req.end()
  })
}

/* ─────────────────────────── 起服务 ─────────────────────────── */

try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：先停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}
rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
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

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (child.exitCode !== null) {
      throw new Error(`服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

/* ─────────────────────────── 浏览器小工具 ─────────────────────────── */

let browser = null
let exitCode = 0

async function shot(page, name) {
  await page.waitForTimeout(350)
  await page.screenshot({ path: resolve(HERE, name) })
  note(`截图 ${name}`)
}

async function openFileTab(page) {
  const tab = page.locator('.bio-shell-ribbon-tab[data-tab="file"]')
  await tab.waitFor({ state: 'attached', timeout: 60000 })
  await tab.first().click()
  await wait(250)
}

const badgeOf = async (page, groupKey) => {
  const row = page.locator(`[data-group-header="${groupKey}"]`).first()
  if ((await row.count()) === 0) return ''
  return (await row.locator('.bio-tree-row-badge').textContent()) ?? ''
}
const labelOf = async (page, groupKey) => {
  const row = page.locator(`[data-group-header="${groupKey}"]`).first()
  if ((await row.count()) === 0) return ''
  return (await row.locator('.bio-tree-row-label').textContent()) ?? ''
}

try {
  await waitForServer(180_000)
  note(`演示服务已启动：${BASE}`)

  /* ───────── 1. HTTP：先用浏览器同一条路径打开工作区（登记归属）───────── */
  const initialState = await getJson(`/api/state?workspace=${WORKSPACE}`)
  expect(initialState.status === 200 && initialState.json?.projectDocument !== undefined, '初始工作区 /api/state 可读')
  const opened = await postJson('/api/struct/open', {
    document: initialState.json.projectDocument,
    mode: 'editable',
    workspace: WORKSPACE,
  })
  expect(opened.status === 200 && opened.json?.ok === true, '初始工作区交给工作台打开（登记归属）')
  const beforeState = await getJson('/api/struct/state')
  const beforeDocument = beforeState.json?.document
  note(`导入前：guid=${beforeDocument?.guid} members=${String(beforeDocument?.members?.length)}`)

  /* ───────── 2. preview：计数 / 规模 / 耗时 ───────── */
  const sampleText = readFileSync(SAMPLE, 'utf8')
  const sampleBase64 = Buffer.from(sampleText, 'utf8').toString('base64')
  note(`样例 base64 长度 ${(sampleBase64.length / 1024 / 1024).toFixed(1)} MB`)

  const previewStarted = Date.now()
  const preview = await postJson(
    '/api/struct/import-s2k',
    { action: 'preview', file: { name: 'shantou.s2k', dataBase64: sampleBase64 } },
    300_000,
  )
  const previewElapsed = Date.now() - previewStarted
  note(`preview 耗时 ${previewElapsed} ms（含 48 MB 上传）`)
  expect(preview.status === 200 && preview.json?.ok === true, 'preview 返回 200', preview.text.slice(0, 200))
  const report = preview.json?.report
  expect(report !== undefined, 'preview 带 report')
  const counts = report?.counts ?? {}
  expect(counts.joints === 5762, 'preview：节点 5762', String(counts.joints))
  expect(counts.frames === 17392, 'preview：框架 17392', String(counts.frames))
  expect(
    counts.areas === 8083,
    'preview：面 8083（表头下 8152 物理行，其中 69 行续行）',
    String(counts.areas),
  )
  expect(counts.members === 25475, 'preview：构件 25475 = 17392 + 8083', String(counts.members))
  expect(counts.materials === 13, 'preview：材料 13', String(counts.materials))
  expect(counts.frameSections === 82, 'preview：框架截面 82（64 Pipe / 7 Box / 11 SD）', String(counts.frameSections))
  expect(counts.surfaceSections === 5, 'preview：面截面 5', String(counts.surfaceSections))
  expect(counts.supports === 48, 'preview：支座 48', String(counts.supports))
  expect(counts.patterns === 6, 'preview：荷载样式 6', String(counts.patterns))
  // v7 结点力锚 joint（不再要求构件端点），原先因"节点没有构件端点"被丢的
  // 结点力现在也会导入，所以只断言下限。
  expect(counts.loads >= 803, 'preview：荷载 ≥ 803（v7 锚 joint 后可能多出原先丢弃的结点力）', String(counts.loads))
  expect(counts.groups >= 16 && counts.groups <= 19, 'preview：编组 16（Joint 组若只有节点成员也会建）', String(counts.groups))
  // v7 吸附报告：源 joint 行 = 文档 joint 数 + 合并点数（有非法行时 warning 单独报告）。
  expect(
    counts.documentJoints + counts.mergedPoints === counts.joints,
    'preview：documentJoints + mergedPoints = 源 joint 行数',
    `${counts.documentJoints} + ${counts.mergedPoints} / ${counts.joints}`,
  )
  expect(report?.units === 'N, mm, C', 'preview：单位 N, mm, C', String(report?.units))
  const bbox = report?.bbox
  const extent = (axis) => Math.abs((bbox?.max?.[axis] ?? 0) - (bbox?.min?.[axis] ?? 0))
  expect(
    Math.abs(extent(0) - 262.46) < 1 && Math.abs(extent(1) - 175.21) < 1 && Math.abs(extent(2) - 45.48) < 1,
    'preview：包围盒约 262.5 × 175.2 × 45.5 m',
    `${extent(0).toFixed(2)} × ${extent(1).toFixed(2)} × ${extent(2).toFixed(2)}`,
  )
  const previewWarningCodes = new Set((report?.warnings ?? []).map((warning) => warning.code))
  expect(
    previewWarningCodes.has('surface-thickness-tiny') &&
      previewWarningCodes.has('frame-section-sd-equivalent-general') &&
      previewWarningCodes.has('taper-variation-approximated') &&
      previewWarningCodes.has('frame-load-axial') &&
      previewWarningCodes.has('frame-load-partial'),
    'preview：关键 warning 可见（薄面 / SD 等效 General / taper 近似 / 轴向荷载 / 部分长度）',
    [...previewWarningCodes].join(','),
  )
  const previewSkipCodes = new Set((report?.skipped ?? []).map((group) => group.code))
  expect(
    previewSkipCodes.has('load-case-not-imported') &&
      previewSkipCodes.has('combination-not-imported') &&
      previewSkipCodes.has('diaphragm-not-imported') &&
      previewSkipCodes.has('link-not-imported') &&
      previewSkipCodes.has('group-joint-not-imported') &&
      previewSkipCodes.has('design-data-not-imported'),
    'preview：未导入类别可见（工况 / 组合 / 隔板 / Link / Joint 组 / 设计数据）',
    [...previewSkipCodes].join(','),
  )
  expect(previewElapsed < 5000, 'preview 总耗时 < 5 s（含上传）', `${previewElapsed} ms`)
  expect(
    report?.tables?.missing?.length === 0,
    'preview：没有缺表（样例导出完整）',
    String(report?.tables?.missing?.length),
  )

  /* ───────── 3. 错误路径（在整份替换之前做，模型还是小夹具）───────── */
  // 3a. 锁定：apply 422、preview 照常
  await postJson('/api/struct/lock', { locked: true })
  const smallS2k = [
    'File C:\\models\\small.s2k was saved on 1/1/24 at 0:00:00',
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
  const smallBase64 = Buffer.from(smallS2k, 'utf8').toString('base64')
  const lockedApply = await postJson('/api/struct/import-s2k', {
    action: 'apply',
    file: { name: 'small.s2k', dataBase64: smallBase64 },
  })
  expect(
    lockedApply.status === 422 && lockedApply.json?.error?.code === 'model-locked',
    '锁定：apply → 422 model-locked',
    `${lockedApply.status} ${lockedApply.text.slice(0, 120)}`,
  )
  const lockedPreview = await postJson('/api/struct/import-s2k', {
    action: 'preview',
    file: { name: 'small.s2k', dataBase64: smallBase64 },
  })
  expect(lockedPreview.status === 200, '锁定：preview 照常 200', String(lockedPreview.status))
  const lockedState = await getJson('/api/struct/state')
  expect(
    lockedState.json?.document?.members?.length === beforeDocument?.members?.length,
    '锁定失败路径没有改文档',
    String(lockedState.json?.document?.members?.length),
  )
  await postJson('/api/struct/lock', { locked: false })

  // 3b. 超大：Content-Length 超过 64 MB 的 base64 上限 → 413
  const maxBody = Math.ceil((64 * 1024 * 1024 * 4) / 3) + 1024 * 1024
  const oversized = await oversizedRequest('/api/struct/import-s2k', maxBody + 1)
  expect(
    oversized.status === 413 && oversized.json?.error?.code === 's2k-file-too-large',
    '超大：Content-Length 超限 → 413',
    `${oversized.status} ${oversized.text.slice(0, 120)}`,
  )

  // 3c. 非 s2k → 400
  const notS2k = await postJson('/api/struct/import-s2k', {
    action: 'preview',
    file: { name: 'x.s2k', dataBase64: Buffer.from('hello world', 'utf8').toString('base64') },
  })
  expect(
    notS2k.status === 400 && notS2k.json?.error?.code === 's2k-not-s2k',
    '非 s2k：400 s2k-not-s2k',
    `${notS2k.status} ${notS2k.text.slice(0, 120)}`,
  )

  /* ───────── 4. apply：整份替换 + 读回摘要 ───────── */
  const applyStarted = Date.now()
  const applied = await postJson(
    '/api/struct/import-s2k',
    { action: 'apply', file: { name: 'shantou.s2k', dataBase64: sampleBase64 } },
    300_000,
  )
  const applyElapsed = Date.now() - applyStarted
  note(`apply 耗时 ${applyElapsed} ms（含 48 MB 上传 + 解析 / 映射 / 校验 / 打开）`)
  expect(applied.status === 200 && applied.json?.ok === true, 'apply 返回 200', applied.text.slice(0, 200))
  expect(applied.json?.applied?.members === 25475, 'apply：读回构件 25475', String(applied.json?.applied?.members))
  expect(
    applied.json?.applied?.membersBefore === beforeDocument?.members?.length,
    'apply：返回替换前构件数',
    String(applied.json?.applied?.membersBefore),
  )
  expect(applied.json?.applied?.guid !== beforeDocument?.guid, 'apply：新文档 guid 与旧文档不同')
  expect(
    applied.json?.applied?.joints === counts.documentJoints,
    'apply：读回 joint 数 = preview.documentJoints',
    `${applied.json?.applied?.joints} / ${counts.documentJoints}`,
  )
  expect(
    applied.json?.applied?.jointsBefore === beforeDocument?.joints?.length,
    'apply：返回替换前 joint 数',
    `${applied.json?.applied?.jointsBefore} / ${beforeDocument?.joints?.length}`,
  )
  expect(applied.json?.session?.undo === 'one-step', 'apply：session.undo = one-step（替换记一步撤销）')
  expect(applied.json?.session?.history === 'kept', 'apply：旧文档撤销历史保留（可 Ctrl+Z 回导入前）')
  expect(applyElapsed < 60000, 'apply 在 60 s 内完成', `${applyElapsed} ms`)

  const afterState = await getJson('/api/struct/state')
  const afterDocument = afterState.json?.document
  expect(afterState.status === 200 && afterDocument !== undefined, '/api/struct/state 可读')
  expect(afterDocument?.members?.length === 25475, '读回：members 25475', String(afterDocument?.members?.length))
  expect(afterDocument?.frameSections?.length === 82, '读回：框架截面 82', String(afterDocument?.frameSections?.length))
  expect(afterDocument?.surfaceSections?.length === 5, '读回：面截面 5', String(afterDocument?.surfaceSections?.length))
  expect(afterDocument?.materials?.length === 13, '读回：材料 13', String(afterDocument?.materials?.length))
  expect(afterDocument?.supports?.length === 48, '读回：支座 48', String(afterDocument?.supports?.length))
  expect(afterDocument?.patterns?.length === 6, '读回：荷载样式 6', String(afterDocument?.patterns?.length))
  expect(afterDocument?.groups?.length === 16, '读回：编组 16', String(afterDocument?.groups?.length))
  expect(afterDocument?.nextId === 25476, '读回：nextId 25476', String(afterDocument?.nextId))
  const frames = afterDocument?.members?.filter((member) => member.kind === 'frame').length
  const surfaces = afterDocument?.members?.filter((member) => member.kind === 'surface').length
  expect(frames === 17392 && surfaces === 8083, '读回：框架 17392 / 面 8083', `${frames} / ${surfaces}`)
  const taperMembers = afterDocument?.members?.filter((member) => member.taper !== undefined).length
  expect(taperMembers > 0, '读回：存在 Nonprismatic 构件的 taper', String(taperMembers))
  const releasedMembers = afterDocument?.members?.filter((member) => member.releases !== undefined).length
  expect(releasedMembers === 266, '读回：266 根构件带端部释放', String(releasedMembers))
  const betaMembers = afterDocument?.members?.filter((member) => member.beta !== undefined).length
  expect(betaMembers === 73, '读回：73 根构件带 beta', String(betaMembers))

  const uiState = await getJson(`/api/state?workspace=${WORKSPACE}`)
  expect(
    uiState.json?.projectDocument?.members?.length === 25475,
    '/api/state：projectDocument 已是导入后的模型',
    String(uiState.json?.projectDocument?.members?.length),
  )
  expect(
    uiState.json?.derivationError === undefined || uiState.json?.derivationError === null,
    '/api/state：没有 derivationError',
    String(uiState.json?.derivationError ?? ''),
  )

  // 一步撤销：整份替换也记一步，Ctrl+Z 回到导入前的文档（joints / nextJointId 全量恢复）。
  const undoAfter = await postJson('/api/struct/undo', {})
  expect(
    undoAfter.status === 200 && undoAfter.json?.ok === true,
    '撤销：替换后一步回到导入前（200）',
    `${undoAfter.status} ${undoAfter.text.slice(0, 160)}`,
  )
  const restoredState = await getJson(`/api/state?workspace=${WORKSPACE}`)
  expect(
    restoredState.json?.projectDocument?.members?.length === beforeDocument?.members?.length,
    '撤销：文档回到导入前的构件数',
    `${restoredState.json?.projectDocument?.members?.length} / ${beforeDocument?.members?.length}`,
  )
  expect(
    restoredState.json?.projectDocument?.nextJointId === beforeDocument?.nextJointId,
    '撤销：nextJointId 全量恢复（v7 快照）',
    `${restoredState.json?.projectDocument?.nextJointId} / ${beforeDocument?.nextJointId}`,
  )
  // 重做回导入结果，后续浏览器步骤仍看导入后的模型。
  const redoAfter = await postJson('/api/struct/redo', {})
  expect(
    redoAfter.status === 200 && redoAfter.json?.ok === true,
    '重做：回到导入结果（200）',
    `${redoAfter.status} ${redoAfter.text.slice(0, 160)}`,
  )

  /* ───────── 5. 浏览器：对话框 → 预览 → 确认导入 → 视口 / 树 ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1100 } })
  const page = await context.newPage()
  const consoleErrors = []
  const failedResponses = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().includes('/favicon')) {
      failedResponses.push(`${response.status()} ${response.request().method()} ${response.url()}`)
    }
  })
  page.on('dialog', (dialog) => {
    void dialog.accept()
  })

  const raf2 = () =>
    page.evaluate(
      () =>
        new Promise((resolveFrame) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))
        }),
    )

  const stateLoaded = page.waitForResponse(
    (response) => response.url().includes('/api/state') && response.status() === 200,
    { timeout: 180_000 },
  )
  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await stateLoaded
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 180_000 })
  await wait(2000)

  await openFileTab(page)
  const command = page.locator('[data-command="struct.file.import-s2k"]')
  await command.waitFor({ state: 'attached', timeout: 60_000 })
  expect((await command.count()) === 1, '文件页出现「导入 SAP2000 (.s2k)…」命令')
  await command.click()
  await wait(500)

  const dialog = page.locator('.bio-dialog[data-dialog-id="struct-workbench.s2k-import"]')
  const root = dialog.locator('.bio-s2k-dialog')
  await root.waitFor({ state: 'visible', timeout: 60_000 })
  expect((await root.count()) === 1, 'SAP2000 导入对话框已打开')
  expect(
    /整份替换/.test(await dialog.locator('[data-role="s2k-replace-warning"]').textContent()),
    '对话框常驻「整份替换当前模型」警告',
  )
  const fileInput = dialog.locator('input[data-role="s2k-file"]')
  expect((await fileInput.count()) === 1, '对话框内有 .s2k 文件选择器')
  await fileInput.setInputFiles(SAMPLE)
  await waitUntil(
    async () => /节点 5762/.test(await dialog.locator('[data-role="s2k-report"]').textContent()),
    '对话框自动预览完成',
    300_000,
  )
  const dialogReport = await dialog.locator('[data-role="s2k-report"]').textContent()
  expect(/节点 5762/.test(dialogReport), '对话框预览：节点 5762')
  expect(/框架 17392/.test(dialogReport), '对话框预览：框架 17392')
  expect(/面 8083/.test(dialogReport), '对话框预览：面 8083')
  expect(/材料 13/.test(dialogReport), '对话框预览：材料 13')
  expect(/支座 48/.test(dialogReport), '对话框预览：支座 48')
  expect(/编组 16/.test(dialogReport), '对话框预览：编组 16')
  expect(/N, mm, C/.test(dialogReport), '对话框预览：单位 N, mm, C')
  expect(/警告（\d+）/.test(dialogReport), '对话框预览：警告可展开')
  expect(/未导入的数据（\d+ 类）/.test(dialogReport), '对话框预览：未导入类别可展开')
  const confirmButton = dialog.locator('[data-s2k-action="s2k-confirm"]')
  expect((await confirmButton.isDisabled()) === false, '预览后「确认导入」可用')
  await shot(page, 'p142-01-s2k-preview.png')

  await confirmButton.click()
  await waitUntil(async () => (await root.count()) === 0, '导入后对话框关闭', 300_000)
  await wait(2000)

  // 模型树：框架 / 面 / 支座 / 编组 的计数徽标。
  await waitUntil(async () => (await badgeOf(page, 'members')) === '17392', '树出现框架 17392', 240_000, 300)
  expect((await badgeOf(page, 'members')) === '17392', '模型树「框架」组 17392', await badgeOf(page, 'members'))
  expect((await badgeOf(page, 'slabs')) === '8083', '模型树「面」组 8083', await badgeOf(page, 'slabs'))
  expect((await badgeOf(page, 'supports')) === '48', '模型树「支座」组 48', await badgeOf(page, 'supports'))
  expect(
    /16 个编组/.test(await badgeOf(page, 'groups')),
    '模型树「编组」组 16 个编组',
    await badgeOf(page, 'groups'),
  )
  // 视口渲染：HUD 不再显示加载中，canvas 存在。
  await page.waitForFunction(
    () => {
      const hud = document.querySelector('.bio-viewport-hud')
      return hud !== null && !hud.textContent.includes('正在加载模型')
    },
    null,
    { timeout: 240_000, polling: 200 },
  )
  await raf2()
  await wait(1200)
  const canvasCount = await page.locator('canvas').count()
  expect(canvasCount > 0, '视口 canvas 已渲染', String(canvasCount))
  const hudText = await page.locator('.bio-viewport-hud').first().textContent()
  note(`视口 HUD：${(hudText ?? '').trim().slice(0, 120)}`)
  await shot(page, 'p142-02-s2k-model.png')

  // 左栏树（框架 / 面 / 支座 / 编组 计数）单独截图，作为 ③ 的证据。
  // 先等视口稳定：导入后的第二次派生 / SSE 刷新可能还在跑，别把
  // "正在加载模型" 拍进证据图。
  await waitUntil(
    async () => {
      const text = await page.locator('.bio-viewport-hud').first().textContent()
      return typeof text === 'string' && !text.includes('正在加载模型')
    },
    '视口稳定（树截图前）',
    120_000,
    300,
  )
  await wait(800)
  // 25k 构件的树会在导入后的 SSE/派生刷新里多次重挂，截图元素可能中途被替换。
  // 重试取最新节点，避免把"元素 detach"当成验收失败（计数断言在上面已通过）。
  let treeShot = false
  for (let attempt = 0; attempt < 4 && !treeShot; attempt++) {
    try {
      const tree = page.locator('[data-tree-scroll="1"]').first()
      await tree.waitFor({ state: 'visible', timeout: 15_000 })
      await tree.screenshot({ path: resolve(HERE, 'p142-03-s2k-tree.png'), timeout: 30_000 })
      treeShot = true
    } catch {
      await wait(1000)
    }
  }
  expect(treeShot, '模型树截图成功（重挂重试）')
  note('截图 p142-03-s2k-tree.png（左栏模型树计数）')

  // 锁定态：命令仍可打开（预览可用），确认禁用并说明。
  // 走**生产路径**（模型页「锁定模型」命令），而不是裸 fetch：客户端 store 的
  // `locked` 镜像由命令更新；裸 fetch 只改服务端，对话框可能读到旧值（竞态）。
  await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').first().click()
  const lockCommand = page.locator('[data-command="struct.model.toggle-lock"]')
  await lockCommand.waitFor({ state: 'attached', timeout: 60_000 })
  await lockCommand.click()
  // P7.14：锁定项已从功能区搬到状态栏，文案为「🔒 模型已锁定」（tone=error）；
  // 选择器仍按 data-command 命中（状态栏项保留该属性）。
  await waitUntil(
    async () => /已锁定/.test((await lockCommand.innerText()).trim()),
    'UI 锁定生效（状态栏项显示「已锁定」）',
    30_000,
  )
  note('UI 锁定生效（状态栏项显示「已锁定」）')
  await openFileTab(page)
  await command.click()
  const lockedDialog = page.locator('.bio-dialog[data-dialog-id="struct-workbench.s2k-import"]')
  const lockedRoot = lockedDialog.locator('.bio-s2k-dialog')
  await lockedRoot.waitFor({ state: 'visible', timeout: 60_000 })
  await wait(400)
  const lockedNotice = await lockedDialog.locator('[data-role="s2k-locked"]').textContent()
  expect(
    /已锁定/.test(lockedNotice) && (await lockedDialog.locator('[data-role="s2k-locked"]').isVisible()),
    '锁定态：对话框说明模型已锁定（预览后仍可见）',
    (lockedNotice ?? '').trim().slice(0, 120),
  )
  expect(
    (await lockedDialog.locator('[data-s2k-action="s2k-confirm"]').isDisabled()) === true,
    '锁定态：「确认导入」禁用',
  )
  await fileInput.setInputFiles(SAMPLE)
  await waitUntil(
    async () => /节点 5762/.test(await lockedDialog.locator('[data-role="s2k-report"]').textContent()),
    '锁定态仍可预览',
    300_000,
  )
  expect(
    (await lockedDialog.locator('[data-s2k-action="s2k-confirm"]').isDisabled()) === true,
    '锁定态：预览后「确认导入」仍禁用',
  )
  expect(
    (await lockedDialog.locator('[data-role="s2k-locked"]').isVisible()) === true,
    "锁定态：预览后锁定说明仍可见（不被 showError(\"\") 清掉）",
  )
  await shot(page, 'p142-04-s2k-locked.png')
  await lockedDialog.locator('[data-s2k-action="s2k-cancel"]').click()
  await lockedRoot.waitFor({ state: 'detached', timeout: 30_000 })
  // 收尾解锁（同一条命令）。
  await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').first().click()
  await lockCommand.click()
  await waitUntil(
    async () => /锁定模型/.test((await lockCommand.innerText()).trim()) && !/已锁定/.test(await lockCommand.innerText()),
    'UI 解锁生效（状态栏项变回「锁定模型」）',
    30_000,
  )

  /* ───────── 6. 收尾：控制台 / 失败响应 / 文档仍完整 ───────── */
  const finalState = await getJson('/api/struct/state')
  expect(
    finalState.json?.document?.members?.length === 25475,
    '流程结束后文档仍是导入的 25475 构件',
    String(finalState.json?.document?.members?.length),
  )
  const unexpectedConsole = consoleErrors.filter(
    (line) => !line.includes('favicon') && !line.includes('Download the React DevTools'),
  )
  expect(unexpectedConsole.length === 0, '浏览器控制台 0 非预期 error', unexpectedConsole.slice(0, 3).join(' | '))
  expect(failedResponses.length === 0, '页面无意外 4xx/5xx', failedResponses.slice(0, 3).join(' | '))

  note(`服务端日志末尾：\n${serverLines.slice(-8).join('\n')}`)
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
    child.kill('SIGTERM')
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
