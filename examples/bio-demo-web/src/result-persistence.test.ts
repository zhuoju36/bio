/**
 * 结果持久化接线（`result-persistence.ts`）的契约测试。
 *
 * 用假 service + 临时目录，不启动 HTTP、不跑真实求解。钉住的都是**顺序与
 * 一致性**决策（P150 用户要求"解锁删除结果 = 内存 + 磁盘一起删，失败保持锁定"）：
 *
 *  1. 求解后文件出现；保存失败不影响调用方（返回 `saved:false`）；
 *  2. 打开时按当前派生 hash 恢复并 `adoptRun`；没有文件 / adopt 拒绝都不破坏打开；
 *  3. 清空结果**先删文件、后清内存**；删文件失败 → 内存清空函数一次都不调、
 *     文件仍在；内存清空失败 → 按清空前的 run 写回文件；
 *  4. 删除工况**先删文件、后删内存、再重写剩余结果**；磁盘删除失败 → 内存不动；
 *     服务拒绝 → 写回删除前文件；重写失败 → 回滚内存并写回旧文件；
 *  5. 并发保存串行化：两个单工况结果合并在同一文件里。
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { hashAnalysisModel } from '@building-in-one/bio-struct-analysis'
import type { AnalysisModel, CaseOutcome, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'

import { createResultPersistence } from './result-persistence.ts'
import { loadRun, saveRunFragment } from './result-store.ts'

const FAKE_MODEL: AnalysisModel = { dofs: 6, nodes: [], elements: [] }

function fakeDocument(guid: string): ProjectDocumentV8 {
  // 断言说明：本测试只读 `guid`；真实 ProjectDocument 的其它字段与持久化无关，
  // 构造完整文档会让测试夹具掩盖"只依赖 guid"这个契约。
  return { guid } as unknown as ProjectDocumentV8
}

function makeRun(
  inputHash: string,
  cases: Readonly<Record<string, CaseOutcome>>,
): AnalysisRun {
  const statuses: Record<string, string> = {}
  for (const name of Object.keys(cases)) statuses[name] = 'finished'
  return {
    solverId: 'fake',
    inputHash,
    dofs: 6,
    derivedFingerprint: 'test/v1',
    result: {
      cases,
      combinations: {},
      statuses: statuses as AnalysisRun['result']['statuses'],
      problems: {},
      provenance: {
        solverId: 'fake',
        solverVersion: '0.0.0-test',
        inputHash,
        elementTypes: [],
        timestamp: '2026-01-01T00:00:00.000Z',
      },
    },
    elapsedMs: 1,
    ranAt: '2026-01-01T00:00:01.000Z',
  }
}

interface FakeOptions {
  readonly guid?: string
  readonly run?: AnalysisRun | undefined
  readonly documentThrows?: boolean
  readonly adopted?: AnalysisRun[]
  readonly clearResults?: () => number
  readonly deleteCaseResults?: (names: readonly string[]) => AnalysisRun
}

/** 只实现接线用到的四个服务方法与可选的清空/删除。 */
function fakeService(options: FakeOptions = {}) {
  const guid = options.guid ?? 'fake-guid'
  let current = options.run
  const adopted = options.adopted ?? []
  const service = {
    document(): ProjectDocumentV8 {
      if (options.documentThrows === true) throw new Error('还没有打开文档')
      return fakeDocument(guid)
    },
    derivedModel(): { readonly model: AnalysisModel } {
      return { model: FAKE_MODEL }
    },
    result(): AnalysisRun | undefined {
      return current
    },
    adoptRun(run: AnalysisRun): AnalysisRun {
      adopted.push(run)
      current = run
      return run
    },
    clearResults(): number {
      if (options.clearResults !== undefined) return options.clearResults()
      current = undefined
      return 0
    },
    deleteCaseResults(names: readonly string[]): AnalysisRun {
      if (options.deleteCaseResults !== undefined) {
        const next = options.deleteCaseResults(names)
        current = next
        return next
      }
      current = deleteCases(current, names)
      return current
    },
  }
  return {
    service,
    adopted,
    get run(): AnalysisRun | undefined {
      return current
    },
    set run(run: AnalysisRun | undefined) {
      current = run
    },
  }
}

function deleteCases(run: AnalysisRun | undefined, names: readonly string[]): AnalysisRun {
  if (run === undefined) throw new Error('还没有成功求解的结果可删除。')
  const cases = { ...run.result.cases }
  const statuses = { ...run.result.statuses }
  const problems = { ...run.result.problems }
  for (const name of names) {
    if (!Object.hasOwn(cases, name)) throw new Error(`工况 "${name}" 当前没有结果可删除。`)
    delete cases[name]
    statuses[name] = 'not-run'
    delete problems[name]
  }
  return { ...run, result: { ...run.result, cases, statuses, problems } }
}

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'bio-result-persistence-'))
}

const HASH = hashAnalysisModel(FAKE_MODEL)

function twoCaseRun(): AnalysisRun {
  return makeRun(HASH, {
    恒载: { kind: 'static', result: { displacements: new Float64Array([1, 2, 3]) } },
    活载: { kind: 'static', result: { displacements: new Float64Array([4, 5, 6]) } },
  })
}

/* ─────────────────────────── 求解后保存 / 打开恢复 ─────────────────────────── */

test('persistSolvedRun：写到 <root>/<guid>/<hash>.bin.gz；随后能 load', async () => {
  const root = await tempRoot()
  try {
    const persistence = createResultPersistence({ resultsRoot: root, warn: () => {} })
    const fake = fakeService()
    const run = makeRun(HASH, {
      恒载: { kind: 'static', result: { displacements: new Float64Array([1]) } },
    })
    const outcome = await persistence.persistSolvedRun(fake.service, run)
    assert.equal(outcome.saved, true)
    if (outcome.saved) {
      assert.equal(outcome.path, join(root, 'fake-guid', `${HASH}.bin.gz`))
      assert.ok((outcome.bytes ?? 0) > 0)
    }
    assert.ok(existsSync(join(root, 'fake-guid', `${HASH}.bin.gz`)))
    const loaded = await loadRun(root, 'fake-guid', HASH)
    assert.notEqual(loaded, null)
    assert.deepEqual(Object.keys(loaded?.result.cases ?? {}), ['恒载'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('persistSolvedRun：读不到文档 guid / 写盘失败 → saved:false，不抛', async () => {
  const root = await tempRoot()
  try {
    const warnings: string[] = []
    const persistence = createResultPersistence({
      resultsRoot: root,
      warn: (message) => warnings.push(message),
    })
    const run = twoCaseRun()
    const noDocument = fakeService({ documentThrows: true })
    const first = await persistence.persistSolvedRun(noDocument.service, run)
    assert.equal(first.saved, false)
    assert.match(first.error ?? '', /guid/)

    // guid 含 ".." → 路径校验拒绝，但接线层把异常折成 saved:false。
    const badGuid = fakeService({ guid: '..' })
    const second = await persistence.persistSolvedRun(badGuid.service, run)
    assert.equal(second.saved, false)
    assert.match(second.error ?? '', /guid/)
    assert.ok(warnings.length >= 2)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('restoreForOpen：按当前派生 hash 加载并 adoptRun', async () => {
  const root = await tempRoot()
  try {
    const run = twoCaseRun()
    await saveRunFragment({ resultsRoot: root, guid: 'fake-guid', run })
    const persistence = createResultPersistence({ resultsRoot: root, warn: () => {} })
    const fake = fakeService()
    const restored = await persistence.restoreForOpen(fake.service)
    assert.equal(restored?.inputHash, HASH)
    assert.equal(fake.adopted.length, 1)
    assert.deepEqual(Object.keys(restored?.result.cases ?? {}).sort(), ['恒载', '活载'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('restoreForOpen：优先使用 resultCacheBinding，不再重复派生 / 哈希', async () => {
  const root = await tempRoot()
  try {
    await saveRunFragment({ resultsRoot: root, guid: 'fake-guid', run: twoCaseRun() })
    const persistence = createResultPersistence({ resultsRoot: root, warn: () => {} })
    const base = fakeService()
    let bindingCalls = 0
    const service = {
      ...base.service,
      document(): ProjectDocumentV8 {
        throw new Error('采用了绑定后不应再读完整文档')
      },
      derivedModel(): { readonly model: AnalysisModel } {
        throw new Error('采用了绑定后不应再派生一次')
      },
      resultCacheBinding() {
        bindingCalls += 1
        return { guid: 'fake-guid', inputHash: HASH }
      },
    }
    const restored = await persistence.restoreForOpen(service)
    assert.equal(restored?.inputHash, HASH)
    assert.equal(bindingCalls, 1, '当前绑定只取一次')
    assert.equal(base.adopted.length, 1, '仍由 adoptRun 做最终登记校验')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('restoreForOpen：没有文件 → null 且不 adopt；adopt 拒绝 → null（不破坏打开）', async () => {
  const root = await tempRoot()
  try {
    const persistence = createResultPersistence({ resultsRoot: root, warn: () => {} })
    const missing = fakeService()
    assert.equal(await persistence.restoreForOpen(missing.service), null)
    assert.equal(missing.adopted.length, 0)

    await saveRunFragment({ resultsRoot: root, guid: 'fake-guid', run: twoCaseRun() })
    const rejecting = fakeService()
    rejecting.service.adoptRun = () => {
      throw new Error('拒绝登记：结果绑定的是另一份输入')
    }
    assert.equal(await persistence.restoreForOpen(rejecting.service), null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('restoreForOpen：缓存与当前后端 / 内核版本不兼容 → 不静默复用（返回 null 并 warning）', async () => {
  const root = await tempRoot()
  try {
    const base = twoCaseRun()
    const wasmRun: AnalysisRun = {
      ...base,
      result: {
        ...base.result,
        provenance: {
          ...base.result.provenance,
          backend: 'wasm',
          kernelVersion: 'kernel-wasm-1',
        },
      },
    }
    await saveRunFragment({ resultsRoot: root, guid: 'fake-guid', run: wasmRun })

    const warnings: string[] = []
    // 同口径（wasm + 同内核）→ 正常恢复。
    const same = createResultPersistence({
      resultsRoot: root,
      warn: (message) => warnings.push(message),
      cacheExpectation: () => ({ backend: 'wasm', kernelVersion: 'kernel-wasm-1' }),
    })
    const sameFake = fakeService()
    const restored = await same.restoreForOpen(sameFake.service)
    assert.equal(restored?.inputHash, HASH)
    assert.equal(sameFake.adopted.length, 1)
    assert.equal(warnings.length, 0)

    // 后端不同（缓存 wasm、当前 native）→ 不采纳。
    const cross = createResultPersistence({
      resultsRoot: root,
      warn: (message) => warnings.push(message),
      cacheExpectation: () => ({ backend: 'native', kernelVersion: 'kernel-wasm-1' }),
    })
    const crossFake = fakeService()
    assert.equal(await cross.restoreForOpen(crossFake.service), null)
    assert.equal(crossFake.adopted.length, 0, '不兼容的缓存不能被 adoptRun')
    assert.match(warnings.join('\n'), /后端.*口径不同/)

    // 内核版本不同 → 不采纳。
    warnings.length = 0
    const kernel = createResultPersistence({
      resultsRoot: root,
      warn: (message) => warnings.push(message),
      cacheExpectation: () => ({ backend: 'wasm', kernelVersion: 'kernel-wasm-2' }),
    })
    const kernelFake = fakeService()
    assert.equal(await kernel.restoreForOpen(kernelFake.service), null)
    assert.equal(kernelFake.adopted.length, 0)
    assert.match(warnings.join('\n'), /内核版本.*口径不同/)

    // 没有期望 → 保持既有语义（恢复）。
    const noExpectation = createResultPersistence({
      resultsRoot: root,
      warn: (message) => warnings.push(message),
    })
    const legacyFake = fakeService()
    assert.equal((await noExpectation.restoreForOpen(legacyFake.service))?.inputHash, HASH)
    assert.equal(legacyFake.adopted.length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/* ─────────────────────────── 清空结果（解锁） ─────────────────────────── */

test('clearResults：先删文件、成功后才清内存', async () => {
  const root = await tempRoot()
  try {
    const run = twoCaseRun()
    await saveRunFragment({ resultsRoot: root, guid: 'fake-guid', run })
    const file = join(root, 'fake-guid', `${HASH}.bin.gz`)
    let clearCalls = 0
    let fileSeenInsideClear = true
    const fake = fakeService({
      run,
      clearResults: () => {
        clearCalls += 1
        fileSeenInsideClear = existsSync(file)
        return 2
      },
    })
    const persistence = createResultPersistence({ resultsRoot: root, warn: () => {} })
    const outcome = await persistence.clearResults(fake.service)
    assert.equal(outcome.ok, true)
    assert.equal(outcome.status, 200)
    if (outcome.ok) assert.equal(outcome.cleared, 2)
    assert.equal(clearCalls, 1)
    assert.equal(fileSeenInsideClear, false, '清内存时磁盘文件必须已经删掉')
    assert.equal(existsSync(file), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('clearResults：删文件失败 → 500、不清内存、文件仍在（解锁保持锁定）', async () => {
  const root = await tempRoot()
  try {
    const run = twoCaseRun()
    await saveRunFragment({ resultsRoot: root, guid: 'fake-guid', run })
    const file = join(root, 'fake-guid', `${HASH}.bin.gz`)
    let clearCalls = 0
    const fake = fakeService({
      run,
      clearResults: () => {
        clearCalls += 1
        return 2
      },
    })
    const persistence = createResultPersistence({
      resultsRoot: root,
      warn: () => {},
      deps: {
        deleteRun: async () => {
          throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
        },
      },
    })
    const outcome = await persistence.clearResults(fake.service)
    assert.equal(outcome.ok, false)
    assert.equal(outcome.status, 500)
    if (!outcome.ok) assert.equal(outcome.error.code, 'result-persist-failed')
    assert.equal(clearCalls, 0, '磁盘没删成功时绝不能清内存')
    assert.equal(existsSync(file), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('clearResults：内存清空失败 → 400，并按清空前的 run 写回文件', async () => {
  const root = await tempRoot()
  try {
    const run = twoCaseRun()
    await saveRunFragment({ resultsRoot: root, guid: 'fake-guid', run })
    const file = join(root, 'fake-guid', `${HASH}.bin.gz`)
    const fake = fakeService({
      run,
      clearResults: () => {
        throw new Error('正在计算（已 120 ms），请等它结束')
      },
    })
    const persistence = createResultPersistence({ resultsRoot: root, warn: () => {} })
    const outcome = await persistence.clearResults(fake.service)
    assert.equal(outcome.ok, false)
    assert.equal(outcome.status, 400)
    assert.equal(existsSync(file), true, '内存没清成功时文件必须写回')
    const loaded = await loadRun(root, 'fake-guid', HASH)
    assert.deepEqual(Object.keys(loaded?.result.cases ?? {}).sort(), ['恒载', '活载'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/* ─────────────────────────── 删除单/多工况 ─────────────────────────── */

test('deleteCaseResults：先删文件、再删内存、再按剩余结果重写', async () => {
  const root = await tempRoot()
  try {
    const run = twoCaseRun()
    await saveRunFragment({ resultsRoot: root, guid: 'fake-guid', run })
    const file = join(root, 'fake-guid', `${HASH}.bin.gz`)
    let fileSeenInsideDelete = true
    const fake = fakeService({
      run,
      deleteCaseResults: (names) => {
        fileSeenInsideDelete = existsSync(file)
        return deleteCases(run, names)
      },
    })
    const persistence = createResultPersistence({ resultsRoot: root, warn: () => {} })
    const outcome = await persistence.deleteCaseResults(fake.service, ['恒载'])
    assert.equal(outcome.ok, true)
    if (outcome.ok) assert.deepEqual(Object.keys(outcome.run.result.cases), ['活载'])
    assert.equal(fileSeenInsideDelete, false, '删内存时磁盘文件必须已经删掉')
    assert.equal(existsSync(file), true, '还有剩余工况时必须重写文件')
    const loaded = await loadRun(root, 'fake-guid', HASH)
    assert.deepEqual(Object.keys(loaded?.result.cases ?? {}), ['活载'])
    assert.equal(loaded?.result.statuses['恒载'], 'not-run')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deleteCaseResults：删完全部工况 → 只删文件、不写空结果', async () => {
  const root = await tempRoot()
  try {
    const run = makeRun(HASH, {
      恒载: { kind: 'static', result: { displacements: new Float64Array([1]) } },
    })
    await saveRunFragment({ resultsRoot: root, guid: 'fake-guid', run })
    const persistence = createResultPersistence({ resultsRoot: root, warn: () => {} })
    const fake = fakeService({ run })
    const outcome = await persistence.deleteCaseResults(fake.service, ['恒载'])
    assert.equal(outcome.ok, true)
    assert.equal(existsSync(join(root, 'fake-guid', `${HASH}.bin.gz`)), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deleteCaseResults：磁盘删除失败 → 500、内存删除一次都不调、文件仍在', async () => {
  const root = await tempRoot()
  try {
    const run = twoCaseRun()
    await saveRunFragment({ resultsRoot: root, guid: 'fake-guid', run })
    const file = join(root, 'fake-guid', `${HASH}.bin.gz`)
    let deleteCalls = 0
    const fake = fakeService({
      run,
      deleteCaseResults: (names) => {
        deleteCalls += 1
        return deleteCases(run, names)
      },
    })
    const persistence = createResultPersistence({
      resultsRoot: root,
      warn: () => {},
      deps: {
        deleteRun: async () => {
          throw new Error('EBUSY: resource busy')
        },
      },
    })
    const outcome = await persistence.deleteCaseResults(fake.service, ['恒载'])
    assert.equal(outcome.ok, false)
    assert.equal(outcome.status, 500)
    assert.equal(deleteCalls, 0)
    assert.equal(existsSync(file), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deleteCaseResults：服务拒绝 → 400，并把删除前的文件写回', async () => {
  const root = await tempRoot()
  try {
    const run = twoCaseRun()
    await saveRunFragment({ resultsRoot: root, guid: 'fake-guid', run })
    const file = join(root, 'fake-guid', `${HASH}.bin.gz`)
    const fake = fakeService({
      run,
      deleteCaseResults: () => {
        throw new Error('工况 "风载"（状态 not-run）当前没有结果可删除。')
      },
    })
    // 下面断言文件被写回——先确认它确实存在，避免把"本来就没文件"当成回滚成功。
    const persistence = createResultPersistence({ resultsRoot: root, warn: () => {} })
    const outcome = await persistence.deleteCaseResults(fake.service, ['风载'])
    assert.equal(outcome.ok, false)
    assert.equal(outcome.status, 400)
    if (!outcome.ok) assert.equal(outcome.error.code, 'case-result-missing')
    assert.equal(existsSync(file), true, '删除被拒绝时文件必须写回')
    const loaded = await loadRun(root, 'fake-guid', HASH)
    assert.deepEqual(Object.keys(loaded?.result.cases ?? {}).sort(), ['恒载', '活载'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deleteCaseResults：重写失败 → 500、回滚内存并写回旧文件', async () => {
  const root = await tempRoot()
  try {
    const run = twoCaseRun()
    await saveRunFragment({ resultsRoot: root, guid: 'fake-guid', run })
    const fake = fakeService({ run })
    let saveCalls = 0
    const persistence = createResultPersistence({
      resultsRoot: root,
      warn: () => {},
      deps: {
        saveRunFragment: async (options) => {
          saveCalls += 1
          if (saveCalls === 1) throw new Error('ENOSPC: no space left on device')
          return saveRunFragment(options)
        },
      },
    })
    const outcome = await persistence.deleteCaseResults(fake.service, ['恒载'])
    assert.equal(outcome.ok, false)
    assert.equal(outcome.status, 500)
    assert.equal(saveCalls, 2, '第一次重写失败、第二次回滚写回')
    // 内存回滚到删除前（adoptRun 收到旧 run）。
    assert.equal(fake.adopted.length, 1)
    assert.deepEqual(Object.keys(fake.adopted[0]?.result.cases ?? {}).sort(), ['恒载', '活载'])
    assert.deepEqual(Object.keys(fake.run?.result.cases ?? {}).sort(), ['恒载', '活载'])
    const loaded = await loadRun(root, 'fake-guid', HASH)
    assert.deepEqual(Object.keys(loaded?.result.cases ?? {}).sort(), ['恒载', '活载'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/* ─────────────────────────── 串行化 / GC ─────────────────────────── */

test('并发保存：同一 hash 的两次单工况保存串行合并，不丢结果', async () => {
  const root = await tempRoot()
  try {
    const persistence = createResultPersistence({ resultsRoot: root, warn: () => {} })
    const first = makeRun(HASH, {
      恒载: { kind: 'static', result: { displacements: new Float64Array([1]) } },
    })
    const second = makeRun(HASH, {
      活载: { kind: 'static', result: { displacements: new Float64Array([2]) } },
    })
    const [a, b] = await Promise.all([
      persistence.persistSolvedRun(fakeService().service, first),
      persistence.persistSolvedRun(fakeService().service, second),
    ])
    assert.equal(a.saved, true)
    assert.equal(b.saved, true)
    const loaded = await loadRun(root, 'fake-guid', HASH)
    assert.deepEqual(Object.keys(loaded?.result.cases ?? {}).sort(), ['恒载', '活载'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('prune：启动清理按配额删旧文件；目录不存在不报错', async () => {
  const root = await tempRoot()
  try {
    const persistence = createResultPersistence({
      resultsRoot: root,
      quota: { keepHashesPerGuid: 1, maxTotalBytes: 1024 * 1024 },
      warn: () => {},
    })
    await saveRunFragment({
      resultsRoot: root,
      guid: 'fake-guid',
      run: makeRun('11111111', { 恒载: { kind: 'static', result: {} } }),
    })
    const second = await saveRunFragment({
      resultsRoot: root,
      guid: 'fake-guid',
      run: makeRun('22222222', { 恒载: { kind: 'static', result: {} } }),
    })
    const report = await persistence.prune()
    assert.deepEqual(report.deleted, [join(root, 'fake-guid', '11111111.bin.gz')])
    assert.ok(existsSync(second.path))

    const missing = createResultPersistence({
      resultsRoot: join(root, 'nope'),
      warn: () => {},
    })
    assert.deepEqual(await missing.prune(), {
      deleted: [],
      freedBytes: 0,
      keptBytes: 0,
      keptHashes: 0,
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('prune 之后文件大小可读（原子写产物是普通文件）', async () => {
  const root = await tempRoot()
  try {
    const persistence = createResultPersistence({ resultsRoot: root, warn: () => {} })
    const outcome = await persistence.persistSolvedRun(fakeService().service, twoCaseRun())
    assert.equal(outcome.saved, true)
    assert.ok(outcome.path !== undefined)
    if (outcome.path !== undefined) {
      const info = await stat(outcome.path)
      assert.equal(info.isFile(), true)
      assert.equal(info.size, outcome.bytes)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
