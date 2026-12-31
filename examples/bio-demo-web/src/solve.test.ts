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
import { runTool } from '@building-in-one/bio-core'
import { structTools } from '@building-in-one/bio-plugin-struct-tools'
import { caseResultOf } from '@building-in-one/bio-struct-analysis'
import { test } from 'node:test'

import {
  CheckRegistry,
  FORMAT_VERSION,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
} from '@building-in-one/bio-struct-analysis'
import type { ProjectDocumentV8, SolveResult } from '@building-in-one/bio-struct-analysis'
import { StructWorkbench } from '@building-in-one/bio-plugin-struct-workbench'
import { summarizeMemberForcesAcrossCases } from '@building-in-one/bio-plugin-struct-workbench/client/tables.js'

import { buildWorkspace } from './model.ts'
import { buildStructSnapshot } from './struct-snapshot.ts'
import { openSolveDocument, prepareSolveRequest, solveRequest, solveResponseOf } from './solve.ts'
import type { SerializedCaseOutcome, SerializedCaseResult } from './serialized-result.ts'
import {
  FEMRS_PATH,
  FEMRS_SKIP,
  createTestWorkbench,
  fakeAnalysisService,
  sampleRun,
} from './struct-wiring-test-helpers.ts'

type SolvedStaticCase = Extract<
  SerializedCaseOutcome,
  { readonly kind: 'static' | 'nonlinear' | 'p-delta' | 'arc-length' }
>

function isStaticLikeCase(entry: SerializedCaseOutcome): entry is SolvedStaticCase {
  return (
    entry.kind === 'static' ||
    entry.kind === 'nonlinear' ||
    entry.kind === 'p-delta' ||
    entry.kind === 'arc-length'
  )
}

/** 按工况名取静力类结果；缺失 / 类型不对时直接断言失败，便于定位。 */
function solvedCaseOf(
  response: { readonly cases: Readonly<Record<string, SerializedCaseOutcome>> },
  name = '恒载',
): SolvedStaticCase {
  const entry = response.cases[name]
  assert.ok(entry !== undefined, `响应里没有工况「${name}」`)
  assert.ok(isStaticLikeCase(entry), `工况「${name}」不是静力类结果：${entry.kind}`)
  return entry
}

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
function documentWithInvalidMaterial(): ProjectDocumentV8 {
  const base = buildWorkspace('portal-frame').document
  return {
    ...base,
    // 按索引改第一个材料：`noUncheckedIndexedAccess` 下不直接读 base.materials[0]。
    materials: base.materials.map((material, index) =>
      index === 0 ? { ...material, elastic: { ...material.elastic, E: -1 } } : material,
    ),
  }
}

test('求解：严格打开拒绝坏文档（E<0），消息指出问题码', async () => {
  const workbench = createWorkbenchWithoutSolver()

  await assert.rejects(
    solveRequest(workbench, { document: documentWithInvalidMaterial() }),
    /material-elastic-invalid/,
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
    /material-elastic-invalid/,
    'editable 只属于编辑修复路径；求解不能借它绕过校验',
  )
  assert.equal(workbench.analysisBlocked(), false, '拒绝后不应留下"只能编辑"状态')
})

test('求解：mode="editable" 被忽略——open() 只带 preserveResults（仍 strict），响应记一条 note', async () => {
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
    [{ preserveResults: true }],
    '求解路径必须用 strict 打开（没有 mode:editable）；preserveResults 只用于 B-03 合并旧结果',
  )
  assert.equal(response.notes.length, 1)
  assert.match(response.notes[0] ?? '', /editable/)
  assert.match(response.notes[0] ?? '', /严格/)
  // note 是附加信息，不应挤掉正常响应。
  assert.equal(response.solverId, 'stub-solver')
  assert.equal(response.inputHash, '0123abcd')
  assert.ok(Object.keys(response.cases).length > 0)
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

test('求解：显式提交当前 v10 文档原样接受（打开只接受当前格式或可迁移的 v9）', async () => {
  const opened: unknown[] = []
  const service = fakeAnalysisService({
    open: (document) => {
      opened.push(document)
    },
    run: async () => sampleRun(),
  })

  const v10 = buildWorkspace('portal-frame').document
  const fromV10 = await solveRequest(service, { document: v10 })
  assert.equal(fromV10.document.formatVersion, FORMAT_VERSION, '当前文档不该被降级成旧视图')
  const openedV10 = opened.at(-1) as ProjectDocumentV8
  assert.equal(openedV10.formatVersion, FORMAT_VERSION, '工作台打开的就是调用方提交的 v10 文档')
  assert.equal(openedV10.joints.length, v10.joints.length)
  assert.ok(Array.isArray(openedV10.members))
  // Link 已并入 members；调用方不再需要 toV6View 投影。
  assert.equal('links' in openedV10, false)

  // v8 及更早版本不再迁移：求解入口显式拒绝，不送进求解器。
  await assert.rejects(
    solveRequest(service, {
      document: { ...v10, formatVersion: 8 } as unknown as ProjectDocumentV8,
    }),
    /format-version-unsupported|只支持 v10/,
  )
})

test('求解：显式提交 v9 文档经唯一迁移按 v10 打开（I part 下翼缘补齐）', async () => {
  const opened: unknown[] = []
  const service = fakeAnalysisService({
    open: (document) => {
      opened.push(document)
    },
    run: async () => sampleRun(),
  })

  const current = JSON.parse(JSON.stringify(buildWorkspace('steel-frame').document)) as {
    formatVersion: number
    frameSections?: { parts?: Record<string, unknown>[] }[]
  }
  for (const section of current.frameSections ?? []) {
    for (const part of section.parts ?? []) {
      if (part['shape'] === 'I') {
        delete part['bottomFlangeWidth']
        delete part['bottomFlangeThickness']
      }
    }
  }
  current.formatVersion = 9

  const response = await solveRequest(service, { document: current })
  assert.equal(response.document.formatVersion, FORMAT_VERSION)
  const given = opened.at(-1) as ProjectDocumentV8
  assert.equal(given.formatVersion, FORMAT_VERSION)
  const hPart = given.frameSections.find((section) => section.name === 'H400×300×10×16')
    ?.parts[0]
  assert.ok(hPart?.shape === 'I')
  assert.equal(hPart.bottomFlangeWidth, hPart.flangeWidth)
  assert.equal(hPart.bottomFlangeThickness, hPart.flangeThickness)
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
        cases: {
          恒载: { kind: 'static', result: { ...caseResultOf(run.result, '恒载')!, localEndForces: endForces } },
        },
      },
    }),
  })

  const response = await solveRequest(service, { workspace: 'portal-frame' })
  const solved = solvedCaseOf(response)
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
  const solved = solvedCaseOf(response)
  assert.ok(solved !== undefined)
  // "没算端力"不能被写成"端力为零"：补空表会让内力图画出一片零。
  assert.equal(Object.hasOwn(solved, 'localEndForces'), false)
  const roundTripped = JSON.parse(JSON.stringify(solved)) as Record<string, unknown>
  assert.equal('localEndForces' in roundTripped, false, 'JSON 往返后也必须真的没有这个键')
})

/* ─────────────── 实体应力（solidStresses）的序列化契约（P5.1） ─────────────── */

test('求解：solidStresses 转成普通对象数组（含 6 分量与 centroid）', async () => {
  const solidStress = {
    element: 7,
    kind: 'hex8' as const,
    maxVonMises: 1.5e6,
    points: [
      { xi: 0, eta: 0, zeta: 0, sigma: [1.2e6, 2e5, 0, 0, 0, 0] as const, vonMises: 1.5e6 },
    ],
    centroid: {
      xi: 0,
      eta: 0,
      zeta: 0,
      sigma: [1.2e6, 2e5, 0, 0, 0, 0] as const,
      vonMises: 1.3e6,
    },
  }
  const run = sampleRun()
  const service = fakeAnalysisService({
    open: () => {},
    run: async () => ({
      ...run,
      result: {
        ...run.result,
        cases: {
          恒载: {
            kind: 'static',
            result: { ...caseResultOf(run.result, '恒载')!, solidStresses: [solidStress] },
          },
        },
      },
    }),
  })

  const response = await solveRequest(service, { workspace: 'portal-frame' })
  const solved = solvedCaseOf(response)
  assert.ok(solved !== undefined)
  assert.ok(solved.solidStresses !== undefined, '求解器给了应力就必须原样送到响应里')
  assert.equal(solved.solidStresses.length, 1)
  assert.equal(solved.solidStresses[0]?.kind, 'hex8')
  assert.equal(solved.solidStresses[0]?.maxVonMises, 1.5e6)
  assert.deepEqual(solved.solidStresses[0]?.centroid.sigma, [1.2e6, 2e5, 0, 0, 0, 0])
  // JSON 往返后仍是普通数组（元组不能变成 {"0":…} 对象）。
  const roundTripped = JSON.parse(JSON.stringify(solved.solidStresses)) as Array<{
    centroid: { sigma: unknown }
  }>
  assert.ok(Array.isArray(roundTripped[0]?.centroid.sigma))
})

test('求解：没有 solidStresses 时该键缺省（组合结果不叠加应力，不补空表）', async () => {
  const service = fakeAnalysisService({
    open: () => {},
    run: async () => sampleRun(),
  })
  const response = await solveRequest(service, { workspace: 'portal-frame' })
  const solved = solvedCaseOf(response)
  assert.ok(solved !== undefined)
  assert.equal(Object.hasOwn(solved, 'solidStresses'), false)
  const roundTripped = JSON.parse(JSON.stringify(solved)) as Record<string, unknown>
  assert.equal('solidStresses' in roundTripped, false)
})

/* ─────────────── 弹簧反力（springForces）的序列化契约 ─────────────── */

test('求解：springForces 转成普通数组（与快照同口径，客户端两处都读）', async () => {
  const run = sampleRun()
  const service = fakeAnalysisService({
    open: () => {},
    run: async () => ({
      ...run,
      result: {
        ...run.result,
        cases: {
          恒载: {
            kind: 'static',
            result: {
              ...caseResultOf(run.result, '恒载')!,
              springForces: new Float64Array([0, 0, -3000, 0, 0, 0]),
            },
          },
        },
      },
    }),
  })

  const response = await solveRequest(service, { workspace: 'portal-frame' })
  const solved = solvedCaseOf(response)
  assert.ok(solved !== undefined)
  // `Float64Array` 直接 JSON 化会变成 `{"0":0,…}`；客户端只认普通数组。
  assert.deepEqual(solved.springForces, [0, 0, -3000, 0, 0, 0])
  assert.ok(Array.isArray(solved.springForces))
  const roundTripped = JSON.parse(JSON.stringify(solved)) as Record<string, unknown>
  assert.deepEqual(roundTripped['springForces'], [0, 0, -3000, 0, 0, 0])
})

test('求解：求解器没给弹簧反力时 springForces 缺省（不补零数组，字段与快照对称）', async () => {
  const service = fakeAnalysisService({
    open: () => {},
    run: async () => sampleRun(),
  })

  const response = await solveRequest(service, { workspace: 'portal-frame' })
  const solved = solvedCaseOf(response)
  assert.ok(solved !== undefined)
  // 缺省 = "求解器没导出"，不是"弹簧反力为零"；补零数组会让界面显示成 0。
  assert.equal(Object.hasOwn(solved, 'springForces'), false)
  const roundTripped = JSON.parse(JSON.stringify(solved)) as Record<string, unknown>
  assert.equal('springForces' in roundTripped, false, 'JSON 往返后也必须真的没有这个键')
})

/* ─────────────── 端部位移（elementEndDisplacements）的序列化契约 ─────────────── */

test('求解：elementEndDisplacements 转成普通数组（12/单元、CSR 与 elementIds 对齐）', async () => {
  const local = [
    0.1, 0.2, -0.3, 0.01, 0.02, 0.03,
    -0.4, 0.5, -0.6, 0.04, 0.05, 0.06,
  ]
  const run = sampleRun()
  const service = fakeAnalysisService({
    open: () => {},
    run: async () => ({
      ...run,
      result: {
        ...run.result,
        cases: {
          恒载: {
            kind: 'static',
            result: {
              ...caseResultOf(run.result, '恒载')!,
              elementEndDisplacements: {
                values: Float64Array.from(local),
                offsets: Uint32Array.from([0, 12]),
                elementIds: Uint32Array.from([7]),
                bases: ['local'] as const,
                types: ['frame3d'] as const,
              },
            },
          },
        },
      },
    }),
  })

  const response = await solveRequest(service, { workspace: 'portal-frame' })
  const solved = solvedCaseOf(response)
  assert.ok(solved !== undefined)
  assert.deepEqual(solved.elementEndDisplacements, {
    values: local,
    offsets: [0, 12],
    elementIds: [7],
    bases: ['local'],
    types: ['frame3d'],
  })
  // 类型数组不能直接进 JSON（会变成 {"0":…}），客户端按普通数组切段。
  assert.ok(Array.isArray(solved.elementEndDisplacements?.values))
  assert.ok(Array.isArray(solved.elementEndDisplacements?.offsets))
  assert.ok(Array.isArray(solved.elementEndDisplacements?.elementIds))
  const offsets = solved.elementEndDisplacements!.offsets
  assert.equal(offsets[offsets.length - 1], solved.elementEndDisplacements!.values.length)
})

test('求解：组合结果同样序列化 elementEndDisplacements（有释放模型合成后下发）', async () => {
  const values = [0.1, 0.2, -0.3, 0.01, 0.02, 0.03, -0.4, 0.5, -0.6, 0.04, 0.05, 0.06]
  const run = sampleRun()
  const service = fakeAnalysisService({
    open: () => {},
    run: async () => ({
      ...run,
      result: {
        ...run.result,
        combinations: {
          基本组合: {
            ...caseResultOf(run.result, '恒载')!,
            elementEndDisplacements: {
              values: Float64Array.from(values),
              offsets: Uint32Array.from([0, 12]),
              elementIds: Uint32Array.from([7]),
              bases: ['local'] as const,
              types: ['frame3d'] as const,
            },
          },
        },
      },
    }),
  })

  const response = await solveRequest(service, { workspace: 'portal-frame' })
  const combinedRaw = response.combinations['基本组合']
  assert.ok(combinedRaw, '组合结果应出现在独立的 combinations 里')
  if ((combinedRaw as { readonly kind?: unknown }).kind === 'envelope') {
    throw new Error('普通静力组合不应是 envelope')
  }
  const combined = combinedRaw as SerializedCaseResult
  assert.deepEqual(combined.elementEndDisplacements, {
    values,
    offsets: [0, 12],
    elementIds: [7],
    bases: ['local'],
    types: ['frame3d'],
  })
})

test('求解：没有端位移时 elementEndDisplacements 缺省（无释放 / 旧产物都不补空表）', async () => {
  const service = fakeAnalysisService({
    open: () => {},
    run: async () => sampleRun(),
  })

  const response = await solveRequest(service, { workspace: 'portal-frame' })
  const solved = solvedCaseOf(response)
  assert.ok(solved !== undefined)
  assert.equal(Object.hasOwn(solved, 'elementEndDisplacements'), false)
  const roundTripped = JSON.parse(JSON.stringify(solved)) as Record<string, unknown>
  assert.equal('elementEndDisplacements' in roundTripped, false, 'JSON 往返后也必须真的没有这个键')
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

    for (const [name, solved] of Object.entries(response.cases)) {
      if (!isStaticLikeCase(solved)) continue
      const endForces = solved.localEndForces
      assert.ok(endForces !== undefined, `${name}：真机静力求解必须导出端力表`)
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
        `${name}：端力表的 elementIds 必须与派生出的单元 id 对应`,
      )
      t.diagnostic(
        `${name}：${endForces.elementIds.length} 段 / ${endForces.values.length} 个数值`,
      )
    }

    assert.ok(
      Object.values(response.cases).some(
        (entry) => isStaticLikeCase(entry) && (entry.localEndForces?.values.length ?? 0) > 0,
      ),
      '至少要有一个工况给出非空端力表，否则内力图仍然没有数据',
    )
  },
)

/* ─────────── 真机：门式刚架六类内力列的局部轴口径 ─────────── */

/**
 * 真机回归：**SAP2000 (u,v,w) 下梁和柱的平面内竖弯都在 M_w，剪力在 V_v**。
 *
 * 门式刚架（XZ 平面）中：
 *  - 水平梁（u=+X）：v=+Z, w=-Y，平面内弯曲绕 w，弯矩在 Mw（分量 5/11），剪力在 Vv（分量 1/7）；
 *  - 竖向柱（u=+Z）：v=+X, w=+Y，平面内弯曲同样绕 w，弯矩在 Mw，剪力在 Vv。
 *
 * 用例走**真实链路**（文档 → 派生 → femrs → `/api/solve` 序列化），
 * 再用客户端真实的 `summarizeMemberForcesAcrossCases` 汇总（六个分量
 * 各自取绝对值最大）。
 */
test(
  '真机：portal-frame 梁和柱的面内竖弯均在 M_w（Mv=0）、剪力在 V_v（Vw=0）',
  { skip: FEMRS_SKIP },
  async (t) => {
    if (FEMRS_PATH === undefined) {
      t.skip('未找到 femrs 产物')
      return
    }

    const workspace = buildWorkspace('portal-frame')
    const workbench = createTestWorkbench(FEMRS_PATH)
    const response = await solveRequest(workbench, { workspace: 'portal-frame' })

    // 构件 → 单元映射（与快照下发给浏览器的是同一份派生结果）。
    const memberToElements = new Map(
      [...workspace.derived.memberToElements.entries()].map(([memberId, elementIds]) => [
        memberId,
        [...elementIds],
      ]),
    )
    const cases: Record<string, { localEndForces?: unknown }> = {}
    for (const [name, solved] of Object.entries(response.cases)) {
      if (isStaticLikeCase(solved)) cases[name] = solved
    }

    // 客户端真实的"各工况、各单元、两端绝对值最大"包络。
    const forcesOf = (memberId: number) =>
      summarizeMemberForcesAcrossCases(
        Object.values(cases),
        memberToElements,
        memberId,
      )

    // portal-frame 的构件 id：1/4 是柱，2/3 是梁（见 src/model.ts）。
    for (const memberId of [2, 3]) {
      const forces = forcesOf(memberId)
      assert.ok(forces !== undefined, `梁 ${memberId} 应能读到内力`)
      if ('problem' in forces) assert.fail(forces.problem)
      assert.ok(Math.abs(forces.Mw) > 0, `梁 ${memberId} 的 M_w 必须非零（平面内竖弯）`)
      assert.equal(forces.Mv, 0, `梁 ${memberId} 的 M_v 应为 0（无面外弯矩）`)
      assert.ok(Math.abs(forces.Vv) > 0, `梁 ${memberId} 的 V_v 必须非零（平面内剪力）`)
      assert.equal(forces.Vw, 0, `梁 ${memberId} 的 V_w 应为 0`)
      t.diagnostic(`梁 #${memberId}: M_v=${forces.Mv} M_w=${forces.Mw} V_v=${forces.Vv} V_w=${forces.Vw}`)
    }
    for (const memberId of [1, 4]) {
      const forces = forcesOf(memberId)
      assert.ok(forces !== undefined, `柱 ${memberId} 应能读到内力`)
      if ('problem' in forces) assert.fail(forces.problem)
      assert.ok(Math.abs(forces.Mw) > 0, `柱 ${memberId} 的 M_w 必须非零（平面内弯曲）`)
      assert.equal(forces.Mv, 0, `柱 ${memberId} 的 M_v 应为 0`)
      t.diagnostic(`柱 #${memberId}: M_v=${forces.Mv} M_w=${forces.Mw} V_v=${forces.Vv} V_w=${forces.Vw}`)
    }
  },
)

/* ────────────────── P3：「运行选中工况」直通编排层 ────────────────── */

test('prepareSolveRequest：不存在的 caseName 在写流头之前就失败（B-12②）', () => {
  const service = fakeAnalysisService()
  const document = buildWorkspace('portal-frame').document
  // 存在：放行并原样记录 caseName。
  const prepared = prepareSolveRequest(service, { document, caseName: '恒载' })
  assert.equal(prepared.caseName, '恒载')
  // 不存在：纯参数校验失败，消息列出可用工况（HTTP 层据此回 4xx + case-not-found）。
  assert.throws(
    () => prepareSolveRequest(service, { document, caseName: '不存在的工况' }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /不存在，无法只解该工况/)
      assert.match(error.message, /恒载/)
      return true
    },
  )
})

test('prepareSolveRequest：caseNames 批量校验（存在性、非空、唯一、与 caseName 互斥）', () => {
  const service = fakeAnalysisService()
  const document = buildWorkspace('portal-frame').document

  const prepared = prepareSolveRequest(service, {
    document,
    caseNames: ['恒载', '风载'],
  })
  assert.deepEqual(prepared.caseNames, ['恒载', '风载'])
  assert.equal(prepared.caseName, undefined)

  assert.throws(
    () => prepareSolveRequest(service, { document, caseNames: [] }),
    /caseNames 不能为空/,
  )
  assert.throws(
    () => prepareSolveRequest(service, { document, caseNames: ['恒载', '恒载'] }),
    /重复工况/,
  )
  assert.throws(
    () =>
      prepareSolveRequest(service, {
        document,
        caseName: '恒载',
        caseNames: ['风载'],
      }),
    /不能同时指定 caseName 和 caseNames/,
  )
  assert.throws(
    () => prepareSolveRequest(service, { document, caseNames: ['恒载', '不存在'] }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /不存在，无法只解该工况/)
      assert.match(error.message, /"不存在"/)
      assert.match(error.message, /恒载/)
      return true
    },
  )
})

test('求解流程：open 保留结果，连续 caseName 求解合并并补算组合（B-03 端到端）', async () => {
  const solvers = new StructSolverRegistryImpl()
  const partialResult = (requested: string): SolveResult => ({
    cases:
      requested === '恒载'
        ? { 恒载: { kind: 'static', result: { displacements: new Float64Array([1]) } } }
        : { 风载: { kind: 'static', result: { displacements: new Float64Array([2]) } } },
    combinations: {},
    statuses:
      requested === '恒载'
        ? { 恒载: 'finished', 风载: 'not-run' }
        : { 恒载: 'not-run', 风载: 'finished' },
    problems: {},
    provenance: {
      solverId: 'fake',
      solverVersion: '1.0.0-test',
      inputHash: 'fake',
      elementTypes: ['frame3d'],
      timestamp: '2026-01-01T00:00:00.000Z',
    },
  })
  solvers.register({
    solverId: 'fake',
    solverVersion: '1.0.0-test',
    supportedTypes: ['frame3d'],
    solve: async (_model, options) => partialResult(options?.caseName ?? '恒载'),
  })
  const service = new StructWorkbench({
    solvers,
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })
  const document = buildWorkspace('portal-frame').document

  // 与 server 的求解链路一致：prepare → openSolveDocument → run({caseName})。
  const preparedFirst = prepareSolveRequest(service, { document, caseName: '恒载' })
  openSolveDocument(service, preparedFirst, undefined)
  const first = await service.run({ caseName: '恒载' })
  assert.deepEqual(Object.keys(first.result.cases), ['恒载'], '返回值只含本批次')
  const firstResponse = solveResponseOf(preparedFirst, first)
  assert.equal(firstResponse.caseName, '恒载', '单工况求解响应带 run.caseName，供客户端直接登记')
  assert.equal(firstResponse.ranAt, first.ranAt)
  const responseWithSkips = solveResponseOf(preparedFirst, {
    ...first,
    skippedCombinations: [{ name: '不适用组合', reason: '分析类型不叠加' }],
  })
  assert.deepEqual(responseWithSkips.skippedCombinations, [
    { name: '不适用组合', reason: '分析类型不叠加' },
  ])

  const preparedSecond = prepareSolveRequest(service, { document, caseName: '风载' })
  openSolveDocument(service, preparedSecond, undefined)
  const second = await service.run({ caseName: '风载' })
  assert.deepEqual(Object.keys(second.result.cases), ['风载'], '返回值仍只含本批次')

  // result()/state 是合并后的当前结果：两份工况都在，组合按需派生（不预置）；
  // 合并范围超过最后一批 caseName，因此 caseName 被清空，不能把 A+B 说成只解了 B。
  const cached = service.result()
  assert.ok(cached !== undefined)
  assert.deepEqual(Object.keys(cached.result.cases).sort(), ['恒载', '风载'])
  assert.equal(cached.result.statuses['恒载'], 'finished')
  assert.equal(cached.result.statuses['风载'], 'finished')
  assert.deepEqual(Object.keys(cached.result.combinations), [], '组合不在状态结果里预置')
  assert.equal(cached.combinationsDeferred, true)
  assert.equal(cached.complete, true)
  assert.equal(cached.caseName, undefined)

  // 查看/验算时才临时物化组合，不写回主结果。
  const withCombinations = service.resultWithCombinations()
  assert.deepEqual(Object.keys(withCombinations.result.combinations), ['基本组合'])
  assert.deepEqual(Object.keys(cached.result.combinations), [], '临时物化不得污染状态结果')

  // /api/solve 响应用合并口径（server 传 adopted；主线程 solveRequest 也取 result()）。
  const mergedResponse = solveResponseOf(preparedSecond, cached)
  assert.equal(mergedResponse.complete, true)
  assert.equal(mergedResponse.combinationsDeferred, true)
  assert.equal(mergedResponse.caseName, undefined, '合并多个工况后不能再说成只解了最后一工况')
  assert.equal(mergedResponse.ranAt, cached.ranAt)
  assert.equal(mergedResponse.runSummary?.solvedCases, 2)
  assert.equal(mergedResponse.runSummary?.totalCases, 2)

  const snapshot = buildStructSnapshot(service)
  assert.deepEqual(Object.keys(snapshot.run?.result.cases ?? {}).sort(), ['恒载', '风载'])
  assert.deepEqual(
    Object.keys(snapshot.run?.result.combinations ?? {}),
    [],
    '状态快照只带工况，组合由客户端按需获取',
  )
  assert.equal(snapshot.run?.combinationsDeferred, true)
  assert.equal(snapshot.runSummary?.complete, true)
  assert.equal(snapshot.run?.complete, true)
  assert.equal(snapshot.run?.caseName, undefined)

  // query_result 按 runSummary 报告覆盖/完整度，不把合并结果误称"只解了最后一工况"。
  const queryTool = structTools({ analysis: service }).find(
    (tool) => tool.name === 'struct.query_result',
  )
  assert.ok(queryTool !== undefined)
  if (queryTool === undefined) return
  const queryOutcome = await runTool(queryTool, {}, {
    callId: 'query-after-merge',
    caller: 'agent',
  })
  assert.equal(queryOutcome.ok, true)
  if (queryOutcome.ok) {
    const value = queryOutcome.value as {
      readonly complete?: unknown
      readonly runSummary?: { readonly solvedCases?: unknown; readonly totalCases?: unknown }
      readonly note?: unknown
    }
    assert.equal(value.complete, true)
    assert.equal(value.runSummary?.solvedCases, 2)
    assert.equal(value.runSummary?.totalCases, 2)
    assert.doesNotMatch(String(value.note), /只解了工况/)
    assert.match(String(value.note), /完整/)
  }
})

test('求解：请求里的 caseName 原样传给编排层的 run({ caseName })', async () => {
  const runOptions: unknown[] = []
  const service = fakeAnalysisService({
    open: () => {},
    run: async (options) => {
      runOptions.push(options)
      return sampleRun()
    },
  })

  await solveRequest(service, { workspace: 'portal-frame', caseName: '恒载' })
  assert.deepEqual(runOptions, [{ caseName: '恒载' }])

  await solveRequest(service, { workspace: 'portal-frame' })
  assert.deepEqual(runOptions[1], {}, '不传 caseName 时跑全部工况')
})

test('求解：响应带工况状态表与问题表（树 / 结果选择器与快照读同一份口径）', async () => {
  const base = sampleRun()
  const service = fakeAnalysisService({
    open: () => {},
    run: async () => ({
      ...base,
      result: {
        ...base.result,
        statuses: { 恒载: 'finished', 风载: 'could-not-start' },
        problems: {
          风载: {
            status: 'could-not-start',
            code: 'predecessor-not-finished',
            message: '风载的前置 恒载 当前状态是 not-run。',
          },
        },
      },
    }),
  })

  const response = await solveRequest(service, { workspace: 'portal-frame' })
  assert.deepEqual(response.statuses, {
    恒载: 'finished',
    风载: 'could-not-start',
  })
  assert.equal(response.problems['风载']?.message, '风载的前置 恒载 当前状态是 not-run。')
})
