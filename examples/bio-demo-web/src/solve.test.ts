/**
 * 求解入口（`solveRequest`）的**模式契约**：求解始终严格打开文档。
 *
 * 背景：工作台的 `open()` 有两档（`strict` / `editable`）。`editable` 是给
 * "文档坏了打不开 → 永远修不了"这条死锁用的：允许打开、禁止分析。求解入口
 * 如果跟着宽容，就会拿一份校验没过的文档算出数字——那正是 ADR-0017 §一
 * 要消灭的"按错误输入给出看似可信的结果"。
 *
 * 所以本文件锁两件事：
 *  1. 坏文档必须被求解入口拒绝（错误消息可操作）；
 *  2. 调用方显式传 `mode: 'editable'` 时，**不改变**打开方式，只在响应
 *     `notes` 里说明"已忽略"——静默忽略会让调用方以为宽容生效了。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CheckRegistry,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
} from '@zhuoju36/bio-struct-analysis'
import type { ProjectDocument } from '@zhuoju36/bio-struct-analysis'
import { StructWorkbench } from '@zhuoju36/bio-plugin-struct-workbench'

import { buildWorkspace } from './model.ts'
import { solveRequest } from './solve.ts'
import {
  FEMRS_PATH,
  FEMRS_SKIP,
  createTestWorkbench,
  fakeAnalysisService,
  sampleRun,
} from './struct-wiring-test-helpers.ts'

/**
 * 不带求解器的工作台。
 *
 * `open()` / `edit()` 不需要求解器；这里只验证"打开闸门"，
 * 所以不依赖 femrs 的 WASM 产物（那会让用例在未构建内核的环境里硬失败）。
 */
function createWorkbenchWithoutSolver(): StructWorkbench {
  return new StructWorkbench({
    solvers: new StructSolverRegistryImpl(),
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })
}

/** 门式刚架文档，但把第一个材料的 E 改成负数（内容层 error，不是文件层）。 */
function documentWithInvalidMaterial(): ProjectDocument {
  const base = buildWorkspace('portal-frame').document
  return {
    ...base,
    // 按索引改第一个材料：`noUncheckedIndexedAccess` 下不直接读 base.materials[0]。
    materials: base.materials.map((material, index) =>
      index === 0 ? { ...material, E: -1 } : material,
    ),
  }
}

test('求解：严格打开拒绝坏文档（E<0），消息指出问题码', async () => {
  const workbench = createWorkbenchWithoutSolver()

  await assert.rejects(
    solveRequest(workbench, { document: documentWithInvalidMaterial() }),
    /material-E-invalid/,
    '求解入口必须让严格校验先失败，不能把坏文档送进求解器',
  )
  // 拒绝后不留半开状态：工作台仍是"未打开"。
  assert.throws(() => workbench.document(), /还没有打开文档/)
})

test('求解：请求里 mode="editable" 不会放宽坏文档，仍然被严格拒绝', async () => {
  const workbench = createWorkbenchWithoutSolver()

  await assert.rejects(
    solveRequest(workbench, {
      document: documentWithInvalidMaterial(),
      mode: 'editable',
    }),
    /material-E-invalid/,
    'editable 只属于编辑修复路径；求解不能借它绕过校验',
  )
  assert.equal(workbench.analysisBlocked(), false, '拒绝后不应留下"只能编辑"状态')
})

test('求解：mode="editable" 被忽略——open() 收到的 options 是 undefined，响应记一条 note', async () => {
  const openOptions: unknown[] = []
  const service = fakeAnalysisService({
    open: (_document, options) => {
      openOptions.push(options)
    },
    run: async () => sampleRun(),
  })

  const response = await solveRequest(service, {
    workspace: 'portal-frame',
    mode: 'editable',
  })

  assert.deepEqual(
    openOptions,
    [undefined],
    '求解路径必须用缺省（strict）打开；给 open() 传 editable 等于把禁令带进求解',
  )
  assert.equal(response.notes.length, 1)
  assert.match(response.notes[0] ?? '', /editable/)
  assert.match(response.notes[0] ?? '', /严格/)
  // note 是附加信息，不应挤掉正常响应。
  assert.equal(response.solverId, 'stub-solver')
  assert.equal(response.inputHash, '0123abcd')
  assert.ok(response.cases.length > 0)
})

test('求解：未传 mode / 显式 mode="strict" 时 notes 为空（不制造噪音）', async () => {
  const service = fakeAnalysisService({
    open: () => {},
    run: async () => sampleRun(),
  })

  const withoutMode = await solveRequest(service, { workspace: 'portal-frame' })
  assert.deepEqual(withoutMode.notes, [])

  const explicitStrict = await solveRequest(service, {
    workspace: 'portal-frame',
    mode: 'strict',
  })
  assert.deepEqual(explicitStrict.notes, [], '显式 strict 与缺省同义，不需要说明')
})

test('求解：note 只在响应里说明一次，不改变文档/结果字段', async () => {
  const service = fakeAnalysisService({
    open: () => {},
    run: async () => sampleRun(),
  })

  const plain = await solveRequest(service, { workspace: 'portal-frame' })
  const withEditable = await solveRequest(service, {
    workspace: 'portal-frame',
    mode: 'editable',
  })

  // `guid` 由 `buildWorkspace` 每次生成，不能跨两次调用比对；只比受 mode 影响的字段。
  assert.equal(withEditable.document.formatVersion, plain.document.formatVersion)
  assert.equal(withEditable.document.name, plain.document.name)
  assert.equal(withEditable.inputHash, plain.inputHash)
  assert.equal(withEditable.solverId, plain.solverId)
  assert.deepEqual(withEditable.cases, plain.cases)
})

/* ─────────────── 端力表（localEndForces）的序列化契约 ─────────────── */

test('求解：localEndForces 转成普通数组，offsets 末项 = values 长度', async () => {
  const endForces = {
    values: new Float64Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
    offsets: new Uint32Array([0, 12]),
    elementIds: new Uint32Array([7]),
    bases: ['local'] as const,
    types: ['frame3d'] as const,
  }
  const run = sampleRun()
  const service = fakeAnalysisService({
    open: () => {},
    run: async () => ({
      ...run,
      result: {
        ...run.result,
        cases: { 恒载: { ...run.result.cases['恒载']!, localEndForces: endForces } },
      },
    }),
  })

  const response = await solveRequest(service, { workspace: 'portal-frame' })
  const solved = response.cases[0]
  assert.ok(solved !== undefined)
  assert.ok(solved.localEndForces !== undefined, '求解器给了端力就必须原样送到响应里')

  // `Float64Array` / `Uint32Array` 直接 JSON 化会变成 `{"0":…}` 对象，
  // 客户端 `length === undefined` 会判成"端力表长度不自洽"。
  assert.deepEqual(solved.localEndForces, {
    values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    offsets: [0, 12],
    elementIds: [7],
    bases: ['local'],
    types: ['frame3d'],
  })
  assert.ok(Array.isArray(solved.localEndForces.values), '值必须是普通数组')
  assert.ok(Array.isArray(solved.localEndForces.offsets), '偏移必须是普通数组')
  assert.ok(Array.isArray(solved.localEndForces.elementIds), '单元 id 必须是普通数组')
  // 长度自洽：offsets 是 CSR，末项必须等于 values 长度。
  assert.equal(
    solved.localEndForces.offsets[solved.localEndForces.offsets.length - 1],
    solved.localEndForces.values.length,
  )
})

test('求解：求解器没给端力时 localEndForces 缺省（不补空表）', async () => {
  const service = fakeAnalysisService({
    open: () => {},
    run: async () => sampleRun(),
  })

  const response = await solveRequest(service, { workspace: 'portal-frame' })
  const solved = response.cases[0]
  assert.ok(solved !== undefined)
  // "没算端力"不能被写成"端力为零"：补空表会让内力图画出一片零。
  assert.equal(Object.hasOwn(solved, 'localEndForces'), false)
  const roundTripped = JSON.parse(JSON.stringify(solved)) as Record<string, unknown>
  assert.equal('localEndForces' in roundTripped, false, 'JSON 往返后也必须真的没有这个键')
})

test(
  '真机：portal-frame 的求解响应带非空 localEndForces（局部 frame3d）',
  { skip: FEMRS_SKIP },
  async (t) => {
    const modulePath = FEMRS_PATH
    if (modulePath === undefined) {
      t.skip('未找到 femrs 产物')
      return
    }

    const workbench = createTestWorkbench(modulePath)
    const response = await solveRequest(workbench, { workspace: 'portal-frame' })
    const elementIds = buildWorkspace('portal-frame').derived.model.elements
      .map((element) => element.id)
      .sort((a, b) => a - b)

    for (const solved of response.cases) {
      const endForces = solved.localEndForces
      assert.ok(endForces !== undefined, `${solved.name}：真机静力求解必须导出端力表`)
      // 长度自洽（客户端 localElementEndForces 的同一条判据）。
      assert.equal(endForces.offsets[0], 0)
      assert.equal(endForces.offsets.length, endForces.elementIds.length + 1)
      assert.equal(endForces.bases.length, endForces.elementIds.length)
      assert.equal(endForces.types.length, endForces.elementIds.length)
      assert.equal(endForces.values.length, endForces.offsets[endForces.offsets.length - 1])

      // 门式刚架全是 frame3d：线性静力下端力口径必须是 local（局部 12 元组）。
      assert.deepEqual([...new Set(endForces.bases)], ['local'])
      assert.deepEqual([...new Set(endForces.types)], ['frame3d'])

      // elementIds 与派生模型的单元 id 一一对应（不是另一份编号）。
      assert.deepEqual(
        [...endForces.elementIds].sort((a, b) => a - b),
        elementIds,
        `${solved.name}：端力表的 elementIds 必须与派生出的单元 id 对应`,
      )
      t.diagnostic(
        `${solved.name}：${endForces.elementIds.length} 段 / ${endForces.values.length} 个数值`,
      )
    }

    assert.ok(
      response.cases.some((solved) => (solved.localEndForces?.values.length ?? 0) > 0),
      '至少要有一个工况给出非空端力表，否则内力图仍然没有数据',
    )
  },
)
