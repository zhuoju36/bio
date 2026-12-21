/**
 * 结果持久化存储（`result-store.ts`）的契约测试。
 *
 * 钉住的决策点：
 *
 *  1. **roundtrip 原样**：`Float64Array` 位移/振型/时程历史、嵌套对象读回来仍是
 *     同一份数据（这是选 `v8.serialize` 而不是 JSON 的理由）；文件路径
 *     `<root>/<guidSafe>/<hash>.bin.gz` 固定；
 *  2. **合并语义**：单工况求解保留同一 inputHash 下其它工况，同名被新结果覆盖，
 *     顶层与 provenance 取新 run；inputHash 不同不合并；
 *  3. **坏文件**：坏 gzip / 坏魔数 / Node 大版本不匹配 / guid 不符 → 返回 null、
 *     删除文件、记 warning，而不是抛异常；
 *  4. **路径安全**：`..`、绝对路径、非十六进制 hash 拒绝；guid 非法字符替换而
 *     不是当路径；symlink 目录 / 文件拒绝（不越过 resultsRoot）；
 *  5. **GC**：每 guid 保留最近 N 个 hash、全局字节上限从最旧删；缺目录不报错；
 *  6. **原子写**：写完后目录里没有 `.tmp` 残留。
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, sep } from 'node:path'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { serialize } from 'node:v8'

import { isEnvelopeCaseResult } from '@building-in-one/bio-struct-analysis'
import type { CaseOutcome, CaseStatus } from '@building-in-one/bio-struct-analysis'
import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'

import {
  DEFAULT_KEEP_HASHES_PER_GUID,
  DEFAULT_MAX_TOTAL_BYTES,
  ResultStoreError,
  currentNodeMajor,
  deleteRun,
  guidSegmentOf,
  hashSegmentOf,
  loadRun,
  mergeRuns,
  pruneResults,
  resolveResultQuota,
  resolveResultsRoot,
  saveRunFragment,
} from './result-store.ts'
import { DIRECTORY_LINK_TYPE, fileSymlinkOrSkipAsync } from './test-platform.ts'

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'bio-result-store-'))
}

function finishedStatuses(names: readonly string[]): Record<string, CaseStatus> {
  const statuses: Record<string, CaseStatus> = {}
  for (const name of names) statuses[name] = 'finished'
  return statuses
}

/** 造一份最小但带齐四张表的 AnalysisRun。 */
function makeRun(
  inputHash: string,
  cases: Readonly<Record<string, CaseOutcome>>,
  overrides: Partial<AnalysisRun> = {},
): AnalysisRun {
  return {
    solverId: 'test-solver',
    inputHash,
    dofs: 6,
    derivedFingerprint: 'test/v1',
    result: {
      cases,
      combinations: {},
      statuses: finishedStatuses(Object.keys(cases)),
      problems: {},
      provenance: {
        solverId: 'test-solver',
        solverVersion: '1.2.3',
        kernelVersion: 'test-kernel',
        inputHash,
        elementTypes: ['frame'],
        timestamp: '2026-01-01T00:00:00.000Z',
      },
    },
    elapsedMs: 42,
    ranAt: '2026-01-01T00:00:01.000Z',
    ...overrides,
  }
}

/** 一份覆盖 TypedArray / 嵌套对象 / 模态 / 时程的结果。 */
function richRun(inputHash: string): AnalysisRun {
  const cases: Record<string, CaseOutcome> = {
    恒载: {
      kind: 'static',
      result: {
        displacements: new Float64Array([1.5, -2.25, 0, 1e-9, 0, 0]),
        reactions: new Float64Array([3, 4]),
        springForces: new Float64Array([0, 0.5]),
      },
    },
    模态: {
      kind: 'modal',
      modal: {
        frequencies: [1.25, 3.5],
        eigenvalues: [61.7, 483.6],
        modes: [new Float64Array([0.1, -0.2, 0.3]), new Float64Array([0.4, 0.5, -0.6])],
        massParticipation: [{ direction: 0, ratios: [0.6, 0.3] }],
        converged: true,
      },
    },
    时程: {
      kind: 'time-history',
      timeHistory: {
        dt: 0.01,
        steps: 2,
        times: [0, 0.01, 0.02],
        displacements: [
          new Float64Array([0, 0, 0]),
          new Float64Array([0.001, -0.002, 0.003]),
          new Float64Array([0.004, -0.005, 0.006]),
        ],
        velocities: [new Float64Array([0, 0, 0]), new Float64Array([0.1, 0.2, 0.3])],
        peak: [{ dof: 0, value: 0.004, time: 0.02 }],
      },
    },
  }
  return makeRun(inputHash, cases, {
    result: {
      cases,
      combinations: {
        基本组合: {
          displacements: new Float64Array([9, 8, 7]),
        },
      },
      statuses: { ...finishedStatuses(Object.keys(cases)), 基本组合: 'finished' },
      problems: { 风载: { status: 'not-run', code: 'case-missing', message: '文档里没有这条工况' } },
      provenance: {
        solverId: 'test-solver',
        solverVersion: '2.0.0',
        inputHash,
        elementTypes: ['frame', 'shell'],
        residual: { max: 1e-9, norm: 2e-7 },
        timestamp: '2026-02-02T00:00:00.000Z',
      },
    },
  })
}

/* ─────────────────────────── roundtrip ─────────────────────────── */

test('roundtrip：TypedArray / 模态 / 时程 / 嵌套对象原样读回', async () => {
  const root = await tempRoot()
  try {
    const guid = 'e5c1f2a9-0000-4000-8000-123456789abc'
    const hash = 'deadbeef'
    const run = richRun(hash)
    const saved = await saveRunFragment({ resultsRoot: root, guid, run })
    assert.equal(
      saved.path,
      join(root, guidSegmentOf(guid), `${hash}.bin.gz`),
      '路径必须是 <root>/<guidSafe>/<hash>.bin.gz',
    )
    assert.equal(saved.merged, false)
    assert.ok(saved.bytes > 0)

    const loaded = await loadRun(root, guid, hash)
    assert.notEqual(loaded, null)
    if (loaded === null) return
    // 顶层字段逐项一致。
    assert.equal(loaded.solverId, run.solverId)
    assert.equal(loaded.inputHash, hash)
    assert.equal(loaded.dofs, 6)
    assert.equal(loaded.derivedFingerprint, run.derivedFingerprint)
    assert.equal(loaded.elapsedMs, 42)
    assert.equal(loaded.ranAt, run.ranAt)
    // provenance 深比较（含 residual 嵌套）。
    assert.deepEqual(loaded.result.provenance, run.result.provenance)
    assert.deepEqual(loaded.result.problems, run.result.problems)

    const staticCase = loaded.result.cases['恒载']
    assert.equal(staticCase?.kind, 'static')
    if (staticCase?.kind !== 'static') return
    assert.ok(staticCase.result.displacements instanceof Float64Array, '位移必须还是 Float64Array')
    assert.deepEqual([...(staticCase.result.displacements ?? [])], [1.5, -2.25, 0, 1e-9, 0, 0])
    assert.ok(staticCase.result.reactions instanceof Float64Array)
    assert.deepEqual([...(staticCase.result.reactions ?? [])], [3, 4])
    assert.ok(staticCase.result.springForces instanceof Float64Array)

    const modal = loaded.result.cases['模态']
    assert.equal(modal?.kind, 'modal')
    if (modal?.kind !== 'modal') return
    assert.deepEqual(modal.modal.frequencies, [1.25, 3.5])
    assert.ok(modal.modal.modes[0] instanceof Float64Array)
    assert.deepEqual([...(modal.modal.modes[0] ?? [])], [0.1, -0.2, 0.3])
    assert.deepEqual(modal.modal.massParticipation, [{ direction: 0, ratios: [0.6, 0.3] }])

    const th = loaded.result.cases['时程']
    assert.equal(th?.kind, 'time-history')
    if (th?.kind !== 'time-history') return
    assert.equal(th.timeHistory.dt, 0.01)
    assert.equal(th.timeHistory.steps, 2)
    assert.ok(th.timeHistory.displacements[2] instanceof Float64Array)
    assert.deepEqual([...(th.timeHistory.displacements[2] ?? [])], [0.004, -0.005, 0.006])
    assert.ok(th.timeHistory.velocities?.[1] instanceof Float64Array)
    assert.deepEqual(th.timeHistory.peak, [{ dof: 0, value: 0.004, time: 0.02 }])

    const combinationRaw = loaded.result.combinations['基本组合']
    if (combinationRaw === undefined || isEnvelopeCaseResult(combinationRaw)) {
      throw new Error('普通静力组合应是 CaseResult')
    }
    const combination = combinationRaw
    assert.ok(combination?.displacements instanceof Float64Array)
    assert.deepEqual([...(combination?.displacements ?? [])], [9, 8, 7])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/* ─────────────────────────── 合并 ─────────────────────────── */

test('merge：单工况求解保留其它工况，同名覆盖，顶层取新 run', async () => {
  const root = await tempRoot()
  try {
    const guid = 'merge-guid'
    const hash = 'abc12345'
    const first = makeRun(hash, {
      恒载: { kind: 'static', result: { displacements: new Float64Array([1, 1]) } },
      活载: { kind: 'static', result: { displacements: new Float64Array([2, 2]) } },
    })
    await saveRunFragment({ resultsRoot: root, guid, run: first })

    const second = makeRun(
      hash,
      {
        恒载: { kind: 'static', result: { displacements: new Float64Array([9, 9]) } },
      },
      {
        ranAt: '2026-03-03T00:00:00.000Z',
        elapsedMs: 7,
        result: {
          cases: {
            恒载: { kind: 'static', result: { displacements: new Float64Array([9, 9]) } },
          },
          combinations: {},
          // 真实部分工况求解：求解器把没跑的「活载」标成 not-run。
          statuses: { 恒载: 'finished', 活载: 'not-run' },
          problems: {},
          provenance: {
            solverId: 'test-solver',
            solverVersion: '9.9.9',
            inputHash: hash,
            elementTypes: ['frame'],
            timestamp: '2026-03-03T00:00:00.000Z',
          },
        },
      },
    )
    const saved = await saveRunFragment({ resultsRoot: root, guid, run: second })
    assert.equal(saved.merged, true)

    const loaded = await loadRun(root, guid, hash)
    assert.notEqual(loaded, null)
    if (loaded === null) return
    // 两条工况都在；恒载是第二次数值，活载保留第一次。
    assert.deepEqual(Object.keys(loaded.result.cases).sort(), ['恒载', '活载'])
    const heng = loaded.result.cases['恒载']
    assert.equal(heng?.kind, 'static')
    if (heng?.kind === 'static') {
      assert.deepEqual([...(heng.result.displacements ?? [])], [9, 9])
    }
    const huo = loaded.result.cases['活载']
    assert.equal(huo?.kind, 'static')
    if (huo?.kind === 'static') {
      assert.deepEqual([...(huo.result.displacements ?? [])], [2, 2])
    }
    // 顶层与 provenance 取新 run。
    assert.equal(loaded.ranAt, second.ranAt)
    assert.equal(loaded.elapsedMs, 7)
    assert.equal(loaded.result.provenance.solverVersion, '9.9.9')
    // 没跑的工况只是 not-run，不能把保留下来的旧结果在界面上变成“未运行”。
    assert.equal(loaded.result.statuses['恒载'], 'finished')
    assert.equal(loaded.result.statuses['活载'], 'finished')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('mergeRuns：inputHash 不同拒绝合并，直接返回新 run', () => {
  const previous = makeRun('aaaa1111', {
    恒载: { kind: 'static', result: { displacements: new Float64Array([1]) } },
  })
  const next = makeRun('bbbb2222', {
    活载: { kind: 'static', result: { displacements: new Float64Array([2]) } },
  })
  const merged = mergeRuns(previous, next)
  assert.equal(merged.inputHash, 'bbbb2222')
  assert.deepEqual(Object.keys(merged.result.cases), ['活载'])
})

test('不同 inputHash 写不同文件，互不覆盖', async () => {
  const root = await tempRoot()
  try {
    const guid = 'multi-hash'
    const first = makeRun('11111111', {
      恒载: { kind: 'static', result: { displacements: new Float64Array([1]) } },
    })
    const second = makeRun('22222222', {
      活载: { kind: 'static', result: { displacements: new Float64Array([2]) } },
    })
    await saveRunFragment({ resultsRoot: root, guid, run: first })
    await saveRunFragment({ resultsRoot: root, guid, run: second })
    const files = await readdir(join(root, guidSegmentOf(guid)))
    assert.deepEqual(files.sort(), ['11111111.bin.gz', '22222222.bin.gz'])
    assert.notEqual(await loadRun(root, guid, '11111111'), null)
    assert.notEqual(await loadRun(root, guid, '22222222'), null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/* ─────────────────────────── 坏文件 ─────────────────────────── */

function rawFile(header: Record<string, unknown>, body: Buffer): Buffer {
  return gzipSync(
    Buffer.concat([
      Buffer.from('BIORS1\n', 'utf8'),
      Buffer.from(JSON.stringify(header), 'utf8'),
      Buffer.from('\n', 'utf8'),
      body,
    ]),
  )
}

function validHeader(inputHash: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    formatVersion: 1,
    nodeMajor: currentNodeMajor(),
    savedAt: '2026-01-01T00:00:00.000Z',
    guid: 'corrupt-guid',
    inputHash,
    ...overrides,
  }
}

test('坏 gzip：load 返回 null、删除文件、记 warning', async () => {
  const root = await tempRoot()
  try {
    const guid = 'corrupt-guid'
    const hash = 'abcd0001'
    const file = join(root, guidSegmentOf(guid), `${hash}.bin.gz`)
    await mkdir(join(root, guidSegmentOf(guid)), { recursive: true })
    await writeFile(file, Buffer.from('this is not gzip', 'utf8'))
    const warnings: string[] = []
    const loaded = await loadRun(root, guid, hash, { warn: (message) => warnings.push(message) })
    assert.equal(loaded, null)
    await assert.rejects(stat(file), '坏文件必须被删除')
    assert.ok(warnings.some((message) => message.includes('无效')), warnings.join('\n'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('坏魔数 / Node 大版本不匹配 / guid 不符：都返回 null 并删除', async () => {
  const root = await tempRoot()
  try {
    const guid = 'corrupt-guid'
    const validRun = makeRun('abcd0002', {})
    const cases: { readonly hash: string; readonly buffer: Buffer }[] = [
      {
        hash: 'abcd0002',
        // 魔数不对。
        buffer: gzipSync(
          Buffer.concat([
            Buffer.from('XXXX\n', 'utf8'),
            Buffer.from(JSON.stringify(validHeader('abcd0002')), 'utf8'),
            Buffer.from('\n', 'utf8'),
            serialize(validRun),
          ]),
        ),
      },
      {
        hash: 'abcd0003',
        buffer: rawFile(
          validHeader('abcd0003', { nodeMajor: String(Number(currentNodeMajor()) + 1) }),
          serialize(makeRun('abcd0003', {})),
        ),
      },
      {
        hash: 'abcd0004',
        buffer: rawFile(
          validHeader('abcd0004', { guid: 'some-other-guid' }),
          serialize(makeRun('abcd0004', {})),
        ),
      },
      {
        hash: 'abcd0005',
        buffer: rawFile(validHeader('abcd0005', { formatVersion: 99 }), serialize(makeRun('abcd0005', {}))),
      },
    ]
    for (const item of cases) {
      const dir = join(root, guidSegmentOf(guid))
      await mkdir(dir, { recursive: true })
      const file = join(dir, `${item.hash}.bin.gz`)
      await writeFile(file, item.buffer)
      const warnings: string[] = []
      const loaded = await loadRun(root, guid, item.hash, { warn: (message) => warnings.push(message) })
      assert.equal(loaded, null, `${item.hash} 必须判为无效`)
      await assert.rejects(stat(file), `${item.hash} 的坏文件必须被删除`)
      assert.ok(warnings.length > 0, `${item.hash} 必须留下 warning`)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('文件不存在：load 返回 null 且不记 warning（正常“没有结果”）', async () => {
  const root = await tempRoot()
  try {
    const warnings: string[] = []
    const loaded = await loadRun(root, 'missing-guid', 'feedface', {
      warn: (message) => warnings.push(message),
    })
    assert.equal(loaded, null)
    assert.deepEqual(warnings, [])
    assert.equal(await deleteRun(root, 'missing-guid', 'feedface'), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/* ─────────────────────────── 路径安全 ─────────────────────────── */

test('guid / hash 非法输入拒绝（目录穿越、绝对路径、非十六进制）', async () => {
  const root = await tempRoot()
  try {
    for (const guid of ['..', '../escape', '/tmp/escape', 'a/../b']) {
      await assert.rejects(loadRun(root, guid, 'deadbeef'), ResultStoreError, `guid=${guid}`)
    }
    for (const hash of ['../x', 'not-hex', '', '/tmp/x']) {
      await assert.rejects(loadRun(root, 'safe-guid', hash), ResultStoreError, `hash=${hash}`)
    }
    await assert.rejects(
      saveRunFragment({ resultsRoot: root, guid: '..', run: makeRun('deadbeef', {}) }),
      ResultStoreError,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('guid 非法字符替换为 _，文件仍在 resultsRoot 内', async () => {
  const root = await tempRoot()
  try {
    const guid = '项目/2026?A'
    const saved = await saveRunFragment({
      resultsRoot: root,
      guid,
      run: makeRun('cafebabe', {}),
    })
    assert.equal(
      saved.path,
      join(root, '___2026_A', 'cafebabe.bin.gz'),
      '非 [A-Za-z0-9._-] 字符逐个替换',
    )
    assert.ok(saved.path.startsWith(root + sep))
    assert.notEqual(await loadRun(root, guid, 'cafebabe'), null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('symlink 的 guid 目录 / 结果文件：拒绝写、不跟随读', async (t) => {
  const root = await tempRoot()
  const outside = await tempRoot()
  const guid = 'evil'
  const guidDir = join(root, guidSegmentOf(guid))
  try {
    // 1) 结果文件本身是 symlink：必须是被拒绝覆盖的**文件**软链，junction 只能指向
    //    目录，替代不了（Windows 无创建特权时由 helper 显式 skip 并说明原因）。
    await mkdir(guidDir, { recursive: true })
    const outsideFile = join(outside, 'target.bin.gz')
    await writeFile(outsideFile, Buffer.from('keep me', 'utf8'))
    if (!(await fileSymlinkOrSkipAsync(t, outsideFile, join(guidDir, 'deadbeef.bin.gz')))) return
    await assert.rejects(
      saveRunFragment({ resultsRoot: root, guid, run: makeRun('deadbeef', {}) }),
      ResultStoreError,
    )
    assert.equal(await loadRun(root, guid, 'deadbeef'), null)
    assert.equal((await stat(outsideFile)).size, 7, '根目录外的目标文件不能被改写')

    // 2) guid 目录本身是 symlink：用目录软链（Windows 上 junction，创建不需要特权）。
    await rm(guidDir, { recursive: true, force: true })
    await symlink(outside, guidDir, DIRECTORY_LINK_TYPE)
    await assert.rejects(
      saveRunFragment({ resultsRoot: root, guid, run: makeRun('deadbeef', {}) }),
      ResultStoreError,
    )
    assert.equal(await loadRun(root, guid, 'deadbeef'), null)
    assert.deepEqual(
      await readdir(outside),
      ['target.bin.gz'],
      '不得顺着链接写到根目录之外',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

/* ─────────────────────────── 原子写 ─────────────────────────── */

test('原子写：写完后没有 .tmp 残留，重复保存也不留', async () => {
  const root = await tempRoot()
  try {
    const guid = 'atomic'
    await saveRunFragment({ resultsRoot: root, guid, run: makeRun('12345678', {}) })
    await saveRunFragment({
      resultsRoot: root,
      guid,
      run: makeRun('12345678', {
        恒载: { kind: 'static', result: { displacements: new Float64Array([1]) } },
      }),
    })
    const files = await readdir(join(root, guidSegmentOf(guid)))
    assert.deepEqual(files, ['12345678.bin.gz'])
    assert.ok(files.every((name) => !name.endsWith('.tmp')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/* ─────────────────────────── GC / 配额 ─────────────────────────── */

test('prune：每个 guid 只保留最近 N 个 hash（按 mtime）', async () => {
  const root = await tempRoot()
  try {
    const guid = 'prune-guid'
    const hashes = ['11111111', '22222222', '33333333', '44444444']
    for (const [index, hash] of hashes.entries()) {
      await saveRunFragment({
        resultsRoot: root,
        guid,
        run: makeRun(hash, {
          恒载: { kind: 'static', result: { displacements: new Float64Array([index]) } },
        }),
      })
      // 让 mtime 明确递增：h0 最旧、h3 最新。
      const file = join(root, guidSegmentOf(guid), `${hash}.bin.gz`)
      const time = new Date(1_700_000_000_000 + index * 60_000)
      await utimes(file, time, time)
    }
    const report = await pruneResults(root, { keepHashesPerGuid: 2 })
    assert.deepEqual(
      report.deleted.map((path) => basename(path)).sort(),
      ['11111111.bin.gz', '22222222.bin.gz'],
    )
    const remaining = (await readdir(join(root, guidSegmentOf(guid)))).sort()
    assert.deepEqual(remaining, ['33333333.bin.gz', '44444444.bin.gz'])
    assert.equal(report.keptHashes, 2)
    assert.ok(report.freedBytes > 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('prune：全局字节上限从最旧开始删；缺目录返回空报告', async () => {
  const root = await tempRoot()
  try {
    const first = await saveRunFragment({
      resultsRoot: root,
      guid: 'a',
      run: makeRun('aaaa0001', {
        恒载: { kind: 'static', result: { displacements: new Float64Array([1, 2, 3]) } },
      }),
    })
    const second = await saveRunFragment({
      resultsRoot: root,
      guid: 'b',
      run: makeRun('bbbb0001', {
        恒载: { kind: 'static', result: { displacements: new Float64Array([4, 5, 6]) } },
      }),
    })
    const firstTime = new Date(1_700_000_000_000)
    const secondTime = new Date(1_700_000_100_000)
    await utimes(first.path, firstTime, firstTime)
    await utimes(second.path, secondTime, secondTime)
    const firstSize = (await stat(first.path)).size
    const secondSize = (await stat(second.path)).size
    const cap = firstSize + secondSize - 1
    const report = await pruneResults(root, { keepHashesPerGuid: 10, maxTotalBytes: cap })
    assert.deepEqual(report.deleted, [first.path], '最旧的先删')
    assert.equal(await loadRun(root, 'a', 'aaaa0001'), null)
    assert.notEqual(await loadRun(root, 'b', 'bbbb0001'), null)

    const empty = await pruneResults(join(root, 'does-not-exist'), {})
    assert.deepEqual(empty, { deleted: [], freedBytes: 0, keptBytes: 0, keptHashes: 0 })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('prune：不跟随 symlink 的 guid 目录', async () => {
  const root = await tempRoot()
  const outside = await tempRoot()
  try {
    const file = join(outside, 'deadbeef.bin.gz')
    await writeFile(file, Buffer.from('outside', 'utf8'))
    await symlink(outside, join(root, 'linked-guid'), DIRECTORY_LINK_TYPE)
    const report = await pruneResults(root, { keepHashesPerGuid: 0, maxTotalBytes: 0 })
    assert.deepEqual(report.deleted, [])
    assert.equal((await stat(file)).size, 7, '根目录外的文件不能被 GC 删掉')
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

/* ─────────────────────────── 配置 ─────────────────────────── */

test('resolveResultsRoot：BIO_RESULTS_DIR 优先，否则 <DATA_DIR>/struct-results', () => {
  // 期望值用 join 拼，不写 '/data/...'：posix 字面量在 Windows 上会被 join 换成反斜杠。
  const dataDir = join(tmpdir(), 'bio-results-data')
  const custom = join(tmpdir(), 'bio-results-custom')
  assert.equal(resolveResultsRoot(dataDir, {}), join(dataDir, 'struct-results'))
  assert.equal(resolveResultsRoot(dataDir, { BIO_RESULTS_DIR: custom }), custom)
  assert.equal(resolveResultsRoot(dataDir, { BIO_RESULTS_DIR: '' }), join(dataDir, 'struct-results'))
})

test('resolveResultQuota：env 覆盖；非法值回落默认', () => {
  assert.deepEqual(resolveResultQuota({}), {
    keepHashesPerGuid: DEFAULT_KEEP_HASHES_PER_GUID,
    maxTotalBytes: DEFAULT_MAX_TOTAL_BYTES,
  })
  assert.deepEqual(
    resolveResultQuota({ BIO_RESULTS_KEEP_HASHES: '5', BIO_RESULTS_MAX_BYTES: '1048576' }),
    { keepHashesPerGuid: 5, maxTotalBytes: 1_048_576 },
  )
  for (const bad of ['0', '-3', '1.5', 'abc', '']) {
    assert.deepEqual(
      resolveResultQuota({ BIO_RESULTS_KEEP_HASHES: bad, BIO_RESULTS_MAX_BYTES: bad }),
      { keepHashesPerGuid: DEFAULT_KEEP_HASHES_PER_GUID, maxTotalBytes: DEFAULT_MAX_TOTAL_BYTES },
      `非法值 ${JSON.stringify(bad)}`,
    )
  }
})

test('guidSegmentOf / hashSegmentOf 的边界输入', () => {
  assert.equal(guidSegmentOf('normal-Guid_1.2'), 'normal-Guid_1.2')
  assert.throws(() => guidSegmentOf(''), ResultStoreError)
  assert.throws(() => guidSegmentOf('  '), ResultStoreError)
  assert.throws(() => guidSegmentOf('a/..'), ResultStoreError)
  assert.throws(() => hashSegmentOf(''), ResultStoreError)
  assert.throws(() => hashSegmentOf('0x1234'), ResultStoreError)
  assert.throws(() => hashSegmentOf('123 4'), ResultStoreError)
  assert.equal(hashSegmentOf('AbCd12'), 'AbCd12')
})
