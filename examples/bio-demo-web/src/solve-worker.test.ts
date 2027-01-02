/**
 * P9：求解 worker 的**执行位置 / 取消 / 启动失败 / 等价性**测试。
 *
 * 本文件不测 HTTP（那是 `p114-acceptance.mjs` 的真机验收），只测"把求解挪进
 * 线程"这件事本身：
 *
 *  1. **等价性**：同一个文档，主线程 `solveRequest` 与 worker 路径的响应
 *     逐字段一致（inputHash / 位移 / 反力 / 状态表），并覆盖框架 + 面 + 体块
 *     的混合夹具与含楼层（`storey` 分组）的文档；
 *  2. **取消**：大模型在途时取消 → 以 `solve-cancelled` 结束、worker 真的退出、
 *     登记表归零（无泄漏）；
 *  3. **启动失败**：femrs 路径不存在 → `wasm-missing` + 可操作消息（说清怎么补），
 *     不是一句 `Cannot find module`；
 *  4. **特化一致性**：worker 少装主线程声明的特化 → 显式失败，不静默降级；
 *  5. **超时**：到点 terminate + `solve-timeout`，登记表归零。
 *
 * 没有 femrs 产物时**跳过**真机用例（与既有集成测试同一约定）；设了
 * `FEMRS_MODULE` 却找不到时由 `struct-wiring-test-helpers.ts` 直接失败。
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { newGuid } from '@building-in-one/bio-core'
import type { DocumentV8CoordinateSource, GroupV7, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import { CheckRegistry, CONVENTIONS, LibraryRegistryImpl, MetricRegistry, StructSpecializationRegistry, StructSolverRegistryImpl, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import { StructWorkbench } from '@building-in-one/bio-plugin-struct-workbench'
import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'
import { MULTISTORY_SPECIALIZATION } from '@building-in-one/bio-plugin-struct-multistory'

import { materialOf, rectFrameSection, solidSectionOf, surfaceSectionOf } from './struct-v8.ts'
import { buildWorkspace } from './model.ts'
import {
  createSolveService,
  loadFemrsModule,
  SolveKernelUnavailableError,
} from './solve-service.ts'
import {
  openSolveDocument,
  prepareSolveRequest,
  solveRequest,
  solveResponseOf,
} from './solve.ts'
import {
  parseSolveWorkerInput,
  parseSolveWorkerTimeoutMs,
  serializeStructSpecialization,
  SOLVE_CANCELLED,
  SOLVE_TIMEOUT,
  SOLVE_WORKER_DEFAULT_TIMEOUT_MS,
  SOLVE_WORKER_TIMEOUT_ENV,
  SOLVE_WORKER_TIMEOUT_MS,
} from './solve-worker-protocol.ts'
import { SolveWorkerError, SolveWorkerRegistry } from './solve-worker-runner.ts'
import { FEMRS_PATH, FEMRS_SKIP } from './struct-wiring-test-helpers.ts'
import type { SerializedCaseOutcome } from './serialized-result.ts'

/** 真机用例统一从这个路径出发（与 `FEMRS_MODULE` / 仓库相对位置探测共用一份）。 */
const KERNEL = FEMRS_PATH

type StaticLikeCase = Extract<
  SerializedCaseOutcome,
  { readonly kind: 'static' | 'nonlinear' | 'p-delta' | 'arc-length' }
>

function isStaticLikeCase(entry: SerializedCaseOutcome): entry is StaticLikeCase {
  return (
    entry.kind === 'static' ||
    entry.kind === 'nonlinear' ||
    entry.kind === 'p-delta' ||
    entry.kind === 'arc-length'
  )
}

function staticCaseOf(
  cases: Readonly<Record<string, SerializedCaseOutcome>>,
  name: string,
): StaticLikeCase {
  const entry = cases[name]
  assert.ok(entry !== undefined, `响应里没有工况「${name}」`)
  assert.ok(isStaticLikeCase(entry), `工况「${name}」不是静力类结果：${entry.kind}`)
  return entry
}

/** 主线程路径：与 `/api/solve` 改造前完全同一条实现（`solveRequest`）。 */
async function mainThreadResponse(document: ProjectDocumentV8) {
  const service = await createSolveService({ modulePath: KERNEL! })
  return {
    service,
    response: await solveRequest(service.service, { document }),
    run: service.service.result(),
  }
}

/** worker 路径：prepare → 主线程 open → worker 求解 → solveResponseOf。 */
async function workerResponse(document: ProjectDocumentV8): Promise<{
  readonly response: ReturnType<typeof solveResponseOf> | undefined
  readonly run: AnalysisRun | undefined
  readonly registry: SolveWorkerRegistry
  readonly error: unknown
}> {
  const service = await createSolveService({ modulePath: KERNEL! })
  const registry = new SolveWorkerRegistry()
  const prepared = prepareSolveRequest(service.service, { document })
  openSolveDocument(service.service, prepared, undefined)
  const job = registry.start({
    document: prepared.document,
    workspaceId: prepared.workspaceId,
    femrsModule: KERNEL!,
    specializationIds: [],
    specializations: [],
  })
  try {
    const run = await job.promise
    return { response: solveResponseOf(prepared, run), run, registry, error: undefined }
  } catch (error) {
    // 失败也要把登记表交回调用方，确保 finally 能断言清理。
    return { response: undefined, run: undefined, registry, error }
  }
}

/**
 * 混合夹具：**框架 + 面 + 体块 + 工况**。
 *
 * 几何安排（都共结点，避免"各自悬空"导致机构）：
 *  - 体块：单位立方体 `[0,1]³`（hex8，8 个顶点）；
 *  - 框架：从 `(-1,0,0)` 到立方体顶点 `(0,0,0)`，`i` 端全固定 —— 给体块提供
 *    平动 + 转动约束（实体结点没有转动刚度，只靠一个顶点铰接仍会绕该点转动）；
 *  - 面：立方体顶面 4 个顶点组成的壳单元（与体块共结点），承受法向压力。
 *
 * 这条工况同时压到三种单元，足以证明"求解在哪个线程里跑"不改变数值。
 */
function mixedDocument(): ProjectDocumentV8 {
  const cube: readonly (readonly [number, number, number])[] = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
    [0, 0, 1],
    [1, 0, 1],
    [1, 1, 1],
    [0, 1, 1],
  ]
  const model = {
    name: 'P9 混合夹具（框架 + 面 + 体块）',
    materials: [materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 })],
    frameSections: [rectFrameSection('sec-2', '梁 300×300', 'mat-1', 0.3, 0.3)],
    surfaceSections: [surfaceSectionOf('sec-3', '板 150', 'mat-1', 0.15)],
    solidSections: [solidSectionOf('sec-1', '体块', 'mat-1')],
    cableSections: [],
    members: [
      {
        id: 1,
        kind: 'frame' as const,
        name: '悬臂梁',
        sectionId: 'sec-2',
        points: [
          [-1, 0, 0],
          [0, 0, 0],
        ] as const,
      },
      {
        id: 2,
        kind: 'solid' as const,
        name: '体块',
        sectionId: 'sec-1',
        vertices: cube,
        // 体块端部锚点 = [vertices[0], vertices[last]]（文档契约允许省略，但显式给出
        // 可以同时检验"锚点与顶点一致"这条校验）。
        points: [cube[0]!, cube[7]!] as const,
      },
      {
        id: 3,
        kind: 'surface' as const,
        name: '顶板',
        sectionId: 'sec-3',
        points: [cube[4]!, cube[6]!] as const,
        // v5：刚度行为在 `surface.behavior`（缺省 shell）；顶层 `behavior` 已删除。
        corners: [cube[4]!, cube[5]!, cube[6]!, cube[7]!] as const,
      },
    ],
    supports: [
      { id: 1, target: { kind: 'member-end' as const, member: 1, end: 'i' as const }, preset: 'fixed' as const },
    ],
    patterns: [
      {
        id: 1,
        name: '工况荷载',
        kind: 'dead' as const,
        loads: [{ kind: 'surface' as const, member: 3, direction: 'local-w' as const, q: -5000 }],
      },
    ],
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static' as const,
        loads: [{ pattern: '工况荷载', factor: 1 }],
        spec: { type: 'linear-static' as const },
      },
    ],
    loadCombinations: [],
  }
  return documentV8FromCoordinates({
    ...model,
    guid: newGuid(),
    units: 'SI',
    conventions: CONVENTIONS,
    codes: [],
    specializations: [],
    nextId: 4,
    groups: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  } as DocumentV8CoordinateSource).document
}

/** 含楼层分组的门式刚架：证明 worker 也认识 `storey`（特化一致）。 */
function multistoryDocument(): ProjectDocumentV8 {
  const base = buildWorkspace('portal-frame').document
  const group: GroupV7 = {
    id: 100,
    name: '一层',
    kind: 'storey',
    attributes: { elevation: 0, height: 4 },
  }
  return {
    ...base,
    groups: [group],
    specializations: [MULTISTORY_SPECIALIZATION.id],
    nextId: Math.max(base.nextId ?? 1, 101),
  }
}

test('等价性：门式刚架——worker 与主线程的 inputHash / 位移 / 反力逐位一致', { skip: FEMRS_SKIP }, async (t) => {
  const document = buildWorkspace('portal-frame').document
  const main = await mainThreadResponse(document)
  const worker = await workerResponse(document)
  try {
    assert.ok(worker.response !== undefined, `worker 求解失败：${String(worker.error)}`)
    assert.ok(main.response !== undefined)
    // inputHash 是"这份结果对应哪份输入"的唯一判据；两边不一致就谈不上等价。
    // 打印出来作为验收证据（value 同时被下面的 equal 断言钉住）。
    t.diagnostic(`门式刚架 inputHash=${worker.response.inputHash}`)
    assert.equal(worker.response.inputHash, main.response.inputHash)
    assert.equal(worker.response.solverId, main.response.solverId)
    assert.equal(worker.response.dofs, main.response.dofs)
    assert.deepEqual(
      Object.keys(worker.response.cases),
      Object.keys(main.response.cases),
    )
    for (const name of Object.keys(main.response.cases)) {
      const mainCase = staticCaseOf(main.response.cases, name)
      const workerCase = staticCaseOf(worker.response.cases, name)
      assert.deepEqual(workerCase.displacements, mainCase.displacements, `工况 ${name} 的位移必须逐位一致`)
      assert.deepEqual(workerCase.reactions, mainCase.reactions, `工况 ${name} 的反力必须逐位一致`)
      assert.deepEqual(workerCase.localEndForces, mainCase.localEndForces)
    }
    assert.deepEqual(worker.response.statuses, main.response.statuses)
  } finally {
    assert.equal(worker.registry.activeCount, 0, '一次求解结束后不允许留下活动 worker')
  }
})

test('等价性：框架 + 面 + 体块混合夹具——两条执行路径的数值完全相同', { skip: FEMRS_SKIP }, async (t) => {
  const document = mixedDocument()
  const main = await mainThreadResponse(document)
  const worker = await workerResponse(document)
  try {
    assert.ok(worker.response !== undefined, `worker 求解失败：${String(worker.error)}`)
    t.diagnostic(`混合夹具 inputHash=${worker.response.inputHash}`)
    assert.equal(worker.response.inputHash, main.response.inputHash)
    assert.ok(Object.keys(worker.response.cases).length > 0, '夹具必须真的产生工况结果')
    for (const name of Object.keys(main.response.cases)) {
      const mainCase = staticCaseOf(main.response.cases, name)
      const workerCase = staticCaseOf(worker.response.cases, name)
      assert.deepEqual(workerCase.displacements, mainCase.displacements, '混合夹具位移逐位一致')
      assert.deepEqual(workerCase.reactions, mainCase.reactions, '混合夹具反力逐位一致')
      // 体块应力是"框架/面/体块都算到了"的直接证据，不只是位移。
      assert.deepEqual(workerCase.solidStresses, mainCase.solidStresses)
    }
    assert.ok(
      Object.values(worker.response.cases).some(
        (entry) => isStaticLikeCase(entry) && entry.solidStresses !== undefined,
      ),
      '混合夹具必须包含体块应力，否则这条用例证明不了体块走过 worker',
    )
  } finally {
    assert.equal(worker.registry.activeCount, 0)
  }
})

test('等价性：含 storey 分组的文档——worker 的 check() 与主线程同口径（特化已登记）', { skip: FEMRS_SKIP }, async () => {
  const document = multistoryDocument()
  const workerEnv = await createSolveService({
    modulePath: KERNEL!,
    specializations: [serializeStructSpecialization(MULTISTORY_SPECIALIZATION)],
  })
  // 直接对 worker 的装配做文档检查：与 `run()` 之前那一步完全同一份实现。
  workerEnv.service.open(document)
  const report = workerEnv.service.check()
  const codes = report.issues.map((issue) => issue.code)
  assert.equal(
    codes.includes('group-kind-unknown'),
    false,
    `worker 必须登记 multistory 的 storeyKind，否则含楼层文档会降级：${codes.join('、')}`,
  )
  assert.equal(
    codes.includes('specialization-missing'),
    false,
    `worker 必须登记项目声明的特化：${codes.join('、')}`,
  )
  assert.ok(workerEnv.specializationIds.includes(MULTISTORY_SPECIALIZATION.id))

  // 对照：空特化注册表确实会降级 —— 证明上一条断言不是"恒为真"。
  const bare = new StructWorkbench({
    solvers: new StructSolverRegistryImpl(),
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })
  bare.open(document)
  const bareCodes = bare.check().issues.map((issue) => issue.code)
  assert.ok(
    bareCodes.includes('group-kind-unknown') || bareCodes.includes('specialization-missing'),
    '没有特化注册表时应该出现降级问题；否则对照无效',
  )
})

test('启动失败：femrs 路径不存在 → wasm-missing + 可操作消息（不静默）', { skip: FEMRS_SKIP }, async () => {
  const registry = new SolveWorkerRegistry()
  const job = registry.start({
    document: buildWorkspace('portal-frame').document,
    workspaceId: 'portal-frame',
    femrsModule: '/tmp/definitely-missing-femrs-p9.js',
    specializationIds: [],
  })
  const settled = job.promise.then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  const outcome = await settled
  try {
    assert.equal(outcome.ok, false)
    assert.ok(outcome.error instanceof SolveWorkerError)
    assert.equal(outcome.error.code, 'wasm-missing')
    assert.match(outcome.error.message, /definitely-missing-femrs-p9\.js/)
    assert.match(outcome.error.message, /找不到求解内核/, '消息必须说清缺什么')
  } finally {
    assert.equal(registry.activeCount, 0, '启动失败也必须清理登记表')
  }
})

test('启动失败：loadFemrsModule 对坏路径抛可操作错误（不依赖 worker）', async () => {
  await assert.rejects(
    () => loadFemrsModule('/tmp/definitely-missing-femrs-p9.js'),
    (error: unknown) => {
      assert.ok(error instanceof SolveKernelUnavailableError)
      assert.match(error.message, /找不到求解内核/)
      assert.match(error.message, /重新安装结构工作台/)
      return true
    },
  )
})

test('特化一致性：worker 少装主线程声明的特化 → 显式失败', { skip: FEMRS_SKIP }, async () => {
  const registry = new SolveWorkerRegistry()
  const job = registry.start({
    document: buildWorkspace('portal-frame').document,
    workspaceId: 'portal-frame',
    femrsModule: KERNEL!,
    specializationIds: [MULTISTORY_SPECIALIZATION.id, 'bridge-p9-not-registered'],
    specializations: [serializeStructSpecialization(MULTISTORY_SPECIALIZATION)],
  })
  const outcome = await job.promise.then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  try {
    assert.equal(outcome.ok, false)
    assert.ok(outcome.error instanceof SolveWorkerError)
    assert.equal(outcome.error.code, 'worker-specialization-missing')
    assert.match(outcome.error.message, /bridge-p9-not-registered/)
    assert.match(outcome.error.message, /specializations/, '消息必须指出特化描述符入口')
  } finally {
    assert.equal(registry.activeCount, 0)
  }
})

test('取消：大模型在途时取消 → solve-cancelled、worker 退出、登记表归零', { skip: FEMRS_SKIP }, async () => {
  const registry = new SolveWorkerRegistry()
  const document = buildWorkspace('space-truss').document
  const prepared = prepareSolveRequest(
    await createSolveService({ modulePath: KERNEL! }).then((env) => env.service),
    { document },
  )
  /** 第一条日志 = 求解真的开始了（内核已加载、文档已检查/派生）。 */
  let started = () => {}
  const sawFirstLog = new Promise<void>((resolve) => {
    started = resolve
  })
  const job = registry.start(
    {
      document: prepared.document,
      workspaceId: prepared.workspaceId,
      femrsModule: KERNEL!,
      specializationIds: [],
    },
    { onLog: () => started() },
  )
  // 立刻挂拒绝处理器：取消会把 Promise 拒绝掉，晚挂会被 Node 判成 unhandled。
  const outcome = job.promise.then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  try {
    // 等求解开始再取消：否则测到的只是"启动中杀线程"，证明不了"取消在途求解"。
    await Promise.race([
      sawFirstLog,
      new Promise<void>((_, reject) => {
        const timer = setTimeout(
          () => reject(new Error('50 s 内没有收到任何求解日志：space-truss 基准失效或 worker 卡住')),
          50_000,
        )
        timer.unref?.()
      }),
    ])
    assert.equal(job.active, true, '收到第一条日志时求解必须仍在进行；否则这条取消基准失效')
    const cancelled = await registry.cancel(job.solveId, '测试取消')
    assert.equal(cancelled, true, '在途求解必须能被取消')
    const result = await outcome
    assert.equal(result.ok, false)
    assert.ok(result.error instanceof SolveWorkerError)
    assert.equal(result.error.code, SOLVE_CANCELLED)
    assert.equal(registry.activeCount, 0, '取消后不允许留下活动 worker')
  } finally {
    // 用例自身失败时也要收尾，避免把 worker 留在进程里。
    await registry.cancel(job.solveId, '测试收尾')
    assert.equal(registry.activeCount, 0)
  }
})

test('超时：到点 terminate + solve-timeout + 清理', { skip: FEMRS_SKIP }, async () => {
  const registry = new SolveWorkerRegistry({ timeoutMs: 50 })
  const job = registry.start({
    document: buildWorkspace('portal-frame').document,
    workspaceId: 'portal-frame',
    femrsModule: KERNEL!,
    specializationIds: [],
    specializations: [],
  })
  const outcome = await job.promise.then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  try {
    assert.equal(outcome.ok, false)
    assert.ok(outcome.error instanceof SolveWorkerError)
    assert.equal(outcome.error.code, SOLVE_TIMEOUT)
    assert.match(outcome.error.message, /秒/)
  } finally {
    assert.equal(registry.activeCount, 0)
  }
})

test('workerData 畸形输入：报可操作错误而不是 TypeError', () => {
  for (const value of [null, 'x', [], {}, { document: null }]) {
    assert.throws(
      () => parseSolveWorkerInput(value),
      (error: unknown) => error instanceof Error && error.message.length > 0,
    )
  }
  assert.throws(
    () =>
      parseSolveWorkerInput({
        document: {},
        workspaceId: 'w',
        femrsModule: '/x.js',
        specializationIds: [1],
      }),
    /specializationIds/,
  )
})

test('workerData caseNames：批量选择保留；空 / 重复 / 与 caseName 冲突显式拒绝', () => {
  const base = {
    document: {},
    workspaceId: 'w',
    femrsModule: '/x.js',
    specializationIds: [],
  }
  const parsed = parseSolveWorkerInput({ ...base, caseNames: ['恒载', '风载'] })
  assert.deepEqual(parsed.caseNames, ['恒载', '风载'])
  assert.equal(parsed.caseName, undefined)

  assert.throws(
    () =>
      parseSolveWorkerInput({
        ...base,
        caseName: '恒载',
        caseNames: ['风载'],
      }),
    /不能同时收到 caseName 和 caseNames/,
  )
  for (const caseNames of [[], ['恒载', ''], ['恒载', '恒载'], '恒载', null]) {
    assert.throws(
      () => parseSolveWorkerInput({ ...base, caseNames }),
      /caseNames/,
      JSON.stringify(caseNames),
    )
  }
})

test('整批超时解析：缺省 / 非法 / 非正数回退默认值，超大值钳到计时器上限', () => {
  assert.equal(SOLVE_WORKER_DEFAULT_TIMEOUT_MS, 600_000)
  assert.equal(parseSolveWorkerTimeoutMs(undefined), 600_000)
  for (const raw of ['', '   ', 'abc', 'NaN', 'Infinity', '-1', '0', '0.5']) {
    assert.equal(
      parseSolveWorkerTimeoutMs(raw),
      600_000,
      `非法值 ${JSON.stringify(raw)} 必须回退默认 10 分钟`,
    )
  }
  assert.equal(parseSolveWorkerTimeoutMs('250'), 250)
  assert.equal(parseSolveWorkerTimeoutMs(' 300 '), 300)
  assert.equal(parseSolveWorkerTimeoutMs('1000.9'), 1_000)
  assert.equal(parseSolveWorkerTimeoutMs('999999999999999999999'), 2_147_483_647)
  assert.equal(parseSolveWorkerTimeoutMs('42', 1_000), 42)
  assert.equal(parseSolveWorkerTimeoutMs('bad', 1_000), 1_000)
  assert.equal(
    SOLVE_WORKER_TIMEOUT_MS,
    parseSolveWorkerTimeoutMs(
      process.env[SOLVE_WORKER_TIMEOUT_ENV],
      SOLVE_WORKER_DEFAULT_TIMEOUT_MS,
    ),
    '模块常量必须来自同一套环境变量解析',
  )
})

test('整批超时环境变量：BIO_SOLVE_WORKER_TIMEOUT_MS 覆盖默认值，非法值回退', () => {
  // `SOLVE_WORKER_TIMEOUT_MS` 在模块加载时读取一次；只能在独立子进程里验证
  // 环境变量确实生效，而不是改完 env 再导入同一进程里的模块缓存。
  const moduleUrl = new URL('./solve-worker-protocol.ts', import.meta.url).href
  const script =
    `const m = await import(${JSON.stringify(moduleUrl)});` +
    "process.stdout.write(String(m.SOLVE_WORKER_TIMEOUT_MS))"
  const readTimeout = (value: string): string =>
    execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, [SOLVE_WORKER_TIMEOUT_ENV]: value },
      encoding: 'utf8',
    }).trim()
  assert.equal(readTimeout('12345'), '12345')
  assert.equal(readTimeout('not-a-number'), '600000')
})

test('原生 PID 更新：worker 重报 native-status 时 runner 更新 nativePid 并通知宿主', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-worker-pid-'))
  const scriptPath = join(dir, 'fake-worker.mjs')
  writeFileSync(
    scriptPath,
    `
import { parentPort } from 'node:worker_threads'
const native = (pid) => ({
  configured: true, binaryPath: '/fake/femrs', ready: true, pid,
  protocolVersion: 2, kernelVersion: 'fake', sessionId: 's-' + pid,
  capabilities: { analysis: ['linear'], elements: ['frame3d'], features: [] },
  error: null, errorCode: null,
})
parentPort.on('message', (message) => {
  if (message && message.type === 'shutdown') {
    parentPort.postMessage({ type: 'shutdown-ack' })
  }
})
parentPort.postMessage({ type: 'ready', loadMs: 1, native: native(111) })
parentPort.postMessage({ type: 'native-status', native: native(222) })
parentPort.postMessage({ type: 'result', run: { fake: true } })
`,
    'utf8',
  )
  const registry = new SolveWorkerRegistry({ workerScript: pathToFileURL(scriptPath) })
  const nativePids: (number | null)[] = []
  try {
    const job = registry.start(
      {
        document: buildWorkspace('portal-frame').document,
        workspaceId: 'pid-test',
        femrsModule: '/unused.js',
        specializationIds: [],
      },
      {
        onNative: (status) => {
          nativePids.push(status.pid)
        },
      },
    )
    await job.promise
    assert.deepEqual(nativePids, [111, 222], '宿主必须收到重启后的最新 native PID')
    assert.equal(registry.activeCount, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('原生 PID：native-status 的 pid=null 不清空清理标志，仍必须 shutdown 并回收 worker', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-worker-pid-null-'))
  const scriptPath = join(dir, 'fake-worker.mjs')
  const shutdownMarker = join(dir, 'shutdown.marker')
  writeFileSync(
    scriptPath,
    `
import { parentPort } from 'node:worker_threads'
import { writeFileSync } from 'node:fs'
const native = (pid) => ({
  configured: true, binaryPath: '/fake/femrs', ready: pid !== null, pid,
  protocolVersion: 2, kernelVersion: 'fake', sessionId: pid === null ? null : 's-' + pid,
  capabilities: { analysis: ['linear'], elements: ['frame3d'], features: [] },
  error: null, errorCode: null,
})
parentPort.on('message', (message) => {
  if (message && message.type === 'shutdown') {
    writeFileSync(${JSON.stringify(shutdownMarker)}, '1')
    parentPort.postMessage({ type: 'shutdown-ack' })
  }
})
parentPort.postMessage({ type: 'ready', loadMs: 1, native: native(111) })
parentPort.postMessage({ type: 'native-status', native: native(null) })
parentPort.postMessage({ type: 'result', run: { fake: true } })
`,
    'utf8',
  )
  const registry = new SolveWorkerRegistry({ workerScript: pathToFileURL(scriptPath) })
  const nativePids: (number | null)[] = []
  try {
    const job = registry.start(
      {
        document: buildWorkspace('portal-frame').document,
        workspaceId: 'pid-null-test',
        femrsModule: '/unused.js',
        specializationIds: [],
      },
      {
        onNative: (status) => {
          nativePids.push(status.pid)
        },
      },
    )
    await job.promise
    assert.deepEqual(nativePids, [111, null], '宿主仍应收到 pid=null 的状态更新')
    assert.equal(
      existsSync(shutdownMarker),
      true,
      '即使最后一个 native 状态是 pid=null，也必须向 worker 发 shutdown 回收原生子进程',
    )
    assert.equal(registry.activeCount, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ADR-0080：createSolveService 缺原生且缺 WASM 显式失败；仅原生握手失败时提示可选 fem-wasm', async () => {
  await assert.rejects(
    () => createSolveService({}),
    /未配置求解内核.*fem-native|fem-wasm/,
  )
  await assert.rejects(
    () => createSolveService({ sidecarBinaryPath: '/no/such/femrs-native-bin' }),
    /原生 femrs sidecar 启动\/握手失败.*@building-in-one\/fem-wasm/,
  )
})
