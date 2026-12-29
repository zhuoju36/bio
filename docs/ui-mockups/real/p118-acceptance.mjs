/**
 * P118 真机验收：**P6.2 面导入（HATCH / 3DFACE / 闭合多段线 → 三角面 / 四角面）**
 * ——预览 → 导入 → 面构件数 / 类型 / 面积 → 求解 → 与**手建等价面**数值对拍。
 *
 * 用法（仓库根目录；默认端口 **5195**，避开 5150–5194 的并行任务）：
 *
 *   node docs/ui-mockups/real/p118-acceptance.mjs
 *
 * 脚本自起服务（隔离 `/tmp/p118-surface-*`），用 `draft_io.write_dxf` 生成
 * **米**单位（`$INSUNITS = 6`）的 DXF 夹具：
 *
 *  - `FILL4`：HATCH 单环 4 点（4×3 m @ z=1.2）→ 四角面（面积 12 m²）
 *  - `FILLN`：HATCH 单环 6 点 L 形（面积 24 m²）→ **三角化** 4 个三角形
 *  - `FACE3`：3DFACE 3 点（4×3 直角三角 @ z=1.2）→ 三角面（面积 6 m²）
 *  - `POLY`：闭合多段线 4 点（4×3 m @ z=0）→ 四角面（面积 12 m²）
 *  - `HOLE`：HATCH 双环（外环 + 岛）→ **整图元跳过**（带洞区域归 P6.3）
 *  - `BEAM`：一根线（作为求解时的悬臂，提供可加载的自由端）
 *
 * 逐项 PASS/FAIL 共 50+ 条，覆盖：
 *
 *  1. 预览计数（面 7 = 三角 5 + 四角 2、三角化 4、跳过 1）与按层统计；
 *  2. 真实 Z（3DFACE / HATCH 的 z=1.2 m）× `$INSUNITS` 预填（图纸 m）；
 *  3. 导入写面：corners 3/4、锚点 points=[corners[0], corners[2]]、
 *     面积 / 标高逐块核对（三角化 L 形面积和 = 24 m²）；
 *  4. 带洞 HATCH 整图元 skipped 且原因指向 P6.3（不静默只取外环）；
 *  5. 一次撤销（面 + 框架共用一步）；
 *  6. 求解：三角面 / 四角面进入 IR，位移非零、无矩阵奇异；
 *  7. **数值对拍**：同一份几何由脚本**手写**成文档（不经过导入）→ 求解，
 *     两份结果的位移逐分量相等（容差 1e-9 相对）；
 *  8. 真浏览器：导入对话框（目标含「面」、单位由 `$INSUNITS` 预填、预览显示
 *     面计数）→ 确认导入 → 模型树「面7」与行标签 `shell3 · 3 点` →
 *     构件表「单元」列 `shell3 · 3` / `shell4 · 4` → 求解结果表；
 *  9. 浏览器控制台 0 非预期 error、页面无意外 4xx/5xx。
 *
 * 截图：`p118-01-dxf-face-mapping.png` … `p118-05-solved-results.png`；
 * 日志：`p118-verify-log.txt`。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P118_PORT ?? 5195)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p118-surface-data'
const WORKSPACE_DIR = '/tmp/p118-surface-workspace'
const LOG_PATH = resolve(HERE, 'p118-verify-log.txt')
// 工作区 id 必须是演示服务认识的夹具（`buildWorkspace` 只认 DEFINITIONS 里的 id）：
// `/api/state?workspace=` 对未知 id 回 400。portal-frame 是既有 4 构件夹具，
// 我们打开自己的文档进去（`/api/struct/open` 以文档为准）。
const WORKSPACE = 'portal-frame'
// 手建等价面的求解在**同一工作区**顺序进行：`/api/solve?workspace=` 只认夹具 id，
// 换一个工作区会让手建文档被那张夹具的文档替代（dofs 都变了），对拍就没有意义了。
const HAND_WORKSPACE = WORKSPACE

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
const wait = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 150) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面可能正在重绘
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

/* ─────────────────────────── DXF 夹具 ─────────────────────────── */

const require = createRequire(import.meta.url)

/**
 * 生成**米**单位（`$INSUNITS = 6`）的 DXF 夹具，包含 P6.2 的三种面来源。
 *
 * 坐标全部用米（4 m × 3 m 这种工程尺度），这样面积可以与角点直接对拍；
 * 真实 Z 用 1.2 m，验证"HATCH / 3DFACE 的 z 不被丢掉"。
 */
function buildFixture() {
  const draftIo = require(DRAFT_MODULE)
  const entities = [
    // HATCH 单环 4 点 → 四角面（12 m²，z = 1.2 m）
    {
      kind: 'hatch',
      layer: 'FILL4',
      loops: [
        [
          [0, 0, 1.2],
          [4, 0, 1.2],
          [4, 3, 1.2],
          [0, 3, 1.2],
        ],
      ],
    },
    // HATCH 单环 6 点 L 形 → 三角化 4 个三角形（面积 24 m²，z = 0）
    {
      kind: 'hatch',
      layer: 'FILLN',
      loops: [
        [
          [0, 0, 0],
          [6, 0, 0],
          [6, 2, 0],
          [3, 2, 0],
          [3, 6, 0],
          [0, 6, 0],
        ],
      ],
    },
    // 3DFACE 3 点 → 三角面（6 m²，z = 1.2 m）
    {
      kind: 'face3d',
      layer: 'FACE3',
      points3d: [0, 0, 1.2, 4, 0, 1.2, 0, 3, 1.2],
    },
    // 闭合多段线 4 点 → 四角面（12 m²，z = 0）
    {
      kind: 'polyline',
      layer: 'POLY',
      points: [0, 0, 4, 0, 4, 3, 0, 3],
      closed: true,
    },
    // HATCH 双环（外环 + 岛）→ 整图元跳过（带洞区域归 P6.3）
    {
      kind: 'hatch',
      layer: 'HOLE',
      loops: [
        [
          [10, 0, 0],
          [16, 0, 0],
          [16, 6, 0],
          [10, 6, 0],
        ],
        [
          [12, 2, 0],
          [14, 2, 0],
          [14, 4, 0],
          [12, 4, 0],
        ],
      ],
    },
    // 一根梁：求解时的悬臂（i 端在 (−6,0,0)，j 端与 POLY 的角点 (0,0,0) 重合）
    { kind: 'line', layer: 'BEAM', points: [-6, 0, 0, 0] },
  ]
  const bytes = draftIo.write_dxf(
    JSON.stringify({
      layers: ['0', 'FILL4', 'FILLN', 'FACE3', 'POLY', 'HOLE', 'BEAM'],
      entities,
      insunits: 6,
    }),
  )
  return { bytes: Buffer.from(bytes), entities: entities.length }
}

/* ─────────────────────────── 演示服务 ─────────────────────────── */

let serverLines = []
const children = []

function startServer({ port, dataDir, workspaceDir }) {
  const env = {
    ...process.env,
    PORT: String(port),
    BIO_DATA_DIR: dataDir,
    BIO_WORKSPACE_DIR: workspaceDir,
    BIO_PROFILE: 'struct',
    FEMRS_MODULE,
    DXF_MODULE: DRAFT_MODULE,
    DRAFT_MODULE,
  }
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(proc)
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(line)
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(`[stderr] ${line}`)
  })
  return proc
}

async function stopServer(proc) {
  if (proc === null || proc === undefined || proc.exitCode !== null) return
  proc.kill('SIGTERM')
  const exited = await Promise.race([
    new Promise((resolvePromise) => proc.once('exit', () => resolvePromise(true))),
    wait(8000).then(() => false),
  ])
  if (!exited) {
    proc.kill('SIGKILL')
    await new Promise((resolvePromise) => proc.once('exit', resolvePromise))
  }
}

async function api(path, options = {}, port = PORT) {
  const response = await fetch(`http://127.0.0.1:${port}/${path}`, {
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    ...options,
  })
  const text = await response.text()
  let body = null
  try {
    body = text === '' ? null : JSON.parse(text)
  } catch {
    body = null
  }
  return { status: response.status, body }
}

/* ─────────────────────────── 浏览器辅助 ─────────────────────────── */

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

/** 三角形 / 四角面的面积（叉积一半的三角求和；四角面拆两半）。 */
function polygonArea(corners) {
  let total = 0
  for (let index = 1; index + 1 < corners.length; index += 1) {
    const a = corners[0]
    const b = corners[index]
    const c = corners[index + 1]
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
    const nx = ab[1] * ac[2] - ab[2] * ac[1]
    const ny = ab[2] * ac[0] - ab[0] * ac[2]
    const nz = ab[0] * ac[1] - ab[1] * ac[0]
    total += Math.hypot(nx, ny, nz) / 2
  }
  return total
}

/* ───────────────────────────── 主流程 ───────────────────────────── */

let browser = null
let exitCode = 0

try {
  // 端口占用预检：抢到别人的实例会让整轮验收失真。
  try {
    const probe = await fetch(BASE, { signal: AbortSignal.timeout(1000) })
    if (probe.ok) throw new Error(`端口已被占用：${BASE}`)
  } catch (error) {
    if (error instanceof Error && error.message.includes('已被占用')) throw error
  }

  for (const directory of [DATA_DIR, WORKSPACE_DIR]) {
    rmSync(directory, { recursive: true, force: true })
    mkdirSync(directory, { recursive: true })
  }

  const fixture = buildFixture()
  const base64 = fixture.bytes.toString('base64')
  note(`夹具：${fixture.entities} 个图元，${fixture.bytes.length} 字节（米单位，$INSUNITS=6，draft_io.write_dxf 生成）`)
  expect(fixture.bytes.length > 500, 'DXF 夹具已由 draft_io.write_dxf 生成', `${fixture.bytes.length} B`)

  const mainServer = startServer({ port: PORT, dataDir: DATA_DIR, workspaceDir: WORKSPACE_DIR })
  await waitUntil(async () => {
    try {
      const response = await fetch(`${BASE}api/profile`, { signal: AbortSignal.timeout(2000) })
      return response.ok
    } catch {
      return false
    }
  }, '演示服务就绪', 180000)
  note(`演示服务就绪 ${BASE}`)

  // ── 0. 准备文档：空模型 + 一个面截面 + 一条恒载工况 ─────────────
  const stateProbe = await api(`api/state?workspace=${WORKSPACE}`)
  expect(stateProbe.status === 200, 'GET /api/state 200', String(stateProbe.status))
  const baseDocument = stateProbe.body?.projectDocument
  expect(
    Array.isArray(baseDocument?.frameSections) && Array.isArray(baseDocument?.materials),
    '基准文档带截面 / 材料定义（导入只给引用 id，不编尺寸）',
  )
  const materialId = baseDocument.materials[0].id
  const frameSectionId = baseDocument.frameSections[0].id
  /**
   * 文档里当前最大的实体 id。
   *
   * 校验器要求 `nextId > 所有实体 id`（"计数器只增不减"）。我们往文档里加一个面截面、
   * 一条荷载样式，所以新 id 必须接在**现有最大值之后**，而不是接在 `nextId` 上
   * （夹具的 nextId 只覆盖构件，样式 / 工况的 id 可能更大）。
   */
  /**
   * v7 文档 → 断言用只读视图：把 `members[].joints` 解析回 `corners / points`。
   *
   * `/api/state.projectDocument` 在 P21 之后是 **v7**（joints 一等实体）；本脚本
   * 仍按 v6 的几何字段断言，所以在脚本边界补一次投影。这是验收脚本的展示层，
   * 不写回文档、也不代表产品路径。
   */
  const withV6Geometry = (document) => {
    if (document === undefined) return document
    const jointById = new Map((document.joints ?? []).map((joint) => [joint.id, joint.coords]))
    const members = (document.members ?? []).map((member) => {
      const corners = (member.joints ?? []).map((id) => jointById.get(id)).filter(Boolean)
      if (member.kind === 'surface') {
        return { ...member, corners, points: [corners[0], corners[2]] }
      }
      return { ...member, points: [corners[0], corners[corners.length - 1]] }
    })
    return { ...document, members }
  }
  const maxEntityIdOf = (document) => {
    const collections = [
      'members',
      'links',
      'frameSections',
      'surfaceSections',
      'materials',
      'groups',
      'supports',
      'patterns',
      'loadCases',
      'loadCombinations',
      'timeFunctions',
      'massSources',
    ]
    let max = 0
    for (const key of collections) {
      for (const entity of document[key] ?? []) {
        if (typeof entity?.id === 'number' && entity.id > max) max = entity.id
      }
    }
    return max
  }
  const baseMaxId = maxEntityIdOf(baseDocument)
  const SLAB_SECTION_ID = baseMaxId + 1
  const PATTERN_ID = baseMaxId + 2
  /** 空模型 + 面截面：面构件需要 `params.thickness`（壳厚），梁要真正的框架截面。 */
  const preparedDocument = {
    ...baseDocument,
    members: [],
    links: [],
    supports: [],
    groups: [],
    nextId: PATTERN_ID + 1,
    frameSections: [...baseDocument.frameSections],
    // 面截面是独立集合（ADR-0045）：只有厚度，没有 kind / shape。
    surfaceSections: [{ id: SLAB_SECTION_ID, name: '板 t=200', params: { thickness: 0.2 } }],
    patterns: [{ id: PATTERN_ID, name: '恒载', kind: 'dead', loads: [] }],
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        loads: [{ pattern: '恒载', factor: 1 }],
      },
    ],
    loadCombinations: [],
  }
  delete preparedDocument.documentStages
  const opened = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: preparedDocument, workspace: WORKSPACE }),
  })
  expect(
    opened.status === 200 && opened.body?.ok === true,
    'POST /api/struct/open 打开空模型 + 面截面',
    JSON.stringify(opened.body).slice(0, 500),
  )
  if (opened.status !== 200) throw new Error(`open 失败：${JSON.stringify(opened.body).slice(0, 800)}`)
  const docRules = (patch = {}) => ({
    snapTolerance: 0.001,
    arcSegments: 16,
    layers: {
      FILL4: { target: 'surface', sectionId: SLAB_SECTION_ID, materialId },
      FILLN: { target: 'surface', sectionId: SLAB_SECTION_ID, materialId },
      FACE3: { target: 'surface', sectionId: SLAB_SECTION_ID, materialId },
      POLY: { target: 'surface', sectionId: SLAB_SECTION_ID, materialId },
      HOLE: { target: 'surface', sectionId: SLAB_SECTION_ID, materialId },
      BEAM: { target: 'frame', sectionId: frameSectionId, materialId },
      ...patch,
    },
  })
  const envelope = (action, rules) =>
    JSON.stringify({
      action,
      file: { name: 'p118-faces.dxf', dataBase64: base64 },
      rules,
    })

  // ── 1. 预览：面计数 / 三角化 / 带洞跳过 / 单位预填 ─────────────
  // 刻意**不给 units**：图纸写了 $INSUNITS=6（米），服务端应据此预填 m。
  const preview = await api('api/struct/import-dxf', {
    method: 'POST',
    body: envelope('preview', docRules()),
  })
  expect(preview.status === 200, 'preview 200（未给 units，靠 $INSUNITS 预填）', String(preview.status))
  if (preview.status !== 200) throw new Error(preview.body?.error?.message ?? 'preview 失败')
  const report = preview.body.report
  expect(report.faces === 7, '预览：面 7（1 四角 + 4 三角化 + 1 3DFACE 三角 + 1 闭合多段线四角）', String(report.faces))
  expect(report.triangles === 5, '预览：三角面 5（4 个三角化 + 1 个 3DFACE）', String(report.triangles))
  expect(report.quads === 2, '预览：四角面 2（HATCH 单环 4 点 + 闭合多段线）', String(report.quads))
  expect(report.triangulated === 4, '预览：三角化 4（6 点 L 形 → 4 个三角形）', String(report.triangulated))
  expect(report.frames === 1, '预览：框架 1（BEAM 层一条线）', String(report.frames))
  expect(report.links === 0, '预览：连接 0')
  expect(report.skippedTotal === 1, '预览：跳过 1（带洞 HATCH）', String(report.skippedTotal))
  expect(report.units === 'm', '预览：单位由 $INSUNITS=6 预填为 m', String(report.units))
  expect(
    Array.isArray(report.notes) && report.notes.some((entry) => entry.includes('$INSUNITS')),
    '预览：notes 说明单位来自图纸变量',
  )
  const holeGroup = (report.skipped ?? []).find((group) => group.code === 'hatch-holes-unsupported')
  expect(
    holeGroup !== undefined && holeGroup.count === 1 && /P6\.3/.test(holeGroup.reason),
    '预览：带洞 HATCH 分类为 hatch-holes-unsupported 且原因指向 P6.3',
    JSON.stringify(holeGroup ?? null),
  )
  const layerOf = (name) => (report.layers ?? []).find((layer) => layer.name === name)
  expect(layerOf('FILLN')?.faces === 4 && layerOf('FILLN')?.triangulated === 4, '按层：FILLN 4 面 / 全部三角化')
  expect(layerOf('FILL4')?.faces === 1 && layerOf('FILL4')?.quads === 1, '按层：FILL4 1 四角面')
  expect(layerOf('FACE3')?.triangles === 1, '按层：FACE3 1 三角面')
  expect(layerOf('POLY')?.quads === 1, '按层：POLY 1 四角面（闭合多段线）')
  const afterPreview = await api(`api/state?workspace=${WORKSPACE}`)
  expect(
    (afterPreview.body?.projectDocument?.members ?? []).length === 0,
    'preview 只算不写（文档仍空）',
  )

  // ── 2. 导入：面写进文档，几何 / 面积 / 标高逐块核对 ─────────────
  const apply = await api('api/struct/import-dxf', {
    method: 'POST',
    body: envelope('apply', docRules()),
  })
  expect(apply.status === 200, 'apply 200', String(apply.status))
  if (apply.status !== 200) throw new Error(apply.body?.error?.message ?? 'apply 失败')
  expect(apply.body.applied?.faces === 7, '写入：7 块面', String(apply.body.applied?.faces))
  expect(
    apply.body.applied?.faceIds?.length === 7,
    '写入：面构件 id 全部预分配并回传（7 个）',
    String(apply.body.applied?.faceIds?.length),
  )
  const afterApply = await api(`api/state?workspace=${WORKSPACE}`)
  const document = withV6Geometry(afterApply.body.projectDocument)
  const surfaces = document.members.filter((member) => member.kind === 'surface')
  const frames = document.members.filter((member) => member.kind === 'frame')
  expect(surfaces.length === 7, '文档：7 块面构件', String(surfaces.length))
  expect(frames.length === 1, '文档：1 根框架', String(frames.length))
  expect(
    surfaces.every((member) => member.corners.length === 3 || member.corners.length === 4),
    '文档：每块面 3 或 4 个角点',
  )
  expect(
    surfaces.every(
      (member) =>
        member.points.length === 2 &&
        member.points[0].every((value, index) => Math.abs(value - member.corners[0][index]) < 1e-12) &&
        member.points[1].every((value, index) => Math.abs(value - member.corners[2][index]) < 1e-12),
    ),
    '文档：面的锚点 points = [corners[0], corners[2]]（三角面即首末点）',
  )
  expect(
    surfaces.every((member) => member.sectionId === SLAB_SECTION_ID && member.materialId === materialId),
    '文档：面按图层规则引用文档已有的面截面 / 材料（不猜）',
  )
  expect(
    surfaces.every((member) => member.surface === undefined),
    '文档：surface.behavior 不写（缺省 shell 已是 3 点 → shell3 / 4 点 → shell4）',
  )
  const byName = (name) => surfaces.find((member) => member.name === name)
  const fill4 = byName('FILL4-S1')
  expect(fill4 !== undefined && fill4.corners.length === 4, 'FILL4（HATCH 单环 4 点）→ 四角面')
  expect(
    fill4 !== undefined && Math.abs(polygonArea(fill4.corners) - 12) < 1e-9,
    'FILL4 面积 = 12 m²',
    String(fill4 === undefined ? 'missing' : polygonArea(fill4.corners)),
  )
  expect(
    fill4 !== undefined && Math.abs(fill4.corners[0][2] - 1.2) < 1e-12,
    'FILL4 真实 Z = 1.2 m（HATCH 的 elevation 没有被丢掉）',
    String(fill4?.corners?.[0]?.[2]),
  )
  const face3 = byName('FACE3-S1')
  expect(face3 !== undefined && face3.corners.length === 3, 'FACE3（3DFACE 3 点）→ 三角面')
  expect(
    face3 !== undefined && Math.abs(polygonArea(face3.corners) - 6) < 1e-9,
    'FACE3 面积 = 6 m²',
    String(face3 === undefined ? 'missing' : polygonArea(face3.corners)),
  )
  expect(
    face3 !== undefined && Math.abs(face3.corners[0][2] - 1.2) < 1e-12,
    'FACE3 真实 Z = 1.2 m（逐点保留）',
  )
  const poly = byName('POLY-S1')
  expect(poly !== undefined && poly.corners.length === 4, 'POLY（闭合多段线 4 点）→ 四角面')
  expect(
    poly !== undefined && Math.abs(polygonArea(poly.corners) - 12) < 1e-9,
    'POLY 面积 = 12 m²',
  )
  const fillnFaces = surfaces.filter((member) => member.name.startsWith('FILLN-'))
  expect(fillnFaces.length === 4, 'FILLN（6 点 L 形）→ 4 个三角形', String(fillnFaces.length))
  expect(
    fillnFaces.every((member) => member.corners.length === 3),
    'FILLN 的 4 块面全部是三角面',
  )
  const fillnArea = fillnFaces.reduce((total, member) => total + polygonArea(member.corners), 0)
  expect(
    Math.abs(fillnArea - 24) < 1e-9,
    'FILLN 三角化面积和 = 原多边形 24 m²',
    String(fillnArea),
  )
  expect(
    !afterApply.body.projectDocument.members.some((member) => member.name?.startsWith('HOLE-')),
    '带洞 HATCH 没有生成任何面构件（整图元跳过，不静默只取外环）',
  )

  // 面与框架共用一步撤销。
  const undo = await api('api/struct/undo', { method: 'POST', body: '{}' })
  expect(undo.status === 200 && undo.body?.members === 0, '一步撤销把面 + 框架全部回退', String(undo.body?.members))
  const afterUndo = await api(`api/state?workspace=${WORKSPACE}`)
  expect((afterUndo.body?.projectDocument?.members ?? []).length === 0, '撤销后文档回到空模型')
  // 撤销点是 v7 快照：joints / nextJointId 也全量恢复（不是重新迁移出来的等价文档）。
  const restored = afterUndo.body?.projectDocument
  expect(
    Array.isArray(restored?.joints) && restored?.nextJointId === preparedDocument.nextJointId,
    '撤销恢复 joints / nextJointId（v7 快照）',
    `${String(restored?.nextJointId)} / ${String(preparedDocument.nextJointId)}`,
  )

  // 再导入一次，用于求解与对拍。
  const applyAgain = await api('api/struct/import-dxf', {
    method: 'POST',
    body: envelope('apply', docRules()),
  })
  expect(applyAgain.status === 200, '再次 apply 200', String(applyAgain.status))
  const afterReapply = await api(`api/state?workspace=${WORKSPACE}`)
  const workingDocument = withV6Geometry(afterReapply.body.projectDocument)

  // ── 3. 支座 + 荷载 + 求解（面参与刚度） ────────────────────────
  const beam = workingDocument.members.find((member) => member.name === 'BEAM-F1')
  const surfaceMembers = workingDocument.members.filter((member) => member.kind === 'surface')
  expect(beam !== undefined && surfaceMembers.length === 7, '文档里有 1 根梁 + 7 块面，可继续加载')

  // 所有面的两个锚点都固定：面被充分接地，求解不会因刚体位移奇异。
  // 面之间共享角点（FILL4 与 FACE3 都在 z=1.2 的 (0,0)，POLY 与梁都在 (0,0,0)），
  // 同一结点只能有一个支座——重复请求会被拒绝并提示"该节点上已有支座"，那是
  // **预期**结果（结点本来就已固定）。
  const supportedNodes = new Set()
  let accepted = 0
  let duplicates = 0
  for (const member of surfaceMembers) {
    for (const end of ['i', 'j']) {
      const node = end === 'i' ? member.points[0] : member.points[1]
      const key = node.join(',')
      const response = await api('api/struct/restraints', {
        method: 'POST',
        body: JSON.stringify({ action: 'create', support: { member: member.id, end, preset: 'fixed' } }),
      })
      if (response.status === 200) {
        accepted += 1
        supportedNodes.add(key)
      } else if (JSON.stringify(response.body?.issues ?? []).includes('support-target-duplicate')) {
        duplicates += 1
      }
    }
  }
  expect(
    accepted + duplicates === 14,
    '面锚点各加固定支座（7 块面 × 2 端 = 14；共享结点报重复是预期）',
    `accepted=${accepted}, duplicates=${duplicates}`,
  )
  expect(supportedNodes.size >= 8, '至少 8 个不同结点被固定（面之间共享角点）', String(supportedNodes.size))
  // 梁：j 端与 POLY 的角点 (0,0,0) 重合（同一个分析结点），固定 j 端；
  // i 端是自由端，加载后梁成为悬臂——位移非零且模型稳定。
  const beamSupport = await api('api/struct/restraints', {
    method: 'POST',
    body: JSON.stringify({ action: 'create', support: { member: beam.id, end: 'j', preset: 'fixed' } }),
  })
  expect(
    beamSupport.status === 200 ||
      JSON.stringify(beamSupport.body?.issues ?? []).includes('support-target-duplicate'),
    '梁 j 端固定（与面共用同一结点；已固定则报重复，同样满足）',
    JSON.stringify(beamSupport.body?.issues ?? beamSupport.body),
  )
  const load = await api('api/struct/loads', {
    method: 'POST',
    body: JSON.stringify({
      action: 'add',
      patternId: PATTERN_ID,
      load: { kind: 'nodal', member: beam.id, end: 'i', components: { fz: -10000 } },
    }),
  })
  expect(load.status === 200, '梁自由端加 -10 kN 竖向结点荷载', JSON.stringify(load.body))

  const solved = await api('api/solve', {
    method: 'POST',
    body: JSON.stringify({ workspace: WORKSPACE }),
  })
  expect(solved.status === 200, '求解成功（/api/solve 200）', JSON.stringify(solved.body?.error ?? solved.status))
  if (solved.status !== 200) throw new Error(JSON.stringify(solved.body?.error ?? solved.body))
  const deadCase = solved.body?.cases?.['恒载'] ?? Object.values(solved.body?.cases ?? {})[0]
  const displacements = Array.from(deadCase?.displacements ?? [])
  const maxDisplacement = displacements.reduce(
    (max, value) => (Number.isFinite(value) && Math.abs(value) > max ? Math.abs(value) : max),
    0,
  )
  expect(deadCase !== undefined, '求解返回恒载工况')
  expect(maxDisplacement > 0 && maxDisplacement < 1, '位移非零且量级合理（0 < max|u| < 1 m）', String(maxDisplacement))
  expect(!JSON.stringify(solved.body).includes('MATRIX_SINGULAR'), '求解没有矩阵奇异')
  expect(
    JSON.stringify(solved.body).includes('shell3') && JSON.stringify(solved.body).includes('shell4'),
    '结果溯源里能看到 shell3 与 shell4 两种单元类型',
  )

  // ── 4. 数值对拍：手建等价面（不经过导入）──────────────────────
  // 同几何、同属性、同顺序，只把 7 块面**手写**成文档（corners 与锚点手工给出）。
  // 必须基于**加了支座 / 荷载之后**的文档：对拍的是"求解输入完全一致，只有面的
  // 写法不同"，少了约束就变成另一个模型（求解会报无约束）。
  const solvedRaw = (await api(`api/state?workspace=${WORKSPACE}`)).body.projectDocument
  const solvedDocument = withV6Geometry(solvedRaw)
  const HAND_CORNERS = {
    'FILL4-S1': [
      [0, 0, 1.2],
      [4, 0, 1.2],
      [4, 3, 1.2],
      [0, 3, 1.2],
    ],
    'FACE3-S1': [
      [0, 0, 1.2],
      [4, 0, 1.2],
      [0, 3, 1.2],
    ],
    'POLY-S1': [
      [0, 0, 0],
      [4, 0, 0],
      [4, 3, 0],
      [0, 3, 0],
    ],
  }
  /**
   * L 形的 4 个三角形（**手写**；面积和 24 m²）。
   *
   * 顶点顺序与耳切的确定性输出一致（同一输入两次三角化逐位相同），
   * 这是"手建等价面"能与导入结果逐角点对拍的前提；几何本身来自夹具的 6 个轮廓点。
   */
  const HAND_L_TRIANGLES = [
    [
      [0, 0, 0],
      [6, 0, 0],
      [6, 2, 0],
    ],
    [
      [0, 0, 0],
      [6, 2, 0],
      [3, 2, 0],
    ],
    [
      [0, 6, 0],
      [0, 0, 0],
      [3, 2, 0],
    ],
    [
      [3, 2, 0],
      [3, 6, 0],
      [0, 6, 0],
    ],
  ]
  const handCornersOf = (member) => {
    if (HAND_CORNERS[member.name] !== undefined) return HAND_CORNERS[member.name]
    const index = Number(String(member.name).replace('FILLN-S', '')) - 1
    return HAND_L_TRIANGLES[index]
  }
  // 手建文档必须**从手写角点重建几何**：v7 的几何唯一来源是 joints，不能只往
  // 成员上塞 v6 的 corners / points（那会被当成未知字段）。这里按手写角点
  // 重发 joint id，并把支座 / 结点荷载 / 编组按坐标重映射。
  const rawJointById = new Map((solvedRaw.joints ?? []).map((joint) => [joint.id, joint.coords]))
  const coordKeyOf = (point) => point.map((value) => value.toFixed(12)).join(',')
  const handJoints = []
  const handJointByKey = new Map()
  const addHandJoint = (point) => {
    const key = coordKeyOf(point)
    const existing = handJointByKey.get(key)
    if (existing !== undefined) return existing
    const id = handJoints.length + 1
    handJoints.push({ id, coords: point })
    handJointByKey.set(key, id)
    return id
  }
  const remapJoint = (oldId) => {
    const point = rawJointById.get(oldId)
    if (point === undefined) return oldId
    const mapped = handJointByKey.get(coordKeyOf(point))
    return mapped ?? oldId
  }
  const handMembers = solvedRaw.members.map((member) => {
    if (member.kind !== 'surface') {
      return { ...member, joints: member.joints.map((id) => addHandJoint(rawJointById.get(id))) }
    }
    const corners = handCornersOf(member)
    return { ...member, joints: corners.map(addHandJoint) }
  })
  // 先建完所有 hand joint，再重映射锚点（remapJoint 依赖完整的 handJointByKey）。
  const handSupports = (solvedRaw.supports ?? []).map((support) => ({
    ...support,
    joint: remapJoint(support.joint),
  }))
  const handPatterns = (solvedRaw.patterns ?? []).map((pattern) => ({
    ...pattern,
    loads: (pattern.loads ?? []).map((load) =>
      typeof load.joint === 'number' ? { ...load, joint: remapJoint(load.joint) } : load,
    ),
  }))
  const handGroups = (solvedRaw.groups ?? []).map((group) =>
    Array.isArray(group.jointIds)
      ? { ...group, jointIds: group.jointIds.map(remapJoint).sort((left, right) => left - right) }
      : group,
  )
  const handDocument = {
    ...solvedRaw,
    joints: handJoints,
    nextJointId: handJoints.length + 1,
    members: handMembers,
    supports: handSupports,
    patterns: handPatterns,
    groups: handGroups,
  }
  // 手建几何必须与导入结果一致（否则"对拍"没有意义）——逐块核对。
  const geometryMatches = solvedDocument.members
    .filter((member) => member.kind === 'surface')
    .every((member) => {
      const hand = handCornersOf(member)
      return (
        hand.length === member.corners.length &&
        hand.every((corner, cornerIndex) =>
          corner.every((value, axis) => Math.abs(value - member.corners[cornerIndex][axis]) < 1e-12),
        )
      )
    })
  expect(geometryMatches, '手建文档的 7 块面与导入结果逐角点一致（对拍前提）')

  const handOpen = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: handDocument, workspace: WORKSPACE }),
  })
  expect(handOpen.status === 200 && handOpen.body?.ok === true, '手建等价面文档打开成功（同一工作区）')
  const handSolved = await api('api/solve', {
    method: 'POST',
    body: JSON.stringify({ workspace: WORKSPACE }),
  })
  expect(handSolved.status === 200, '手建模型求解成功', JSON.stringify(handSolved.body?.error ?? handSolved.status))
  const handCase = handSolved.body?.cases?.['恒载'] ?? Object.values(handSolved.body?.cases ?? {})[0]
  const handDisplacements = Array.from(handCase?.displacements ?? [])
  expect(
    handDisplacements.length === displacements.length && displacements.length > 0,
    '两份结果的位移向量长度一致',
    `${displacements.length} vs ${handDisplacements.length}`,
  )
  let maxDiff = 0
  let maxScale = 0
  for (let index = 0; index < Math.min(displacements.length, handDisplacements.length); index += 1) {
    const a = displacements[index]
    const b = handDisplacements[index]
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue
    maxDiff = Math.max(maxDiff, Math.abs(a - b))
    maxScale = Math.max(maxScale, Math.abs(a), Math.abs(b))
  }
  expect(
    maxDiff <= Math.max(1e-12, maxScale * 1e-9),
    '数值对拍：导入模型与手建等价面的位移逐分量一致（≤1e-9 相对）',
    `max|Δ|=${maxDiff}, max|u|=${maxScale}`,
  )

  // ── 5. 真浏览器：对话框（面目标 / 单位预填 / 面计数）→ 导入 → 树 / 表 / 结果 ──
  browser = await chromium.launch({
    executablePath: CHROME,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const httpErrors = []
  const page = await context.newPage()
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  page.on('response', (response) => {
    if (response.status() >= 400) httpErrors.push(`${response.status()} ${response.url()}`)
  })

  // 从零再开一遍工作区（清掉上面的支座 / 荷载 / 结果），浏览器里走一次真正的导入。
  const freshOpen = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: preparedDocument, workspace: WORKSPACE }),
  })
  expect(freshOpen.status === 200, '重新打开空模型（浏览器演示用）')
  const stateLoaded = page.waitForResponse(
    (response) => response.url().includes('/api/struct/state') && response.status() === 200,
    { timeout: 90000 },
  )
  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await stateLoaded
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 120000 })
  await wait(1800)

  await openFileTab(page)
  const dxfCommand = page.locator('[data-command="struct.file.import-dxf"]')
  await dxfCommand.waitFor({ state: 'attached', timeout: 60000 })
  await dxfCommand.click()
  await wait(400)
  const dialog = page.locator('.bio-dialog[data-dialog-id="struct-workbench.dxf-import"]')
  await dialog.locator('.bio-dxf-dialog').waitFor({ state: 'visible', timeout: 30000 })
  expect((await dialog.count()) === 1, '浏览器：DXF 导入对话框已打开')

  const unitsSelect = dialog.locator('select[data-role="dxf-units"]')
  expect((await unitsSelect.inputValue()) === 'mm', '浏览器：单位默认 mm')
  const fileInput = dialog.locator('input[data-role="dxf-file"]')
  await fileInput.setInputFiles({
    name: 'p118-faces.dxf',
    mimeType: 'application/dxf',
    buffer: fixture.bytes,
  })
  await waitUntil(async () => (await dialog.locator('tr[data-layer]').count()) === 7, '图层表读取完成', 30000)
  expect((await dialog.locator('tr[data-layer]').count()) === 7, '浏览器：图层表列出 7 个图层')
  expect(
    (await unitsSelect.inputValue()) === 'm',
    '浏览器：单位按 $INSUNITS 预填为 m',
    await unitsSelect.inputValue(),
  )
  expect(
    /预填为 m/.test(await dialog.locator('[data-role="dxf-status"]').textContent()),
    '浏览器：状态行说明单位来自图纸变量预填',
  )
  const targetOptions = await dialog
    .locator('tr[data-layer="FILL4"] select[data-role="dxf-target"] option')
    .evaluateAll((options) => options.map((option) => option.value))
  expect(
    targetOptions.includes('surface') && targetOptions.includes('frame') && targetOptions.includes('link'),
    '浏览器：目标下拉包含 面 / 框架 / 连接',
    targetOptions.join(','),
  )

  /** 设置一个图层的映射（每次改动会重建行，所以逐行重新取 locator）。 */
  async function setLayer(layer, { target, section, material }) {
    const row = () => dialog.locator(`tr[data-layer="${layer}"]`)
    await row().locator('select[data-role="dxf-target"]').selectOption(target)
    await wait(120)
    if (section !== undefined) {
      await row().locator('select[data-role="dxf-section"]').selectOption(String(section))
      await wait(60)
    }
    if (material !== undefined) {
      await row().locator('select[data-role="dxf-material"]').selectOption(String(material))
      await wait(60)
    }
  }

  await setLayer('FILL4', { target: 'surface', section: SLAB_SECTION_ID, material: materialId })
  await setLayer('FILLN', { target: 'surface', section: SLAB_SECTION_ID, material: materialId })
  await setLayer('FACE3', { target: 'surface', section: SLAB_SECTION_ID, material: materialId })
  await setLayer('POLY', { target: 'surface', section: SLAB_SECTION_ID, material: materialId })
  await setLayer('HOLE', { target: 'surface', section: SLAB_SECTION_ID, material: materialId })
  await setLayer('BEAM', { target: 'frame', section: frameSectionId, material: materialId })
  expect(
    (await dialog.locator('tr[data-layer="FILL4"] select[data-role="dxf-target"]').inputValue()) === 'surface',
    '浏览器：FILL4 目标设为面（下拉保持选中）',
  )
  expect(
    (await dialog.locator('tr[data-layer="FILL4"] input[data-role="dxf-stiffness"]').isDisabled()) === true,
    '浏览器：面图层不显示可用的连接刚度输入（刚度只对 link 有效）',
  )
  await shot(page, 'p118-01-dxf-face-mapping.png')

  const confirmButton = dialog.locator('[data-dxf-action="dxf-confirm"]')
  expect((await confirmButton.isDisabled()) === true, '浏览器：未预览时「确认导入」禁用')
  await dialog.locator('[data-dxf-action="dxf-preview"]').click()
  await waitUntil(
    async () => /面 7/.test(await dialog.locator('[data-role="dxf-report"]').textContent()),
    '预览报告出现面计数',
    30000,
  )
  const reportText = await dialog.locator('[data-role="dxf-report"]').textContent()
  expect(/面 7/.test(reportText), '浏览器：预览摘要显示面 7')
  expect(/三角 5/.test(reportText) && /四角 2/.test(reportText), '浏览器：预览摘要显示三角 5 / 四角 2')
  expect(/三角化 4/.test(reportText), '浏览器：预览摘要显示三角化 4')
  expect(/hatch-holes-unsupported/.test(reportText), '浏览器：跳过明细显示带洞 HATCH 分类')
  expect(
    /P6\.3/.test(reportText.slice(reportText.indexOf('hatch-holes-unsupported'))),
    '浏览器：跳过原因写明归 P6.3',
  )
  expect((await confirmButton.isDisabled()) === false, '浏览器：预览后「确认导入」可用')
  await shot(page, 'p118-02-dxf-face-preview.png')

  await confirmButton.click()
  await waitUntil(async () => (await dialog.count()) === 0, '导入后对话框关闭', 30000)
  await wait(1500)
  const browserState = await api(`api/state?workspace=${WORKSPACE}`)
  const browserDocument = withV6Geometry(browserState.body?.projectDocument)
  const browserSurfaces = (browserDocument?.members ?? []).filter((member) => member.kind === 'surface')
  expect(browserSurfaces.length === 7, '浏览器确认导入后：7 块面', String(browserSurfaces.length))
  expect(
    (browserDocument?.members ?? []).filter((member) => member.kind === 'frame').length === 1,
    '浏览器确认导入后：1 根框架',
  )

  await waitUntil(
    async () => /面7/.test(await page.locator('.bio-model-tree').first().textContent()),
    '模型树面组显示 7',
    60000,
  )
  const treeText = await page.locator('.bio-model-tree').first().textContent()
  expect(/面7/.test(treeText), '模型树面组显示 7 块面')
  // 树是虚拟列表：先折叠上方各组（让"面"组上移），再**展开面组**，面行才进可视区。
  for (const key of ['materials', 'frame-sections', 'surface-sections', 'time-functions', 'mass-sources', 'nodes', 'members', 'solids']) {
    const header = page.locator(`[data-group-header="${key}"]`).first()
    if ((await header.count()) === 0) continue
    const text = (await header.textContent()) ?? ''
    if (text.startsWith('▾')) {
      await header.click()
      await wait(120)
    }
  }
  const slabHeader = page.locator('[data-group-header="slabs"]').first()
  if ((await slabHeader.count()) > 0) {
    const text = (await slabHeader.textContent()) ?? ''
    if (text.startsWith('▸')) {
      await slabHeader.click()
      await wait(200)
    }
  }
  await wait(300)
  const visibleTree = await page.locator('.bio-model-tree').first().textContent()
  expect(/shell3 · 3 点/.test(visibleTree), '模型树面行写出 shell3 · 3 点（三角面）', visibleTree.slice(0, 200))
  expect(/shell4 · 4 点/.test(visibleTree), '模型树面行写出 shell4 · 4 点（四角面）')
  await shot(page, 'p118-03-tree-surfaces.png')

  // 构件表：单元列显示 shell3 · 3 / shell4 · 4。
  const membersTab = page.locator('.bio-table-tab[data-tab="members"]').first()
  if ((await membersTab.count()) > 0) {
    await membersTab.click()
    await wait(600)
  }
  const tableText = await page.locator('.bio-bottom-tables').first().textContent().catch(() => '')
  expect(/shell3 · 3/.test(tableText), '构件表「单元」列显示 shell3 · 3', tableText.slice(0, 200))
  expect(/shell4 · 4/.test(tableText), '构件表「单元」列显示 shell4 · 4')

  // 属性面板：选中一块**三角面** → 面行为只有 shell、几何只读块列出 3 个角点。
  const triangleMember = browserSurfaces.find((member) => member.corners.length === 3)
  expect(triangleMember !== undefined, '找到一块三角面用于属性面板检查')
  const triangleRow = page.locator(`[data-item-kind="member"][data-item-id="${triangleMember.id}"]`).first()
  if ((await triangleRow.count()) === 0) {
    const slabGroup = page.locator('[data-group-header="slabs"]').first()
    if ((await slabGroup.count()) > 0) {
      await slabGroup.click()
      await wait(250)
    }
  }
  await page.locator(`[data-item-kind="member"][data-item-id="${triangleMember.id}"]`).first().scrollIntoViewIfNeeded()
  await page.locator(`[data-item-kind="member"][data-item-id="${triangleMember.id}"]`).first().click()
  await wait(700)
  const propertiesText = await page.locator('.bio-properties').first().textContent().catch(() => '')
  expect(
    /几何（只读）/.test(propertiesText),
    '属性面板：三角面显示只读几何块',
    propertiesText.slice(0, 220),
  )
  expect(
    /P6\.3/.test(propertiesText),
    '属性面板：只读几何说明网格编辑器归 P6.3',
  )
  const behaviorOptions = await page
    .locator('.bio-properties select[data-field="member-surface-behavior"] option')
    .evaluateAll((options) => options.map((option) => option.value))
  if (behaviorOptions.length > 0) {
    // P4.2b / 后续修订：三角面支持 shell / plate / membrane / none（只导荷）；
    // 张拉膜仍只支持四角面。
    expect(
      behaviorOptions.includes('shell') &&
        behaviorOptions.includes('plate') &&
        behaviorOptions.includes('membrane') &&
        behaviorOptions.includes('none') &&
        !behaviorOptions.includes('tension-membrane'),
      '属性面板：三角面可选 shell / plate / membrane / none',
      behaviorOptions.join(','),
    )
  } else {
    // 原语面板路径用原生 select；若当前宿主渲染的是另一套控件，至少确认提示已更新。
    expect(/plate3|membrane3/.test(propertiesText), '属性面板：三角面提示已写明 plate3 / membrane3')
  }
  // 把只读几何块滚进可视区再截图：截图要能证明"三角面的角点在这里看得见"，
  // 而不是只证明 DOM 里有这段文字。
  const geometryBlock = page.locator('[data-role="surface-geometry"]').first()
  if ((await geometryBlock.count()) > 0) {
    await geometryBlock.scrollIntoViewIfNeeded()
    await wait(300)
    expect(
      /0, 0, 1\.2|0, 0, 0/.test(await geometryBlock.textContent()),
      '属性面板：只读几何块列出角点坐标',
    )
  }
  await shot(page, 'p118-04-properties-triangle.png')

  // 求解：重新加支座 / 荷载（重新 open 清掉了上一轮），再解除 / 求解。
  const solveDocument = (await api(`api/state?workspace=${WORKSPACE}`)).body.projectDocument
  const solveBeam = solveDocument.members.find((member) => member.name === 'BEAM-F1')
  const solveSurfaces = solveDocument.members.filter((member) => member.kind === 'surface')
  for (const member of solveSurfaces) {
    for (const end of ['i', 'j']) {
      await api('api/struct/restraints', {
        method: 'POST',
        body: JSON.stringify({ action: 'create', support: { member: member.id, end, preset: 'fixed' } }),
      })
    }
  }
  await api('api/struct/restraints', {
    method: 'POST',
    body: JSON.stringify({ action: 'create', support: { member: solveBeam.id, end: 'j', preset: 'fixed' } }),
  })
  await api('api/struct/loads', {
    method: 'POST',
    body: JSON.stringify({
      action: 'add',
      patternId: PATTERN_ID,
      load: { kind: 'nodal', member: solveBeam.id, end: 'i', components: { fz: -10000 } },
    }),
  })
  const browserSolve = await api('api/solve', {
    method: 'POST',
    body: JSON.stringify({ workspace: WORKSPACE }),
  })
  expect(browserSolve.status === 200, '浏览器工作区求解 200（面参与刚度）', JSON.stringify(browserSolve.body?.error ?? browserSolve.status))
  const resultsTab = page.locator('.bio-table-tab[data-tab="results"]').first()
  if ((await resultsTab.count()) > 0) {
    await resultsTab.click()
    await wait(600)
  }
  await waitUntil(
    async () => /恒载/.test(await page.locator('.bio-bottom-tables').first().textContent().catch(() => '')),
    '结果表出现恒载工况',
    60000,
  )
  const resultText = await page.locator('.bio-bottom-tables').first().textContent().catch(() => '')
  expect(/恒载/.test(resultText), '结果表显示恒载工况（求解结果可用）', resultText.slice(0, 120))
  await shot(page, 'p118-05-solved-results.png')

  // ── 6. 浏览器控制台 / 网络 ───────────────────────────────────
  const unexpectedConsole = consoleErrors.filter((text) => !/favicon|net::ERR_/.test(text))
  expect(unexpectedConsole.length === 0, '浏览器控制台 0 非预期 error', unexpectedConsole.join(' | ').slice(0, 400))
  expect(httpErrors.length === 0, '页面无意外 4xx/5xx', httpErrors.join(' | ').slice(0, 400))
  await browser.close()
  browser = null
  await stopServer(mainServer)
} catch (error) {
  exitCode = 1
  note(`FAIL 验收中断：${error instanceof Error ? error.message : String(error)}`)
  if (error instanceof Error && error.stack !== undefined) note(error.stack)
} finally {
  const failed = checks.filter((check) => !check.pass)
  note('')
  note(`汇总：${checks.length - failed.length}/${checks.length} 通过`)
  for (const check of failed) note(`FAILED：${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
  if (serverLines.length > 0) {
    note('')
    note('服务端日志（末尾 40 行）：')
    for (const line of serverLines.slice(-40)) note(line)
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  try {
    await browser?.close()
  } catch {
    // 浏览器已关闭
  }
  for (const child of children) await stopServer(child)
  if (failed.length > 0 || exitCode !== 0) process.exitCode = 1
}
