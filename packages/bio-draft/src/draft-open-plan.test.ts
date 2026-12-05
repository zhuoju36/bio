import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DRAFT_DEFAULT_MAX_ENTITIES,
  DRAFT_LARGE_FILE_BYTES,
  DRAFT_SIDECAR_INSTALL_STEPS,
  draftDefaultBlocksMode,
  planDraftOpen,
  resolveDraftBlocksMode,
  resolveDraftFileName,
  resolveDraftGroups,
  resolveDraftLayers,
  resolveDraftMaxEntities,
  resolveDraftSidecarBinaryPath,
} from './draft-open-plan.ts'

/* ───────────────────────── 文件名白名单 ───────────────────────── */

test('文件名：.dxf / .dwg 都在白名单里，且保留原扩展名', () => {
  assert.deepEqual(resolveDraftFileName('plan.dxf'), {
    ok: true,
    name: 'plan.dxf',
    format: 'dxf',
  })
  assert.deepEqual(resolveDraftFileName('TS-1区-1H主桁架--布置图、构件图.dwg'), {
    ok: true,
    name: 'TS-1区-1H主桁架--布置图、构件图.dwg',
    format: 'dwg',
  })
  // 大小写不敏感，但返回时保留用户写法（Linux 文件名区分大小写）
  assert.deepEqual(resolveDraftFileName('BIG.DWG'), {
    ok: true,
    name: 'BIG.DWG',
    format: 'dwg',
  })
})

test('文件名：没有扩展名时沿用"补 .dxf"的旧 UX（DWG 从不靠猜）', () => {
  assert.deepEqual(resolveDraftFileName('plan'), {
    ok: true,
    name: 'plan.dxf',
    format: 'dxf',
  })
})

test('文件名：白名单外扩展名、路径穿越、隐藏文件都拒绝', () => {
  for (const name of ['plan.txt', 'plan.dwg.bak', 'plan.', '../plan.dxf', 'a/b.dxf', 'a\\b.dwg', '.hidden.dxf', '', '   ']) {
    const result = resolveDraftFileName(name)
    assert.equal(result.ok, false, `应拒绝：${JSON.stringify(name)}`)
    if (result.ok === false) assert.ok(result.message.length > 0)
  }
})

test('文件名：写回入口只允许 DXF，DWG 给"只读、不能写回"的可读错误', () => {
  assert.deepEqual(resolveDraftFileName('out.dwg', { formats: ['dxf'] }), {
    ok: false,
    message: 'DWG 是只读格式，不能写回：out.dwg；请另存为 .dxf',
  })
  assert.deepEqual(resolveDraftFileName('out', { formats: ['dxf'] }), {
    ok: true,
    name: 'out.dxf',
    format: 'dxf',
  })
  assert.deepEqual(resolveDraftFileName('out.dxf', { formats: ['dxf'] }), {
    ok: true,
    name: 'out.dxf',
    format: 'dxf',
  })
})

/* ───────────────────────── 参数校验 ───────────────────────── */

test('实体上限：缺省 20 万，0 = 不设上限，非法值给原因', () => {
  assert.deepEqual(resolveDraftMaxEntities(undefined), {
    ok: true,
    value: DRAFT_DEFAULT_MAX_ENTITIES,
  })
  assert.deepEqual(resolveDraftMaxEntities(0), { ok: true, value: null })
  assert.deepEqual(resolveDraftMaxEntities(50000), { ok: true, value: 50000 })
  for (const invalid of [-1, 1.5, '200000', Number.NaN, Infinity]) {
    const result = resolveDraftMaxEntities(invalid)
    assert.equal(result.ok, false, `应拒绝：${String(invalid)}`)
  }
})

test('图层：去空白/去重/保留大小写；非数组给原因', () => {
  assert.deepEqual(resolveDraftLayers(undefined), { ok: true, value: [] })
  assert.deepEqual(resolveDraftLayers([' Part ', '0', 'Part', '']), {
    ok: true,
    value: ['Part', '0'],
  })
  assert.equal(resolveDraftLayers('Part,0').ok, false)
  assert.equal(resolveDraftLayers(['Part', 1]).ok, false)
})

/* ───────────────────────── 路线选择 ───────────────────────── */

test('路线：DXF → 既有 wasm 路径（不受 sidecar 影响）', () => {
  const plan = planDraftOpen({
    endpoint: 'open',
    name: 'plan.dxf',
    format: 'dxf',
    sidecarAvailable: false,
    bytes: 1024,
  })
  assert.equal(plan.ok, true)
  if (plan.ok !== true) return
  assert.equal(plan.route, 'wasm')
  assert.equal(plan.limits.maxEntities, null)
  assert.equal(plan.limits.layers.length, 0)
  assert.equal(plan.notice, null)
})

test('路线：DWG + sidecar → 按路径走 sidecar，默认 20 万实体', () => {
  const plan = planDraftOpen({
    endpoint: 'open',
    name: 'big.dwg',
    format: 'dwg',
    sidecarAvailable: true,
    bytes: 1024,
  })
  assert.equal(plan.ok, true)
  if (plan.ok !== true) return
  assert.equal(plan.route, 'sidecar')
  assert.equal(plan.limits.maxEntities, DRAFT_DEFAULT_MAX_ENTITIES)
  assert.deepEqual(plan.limits.layers, [])
  assert.equal(plan.limits.backgroundFullIndex, false)
  assert.equal(plan.notice, null)
})

test('路线：DWG 缺 sidecar → 可读错误（含安装步骤），绝不回退 wasm', () => {
  const plan = planDraftOpen({
    endpoint: 'open',
    name: 'big.dwg',
    format: 'dwg',
    sidecarAvailable: false,
    bytes: 1024,
  })
  assert.equal(plan.ok, false)
  if (plan.ok !== false) return
  assert.equal(plan.code, 'draft-sidecar-unavailable')
  assert.match(plan.message, /draft-sidecar/)
  assert.match(plan.message, /DRAFT_SIDECAR_BIN/)
  assert.match(plan.message, /不会回退到 wasm/)
  assert.deepEqual(plan.install, [...DRAFT_SIDECAR_INSTALL_STEPS])
})

test('路线：大 DWG 默认 top-level（块内图元不展开）+ 可读 notice', () => {
  const plan = planDraftOpen({
    endpoint: 'open',
    name: 'big.dwg',
    format: 'dwg',
    sidecarAvailable: true,
    bytes: 218_346_050,
  })
  assert.equal(plan.ok, true)
  if (plan.ok !== true) return
  assert.equal(plan.largeFile, true)
  assert.equal(plan.limits.blocksMode, 'top-level', '大 DWG 默认只展开顶层')
  assert.equal(plan.limits.groups, true, '编组默认开（文档数据，不因大图丢掉）')
  assert.match(plan.notice ?? '', /208 MB/)
  assert.match(plan.notice ?? '', /200,000 个顶层实体/)
  assert.match(plan.notice ?? '', /块内图元不展开/)
  assert.match(plan.notice ?? '', /blocksMode:"all"/, '可关闭策略')
  assert.equal(DRAFT_LARGE_FILE_BYTES, 100 * 1024 * 1024)
})

test('路线：大 DWG 显式 blocksMode=all 时恢复整份打开（notice 改为截断说明）', () => {
  const plan = sidecarPlan({
    endpoint: 'open',
    name: 'big.dwg',
    format: 'dwg',
    sidecarAvailable: true,
    bytes: 218_346_050,
    blocksMode: 'all',
  })
  assert.equal(plan.limits.blocksMode, 'all')
  assert.match(plan.notice ?? '', /后台补全全量索引/)
})

test('路线：小 DWG / DXF 默认 all；DXF wasm 分支固定 all + 编组', () => {
  const small = sidecarPlan({
    endpoint: 'open',
    name: 'small.dwg',
    format: 'dwg',
    sidecarAvailable: true,
    bytes: 1024,
  })
  assert.equal(small.limits.blocksMode, 'all')
  assert.equal(small.limits.groups, true)
  assert.equal(small.notice, null)

  const dxf = planDraftOpen({
    endpoint: 'open',
    name: 'plan.dxf',
    format: 'dxf',
    sidecarAvailable: true,
    bytes: 218_346_050,
  })
  assert.equal(dxf.ok, true)
  if (dxf.ok !== true) return
  assert.equal(dxf.limits.blocksMode, 'all', 'DXF wasm 路径不变')
  assert.equal(dxf.limits.groups, true)
  assert.equal(dxf.notice, null)
})

test('块模式：默认策略只按文件大小判断；非法值/组开关类型错被拒绝', () => {
  assert.equal(draftDefaultBlocksMode('dwg', 1024), 'all')
  assert.equal(draftDefaultBlocksMode('dwg', 218_346_050), 'top-level')
  assert.equal(draftDefaultBlocksMode('dxf', 218_346_050), 'all')
  assert.deepEqual(resolveDraftBlocksMode(undefined, 'top-level'), { ok: true, value: 'top-level' })
  assert.deepEqual(resolveDraftBlocksMode('none', 'all'), { ok: true, value: 'none' })
  assert.equal(resolveDraftBlocksMode('some', 'all').ok, false)
  assert.deepEqual(resolveDraftGroups(undefined), { ok: true, value: true })
  assert.deepEqual(resolveDraftGroups(false), { ok: true, value: false })
  assert.equal(resolveDraftGroups('yes').ok, false)

  for (const input of [{ blocksMode: 'nope' }, { groups: 'yes' }, { groups: 1 }]) {
    const plan = planDraftOpen({
      endpoint: 'open',
      name: 'big.dwg',
      format: 'dwg',
      sidecarAvailable: true,
      ...input,
    })
    assert.equal(plan.ok, false, `应拒绝：${JSON.stringify(input)}`)
    if (plan.ok === false) assert.equal(plan.code, 'draft-open-invalid')
  }
})

test('路线：DWG 显式 groups=false 时不加载编组', () => {
  const plan = sidecarPlan({
    endpoint: 'open',
    name: 'small.dwg',
    format: 'dwg',
    sidecarAvailable: true,
    bytes: 1024,
    groups: false,
  })
  assert.equal(plan.limits.groups, false)
})

/** `plan.limits` 只在 sidecar 分支可读；测试里用断言收窄。 */
function sidecarPlan(input: Parameters<typeof planDraftOpen>[0]) {
  const plan = planDraftOpen(input)
  assert.equal(plan.ok, true)
  if (plan.ok !== true || plan.route !== 'sidecar') throw new Error('不是 sidecar 计划')
  return plan
}

test('路线：层过滤 / 自定义上限 / 后台索引参数原样带进计划', () => {
  const plan = sidecarPlan({
    endpoint: 'xref',
    name: 'big.dwg',
    format: 'dwg',
    sidecarAvailable: true,
    bytes: 1024,
    maxEntities: 50_000,
    layers: [' Part ', '0', 'Part'],
    backgroundFullIndex: true,
  })
  assert.equal(plan.limits.maxEntities, 50_000)
  assert.deepEqual(plan.limits.layers, ['Part', '0'])
  assert.equal(plan.limits.backgroundFullIndex, true)
})

test('路线：maxEntities=0 表示不设上限（不传 --max-entities）', () => {
  const plan = sidecarPlan({
    endpoint: 'open',
    name: 'big.dwg',
    format: 'dwg',
    sidecarAvailable: true,
    maxEntities: 0,
  })
  assert.equal(plan.limits.maxEntities, null)
})

test('路线：非法 maxEntities / layers / backgroundFullIndex 被拒绝', () => {
  for (const input of [
    { maxEntities: -1 },
    { maxEntities: 1.5 },
    { layers: 'Part' },
    { layers: [1] },
    { backgroundFullIndex: 'yes' },
  ]) {
    const plan = planDraftOpen({
      endpoint: 'open',
      name: 'big.dwg',
      format: 'dwg',
      sidecarAvailable: true,
      ...input,
    })
    assert.equal(plan.ok, false, `应拒绝：${JSON.stringify(input)}`)
    if (plan.ok !== false) continue
    assert.equal(plan.code, 'draft-open-invalid')
    assert.ok(plan.message.length > 0)
  }
})

test('路线：大 DWG 外部参照默认仍 all（参照不做按需块加载，避免参照变空）', () => {
  const plan = sidecarPlan({
    endpoint: 'xref',
    name: 'big.dwg',
    format: 'dwg',
    sidecarAvailable: true,
    bytes: 218_346_050,
  })
  assert.equal(plan.limits.blocksMode, 'all')
  assert.match(plan.notice ?? '', /后台补全全量索引/)

  // 显式传 blocksMode 才改变默认（协议支持外部参照按顶层加载）。
  const top = sidecarPlan({
    endpoint: 'xref',
    name: 'big.dwg',
    format: 'dwg',
    sidecarAvailable: true,
    bytes: 218_346_050,
    blocksMode: 'top-level',
  })
  assert.equal(top.limits.blocksMode, 'top-level')
})

test('路线：外部参照 DWG 同样走 sidecar（扩展名不被改写）', () => {
  const plan = sidecarPlan({
    endpoint: 'xref',
    name: '参照.dwg',
    format: 'dwg',
    sidecarAvailable: true,
  })
  assert.equal(plan.endpoint, 'xref')
  assert.equal(plan.name, '参照.dwg')
  assert.equal(plan.format, 'dwg')
})

/* ───────────────────────── sidecar 路径探测 ───────────────────────── */

test('sidecar 路径：配置 > 环境变量 > 候选路径', () => {
  const existing = new Set(['/env/sidecar', '/bundle/sidecar'])
  const fromEnv = resolveDraftSidecarBinaryPath({
    env: { DRAFT_SIDECAR_BIN: '/env/sidecar' },
    candidates: ['/bundle/sidecar'],
    exists: (path) => existing.has(path),
  })
  assert.deepEqual(fromEnv, {
    path: '/env/sidecar',
    source: 'env',
    checked: ['/env/sidecar'],
  })

  const fromConfig = resolveDraftSidecarBinaryPath({
    configured: '/cfg/sidecar',
    env: { DRAFT_SIDECAR_BIN: '/env/sidecar' },
    candidates: ['/bundle/sidecar'],
    exists: (path) => path === '/cfg/sidecar' || existing.has(path),
  })
  assert.equal(fromConfig.path, '/cfg/sidecar')
  assert.equal(fromConfig.source, 'config')

  const fromBundle = resolveDraftSidecarBinaryPath({
    env: { DRAFT_SIDECAR_BIN: '/missing/sidecar' },
    candidates: ['/bundle/sidecar'],
    exists: (path) => existing.has(path),
  })
  assert.equal(fromBundle.path, '/bundle/sidecar')
  assert.equal(fromBundle.source, 'candidate')
  assert.deepEqual(fromBundle.checked, ['/missing/sidecar', '/bundle/sidecar'])
})

test('sidecar 路径：都找不到时 path=null，但保留探测过的路径', () => {
  const resolution = resolveDraftSidecarBinaryPath({
    candidates: ['/a', '/b'],
    exists: () => false,
  })
  assert.equal(resolution.path, null)
  assert.equal(resolution.source, null)
  assert.deepEqual(resolution.checked, ['/a', '/b'])
})
